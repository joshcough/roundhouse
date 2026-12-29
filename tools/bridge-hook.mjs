#!/usr/bin/env node
// Claude Code hook for the one AI (#644). ONE script, dispatched on the input's hook_event_name:
//   SessionStart       registers this session with the bridge as the AI (or learns another one is live)
//                      and injects docs/one-ai-brief.md (under 10,000 characters, or Claude Code files it away)
//   PreToolUse         guards: the daytime full/quick test run, an unasked --release install, AskUserQuestion in the
//                      AI session, the self-approval text guard, and a slow command in the registered AI's foreground
//                      (tools/slow-command.mjs: refused with "rerun it with run_in_background: true"; workers are
//                      never refused, any profile, guards.slowForeground); an Agent brief with steps but no tick command
//                      is refused with the exact line to add (briefTick, to-dos #313, msgs #761-#762), and with hook.json `uiBrief` so is
//                      a UI brief with no style-guide or reviewer line (tools/ui-brief.mjs, to-do #839); then the one-time
//                      grant check. The hook never allows a call except on the user's own one-time grant, and never
//                      rewrites a tool's input (tests/hook-no-allow.test.mjs)
//   PermissionRequest  posts a card to the bridge and waits for the approver's Allow/Deny (fails to the Mac prompt), for
//                      the registered AI's calls and its workers' (subagents: the same session_id). A worker's call left
//                      to the terminal prompt (not the AI's, no decision path, or its card timed out) flags its row
//                      instead, with the reason (promptFlag, read-only)
//   --wait (a second, long PreToolUse entry, matcher AskUserQuestion, timeout 1860 s; work-ready plan A2): in card mode
//                      the question becomes a card in the app; the tapped answer comes back as the deny reason (path F),
//                      30 minutes at most. Only for the registered AI and only while ear.off is absent. Without --wait the
//                      hook never waits on a question.
//   PermissionDenied   posts a "blocked" card and exits at once (the grant wakes the AI through the watcher); with
//                      --retry-cards a worker's refusal waits on its card and, on the person's Retry, lets the worker retry
//                      (refusal cards, below); a refusal that stands flags the worker's row (refusedFlag). A call the
//                      user already allowed that is refused again gets no second card: a note instead (to-do #704)
//   SubagentStart      decision recall (story #493, tools/recall.mjs): a spawn the guards let through leaves a marker
//                      (a main-session spawn: the owner's past decisions on the brief's topic); the new agent's start
//                      claims it and adds a non-empty block as additionalContext. PostToolUseFailure drops a failed spawn's
//   SubagentStop, SessionEnd   tell the bridge that asker stopped: a stopped subagent's open `permission` cards close
//                      as "gone" (a `blocked` card stays for the user's Allow); SessionEnd closes the session's, none on /clear
//   PostToolUse, UserPromptSubmit   hand-over check; Stop: the stop guard, the reply guard (replyGuard, story #356), then the work guard (workGuard, #1421). (The old status-line refresh is gone: the
//                      Agents panel shows running work.)
//   Agents panel rows (#1610, agentRows): subagent events (Agent/Task spawn and launch, SubagentStart/Stop, a
//                      subagent's tool calls, SendMessage, SubagentHandback, background work (any session's Bash,
//                      Monitor or Workflow run, and the Stop / SubagentStop background_tasks list: the Work panel), SessionEnd,
//                      PostToolUseFailure) are forwarded to POST /v1/agents/auto. Silent: prints nothing, so it cannot
//                      allow, block or add context. Costs an ordinary main-session tool call nothing (no request; only the
//                      capture switch's one stat); one request at most otherwise, run alongside the existing handler (500 ms cap, 1 s on
//                      the subagent/session events), skipped when the heartbeat just failed. A subagent's steps are sent
//                      at most once per 20 s per agent (Bash and Agent always). Off: STATE/auto-agents.off.
//   Capture (step 0a): with STATE/hook-capture present (under 30 minutes old), every input is copied to
//                      STATE/hook-capture.d/ (strings cut to 200 characters, 300 files at most), before the scope check.
// Everything is scoped to sessions under the profile's roots (hook.json `roots`; ~/work without one) and skipped for the bridge's own
// `claude -p` children (NR_BRIDGE_CHILD).
//
// The profile (work-ready plan B3a): STATE/hook.json, read once per run. No file = profile `home` = the behaviour above,
// byte for byte. {"profile": "generic", "roots": ["~/work"]} is a second Mac: no home rules (no daytime test guard, no
// --release guard, AskUserQuestion left to the terminal, the generic brief, the Stop guard only reminds about owed rows
// but still refuses a stop while the ear is off, unless stopGuard is set to remind or off: to-do #277), and messages
// name the device ("Roundhouse"), never a person or a home device. Fields: profile, roots, cli, brief (home | generic | a
// path | none), owner, device, askUserQuestion (deny | card | terminal; card needs the --wait entry, else it is terminal),
// stopGuard (block | remind | off), guards {daytimeTests, releaseInstall, slowForeground, replyToChat}, apps (folder -> app, "*" for the
// rest; a key written "/regex/" is matched against the folder's name), watch (the command that starts the watcher; default:
// the term-watch.sh beside this hook), uiBrief (a UI brief must name the style guide and a reviewer: tools/ui-brief.mjs), maxRunning (agents running at once on this machine, workers and helpers: 8 by default, 0 = no cap; tools/token-gate.mjs). Where a Mac's checkouts are, what its folders are called and which CLI answers are
// that Mac's own: they live in its hook.json, never here.
// The env knobs below still win. A hook.json that cannot be read as a profile makes the hook do nothing at all.
// STATE/ear.off (any profile): the person is at the terminal, so the Stop guard is silent and SessionStart does not ask
// for a watcher. It NEVER blocks Claude Code by crashing: any error exits 0 with no output, which on
// PermissionRequest means the normal prompt and on the guards means "allowed".
//
// Test/ops knobs (all optional): BRIDGE_URL, BRIDGE_TOKEN, NR_HOOK_ROOT, NR_HOOK_STATE (terminal.json
// and other state), NR_HOOK_CLI (the CLI named in the brief), NR_HOOK_BRIEF, NR_HOOK_NOW (a clock for the
// daytime guard), NR_GRANT_MODE (allow|ask), NR_ASK_DEADLINE_MS, NR_ASK_WAIT, NR_ASK_RETRY_MS, NR_QUESTION_DEADLINE_MS,
// NR_HOOK_TRACE (a file: one JSON line per bridge request {req, ms, end} and per sleep {sleep}, so a test checks what the
// hook did, e.g. no retry and no wait on a dead bridge, instead of timing a node start on a loaded runner),
// NR_HOOK_NET_MS (tests only: no request is given up before this many ms. The caps of 500 to 1000 ms keep a session
// from waiting on a stuck bridge; on a loaded Mac they also drop a post to a healthy one, which a test must not see).
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULT_APP } from "./apps.mjs";
import { AI_APPS, formatRows, readCursor, advanceCursor, setCursor, cursorFile } from "./ear-core.mjs";
import { jobLabel, jobCommand, isCommandText, NO_COMMAND_LABEL } from "./job-label.mjs";
import { inputHash, summaryOf as summaryOfCall } from "./call-hash.mjs";
import { reportResult, reportProblem } from "./report-result.mjs";
import { briefSteps, briefTodos, briefStory, briefPart } from "./brief-steps.mjs";
import { resolveBridge, BridgeTargetError, configDir, LEGACY_HOSTPORT } from "./bridge-target.mjs";
import { watchStart, withWatchStart, bashStart } from "./watch-usage.mjs";
import { callNote, callNoteAdd, lightDir } from "../bridge/processes.mjs";
import { slowForeground, SLOW_FG_TEXT, subagentWait, subagentWaitText } from "./slow-command.mjs";
import { uiBriefRule, uiBriefMissing, uiBriefRefusal } from "./ui-brief.mjs";
import { tokenGate, readRounds, noteReview, noteEdit, liveHelpers, withHelperLock, claimHelper, runningAgents, withSpawnLock, claimSpawn } from "./token-gate.mjs";
import { helperKind } from "./helper-kind.mjs";
import { isService } from "./service-cmd.mjs";
import { readTail, lastTurn, turnOf, wasSent, outputFileOf } from "./reply-guard.mjs";
import * as EG from "./ear-guard.mjs";
import { tokenSwitchValues } from "../bridge/token-switches.mjs";

const env = process.env;
// Which bridge and state folder: tools/bridge-target.mjs (audit A1). A profile that names neither gets a hook that does
// nothing at all (one line on stderr), never the other profile's bridge or state.
const TARGET = (() => { try { return resolveBridge({need: ["url", "state"]}); } catch (err) { if (!(err instanceof BridgeTargetError)) throw err; process.stderr.write("bridge-hook: " + err.message + "\n"); process.exit(0); } })();
const BRIDGE = TARGET.url;
const HOSTPORT = TARGET.hostport; // in messages: the bridge this hook talks to, never a fixed port
const STATE = TARGET.stateDir;
const HOOK_DIR = path.dirname(new URL(import.meta.url).pathname);
const tilde = p => String(p).startsWith("~/") ? path.join(os.homedir(), String(p).slice(2)) : String(p);
function loadProfile() {
  let raw; try { raw = fs.readFileSync(path.join(STATE, "hook.json"), "utf8"); } catch (err) { return err && err.code === "ENOENT" ? {profile: "home"} : null; }
  let j; try { j = JSON.parse(raw); } catch { return null; }
  if (!j || typeof j !== "object" || Array.isArray(j) || !["home", "generic", undefined].includes(j.profile)) return null;
  const strs = v => Array.isArray(v) && v.length && v.every(x => typeof x === "string" && x);
  if (j.roots !== undefined && !strs(j.roots)) return null;
  return {...j, profile: j.profile || "home"};
}
const PROFILE = loadProfile();
if (!PROFILE) process.exit(0); // unreadable hook.json: nothing at all, never the home rules by accident
const HOME = PROFILE.profile === "home";
const PRESET = HOME
  ? {roots: [path.join(os.homedir(), "work")], cli: path.resolve(HOOK_DIR, "bridge.mjs"), brief: "home", askUserQuestion: "deny", stopGuard: "block", guards: {daytimeTests: true, releaseInstall: true, slowForeground: true, subagentWaits: true}}
  : {roots: [path.join(os.homedir(), "work")], cli: path.resolve(HOOK_DIR, "bridge.mjs"), brief: "generic", owner: "the user", device: "Roundhouse", askUserQuestion: "card", stopGuard: "remind", guards: {daytimeTests: false, releaseInstall: false, slowForeground: true, subagentWaits: true}};
const pick = (k, ok) => ok(PROFILE[k]) ? PROFILE[k] : PRESET[k];
const ROOTS = env.NR_HOOK_ROOT ? [path.resolve(env.NR_HOOK_ROOT)] : (PROFILE.roots || PRESET.roots).map(r => path.resolve(tilde(r)));
const ROOT = ROOTS[0];
const CLI = env.NR_HOOK_CLI || (typeof PROFILE.cli === "string" && PROFILE.cli ? path.resolve(tilde(PROFILE.cli)) : PRESET.cli);
const briefWord = pick("brief", v => typeof v === "string" && !!v);
const BRIEF = env.NR_HOOK_BRIEF || (briefWord === "none" ? "" : briefWord === "home" ? new URL("../docs/one-ai-brief.md", import.meta.url).pathname : briefWord === "generic" ? new URL("../docs/ai-brief-generic.md", import.meta.url).pathname : path.resolve(tilde(briefWord)));
const ASK_MODE = pick("askUserQuestion", v => ["deny", "card", "terminal"].includes(v));
const STOP_MODE = pick("stopGuard", v => ["block", "remind", "off"].includes(v));
const GUARDS = {...PRESET.guards, ...(PROFILE.guards && typeof PROFILE.guards === "object" ? Object.fromEntries(Object.entries(PROFILE.guards).filter(([, v]) => typeof v === "boolean")) : {})};
const DEVICE = pick("device", v => typeof v === "string" && !!v.trim()) || "", OWNER = pick("owner", v => typeof v === "string" && !!v.trim()) || "";
const Owner = OWNER.charAt(0).toUpperCase() + OWNER.slice(1);
const earOffFile = () => { try { fs.statSync(path.join(STATE, "ear.off")); return true; } catch { return false; } };
const GRANT_MODE = env.NR_GRANT_MODE === "ask" ? "ask" : "allow"; // what PreToolUse does with a grant: allow outright, or force the prompt (Phase 0 decides)
const trace = o => { if (env.NR_HOOK_TRACE) try { fs.appendFileSync(env.NR_HOOK_TRACE, JSON.stringify(o) + "\n"); } catch {} };
const sleep = ms => { trace({sleep: Math.max(0, ms)}); return new Promise(r => setTimeout(r, Math.max(0, ms))); };
const STARTED = Date.now(), DEADLINE = STARTED + 3500; // the SessionStart and Stop entries have 5 s, node's start included
const left = (cap = 3000) => Math.max(100, Math.min(cap, DEADLINE - Date.now()));
const nowMs = () => { const t = env.NR_HOOK_NOW ? (Date.parse(env.NR_HOOK_NOW) || +env.NR_HOOK_NOW) : NaN; return Number.isFinite(t) ? t : Date.now(); };
const emit = obj => fs.writeSync(1, JSON.stringify(obj));
const under = (cwd, root) => typeof cwd === "string" && (cwd === root || cwd.startsWith(root + "/"));
const rootOf = p => ROOTS.find(r => under(p, r)) || null; // the root a path is under (home has one)
const inScope = ev => !!rootOf(ev.cwd) && !env.NR_BRIDGE_CHILD; // our sessions only, never the bridge's own children

// The app a session's folder belongs to: hook.json `apps` maps the first folder under a root to an app (a "/regex/" key
// is matched against the folder's name; "*" is the rest). The app only names a card's default home; the approver's tap
// decides where notes go. With no match: the default app at home, "chat" on a generic profile. NR_HOOK_APPS (tests): the map as JSON.
const APPS = (() => {
  let m = PROFILE.apps; if (env.NR_HOOK_APPS) { try { m = JSON.parse(env.NR_HOOK_APPS); } catch { m = null; } }
  const out = {exact: {}, rules: [], rest: ""};
  if (!m || typeof m !== "object" || Array.isArray(m)) return out;
  for (const [k, a] of Object.entries(m)) {
    if (typeof a !== "string" || !/^[\w-]{1,40}$/.test(a)) continue;
    const rx = /^\/(.+)\/$/.exec(k);
    if (k === "*") out.rest = a; else if (rx) { try { out.rules.push([new RegExp(rx[1]), a]); } catch { /* a bad pattern names no folder */ } } else out.exact[k] = a;
  }
  return out;
})();
function appFor(cwd) {
  const r = rootOf(cwd) || (HOME ? ROOT : null), dir = r && under(cwd, r) ? String(cwd).slice(r.length + 1).split("/")[0] : "";
  if (HOME && !dir) return DEFAULT_APP;
  const rule = dir ? APPS.rules.find(([re]) => re.test(dir)) : null;
  return (dir && Object.prototype.hasOwnProperty.call(APPS.exact, dir) && APPS.exact[dir]) || (rule && rule[1]) || APPS.rest || (HOME ? DEFAULT_APP : "chat");
}

