"""Day-by-day cache of classified intervals, kept fresh in the background (Settings › Background precompute).

Reading ActivityWatch and classifying every event is what makes a 30-day view slow, and almost all of
it is the same every time: past days don't change. So each local calendar day is classified once and
kept (in memory and in SQLite next to the rules); a range is put together from its days.

- A day is *final* once it ended more than SETTLE ago (iPhone Screen Time can arrive late); younger days
  are recomputed when ActivityWatch has newer data, at most every few minutes.
- The cache is keyed by a signature of the rules and of the classifier version: edit config.yaml and every
  day is recomputed (newest first, in the background, and on demand for whatever is asked meanwhile).
- With the switch off nothing runs in the background and nothing is stored: every request computes live.

ActivityWatch clips events to the requested range, so a day holds exactly the time inside it; an event
across midnight becomes two rows, which the timeline and the sitting/pickup logic join again.
"""
import collections
import contextlib
import hashlib
import json
import sqlite3
import threading
import time
import zlib
from datetime import datetime, timedelta, timezone

from . import __version__, config, paths, settings

CLASSIFIER_VERSION = 1   # bump when classification changes in a way the cache must not survive
SETTLE = timedelta(hours=48)
REFRESH = 300            # background cycle, seconds
LIVE_AGE = 60            # without the background worker, an unfinished day is reused this long
REBUILD_DAYS = 90        # after a rules change, the background re-classifies this far back
MEM_DAYS = 40            # days kept in memory (most recently used); older ones are read from SQLite
FIELDS = ("device", "kind", "source", "app", "bundle", "title", "context", "domain", "subdomain", "project",
          "evaluation", "rule")
_lock = threading.RLock()
_mem = collections.OrderedDict()  # day iso -> {"sig", "computed", "final", "rows"}, least recently used first
_state = {"version": 0, "last_refresh": None, "last_error": None, "building": None, "thread": None, "stop": None,
          "hooks": [], "seen": {}}


def enabled():
    from . import demo
    return not demo.ON and bool(settings.load().get("precompute", True))


