#!/usr/bin/env node
// tools/token-overhead.mjs — what Roundhouse adds to a Claude Code session's tokens, compared with plain Claude Code
// (to-do #525). docs/token-overhead.md has the results, the method and the caveats.
//   node tools/token-overhead.mjs                       fixed + per-event overhead, measured from this checkout
//   node tools/token-overhead.mjs --json                the same as JSON
//   node tools/token-overhead.mjs --api                 exact counts from the token-counting API (needs ANTHROPIC_API_KEY;
//                                                       the key is read from the environment and never printed)
//   node tools/token-overhead.mjs --transcripts <dir>   also read Claude Code transcripts (<dir>/*.jsonl and
//                                                       <dir>/*/subagents/*.jsonl, or a projects folder holding such dirs)
//                                                       and print ONLY aggregates: usage fields and sizes, never any text
// Measured, not retyped: the SessionStart text comes from running tools/bridge-hook.mjs against a stand-in bridge on a
// random local port (never a real bridge: every BRIDGE_* knob of the caller is dropped), the watcher line from
// tools/ear-core.mjs, the report shape from tools/report-result.mjs, the skill from claude/skills/coordinator/SKILL.md.
// Without --api a token is estimated as CHARS_PER_TOKEN characters (calibrated on real transcripts: see the doc).
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import {spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {onText} from "../bridge/whole-text.mjs";
import {formatRows} from "./ear-core.mjs";
import {reportTemplate} from "./report-result.mjs";
import {HEADER as RECALL_HEADER, MAX_CHARS as RECALL_MAX_CHARS} from "./recall.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HOOK = path.join(ROOT, "tools/bridge-hook.mjs");
// TOKEN_SKILL=<file> measures another copy (an installed one). The output names the file measured, its size and when it
// last changed: a copy read before an install finished is the cause of a wrong number (2026-12-15: 30,506 characters
// reported for an install that a minute later held 22,662). The installed coordinator skill is copied from this file.
const SKILL = process.env.TOKEN_SKILL || path.join(ROOT, "claude/skills/coordinator/SKILL.md");
export const skillSource = () => { const st = fs.statSync(SKILL); return {path: path.relative(ROOT, SKILL).startsWith("..") ? SKILL : path.relative(ROOT, SKILL), bytes: st.size, modified: st.mtime.toISOString()}; };
const CONFIG = path.join(ROOT, "claude/templates/coordinator.generic.md");

// Characters per token for this kind of text (English prose with code spans) on current Claude models, measured from
// transcripts: the context growth across a coordinator skill load is 2.7-2.8 characters a token, tool output 2.3. The
// old rule of thumb, 4, undercounts current models by about a third. --api replaces the estimate with exact counts.
export const CHARS_PER_TOKEN = 2.7;
export const estTokens = s => Math.round(String(s).length / CHARS_PER_TOKEN);

// ---- the hook, run as Claude Code runs it, against a stand-in bridge
const SESSION = "00000000-0000-4000-8000-000000000000";
function fakeBridge(st) {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      let body = ""; onText(req, s => { body += s; });
      req.on("end", () => {
        const p = req.url.split("?")[0], send = j => { res.writeHead(200, {"content-type": "application/json"}); res.end(JSON.stringify(j)); };
        if (p === "/v1/ai-session" && req.method === "POST") return send({ok: true});
        if (p === "/v1/ai-session") return send({session: SESSION, earParked: st.ear, earAt: st.ear ? Date.now() : 0, owed: 0});
        if (p === "/v1/ai-session/heartbeat") return send({ok: true, aiState: "busy", pending: st.rows.length});
        if (p === "/v1/terminal") return send({msgs: st.rows, last: st.rows.length ? st.rows[st.rows.length - 1].id : 0});
        if (p === "/v1/grants") return send({granted: false});
        send({});
      });
    });
    srv.listen(0, "127.0.0.1", () => resolve(srv));
  });
}
// The hook names the watcher beside itself (term-watch.sh, "~/"-shortened under the home dir), so the text changes with the
// checkout path (to-do #979). Count it at a fixed stand-in location so the budget means the same everywhere.
const STAND_IN = "/opt/roundhouse/tools";
const stablePaths = t => t.split(path.join(ROOT, "tools")).join(STAND_IN).split(path.join(ROOT, "tools").replace(os.homedir() + "/", "~/")).join(STAND_IN);
// one hook run: {profile: "home"|"generic", ev, st} -> the text Claude Code would add to the context ("" for none)
async function hookText({profile, ev, st = {ear: true, rows: []}, cli = "/opt/roundhouse/tools/bridge.mjs"}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rh-tokens-")), root = path.join(tmp, "root"), state = path.join(tmp, "state");
  fs.mkdirSync(path.join(root, "proj"), {recursive: true}); fs.mkdirSync(state);
  fs.writeFileSync(path.join(state, "term-seen-ai"), "0\n");
  if (profile === "generic") fs.writeFileSync(path.join(state, "hook.json"), JSON.stringify({profile: "generic", roots: [root]}));
  const srv = await fakeBridge(st);
  try {
    const env = {...process.env};
    for (const k of Object.keys(env)) if (/^(BRIDGE_|NR_|TERM_SEEN)/.test(k)) delete env[k];
    Object.assign(env, {BRIDGE_URL: "http://127.0.0.1:" + srv.address().port, NR_HOOK_STATE: state, NR_HOOK_CLI: cli, NR_HOOK_NOW: "2026-01-01T03:00:00", ...(profile === "home" ? {NR_HOOK_ROOT: root} : {})});
    const out = await new Promise((resolve, reject) => {
      const ch = spawn(process.execPath, [HOOK], {env, stdio: ["pipe", "pipe", "ignore"]});
      let o = ""; onText(ch.stdout, s => { o += s; }); ch.on("error", reject); ch.on("close", () => resolve(o));
      ch.stdin.end(JSON.stringify({session_id: SESSION, cwd: path.join(root, "proj"), ...ev}));
    });
    if (!out.trim()) return "";
    const j = JSON.parse(out), h = j.hookSpecificOutput || {};
    return stablePaths(h.additionalContext || h.permissionDecisionReason || j.reason || j.systemMessage || "");
  } finally { srv.close(); fs.rmSync(tmp, {recursive: true, force: true}); }
}

