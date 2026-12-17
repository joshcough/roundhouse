// bridge/tokens.mjs — where this bridge's profile's tokens go (story #194, docs/plans/2026-12-16-token-report.md;
// reworked by to-do #1041 to count calls, not text). Reads ONLY the Claude Code transcripts of this bridge's own
// profile (projectsDirOf) and returns counts under fixed labels: never a line of transcript text, a file name or a path
// from inside a transcript.
//
// Every API call is booked in full to exactly ONE item of one part, by why the call happened (the method of the
// overhead audit of 2026-12-16; docs/token-overhead.md):
//   main      the coordinator session, by the wake that began its turn. A turn he started is split call by call:
//             calls that do work are "answering you"; calls that only ran bridge commands, re-armed the watcher or
//             waited are relaying. A main session that never ran Roundhouse is plain Claude Code (baseline).
//   workers   worker agents by kind of job, plan writers, helpers a worker spawned ("extra helpers"), the bridge's own
//             chat helper, calls that only ran bridge commands (step ticks, receipts), and warm-wait check-ins (calls
//             that only waited again on a command or helper still running: tools/warm-wait.mjs with no command, or
//             bridge.mjs --wait-agent; to-do #1350)
//   reviewers code reviews (first round, extra rounds), plan reviews, UI reviews, their bridge-only calls and check-ins
//   watchers  the main session's calls woken by a watcher line (ready, idle, work check, peer, watcher upkeep)
// Cache rebuilds: a worker's or reviewer's cache lasts 5 minutes (the main session's an hour). A call after a pause of
// 5 minutes or more that writes more than half of a context over 40,000 tokens is a rebuild; its cache-write cost goes
// to "rebuilds after going idle" (the call before it ended its turn: it was resumed or woken) or "rebuilds after a slow
// command or wait"; the rest of the call stays with its job.
// Each item has a weight in the low, best and high estimates of the overhead (WEIGHTS). Best is the headline:
//   low   the coordinator less its real answering, the bridge-only calls and the warm-wait check-ins
//   best  the whole coordinator, the bridge-only calls, the check-ins, the rebuilds after going idle, half the extra helpers
//   high  all of that, every rebuild, every extra helper
// Every review (code, extra rounds, plan, UI) and every coding or plan-writing worker is baseline: work he would do
// anyway (#1129, #1130). A review switch still cuts its review; it just cuts baseline, not overhead.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {helperKind, isFableModel} from "../tools/helper-kind.mjs";

export const PRICES = JSON.parse(fs.readFileSync(new URL("./token-prices.json", import.meta.url), "utf8"));
export const WINDOW_DAYS = 7;
export const REBUILD_GAP_MS = 5 * 60000, REBUILD_MIN_CTX = 40000;
const CACHE_V = 4; // the shape of a file's account: a cached account of another version is read again

export const PARTS = [
  {id: "main", label: "Main session", help: "The one Claude session you talk to (the coordinator): it answers you, relays for workers and runs bridge commands."},
  {id: "workers", label: "Workers", help: "Background agents that do the jobs: write code, fix bugs, research, write plans."},
  {id: "reviewers", label: "Reviewers", help: "Agents that check a worker's code, plan or screen before it lands."},
  {id: "watchers", label: "Watchers", help: "Main-session turns woken by a bridge line when you did not write anything."},
];

