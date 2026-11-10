"""Rhythm: when you got up and fell asleep, deep focus, and phone pickups — per waking day.

Totals elsewhere stay on calendar days. Here a day runs from getting up to falling asleep, which is
often after midnight. Nothing is tied to the clock: sleep is read from device use on every device
(Mac input, iPhone/iPad Screen Time), so a schedule that shifts — late nights, an afternoon sleep
after an all-nighter — shows up as it is.

- A *quiet stretch* is a pause of at least QUIET with no use on any device. A brief use between two
  quiet stretches (switching off an alarm, checking the time) is a brief waking, not getting up.
- The *main sleep* is a quiet stretch (brief wakings included) of at least MAIN_SLEEP. Two main
  sleeps are at least SLEEP_APART apart, midpoint to midpoint; when two candidates are closer, the
  longer one wins and the other is just a quiet stretch inside the day (a nap, an outing).
- A *waking day* runs from the end of one main sleep to the start of the next. Without a main sleep
  (an all-nighter) it simply runs on.
- When the iPhone logs leaving / arriving home and hourly steps (phonelog.py), time away from home and
  whole hours with walking inside a quiet stretch split it: being out is not being asleep. The edges of
  a sleep still come from device use.
"""
import bisect
import collections
import statistics
from datetime import datetime, timedelta

from . import config, intervals as I, phonelog

LOCAL = I.LOCAL
QUIET = 30 * 60          # a pause this long on every device is a quiet stretch
BRIEF_ACTIVE = 3 * 60    # a use this short between two quiet stretches is a brief waking ...
BRIEF_SPAN = 15 * 60     # ... as long as it is also over within this
MAIN_SLEEP = 3 * 3600    # shortest quiet stretch that counts as sleep
SLEEP_APART = 14 * 3600  # main sleeps closer than this (midpoint to midpoint): the longer one wins
MARGIN = timedelta(hours=36)  # read this much around the range, to see the sleeps that bound it
PICKUP_GAP = 60          # iPhone/iPad use with pauses up to this is one pickup
SHORT_CHECK = 30         # a pickup shorter than this is a quick check
WORK_LEAD = 120          # a pickup this soon after Mac work interrupts it
RETURN_MAX = 3600        # back at work later than this (or never): did not return
FOCUS_MIN = 25 * 60      # a focus block needs this much time on one thing, with no break (other apps, the
                         # phone, nothing) longer than the user's "one sitting" gap (duration_rules.session_gap_seconds)
MID_MIN = 10 * 60        # work in stretches shorter than this counts as fragmented
FOCUS_ROLES = ("create", "grow")
BASE_DAYS = 30           # comparisons: medians over the 7 and 30 finished waking days before
BIN_HOURS = 2            # periods counted from getting up: 0–2 h, 2–4 h, …
CLOCK = [("night", 0, 6), ("morning", 6, 12), ("afternoon", 12, 18), ("evening", 18, 24)]  # by the clock, within the waking day
METRICS = ("bed_min", "wake_min", "sleep_min", "slept", "awake", "focus", "focus_count", "longest", "work", "short", "pickups",
           "quick", "at_work", "back", "out", "steps")
MAC_METRICS = ("focus", "focus_count", "longest", "work", "short", "at_work", "back")  # need the Mac to have been tracked
IOS_METRICS = ("pickups", "quick")                                                  # need iPhone/iPad Screen Time


def union(spans):
    """(start, end) pairs -> sorted, disjoint [start, end] lists."""
    out = []
    for s, e in sorted(spans):
        if out and s <= out[-1][1]:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return out


# ---- sleep --------------------------------------------------------------------------------------
def clusters(rows):
    """Use of any device, joined while the pauses stay shorter than QUIET."""
    out = []
    for r in sorted(rows, key=lambda r: r["start"]):
        if out and (r["start"] - out[-1]["end"]).total_seconds() < QUIET:
            c = out[-1]
            if r["end"] > c["end"]:
                c["end"], c["last_app"] = r["end"], r["app"]
            c["active"] += r["seconds"]
            c["apps"][r["app"]] += r["seconds"]
        else:
            out.append({"start": r["start"], "end": r["end"], "active": r["seconds"], "first_app": r["app"],
                        "last_app": r["app"], "apps": collections.Counter({r["app"]: r["seconds"]})})
    return out


def _brief(c):
    return not c.get("signal") and c["active"] <= BRIEF_ACTIVE and (c["end"] - c["start"]).total_seconds() <= BRIEF_SPAN


