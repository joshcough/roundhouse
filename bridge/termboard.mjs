#!/usr/bin/env node
// bridge/termboard.mjs: the terminal board (web board plan, batch 3, step 16). A compact, read-only live view of the
// bridge in a terminal: what Claude is doing, the agents by group, the to-dos (ready by kind, blocked counts), the MRs
// that need a look and the open question count. Plain node, no dependencies, so it runs wherever bridge/ is checked out.
//   node bridge/termboard.mjs [--once] [--port N] [--host 127.0.0.1] [--token <t>]     (BRIDGE_TOKEN, BRIDGE_PORT too)
//   <an app's bridge shim> --board [--once] ...                                             (server.mjs main() passes it here)
// It reads GET /v1/status, /v1/agents, /v1/todos and /v1/changes as a program on this Mac: no browser headers, so the
// browser lock (--web none) lets it in as it lets the CLI in, and no board key (that is for the web page). A bridge with
// --token wants the bearer, as for every other CLI command. It never writes: no POST, no poll stamp (it does not read
// GET /v1/terminal or /v1/inbox, so it never marks a watcher live or a row delivered). The chat is not shown: the only
// reads of it either stamp the watcher (/v1/terminal), mark rows (/v1/inbox) or need the board key (/v1/board/thread).
// Live: redraws every 3 s in place (ANSI, the alternate screen); q, Esc or Ctrl-C quits. --once: one plain snapshot to
// stdout, exit 0 (1 when the bridge does not answer or refuses).