// ---- bridge client: {status, json} or null when unreachable. Never throws.
async function bridge(method, p, body, capMs = 3000) {
  const timeoutMs = Math.max(capMs, +env.NR_HOOK_NET_MS || 0);
  try {
    const r = await fetch(BRIDGE + p, {method, headers: {"content-type": "application/json", ...(TARGET.token ? {authorization: "Bearer " + TARGET.token} : {})}, body: body == null ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs)});
    const text = await r.text();
    let json = null; try { json = JSON.parse(text); } catch {}
    trace({req: method + " " + p.split("?")[0], ms: timeoutMs, end: r.status});
    return {status: r.status, json};
  } catch (err) { trace({req: method + " " + p.split("?")[0], ms: timeoutMs, end: err && err.name === "TimeoutError" ? "timeout" : String(err && err.cause && err.cause.code || "error")}); return null; }
}
// What the session is told. Home: the words it has always had. Generic: the device, never a person's name or a home device.
const W = HOME ? {
  bridgeDown: "THE BRIDGE IS NOT ANSWERING on " + HOSTPORT + ", so this session is not registered as the AI. Do not start the watcher. Check `curl -s " + HOSTPORT + "/health`, and tell the user if the bridge is down.",
  earOff: (gone, restart) => `The ear is off: no watcher is running${gone}, so the user's messages are not reaching you (his app says Claude isn't listening). ${restart}`,
  handOver: "The watcher was not running, so the bridge hook hands you these messages from the user's apps (answer them as usual):\n",
  askDeny: "Don't ask on the Mac: the user is on the iPad. Ask him with `--say ... --app <app>` (or `--done <n>`), decide a sensible default and carry on.",
  selfApprove: "Approvals are the user's alone, from the iPad: a command must not call a card's /v1/asks/<id> URL.",
  grant: "The user allowed exactly this call on the iPad (one time).",
  unreadable: "The bridge's answer was unreadable, so this was denied. Do other work; ask the user with --say if you need it.",
  denied: "The user denied this on the iPad. Do other work; ask him with --say if you need it.",
  timeout: "The user didn't answer on the iPad within 10 min. Carry on with other work, --say what you need, retry later.",
  answered: a => `Answered on the iPad: ${a}. Carry on with that answer; do not ask again.`,
  noAnswer: "No answer on the iPad yet. Pick the safest default and say which, or wait: the answer will arrive as an ANSWER row.",
  answeredRow: n => `Answered on the iPad; the answer came as ANSWER row #${n}. Read it there and carry on with it; do not ask again.`,
} : {
  bridgeDown: "THE BRIDGE IS NOT ANSWERING on " + HOSTPORT + ", so this session is not registered as the AI. Do not start the watcher. Check `curl -s " + HOSTPORT + "/health`, and say so if the bridge is down.",
  earOff: (gone, restart) => `The ear is off: no watcher is running${gone}, so messages from ${DEVICE} are not reaching you. ${restart}`,
  handOver: `The watcher was not running, so the bridge hook hands you these messages from ${DEVICE} (answer them as usual):\n`,
  askDeny: `Don't ask at the terminal: ${OWNER} answers in ${DEVICE}. Ask with \`--say ... --app <app>\` (or \`--done <n>\`), decide a sensible default and carry on.`,
  selfApprove: `Approvals come only from ${OWNER}, in ${DEVICE}: a command must not call a card's /v1/asks/<id> URL.`,
  grant: `${Owner} allowed exactly this call in ${DEVICE} (one time).`,
  unreadable: "The bridge's answer was unreadable, so this was denied. Do other work; ask with --say if you need it.",
  denied: `${Owner} denied this in ${DEVICE}. Do other work; ask with --say if you need it.`,
  timeout: `${Owner} didn't answer in ${DEVICE} within 10 min. Carry on with other work, --say what you need, retry later.`,
  answered: a => `Answered in ${DEVICE}: ${a}. Carry on with that answer; do not ask again.`,
  noAnswer: `No answer in ${DEVICE} yet. Pick the safest default and say which, or wait: the answer will arrive as an ANSWER row.`,
  answeredRow: n => `Answered in ${DEVICE}; the answer came as ANSWER row #${n}. Read it there and carry on with it; do not ask again.`,
};
async function isAI(ev) { return (await aiCheck(ev)) === "yes"; }
// "yes" this session is the registered AI's, "no" it is not, "down" the bridge did not answer (a worker's row says so)
async function aiCheck(ev) { const r = await bridge("GET", "/v1/ai-session", null, 2000); return !(r && r.status === 200 && r.json) ? "down" : ev.session_id && r.json.session === ev.session_id ? "yes" : "no"; }

// the grant hash (rtk's prefix left out) and a card's summary: tools/call-hash.mjs, shared with the bridge
const summaryOf = (tool, input) => summaryOfCall(tool, input).slice(0, 1000);
// The plain-words line of a card: the tool call's own description, else a phrase from the tool name (kept apart from the block reason).
function whatOf(tool, input) {
  const i = input || {}, d = String(i.description || "").replace(/\s+/g, " ").trim();
  if (d) return d.slice(0, 300);
  const file = summaryOf(tool, i).replace(/\s+/g, " ").slice(0, 100);
  if (tool === "Bash") return "Run a shell command";
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool)) return (tool === "Write" ? "Write " : "Edit ") + (file || "a file");
  if (tool === "Read") return "Read " + (file || "a file");
  if (/^(WebFetch|WebSearch)$/.test(tool)) return file ? "Look up " + file : "Look something up online";
  return tool ? "Use " + tool : "Do something";
}
// Whose Bash call this is, for the records of what it starts (story #569, bridge/processes.mjs): a hash of its words with
// the agent's id ("" for the main session), only for a command that may start a test, a build or a server.
const STARTS = /\blight\.sh|\bwarm-wait|\bsim-silent|\b(?:test|build|walk|npm|node|swift|make)\b/;
function noteCall(ev, cmd) {
  if (!STARTS.test(cmd) || !okId(ev.session_id)) return;
  try { callNoteAdd(lightDir(STATE), callNote(cmd, {agent: okId(ev.agent_id) ? String(ev.agent_id) : "", session: ev.session_id, at: Date.now()})); } catch { /* the list says "not known" */ }
}
const cardFor = (ev, kind, extra) => ({kind, session: ev.session_id, agent_id: ev.agent_id || "", agent_type: ev.agent_type || "", cwd: ev.cwd, repo: String(ev.cwd).slice((rootOf(ev.cwd) || ROOT).length + 1).split("/")[0], app: appFor(ev.cwd), tool: ev.tool_name, summary: summaryOf(ev.tool_name, ev.tool_input), what: whatOf(ev.tool_name, ev.tool_input), detail: String((ev.tool_input && ev.tool_input.description) || "").slice(0, 1000), hash: inputHash(ev.tool_input), ...extra});

// ---- SessionStart
// gh prints a 700-byte "hint: ... gh event listen ..." block after every command on an open pull request when it sees
// it runs under an agent (AI_AGENT or CLAUDECODE set); the coordinator read it 56 times in one session (to-do #1043).
// Claude Code sources CLAUDE_ENV_FILE before each Bash command of the session (its workers' too), so a gh function there
// clears those two for gh alone. Appended once; anything else in the file is kept. Any failure writes nothing.
const GH_QUIET = "gh() { AI_AGENT= CLAUDECODE= command gh \"$@\"; } # Roundhouse: no agent hint from gh (to-do #1043)\n";
function quietGh() {
  const f = env.CLAUDE_ENV_FILE;
  if (typeof f !== "string" || !path.isAbsolute(f)) return;
  try { let had = ""; try { had = fs.readFileSync(f, "utf8"); } catch {} if (!had.includes(GH_QUIET)) fs.appendFileSync(f, (had && !had.endsWith("\n") ? "\n" : "") + GH_QUIET); } catch {}
}
const START_MAX = 9500; // brief + role note; Claude Code files away a hook's context past 10,000 characters
async function sessionStart(ev) {
  if (!inScope(ev) || ev.agent_id) return; // a subagent's compaction is not the AI starting: it must never register or start a watcher
  quietGh();
  // The terminal tab's id (iTerm/Terminal.app/tmux set one per tab, and it survives /clear, which gives the session a new
  // id): the bridge lets the same tab re-register over its own live watcher, and refuses any other tab (409).
  const terminal = env.TMUX_PANE || env.ITERM_SESSION_ID || env.TERM_SESSION_ID || "";
  // Inside tmux: the pane, so the board's Compact can type /compact there (bridge/compact.mjs; the bridge checks it again)
  const tmux = env.TMUX && env.TMUX_PANE ? {socket: String(env.TMUX).split(",")[0], pane: String(env.TMUX_PANE)} : null;
  const r = await bridge("POST", "/v1/ai-session", {session: ev.session_id, terminal, pid: process.ppid, projects: path.join(configDir(), "projects") /* this profile's transcripts, for the token report (story #194) */, ...(tmux ? {tmux} : {}), ...(ev.source ? {source: String(ev.source)} : {})}, 2000);
  // the brief first: it must arrive whole (tests/brief-fit.test.mjs), so owed rows get only the room it leaves
  let brief = ""; try { if (BRIEF) brief = withWatchStart(fs.readFileSync(BRIEF, "utf8").replaceAll(LEGACY_HOSTPORT, HOSTPORT), WATCH_CMD); } catch {} // the watcher's words: tools/watch-usage.mjs, the one source // the briefs name the default bridge; a second bridge (BRIDGE_URL) gets its own
  brief = brief.replaceAll("{{WATCH}}", WATCH_CMD).replaceAll("{{CLI}}", CLI).replaceAll("{{EAR_OFF}}", path.join(STATE, "ear.off"));
  let role;
  if (!r) role = W.bridgeDown;
  else if (r.status === 200) {
    // after a compaction (or resume/clear) the old watcher may still be running: starting a second one would split the
    // messages, so say which it is, and hand back what is owed (#1753 B.4)
    const s = ev.source && ev.source !== "startup" ? await bridge("GET", "/v1/ai-session", null, left(800)) : null;
    const running = !!(s && s.json && "earParked" in s.json && earAlive(s.json));
    role = "YOU ARE THE ONE AI. The bridge has registered this session (" + ev.session_id + "). " + (earOffFile() ? "The ear is off on purpose (" + path.join(STATE, "ear.off") + " exists: the person is at the terminal), so do not start the watcher. Delete that file to listen to the chat again, then start it: `" + WATCH_CMD + "`." : running
      ? "The watcher is running (it polled the bridge " + Math.max(0, Math.round((nowMs() - (s.json.earAt || nowMs())) / 1000)) + " s ago): do NOT start a second one. If it ends, start it again: " + watchStart(WATCH_CMD)
      : watchStart(WATCH_CMD) + (EAR_STOP === "block" ? " A turn cannot end without it (the Stop hook checks)." : ""));
    const owedRoom = Math.min(3000, START_MAX - brief.length - role.length - 400); // 400: owedText's own words around the rows
    if (s && s.json && s.json.owed > 0 && owedRoom > 300 && DEADLINE - Date.now() > 300) { const owed = await owedText(owedRoom); if (owed) role += "\n\n" + owed; }
  }
  else if (r.status === 409) role = "ANOTHER AI SESSION IS LIVE (" + ((r.json && r.json.error && r.json.error.message) || "registered with the bridge") + "). Do NOT start a watcher and do not answer the apps' messages; this session is for your own work. If that session is gone, rerun the watcher with --takeover.";
  else role = "The bridge refused to register this session (HTTP " + r.status + "). Do not start the watcher.";
  const room = START_MAX - role.length - 2; // a brief past this is cut: the brief-fit test keeps the shipped ones well inside
  if (brief.length > room) brief = brief.slice(0, Math.max(0, room));
  emit({hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: (brief ? brief.trimEnd() + "\n\n" : "") + role}});
}

