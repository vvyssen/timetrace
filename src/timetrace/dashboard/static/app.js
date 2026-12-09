// Timetrace dashboard: overview, calendar and setup wizard. Plain JS + SVG, no dependencies.
"use strict";
let META = null, LANG = "zh", EVALS = [], ROLE = {}, data = null, cal = null, timer = null;
const ROLE_ORDER = ["create", "grow", "keep", "leisure"];

// ---------- theme: follow the system, or force light / dark (remembered per browser) ----------
const THEMES = ["system", "light", "dark"];
const THEME_ICONS = Object.fromEntries([...document.querySelectorAll("#themes button")].map(b => [b.dataset.m, b.innerHTML]));
function getTheme() { try { const m = localStorage.getItem("tt-theme"); return THEMES.includes(m) ? m : "system"; } catch (e) { return "system"; } }
function setTheme(m) {
  try { if (m === "system") localStorage.removeItem("tt-theme"); else localStorage.setItem("tt-theme", m); } catch (e) {}
  if (m === "system") delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = m;
  syncTheme();
}
function syncTheme() { const m = getTheme(); document.querySelectorAll("button[data-m]").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.m === m))); }
function themeIcon(m) { const s = el("span", { "aria-hidden": "true" }); s.innerHTML = THEME_ICONS[m] || ""; return s; }