def _with_signals(cl, away, moving):
    """Add 'awake' stretches the devices did not see: time away from home (its times are exact), and hours
    of walking well inside a quiet stretch — at least QUIET from any device use, so steps taken while
    getting up or going to bed never move the edges of a sleep, which stay with real device use."""
    if not (away or moving):
        return cl
    extra = []
    for a, b in zip(cl, cl[1:]):
        gs, ge = a["end"], b["start"]
        if (ge - gs).total_seconds() < QUIET:
            continue
        spans = [(max(s, gs), min(e, ge), "away") for s, e in away if s < ge and e > gs]
        margin = timedelta(seconds=QUIET)
        spans += [(h, h + phonelog.HOUR, "moving") for h in moving if h >= gs + margin and h + phonelog.HOUR + margin <= ge]
        for s, e, kind in spans:
            extra.append({"start": s, "end": e, "active": (e - s).total_seconds(), "first_app": kind, "last_app": kind,
                          "apps": collections.Counter({kind: (e - s).total_seconds()}), "signal": kind})
    return sorted(cl + extra, key=lambda c: c["start"])


def find_sleeps(rows, away=(), moving=()):
    """Main sleeps, oldest first: {start, end, before, after, wakings} (before/after: the clusters around it).
    away: [(start, end)] away from home; moving: [hour start] with walking (see phonelog)."""
    cl = _with_signals(clusters(rows), away, moving)
    cands, i = [], 0
    while i < len(cl) - 1:
        j, wakings = i + 1, []
        while j < len(cl) - 1 and _brief(cl[j]):
            wakings.append(cl[j])
            j += 1
        cands.append({"start": cl[i]["end"], "end": cl[j]["start"], "before": cl[i], "after": cl[j], "wakings": wakings})
        i = j
    mid = lambda c: c["start"] + (c["end"] - c["start"]) / 2
    chosen = []
    for c in sorted(cands, key=lambda c: c["end"] - c["start"], reverse=True):
        if (c["end"] - c["start"]).total_seconds() < MAIN_SLEEP:
            break
        if all(abs((mid(c) - mid(k)).total_seconds()) >= SLEEP_APART for k in chosen):
            chosen.append(c)
    return sorted(chosen, key=lambda c: c["start"])


# ---- phone pickups and interruptions ------------------------------------------------------------
def pickups(rows):
    """iPhone/iPad use, one entry per pickup: {start, end, active, app (opened first), device}."""
    by_dev = collections.defaultdict(list)
    for r in rows:
        if r["source"] == "ios":
            by_dev[r["device"]].append(r)
    out = []
    for items in by_dev.values():
        cur = None
        for r in sorted(items, key=lambda r: r["start"]):
            if cur and (r["start"] - cur["end"]).total_seconds() <= PICKUP_GAP:
                cur["end"] = max(cur["end"], r["end"])
                cur["active"] += r["seconds"]
            else:
                cur = {"start": r["start"], "end": r["end"], "active": r["seconds"], "app": r["app"], "device": r["device"]}
                out.append(cur)
    return sorted(out, key=lambda p: p["start"])


def mark_interruptions(pks, rows, roles):
    """Flag pickups that start during (or right after) Mac work, and time how long until work resumes."""
    work = union((r["start"], r["end"]) for r in rows if r["source"] == "mac" and roles.get(r["evaluation"]) in FOCUS_ROLES)
    starts = [w[0] for w in work]
    for p in pks:
        i = bisect.bisect_right(starts, p["start"]) - 1
        p["at_work"] = i >= 0 and (p["start"] - work[i][1]).total_seconds() <= WORK_LEAD
        p["back"] = None
        if not p["at_work"]:
            continue
        j = bisect.bisect_right(starts, p["end"]) - 1
        back = p["end"] if j >= 0 and work[j][1] >= p["end"] else (work[j + 1][0] if j + 1 < len(work) else None)
        if back is not None and (back - p["start"]).total_seconds() <= RETURN_MAX:
            p["back"] = (back - p["start"]).total_seconds()
    return pks


# ---- deep focus ---------------------------------------------------------------------------------
def _focus_key(r):
    return (r["domain"], r["subdomain"], "") if r["subdomain"] else (r["domain"], "", r["project"] or r["app"])


