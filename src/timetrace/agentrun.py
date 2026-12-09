"""When a coding agent was working for you — Claude Code, Codex and opencode, read from their own local logs.

timetrace only sees the window in front. While an agent runs, the foreground can be anything (often a video
or a game while you wait), so intervals get an `agent` field: whether some agent was busy at that moment.

Only timestamps are read, never prompts or replies. Logs are append-only, so each file is parsed
incrementally: the cache keeps the byte offset and the turn still open at the end of it.
"""
import contextlib
import datetime as dt
import glob
import json
import os
import re
import sqlite3
import threading
import time

from . import config, paths

UTC = dt.timezone.utc
STEP_GAP = 15 * 60   # agent steps further apart than this (no new prompt in between) are separate runs
TAIL = 30            # seconds a model call keeps working after its request is logged
OPENCODE_GAP = 60    # opencode logs exact message times; join messages this close together
REFRESH_EVERY = 60   # re-scan logs at most this often per process
CACHE_VERSION = 1

_TS = re.compile(rb'"timestamp":"(\d{4}-\d\d-\d\dT[\d:.]+Z?)"')
_lock = threading.Lock()
_mem = {"at": 0.0, "spans": None}


def labels(cfg=None):
    """(running, idle) labels in the config's language."""
    zh = (cfg or config.get()).get("lang") == "zh"
    return ("Agent 在跑", "无 Agent") if zh else ("agent running", "no agent")


def enabled(cfg=None):
    return (cfg or config.get()).get("agent_activity", True) is not False


def _ts(raw):
    s = raw.decode() if isinstance(raw, bytes) else raw
    return dt.datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()


# ---- per-file parsers: feed lines, keep closed spans plus the run still open ------------------------

def _close(st):
    if st["cur"]:
        st["spans"].append([st["cur"][0], st["cur"][1] + TAIL])
        st["cur"] = None


def _work(st, t):
    cur = st["cur"]
    if cur and t - cur[1] <= STEP_GAP and not st["prompted"]:
        cur[1] = max(cur[1], t)
    else:
        _close(st)
        st["cur"] = [st["prompt_at"] if st["prompted"] and st["prompt_at"] else t, t]
    st["prompted"] = False


def _prompt(st, t):
    _close(st)  # the agent had stopped and was waiting for you
    st["prompted"], st["prompt_at"] = True, t


def _claude_line(st, line):
    # every model call is logged as {"type":"api-request",...,"timestamp":...}; cheap to spot without json
    if line.startswith(b'{"type":"api-request"'):
        m = _TS.search(line, 0, 400)
        if m:
            _work(st, _ts(m.group(1)))
        return
    head = line[:1500]
    if b'"type":"user"' in head and b'"tool_result"' not in head and b'"isMeta":true' not in line \
            and b'"kind":"task-notification"' not in line and b'"kind":"peer"' not in line:
        m = None
        for m in _TS.finditer(line):  # top-level key; nested ones would be escaped inside the message text
            pass
        if m:
            _prompt(st, _ts(m.group(1)))


def _codex_line(st, line):
    if not line.startswith(b'{"timestamp":"'):
        return
    m = _TS.match(line, 1)
    if not m:
        return
    t = _ts(m.group(1))
    if b'"task_started"' in line:
        _close(st)
        st["cur"] = [t, t]
    elif b'"task_complete"' in line:
        if st["cur"]:
            st["cur"][1] = t
            st["spans"].append([st["cur"][0], t])
            st["cur"] = None
    elif st["cur"] and b'"user_message"' not in line:
        st["cur"][1] = max(st["cur"][1], t)


def _scan_file(path, parse, entry):
    """Parse what was appended since the last scan. Returns the updated cache entry."""
    try:
        size, mtime = os.path.getsize(path), os.path.getmtime(path)
    except OSError:
        return None
    if entry and entry["size"] == size and entry["mtime"] == mtime:
        return entry
    if not entry or size < entry["offset"]:  # new or rewritten
        entry = {"offset": 0, "spans": [], "cur": None, "prompted": False, "prompt_at": None}
    st = dict(entry, spans=list(entry["spans"]))
    with open(path, "rb") as f:
        f.seek(st["offset"])
        data = f.read()
    end = data.rfind(b"\n") + 1  # a half-written last line waits for the next scan
    for line in data[:end].split(b"\n"):
        if line:
            parse(st, line)
    st.update(offset=st["offset"] + end, size=size, mtime=mtime)
    return st