// ---------- i18n ----------
function t(key, vars = {}) {
  const dict = I18N[LANG] || I18N.en;
  let s = dict[key] ?? I18N.en[key] ?? key;
  if (typeof s !== "string") return s;
  return s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
}
function applyStatic() {
  document.documentElement.lang = LANG === "zh" ? "zh-CN" : "en";
  document.title = t("title");
  document.querySelectorAll("[data-t]").forEach(n => { n.textContent = t(n.dataset.t); });
  document.getElementById("views").setAttribute("aria-label", t("views"));
  document.getElementById("ranges").setAttribute("aria-label", t("range"));
  document.getElementById("date").setAttribute("aria-label", t("pickDay"));
  document.getElementById("device").setAttribute("aria-label", t("device"));
  document.getElementById("split").setAttribute("aria-label", t("splitLabel"));
  document.getElementById("themes").setAttribute("aria-label", t("theme"));
  document.querySelectorAll("#themes button").forEach(b => { b.title = t("theme_" + b.dataset.m); b.setAttribute("aria-label", b.title); });
  syncTheme();
  const slot = document.getElementById("slot");
  slot.setAttribute("aria-label", t("slot"));
  [...slot.options].forEach(o => { o.textContent = o.value === "60" ? t("slot60") : t("slotN", { n: o.value }); });
  document.querySelectorAll("#langs button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.l === LANG)));
  if (window.TT_READONLY) document.querySelector("header .sub").textContent = t("roSub");
  deviceOptions();
}
// Device menu from the devices ActivityWatch actually has: one device of a kind shows just the kind
// ("iPhone"); several of a kind show each by name ("iPhone（Work phone）") and filter by exact name.
function deviceOptions() {
  const sel = document.getElementById("device");
  if (!META) return;
  const devs = META.devices || [], count = {};
  devs.forEach(d => { count[d.kind] = (count[d.kind] || 0) + 1; });
  const opts = [["all", t("allDevices")], ...devs.map(d => count[d.kind] > 1
    ? ["name:" + d.name, laneLabel(`${d.kind}:${d.name}`)] : [d.kind.toLowerCase(), d.kind])];
  const key = JSON.stringify(opts);
  if (sel.dataset.key !== key) {
    sel.replaceChildren(...opts.map(([v, txt]) => el("option", { value: v, text: txt })));
    sel.dataset.key = key;
  }
  if (!opts.some(([v]) => v === state.device)) state.device = "all";  // e.g. a saved "ipad" on a Mac with no iPad
  sel.value = state.device;
}
function setMeta(m) {
  if (!m) return;
  META = m;
  EVALS = m.evaluations.map(e => e.name);
  ROLE = Object.fromEntries(m.evaluations.map(e => [e.name, e.role]));
  if (LANG !== m.lang) { LANG = m.lang; applyStatic(); } else deviceOptions();
}

// ---------- helpers ----------
// Device lanes: "iPhone" (combined view, or the only one of its kind) or "iPhone:name" (detailed view)
const KINDS = ["Mac", "iPhone", "iPad"];
const laneRank = (a, b) => (KINDS.indexOf(a.split(":")[0]) - KINDS.indexOf(b.split(":")[0])) || a.localeCompare(b);
function laneLabel(k, short = false) {
  const i = k.indexOf(":");
  if (i < 0) return k;
  const name = k.slice(i + 1).replace(/\.local$/, "");
  if (short) return name;
  const [l, r] = LANG === "zh" ? ["（", "）"] : [" (", ")"];
  return `${k.slice(0, i)}${l}${name}${r}`;
}
const multiDevice = () => { const c = {}; ((META && META.devices) || []).forEach(d => { c[d.kind] = (c[d.kind] || 0) + 1; }); return Object.values(c).some(n => n > 1); };
const col = e => `var(--e-${ROLE[e] && ROLE_ORDER.includes(ROLE[e]) ? ROLE[e] : "none"})`;
const onCol = e => `var(--on-${ROLE[e] && ROLE_ORDER.includes(ROLE[e]) ? ROLE[e] : "none"})`;
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "style") n.style.cssText = v; else if (k === "text") n.textContent = v;
    else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else n.setAttribute(k, v === true ? "" : v);
  }
  kids.flat().forEach(c => c != null && c !== false && n.append(c instanceof Node ? c : document.createTextNode(c)));
  return n;
};
const NS = "http://www.w3.org/2000/svg";
let measureCtx = null;  // width of a chart label in px, so label columns fit their text instead of a fixed guess
function textWidth(text, px = 11) {
  measureCtx = measureCtx || document.createElement("canvas").getContext("2d");
  measureCtx.font = `${px}px ${getComputedStyle(document.body).fontFamily}`;
  return measureCtx.measureText(text).width;
}
const sv = (tag, attrs = {}) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
const sum = o => EVALS.reduce((a, e) => a + (o[e] || 0), 0);
function fmt(sec) {
  sec = Math.round(sec || 0);
  if (sec < 60) return sec > 0 ? "<1m" : "0m";
  const tm = Math.round(sec / 60), h = Math.floor(tm / 60), m = tm % 60;  // round once: never "60m"
  return h ? `${h}h ${String(m).padStart(2, "0")}m` : `${m}m`;
}
const pct = (a, b) => b > 0 ? `${(a / b * 100).toFixed(a / b < 0.1 ? 1 : 0)}%` : "—";
const localDate = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const hm = x => new Date(x).toTimeString().slice(0, 5);
const weekdayName = d => { const w = t("weekdays"); return t("weekday", { d: w[d.getDay()] }); };
async function api(path) { const r = await fetch(path); const j = await r.json(); if (!r.ok || j.error) throw new Error(j.error || r.statusText); return j; }
async function post(name, body = {}) {
  const r = await fetch(`/api/action/${name}`, { method: "POST", headers: { "Content-Type": "application/json", "X-Timetrace-Token": TT_TOKEN }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) throw new Error(j.error || r.statusText);
  return j;
}

// ---------- tooltip ----------
const tip = document.getElementById("tip");
function showTip(ev, title, rows, extra) {
  tip.replaceChildren(el("div", { class: "t", text: title }));
  rows.forEach(([name, val, color]) => tip.append(el("div", { class: "r" }, el("b", { text: val }), el("i", { style: `background:${color}` }), el("span", { text: name }))));
  if (extra) tip.append(el("div", { class: "x", text: extra }));
  tip.style.display = "block";
  moveTip(ev);
}
function moveTip(ev) {
  const r = ev.target.getBoundingClientRect ? ev.target.getBoundingClientRect() : null;
  const x = ev.clientX ?? (r ? r.left + r.width / 2 : 0), y = ev.clientY ?? (r ? r.top : 0);
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = Math.min(window.innerWidth - w - 8, Math.max(8, x + 14)) + "px";
  tip.style.top = (y + h + 20 > window.innerHeight ? y - h - 12 : y + 14) + "px";
}
const hideTip = () => { tip.style.display = "none"; };
function hover(node, fn) {
  node.setAttribute("tabindex", "0"); node.classList.add("hit");
  node.addEventListener("pointerenter", e => fn(e)); node.addEventListener("pointermove", moveTip);
  node.addEventListener("pointerleave", e => { if (e.pointerType !== "touch") hideTip(); });  // a tap keeps the tip open
  node.addEventListener("focus", e => fn(e)); node.addEventListener("blur", hideTip);
}
document.addEventListener("pointerdown", e => { if (e.pointerType === "touch" && !(e.target.closest && e.target.closest(".hit"))) hideTip(); }, { passive: true });
window.addEventListener("scroll", hideTip, { passive: true });
const evalRows = (o, total) => EVALS.filter(e => o[e] > 0).map(e => [`${e}${total ? " · " + pct(o[e], total) : ""}`, fmt(o[e]), col(e)]);

function card(id, title, note) {
  const c = document.getElementById(id); c.replaceChildren(); c.hidden = false;
  c.append(el("h2", { text: title }));
  if (note !== null) c.append(el("p", { class: "note", text: note || "" }));
  return c;
}

// ---------- agent hand-off (tagging) ----------
const AGENT_CMD = 'claude "$(timetrace agent prompt)"';
let AGENT = null;
async function agentInfo() { if (!AGENT) AGENT = await api("/api/setup/agent"); return AGENT; }
async function copyText(text, btn) {
  try { await navigator.clipboard.writeText(text); }
  catch (e) {  // clipboard API unavailable: fall back to a selected textarea
    const ta = el("textarea", { style: "position:fixed;opacity:0" }); ta.value = text; document.body.append(ta); ta.select();
    document.execCommand("copy"); ta.remove();
  }
  if (btn) { const o = btn.textContent; btn.textContent = t("copied"); setTimeout(() => { btn.textContent = o; }, 1500); }
}
function cmdRow(text) {
  const b = el("button", { class: "btn", type: "button" }, t("copy"));
  b.addEventListener("click", () => copyText(text, b));
  return el("div", { class: "cmdrow" }, el("pre", { class: "cmd", text }), b);
}
function agentBox(onSkip) {
  const status = el("div", { class: "st", text: t("agentConnected") + "…" });
  const promptPre = el("pre", { class: "cmd prompt", text: "…" });
  const copyP = el("button", { class: "btn", type: "button" }, t("copyPrompt"));
  agentInfo().then(a => {
    const names = { claude: "Claude Code", codex: "Codex", opencode: "opencode", hermes: "Hermes" };
    status.textContent = t("agentConnected") + Object.entries(a.agents).map(([k, v]) =>
      `${names[k] || k} ${v.found ? (v.mcp ? "✓ " + t("agentOk") : "✗ " + t("agentNoMcp")) : "– " + t("agentMissing")}`).join(" · ");
    promptPre.textContent = a.prompt;
    copyP.onclick = () => copyText(a.prompt, copyP);
  }).catch(e => { status.textContent = e.message; });
  const box = el("div", { class: "agentbox" },
    el("b", { text: t("agentTitle") }), el("div", { class: "lead", text: t("agentLead") }), status,
    el("ol", {},
      el("li", {}, t("agentStep1"), cmdRow("timetrace agent install")),
      el("li", {}, t("agentStep2"), cmdRow(AGENT_CMD)),
      el("li", {}, t("agentStep3"), " ", copyP)),
    el("details", {}, el("summary", { text: t("agentShowPrompt") }), promptPre));
  if (onSkip) box.append(el("div", { class: "wiz-nav", style: "margin-top:10px" }, el("button", { class: "btn primary", type: "button", onclick: onSkip }, t("skipForNow"))));
  return box;
}

async function renderPending() {
  const b = document.getElementById("c-pending");
  b.hidden = true;
  if (!META || !META.setup_done || state.view !== "overview" || window.TT_READONLY) return;
  try { if (sessionStorage.getItem("tt-pending-dismissed")) return; } catch (e) {}
  let p;
  try { p = await api("/api/setup/pending"); } catch (e) { return; }
  if (!p.count || state.view !== "overview") return;
  const copyB = el("button", { class: "btn", type: "button" }, t("pendingAgent"));
  copyB.addEventListener("click", async () => copyText((await agentInfo()).prompt, copyB));
  b.replaceChildren(el("div", { class: "msg", text: t("pendingBanner", { n: p.count, v: fmt(p.seconds) }) }),
    el("button", { class: "btn", type: "button", onclick: () => { state.view = "setup"; wiz.step = 3; load(); } }, t("pendingTag")), copyB,
    el("button", { class: "btn", type: "button", "aria-label": t("dismiss"), onclick: () => { try { sessionStorage.setItem("tt-pending-dismissed", "1"); } catch (e) {} b.hidden = true; } }, "×"));
  b.hidden = false;
}

const OVERVIEW_CARDS = ["c-summary", "c-timeline", "c-daily", "c-heat", "c-hourly", "c-domains", "c-projects", "c-table"];
const hideCards = ids => ids.forEach(id => { document.getElementById(id).hidden = true; });

// ---------- overview ----------
function deviceLabel() { return data.device === "all" ? t("allDevicesShort") : t("onlyDevice", { d: { mac: "Mac", iphone: "iPhone", ipad: "iPad" }[data.device] || data.device.replace(/^name:/, "") }); }

// how much of an evaluation happened while a coding agent was working (e.g. a video while waiting for it)
function agentLine(e, v) {
  const a = data.by_eval_agent && data.by_eval_agent[e] || 0;
  if (!data.by_eval_agent || v <= 0 || a < 60) return null;
  return el("div", { class: "a", title: t("agentHint"), text: t("agentDuring", { v: fmt(a), p: pct(a, v) }) });
}

function renderSummary() {
  const c = card("c-summary", t("period"), rangeLabel());
  const total = data.total, days = data.range.days;
  if (total <= 0) { c.append(el("div", { class: "empty", text: t("emptyRange") })); return; }
  const hero = el("div", { class: "hero" },
    el("div", { class: "label", text: t("totalActive") }),
    el("div", { class: "value", text: fmt(total) }),
    el("div", { class: "meta", text: days > 1 ? t("perDayN", { v: fmt(total / days), n: days }) : deviceLabel() }));
  const tiles = el("div", { class: "tiles" });
  EVALS.slice(0, 4).forEach(e => {
    const v = data.by_eval[e] || 0;
    tiles.append(el("div", { class: "tile" },
      el("div", { class: "k" }, el("span", { class: "sw", style: `background:${col(e)}` }), e),
      el("div", { class: "v", text: fmt(v) }),
      el("div", { class: "d", text: `${pct(v, total)}${days > 1 ? " · " + t("perDay", { v: fmt(v / days) }) : ""}` }),
      agentLine(e, v)));
  });
  c.append(el("div", { class: "hero-row" }, hero, tiles));
  const bar = el("div", { class: "segbar", role: "img", "aria-label": EVALS.filter(e => data.by_eval[e] > 0).map(e => `${e} ${pct(data.by_eval[e], total)}`).join(", ") });
  EVALS.forEach(e => {
    const v = data.by_eval[e] || 0; if (v <= 0) return;
    const part = el("div", { style: `flex:${v} 1 0;background:${col(e)};color:${onCol(e)}` });
    bar.append(part);
    hover(part, ev => showTip(ev, e, [[pct(v, total), fmt(v), col(e)]]));
    requestAnimationFrame(() => { const s = pct(v, total); if (part.offsetWidth > s.length * 8 + 16) { part.textContent = s; part.style.paddingLeft = "8px"; } });
  });
  c.append(bar);
  const legend = el("div", { class: "legend" });
  META.evaluations.slice(0, 4).forEach(({ name, desc }) => legend.append(el("div", { class: "item" },
    el("span", { class: "sw", style: `background:${col(name)}` }), el("span", { text: name }), el("span", { class: "desc", text: (desc || "").split(/——| — /)[0] }))));
  c.append(legend);
  const devs = Object.keys(data.by_device).sort(laneRank);
  if (data.device === "all" && devs.length > 1) {
    const rows = el("div", { class: "devrows" });
    const devMax = Math.max(...devs.map(d => sum(data.by_device[d])));
    devs.forEach(d => {
      const o = data.by_device[d], tt = sum(o);
      const thin = el("div", { class: "thin", style: `width:${Math.max(1, tt / devMax * 100)}%` });
      EVALS.forEach(e => { if (o[e] > 0) { const p = el("div", { style: `flex:${o[e]} 1 0;background:${col(e)}` }); thin.append(p); hover(p, ev => showTip(ev, `${laneLabel(d)} · ${e}`, [[pct(o[e], tt), fmt(o[e]), col(e)]])); } });
      rows.append(el("div", { class: "lbl", text: laneLabel(d), title: laneLabel(d) }), thin, el("div", { class: "num", text: fmt(tt) }));
    });
    c.append(rows);
  }
  const rules = (META.duration_rules.rules || []);
  if (rules.length) c.append(el("div", { class: "rules", text: t("durationRules", { rules: rules.map(r => t("durationRule", { subs: r.subdomains.join("/"), m: r.over_minutes, ev: r.evaluation })).join(LANG === "zh" ? "；" : "; ") }) }));
}

function stackedColumns(container, vals, { divisor = 1, tickLabel = v => v.label, everyNth = 1, title = v => v.label } = {}) {
  const W = container.clientWidth || 800, H = 220, padL = 44, padB = 24, padT = 8;
  const plotW = W - padL - 4, plotH = H - padB - padT;
  const totals = vals.map(v => sum(v.evals) / divisor);
  const maxH = Math.max(...totals, 60) / 3600, steps = [0.25, 0.5, 1, 2, 3, 4, 6, 8, 12];
  const step = steps.find(s => maxH / s <= 4) || 12, top = Math.ceil(maxH / step) * step;
  const y = sec => padT + plotH - (sec / 3600) / top * plotH;
  const svg = sv("svg", { width: W, height: H, role: "img" });
  for (let k = 0; k <= top + 1e-9; k += step) {
    svg.append(sv("line", { x1: padL, x2: W - 4, y1: y(k * 3600), y2: y(k * 3600), stroke: k === 0 ? "var(--axis)" : "var(--grid)", "stroke-width": 1 }));
    const lab = sv("text", { x: padL - 6, y: y(k * 3600) + 4, "text-anchor": "end" }); lab.textContent = step < 1 ? `${Math.round(k * 60)}m` : `${k}h`; svg.append(lab);
  }
  const band = plotW / vals.length, bw = Math.min(24, band * 0.62);
  vals.forEach((v, i) => {
    const x = padL + band * i + (band - bw) / 2;
    let acc = 0; const segs = EVALS.map(e => [e, (v.evals[e] || 0) / divisor]).filter(([, s]) => s > 0);
    segs.forEach(([e, s], k) => {
      const y0 = y(acc), y1 = y(acc + s); acc += s;
      const h = y0 - y1 - (k > 0 ? 2 : 0); if (h < 0.6) return;
      if (k === segs.length - 1) {
        const r = Math.min(4, h, bw / 2);
        svg.append(sv("path", { d: `M${x},${y1 + h} V${y1 + r} Q${x},${y1} ${x + r},${y1} H${x + bw - r} Q${x + bw},${y1} ${x + bw},${y1 + r} V${y1 + h} Z`, fill: col(e) }));
      } else svg.append(sv("rect", { x, y: y1, width: bw, height: h, fill: col(e) }));
    });
    if (i % everyNth === 0) { const lab = sv("text", { x: padL + band * i + band / 2, y: H - 6, "text-anchor": "middle" }); lab.textContent = tickLabel(v); svg.append(lab); }
    const hit = sv("rect", { x: padL + band * i, y: padT, width: band, height: plotH, fill: "transparent" });
    hover(hit, ev => showTip(ev, `${title(v)} · ${fmt(totals[i])}`, evalRows(Object.fromEntries(EVALS.map(e => [e, (v.evals[e] || 0) / divisor])), totals[i])));
    svg.append(hit);
  });
  container.append(svg);
}

function renderDaily() {
  const c = document.getElementById("c-daily");
  if (data.range.days <= 1) { c.hidden = true; return; }
  card("c-daily", t("daily"), t("dailyNote"));
  const box = el("div"); c.append(box);
  stackedColumns(box, data.daily.map(d => ({ label: d.date, evals: d.evals })), {
    tickLabel: v => v.label.slice(5).replace("-", "/"), everyNth: data.daily.length > 14 ? 3 : 1,
    title: v => `${v.label} ${weekdayName(new Date(v.label + "T12:00"))}`,
  });
}

function renderHourly() {
  const days = data.range.days;
  const c = card("c-hourly", t("hourly"), days > 1 ? t("hourlyAvg", { n: days }) : t("hourlyOne"));
  const box = el("div"); c.append(box);
  stackedColumns(box, data.hourly.map(h => ({ label: String(h.hour), evals: h.evals })), {
    divisor: days, everyNth: 3, tickLabel: v => v.label.padStart(2, "0"),
    title: v => `${v.label.padStart(2, "0")}:00–${String(+v.label + 1).padStart(2, "0")}:00${days > 1 ? t("avgSuffix") : ""}`,
  });
}

// ---------- heatmap: hour of day x day (7 days) or weekday (longer ranges), one evaluation at a time ----------
function richT(key, vars) {  // t() with the filled-in values in bold
  const s = (I18N[LANG] || I18N.en)[key] ?? I18N.en[key] ?? key;
  return s.split(/(\{\w+\})/).filter(Boolean).map(part => { const m = part.match(/^\{(\w+)\}$/); return m ? el("b", { text: vars[m[1]] ?? "" }) : part; });
}
const clock = h => h === 24 ? "24:00" : `${String(h % 24).padStart(2, "0")}:00`;
const HEAT_T = v => 0.15 + 0.85 * Math.pow(v, 0.7);  // 0..1 share of the max -> position on the ramp
// One hue per ramp, keeping hue and most of its chroma: light mode runs pale tint -> full color, dark mode deep
// shade -> full color (CSS vars --heat-l0 / --heat-c0). Mixing toward the grey surface instead turns yellow olive.
const RELATIVE_COLOR = !!(window.CSS && CSS.supports && CSS.supports("color", "oklch(from red l c h)"));
function heatColor(color, v) {
  const f = HEAT_T(v).toFixed(3);
  return RELATIVE_COLOR ? `oklch(from ${color} calc(var(--heat-l0) + (l - var(--heat-l0)) * ${f}) calc(c * (var(--heat-c0) + (1 - var(--heat-c0)) * ${f})) h)` : null;
}
const heatAttrs = (color, v) => { const c = heatColor(color, v); return c ? { style: `fill:${c}` } : { fill: color, "fill-opacity": HEAT_T(v).toFixed(3) }; };
const heatSwatch = (color, v) => { const c = heatColor(color, v); return c ? `background:${c}` : `background:${color};opacity:${HEAT_T(v).toFixed(3)}`; };
function renderHeat() {
  const c = document.getElementById("c-heat");
  const H = data.heat;
  if (!H || data.range.days <= 1 || data.total <= 0) { c.hidden = true; return; }
  c.replaceChildren(); c.hidden = false;
  const ix = Object.fromEntries(H.evals.map((e, i) => [e, i]));
  const evs = EVALS.slice(0, 4);
  const sel = evs.find(e => ROLE[e] === state.heat) || null;
  const cellVal = hr => sel ? (hr[ix[sel]] || 0) : hr.reduce((a, b) => a + b, 0);
  const byWd = H.days.length > 14;
  let rows;
  if (!byWd) rows = H.days.map(d => { const dt = new Date(d.date + "T12:00"); return { label: `${weekdayName(dt)} ${d.date.slice(5).replace("-", "/")}`, title: `${d.date} ${weekdayName(dt)}`, h: d.h }; });
  else {
    rows = [1, 2, 3, 4, 5, 6, 0].map(w => ({ w, n: 0, label: t("weekday", { d: t("weekdays")[w] }), h: Array.from({ length: 24 }, () => H.evals.map(() => 0)) }));
    H.days.forEach(d => { const r = rows.find(x => x.w === new Date(d.date + "T12:00").getDay()); r.n++; d.h.forEach((hr, h) => hr.forEach((v, i) => { r.h[h][i] += v; })); });
    rows.forEach(r => { if (r.n) r.h = r.h.map(hr => hr.map(v => v / r.n)); r.title = `${r.label} · ${t("heatAvgN", { n: r.n })}`; });
  }
  // header: title + evaluation filter
  const seg = el("div", { class: "seg small", role: "group", "aria-label": t("heatFilter") });
  [["all", t("heatAll"), null], ...evs.map(e => [ROLE[e], e, col(e)])].forEach(([k, name, color]) => {
    const b = el("button", { type: "button", "aria-pressed": String((sel ? ROLE[sel] : "all") === k) }, color ? el("span", { class: "sw", style: `background:${color}` }) : null, name);
    b.addEventListener("click", () => { state.heat = k; saveState(); renderHeat(); });
    seg.append(b);
  });
  const title = `${sel || t("heatAll")} · ${data.range.key === "7d" ? t("heatTitle7") : t("heatTitleN", { n: data.range.days })}`;
  c.append(el("div", { class: "heat-head" }, el("div", {}, el("h2", { text: title }), el("p", { class: "note", text: byWd ? t("heatNoteWd", { n: H.days.length }) : t("heatNote7") })), seg));
  // one-line summary: where the selected time concentrates, and how much of it is late at night
  const colTot = Array(24).fill(0);
  H.days.forEach(d => d.h.forEach((hr, h) => { colTot[h] += cellVal(hr); }));
  const tot = colTot.reduce((a, b) => a + b, 0);
  if (tot <= 0) { c.append(el("div", { class: "empty", text: t("heatEmpty", { ev: sel || t("heatAll") }) })); return; }
  let best = -1, bi = 0;
  for (let i = 0; i < 24; i++) { const v = colTot[i] + colTot[(i + 1) % 24] + colTot[(i + 2) % 24]; if (v > best) { best = v; bi = i; } }
  const night = [22, 23, 0, 1, 2, 3, 4].reduce((a, h) => a + colTot[h], 0);
  c.append(el("div", { class: "heat-sum" }, ...richT("heatSum", { ev: sel || t("heatAllTime"), v: fmt(tot), a: clock(bi), b: clock(bi + 3 > 24 ? (bi + 3) % 24 : bi + 3), p: pct(best, tot), q: pct(night, tot) })));
  // grid
  const box = el("div"); c.append(box);
  const W = box.clientWidth || c.clientWidth - 36 || 800, narrow = W < 520;
  const padL = Math.ceil(Math.max(...rows.map(r => textWidth(r.label)))) + (narrow ? 6 : 10);
  const padT = 16, gap = 2, cw = (W - padL) / 24, ch = narrow ? Math.max(15, cw * 1.25) : Math.max(18, Math.min(30, cw * 0.95));
  const max = Math.max(...rows.flatMap(r => r.h.map(cellVal)), 1);
  const svg = sv("svg", { width: W, height: padT + rows.length * ch, role: "img", "aria-label": `${title}. ${c.querySelector(".heat-sum").textContent}` });
  const defs = sv("defs"); svg.append(defs);
  for (let h = 0; h < 24; h += narrow ? 6 : 3) { const lab = sv("text", { x: padL + h * cw + 1, y: 10 }); lab.textContent = String(h).padStart(2, "0"); svg.append(lab); }
  rows.forEach((r, i) => {
    const y = padT + i * ch;
    const lab = sv("text", { x: 0, y: y + ch / 2 + 4 }); lab.textContent = r.label; lab.style.fill = "var(--ink-2)"; svg.append(lab);
    r.h.forEach((hr, h) => {
      const v = cellVal(hr), x = padL + h * cw, g = sv("g", { class: "heat-cell" });
      const x0 = x + gap / 2, y0 = y + gap / 2, w = cw - gap, hh = ch - gap;
      if (v <= 0) g.append(sv("rect", { x: x0, y: y0, width: w, height: hh, rx: 3, fill: "var(--wash)" }));
      else if (sel) g.append(sv("rect", { x: x0, y: y0, width: w, height: hh, rx: 3, ...heatAttrs(col(sel), v / max) }));
      else {  // "all": the cell is cut vertically into one stripe per evaluation, as wide as its share of the hour
        const id = `hc-${i}-${h}`, clip = sv("clipPath", { id });
        clip.append(sv("rect", { x: x0, y: y0, width: w, height: hh, rx: 3 })); defs.append(clip);
        const stripes = sv("g", { "clip-path": `url(#${id})` });
        let xx = x0;
        H.evals.forEach((e, k) => {
          if (!(hr[k] > 0)) return;
          const sw = hr[k] / v * w;
          stripes.append(sv("rect", { x: xx, y: y0, width: sw + 0.4, height: hh, ...heatAttrs(col(e), v / max) }));  // +0.4: no hairline seams
          xx += sw;
        });
        g.append(stripes);
      }
      const when = `${r.title} · ${clock(h)}–${clock(h + 1)}${byWd ? t("heatAvg") : ""}`;
      hover(g, ev => showTip(ev, when, sel ? [[sel, fmt(v), col(sel)]] : evalRows(Object.fromEntries(H.evals.map((e, k) => [e, hr[k]])), v)));
      svg.append(g);
    });
  });
  box.append(svg);
  const ramp = el("div", { class: "ramp" });
  if (sel) {
    ramp.append(t("heatLess"));
    [0, 0.25, 0.5, 0.75, 1].forEach(f => ramp.append(el("i", { style: heatSwatch(col(sel), f) })));
    ramp.append(t("heatMore"), " · ", t("heatMax", { v: fmt(max) }));
  } else {
    ramp.append(el("span", { text: t("heatAllLegend", { v: fmt(max) }) }));
    evs.forEach(e => ramp.append(el("span", { class: "item" }, el("i", { style: `background:${col(e)};width:10px` }), e)));
  }
  c.append(ramp);
}

function barRow(parent, name, small, evals, maxTotal, { sub = false, onclick = null, tipTitle = name } = {}) {
  const tt = sum(evals);
  const nm = el("div", { class: "name" + (sub ? " sub" : "") + (onclick ? " row-btn" : ""), title: name }, name, small ? el("small", { text: small }) : null);
  if (onclick) { nm.addEventListener("click", onclick); nm.setAttribute("role", "button"); nm.setAttribute("tabindex", "0"); nm.addEventListener("keydown", e => (e.key === "Enter" || e.key === " ") && onclick()); }
  const track = el("div", { class: "track" + (sub ? " sub" : "") });
  const wrap = el("div", { style: `width:${Math.max(0.5, tt / maxTotal * 100)}%;display:flex;gap:2px;height:100%` });
  EVALS.forEach(e => {
    if (!(evals[e] > 0)) return;
    const s = el("div", { style: `flex:${evals[e]} 1 0;background:${col(e)}` });
    hover(s, ev => showTip(ev, `${tipTitle} · ${fmt(tt)}`, evalRows(evals, tt)));
    wrap.append(s);
  });
  if (wrap.lastChild) wrap.lastChild.style.borderRadius = "0 4px 4px 0";
  track.append(wrap);
  parent.append(nm, track, el("div", { class: "num", text: fmt(tt) }));
}

const expanded = new Set();
function renderDomains() {
  const c = card("c-domains", t("domains"), t("domainsNote"));
  if (!data.domains.length) { c.append(el("div", { class: "empty", text: t("noData") })); return; }
  const bars = el("div", { class: "bars" });
  const max = Math.max(...data.domains.map(d => sum(d.evals)));
  data.domains.forEach(d => {
    const toggle = () => { expanded.has(d.name) ? expanded.delete(d.name) : expanded.add(d.name); renderDomains(); };
    barRow(bars, `${expanded.has(d.name) ? "▾" : "▸"} ${d.name}`, pct(sum(d.evals), data.total), d.evals, max, { onclick: toggle, tipTitle: d.name });
    if (expanded.has(d.name)) d.subs.forEach(s => barRow(bars, s.name, "", s.evals, max, { sub: true, tipTitle: `${d.name} / ${s.name}` }));
  });
  c.append(bars);
}

function renderProjects() {
  const c = card("c-projects", t("projects"), t("projectsNote"));
  if (!data.projects.length) { c.append(el("div", { class: "empty", text: t("noData") })); return; }
  const bars = el("div", { class: "bars wide" });
  const max = Math.max(...data.projects.map(p => sum(p.evals)));
  data.projects.forEach(p => barRow(bars, p.project, `${[p.domain, p.subdomain].filter(Boolean).join("/")} · ${p.devices.map(d => laneLabel(d, true)).join("+")}`, p.evals, max, { tipTitle: p.project }));
  c.append(bars);
}

function renderTimeline() {
  const c = document.getElementById("c-timeline");
  if (data.range.days > 1 || !data.timeline.length) { c.hidden = true; return; }
  card("c-timeline", t("timeline"), t("timelineNote"));
  const box = el("div"); c.append(box);
  const lanes = [...new Set(data.timeline.map(s => s.device))].sort(laneRank);
  const t0 = new Date(data.range.start).getTime(), trips = rhythmTrips(t0, t0 + 86400000);
  if (trips.length) lanes.push(OUT_LANE);  // away from home, from the iPhone's leave / arrive log
  const labels = Object.fromEntries(lanes.map(d => { const s = d === OUT_LANE ? t("rOutLane") : laneLabel(d, true); return [d, s.length > 18 ? s.slice(0, 17) + "…" : s]; }));
  const W = box.clientWidth || c.clientWidth - 36 || 900, padL = Math.max(56, Math.min(150, 12 + Math.ceil(Math.max(...lanes.map(d => textWidth(labels[d], 12)))))), laneH = 22, gap = 14;
  const day0 = new Date(data.range.start).getTime();
  const marks = rhythmMarks(day0, day0 + 86400000), padT = marks.length ? 18 : 0;
  const H = padT + lanes.length * (laneH + gap) + 18;
  const x = v => padL + (v - day0) / 86400000 * (W - padL - 4);
  const svg = sv("svg", { width: W, height: H, role: "img", "aria-label": t("timelineAria") });
  for (let h = 0; h <= 24; h += 2) {
    const xx = x(day0 + h * 3600000);
    svg.append(sv("line", { x1: xx, x2: xx, y1: padT, y2: H - 18, stroke: "var(--grid)", "stroke-width": 1 }));
    const lab = sv("text", { x: xx, y: H - 4, "text-anchor": "middle" }); lab.textContent = String(h).padStart(2, "0"); svg.append(lab);
  }
  let lastLabel = -1e9;
  marks.forEach(m => {  // getting up / falling asleep, from the rhythm analysis
    const xx = x(m.v);
    svg.append(sv("line", { x1: xx, x2: xx, y1: padT - 4, y2: H - 18, stroke: "var(--sleep)", "stroke-width": 1.5, "stroke-dasharray": "4 3" }));
    const txt = t(m.k, { t: hm(m.v) }), w = textWidth(txt);
    const anchor = xx + w + 4 > W ? "end" : "start", lx = anchor === "end" ? xx - 4 : xx + 4;
    if (Math.abs(lx - lastLabel) < w + 8) return;  // too close to the previous label: the line alone is enough
    lastLabel = lx;
    const lab = sv("text", { x: lx, y: 11, "text-anchor": anchor }); lab.textContent = txt; lab.style.fill = "var(--ink-2)"; svg.append(lab);
  });
  lanes.forEach((d, i) => {
    const y0 = padT + i * (laneH + gap);
    const lab = sv("text", { x: 0, y: y0 + laneH / 2 + 4 }); lab.textContent = labels[d]; lab.style.fill = "var(--ink-2)"; lab.style.fontSize = "12px"; svg.append(lab);
    svg.append(sv("rect", { x: padL, y: y0, width: W - padL - 4, height: laneH, fill: "var(--wash)", rx: 4 }));
    if (d === OUT_LANE) trips.forEach(([a, b]) => {
      const r = sv("rect", { x: x(a), y: y0 + 5, width: Math.max(2, x(b) - x(a)), height: laneH - 10, fill: "var(--ink-2)", rx: 3 });
      hover(r, ev => showTip(ev, `${hm(a)}–${hm(b)} · ${fmt((b - a) / 1000)}`, [[t("rOutLane"), fmt((b - a) / 1000), "var(--ink-2)"]]));
      svg.append(r);
    });
    data.timeline.filter(s => s.device === d).forEach(s => {
      const a = new Date(s.start).getTime(), b = new Date(s.end).getTime();
      const xa = x(a), w = Math.max(1.5, x(b) - xa);
      const r = sv("rect", { x: xa, y: y0, width: w, height: laneH, fill: col(s.evaluation), rx: w > 6 ? 2 : 0 });
      hover(r, ev => showTip(ev, `${hm(a)}–${hm(b)} · ${fmt((b - a) / 1000)}${lanes.length > 1 ? " · " + laneLabel(d) : ""}`, [[s.evaluation, s.app, col(s.evaluation)]],
        `${[s.domain, s.subdomain, s.project].filter(Boolean).join(" / ")}${s.rule ? "  · " + s.rule : ""}`));
      svg.append(r);
    });
  });
  box.append(svg);
}

function renderTable() {
  const c = card("c-table", t("table"), t("tableNote"));
  const det = el("details"); det.append(el("summary", { text: t("tableExpand", { n: data.apps.length }) }));
  const tbl = el("table");
  tbl.append(el("thead", {}, el("tr", {}, el("th", { text: t("colDevice") }), el("th", { text: t("colApp") }), el("th", { text: t("colDomain") }), el("th", { text: t("colProject") }),
    ...EVALS.slice(0, 4).map(e => el("th", { class: "n", text: e })), el("th", { class: "n", text: t("colTotal") }))));
  const tb = el("tbody");
  data.apps.forEach(a => tb.append(el("tr", {}, el("td", { text: laneLabel(a.device) }), el("td", { text: a.app }), el("td", { text: a.domain }), el("td", { text: a.project }),
    ...EVALS.slice(0, 4).map(e => el("td", { class: "n", text: a.evals[e] > 0 ? fmt(a.evals[e]) : "" })), el("td", { class: "n", text: fmt(sum(a.evals)) }))));
  tbl.append(tb); det.append(el("div", { class: "tablewrap" }, tbl)); c.append(det);
}

// ---------- rhythm: per waking day (getting up -> falling asleep), deep focus and phone pickups ----------
// Loaded next to /api/data: it reads every device and a margin around the range, so it can take a moment.
let rh = { q: "", data: null, error: null, loading: false };
const FOCUS_EVALS = () => EVALS.filter(e => ROLE[e] === "create" || ROLE[e] === "grow");
const dayStart = date => new Date(date + "T00:00").getTime();
const relMin = (iso, date) => (new Date(iso).getTime() - dayStart(date)) / 60000;
function clockAt(m) {  // minutes from the waking day's midnight -> "04:12" / "次日 04:12" / "前一天 23:40"
  if (m == null || isNaN(m)) return "—";
  const mm = Math.floor(m + 1e-6), d = Math.floor(mm / 1440), r = ((mm % 1440) + 1440) % 1440;  // floor, like hm()
  const s = `${String(Math.floor(r / 60)).padStart(2, "0")}:${String(r % 60).padStart(2, "0")}`;
  return d > 0 ? t("rNextDay", { t: s }) : d < 0 ? t("rPrevDay", { t: s }) : s;
}
const clockOf = (iso, date) => iso ? clockAt(relMin(iso, date)) : "—";
const dayLabel = date => { const d = new Date(date + "T12:00"); return `${date.slice(5).replace("-", "/")} ${weekdayName(d)}`; };
function rtile(k, v, d, color) {
  return el("div", { class: "tile" }, el("div", { class: "k" }, color ? el("span", { class: "sw", style: `background:${color}` }) : null, k),
    el("div", { class: "v", text: v }), d ? el("div", { class: "d", text: d }) : null);
}

// ---------- 作息与专注 view: one waking day (getting up -> falling asleep) or a range of them ----------
const RH_CARDS = ["c-rh-sum", "c-rh-time", "c-rh-periods", "c-rh-focus", "c-rh-night", "c-rh-chart"];
const MKIND = { wake_min: "clock", sleep_min: "clock", slept: "dur", awake: "dur", focus: "dur", longest: "dur", work: "dur", short: "dur",
  out: "dur", back: "dur", focus_count: "count", pickups: "count", quick: "count", at_work: "count", steps: "steps" };
function mval(m, v) {
  if (v == null) return "—";
  const k = MKIND[m];
  return k === "clock" ? clockAt(v) : k === "dur" ? fmt(v) : k === "steps" ? stepsFmt(v) : t("rTimes", { n: Math.round(v * 10) / 10 });
}
function mdelta(m, v, b) {  // "晚 24m" / "多 3 次" / "持平" — numbers only, no judgement
  if (v == null || b == null) return null;
  const d = v - b, a = Math.abs(d), k = MKIND[m];
  if (k === "clock" ? a < 5 : k === "dur" ? a < 60 : k === "steps" ? a < 100 : a < 0.5) return t("dSame");
  if (k === "clock") return t(d > 0 ? "dLater" : "dEarlier", { v: fmt(a * 60) });
  const v2 = k === "dur" ? fmt(a) : k === "steps" ? t("dSteps", { n: stepsFmt(a) }) : t("rTimes", { n: Math.round(a * 10) / 10 });
  return t(d > 0 ? "dMore" : "dLess", { v: v2 });
}
const workLabel = () => FOCUS_EVALS().join("/") || t("rWorkEvals");
const PLABEL = key => key === "pre" ? t("pPre") : key.includes("-") ? t("pWake", { a: key.split("-")[0], b: key.split("-")[1] }) : t("pClock_" + key);
// tile: value, then one line per baseline: "近 7 天 12:10 · 晚 24m"
function ctile(label, m, v, bases, sub) {
  const lines = bases.map(([name, B]) => {
    const b = B && B.metrics[m];
    if (b == null) return null;
    const dl = mdelta(m, v, b);
    return el("div", { class: "cmp" }, el("span", { class: "cl", text: name }), el("span", { class: "cb", text: mval(m, b) }), dl ? el("span", { class: "cd", text: dl }) : null);
  });
  return el("div", { class: "tile ctile" }, el("div", { class: "k", text: label }), el("div", { class: "v", text: mval(m, v) }),
    sub ? el("div", { class: "d", text: sub }) : null, ...lines);
}
function baseNote(R, single) {
  const B = R.baseline;
  if (!B) return "";
  return single ? t("rhBaseNote", { n7: B.b7.n, n30: B.b30.n, f30: B.b30.n_full }) : t("rhBaseNoteRange", { n: B.b30.n, f: B.b30.n_full });
}

// ---------- summary panels: 作息 / 专注 / 分心, each = key numbers with colored deltas + a compare chart ----------
// Up is good (+1), bad (-1) or neither (0, e.g. getting up later): the delta's color says which, its arrow the direction.
const GOOD_DIR = { bed_min: 0, wake_min: 0, sleep_min: 0, slept: 1, awake: 0, focus: 1, focus_count: 1, longest: 1, work: 1, short: -1,
  pickups: -1, quick: 0, at_work: -1, back: -1, out: 0, steps: 1 };
function dbadge(m, v, b, label) {
  if (v == null || b == null) return null;
  const d = v - b, a = Math.abs(d), k = MKIND[m];
  const tipText = t("dTip", { p: label, v: mval(m, b) });
  if (k === "clock" ? a < 5 : k === "dur" ? a < 60 : k === "steps" ? a < 100 : a < 0.5)
    return el("span", { class: "dl same", title: tipText }, "≈ ", t("dSameShort"), el("small", { text: label }));
  const tone = !GOOD_DIR[m] ? "neutral" : Math.sign(d) === GOOD_DIR[m] ? "good" : "bad";
  const mag = k === "clock" ? t(d > 0 ? "dLaterShort" : "dEarlierShort", { v: fmt(a * 60) }) : k === "dur" ? fmt(a) : k === "steps" ? stepsFmt(a) : String(Math.round(a * 10) / 10);
  return el("span", { class: `dl ${tone}`, title: tipText }, `${d > 0 ? "▲" : "▼"} ${mag}`, el("small", { text: label }));
}
function kpiValue(m, v, valText) {
  const s = valText ?? mval(m, v), i = s.lastIndexOf(" ");
  if (MKIND[m] === "clock" && i > 0 && /\d:\d\d/.test(s.slice(i + 1)) && !/\d:\d\d/.test(s.slice(0, i)))  // "次日 05:49" / "05:49 (+1)"
    return el("div", { class: "v" }, el("small", { text: s.slice(0, i) }), s.slice(i + 1));
  if (MKIND[m] === "clock" && /\(([+−-]1)\)$/.test(s)) { const [time, tag] = s.split(" "); return el("div", { class: "v" }, time, el("small", { text: " " + tag })); }
  return el("div", { class: "v", text: s });
}
function kpi(label, m, v, bases, valText, sub) {
  return el("div", { class: "kpi" }, el("div", { class: "l", text: label }), kpiValue(m, v, valText),
    sub ? el("div", { class: "s", text: sub }) : null,
    el("div", { class: "dls" }, ...bases.map(([lab, B]) => dbadge(m, v, B && B.metrics[m], lab))));
}
// rows: [{label, M (metrics), cur, live}] drawn on one scale; the current row in color, history in grey
function cmpChart(rows, { lo, hi, ticks, draw, right, aria }) {
  const box = el("div", { class: "cmpchart" });
  requestAnimationFrame(() => {
    const W = box.clientWidth || 300, labW = Math.ceil(Math.max(...rows.map(r => textWidth(r.label)))) + 8;
    const rightW = Math.ceil(Math.max(0, ...rows.map(r => textWidth(right(r) || "")))) + 8;
    const rowH = 22, barH = 12, padT = ticks ? 16 : 2, H = padT + rows.length * rowH;
    const x = v => labW + (Math.min(Math.max(v, lo), hi) - lo) / Math.max(1e-9, hi - lo) * Math.max(10, W - labW - rightW);
    const svg = sv("svg", { width: W, height: H, role: "img", "aria-label": aria });
    (ticks || []).forEach(([v, txt, strong]) => {
      svg.append(sv("line", { x1: x(v), x2: x(v), y1: padT - 3, y2: H, stroke: strong ? "var(--axis)" : "var(--grid)", "stroke-width": 1, "stroke-dasharray": strong ? "3 3" : null }));
      const lab = sv("text", { x: x(v), y: 10, "text-anchor": "middle" }); lab.textContent = txt; svg.append(lab);
    });
    rows.forEach((r, i) => {
      const y = padT + i * rowH, by = y + (rowH - barH) / 2;
      const lab = sv("text", { x: 0, y: y + rowH / 2 + 4 }); lab.textContent = r.label; lab.style.fill = r.cur ? "var(--ink)" : "var(--muted)";
      if (r.cur) lab.style.fontWeight = "600";
      svg.append(lab);
      const g = sv("g", { opacity: r.cur ? 1 : 0.45 });
      draw(g, r, x, by, barH);
      svg.append(g);
      const val = right(r);
      if (val) { const tx = sv("text", { x: W, y: y + rowH / 2 + 4, "text-anchor": "end" }); tx.textContent = val; tx.style.fill = r.cur ? "var(--ink)" : "var(--muted)"; svg.append(tx); }
    });
    box.append(svg);
  });
  return box;
}
const legendRow = items => el("div", { class: "legend mini" }, ...items.map(([color, name]) => el("div", { class: "item" }, el("span", { class: "sw", style: color }), el("span", { text: name }))));

function rhPanels(cur, rows, bases, R, extra) {
  const M = cur.M, focusBase = col(FOCUS_EVALS()[0] || EVALS[0]);
  const panel = (title, kpis, chart, legend) => el("div", { class: "rpanel" }, el("h3", { text: title }), el("div", { class: "kpis" }, ...kpis), chart, legend);
  // 作息: one clock axis, sleep then waking time per row
  const sleepEnd = r => r.M.sleep_min ?? (r.live ? r.M.wake_min + (r.awake || 0) / 60 : null);
  const mins = rows.flatMap(r => [r.M.bed_min, r.M.wake_min, sleepEnd(r)]).filter(v => v != null);
  const lo = Math.floor(Math.min(...mins) / 180) * 180, hi = Math.ceil(Math.max(...mins) / 180) * 180;
  const ticks = [];
  for (let m = lo; m <= hi; m += (hi - lo > 1080 ? 360 : 180)) ticks.push([m, String(((m / 60) % 24 + 24) % 24).padStart(2, "0"), ((m % 1440) + 1440) % 1440 === 0]);
  const sleepChartBox = cmpChart(rows, { lo, hi, ticks, aria: t("pSleep"),
    draw: (g, r, x, y, h) => {
      const band = (a, b, fill, dashed) => { if (a == null || b == null || b <= a) return;
        g.append(sv("rect", { x: x(a), y, width: Math.max(1.5, x(b) - x(a)), height: h, fill, rx: 3, ...(dashed ? { stroke: "var(--axis)", "stroke-dasharray": "3 2" } : {}) })); };
      band(r.M.bed_min, r.M.wake_min, "var(--sleep)");
      band(r.M.wake_min, sleepEnd(r), "var(--awake)", r.live && r.M.sleep_min == null);
    },
    right: r => r.M.slept != null ? fmt(r.M.slept) : "" });
  const sleepPanel = panel(t("pSleep"), [
    kpi(t("rWake"), "wake_min", M.wake_min, bases),
    kpi(t("rSleep"), "sleep_min", M.sleep_min, bases, M.sleep_min == null && cur.live ? t("rNotYet") : null),
    kpi(t("rColSlept"), "slept", M.slept, bases),
  ], sleepChartBox, legendRow([["background:var(--sleep)", t("rLegSleep")], ["background:var(--awake)", t("rLegAwake")]]));
  // 专注: Create/Grow time split by uninterrupted length
  const parts = r => { const f = r.M.focus || 0, s = r.M.short || 0, w = r.M.work || 0; return [f, Math.max(0, w - f - s), s]; };
  const wmax = Math.max(1, ...rows.map(r => r.M.work || 0));
  const lv = [1, 0.4, 0.04];
  const focusChart = cmpChart(rows, { lo: 0, hi: wmax, aria: t("pFocus"),
    draw: (g, r, x, y, h) => { if (r.M.work == null) return; let acc = 0;
      parts(r).forEach((v, k) => { if (v <= 0) return; const a = x(acc), b = x(acc + v); acc += v;
        g.append(sv("rect", { x: a, y, width: Math.max(1, b - a - 1), height: h, rx: 2, ...heatAttrs(focusBase, lv[k]) })); }); },
    right: r => r.M.work != null ? fmt(r.M.work) : "—" });
  const m = Math.round(R.settings.focus_min / 60), m2 = Math.round(R.settings.mid_min / 60);
  const focusPanel = panel(t("pFocus"), [
    kpi(t("rFocus"), "focus", M.focus, bases),
    kpi(workLabel(), "work", M.work, bases),
    kpi(t("pShort", { m: m2 }), "short", M.short, bases),
  ], focusChart, legendRow([[heatSwatch(focusBase, 1), t("rLong", { m })], [heatSwatch(focusBase, 0.4), t("rMid", { a: m2, b: m })], [heatSwatch(focusBase, 0.04), t("rShort", { m: m2 })]]));
  // 分心: pickups, the part during work darker
  const pmax = Math.max(1, ...rows.map(r => r.M.pickups || 0));
  const pickChart = cmpChart(rows, { lo: 0, hi: pmax, aria: t("pDistract"),
    draw: (g, r, x, y, h) => { if (r.M.pickups == null) return; const w = Math.min(r.M.at_work || 0, r.M.pickups);
      if (w > 0) g.append(sv("rect", { x: x(0), y, width: Math.max(1, x(w) - x(0) - 1), height: h, rx: 2, fill: "var(--ink-2)" }));
      if (r.M.pickups > w) g.append(sv("rect", { x: x(w), y, width: Math.max(1, x(r.M.pickups) - x(w)), height: h, rx: 2, fill: "var(--awake)" })); },
    right: r => r.M.pickups != null ? `${Math.round(r.M.pickups)}${r.M.at_work != null ? " · " + Math.round(r.M.at_work) : ""}` : "—" });
  const distractPanel = panel(t("pDistract"), [
    kpi(t("rPickups"), "pickups", M.pickups, bases),
    kpi(t("rAtWork"), "at_work", M.at_work, bases),
    kpi(t("pBack"), "back", M.back, bases),
  ], pickChart, legendRow([["background:var(--ink-2)", t("rAtWork")], ["background:var(--awake)", t("pOtherPickups")]]));
  const wrap = el("div", { class: "rpanels" }, sleepPanel, focusPanel, distractPanel);
  if (extra && extra.length) wrap.append(el("div", { class: "rextra" }, ...extra));
  return wrap;
}

function renderRhythmView() {
  hideCards([...OVERVIEW_CARDS, ...RH_CARDS, "c-calendar", "c-setup", "c-pending", "c-phone", "c-settings"]);
  if (rh.error) { const c = card("c-rh-sum", t("error")); c.append(el("div", { class: "err", text: rh.error })); return; }
  const R = rh.data;
  if (!R) { const c = card("c-rh-sum", t("rhythmView"), null); c.append(el("div", { class: "empty", text: t("rLoading") })); return; }
  if (!R.days.length) { const c = card("c-rh-sum", t("rhythmView"), t("rhNote")); c.append(el("div", { class: "empty", text: t("rNone", { h: Math.round(R.settings.main_sleep / 3600) }) })); return; }
  const single = ["today", "yesterday", "day"].includes(state.range) && R.days.length === 1;
  if (single) rhDay(R.days[0], R); else rhRange(R);
  document.getElementById("updated").textContent = t("updated", { t: hm(R.generated_at) });
}

function rhDay(d, R) {
  const B = R.baseline;
  const title = d.sleep ? t("rhDayTitle", { d: dayLabel(d.date), w: clockOf(d.wake, d.date), s: clockOf(d.sleep, d.date) })
    : t("rhDayTitleUp", { d: dayLabel(d.date), w: clockOf(d.wake, d.date) });
  const c = card("c-rh-sum", title, `${t("rhNote")} ${baseNote(R, true)}`);
  const M = d.metrics;
  const rows = [{ label: t("pThisDay"), M, cur: true, live: d.ongoing, awake: d.awake }];
  if (B) rows.push({ label: t("cmp7"), M: B.b7.metrics }, { label: t("cmp30"), M: B.b30.metrics });
  const short = [[t("b7Short"), B && B.b7], [t("b30Short"), B && B.b30]].filter(x => x[1]);
  const extra = [M.out != null ? kpi(t("rOut"), "out", M.out, short, null, d.out ? t("rOutN", { n: d.out.count }) : null) : null,
    M.steps != null ? kpi(t("rSteps"), "steps", M.steps, short) : null].filter(Boolean);
  c.append(rhPanels({ M, live: d.ongoing }, rows, short, R, extra));
  rhTrends(c, R, [d]);
  rhTimeline(d, R);
  rhPeriods(d.periods, B ? B.b30 : null, R, true);
  rhFocus(d, R);
  rhNight(d, R);
}

function rhRange(R) {
  const B = R.baseline, S = R.summary, days = R.days, sel = B ? B.metrics : {};
  const c = card("c-rh-sum", t("rhRangeTitle", { n: days.length }), `${t("rhNoteRange")} ${baseNote(R, false)}`);
  const rows = [{ label: t("pTheseDays", { n: days.length }), M: sel, cur: true }];
  if (B) rows.push({ label: t("cmpPrev30"), M: B.b30.metrics });
  const short = B ? [[t("bPrevShort"), B.b30]] : [];
  const extra = [sel.out != null ? kpi(t("rhOutMed"), "out", sel.out, short) : null, sel.steps != null ? kpi(t("rhStepsMed"), "steps", sel.steps, short) : null].filter(Boolean);
  c.append(rhPanels({ M: sel }, rows, short, R, extra));
  rhTrends(c, R, days);
  if (days.some(d => d.ongoing)) c.append(el("p", { class: "note", style: "margin:8px 0 0", text: t("rOngoingNote") }));
  const ch = card("c-rh-chart", t("rhChartTitle"), t("rhChartNote"));
  sleepChart(ch, R);
  const det = el("details", { style: "margin-top:12px" }, el("summary", { text: t("rTable") }));
  const tbl = el("table");
  const heads = ["rColDay", "rWake", "rSleep", "rColSlept", "rColAwake", "rFocus", "rPickups", "rAtWork", "rColBack"];
  tbl.append(el("thead", {}, el("tr", {}, ...heads.map((h, i) => el("th", { class: i > 2 ? "n" : null, text: t(h) })))));
  const tb = el("tbody");
  days.forEach(d => tb.append(el("tr", {},
    el("td", { text: dayLabel(d.date) }), el("td", { text: clockOf(d.wake, d.date) }), el("td", { text: d.ongoing ? t("rNotYet") : clockOf(d.sleep, d.date) }),
    el("td", { class: "n", text: fmt(d.slept) }), el("td", { class: "n", text: fmt(d.awake) }), el("td", { class: "n", text: fmt(d.focus.seconds) }),
    el("td", { class: "n", text: String(d.pickups.count) }), el("td", { class: "n", text: String(d.pickups.at_work) }),
    el("td", { class: "n", text: d.pickups.back_median != null ? fmt(d.pickups.back_median) : "—" }))));
  tbl.append(tb); det.append(el("div", { class: "tablewrap" }, tbl)); ch.append(det);
  if (B && B.selected) rhPeriods(B.selected.periods, B.b30, R, false);
  const fc = card("c-rh-focus", t("rhFocusCard"), t("rhFocusNoteRange"));
  workBar(fc, S.work, S.focus, S.work_mid, S.work_short, R.settings, true);
}

// ---------- trends: the last 30 waking days, one small chart per key number, laid out under the three panels ----------
// Bars for amounts, dots for clock times; the day(s) shown in color, earlier days grey, the 30-day median dashed.
function miniChart(m, series, median, color) {
  const box = el("div", { class: "minichart" });
  requestAnimationFrame(() => {
    const W = box.clientWidth || 300, H = 74, padT = 6, padB = 14;
    const vals = series.map(s => s.v).filter(v => v != null);
    if (!vals.length) { box.append(el("div", { class: "note", text: "—" })); return; }
    const clock = MKIND[m] === "clock";
    let lo = clock ? Math.min(...vals, median ?? Infinity) - 30 : 0, hi = Math.max(...vals, median ?? 0) * (clock ? 1 : 1.08) + (clock ? 30 : 0);
    if (hi <= lo) hi = lo + 1;
    const labs = clock ? [clockAt(hi - 30), clockAt(lo + 30)] : [mval(m, hi / 1.08), ""];
    const padL = Math.ceil(Math.max(...labs.map(l => textWidth(l, 10)))) + 6;
    const band = (W - padL) / series.length, y = v => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const svg = sv("svg", { width: W, height: H, role: "img", "aria-label": t("m_" + m) || m });
    [[hi - (clock ? 30 : 0), labs[0]], [clock ? lo + 30 : 0, labs[1]]].forEach(([v, txt]) => {
      if (!txt) return; const tx = sv("text", { x: padL - 4, y: y(clock ? v : hi / 1.08) + 3, "text-anchor": "end" }); tx.textContent = txt; tx.style.fontSize = "10px"; svg.append(tx);
    });
    svg.append(sv("line", { x1: padL, x2: W, y1: H - padB, y2: H - padB, stroke: "var(--axis)", "stroke-width": 1 }));
    if (median != null) svg.append(sv("line", { x1: padL, x2: W, y1: y(median), y2: y(median), stroke: "var(--ink-2)", "stroke-width": 1, "stroke-dasharray": "3 3", opacity: 0.7 }));
    const pts = [];
    series.forEach((s, i) => {
      const cx = padL + band * i + band / 2;
      if (s.v != null) {
        const fill = s.cur ? color : "var(--awake)";
        if (clock) { svg.append(sv("circle", { cx, cy: y(s.v), r: s.cur ? 3.5 : 2.5, fill })); pts.push(`${cx},${y(s.v)}`); }
        else { const bw = Math.max(1.5, Math.min(14, band * 0.66)), top = y(s.v);
          svg.append(sv("rect", { x: cx - bw / 2, y: top, width: bw, height: Math.max(0.5, H - padB - top), fill, rx: Math.min(2, bw / 2) })); }
      }
      const hit = sv("rect", { x: padL + band * i, y: 0, width: band, height: H, fill: "transparent" });
      hover(hit, ev => showTip(ev, `${dayLabel(s.date)}${s.live ? " · " + t("rhSoFar") : ""}`, [[t("m_" + m) || m, mval(m, s.v), s.cur ? color : "var(--awake)"]],
        median != null ? t("rhMed", { v: mval(m, median) }) : ""));
      svg.append(hit);
    });
    if (clock && pts.length > 1) svg.insertBefore(sv("polyline", { points: pts.join(" "), fill: "none", stroke: "var(--awake)", "stroke-width": 1 }), svg.firstChild);
    const first = series[0], last = series[series.length - 1];
    [[padL, first, "start"], [W, last, "end"]].forEach(([xx, s, anchor]) => { const tx = sv("text", { x: xx, y: H - 2, "text-anchor": anchor }); tx.textContent = s.date.slice(5).replace("-", "/"); tx.style.fontSize = "10px"; svg.append(tx); });
    box.append(svg);
  });
  return box;
}

function rhTrends(c, R, current) {
  const B = R.baseline;
  if (!B || !B.history || !B.history.length) return;
  const series = m => [...B.history.map(h => ({ date: h.date, v: h[m] })), ...current.map(d => ({ date: d.date, v: d.metrics[m], cur: true, live: d.ongoing }))];
  const med = m => B.b30.metrics[m];
  const focusColor = col(FOCUS_EVALS()[0] || EVALS[0]);
  const cols = [
    [t("pSleep"), "var(--sleep)", ["wake_min", "slept"]],
    [t("pFocus"), focusColor, ["focus", "short"]],
    [t("pDistract"), "var(--ink-2)", ["pickups", "at_work"]],
  ];
  const grid = el("div", { class: "trends" });
  cols.forEach(([title, color, ms]) => {
    const colEl = el("div", { class: "tcol" });
    ms.forEach(m => {
      const s = series(m), now = current.length === 1 ? current[0].metrics[m] : null;
      colEl.append(el("div", { class: "mini" },
        el("div", { class: "mh" }, el("span", { class: "mt", text: m === "short" ? t("pShort", { m: Math.round(R.settings.mid_min / 60) }) : t("m_" + m) }),
          el("span", { class: "mm", text: t("rhMed", { v: mval(m, med(m)) }) })),
        miniChart(m, s, med(m), color)));
    });
    grid.append(colEl);
  });
  c.append(el("div", { class: "trendwrap" }, el("h3", { text: t("rhTrends", { n: B.history.length + current.length }) }), grid));
}

// From falling asleep the night before to falling asleep again: sleep, each device, deep focus, time away.
function rhTimeline(d, R) {
  const c = card("c-rh-time", t("rhTimeline"), t("rhTimelineNote"));
  const box = el("div"); c.append(box);
  const a = new Date(d.fell_asleep).getTime(), w = new Date(d.wake).getTime();
  const b = d.sleep ? new Date(d.sleep).getTime() : new Date(R.generated_at).getTime();
  const segs = d.timeline || [];
  const devs = [...new Set(segs.map(s => s.lane))].sort(laneRank);
  const lanes = [["sleep", t("laneSleep")], ...devs.map(x => [x, x]), ["focus", t("rFocus")], ...(d.out && d.out.trips.length ? [["out", t("rOutLane")]] : [])];
  const W = box.clientWidth || c.clientWidth - 36 || 900, padL = Math.ceil(Math.max(...lanes.map(([, l]) => textWidth(l, 12)))) + 12, laneH = 20, gap = 10, padT = 18;
  const H = padT + lanes.length * (laneH + gap) + 16;
  const x = v => padL + (v - a) / Math.max(1, b - a) * (W - padL - 4);
  const svg = sv("svg", { width: W, height: H, role: "img", "aria-label": t("rhTimeline") });
  const step = (b - a) / 3600000 > 30 ? 4 : 2;  // hour ticks
  const first = new Date(a); first.setMinutes(0, 0, 0); first.setHours(first.getHours() + 1);
  for (let tt = first.getTime(); tt < b; tt += 3600000) {
    const dt = new Date(tt), h = dt.getHours();
    if (h % step) continue;
    const xx = x(tt);
    svg.append(sv("line", { x1: xx, x2: xx, y1: padT - 2, y2: H - 16, stroke: h === 0 ? "var(--axis)" : "var(--grid)", "stroke-width": 1, "stroke-dasharray": h === 0 ? "3 3" : null }));
    const lab = sv("text", { x: xx, y: H - 3, "text-anchor": "middle" }); lab.textContent = String(h).padStart(2, "0"); svg.append(lab);
    if (h === 0) { const cap = sv("text", { x: xx + 4, y: 10 }); cap.textContent = localDate(dt).slice(5).replace("-", "/"); cap.style.fill = "var(--ink-2)"; svg.append(cap); }
  }
  [[t("rMarkSleep", { t: hm(a) }), a, "start"], [t("rMarkWake", { t: hm(w) }), w, "start"], ...(d.sleep ? [[t("rMarkSleep", { t: hm(b) }), b, "end"]] : [])].forEach(([txt, v, anchor]) => {
    svg.append(sv("line", { x1: x(v), x2: x(v), y1: padT - 2, y2: H - 16, stroke: "var(--sleep)", "stroke-width": 1.5, "stroke-dasharray": "4 3" }));
    const lab = sv("text", { x: x(v) + (anchor === "end" ? -4 : 4), y: 10, "text-anchor": anchor }); lab.textContent = txt; lab.style.fill = "var(--ink-2)"; svg.append(lab);
  });
  lanes.forEach(([key, label], i) => {
    const y0 = padT + i * (laneH + gap);
    const lab = sv("text", { x: 0, y: y0 + laneH / 2 + 4 }); lab.textContent = label; lab.style.fill = "var(--ink-2)"; lab.style.fontSize = "12px"; svg.append(lab);
    svg.append(sv("rect", { x: padL, y: y0, width: W - padL - 4, height: laneH, fill: "var(--wash)", rx: 4 }));
    const bar = (s, e, fill, tipTitle, rows, extra, hgt = laneH, dy = 0) => {
      const xa = x(s), ww = Math.max(1.5, x(e) - xa);
      const r = sv("rect", { x: xa, y: y0 + dy, width: ww, height: hgt, fill, rx: ww > 6 ? 2 : 0 });
      hover(r, ev => showTip(ev, tipTitle, rows, extra)); svg.append(r);
    };
    if (key === "sleep") {
      bar(a, w, "var(--sleep)", `${hm(a)}–${hm(w)} · ${fmt(d.slept)}`, [[t("rColSlept"), fmt(d.slept), "var(--sleep)"]],
        d.wakings.length ? t("rWakingsList", { v: d.wakings.map(k => `${hm(k.time)} ${k.app}`).join(t("sep")) }) : "");
      d.wakings.forEach(k => svg.append(sv("rect", { x: x(new Date(k.time).getTime()) - 1, y: y0, width: 2, height: laneH, fill: "var(--surface)" })));
      if (d.sleep) bar(b, b + 1, "var(--sleep)", "", []);
    } else if (key === "focus") {
      d.focus.blocks.forEach(k => { const s = new Date(k.start).getTime(), e = new Date(k.end).getTime();
        bar(s, e, col(k.evaluation), `${hm(s)}–${hm(e)} · ${fmt(k.seconds)}`, [[k.evaluation, k.project, col(k.evaluation)]], [k.domain, k.subdomain].filter(Boolean).join(" / ")); });
    } else if (key === "out") {
      d.out.trips.forEach(k => { const s = new Date(k.leave).getTime(), e = new Date(k.arrive).getTime();
        bar(s, e, "var(--ink-2)", `${hm(s)}–${hm(e)} · ${fmt((e - s) / 1000)}`, [[t("rOutLane"), fmt((e - s) / 1000), "var(--ink-2)"]], "", laneH - 10, 5); });
    } else {
      segs.filter(s => s.lane === key).forEach(s => { const sa = new Date(s.start).getTime(), se = new Date(s.end).getTime();
        bar(sa, se, col(s.evaluation), `${hm(sa)}–${hm(se)} · ${fmt((se - sa) / 1000)} · ${key}`, [[s.evaluation, s.app, col(s.evaluation)]],
          [s.domain, s.subdomain, s.project].filter(Boolean).join(" / ")); });
    }
  });
  box.append(svg);
}

// Periods of the day, two ways: counted from getting up, and by the clock (within the waking day).
function rhPeriods(P, base, R, single) {
  const c = card("c-rh-periods", t("rhPeriods"), single ? t("rhPeriodsNote") : t("rhPeriodsNoteRange"));
  if (!P) { c.append(el("div", { class: "empty", text: t("noData") })); return; }
  const wrap = el("div", { class: "pcols" });
  [["wake", t("rhSinceWake")], ["clock", t("rhByClock")]].forEach(([kind, title]) => {
    const list = Array.isArray(P[kind]) ? P[kind] : Object.entries(P[kind] || {}).map(([key, v]) => ({ key, ...v, evals: v.evals || {} }));
    const B = base && base.periods ? base.periods[kind] || {} : {};
    const order = kind === "clock" && !single ? ["morning", "afternoon", "evening", "night"] : null;
    if (order) list.sort((p, q) => order.indexOf(p.key) - order.indexOf(q.key));
    else if (kind === "wake" && !single) list.sort((p, q) => (p.key === "pre") - (q.key === "pre") || parseInt(p.key) - parseInt(q.key));
    const grid = el("div", { class: "pgrid" }, el("div", { class: "ph", text: t("colPeriod") }), el("div", { class: "ph", text: t("colUse") }),
      el("div", { class: "ph n", text: t("rFocus") }), el("div", { class: "ph n", text: t("rPickups") }));
    const maxSpan = Math.max(...list.map(p => p.span || 0), 1);
    list.forEach(p => {
      const b = B[p.key];
      const used = EVALS.reduce((s, e) => s + (p.evals[e] || 0), 0);
      const when = single && p.start ? `${hm(p.start)}–${hm(p.end)}` : b && b.n ? t("rhNDays", { n: b.n }) : "";
      const track = el("div", { class: "ptrack", style: `width:${Math.max(4, (p.span || maxSpan) / maxSpan * 100)}%` });
      EVALS.forEach(e => { const v = p.evals[e] || 0; if (v <= 0) return;
        const s = el("div", { style: `width:${v / Math.max(p.span || 1, used) * 100}%;background:${col(e)}` });
        hover(s, ev => showTip(ev, `${PLABEL(p.key)}${when ? " · " + when : ""}`, evalRows(p.evals, used), t("rhUsedOf", { u: fmt(used), s: fmt(p.span || 0) })));
        track.append(s); });
      const cell = (m, v, bv) => el("div", { class: "pn" }, el("b", { text: m === "pickups" ? String(Math.round(v * 10) / 10) : fmt(v) }),
        bv != null ? el("small", { text: `${t("rhMed", { v: m === "pickups" ? String(bv) : fmt(bv) })}${mdelta(m === "pickups" ? "pickups" : "focus", v, bv) && Math.abs(v - bv) >= (m === "pickups" ? 1 : 300) ? " · " + mdelta(m === "pickups" ? "pickups" : "focus", v, bv) : ""}` }) : null);
      grid.append(el("div", { class: "pl" }, el("span", { text: PLABEL(p.key) }), when ? el("small", { text: when }) : null),
        el("div", { class: "pbar" }, track), cell("focus", p.focus || 0, b ? b.focus : null), cell("pickups", p.pickups || 0, b ? b.pickups : null));
    });
    wrap.append(el("div", {}, el("h3", { text: title }), grid));
  });
  c.append(wrap);
  const legend = el("div", { class: "legend", style: "margin-top:10px" });
  META.evaluations.slice(0, 4).forEach(({ name }) => legend.append(el("div", { class: "item" }, el("span", { class: "sw", style: `background:${col(name)}` }), el("span", { text: name }))));
  legend.append(el("div", { class: "item" }, el("span", { class: "desc", text: t("rhPeriodsLegend") })));
  c.append(legend);
}

function rhFocus(d, R) {
  const c = card("c-rh-focus", t("rhFocusCard"), t("rhFocusNote", { m: Math.round(R.settings.focus_min / 60), b: Math.round(R.settings.focus_break / 60) }));
  const f = d.focus, p = d.pickups;
  workBar(c, f.work, f.seconds, f.mid, f.short, R.settings, false);
  const blocks = el("div", {}, el("h3", { text: t("rBlocks", { m: Math.round(R.settings.focus_min / 60) }) }));
  if (f.blocks.length) f.blocks.forEach(b => blocks.append(el("div", { class: "rrow" },
    el("span", { class: "sw", style: `background:${col(b.evaluation)}` }), el("span", { class: "tm", text: `${hm(b.start)}–${hm(b.end)}` }),
    el("span", { class: "nm", text: b.project, title: [b.domain, b.subdomain, b.project].filter(Boolean).join(" / ") }), el("span", { class: "num", text: fmt(b.seconds) }))));
  else blocks.append(el("p", { class: "note", text: t("rBlocksNone", { m: Math.round(R.settings.focus_min / 60), b: Math.round(R.settings.focus_break / 60) }) }));
  const first = el("div", {}, el("h3", { text: t("rFirstApps") }));
  first.append(p.first_apps.length ? el("div", { class: "chips" }, ...p.first_apps.map(([a, n]) => el("span", { class: "chip" }, el("b", { text: String(n) }), a))) : el("p", { class: "note", text: "—" }));
  first.append(el("p", { class: "note", style: "margin-top:8px", text: p.at_work ? t("rhAtWorkLine", { n: p.at_work, r: p.returned, v: p.back_median != null ? fmt(p.back_median) : "—", x: p.not_returned }) : t("rAtWorkNone") }));
  c.append(el("div", { class: "rcols" }, blocks, first));
}

function rhNight(d, R) {
  const c = card("c-rh-night", t("rhNightCard"), null);
  const night = el("div", {}, el("h3", { text: t("rNight") }),
    el("p", { class: "note", text: t("rNightBody", { a: clockOf(d.fell_asleep, d.date), b: clockOf(d.wake, d.date), first: d.first_app || "—" }) }));
  if (d.wakings.length) night.append(el("div", { class: "chips", style: "margin-top:6px;align-items:center" }, el("span", { class: "note", style: "margin:0", text: t("rWokeBriefly") }),
    ...d.wakings.map(w => el("span", { class: "chip" }, el("b", { text: hm(w.time) }), w.app))));
  const tonight = el("div", {}, el("h3", { text: t("rhTonight") }),
    el("p", { class: "note", text: d.ongoing ? t("rhStillUp", { v: fmt(d.awake) }) : t("rhWentToBed", { s: clockOf(d.sleep, d.date), a: d.last_app || "—", v: fmt(d.awake) }) }));
  const cols = el("div", { class: "rcols" }, night, tonight);
  if (d.out && d.out.trips.length) cols.append(el("div", {}, el("h3", { text: t("rOutLane") }), ...d.out.trips.map(tr => el("div", { class: "rrow" },
    el("span", { class: "sw", style: "background:var(--ink-2)" }), el("span", { class: "tm", text: `${hm(tr.leave)}–${hm(tr.arrive)}` }), el("span"),
    el("span", { class: "num", text: fmt((new Date(tr.arrive) - new Date(tr.leave)) / 1000) })))));
  c.append(cols);
}

// Create/Grow time split by how long it ran uninterrupted: one hue, darker = longer stretches.
function workBar(c, work, deep, mid, short, st, perDay) {
  if (!(work > 0)) return;
  const fe = FOCUS_EVALS().join("/") || t("rWorkEvals");
  const m = Math.round(st.focus_min / 60), m2 = Math.round(st.mid_min / 60);
  const parts = [[t("rLong", { m }), deep, 1], [t("rMid", { a: m2, b: m }), mid, 0.4], [t("rShort", { m: m2 }), short, 0.04]];
  const base = col(FOCUS_EVALS()[0] || EVALS[0]);
  const box = el("div", { class: "rwork" }, el("div", { class: "lead" }, ...richT(perDay ? "rWorkLeadAvg" : "rWorkLead", { ev: fe, v: fmt(work), p: pct(deep, work), b: String(Math.round(st.focus_break / 60)) })));
  const bar = el("div", { class: "segbar", role: "img", "aria-label": parts.map(([n, v]) => `${n} ${pct(v, work)}`).join(", ") });
  const legend = el("div", { class: "legend" });
  parts.forEach(([name, v, f]) => {
    const sw = heatSwatch(base, f);
    legend.append(el("div", { class: "item" }, el("span", { class: "sw", style: sw }), el("span", { text: name }), el("span", { class: "desc", text: `${fmt(v)} · ${pct(v, work)}` })));
    if (!(v > 0)) return;
    const seg = el("div", { style: `flex:${v} 1 0;${sw}` });
    hover(seg, ev => showTip(ev, name, [[pct(v, work), fmt(v) + (perDay ? t("avgSuffix") : ""), base]]));
    bar.append(seg);
  });
  box.append(bar, legend);
  c.append(box);
}

// One row per waking day on a shared clock: the sleep before it, then the day itself with its focus blocks.
function sleepChart(c, R) {
  const days = R.days;
  const rows = days.map(d => {
    const w = relMin(d.wake, d.date), s = d.sleep ? relMin(d.sleep, d.date) : w + d.awake / 60;
    return { d, a: relMin(d.fell_asleep, d.date), w, s };
  });
  const box = el("div", { class: "rchart" }); c.append(box);
  const W = box.clientWidth || c.clientWidth - 36 || 800, narrow = W < 560;
  let lo = Math.floor(Math.min(...rows.map(r => r.a)) / 180) * 180, hi = Math.ceil(Math.max(...rows.map(r => r.s)) / 180) * 180;
  lo = Math.max(lo, -720); hi = Math.min(Math.max(hi, lo + 720), 2880);
  const n = rows.length, rowH = n > 31 ? 11 : n > 14 ? 16 : 22, barH = rowH - (n > 31 ? 3 : 6), padT = 30;
  const labels = rows.map(r => dayLabel(r.d.date));
  const padL = Math.ceil(Math.max(...labels.map(l => textWidth(l)))) + 10;
  const right = r => `${fmt(r.d.focus.seconds)} · ${t("rTimes", { n: r.d.pickups.count })}`;
  const padR = narrow || rowH < 16 ? 6 : Math.ceil(Math.max(textWidth(t("rRightHead")), ...rows.map(r => textWidth(right(r))))) + 14;
  const x = m => padL + (Math.min(Math.max(m, lo), hi) - lo) / (hi - lo) * (W - padL - padR);
  const H = padT + n * rowH + 4;
  const svg = sv("svg", { width: W, height: H, role: "img", "aria-label": t("rChartAria") });
  // clock grid: a line every 3 hours, midnights stronger and named
  for (let m = lo; m <= hi; m += 180) {
    const midnight = ((m % 1440) + 1440) % 1440 === 0;
    svg.append(sv("line", { x1: x(m), x2: x(m), y1: padT - 4, y2: H - 4, stroke: midnight ? "var(--axis)" : "var(--grid)", "stroke-width": 1, "stroke-dasharray": midnight ? "3 3" : null }));
    if (!narrow || (m - lo) % 360 === 0) {
      const lab = sv("text", { x: x(m), y: padT - 8, "text-anchor": "middle" });
      lab.textContent = String(((m / 60) % 24 + 24) % 24).padStart(2, "0"); svg.append(lab);
    }
    if (midnight && m !== 0 && m > lo && m < hi) {
      const cap = sv("text", { x: x(m) + 4, y: 9 }); cap.textContent = m > 0 ? t("rNextDayAxis") : t("rPrevDayAxis"); cap.style.fill = "var(--ink-2)"; svg.append(cap);
    }
  }
  if (padR > 6) { const head = sv("text", { x: W - 2, y: padT - 8, "text-anchor": "end" }); head.textContent = t("rRightHead"); svg.append(head); }
  rows.forEach((r, i) => {
    const d = r.d, y = padT + i * rowH, by = y + (rowH - barH) / 2;
    const g = sv("g", { class: "row-hit" });
    g.append(sv("rect", { class: "bg", x: 0, y, width: W, height: rowH, fill: "transparent", rx: 4 }));
    const lab = sv("text", { x: 0, y: y + rowH / 2 + 4 }); lab.textContent = labels[i]; lab.style.fill = "var(--ink-2)"; g.append(lab);
    if (x(r.w) - x(r.a) > 0.5) g.append(sv("rect", { x: x(r.a), y: by, width: x(r.w) - x(r.a), height: barH, rx: Math.min(3, barH / 2), fill: "var(--sleep)" }));
    d.wakings.forEach(wk => { const xx = x(relMin(wk.time, d.date)); g.append(sv("rect", { x: xx - 1, y: by, width: 2, height: barH, fill: "var(--surface)" })); });
    g.append(sv("rect", { x: x(r.w), y: by, width: Math.max(1, x(r.s) - x(r.w)), height: barH, rx: Math.min(3, barH / 2), fill: "var(--awake)",
      "stroke-dasharray": d.ongoing ? "3 2" : null, stroke: d.ongoing ? "var(--axis)" : null }));
    d.focus.blocks.forEach(b => { const a = x(relMin(b.start, d.date)), e = x(relMin(b.end, d.date)); g.append(sv("rect", { x: a, y: by, width: Math.max(2, e - a), height: barH, rx: 2, fill: col(b.evaluation) })); });
    (d.out ? d.out.trips : []).forEach(tr => { const a = x(relMin(tr.leave, d.date)), e = x(relMin(tr.arrive, d.date)); g.append(sv("rect", { x: a, y: by + barH - Math.max(2, barH / 4), width: Math.max(2, e - a), height: Math.max(2, barH / 4), fill: "var(--ink-2)" })); });
    if (padR > 6) { const num = sv("text", { x: W - 2, y: y + rowH / 2 + 4, "text-anchor": "end" }); num.textContent = right(r); g.append(num); }
    hover(g, ev => showTip(ev, dayLabel(d.date), [
      [t("rWake"), clockOf(d.wake, d.date), "var(--sleep)"], [t("rSleep"), d.ongoing ? t("rNotYet") : clockOf(d.sleep, d.date), "var(--sleep)"],
      [t("rColSlept"), fmt(d.slept), "var(--sleep)"], [t("rColAwake"), fmt(d.awake), "var(--axis)"],
      [t("rFocus"), fmt(d.focus.seconds), col(FOCUS_EVALS()[0] || EVALS[0])], [t("rPickups"), t("rTimes", { n: d.pickups.count }), "var(--ink-2)"],
      [t("rAtWork"), t("rTimes", { n: d.pickups.at_work }), "var(--ink-2)"],
      ...(d.out ? [[t("rOutLane"), fmt(d.out.seconds), "var(--ink-2)"]] : []), ...(d.steps != null ? [[t("rSteps"), stepsFmt(d.steps), "var(--ink-2)"]] : [])],
      [t("rFellAsleep", { t: clockOf(d.fell_asleep, d.date) }), d.wakings.length ? t("rWakingsList", { v: d.wakings.map(w => `${hm(w.time)} ${w.app}`).join(t("sep")) }) : "", t("rOpenDay")].filter(Boolean).join("\n")));
    g.addEventListener("click", () => setDay(d.date));
    g.addEventListener("keydown", e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setDay(d.date)));
    svg.append(g);
  });
  box.append(svg);
  const legend = el("div", { class: "legend", style: "margin-top:8px" },
    el("div", { class: "item" }, el("span", { class: "sw", style: "background:var(--sleep)" }), el("span", { text: t("rLegSleep") })),
    el("div", { class: "item" }, el("span", { class: "sw", style: "background:var(--awake)" }), el("span", { text: t("rLegAwake") })),
    ...FOCUS_EVALS().map(e => el("div", { class: "item" }, el("span", { class: "sw", style: `background:${col(e)}` }), el("span", { text: t("rLegFocus", { ev: e }) }))),
    R.signals && R.signals.places ? el("div", { class: "item" }, el("span", { class: "sw", style: "background:var(--ink-2);height:4px" }), el("span", { text: t("rOutLane") })) : null,
    el("div", { class: "item" }, el("span", { class: "desc", text: t("rLegNotch") })));
  c.append(legend);
}

