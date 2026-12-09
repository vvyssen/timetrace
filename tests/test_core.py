"""Core behaviour without ActivityWatch: config generation, classification, duration rules, tagging."""
import datetime as dt
import importlib
import sqlite3
import time

import pytest
import yaml


@pytest.fixture()
def tt(tmp_path, monkeypatch):
    monkeypatch.setenv("TIMETRACE_HOME", str(tmp_path / "home"))
    import timetrace.paths as paths
    importlib.reload(paths)
    import timetrace.settings as settings
    import timetrace.config as config
    import timetrace.classify as classify
    import timetrace.onboarding as onboarding
    for m in (settings, config, classify, onboarding):
        importlib.reload(m)
    monkeypatch.setattr(settings, "system_lang", lambda: "zh")
    monkeypatch.setattr(paths, "OPENCODE_DB", tmp_path / "opencode.db")
    monkeypatch.setattr(paths, "RECENT_DOCS", tmp_path / "recent")
    monkeypatch.setattr(paths, "PHONELOG_SOURCES", [tmp_path / "icloud" / "timetrace"])  # never the real iCloud Drive
    monkeypatch.setattr(paths, "CLAUDE_PROJECTS", tmp_path / "claude")  # never the real agent logs
    monkeypatch.setattr(paths, "CODEX_SESSIONS", tmp_path / "codex")
    import timetrace.agentrun as agentrun
    agentrun._mem.update(at=0.0, spans=None)
    config._cache.update(mtime=None, cfg=None)
    config.init(lang="zh")
    return {"paths": paths, "config": config, "C": classify, "O": onboarding, "settings": settings, "tmp": tmp_path}


T0 = dt.datetime(2026, 11, 5, 10, 0, tzinfo=dt.timezone.utc)


def row(minutes_from, minutes_long, subdomain="购物", project="淘宝", ev="保值"):
    s = T0 + dt.timedelta(minutes=minutes_from)
    return {"source": "ios", "device": "iPhone", "project": project, "subdomain": subdomain, "evaluation": ev,
            "start": s, "end": s + dt.timedelta(minutes=minutes_long), "seconds": minutes_long * 60}


def test_library_materializes_in_both_languages(tt):
    zh = tt["config"].materialize("zh")
    en = tt["config"].materialize("en")
    assert list(zh["evaluations"]) == ["创造", "提升", "保值", "消遣"]
    assert list(en["evaluations"]) == ["Create", "Grow", "Maintain", "Unwind"]
    assert zh["app_defaults"]["com.tencent.xin"]["domain"] == "社交"
    assert en["app_defaults"]["com.tencent.xin"]["subdomain"] == "Messaging"
    for cfg in (zh, en):  # every rule points at labels that exist in the taxonomy
        for r in cfg["mac_rules"] + list(cfg["app_defaults"].values()):
            assert r["domain"] in cfg["domains"]
            assert not r["subdomain"] or r["subdomain"] in cfg["domains"][r["domain"]]
            assert r["evaluation"] in cfg["evaluations"]


def test_any_title_rule_matches_empty_title(tt):
    c = tt["C"].classify_mac("Texifier", "")
    assert (c["domain"], c["evaluation"]) == ("工作", "创造")
    assert tt["C"].classify_mac("NoSuchApp", "x")["domain"] == "未分类"


def test_title_rules_win_over_app_fallbacks(tt):
    c = tt["C"].classify_mac("Dia", "Some video - YouTube")
    assert c["rule"] == "site-video"
    assert tt["C"].classify_mac("Dia", "Random page")["rule"] == "browsers"


def test_duration_rules_judge_whole_sittings(tt):
    C = tt["C"]
    # one sitting: 20 + 30 min with a 3-minute break (gap 5 min) -> 53 min > 45 -> leisure
    rows = [row(0, 20), row(23, 30)]
    C.apply_duration_rules(rows)
    assert {r["evaluation"] for r in rows} == {"消遣"}
    # a 10-minute break splits it into two short sittings -> keep
    rows = [row(0, 20), row(30, 30)]
    C.apply_duration_rules(rows)
    assert {r["evaluation"] for r in rows} == {"保值"}
    # chat threshold is 20 minutes
    rows = [row(0, 25, subdomain="即时通讯", project="微信")]
    C.apply_duration_rules(rows)
    assert rows[0]["evaluation"] == "消遣"


def test_apply_tags_orders_rules_and_backs_up(tt):
    O, config = tt["O"], tt["config"]
    O.apply_tags([
        {"kind": "mac_context", "keyword": "my-repo", "domain": "工作", "subdomain": "开发", "evaluation": "创造"},
        {"kind": "mac_app", "app": "magpie", "domain": "生活", "subdomain": "新子领域", "evaluation": "保值"},
        {"kind": "ios_app", "bundle": "com.example.x", "app": "X App", "domain": "生活", "subdomain": "购物", "evaluation": "保值"},
        {"kind": "ios_app", "bundle": "com.example.noise", "ignore": True},
    ])
    cfg = config.get()
    names = [r["name"] for r in cfg["mac_rules"]]
    assert names[0] == "user-title-my-repo"
    first_app_level = next(i for i, r in enumerate(cfg["mac_rules"]) if r["title_re"] == "." and "*" not in r["apps"])
    assert names[first_app_level] == "user-app-magpie"
    assert "新子领域" in cfg["domains"]["生活"]
    assert cfg["app_defaults"]["com.example.x"]["project"] == "X App"
    assert "com.example.noise" in cfg["ignore_bundles"]
    assert list(tt["paths"].BACKUPS.glob("config-*.yaml"))
    c = tt["C"].classify_mac("Ghostty", "my-repo — zsh")
    assert (c["domain"], c["project"]) == ("工作", "my-repo")
    with pytest.raises(ValueError):
        O.apply_tags([{"kind": "mac_app", "app": "y", "domain": "不存在", "evaluation": "保值"}])