// ---- the ear's guard (#1753, docs/plans/2026-12-04-robust-watcher.md B). Main thread of the registered AI only; silent
// when the bridge is down or too old to say (no earParked field), so a hook never blocks Claude Code by failing.
const WATCH_CMD = typeof PROFILE.watch === "string" && PROFILE.watch.trim() && !/[\n`"]/.test(PROFILE.watch) ? PROFILE.watch.trim() : "zsh " + path.join(HOOK_DIR, "term-watch.sh").replace(os.homedir() + "/", "~/"); // hook.json `watch`, else the watcher beside this hook, wherever it was cloned
const EAR_NAG_MS = +env.NR_EAR_NAG_MS > 0 ? +env.NR_EAR_NAG_MS : 30000; // the tool-call reminder's grace: a normal relaunch takes a few seconds (NR_EAR_NAG_MS: tests only)
const CONTEXT_MAX = 9000; // Claude Code files away a hook's context past 10,000 characters
const watcherTask = ev => (Array.isArray(ev.background_tasks) ? ev.background_tasks : []).some(t => t && /term-watch\.sh/.test(String(t.command || "") + " " + String(t.description || "")) && !DONE_TASK.test(String(t.status || ""))); // a Bash task or a Monitor (its description names the script: watch-usage.mjs)
// Is a watcher alive right now? Its lock (term-watch.sh: "pid session", removed when it exits) names a live term-watch
// process, or the bridge has its long-poll parked. A recent poll alone is NOT proof (2026-12-15): the classic watcher
// exits right after a poll, and "polled 20 s ago" let a turn end with nobody listening.
const LOCK_DIR = () => path.dirname(cursorFile(STATE));
// With `session`, a lock another session left is not this session's watcher. A ps that could not answer (a timeout on a
// loaded Mac, 2026-12-15: "THE WATCHER IS NOT RUNNING" to a session whose --stream watcher was streaming) is no proof of
// death: a live pid in the lock then counts. Only a ps that answered with another command is a reused pid.
function watcherProc(session) {
  let pid = 0, owner = ""; try { [pid, owner = ""] = fs.readFileSync(path.join(LOCK_DIR(), "term-watch.lock"), "utf8").trim().split(/\s+/); pid = parseInt(pid, 10); } catch { return false; }
  if (!(pid > 0)) return false;
  if (session && owner && owner !== session) return false;
  try { process.kill(pid, 0); } catch (e) { if (!e || e.code !== "EPERM") return false; }
  const r = spawnSync("ps", ["-p", String(pid), "-o", "command="], {encoding: "utf8", timeout: 3000});
  if (r.error) return true;
  return /term-watch/.test(String(r.stdout || ""));
}
const earAlive = j => !!(j && j.earParked) || watcherProc();
// <state>/watch-last (term-watch.sh, the default set): how this session last ran its watcher and when it ended.
// {ended (ms, 0 while running), mode "stream"|"classic", session ("" when it had none), script} or null.
function watchLast() {
  try {
    const f = path.join(LOCK_DIR(), "watch-last"), m = /^(\d+) (stream|classic) (\S+) (.+)$/.exec(fs.readFileSync(f, "utf8").trim());
    if (!m) return null;
    return {ended: +m[1] ? +m[1] * 1000 : 0, mode: m[2], session: m[3] === "-" ? "" : m[3], script: m[4], at: fs.statSync(f).mtimeMs};
  } catch { return null; }
}
const homeTilde = p => String(p).startsWith(os.homedir() + "/") ? "~/" + String(p).slice(os.homedir().length + 1) : String(p);
// The exact restart for the way THIS session ran its watcher (watch-last, else its background_tasks), else the general
// instruction (watchStart). Named in the Stop guard's refusal and in the tool-call reminder.
function restartText(ev) {
  const l = watchLast(), mine = l && (!l.session || l.session === ev.session_id) ? l : null;
  const cmd = mine && /\/term-watch\.sh$/.test(mine.script) ? "zsh " + homeTilde(mine.script) : WATCH_CMD;
  let mode = mine ? mine.mode : "";
  if (!mode) {
    const t = (Array.isArray(ev.background_tasks) ? ev.background_tasks : []).filter(x => x && /term-watch\.sh/.test(String(x.command || "") + " " + String(x.description || ""))).pop();
    if (t) mode = /monitor/i.test(String(t.type || "")) || /--stream/.test(String(t.command || "") + " " + String(t.description || "")) ? "stream" : "classic";
  }
  // to-do #1038: a session that ran the stream under Monitor is moved to the background Bash too (every Monitor expiry is a paid wake)
  if (mode === "stream") return `Restart it now with ${bashStart(cmd)} (no --stream, not the Monitor tool: a Monitor expires every 30 minutes and each expiry is a paid wake). Start it again as the first tool call of every turn it ends; a turn cannot end while it is not running.`;
  if (mode === "classic") return `Restart it now, as you ran it before (${bashStart(cmd)}). Start it again as the first tool call of every turn it ends; a turn cannot end while it is not running.`;
  return watchStart(cmd);
}
const goneFor = () => { const l = watchLast(); const t = l ? l.ended || l.at : 0; return t ? ` (it ended ${Math.max(0, Math.round((nowMs() - t) / 1000))} s ago)` : ""; };
// rows → lines that fit in `room` characters; {lines, last} where last is the highest id that fitted (null: none fitted)
function fitRows(msgs, room, opts) {
  const kept = [];
  for (const m of msgs) { const text = formatRows([...kept, m], opts).join("\n"); if (text.length > room) break; kept.push(m); }
  if (!kept.length && msgs.length) { // one row bigger than the room: hand it over cut, or it would block every row after it
    const m = msgs[0], over = formatRows([m], opts).join("\n").length - room, keep = Math.max(0, String(m.text || "").length - over - 200);
    kept.push({...m, shot: m.shot ? String(m.shot).slice(0, 200) : m.shot, text: String(m.text || "").slice(0, keep) + " [cut: the full text is row #" + m.id + "; print it with: curl -s \"http://" + HOSTPORT + "/v1/terminal?since=" + (m.id - 1) + "&app=" + encodeURIComponent(String(m.app || "")) + "&by=hook\"]"}); // to-do #1782: a command, not a vague pointer
  }
  return {lines: kept.length ? formatRows(kept, opts) : [], ids: kept.map(m => m.id), last: kept.length ? kept[kept.length - 1].id : null, left: msgs.length - kept.length};
}
async function owedText(budget) { // the owed rows that fit, as watcher lines; the bridge stamps exactly those as shown (each is shown once)
  const r = await bridge("GET", "/v1/ai-session/owed", null, left(800));
  const msgs = r && r.status === 200 && r.json && Array.isArray(r.json.msgs) ? r.json.msgs : [];
  if (!msgs.length) return "";
  const f = fitRows(msgs, budget, {again: true});
  await bridge("GET", "/v1/ai-session/owed?show=" + f.ids.join(","), null, left(600));
  return "These messages are still owed (no --done or --read yet). Each is shown here once:\n" + f.lines.join("\n") + (f.left ? `\n(${f.left} more not shown: GET ${HOSTPORT}/v1/terminal for them)` : "") +
    "\nAnswer each with `--done <n> \"text\"` (even a short ack); `--read <n> --no-reply` only when truly no words back are meant.";
}
// The ear-off stop (to-do #277): while this session is the registered AI, no watcher is alive and ear.off is absent, the
// turn cannot end (both profiles; stopGuard "remind" or "off" in hook.json says otherwise). Loop guards: a stop that a
// block already caused (stop_hook_active) is refused again at most STOP_BLOCK_MAX times in a row, and never once the
// watcher's start was tried and refused (<state>/watch-refused, written by term-watch.sh, under 10 minutes old). Owed rows
// alone follow STOP_MODE and come once per stop, as before. Every new turn end starts the count again, so each one is
// refused while no watcher is alive (earAlive: its process or a parked poll, never a recent poll alone).
const EAR_STOP = PROFILE.stopGuard === "remind" || STOP_MODE === "off" ? STOP_MODE : "block";
const STOP_BLOCK_MAX = +env.NR_STOP_BLOCK_MAX > 0 ? +env.NR_STOP_BLOCK_MAX : 3, REFUSED_MS = 10 * 60000;
const BLOCKS_FILE = () => path.join(STATE, "stop-blocks.json");
const blocksOf = session => { try { const j = JSON.parse(fs.readFileSync(BLOCKS_FILE(), "utf8")); return j && j.session === session ? +j.n || 0 : 0; } catch { return 0; } };
const blocksSet = (session, n) => { try { fs.writeFileSync(BLOCKS_FILE(), JSON.stringify({session, n})); } catch {} };
const refusedRecently = () => { try { const t = +fs.readFileSync(path.join(STATE, "watch-refused"), "utf8").trim().split(/\s+/)[0]; return Number.isFinite(t) && t > 0 && nowMs() - t * 1000 < REFUSED_MS; } catch { return false; } };
// The work guard (#1421: the coordinator sat idle 2 h 25 min with no worker while ready work waited): a turn that would
// end with no worker running while the bridge lists ready work (GET /v1/queue-ready: ready for-claude to-dos and ready
// stories that do not need the owner) is refused ONCE per list, naming it. The same list is let through after that
// (stop-work.json {session, sig, at}) until WORK_BLOCK_AGAIN_MS: the coordinator may have reasons, and a refusal that
// repeats every turn would be polling. Only with stopGuard "block"; never with ear.off.
const WORK_FILE = () => path.join(STATE, "stop-work.json");
const WORK_BLOCK_AGAIN_MS = 3 * 3600 * 1000;
async function workGuard(ev) {
  if (STOP_MODE !== "block" || EAR_STOP !== "block") return "";
  const q = await bridge("GET", "/v1/queue-ready", null, left(800));
  const j = q && q.status === 200 ? q.json : null;
  if (!j || !(j.live === 0) || !j.sig || !j.text) return "";
  let was = null; try { was = JSON.parse(fs.readFileSync(WORK_FILE(), "utf8")); } catch {}
  if (was && was.session === ev.session_id && was.sig === j.sig && nowMs() - (+was.at || 0) < WORK_BLOCK_AGAIN_MS) return "";
  try { fs.writeFileSync(WORK_FILE(), JSON.stringify({session: ev.session_id, sig: j.sig, at: nowMs()})); } catch { return ""; } // cannot remember it: never refuse (it would repeat)
  return `WORK AVAILABLE: no worker is running and ready work waits. ${String(j.text).slice(0, 1500)}\nStart a worker on each, top first, up to the free slots (every story named has a criterion Claude can meet). If one truly cannot start, give its to-do a not-before or a wait (or say why in chat) and end the turn again; this list is not refused twice.`;
}
// The reply guard (story #356: the user saw replies in the terminal that never reached the chat). While the ear is on, the
// registered AI's turn that ends with text but sent nothing to the chat since its last input (a chat message, GRANT,
// REPORT, a worker's hand-back, a task notice: tools/reply-guard.mjs) is refused ONCE, naming the --say fix; if the next
// stop of that same turn still sent nothing, the hook posts the text itself (POST /v1/inbox, as --say does), line breaks
// and all. A turn counts as sent when a CLI call printed the bridge's receipt "note #N delivered" (#387: any form, e.g. --todo-add --reply-text). A housekeeping turn stays silent (reply-guard.mjs quiet, #367): WATCH RENEW/DUPLICATE or a dead watcher restarted, QUEUE READY with no worker started, MERGE QUEUE, a worker waiting on its own background work (#384). stopGuard "remind" in hook.json
// never refuses: it posts at once. What was sent is the bridge's word (to-do #3267: sentCheck, right before every refusal
// and every post), the transcript's only when the bridge cannot say. hook.json guards.replyToChat: false
// turns it off. <state>/reply-guard.json {session, turn, since, step: "refused"|"posted"|"sent", text} keeps it to once per turn; a refused turn
// overtaken by a new input (a task notice) before its second stop gets its post then. A failed post refuses once with the --say fix.
const REPLY_FILE = () => path.join(STATE, "reply-guard.json");
const REPLY_MAX = 3900; // the bridge keeps 4000 characters of a note
async function postReply(ev, text) {
  const t = text.length > REPLY_MAX ? text.slice(0, REPLY_MAX) + "\n…(cut: the rest is in the terminal)" : text;
  const r = await bridge("POST", "/v1/inbox", {text: t, from: "terminal", app: appFor(ev.cwd)}, left(1200));
  return r && r.status === 200 ? "" : "REPLY NOT POSTED: the Stop hook could not post this turn's reply to the chat (" + (r ? (r.json && r.json.error && r.json.error.message) || "HTTP " + r.status : "the bridge did not answer") + "). Send it yourself now: `node " + CLI + " --say \"...\" --app " + appFor(ev.cwd) + "`.";
}
// pendingOnly: the stop guard's loop guard lets this stop through, so only a turn already refused gets its post.
async function replyGuard(ev, {pendingOnly = false} = {}) {
  if (GUARDS.replyToChat === false || typeof ev.transcript_path !== "string" || !ev.transcript_path || DEADLINE - Date.now() < 1200) return null;
  let was = null; try { was = JSON.parse(fs.readFileSync(REPLY_FILE(), "utf8")); } catch {}
  if (!was || was.session !== ev.session_id) was = null;
  if (pendingOnly && !(was && was.step === "refused")) return null;
  const tail = readTail(ev.transcript_path); if (!tail) return null;
  const t0 = lastTurn(tail.entries); if (!t0 || !t0.key) return null;
  let extra = ""; const of = outputFileOf(t0.input);
  if (of) try { if (fs.statSync(of).size < 1e6) extra = fs.readFileSync(of, "utf8"); } catch {}
  const turn = extra ? lastTurn(tail.entries, extra) : t0;
  const save = (key, step, text, since = 0) => { try { fs.writeFileSync(REPLY_FILE(), JSON.stringify({session: ev.session_id, turn: key, step, text, ...(since ? {since} : {})})); return true; } catch { return false; } };
  // Did this turn's reply reach the chat? Asked of the bridge; a bridge from before ?sent answers its notes list: not an answer.
  const sentCheck = async tn => {
    const r = tn.since ? await bridge("GET", "/v1/inbox?sent=" + tn.since + "&app=" + encodeURIComponent(appFor(ev.cwd)), null, left(600)) : null;
    return wasSent(tn, r && r.status === 200 && r.json && typeof r.json.sent === "number" ? r.json : null);
  };
  // Posted at most once (the mark goes first); a post that fails refuses the stop once, naming the --say fix.
  const post = async (key, text) => { if (!save(key, "posted", text)) return null; const fail = await postReply(ev, text); return fail ? {decision: "block", reason: fail} : null; };
  // A refused turn overtaken by a new input (a task notice) before its second stop, and nothing sent since: its reply goes now.
  if (was && was.step === "refused" && was.turn !== turn.key) {
    const old = was; was = null;
    const gone = turnOf(tail.entries, old.turn) || {}; // the turn it was, for what its own commands printed after the refusal
    const reached = turn.sent || await sentCheck({...gone, since: +old.since || gone.since || 0});
    if (reached) save(old.turn, "sent", "");
    else if (old.text) { const r = await post(old.turn, old.text); if (r || pendingOnly) return r; }
  }
  const settled = () => { if (was && was.step === "refused") save(turn.key, "sent", ""); return null; }; // the refused turn sent its reply: the mark comes off, or the next turn posts it again (to-do #3267)
  if (turn.quiet) return turn.sent ? settled() : null; // #367: housekeeping turns (QUEUE READY, MERGE QUEUE, WATCH RENEW/DUPLICATE, a watcher restart) stay silent
  const mine = was && was.turn === turn.key ? was : null;
  if (pendingOnly && !mine) return null;
  if (mine && mine.step !== "refused") return null; // once per turn
  // after a refusal: the text it named, unless the session went on working and wrote a new final text
  const text = (mine && mine.text && !(turn.toolsAfterHook && turn.text) ? mine.text : turn.text) || (typeof ev.last_assistant_message === "string" ? ev.last_assistant_message.trim() : "");
  if (!text) return turn.sent ? settled() : null;
  if (await sentCheck(turn)) return settled();
  if (!mine && EAR_STOP === "block") {
    if (!save(turn.key, "refused", text, turn.since)) return null; // cannot remember the refusal: never refuse (it would repeat)
    return {decision: "block", reason: `REPLY NOT SENT: this turn sent nothing to chat; send your reply with \`node ${CLI} --say "..." --app ${appFor(ev.cwd)}\` (keep its line breaks and lists), then end the turn. If you end it again without sending, this hook posts your last text to the chat as it is.`};
  }
  return post(turn.key, text);
}
async function stopGuard(ev) {
  if (!inScope(ev) || ev.agent_id) return;
  if (STOP_MODE === "off" || earOffFile()) return; // off, or the person is at the terminal on purpose
  const again = !!ev.stop_hook_active, n = again ? blocksOf(ev.session_id) : 0;
  if (again && (EAR_STOP !== "block" || n >= STOP_BLOCK_MAX || refusedRecently())) { const r = await replyGuard(ev, {pendingOnly: true}); return r ? emit(r) : undefined; } // the loop guard: the bridge's ladder takes it from there (a reply already refused still gets its post)
  const s = await bridge("GET", "/v1/ai-session", null, left(800));
  if (!s || s.status !== 200 || !s.json || s.json.session !== ev.session_id || !("earParked" in s.json)) return;
  let on = watcherTask(ev) || earAlive(s.json);
  for (let waited = 0; !on && waited < 1500 && DEADLINE - Date.now() > 1600; waited += 500) { await sleep(500); const a = await bridge("GET", "/v1/ai-session", null, left(400)); on = earAlive(a && a.json); } // an ear started in this same turn
  if (on) blocksSet(ev.session_id, 0);
  if (on) { const r = await replyGuard(ev); if (r) return emit(r); }
  if (on && again) return;
  const owed = !again && s.json.owed > 0 && DEADLINE - Date.now() > 300 ? await owedText(CONTEXT_MAX - 400) : "";
  if (on && !owed && DEADLINE - Date.now() > 900) { const w = await workGuard(ev); if (w) return emit({decision: "block", reason: w}); }
  if (on && !owed) return;
  const refused = !on && refusedRecently();
  const off = on ? "" : refused ? "The watcher's start was refused (WATCH REFUSED or WATCH DUPLICATE) in the last 10 minutes, so this stop is allowed. Check its output; start it only if nothing else is listening." : W.earOff(goneFor(), restartText(ev));
  const reason = [off, owed].filter(Boolean).join("\n\n");
  const block = (!on && !refused && EAR_STOP === "block") || (owed && STOP_MODE === "block");
  if (!block) return emit({systemMessage: reason}); // a note, never a refusal
  if (!on && !refused) blocksSet(ev.session_id, n + 1);
  emit({decision: "block", reason});
}
// The ear reminder (2026-12-15): at the registered AI's next tool call or prompt, a watcher this session ran that ended
// more than EAR_NAG_MS ago and is not running again gets the exact restart, every call until it runs (the Stop guard
// then refuses the turn's end anyway). Never with ear.off, after a refused start, for a subagent or for another session.
function earNag(ev, beat) {
  if (!inScope(ev) || ev.agent_id || !beat || !beat.json || beat.json.ok !== true || earOffFile() || refusedRecently()) return "";
  if (/term-watch\.sh/.test(String((ev.tool_input && ev.tool_input.command) || ""))) return ""; // the call that starts it
  const l = watchLast();
  if (!l || (l.session && l.session !== ev.session_id)) return "";
  const t = l.ended || l.at; // still marked running but its lock is gone: killed hard, so the file's own time
  if (nowMs() - t <= EAR_NAG_MS) return "";
  // any sign of a live watcher wins over the record (an older instance's end may be written after a newer one started):
  // this session's lock naming a live term-watch, a parked poll, or a running watcher task (Bash or Monitor)
  if (beat.json.earParked || watcherTask(ev) || watcherProc(ev.session_id)) return "";
  return "THE WATCHER IS NOT RUNNING" + goneFor() + ", so the user's messages are not reaching you and his app says Claude isn't listening. " + restartText(ev);
}
// PostToolUse / UserPromptSubmit: the hand-over, else the ear reminder (one context per hook: never two JSON objects)
async function toolTurn(ev, beat) {
  const linked = spawnLinkNote(ev);
  if (await handOver(ev, beat, linked)) return;
  const nag = [earNag(ev, beat), linked].filter(Boolean).join("\n\n");
  if (nag) emit({hookSpecificOutput: {hookEventName: ev.hook_event_name, additionalContext: nag}});
}
// to-do #1354: the main session's spawn whose brief names its to-do rows ("To-do: #n", or the opening "Goal: to-do #n"):
// the bridge starts those rows on the worker's start and closes them on its report, so the coordinator's own
// --todo-start / --todo-closes-on call after each spawn (53 calls, $3.33 in a measured day) is not needed. Said once,
// with the tool's result, so the next call is the next real step.
function spawnLinkNote(ev) {
  if (!ev || ev.hook_event_name !== "PostToolUse" || ev.agent_id || !SPAWN.has(ev.tool_name)) return "";
  const r = ev.tool_response && typeof ev.tool_response === "object" ? ev.tool_response : {};
  if (!okId(r.agentId)) return "";
  const ids = briefTodos(String((ev.tool_input && ev.tool_input.prompt) || ""), {goal: true});
  if (!ids) return "";
  const rows = ids.map(n => "#" + n).join(", ");
  return `Roundhouse: to-do ${rows} is started for agent ${r.agentId} from its brief, and closes by itself when its report says done (and its change merges). No --todo-start or --todo-closes-on call is needed.`;
}
// B.2: rows nobody handed over for 60 s (no ear) reach the main thread at its next tool call or prompt. Never a subagent:
// The user's words go to the main thread only. The cursor moves as far as the rows that fit, so the watcher never prints them again.
async function handOver(ev, beat, tail = "") {
  if (!inScope(ev) || ev.agent_id || !beat || !beat.json || !(beat.json.pending > 0) || beat.json.aiState === "live") return;
  if (/term-watch\.sh|nr-watch/.test(String((ev.tool_input && ev.tool_input.command) || ""))) return; // the call that starts the watcher: it takes them
  // A watcher that is alive (its task, or its lock naming a live term-watch) takes the rows itself: right after a bridge restart
  // the bridge has no parked poll and aiState is not live until the watcher re-polls (to-do #1069), which is not "not running".
  if (watcherTask(ev) || watcherProc(ev.session_id)) return;
  const cur = readCursor(STATE);
  if (cur == null) return; // no cursor yet: the watcher's first start sets it
  const r = await bridge("GET", `/v1/terminal?since=${cur}&app=${AI_APPS}&by=hook`, null, 1000);
  const msgs = r && r.status === 200 && r.json && Array.isArray(r.json.msgs) ? r.json.msgs : [];
  const ahead = r && r.status === 200 && r.json && r.json.ahead != null && Number.isFinite(+r.json.last); // our cursor is past the bridge's last row: bogus
  if (ahead && !msgs.length) { setCursor(STATE, +r.json.last); return; }
  if (!msgs.length) return;
  const f = fitRows(msgs, CONTEXT_MAX - 600);
  if (f.last == null) return;
  const ctx = {hookSpecificOutput: {hookEventName: ev.hook_event_name, additionalContext: W.handOver + f.lines.join("\n") + `\nLAST ${f.last}` + (f.left ? `\n(${f.left} more come at your next tool call)` : "") + "\nThen start the watcher again. " + watchStart(WATCH_CMD) + (tail ? "\n\n" + tail : "")}};
  if (ahead) { emit(ctx); setCursor(STATE, f.left ? msgs[f.ids.length].id - 1 : +r.json.last); return true; } // back to the bridge's last (or just before the first row not shown)
  emitThenAdvance(f.last, ctx);
  return true;
}
function emitThenAdvance(last, obj) { emit(obj); advanceCursor(STATE, last); } // a kill between the two repeats rows (safe), never loses them

