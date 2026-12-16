// bridge/tokens.mjs — where this bridge's profile's tokens go (story #194, docs/plans/2026-12-16-token-report.md).
// Reads ONLY the Claude Code transcripts of this bridge's own profile (projectsDirOf) and returns counts under fixed
// labels: never a line of transcript text, a file name or a path from inside a transcript.
//
// Every API call's tokens and cost (usage x bridge/token-prices.json) go to exactly ONE item of one part:
//   main      the coordinator session: each call belongs to the wake that began its turn (his message, a worker's
//             report...), less the Roundhouse text carved out of it (below)
//   workers   worker agents by kind of job, plan writers, and helpers a worker spawned ("extra helpers")
//   reviewers code reviews (first round, extra rounds), plan reviews, UI reviews
//   watchers  the main session's calls woken by a watcher line (ready, idle, work check, peer, watcher upkeep), and the
//             watcher lines' own text
//   hooks     the start-up brief and hook notes, and worker briefs
//   skills    skill text, by skill, and the skill list
// Text carved out of a call (the improve miner's method, claude-skills tools/improve/lib/sources.mjs): the call's exact
// context growth is shared between the pieces that arrived since the last call (by their length), and each carved
// piece is read again by every later call until a compaction. Its cost: new tokens at the call's new-input rate, re-reads
// at its cache-read rate. Items marked overhead are what Roundhouse adds beyond plain terminal Claude Code; the rest
// (his asks, coding workers, every review: code, extra rounds, plan and UI, his own skills) is baseline: work he
// would do anyway. A review switch still cuts its review; it just cuts baseline, not overhead.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {helperKind, isFableModel} from "../tools/helper-kind.mjs";

export const PRICES = JSON.parse(fs.readFileSync(new URL("./token-prices.json", import.meta.url), "utf8"));
export const WINDOW_DAYS = 7;
export const ROUNDHOUSE_SKILLS = ["coordinator", "stories", "build-loop", "review-loop"];

export const PARTS = [
  {id: "main", label: "Main session", help: "The one Claude session you talk to: it answers you and hands work to workers."},
  {id: "workers", label: "Workers", help: "Background agents that do the jobs: write code, fix bugs, research, write plans."},
  {id: "reviewers", label: "Reviewers", help: "Agents that check a worker's code, plan or screen before it lands."},
  {id: "watchers", label: "Watchers", help: "Lines the bridge sends that wake the main session when you did not write anything."},
  {id: "hooks", label: "Hooks and briefs", help: "Text Roundhouse adds to sessions: the start-up brief, hook notes and worker briefs."},
  {id: "skills", label: "Skills", help: "Skill instructions loaded into a session, by skill."},
];