def _subtract(pieces, holes):
    """Cut the holes (sorted, disjoint) out of (start, end, row) pieces."""
    hs = [h[0] for h in holes]
    out = []
    for s, e, r in pieces:
        cur, i = s, max(0, bisect.bisect_right(hs, s) - 1)
        while i < len(holes) and holes[i][0] < e and cur < e:
            a, b = holes[i]
            if b > cur:
                if a > cur:
                    out.append((cur, a, r))
                cur = b
            i += 1
        if cur < e:
            out.append((cur, e, r))
    return out


def focus_stretches(rows, roles, max_break=300):
    """Uninterrupted stretches on one thing (one subdomain, or one project without a subdomain) in Create/Grow.

    Anything else in between — other apps, picking up the phone, nothing — ends a stretch once it lasts
    longer than max_break. Phone use overlapping Mac work counts as a break too: you can't look at both.
    Stretches of FOCUS_MIN or more are deep-focus blocks.
    """
    by_key = collections.defaultdict(list)
    for r in rows:
        if roles.get(r["evaluation"]) in FOCUS_ROLES and r["end"] > r["start"]:
            by_key[_focus_key(r)].append(r)
    ios = [r for r in rows if r["source"] == "ios"]
    blocks = []
    for key, items in by_key.items():
        mine = {id(r) for r in items}
        holes = union((r["start"], r["end"]) for r in ios if id(r) not in mine)
        cur = None
        for s, e, r in _subtract(sorted(((r["start"], r["end"], r) for r in items), key=lambda x: x[0]), holes):
            if cur and (s - cur["end"]).total_seconds() <= max_break:
                cur["active"] += max(0.0, (e - max(s, cur["end"])).total_seconds())
                cur["end"] = max(cur["end"], e)
            else:
                cur = {"start": s, "end": e, "active": (e - s).total_seconds(), "domain": key[0], "subdomain": key[1],
                       "projects": collections.Counter(), "evals": collections.Counter()}
                blocks.append(cur)
            cur["projects"][r["project"] or r["app"]] += (e - s).total_seconds()
            cur["evals"][r["evaluation"]] += (e - s).total_seconds()
    out = [{"start": b["start"], "end": b["end"], "seconds": b["active"], "domain": b["domain"], "subdomain": b["subdomain"],
            "project": b["projects"].most_common(1)[0][0], "evaluation": b["evals"].most_common(1)[0][0]}
           for b in blocks]
    return sorted(out, key=lambda b: b["start"])


# ---- per waking day -----------------------------------------------------------------------------
def _iso(t):
    return t.astimezone(LOCAL).isoformat() if t else None


def _minutes_from(t, day0):
    return round((t - day0).total_seconds() / 60, 1)


def _outside(sig, wake, stop):
    """Trips away from home and steps during the waking day; None where the phone was not logging yet."""
    out = steps = None
    if sig.get("places_since") and sig["places_since"] < stop:
        trips = [(max(s, wake), min(e, stop)) for s, e in sig["away"] if s < stop and e > wake]
        out = {"seconds": round(sum((e - s).total_seconds() for s, e in trips)), "count": len(trips),
               "trips": [{"leave": _iso(s), "arrive": _iso(e)} for s, e in trips]}
    if sig.get("steps_since") and sig["steps_since"] < stop:
        total = 0.0
        for h, v in sig["steps"].items():  # an hour that straddles getting up / falling asleep counts in part
            part = (min(h + phonelog.HOUR, stop) - max(h, wake)).total_seconds()
            if part > 0:
                total += v * part / 3600
        steps = round(total)
    return out, steps


def _windows(wake, stop, asleep):
    """The day's periods: (kind, key, start, end). 'wake': 2-hour steps from getting up, plus the last hour
    before falling asleep ('pre'); 'clock': night / morning / afternoon / evening, clipped to the waking day
    (so 02:00 after a late night belongs to the day before, like the person does)."""
    out, k = [], 0
    while k < 12 and wake + timedelta(hours=k * BIN_HOURS) < stop:
        a = wake + timedelta(hours=k * BIN_HOURS)
        out.append(("wake", f"{k * BIN_HOURS}-{(k + 1) * BIN_HOURS}", a, min(stop, a + timedelta(hours=BIN_HOURS))))
        k += 1
    if asleep:
        out.append(("wake", "pre", max(wake, stop - timedelta(hours=1)), stop))
    d = wake.astimezone(LOCAL).replace(hour=0, minute=0, second=0, microsecond=0)
    while d < stop:
        for key, h0, h1 in CLOCK:
            a, b = max(wake, d + timedelta(hours=h0)), min(stop, d + timedelta(hours=h1))
            if b > a:
                out.append(("clock", key, a, b))
        d += timedelta(days=1)
    return out