const OUT_LANE = "\u0000out";
function rhythmTrips(t0, t1) {  // [[start ms, end ms]] away from home, clipped to the calendar day
  if (!rh.data || rh.q !== lastQueryRhythm()) return [];
  const seen = new Set(), out = [];
  rh.data.days.forEach(d => (d.out ? d.out.trips : []).forEach(tr => {
    const a = Math.max(new Date(tr.leave).getTime(), t0), b = Math.min(new Date(tr.arrive).getTime(), t1);
    if (b > a && !seen.has(a)) { seen.add(a); out.push([a, b]); }
  }));
  return out.sort((p, q) => p[0] - q[0]);
}
const stepsFmt = n => Math.round(n).toLocaleString(LANG === "zh" ? "zh-CN" : "en-US");
function outTile(out, steps, perDay) {  // away from home and steps, when the iPhone logs them
  if (out) return rtile(t(perDay ? "rOutAvg" : "rOut"), fmt(out.seconds), [t(perDay ? "rOutAvgN" : "rOutN", { n: perDay ? Math.round(out.count * 10) / 10 : out.count }),
    steps != null ? t("rStepsN", { n: stepsFmt(steps) }) : ""].filter(Boolean).join(" · "));
  if (steps != null) return rtile(t(perDay ? "rStepsAvg" : "rSteps"), stepsFmt(steps), "");
  return null;
}