def test_site_of(tt):
    O = tt["O"]
    assert O.site_of("五时 - Google Search") == "Google Search"
    assert O.site_of("Mac at any scale | Namespace") == "Namespace"
    assert O.site_of("Control Pane…") is None
    assert O.site_of("just a title") is None


def test_opencode_session_recovers_project(tt):
    db = sqlite3.connect(tt["tmp"] / "opencode.db")
    db.execute("create table session (id text, directory text)")
    db.execute("create table message (session_id text, time_created integer)")
    db.execute("insert into session values ('s1', '/Users/me/code/my-repo')")
    for k in range(5):
        db.execute("insert into message values ('s1', ?)", (int((T0 + dt.timedelta(minutes=k)).timestamp() * 1000),))
    db.commit()
    db.close()
    O, C = tt["O"], tt["C"]
    O.apply_tags([{"kind": "mac_context", "keyword": "my-repo", "domain": "学习", "subdomain": "科研", "evaluation": "提升"}])
    c = C.classify_mac_at("Ghostty", "OpenCode", T0, T0 + dt.timedelta(minutes=3))
    assert (c["domain"], c["project"]) == ("学习", "my-repo")
    assert c["rule"].startswith(C.OPENCODE_GENERIC_RULE + ">")
    far = T0 + dt.timedelta(days=3)
    assert C.classify_mac_at("Ghostty", "OpenCode", far, far)["rule"] == C.OPENCODE_GENERIC_RULE


def bookmark(path):
    """A minimal macOS bookmark blob: path components (key 0x1004) as a string array."""
    import struct
    data, offs = bytearray(4), []  # 4 bytes reserved for the first-TOC offset
    for part in path.strip("/").split("/"):
        raw = part.encode()
        offs.append(len(data))
        data += struct.pack("<II", len(raw), 0x0101) + raw + b"\0" * (-len(raw) % 4)
    arr = len(data)
    data += struct.pack("<II", 4 * len(offs), 0x0601) + b"".join(struct.pack("<I", o) for o in offs)
    toc = len(data)
    data += struct.pack("<IIIII", 20, 0xFFFFFFFE, 1, 0, 1) + struct.pack("<III", 0x1004, arr, 0)
    data[0:4] = struct.pack("<I", toc)
    return b"book" + struct.pack("<III", 0x30 + len(data), 0x10040000, 0x30) + b"\0" * 32 + bytes(data)


def test_document_folder_decides_when_only_the_app_matched(tt):
    import plistlib
    C, O, paths = tt["C"], tt["O"], tt["paths"]
    client = "/Users/me/ClientWork/acme/报价单.pdf"
    assert C.bookmark_path(bookmark(client)) == client
    paths.RECENT_DOCS.mkdir(parents=True)
    (paths.RECENT_DOCS / "com.readdle.pdfexpert-mac.sfl4").write_bytes(plistlib.dumps(
        {"$objects": ["$null", bookmark(client), bookmark("/Users/me/Papers/main.pdf"), b"not a bookmark"]},
        fmt=plistlib.FMT_BINARY))
    O.apply_tags([{"kind": "mac_context", "keyword": "ClientWork", "domain": "工作", "subdomain": "客户项目", "evaluation": "保值"}])
    O.apply_tags([{"kind": "mac_context", "keyword": "Papers", "domain": "学习", "subdomain": "科研", "evaluation": "提升"}])
    at = lambda app, title: C.classify_mac_at(app, title, T0, T0)
    # PDF Expert drops the extension and adds " - Locked"; Preview adds " – Page n of m"
    c = at("PDF Expert", "报价单 - Locked")
    assert (c["subdomain"], c["evaluation"], c["rule"]) == ("客户项目", "保值", "doc-path>user-title-ClientWork")
    assert at("Preview", "报价单.pdf – Page 3 of 9")["subdomain"] == "客户项目"
    assert at("Preview", "main.pdf – Page 1 of 2")["subdomain"] == "科研"
    # unknown files, and browsers (page titles, not files), keep their normal rule
    assert not at("Preview", "other.pdf – Page 1 of 1")["rule"].startswith("doc-path")
    assert not at("Dia", "报价单")["rule"].startswith("doc-path")
    # a matched file is remembered after it drops out of macOS's short recent list
    (paths.RECENT_DOCS / "com.readdle.pdfexpert-mac.sfl4").unlink()
    C._docs["t"] = 0
    assert at("PDF Expert", "报价单")["subdomain"] == "客户项目"


def test_without_access_the_helper_snapshot_is_used(tt, monkeypatch):
    import json
    import plistlib
    import timetrace.docsnap as docsnap
    import timetrace.services as services
    C, O, paths = tt["C"], tt["O"], tt["paths"]
    paths.RECENT_DOCS.mkdir(parents=True)
    (paths.RECENT_DOCS / "com.apple.preview.sfl4").write_bytes(plistlib.dumps(
        {"$objects": [bookmark("/Users/me/ClientWork/a.pdf")]}, fmt=plistlib.FMT_BINARY))
    docsnap.main()  # what the helper runs every few minutes
    assert json.loads(paths.RECENT_SNAPSHOT.read_text()) == {"a.pdf": "/Users/me/ClientWork/a.pdf"}
    monkeypatch.setattr(C, "recent_docs", lambda: None)  # a launchd process without Full Disk Access
    O.apply_tags([{"kind": "mac_context", "keyword": "ClientWork", "domain": "工作", "subdomain": "客户项目", "evaluation": "保值"}])
    assert C.classify_mac_at("Preview", "a.pdf – Page 1 of 2", T0, T0)["subdomain"] == "客户项目"
    job = services.plists()["docs"]
    assert job["ProgramArguments"][0].endswith("Timetrace Importer.app/Contents/MacOS/timetrace-importer")
    assert job["ProgramArguments"][-2:] == ["-m", "timetrace.docsnap"] and job["StartInterval"] == 300