// Fixed items. overhead: beyond plain terminal Claude Code. switch: the token switch (bridge/token-switches.mjs) that
// cuts it. Skill items are made per skill name (skillItem).
export const ITEMS = {
  "main.asks": {part: "main", label: "Your messages, answers and approvals", overhead: false},
  "main.start": {part: "main", label: "Session start and compactions", overhead: false},
  "main.jobs": {part: "main", label: "Background commands finishing", overhead: false},
  "main.other": {part: "main", label: "Other main-session work", overhead: false},
  "main.reports": {part: "main", label: "Relaying: reading worker reports and waits", overhead: true},
  "main.cli-done": {part: "main", label: "Relaying: replies sent through the bridge", overhead: true},
  "main.cli-say": {part: "main", label: "Notes sent without being asked", overhead: true},
  "main.cli-other": {part: "main", label: "Other bridge commands and receipts", overhead: true},
  "workers.build": {part: "workers", label: "Building", overhead: false},
  "workers.fix": {part: "workers", label: "Fixing bugs", overhead: false},
  "workers.test": {part: "workers", label: "Testing", overhead: false},
  "workers.docs": {part: "workers", label: "Docs", overhead: false},
  "workers.research": {part: "workers", label: "Research", overhead: false},
  "workers.other": {part: "workers", label: "Other jobs", overhead: false},
  "workers.plan": {part: "workers", label: "Writing plans", overhead: true},
  "workers.extra": {part: "workers", label: "Helpers a worker started", overhead: true, switch: "extraHelpers"},
  "workers.chat": {part: "workers", label: "The bridge's own chat helper", overhead: true},
  "workers.cli": {part: "workers", label: "Bridge commands it ran (step ticks, receipts)", overhead: true},
  "reviewers.code": {part: "reviewers", label: "Code review, first round", overhead: false},
  "reviewers.rounds": {part: "reviewers", label: "Extra review rounds", overhead: false, switch: "reviewRounds"},
  "reviewers.plan": {part: "reviewers", label: "Plan reviews", overhead: false, switch: "planReview"},
  "reviewers.ui": {part: "reviewers", label: "UI reviews", overhead: false, switch: "uiReview"},
  "reviewers.cli": {part: "reviewers", label: "Bridge commands it ran (step ticks, receipts)", overhead: true},
  "watchers.ready": {part: "watchers", label: "Ready to-dos (TODO READY, QUEUE READY)", overhead: true, switch: "wakeReady", wakes: true},
  "watchers.idle": {part: "watchers", label: "Idle and stalled work (TODO IDLE, STALLED)", overhead: true, switch: "wakeIdle", wakes: true},
  "watchers.workcheck": {part: "watchers", label: "Work check (WORK CHECK)", overhead: true, switch: "workCheck", wakes: true},
  "watchers.peer": {part: "watchers", label: "Messages from another bridge (PEER MSG)", overhead: true, wakes: true},
  "watchers.upkeep": {part: "watchers", label: "Watcher restarts (when its wait runs out)", overhead: true, wakes: true},
  "watchers.lines": {part: "watchers", label: "Watcher lines read", overhead: true},
  "hooks.brief": {part: "hooks", label: "Start-up brief and hook notes", overhead: true},
  "hooks.briefs": {part: "hooks", label: "Worker briefs", overhead: true},
  "skills.list": {part: "skills", label: "The list of skills", overhead: false},
};
export const skillItem = name => {
  const n = String(name || "").replace(/[^\w.:-]/g, "").slice(0, 40) || "unknown";
  return {id: "skills.skill:" + n, part: "skills", label: n, overhead: ROUNDHOUSE_SKILLS.includes(n)};
};
export const itemOf = id => ITEMS[id] || (id.startsWith("skills.skill:") ? skillItem(id.slice(13)) : {part: id.split(".")[0], label: id, overhead: false});