// Wake / sleep marks on the single-day timeline (calendar day), once the rhythm data is in.
function rhythmMarks(t0, t1) {
  if (!rh.data || rh.q !== lastQueryRhythm()) return [];
  const out = [];
  rh.data.days.forEach(d => [["rMarkSleep", d.fell_asleep], ["rMarkWake", d.wake], ["rMarkSleep", d.sleep]].forEach(([k, iso]) => {
    if (!iso) return;
    const v = new Date(iso).getTime();
    if (v >= t0 && v <= t1 && !out.some(m => m.v === v)) out.push({ k, v });
  }));
  return out.sort((a, b) => a.v - b.v);
}
function lastQueryRhythm() {
  const q = new URLSearchParams({ range: state.range });
  if (state.range === "day") q.set("date", state.date);
  return q.toString();
}
async function fetchRhythm() {  // shared by the 作息与专注 view and the overview's timeline marks
  const q = lastQueryRhythm();
  if (rh.q === q && (rh.data || rh.loading)) return rh;
  rh = { q, data: null, error: null, loading: true };
  let res = null, err = null;
  try { res = await api("/api/rhythm?" + q); } catch (e) { err = e.message; }
  if (rh.q === q) rh = { q, data: res, error: err, loading: false };
  return rh;
}
async function loadRhythm() {  // overview, one day: wake / sleep marks and time away on its timeline
  if (!data || data.error || data.range.days > 1) return;
  const q = lastQueryRhythm();
  await fetchRhythm();
  if (rh.q === q && state.view === "overview" && data && !data.error && data.range.days <= 1) renderTimeline();
}