def test_config_hot_reload_and_legacy_import(tt):
    config, paths = tt["config"], tt["paths"]
    legacy = tt["tmp"] / "categories.yaml"
    legacy.write_text(yaml.safe_dump({
        "domains": {"工作": ["创业"], "未分类": []},
        "evaluations": {"创造": "a", "提升": "b", "保值": "c", "消遣": "d"},
        "app_defaults": {}, "mac_rules": [{"name": "x", "apps": ["*"], "title_re": "my-startup", "domain": "工作", "subdomain": "创业", "evaluation": "创造"}],
    }, allow_unicode=True))
    config.import_file(legacy)
    cfg = config.get()
    assert cfg["evaluation_roles"] == {"创造": "create", "提升": "grow", "保值": "keep", "消遣": "leisure"}
    assert cfg["uncategorized"] == "未分类"
    data = yaml.safe_load(paths.CONFIG.read_text())
    data["domains"]["工作"].append("新")
    time.sleep(0.01)
    paths.CONFIG.write_text(yaml.safe_dump(data, allow_unicode=True))
    import os
    os.utime(paths.CONFIG, (time.time() + 5, time.time() + 5))
    assert "新" in config.get()["domains"]["工作"]


def test_keyword_tag_stays_in_its_app_family(tt):
    O, C = tt["O"], tt["C"]
    O.apply_tags([{"kind": "mac_context", "keyword": "wissen", "apps": O.DEV_APPS,
                   "domain": "生活", "subdomain": "个人项目", "evaluation": "创造", "project": "个人项目"}])
    assert C.classify_mac("Terminal", "wissen — zsh")["project"] == "个人项目"
    assert C.classify_mac("1Password", "wissen — All Items")["rule"] == "passwords"


def test_tag_by_suggest_id_fills_item_and_scope(tt, monkeypatch):
    O, C = tt["O"], tt["C"]
    fake = {"needs_tag": [{"id": "mac_context:my-repo", "kind": "mac_context", "app": "Ghostty", "keyword": "my-repo",
                           "apps": O.DEV_APPS}], "review": []}
    monkeypatch.setattr(O, "candidates", lambda *a, **k: fake)
    O.apply_tags([{"id": "mac_context:my-repo", "domain": "工作", "subdomain": "开发", "evaluation": "创造", "project": "my-repo"}])
    assert C.classify_mac("Ghostty", "my-repo — zsh")["project"] == "my-repo"
    assert C.classify_mac("Safari", "my-repo pull request")["project"] != "my-repo"   # scoped to dev apps
    with pytest.raises(ValueError):
        O.apply_tags([{"id": "mac_context:nope", "domain": "工作", "evaluation": "创造"}])


@pytest.fixture()
def srv(tt, monkeypatch):
    import timetrace.lan as lan
    import timetrace.intervals as I
    import timetrace.dashboard.server as server
    importlib.reload(lan)
    importlib.reload(server)
    monkeypatch.setattr(lan, "hostname", lambda: "test-mac.local")
    monkeypatch.setattr(lan, "lan_ips", lambda: ["192.168.1.25"])
    return {"lan": lan, "server": server, "I": I, **tt}


def handler(server, ip, host="127.0.0.1:27181", cookie=None):
    h = server.Handler.__new__(server.Handler)
    h.client_address = (ip, 50000)
    h.headers = {"Host": host, **({"Cookie": cookie} if cookie else {})}
    return h


def test_phone_access_is_read_only_and_needs_the_token(srv):
    lan, server = srv["lan"], srv["server"]
    assert handler(server, "127.0.0.1").access({}) == "rw"
    assert handler(server, "127.0.0.1", host="evil.example:27181").access({}) is None  # DNS rebinding
    assert handler(server, "192.168.1.30", host="192.168.1.25:27181").access({"t": "x"}) is None  # off by default
    lan.enable()
    tok = srv["settings"].load()["lan_token"]
    phone = handler(server, "192.168.1.30", host="test-mac.local:27181")
    assert phone.access({"t": tok}) == "ro"
    assert phone.access({"t": tok + "x"}) is None
    own_name = handler(server, "127.0.0.1", host="test-mac.local:27181")  # macOS resolves its own .local to loopback
    assert own_name.access({"t": tok}) == "ro" and own_name.access({}) is None
    assert handler(server, "192.168.1.30", host="test-mac.local:27181", cookie=f"{server.COOKIE}={tok}").access({}) == "ro"
    assert "/api/setup/candidates" not in server.READ_ONLY_ROUTES and "/api/data" in server.READ_ONLY_ROUTES
    lan.rotate()
    assert phone.access({"t": tok}) is None  # old links stop working
    lan.disable()
    assert phone.access({"t": srv["settings"].load()["lan_token"]}) is None


def test_lan_links_put_the_stable_name_first(srv):
    lan = srv["lan"]
    assert lan.urls() == []
    lan.enable()
    tok = srv["settings"].load()["lan_token"]
    assert lan.urls("2026-11-07") == [f"http://test-mac.local:27181/?t={tok}#range=day&date=2026-11-07",
                                      f"http://192.168.1.25:27181/?t={tok}#range=day&date=2026-11-07"]