def signature(cfg):
    blob = json.dumps(cfg, sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha1(f"{__version__}|{CLASSIFIER_VERSION}|{blob}".encode()).hexdigest()[:16]


def version():
    """Changes whenever any cached day changes: the dashboard keys its response cache on it."""
    return _state["version"]


# ---- SQLite -------------------------------------------------------------------------------------
@contextlib.contextmanager
def _db():
    paths.ensure_dirs()
    con = sqlite3.connect(paths.CACHE_DB, timeout=10)
    try:
        con.execute("PRAGMA journal_mode=WAL")
        con.execute("CREATE TABLE IF NOT EXISTS days (day TEXT PRIMARY KEY, sig TEXT, computed REAL, final INTEGER, rows BLOB)")
        with con:
            yield con
    finally:
        con.close()


def _pack(rows):
    out = [[r.get(k) for k in FIELDS] + [r["start"].timestamp(), r["end"].timestamp(), r["seconds"]] for r in rows]
    return zlib.compress(json.dumps(out, ensure_ascii=False).encode(), 6)


def _unpack(blob):
    rows = []
    for v in json.loads(zlib.decompress(blob)):
        r = dict(zip(FIELDS, v[:len(FIELDS)]))
        r["start"] = datetime.fromtimestamp(v[-3], timezone.utc)
        r["end"] = datetime.fromtimestamp(v[-2], timezone.utc)
        r["seconds"] = v[-1]
        rows.append(r)
    return rows


def _load(day, sig):
    try:
        with _db() as con:
            row = con.execute("SELECT sig, computed, final, rows FROM days WHERE day = ?", (day,)).fetchone()
    except sqlite3.Error:
        return None
    if not row or row[0] != sig:
        return None
    return {"sig": row[0], "computed": row[1], "final": bool(row[2]), "rows": _unpack(row[3])}


def _has(day, sig):
    """Is this day cached for these rules (without reading its rows)?"""
    if day in _mem and _mem[day]["sig"] == sig:
        return True
    try:
        with _db() as con:
            row = con.execute("SELECT sig FROM days WHERE day = ?", (day,)).fetchone()
    except sqlite3.Error:
        return False
    return bool(row) and row[0] == sig


def _save(day, entry):
    try:
        with _db() as con:
            con.execute("INSERT OR REPLACE INTO days VALUES (?, ?, ?, ?, ?)",
                        (day, entry["sig"], entry["computed"], int(entry["final"]), _pack(entry["rows"])))
    except sqlite3.Error as e:  # a locked or broken cache only costs speed
        _state["last_error"] = f"{type(e).__name__}: {e}"


# ---- days ---------------------------------------------------------------------------------------
def _bounds(day):
    from . import intervals as I
    d0 = datetime.fromisoformat(day).replace(tzinfo=I.LOCAL)
    return d0, d0 + timedelta(days=1)


def _aw_changed_since(ts):
    """Has any ActivityWatch bucket been updated after ts (epoch seconds)? Unknown counts as yes."""
    from . import aw
    try:
        for b in aw.buckets().values():
            lu = b.get("last_updated")
            if lu and datetime.fromisoformat(lu).timestamp() > ts:
                return True
        return False
    except Exception:
        return True


def _compute(day, cfg, sig):
    from . import intervals as I
    d0, d1 = _bounds(day)
    now = datetime.now(I.LOCAL)
    rows = I.compute_range(d0, min(d1, now), cfg) if d0 < now else []
    return {"sig": sig, "computed": time.time(), "final": now - d1 > SETTLE, "rows": rows}


def day_rows(day, cfg, max_age=None):
    """Classified rows of one local day (shared objects: copy before changing them)."""
    sig = signature(cfg)
    with _lock:
        e = _mem.get(day)
        if e is None or e["sig"] != sig:
            e = _load(day, sig)
        stale = e is None or (not e["final"] and time.time() - e["computed"] > (LIVE_AGE if max_age is None else max_age)
                              and _aw_changed_since(e["computed"]))
        if stale:
            e = _compute(day, cfg, sig)
            _save(day, e)
            _state["version"] += 1
        _mem[day] = e
        _mem.move_to_end(day)
        while len(_mem) > MEM_DAYS:
            _mem.popitem(last=False)
        return e["rows"]


def rows(start, end, cfg):
    """All devices, [start, end), assembled from cached days; rows crossing the edges are clipped."""
    from . import intervals as I
    out = []
    worker = _state["thread"] is not None and _state["thread"].is_alive()
    d = start.astimezone(I.LOCAL).date()
    while datetime.combine(d, datetime.min.time(), I.LOCAL) < end:
        for r in day_rows(d.isoformat(), cfg, max_age=REFRESH + 60 if worker else LIVE_AGE):
            if r["end"] <= start or r["start"] >= end:
                continue
            c = dict(r)
            if r["start"] < start or r["end"] > end:  # keep the active share of the part inside
                span = (r["end"] - r["start"]).total_seconds()
                c["start"], c["end"] = max(r["start"], start), min(r["end"], end)
                c["seconds"] = r["seconds"] * ((c["end"] - c["start"]).total_seconds() / span) if span > 0 else 0.0
            out.append(c)
        d += timedelta(days=1)
    return out


# ---- background ---------------------------------------------------------------------------------
def on_refresh(fn):
    """Register fn() to run after each background cycle that changed something (the dashboard warms its views)."""
    _state["hooks"].append(fn)


def refresh():
    """One cycle: recompute the unfinished days ActivityWatch has news for; rebuild old days after a rules change."""
    from . import intervals as I
    cfg = config.get()
    sig = signature(cfg)
    before = _state["version"]
    today = datetime.now(I.LOCAL).date()
    for k in range(3):  # today and the days iPhone data may still arrive for
        day_rows((today - timedelta(days=k)).isoformat(), cfg, max_age=0)
    if _state.get("built_sig") != sig:  # first run or new rules: make sure recent history is cached, newest first
        for k in range(3, REBUILD_DAYS):
            if _state["stop"] is not None and _state["stop"].is_set():
                return
            _state["building"] = {"done": k, "total": REBUILD_DAYS}
            day = (today - timedelta(days=k)).isoformat()
            if not _has(day, sig):
                day_rows(day, cfg)
                time.sleep(0.05)  # stay in the background
        _state["built_sig"] = sig
        _state["building"] = None
    _state["last_refresh"] = time.time()
    if _state["version"] != before:
        for fn in list(_state["hooks"]):
            try:
                fn()
            except Exception as e:
                _state["last_error"] = f"{type(e).__name__}: {e}"


def _loop(stop):
    while not stop.is_set():
        try:
            refresh()
            _state["last_error"] = None
        except Exception as e:  # ActivityWatch down etc.: try again next cycle
            _state["last_error"] = f"{type(e).__name__}: {e}"
        stop.wait(REFRESH)


def start():
    """Start the background worker if the setting is on (idempotent)."""
    with _lock:
        t = _state["thread"]
        if not enabled() or (t is not None and t.is_alive()):
            return
        stop = threading.Event()
        t = threading.Thread(target=_loop, args=(stop,), name="timetrace-precompute", daemon=True)
        _state.update(thread=t, stop=stop)
        t.start()


def stop():
    with _lock:
        if _state["stop"] is not None:
            _state["stop"].set()
        _state.update(thread=None, stop=None)


def clear():
    """Drop the cache (memory and disk); the worker rebuilds it."""
    with _lock:
        _mem.clear()
        _state["built_sig"] = None
        _state["version"] += 1
        try:
            with _db() as con:
                con.execute("DELETE FROM days")
            with _db() as con:
                con.execute("VACUUM")
        except sqlite3.Error as e:
            _state["last_error"] = f"{type(e).__name__}: {e}"


def status():
    out = {"enabled": enabled(), "running": _state["thread"] is not None and _state["thread"].is_alive(),
           "last_refresh": datetime.fromtimestamp(_state["last_refresh"]).astimezone().isoformat() if _state["last_refresh"] else None,
           "building": _state["building"], "error": _state["last_error"], "days": 0, "bytes": 0, "interval": REFRESH}
    try:
        size = sum(p.stat().st_size for p in paths.CACHE_DB.parent.glob(paths.CACHE_DB.name + "*"))
        with _db() as con:
            out["days"] = con.execute("SELECT COUNT(*) FROM days").fetchone()[0]
        out["bytes"] = size
    except (sqlite3.Error, OSError):
        pass
    return out