def _periods(wake, stop, asleep, rows, starts, pks, blocks):
    """Per period: span, seconds per evaluation, deep-focus seconds and pickups."""
    lo = bisect.bisect_left(starts, wake - timedelta(hours=12))
    hi = bisect.bisect_left(starts, stop)
    near = rows[lo:hi]
    acc = {"wake": collections.OrderedDict(), "clock": collections.OrderedDict()}
    for kind, key, a, b in _windows(wake, stop, asleep):
        p = acc[kind].setdefault(key, {"key": key, "start": a, "end": b, "span": 0.0, "evals": collections.Counter(), "focus": 0.0, "pickups": 0})
        p["end"] = max(p["end"], b)
        p["span"] += (b - a).total_seconds()
        for r in near:
            s, e = max(r["start"], a), min(r["end"], b)
            span = (r["end"] - r["start"]).total_seconds()
            if e > s and span > 0:
                p["evals"][r["evaluation"]] += r["seconds"] * (e - s).total_seconds() / span
        for x in blocks:  # the block's focused time (not its span, which includes the short breaks), shared out by overlap
            ov, span = (min(x["end"], b) - max(x["start"], a)).total_seconds(), (x["end"] - x["start"]).total_seconds()
            if ov > 0 and span > 0:
                p["focus"] += x["seconds"] * ov / span
        p["pickups"] += sum(1 for x in pks if a <= x["start"] < b)
    return {kind: [{**p, "start": _iso(p["start"]), "end": _iso(p["end"]), "span": round(p["span"]),
                    "evals": {k: round(v) for k, v in p["evals"].items() if v >= 1}, "focus": round(p["focus"])}
                   for p in v.values()] for kind, v in acc.items()}


def _day(prev, nxt, pks, stretches, data_end, live, sig, rows=None, starts=None):
    wake = prev["end"]
    stop = nxt["start"] if nxt else data_end
    out, steps = _outside(sig, wake, stop)
    inside = lambda t: wake <= t < stop
    dp = [p for p in pks if inside(p["start"])]
    ds = [b for b in stretches if inside(b["start"])]
    db = [b for b in ds if b["seconds"] >= FOCUS_MIN]
    at_work = [p for p in dp if p["at_work"]]
    backs = [p["back"] for p in at_work if p["back"] is not None]
    day0 = wake.astimezone(LOCAL).replace(hour=0, minute=0, second=0, microsecond=0)
    return {
        "date": day0.date().isoformat(),
        "wake": _iso(wake), "sleep": _iso(nxt["start"]) if nxt else None, "ongoing": nxt is None and live,
        "wake_min": _minutes_from(wake, day0), "sleep_min": _minutes_from(nxt["start"], day0) if nxt else None,
        "bed_min": _minutes_from(prev["start"], day0),  # fell asleep the night before, on the same clock (often negative)
        "fell_asleep": _iso(prev["start"]), "slept": round((prev["end"] - prev["start"]).total_seconds()),
        "wakings": [{"time": _iso(w["start"]), "app": w["apps"].most_common(1)[0][0]} for w in prev["wakings"]],
        "first_app": None if prev["after"].get("signal") else prev["after"]["first_app"],
        "last_app": nxt["before"]["last_app"] if nxt and not nxt["before"].get("signal") else None,
        "out": out, "steps": steps,
        "awake": round((stop - wake).total_seconds()),
        "focus": {"seconds": round(sum(b["seconds"] for b in db)), "count": len(db),
                  "longest": round(max((b["seconds"] for b in ds), default=0)),
                  "work": round(sum(b["seconds"] for b in ds)),  # all Create/Grow time, phone overlaps taken out
                  "mid": round(sum(b["seconds"] for b in ds if MID_MIN <= b["seconds"] < FOCUS_MIN)),
                  "short": round(sum(b["seconds"] for b in ds if b["seconds"] < MID_MIN)),
                  "blocks": [{**b, "start": _iso(b["start"]), "end": _iso(b["end"]), "seconds": round(b["seconds"])} for b in db]},
        "pickups": {"count": len(dp), "short": sum(p["active"] < SHORT_CHECK for p in dp),
                    "median": round(statistics.median(p["active"] for p in dp)) if dp else None,
                    "first_apps": collections.Counter(p["app"] for p in dp).most_common(5),
                    "at_work": len(at_work), "returned": len(backs), "not_returned": len(at_work) - len(backs),
                    "back_median": round(statistics.median(backs)) if backs else None, "_backs": backs},
        "periods": _periods(wake, stop, nxt is not None, rows, starts, dp, db) if rows is not None else None,
    }