// ---- fixed: what a session carries for its whole life once Roundhouse is installed
export async function fixedItems() {
  const skill = fs.readFileSync(SKILL, "utf8");
  const desc = (/^description:\s*(.*)$/m.exec(skill) || [])[1] || "";
  const body = skill.replace(/^---\n[\s\S]*?\n---\n/, "");
  return [
    {id: "brief-home", what: "SessionStart brief, home profile (docs/one-ai-brief.md + the role line)", when: "main session, once; re-injected after each compaction", text: await hookText({profile: "home", ev: {hook_event_name: "SessionStart", source: "startup"}})},
    {id: "brief-generic", what: "SessionStart brief, generic profile (docs/ai-brief-generic.md + the role line)", when: "main session, once; re-injected after each compaction", text: await hookText({profile: "generic", ev: {hook_event_name: "SessionStart", source: "startup"}})},
    {id: "skill-listing", what: "coordinator entry in the skill list (name + description)", when: "every session and worker where the skill is installed", text: "- coordinator: " + desc},
    {id: "skill-body", what: `coordinator skill body, when loaded (${skillSource().path}, front matter left out)`, when: "main session, once per load (start, after compaction)", text: body},
    {id: "skill-config", what: "coordinator config (~/.claude/coordinator.md, generic template size)", when: "main session, read when the skill loads", text: fs.readFileSync(CONFIG, "utf8")},
  ];
}
// The per-session sums the budget test guards: the main session with the home or the generic brief, skill loaded.
export const sessionSum = (items, brief) => items.filter(i => i.id === brief || i.id.startsWith("skill-")).reduce((s, i) => s + i.chars, 0);