def test_heat_cells_add_up_to_the_daily_totals(srv, monkeypatch):
    server, I = srv["server"], srv["I"]
    now = dt.datetime.now(I.LOCAL).replace(minute=0, second=0, microsecond=0)
    y = now - dt.timedelta(days=1)

    def r(start, minutes, ev, active=None):
        return {"start": start, "end": start + dt.timedelta(minutes=minutes), "seconds": (active or minutes) * 60, "evaluation": ev,
                "kind": "Mac", "device": "Mac", "context": "", "domain": "休闲", "subdomain": "视频", "project": "", "app": "Video"}
    rows = [r(y.replace(hour=22, minute=30), 90, "消遣"), r(y.replace(hour=9), 60, "创造", active=30)]
    monkeypatch.setattr(I, "fetch_intervals", lambda *a, **k: rows)
    d = server.build({"range": "7d"})
    h = d["heat"]
    assert len(h["days"]) == 7
    li = h["evals"].index("消遣")
    yd = next(x for x in h["days"] if x["date"] == y.date().isoformat())
    assert yd["h"][22][li] == 1800 and yd["h"][23][li] == 3600       # 22:30–24:00
    assert yd["h"][9][h["evals"].index("创造")] == 1800              # active share of a 60-min span
    for day in h["days"]:
        daily = next(x for x in d["daily"] if x["date"] == day["date"])
        assert sum(map(sum, day["h"])) == pytest.approx(sum(daily["evals"].values()), abs=2)
    assert server.build({"range": "today"})["heat"] is None


def test_devices_come_from_activitywatch_buckets(srv, monkeypatch):
    I = srv["I"]
    import timetrace.aw as aw
    monkeypatch.setattr(aw, "buckets", lambda: {
        "w": {"type": "currentwindow", "hostname": "Yans-MacBook-Air.local"},
        "a": {"type": "afkstatus", "hostname": "Yans-MacBook-Air.local"},
        "p1": {"client": "aw-import-screentime", "hostname": "Wissen's iPhone"},
        "p2": {"client": "aw-import-screentime", "hostname": "Work iPhone"},
        "s": {"type": "general.stopwatch", "hostname": "unknown"}})
    assert I.devices() == [{"name": "Mac", "kind": "Mac", "source": "mac"},
                           {"name": "Wissen's iPhone", "kind": "iPhone", "source": "ios"},
                           {"name": "Work iPhone", "kind": "iPhone", "source": "ios"}]  # no iPad
    assert srv["server"].meta()["devices"][1]["name"] == "Wissen's iPhone"
    # the menu filters one device by exact name; a plain word still matches part of a name
    assert I.device_match("ios", "Work iPhone", "name:work iphone")
    assert not I.device_match("ios", "Work iPhone 2", "name:work iphone")
    assert I.device_match("ios", "Work iPhone 2", "work iphone")


def test_detailed_view_splits_devices_of_one_kind(srv, monkeypatch):
    server, I = srv["server"], srv["I"]
    now = dt.datetime.now(I.LOCAL).replace(minute=0, second=0, microsecond=0) - dt.timedelta(hours=1)

    def r(device, kind, minutes):
        return {"start": now, "end": now + dt.timedelta(minutes=minutes), "seconds": minutes * 60, "evaluation": "创造", "kind": kind,
                "device": device, "context": "", "domain": "工作", "subdomain": "开发", "project": "x", "app": "A"}
    rows = [r("Mac", "Mac", 30), r("Wissen's iPhone", "iPhone", 20), r("Work iPhone", "iPhone", 10)]
    monkeypatch.setattr(I, "fetch_intervals", lambda *a, **k: rows)
    combined = server.build({"range": "7d"})
    assert list(combined["by_device"]) == ["Mac", "iPhone"] and not combined["split"]
    detailed = server.build({"range": "7d", "split": "1"})
    assert list(detailed["by_device"]) == ["Mac", "iPhone:Wissen's iPhone", "iPhone:Work iPhone"]  # a lone Mac stays "Mac"
    assert sum(detailed["by_device"]["iPhone:Work iPhone"].values()) == pytest.approx(600)
    cal = server.build_calendar({"split": "1"})
    assert cal["lanes"] == ["Mac", "iPhone:Wissen's iPhone", "iPhone:Work iPhone"]


def test_reset_rules_backs_up_then_restores_defaults(srv):
    server, config, O = srv["server"], srv["config"], srv["O"]
    O.apply_tags([{"kind": "mac_app", "app": "Some Editor", "domain": "工作", "subdomain": "新子领域", "evaluation": "创造"}])
    assert "新子领域" in config.get()["domains"]["工作"]
    res = server.action("reset-rules", {})
    assert res["backup"] and "新子领域" in open(res["backup"], encoding="utf-8").read()
    config._cache.update(mtime=None, cfg=None)
    assert "新子领域" not in config.get()["domains"]["工作"]


# ---- rhythm: waking days, focus, pickups ---------------------------------------------------------
D0 = dt.datetime(2026, 11, 2, 0, 0, tzinfo=dt.timezone.utc)


def use(h0, minutes, source="ios", app="微信", ev="保值", domain="社交", sub="即时通讯", project=None, device=None):
    s = D0 + dt.timedelta(hours=h0)
    return {"source": source, "device": device or ("Mac" if source == "mac" else "iPhone"), "app": app, "evaluation": ev,
            "domain": domain, "subdomain": sub, "project": project or app,
            "start": s, "end": s + dt.timedelta(minutes=minutes), "seconds": minutes * 60}


def awake_day(h0, h1, step=0.5):
    """Some use every `step` hours between h0 and h1 (hours from D0), alternating Mac and phone."""
    out, h = [], h0
    while h < h1:
        out.append(use(h, 10, "mac", "Code", "创造", "工作", "开发") if int(h / step) % 2 else use(h, 5))
        h += step
    return out


