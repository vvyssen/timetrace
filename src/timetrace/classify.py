"""Turn raw ActivityWatch events into 领域 / 子领域 / 项目 / 评价 (domain / subdomain / project / evaluation)."""
import bisect
import collections
import contextlib
import datetime as dt
import functools
import json
import os
import plistlib
import re
import sqlite3
import struct
import time

from . import config, paths

TERMINALS = {"terminal", "iterm2", "ghostty", "warp", "alacritty", "kitty", "wezterm"}
BROWSERS = {"safari", "google chrome", "arc", "firefox", "microsoft edge", "dia", "brave browser", "opera", "vivaldi", "orion", "zen"}
EDITORS = {"code", "cursor", "visual studio code", "xcode", "pycharm", "intellij idea", "zed", "windsurf"}
APP_SUFFIXES = [
    "Google Chrome", "Mozilla Firefox", "Safari", "Microsoft Edge", "Arc", "Dia", "Brave",
    "Visual Studio Code", "Cursor", "Code", "Terminal", "iTerm2", "Ghostty", "Warp", "Obsidian",
    "Notion", "Slack", "Discord", "WeChat", "微信", "Finder", "Preview", "Adobe Acrobat", "Zotero",
    "Mathematica", "Wolfram", "Overleaf", "Texifier", "TeXstudio", "Xcode", "PyCharm", "IntelliJ IDEA",
]


def iso(ts):
    return dt.datetime.fromisoformat(ts)


def fmt_dur(sec):
    sec = int(round(sec))
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    if h:
        return f"{h}h{m:02d}m"
    if m:
        return f"{m}m{s:02d}s"
    return f"{s}s"


@functools.lru_cache(maxsize=50_000)  # the same few thousand titles come back all the time
def clean_title(t):
    t = t or ""
    t = re.sub(r"\s*[—–-]\s*\d+\s*[×x]\s*\d+\s*$", "", t)
    for s in APP_SUFFIXES:
        t = re.sub(rf"\s*[—–-]\s*{re.escape(s)}\s*$", "", t, flags=re.I)
    return re.sub(r"\s+", " ", t).strip(" —–-|")


@functools.lru_cache(maxsize=50_000)
def context_key(app, title):
    """A stable 'what was this window about' key: project dir for terminals, file for editors."""
    t = clean_title(title)
    a = (app or "").lower()
    if a in TERMINALS:
        parts = [p.strip() for p in re.split(r"\s*(?:—|–|\||◂|·)\s*", t) if p.strip()]
        p = parts[0] if parts else t
        p = p.rstrip("/").split("/")[-1]
        return p[:70] or "(untitled)"
    if a in EDITORS:
        parts = [p.strip() for p in re.split(r"\s*(?:—|–|\|)\s*", t) if p.strip()]
        return " / ".join(parts[:2])[:80] or "(untitled)"
    return t[:80] or "(untitled)"


def ios_name(bundle, title, cfg=None):
    cfg = cfg or config.get()
    if bundle in cfg["app_names"]:
        return cfg["app_names"][bundle]
    if title:  # App Store title, e.g. "淘宝-万能的淘宝！" -> "淘宝"
        head = re.split(r"\s+[-–—|:：]\s+|[-–—：]", title, maxsplit=1)[0].strip()
        return head or title
    return bundle


def _cls(domain, subdomain, project, evaluation, rule=None):
    return {"domain": domain, "subdomain": subdomain or "", "project": project,
            "evaluation": evaluation, "rule": rule}


def classify_ios(bundle, name, cfg=None):
    cfg = cfg or config.get()
    d = cfg["app_defaults"].get(bundle)
    u = cfg["uncategorized"]
    if d:
        return _cls(d.get("domain", u), d.get("subdomain", ""), d.get("project", name), d.get("evaluation", u), f"ios:{bundle}")
    return _cls(u, "", name, u)


ANY_TITLE = ("", ".", ".*")


_mcache = {"cfg": None, "hits": {}}


def _match(app, title, cfg):
    """First matching rule; memoized per config object (a new config dict means new rules)."""
    if _mcache["cfg"] is not cfg:
        _mcache.update(cfg=cfg, hits={})
    key = (app, title)
    if key not in _mcache["hits"]:
        if len(_mcache["hits"]) > 100_000:
            _mcache["hits"].clear()
        _mcache["hits"][key] = _match_uncached(app, title, cfg)
    return _mcache["hits"][key]


def _match_uncached(app, title, cfg):
    for r in cfg["mac_rules"]:
        apps = r.get("apps", [])
        if "*" not in apps and app not in apps:
            continue
        pat = r.get("title_re", "")
        # "." means "any title" (re.search(".", "") is None, so empty titles would otherwise fall through)
        if pat in ANY_TITLE or re.search(pat, title or "", re.I):
            return r
    return None