// [low, best, high]: how much of an item counts as overhead in each estimate.
const ALL = [1, 1, 1], NONE = [0, 0, 0];
// Fixed items. switch: the token switch (bridge/token-switches.mjs) that cuts it. wakes: the count of wakes is kept.
export const ITEMS = {
  "main.answer": {part: "main", label: "Answering you: calls in your turns that do work", weight: [0, 1, 1]},
  "main.relay": {part: "main", label: "Relaying in your turns: calls that only ran bridge commands, the watcher or a wait", weight: ALL},
  "main.reports": {part: "main", label: "Relaying: reading worker reports and waits", weight: ALL},
  "main.jobs": {part: "main", label: "Background commands finishing", weight: ALL},
  "main.start": {part: "main", label: "Session start and compactions", weight: ALL},
  "main.other": {part: "main", label: "Other main-session work", weight: ALL},
  "main.plain": {part: "main", label: "Sessions that never ran Roundhouse", weight: NONE},
  "workers.build": {part: "workers", label: "Building", weight: NONE},
  "workers.fix": {part: "workers", label: "Fixing bugs", weight: NONE},
  "workers.test": {part: "workers", label: "Testing", weight: NONE},
  "workers.docs": {part: "workers", label: "Docs", weight: NONE},
  "workers.research": {part: "workers", label: "Research", weight: NONE},
  "workers.other": {part: "workers", label: "Other jobs", weight: NONE},
  "workers.plan": {part: "workers", label: "Writing plans", weight: NONE},
  "workers.extra": {part: "workers", label: "Helpers a worker started", weight: [0, 0.5, 1], switch: "extraHelpers"},
  "workers.chat": {part: "workers", label: "The bridge's own chat helper", weight: ALL},
  "workers.cli": {part: "workers", label: "Calls that only ran bridge commands (step ticks, receipts)", weight: ALL},
  "workers.poll": {part: "workers", label: "Warm-wait check-ins: calls that only waited again on a running command or helper", weight: ALL},
  "workers.rebuild-idle": {part: "workers", label: "Cache rebuilt after going idle (5+ min pause)", weight: [0, 1, 1]},
  "workers.rebuild-wait": {part: "workers", label: "Cache rebuilt after a slow command or wait (5+ min)", weight: [0, 0, 1]},
  "reviewers.code": {part: "reviewers", label: "Code review, first round", weight: NONE},
  "reviewers.rounds": {part: "reviewers", label: "Extra review rounds", weight: NONE, switch: "reviewRounds"},
  "reviewers.plan": {part: "reviewers", label: "Plan reviews", weight: NONE, switch: "planReview"},
  "reviewers.ui": {part: "reviewers", label: "UI reviews", weight: NONE, switch: "uiReview"},
  "reviewers.cli": {part: "reviewers", label: "Calls that only ran bridge commands (step ticks, receipts)", weight: ALL},
  "reviewers.poll": {part: "reviewers", label: "Warm-wait check-ins: calls that only waited again on a running command or helper", weight: ALL},
  "reviewers.rebuild-idle": {part: "reviewers", label: "Cache rebuilt after going idle (5+ min pause)", weight: [0, 1, 1]},
  "reviewers.rebuild-wait": {part: "reviewers", label: "Cache rebuilt after a slow command or wait (5+ min)", weight: [0, 0, 1]},
  "watchers.ready": {part: "watchers", label: "Ready to-dos (TODO READY, QUEUE READY)", weight: ALL, switch: "wakeReady", wakes: true},
  "watchers.idle": {part: "watchers", label: "Idle and stalled work (TODO IDLE, STALLED)", weight: ALL, switch: "wakeIdle", wakes: true},
  "watchers.workcheck": {part: "watchers", label: "Work check (WORK CHECK)", weight: ALL, switch: "workCheck", wakes: true},
  "watchers.peer": {part: "watchers", label: "Messages from another bridge (PEER MSG)", weight: ALL, wakes: true},
  "watchers.upkeep": {part: "watchers", label: "Watcher restarts (when its wait runs out)", weight: ALL, wakes: true},
};
for (const it of Object.values(ITEMS)) it.overhead = it.weight[1] > 0;
export const itemOf = id => ITEMS[id] || {part: id.split(".")[0], label: id, weight: NONE, overhead: false};
export const ESTIMATES = ["low", "best", "high"];

export const METHOD = {
  measured: [
    "Tokens of every API call, from the usage Claude Code records in this profile's transcripts (input, cache writes, cache reads, output).",
    "Cost: those tokens at list prices per model (bridge/token-prices.json).",
    "Which session or agent made each call, which tools each call ran, the pause before it and how much cache it rewrote.",
  ],
  estimated: [
    "Which wake a main-session call belongs to: the last message or line before it (a long turn may also finish earlier work).",
    "Whether an agent is a worker, a reviewer or a plan writer, and its kind of job: from the words of its description.",
    "How much of each item is overhead: the low, best and high estimates weigh the coordinator's answering, rebuilds and helpers differently.",
  ],
};

// ---- the profile's projects folder (AC5)
// First match: the bridge's own CLAUDE_CONFIG_DIR, else the folder its registered session's hook reported (that hook
// runs inside the profile's Claude Code). Never ~/.claude by default: a launch agent has no CLAUDE_CONFIG_DIR, and
// the default would be another profile's.
export function projectsDirOf({env = process.env, reported = ""} = {}) {
  const ok = p => { try { return path.isAbsolute(p) && path.basename(p) === "projects" && fs.statSync(p).isDirectory(); } catch { return false; } };
  if (env.CLAUDE_CONFIG_DIR) { const p = path.resolve(env.CLAUDE_CONFIG_DIR.replace(/^~(?=\/|$)/, os.homedir()), "projects"); return ok(p) ? {dir: p, from: "env"} : {dir: null, from: "env"}; }
  if (reported && ok(path.resolve(reported))) return {dir: path.resolve(reported), from: "hook"};
  return {dir: null, from: "none"};
}