def test_sleep_follows_the_data_not_the_clock(tt):
    import timetrace.rhythm as R
    # day 1: up 08:00–23:30; day 2: up 10:00 until 05:00 the next morning; day 3: up 14:00 (slept through the morning)
    d1, d2, d3 = awake_day(8, 23.5), awake_day(34, 53), awake_day(62, 70)
    sleeps = R.find_sleeps(d1 + d2 + d3)
    last = lambda rows: max(r["end"] for r in rows)
    assert [(s["start"], s["end"]) for s in sleeps] == [(last(d1), D0 + dt.timedelta(hours=34)), (last(d2), D0 + dt.timedelta(hours=62))]


def test_brief_wakings_stay_inside_the_night_and_naps_do_not_split_the_day(tt):
    import timetrace.rhythm as R
    rows = awake_day(8, 23) + [use(26, 0.5, app="时钟"), use(33, 0.3, app="时钟")]   # alarm at 02:00, and again at 09:00
    rows += awake_day(34, 40) + awake_day(44, 47.5)                                  # a 4-hour nap/outing in the afternoon
    sleeps = R.find_sleeps(rows)
    assert len(sleeps) == 1                                                          # the nap is not a second night
    s = sleeps[0]
    assert s["end"] == D0 + dt.timedelta(hours=34)                                   # got up after the 09:00 alarm, not at 02:00
    assert [w["first_app"] for w in s["wakings"]] == ["时钟", "时钟"]


def test_pickups_and_interruptions_during_work(tt):
    import timetrace.rhythm as R
    roles = {"创造": "create", "提升": "grow", "保值": "keep", "消遣": "leisure"}
    work = [use(10, 20, "mac", "Code", "创造", "工作", "开发"), use(10 + 23 / 60, 20, "mac", "Code", "创造", "工作", "开发")]
    phone = [use(10 + 20 / 60, 1), use(10 + 20 / 60 + 1.5 / 60, 0.2, app="淘宝"),   # one pickup (gap < 60 s), opened WeChat first
             use(12, 0.3)]                                                         # later, not at work
    pks = R.mark_interruptions(R.pickups(work + phone), work + phone, roles)
    assert [(p["app"], p["at_work"]) for p in pks] == [("微信", True), ("微信", False)]
    assert pks[0]["back"] == pytest.approx(3 * 60)                                 # back on the Mac 3 min after picking it up


def test_focus_stretches_break_on_long_phone_use(tt):
    import timetrace.rhythm as R
    roles = {"创造": "create", "保值": "keep"}
    mac = [use(9 + k * 10 / 60, 10, "mac", "Code", "创造", "工作", "开发", project="shop") for k in range(6)]  # 09:00–10:00 coding
    short = R.focus_stretches(mac + [use(9.25, 2)], roles, 300)       # a 2-min look at the phone: still one block
    assert len(short) == 1 and short[0]["seconds"] == pytest.approx(58 * 60) and short[0]["project"] == "shop"
    long = R.focus_stretches(mac + [use(9.25, 8)], roles, 300)        # 8 minutes on the phone: two stretches
    assert [round(b["seconds"] / 60) for b in long] == [15, 37]


def test_analyze_groups_by_waking_day_and_serves_the_dashboard(srv, monkeypatch):
    import timetrace.rhythm as R
    server, I = srv["server"], srv["I"]
    tz = I.LOCAL
    base = dt.datetime.now(tz).replace(hour=0, minute=0, second=0, microsecond=0) - dt.timedelta(days=3)
    shift = base - D0
    rows = awake_day(9, 24 + 2) + awake_day(24 + 11, 48 + 1) + awake_day(48 + 10, 48 + 20)  # up past midnight twice
    for r in rows:
        r["start"] += shift
        r["end"] += shift
    monkeypatch.setattr(I, "fetch_intervals", lambda *a, **k: rows)
    now = base + dt.timedelta(hours=48 + 20)
    res = R.analyze(base + dt.timedelta(days=1), base + dt.timedelta(days=2), now=now)
    (day,) = res["days"]
    assert day["date"] == (base + dt.timedelta(days=1)).date().isoformat()
    assert day["wake"].startswith((base + dt.timedelta(hours=35)).date().isoformat()) and day["sleep_min"] > 24 * 60  # fell asleep after midnight
    assert not day["ongoing"] and day["pickups"]["count"] > 0
    out = server.build_rhythm({"range": "7d"})
    assert out["range"]["key"] == "7d" and out["days"][-1]["ongoing"] in (True, False)


# ---- iPhone leave / arrive and steps logs ---------------------------------------------------------
def test_phone_logs_parse_forgivingly(tt):
    import timetrace.phonelog as P
    ev = P.parse_places("""leave 2026-11-11T09:30:12+08:00
arrive 2026-11-11T12:05:40+08:00
离开 2026年11月11日 18:00
garbage line
到达 2026/11/11 18:04
leave 2026-11-11 20:00
leave 2026-11-11 21:00
arrive 2026-11-11 22:30""")
    assert [k for _, k in ev] == ["leave", "arrive", "leave", "arrive", "leave", "leave", "arrive"]
    assert ev[0][0].utcoffset() == dt.timedelta(hours=8)
    away = P.away_intervals(ev)
    # the 4-minute trip is geofence jitter; the 20:00 leave lost its arrive and is dropped
    assert [(a.strftime("%H:%M"), b.strftime("%H:%M")) for a, b in away] == [("09:30", "12:05"), ("21:00", "22:30")]
    now = ev[-1][0] + dt.timedelta(hours=1)
    assert len(P.away_intervals(ev + [(now - dt.timedelta(minutes=30), "leave")], now)) == 3  # still out
    steps = P.parse_steps("""2026-11-11T09:00:00+08:00 523
2026-11-11T10:00:00+08:00 1,204 步
2026-11-11T10:00:00+08:00 1,300
2026-11-11T11:05:00+08:00 40
2026-11-11T11:40:00+08:00 60.0""")
    assert sorted(steps.values()) == [100, 523, 1300]  # a re-export replaces the hour; raw samples add up


