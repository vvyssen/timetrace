"""Leaving / arriving home and hourly steps, written by iPhone Shortcuts automations into iCloud Drive.

The phone appends one line per event to two text files in iCloud Drive › Shortcuts › timetrace:

    places.txt   leave 2026-11-11T09:30:12+08:00      (a "Leave home" automation)
                 arrive 2026-11-11T12:05:40+08:00     (an "Arrive home" automation)
    steps.txt    2026-11-11T09:00:00+08:00 523        (a daily automation: Find Health Samples, steps by hour)

The rhythm analysis uses them for one thing: a quiet stretch spent away from home, or walking, is not
sleep. Sleep itself stays inferred from device use. Parsing is forgiving (ISO 8601 or "2026-11-11 09:30",
English or Chinese keywords) and later lines win, so re-running an export never double counts.
"""
import collections
import re
import shutil
import subprocess
from datetime import datetime, timedelta

from . import paths

HOUR = timedelta(hours=1)
AWAY_MIN = 10 * 60       # shorter trips are GPS jitter at the edge of the home geofence
AWAY_MAX = 36 * 3600     # an away stretch longer than this means an "arrive" went missing: ignore it
MOVE_STEPS = 250         # an hour with this many steps is not an hour of sleep
FILES = {"places": "places.txt", "steps": "steps.txt"}
LEAVE = ("leave", "left", "out", "离开", "出门", "离家")
ARRIVE = ("arrive", "arrived", "back", "home", "到达", "到家", "回家")
DT_RE = re.compile(r"(\d{4})\s*[-/.年]\s*(\d{1,2})\s*[-/.月]\s*(\d{1,2})\s*日?\s*(?:T|\s)?\s*(\d{1,2})\s*[:：]\s*(\d{2})"
                   r"(?:\s*[:：]\s*(\d{2}))?(?:[.,]\d+)?\s*(Z|[+-]\d{2}:?\d{2})?")
NUM_RE = re.compile(r"\d[\d,]*(?:\.\d+)?")


def local_tz():
    return datetime.now().astimezone().tzinfo


def parse_time(s):
    """First date-time in s -> (aware datetime, end index), or (None, 0)."""
    m = DT_RE.search(s)
    if not m:
        return None, 0
    y, mo, d, h, mi, sec, tz = m.groups()
    t = datetime(int(y), int(mo), int(d), int(h), int(mi), int(sec or 0))
    if tz:
        tz = "+00:00" if tz == "Z" else tz if ":" in tz else f"{tz[:3]}:{tz[3:]}"
        t = datetime.fromisoformat(t.isoformat() + tz)
    else:
        t = t.replace(tzinfo=local_tz())
    return t, m.end()


def parse_places(text):
    """[(time, "leave" | "arrive")], oldest first; unreadable lines are skipped."""
    out = []
    for line in (text or "").splitlines():
        t, _ = parse_time(line)
        if t is None:
            continue
        low = line.lower()
        kind = "leave" if any(k in low for k in LEAVE) else "arrive" if any(k in low for k in ARRIVE) else None
        if kind:
            out.append((t, kind))
    return sorted(out, key=lambda x: x[0])


def away_intervals(events, now=None):
    """Pair each leave with the next arrive. A leave followed by another leave lost its arrive and is
    dropped; a final leave with no arrive yet counts as away until now (if it is recent)."""
    out, left = [], None
    for t, kind in events:
        if kind == "leave":
            left = t
        elif left is not None:
            if AWAY_MIN <= (t - left).total_seconds() <= AWAY_MAX:
                out.append((left, t))
            left = None
    if left is not None and now is not None and AWAY_MIN <= (now - left).total_seconds() <= AWAY_MAX:
        out.append((left, now))
    return out


def parse_steps(text):
    """{hour start: steps}. Lines are '<time> <count>'; a later line for the same time replaces the earlier
    one (the hour that was still running when the last export ran), and raw samples add up per hour."""
    by_time = {}
    for line in (text or "").splitlines():
        t, end = parse_time(line)
        if t is None:
            continue
        n = NUM_RE.search(line[end:])
        if n:
            by_time[t] = float(n.group().replace(",", ""))
    hours = collections.defaultdict(float)
    for t, v in by_time.items():
        hours[t.replace(minute=0, second=0, microsecond=0)] += v
    return dict(hours)


# ---- files --------------------------------------------------------------------------------------
def _candidates(name):
    return [d / name for d in paths.PHONELOG_SOURCES] + [paths.PHONELOG_SNAPSHOT / name]


def read(kind):
    """(text, path, mtime) of the freshest readable copy, or (None, None, None)."""
    best = (None, None, None)
    for p in _candidates(FILES[kind]):
        try:
            m = p.stat().st_mtime
            if best[2] is not None and m <= best[2]:
                continue
            best = (p.read_text(encoding="utf-8", errors="replace"), p, m)
        except OSError:
            continue
    return best


def snapshot():
    """Copy the phone's files next to timetrace's own data (run by the Full Disk Access helper, in case
    iCloud Drive is off limits to the dashboard process). Files iCloud has not downloaded yet are requested."""
    paths.PHONELOG_SNAPSHOT.mkdir(parents=True, exist_ok=True)
    for name in FILES.values():
        for d in paths.PHONELOG_SOURCES:
            src = d / name
            if src.exists():
                shutil.copy2(src, paths.PHONELOG_SNAPSHOT / name)
                break
            if (d / f".{name}.icloud").exists():  # still in the cloud only
                subprocess.Popen(["brctl", "download", str(src)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def init():
    """Create iCloud Drive › Shortcuts › timetrace with the two empty files, so the phone's
    'Append to Text File' actions have somewhere to write. Returns the folder."""
    d = paths.PHONELOG_SOURCES[0]
    d.mkdir(parents=True, exist_ok=True)
    for name in FILES.values():
        (d / name).touch(exist_ok=True)
    return d


def load(start, end, now=None):
    """Signals for [start, end): away intervals, hours with walking, hourly steps and since when each exists."""
    from . import demo
    if demo.ON:
        return demo.phone_signals(start, end)
    text, _, _ = read("places")
    events = parse_places(text)
    away = [(s, min(e, end)) for s, e in away_intervals(events, now) if e > start and s < end]
    text, _, _ = read("steps")
    all_steps = parse_steps(text)
    steps = {h: v for h, v in all_steps.items() if start - HOUR < h < end}
    return {"away": away, "steps": steps, "moving": sorted(h for h, v in steps.items() if v >= MOVE_STEPS),
            "places_since": events[0][0] if events else None, "steps_since": min(all_steps) if all_steps else None}


def status():
    out = {"folder": str(paths.PHONELOG_SOURCES[0])}
    for kind in FILES:
        text, path, mtime = read(kind)
        items = parse_places(text) if kind == "places" else sorted(parse_steps(text).items())
        last = items[-1][0] if items else None
        out[kind] = {"found": path is not None, "path": str(path) if path else None, "entries": len(items),
                     "last": last.isoformat() if last else None,
                     "updated": datetime.fromtimestamp(mtime).astimezone().isoformat() if mtime else None}
    return out