// The transcript files under it: <dir>/<project>/<session>.jsonl and <dir>/<project>/<session>/subagents/agent-*.jsonl,
// changed since `since` (ms). Nothing else is opened.
export function transcriptFiles(dir, since = 0) {
  const out = [];
  const fresh = p => { try { const st = fs.statSync(p); return st.isFile() && st.mtimeMs >= since ? st : null; } catch { return null; } };
  let projects; try { projects = fs.readdirSync(dir, {withFileTypes: true}); } catch { return out; }
  for (const pr of projects) {
    if (!pr.isDirectory()) continue;
    const pdir = path.join(dir, pr.name);
    let entries; try { entries = fs.readdirSync(pdir, {withFileTypes: true}); } catch { continue; }
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith(".jsonl")) { const st = fresh(path.join(pdir, e.name)); if (st) out.push({file: path.join(pdir, e.name), helper: false, size: st.size, mtimeMs: st.mtimeMs}); }
      else if (e.isDirectory()) {
        const sub = path.join(pdir, e.name, "subagents");
        let subs; try { subs = fs.readdirSync(sub); } catch { continue; }
        for (const f of subs) if (/^agent-[\w-]{1,80}\.jsonl$/.test(f)) { const st = fresh(path.join(sub, f)); if (st) out.push({file: path.join(sub, f), helper: true, size: st.size, mtimeMs: st.mtimeMs}); }
      }
    }
  }
  return out;
}

// ---- prices
export function priceOf(model) {
  const keys = Object.keys(PRICES.prices).filter(k => String(model || "").startsWith(k)).sort((a, b) => b.length - a.length);
  return keys.length ? PRICES.prices[keys[0]] : null;
}