// ---- per event
const ROW = 123, WT = "/abs/wt/feature";
const briefBlock = () => { const m = /Use this shape:\n\n```\n([\s\S]*?)\n```/.exec(fs.readFileSync(SKILL, "utf8")); return m ? m[1] : ""; };
export async function eventItems() {
  const msg = formatRows([{id: ROW, app: "chat", text: ""}]).join("\n") + "\nLAST " + ROW; // the user's words left out: plain Claude Code reads them too
  const steps = "Goal: x\nWorktree: " + WT + " Branch: feature\nSteps:\n1. do a\n2. do b\n";
  return [
    {id: "hook-steady", what: "hook context per prompt, tool call or stop (watcher running)", when: "every UserPromptSubmit, PreToolUse, PostToolUse, Stop", text:
      (await hookText({profile: "generic", ev: {hook_event_name: "UserPromptSubmit", prompt: "x"}})) +
      (await hookText({profile: "generic", ev: {hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: {command: "ls", description: "List the files"}}})) +
      (await hookText({profile: "generic", ev: {hook_event_name: "PostToolUse", tool_name: "Bash", tool_input: {command: "ls"}, tool_response: {}}})) +
      (await hookText({profile: "generic", ev: {hook_event_name: "Stop", stop_hook_active: false, background_tasks: [{command: "zsh term-watch.sh --stream", status: "running"}]}}))},
    {id: "watch-line", what: "watcher line per chat message (header, DICTATED line, LAST; the message text not counted)", when: "each chat message", text: msg},
    {id: "done-call", what: "--done reply: the command around the reply text + its receipt", when: "each answered message", text: `node /Users/someone/roundhouse/tools/bridge.mjs --done ${ROW} ""` + "Reply to the chat message" + `#${ROW} done, note #4567 delivered to chat`},
    {id: "say-call", what: "--say note: the command around the text + its receipt", when: "each unprompted note", text: `node /Users/someone/roundhouse/tools/bridge.mjs --say "" --app chat` + "Send a note to the chat" + "note #4567 delivered to the bridge"},
    {id: "tick-call", what: "--agent-step tick by a worker: command + receipt", when: "each worker step", text: `node /Users/someone/roundhouse/tools/bridge.mjs --agent-step --self 2` + "Tick step 2" + "agent a0123456789abcdef: running, 2 of 4 steps done"},
    {id: "worker-brief", what: "worker brief boilerplate (the coordinator skill's brief shape, the job's own words not counted)", when: "each worker, once", text: briefBlock()},
    {id: "worker-report", what: "worker report JSON shape (tools/report-result.mjs)", when: "each worker, once (written by it, read by the coordinator)", text: reportTemplate()},
    {id: "recall-block", what: "Past decisions block at its cap (tools/recall.mjs: header + whole lines, at most RECALL_CAP_TOKENS)", when: "each worker the coordinator starts, once, when the owner said something on its topic", text: RECALL_HEADER + "\n" + "x".repeat(RECALL_MAX_CHARS - RECALL_HEADER.length - 1)},
    {id: "handover", what: "hook hand-over when the watcher was down (wrapper around one message)", when: "rare: a message waited 60 s with no watcher", text: await hookText({profile: "generic", ev: {hook_event_name: "PostToolUse", tool_name: "Read", tool_input: {}, tool_response: {}}, st: {ear: false, rows: [{id: ROW, app: "chat", text: ""}]}})},
    {id: "stop-block", what: "Stop refused because no watcher is alive", when: "rare: the watcher died", text: await hookText({profile: "generic", ev: {hook_event_name: "Stop", stop_hook_active: false}, st: {ear: false, rows: []}})},
    {id: "tick-note", what: "refusal of a worker brief with steps but no tick line (names the line to add)", when: "rare: a brief without its tick command", text: await hookText({profile: "generic", ev: {hook_event_name: "PreToolUse", tool_name: "Agent", tool_input: {description: "Build the feature now", prompt: steps}}})},
  ];
}

// ---- exact counts (optional)
async function apiCount(text, key) {
  const call = async content => {
    const r = await fetch("https://api.anthropic.com/v1/messages/count_tokens", {method: "POST", headers: {"content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01"},
      body: JSON.stringify({model: process.env.TOKEN_MODEL || "claude-opus-5-6", messages: [{role: "user", content}]})});
    if (!r.ok) throw new Error("count_tokens HTTP " + r.status);
    return (await r.json()).input_tokens;
  };
  return (await call(text || ".")) - (await call("."));
}