// ---------- phone access (read-only link on the local network) ----------
async function renderPhone() {
  hideCards([...OVERVIEW_CARDS, ...RH_CARDS, "c-calendar", "c-setup", "c-pending", "c-settings"]);
  const card_ = card("c-phone", t("phoneTitle"), null), c = el("div");
  card_.append(c, el("div", { class: "wiz-nav" }, el("button", { class: "btn", type: "button", onclick: () => { state.view = "overview"; load(); } }, t("phoneBack"))));
  await phoneSection(c);
}
async function phoneSection(c) {  // also used on the settings page
  c.replaceChildren(el("p", { class: "note", style: "max-width:820px;font-size:13px", text: t("phoneLead") }));
  let st;
  try { st = await api("/api/lan"); } catch (e) { c.append(el("div", { class: "err", text: e.message })); return; }
  const toast = el("span", { class: "toast" });
  const act = async body => {
    try { await post("lan", body); } catch (e) { toast.textContent = e.message; toast.className = "toast err"; return; }
    await new Promise(r => setTimeout(r, 800));  // the server is listening again on the new address
    if (c.isConnected) phoneSection(c);
  };
  c.append(el("div", { class: "phone-state" },
    el("span", { class: "pill" + (st.enabled ? " on" : "") }, el("i"), st.enabled ? t("phoneOn") : t("phoneOff")),
    el("button", { class: "btn" + (st.enabled ? "" : " primary"), type: "button", onclick: () => act({ enabled: !st.enabled }) }, st.enabled ? t("phoneDisable") : t("phoneEnable")),
    st.enabled ? el("button", { class: "btn", type: "button", onclick: () => act({ rotate: true }) }, t("phoneRotate")) : null, toast));
  if (st.enabled) {
    if (!st.listening) c.append(el("p", { class: "err", text: t("phoneRestart") }));
    if (!st.urls.length) c.append(el("p", { class: "err", text: t("phoneNoNet") }));
    st.urls.forEach((u, i) => c.append(el("div", { class: "linkrow" }, el("div", { class: "lbl", text: i === 0 && st.hostname ? t("phoneLinkMain") : t("phoneLinkIp") }), cmdRow(u))));
    c.append(el("p", { class: "note", text: t("phoneRotateNote") }),
      el("div", { style: "font-weight:600;margin-top:14px", text: t("phoneDaily") }), el("p", { class: "note", text: t("phoneDailyBody") }), cmdRow("timetrace lan url --date today"));
  }
  const tips = el("ul", { class: "tips" }, el("li", { text: t("phoneTipSafari") }), el("li", { text: t("phoneTipHome") }));
  if (st.firewall) tips.append(el("li", { text: t("phoneTipFirewall") }));
  c.append(el("div", { style: "font-weight:600;margin-top:14px", text: t("phoneTips") }), tips);
}