def _file_spans(e, now):
    out = list(e["spans"])
    if e["cur"]:
        # still open: it ends at its last step (plus the tail); a step this recent may be a long tool call in progress
        end = e["cur"][1] + TAIL
        if 0 <= now - e["cur"][1] < STEP_GAP and not e["prompted"]:
            end = max(end, now)
        out.append([e["cur"][0], end])
    return out


def _opencode_spans(since):
    db = paths.OPENCODE_DB
    if not os.path.exists(db):
        return []
    try:
        with contextlib.closing(sqlite3.connect(f"file:{db}?mode=ro", uri=True, timeout=2)) as con:
            rows = con.execute(
                "select json_extract(data,'$.time.created'), json_extract(data,'$.time.completed') from message "
                "where json_extract(data,'$.role')='assistant' and time_created >= ? order by time_created",
                (int(since * 1000),)).fetchall()
    except sqlite3.Error:
        return []
    out = []
    for c, d in rows:
        if not c:
            continue
        s, e = c / 1000, (d or c) / 1000
        if out and s - out[-1][1] <= OPENCODE_GAP:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return out


def _sources():
    claude = glob.glob(str(paths.CLAUDE_PROJECTS / "**" / "*.jsonl"), recursive=True)
    codex = glob.glob(str(paths.CODEX_SESSIONS / "**" / "*.jsonl"), recursive=True)
    return [(p, "claude", _claude_line) for p in claude] + [(p, "codex", _codex_line) for p in codex]


def _load_cache():
    try:
        with open(paths.AGENT_CACHE) as f:
            c = json.load(f)
        if c.get("v") == CACHE_VERSION:
            return c
    except (OSError, ValueError):
        pass
    return {"v": CACHE_VERSION, "files": {}}


def _save_cache(c):
    tmp = f"{paths.AGENT_CACHE}.tmp"
    try:
        paths.AGENT_CACHE.parent.mkdir(parents=True, exist_ok=True)
        with open(tmp, "w") as f:
            json.dump(c, f, separators=(",", ":"))
        os.replace(tmp, paths.AGENT_CACHE)
    except OSError:
        pass


def busy_spans(since):
    """Merged [start, end] epoch-second spans, from `since` on, when any agent was working."""
    now = time.time()
    with _lock:
        mem = _mem["spans"]
        if mem is not None and now - _mem["at"] < REFRESH_EVERY and _mem["since"] <= since:
            return [s for s in mem if s[1] >= since]
        cache = _load_cache()
        files, changed, spans = cache["files"], False, []
        for path, _kind, parse in _sources():
            try:
                if os.path.getmtime(path) < since:  # nothing in range was written after this
                    continue
            except OSError:
                continue
            old = files.get(path)
            new = _scan_file(path, parse, old)
            if new is None:
                continue
            if new is not old:
                files[path], changed = new, True
            spans += _file_spans(new, now)
        for p in [p for p in files if not os.path.exists(p)]:
            del files[p]
            changed = True
        if changed:
            _save_cache(cache)
        spans += _opencode_spans(since)
        merged = []
        for s, e in sorted(x for x in spans if x[1] >= since):
            if merged and s <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], e)
            else:
                merged.append([s, e])
        _mem.update(at=now, since=since, spans=merged)
        return merged


def mark(rows, start, cfg=None):
    """Set `agent` on every row, splitting rows that straddle the start or end of an agent run.
    Seconds are shared out by wall-clock length (Mac rows are already trimmed by AFK)."""
    cfg = cfg or config.get()
    on, off = labels(cfg)
    if not enabled(cfg) or not rows:
        for r in rows:
            r["agent"] = off
        return rows
    spans = busy_spans(start.timestamp() - STEP_GAP)
    if not spans:
        for r in rows:
            r["agent"] = off
        return rows
    import bisect
    ends = [e for _, e in spans]
    out = []
    for r in rows:
        a, b = r["start"].timestamp(), r["end"].timestamp()
        i = bisect.bisect_right(ends, a)
        cuts, t = [], a
        while i < len(spans) and spans[i][0] < b:
            s, e = spans[i]
            if s > t:
                cuts.append((t, s, off))
            cuts.append((max(t, s), min(b, e), on))
            t = min(b, e)
            i += 1
        if not cuts:
            r["agent"] = off
            out.append(r)
            continue
        if t < b:
            cuts.append((t, b, off))
        wall = b - a
        for s, e, lab in cuts:
            if e <= s:
                continue
            if len(cuts) == 1:
                r["agent"] = lab
                out.append(r)
                break
            piece = dict(r, agent=lab, start=dt.datetime.fromtimestamp(s, UTC), end=dt.datetime.fromtimestamp(e, UTC),
                         seconds=r["seconds"] * (e - s) / wall if wall > 0 else 0.0)
            out.append(piece)
    return out