// ---- transcripts: aggregates only. Nothing read from a message's text leaves this function except lengths and counts.
const RH_CONTEXT = /YOU ARE THE ONE AI|ANOTHER AI SESSION IS LIVE|THE BRIDGE IS NOT ANSWERING|The bridge refused to register|bridge hook hands you these messages|The ear is off|[Tt]his brief has steps .* but no tick command/;
const HEADER = /^(TERMINAL MSG|GRANT|ANSWER|AGENT ACTION|TODO READY|TODO IDLE|QUEUE READY|STALLED|QUESTION EXPIRED|PEER MSG|REACTION|BRIDGE ROW) /;
const lenOf = c => typeof c === "string" ? c.length : Array.isArray(c) ? c.reduce((s, x) => s + (typeof x === "string" ? x.length : x && x.type === "text" ? String(x.text).length : x && x.type === "tool_result" ? lenOf(x.content) : 0), 0) : 0;
function listFiles(dir) {
  const main = [], sub = [], walk = d => { for (const e of fs.readdirSync(d, {withFileTypes: true})) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) { if (e.name !== "memory" && e.name !== "tool-results") walk(p); }
    else if (e.name.endsWith(".jsonl")) (/\/subagents\//.test(p) ? sub : main).push(p);
  } };
  walk(dir); return {main, sub};
}
const CLI_RE = /tools\/[\w-]*bridge\.mjs\b/; // the CLI under its current or its old name
const HEADER_M = new RegExp("(?:^|<event>)" + HEADER.source.slice(1), "m"); // a Monitor notification wraps the lines in <event>
const outsideQuotes = cmd => String(cmd).replace(/"(?:[^"\\]|\\.)*"|'[^']*'|<<'?(\w+)'?\n[\s\S]*?\n\1/g, '""').length; // a reply's own words are not overhead
// the watcher's lines in a text the session read: {words, ids} (words: the user's own text inside TERMINAL MSG rows)
function watchParts(text) {
  let words = 0, inRow = false; const ids = [];
  for (const l of String(text).split("\n")) {
    const m = /^(?:<event>)?TERMINAL MSG #(\d+)/.exec(l);
    if (m) { ids.push(m[1]); const i = l.indexOf("]: "); words += i >= 0 ? l.length - i - 3 : 0; inRow = true; }
    else if (inRow && l.startsWith("  ")) words += l.length - 2;
    else inRow = false;
  }
  return {words, ids};
}
async function scan(file, {listingChars = 0, briefChars = 0} = {}) {
  const t = {calls: 0, input: 0, cacheWrite: 0, cacheRead: 0, output: 0, watchEvents: 0, watchWrapChars: 0, rhStartChars: 0, rhEventChars: 0, rhEventCount: 0, skillLoads: 0, skillChars: 0, cliCalls: 0, cliChars: 0, firstUserChars: 0, compactions: 0, ctxSum: 0, rhReadChars: 0};
  let resident = 0; // Roundhouse text in the context right now: every later call re-reads it; a compaction drops it
  const seen = new Set(), tools = new Map(), msgIds = new Set();
  let usage = null, first = true;
  const flush = () => { if (!usage) return; const u = usage; usage = null; t.calls++; t.input += u.input_tokens || 0; t.cacheWrite += u.cache_creation_input_tokens || 0; t.cacheRead += u.cache_read_input_tokens || 0; t.output += u.output_tokens || 0; t.ctxSum += (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0); t.rhReadChars += resident; };
  const watched = text => { const {words, ids} = watchParts(text); if (!ids.length && !HEADER_M.test(text)) return false; t.watchEvents++; const w = String(text).length - words; t.watchWrapChars += w; resident += w; for (const i of ids) msgIds.add(i); return true; };
  const rl = readline.createInterface({input: fs.createReadStream(file), crlfDelay: Infinity});
  for await (const line of rl) {
    let j; try { j = JSON.parse(line); } catch { continue; }
    const m = j.message;
    if (j.type === "assistant" && m && m.usage) {
      const id = m.id || j.requestId || j.uuid;
      if (!seen.has(id)) { flush(); seen.add(id); }
      usage = m.usage; // a response split over several records repeats its usage; the last one is the final count
      for (const c of Array.isArray(m.content) ? m.content : []) if (c.type === "tool_use") {
        const cmd = String((c.input && c.input.command) || "");
        const kind = c.name === "Bash" && CLI_RE.test(cmd) ? "cli" : (c.name === "Bash" && /term-watch\.sh/.test(cmd)) || /^(TaskOutput|BashOutput)$/.test(c.name) ? "watch" : "";
        if (kind) tools.set(c.id, kind);
        if (kind === "cli") { t.cliCalls++; const n = outsideQuotes(cmd); t.cliChars += n; resident += n; }
      }
      continue;
    }
    if (j.type === "user" && m) {
      if (first && !j.isMeta) { t.firstUserChars = lenOf(m.content); first = false; if (j.isSidechain) resident += Math.min(briefChars, t.firstUserChars); }
      if (typeof m.content === "string") { if (/<task-notification>/.test(m.content)) watched(m.content); continue; }
      if (Array.isArray(m.content)) for (const c of m.content) {
        if (c.type !== "tool_result") continue;
        const kind = tools.get(c.tool_use_id);
        if (kind === "cli") { const n = lenOf(c.content); t.cliChars += n; resident += n; }
        else if (kind === "watch") watched(typeof c.content === "string" ? c.content : (c.content || []).map(x => x && x.type === "text" ? x.text : "").join("\n"));
      }
      continue;
    }
    if (j.type === "system" && j.subtype === "compact_boundary") { t.compactions++; resident = 0; continue; }
    const a = j.attachment; if (!a) continue;
    if (a.type === "hook_additional_context" || a.type === "hook_blocking_error" || a.type === "hook_system_message") {
      const s = typeof a.content === "string" ? a.content : Array.isArray(a.content) ? a.content.join("\n") : String(a.blockingError && (a.blockingError.blockingError || a.blockingError) || "");
      if (!RH_CONTEXT.test(s)) continue;
      resident += s.length;
      if (a.hookEvent === "SessionStart") t.rhStartChars += s.length; else { t.rhEventChars += s.length; t.rhEventCount++; for (const i of watchParts(s).ids) msgIds.add(i); }
    } else if (a.type === "invoked_skills") {
      for (const s of a.skills || []) if (s && s.name === "coordinator") { t.skillLoads++; t.skillChars += String(s.content || "").length; resident += String(s.content || "").length; }
    } else if (a.type === "skill_listing" && Array.isArray(a.names) && a.names.includes("coordinator")) resident += listingChars;
    else if (a.type === "queued_command" && typeof a.prompt === "string" && /<task-notification>/.test(a.prompt)) watched(a.prompt);
  }
  flush();
  t.msgs = msgIds.size;
  return t;
}
const add = (a, b) => { for (const k of Object.keys(b)) a[k] = (a[k] || 0) + b[k]; return a; };
export async function transcripts(dir, opts = {}) {
  const {main, sub} = listFiles(dir), M = {}, S = {};
  let mainFiles = 0, workerFiles = 0;
  for (const f of main) { const t = await scan(f, {listingChars: opts.listingChars}); if (t.calls) { add(M, t); mainFiles++; } }
  for (const f of sub) { const t = await scan(f, opts); if (t.calls) { add(S, t); workerFiles++; } }
  return {mainFiles, workerFiles, main: M, workers: S};
}