// ---------- leaving home and steps: iPhone Shortcuts automations append to iCloud Drive ----------
async function phonelogSection(c) {
  let st;
  try { st = await api("/api/phonelog"); } catch (e) { c.replaceChildren(el("div", { class: "err", text: e.message })); return; }
  const when = iso => `${iso.slice(5, 10).replace("-", "/")} ${hm(iso)}`;
  const row = (label, x) => el("div", { class: "set-row" }, el("span", { class: "pill" + (x.found && x.entries ? " on" : "") }, el("i"), label),
    el("span", { class: "note", style: "margin:0", text: x.found && x.entries ? t("plEntries", { n: x.entries, t: when(x.last) }) : x.found ? t("plEmpty") : t("plNone") }));
  const toast = el("span", { class: "toast" });
  const init = el("button", { class: "btn", type: "button" }, t("plInit"));
  init.addEventListener("click", async () => {
    init.disabled = true;
    try { await post("phonelog-init"); await phonelogSection(c); } catch (e) { toast.textContent = e.message; toast.className = "toast err"; init.disabled = false; }
  });
  const add = el("button", { class: "btn primary", type: "button" }, t("plShortcuts"));
  const addNote = el("span", { class: "toast" });
  add.addEventListener("click", async () => {
    add.disabled = true; addNote.textContent = "…"; addNote.className = "toast";
    try { const r = await post("phonelog-shortcuts"); addNote.textContent = t("plShortcutsDone", { n: r.files.length }); }
    catch (e) { addNote.textContent = e.message; addNote.className = "toast err"; }
    add.disabled = false;
  });
  const how = el("details", { open: !(st.places.found || st.steps.found) }, el("summary", { text: t("plHow") }));
  [["plA", "plAsteps"], ["plB", "plBsteps"], ["plC", "plCsteps"]].forEach(([h, s]) =>
    how.append(el("div", { style: "font-weight:600;margin:12px 0 2px", text: t(h) }), el("ol", { class: "tips" }, ...t(s).map(x => el("li", { text: x })))));
  how.append(el("p", { class: "note", style: "margin-top:10px", text: t("plNote") }));
  c.replaceChildren(row(t("plPlaces"), st.places), row(t("plSteps"), st.steps),
    el("div", { class: "set-row" }, add, addNote),
    el("div", { class: "set-row" }, st.places.found && st.steps.found ? null : init, el("span", { class: "note", style: "margin:0", text: t("plFolder") }), toast), how);
}