import {realpathSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {resolveBridge, BridgeTargetError} from "../tools/bridge-target.mjs";
import {agoText, spanText} from "./served.mjs";
import {onText} from "./whole-text.mjs";

export const ROUTES = ["/v1/status", "/v1/agents", "/v1/todos", "/v1/changes"];
const KIND_NAMES = [["for-you", "For you"], ["for-claude", "For Claude"], ["result", "Results"], ["open", "Open"]];
const GROUPS = [["look", "Needs a look"], ["working", "Working"], ["idle", "Not started / paused"]];

// Every route once. Answers {status, agents, todos, changes} (each the route's JSON) or throws an Error whose `code` is
// the HTTP status (401 / 403) or "unreachable".
export async function fetchBoard(base, headers, fetchFn = fetch) {
  const out = {};
  await Promise.all(ROUTES.map(async p => {
    let r;
    try { r = await fetchFn(base + p, {headers: {...(headers || {})}, signal: AbortSignal.timeout(5000)}); } catch (err) { const e = new Error("the bridge at " + base + " is not answering (" + (err.cause && err.cause.code || err.name || err.message) + ")"); e.code = "unreachable"; throw e; }
    const j = await r.json().catch(() => ({}));
    if (!r.ok) {
      const e = new Error(r.status === 401 ? "the bridge wants its token: set BRIDGE_TOKEN or pass --token" : p + ": HTTP " + r.status + (j.error && j.error.message ? " (" + j.error.message + ")" : ""));
      e.code = r.status; throw e;
    }
    out[p.slice(4)] = j;
  }));
  return out;
}

// The screen as lines (pure: the tests and --once use it). d: fetchBoard's answer; o: {now, where, color, error, at}.
export function boardLines(d, o = {}) {
  const now = o.now || Date.now(), c = paint(!!o.color), L = [];
  const st = d.status || {}, agents = (d.agents && d.agents.agents) || [], todos = (d.todos && d.todos.todos) || [], changes = (d.changes && d.changes.changes) || [];
  const cards = (st.cards || []).length, holds = (st.asks || []).length;
  const ai = st.aiState || (st.aiLive ? "live" : "offline");
  L.push(c.gold("ROUNDHOUSE") + " " + c.bold("board") + c.dim(" · " + (o.where || "")) + c.dim(" · ") + (ai === "live" ? c.green("Claude live") : ai === "busy" ? c.gold("Claude busy") : c.dim("Claude " + ai)));
  L.push((cards ? c.gold(plural(cards, "question") + " for you") : c.dim("no questions")) + (holds ? c.dim(" · ") + c.gold(plural(holds, "card") + " waiting in the app") : "") +
    c.dim(" · " + (o.error ? "" : "checked " + clock(o.at || now))) + (o.error ? c.red("not answering: " + o.error) : ""));
  L.push("");

  // agents: the live groups row by row, finished as a count with the newest
  const byGroup = g => agents.filter(a => (a.show && a.show.group) === g);
  const live = agents.filter(a => !a.show || a.show.group !== "finished");
  const fin = byGroup("finished").sort((a, b) => (b.finishedAt || b.endedAt || 0) - (a.finishedAt || a.endedAt || 0));
  const finCount = d.agents && d.agents.finished != null ? d.agents.finished : fin.length;
  L.push(c.head("AGENTS") + c.dim("  " + live.length + " live · " + finCount + " finished"));
  for (const [g, name] of GROUPS) {
    const rows = byGroup(g);
    if (!rows.length) continue;
    L.push("  " + c.dim(name));
    for (const a of rows) L.push("    " + dot(a, c) + " " + a.label + (a.model ? c.dim(" (" + a.model + ")") : "") + c.dim("  ") + agentLine(a, now) + agentWhere(a, changes, c));
  }
  if (!live.length) L.push("  " + c.dim("no agents running"));
  if (fin.length) L.push("  " + c.dim("last finished: ") + fin[0].label + c.dim(" · " + agentLine(fin[0], now)) + agentWhere(fin[0], changes, c));
  L.push("");

  // to-dos: open ones by kind, ready first; blocked ones as a count per kind and the first few
  const open = todos.filter(t => !t.done), blocked = t => t.waits && t.waits.length;
  const ready = open.filter(t => !blocked(t)), waiting = open.filter(blocked);
  L.push(c.head("TO DO") + c.dim("  " + ready.length + " ready · " + waiting.length + " blocked"));
  for (const [k, name] of KIND_NAMES) {
    const r = ready.filter(t => kindOf(t) === k), b = waiting.filter(t => kindOf(t) === k);
    if (!r.length && !b.length) continue;
    L.push("  " + c.dim(name + ": " + r.length + " ready" + (b.length ? " · " + b.length + " blocked" : "")));
    for (const t of r.slice(0, 6)) L.push("    " + c.dim("#" + t.id) + " " + t.title + (t.order ? c.dim(" · step " + t.order) : "") + (t.blocks && t.blocks.length ? c.dim(" · unblocks " + t.blocks.map(n => "#" + n).join(", ")) : ""));
    if (r.length > 6) L.push("    " + c.dim("… " + (r.length - 6) + " more"));
  }
  if (waiting.length) {
    L.push("  " + c.dim("Blocked:"));
    for (const t of waiting.slice(0, 4)) L.push("    " + c.dim("#" + t.id + " " + t.title + " · waits on " + t.waits.map(waitText).join(", ")));
    if (waiting.length > 4) L.push("    " + c.dim("… " + (waiting.length - 4) + " more"));
  }
  if (!open.length) L.push("  " + c.dim("nothing to do"));
  L.push("");

  // MRs: draft and open rows by role (mine, then review, then watch, as the apps group them); in each, a look first
  const live2 = changes.filter(x => x.state === "draft" || x.state === "open");
  const roleOf = x => x.role === "review" || x.role === "watch" ? x.role : "mine";
  const needs = x => x.look && x.look.length;
  const names = (d.changes && d.changes.names) || {one: "MR", many: "MRs"};
  const by = r => live2.filter(x => roleOf(x) === r);
  const counts = [["mine", "yours"], ["review", "to review"], ["watch", "watched"]].map(([r, w]) => [by(r).length, w]).filter(([n]) => n);
  L.push(c.head(String(names.many || "MRs").toUpperCase()) + c.dim("  " + live2.length + " open" + (counts.length > 1 || (counts[0] && counts[0][1] !== "yours") ? " (" + counts.map(([n, w]) => n + " " + w).join(", ") + ")" : "") + " · " + live2.filter(needs).length + " need a look"));
  for (const [r, title] of [["mine", ""], ["review", "Review"], ["watch", "Watching"]]) {
    const rows = by(r);
    if (!rows.length) continue;
    if (title) L.push("  " + c.dim(title));
    const pad = title ? "    " : "  ";
    for (const x of [...rows.filter(needs), ...rows.filter(y => !needs(y))].slice(0, 6)) {
      const bits = [x.state === "draft" ? "draft" : null, x.pipeline && x.pipeline !== "none" ? "pipeline " + x.pipeline : null, x.conflicts ? "conflicts" : null,
        x.comments && x.comments.open ? "comments " + x.comments.open + "/" + x.comments.total : null, x.approvals ? "approvals " + x.approvals.have + (x.approvals.need != null ? "/" + x.approvals.need : "") : null].filter(Boolean);
      L.push(pad + (needs(x) ? c.gold("! ") : "  ") + (x.ref || x.id) + " " + x.title + (bits.length ? c.dim(" · " + bits.join(" · ")) : "") + (needs(x) ? c.gold(" (" + x.look.join(", ") + ")") : ""));
    }
    if (rows.length > 6) L.push(pad + c.dim("  … " + (rows.length - 6) + " more"));
  }
  if (!live2.length) L.push("  " + c.dim("none open"));
  return L;
}

// Where an agent's work is (#2001), for the end of its line: " · <branch> · !41" (the MR's ref from GET /v1/changes; a
// change the list does not hold yet shows its id). Empty when the row names neither.
export function agentWhere(a, changes, c = paint(false)) {
  const ch = a.change ? (changes || []).find(x => x.id === a.change) : null;
  const bits = [a.branch || null, a.change ? (ch ? ch.ref || ch.id : a.change) + (ch && (ch.state === "merged" || ch.state === "closed") ? " " + ch.state : "") : null].filter(Boolean);
  return bits.length ? c.dim(" · " + bits.join(" · ")) : "";
}

// One screen of text: each line cut to `width` visible characters (colours kept), at most `height` lines.
export function fit(lines, width, height) {
  const w = Math.max(20, width || 100);
  const cut = lines.map(l => cutVisible(l, w));
  return height && cut.length > height ? [...cut.slice(0, height - 1), "\x1b[2m… " + (cut.length - height + 1) + " more lines (a taller window shows them)\x1b[0m"] : cut;
}

export async function runTermBoard(argv, env = process.env, io = {out: process.stdout, inp: process.stdin}) {
  const flag = (n, d) => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d; };
  // which bridge: tools/bridge-target.mjs (audit A1); a profile that names none is refused, never a default port
  let t; try { t = resolveBridge({env, port: flag("--port", null), host: flag("--host", null), token: flag("--token", null)}); }
  catch (err) { if (!(err instanceof BridgeTargetError)) throw err; process.stderr.write("board: " + err.message + "\n"); return 2; }
  const base = t.url, token = t.token;
  const headers = token ? {authorization: "Bearer " + token} : {};
  const where = t.hostport;
  if (argv.includes("--once")) {
    try {
      const d = await fetchBoard(base, headers);
      io.out.write(boardLines(d, {where, color: false}).join("\n") + "\n");
      return 0;
    } catch (err) { process.stderr.write("board: " + err.message + "\n"); return 1; }
  }
  const out = io.out, color = !!out.isTTY && !env.NO_COLOR;
  let last = null, lastAt = 0, error = "", stopped = false, timer = null;
  const draw = () => {
    const lines = last ? boardLines(last, {where, color, at: lastAt, error}) : ["ROUNDHOUSE board · " + where, error ? "not answering: " + error : "connecting…"];
    lines.push("", "\x1b[2mq quits · read-only · every 3 s\x1b[0m");
    const shown = fit(lines, out.columns || 100, out.rows || 0);
    out.write("\x1b[H" + shown.map(l => l + "\x1b[K").join("\n") + "\x1b[J");
  };
  const tick = async () => {
    try { last = await fetchBoard(base, headers); lastAt = Date.now(); error = ""; }
    catch (err) { error = err.message; if (err.code === 401 || err.code === 403) { stop(); process.stderr.write("board: " + err.message + "\n"); process.exitCode = 1; return; } }
    if (!stopped) { draw(); timer = setTimeout(tick, 3000); }
  };
  const stop = () => {
    if (stopped) return; stopped = true; clearTimeout(timer);
    out.write("\x1b[?25h\x1b[?1049l");
    if (io.inp && io.inp.isTTY) { io.inp.setRawMode(false); io.inp.pause(); }
  };
  out.write("\x1b[?1049h\x1b[?25l\x1b[H\x1b[J");
  if (io.inp && io.inp.isTTY) {
    io.inp.setRawMode(true); io.inp.resume();
    onText(io.inp, s => { if (s === "q" || s === "Q" || s === "\x03" || s === "\x1b") stop(); });
  }
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(sig, () => { stop(); process.exit(0); });
  out.on && out.on("resize", () => { if (!stopped) draw(); });
  await tick();
  return new Promise(resolve => { const t = setInterval(() => { if (stopped) { clearInterval(t); resolve(process.exitCode || 0); } }, 100); });
}