def test_time_away_and_walking_are_not_sleep(tt):
    import timetrace.rhythm as R
    rows = awake_day(8, 12) + awake_day(16, 23)          # nothing on any device 12:00–16:00
    assert any(s["end"] == D0 + dt.timedelta(hours=16) for s in R.find_sleeps(rows))  # alone, it looks like a nap...
    out = [(D0 + dt.timedelta(hours=12, minutes=20), D0 + dt.timedelta(hours=15, minutes=40))]
    assert not any(s["end"] == D0 + dt.timedelta(hours=16) for s in R.find_sleeps(rows, away=out))  # ...but you were out
    walk = [D0 + dt.timedelta(hours=13), D0 + dt.timedelta(hours=14)]
    assert not any(s["end"] == D0 + dt.timedelta(hours=16) for s in R.find_sleeps(rows, moving=walk))
    night = awake_day(8, 23) + awake_day(31, 40)        # up at 07:00 (first use); steps 06:00–07:00 while getting up
    (s,) = R.find_sleeps(night, moving=[D0 + dt.timedelta(hours=30)])
    assert s["end"] == D0 + dt.timedelta(hours=31)      # steps next to device use never move the edge
    late = awake_day(8, 23) + awake_day(32.5, 40)       # first use only at 08:30, but walking 06:00–07:00
    (s,) = R.find_sleeps(late, moving=[D0 + dt.timedelta(hours=30)])
    assert s["end"] == D0 + dt.timedelta(hours=30)      # up by 06:00


def test_analyze_reports_trips_and_steps_from_the_phone_logs(srv, monkeypatch):
    import timetrace.rhythm as R
    import timetrace.phonelog as P
    I = srv["I"]
    base = dt.datetime.now(I.LOCAL).replace(hour=0, minute=0, second=0, microsecond=0) - dt.timedelta(days=3)
    shift = base - D0
    rows = awake_day(9, 24 + 1) + awake_day(24 + 10, 48 + 1) + awake_day(48 + 10, 48 + 20)
    for r in rows:
        r["start"] += shift
        r["end"] += shift
    monkeypatch.setattr(I, "fetch_intervals", lambda *a, **k: rows)
    folder = P.init()
    day2 = base + dt.timedelta(days=1)
    (folder / "places.txt").write_text(f"leave {(day2 + dt.timedelta(hours=13)).isoformat()}\narrive {(day2 + dt.timedelta(hours=15, minutes=30)).isoformat()}\n")
    (folder / "steps.txt").write_text("".join(f"{(day2 + dt.timedelta(hours=h)).isoformat()} 1000\n" for h in (13, 14)))
    res = R.analyze(day2, day2 + dt.timedelta(days=1), now=base + dt.timedelta(hours=48 + 20))
    (day,) = res["days"]
    assert day["out"]["count"] == 1 and day["out"]["seconds"] == 2.5 * 3600 and day["steps"] == 2000
    assert res["signals"]["places"] and res["signals"]["steps"]
    st = P.status()
    assert st["places"]["entries"] == 2 and st["steps"]["entries"] == 2


def test_iphone_shortcuts_are_wired_to_the_phone_logs(tt):
    import plistlib
    import timetrace.ishortcuts as S
    leave = S.build("leave", "zh")
    assert leave["WFWorkflowName"] == "Timetrace · 离开家"
    fmt, append = leave["WFWorkflowActions"]
    assert fmt["WFWorkflowActionParameters"]["WFDateFormatStyle"] == "ISO 8601"
    p = append["WFWorkflowActionParameters"]
    assert p["WFFilePath"] == "timetrace/places.txt" and p["WFAppendOnNewLine"] is True
    text = p["WFInput"]["Value"]
    assert text["string"] == "leave ￼" and text["attachmentsByRange"]["{6, 1}"]["OutputUUID"] == fmt["WFWorkflowActionParameters"]["UUID"]
    steps = S.build("steps", "en")["WFWorkflowActions"]
    ids = [a["WFWorkflowActionIdentifier"].rsplit(".", 2)[-2:] for a in steps]
    assert ids[0] == ["health", "quantity"] and steps[0]["WFWorkflowActionParameters"]["WFHKSampleFilteringGroupBy"] == "Hour"
    assert steps[-1]["WFWorkflowActionParameters"]["WFFilePath"] == "timetrace/steps.txt"
    uuids = {a["WFWorkflowActionParameters"].get("UUID") for a in steps}
    for a in steps:  # every action output a step refers to exists in the shortcut
        blob = str(a["WFWorkflowActionParameters"])
        for ref in __import__("re").findall(r"'OutputUUID': '([0-9A-F-]+)'", blob):
            assert ref in uuids
    files = S.make("en", tt["tmp"] / "sc", sign=False)
    assert len(files) == 3 and plistlib.loads(files[0].read_bytes())["WFWorkflowActions"]


# ---- day cache (store.py) -----------------------------------------------------------------------
def fake_aw(monkeypatch, events_by_bucket, buckets, calls):
    import timetrace.aw as aw

    def events(bid, start_s, end_s):  # like ActivityWatch: overlapping events, clipped to the range
        calls.append(bid)
        lo, hi = dt.datetime.fromisoformat(start_s.replace("Z", "+00:00")), dt.datetime.fromisoformat(end_s.replace("Z", "+00:00"))
        out = []
        for e in events_by_bucket.get(bid, []):
            s = dt.datetime.fromisoformat(e["timestamp"]); en = s + dt.timedelta(seconds=e["duration"])
            a, b = max(s, lo), min(en, hi)
            if b > a or (e["duration"] == 0 and lo <= s <= hi):
                out.append({**e, "timestamp": a.isoformat(), "duration": (b - a).total_seconds()})
        return out
    monkeypatch.setattr(aw, "buckets", lambda: buckets)
    monkeypatch.setattr(aw, "events", events)