// ---------- background precompute (store.py) ----------
const bytesFmt = n => n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`;
async function perfSection(c) {
  let st;
  try { st = await api("/api/store"); } catch (e) { c.replaceChildren(el("div", { class: "err", text: e.message })); return; }
  const toast = el("span", { class: "toast" });
  const act = async (fn) => { try { await fn(); } catch (e) { toast.textContent = e.message; toast.className = "toast err"; return; } if (c.isConnected) perfSection(c); };
  const toggle = el("button", { class: "btn" + (st.enabled ? "" : " primary"), type: "button", onclick: () => act(() => post("settings", { precompute: !st.enabled })) },
    st.enabled ? t("perfDisable") : t("perfEnable"));
  const rebuild = el("button", { class: "btn", type: "button", onclick: () => act(() => post("cache-rebuild")) }, t("perfRebuild"));
  const when = st.last_refresh ? hm(st.last_refresh) : "—";
  const info = [st.enabled ? t("perfStatus", { t: when, n: st.days, s: bytesFmt(st.bytes || 0) }) : t("perfOffNote"),
    st.building ? t("perfBuilding", { d: st.building.done, n: st.building.total }) : "", st.error ? t("perfErr", { e: st.error }) : ""].filter(Boolean);
  c.replaceChildren(el("div", { class: "phone-state" }, el("span", { class: "pill" + (st.enabled && st.running ? " on" : "") }, el("i"), st.enabled ? t("perfOn") : t("perfOff")),
    toggle, st.enabled ? rebuild : null, toast), ...info.map(x => el("p", { class: "note", style: "margin:4px 0 0", text: x })));
  if (st.building) setTimeout(() => c.isConnected && perfSection(c), 3000);
}

// ---------- settings ----------
async function renderSettings() {
  hideCards([...OVERVIEW_CARDS, ...RH_CARDS, "c-calendar", "c-setup", "c-pending", "c-phone"]);
  const c = card("c-settings", t("settingsTitle"), null);
  const sec = (title, lead) => { const s = el("div", { class: "set-sec" }, el("h3", { text: title })); if (lead) s.append(el("p", { class: "note", text: lead })); c.append(s); return s; };
  // appearance
  const look = sec(t("secAppearance"));
  const tseg = el("div", { class: "seg", role: "group", "aria-label": t("theme") },
    ...THEMES.map(m => el("button", { type: "button", "data-m": m, onclick: () => setTheme(m) }, themeIcon(m), " " + t("theme_" + m))));
  const lseg = el("div", { class: "seg", role: "group", "aria-label": t("language") },
    ...[["zh", "中文"], ["en", "English"]].map(([l, n]) => el("button", { type: "button", "aria-pressed": String(LANG === l), onclick: () => switchLang(l) }, n)));
  look.append(el("div", { class: "set-row" }, el("span", { class: "set-k", text: t("theme") }), tseg),
    el("div", { class: "set-row" }, el("span", { class: "set-k", text: t("language") }), lseg));
  syncTheme();
  // categories: wizard, tagging, reset
  const cat = sec(t("secCategories"), t("catLead"));
  cat.append(el("div", { class: "set-row" },
    el("button", { class: "btn", type: "button", onclick: () => { state.view = "setup"; wiz.step = 0; load(); } }, t("openWizard")),
    el("button", { class: "btn", type: "button", onclick: () => { state.view = "setup"; wiz.step = 3; load(); } }, t("goTag"))));
  const resetBox = el("div");
  const resetBtn = el("button", { class: "btn danger", type: "button" }, t("resetRules"));
  resetBtn.addEventListener("click", () => {  // two steps, inline (no browser dialog)
    resetBtn.disabled = true;
    const toast = el("span", { class: "toast" });
    const go = el("button", { class: "btn danger", type: "button" }, t("resetConfirm"));
    go.addEventListener("click", async () => {
      go.disabled = true;
      try {
        const r = await post("reset-rules");
        setMeta(await api("/api/meta"));
        resetBox.replaceChildren(el("div", { class: "confirm", text: t("resetDone", { p: r.backup || "—" }) }));
      } catch (e) { toast.textContent = e.message; toast.className = "toast err"; go.disabled = false; }
      resetBtn.disabled = false;
    });
    resetBox.replaceChildren(el("div", { class: "confirm" }, el("div", { text: t("resetRulesWarn") }),
      el("div", { class: "set-row" }, go, el("button", { class: "btn", type: "button", onclick: () => { resetBox.replaceChildren(); resetBtn.disabled = false; } }, t("cancel")), toast)));
  });
  cat.append(el("div", { class: "set-row" }, resetBtn, el("span", { class: "note", style: "margin:0", text: t("resetRulesNote") })), resetBox);
  // duration rules
  rulesForm(sec(t("rulesTitle"), t("rulesNote")));
  // leaving home and steps, logged by iPhone Shortcuts
  const pl = el("div"); sec(t("plTitle"), t("plLead")).append(pl); phonelogSection(pl);
  // phone access
  const ph = el("div"); sec(t("phoneTitle")).append(ph); phoneSection(ph);
  // background precompute
  const pf = el("div"); sec(t("secPerf"), t("perfLead")).append(pf); perfSection(pf);
  // agents
  sec(t("secAgent")).append(agentBox(null));
  // about
  const about = sec(t("secAbout"));
  api("/api/about").then(a => about.append(el("dl", { class: "about" },
    el("dt", { text: t("aboutVersion") }), el("dd", { text: a.version }),
    el("dt", { text: t("aboutConfig") }), el("dd", { text: a.config }),
    el("dt", { text: t("aboutBackups") }), el("dd", { text: a.backups })))).catch(() => {});
  c.append(el("div", { class: "wiz-nav" }, el("button", { class: "btn", type: "button", onclick: () => { state.view = "overview"; load(); } }, t("phoneBack"))));
  document.getElementById("updated").textContent = "";
}

function rangeLabel() {
  const s = data.range.start.slice(0, 10), e = new Date(new Date(data.range.end).getTime() - 1);
  const names = { today: t("today"), yesterday: t("yesterday"), "7d": t("last7"), "30d": t("last30"), day: "" };
  const nm = names[data.range.key];
  if (data.range.days <= 1) return nm ? `${s} (${nm})` : s;
  return `${s} – ${localDate(e)} (${nm})`;
}

function render() {
  hideCards(["c-calendar", "c-setup", "c-phone", "c-settings"]);
  renderPending();
  if (data.error) { hideCards(OVERVIEW_CARDS); const c = card("c-summary", t("error")); c.append(el("div", { class: "err", text: data.error })); return; }
  hideCards(RH_CARDS);
  renderSummary(); renderTimeline(); renderDaily(); renderHeat(); renderHourly(); renderDomains(); renderProjects(); renderTable();
  document.getElementById("updated").textContent = t("updated", { t: hm(data.generated_at) });
}

// ---------- calendar ----------
let calScrolledWeek = null;
function renderCalendar() {
  hideCards([...OVERVIEW_CARDS, ...RH_CARDS, "c-setup", "c-pending", "c-phone", "c-settings"]);
  if (cal.error) { const c = card("c-calendar", t("error")); c.append(el("div", { class: "err", text: cal.error })); return; }
  const ws = new Date(cal.week.start), we = new Date(new Date(cal.week.end).getTime() - 1);
  const c = card("c-calendar", t("calTitle"), t("calNote", { a: localDate(ws), b: localDate(we), n: cal.slot_minutes }));
  const devs = cal.lanes;
  const hourH = 44, today = localDate(new Date());
  const maxDay = Math.max(...cal.days.map(d => d.total), 1);
  const head = el("div", { class: "cal-head" }, el("div"));
  cal.days.forEach(d => {
    const thin = el("div", { class: "thin", style: `width:${Math.max(0, d.total / maxDay * 100)}%` });
    EVALS.forEach(e => { if (d.evals[e] > 0) thin.append(el("div", { style: `flex:${d.evals[e]} 1 0;background:${col(e)}` })); });
    const h = el("div", { class: "cal-dh" + (d.date === today ? " today" : ""), role: "button", tabindex: "0", title: t("calDayTip") },
      el("div", { class: "wd" }, el("b", { text: d.weekday }), " " + d.date.slice(5).replace("-", "/")),
      el("div", { class: "tot", text: d.total > 0 ? fmt(d.total) : "—" }), thin,
      devs.length > 1 ? el("div", { class: "lanes-lbl", style: `grid-template-columns:repeat(${devs.length},minmax(0,1fr))` }, ...devs.map(v => el("span", { text: laneLabel(v, true), title: laneLabel(v) }))) : null);
    const go = () => { state.view = "overview"; setDay(d.date); };
    h.addEventListener("click", go);
    h.addEventListener("keydown", e => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), go()));
    head.append(h);
  });
  const body = el("div", { class: "cal-body", style: `--hh:${hourH}px;height:${24 * hourH}px` });
  const gutter = el("div", { class: "cal-gutter" });
  for (let h = 1; h < 24; h++) gutter.append(el("span", { style: `top:${h * hourH}px`, text: `${String(h).padStart(2, "0")}:00` }));
  body.append(gutter);
  const dayCols = cal.days.map(d => {
    const dcol = el("div", { class: "cal-day" });
    const lanes = el("div", { class: "cal-lanes", style: `grid-template-columns:repeat(${devs.length},1fr)` });
    const laneEls = {};
    devs.forEach(v => { laneEls[v] = el("div", { class: "cal-lane" }); lanes.append(laneEls[v]); });
    dcol.append(lanes); body.append(dcol);
    return { t0: new Date(d.date + "T00:00").getTime(), laneEls, dcol };
  });
  const sep = t("sep");
  cal.blocks.forEach(b => {
    const s = new Date(b.start).getTime(), e = new Date(b.end).getTime();
    const dc = dayCols.find(x => s >= x.t0 && s < x.t0 + 86400000);
    if (!dc || !dc.laneEls[b.device]) return;
    const top = (s - dc.t0) / 3600000 * hourH, h = Math.max(3, (e - s) / 3600000 * hourH - 2);
    const blk = el("div", { class: "cal-block", style: `top:${top + 1}px;height:${h}px;background:${col(b.evaluation)};color:${onCol(b.evaluation)}` });
    if (h >= 15) blk.append(el("div", { class: "p", text: b.project }));
    if (h >= 30) blk.append(el("div", { class: "s", text: fmt((e - s) / 1000) }));
    const others = b.top_projects.length > 1 ? t("calProjects", { v: b.top_projects.map(([n, v]) => `${n} ${fmt(v)}`).join(sep) }) : "";
    const apps = t("calApps", { v: b.top_apps.map(([n, v]) => `${n} ${fmt(v)}`).join(sep) });
    hover(blk, ev => showTip(ev, `${hm(s)}–${hm(e)} · ${laneLabel(b.device)} · ${b.project} (${t("calActual", { v: fmt(b.seconds) })})`, evalRows(b.evals, b.seconds),
      [[b.domain, b.subdomain].filter(Boolean).join(" / "), others, apps].filter(Boolean).join("\n")));
    dc.laneEls[b.device].append(blk);
  });
  const nowT = Date.now(), dcNow = dayCols.find(x => nowT >= x.t0 && nowT < x.t0 + 86400000);
  if (dcNow) dcNow.dcol.append(el("div", { class: "cal-now", style: `top:${(nowT - dcNow.t0) / 3600000 * hourH}px` }));
  const scroller = el("div", { class: "cal" }, head, body);
  c.append(scroller);
  const legend = el("div", { class: "legend", style: "margin-top:12px" });
  META.evaluations.slice(0, 4).forEach(({ name, desc }) => legend.append(el("div", { class: "item" }, el("span", { class: "sw", style: `background:${col(name)}` }), el("span", { text: name }), el("span", { class: "desc", text: (desc || "").split(/——| — /)[0] }))));
  c.append(legend);
  if (calScrolledWeek !== cal.week.start) {
    calScrolledWeek = cal.week.start;
    requestAnimationFrame(() => requestAnimationFrame(() => {  // after layout: put 07:00 just under the sticky day header
      const off = body.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTop = off + 7 * hourH - head.offsetHeight;
    }));
  } else if (renderCalendar._top != null) {
    requestAnimationFrame(() => { scroller.scrollTop = renderCalendar._top; });
  }
  scroller.addEventListener("scroll", () => { renderCalendar._top = scroller.scrollTop; });
  document.getElementById("updated").textContent = t("updated", { t: hm(cal.generated_at) });
}

// ---------- setup wizard ----------
const STEPS = ["stepWelcome", "stepChecks", "stepLook", "stepTag", "stepRules", "stepDone"];
const wiz = { step: 0, timer: null, edits: {} };

function renderSetup() {
  hideCards([...OVERVIEW_CARDS, ...RH_CARDS, "c-calendar", "c-pending", "c-phone", "c-settings"]);
  clearInterval(wiz.timer);
  const c = card("c-setup", t("wizard"), null);
  const nav = el("div", { class: "steps" });
  STEPS.forEach((s, i) => nav.append(el("button", { "aria-current": i === wiz.step ? "step" : null, class: i < wiz.step ? "done" : null, onclick: () => { wiz.step = i; renderSetup(); } }, `${i + 1}. ${t(s)}`)));
  const body = el("div", { class: "wiz-body" });
  c.append(nav, body);
  const navBtns = el("div", { class: "wiz-nav" });
  if (wiz.step > 0) navBtns.append(el("button", { class: "btn", onclick: () => { wiz.step--; renderSetup(); } }, t("back")));
  if (wiz.step < STEPS.length - 1) navBtns.append(el("button", { class: "btn primary", onclick: () => { wiz.step++; renderSetup(); } }, t("next")));
  [stepWelcome, stepChecks, stepLook, stepTag, stepRules, stepDone][wiz.step](body, navBtns);
  c.append(navBtns);
  document.getElementById("updated").textContent = "";
}

function stepWelcome(body) {
  body.append(el("h3", { text: t("welcomeTitle") }), el("p", { text: t("welcomeBody") }), el("p", { text: t("welcomePrivacy") }));
  body.append(el("div", { class: "note", text: t("evalIntro") }));
  const g = el("div", { class: "evals-intro" });
  META.evaluations.slice(0, 4).forEach(({ name, desc }) => g.append(el("div", { class: "tile" },
    el("div", { class: "k" }, el("span", { class: "sw", style: `background:${col(name)}` }), el("b", { text: name })), el("div", { class: "d", text: desc }))));
  body.append(g, el("p", { class: "note", style: "margin-top:14px", text: t("langNote") }));
}

function checkRow(state_, name, desc, actions = []) {
  const icon = { ok: "✓", todo: "!", wait: "…" }[state_];
  return el("div", { class: "check" },
    el("div", { class: `st ${state_}` }, el("i", { text: icon }), t(state_ === "ok" ? "ok" : state_ === "todo" ? "todo" : "waiting")),
    el("div", { class: "nm", text: name }), el("div", { class: "ds", text: desc }),
    actions.length ? el("div", { class: "acts" }, ...actions) : null);
}
const actBtn = (label, name) => el("button", { class: "btn", onclick: async e => { e.target.disabled = true; try { await post(name); } catch (err) { alertInline(e.target, err); } setTimeout(() => { e.target.disabled = false; }, 1500); } }, label);
function alertInline(node, err) { node.after(el("span", { class: "toast err", text: " " + err.message })); }

async function stepChecks(body, navBtns) {
  body.append(el("h3", { text: t("checksTitle") }), el("p", { text: t("checksNote") }));
  const list = el("div", { class: "checks" }, el("div", { class: "empty", text: "…" }));
  body.append(list);
  navBtns.prepend(el("button", { class: "btn", onclick: () => refresh() }, t("recheck")));
  async function refresh() {
    let s;
    try { s = await api("/api/setup/status"); } catch (e) { list.replaceChildren(el("div", { class: "err", text: e.message })); return; }
    const rows = [];
    rows.push(s.aw.ok ? checkRow("ok", t("chkAw"), t("chkAwOk", { v: s.aw.version || "" })) : checkRow("todo", t("chkAw"), t("chkAwNo"), [actBtn(t("openAw"), "open-aw")]));
    if (!s.mac.ok) rows.push(checkRow("todo", t("chkMac"), t("chkMacNo")));
    else {
      rows.push(checkRow(s.mac.fresh ? "ok" : "todo", t("chkMac"), s.mac.fresh ? t("chkMacOk", { t: hm(s.mac.last) }) : t("chkMacStale")));
      const p = Math.round((s.mac.title_ratio ?? 1) * 100);
      rows.push(checkRow(p > 30 ? "ok" : "todo", t("chkTitles"), p > 30 ? t("chkTitlesOk", { p }) : t("chkTitlesNo", { p }), p > 30 ? [] : [actBtn(t("openAccessibility"), "open-accessibility")]));
    }
    const imp = s.importer || {};
    const fdaActs = [actBtn(t("openFda"), "open-fda"), actBtn(t("revealHelper"), "reveal-helper")];
    if (imp.fda && imp.state === "running") rows.push(checkRow("ok", t("chkFda"), t("chkFdaOk")));
    else if (imp.state === "waiting-for-full-disk-access") rows.push(checkRow("todo", t("chkFda"), t("chkFdaNo"), fdaActs));
    else if (imp.state === "no-screen-time-sync") rows.push(checkRow("todo", t("chkFda"), t("chkSync")));
    else rows.push(checkRow("wait", t("chkFda"), t("chkNotStarted"), [actBtn(t("restartImporter"), "restart-importer"), ...fdaActs]));
    rows.push(s.ios.length ? checkRow("ok", t("chkIos"), t("chkIosOk", { d: s.ios.map(d => `${d.name} (${d.kind})`).join(t("sep")) })) : checkRow("wait", t("chkIos"), "—"));
    const down = Object.entries(s.services).filter(([, up]) => !up).map(([n]) => n);
    rows.push(checkRow(down.length ? "todo" : "ok", t("chkServices"), down.length ? t("chkServicesNo", { s: down.join(", ") }) : t("chkServicesOk")));
    list.replaceChildren(...rows);
  }
  refresh();
  wiz.timer = setInterval(refresh, 10000);
}

async function stepLook(body) {
  body.append(el("div", { class: "empty", text: "…" }));
  let f;
  try { f = await api("/api/setup/first-look?days=14"); } catch (e) { body.replaceChildren(el("div", { class: "err", text: e.message })); return; }
  body.replaceChildren(el("h3", { text: t("lookTitle", { n: f.days }) }),
    el("p", {}, el("b", { text: t("lookCoverage", { p: pct(f.coverage * f.total, f.total) }) }), " " + t("lookCoverageNote")));
  const cards = el("div", { class: "devcards" });
  f.devices.forEach(d => cards.append(el("div", { class: "devcard" },
    el("div", { class: "k", text: `${d.kind} · ${d.name}` }),
    el("div", { class: "v", text: t("lookPerDay", { v: fmt(d.per_day) }) }),
    el("div", { class: "meter", role: "img", "aria-label": pct(d.coverage * d.seconds, d.seconds) }, el("div", { style: `width:${Math.round(d.coverage * 100)}%` })),
    el("div", { class: "k", text: t("lookCoverage", { p: pct(d.coverage * d.seconds, d.seconds) }) }),
    el("div", { class: "k", style: "margin-top:8px", text: t("lookTopApps") }),
    el("ol", {}, ...d.top_apps.map(([a, s]) => el("li", { text: `${a} · ${fmt(s)}` }))))));
  body.append(cards);
}

function tagRow(g, domains, evals) {
  const isUnc = g.current.domain === META.uncategorized;
  const st = { dom: isUnc ? "" : g.current.domain, sub: isUnc ? "" : g.current.subdomain, ev: isUnc ? "" : g.current.evaluation,
               project: g.kind === "mac_context" ? g.keyword : "", keyword: g.keyword || "", ignore: false };
  const row = el("div", { class: "tagrow" });
  const markDirty = () => { wiz.edits[g.id] = { g, st }; row.classList.add("dirty"); updateSave(); };
  const kind = { ios_app: t("kindIos"), mac_app: t("kindMacApp"), mac_context: t("kindContext") }[g.kind];
  const who = el("div", { class: "who" }, el("div", { class: "lb", text: g.label }),
    el("div", { class: "mt", text: `${kind} · ${g.devices.join("+")} · ${fmt(g.seconds)} · ${t("tagNow", { v: [g.current.domain, g.current.subdomain, g.current.evaluation].filter(Boolean).join(" / ") })}` }),
    g.samples && g.samples.length ? el("div", { class: "smp", title: g.samples.join("\n"), text: t("tagSamples") + g.samples.join(" | ") }) : null);
  const domSel = el("select", { class: "ctl" }, el("option", { value: "", text: "—" }), ...Object.keys(domains).filter(d => d !== META.uncategorized).map(d => el("option", { value: d, text: d })));
  domSel.value = st.dom;
  const listId = "subs-" + Math.random().toString(36).slice(2);
  const subIn = el("input", { class: "ctl", list: listId, placeholder: t("subPlaceholder"), value: st.sub });
  const dl = el("datalist", { id: listId });
  const fillSubs = () => dl.replaceChildren(...(domains[domSel.value] || []).map(s => el("option", { value: s })));
  fillSubs();
  domSel.addEventListener("change", () => { st.dom = domSel.value; fillSubs(); markDirty(); });
  subIn.addEventListener("input", () => { st.sub = subIn.value; markDirty(); });
  const pick = el("div", { class: "evalpick", role: "group" });
  evals.forEach(e => {
    const b = el("button", { type: "button", "aria-pressed": String(st.ev === e) }, el("span", { class: "sw", style: `background:${col(e)}` }), e);
    b.addEventListener("click", () => { st.ev = e; pick.querySelectorAll("button").forEach(x => x.setAttribute("aria-pressed", String(x === b))); markDirty(); });
    pick.append(b);
  });
  const ctrls = el("div", { class: "ctrls" }, domSel, subIn, dl, pick);
  if (g.kind === "mac_context") {
    const kw = el("input", { class: "ctl", value: st.keyword, title: t("tagKeyword"), placeholder: t("tagKeyword") });
    kw.addEventListener("input", () => { st.keyword = kw.value; markDirty(); });
    ctrls.append(el("label", { class: "chk" }, t("tagKeyword"), kw));
  }
  const pj = el("input", { class: "ctl", value: st.project, placeholder: t("tagProject"), title: t("tagProject") });
  pj.addEventListener("input", () => { st.project = pj.value; markDirty(); });
  ctrls.append(el("label", { class: "chk" }, t("tagProject"), pj));
  if (g.kind !== "mac_context") {
    const ig = el("input", { type: "checkbox" });
    ig.addEventListener("change", () => { st.ignore = ig.checked; markDirty(); });
    ctrls.append(el("label", { class: "chk" }, ig, t("tagIgnore")));
  }
  row.append(who, ctrls);
  return row;
}

let updateSave = () => {};
async function stepTag(body) {
  wiz.edits = {};
  body.append(el("div", { class: "empty", text: "…" }));
  let c;
  try { c = await api("/api/setup/candidates?days=14"); } catch (e) { body.replaceChildren(el("div", { class: "err", text: e.message })); return; }
  const saveBtn = el("button", { class: "btn primary", disabled: true });
  const toast = el("span", { class: "toast" });
  updateSave = () => { const n = Object.keys(wiz.edits).length; saveBtn.disabled = n === 0; saveBtn.textContent = t("tagSaveN", { n }); };
  updateSave();
  saveBtn.addEventListener("click", async () => {
    const tags = Object.values(wiz.edits).map(({ g, st }) => st.ignore
      ? { kind: g.kind, bundle: g.bundle, app: g.app, ignore: true }
      : { kind: g.kind, bundle: g.bundle, app: g.app, apps: g.apps, keyword: st.keyword, domain: st.dom, subdomain: st.sub, evaluation: st.ev, project: st.project })
      .filter(x => x.ignore || (x.domain && x.evaluation));
    if (!tags.length) return;
    saveBtn.disabled = true; saveBtn.textContent = t("saving");
    try { const r = await post("tags", { tags }); toast.textContent = t("tagSavedN", { n: r.applied.length }); setTimeout(() => { wiz.step = 3; renderSetup(); }, 900); }
    catch (e) { toast.textContent = e.message; toast.className = "toast err"; updateSave(); }
  });
  body.replaceChildren(el("h3", { text: t("tagTitle") }), el("p", { text: t("tagNote") }));
  body.append(agentBox(() => { wiz.skipped = true; wiz.step = 4; renderSetup(); }));
  body.append(el("div", { class: "wiz-nav", style: "margin:0 0 10px" }, saveBtn, toast));
  body.append(el("h2", { style: "font-size:14px;margin:8px 0 0", text: `${t("tagNeed")} (${c.needs_tag.length})` }));
  const need = el("div", { class: "tagrows" });
  if (!c.needs_tag.length) need.append(el("div", { class: "empty", text: t("tagNone") }));
  c.needs_tag.forEach(g => need.append(tagRow(g, c.domains, c.evaluations)));
  body.append(need);
  if (c.review.length) {
    const det = el("details", { style: "margin-top:16px" }, el("summary", { text: `${t("tagReview")} (${c.review.length})` }));
    const rv = el("div", { class: "tagrows" });
    c.review.forEach(g => rv.append(tagRow(g, c.domains, c.evaluations)));
    det.append(rv); body.append(det);
  }
}

function stepRules(body) {
  body.append(el("h3", { text: t("rulesTitle") }), el("p", { text: t("rulesNote") }));
  rulesForm(body);
}
function rulesForm(body) {  // wizard step and settings page
  const dr = META.duration_rules || {};
  const form = el("div", { class: "rules-form" });
  const gap = el("input", { class: "ctl", type: "number", min: "1", max: "60", step: "1", value: String(Math.round((dr.session_gap_seconds || 300) / 60)) });
  form.append(el("label", {}, el("span", { text: t("rulesGap") }), gap));
  const inputs = {};
  (dr.rules || []).forEach(r => {
    const i = el("input", { class: "ctl", type: "number", min: "1", max: "600", step: "1", value: String(r.over_minutes) });
    inputs[r.name] = i;
    form.append(el("label", {}, el("span", { text: t("rulesOver", { subs: r.subdomains.join(" / "), ev: r.evaluation }) }), i));
  });
  const toast = el("span", { class: "toast" });
  const save = el("button", { class: "btn primary" }, t("save"));
  save.addEventListener("click", async () => {
    try {
      await post("duration", { gap_minutes: +gap.value, thresholds: Object.fromEntries(Object.entries(inputs).map(([k, i]) => [k, +i.value])) });
      setMeta(await api("/api/meta")); toast.textContent = t("saved");
    } catch (e) { toast.textContent = e.message; toast.className = "toast err"; }
  });
  body.append(form, el("div", { class: "wiz-nav" }, save, toast));
}

function stepDone(body, navBtns) {
  body.append(el("h3", { text: t("doneTitle") }), el("p", { text: t("doneBody") }),
    el("div", { class: "nm", style: "font-weight:600", text: t("doneAgents") }), el("p", { text: t("doneAgentsBody") }), cmdRow("timetrace agent install"),
    el("div", { style: "font-weight:600;margin-top:14px", text: t("doneAgentTag") }), el("p", { text: t("doneAgentTagBody") }), cmdRow(AGENT_CMD),
    el("div", { style: "font-weight:600", text: t("doneAw") }), el("p", { text: t("doneAwBody") }), cmdRow("timetrace sync-aw"));
  navBtns.append(el("button", { class: "btn primary", onclick: async () => {
    try { await post("settings", { setup_done: true }); } catch (e) { /* stays usable */ }
    state.view = "overview"; load();
  } }, t("openDashboard")));
}

// ---------- state & loading ----------
const state = { view: "overview", range: "today", date: null, device: "all", slot: "15", calDate: null, heat: "all", split: false };
let lastQuery = "";
function saveState() {
  try { localStorage.setItem("tt-dash", JSON.stringify(state)); } catch (e) {}
  const h = new URLSearchParams(lastQuery);
  if (state.view === "overview" && state.heat && state.heat !== "all") h.set("heat", state.heat);
  if (lastQuery) history.replaceState(null, "", "#" + h.toString());
}
function syncControls() {
  const calv = state.view === "calendar", setupv = ["setup", "phone", "settings"].includes(state.view);
  document.getElementById("filters").hidden = setupv;
  document.querySelectorAll("#views button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.v === state.view)));
  document.querySelectorAll("#ranges button").forEach(b => b.setAttribute("aria-pressed", String(b.dataset.r === state.range)));
  document.getElementById("ranges").hidden = calv;
  document.getElementById("thisweek").hidden = !calv;
  document.getElementById("slot").hidden = !calv;
  document.getElementById("slot").value = state.slot;
  deviceOptions();
  const rhv = state.view === "rhythm";
  document.getElementById("device").hidden = rhv;  // sleep and focus are about the person: always all devices
  const split = document.getElementById("split");  // combined | detailed: only matters with several devices of one kind
  split.hidden = rhv || !multiDevice() || state.device.startsWith("name:");
  split.querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", String((b.dataset.s === "1") === !!state.split)));
  document.getElementById("prev").setAttribute("aria-label", t(calv ? "prevWeek" : "prevDay"));
  document.getElementById("next").setAttribute("aria-label", t(calv ? "nextWeek" : "nextDay"));
  if (calv) {
    document.getElementById("date").value = state.calDate || localDate(new Date());
    const nw = new Date((state.calDate || localDate(new Date())) + "T12:00"); nw.setDate(nw.getDate() + 7 - ((nw.getDay() + 6) % 7));
    document.getElementById("next").disabled = localDate(nw) > localDate(new Date());
    return;
  }
  const single = ["today", "yesterday", "day"].includes(state.range);
  const d = state.range === "today" ? new Date() : state.range === "yesterday" ? new Date(Date.now() - 86400000) : state.date ? new Date(state.date + "T12:00") : new Date();
  document.getElementById("date").value = single ? localDate(d) : "";
  document.getElementById("next").disabled = !single || state.range === "today";
}
async function load() {
  syncControls();
  clearTimeout(timer); clearInterval(wiz.timer);
  if (state.view === "setup") {
    if (!META) setMeta(await api("/api/meta"));
    history.replaceState(null, "", "#setup");
    renderSetup();
    return;
  }
  if (state.view === "phone" || state.view === "settings") {
    if (!META) setMeta(await api("/api/meta"));
    history.replaceState(null, "", "#" + state.view);
    state.view === "phone" ? renderPhone() : renderSettings();
    return;
  }
  document.getElementById("app").classList.add("loading");
  let q, live;
  if (state.view === "calendar") {
    q = new URLSearchParams({ view: "calendar", device: state.device, slot: state.slot });
    if (state.split && multiDevice()) q.set("split", "1");
    if (state.calDate) q.set("date", state.calDate);
    try { cal = await api("/api/calendar?" + q); setMeta(cal.meta); } catch (e) { cal = { error: e.message }; }
    document.getElementById("app").classList.remove("loading");
    renderCalendar();
    live = !cal.error && new Date(cal.week.end).getTime() > Date.now();
  } else if (state.view === "rhythm") {
    q = new URLSearchParams({ view: "rhythm", range: state.range });
    if (state.range === "day") q.set("date", state.date);
    rh.q = "";  // always fresh (the server answers from its prepared views)
    await fetchRhythm();
    document.getElementById("app").classList.remove("loading");
    renderRhythmView();
    live = state.range === "today";
  } else {
    rh.q = "";
    q = new URLSearchParams({ range: state.range, device: state.device });
    if (state.split && multiDevice()) q.set("split", "1");
    if (state.range === "day") q.set("date", state.date);
    try { data = await api("/api/data?" + q); setMeta(data.meta); } catch (e) { data = { error: e.message }; }
    document.getElementById("app").classList.remove("loading");
    render();
    if (!data.error) loadRhythm();
    live = state.range === "today";
  }
  lastQuery = q.toString();
  saveState();
  if (live) timer = setTimeout(load, 5 * 60 * 1000);
}
function setDay(dateStr) {
  const today = localDate(new Date()), yest = localDate(new Date(Date.now() - 86400000));
  if (dateStr >= today) { state.range = "today"; state.date = null; }
  else if (dateStr === yest) { state.range = "yesterday"; state.date = null; }
  else { state.range = "day"; state.date = dateStr; }
  load();
}
const addDays = (s, n) => { const d = new Date(s + "T12:00"); d.setDate(d.getDate() + n); return localDate(d); };
document.querySelectorAll("#views button").forEach(b => b.addEventListener("click", () => {
  if (state.view === b.dataset.v) return;
  state.view = b.dataset.v;
  if (state.view === "calendar") state.calDate = state.range === "day" ? state.date : state.range === "yesterday" ? addDays(localDate(new Date()), -1) : null;
  load();
}));
document.querySelectorAll("#ranges button").forEach(b => b.addEventListener("click", () => { state.range = b.dataset.r; state.date = null; load(); }));
document.getElementById("thisweek").addEventListener("click", () => { state.calDate = null; load(); });
document.getElementById("slot").addEventListener("change", e => { state.slot = e.target.value; load(); });
document.getElementById("date").addEventListener("change", e => {
  if (!e.target.value) return;
  if (state.view === "calendar") { state.calDate = e.target.value; load(); } else setDay(e.target.value);
});
document.getElementById("device").addEventListener("change", e => { state.device = e.target.value; load(); });
document.querySelectorAll("#split button").forEach(b => b.addEventListener("click", () => { state.split = b.dataset.s === "1"; load(); }));
const shift = n => {
  if (state.view === "calendar") { const x = addDays(state.calDate || localDate(new Date()), 7 * n); state.calDate = x >= localDate(new Date()) ? null : x; load(); return; }
  setDay(addDays(document.getElementById("date").value || localDate(new Date()), n));
};
document.getElementById("prev").addEventListener("click", () => shift(-1));
document.getElementById("next").addEventListener("click", () => shift(1));
document.getElementById("setupBtn").addEventListener("click", () => { state.view = "settings"; load(); });
document.querySelectorAll("#themes button").forEach(b => b.addEventListener("click", () => setTheme(b.dataset.m)));
document.getElementById("phoneBtn").addEventListener("click", () => { state.view = "phone"; load(); });
async function switchLang(l) {
  if (l === LANG) return;
  if (!window.TT_READONLY) try { await post("settings", { lang: l }); } catch (e) { /* still switch locally */ }
  LANG = l; if (META) META.lang = LANG; applyStatic(); syncControls();
  if (state.view === "setup") renderSetup(); else if (state.view === "calendar") { calScrolledWeek = null; load(); } else load();
}
document.querySelectorAll("#langs button").forEach(b => b.addEventListener("click", () => switchLang(b.dataset.l)));
let rz; window.addEventListener("resize", () => { clearTimeout(rz); rz = setTimeout(() => { if (state.view === "calendar") cal && !cal.error && renderCalendar(); else if (state.view === "overview") data && render(); else if (state.view === "rhythm") rh.data && renderRhythmView(); }, 150); });

(async function boot() {
  try { Object.assign(state, JSON.parse(localStorage.getItem("tt-dash") || "{}")); } catch (e) {}
  if (["setup", "phone", "settings"].includes(state.view)) state.view = "overview";
  try { setMeta(await api("/api/meta")); } catch (e) { /* load() will show the error */ }
  LANG = META ? META.lang : (navigator.language || "en").startsWith("zh") ? "zh" : "en";
  applyStatic();
  const hp = new URLSearchParams(location.hash.slice(1));
  const rw = !window.TT_READONLY;  // a phone link gets the overview and calendar only
  if (rw && location.hash.startsWith("#phone")) state.view = "phone";
  else if (rw && location.hash.startsWith("#settings")) state.view = "settings";
  else if (rw && (location.hash.startsWith("#setup") || (META && !META.setup_done && !location.hash))) {
    state.view = "setup";
    const n = parseInt(location.hash.split("/")[1], 10);  // #setup/4 opens step 4
    if (n >= 1 && n <= STEPS.length) wiz.step = n - 1;
  }
  else if (hp.get("view") === "rhythm") { state.view = "rhythm"; state.range = hp.get("range") || "today"; state.date = hp.get("date"); }
  else if (hp.get("view") === "calendar") { state.view = "calendar"; state.calDate = hp.get("date"); if (hp.get("slot")) state.slot = hp.get("slot"); }
  else if (hp.get("range")) { state.view = "overview"; state.range = hp.get("range"); state.date = hp.get("date"); }
  if (hp.get("device")) state.device = hp.get("device");
  if (hp.get("heat")) state.heat = hp.get("heat");
  if (hp.has("range") || hp.has("view")) state.split = hp.get("split") === "1";
  if (state.range === "day" && !state.date) state.range = "today";
  load();
})();