def _of_rule(r, app, cfg):
    u = cfg["uncategorized"]
    if r is None:
        return _cls(u, "", app, u)
    return _cls(r.get("domain", u), r.get("subdomain", ""), r.get("project", app), r.get("evaluation", u), r.get("name"))


def classify_mac(app, title, cfg=None):
    cfg = cfg or config.get()
    return _of_rule(_match(app, title, cfg), app, cfg)


# ---- opencode: a terminal titled just "OpenCode" hides the project; recover it from opencode's own
# session log (the directory whose session had message activity around that time). -------------
OPENCODE_GENERIC_RULE = "terminal-opencode-generic"
UNRESOLVED_RULES = {OPENCODE_GENERIC_RULE, "terminal-fallback", "shell-idle", None}
_oc = {"lo": None, "hi": None, "times": [], "dirs": []}


def _opencode_load(lo_ms, hi_ms):
    if _oc["lo"] is not None and _oc["lo"] <= lo_ms and hi_ms <= _oc["hi"]:
        return
    times, dirs = [], []
    if paths.OPENCODE_DB.exists():
        try:
            with contextlib.closing(sqlite3.connect(f"file:{paths.OPENCODE_DB}?mode=ro", uri=True, timeout=2)) as con:
                rows = con.execute(
                    "select m.time_created, s.directory from message m join session s on s.id = m.session_id "
                    "where m.time_created between ? and ? order by m.time_created", (lo_ms, hi_ms)).fetchall()
            times, dirs = [r[0] for r in rows], [r[1] for r in rows]
        except Exception:
            pass  # locked / schema change: leave the window unresolved
    _oc.update(lo=lo_ms, hi=hi_ms, times=times, dirs=dirs)


def opencode_prefetch(start, end, lead=1800, lag=900):
    """Load opencode's message times for a whole range at once (instead of growing it event by event)."""
    _opencode_load(int(start.timestamp() * 1000) - lead * 1000, int(end.timestamp() * 1000) + lag * 1000)


def opencode_dir_at(start, end, lead=1800, lag=900):
    """Directory of the busiest opencode session in [start-lead, end+lag] — wide, because reading a
    long answer can mean 10-20 minutes without a new message."""
    lo = int(start.timestamp() * 1000) - lead * 1000
    hi = int(end.timestamp() * 1000) + lag * 1000
    day = 86_400_000
    if _oc["lo"] is None or lo < _oc["lo"] or hi > _oc["hi"]:  # on a miss only: load ±2 days around the union
        _opencode_load(min(lo, _oc["lo"] or lo) - 2 * day, max(hi, _oc["hi"] or hi) + 2 * day)
    i, j = bisect.bisect_left(_oc["times"], lo), bisect.bisect_right(_oc["times"], hi)
    if i >= j:
        return None
    return collections.Counter(_oc["dirs"][i:j]).most_common(1)[0][0]


# ---- documents: a PDF or editor window shows only the file name. macOS keeps each app's recently
# opened files with full paths, so a rule can also match the folder (e.g. everything under ClientWork/).
DOC_PATH_RULE = "doc-path"
_docs = {"t": 0.0, "name": {}, "stem": {}, "saved": {}}


def bookmark_path(b):
    """The path inside a macOS bookmark blob ('book' header): the string array under key 0x1004."""
    if b[:4] != b"book":
        return None
    base = struct.unpack_from("<I", b, 12)[0]
    toc = base + struct.unpack_from("<I", b, base)[0]
    count = struct.unpack_from("<I", b, toc + 16)[0]
    for i in range(count):
        key, off, _ = struct.unpack_from("<III", b, toc + 20 + 12 * i)
        if key != 0x1004:
            continue
        n, typ = struct.unpack_from("<II", b, base + off)
        if typ != 0x0601:
            return None
        parts = []
        for j in range(n // 4):
            so = base + struct.unpack_from("<I", b, base + off + 8 + 4 * j)[0]
            sn = struct.unpack_from("<I", b, so)[0]
            parts.append(b[so + 8:so + 8 + sn].decode("utf-8"))
        return "/" + "/".join(parts)
    return None


def recent_docs():
    """File name -> path from every app's Open Recent list, or None when this process may not read
    them (macOS guards the folder: the launchd dashboard reads the helper's snapshot instead)."""
    try:
        files = sorted(f for f in os.listdir(paths.RECENT_DOCS) if ".sfl" in f)
    except FileNotFoundError:
        return {}
    except OSError:
        return None
    out = {}
    for f in files:
        try:
            objs = plistlib.loads((paths.RECENT_DOCS / f).read_bytes()).get("$objects", [])
        except Exception:
            continue
        for o in objs:
            try:
                p = isinstance(o, bytes) and bookmark_path(o)
            except Exception:  # struct.error / bad utf-8: skip one malformed bookmark
                p = None
            if p:
                out.setdefault(os.path.basename(p), p)
    return out


def _read_json(path):
    try:
        return json.loads(path.read_text())
    except Exception:
        return {}


def _load_docs(ttl=60):
    if time.time() - _docs["t"] < ttl:
        return
    _docs["saved"] = _read_json(paths.DOC_PATHS)  # re-read: the CLI and the dashboard both add to it
    recent = recent_docs()
    if recent is None:
        recent = _read_json(paths.RECENT_SNAPSHOT)
    name = {**_docs["saved"], **recent}  # what macOS lists now wins over what we remembered
    _docs.update(t=time.time(), name=name, stem={os.path.splitext(n)[0]: p for n, p in name.items()})


def _remember(name, path):
    """Keep a matched file: macOS lists only the last few files per app."""
    if _docs["saved"].get(name) == path:
        return
    saved = {**_read_json(paths.DOC_PATHS), name: path}
    _docs["saved"] = saved
    try:
        paths.DOC_PATHS.parent.mkdir(parents=True, exist_ok=True)
        tmp = paths.DOC_PATHS.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(saved, ensure_ascii=False, indent=0))
        os.replace(tmp, paths.DOC_PATHS)
    except OSError:
        pass