def test_day_cache_matches_live_computation_and_reuses_finished_days(tt, monkeypatch):
    import timetrace.intervals as I
    import timetrace.store as store
    importlib.reload(store)
    tz = I.LOCAL
    d0 = (dt.datetime.now(tz) - dt.timedelta(days=6)).replace(hour=0, minute=0, second=0, microsecond=0)
    win, afk, ios = [], [], []
    for k in range(5):
        day = d0 + dt.timedelta(days=k)
        win.append({"timestamp": (day + dt.timedelta(hours=9)).isoformat(), "duration": 3600, "data": {"app": "Texifier", "title": "paper.tex"}})
        win.append({"timestamp": (day + dt.timedelta(hours=23, minutes=30)).isoformat(), "duration": 3600,  # across midnight
                    "data": {"app": "Texifier", "title": "paper.tex"}})
        afk.append({"timestamp": (day + dt.timedelta(hours=8)).isoformat(), "duration": 20 * 3600, "data": {"status": "not-afk"}})
        ios.append({"timestamp": (day + dt.timedelta(hours=12)).isoformat(), "duration": 900, "data": {"app": "com.tencent.xin", "title": "微信"}})
    buckets = {"w": {"id": "w", "type": "currentwindow", "hostname": "mac"}, "a": {"id": "a", "type": "afkstatus", "hostname": "mac"},
               "p": {"id": "p", "client": "aw-import-screentime", "hostname": "iPhone"}}
    calls = []
    fake_aw(monkeypatch, {"w": win, "a": afk, "p": ios}, buckets, calls)
    start, end = d0, d0 + dt.timedelta(days=5)
    tt["settings"].save(precompute=False)
    live = I.fetch_intervals(start, end)
    tt["settings"].save(precompute=True)
    cached = I.fetch_intervals(start, end)
    total = lambda rows, f: round(sum(r["seconds"] for r in rows if f(r)), 3)
    assert total(cached, lambda r: True) == total(live, lambda r: True)
    assert total(cached, lambda r: r["app"] == "微信") == total(live, lambda r: r["app"] == "微信") == 5 * 900
    calls.clear()
    again = I.fetch_intervals(start, end)
    assert total(again, lambda r: True) == total(live, lambda r: True)
    assert calls == []                                   # finished days come from the cache
    store._mem.clear()
    I.fetch_intervals(start, end)
    assert calls == []                                   # ...and survive a restart (SQLite)
    cfg = tt["config"].get()
    tt["O"].apply_tags([{"kind": "mac_app", "app": "Texifier", "domain": "学习", "subdomain": "科研", "evaluation": "提升"}])
    tt["config"]._cache.update(mtime=None, cfg=None)
    assert all(r["evaluation"] == "提升" for r in I.fetch_intervals(start, end) if r["app"] == "Texifier")  # new rules: recomputed
    assert calls


def test_store_closes_sqlite_file_descriptors(tt):
    import os
    import timetrace.store as store
    importlib.reload(store)
    before = len(os.listdir("/dev/fd"))
    for i in range(40):
        store._save(f"2026-11-{i % 28 + 1:02d}", {"sig": "s", "computed": 1.0, "final": True, "rows": []})
        store._has("2026-11-01", "s")
        store._load("2026-11-01", "s")
    store.status()
    store.clear()
    assert len(os.listdir("/dev/fd")) <= before + 2


def test_afk_grace_only_lengthens_the_chosen_subdomains(tt, monkeypatch):
    import timetrace.intervals as I
    t = lambda m: (T0 + dt.timedelta(minutes=m)).isoformat()
    win = [{"timestamp": t(0), "duration": 3600, "data": {"app": "Texifier", "title": "paper.tex"}},
           {"timestamp": t(60), "duration": 3600, "data": {"app": "明日方舟", "title": "明日方舟"}}]
    active = [(0, 20), (25, 40), (55, 60), (60, 80), (85, 120)]  # idle 5, 15, 5 min
    afk = [{"timestamp": t(a), "duration": (b - a) * 60, "data": {"status": "not-afk"}} for a, b in active]
    buckets = {"w": {"id": "w", "type": "currentwindow", "hostname": "mac"}, "a": {"id": "a", "type": "afkstatus", "hostname": "mac"}}
    fake_aw(monkeypatch, {"w": win, "a": afk}, buckets, [])
    tt["O"].apply_tags([{"kind": "mac_app", "app": "Texifier", "domain": "学习", "subdomain": "科研", "evaluation": "提升"}])
    tt["config"]._cache.update(mtime=None, cfg=None)
    cfg = tt["config"].get()
    mins = lambda rows, app: round(sum(r["seconds"] for r in rows if r["app"] == app) / 60)
    rows = I.compute_range(T0, T0 + dt.timedelta(hours=2), cfg)
    assert (mins(rows, "Texifier"), mins(rows, "明日方舟")) == (40, 55)
    rows = I.compute_range(T0, T0 + dt.timedelta(hours=2), {**cfg, "afk_grace": {"minutes": 10, "subdomains": ["科研"]}})
    assert (mins(rows, "Texifier"), mins(rows, "明日方舟")) == (45, 55)  # 5-min idle bridged, 15-min idle still out; games untouched


def _claude_lines(events):
    out = []
    for kind, minute in events:
        ts = (T0 + dt.timedelta(minutes=minute)).isoformat().replace("+00:00", "Z")
        if kind == "req":
            out.append('{"type":"api-request","sessionId":"s","id":"r","timestamp":"%s","version":"x"}' % ts)
        elif kind == "prompt":
            out.append('{"parentUuid":null,"isSidechain":false,"promptId":"p","type":"user","message":{"role":"user","content":"hi"},"uuid":"u","timestamp":"%s"}' % ts)
        else:  # tool result: part of the run, not a new prompt
            out.append('{"parentUuid":"a","isSidechain":false,"promptId":"p","type":"user","message":{"role":"user","content":[{"tool_use_id":"t","type":"tool_result","content":"ok"}]},"uuid":"v","timestamp":"%s"}' % ts)
    return "".join(l + "\n" for l in out)


