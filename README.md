# timetrace

**Automatic time tracking across your Apple devices — Mac, iPhone and iPad — sorted by purpose and value, with a polished local dashboard and a CLI / MCP server your AI agents can use.**

[中文说明](README.zh-CN.md)

![Overview](docs/screenshots/overview-en.png)

timetrace is a companion to [ActivityWatch](https://activitywatch.net). ActivityWatch records which window is active on your Mac; Apple's Screen Time syncs iPhone and iPad usage to the Mac; timetrace brings both together and answers two questions:

- **Where did the time go?** Every minute gets a **domain › subdomain › project** — *Work › Development › my-repo*, *Life › Shopping › Taobao* — so time is counted by what you were doing, not just which app was open. A project spans apps and devices: the terminal, the editor and the browser tab for the same repo all add up.
- **Was it worth it?** Every minute also gets an **evaluation**, the value of that time to you:

| | short term | long term |
|---|---|---|
| **adds value** | **Create** — valuable right away (producing work, decisions) | **Grow** — little value now, a lot later (learning, health, relationships) |
| **costs value** | **Unwind** — rest, entertainment, feeds | **Maintain** — errands that cost you if skipped |

Shopping, food delivery, travel and chat apps are judged **per sitting**: a quick visit is an errand (*Maintain*), one long continuous session is *Unwind* (thresholds are yours to set).

Everything runs on your Mac. Nothing is uploaded.

## Install

**App (Apple Silicon).** Install [ActivityWatch](https://activitywatch.net/downloads/) first. Then download `Timetrace-x.y.z-arm64.dmg` from the [latest release](https://github.com/vvyssen/timetrace/releases/latest), open it, and drag **Timetrace** onto the **Applications** folder next to it (a `.zip` is there too). Python and everything else is bundled. The app isn't notarized by Apple, so run this once before you open it:

```bash
xattr -dr com.apple.quarantine /Applications/Timetrace.app
```

Opening it installs the background services, links the `timetrace` and `timetrace-mcp` commands into `~/.local/bin` (unless you already have them), and opens the setup wizard. After that, opening it just opens the dashboard. To update, replace the app with a newer one and open it once.

**Script (any Mac, including Intel).**

```bash
curl -fsSL https://raw.githubusercontent.com/vvyssen/timetrace/main/install.sh | bash
```

The script installs [uv](https://docs.astral.sh/uv/) if needed, ActivityWatch (via Homebrew) if needed, timetrace and the official [iPhone/iPad Screen Time importer](https://github.com/ActivityWatch/aw-import-screentime), then opens the setup wizard. Re-running it upgrades in place.

Three permissions only you can grant — the wizard checks each one and opens the right settings page:

1. **Full Disk Access for “Timetrace Importer”** — iPhone/iPad Screen Time data lives in a protected folder. The permission goes to this one small helper app, not to Python or your terminal.
2. **Share Across Devices** — *Settings › Screen Time* on the iPhone/iPad and on the Mac.
3. **Accessibility for ActivityWatch** — so Mac window titles are recorded.

Requirements: macOS 12+, an iPhone/iPad signed in to the same Apple Account with Screen Time on.

## Setup wizard

On first launch the dashboard walks you through: checks → a first look at your last 14 days (how much is already categorized by the built-in rules) → **tagging** the apps and projects you use most → duration rules → done. It comes back whenever you click **Setup**.

![Tagging](docs/screenshots/setup-tagging-en.png)

The built-in library covers ~100 common apps (Chinese and international). What it can't know — your projects — is exactly what the wizard asks about: terminal folders, editor projects, websites you spend time on, and apps it hasn't seen.

### Skip the tedious part: let an agent tag for you

Tagging is the only step that takes a while. Click **Skip for now** and hand it to an AI agent instead — it reads what still needs a tag, proposes tags in one table, asks you about anything ambiguous, and writes only after you confirm:

```bash
timetrace agent install                  # once: connect Claude Code / Codex / opencode
claude "$(timetrace agent prompt)"       # or: codex "$(timetrace agent prompt)"
```

For other agents (opencode, Hermes, …) run `timetrace agent prompt` and paste the text. The dashboard keeps a small reminder while items are untagged.

<details><summary>The prompt</summary>

```text
Help me tag the time in timetrace that isn't categorized well yet.

1. Run `timetrace taxonomy --json` to learn my domains, subdomains and the four evaluations (Create / Grow / Maintain / Unwind), then `timetrace suggest --days 14 --format json` to see what needs a tag. If you have timetrace's MCP tools, use the taxonomy and suggest tools instead.
2. Going from most to least time, propose a domain / subdomain / evaluation / project for each item, based on the app name, the example window titles and the time spent: terminal and editor items are usually my project folders, browser items are pages or sites, phone apps by what they're for.
3. If you're unsure — especially whether a project is work, study or a personal interest — ask me instead of guessing. Several questions at once is fine.
4. Show me the proposals as one table. After I confirm or correct them, write each one with `timetrace tag --id <id from suggest> --domain … --subdomain … --evaluation … --project …` (or the MCP tag tool, passing the id). Don't write anything before I confirm.
5. Run suggest again afterwards and tell me how many items and roughly how much time are still untagged.
```
</details>

## Dashboard

Open it from Spotlight (**Timetrace**, or **时间看板** in Chinese) or with `timetrace dash`.

- **Overview** — totals by evaluation, per device, per day, per hour, domains and top projects; today / yesterday / 7 / 30 days or any day.
- **Hours of the week** — in the 7- and 30-day views, a heatmap of hour × day (30 days: averaged by weekday). Filter by evaluation — e.g. *Unwind* — to see when that time happens, with a one-line summary of the peak hours and the late-night share.
- **Sleep & focus** — its own view, next to Overview and Calendar. The Overview counts calendar days; this view analyses biological days, from getting up to falling asleep, which is often after midnight (the Overview timeline still marks getting up and falling asleep). Every number is shown next to the median of the 7 and 30 waking days before, a few highlights say what moved most, a timeline runs from falling asleep to falling asleep, and the day is broken into periods two ways — counted from getting up (0–2 h, 2–4 h, …, the last hour before sleep) and by the clock (late night counted with the day it belongs to) — each with its use by evaluation, deep focus and pickups against the 30-day median. Sleep is inferred from use of all your devices, with no fixed clock times, so it follows your schedule when it shifts: the longest stretch with no use anywhere is the night, and a quick look in between (turning off an alarm) counts as waking briefly, not getting up. For each day you get when you got up and fell asleep; deep focus (25+ minutes on one thing in Create/Grow, where a break longer than your one-sitting gap ends it and the phone counts); how your Create/Grow time splits into long, medium and fragmented stretches; phone pickups and quick checks; and pickups during Mac work, with how long until you were back. Over 7 or 30 days there's a chart with one row per day. It's an estimate from screen use, not a sleep tracker.
- **Leaving home and steps (optional)**: iPhone Shortcuts automations write down when you leave and get home, and your steps per hour, to iCloud Drive › Shortcuts › timetrace. Time away and walking then never count as sleep, and each day shows time away and steps. Sleep itself still comes from device use. Setup takes about 5 minutes: *Settings › Leaving home and steps* has the steps, and `timetrace phonelog --init` creates the folder. No Apple Watch is needed; the Health app's own sleep data isn't used, because without a watch it only follows your sleep schedule.
- **Calendar** — a week view with one lane per device: each block is the main project of that stretch, colored by its evaluation.
- **Settings** — appearance (match system / light / dark), language, duration rules, phone access, background precompute (on by default: recent data is updated every 5 minutes and the common views are prepared, so they open instantly; past days are cached one day at a time in `cache.sqlite`, about 1 MB per 90 days) and agents; reopen the setup wizard or reset your category rules to the defaults (backed up first).
- Chinese and English, light and dark, colorblind-checked palette, laid out for phones too.

### On your phone

Off by default. Turn it on under **Phone** in the dashboard, or with `timetrace lan on`: phones on the same Wi‑Fi can then open a read-only link such as `http://Your-Mac.local:27181/?t=…`. The link carries a random access code; tagging and settings still only work on the Mac, and `timetrace lan rotate` makes old links stop working.

```bash
timetrace lan on                      # listen on the local network (read-only) and print the link
timetrace lan url --date today        # a link straight to one day — handy for a nightly report message
timetrace lan off
```

![Calendar](docs/screenshots/calendar-en.png)

Try it without granting anything: `timetrace demo` opens the dashboard with synthetic data.

## For agents

The same data is available to coding agents as a CLI and as an MCP server:

```bash
timetrace agent install     # registers the MCP server + a skill for Claude Code, Codex and opencode
```

```bash
timetrace summary --since 7d --group-by domain,evaluation
timetrace timeline --date yesterday --device iphone
timetrace rhythm --since 7d               # per waking day: got up, fell asleep, deep focus, pickups, time away, steps
timetrace phonelog                        # are the iPhone's leave/arrive and steps logs arriving?
timetrace query --since 30d --sql "select app, round(sum(seconds)/3600.0,1) h from intervals group by app order by h desc limit 10"
timetrace suggest --format json          # what still needs a tag
timetrace tag --keyword my-repo --domain Work --subdomain Development --evaluation Create
timetrace doctor                         # is data flowing?
```

MCP tools: `summary`, `timeline`, `rhythm`, `query`, `schema`, `taxonomy`, `suggest`, `tag` (write — agents are told to confirm first), `doctor`. Add `--format json` to any read command when parsing. Ask your agent things like *“where did my time go this week?”* or *“tag the apps I haven't categorized yet”*.

## Your rules

One file is the single source of truth: `~/Library/Application Support/timetrace/config.yaml` (`timetrace config path`). The wizard, `timetrace tag` and agents all write to it, a backup is made before every write, and changes apply immediately — no restart.

- `mac_rules`: first match wins; window-title rules come before app-level fallbacks. `"."` means any title.
- `app_defaults`: iPhone/iPad apps by bundle id.
- `duration_rules`: what counts as one sitting, and how long is “long”.
- `afk_grace` (optional): e.g. `{minutes: 10, subdomains: [Research]}` — for those subdomains, idle stretches shorter than this still count (reading a paper without touching the keyboard). Everything else keeps ActivityWatch's 3-minute AFK cut.
- `context_inherit` (optional): windows whose title never names the work — the Claude desktop app is always just “Claude”, a shell is titled with your user name — can take the project that dominated the Mac around them. Example: `{rules: [user-app-Claude, terminal-wissen], window_minutes: 20, min_share: 0.6, from_domains: [Study, Work]}`: intervals matched by those rules look 20 minutes either side; if one subdomain holds at least 60% of the qualifying time (neighbours in `from_domains` / `from_subdomains`, never other listed rules), they take its biggest project. Otherwise they keep their own rule. Such intervals show `rule` ending in `>context`.
- `agent_activity` (default `true`): mark each interval with whether Claude Code, Codex or opencode was working at the time, read from their local logs (`~/.claude/projects`, `~/.codex/sessions`, opencode's database; timestamps only, never prompts or replies). Group by it with `timetrace summary --group-by evaluation,agent`; the dashboard shows the share of each evaluation spent with an agent running — leisure there is mostly waiting on an agent. Set `false` to turn it off.
- `timetrace config import categories.yaml` adopts an existing file; `timetrace config reset --lang en` starts over from the library.
- Optional: `timetrace sync-aw --apply` mirrors your domain tree into ActivityWatch's own categories (with a backup of its settings).

## How it works

```
Mac windows ──► ActivityWatch (aw-watcher-window + afk) ─┐
iPhone/iPad ──► Screen Time sync ──► Timetrace Importer ─┴► ActivityWatch buckets
                                     (Full Disk Access)          │
                                                                 ▼
                            config.yaml ──► timetrace classifier ──► CLI · MCP · dashboard (127.0.0.1)
```

- **Timetrace Importer.app** is a ~70 KB launcher that holds Full Disk Access and runs `aw-import-screentime watch`. Until access is granted it waits and reports its state to the dashboard.
- A terminal titled just “OpenCode” is attributed to the opencode session that was active at that moment, so agent sessions land in the right project.
- A PDF or editor window shows only a file name. When nothing more specific than the app rule matches, timetrace looks the name up in macOS's per-app *Open Recent* lists and matches your rules against the full path too, so a keyword like `ClientWork` covers every file in that folder. The lists sit in a protected folder, so the helper copies them every 5 minutes; a matched path is remembered in `doc-paths.json` after macOS drops it from its short list.
- The dashboard only listens on 127.0.0.1, checks the Host header, and needs a per-start token for any write.
- Background services: `launchd` agents `com.github.vvyssen.timetrace.dashboard`, `…importer` and `…docs` (the 5-minute Open Recent copy); logs in `~/Library/Logs/timetrace/`.

## Limits

- **iPhone/iPad data is app-level.** Screen Time doesn't record page titles or chat partners, so WeChat is “messaging” whether it's work or family.
- **Apple Watch, Apple TV and Vision Pro** aren't supported yet (not verified that their usage syncs to the Mac).
- iPhone/iPad import reads Apple's undocumented Screen Time format via `aw-import-screentime`; a macOS update can break it until the importer catches up. `timetrace doctor` and the dashboard show when the last import happened.
- **Sleep times are inferred, not measured.** They come from when your devices go quiet. A movie on the Mac with no input, or hours out without touching the phone, can look like sleep, and Screen Time syncing late from the iPhone can move the times until it catches up.
- Browser time is per window title; for URL-level detail install ActivityWatch's [browser extension](https://github.com/ActivityWatch/aw-watcher-web).

## Uninstall

```bash
timetrace uninstall            # services and apps; keeps your data and rules
uv tool uninstall timetrace && uv tool uninstall aw-import-screentime   # script install
```
If you installed the app, move Timetrace.app to the Trash instead of the second line. Remove *Timetrace Importer* from Full Disk Access in System Settings, and delete `~/Library/Application Support/timetrace` if you want your rules gone too.

## Development

```bash
git clone https://github.com/vvyssen/timetrace && cd timetrace
uv venv && uv pip install -e ".[test]" && .venv/bin/python -m pytest
TIMETRACE_SOURCE=$PWD ./install.sh   # install from your checkout
```
The helper is plain C (`src/timetrace/helper/importer_launcher.c`); the dashboard is dependency-free HTML/JS/SVG. `scripts/build-app.sh` builds the self-contained Timetrace.app. Releases are cut with `scripts/release.sh` (see [AGENTS.md](AGENTS.md)).

## Credits

Built on [ActivityWatch](https://github.com/ActivityWatch/activitywatch) and [aw-import-screentime](https://github.com/ActivityWatch/aw-import-screentime) (which uses [ccl-segb](https://github.com/cclgroupltd/ccl-segb)). timetrace is an independent project, not affiliated with ActivityWatch or Apple.

MIT License.