// ---- PreToolUse
const pre = (decision, reason) => emit({hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: decision, permissionDecisionReason: reason}});
function terminalRowFresh(n) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(STATE, "terminal.json"), "utf8"));
    const m = (j.msgs || []).find(x => x.id === n);
    return !!m && nowMs() - m.t < 48 * 3600 * 1000;
  } catch { return false; }
}
// A background Bash job or a spawned agent shows up on the board under its description, so the description must say what
// it does (the title is no longer guessed from the command). Foreground Bash is never refused for its description.
const GENERIC_DESC = new Set(["run command", "run a command", "run a shell command", "run shell command", "run bash command", "shell command", "bash command", "command", "background command", "background task", "background job", "task", "job", "polling", "poll", "wait", "waiting", "sleep", "running", "working", "run"]);
const normDesc = x => String(x || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
function badDescription(tool, input) {
  if (tool === "Bash" ? !input.run_in_background : !SPAWN.has(tool)) return false;
  const d = normDesc(input.description);
  return d.split(" ").filter(Boolean).length < 3 || GENERIC_DESC.has(d) || (tool === "Bash" && d === normDesc(input.command));
}
async function preToolUse(ev) {
  if (!inScope(ev)) return;
  const tool = ev.tool_name, input = ev.tool_input || {};
  if (tool === "SubagentHandback" && okId(ev.agent_id)) { // the hand-back gate (to-do #1354): what the worker can fix goes back to it, not to the coordinator
    const text = textOf(input.message), r = reportResult(text);
    const g = await bridge("POST", "/v1/handback-check", {agentId: ev.agent_id, ...(r ? {result: r} : {problem: reportProblem(text)})}, 1500);
    if (g && g.status === 200 && g.json && typeof g.json.deny === "string" && g.json.deny) return pre("deny", g.json.deny.slice(0, 2000));
    return;
  }
  if (tool === "SendMessage" && !ev.agent_id) { // a send-back (issue #434): the bridge refuses one to a finished worker with no steps list, else sets its row running with the new steps
    const to = [input.to, input.recipient, input.agent_id, input.agentId, input.target].find(okId);
    if (to) {
      const g = await bridge("POST", "/v1/agents/send-back", {agentId: to, text: clipB(textOf(input.message != null ? input.message : input.text != null ? input.text : input.content), 8192)}, 1500);
      if (g && g.status === 200 && g.json && typeof g.json.deny === "string" && g.json.deny) return pre("deny", g.json.deny.slice(0, 2000));
    }
  }
  if (badDescription(tool, input)) return pre("deny", "Add a plain description saying what this does and what it waits for, e.g. 'Wait for the CI run to finish'. It needs at least 3 words, not a generic one like 'Run command' or 'Polling', and not the command text.");
  if (SPAWN.has(tool) && aloneTickBrief(input.prompt)) return pre("deny", briefAlone(CLI)); // ticks ride along (to-do #1043)
  if (SPAWN.has(tool) && untickedBrief(input.prompt)) return pre("deny", briefTick(CLI)); // a brief with steps carries its tick line, or no worker starts (msgs #761-#762)
  if (SPAWN.has(tool) && uiMissing(input)) return pre("deny", uiBriefRefusal(UI_BRIEF, uiMissing(input), TICK_LINE(CLI))); // UI work names the style guide and a separate reviewer, or no worker starts (to-do #839)
  if (SPAWN.has(tool)) { // the token switches (story #194, tools/token-gate.mjs): read from the bridge's state folder, never the network
    const g = spawnGate(ev, input);
    if (g.deny) return pre("deny", g.deny);
    if (g.review) noteReview(STATE, spawnParent(ev), g.review, helperKind({description: input.description, agentType: input.subagent_type}).round);
    await recallPark(ev, input); // decision recall (story #493): the worker's "Past decisions" block, handed over at its SubagentStart
  }
  if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool) && ev.agent_id) noteEdit(STATE, String(ev.agent_id)); // a worker that edits after a review: its next review is a new round
  if (tool === "AskUserQuestion") { if (ASK_MODE === "deny" && await isAI(ev)) pre("deny", W.askDeny); return; } // terminal: the hook stays out and the question shows there; card: the --wait entry takes it
  if (tool === "Bash") {
    const cmd = String(input.command || "");
    noteCall(ev, cmd);
    // The AI must not decide its own card. The bridge enforces that (decisions are taken only from the iPad's tailnet
    // address); this is the courtesy stop for the accidental case: a URL naming a card (host:port or scheme, then
    // /v1/asks/<id>). Mentioning the paths in a commit message or a grep is fine.
    if (/(?:https?:\/\/|\b[\w.-]+:\d{2,5})[^\s'"`]*\/v1\/asks\/[\w-]+/i.test(cmd)) return pre("deny", W.selfApprove);
    if (/phone-relay\/pairing\.json/.test(cmd)) return pre("deny", W.selfApprove); // the paired phone's keys (bridge/phonerelay.mjs): an accident catcher only, a script can build the path
    const hour = new Date(nowMs()).getHours();
    // a script counts only as a command word: at the start or after a separator, and not inside a quoted string (a grep
    // pattern, a commit message). Quoting is counted, not parsed: `sh -c '...'` slips by, which the brief covers.
    const asCommand = re => { const m = new RegExp("(?:^|[\\s;&|])(" + re + ")").exec(cmd); if (!m) return false; const pre = cmd.slice(0, m.index + m[0].length - m[1].length); return (pre.split("'").length - 1) % 2 === 0 && (pre.split('"').length - 1) % 2 === 0; };
    if (GUARDS.daytimeTests && hour >= 7 && hour < 23) {
      const bareXcode = asCommand("xcodebuild\\b[^\\n;&|]*\\btest\\b") && !/-only-testing/.test(cmd);
      if (asCommand("(?:\\S*/)?test\\.sh\\s+(?:full|quick)\\b") || bareXcode) return pre("deny", "Use tools/test.sh one <Target/Class>; full/quick runs are nightly only (#641)");
    }
    if (GUARDS.releaseInstall && asCommand("(?:\\S*/)?build-ipad\\.sh\\s[^\\n;&|]*--release\\b")) {
      const m = /--(?:user|josh)-asked\s+(\d+)/.exec(cmd); // --josh-asked is the old name of the flag
      if (!m || !terminalRowFresh(+m[1])) return pre("deny", "A --release install needs the user's ask: pass `--user-asked <n>`, where n is the terminal row (from the last 48 hours) in which the user asked for it.");
    }
    // A slow command in the main AI's foreground holds the person's chat message until it ends (msgs #682-#683):
    // refused for the registered AI's own thread only. A worker or subagent (agent_id) is never refused, and the
    // bridge is asked only for a call that is slow, so an ordinary call costs nothing. With ear.off the person is at the
    // terminal and no chat message waits, so nothing is refused.
    // A sub-agent (agent_id) that blocks past 4.5 minutes, or waits on CI at all, lets its 5-minute cache go cold (to-do
    // #1042): refused with the warm form (tools/slow-command.mjs subagentWait). Off with hook.json guards.subagentWaits false.
    if (GUARDS.subagentWaits !== false && ev.agent_id) { const w = subagentWait(input); if (w) return pre("deny", subagentWaitText(w, {cli: CLI, tools: HOOK_DIR})); }
    if (GUARDS.slowForeground && !ev.agent_id && !earOffFile() && slowForeground(input) && await aiCheck(ev) === "yes") return pre("deny", SLOW_FG_TEXT);
  }
  if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(tool) && /phone-relay\/pairing\.json$/.test(String(input.file_path || ""))) return pre("deny", W.selfApprove);
  // a one-time OK the user gave on the iPad for exactly this call, by exactly this asker (the main thread, or that one worker: see PermissionDenied)
  const q = new URLSearchParams({session: ev.session_id || "", agent: String(ev.agent_id || ""), tool: tool || "", hash: inputHash(ev.tool_input), ...(GRANT_MODE === "ask" ? {peek: "1"} : {})});
  const g = await bridge("GET", "/v1/grants?" + q, null, 2000);
  if (g && g.status === 200 && g.json && g.json.granted === true) return pre(GRANT_MODE, W.grant);
}

// A brief with steps (tools/brief-steps.mjs) and no --agent-step (to-dos #313, msgs #761-#762): its worker's Agents row would
// never move past step 0, so the spawn is refused with the exact line to add. Refused, not fixed: rewriting the brief
// (updatedInput) needs a permission decision, and the hook makes none (tests/hook-no-allow.test.mjs). The agentEvent
// spawn skips it too, so a refused spawn leaves no row behind.
const untickedBrief = prompt => typeof prompt === "string" && !prompt.includes("--agent-step") && !!briefSteps(prompt);
// A brief that looks like UI work with no style-guide line or no reviewer line (hook.json `uiBrief`, tools/ui-brief.mjs;
// off without it): refused the same way, and no row either.
const UI_BRIEF = uiBriefRule(PROFILE.uiBrief);
const spawnParent = ev => okId(String(ev.agent_id || "")) ? String(ev.agent_id) : "";
// One decision per spawn, shared by the guard and the Agents row (agentEvent asks first): taken under the worker's lock, and
// a spawn let through is claimed in the same step, so of two spawns in one message only one passes (one helper at a time).
let spawnSeen = null;
const spawnGate = (ev, input) => {
  if (spawnSeen && spawnSeen.ev === ev) return spawnSeen.g;
  const parent = spawnParent(ev), use = String(ev.tool_use_id || "");
  const g = withSpawnLock(STATE, () => withHelperLock(STATE, parent, () => { // the machine's lock, then the worker's
    const r = tokenGate({switches: tokenSwitchValues(STATE), input, parent, rounds: readRounds(STATE, parent), live: liveHelpers(STATE, parent, {except: use}),
      maxRunning: PROFILE.maxRunning, running: runningAgents(STATE, {except: use})}); // hook.json `maxRunning`: the machine-wide cap (to-do #1476)
    if (!r.deny && parent) claimHelper(STATE, parent, use);
    if (!r.deny) claimSpawn(STATE, use);
    return r;
  }));
  spawnSeen = {ev, g};
  return g;
};
// UI reviews off (token switch uiReview, story #194): the brief still names the style guide, but no reviewer line
const uiMissing = input => { const m = uiBriefMissing(UI_BRIEF, input.prompt, input.subagent_type); if (!m || tokenSwitchValues(STATE).uiReview !== false) return m; return m.styleGuide ? {...m, reviewer: false} : null; };
// The tick rides on the command that finishes the step (to-do #1043): a tick in a call of its own is a whole model call
// (about 1,100 a week), while `<cmd> && <tick>` costs none and ticks only when the step's command succeeded. The hook reads
// every tick in a command (stepTicks), so a chained one finds its row as one alone does.
const TICK_LINE = cli => `Tick each step in the command that finishes it: \`<cmd> && node ${path.isAbsolute(String(cli || "")) && !/\s/.test(cli) ? cli : "<absolute path>/roundhouse/tools/bridge.mjs"} --agent-step --self <n>\`.`;
function briefTick(cli) {
  return `Refused: this brief has steps (its first numbered list, to-do bullets or a To-dos line) but no tick command, so the worker's Agents row would stay at step 0 and the steps would show as not reported. Add this line to the brief, word for word, and spawn it again:\n${TICK_LINE(cli)}`;
}
// A brief whose tick line asks for each tick "alone", "as its own Bash command" or "in a separate call" (to-do #1043):
// every tick would be its own model call. Refused with the ride-along line.
const ALONE_TICK = /\balone\b|\bown\s+(?:bash\s+)?(?:command|call)\b|\bseparate\s+(?:bash\s+)?(?:command|call)\b/i;
const aloneTickBrief = prompt => typeof prompt === "string" && !!briefSteps(prompt) && prompt.slice(0, 8192).split("\n").some(l => /--agent-step\b/.test(l) && ALONE_TICK.test(l));
const briefAlone = cli => `Refused: this brief asks for each step tick as a call of its own, and every such tick is its own model call. Replace that line with this one, word for word, and spawn it again:\n${TICK_LINE(cli)}`;