def test_agent_runs_come_from_claude_and_codex_logs_and_split_intervals(tt):
    import timetrace.agentrun as A
    paths = tt["paths"]
    f = paths.CLAUDE_PROJECTS / "proj" / "s.jsonl"
    f.parent.mkdir(parents=True)
    # run 1: prompt at 0, steps until 10; you answer at 40 (the idle 10-40 is not a run); run 2: 40-50
    f.write_text(_claude_lines([("prompt", 0), ("req", 0), ("tool", 4), ("req", 5), ("req", 10), ("prompt", 40), ("req", 40)]))
    since = (T0 - dt.timedelta(hours=1)).timestamp()
    t0 = T0.timestamp()
    sp = A.busy_spans(since)
    assert [[round((a - t0) / 60, 1), round((b - t0) / 60, 1)] for a, b in sp][0] == [0.0, 10.5]
    with open(f, "a") as fh:  # appended later: parsed incrementally, the open run continues
        fh.write(_claude_lines([("req", 45), ("req", 50)]))
    A._mem.update(at=0.0, spans=None)
    sp = A.busy_spans(since)
    assert [[round((a - t0) / 60, 1), round((b - t0) / 60, 1)] for a, b in sp] == [[0.0, 10.5], [40.0, 50.5]]
    c = paths.CODEX_SESSIONS / "2026" / "11" / "05" / "r.jsonl"
    c.parent.mkdir(parents=True)
    ts = lambda m: (T0 + dt.timedelta(minutes=m)).isoformat().replace("+00:00", "Z")
    c.write_text('{"timestamp":"%s","type":"event_msg","payload":{"type":"task_started"}}\n'
                 '{"timestamp":"%s","type":"event_msg","payload":{"type":"task_complete"}}\n' % (ts(70), ts(80)))
    A._mem.update(at=0.0, spans=None)
    assert len(A.busy_spans(since)) == 3
    # an iPhone video from minute 5 to 20 is cut where run 1 ends; seconds are shared by wall time
    r = row(5, 15, subdomain="内容信息流", project="哔哩哔哩", ev="消遣")
    out = A.mark([r], T0)
    on, off = A.labels()
    assert [(x["agent"], round(x["seconds"])) for x in out] == [(on, 330), (off, 570)]
    tt["config"].get()["agent_activity"] = False
    assert [x["agent"] for x in A.mark([row(5, 15)], T0)] == [off]


def test_context_inherit_borrows_the_project_around_title_less_windows(tt):
    C = tt["C"]

    def mac(a, b, app, rule, domain, subdomain, project, ev="提升"):
        s, e = T0 + dt.timedelta(minutes=a), T0 + dt.timedelta(minutes=b)
        return {"source": "mac", "device": "Mac", "app": app, "rule": rule, "domain": domain, "subdomain": subdomain,
                "project": project, "evaluation": ev, "start": s, "end": e, "seconds": (e - s).total_seconds()}

    rows = [
        mac(0, 30, "Texifier", "texifier", "学习", "科研", "paper"),
        mac(30, 40, "Claude", "user-app-Claude", "工作", "创业", "Claude", "创造"),       # after 30 min of paper → research
        mac(40, 45, "明日方舟", "game", "休闲", "游戏", "明日方舟", "消遣"),               # leisure never donates
        mac(190, 200, "Terminal", "work-wup", "工作", "创业", "WUP", "创造"),
        mac(200, 210, "Terminal", "terminal-wissen", "生活", "个人项目", "个人项目", "创造"),  # 10 min WUP vs 5 min paper → WUP
        mac(210, 215, "Preview", "research-docs", "学习", "科研", "paper"),
        mac(300, 310, "Claude", "user-app-Claude", "工作", "创业", "Claude", "创造"),     # nothing around: unchanged
        mac(400, 410, "Terminal", "work-wup", "工作", "创业", "WUP", "创造"),
        mac(410, 420, "Claude", "user-app-Claude", "工作", "创业", "Claude", "创造"),     # 10 vs 10 min: no majority
        mac(420, 430, "Texifier", "texifier", "学习", "科研", "paper"),
    ]
    cfg = {**tt["config"].get(), "context_inherit": {"rules": ["user-app-Claude", "terminal-wissen"], "window_minutes": 20,
                                                       "min_share": 0.6, "from_domains": ["学习", "工作"]}}
    C.inherit_context(rows, cfg)
    got = [(r["app"], r["subdomain"], r["project"], r["rule"]) for r in rows if r["rule"].startswith(("user-app", "terminal-wissen"))]
    assert got == [("Claude", "科研", "paper", "user-app-Claude>context"),
                   ("Terminal", "创业", "WUP", "terminal-wissen>context"),
                   ("Claude", "创业", "Claude", "user-app-Claude"),
                   ("Claude", "创业", "Claude", "user-app-Claude")]
    assert rows[0]["rule"] == "texifier" and rows[2]["subdomain"] == "游戏"
    # off unless configured
    plain = [mac(0, 30, "Texifier", "texifier", "学习", "科研", "paper"),
             mac(30, 40, "Claude", "user-app-Claude", "工作", "创业", "Claude", "创造")]
    C.inherit_context(plain, {k: v for k, v in tt["config"].get().items() if k != "context_inherit"})
    assert (plain[1]["subdomain"], plain[1]["rule"]) == ("创业", "user-app-Claude")