def _timeline(rows, starts, a, b):
    """Stretches of use in [a, b] per device kind, joined across short gaps: [{lane, start, end, evaluation, app, project}]."""
    lo, hi = bisect.bisect_left(starts, a - timedelta(hours=12)), bisect.bisect_left(starts, b)
    near = [r for r in rows[lo:hi] if r["end"] > a and r["seconds"] >= 5]
    out = []
    kind = lambda r: r.get("kind") or ("Mac" if r["source"] == "mac" else "iPhone")
    for r in I.merge_timeline([{**r, "device": kind(r), "kind": kind(r)} for r in near], 60):
        s, e = max(r["start"], a), min(r["end"], b)
        if (e - s).total_seconds() >= 20:
            out.append({"lane": r["kind"], "start": _iso(s), "end": _iso(e), "evaluation": r["evaluation"],
                        "app": r["app"], "project": r["project"], "domain": r["domain"], "subdomain": r["subdomain"]})
    return out


def _metrics(d, tracked):
    """The numbers a day is compared on (None where not known: a device not tracked yet is not 'zero')."""
    f, p = d["focus"], d["pickups"]
    m = {"bed_min": d["bed_min"], "wake_min": d["wake_min"], "sleep_min": d["sleep_min"], "slept": d["slept"], "awake": d["awake"] if d["sleep"] else None,
            "focus": f["seconds"], "focus_count": f["count"], "longest": f["longest"], "work": f["work"], "short": f["short"],
            "pickups": p["count"], "quick": p["short"], "at_work": p["at_work"], "back": p["back_median"],
            "out": d["out"]["seconds"] if d["out"] else None, "steps": d["steps"]}
    for source, keys in (("mac", MAC_METRICS), ("ios", IOS_METRICS)):
        if tracked.get(source) is None or datetime.fromisoformat(d["wake"]) < tracked[source]:
            for k in keys:
                m[k] = None
    return m


def _median(xs):
    xs = [x for x in xs if x is not None]
    return round(statistics.median(xs), 1) if xs else None


def _baseline(days):
    """Medians over the given finished days: per metric (each over the days it is known for), and per period
    (over the days every device was already tracked, and only those that had that period)."""
    full = [d for d in days if d["_full"]]
    out = {"n": len(days), "n_full": len(full), "metrics": {m: _median([d["_m"][m] for d in days]) for m in METRICS},
           "known": {m: sum(d["_m"][m] is not None for d in days) for m in METRICS}, "periods": {}}
    for kind in ("wake", "clock"):
        keys = collections.OrderedDict()
        for d in full:
            for p in (d.get("periods") or {}).get(kind, []):
                keys.setdefault(p["key"], []).append(p)
        out["periods"][kind] = {k: {"n": len(ps), "span": _median([p["span"] for p in ps]), "focus": _median([p["focus"] for p in ps]),
                                    "pickups": _median([p["pickups"] for p in ps]),
                                    "evals": {e: _median([p["evals"].get(e, 0) for p in ps]) for e in {e for p in ps for e in p["evals"]}}}
                                for k, ps in keys.items()}
    return out


def _summary(days):
    done = [d for d in days if d["sleep"]]  # the day still going on would pull every average down
    whole = [d for d in days if not d["ongoing"]]
    med = lambda xs: round(statistics.median(xs), 1) if xs else None
    avg = lambda xs: round(sum(xs) / len(xs), 1) if xs else None
    backs = [b for d in whole for b in d["pickups"]["_backs"]]
    return {
        "days": len(days), "complete": len(done),
        "wake_min": med([d["wake_min"] for d in days]), "sleep_min": med([d["sleep_min"] for d in done]),
        "slept": med([d["slept"] for d in days]), "awake": med([d["awake"] for d in done]),
        "focus": avg([d["focus"]["seconds"] for d in whole]), "focus_blocks": avg([d["focus"]["count"] for d in whole]),
        "work": avg([d["focus"]["work"] for d in whole]), "work_mid": avg([d["focus"]["mid"] for d in whole]),
        "work_short": avg([d["focus"]["short"] for d in whole]),
        "pickups": avg([d["pickups"]["count"] for d in whole]), "short": avg([d["pickups"]["short"] for d in whole]),
        "at_work": avg([d["pickups"]["at_work"] for d in whole]),
        "back_median": round(statistics.median(backs)) if backs else None,
        "not_returned": sum(d["pickups"]["not_returned"] for d in whole),
        "out": avg([d["out"]["seconds"] for d in whole if d["out"]]), "outings": avg([d["out"]["count"] for d in whole if d["out"]]),
        "steps": avg([d["steps"] for d in whole if d["steps"] is not None]),
    }