def doc_path(title):
    """Full path of the document a window title names ('x.pdf – Page 2 of 9', 'x - Locked'), or None."""
    t = (title or "").strip()
    if not t:
        return None
    _load_docs()
    for cand in dict.fromkeys((t, re.split(r"\s+[—–-]\s+", t)[0].strip())):
        p = _docs["name"].get(cand) or _docs["stem"].get(cand)
        if p:
            _remember(os.path.basename(p), p)
            return p
    return None


def classify_mac_at(app, title, start, end, cfg=None):
    cfg = cfg or config.get()
    r = _match(app, title, cfg)
    cls = _of_rule(r, app, cfg)
    if cls.get("rule") != OPENCODE_GENERIC_RULE:
        a = (app or "").lower()
        # only when nothing but an app-level fallback matched; browsers and terminals name pages, not files
        if (r is None or r.get("title_re", "") in ANY_TITLE) and a not in TERMINALS and a not in BROWSERS:
            p = doc_path(title)
            alt = classify_mac(app, f"{title} — {p}", cfg) if p else None
            if alt and alt["rule"] != cls["rule"]:
                return {**alt, "rule": f"{DOC_PATH_RULE}>{alt['rule']}"}
        return cls
    d = opencode_dir_at(start, end)
    if not d:
        return cls
    base = os.path.basename(d.rstrip("/")) or d
    alt = classify_mac(app, f"{base} — {d}", cfg)
    if alt.get("rule") in UNRESOLVED_RULES:
        return {**cls, "project": base}
    return {**alt, "rule": f"{OPENCODE_GENERIC_RULE}>{alt['rule']}"}


# ---- context: some windows never say what the work is (the Claude desktop app is always titled "Claude",
# a shell is titled with your user name). With `context_inherit` set, such intervals take the project that
# dominated the Mac in the minutes around them, so a chat about a paper counts as research. ----------------
CONTEXT_SUFFIX = "context"