// ---- output
const fmt = n => Math.round(n).toLocaleString("en-US");
function table(rows, cols) {
  const w = cols.map(c => Math.max(c.length, ...rows.map(r => String(r[c]).length)));
  return [cols.map((c, i) => c.padEnd(w[i])).join("  "), w.map(x => "-".repeat(x)).join("  "), ...rows.map(r => cols.map((c, i) => (typeof r[c] === "number" || /^[\d,]+$/.test(String(r[c])) ? String(r[c]).padStart(w[i]) : String(r[c]).padEnd(w[i]))).join("  "))].join("\n");
}
async function main(argv) {
  const json = argv.includes("--json"), api = argv.includes("--api"), ti = argv.indexOf("--transcripts");
  const key = api ? process.env.ANTHROPIC_API_KEY : "";
  if (api && !key) { console.error("--api needs ANTHROPIC_API_KEY in the environment"); process.exit(2); }
  const count = async items => { for (const i of items) { i.chars = i.text.length; i.tokens = key ? await apiCount(i.text, key) : estTokens(i.text); } return items; };
  const fixed = await count(await fixedItems()), events = await count(await eventItems());
  const sums = {home: sessionSum(fixed, "brief-home"), generic: sessionSum(fixed, "brief-generic")};
  const out = {method: key ? "token-counting API" : `estimate: characters / ${CHARS_PER_TOKEN}`, skill: skillSource(), fixed: fixed.map(({text, ...r}) => r), events: events.map(({text, ...r}) => r),
    session: {homeChars: sums.home, homeTokens: key ? fixed.filter(i => i.id === "brief-home" || i.id.startsWith("skill-")).reduce((s, i) => s + i.tokens, 0) : estTokens("x".repeat(sums.home)), genericChars: sums.generic, genericTokens: key ? fixed.filter(i => i.id === "brief-generic" || i.id.startsWith("skill-")).reduce((s, i) => s + i.tokens, 0) : estTokens("x".repeat(sums.generic))}};
  if (ti >= 0) {
    const dir = argv[ti + 1];
    if (!dir || !fs.existsSync(dir)) { console.error("--transcripts needs a folder"); process.exit(2); }
    const ch = id => (fixed.concat(events).find(i => i.id === id) || {}).chars || 0;
    const r = await transcripts(dir, {listingChars: ch("skill-listing"), briefChars: ch("worker-brief")}), M = r.main, S = r.workers;
    const tot = x => (x.input || 0) + (x.cacheWrite || 0) + (x.cacheRead || 0) + (x.output || 0), tk = c => Math.round((c || 0) / CHARS_PER_TOKEN);
    const per = (x, n) => n ? Math.round(x / n) : null, share = x => x.ctxSum ? +((x.rhReadChars || 0) / CHARS_PER_TOKEN / x.ctxSum).toFixed(3) : null;
    out.transcripts = {
      main: {sessions: r.mainFiles, apiCalls: M.calls || 0, input: M.input || 0, cacheWrite: M.cacheWrite || 0, cacheRead: M.cacheRead || 0, output: M.output || 0, total: tot(M),
        meanContext: per(M.ctxSum || 0, M.calls), compactions: M.compactions || 0, chatMessages: M.msgs || 0,
        tokensPerChatMessage: per(tot(M), M.msgs), outputPerChatMessage: per(M.output || 0, M.msgs), callsPerChatMessage: M.msgs ? +(M.calls / M.msgs).toFixed(1) : null,
        briefTokensInjected: tk(M.rhStartChars), skillLoads: M.skillLoads || 0, skillTokensLoaded: tk(M.skillChars),
        watchEvents: M.watchEvents || 0, watchWrapperTokens: tk(M.watchWrapChars), hookEventTexts: M.rhEventCount || 0, hookEventTokens: tk(M.rhEventChars),
        cliCalls: M.cliCalls || 0, cliTokens: tk(M.cliChars),
        roundhouseTokensReRead: tk(M.rhReadChars), roundhouseShareOfContext: share(M), roundhouseReReadPerChatMessage: per(tk(M.rhReadChars), M.msgs)},
      workers: {jobs: r.workerFiles, apiCalls: S.calls || 0, total: tot(S), tokensPerJob: per(tot(S), r.workerFiles), outputPerJob: per(S.output || 0, r.workerFiles), callsPerJob: per(S.calls || 0, r.workerFiles),
        firstMessageTokensPerJob: per(tk(S.firstUserChars), r.workerFiles), cliCalls: S.cliCalls || 0, cliTokens: tk(S.cliChars),
        roundhouseTokensReRead: tk(S.rhReadChars), roundhouseShareOfContext: share(S), roundhouseReReadPerJob: per(tk(S.rhReadChars), r.workerFiles)},
    };
  }
  if (json) { console.log(JSON.stringify(out, null, 2)); return; }
  console.log(`Roundhouse token overhead (${out.method})\nSkill measured: ${out.skill.path} (${fmt(out.skill.bytes)} bytes on disk, changed ${out.skill.modified})\n\nFixed, per session:`);
  console.log(table(out.fixed.map(i => ({item: i.id, chars: fmt(i.chars), tokens: fmt(i.tokens), when: i.when})), ["item", "chars", "tokens", "when"]));
  console.log(`\nMain session total (brief + skill entry + skill + config): home ${fmt(out.session.homeTokens)} tokens, generic ${fmt(out.session.genericTokens)} tokens`);
  console.log("\nPer event:");
  console.log(table(out.events.map(i => ({item: i.id, chars: fmt(i.chars), tokens: fmt(i.tokens), when: i.when})), ["item", "chars", "tokens", "when"]));
  if (out.transcripts) {
    console.log("\nTranscripts (aggregates only):");
    const flat = (o, p = "") => Object.entries(o).flatMap(([k, v]) => v && typeof v === "object" ? flat(v, p + k + ".") : [{field: p + k, value: typeof v === "number" ? (Number.isInteger(v) ? fmt(v) : String(v)) : String(v)}]);
    console.log(table(flat(out.transcripts), ["field", "value"]));
  }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main(process.argv.slice(2));