def analyze(start, end, cfg=None, now=None, baseline=True, timeline=None):
    """Waking days that began in [start, end) — or, if none did (an all-nighter, or still up since
    yesterday), the ones that overlap it. Always reads every device: sleep and interruptions are
    about the person, not one device. With baseline, also the medians of the 7 and 30 finished waking
    days before (to compare with); timeline (default: when one day is asked for) adds that day's
    stretches of use from falling asleep the night before to falling asleep again."""
    cfg = cfg or config.get()
    now = now or datetime.now(LOCAL)
    data_end = min(end + MARGIN, now)
    first = start - MARGIN - (timedelta(days=BASE_DAYS + 1) if baseline else timedelta(0))
    rows = sorted((r for r in I.fetch_intervals(first, data_end, "all", cfg) if r["seconds"] > 0), key=lambda r: r["start"])
    starts = [r["start"] for r in rows]
    roles = cfg.get("evaluation_roles") or {}
    sig = phonelog.load(first, data_end, now)
    sleeps = find_sleeps(rows, sig["away"], sig["moving"])
    pks = mark_interruptions(pickups(rows), rows, roles)
    max_break = float((cfg.get("duration_rules") or {}).get("session_gap_seconds", 300))
    stretches = focus_stretches(rows, roles, max_break)
    live = data_end >= now - timedelta(minutes=1)
    pairs = [(s, sleeps[k + 1] if k + 1 < len(sleeps) else None) for k, s in enumerate(sleeps)]
    pick = [p for p in pairs if start <= p[0]["end"] < end]
    if not pick:
        pick = [p for p in pairs if p[0]["end"] < end and (p[1]["start"] if p[1] else data_end) > start]
    tracked = {}  # since when each kind of device has data (start of the window if before it)
    for r in rows:
        tracked.setdefault(r["source"], r["start"] - timedelta(days=1))
    days = [_day(prev, nxt, pks, stretches, data_end, live, sig, rows, starts) for prev, nxt in pick]
    full = lambda d: all(datetime.fromisoformat(d["wake"]) >= t for t in tracked.values())
    for d in days:
        d["_m"], d["_full"] = _metrics(d, tracked), full(d)
    summary = _summary(days)
    base = None
    if baseline and pick:
        before = [_day(prev, nxt, pks, stretches, data_end, live, sig, rows, starts)
                  for prev, nxt in pairs if nxt is not None and prev["end"] < pick[0][0]["end"]][-BASE_DAYS:]
        for d in before:
            d["_m"], d["_full"] = _metrics(d, tracked), full(d)
        base = {"b7": _baseline(before[-7:]), "b30": _baseline(before),
                "selected": _baseline([d for d in days if d["sleep"]]),  # the range's own medians (finished days)
                "history": [{"date": d["date"], **{m: d["_m"][m] for m in METRICS}} for d in before],  # day by day, oldest first
                "metrics": {m: _median([d["_m"][m] for d in days if not d["ongoing"] or m in ("wake_min", "slept")]) for m in METRICS}}
    if timeline if timeline is not None else len(days) == 1:
        for d in days:
            d["timeline"] = _timeline(rows, starts, datetime.fromisoformat(d["fell_asleep"]),
                                      datetime.fromisoformat(d["sleep"]) if d["sleep"] else data_end)
    for d in days:
        d["pickups"].pop("_backs")
        d["metrics"], d["complete_data"] = d.pop("_m"), d.pop("_full")
    return {"range": {"start": _iso(start), "end": _iso(end)}, "days": days, "summary": summary, "baseline": base,
            "settings": {"quiet": QUIET, "brief_active": BRIEF_ACTIVE, "main_sleep": MAIN_SLEEP, "pickup_gap": PICKUP_GAP,
                         "short_check": SHORT_CHECK, "work_lead": WORK_LEAD, "return_max": RETURN_MAX,
                         "focus_min": FOCUS_MIN, "mid_min": MID_MIN, "focus_break": max_break,
                         "move_steps": phonelog.MOVE_STEPS},
            "signals": {"places": sig["places_since"] is not None, "steps": sig["steps_since"] is not None,
                        "places_since": _iso(sig["places_since"]), "steps_since": _iso(sig["steps_since"])},
            "generated_at": _iso(now)}