def inherit_context(rows, cfg=None):
    """Reclassify intervals matched by the rules listed in cfg["context_inherit"]["rules"] from their
    neighbours on the same Mac: within window_minutes before and after, the (domain, subdomain) holding at
    least min_share of the qualifying seconds wins, with its biggest project. Neighbours qualify when their
    domain is in from_domains or their subdomain in from_subdomains (any categorized interval if neither is
    set) and they were not themselves matched by one of those rules. Without a clear majority nothing
    changes. rows: dicts as fetch_intervals builds them; mutated in place and returned."""
    cfg = cfg or config.get()
    ci = cfg.get("context_inherit") or {}
    rules = set(ci.get("rules") or [])
    if not rules or not rows:
        return rows
    win = dt.timedelta(minutes=float(ci.get("window_minutes", 20)))
    need = float(ci.get("min_share", 0.6))
    doms, subs = set(ci.get("from_domains") or []), set(ci.get("from_subdomains") or [])
    u = cfg.get("uncategorized")

    def donor(r):
        if r.get("rule") in rules:
            return False
        if doms or subs:
            return r.get("domain") in doms or r.get("subdomain") in subs
        return r.get("domain") not in (u, "", None)

    by_dev = collections.defaultdict(list)
    for r in rows:
        if r.get("source") == "mac":
            by_dev[r.get("device")].append(r)
    for items in by_dev.values():
        takers = [r for r in items if r.get("rule") in rules]
        if not takers:
            continue
        givers = sorted((r for r in items if donor(r)), key=lambda r: r["start"])
        if not givers:
            continue
        starts = [g["start"] for g in givers]
        longest = max(g["end"] - g["start"] for g in givers)
        fixed = []
        for r in takers:
            lo, hi = r["start"] - win, r["end"] + win
            i, j = bisect.bisect_left(starts, lo - longest), bisect.bisect_right(starts, hi)
            groups = collections.Counter()
            projects = collections.defaultdict(collections.Counter)
            for g in givers[i:j]:
                ov = (min(g["end"], hi) - max(g["start"], lo)).total_seconds()
                if ov <= 0:
                    continue
                key = (g.get("domain"), g.get("subdomain"))
                groups[key] += ov
                projects[key][(g.get("project"), g.get("evaluation"))] += ov
            if not groups:
                continue
            key, top = groups.most_common(1)[0]
            if top / sum(groups.values()) < need:
                continue
            (project, evaluation), _ = projects[key].most_common(1)[0]
            fixed.append((r, key, project, evaluation))
        for r, (domain, subdomain), project, evaluation in fixed:  # decide all first: takers never feed each other
            r.update(domain=domain, subdomain=subdomain, project=project, evaluation=evaluation,
                     rule=f"{r.get('rule')}>{CONTEXT_SUFFIX}")
    return rows


def apply_duration_rules(rows, cfg=None):
    """Re-evaluate whole sittings by how long they lasted (config `duration_rules`).

    A sitting = same source + device + project, consecutive intervals whose gaps are at most
    session_gap_seconds. If its wall-clock span exceeds a rule's over_minutes, every interval in it
    takes the rule's evaluation; shorter sittings keep their base evaluation. Mutates rows in place.
    """
    cfg = cfg or config.get()
    dur = cfg.get("duration_rules") or {}
    rules = dur.get("rules") or []
    if not rules:
        return rows
    gap = float(dur.get("session_gap_seconds", 300))
    rule_of = {}
    for rule in rules:
        for sd in rule.get("subdomains") or []:
            rule_of.setdefault(sd, rule)
    by_key = collections.defaultdict(list)
    for r in rows:
        if r.get("subdomain") in rule_of:
            by_key[(r.get("source"), r.get("device"), r.get("project"))].append(r)

    def flush(session):
        rule = rule_of[session[0]["subdomain"]]
        span = (max(x["end"] for x in session) - session[0]["start"]).total_seconds()
        if span > float(rule["over_minutes"]) * 60:
            for x in session:
                x["evaluation"] = rule["evaluation"]
                x["duration_rule"] = rule.get("name")

    for items in by_key.values():
        items.sort(key=lambda x: x["start"])
        session, end = [], None
        for x in items:
            if session and (x["start"] - end).total_seconds() > gap:
                flush(session)
                session, end = [], None
            session.append(x)
            end = x["end"] if end is None else max(end, x["end"])
        if session:
            flush(session)
    return rows


def afk_intervals(events):
    out = []
    for e in events:
        if (e.get("data") or {}).get("status") == "not-afk":
            s = iso(e["timestamp"])
            out.append((s, s + dt.timedelta(seconds=e.get("duration") or 0)))
    return out


def overlap_seconds(a, b, intervals):
    total = 0.0
    for s, e in intervals:
        lo, hi = max(a, s), min(b, e)
        if hi > lo:
            total += (hi - lo).total_seconds()
    return total


class Spans:
    """Sorted, merged (start, end) spans with fast overlap queries."""

    def __init__(self, intervals):
        merged = []
        for s, e in sorted(intervals):
            if merged and s <= merged[-1][1]:
                merged[-1][1] = max(merged[-1][1], e)
            else:
                merged.append([s, e])
        self.spans = merged
        self.ends = [e for _, e in merged]

    def __bool__(self):
        return bool(self.spans)

    def bridged(self, max_gap_seconds):
        """The same spans with every gap shorter than max_gap_seconds filled in — what an AFK
        timeout of that length would have reported (aw-watcher-afk dates AFK back to the last input)."""
        out = Spans([])
        for s, e in self.spans:
            if out.spans and (s - out.spans[-1][1]).total_seconds() < max_gap_seconds:
                out.spans[-1][1] = max(out.spans[-1][1], e)
            else:
                out.spans.append([s, e])
        out.ends = [e for _, e in out.spans]
        return out

    def overlap(self, a, b):
        total, i = 0.0, bisect.bisect_right(self.ends, a)
        while i < len(self.spans) and self.spans[i][0] < b:
            s, e = self.spans[i]
            total += (min(b, e) - max(a, s)).total_seconds()
            i += 1
        return total