// ---- wakes
const HEADER = /^(TERMINAL MSG|TODO READY|TODO IDLE|QUEUE READY|STALLED|WORK CHECK|PEER MSG|GRANT|ANSWERED|ANSWER|AGENT ACTION|REACTION|QUESTION EXPIRED|BRIDGE ROW|WATCH [A-Z]+|THE WATCHER|\[Monitor (?:expired|stopped|timed out)[^\]]*\])/m;
// The item a watcher line wakes the main session for.
export function wakeOfLine(line) {
  const h = (HEADER.exec(String(line || "")) || [])[1] || "";
  if (/^(TODO READY|QUEUE READY)/.test(h)) return "watchers.ready";
  if (/^(TODO IDLE|STALLED)/.test(h)) return "watchers.idle";
  if (h === "WORK CHECK") return "watchers.workcheck";
  if (h === "PEER MSG") return "watchers.peer";
  if (/^(WATCH |THE WATCHER|\[Monitor)/.test(h)) return "watchers.upkeep";
  if (h === "AGENT ACTION") return "main.reports";
  if (h) return "main.asks";
  return "";
}
// A task notification (or a queued one) -> the item it wakes the main session for.
export function wakeOfNotification(text) {
  const s = String(text || "");
  const ev = /<event>([\s\S]*?)<\/event>/.exec(s);
  if (ev) return wakeOfLine(ev[1].trim()) || "watchers.upkeep";
  const sum = (/<summary>([\s\S]*?)<\/summary>/.exec(s) || [])[1] || "";
  if (/^Agent "/.test(sum) || /<result>/.test(s) || /\[Subagent hand-back\]/.test(s)) return "main.reports";
  if (/^Monitor\b/.test(sum)) return "watchers.upkeep";
  if (/^Background command "/.test(sum)) return /watcher|term-watch/i.test(sum) ? "watchers.upkeep" : "main.jobs";
  return "main.other";
}
const textOf = c => typeof c === "string" ? c : Array.isArray(c) ? c.map(b => !b ? "" : typeof b === "string" ? b : b.type === "text" ? b.text || "" : b.type === "tool_result" ? textOf(b.content) : typeof b.content === "string" ? b.content : "").join("\n") : "";
const BRIDGE_CMD = /\bbridge\.mjs\b/; // any tools/*bridge.mjs (the word boundary also takes a hyphenated older name)
const WATCHER_LINE = /^(TERMINAL MSG|TODO READY|TODO IDLE|QUEUE READY|STALLED|WORK CHECK|PEER MSG|GRANT|ANSWER|AGENT ACTION|REACTION|QUESTION EXPIRED|BRIDGE ROW)\b/m;

// A warm-wait check-in: tools/warm-wait.mjs called again on a running command (no `-- <command>` of its own), or
// bridge.mjs --wait-agent. The call that starts the command through warm-wait is the job's own work.
const WARM_WAIT = /(?:^|[\s;&|(])(?:\S*\/)?warm-wait\.mjs\b/;
export const isPoll = cmd => /(?:^|\s)--wait-agent\b/.test(cmd) || (WARM_WAIT.test(cmd) && !/\s--(?:\s|$)/.test(cmd));
// A tool use -> what it is for the call's kind: bridge-step (an --agent-step tick), bridge (any other bridge command),
// poll (a warm-wait check-in), watcher (starting the watcher), spawn, wait, or work.
export function toolKind(name, input) {
  if (name === "Bash") { const cmd = String(input && input.command || ""); return isPoll(cmd) ? "poll" : BRIDGE_CMD.test(cmd) ? (/--agent-step\b/.test(cmd) ? "bridge-step" : "bridge") : /term-watch/.test(cmd) ? "watcher" : "work"; }
  if (name === "Agent" || name === "Task") return "spawn";
  if (/^(Monitor|TaskOutput|BashOutput|TaskStop|SendMessage)$/.test(name)) return /term-watch/.test(String(input && input.command || "")) ? "watcher" : "wait";
  return "work";
}
// A call's tools -> its kind: text-only, bridge-only (only bridge commands), poll (a check-in, with nothing else but
// bridge commands or waits), relay (only bridge commands, the watcher or waits), spawn, or work.
export function callKind(tools) {
  const ts = [...new Set(tools)];
  if (!ts.length) return "text-only";
  if (ts.every(x => x.startsWith("bridge"))) return "bridge-only";
  if (ts.includes("poll") && ts.every(x => x === "poll" || x === "wait" || x.startsWith("bridge"))) return "poll";
  if (ts.includes("spawn")) return "spawn";
  if (ts.every(x => x === "wait" || x === "watcher" || x.startsWith("bridge"))) return "relay";
  return "work";
}

// ---- one transcript file -> {calls, days: {day: {item: {tokens, usd, calls}}}, wakes: {day: {item: n}}, fable: {day: usd}, rebuilds: {day: n}}
const localDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// owner: the item a helper's own calls go to (null: the main session, booked by wake). role: main | workers | reviewers
// skip: message ids an earlier file already counted (a resumed or forked session repeats lines; first file wins)
// until: calls after this time (ms) are left out
export function newAccount({owner = null, role = "main", fable = false, skip = null, until = Infinity} = {}) {
  const r = {v: CACHE_V, owner, calls: 0, days: {}, wakes: {}, fable: {}, rebuilds: {}, hours: {}, ids: [], edits: [], start: 0, end: 0, bridged: false};
  const calls = [], byKey = new Map(), uses = new Map();
  let wake = "main.start", batchAsks = false, done = false;
  // the wake is the latest one before a call; his own words win over a watcher line that arrived with them
  const setWake = (id, t) => { if (!id || owner) return; if (id.startsWith("watchers.")) r.bridged = true; if (!(batchAsks && id !== "main.asks")) wake = id; if (id === "main.asks") batchAsks = true; if (ITEMS[id] && ITEMS[id].wakes && t <= until) { const day = localDay(t); const w = r.wakes[day] || (r.wakes[day] = {}); w[id] = (w[id] || 0) + 1; } };

  const onUser = (o, t) => {
    if (owner) return;
    const c = o.message && o.message.content;
    if (Array.isArray(c) && c.some(b => b && b.type === "tool_result")) {
      for (const b of c) if (b && b.type === "tool_result") { const text = textOf(b.content), m = WATCHER_LINE.exec(text); if (m) { r.bridged = true; setWake(wakeOfLine((HEADER.exec(text) || [])[0] || ""), t); } } // the classic watcher: its lines come back as a tool result
      return;
    }
    const text = textOf(c);
    if (/^Base directory for this skill:/m.test(text)) return;
    if (/<task-notification>/.test(text)) return setWake(wakeOfNotification(text), t);
    if (/^This session is being continued from a previous conversation/.test(text)) return setWake("main.start", t);
    if ((o.promptSource === "typed" || o.promptSource === "queued") || o.turnOrigin === "human" || !o.isMeta) return setWake("main.asks", t);
  };

  const onAttachment = (o, t) => {
    if (owner) return;
    const a = o.attachment || {}, rend = o.rendered;
    const text = rend ? (Array.isArray(rend) ? rend : [rend]).map(x => typeof x === "string" ? x : typeof (x && x.content) === "string" ? x.content : textOf(x && x.content)).join("\n") : textOf(a.content);
    // the hook handing over rows while no watcher ran: every line counts as a wake, his own words own the turn
    if (a.type === "hook_additional_context" || a.type === "hook_blocking_error") { if (WATCHER_LINE.test(text)) { r.bridged = true; for (const line of text.split("\n")) { const h = HEADER.exec(line); if (h) setWake(wakeOfLine(h[0]), t); } } return; }
    if (a.type === "queued_command" && /<task-notification>/.test(text)) setWake(wakeOfNotification(text), t);
  };

  const onAssistant = (o, t) => {
    const m = o.message; if (!m) return;
    if (!r.start || t < r.start) r.start = t; if (t > r.end) r.end = t;
    const tools = [];
    for (const b of m.content || []) if (b && b.type === "tool_use") {
      if (["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(b.name) && r.edits.length < 2000 && r.edits[r.edits.length - 1] !== t) r.edits.push(t);
      const k = toolKind(b.name, b.input); tools.push(k); if (k.startsWith("bridge") || k === "watcher" || k === "poll") r.bridged = true;
      uses.set(b.id, b.name); if (uses.size > 400) uses.delete(uses.keys().next().value);
    }
    if (!m.usage || m.model === "<synthetic>") return;
    const key = m.id || o.requestId || o.uuid;
    const known = key && byKey.get(key);
    if (known) { known.tools.push(...tools); return; } // a later line of the same call: its tools
    if (key && byKey.has(key)) return;
    if (key) { byKey.set(key, null); if (skip && skip.has(key)) return; }
    if (t > until) return;
    const call = {t, key, model: m.model, u: m.usage, tools, wake};
    calls.push(call); if (key) byKey.set(key, call);
    batchAsks = false;
  };

  const book = (day, id, tokens, usd, n = 0) => { if (!(tokens > 0) && !(usd > 0) && !n) return; const d = r.days[day] || (r.days[day] = {}); const x = d[id] || (d[id] = {tokens: 0, usd: 0, calls: 0}); x.tokens += tokens; x.usd += usd; x.calls += n; };
  // book every call, once the file is read (a call's tools can come on later lines)
  const finish = () => {
    if (done) return r; done = true;
    let prevT = 0, prevKind = "";
    for (const c of calls) {
      const p = priceOf(c.model) || {input: 0, output: 0, cache_read: 0};
      const u = c.u, inp = u.input_tokens || 0, cw = u.cache_creation_input_tokens || 0, cr = u.cache_read_input_tokens || 0, out = u.output_tokens || 0;
      const h1 = Math.min(cw, (u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens) || 0);
      const cwUsd = ((cw - h1) * p.input * PRICES.cache_write_5m + h1 * p.input * PRICES.cache_write_1h) / 1e6;
      const usd = inp * p.input / 1e6 + cwUsd + cr * p.cache_read / 1e6 + out * p.output / 1e6, total = inp + cw + cr + out, ctx = inp + cw + cr;
      const day = localDay(c.t), kind = callKind(c.tools);
      const hr = Math.floor(c.t / 3600000) * 3600000, hx = r.hours[hr] || (r.hours[hr] = [0, 0]); hx[0] += total; hx[1] += usd; // by hour, for plan pacing (story #191)
      if (c.key && r.ids.length < 200000) r.ids.push(c.key);
      r.calls++;
      let id;
      if (!owner) id = c.wake === "main.asks" ? (kind === "bridge-only" || kind === "relay" || kind === "poll" ? "main.relay" : "main.answer") : c.wake;
      else id = kind === "bridge-only" ? `${role}.cli` : kind === "poll" ? `${role}.poll` : owner;
      // a rebuild: a helper's cache ran out over a pause, and this call wrote the context again
      if (owner && prevT && c.t - prevT >= REBUILD_GAP_MS && ctx > REBUILD_MIN_CTX && cw > 0.5 * ctx) {
        book(day, `${role}.rebuild-${prevKind === "text-only" ? "idle" : "wait"}`, cw, cwUsd, 1);
        book(day, id, total - cw, usd - cwUsd, 0);
        r.rebuilds[day] = (r.rebuilds[day] || 0) + 1;
      } else book(day, id, total, usd, 1);
      if (fable) r.fable[day] = (r.fable[day] || 0) + usd;
      prevT = c.t; prevKind = kind;
    }
    // a main session that never ran Roundhouse (no bridge command, watcher or bridge line) is plain Claude Code
    if (!owner && !r.bridged) for (const d of Object.keys(r.days)) { const all = Object.values(r.days[d]).reduce((s, x) => ({tokens: s.tokens + x.tokens, usd: s.usd + x.usd, calls: s.calls + x.calls}), {tokens: 0, usd: 0, calls: 0}); r.days[d] = {"main.plain": all}; }
    if (!owner && !r.bridged) r.wakes = {};
    return r;
  };

  return {onUser, onAttachment, onAssistant, result: finish};
}

const wanted = line => line.includes('"type":"assistant"') || line.includes('"type":"user"') || (line.includes('"type":"attachment"'));

export function readMeta(file) { try { const j = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, ".meta.json"), "utf8")); return j && typeof j === "object" ? j : {}; } catch { return {}; } }

// A helper's meta -> where its own calls go (extra rounds told by the words here, and by the worker's edits in reviewRounds).
export function helperOwner(meta) {
  const k = helperKind({description: meta.description, agentType: meta.agentType});
  const fable = isFableModel(meta.model);
  if (k.role === "reviewer") {
    const owner = k.review === "plan" ? "reviewers.plan" : k.review === "ui" ? "reviewers.ui" : k.round > 1 ? "reviewers.rounds" : "reviewers.code";
    return {owner, role: "reviewers", fable};
  }
  // the Fable figure is the reviewers' (the switch is about reviewers): a worker's own model is not counted there
  if ((meta.spawnDepth || 1) >= 2) return {owner: "workers.extra", role: "workers"};
  if (k.role === "planner") return {owner: "workers.plan", role: "workers"};
  return {owner: "workers." + k.job, role: "workers"};
}

// ---- the whole report
// files: [{file, helper, size, mtimeMs}]; cache: {file: {size, mtimeMs, r}} (kept and returned); now: ms (calls after it
// are left out); helperSessions: ids of the sessions the bridge itself started (its chat helper, sessions.json): their
// files are overhead, not his main session.
export async function buildReport({dir, from = "none", files = null, cache = {}, now = Date.now(), days = WINDOW_DAYS, helperSessions = new Set()} = {}) {
  const since = startOfDay(now) - (days - 1) * 86400000;
  const list = files || (dir ? transcriptFiles(dir, since - 86400000) : []);
  const ownerOf = f => f.helper ? helperOwner(readMeta(f.file)) : helperSessions.has(path.basename(f.file, ".jsonl")) ? {owner: "workers.chat", role: "workers"} : {};
  const next = {}, read = [];
  for (const f of list) {
    const own = ownerOf(f), ownerKey = own.owner || "";
    const c = cache[f.file];
    // a cached account is good only for the same file, owner and version, and only when its cut-off fits this `now`:
    // made for this very `now`, or whole (cut at or after the file's last change, and that change is before `now`). An
    // account cut short for an earlier --now is never reused for a later one (to-do #1350).
    const fits = c && (c.until === now || (c.until >= f.mtimeMs && f.mtimeMs <= now));
    let r = fits && c.size === f.size && c.mtimeMs === f.mtimeMs && c.owner === ownerKey && c.r && c.r.v === CACHE_V && Array.isArray(c.r.ids) ? c.r : null;
    const until = r ? c.until : now;
    if (!r) r = await readAccount(f, {...own, until: now});
    next[f.file] = {size: f.size, mtimeMs: f.mtimeMs, owner: ownerKey, until, r};
    read.push({f, own, r});
  }
  // a call counted once: files by start, the first that holds a message id keeps it; a later file repeating ids is read again without them
  read.sort((a, b) => (a.r.start || Infinity) - (b.r.start || Infinity) || a.f.file.localeCompare(b.f.file));
  const ids = new Set(), accts = [];
  for (const x of read) {
    let r = x.r;
    if (r.ids.some(id => ids.has(id))) r = await readAccount(x.f, {...x.own, skip: ids, until: now});
    for (const id of r.ids) ids.add(id);
    accts.push({...r, file: x.f.file, helper: x.f.helper});
  }
  reviewRounds(accts);
  return {report: summarize(accts, {now, since, days, from, dir}), cache: next};
}
// Extra review rounds: code reviews under one worker, in start order; a review is a new round only when the worker
// edited a file after the previous one started (reviewers started together, or a loop's triage, are one round). A
// review whose description names round 2+ is booked there already (helperOwner).
export function reviewRounds(accts) {
  const byId = new Map(accts.filter(a => a.helper).map(a => [path.basename(a.file, ".jsonl").replace(/^agent-/, ""), a]));
  const groups = new Map();
  for (const a of accts) {
    if (!a.helper || a.owner !== "reviewers.code") continue;
    const parent = readMeta(a.file).parentAgentId;
    if (!parent || !byId.has(String(parent))) continue;
    const g = groups.get(parent) || []; g.push(a); groups.set(parent, g);
  }
  for (const [parent, g] of groups) {
    const edits = byId.get(String(parent)).edits || [];
    g.sort((a, b) => a.start - b.start);
    let round = 1;
    for (let i = 1; i < g.length; i++) {
      if (edits.some(t => t > g[i - 1].start && t < g[i].start)) round++;
      if (round > 1) { g[i].days = Object.fromEntries(Object.entries(g[i].days).map(([d, items]) => [d, Object.fromEntries(Object.entries(items).map(([k, v]) => [k === "reviewers.code" ? "reviewers.rounds" : k, v]))])); g[i].owner = "reviewers.rounds"; }
    }
  }
}
async function readAccount(f, own) {
  const acct = newAccount(own || {});
  const rl = readline.createInterface({input: fs.createReadStream(f.file, {encoding: "utf8", highWaterMark: 1 << 20}), crlfDelay: Infinity});
  for await (const line of rl) {
    if (!wanted(line)) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    const t = Date.parse(o.timestamp); if (!Number.isFinite(t)) continue;
    if (o.type === "assistant") acct.onAssistant(o, t); else if (o.type === "user") acct.onUser(o, t); else if (o.type === "attachment") acct.onAttachment(o, t);
  }
  return acct.result();
}
const startOfDay = ms => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };

const round2 = n => Math.round(n * 100) / 100;
const share = (a, b) => b > 0 ? Math.round(a / b * 1000) / 1000 : 0;
const zero = () => ({tokens: 0, usd: 0});
const addTo = (a, tokens, usd) => { a.tokens += tokens; a.usd += usd; };

export function summarize(accts, {now, since, days, from, dir}) {
  const dayKeys = []; for (let i = days - 1; i >= 0; i--) dayKeys.push(localDay(startOfDay(now) - i * 86400000 + 3600000));
  const inWin = new Set(dayKeys);
  // perDay[day]: the total, and the overhead under each estimate (best is the headline)
  const byItem = {}, perDay = Object.fromEntries(dayKeys.map(d => [d, {...zero(), low: zero(), best: zero(), high: zero()}]));
  const wakes = {}, hours = {}; let fable = 0, calls = 0, rebuilds = 0;
  for (const a of accts) {
    for (const [day, items] of Object.entries(a.days)) {
      if (!inWin.has(day)) continue;
      for (const [id, x] of Object.entries(items)) {
        const it = byItem[id] || (byItem[id] = {...zero(), calls: 0, days: {}});
        addTo(it, x.tokens, x.usd); it.calls += x.calls || 0; calls += x.calls || 0;
        const P = perDay[day], w = itemOf(id).weight;
        addTo(P, x.tokens, x.usd);
        ESTIMATES.forEach((e, k) => addTo(P[e], x.tokens * w[k], x.usd * w[k]));
      }
    }
    for (const [day, w] of Object.entries(a.wakes)) if (inWin.has(day)) for (const [id, n] of Object.entries(w)) wakes[id] = (wakes[id] || 0) + n;
    for (const [day, u] of Object.entries(a.fable)) if (inWin.has(day)) fable += u;
    for (const [day, n] of Object.entries(a.rebuilds || {})) if (inWin.has(day)) rebuilds += n;
    for (const [h, x] of Object.entries(a.hours || {})) if (+h + 3600000 > since) { const y = hours[h] || (hours[h] = [0, 0]); y[0] += x[0]; y[1] += x[1]; }
  }
  const used = dayKeys.filter(d => perDay[d].tokens > 0).length;
  const sumOf = pick => dayKeys.reduce((s, d) => { const x = pick(perDay[d]); return {tokens: s.tokens + x.tokens, usd: s.usd + x.usd}; }, zero());
  const total = sumOf(P => P);
  const avg = x => ({tokens: used ? Math.round(x.tokens / used) : 0, usd: used ? round2(x.usd / used) : 0});
  const wk = x => ({tokens: Math.round(x.tokens), usd: round2(x.usd)});
  const today = perDay[dayKeys[dayKeys.length - 1]];
  const est = Object.fromEntries(ESTIMATES.map(e => { const x = sumOf(P => P[e]); return [e, {week: wk(x), perDay: avg(x), today: wk(today[e]), share: share(x.tokens, total.tokens), costShare: share(x.usd, total.usd)}]; }));
  const best = sumOf(P => P.best), baseline = {tokens: total.tokens - best.tokens, usd: total.usd - best.usd};
  const parts = PARTS.map(p => {
    const items = Object.entries(byItem).filter(([id]) => itemOf(id).part === p.id).map(([id, x]) => {
      const it = itemOf(id), n = wakes[id] || 0;
      return {id, label: it.label, overhead: !!it.overhead, weight: Object.fromEntries(ESTIMATES.map((e, k) => [e, it.weight[k]])), ...(it.switch ? {switch: it.switch} : {}), calls: x.calls, week: wk(x), perDay: avg(x), share: share(x.tokens, total.tokens), costShare: share(x.usd, total.usd),
        ...(it.wakes ? {wakes: n, perWake: n ? {tokens: Math.round(x.tokens / n), usd: Math.round(x.usd / n * 1000) / 1000} : null} : {})};
    }).filter(i => i.week.tokens > 0 || i.week.usd > 0).sort((a, b) => b.week.usd - a.week.usd || b.week.tokens - a.week.tokens);
    const sum = items.reduce((s, i) => ({tokens: s.tokens + i.week.tokens, usd: s.usd + i.week.usd}), zero());
    const ov = items.reduce((s, i) => ({tokens: s.tokens + i.week.tokens * i.weight.best, usd: s.usd + i.week.usd * i.weight.best}), zero());
    return {id: p.id, label: p.label, help: p.help, week: wk(sum), perDay: avg(sum), share: share(sum.tokens, total.tokens), costShare: share(sum.usd, total.usd), overhead: wk(ov), items,
      ...(p.id === "reviewers" ? {fable: {week: {usd: round2(fable)}}} : {})};
  });
  // the audit's rows: what the coordinator, bridge-only calls, rebuilds and extra helpers cost
  const of = (...ids) => ids.reduce((s, id) => { const x = byItem[id]; return x ? {tokens: s.tokens + x.tokens, usd: s.usd + x.usd} : s; }, zero());
  const row = x => ({week: wk(x), perDay: avg(x), costShare: share(x.usd, total.usd)});
  const mainIds = Object.keys(byItem).filter(id => { const p = itemOf(id).part; return (p === "main" || p === "watchers") && id !== "main.plain"; });
  const sources = {
    coordinator: {...row(of(...mainIds)), answering: row(of("main.answer")), relay: row(of(...mainIds.filter(id => id !== "main.answer")))},
    bridgeOnly: {...row(of("workers.cli", "reviewers.cli")), calls: ((byItem["workers.cli"] || {}).calls || 0) + ((byItem["reviewers.cli"] || {}).calls || 0)},
    polls: {...row(of("workers.poll", "reviewers.poll")), calls: ((byItem["workers.poll"] || {}).calls || 0) + ((byItem["reviewers.poll"] || {}).calls || 0)},
    rebuilds: {...row(of("workers.rebuild-idle", "workers.rebuild-wait", "reviewers.rebuild-idle", "reviewers.rebuild-wait")), calls: rebuilds,
      idle: row(of("workers.rebuild-idle", "reviewers.rebuild-idle")), wait: row(of("workers.rebuild-wait", "reviewers.rebuild-wait"))},
    extraHelpers: row(of("workers.extra")),
    chatHelper: row(of("workers.chat")),
  };
  return {
    available: !!dir, from, days: dayKeys.length, daysUsed: used, calls,
    total: {week: wk(total), perDay: avg(total), today: wk(today)},
    overhead: {...est.best, range: est},
    baseline: {week: wk(baseline), perDay: avg(baseline), today: wk({tokens: today.tokens - today.best.tokens, usd: today.usd - today.best.usd}), share: share(baseline.tokens, total.tokens), costShare: share(baseline.usd, total.usd)},
    sources,
    byDay: dayKeys.map(d => ({day: d, tokens: Math.round(perDay[d].tokens), usd: round2(perDay[d].usd), overhead: {tokens: Math.round(perDay[d].best.tokens), usd: round2(perDay[d].best.usd)}})),
    byHour: Object.keys(hours).map(Number).sort((a, b) => a - b).map(h => ({at: h, tokens: Math.round(hours[h][0]), usd: Math.round(hours[h][1] * 10000) / 10000})), // plan pacing (story #191, bridge/pace.mjs)
    parts, method: METHOD, prices: "list prices per million tokens, bridge/token-prices.json",
  };
}