// ---------------------------------------------------------------- helpers
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");
const kindOf = t => (KIND_NAMES.some(([k]) => k === t.kind) ? t.kind : "for-you");
const waitText = w => w.notBefore != null ? w.label || "a start time" : w.todo != null ? "#" + w.todo : w.change != null ? "MR " + w.change : `agent "${w.label || w.agent}"`;
const clock = t => { const d = new Date(t); return [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, "0")).join(":"); };
const ago = agoText, span = spanText; // the one time spec (served.mjs; to-do #195), as the board and the app
// {timer}: whole minutes a timer job has left, at least 1 (to-do #994)
const timerLeft = (a, now) => Math.max(1, Math.ceil(((a.timerEnd || now) - now) / 60000)) + " min";
// The row's sentence with its time tokens filled (agents.mjs: {last-ago} {last} {state} {when} {ship} {stall} {tick} {timer}), then its step.
function agentLine(a, now) {
  const s = a.show || {};
  const when = a.finishedAt || a.endedAt;
  let line = String(s.line || a.state || "").replace(/\{last-ago\}/g, ago(now - (a.lastAt || a.startedAt || now))).replace(/\{last\}/g, span(now - (a.lastAt || a.startedAt || now)))
    .replace(/\{state\}/g, span(now - (a.stateAt || a.startedAt || now))).replace(/\{when\}/g, when ? clock(when) : "").replace(/\{ship\}/g, a.ship && a.ship.at ? clock(a.ship.at) : "").replace(/\{stall\}/g, a.stall && a.stall.since ? clock(a.stall.since) : "").replace(/\{timer\}/g, timerLeft(a, now)).replace(/\{tick\}/g, span(now - (a.tickAt || a.startedAt || now)));
  if (s.bar && s.bar.total && !s.bar.open) line += " · " + s.bar.done + "/" + s.bar.total; // an open bar (all ticked, no report): the line says so
  if (s.step !== false && a.status) line += " · " + a.status;
  return line;
}
function dot(a, c) {
  const tone = a.show && a.show.tone;
  return tone === "green" ? c.green("●") : tone === "orange" ? c.gold("●") : tone === "red" ? c.red("●") : c.dim("○");
}
function paint(on) {
  const w = code => s => on ? "\x1b[" + code + "m" + s + "\x1b[0m" : s;
  return {bold: w("1"), dim: w("2"), red: w("31"), green: w("32"), gold: w("33"), head: w("1;36")};
}
// Cut to n visible characters (escape sequences cost nothing), closing any colour that was open.
function cutVisible(s, n) {
  let vis = 0, i = 0, out = "";
  const chars = [...s];
  while (i < chars.length) {
    if (chars[i] === "\x1b") { let j = i; while (j < chars.length && chars[j] !== "m") j++; out += chars.slice(i, j + 1).join(""); i = j + 1; continue; }
    if (vis >= n) return out + "\x1b[0m";
    out += chars[i]; vis++; i++;
  }
  return out;
}

// run directly (node bridge/termboard.mjs ...); imported by server.mjs main() for --board
if (process.argv[1] && realpathSync(path.resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url))) {
  runTermBoard(process.argv.slice(2)).then(code => process.exit(code));
}