export const METHOD = {
  measured: [
    "Tokens of every API call, from the usage Claude Code records in this profile's transcripts (input, cache writes, cache reads, output).",
    "Cost: those tokens at list prices per model (bridge/token-prices.json).",
    "Which session or agent made each call, and how many times each watcher line woke the main session.",
  ],
  estimated: [
    "How a call's new tokens split between the pieces of text that arrived in it (by their length), and their re-reading by later calls.",
    "Which wake a main-session call belongs to: the last message or line before it (a long turn may also finish earlier work).",
    "Whether an agent is a worker, a reviewer or a plan writer, and its kind of job: from the words of its description.",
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

// ---- wakes and pieces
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
const SKILL_DIR = /^Base directory for this skill:\s*\S*\/skills\/([\w.:-]+)/m;
function watcherChars(text) {
  const m = /^(TERMINAL MSG|TODO READY|TODO IDLE|QUEUE READY|STALLED|WORK CHECK|PEER MSG|GRANT|ANSWER|AGENT ACTION|REACTION|QUESTION EXPIRED|BRIDGE ROW)\b/m.exec(text);
  if (!m) return 0;
  const rest = text.slice(m.index), last = /^LAST \d+[^\n]*\n?(\s*\[exited with code \d+\]\n?)?/m.exec(rest);
  return last ? last.index + last[0].length : rest.length;
}
const cliItem = (cmd, role) => role !== "main" ? `${role}.cli` : /\s--done\b/.test(cmd) ? "main.cli-done" : /\s--say\b/.test(cmd) ? "main.cli-say" : "main.cli-other";

// ---- one transcript file -> {calls, days: {day: {item: {tokens, usd}}}, wakes: {day: {item: n}}, fable: {day: usd}}
const localDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
const EST = 2.7, MAX_SCALE = 1.5; // characters a token (docs/token-overhead.md); a piece gets at most 1.5 times its estimate, the rest stays with the call

// owner: the item a helper's own calls go to (null: the main session, booked by wake). role: main | workers | reviewers
// skip: message ids an earlier file already counted (a resumed or forked session repeats lines; first file wins)
export function newAccount({owner = null, role = "main", fable = false, skip = null} = {}) {
  const r = {owner, calls: 0, days: {}, wakes: {}, fable: {}, ids: [], edits: [], start: 0, end: 0};
  const book = (day, id, tokens, usd) => { if (!(tokens > 0) && !(usd > 0)) return; const d = r.days[day] || (r.days[day] = {}); const x = d[id] || (d[id] = {tokens: 0, usd: 0}); x.tokens += tokens; x.usd += usd; };
  const uses = new Map(), seen = new Set();
  let pending = [], prevCtx = null, prevOut = 0, carried = {}, wake = "main.start", sawUser = false, briefOut = 0, batchAsks = false;
  const piece = (id, chars) => { if (chars > 0) pending.push({id, chars}); };
  // the wake is the latest one before a call; his own words win over a watcher line that arrived with them
  const setWake = (id, t) => { if (!id || owner) return; if (!(batchAsks && id !== "main.asks")) wake = id; if (id === "main.asks") batchAsks = true; if (ITEMS[id] && ITEMS[id].wakes) { const day = localDay(t); const w = r.wakes[day] || (r.wakes[day] = {}); w[id] = (w[id] || 0) + 1; } };

  const toolPieces = (use, text) => {
    const name = use ? use.name : "";
    if (name === "Skill") return piece(skillItem(use.input && use.input.skill).id, text.length);
    const sk = SKILL_DIR.exec(text); if (sk) return piece(skillItem(sk[1]).id, text.length);
    if (name === "Bash" || name === "Monitor" || name === "TaskOutput" || name === "BashOutput") {
      const w = owner ? 0 : watcherChars(text), cmd = String(use && use.input && use.input.command || "");
      if (w) piece("watchers.lines", w);
      if (BRIDGE_CMD.test(cmd)) piece(cliItem(cmd, role), text.length - w);
    }
  };

  const onUser = (o, t) => {
    const c = o.message && o.message.content;
    if (Array.isArray(c) && c.some(b => b && b.type === "tool_result")) {
      for (const b of c) {
        if (!b) continue;
        const text = b.type === "tool_result" ? textOf(b.content) : b.type === "text" ? b.text || "" : "";
        if (b.type === "tool_result") {
          toolPieces(uses.get(b.tool_use_id), text);
          if (!owner) { const w = wakeOfLine((HEADER.exec(text) || [])[0] || ""); if (w && watcherChars(text)) setWake(w, t); } // the classic watcher: its lines come back as a tool result
        }
      }
      return;
    }
    const text = textOf(c);
    if (owner) { if (!sawUser && o.parentUuid == null) piece("hooks.briefs", text.length); else { const sk = SKILL_DIR.exec(text); if (sk) piece(skillItem(sk[1]).id, text.length); } sawUser = true; return; }
    sawUser = true;
    const sk = SKILL_DIR.exec(text);
    if (sk) return piece(skillItem(sk[1]).id, text.length);
    if (/<task-notification>/.test(text)) { const w = wakeOfNotification(text); setWake(w, t); if (w.startsWith("watchers.")) piece("watchers.lines", text.length); return; }
    if (/^This session is being continued from a previous conversation/.test(text)) return setWake("main.start", t);
    if ((o.promptSource === "typed" || o.promptSource === "queued") || o.turnOrigin === "human" || !o.isMeta) return setWake("main.asks", t);
  };

  const onAttachment = (o, t) => {
    const a = o.attachment || {}, rend = o.rendered;
    const text = rend ? (Array.isArray(rend) ? rend : [rend]).map(x => typeof x === "string" ? x : typeof (x && x.content) === "string" ? x.content : textOf(x && x.content)).join("\n") : textOf(a.content);
    if (a.type === "hook_additional_context" || a.type === "hook_blocking_error") {
      if (/bridge|roundhouse|watcher/i.test(text)) piece("hooks.brief", text.length);
      if (!owner) { const h = HEADER.exec(text); if (h && watcherChars(text)) setWake(wakeOfLine(h[0]), t); } // the hook handing over rows while no watcher ran
      return;
    }
    if (a.type === "skill_listing") return piece("skills.list", text.length);
    if (a.type === "invoked_skills") { const sk = SKILL_DIR.exec(text); return piece(sk ? skillItem(sk[1]).id : "skills.list", text.length); }
    if (a.type === "queued_command" && !owner && /<task-notification>/.test(text)) { const w = wakeOfNotification(text); setWake(w, t); if (w.startsWith("watchers.")) piece("watchers.lines", text.length); }
  };

  const onAssistant = (o, t) => {
    const m = o.message; if (!m) return;
    if (!r.start || t < r.start) r.start = t; if (t > r.end) r.end = t;
    for (const b of m.content || []) if (b && b.type === "tool_use" && ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(b.name) && r.edits.length < 2000 && r.edits[r.edits.length - 1] !== t) r.edits.push(t);
    for (const b of m.content || []) if (b && b.type === "tool_use") { uses.set(b.id, {name: b.name, input: b.name === "Agent" || b.name === "Task" ? {} : b.input}); if (uses.size > 400) uses.delete(uses.keys().next().value); if ((b.name === "Agent" || b.name === "Task") && !owner) briefOut += String(b.input && b.input.prompt || "").length / EST; }
    if (!m.usage || m.model === "<synthetic>") return;
    const key = m.id || o.requestId || o.uuid;
    if (key && seen.has(key)) return;
    if (key) { seen.add(key); if (seen.size > 2000) seen.delete(seen.values().next().value); if (skip && skip.has(key)) return; if (r.ids.length < 200000) r.ids.push(key); }
    const p = priceOf(m.model) || {input: 0, output: 0, cache_read: 0};
    const u = m.usage, inp = u.input_tokens || 0, cw = u.cache_creation_input_tokens || 0, cr = u.cache_read_input_tokens || 0, out = u.output_tokens || 0;
    const h1 = Math.min(cw, (u.cache_creation && u.cache_creation.ephemeral_1h_input_tokens) || 0);
    const newUsd = (inp * p.input + (cw - h1) * p.input * PRICES.cache_write_5m + h1 * p.input * PRICES.cache_write_1h) / 1e6;
    const readUsd = cr * p.cache_read / 1e6, outUsd = out * p.output / 1e6;
    const total = inp + cw + cr + out, usd = newUsd + readUsd + outUsd;
    const newRate = inp + cw ? newUsd / (inp + cw) : p.input / 1e6, readRate = cr ? readUsd / cr : newRate;
    const day = localDay(t);
    r.calls++;
    const ctx = inp + cw + cr, rebuild = prevCtx == null || ctx < prevCtx;
    if (rebuild) carried = {};
    const growth = rebuild ? ctx : Math.max(0, ctx - prevCtx - prevOut);
    const estSum = pending.reduce((s, x) => s + x.chars / EST, 0), scale = estSum > 0 ? Math.min(MAX_SCALE, growth / estSum) : 0;
    const fresh = {};
    for (const x of pending) fresh[x.id] = (fresh[x.id] || 0) + x.chars / EST * scale;
    // carve: re-reads of what was carried, and the new pieces; capped at the call's input side
    const carve = {};
    for (const [id, n] of Object.entries(carried)) carve[id] = {tokens: n, usd: n * readRate};
    for (const [id, n] of Object.entries(fresh)) { const c = carve[id] || (carve[id] = {tokens: 0, usd: 0}); c.tokens += n; c.usd += n * newRate; }
    // the part of the output that wrote worker briefs
    const bo = Math.min(out, briefOut); briefOut = 0;
    if (bo > 0) { const c = carve["hooks.briefs"] || (carve["hooks.briefs"] = {tokens: 0, usd: 0}); c.tokens += bo; c.usd += bo * p.output / 1e6; }
    let cTok = 0, cUsd = 0; for (const c of Object.values(carve)) { cTok += c.tokens; cUsd += c.usd; }
    const k = cTok > total || cUsd > usd ? Math.min(total / (cTok || 1), usd / (cUsd || 1)) : 1;
    for (const [id, c] of Object.entries(carve)) book(day, id, c.tokens * k, c.usd * k);
    book(day, owner || wake, total - cTok * k, usd - cUsd * k);
    if (fable) r.fable[day] = (r.fable[day] || 0) + usd - cUsd * k; // the part of a Fable reviewer's cost booked to the reviewers
    for (const [id, n] of Object.entries(fresh)) carried[id] = (carried[id] || 0) + n;
    pending = []; prevCtx = ctx; prevOut = out; batchAsks = false;
  };

  return {onUser, onAttachment, onAssistant, result: () => r};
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
// files: [{file, helper, size, mtimeMs}]; cache: {file: {size, mtimeMs, r}} (kept and returned); now: ms
// helperSessions: ids of the sessions the bridge itself started (its chat helper, sessions.json): their files are
// overhead, not his main session.
export async function buildReport({dir, from = "none", files = null, cache = {}, now = Date.now(), days = WINDOW_DAYS, helperSessions = new Set()} = {}) {
  const since = startOfDay(now) - (days - 1) * 86400000;
  const list = files || (dir ? transcriptFiles(dir, since - 86400000) : []);
  const ownerOf = f => f.helper ? helperOwner(readMeta(f.file)) : helperSessions.has(path.basename(f.file, ".jsonl")) ? {owner: "workers.chat", role: "workers"} : {};
  const next = {}, read = [];
  for (const f of list) {
    const own = ownerOf(f), ownerKey = own.owner || "";
    const c = cache[f.file];
    let r = c && c.size === f.size && c.mtimeMs === f.mtimeMs && c.owner === ownerKey && c.r && Array.isArray(c.r.ids) ? c.r : null;
    if (!r) r = await readAccount(f, own);
    next[f.file] = {size: f.size, mtimeMs: f.mtimeMs, owner: ownerKey, r};
    read.push({f, own, r});
  }
  // a call counted once: files by start, the first that holds a message id keeps it; a later file repeating ids is read again without them
  read.sort((a, b) => (a.r.start || Infinity) - (b.r.start || Infinity) || a.f.file.localeCompare(b.f.file));
  const ids = new Set(), accts = [];
  for (const x of read) {
    let r = x.r;
    if (r.ids.some(id => ids.has(id))) r = await readAccount(x.f, {...x.own, skip: ids});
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

export function summarize(accts, {now, since, days, from, dir}) {
  const dayKeys = []; for (let i = days - 1; i >= 0; i--) dayKeys.push(localDay(startOfDay(now) - i * 86400000 + 3600000));
  const inWin = new Set(dayKeys);
  const byItem = {}, perDay = Object.fromEntries(dayKeys.map(d => [d, {tokens: 0, usd: 0, overhead: {tokens: 0, usd: 0}, baseline: {tokens: 0, usd: 0}}]));
  const wakes = {}; let fable = 0, calls = 0;
  for (const a of accts) {
    calls += a.calls;
    for (const [day, items] of Object.entries(a.days)) {
      if (!inWin.has(day)) continue;
      for (const [id, x] of Object.entries(items)) {
        const it = byItem[id] || (byItem[id] = {tokens: 0, usd: 0, days: {}});
        it.tokens += x.tokens; it.usd += x.usd;
        const pd = it.days[day] || (it.days[day] = {tokens: 0, usd: 0}); pd.tokens += x.tokens; pd.usd += x.usd;
        const P = perDay[day], side = itemOf(id).overhead ? P.overhead : P.baseline;
        P.tokens += x.tokens; P.usd += x.usd; side.tokens += x.tokens; side.usd += x.usd;
      }
    }
    for (const [day, w] of Object.entries(a.wakes)) if (inWin.has(day)) for (const [id, n] of Object.entries(w)) wakes[id] = (wakes[id] || 0) + n;
    for (const [day, u] of Object.entries(a.fable)) if (inWin.has(day)) fable += u;
  }
  const used = dayKeys.filter(d => perDay[d].tokens > 0).length;
  const total = {tokens: 0, usd: 0}, overhead = {tokens: 0, usd: 0}, baseline = {tokens: 0, usd: 0};
  for (const d of dayKeys) { const P = perDay[d]; total.tokens += P.tokens; total.usd += P.usd; overhead.tokens += P.overhead.tokens; overhead.usd += P.overhead.usd; baseline.tokens += P.baseline.tokens; baseline.usd += P.baseline.usd; }
  const avg = x => ({tokens: used ? Math.round(x.tokens / used) : 0, usd: used ? round2(x.usd / used) : 0});
  const wk = x => ({tokens: Math.round(x.tokens), usd: round2(x.usd)});
  const today = perDay[dayKeys[dayKeys.length - 1]];
  const parts = PARTS.map(p => {
    const items = Object.entries(byItem).filter(([id]) => itemOf(id).part === p.id).map(([id, x]) => {
      const it = itemOf(id), n = wakes[id] || 0;
      return {id, label: it.label, overhead: !!it.overhead, ...(it.switch ? {switch: it.switch} : {}), week: wk(x), perDay: avg(x), share: share(x.tokens, total.tokens), costShare: share(x.usd, total.usd),
        ...(ITEMS[id] && ITEMS[id].wakes ? {wakes: n, perWake: n ? {tokens: Math.round(x.tokens / n), usd: Math.round(x.usd / n * 1000) / 1000} : null} : {})};
    }).filter(i => i.week.tokens > 0).sort((a, b) => b.week.usd - a.week.usd || b.week.tokens - a.week.tokens);
    const sum = items.reduce((s, i) => ({tokens: s.tokens + i.week.tokens, usd: s.usd + i.week.usd}), {tokens: 0, usd: 0});
    const ov = items.filter(i => i.overhead).reduce((s, i) => ({tokens: s.tokens + i.week.tokens, usd: s.usd + i.week.usd}), {tokens: 0, usd: 0});
    return {id: p.id, label: p.label, help: p.help, week: wk(sum), perDay: avg(sum), share: share(sum.tokens, total.tokens), costShare: share(sum.usd, total.usd), overhead: wk(ov), items,
      ...(p.id === "reviewers" ? {fable: {week: {usd: round2(fable)}}} : {})};
  });
  return {
    available: !!dir, from, days: dayKeys.length, daysUsed: used, calls,
    total: {week: wk(total), perDay: avg(total), today: wk(today)},
    overhead: {week: wk(overhead), perDay: avg(overhead), today: wk(today.overhead), share: share(overhead.tokens, total.tokens), costShare: share(overhead.usd, total.usd)},
    baseline: {week: wk(baseline), perDay: avg(baseline), today: wk(today.baseline), share: share(baseline.tokens, total.tokens), costShare: share(baseline.usd, total.usd)},
    byDay: dayKeys.map(d => ({day: d, tokens: Math.round(perDay[d].tokens), usd: round2(perDay[d].usd), overhead: {tokens: Math.round(perDay[d].overhead.tokens), usd: round2(perDay[d].overhead.usd)}})),
    parts, method: METHOD, prices: "list prices per million tokens, bridge/token-prices.json",
  };
}