// ---- PermissionRequest
const permission = decision => emit({hookSpecificOutput: {hookEventName: "PermissionRequest", decision}});
// Posts a card and long-polls it until it closes or the deadline passes (permission and question cards share it). Answers
// the closed card's JSON, "timeout", "unreadable" (an answer that is not JSON), or null: the bridge is down, refused the
// card, or cannot decide it, so the caller steps aside.
async function awaitCard(card, deadline) {
  const WAIT = env.NR_ASK_WAIT == null ? 25 : Math.max(0, +env.NR_ASK_WAIT || 0), RETRY = Math.max(50, +env.NR_ASK_RETRY_MS || 1000);
  const first = await bridge("POST", "/v1/asks", card, 5000);
  if (!first || first.status >= 300) return null; // the bridge is down or refuses (an older bridge: 400 on a question)
  if (first.json && first.json.refusedAgain === true) return "refused-again"; // allowed once and refused again: no second card (to-do #704)
  if (first.json && first.json.decidable === false) return "undecidable"; // no decision path on this bridge (loopback, work-ready plan A1): nobody could press the card
  while (Date.now() < deadline) {
    const left = deadline - Date.now(), wait = Math.min(WAIT, Math.floor(left / 1000));
    const r = await bridge("GET", `/v1/asks/${card.id}?wait=${wait}`, null, (wait + 5) * 1000);
    if (r && r.status === 404) { await bridge("POST", "/v1/asks", card, 5000); await sleep(Math.min(RETRY, deadline - Date.now())); continue; } // the bridge restarted: same id again
    if (!r || r.status >= 300) { await sleep(Math.min(RETRY, deadline - Date.now())); continue; } // unreachable or 5xx mid-wait: keep trying until the deadline
    const j = r.json;
    if (!j || typeof j !== "object") return "unreadable";
    if (j.status === "open") { if (!wait) await sleep(Math.min(200, deadline - Date.now())); continue; }
    return j;
  }
  return "timeout";
}
async function permissionRequest(ev) {
  if (!inScope(ev) || ev.tool_name === "AskUserQuestion") return; // normal Mac prompt
  const ai = await aiCheck(ev);
  if (ai !== "yes") return promptFlag(ev, ai === "down" ? "down" : "not-ai"); // normal Mac prompt (a worker's row says so): only the registered AI's own calls and its workers' become cards
  const q = new URLSearchParams({session: ev.session_id, agent: String(ev.agent_id || ""), tool: ev.tool_name, hash: inputHash(ev.tool_input)});
  const g = await bridge("GET", "/v1/grants?" + q, null, 2000); // a grant the user already gave (the auto-mode path that needs a prompt first)
  if (g && g.status === 200 && g.json && g.json.granted === true) return permission({behavior: "allow"});
  const DEADLINE = Math.max(500, +env.NR_ASK_DEADLINE_MS || 600000);
  const deadline = Date.now() + DEADLINE, id = crypto.randomUUID();
  // A worker's card ends on the bridge a little before the hook's own deadline, so the bridge has closed it ("expired": a
  // late Allow is 409) before the prompt falls back to the terminal; never both answers for one call.
  const cardEnd = ev.agent_id ? deadline - Math.min(3000, Math.floor(DEADLINE / 4)) : deadline;
  const j = await awaitCard({...cardFor(ev, "permission"), id, expiresAt: cardEnd}, deadline);
  if (j === null || j === "undecidable") return promptFlag(ev, j ? "no-path" : "down"); // the normal Mac prompt (no card: nobody could press one, or the bridge did not take it)
  if (ev.agent_id && (j === "timeout" || j.status === "expired")) return promptFlag(ev, "timeout"); // a worker's unanswered card falls back to the terminal prompt (its row says so); the main session's is denied
  const deny = message => permission({behavior: "deny", message, interrupt: false});
  if (j === "unreadable") return deny(W.unreadable);
  if (j === "timeout") return deny(TIMEOUT_MSG);
  if (j.decision === "allow") return permission({behavior: "allow"}); // exactly "allow", nothing else
  if (j.status === "gone") return deny("The bridge closed this card (it lost track of this waiting call). Retry it if you still need it.");
  return deny(j.status === "expired" ? TIMEOUT_MSG : W.denied);
}
const TIMEOUT_MSG = W.timeout;
// A background worker's call that waits on the terminal's permission prompt (no card: not the registered AI, or no
// decision path). Its row is flagged "Waiting on a permission prompt at the terminal: <tool: masked command>" and the
// bridge posts one chat note per prompt; the worker's next event clears it (agentRows, the stamp in STATE/agent-prompt/).
// Read-only: no Approve button, nothing here decides (a decision is only ever a card's, on the approver's device).
// Captured (Claude Code 2.1.345): a background subagent's PermissionRequest carries agent_id and agent_type, no tool_use_id.
// The stamp STATE/agent-prompt/<agent id> holds the prompted call's key; stamps older than a day are cleared now and then.
const promptStamp = agentId => path.join(STATE, "agent-prompt", agentId);
const promptKey = (me, tool, input) => crypto.createHash("sha256").update(me + "|" + String(tool || "") + "|" + inputHash(input)).digest("hex").slice(0, 32);
// "<tool>: <what>": a shell command masked (•••, its first line); a file's path; a page's host; else the tool's name
// alone (never another tool's raw input: an MCP call's arguments may be a message or a query, review R5).
function promptWhat(tool, input) {
  const i = input && typeof input === "object" ? input : {}, name = String(tool || "").replace(/[^\w.:-]/g, "").slice(0, 60) || "a tool";
  let body = "";
  if (typeof i.command === "string" && /^(Bash|PowerShell)$/.test(name)) body = jobCommand(i.command);
  else if (i.file_path || i.notebook_path) body = jobCommand(String(i.file_path || i.notebook_path));
  else if (/^(WebFetch)$/.test(name)) { try { body = new URL(String(i.url)).host; } catch {} }
  return (name + (body ? ": " + body : "")).slice(0, 200);
}
async function promptFlag(ev, why) {
  const me = String(ev.agent_id || "");
  if (!okId(me)) return; // the main session's own prompt is in front of the person already
  try { fs.statSync(path.join(STATE, "auto-agents.off")); return; } catch {}
  const key = promptKey(me, ev.tool_name, ev.tool_input), dir = path.dirname(promptStamp(me)), now = Date.now();
  try {
    fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(promptStamp(me), key);
    if (Math.random() < 0.05) for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); try { if (now - fs.statSync(p).mtimeMs > 86400000) fs.unlinkSync(p); } catch {} }
  } catch {}
  await bridge("POST", "/v1/agents/auto", {event: "prompt", agentId: me, what: promptWhat(ev.tool_name, ev.tool_input), key, ...(why ? {why} : {})}, 1000);
}
// Whether this event of a worker ends its prompt (a stamp is there): the prompted call's own result (same key; Allow gives
// its PostToolUse, captured 2.1.345), a later call's start (2 s after the prompt: a sibling call started with it is not
// one), or the worker's start or stop (Deny at the terminal, captured: no PostToolUseFailure, the worker went on or
// stopped). A sibling's result never does. One stamp per agent: its calls that prompt run one at a time.
// Known gap: an allowed command that runs long keeps the flag until it ends (no event in between).
function promptEnds(ev, me) {
  let st, key; try { st = fs.statSync(promptStamp(me)); key = fs.readFileSync(promptStamp(me), "utf8").trim(); } catch { return false; }
  const e = ev.hook_event_name;
  if (e === "SubagentStop" || e === "SubagentStart") return true;
  if (e === "PreToolUse") return Date.now() - st.mtimeMs >= 2000;
  if (e === "PostToolUse" || e === "PostToolUseFailure" || e === "PermissionDenied") return key === promptKey(me, ev.tool_name, ev.tool_input);
  return false;
}

// ---- --wait: question cards (work-ready plan A2, path F). The answer reaches the model as the deny reason, which always
// reaches it; path P (allow with updatedInput.answers) waits for the interactive drill (A0b). Any failure prints nothing,
// so the question shows at the terminal as it would with no hook.
const QUESTION_LIFE_MS = 2 * 3600000; // the card outlives the wait: an answer after it becomes an ANSWER row
async function questionWait(ev) {
  if (ev.hook_event_name !== "PreToolUse" || ev.tool_name !== "AskUserQuestion" || !inScope(ev)) return;
  if (ASK_MODE !== "card" || earOffFile() || !(await isAI(ev))) return; // ear off: the person is at the terminal, so it shows there
  const questions = ev.tool_input && Array.isArray(ev.tool_input.questions) ? ev.tool_input.questions : [];
  if (!questions.length) return;
  const deadline = Date.now() + Math.max(500, +env.NR_QUESTION_DEADLINE_MS || 30 * 60000), id = crypto.randomUUID();
  const r = String(ev.cwd || ""), root = rootOf(r) || ROOT;
  const card = {id, kind: "question", session: ev.session_id, agent_id: ev.agent_id || "", agent_type: ev.agent_type || "", cwd: ev.cwd, repo: r.slice(root.length + 1).split("/")[0], app: appFor(ev.cwd), questions, expiresAt: Date.now() + QUESTION_LIFE_MS, waitUntil: deadline}; // waitUntil: what the card counts down to
  const j = await awaitCard(card, deadline);
  if (j === null || j === "undecidable" || j === "unreadable") return;
  if (j === "timeout" || j.status === "expired") return pre("deny", W.noAnswer);
  if (j.status === "answered" && j.answers && typeof j.answers === "object") {
    const text = Object.entries(j.answers).map(([q, a]) => `${q} \u2192 ${a}`).join("; ").slice(0, 4000);
    if (text) return pre("deny", W.answered(text));
  }
  if (j.status === "answered" && Number.isInteger(j.row)) return pre("deny", W.answeredRow(j.row)); // it went out as a row while this hook was away: not twice
}

// ---- PermissionDenied (auto mode's classifier blocked a call): post the card and leave. Allow becomes a grant + a GRANT row the watcher prints.
// Fix 0 (#1755): a denial with no verdict ("Classifier unavailable": the classifier did not judge the call, mostly because
// another call in the same response was rewritten after it) posts no card the first time: the harness tells the session to
// retry the call alone, and the retry usually passes. The same call denied that way again within 10 minutes posts its card.
// asks.jsonl 2026-10-20..12-04: 149 of 204 blocked cards had this reason; 65 were allowed, 76 expired unanswered.
// Every denial is one line in STATE/denials.jsonl (t, tool, reason, carded) so the count stays a file to read.
const NO_VERDICT = /^\s*classifier unavailable\b|gave no verdict/i;
const NO_VERDICT_MS = 10 * 60 * 1000;
function denialLog(o) { try { fs.mkdirSync(STATE, {recursive: true}); fs.appendFileSync(path.join(STATE, "denials.jsonl"), JSON.stringify({t: Date.now(), ...o}) + "\n"); } catch {} }
function firstNoVerdict(hash) { // true the first time this exact call is denied without a verdict (stamp per hash, 10 min)
  const dir = path.join(STATE, "no-verdict"), f = path.join(dir, hash.slice(0, 32)), now = Date.now();
  try { if (now - fs.statSync(f).mtimeMs < NO_VERDICT_MS) { fs.unlinkSync(f); return false; } } catch {}
  try {
    fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(f, "");
    for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); try { if (now - fs.statSync(p).mtimeMs > 86400000) fs.unlinkSync(p); } catch {} }
  } catch { return false; } // cannot keep the stamp: post the card as before
  return true;
}
// A worker's refusal (refusal cards): with --retry-cards (the PermissionDenied entry's own flag, timeout 660 s) the hook
// WAITS on the card, as PermissionRequest does: "Worker "<label>" was refused: <command>. Let it retry?" with Retry / Leave
// it. Only the person's Retry through the gated paths (the app's tailnet listener, or the board + the Mac's own dialog)
// makes the bridge store a one-time grant for exactly this session, this worker, this tool and this input (the bridge
// hashes the input itself); then the hook answers retry: true, the worker makes the call again, and that call's
// PreToolUse consumes the grant (proved with Claude Code 2.1.345: a background subagent's refused Bash, retried and
// allowed). retry: true alone grants nothing: without the grant the classifier judges the retry again. No decision path,
// the bridge down, the card unanswered (it ends on the bridge before the hook's own deadline) or Leave it: the refusal
// stands, as before, and the worker's row says "Refused: <command>" (refusedFlag). Without --retry-cards (an older
// settings entry with its 10 s timeout) a worker's refusal is carded and left as the main session's is.
const RETRY_CARDS = process.argv.includes("--retry-cards");
async function permissionDenied(ev) {
  if (!inScope(ev) || ev.tool_name === "AskUserQuestion") return;
  const ai = await aiCheck(ev), worker = okId(String(ev.agent_id || "")) ? String(ev.agent_id) : "";
  if (ai !== "yes") return worker ? refusedFlag(ev, ai === "down" ? "down" : "not-ai") : undefined;
  const reason = String(ev.reason || ""), hash = inputHash(ev.tool_input);
  const skip = NO_VERDICT.test(reason) && firstNoVerdict(crypto.createHash("sha256").update(hash + "|" + String(ev.agent_id || "")).digest("hex"));
  denialLog({tool: String(ev.tool_name || "").slice(0, 80), agent: ev.agent_id ? 1 : 0, reason: reason.slice(0, 200), summary: summaryOf(ev.tool_name, ev.tool_input).slice(0, 120), carded: !skip});
  if (skip) return emit({hookSpecificOutput: {hookEventName: "PermissionDenied", retry: true}}); // Claude Code 2.1.336: tells the model it may retry the call
  const card = {...cardFor(ev, "blocked", {detail: reason.slice(0, 1000), reason: reason.slice(0, 1000)}), input: ev.tool_input && typeof ev.tool_input === "object" ? ev.tool_input : {}, id: crypto.randomUUID()};
  if (!(worker && RETRY_CARDS)) { await bridge("POST", "/v1/asks", {...card, expiresAt: Date.now() + 30 * 60 * 1000}, 5000); return; } // the main session: the grant wakes it through the watcher
  const DEADLINE = Math.max(500, +env.NR_ASK_DEADLINE_MS || 600000), deadline = Date.now() + DEADLINE;
  const j = await awaitCard({...card, wait: true, expiresAt: deadline - Math.min(3000, Math.floor(DEADLINE / 4))}, deadline); // ends on the bridge first: a late Retry is 409, never a grant nobody uses
  if (j === "refused-again") return refusedFlag(ev, "again"); // his Retry did not get it through: the row and a note say so, no card
  if (j === null || j === "undecidable") return refusedFlag(ev, j ? "no-path" : "down");
  if (j === "timeout" || j === "unreadable" || j.status === "expired") return refusedFlag(ev, "timeout");
  if (j.decision === "allow") return emit({hookSpecificOutput: {hookEventName: "PermissionDenied", retry: true}}); // the grant is the bridge's; this only tells the worker it may make the call again
  // Leave it (or the card closed as gone): the refusal stands, and the person already knows
}
// A worker's refusal that stands with no Retry offered or taken: its Work row says "Refused: <tool: masked command>" under
// Needs a look, with why, and the bridge sends one chat note (bridge/agents.mjs, event "refused"). Read-only.
async function refusedFlag(ev, why) {
  const me = String(ev.agent_id || "");
  if (!okId(me)) return;
  try { fs.statSync(path.join(STATE, "auto-agents.off")); return; } catch {}
  await bridge("POST", "/v1/agents/auto", {event: "refused", agentId: me, what: promptWhat(ev.tool_name, ev.tool_input), reason: String(ev.reason || "").slice(0, 200), why}, 1000);
}

// ---- SubagentStop / SessionEnd: the asker is gone, so its open cards close ("gone") instead of waiting out 30 min on the iPad
async function askerStopped(ev) {
  if (!inScope(ev) || !ev.session_id) return;
  const agent = ev.hook_event_name === "SubagentStop" ? String(ev.agent_id || "") : "";
  if (ev.hook_event_name === "SubagentStop" && !agent) return; // without its id the whole session's cards would close
  const reason = ev.hook_event_name === "SessionEnd" ? String(ev.reason || "") : "";
  await bridge("POST", "/v1/asks-gone", {session: ev.session_id, ...(agent ? {agent_id: agent} : {}), ...(reason ? {reason} : {})}, reason || ev.hook_event_name === "SessionEnd" ? 1000 : 2000); // SessionEnd gets ~1.5 s from Claude Code
}

// ---- Agents panel rows (#1610): one event to POST /v1/agents/auto, or nothing. The bridge cleans and checks every
// field again (bridge/agents.mjs agentsAuto); clipping here only keeps the body small.
const AUTO_EVENTS = new Set(["SubagentStart", "SubagentStop", "SessionEnd", "PostToolUseFailure"]);
const SPAWN = new Set(["Agent", "Task"]);
const okId = v => typeof v === "string" && /^[\w.:-]{1,64}$/.test(v);
const ours = ev => AUTO_EVENTS.has(ev.hook_event_name) || !!ev.agent_id || SPAWN.has(ev.tool_name) || ev.tool_name === "SendMessage" || ev.tool_name === "SubagentHandback" || (ev.hook_event_name === "PostToolUse" && bgLikely(ev)) || (ev.hook_event_name === "Stop" && Array.isArray(ev.background_tasks));
// cheap: a Bash told to run in the background or whose result says it went there, a Monitor, a Workflow (an ordinary Bash costs nothing)
const bgLikely = ev => ev.tool_name === "Monitor" || ev.tool_name === "Workflow" || (ev.tool_name === "Bash" && (!!(ev.tool_input && ev.tool_input.run_in_background) || bgWords(ev.tool_response)));
const bgWords = r => typeof r === "string" ? r.includes("background") : !!r && typeof r === "object" && (!!r.backgroundTaskId || [r.stdout, r.output, r.content, r.text, r.message].some(v => typeof v === "string" && v.includes("background")));
const clipB = (s, max) => { let t = String(s == null ? "" : s); if (Buffer.byteLength(t) <= max) return t; t = Buffer.from(t).subarray(0, max - 3).toString("utf8").replace(/\uFFFD+$/, ""); return t + "..."; };
const textOf = v => Array.isArray(v) ? v.map(p => p && typeof p === "object" ? p.text || "" : String(p)).join("\n") : v && typeof v === "object" ? String(v.text || v.content || "") : String(v == null ? "" : v);
// A step in plain words, never the raw input (review R5): Bash's own description, a file under the profile's root (else its
// name alone), a fetched page's host, else "Use <tool>".
function stepOf(tool, input) {
  const i = input && typeof input === "object" ? input : {};
  const one = s => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, 300);
  const where = f => { const s = String(f), r = rootOf(s); return r ? s.slice(r.length + 1) : path.basename(s); };
  const file = i.file_path || i.notebook_path || "";
  if (tool === "Bash") return one(i.description) || "Run a shell command";
  if (tool === "Read") return "Read " + (file ? where(file) : "a file");
  if (/^(Edit|MultiEdit|NotebookEdit)$/.test(tool)) return "Edit " + (file ? where(file) : "a file");
  if (tool === "Write") return "Write " + (file ? where(file) : "a file");
  if (tool === "WebFetch") { let h = ""; try { h = new URL(String(i.url)).host; } catch {} return h ? "Look up " + h : "Look something up online"; }
  if (tool === "WebSearch") return "Search the web";
  if (SPAWN.has(tool)) return ("Start an agent: " + one(i.description)).trim().replace(/:$/, "");
  return "Use " + (String(tool || "").replace(/[^\w.:-]/g, "").slice(0, 80) || "a tool");
}
// A worker's Bash that pushes, opens or merges a PR, or waits on CI (to-do #324): its steps-done row then reads "waiting on
// GitHub's tests", not "finishing up". A command word only (start or after a separator), never words inside a message.
const ciWait = cmd => /(?:^|[\s;&|(])(?:git\s+(?:-C\s+\S+\s+)?push\b|gh\s+pr\s+(?:create|checks|merge)\b|gh\s+run\s+(?:watch|view)\b)/.test(String(cmd || ""));
// at most one step per agent per 20 s; the stamps live in STATE/agent-act/ and old ones are cleared now and then
function stepDue(agentId) {
  const dir = path.join(STATE, "agent-act"), f = path.join(dir, agentId), now = Date.now();
  try { if (now - fs.statSync(f).mtimeMs < 20000) return false; } catch {}
  try {
    fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(f, "");
    if (Math.random() < 0.02) for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); try { if (now - fs.statSync(p).mtimeMs > 86400000) fs.unlinkSync(p); } catch {} }
  } catch {}
  return true;
}
const BG_ID_KEYS = ["backgroundTaskId", "background_task_id", "taskId", "task_id", "shellId", "shell_id", "bash_id", "id"];
const DONE_TASK = /^(completed?|done|failed|killed|stopped|cancell?ed|error|finished)$/i;
// The words Claude Code's tool results use for background work an agent starts (#1784): a Bash it was told to background,
// a Bash it moved there after its timeout (no run_in_background in the input), a Monitor, a background Agent.
const BG_TEXT = /(?:running in background with ID: |moved to the background \(ID: |Monitor started \(task |Async agent launched[^]*?agentId: )([\w-]{1,64})/g;
const bgIdsIn = text => [...String(text || "").matchAll(BG_TEXT)].map(m => m[1]);
// Background work as rows of its own ("Work" panel, docs/plans/2026-12-11-session-bg-tasks.md): every background Bash,
// Monitor or Workflow run any session starts, the main session's included. The output file is where Claude Code writes
// it: TASKS_BASE/<project>/<session>/tasks/<id>.output (the bridge reads its tail and checks the path again). The
// bridge's own watcher (term-watch.sh) is never sent.
const TASKS_BASE = env.NR_HOOK_TASKS_BASE || path.join("/private/tmp", "claude-" + (process.getuid ? process.getuid() : 0));
const WATCHER = /term-watch\.sh/;
const isWatcher = (command, description) => WATCHER.test(String(command || "")) || /\bbridge\b.*\bwatcher\b/i.test(String(description || ""));
// A job that runs the Roundhouse's own plumbing (2026-12-11: "I don't want to see information about this
// system"): the changes poll, the to-do sources poll, the watcher, the bridge CLIs and server, update-bridges.sh, a
// kickstart of a bridge's launch agent, anything under home-bridge/ or a bridge tools/ or bridge/ script (tools/claude-bridge.mjs is the CLI's old name). Sent as
// `system: true` (decided here; the bridge does not re-read the masked `cmd`); the board's Work lane hides these rows unless "Show system jobs" is on.
const SYSTEM_CMD = /changes[-_]poll|todo-sources-poll|term-watch\.sh|nr-watch|(?:^|[\s\/"'])tools\/(?:bridge|claude-bridge|bridge-agent)\.mjs\b|(?:^|[\s\/"'])bridge\/server\.mjs\b|update-bridges\.sh|launchctl\s+kickstart\b.*\b(?:com\.roundhouse\.|com\.nrchat\.|com\.nightroll\.bridge)|\bhome-bridge\/|\bclaude-bridge(?:-wt\/[\w.-]+)?\/(?:tools|bridge)\/[\w.\/-]+\.(?:mjs|sh)\b/;
const SYSTEM_DESC = /\bchanges? poll\b|\bto-?do sources poll\b|\bbridge watcher\b/i;
const isSystemJob = (command, description) => SYSTEM_CMD.test(String(command || "")) || SYSTEM_DESC.test(String(description || ""));
// A job meant to run until stopped is tagged "Service" instead of "Job": tools/service-cmd.mjs (isService) decides from
// the whole command and its description; sent as `service: true`.
// a session that ever started background work (STATE/tasks-seen/<session>): only its Stops send an empty list (which ends rows)
const seenFile = session => path.join(STATE, "tasks-seen", session);
function markSeen(session) {
  const dir = path.join(STATE, "tasks-seen"), now = Date.now();
  try {
    fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(seenFile(session), "");
    if (Math.random() < 0.05) for (const n of fs.readdirSync(dir)) { const p = path.join(dir, n); try { if (now - fs.statSync(p).mtimeMs > 7 * 86400000) fs.unlinkSync(p); } catch {} }
  } catch {}
}
const wasSeen = session => { try { fs.statSync(seenFile(session)); return true; } catch { return false; } };
const BG_TOOLS = new Set(["Bash", "Monitor", "Workflow"]);
const OUT_TEXT = /Output is being written to: (\/\S+?\.output)\b/;
const outOk = (p, id) => typeof p === "string" && p.length < 1000 && p.startsWith(TASKS_BASE + "/") && path.basename(p) === id + ".output" && !p.split("/").includes("..");
// the output file of a task the hook only saw listed: the project folder is the transcript's (projects/<slug>/<session>.jsonl)
function outFor(ev, id) {
  const slug = typeof ev.transcript_path === "string" ? path.basename(path.dirname(ev.transcript_path)) : "";
  if (!slug || !okId(String(ev.session_id || "")) || slug === "." || slug === "..") return "";
  const p = path.join(TASKS_BASE, slug, ev.session_id, "tasks", id + ".output");
  try { return fs.statSync(p).isFile() ? p : ""; } catch { return ""; }
}
// no description (or one that is only the command's text): a plain label (tools/job-label.mjs: "Running tests
// (roundhouse · cistop)", "Waiting for GitHub CI"), else the script's or program's name; never an argument (review R5: arguments may hold a token). The command itself rides along as
// `cmd`, its first line with secrets masked, for the row's opened details only; `auto: true` says the label was made
// here (no description), so the bridge may replace it with a better one later and never replaces a description.
const cmdLabel = c => jobLabel(c);
const cmdOf = c => { const x = jobCommand(c); return x ? {cmd: x} : {}; };
const oneLine = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const taskType = t => { const x = String(t || "").toLowerCase(); return /^monitor/.test(x) ? "monitor" : /workflow/.test(x) ? "workflow" : "shell"; };
// a PostToolUse that started background work: {taskId, type, label, out?} or null
function bgStarted(ev) {
  const tool = ev.tool_name, input = ev.tool_input || {}, raw = ev.tool_response, r = raw && typeof raw === "object" ? raw : {};
  if (!BG_TOOLS.has(tool)) return null;
  const watcher = isWatcher(input.command, input.description);
  const text = typeof raw === "string" ? raw : [r.stdout, r.output, r.content, r.text, r.message].map(textOf).join("\n");
  const key = keys => keys.map(k => r[k]).find(v => okId(String(v == null ? "" : v)));
  let id = null;
  if (tool === "Bash") id = (okId(String(r.backgroundTaskId || "")) && r.backgroundTaskId) || (input.run_in_background ? key(BG_ID_KEYS) : null) || bgIdsIn(text)[0];
  else if (tool === "Monitor") id = bgIdsIn(text)[0] || key(["taskId", "task_id"]);
  else id = key(["taskId", "task_id", "runId", "run_id", "workflowId", "id"]) || (/\b(?:task|run) id:\s*([\w-]{4,64})/i.exec(text) || [])[1]; // a labelled id only, never a word of the text
  if (id == null || !okId(String(id))) return null;
  id = String(id);
  if (watcher) return {taskId: id, ignore: true};
  const named = (isCommandText(input.description, input.command) ? "" : oneLine(input.description, 80)) || (tool === "Workflow" ? oneLine(input.name || input.workflow || input.workflow_name, 80) : "");
  const label = named || (tool !== "Workflow" ? cmdLabel(input.command) : "") || (tool === "Monitor" ? "Monitor" : tool === "Workflow" ? "Workflow" : NO_COMMAND_LABEL); // never "Background command" (2026-12-11)
  const out = [r.backgroundOutputPath, (OUT_TEXT.exec(text) || [])[1]].find(p => outOk(p, id)) || outFor(ev, id);
  const system = isSystemJob(input.command, input.description), service = isService(tool, input.command, input.description);
  return {taskId: id, type: tool === "Monitor" ? "monitor" : tool === "Workflow" ? "workflow" : "shell", label, ...(named ? {} : {auto: true}), ...(tool !== "Workflow" ? cmdOf(input.command) : {}), ...(out ? {out} : {}), ...(system ? {system: true} : {}), ...(service ? {service: true} : {})};
}
// A page's own listener ("live updates for artifact <link>", listed as monitor_ws): opened by the app, not work anybody started.
const isListener = t => [t.type, t.kind].some(x => /^monitor_ws$/i.test(String(x || ""))) || (/^monitor/i.test(String(t.type || "")) && !t.command && /^live updates for artifact\b/i.test(String(t.description || "")));
// Stop / SubagentStop's background_tasks (the whole session's): the tasks other than subagents and the watcher
function tasksListed(ev) {
  if (!Array.isArray(ev.background_tasks)) return null;
  const out = [];
  for (const t of ev.background_tasks.slice(0, 1000)) {
    if (!t || typeof t !== "object" || !okId(String(t.id)) || /agent/i.test(String(t.type || "")) || isWatcher(t.command, t.description)) continue;
    const id = String(t.id), status = oneLine(t.status, 20).toLowerCase();
    const o = outFor(ev, id);
    const named = isCommandText(t.description, t.command) ? "" : oneLine(t.description, 80); // a "description" that is the command is none
    out.push({id, type: taskType(t.type), status, label: named || (taskType(t.type) !== "workflow" ? cmdLabel(t.command) : "") || (taskType(t.type) === "monitor" ? "Monitor" : NO_COMMAND_LABEL), ...(named ? {} : {auto: true}), ...(taskType(t.type) !== "workflow" ? cmdOf(t.command) : {}), ...(o ? {out: o} : {}), ...(isListener(t) ? {listener: true} : {}), ...(isSystemJob(t.command, t.description) ? {system: true} : {}), ...(isService(taskType(t.type) === "monitor" ? "Monitor" : taskType(t.type) === "workflow" ? "Workflow" : "Bash", t.command, t.description) ? {service: true} : {})});
    if (out.length >= 50) { out.capped = true; break; }
  }
  if (ev.background_tasks.length > 1000) out.capped = true;
  return out;
}
// SubagentStop's background_tasks lists the whole session's work with no owner, so the agent's own ids come from its
// transcript (the last 2 MB). Unreadable or missing: null, and the bridge falls back to the ids its bg events gave it.
function ownBgIds(file) {
  if (typeof file !== "string" || !file.endsWith(".jsonl")) return null;
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, n = Math.min(size, 2 * 1024 * 1024), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    const ids = [];
    for (const line of buf.toString("utf8").split("\n")) {
      if (!line.includes("tool_result")) continue;
      let e; try { e = JSON.parse(line); } catch { continue; }
      const parts = e && e.message && Array.isArray(e.message.content) ? e.message.content : [];
      for (const p of parts) if (p && p.type === "tool_result") for (const id of bgIdsIn(textOf(p.content))) if (!ids.includes(id)) ids.push(id);
    }
    return ids.slice(-50);
  } catch { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
}
// Where a stopping agent worked (#2001): {repo, branch, worktree} when its cwd is a linked git worktree (an agent's own;
// the main checkout says nothing about one agent), else null. git with an argument list, no shell, 400 ms at most (the
// SubagentStop budget: slow or odd means no place, never a wait; SIGKILL at the cap, so a git that ignores SIGTERM cannot
// hold the hook past it). The bridge checks every value's shape again.
const GIT_PLACE_MS = +env.NR_GIT_PLACE_MS > 0 ? +env.NR_GIT_PLACE_MS : 400;
function gitPlace(dir) {
  if (typeof dir !== "string" || !rootOf(dir)) return null;
  let r; try { r = spawnSync("git", ["--no-optional-locks", "-C", dir, "rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "--abbrev-ref", "HEAD"], {encoding: "utf8", timeout: GIT_PLACE_MS, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"], env: {...env, GIT_TERMINAL_PROMPT: "0"}}); } catch { return null; }
  if (!r || r.status !== 0 || r.error) return null;
  const [top, gitDir, common, head] = String(r.stdout || "").split("\n").map(x => x.trim());
  if (!top || !gitDir || !common || path.resolve(gitDir) === path.resolve(common)) return null;
  const out = {worktree: top.slice(0, 300), repo: path.basename(path.basename(common) === ".git" ? path.dirname(common) : common.replace(/\.git$/, "")).slice(0, 100)};
  if (head && head !== "HEAD") out.branch = head.slice(0, 200);
  return out;
}
// Where a worker will work, from its brief (#2009; to-do #400): the first "Worktree:" / "Worktrees:" line in the first
// 8 KB that names an absolute path, with "Branch: <name>" (or "(branch <name>") on the same line or the next or previous
// one. Briefs seen: "Worktree: X Branch: Y", "Worktree: `X`.", "Worktrees: X (branch Y from origin/main) and, only if
// needed, Z", "Worktree: an old worktree X exists ...: remove it ..., then create Z on branch Y". The worktree is the path
// after "create"/"make"/"new" when the line has one (the old one is only removed), else the first path; every path the
// line names goes as `worktrees` too, so a worker ticking from any of them finds its row (agents.mjs placeRow). Only
// these fields leave here; the bridge checks them again (agents.mjs agentLinks). The repo is the main checkout's folder
// name when <worktree>/.git is a linked worktree's file (a stat and one small read of a plain file, no git call: the hook
// runs on every tool call); a worktree not made yet gets its repo at the stop.
const PLACE_RX = {worktree: /^\/[A-Za-z0-9._\/-]{1,299}$/, branch: /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,199}$/, repo: /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,99}$/};
const placeOk = (k, v) => PLACE_RX[k].test(v) && !v.split("/").includes("..") && !/\.\.|\/\/|^-/.test(v);
const fieldIn = (line, word) => { const m = new RegExp("\\b" + word + ":\\s*[`'\"]?([^\\s`'\"]+)", "i").exec(line); return m ? m[1].replace(/[.,;:)\]]+$/, "") : ""; };
const BRANCH_STOP = new Set(["from", "of", "on", "the", "a", "an", "name", "is", "off", "per", "to"]);
const branchIn = line => {
  const f = fieldIn(line, "Branch");
  if (f) return f;
  const m = /\(\s*(?:on\s+)?branch\s+[`'"]?([A-Za-z0-9_][A-Za-z0-9._\/-]*)|\bon\s+branch\s+[`'"]?([A-Za-z0-9_][A-Za-z0-9._\/-]*)/i.exec(line || "");
  const v = m ? (m[1] || m[2]).replace(/[.,;:)\]]+$/, "") : "";
  return v && !BRANCH_STOP.has(v.toLowerCase()) ? v : "";
};
// The absolute paths a "Worktree:" line names after its label, in order, each whole word checked (a word with $( or ..
// is none); null when the line has no such label.
function worktreeLinePaths(line) {
  const m = /\bworktrees?:/i.exec(line);
  if (!m) return null;
  const rest = line.slice(m.index + m[0].length), out = [];
  const rx = /(^|[\s(`'"])(\/[^\s`'"()]*)/g;
  for (let x; (x = rx.exec(rest));) {
    const p = x[2].replace(/[.,;:\]]+$/, "");
    if (/(?:^|\s)-C\s*$/.test(rest.slice(0, x.index + x[1].length))) continue; // git -C <main checkout>: where a command runs, not the worktree
    if (placeOk("worktree", p) && !out.some(o => o.p === p)) out.push({p, at: x.index});
  }
  return {rest, paths: out};
}
function briefPlace(prompt) {
  if (typeof prompt !== "string" || !/orktrees?:/i.test(prompt)) return null;
  const lines = prompt.slice(0, 8192).split("\n");
  for (let i = 0; i < lines.length; i++) {
    const found = worktreeLinePaths(lines[i]);
    if (!found || !found.paths.length) continue; // prose before the line ("the worktree: see below") does not hide it
    const made = found.paths.filter(o => /\b(?:create|creating|make|new|add|then use)\b[^/]*$/i.test(found.rest.slice(0, o.at + 1).split(/[,;]\s*(?=then\b)/i).pop().slice(-60)));
    const worktree = (made.length ? made[made.length - 1] : found.paths[0]).p;
    const branch = [lines[i], lines[i + 1], lines[i - 1]].map(l => l == null ? "" : branchIn(l)).find(Boolean) || "";
    const all = found.paths.map(o => o.p).slice(0, 4);
    const out = {worktree, ...(branch && placeOk("branch", branch) ? {branch} : {}), ...(all.length > 1 ? {worktrees: all} : {})};
    if (rootOf(worktree)) {
      try {
        const file = path.join(worktree, ".git"), st = fs.statSync(file);
        if (!st.isFile() || st.size > 4096) throw 0; // a small plain file only: a folder is a main checkout, a pipe or a device would hold the hook
        const g = fs.readFileSync(file, "utf8").slice(0, 1000);
        const m = /^gitdir:\s*(\/\S+?)\/\.git\/worktrees\/[^\/\s]+\s*$/.exec(g), repo = m ? path.basename(m[1]) : "";
        if (repo && placeOk("repo", repo)) out.repo = repo;
      } catch {}
    }
    return out;
  }
  return null;
}
// A worker's own Bash that makes a worktree (to-do #400: a brief may name none, or a template like <repo>-wt/x): the
// path of each `git [-C dir] worktree add [options] <path>` in the command, made absolute against -C or the cwd, and the
// -b/-B branch. Plain text, nothing runs. null when the command has none (or the path is not a clean absolute one).
const WT_ADD_VALUE = new Set(["-b", "-B", "--reason", "--orphan"]);
function worktreeAdd(cmd, cwd) {
  const s = String(cmd || "");
  if (!/worktree\s+add\b/.test(s)) return null;
  for (const seg of s.split(/&&|\|\||;|\n|\|/)) {
    const w = seg.trim().split(/\s+/).map(x => x.replace(/^["']|["']$/g, ""));
    if (w[0] === "cd" && w[1]) { cwd = /[$`~*?]/.test(w[1]) ? "" : path.isAbsolute(w[1]) ? w[1] : typeof cwd === "string" && path.isAbsolute(cwd) ? path.resolve(cwd, w[1]) : ""; continue; } // cd <dir> && git worktree add <rel>
    const g = w.indexOf("git"), wt = w.indexOf("worktree");
    if (g < 0 || wt < g || w[wt + 1] !== "add") continue;
    let dir = "";
    for (let k = g + 1; k < wt; k++) if (w[k] === "-C" && w[k + 1]) dir = w[++k];
    let branch = "", target = "";
    for (let k = wt + 2; k < w.length; k++) {
      const x = w[k];
      if (WT_ADD_VALUE.has(x)) { if (x === "-b" || x === "-B") branch = w[k + 1] || ""; k++; continue; }
      if (x.startsWith("-")) continue;
      target = x; break;
    }
    if (!target || /[$`*?~]/.test(target) || /[$`]/.test(dir)) continue;
    const base = dir ? (path.isAbsolute(dir) ? dir : typeof cwd === "string" && path.isAbsolute(cwd) ? path.resolve(cwd, dir) : "") : typeof cwd === "string" ? cwd : "";
    const abs = path.isAbsolute(target) ? path.resolve(target) : base && path.isAbsolute(base) ? path.resolve(base, target) : "";
    if (!abs || !placeOk("worktree", abs)) continue;
    return {worktree: abs, ...(branch && placeOk("branch", branch) ? {branch} : {})};
  }
  return null;
}
// A worker's own tick (to-do #400): `--agent-step <worktree|.|--self> <n> [--undo]` in its Bash. The hook knows which
// agent runs it, so the bridge ticks that agent's row whatever path it names (a path no row has was the bug). A row id
// instead of a path is left to the CLI (it may be another row). Each is {n, undo?, path?, self?}. self (to-do #737):
// --self names no path, so the bridge ticks this agent's row wherever the command ran, and notes the call: the CLI's own
// request is matched to it, which is the only way the bridge learns which agent a --self comes from.
// Every tick in the command is found (to-do #819): after `cd x &&`, `;`, a pipe, a heredoc that has ended, or several
// in one command. Before, only the first was noted and anything after a heredoc was not read at all, so the CLI's own
// request for the others found no note and was refused.
// A heredoc's text is data (a test file naming the command ticked its writer: to-do #439): its lines are dropped, up to
// the line that ends it, and the command is read on from there. One that never ends drops the rest. `<<<` is no heredoc.
function noHeredoc(cmd) {
  const out = [], lines = String(cmd || "").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i], ends = [];
    for (const m of line.matchAll(/(<<<?)(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/g)) if (m[1] === "<<") ends.push({word: m[3] || m[4] || m[5], tabs: m[2] === "-"});
    out.push(line);
    for (const e of ends) { i++; while (i < lines.length && (e.tabs ? lines[i].replace(/^\t+/, "") : lines[i]) !== e.word) i++; }
    if (ends.length && i < lines.length) out.push(lines[i].replace(/^.*$/, "")); // the ending line itself: what follows it on later lines is command again
  }
  return out.join("\n");
}
const TICKS_MAX = 20;
// A loop over the step numbers (roundhouse#463): a worker that finished several steps together ticks them with
// `for n in 1 2 3; do node .../bridge.mjs --agent-step --self $n; done`. The hook read no number there, so nothing was
// noted and every one of the CLI's requests was refused (every such worker on the work bridge, 2026-12-21/22). A loop
// whose words are written out (numbers, {a..b}, $(seq [a] b)) and whose body ticks with its variable is read as its
// ticks, one per number, in order; any other word in the list leaves the loop unread (the CLI still refuses it).
const LOOP_RX = /\bfor\s+([A-Za-z_]\w*)\s+in\s+([^;\n]*?)\s*(?:;|\n)\s*do\b([^]*?)\bdone\b/g;
function loopWords(list) {
  const out = [], s = list.trim(), seq = /^(?:\$\(|`)\s*seq\s+(\d{1,3})(?:\s+(\d{1,3}))?\s*(?:\)|`)$/.exec(s);
  const range = (a, b) => { if (!(a >= 1 && b >= a && b - a < TICKS_MAX)) return false; for (let k = a; k <= b; k++) out.push(k); return true; };
  if (seq) return range(seq[2] == null ? 1 : +seq[1], seq[2] == null ? +seq[1] : +seq[2]) ? out : null;
  for (const w of s.split(/\s+/)) {
    const r = /^\{(\d{1,3})\.\.(\d{1,3})\}$/.exec(w);
    if (r) { if (!range(+r[1], +r[2])) return null; } else if (/^["']?\d{1,3}["']?$/.test(w)) out.push(+w.replace(/["']/g, "")); else return null;
  }
  return out.length && out.length <= TICKS_MAX ? out : null;
}
function loopsRead(text) {
  return text.replace(LOOP_RX, (whole, v, list, body) => {
    const use = new RegExp(`"?\\$(?:${v}\\b|\\{${v}\\})"?`, "g");
    if (!new RegExp(`--agent-step\\b[^;&|\\n]*\\$\\{?${v}\\b`).test(body)) return whole;
    const words = loopWords(list);
    return words ? words.map(n => body.replace(use, String(n))).join("\n") : whole;
  });
}
function stepTicks(cmd, cwd) {
  const text = loopsRead(noHeredoc(cmd)), found = [];
  // `--agent-step <where> <n> ...`, or the flag after the number (`--agent-step <n> [--undo] --self`)
  for (const m of text.matchAll(/--agent-step\s+(?:(--self|\.|\.\/|\/[^\s;&|'"`]*|["'](\/[^"']*)["'])\s+#?(\d{1,3})\b([^;&|\n]*)|#?(\d{1,3})\s+((?:--undo\s+)?--self\b[^;&|\n]*))/g)) {
    const late = m[5] != null, n = +(late ? m[5] : m[3]), rest = late ? m[6] : m[4];
    if (!(n >= 1)) continue;
    const raw = late ? "--self" : m[2] || m[1], self = raw === "--self" || /(^|\s)--self\b/.test(rest || "");
    const p = raw === "--self" || raw === "." || raw === "./" ? (typeof cwd === "string" ? cwd : "") : raw;
    const abs = p && path.isAbsolute(p) ? path.resolve(p) : "";
    found.push({n, ...(/(^|\s)--undo\b/.test(rest || "") ? {undo: true} : {}), ...(abs && placeOk("worktree", abs) ? {path: abs} : {}), ...(self ? {self: true} : {})});
    if (found.length >= TICKS_MAX) break;
  }
  return found;
}
// `--agent-steps ... --self` in a worker's Bash (to-do #737): only that this agent makes the call; the CLI sends the list.
const stepsSelf = cmd => /--agent-steps\s(?:[^\n]*\s)?--self(?=\s|$)/.test(noHeredoc(cmd));
// Which Agent call made this subagent, and its description: Claude Code writes them beside the agent's transcript
// (agent-<id>.meta.json, {toolUseId, description}) a moment after the first SubagentStart, so the agent's own tool calls
// (and the start of a RESUMED agent, whose spawn note is long gone: to-do #990) can name their spawn and label exactly.
// {} for none.
function metaOf(ev) {
  try {
    const me = String(ev.agent_id || ""), at = typeof ev.agent_transcript_path === "string" && /\.jsonl$/.test(ev.agent_transcript_path) ? ev.agent_transcript_path.replace(/\.jsonl$/, ".meta.json")
      : typeof ev.transcript_path === "string" && /\.jsonl$/.test(ev.transcript_path) && okId(me) ? (/^agent-/.test(path.basename(ev.transcript_path)) ? path.join(path.dirname(ev.transcript_path), "agent-" + me + ".meta.json") : path.join(ev.transcript_path.replace(/\.jsonl$/, ""), "subagents", "agent-" + me + ".meta.json")) : "";
    if (!at || fs.statSync(at).size > 16384) return {};
    const j = JSON.parse(fs.readFileSync(at, "utf8")) || {}, d = typeof j.description === "string" ? j.description.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    return {...(okId(j.toolUseId) ? {toolUseId: j.toolUseId} : {}), ...(d ? {description: d} : {})};
  } catch { return {}; }
}
// The worker's result block, read from the WHOLE hand-back before the text is clipped (the block is the end of the
// message: clipping first lost it on a long report). Only on a delivered report.
const resultOf = v => { const r = reportResult(textOf(v)); return r ? {result: r} : {}; };
// The event's body, or null for none.
function agentEvent(ev) {
  const e = ev.hook_event_name, tool = ev.tool_name, input = ev.tool_input || {}, me = okId(ev.agent_id) ? ev.agent_id : "", session = okId(ev.session_id) ? ev.session_id : "";
  const cwd = rootOf(ev.cwd) ? {cwd: ev.cwd} : {}; // the bridge counts the files changed in it since (unsaved files, #1702); it checks the folder again
  if (e === "SubagentStart") return me && {event: "start", session, agentId: me, agentType: String(ev.agent_type || "").slice(0, 40), app: appFor(ev.cwd), ...cwd, ...metaOf(ev)};
  if (e === "SubagentStop") {
    if (!me) return null;
    const tasks = Array.isArray(ev.background_tasks) ? ev.background_tasks : [];
    const own = ownBgIds(ev.agent_transcript_path);
    const place = gitPlace(ev.cwd);
    const listed = tasksListed(ev), sendList = listed && (listed.length || (session && wasSeen(session)));
    return {event: "stop", agentId: me, inFlight: tasks.filter(t => t && okId(String(t.id)) && !DONE_TASK.test(String(t.status || ""))).map(t => String(t.id)).slice(0, 50), ...(own ? {own} : {}), ...cwd, ...(place || {}), ...(sendList && session ? {session, tasks: listed, ...(listed.capped ? {capped: true} : {})} : {})};
  }
  if (e === "Stop") { const listed = tasksListed(ev); if (listed && listed.length && session) markSeen(session); return session && listed && (listed.length || wasSeen(session)) && {event: "tasks", session, tasks: listed, ...(listed.capped ? {capped: true} : {})}; }
  if (e === "SessionEnd") return session && {event: "session-end", session, reason: String(ev.reason || "").slice(0, 40)};
  if (e === "PostToolUseFailure") return SPAWN.has(tool) && okId(ev.tool_use_id) && {event: "failed", toolUseId: ev.tool_use_id, error: String(ev.error || "").slice(0, 300)};
  if (e === "PreToolUse") {
    if (SPAWN.has(tool)) return session && okId(ev.tool_use_id) && !badDescription(tool, input) && !untickedBrief(input.prompt) && !aloneTickBrief(input.prompt) && !uiMissing(input) && !spawnGate(ev, input).deny && {event: "spawn", session, toolUseId: ev.tool_use_id, description: String(input.description || "").replace(/\s+/g, " ").trim().slice(0, 80), model: String(input.model || "").slice(0, 40), agentType: String(input.subagent_type || "").slice(0, 40), prompt: clipB(input.prompt, 8192), ...(me ? {parent: me} : {}), ...(briefPlace(input.prompt) || {}), ...(briefTodos(input.prompt, {goal: !me}) ? {todos: briefTodos(input.prompt, {goal: !me})} : {}), ...(briefSteps(input.prompt) ? {steps: briefSteps(input.prompt)} : {}), ...(briefStory(input.prompt) ? {story: briefStory(input.prompt)} : {}), ...(briefPart(input.prompt) ? {part: briefPart(input.prompt)} : {})}; // the brief's numbered list: the row's steps (to-do #301); its "Story:" line: the row's story (story #282)
    if (!me) return null;
    if (tool === "SubagentHandback") return {event: "handback", agentId: me, phase: "pre", text: clipB(textOf(input.message), 8192)};
    if (tool !== "Bash" && !stepDue(me)) return null;
    // an edited file under the tree names the checkout the agent works in (a subagent's cwd is its session's, capture 2026-12-03)
    const file = /^(Edit|MultiEdit|Write|NotebookEdit)$/.test(tool) ? String(input.file_path || input.notebook_path || "") : "";
    const made = metaOf(ev), own = bashPlaceStep(tool, input, ev.cwd);
    return {event: "activity", agentId: me, what: stepOf(tool, input), ...(file && rootOf(path.resolve(file)) ? {file: path.resolve(file).slice(0, 1000)} : {}), ...(tool === "Bash" && ciWait(input.command) ? {ci: true} : {}), ...own, ...((own.step || own.stepsSelf) && session ? {session} : {}), ...(tool === "Bash" && okId(ev.tool_use_id) ? {callId: ev.tool_use_id, ...(input.run_in_background === true ? {callBg: true} : {})} : {}), ...made}; // callId (to-do #1104): this very Bash call. A ticking one's note ends with it (its PostToolUse); any new Bash ends this agent's earlier ones (a tool call runs alone)
  }
  if (e === "PostToolUse") {
    const r = ev.tool_response && typeof ev.tool_response === "object" ? ev.tool_response : {};
    if (SPAWN.has(tool)) return okId(r.agentId) && {event: "launched", agentId: r.agentId, toolUseId: okId(ev.tool_use_id) ? ev.tool_use_id : "", status: String(r.status || "").slice(0, 40), resolvedModel: String(r.resolvedModel || "").slice(0, 60), ...(r.status === "completed" ? {content: clipB(textOf(r.content), 8192), ...resultOf(r.content)} : {})};
    if (tool === "SendMessage") {
      const text = clipB(textOf(input.message != null ? input.message : input.text != null ? input.text : input.content), 4000);
      const to = [input.to, input.recipient, input.agent_id, input.agentId, input.target].find(okId);
      if (me) return {event: "message", agentId: me, from: "agent", text};
      return to && {event: "message", agentId: to, from: "main", text};
    }
    if (tool === "SubagentHandback") return me && r.success !== false && {event: "handback", agentId: me, phase: "post", text: clipB(textOf(input.message), 8192), ...resultOf(input.message)}; // only a delivered report (code review F1)
    // background work (#1784 for a subagent's; any session's since the Work panel): a run_in_background Bash, a Bash moved
    // to the background after its timeout, a Monitor, a Workflow run. With agentId the bridge also keeps it on the agent's row.
    // a worker's Bash that ticked with --self has ended (to-do #1104): its noted call ends with it, so a later --self from
    // another agent of the session (a worker's own subagent, say) can never be matched to it. One moved to the
    // background keeps its note (its tick may still come); the task event below says so.
    const tick = tool === "Bash" && me && okId(ev.tool_use_id) && (stepTicks(input.command, ev.cwd).length || stepsSelf(input.command));
    if (BG_TOOLS.has(tool)) { const t = bgStarted(ev); if (tick && !(t && !t.ignore)) return {event: "call-end", agentId: me, callId: ev.tool_use_id, ...(session ? {session} : {})}; if (t && session && !t.ignore) markSeen(session); return t && session && {event: "task", session, ...t, ...(me && !t.ignore ? {agentId: me} : {}), ...(tick && !t.ignore ? {callBg: ev.tool_use_id} : {})}; }
  }
  return null;
}
// A worker's Bash that makes a worktree or ticks a step (to-do #400): {place?, step?} for its activity event.
function bashPlaceStep(tool, input, cwd) {
  if (tool !== "Bash") return {};
  const place = worktreeAdd(input.command, cwd), [step, ...more] = stepTicks(input.command, cwd); // the first as `step` (as before), the others as `moreSteps`
  return {...(place ? {place} : {}), ...(step ? {step} : {}), ...(more.length ? {moreSteps: more} : {}), ...(stepsSelf(input.command) ? {stepsSelf: true} : {})};
}
// The Claude Code process of this session: the hook's parent, but only when <config dir>/sessions/<ppid>.json names the
// session (Claude Code writes one per running session). Else 0: the bridge then never ends rows on this session's pid.
function claudePid(session, ppid = process.ppid, dir = configDir()) {
  if (!session || !(ppid > 1)) return 0;
  try { const j = JSON.parse(fs.readFileSync(path.join(dir, "sessions", ppid + ".json"), "utf8")); return j && j.sessionId === session && +j.pid === ppid ? ppid : 0; } catch { return 0; }
}
// Starts the post (or does nothing) and answers its promise. Cheapest checks first (review R9).
function agentRows(ev) {
  if (!ours(ev) || !inScope(ev)) return null;
  try { fs.statSync(path.join(STATE, "auto-agents.off")); return null; } catch {}
  let body = agentEvent(ev);
  // the worker's next event after a terminal permission prompt clears its flag (promptFlag): one stat per subagent event.
  // The stamp goes only once the bridge took the clear (a refused or lost post leaves it for the next event).
  const me = okId(ev.agent_id) ? ev.agent_id : "", ends = !!me && ev.hook_event_name !== "PermissionRequest" && promptEnds(ev, me);
  if (ends) body = body ? {...body, promptOff: me} : {event: "prompt", agentId: me, clear: true};
  if (!body) return null;
  if (body.event !== "activity" && ev.session_id) { body.pid = claudePid(ev.session_id); body.pidSession = ev.session_id; } // pid 0: not confirmed, the bridge forgets any old pid of this session // the Work reconcile's "session alive" (docs/plans/2026-12-11-work-reconcile.md)
  const sent = bridge("POST", "/v1/agents/auto", body, AUTO_EVENTS.has(ev.hook_event_name) || ends || body.step || body.stepsSelf || body.event === "call-end" ? 1000 : 500); // any answer, 404 and 429 included, is dropped
  return ends ? sent.then(r => { if (r && r.status >= 200 && r.status < 300) try { fs.unlinkSync(promptStamp(me)); } catch {} }) : sent;
}

// ---- step 0a capture (#1610, review R8): a file switch, not an env var. Prints nothing; never into a repo.
function capture(ev) {
  try {
    let st; try { st = fs.statSync(path.join(STATE, "hook-capture")); } catch { return; }
    if (Date.now() - st.mtimeMs > 30 * 60 * 1000) return;
    const dir = path.join(STATE, "hook-capture.d");
    fs.mkdirSync(dir, {recursive: true});
    const n = fs.readdirSync(dir).length;
    if (n >= 300) return;
    const cut = v => typeof v === "string" ? v.slice(0, 200) : Array.isArray(v) ? v.slice(0, 50).map(cut) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v;
    const word = s => String(s || "none").replace(/[^\w-]/g, "").slice(0, 40) || "none";
    fs.writeFileSync(path.join(dir, `${String(n + 1).padStart(3, "0")}-${Date.now()}-${process.pid}-${word(ev.hook_event_name)}-${word(ev.tool_name)}.json`), JSON.stringify(cut(ev), null, 1));
  } catch {}
}

// ---- the ear guard (story #362; the rules: tools/ear-guard.mjs). Its own entries (Stop and StopFailure, async +
// asyncRewake, timeout 24 h: tools/hook-entries.mjs) run `bridge-hook.mjs --ear-guard` in the background. It waits while
// the registered session's watcher runs and exits 2 (which wakes the idle session with the restart) once the watcher has
// been dead 2 min. One guard per state folder (<state>/ear-guard.lock "pid session"): the newest turn end's replaces the
// older one, but only after it has checked it is the registered AI's. Exit 0 (silent) in every other case.
const GUARD_LOCK = () => path.join(STATE, "ear-guard.lock"), GUARD_STATE = () => path.join(STATE, "ear-guard.json");
const envMsOr = (k, d) => +env[k] > 0 ? +env[k] : d;
const procCommand = pid => { const r = spawnSync("ps", ["-p", String(pid), "-o", "command="], {encoding: "utf8", timeout: 3000}); return r.error ? null : String(r.stdout || ""); };
const alivePid = pid => { try { process.kill(pid, 0); return true; } catch (e) { return !!(e && e.code === "EPERM"); } };
function guardTake(session) { // write ours (temp file + rename), then stop the older guard (only a live --ear-guard process)
  let old = 0; try { old = parseInt(fs.readFileSync(GUARD_LOCK(), "utf8").trim().split(/\s+/)[0], 10); } catch {}
  const tmp = GUARD_LOCK() + "." + process.pid;
  try { fs.writeFileSync(tmp, `${process.pid} ${session}\n`); fs.renameSync(tmp, GUARD_LOCK()); } catch { try { fs.unlinkSync(tmp); } catch {} return false; }
  // the old one sees the lock is no longer its own at its next look, before any wake; the kill only saves its wait
  try { if (old > 0 && old !== process.pid && alivePid(old) && /--ear-guard/.test(procCommand(old) || "")) process.kill(old, "SIGTERM"); } catch {}
  return true;
}
const guardOurs = () => { try { return parseInt(fs.readFileSync(GUARD_LOCK(), "utf8").trim().split(/\s+/)[0], 10) === process.pid; } catch { return false; } };
const guardLoad = session => { let raw = null; try { raw = JSON.parse(fs.readFileSync(GUARD_STATE(), "utf8")); } catch {} return EG.stateFor(raw, session); };
const guardSave = st => { try { const tmp = GUARD_STATE() + "." + process.pid; fs.writeFileSync(tmp, JSON.stringify(st)); fs.renameSync(tmp, GUARD_STATE()); } catch {} };
async function earGuard(ev) {
  if (!inScope(ev) || ev.agent_id || !ev.session_id || STOP_MODE === "off") return 0;
  const cfg = {...EG.EAR_GUARD, deadMs: envMsOr("NR_EAR_GUARD_DEAD_MS", EG.EAR_GUARD.deadMs), backoffMs: envMsOr("NR_EAR_GUARD_BACKOFF_MS", EG.EAR_GUARD.backoffMs), resetMs: envMsOr("NR_EAR_GUARD_RESET_MS", EG.EAR_GUARD.resetMs), lifeMs: envMsOr("NR_EAR_GUARD_LIFE_MS", EG.EAR_GUARD.lifeMs)};
  const POLL = envMsOr("NR_EAR_GUARD_POLL_MS", 15000), session = ev.session_id, claude = process.ppid, end = Date.now() + cfg.lifeMs;
  // only the registered AI's guard runs (a worker's or another session's turn end must not stop it); a bridge that is
  // restarting gets a minute to answer
  let s = null;
  for (let i = 0; i < 5 && !s; i++) { const r = await bridge("GET", "/v1/ai-session", null, 3000); s = r && r.status === 200 ? r.json : null; if (!s) await sleep(POLL); }
  if (!s || s.session !== session) return 0;
  process.on("SIGTERM", () => process.exit(0));
  if (!guardTake(session)) return 0;
  let st = EG.settle(guardLoad(session), ev.hook_event_name);
  guardSave(st);
  let seenDead = 0;
  while (Date.now() < end) {
    await sleep(POLL);
    if (!guardOurs() || !(claude > 1 && alivePid(claude))) return 0; // a newer guard took over, or this Claude Code is gone
    const r = await bridge("GET", "/v1/ai-session", null, 3000);
    s = r && r.status === 200 ? r.json : null;
    if (!s) continue; // the bridge is restarting or unreachable: nothing to judge
    if (s.session !== session) return 0;
    const now = Date.now(), w = s.watcher || {};
    if (earOffFile() || refusedRecently()) { seenDead = 0; continue; } // he is at the terminal, or a start was refused (the Stop guard's rule)
    const alive = !!(s.earParked || w.alive || watcherProc(session));
    if (st.check) { st = EG.look(st, alive); guardSave(st); } // the woken turn ran: did it restart the watcher?
    if (alive) {
      seenDead = 0;
      if ((st.tries || st.fails || st.gaveUp || st.pending) && w.since && now - w.since >= cfg.resetMs) { st = EG.freshState(session); guardSave(st); }
      continue;
    }
    if (!seenDead) seenDead = now;
    const deadSince = +w.downSince > 0 ? Math.min(+w.downSince, now) : seenDead;
    const act = EG.decide({st, now, deadSince, idle: EG.idleOf(s.hook, now, cfg, +s.earDeliveredAt || 0), cfg});
    if (act !== "wait" && !guardOurs()) return 0; // a newer guard took over meanwhile: it decides
    if (act === "giveup") {
      st = {...st, gaveUp: true}; guardSave(st);
      await bridge("POST", "/v1/ai-session/rewake", {session, deadSince, attempt: st.tries, max: cfg.tries, gaveUp: true}, 3000);
      return 0;
    }
    if (act !== "wake") continue;
    st = EG.woke(st, now); guardSave(st);
    await bridge("POST", "/v1/ai-session/rewake", {session, deadSince, attempt: st.tries + 1, max: cfg.tries}, 3000);
    process.stderr.write(EG.wakeText({deadFor: now - deadSince, attempt: st.tries + 1, max: cfg.tries, restart: restartText(ev)}));
    return 2;
  }
  return 0;
}

// ---- decision recall (story #493, tools/recall.mjs, docs/plans/2026-12-23-decision-recall.md). Every spawn that passed
// the guards leaves a marker in <state>/recall/pending/ (a main-session spawn: its "Past decisions" block, maybe empty; a
// worker's helper: empty); the new agent's SubagentStart claims it and, when it holds a block, adds it to the agent's
// context (additionalContext: the brief itself is never rewritten). A failed spawn drops its marker. Any error: nothing.
const recallLib = () => import("./recall.mjs");
async function recallPark(ev, input) {
  try {
    if (!okId(ev.session_id) || !okId(ev.tool_use_id)) return;
    const R = await recallLib();
    R.prepare(STATE, {session: ev.session_id, toolUseId: ev.tool_use_id, prompt: String(input.prompt || ""), description: String(input.description || ""), worker: !ev.agent_id, url: BRIDGE});
  } catch {}
}
async function recallSpawnFailed(ev) {
  try { if (SPAWN.has(ev.tool_name) && okId(ev.session_id) && okId(ev.tool_use_id) && fs.existsSync(path.join(STATE, "recall", "pending"))) (await recallLib()).dropMarker(STATE, {session: ev.session_id, toolUseId: ev.tool_use_id}); } catch {}
}
async function subagentStart(ev) {
  try {
    if (!inScope(ev) || !okId(ev.agent_id) || !okId(ev.session_id) || !fs.existsSync(path.join(STATE, "recall", "pending"))) return;
    const R = await recallLib();
    let r = R.claim(STATE, {session: ev.session_id, toolUseId: metaOf(ev).toolUseId || ""});
    for (let i = 0; r.ambiguous && i < 10; i++) { await sleep(100); const id = metaOf(ev).toolUseId; if (id) r = R.claim(STATE, {session: ev.session_id, toolUseId: id}); } // two spawns at once: wait for meta.json to name ours, else nothing
    if (!r.text) return;
    R.logHandover(STATE, {agentId: ev.agent_id, toolUseId: r.toolUseId || "", text: r.text});
    emit({hookSpecificOutput: {hookEventName: "SubagentStart", additionalContext: r.text}});
  } catch {}
}

const HANDLERS = {SessionStart: sessionStart, SubagentStart: subagentStart, PostToolUseFailure: recallSpawnFailed, PreToolUse: preToolUse, PermissionRequest: permissionRequest, PermissionDenied: permissionDenied, SubagentStop: askerStopped, SessionEnd: askerStopped, PostToolUse: toolTurn, UserPromptSubmit: toolTurn, Stop: stopGuard};
const HEARTBEAT = new Set(["PreToolUse", "PostToolUse", "UserPromptSubmit", "Stop", "StopFailure"]); // StopFailure (story #362): a turn that ended on an API error is idle too, so the ear guard may wake it
process.on("uncaughtException", () => process.exit(0));
process.on("unhandledRejection", () => process.exit(0));
if (process.argv.includes("--ear-guard")) { // the background ear guard (story #362): nothing else runs in this entry
  let code = 0;
  try { code = await earGuard(JSON.parse(fs.readFileSync(0, "utf8") || "{}")); } catch { code = 0; }
  process.exit(code);
}
if (process.argv.includes("--wait")) { // the long question entry: nothing else (the * entry already beats, captures and posts agent rows)
  try { await questionWait(JSON.parse(fs.readFileSync(0, "utf8") || "{}")); } catch {}
  process.exit(0);
}
try {
  const ev = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
  capture(ev);
  let up = true, beat = null;
  if (HEARTBEAT.has(ev.hook_event_name) && inScope(ev) && ev.session_id) { beat = await bridge("POST", "/v1/ai-session/heartbeat", {session: ev.session_id, event: ev.hook_event_name, pid: process.ppid, ...(ev.agent_id ? {agent: true} : {})}, 800); up = !!beat; } // busy-vs-deaf evidence (the bridge ignores any session but the AI; a subagent's beat proves only the process)
  const auto = up ? agentRows(ev) : null; // a bridge that just failed the heartbeat costs nothing more
  const h = HANDLERS[ev.hook_event_name];
  await Promise.all([auto, h ? h(ev, beat) : null]);
} catch {}
process.exit(0);
