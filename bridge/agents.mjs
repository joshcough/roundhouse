// bridge/agents.mjs — the Agents list (#1503, #1610): what the Claude sessions' subagents are doing, for the apps'
// Agents panel. Two writers, one store:
//   - automatic rows (#1610): tools/bridge-hook.mjs forwards Claude Code's subagent hook events (spawn, start,
//     launched, failed, activity, message, handback, bg, stop, session-end) → POST /v1/agents/auto → agentsAuto. The
//     row id is the Claude agent id. No AI is in the loop.
//   - hand-made rows and overrides: the main session's CLI (--agent-start / -msg / -status / -done / -paused /
//     -resumed / -label / -link) → POST /v1/agents → agentsApply. A hand-set status, label or state wins (see below).
//   - progress (#1786): a long batch job (every N64 song, every rip) reports after each item — the CLI's
//     --agent-progress <id> <done> <total> "<last item>" [--unit songs], nr/bin/nr-progress, or POST /v1/agents
//     {id, event:"progress", done, total, item?, unit?}. The row keeps {done, total, item, unit, at}; it counts as a sign
//     of life (lastAt, and a quiet row wakes), so a row with fresh progress is never "May be stuck". A running row with
//     progress shows "37 of 120 songs · last: <item> · {last-ago}" and show.bar {done, total} (the panels' thin bar).
//     30 minutes with no progress makes even a hand-made row quiet: a dead batch job does not read "Working" forever.
// Both routes are taken only from a process on this Mac that is not a web page (server.mjs localCallerError). The apps
// read GET /v1/agents[?since=rev].
//
// agents.json: {last, agents: [row], young: [row], spawns: [note], made: [time]}. A row is
//   {id, label, model, app?, state, startedAt, endedAt?, brief, status?, statusAt?, report?, pending?, pendingAt?,
//    messages, rev, touched?, handLabel?, aka?,                                         (hand-made / overrides)
//    auto?, session?, agentType?, parent?, toolUseId?, turns?, lastAt?, stateAt?, act?: {text, at}, quietAt?,
//    stopBy?, hb?: "pre"|"post", bg?: [taskId]}                                         (automatic)
//   {ask?: {id, kind, what, expiresAt}, ship?: {state: "pending"|"installed", text, at}, unsaved?: {n, repo},
//    seenAt?, dirty?: {<repo folder>: [path]}, grp?}                                      (what the panel shows, #1702)
//   {progress?: {done, total, item, unit, at}}                                           (a batch job's count, #1786)
//   {steps?: [{text, at?}]}                         a worker's ordered steps (to-do #301): the brief's numbered list (the hook
//                                                   parses it at the spawn; an --agent-start brief here) or --agent-steps;
//                                                   --agent-step <id> <n> [--undo] ticks one (at = when). Served as
//                                                   steps: [{text, done, missed?}]; a live row shows "Step k of N" and show.bar.
//                                                   missed: true on an unticked step of a row in state done (msgs
//                                                   #761-#762): the board marks it "not reported", never an empty circle.
//                                                   Honest progress (to-dos #313, #324): a row whose last tick (or start) is
//                                                   AGENT_TICK_LATE_MS old while the hook still sees its tool calls shows
//                                                   "Working · active {last-ago} · step k of N checked off {tick} ago" (or
//                                                   "· no steps checked off yet"; to-do #364: no "tick" on screen; to-do #532:
//                                                   the last activity leads, the old tick is the second part), never a
//                                                   frozen "Step 1 of 5"; served tickAt (the newest tick) fills {tick}. All
//                                                   steps ticked but no report yet: "Steps done · finishing up", or "Steps
//                                                   done · waiting on GitHub's tests" once the hook saw it push, open a PR or
//                                                   wait on CI (activity {ci: true} → store ciAt); the bar is {done: N, total:
//                                                   N, open: true} (drawn grey, never full green). Green "Done" only on its
//                                                   report. Store-only: ciAt, tq (the sweep's last late | quiet flags, so time
//                                                   alone bumps rev).
//                                                   Quiet (to-do #532): an automatic working row with no activity (lastAt) for
//                                                   AGENT_STALL_SILENT_MS reads "Working · quiet for {last} · ..." in orange,
//                                                   until the sweep's stall turns it into "Stuck: ...". Only then: a stale tick
//                                                   with recent activity is never a warning.
//   {sentBack?: {at, why}, pastRuns?: [{endedAt, steps}]}  a send-back (issue #434, agentsSendBack): why the coordinator
//                                                   sent a finished worker back, and its earlier runs' steps
//   {images?: [{id, w, h, at}]}                   pictures it made (#1653, to-do #20): --agent-image <id> <png>, the newest
//                                                   AGENT_IMAGES_MAX; ids are the note store's (POST /v1/images), served by GET /v1/images/<id>
// What a row SHOWS is decided here, once, for both clients (#1702 to #1704): agentShow answers
//   show: {group: look|working|idle|finished, kind, tone: green|orange|red|grey, line, step, bar?: {done, total}, rank?}
// rank (Working rows only, #1836): the clients sort Working by it, then by start as before. 0 = a working row with a step
// in the last AGENT_ACTIVE_MS (green dot), 1 = waiting on its tests or background work (hourglass) or a working row gone
// still, 2 = grey (waiting on its report, quiet). Anti-bounce: a row takes a new rank only after it has held for
// AGENT_RANK_HOLD_MS (the store's `rk`: {t: rank served, n?: the new one, at?: since when}; agentsSweep moves it).
// and every served row carries it, with lastAt (its last event), stateAt and quietAt. `line` is the sentence; the
// clients fill its time tokens, which tick: {last-ago} ("just now", "2m ago": since lastAt), {last} ("42m": since
// lastAt), {state} (since stateAt), {when} (the finish: "Today 14:05"), {ship} (ship.at, the same way), {stall} (the clock
// of stall.since, "14:05": served as `stall: {reason, since}`). `step` false =
// the row's status line would only repeat the sentence. A client that reads no `show` keeps its old words.
// Thin bridge M1 (docs/plans/2026-12-22-thin-m1-agent-rows.md): the case (group, kind) is decided here; its words (tone,
// line, step, bar), the taps (`actions`) and the request line are views/agents.mjs. Every row is served with `say`, the
// case and the facts its words need, and the board words it itself; `show` is still served for the other clients.
// Hand signals (the main session's CLI): state `queued` (--agent-queued: held back, not started) and `ship`
// (--agent-ship pending|installed|none: whether a finished builder's work is on his device). Joined by the bridge:
// `ask` (an open permission card of this agent, server.mjs askJoin) and `unsaved` (git status at the start and at the
// stop, agentsDirtyStart/Stop). `seenAt`: he tapped Seen on a row that needed a look (agentsSeen; no AGENT ACTION row).
// Pause/resume (#1586) and Stop (story #151): the panel's button asks (POST /v1/agents/<id>/action, the approver's device
// only; Stop also from the board, POST /v1/agents/<id>/wrong {stop: true}, his own tap only); agentsRequest
// marks `pending` ("pause" | "resume" | "stop"; a lapsed one becomes `lapsed`, served as `request` until the next tap or state) and the bridge queues an AGENT ACTION row for the main session, which decides and
// sets the state itself (--agent-paused / --agent-resumed); any state the main session sets clears `pending`. Automatic
// events never set `pending` or `paused` (review R2); an automatic move to done/failed/stopped clears `pending`.
// Every change stamps the row with rev = ++last, so ?since=N answers only what changed after N. Bounded: 50 live rows
// (at most 30 automatic), 20 young automatic rows (under the young time, 10 s by default, not listed), 20 spawn notes (10 min), brief and report 8 KB
// each, 30 messages per row (the newest), 4000 characters each.
// Finished rows (done, failed, stopped) are never dropped (#1644: "I like looking at the results"). Each carries
// finishedAt (when it last entered a finished state). The newest 100 stay in agents.json; older ones move to
// agents-finished.jsonl beside it (appended by agentsSave, read only for GET /v1/agents?finished=1 pages), so the file
// every request reads stays small. A short helper that ended inside its young time was never listed and still is not.
import fs from "node:fs";
import path from "node:path";
import {execFile} from "node:child_process";
import os from "node:os";
import {timerSeconds, jobCommand, jobLabel, isCommandText, isBadLabel, taskOutputOf, NO_COMMAND_LABEL} from "../tools/job-label.mjs";
import {USER_NAME, USER_REF, cap} from "./user-name.mjs";
import {reportResult, reportProblem, resultHashes, resultBranch} from "../tools/report-result.mjs";
import {briefSteps, STEPS_MAX, STEP_TEXT_MAX} from "../tools/brief-steps.mjs";
import {storyRef} from "./stories-store.mjs";
import {PROMPT_WHY, REFUSED_WHY, agentWords, lockLine as lockWords, agentActionsOf, requestFits as fitsState, jobStops, canSeen, requestLine, requestKnown, REQUEST_LAPSE_MIN} from "../views/agents.mjs";

export const AGENTS_MAX = 50;            // live rows (running, waiting, paused); finished rows are not counted
export const AGENTS_AUTO_MAX = 30;        // live untouched automatic rows inside the 50
export const AGENTS_FINISHED_HOT = 100;   // finished rows kept in agents.json; older ones move to the archive file
export const AGENTS_PAGE_MAX = 200;       // rows in one ?finished=1 page
export const AGENTS_YOUNG_MAX = 20;       // automatic rows younger than agentYoungMs(), kept apart and not listed
// How long a new automatic row stays unlisted (to-do #517): the bridge setting "Show new agents and jobs after"
// (bridge/settings.mjs agentShowAfter, default 10 s, 0 = at once). The bridge sets it at start and when it is saved.
export const AGENT_YOUNG_MS = 10 * 1000;
let youngMs = AGENT_YOUNG_MS;
export const agentYoungMs = () => youngMs;
export function agentYoungMsSet(ms) { const n = Number(ms); youngMs = Number.isFinite(n) && n >= 0 ? n : AGENT_YOUNG_MS; return youngMs; }
// When the next young row is due to be listed (ms since the epoch), or null when none waits: the bridge sweeps then, so
// a row shows after the setting's time, not at the next minute's sweep.
export function agentsYoungDue(box) {
  let t = null;
  for (const a of (box && box.young) || []) if (!a.unlisted) { const d = (a.startedAt || 0) + youngMs; if (t === null || d < t) t = d; }
  return t;
}
export const AGENT_SPAWNS_MAX = 20;
export const AGENT_SPAWN_MS = 10 * 60 * 1000;
export const AGENT_NEW_PER_MIN = 20;      // new automatic rows a minute
export const AGENT_QUIET_MS = 30 * 60 * 1000;
export const AGENT_MSGS_MAX = 30;
export const AGENT_TEXT_MAX = 8 * 1024;   // brief, report: bytes (UTF-8)
export const AGENT_MSG_MAX = 4000;        // one message: characters
export const AGENT_BG_MAX = 50;
export const AGENT_STATES = ["running", "waiting", "queued", "paused", "done", "failed", "stopped"];
const HAND_STATES = ["running", "queued", "paused", "done", "failed", "stopped"]; // what the CLI may set; `waiting` is automatic only
export const AGENT_SHIP_STATES = ["pending", "installed", "none"];
export const AGENT_LOOK_MS = 24 * 60 * 60 * 1000; // a row that needs a look and gets none moves to Finished by itself
export const AGENT_ACTIVE_MS = 3 * 60 * 1000;  // Working's top tier: a working row with a step this recent (#1836)
export const AGENT_RANK_HOLD_MS = 20 * 1000;
export const AGENT_TICK_LATE_MS = 5 * 60 * 1000; // a steps row with no tick this long, still active, says so (to-do #313)   // a Working row changes tier only after its new one has held this long
export const AGENT_DIRTY_MAX = 200;       // changed paths kept per folder at an agent's start
export const AGENT_DIRTY_REPOS = 4;       // folders watched per agent
const SESSION_ENDED = "Its session ended";
export const WHY = {asked: "asked by " + USER_NAME, session: "session closed", gone: "process gone", user: "closed by " + USER_NAME, parent: "parent finished", quiet: "no sign of life", error: "ended with an error", owner: "owner ended", again: "ended earlier", idle: "its task ended, then idle", wt: "worktree gone", never: "never started, no sign of life", interrupted: "its run was interrupted"}; // a row's `ended` reasons set by the reconcile and the board
export const AGENT_ACTIONS = ["pause", "resume", "stop"]; // stop (story #151): a running, waiting or paused agent; the main session stops it
export const AGENT_EVENTS = ["start", "msg", "status", "done", "upsert", "update", "link", "link-change", "progress", "image", "steps", "step"];
export const AGENT_IMAGES_MAX = 12;        // pictures kept per row (the newest)
export const AGENT_PROGRESS_MAX = 10_000_000; // done and total: whole numbers up to this
export const AGENT_AUTO_EVENTS = ["spawn", "start", "launched", "failed", "activity", "message", "handback", "bg", "stop", "session-end", "task", "tasks", "prompt", "refused", "call-end"];
// ---- a worker waiting on the terminal's permission prompt (no card could be posted: not the registered AI, or no
// decision path). The hook sends {event: "prompt", agentId, what, key} (tools/bridge-hook.mjs promptFlag); the row keeps
// `prompt: {what, key, at, why?, noted?}`, shows under Needs a look (kind "prompt", orange) until the agent's own next event
// (PROMPT_CLEARS below, or the hook's `promptOff` / {clear: true}). agentsPromptNotes hands the bridge one chat note per
// prompt once it has waited AGENT_PROMPT_NOTE_MS (one answered at the terminal at once makes no noise); the same key
// again is the same prompt. Read-only: nothing here decides a prompt. Store-only `key` and `noted` are never served.
export const AGENT_PROMPT_MAX = 200;           // characters of "<tool>: <masked command>"
export const AGENT_PROMPT_NOTE_MS = 30 * 1000; // a prompt still open this long gets its chat note
const PROMPT_KEY = /^[0-9a-f]{32}$/;
// Why the prompt is at the terminal and not a card (the hook's `why`; anything else is dropped): "no-path" the bridge takes
// no decisions (no BRIDGE_DECIDE_ADDR, no --mac-confirm), "down" the bridge was unreachable or refused the card, "not-ai" the session is not the registered
// AI's, "timeout" the worker's card went unanswered and the prompt fell back to the terminal. Words: PROMPT_WHY (views/agents.mjs).
export {PROMPT_WHY, REFUSED_WHY};
// ---- stalled (to-do #176, msgs 302/303: a builder sat on an unanswered git-commit prompt, was ended 'parent
// finished' by the reconcile and left Work; nobody noticed for 2 h). A state machine, decided from facts by code, never
// by an AI and never from a worker's words. For a live agent row (running or waiting, not a job):
//   working ──prompt or card──▶ waiting-permission ──open ≥ AGENT_STALL_PROMPT_MS──▶ stalled (waiting-permission)
//   working ──no hook event, hand step, progress or commit for AGENT_STALL_SILENT_MS──▶ stalled (silent)
//   stalled ──the row's next real event (agentsAuto, agentsApply, a new commit)──▶ working (or waiting-permission)
//   any ──done, failed or stopped (a real end)──▶ finished; a stall never ends a row and never leaves Work.
// agentStallOf is the pure rule; agentsStalls (from the bridge's sweep) stores it as `stall: {reason, what?, since, at}`
// and answers the rows that just turned stalled, so the server writes one STALLED watcher line per stall.
// An open permission (a.prompt, a.ask) also keeps the row from being ended by inference: the reconcile's 'parent
// finished' / quiet rules skip it, and a lost card turns into the terminal prompt it fell back to (never just vanishes).
// What may reopen a finished row (to-do #187), and nothing else: a hand --agent-resumed (agentsApply, any finished row), and
// the agent's own tool call (activity: a PreToolUse) on a row an event ended (never one ended by hand or on the board).
// Never a late SubagentStart, Stop, SubagentStop, hand-back, prompt, session end, task list or a 'killed' notice.
export const REOPENS = ["activity"];
export const AGENT_STALL_PROMPT_MS = 10 * 60 * 1000;
// Stuck (to-do #405, msgs 578-581: a worker sat 3 h on a wait for a CI run its PR no longer needed): 20 minutes with no
// sign of life (no hook event, tick, hand step, progress, commit, and no new output from its own jobs) puts the row under
// Needs a look as "Stuck: <the last thing it did>, <how long>"; a job (not a service or Monitor) the same after 20 minutes
// with no new output (an output file that only repeats its last lines is no new output). Its to-do says so too
// (todos.mjs workCheck: work.st "stuck", still started).
export const AGENT_STALL_SILENT_MS = 20 * 60 * 1000;
export const AGENT_STUCK_MS = AGENT_STALL_SILENT_MS;
// A running automatic agent row (not a job; a waiting one waits on its own tests, quiet by design) whose own last
// activity (lastAt: hook events, ticks, hand steps) is AGENT_STALL_SILENT_MS old: its Working line says "quiet for
// {last}" in orange (to-do #532). Pure, from the row alone.
// A new commit in its worktree (a.commit, agentsStalls' facts; issue #435) is activity too.
export const activityQuiet = (a, now = Date.now()) => !!(a && a.state === "running" && (a.auto || a.aka) && !a.task && +a.lastAt > 0 && now - Math.max(+a.lastAt, a.commit ? +a.commit.at || 0 : 0) >= AGENT_STALL_SILENT_MS);
export const STALL_REASONS = ["waiting-permission", "silent"];
// ---- a worker's call refused by auto mode's classifier that stands (refusal cards: no card could be offered, it went
// unanswered, or the bridge was down). The hook sends {event: "refused", agentId, what, reason, why} (tools/bridge-hook.mjs
// refusedFlag); the row keeps `refused: {what, reason, why, at}` and shows "Refused: <what>" under Needs a look (kind
// "refused", orange) until the worker goes on (unrefuse) or finishes, another refusal replaces it, or a day passes. The bridge sends one chat note
// per refusal. Read-only: nothing here retries or grants anything. The person's Retry is a card's, never this row's.
// ---- background work as rows (the Work panel, docs/plans/2026-12-11-session-bg-tasks.md): a background Bash, Monitor or
// Workflow run that any session starts (the main session's included) is a row of its own, id = Claude Code's task id,
// `task: {type: shell|monitor|workflow, out?, exit?, tail?, mtime?, tailAt?}` (store fields; `worker`, `tail` and `exit`
// are served, `out` never). Made by the hook's `task` event (PostToolUse) or the Stop / SubagentStop `background_tasks`
// list (`tasks`); ended by that list's status, by the output file's last line `[exited with code N]` (agentsTasksPoll,
// from agentsSweep), by its session ending, by AGENT_TASK_GONE_MS off the list with no new output, or by
// AGENT_TASK_STALE_MS with no sign of life, by the agent that started it finishing (agentsSweep: 'parent finished'), or by
// the reconcile ('process gone'). (To-do #1054: no "may be stuck" by usual time; the Work check judges a job's own deadline.)
// The same young rule as agents: a job that ends inside the young time is never listed.
export const AGENT_TASK_TYPES = ["shell", "monitor", "workflow"];
export const AGENT_TASKS_MAX = 20;          // live task rows listed (their own cap: jobs never crowd out agents)
export const AGENT_TASK_TAIL_LINES = 5;
export const AGENT_TASK_TAIL_BYTES = 4096;  // read from the end of the output file, never more
export const AGENT_TASK_POLL_MS = 10 * 1000;  // a row's output file is read at most this often
export const AGENT_TASK_REV_MS = 30 * 1000;   // new output bumps the row's rev at most this often
export const AGENT_TASK_STALE_MS = 6 * 60 * 60 * 1000;
export const AGENT_TASK_GONE_MS = 10 * 60 * 1000; // off the session's list and no new output this long: ended
// A job with no parent link whose owner (the agent whose own background work it is: its `bg` list, from the hook's bg
// events and the ids its transcript names) has finished, and that has shown nothing of its own (output, first seen) for
// this long since: ended 'owner ended' (msg 213: seven "Wait for final loaded proof" rows, made from the main
// session's Stop list hours after their worker reported, sat running with no parent). Its process is not killed.
export const AGENT_TASK_OWNER_QUIET_MS = 20 * 60 * 1000;
export const AGENT_OWNER_ENDED_MAX = 500; // box.ownerEnded entries kept (the newest)
// box.jobsEnded {<task id>: finish time} (store-only, to-do #187): the jobs moved to the archive. A job id that ended once
// never comes back as a new row: a wait loop still running after its worker's row ended was listed again by the main
// session's next Stop list, with no parent, every time its old row left agents.json (three times for one job).
export const AGENT_JOBS_ENDED_MAX = 1000;
const AGENT_TASK_GRACE_MS = 30 * 1000;
const TASK_IGNORE_MAX = 50;
// A pause/resume request lapses after this long (review 2026-12-03, F3): a lost AGENT ACTION row would otherwise leave the
// button dead forever. A lapsed one is not shown and not confirmable, and the next tap queues a fresh row.
export const AGENT_PENDING_MS = REQUEST_LAPSE_MIN * 60 * 1000;
const pendingLive = (a, now) => !!a.pending && now - (+a.pendingAt || 0) < AGENT_PENDING_MS;

// The longest UTF-8 prefix of s within max bytes, never splitting a character; a cut one ends in "…".
export function clipBytes(s, max) {
  const str = String(s == null ? "" : s);
  if (Buffer.byteLength(str) <= max) return str;
  let out = "", used = 0;
  for (const ch of str) { const n = Buffer.byteLength(ch); if (used + n > max - 3) break; out += ch; used += n; }
  return out + "…";
}
const clip = (s, n) => { const a = [...String(s == null ? "" : s)]; return a.length > n ? a.slice(0, n - 1).join("") + "…" : a.join(""); };
const cleanId = v => String(v == null ? "" : v).trim().replace(/[^\w.:-]/g, "").slice(0, 64);
// A folder path given as a row id (to-do #1287): cleanId would strip its slashes into a "label" like
// Userssomeonedevrepo-wtsome-branch. Refused instead: no row is ever named from a path.
export const isPathId = v => /[\/\\]|^~/.test(String(v == null ? "" : v).trim());
const ID_RE = /^[\w.:-]{1,64}$/;
// A steps list from a body or a brief (to-do #301): each a one-line text, at most STEPS_MAX. Ticks of a step whose text
// is unchanged at the same place are kept.
const stepsOf = (list, old = []) => list.map(t => cleanText(t, STEP_TEXT_MAX, true)).filter(Boolean).slice(0, STEPS_MAX).map((text, i) => old[i] && old[i].text === text && old[i].at ? {text, at: old[i].at} : {text});

// Agent-written text is shown on his iPad (review R5): C0/C1 controls (newline kept in multi-line fields, a tab becomes a
// space), U+2028/2029, the bidi controls and the zero-width characters go; oneLine also folds every whitespace run into one
// space. max counts characters, or bytes when given as {bytes: n}. Also gone (code review F8): the soft hyphen, the Arabic
// letter mark, the invisible operators and deprecated format controls, and the tag block (invisible to the user, readable to a
// model). Built from code points so no escape in this file can be mangled.
const STRIP_RANGES = [[0x00, 0x09], [0x0B, 0x1F], [0x7F, 0x9F], [0xAD, 0xAD], [0x61C, 0x61C], [0x200B, 0x200F], [0x2028, 0x202E], [0x2060, 0x2064], [0x2066, 0x206F], [0xFEFF, 0xFEFF], [0xE0000, 0xE007F]];
const cp = n => String.fromCharCode(92) + "u{" + n.toString(16) + "}";
const STRIP = new RegExp("[" + STRIP_RANGES.map(([a, b]) => a === b ? cp(a) : cp(a) + "-" + cp(b)).join("") + "]", "gu");
export function cleanText(s, max, oneLine = false) {
  let t = String(s == null ? "" : s).replace(/\t/g, " ").replace(/\r\n?/g, "\n");
  if (oneLine) t = t.replace(/[\s\u2028\u2029]+/g, " ");
  t = t.replace(STRIP, "").trim();
  return max && typeof max === "object" ? clipBytes(t, max.bytes) : max ? clip(t, max) : t;
}

export const AGENT_FINISHED_STATES = ["done", "failed", "stopped"];
const finished = a => AGENT_FINISHED_STATES.includes(a.state);
// When a finished row finished. A row from before finishedAt existed takes its last update time (backfill).
export const finishTime = a => +a.finishedAt || +a.endedAt || +a.stateAt || +a.lastAt || +a.startedAt || 0;
// Keeps finishedAt in step with the state: set on entering a finished state (kept while it moves between finished
// states), cleared when the row is live again.
function stampFinish(a, now) {
  if (!finished(a)) delete a.finishedAt;
  else if (!a.finishedAt) a.finishedAt = now;
}

export const agentsArchivePath = file => file.replace(/\.json$/, "") + "-finished.jsonl";
export function agentsLoad(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (j && Array.isArray(j.agents)) {
      for (const a of j.agents) if (finished(a) && !a.finishedAt) a.finishedAt = finishTime(a); // backfill (#1644)
      return {last: +j.last || 0, agents: j.agents, young: Array.isArray(j.young) ? j.young : [], spawns: Array.isArray(j.spawns) ? j.spawns : [], made: Array.isArray(j.made) ? j.made : [], archived: +j.archived || 0, ...(j.sessions && typeof j.sessions === "object" && !Array.isArray(j.sessions) ? {sessions: j.sessions} : {}), ...(j.ownerEnded && typeof j.ownerEnded === "object" && !Array.isArray(j.ownerEnded) ? {ownerEnded: j.ownerEnded} : {}), ...(j.jobsEnded && typeof j.jobsEnded === "object" && !Array.isArray(j.jobsEnded) ? {jobsEnded: j.jobsEnded} : {}), ...(Array.isArray(j.calls) ? {calls: j.calls} : {}), ...(typeof j.mainSession === "string" && j.mainSession ? {mainSession: j.mainSession} : {})}; // mainSession: after a restart the main session's own jobs were "started by another Claude" (to-do #3324)
    }
  } catch (err) { /* none yet */ }
  return {last: 0, agents: [], young: [], spawns: [], made: [], archived: 0};
}
// Rows moved out of the hot list are appended to the archive first, then agents.json is written without them: a crash in
// between leaves a row in both (the page reader keeps one), never in neither.
export function agentsSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const out = box.toArchive || [];
  delete box.toArchive;
  if (out.length) fs.appendFileSync(agentsArchivePath(file), out.map(a => JSON.stringify(a)).join("\n") + "\n");
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1));
  fs.renameSync(tmp, file);
}
// The archived rows, oldest first; a bad line is skipped.
export function agentsArchiveRead(file) {
  let t = "";
  try { t = fs.readFileSync(agentsArchivePath(file), "utf8"); } catch (err) { return []; }
  const rows = [];
  for (const line of t.split("\n")) { if (!line.trim()) continue; try { const a = JSON.parse(line); if (a && a.id) rows.push(a); } catch (err) { /* a torn line */ } }
  return rows;
}
// Moves finished rows past the newest AGENTS_FINISHED_HOT out of the hot list (into box.toArchive, written by
// agentsSave). Answers whether any moved.
function archiveOld(box) {
  const done = box.agents.filter(finished).sort((a, b) => finishTime(b) - finishTime(a));
  if (done.length <= AGENTS_FINISHED_HOT) return false;
  const old = new Set(done.slice(AGENTS_FINISHED_HOT));
  box.agents = box.agents.filter(a => !old.has(a));
  for (const a of old) if (a.task) a.task = {type: a.task.type, ...(a.task.exit != null ? {exit: a.task.exit} : {})}; // a job's output does not go into the archive
  // box.ownerEnded {<agent id or one of its bg task ids>: finish time} (store-only): an archived agent still owns its jobs
  const m = box.ownerEnded && typeof box.ownerEnded === "object" ? box.ownerEnded : {};
  for (const a of old) if (!a.task) for (const id of [a.id, a.aka, ...(Array.isArray(a.bg) ? a.bg : [])]) if (id && ID_RE.test(String(id))) { delete m[id]; m[id] = finishTime(a); }
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - AGENT_OWNER_ENDED_MAX))) delete m[k];
  if (keys.length) box.ownerEnded = m;
  jobsEndedAdd(box, [...old].filter(a => a.task).map(a => [a.id, finishTime(a)]));
  box.toArchive = [...(box.toArchive || []), ...old];
  box.archived = (+box.archived || 0) + old.size;
  return true;
}
function jobsEndedAdd(box, pairs) {
  if (!pairs.length) return false;
  const m = box.jobsEnded && typeof box.jobsEnded === "object" ? box.jobsEnded : {};
  for (const [id, t] of pairs) if (ID_RE.test(String(id))) { delete m[id]; m[id] = +t || 0; }
  const keys = Object.keys(m);
  for (const k of keys.slice(0, Math.max(0, keys.length - AGENT_JOBS_ENDED_MAX))) delete m[k];
  box.jobsEnded = m;
  return true;
}
const jobEndedBefore = (box, id) => !!(box.jobsEnded && Object.hasOwn(box.jobsEnded, id));
const ensure = box => { box.young = box.young || []; box.spawns = box.spawns || []; box.made = box.made || []; box.calls = box.calls || []; return box; };

// Running, waiting and paused first (the newest start first), then the finished ones, the newest finish first (#1644).
const live = a => a.state === "running" || a.state === "waiting" || a.state === "paused" || a.state === "queued";
export const agentsOrder = list => [...list].sort((a, b) => live(b) - live(a) || (live(a) ? (b.startedAt || 0) - (a.startedAt || 0) : finishTime(b) - finishTime(a)));
const autoUntouched = a => a.auto && !a.touched && !a.task; // task rows have their own cap (AGENT_TASKS_MAX)

class AgentError extends Error { constructor(m, code = 400) { super(m); this.code = code; } }

// ---- where an agent's work is (#2001): repo, branch, worktree, change (a Changes row id), commits, fromMsg. A person who
// opens the row can go straight to the branch, the folder and the MR. Every value is checked by charset and length (the
// same shapes as a to-do's `from`, todos.mjs) and is only ever shown or matched, never run. Forge text never lands here:
// `change` is the Changes row's id; the clients join its ref, title and url from GET /v1/changes.
export const AGENT_COMMITS_MAX = 20;
export const AGENT_LINK_KEYS = ["repo", "branch", "worktree", "change", "commits", "fromMsg", "story"]; // story (docs/stories.md): the story a hand-made row works on, "owner/repo#12"; the shape only is checked
const LINK_RX = {
  repo: /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,99}$/,
  branch: /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,199}$/,
  worktree: /^\/[A-Za-z0-9._\/-]{1,299}$/,
  change: /^[A-Za-z0-9._!#\/-]{1,80}$/,
  commit: /^[0-9a-f]{7,40}$/,
};
const dotted = s => s.split("/").some(x => x === "..") || /\.\.|\/\/|^-/.test(s);
// The link fields a body gives: {key: value} for each given one (null = clear it; commits: a list, added to the row's).
// Throws 400 naming the first bad field, never echoing more than 80 characters of it.
export function agentLinks(b) {
  const out = {};
  const given = k => Object.prototype.hasOwnProperty.call(b, k) && b[k] !== undefined;
  for (const k of ["repo", "branch", "worktree", "change"]) {
    if (!given(k)) continue;
    if (b[k] === null || b[k] === "" || b[k] === "none") { out[k] = null; continue; }
    const v = String(b[k]).trim();
    if (!LINK_RX[k].test(v) || (k !== "change" ? dotted(v) : /^-/.test(v) || v.includes(".."))) throw new AgentError(k + " is not a " + k + ": " + JSON.stringify(v.slice(0, 80)));
    out[k] = v;
  }
  if (given("commits")) {
    if (b.commits === null || b.commits === "") out.commits = null;
    else {
      const items = (Array.isArray(b.commits) ? b.commits : String(b.commits).split(",")).map(x => String(x).trim().toLowerCase()).filter(Boolean);
      if (items.length > AGENT_COMMITS_MAX) throw new AgentError("at most " + AGENT_COMMITS_MAX + " commits");
      for (const v of items) if (!LINK_RX.commit.test(v)) throw new AgentError("commits has a bad entry: " + JSON.stringify(v.slice(0, 80)) + " (a commit hash, 7 to 40 hex)");
      out.commits = items;
    }
  }
  if (given("story")) {
    if (b.story === null || b.story === "" || b.story === "none") out.story = null;
    else { const ref = storyRef(b.story); if (!ref) throw new AgentError("story is a story's reference (owner/repo#12): " + JSON.stringify(String(b.story).slice(0, 80))); out.story = ref; }
  }
  if (given("fromMsg")) {
    if (b.fromMsg === null || b.fromMsg === "") out.fromMsg = null;
    else { const n = String(b.fromMsg).trim().replace(/^#/, ""); if (!/^\d{1,9}$/.test(n) || +n < 1) throw new AgentError("fromMsg is a message number"); out.fromMsg = +n; }
  }
  return out;
}
// Puts agentLinks' answer on a row: commits are added (the newest AGENT_COMMITS_MAX kept, no repeats); null clears.
// Answers whether anything changed.
function setLinks(a, l) {
  let changed = false;
  for (const [k, v] of Object.entries(l)) {
    if (k === "story") { delete a.storyAuto; if (v == null) a.storyOff = true; else delete a.storyOff; } // a story set (or cleared: storyOff) by hand is the row's own (story #282)
    if (v == null) { if (a[k] != null) { delete a[k]; changed = true; } continue; }
    const next = k === "commits" ? [...(a.commits || []).filter(x => !v.includes(x)), ...v].slice(-AGENT_COMMITS_MAX) : v;
    if (JSON.stringify(a[k]) !== JSON.stringify(next)) { a[k] = next; changed = true; }
  }
  return changed;
}
// The one change for a row, or null (#2001, never a guess): the Changes row whose `agent` is this row (its own id or the
// Claude agent id it took), else the one whose source branch is the row's branch in the same repo (a forge path
// "Org/roundhouse" matches the folder "roundhouse"): a draft or open one, and a merged or closed one only when no
// open one has that branch. Two or more candidates at either step: none.
export function agentChangeFor(a, changes) {
  if (!a || !Array.isArray(changes)) return null;
  const ids = [a.id, a.aka].filter(Boolean);
  const own = changes.filter(c => c && c.agent && ids.includes(c.agent));
  if (own.length) return own.length === 1 ? own[0] : null;
  if (!a.branch) return null;
  const repoOk = c => !a.repo || !c.repo || c.repo === a.repo || c.repo.endsWith("/" + a.repo) || a.repo.endsWith("/" + c.repo);
  const hits = changes.filter(c => c && c.source === a.branch && c.source !== c.target && repoOk(c));
  const open = hits.filter(c => c.state === "draft" || c.state === "open"); // an open change first (should-fix 10): a branch reused after a merge
  const pick = open.length ? open : hits;
  return pick.length === 1 ? pick[0] : null;
}
// The links a delivered report's result block names (instructions-to-code plan, item 2: the coordinator no longer
// copies them by hand): its commits (added), its branch and repo (only on a row with no branch, never after --branch none),
// and its change (only on a row with none, never after a hand "none", and only one that the Changes list holds:
// resultChange). Each field is checked alone (agentLinks), so one bad field drops only itself. Answers whether the row changed.
export function agentReportLinks(a, res, changes = null) {
  if (!a || !res) return false;
  let changed = false;
  const one = (k, v) => { try { const l = agentLinks({[k]: v}); if (l[k] != null && setLinks(a, l)) changed = true; } catch (err) { /* a bad field is dropped alone */ } };
  const hashes = resultHashes(res);
  if (hashes.length) one("commits", hashes);
  const rb = resultBranch(res);
  if (rb && !a.branch && !a.placeOff) { one("branch", rb.branch); if (rb.repo && !a.repo) one("repo", rb.repo); }
  if (res.change && !a.change && !a.changeOff) { const c = resultChange(res.change, changes, a); if (c) { one("change", c.id); if (a.change === c.id) delete a.changeOff; } }
  return changed;
}
// The Changes row a report's `change` names, or null (never a guess): the row with that id, else the one with that url,
// else the one whose number it ends with ("#12", "repo#12", ".../pull/12") in the repo it names (or the agent's repo).
export function resultChange(text, changes, a = {}) {
  const t = String(text || "").trim();
  if (!t || !Array.isArray(changes)) return null;
  const byId = changes.find(c => c && c.id === t);
  if (byId) return byId;
  const norm = u => String(u || "").trim().replace(/[?#].*$/, "").replace(/\/+$/, "").toLowerCase();
  if (/^https?:\/\//i.test(t)) { const hit = changes.filter(c => c && c.url && norm(c.url) === norm(t)); if (hit.length === 1) return hit[0]; }
  const m = /^(?:https?:\/\/[^\/]+\/)?(.*?)(?:[#!]|\/(?:pull|pulls|merge_requests|-\/merge_requests)\/)(\d{1,9})\/?$/i.exec(t);
  if (!m) return null;
  const n = m[2], hint = m[1].replace(/\/-$/, "").replace(/\/+$/, "") || a.repo || "";
  const repoOk = c => !hint || !c.repo || c.repo === hint || c.repo.endsWith("/" + hint) || hint.endsWith("/" + c.repo);
  const hits = changes.filter(c => c && new RegExp("[#!]" + n + "$").test(c.ref || c.id) && repoOk(c));
  return hits.length === 1 ? hits[0] : null;
}
// Fills `change` on every listed row that has none and has exactly one candidate (agentChangeFor); never on a row whose
// change was cleared by hand (changeOff, set by agentsApply; naming a change again lifts it). Answers whether any
// row changed (then save; rev bumped so ?since clients see it).
export function agentsSettleChanges(box, changes) {
  if (!Array.isArray(changes) || !changes.length) return false;
  let changed = false;
  for (const a of box.agents || []) {
    if (a.change || a.changeOff) continue; // changeOff: cleared by hand ("none"), so no candidate fills it again
    const c = agentChangeFor(a, changes);
    if (c) { a.change = c.id; a.rev = ++box.last; changed = true; }
  }
  return changed;
}
// A row's worktree goes when its linked change ended (to-do #133, "always remove a worktree once its MR merges or closes"):
// `clean(path)` is bridge/worktrees.mjs worktreeCleanup (injected so tests need no git). A row that is still live is left
// alone. Stored as a.wt {state: "removed"|"gone"|"kept", at, note?}: removed and gone are final; kept (unpushed work, in
// use) is tried again after AGENT_WT_RETRY_MS, so work pushed later is cleaned up. The board shows `worktreeNote` (the kept
// words). Answers [{id, state, note?}] for the rows it decided; the caller saves the box when the list is not empty.
export const AGENT_WT_RETRY_MS = 30 * 60 * 1000;
export function agentsWorktreeCleanup(box, changes, clean, now = Date.now()) {
  if (!Array.isArray(changes) || !changes.length) return [];
  const byId = new Map(changes.filter(Boolean).map(c => [c.id, c])), out = [];
  for (const a of [...(box.agents || []), ...(box.young || [])]) {
    if (!a.worktree || !a.change || live(a)) continue;
    const c = byId.get(a.change);
    if (!c || (c.state !== "merged" && c.state !== "closed")) continue;
    if (a.wt && (a.wt.state !== "kept" || now - (+a.wt.at || 0) < AGENT_WT_RETRY_MS)) continue;
    const r = clean(a.worktree, c);
    const next = {state: r.state, at: now, ...(r.note ? {note: r.note} : {})};
    const same = a.wt && a.wt.state === next.state && a.wt.note === next.note;
    a.wt = next;
    if (!same) a.rev = ++box.last;
    out.push({id: a.id, ...next});
  }
  return out;
}
// The other direction: rows that name a change whose Changes row names no agent. Answers [{id: change id, agent: row id}]
// for the caller to upsert (the Changes row then says which agent made it). A change another agent holds is left alone.
export function agentsChangeOwners(box, changes) {
  if (!Array.isArray(changes)) return [];
  const byId = new Map(changes.filter(Boolean).map(c => [c.id, c])), out = [], taken = new Set();
  for (const a of agentsOrder(box.agents || [])) {
    const c = a.change && byId.get(a.change);
    if (!c || c.agent || taken.has(c.id)) continue;
    taken.add(c.id); out.push({id: c.id, agent: a.id});
  }
  return out;
}
// A git place the hook, the brief's "Worktree: … Branch: …" line (#2009) or the unsaved-files check saw ({repo?, branch?,
// worktree?}), only on a row that has none of them: a place set by hand (--branch, --worktree) is never replaced. A place
// filled automatically (placeAuto) may gain the fields it lacks from a later place naming the same worktree (the brief
// names a worktree the worker has not made yet; the stop's git adds its repo). Answers whether the row changed.
function setPlace(a, place) {
  if (!place || a.placeOff) return false; // placeOff: cleared by hand (should-fix 11)
  const had = !!(a.worktree || a.branch || a.repo);
  if (had && !(a.placeAuto && a.worktree && place.worktree === a.worktree)) return false;
  let l; try { l = agentLinks({repo: place.repo, branch: place.branch, worktree: place.worktree}); } catch (err) { return false; }
  for (const k of Object.keys(l)) if (l[k] == null || (had && a[k] != null)) delete l[k];
  const changed = setLinks(a, l);
  if (changed && !had) a.placeAuto = true;
  return changed;
}

// Bounds the live rows after a hand-made change (more than 50 live: the oldest starts go, as before). Finished rows are
// never dropped (#1644); old ones move to the archive.
function trimHand(box) {
  const lives = agentsOrder(box.agents.filter(live));
  if (lives.length > AGENTS_MAX) { const drop = new Set(lives.slice(AGENTS_MAX)); box.agents = box.agents.filter(a => !drop.has(a)); }
  archiveOld(box);
}
// A young automatic row passes its young time (agentYoungMs) and joins the listed rows. A finished one always does; a live one only while the
// live rows are under 50 and the live untouched automatic ones under 30 (20 new rows a minute bound a flood). Answers
// whether it was listed; a row that is not stays in `young` and is counted as `unlisted` in the view (never dropped
// silently). Nothing is pushed out (#1644: finished rows stay).
function promote(box, a) {
  if (live(a)) {
    const lives = box.agents.filter(live);
    if (lives.length >= AGENTS_MAX || (a.task ? lives.filter(x => x.task).length >= AGENT_TASKS_MAX : autoUntouched(a) && lives.filter(autoUntouched).length >= AGENTS_AUTO_MAX)) return false;
  }
  box.agents.push(a);
  return true;
}
// A row a hand-made command reaches, by its own id: listed, or young (then it is listed now: a touched row always shows).
function handFind(box, id) {
  let a = box.agents.find(x => x.id === id);
  if (a) return a;
  a = box.young.find(x => x.id === id);
  if (a) { box.young.splice(box.young.indexOf(a), 1); box.agents.push(a); }
  return a;
}

// Applies one POST /v1/agents body (the CLI) to the box (in place) and answers the changed agent. Throws (err.code 400) on a bad body.
//   {id, event:"start", label?, model?, app?, brief?}      a new run (a re-used hand-made id starts over: thread and report
//                                                          cleared); on an automatic or linked row it merges instead
//   {id, event:"msg", from:"main"|"agent", text}           one message of the main↔agent thread
//   {id, event:"status", text}                             the agent's current step (shown over the automatic one until the
//                                                          row's next automatic state change)
//   {id, event:"done", state?:"done"|"failed"|"stopped", report?}
//   {id, event:"link", aka}                                this row takes the automatic events of Claude agent `aka`
//   {id, event?:"upsert", label?, model?, app?, brief?, status?, state?, report?}   set whichever fields are given
//   {id, event:"update", ...the upsert fields}            the same as upsert, on a row that exists only (404 for a typo)
//   start, upsert and update also take the links (#2001): repo?, branch?, worktree?, change?, commits?: [hash] (added to
//                                                          the row's), fromMsg? (each null clears it; see agentLinks)
//   {id, event:"link-change", change}                      the row's MR / PR: a Changes row id (server.mjs checks it exists;
//                                                          "none" clears). 404 for an unknown row.
//   {id, event:"image", image: {id, w, h}}                 a picture it made (#1653): server.mjs checks the id is a stored
//                                                          image first. Never makes a row (a typo must not), 404 instead.
//   {id, event:"progress", done, total?, item?, unit?}     a batch job's count after each item (#1786): done of total
//                                                          (total 0 = unknown), the last item's name; also a sign of life.
//                                                          The id may be a hand-made row, a Claude agent id (its automatic or
//                                                          linked row), or new (then a running row labelled the id).
// msg/status/done/progress for an id never started creates it (label = the id), so a missed --agent-start still shows.
export function agentsApply(box, body, now = Date.now()) {
  ensure(box);
  if (!body || typeof body !== "object") throw new AgentError("an agent event needs a JSON object");
  const event = body.event == null ? "upsert" : String(body.event);
  const wantsPlace = (event === "step" || event === "steps") && !body.id && body.worktree != null;
  if ((event === "step" || event === "steps") && !body.id && body.self === true) throw new AgentError("--self is resolved first (agentsSelf): this event needs the row id it answered");
  let byPlace = wantsPlace ? placeRow(box, body.worktree) : null; // a worker ticks from its worktree (to-do #301)
  if (wantsPlace && !byPlace && event === "step") byPlace = callRow(box, body, now); // no row has that folder: the one agent whose own hook reported this very call (to-do #400; by session, used once: to-do #737)
  if (wantsPlace && !byPlace && event === "step") throw new AgentError("no live agent row has the worktree " + String(body.worktree).slice(0, 200) + " (from a worker: --agent-step --self " + String(body.n).slice(0, 4) + "; else pass the row id: --agent-step <id> " + String(body.n).slice(0, 4) + ")", 404);
  if (!byPlace && isPathId(body.id)) throw new AgentError("an agent id is never a folder path (" + String(body.id).trim().slice(0, 200) + "): a worker's own row is --self (--agent-step --self <n>); other rows go by their id", 400); // to-do #1287: "--agent-status <worktree>" made a running row named Users<name>dev...-wt<branch> that nothing ever ended
  const id = byPlace ? byPlace.id : cleanId(body.id);
  if (!id && wantsPlace) throw new AgentError("no live agent row has the worktree " + String(body.worktree).slice(0, 200), 404);
  if (!id) throw new AgentError("an agent event needs an id");
  if (!AGENT_EVENTS.includes(event)) throw new AgentError("event must be one of " + AGENT_EVENTS.join(", "));
  if (body.state != null && !HAND_STATES.includes(String(body.state))) throw new AgentError("state must be one of " + HAND_STATES.join(", "));
  if (event === "msg") {
    if (!["main", "agent"].includes(String(body.from))) throw new AgentError("from must be main or agent");
    if (!String(body.text || "").trim()) throw new AgentError("a message needs text");
  }
  if (event === "done" && (body.state === "running" || body.state === "paused" || body.state === "queued")) throw new AgentError("done takes state done, failed or stopped");
  if (body.ship != null && !AGENT_SHIP_STATES.includes(String(body.ship))) throw new AgentError("ship must be one of " + AGENT_SHIP_STATES.join(", "));
  const count = (v, name) => { const n = Number(v == null || v === "" ? 0 : v); if (!Number.isInteger(n) || n < 0 || n > AGENT_PROGRESS_MAX) throw new AgentError(name + " must be a whole number from 0"); return n; };
  const prog = event === "progress" ? {done: count(body.done, "done"), total: count(body.total, "total")} : null;
  if (event === "progress" && body.done == null) throw new AgentError("progress needs done (and total)");
  const stepList = event === "steps" ? (Array.isArray(body.steps) ? body.steps : null) : null;
  if (event === "steps" && !stepList) throw new AgentError("steps needs a list of step texts (an empty list clears them)");
  const stepN = event === "step" ? Number(body.n) : 0;
  if (event === "step" && !(Number.isInteger(stepN) && stepN >= 1 && stepN <= STEPS_MAX)) throw new AgentError("step needs n, the step's number from 1");
  const aka = event === "link" ? String(body.aka == null ? "" : body.aka).trim() : "";
  if (event === "link" && !ID_RE.test(aka)) throw new AgentError("link needs the Claude agent id (aka)");

  const links = ["start", "upsert", "update", "link-change"].includes(event) ? agentLinks(body) : {};
  if (event === "link-change" && !("change" in links)) throw new AgentError("link-change needs the change's id (or none)");
  const up = event === "upsert" || event === "update";
  const img = event === "image" ? body.image : null;
  if (event === "image" && !(img && typeof img === "object" && /^[\w.-]{1,80}$/.test(String(img.id || "")))) throw new AgentError("image needs {id, w, h}");
  let a = byPlace || handFind(box, id) || (["progress", "image", "steps", "step"].includes(event) ? autoFind(box, id) : null);   // a builder may report under its Claude agent id
  if (!a && event === "image") throw new AgentError("no row " + id + " for the picture (a typo must not make a new row)", 404);
  if (!a && (event === "steps" || event === "step")) throw new AgentError("no row " + id + " (a typo must not make a new row)", 404);
  if (event === "step" && !(a.steps && stepN <= a.steps.length)) throw new AgentError(a.steps && a.steps.length ? "row " + id + " has " + a.steps.length + " steps; no step " + stepN : "row " + id + " has no steps (give them with --agent-steps)", 409);
  if (!a && event === "status" && !String(body.text == null ? "" : body.text).trim()) throw new AgentError("no row " + id + " (a status with no text never makes a row)", 404);
  if (!a && (event === "update" || event === "link-change")) throw new AgentError("no row " + id + " (a typo must not make a new row)", 404);
  if (!a && event === "link") throw new AgentError("no row " + id + " to link (code review F4: a typo must not make a new row)", 404);
  if (!a && body.ship != null) throw new AgentError("no row " + id + " to mark (a typo must not make a new row)", 404);
  const merges = a && (a.auto || a.aka);
  if (!a || (event === "start" && !merges)) {
    const held = a && a.state === "queued" ? a : null; // a row that waited its turn keeps what it was given
    if (a) box.agents.splice(box.agents.indexOf(a), 1);
    a = {id, label: id, model: "", state: "running", startedAt: now, brief: "", messages: []};
    if (held) { a.label = held.label; a.model = held.model; a.brief = held.brief; if (held.app) a.app = held.app; if (held.handLabel) a.handLabel = true; for (const k of [...AGENT_LINK_KEYS, "changeOff", "placeOff", "todoIds", "todoPart"]) if (held[k] != null) a[k] = held[k]; }
    box.agents.push(a);
    if (held && body.label === id) body = {...body, label: null};   // the CLI's default label (the id) does not replace a real one
    if (held && body.model === "") body = {...body, model: null};
  }
  a.touched = true;
  const set = (k, v, n) => { if (v != null) a[k] = cleanText(v, n, true); }; // the hand route cleans too (F8): the coordinator may paste agent text
  setLinks(a, links);
  if ("change" in links) { if (links.change == null) a.changeOff = true; else delete a.changeOff; } // a hand "none" outlasts the automatic fill
  if ("branch" in links || "worktree" in links || "repo" in links) delete a.placeAuto; // a place given by hand is never topped up
  if ("branch" in links || "worktree" in links) { // --branch none / --worktree none stay cleared like changeOff (should-fix 11); naming one lifts it
    if (links.branch != null || links.worktree != null) delete a.placeOff; else a.placeOff = true;
  }
  if (event === "start" || up) {
    if (body.label != null) { set("label", body.label, 80); a.handLabel = true; }
    set("model", body.model, 40);
    if (body.app != null) { const app = cleanId(body.app); if (app) a.app = app; else delete a.app; }
    if (body.brief != null) a.brief = clipBytes(String(body.brief).trim(), AGENT_TEXT_MAX);
    if (body.brief != null && !(a.steps && a.steps.length)) { const st = briefSteps(a.brief); if (st) a.steps = stepsOf(st); } // the brief's numbered list (to-do #301)
  }
  if (stepList) { const st = stepsOf(stepList, a.steps || []); if (st.length) a.steps = st; else delete a.steps; }
  if (event === "step") {
    const st = a.steps[stepN - 1];
    if (body.undo === true) delete st.at; else if (!st.at) st.at = now;
  }
  if (event === "step" || stepList) { a.lastAt = Math.max(+a.lastAt || 0, now); delete a.quietAt; unrefuse(a, now); } // a sign of life
  if ((event === "status" || up) && (body.text != null || body.status != null)) {
    const s = cleanText(body.status != null ? body.status : body.text, 500, true);
    if (s) { a.status = s; a.statusAt = now; } else { delete a.status; delete a.statusAt; }
  }
  if (event === "msg") {
    a.messages.push({at: now, from: String(body.from), text: cleanText(body.text, AGENT_MSG_MAX)});
    a.messages = a.messages.slice(-AGENT_MSGS_MAX);
  }
  if (event === "done" || up) {
    if (body.report != null) { a.report = clipBytes(String(body.report).trim(), AGENT_TEXT_MAX); a.handReport = true; } // an automatic hand-back never replaces it (F2)
    let state = event === "done" ? String(body.state || "done") : body.state != null ? String(body.state) : null;
    if (state === "queued" && a.hb === "post" && finished(a)) state = null; // its report was delivered: "queued" never hides that (2026-12-11: "Not started" and "Finished: report delivered" on one card)
    if (state) {
      if (finished(a) && (state === "running" || state === "paused")) { a.lastAt = Math.max(+a.lastAt || 0, now); delete a.quietAt; } // reopened by hand: its silence counts from now, not from before it ended
      a.state = state; a.stateBy = "hand";
      if (state === "done") a.okBy = "hand"; else delete a.okBy; // the coordinator vouches for it (todos.mjs agentOk)
      if (state === "stopped" && (a.pending === "stop" || a.lapsed === "stop")) a.ended = WHY.asked; // it answered his Stop (story #151), even late: the row says so
      else if (a.ended === WHY.asked && state !== "stopped") delete a.ended;
      delete a.pending; delete a.pendingAt;   // the main session answered a pause/resume/stop request (or overruled it)
      delete a.lapsed; delete a.lapsedAt;
      delete a.stopBy;                        // a state set by hand: only a real SubagentStart moves it again
      delete a.seenAt;
      if (state === "running" || state === "queued") delete a.endedAt; else if (!a.endedAt) a.endedAt = now;
      stampFinish(a, now);
    }
  }
  if (up && body.ship != null) {
    const ship = String(body.ship);
    if (ship === "none") delete a.ship; else a.ship = {state: ship, text: cleanText(body.shipText, 80, true), at: now};
  }
  if (event === "link") link(box, a, aka);
  if (img) {
    const n = v => Number.isInteger(+v) && +v > 0 ? +v : 0;
    a.images = [...(a.images || []).filter(x => x.id !== img.id), {id: String(img.id), w: n(img.w), h: n(img.h), at: now}].slice(-AGENT_IMAGES_MAX);
  }
  if (prog) {
    const item = cleanText(body.item, 160, true).split(" \u00b7 ").join(" - "); // " · " splits the shown sentence
    a.progress = {done: prog.done, total: prog.total, item, unit: cleanText(body.unit, 20, true), at: now};
    a.lastAt = now; delete a.quietAt;   // a sign of life: never "May be stuck" while it counts
  }
  unstall(a); // a hand step, message or progress is a sign of life
  a.rev = ++box.last;
  trimHand(box);
  return a;
}

// --agent-link: row `a` takes agent `aka`'s automatic events. An automatic row already made for that agent is folded in
// (its thread, report and automatic fields move over) and removed. If that agent has already ended and the hand-made row
// still reads running, the row takes the agent's real state and line (code review F5).
function link(box, a, aka) {
  for (const list of [box.agents, box.young]) {
    for (const x of [...list]) {
      if (x === a) continue;
      if (x.aka === aka) delete x.aka; // one row per agent
      if (!(x.id === aka && x.auto)) continue;
      a.messages = [...x.messages, ...a.messages].sort((p, q) => p.at - q.at).slice(-AGENT_MSGS_MAX);
      if (x.placeAuto && !a.worktree && !a.branch && !a.repo) a.placeAuto = true;
      if (x.report && !a.report) a.report = x.report;
      for (const k of ["session", "agentType", "parent", "toolUseId", "turns", "lastAt", "act", "hb", "bg", "steps", "wtAlt", "todoIds", "todoPart", ...AGENT_LINK_KEYS]) if (x[k] != null && a[k] == null) a[k] = x[k]; // todoIds: its ticket (story #282)
      if (!live(x) && a.state === "running") {
        a.state = x.state; a.stateBy = "auto"; a.stateAt = x.stateAt; a.endedAt = x.endedAt; a.finishedAt = x.finishedAt || x.endedAt;
        if (x.stopBy) a.stopBy = x.stopBy;
        if (x.act) a.act = x.act;
      }
      list.splice(list.indexOf(x), 1);
    }
  }
  a.aka = aka;
}

// ---- automatic events (POST /v1/agents/auto). Every field is read by name and cleaned here (review R2, R5): nothing from
// the body is spread into a row, and no event can set pending, pendingAt, paused, touched, statusAt, aka or a hand label.
const autoFind = (box, agentId) => {
  for (const list of [box.agents, box.young]) {
    const a = list.find(x => x.aka === agentId) || list.find(x => x.id === agentId && x.auto);
    if (a) return a;
  }
  return null;
};
// The live row a worker in folder `dir` belongs to (to-do #301: --agent-step from its worktree; #400): the rows whose
// worktree, or another path its brief or its own `git worktree add` named (wtAlt), is `dir` or holds it. Both sides are
// compared as given and through realpath (/tmp is /private/tmp; a symlinked home), so a tick from any folder inside the
// worktree finds it. The row's own worktree first, then the deepest path, then the newest. Live rows only; null for none.
export const AGENT_WT_ALTS_MAX = 6;
const WT_RX = /^\/[A-Za-z0-9._\/-]{1,299}$/;
const cleanWt = p => { const v = String(p == null ? "" : p).trim().replace(/\/+$/, ""); return WT_RX.test(v) && !dotted(v) ? v : ""; };
const wtAltsOf = v => (Array.isArray(v) ? v : []).slice(0, AGENT_WT_ALTS_MAX).map(cleanWt).filter(Boolean);
function addAlt(a, p) {
  const v = cleanWt(p);
  if (!v || v === String(a.worktree || "").replace(/\/+$/, "") || (a.wtAlt || []).includes(v)) return false;
  a.wtAlt = [...(a.wtAlt || []), v].slice(-AGENT_WT_ALTS_MAX);
  return true;
}
// realpath of a path, or of its nearest folder that exists plus the rest (a worktree not made yet, or gone)
function realOf(p) {
  let head = p, tail = "";
  for (let k = 0; k < 40 && head && head !== "/"; k++) {
    try { return path.join(fs.realpathSync.native(head), tail); } catch {}
    tail = path.join(path.basename(head), tail); head = path.dirname(head);
  }
  return p;
}
const under = (d, w) => d === w || d.startsWith(w + "/");
const linkedWorktree = p => { try { const st = fs.statSync(path.join(p, ".git")); return st.isFile() && st.size < 4096; } catch { return false; } };
function placeRow(box, dir) {
  const d = String(dir || "").replace(/\/+$/, "");
  if (!/^\/[^\0]{0,999}$/.test(d) || d.split("/").includes("..")) return null;
  const dr = realOf(d), hits = [];
  for (const a of [...box.agents, ...box.young]) {
    if (a.task || !sameRun(a)) continue;
    const own = typeof a.worktree === "string" && a.worktree ? [a.worktree.replace(/\/+$/, "")] : [];
    for (const [k, w] of [...own, ...(a.wtAlt || [])].entries()) {
      if (!w) continue;
      if (under(d, w) || under(dr, w) || under(dr, realOf(w))) { hits.push({a, w, main: k === 0 && own.length > 0}); break; }
    }
  }
  hits.sort((p, q) => (q.main - p.main) || q.w.length - p.w.length || (+q.a.startedAt || 0) - (+p.a.startedAt || 0));
  return hits.length ? handFind(box, hits[0].a.id) || hits[0].a : null;
}
// A worker's own Bash, from the hook's activity event (to-do #400): `place` {worktree, branch?} from a `git worktree
// add` (the row's place when it has none, else one more path for placeRow) and `step` {n, undo?, path?} from its own
// --agent-step: the hook knows the agent, so its row is ticked whatever path it named, unless that path is another live
// row's worktree (then the CLI's own request decides; never for --self, which names no path). Answers whether the row
// or the calls changed.
// The calls (to-do #737): a worker's Bash has no agent id of its own, but the hook that ran just before it has. Each
// --agent-step / --agent-steps the hook sees in a worker's Bash is noted here {agentId, session, kind, n, undo, at}, and
// the CLI's own request (which knows only its session) is matched to it: one agent made that call -> its row, and the
// note is used up; none -> refused; several -> never a guess (agentsSelf). Kept AGENT_HOOK_TICK_MS (a tick at the end of a
// long command); a steps list, which the hook cannot apply itself, only AGENT_CALL_STEPS_MS. A command with several
// ticks has one note for each (to-do #819: only the first was noted, so the others were refused).
export const AGENT_HOOK_TICK_MS = 11 * 60 * 1000; // a tick chained after a whole test run: a foreground command may run 10 minutes (to-do #819; was 2)
const AGENT_TICKS_MAX = 20;
export const AGENT_CALL_STEPS_MS = 20 * 1000;
const AGENT_CALLS_MAX = 60;
const callLife = c => c.kind === "steps" ? AGENT_CALL_STEPS_MS : AGENT_HOOK_TICK_MS;
const sameCall = (c, x) => c.kind === x.kind && (c.kind === "steps" || (c.n === x.n && !!c.undo === !!x.undo));
function callNote(box, c, now) {
  if (!ID_RE.test(c.agentId) || !ID_RE.test(c.session)) return false;
  if (c.callId != null && !ID_RE.test(String(c.callId))) { const {callId, ...rest} = c; c = rest; }
  box.calls = (box.calls || []).filter(x => now - x.at < callLife(x) && now >= x.at && !(x.agentId === c.agentId && sameCall(x, c)));
  box.calls.push({...c, at: now});
  box.calls = box.calls.slice(-AGENT_CALLS_MAX);
  return true;
}
// The noted calls a CLI request could be: same session, same call, still fresh. One per agent.
function callsFor(box, body, now) {
  const session = String(body.session == null ? "" : body.session);
  if (!ID_RE.test(session)) return [];
  const want = {kind: body.event === "steps" ? "steps" : "step", n: Number(body.n), undo: body.undo === true};
  return (box.calls || []).filter(c => c.session === session && sameCall(c, want) && now - c.at < callLife(c) && now >= c.at);
}
const callUse = (box, c) => { box.calls = (box.calls || []).filter(x => x !== c); };
// A noted call lives only while its Bash runs (to-do #1104). Before, a note stayed AGENT_HOOK_TICK_MS (11 min) after its
// command had ended (the CLI's own request never came: a chain cut short by a failing `&&`), and a worker's own
// subagent's --self in that time was matched to it: the answer named the other worker's row as ticked. Now a note
// ends with its call: the hook's PostToolUse for that Bash (call-end), the same agent's next tool call (a Bash that
// failed sends no PostToolUse here), and its SubagentStop. One moved to the background (bg) keeps its 11 minutes.
// Answers whether any note went.
// A note with no callId (an older hook) keeps its 11 minutes on a new call; a stop ends it too.
function callsEnd(box, agentId, keep, all = false) {
  const was = (box.calls || []).length;
  box.calls = (box.calls || []).filter(x => x.agentId !== agentId || x.bg || (all ? false : !x.callId || x.callId === keep));
  return box.calls.length !== was;
}
// A path that no row has (--agent-step . 2 from a folder outside every worktree): the one agent whose hook noted this call.
function callRow(box, body, now) {
  const cs = callsFor(box, body, now);
  if (cs.length !== 1) return null;
  const row = selfRow(box, cs[0].agentId);
  if (row) callUse(box, cs[0]);
  return row;
}
// --self (to-do #737): the row of the agent that runs this command, or a refusal. Never a guess: not the folder (a
// worker's cwd is its session's), not the row the hook ticked last (that ticked another worker's steps on 2026-12-15).
// Every answer is keyed by an agent id: the environment's, or the one a hook noted with the call.
//   an agent id from the environment (Claude Code sets none today)   -> that agent's row
//   one agent's hook noted this call in this session                 -> its row (the note is used up)
//   several did (workers ticking the same step number at once)       -> a tick: {note}, and one note is used up. Each
//                                                                       worker's hook has already ticked its own row
//                                                                       (actPlaceStep, by its agent id), so the request
//                                                                       has nothing left to change whichever of them
//                                                                       sent it; the note names any row that could not
//                                                                       be ticked. Never refused (to-do #869: a worker
//                                                                       whose row was closed left its note behind, and
//                                                                       every other worker's tick of that number was
//                                                                       refused for 11 minutes). A steps list, which
//                                                                       no hook can apply: refused
//   none                                                             -> refused
// The agent's row may be closed (to-do #869: the coordinator closed it at an interim hand-back and the worker went on):
// it is still that agent's own row, so it takes the tick and stays closed, and the answer says so.
// Answers {id, note?} (the row to apply the event to) or {note} (say it, change nothing). Throws AgentError to refuse.
export function agentsSelf(box, body, now = Date.now()) {
  ensure(box);
  const event = String(body && body.event), n = Number(body && body.n), undo = !!(body && body.undo === true);
  if (event !== "step" && event !== "steps") throw new AgentError("--self goes with --agent-step and --agent-steps only");
  const again = event === "step" ? "--agent-step <id> " + String(body.n).slice(0, 4) + (undo ? " --undo" : "") : "--agent-steps <id> \"<step>\"...";
  const own = agentId => {
    const row = selfRow(box, agentId) || ownRow(box, agentId);
    if (!row) throw new AgentError("--self: no row for agent " + String(agentId).slice(0, 64) + " (it was never listed, or its row is in the archive); nothing was changed", 404);
    return sameRun(row) ? {id: row.id} : {id: row.id, note: "this row is closed (" + row.state + "): it keeps the change and stays closed"};
  };
  const env = body.agentId == null ? "" : String(body.agentId);
  if (env) return own(ID_RE.test(env) ? env : "");
  if (!ID_RE.test(String(body.session == null ? "" : body.session))) throw new AgentError("--self works only in a worker's own Bash (no CLAUDE_CODE_SESSION_ID here); nothing was changed. Pass the row id: " + again, 409);
  const cs = callsFor(box, body, now);
  if (!cs.length) throw new AgentError("--self cannot tell which agent is calling: the hook noted no such call by a worker of this session, so nothing was changed (never a guess). Only a worker's own Bash can use --self, with the words written out in the command itself (node <path>/bridge.mjs " + (event === "step" ? "--agent-step --self " + String(body.n).slice(0, 4) : "--agent-steps --self ...") + "; anywhere in the command, but the number not from a variable or a script; a loop over numbers written out, `for n in 1 2 3; do ... --self $n; done`, is read). Run it once more; if it is refused again, skip it and say so in your report (or pass the row id: " + again + ")", 409);
  if (cs.length === 1) {
    callUse(box, cs[0]);
    if (cs[0].norow) throw new AgentError("--self: agent " + String(cs[0].agentId).slice(0, 64) + " (the one that ran this) has no row of its own, so nothing was changed; it never ticks another agent's row (to-do #1104). Pass the row id: " + again, 404);
    return own(cs[0].agentId);
  }
  if (event !== "step") throw new AgentError("--self cannot tell which agent is calling: " + cs.length + " workers of this session made this same call at the same moment, so nothing was changed (never a guess). Run it again in a few seconds", 409);
  // Several agents' calls are running at once (a worker's long test with a tick chained, and a subagent's own tick).
  // Each one's hook has already ticked its own row by its agent id (actPlaceStep). This request could be any of them,
  // so it changes nothing, uses up no note (each ends with its own command) and never names another agent's row as
  // the caller's (to-do #1104: a reviewer was told step 1 "is ticked on" another worker's row).
  const rows = cs.map(c => c.norow ? null : ownRow(box, c.agentId));
  const asAsked = a => !!(a && a.steps && n >= 1 && n <= a.steps.length && !!a.steps[n - 1].at === !undo);
  const word = undo ? "unticked" : "ticked";
  if (rows.every(asAsked)) return {note: "step " + n + " is " + word + " on your row (" + cs.length + " agents of this session ran this same tick at once; each one's hook did its own row)"};
  throw new AgentError("--self cannot tell which agent is calling: " + cs.length + " agents of this session are running this same tick at once and not all of their rows have a step " + n + ", so nothing was changed (never a guess). Your own hook already " + word + " your row if it has that step. Check with --agent-list; if your row has no steps, give them with --agent-steps --self \"<step>\"..., or pass the row id: " + again, 409);
}
// The Bash call a tick came from (to-do #1104): its tool use id, and whether it runs in the background.
const callOf = ev => ID_RE.test(String(ev.callId || "")) ? {callId: String(ev.callId), ...(ev.callBg === true ? {bg: true} : {})} : {};
// An agent with no row of its own (to-do #1104: a worker's subagent whose row was never made) that runs a --self tick:
// its call is noted all the same, marked norow, so the CLI's request is refused instead of matched to another agent's.
function rowlessNote(box, ev, now) {
  const me = String(ev.agentId == null ? "" : ev.agentId), session = String(ev.session == null ? "" : ev.session);
  if (!ID_RE.test(me) || !ID_RE.test(session)) return false;
  let changed = false;
  const sts = [ev.step, ...(Array.isArray(ev.moreSteps) ? ev.moreSteps.slice(0, AGENT_TICKS_MAX) : [])].filter(x => x && typeof x === "object" && x.self === true);
  for (const st of sts) { const n = Number(st.n); if (Number.isInteger(n) && n >= 1 && n <= STEPS_MAX) changed = callNote(box, {agentId: me, session, kind: "step", n, ...(st.undo === true ? {undo: true} : {}), ...callOf(ev), norow: true}, now) || changed; }
  if (ev.stepsSelf === true) changed = callNote(box, {agentId: me, session, kind: "steps", ...callOf(ev), norow: true}, now) || changed;
  return changed;
}
function actPlaceStep(box, a, ev, now) {
  let changed = false;
  const pl = ev.place && typeof ev.place === "object" ? ev.place : null;
  if (pl && cleanWt(pl.worktree)) {
    const w = cleanWt(pl.worktree);
    if (!a.worktree && !a.placeOff) changed = setPlace(a, {worktree: w, ...(pl.branch ? {branch: String(pl.branch)} : {})}) || changed;
    else changed = addAlt(a, w) || changed;
  }
  const me = String(ev.agentId == null ? "" : ev.agentId), session = ID_RE.test(String(ev.session || "")) ? String(ev.session) : String(a.session || "");
  // every tick the hook found in the command (to-do #819): `step`, then `moreSteps` for a command that makes several
  const sts = [ev.step, ...(Array.isArray(ev.moreSteps) ? ev.moreSteps.slice(0, AGENT_TICKS_MAX) : [])].filter(x => x && typeof x === "object");
  for (const st of sts) {
    const n = Number(st.n);
    if (!(Number.isInteger(n) && n >= 1 && n <= STEPS_MAX && !a.task)) continue;
    const self = st.self === true; // --self names no path: the cwd it ran in says nothing about whose row it is
    const p = cleanWt(st.path), other = !self && p ? placeRow(box, p) : null;
    if (!(other && other !== a && other.id !== a.id) && a.steps && n <= a.steps.length) {
      const s = a.steps[n - 1];
      if (st.undo === true) { if (s.at) { delete s.at; changed = true; } } else if (!s.at) { s.at = now; changed = true; }
      if (!self && p && !(a.worktree && under(p, a.worktree.replace(/\/+$/, ""))) && linkedWorktree(p)) changed = addAlt(a, p) || changed; // learned: the CLI's own request will match too (only a linked worktree's top: never a cwd like ~/dev)
      a.lastAt = Math.max(+a.lastAt || 0, now); delete a.quietAt;
    }
    changed = callNote(box, {agentId: me, session, kind: "step", n, ...(st.undo === true ? {undo: true} : {}), ...callOf(ev)}, now) || changed;
  }
  if (ev.stepsSelf === true && !a.task) changed = callNote(box, {agentId: me, session, kind: "steps", ...callOf(ev)}, now) || changed; // --agent-steps --self: only who calls (the CLI sends the list)
  return changed;
}
// The live row of Claude agent `agentId` (--self: agentsSelf): its
// automatic row or the hand-made row that took it (aka). Never a job row. null for none.
function selfRow(box, agentId) {
  const a = autoFind(box, agentId) || box.agents.find(x => x.id === agentId);
  return a && !a.task && sameRun(a) ? handFind(box, a.id) || a : null;
}
// That agent's row in any state (to-do #869: closed by hand while the worker goes on). Reads only: a young row stays young.
function ownRow(box, agentId) {
  const a = autoFind(box, agentId) || box.agents.find(x => x.id === agentId);
  return a && !a.task ? a : null;
}
// The row a to-do wait names (#1953): by `aka` (the Claude agent id a hand-made row took) or its own id, listed or young.
// Reads only: nothing moves, nothing is listed.
export function agentsFind(box, id) {
  const k = String(id == null ? "" : id);
  if (!k) return null;
  for (const list of [box.agents || [], box.young || []]) {
    const a = list.find(x => x.aka === k) || list.find(x => x.id === k);
    if (a) return a;
  }
  return null;
}
// --agent-start with an id no row has (#2009): the automatic row the same session started in the last AGENT_DUP_MS that
// no hand-made row has linked is most likely this very worker, and a second row would show it twice. Answers {id, label,
// ago} of the newest such row, or null. Reads only; the CLI prints it as a warning and the start goes ahead.
export const AGENT_DUP_MS = 60000;
export function agentsDupHint(box, rawId, session, now = Date.now()) {
  ensure(box);
  const id = cleanId(rawId), s = String(session == null ? "" : session);
  if (!id || !ID_RE.test(s) || agentsFind(box, id)) return null;
  const rows = [...box.agents, ...box.young], linked = new Set(rows.map(x => x.aka).filter(Boolean));
  const hit = rows.filter(x => x.auto && !x.task && x.session === s && !linked.has(x.id) && now - (+x.startedAt || 0) <= AGENT_DUP_MS && now >= (+x.startedAt || 0)).sort((p, q) => q.startedAt - p.startedAt)[0];
  return hit ? {id: hit.id, label: hit.label, ago: Math.round((now - hit.startedAt) / 1000)} : null;
}
// A refusal stands until the worker goes on (to-do #990, msg #1081: a worker resumed after a refused Retry kept
// "Refused" under Needs a look for an hour of real work). Its own tool call, a step tick or its start, at least
// AGENT_REFUSED_GRACE_MS after the refusal (a sibling call sent with the refused one is not going on), clears it.
// Answers whether it did.
export const AGENT_REFUSED_GRACE_MS = 5000;
function unrefuse(a, now) {
  if (!a.refused || now - (+a.refused.at || 0) < AGENT_REFUSED_GRACE_MS) return false;
  delete a.refused;
  return true;
}
// The Agent call's description, read by the hook from the agent's meta file (to-do #990): the row's label, never over
// one set by hand. Answers whether the label changed.
function described(a, ev) {
  const d = cleanText(ev && ev.description, 80, true);
  if (!d || !a.auto || a.handLabel || a.task || a.label === d) return false;
  a.label = d;
  return true;
}
// The main session resumes a worker with new work (issue #353: SendMessage after plan approval): a message with its own
// numbered list (briefSteps) is a new brief. The row takes its steps (unticked) and brief, and its label: the message's
// "Label: <text>" line, else a "Plan ..." label becomes "Build ...". A label set by hand stays. A message with no list
// (an answer, a nudge) changes neither. Answers whether the row changed.
const LABEL_LINE = /^\s{0,3}(?:\*\*|__)?(?:label|title)(?:\*\*|__)?\s*:\s*(\S.*)$/im;
function resumeBrief(a, text) {
  const st = briefSteps(text);
  if (!st) return false;
  a.steps = stepsOf(st);
  a.brief = clipBytes(text.trim(), AGENT_TEXT_MAX);
  if (a.handLabel) return true;
  const m = LABEL_LINE.exec(text.slice(0, 8192));
  const named = m ? cleanText(m[1].replace(/\*\*|__|`/g, ""), 80, true) : "";
  const label = named || String(a.label || "").replace(/^\s*plan(?:ning)?\b:?/i, "Build");
  if (label && label !== a.label) a.label = label;
  return true;
}
// A send-back (issue #434): the main session's SendMessage to a worker whose row is finished. The hook asks before the
// message goes (POST /v1/agents/send-back); a row still running, waiting, queued or paused is left as it is ({}), and so
// is an unknown id. A finished one must carry a numbered steps list (briefSteps, as in a brief), else {deny}. With one,
// the row is live again at once: the old steps go to pastRuns (the newest AGENT_PAST_RUNS), the new ones replace them
// unticked, the message is its brief (resumeBrief, which also relabels "Plan ..." to "Build ..."), its state is running,
// and sentBack {at, why: the message's first line} says why it came back. The message event after the call (PostToolUse)
// finds the same list and leaves the ticks alone.
export const AGENT_PAST_RUNS = 5;
export const SENT_BACK_WHY_MAX = 160;
export const sendBackRefusal = label => `Refused: ${label ? `"${label}"` : "this worker"} has finished, so this message sends it back to work, and its card would keep the old run's ticked steps. Put a numbered steps list in the message, as in a brief ("Steps:" then "1. ...", "2. ..."), saying what it does now; its card shows them as it ticks. Then send it again.`;
export function agentsSendBack(box, {agentId, text} = {}, now = Date.now()) {
  ensure(box);
  const id = String(agentId || "");
  const a = ID_RE.test(id) ? [...box.agents, ...box.young].find(x => !x.task && (x.aka === id || x.id === id)) : null;
  if (!a || !finished(a)) return {changed: false};
  const body = String(text == null ? "" : text);
  if (!briefSteps(body)) return {changed: false, deny: sendBackRefusal(cleanText(a.label, 80, true).replace(/"/g, "'"))};
  if (Array.isArray(a.steps) && a.steps.length) a.pastRuns = [...(Array.isArray(a.pastRuns) ? a.pastRuns : []), {endedAt: finishTime(a) || now, steps: a.steps}].slice(-AGENT_PAST_RUNS);
  resumeBrief(a, body);
  const why = cleanText(body.split("\n").find(l => l.trim()) || "", SENT_BACK_WHY_MAX, true);
  a.sentBack = {at: now, ...(why ? {why} : {})};
  delete a.hb; delete a.stopBy; delete a.ciAt; delete a.quietAt; delete a.stall; delete a.tq;
  autoState(a, "running", "Sent back to work", now);
  a.lastAt = now; a.rev = ++box.last;
  return {changed: true, agent: a};
}
const ownerEndedAt = (box, id) => box.ownerEnded && typeof box.ownerEnded === "object" && Object.hasOwn(box.ownerEnded, id) ? box.ownerEnded[id] : null;
// An archived agent that works again (to-do #990: its own tool call or report after a wake): its archived row `row`
// (agentsArchiveRead's newest with its id) goes back into the hot list, so it keeps its label, report and result instead
// of a fresh row. Answers whether it did; the server calls it before agentsAuto when an event names no live row.
export function agentsUnarchive(box, row) {
  ensure(box);
  if (!row || typeof row !== "object" || !ID_RE.test(String(row.id || "")) || row.task || !finished(row) || ownerEndedAt(box, row.id) == null || [...box.agents, ...box.young].some(x => x.id === row.id || x.aka === row.id)) return false;
  delete box.ownerEnded[row.id];
  box.archived = Math.max(0, (+box.archived || 0) - 1);
  row.rev = ++box.last;
  box.agents.push(row);
  return true;
}
// Whether an automatic event may bring back an archived row (agentsUnarchive): the agent's own work or report only.
export const agentsUnarchiveWanted = (box, ev) => !!ev && typeof ev === "object" && (ev.event === "activity" || ev.event === "handback") && ID_RE.test(String(ev.agentId || "")) && !autoFind(box, String(ev.agentId)) && ownerEndedAt(box, String(ev.agentId)) != null;
const handTaken = (box, agentId) => [...box.agents, ...box.young].some(x => x.id === agentId);
const shortModel = m => cleanText(m, 40, true).replace(/^claude-/, "");
const reportOf = v => cleanText(Array.isArray(v) ? v.map(p => p && typeof p === "object" ? p.text || "" : String(p)).join("\n") : v, {bytes: AGENT_TEXT_MAX});
export const sameRun = a => a.state === "running" || a.state === "waiting";
// An automatic report never replaces one the coordinator set by hand, nor lands on a row whose state was set by hand (F2).
const mayReport = a => !a.handReport && (sameRun(a) || a.stateBy !== "hand");

// The result block of a delivered report (instructions-to-code plan, item 2): the hook's `result` field (read from the
// whole hand-back), else the last block in the text the bridge got. None = noResult (todos.mjs: nothing closes on it).
// A new report replaces the last one's result and the coordinator's vouching (okBy), and is applied once (server.mjs
// reportApply clears `resultNew`).
export const AGENT_TODOS_MAX = 10;
function setResult(a, given, text, now) {
  const r = reportResult(given) || reportResult(Array.isArray(text) ? text.map(p => p && typeof p === "object" ? p.text || "" : String(p)).join("\n") : text);
  const whole = Array.isArray(text) ? text.map(p => p && typeof p === "object" ? p.text || "" : String(p)).join("\n") : text;
  if (r) { a.result = {...r, at: now}; delete a.noResult; } else { delete a.result; a.noResult = true; }
  // An invalid report (no block, no status, a sentence in `change`) is flagged on the row and closes nothing.
  const why = r ? r.invalid || "" : reportProblem(whole);
  if (why) a.invalid = why; else delete a.invalid;
  delete a.okBy;
  a.resultNew = true;
}
// One state change made by an event, never by hand: stamps stateAt (a hand-set status shows until the next one) and the line.
function autoState(a, state, line, now) {
  if (a.invalid && line === "Finished: report delivered") line = "Report invalid: " + a.invalid; // the row says why its report closes nothing
  a.state = state; a.stateAt = now; a.stateBy = "auto"; delete a.ended; // a reason is set by the caller after this (code review 2: a late normal finish keeps none)
  if (line != null) a.act = {text: line, at: now};
  if (state === "running" || state === "waiting") { delete a.endedAt; delete a.seenAt; delete a.unsaved; delete a.rc; } else if (!a.endedAt) a.endedAt = now;
  if (state === "done" || state === "failed" || state === "stopped") { delete a.pending; delete a.pendingAt; delete a.lapsed; delete a.lapsedAt; delete a.prompt; delete a.refused; delete a.stall; }
  stampFinish(a, now);
}

// Applies one automatic event. Answers {changed, agent?}; changed false = nothing to save. Throws 400 on a bad event,
// 429 past the new-row limit. Order-tolerant: a lost spawn note leaves the label as the agent type; only spawn, start and
// launched make a row (review R10); every other event for an unknown id changes nothing.
export function agentsAuto(box, ev, now = Date.now()) {
  const r = autoEvent(box, ev, now), off = promptOff(box, ev, now), pid = !!box.pidNew;
  delete box.pidNew;
  return r.changed ? r : off ? {...r, changed: true} : pid ? {...r, changed: true, quiet: true} : r;
}
// The agent's next step clears its prompt flag: the hook's promptOff (it checks the stamp: the prompted call's own
// result, a later call, not a sibling call's), or the agent's own start, stop or hand-back. Never its activity, job or
// message alone (a sibling call started with the prompt sends those), nor the main session's SendMessage to it or its
// parent's `launched`, which name it too. Answers whether a row changed.
const PROMPT_CLEARS = ["start", "handback", "stop"];
function promptOff(box, ev, now = Date.now()) {
  const e = String(ev.event), own = PROMPT_CLEARS.includes(e);
  let changed = false;
  for (const v of [ev.promptOff, own ? ev.agentId : null]) {
    const p = typeof v === "string" && ID_RE.test(v) ? autoFind(box, v) : null;
    if (p && p.prompt) { delete p.prompt; unstall(p); p.lastAt = Math.max(+p.lastAt || 0, now); delete p.quietAt; p.rev = ++box.last; changed = true; }
  }
  return changed;
}
// ---- stalled (see AGENT_STALL_PROMPT_MS above). The open permission of a row: its terminal prompt, else its card.
const openPermission = a => a.prompt ? {what: a.prompt.what, since: +a.prompt.at || 0} : a.ask && +a.ask.at > 0 ? {what: (a.ask.tool ? a.ask.tool + ": " : "") + a.ask.what, since: +a.ask.at} : null;
// The tool of a permission's "<tool>: <masked command>" ("Bash"), the only part of it a STALLED line may carry.
export const stallTool = what => { const m = /^([\w.-]{1,60})(?::|$)/.exec(String(what || "")); return m ? m[1] : "a tool"; };
// The row's last sign of life the silent rule reads: its own hook events, a hand step, progress, a commit (facts.commitAt),
// and the newest output or event of its own live background work.
export function lifeOf(box, a, facts) {
  let t = Math.max(+a.lastAt || 0, +a.startedAt || 0, +a.statusAt || 0, a.progress ? +a.progress.at || 0 : 0, +(facts && typeof facts.commitAt === "function" ? facts.commitAt(a) : 0) || 0);
  if (box) for (const x of [...box.agents, ...box.young]) if (sameRun(x) && !serviceRow(x) && ownWork(a, x)) t = Math.max(t, x.task ? jobLife(x) : +x.lastAt || 0);
  return Math.max(t, ownEndAt(box, a));
}
// Whether x is a's own background work: a job or helper it started.
const ownWork = (a, x) => x !== a && (x.parent === a.id || (!!a.aka && x.parent === a.aka) || (Array.isArray(a.bg) && a.bg.includes(x.id)));
// When the newest of a's own jobs or helpers was seen to end, or 0 (to-do #4191: its end should wake the worker, which
// gets the usual quiet time from then on). stateAt, not endedAt: a silent job's endedAt is its last output, hours ago.
// Never work that only ended because this row did.
function ownEndAt(box, a) {
  let t = 0;
  if (box) for (const x of [...(box.agents || []), ...(box.young || [])]) if (finished(x) && !serviceRow(x) && x.ended !== WHY.parent && x.ended !== WHY.owner && ownWork(a, x)) t = Math.max(t, +x.stateAt || 0);
  return t;
}
// A worker's own quiet clock: none while a job or helper of its own lives (the reconcile ends a job whose process is
// gone, and the 6 h rule one that nothing vouches for, so this never lasts for ever), else its last sign of life or the
// end of its own work.
const ownQuiet = (box, a, now, jobs = false) => now - Math.max(lifeAt(a), ownEndAt(box, a)) >= AGENT_QUIET_MS && !liveChildOf(box, a, jobs);
// A live row this agent started (a job, a Monitor, a helper agent), or null (to-do #1054: an agent waiting on one is not
// silent; the child itself says whether it is stuck). Never a service (issue #435, the Fable review): a server it left up
// runs on by design, so a worker whose only live child is its server can still be silent, and Stuck.
const serviceRow = x => !!(x && x.task && x.task.service);
export function liveChildOf(box, a, jobs = false) { // jobs: only its background jobs
  if (!box || !a) return null;
  return [...(box.agents || []), ...(box.young || [])].find(x => sameRun(x) && !serviceRow(x) && (x.task || !jobs) && ownWork(a, x)) || null;
}
const childName = x => (x.task ? jobWaitOn(null, x) : "") || cleanText(x.label, 60, true) || (x.task ? "its job" : "its helper");
// A job's last sign of life: its start, or the last time its output's last lines changed (task.outAt, agentsTasksPoll);
// a row from before outAt existed takes its output file's time.
export const jobOutLife = a => Math.max(+a.startedAt || 0, a.task ? (a.task.outAt != null ? +a.task.outAt || 0 : +a.task.mtime || 0) : 0);
// Busy (to-do #750, msg #887: an xcodebuild test run that wrote to its own log showed "Stuck: no output since it started,
// 28m"): a job that prints nothing but whose processes use the CPU, or write to files of their own, is at work. The
// reconcile marks it (task.busyAt, from the server's one ps a pass: jobBusy below); the mark counts as a sign of life,
// so the job is stuck only AGENT_STUCK_MS after both its last new output and its last busy mark. While the mark is
// fresh (AGENT_BUSY_FRESH_MS) a job with no new output for AGENT_STUCK_MS reads "Running · quiet {last}" under Working.
export const AGENT_BUSY_FRESH_MS = 2 * 60 * 1000;
export const AGENT_BUSY_CPU = 0.01; // CPU seconds per second of wall time, summed over the job's processes: under it is idle (a sleep loop)
export const jobLife = a => Math.max(jobOutLife(a), a.task ? +a.task.busyAt || 0 : 0, a.task ? +a.task.lockAt || 0 : 0);
// Waiting on a lock (to-do #832, msg #943: jobs queued on the machine's test slot, held by another job's test run, showed
// "Stuck: no output since it started, 24m"). The reconcile marks a job whose processes wait on a lock (bridge/lockwaits.mjs:
// a wait record of tools/file-lock.mjs, or the test slot) with task.lock = {name, by, since, at} (and task.lockAt, the
// last pass that saw it wait, kept after the wait ends): name "test slot", by the
// holder's label (its agent's, else the job's, else what the lock says), since when this job began to wait, at the last
// pass that saw it. The mark is a sign of life (jobLife), so neither the job nor its agent is Stuck; while it is fresh the
// job reads "Waiting for test slot · held by <by> · {last}" in grey under Working. An agent all of whose live jobs wait
// on a lock carries the same facts (lockWait) and says the same while it only waits (state waiting, or quiet).
export const lockWaitNow = (l, now = Date.now()) => !!(l && +l.at > 0 && now - +l.at < AGENT_BUSY_FRESH_MS);
const lockLine = l => lockWords(l.name, l.by);
const lockOf = (a, now) => a && sameRun(a) ? (a.task ? (lockWaitNow(a.task.lock, now) ? a.task.lock : null) : (lockWaitNow(a.lockWait, now) ? a.lockWait : null)) : null;
function lockBy(box, h) {
  const x = h && h.key ? [...box.agents, ...box.young].find(r => r.task && r.task.out === h.key) : null;
  const label = x ? (x.parent && agentsLabelOf(box, x.parent)) || cleanText(x.label, 80, true) : "";
  return (label || cleanText(h && h.what, 60, true) || "another run").replace(/["\u201c\u201d{}]/g, "'");
}
// One job's lock mark from facts.lock(out): undefined = unknown (no ps this pass: the mark stands until it is stale),
// null = not waiting, else lockwaits.mjs lockWaits' answer. Answers whether the row changed.
function lockMark(box, a, facts, now) {
  const l = facts && typeof facts.lock === "function" ? facts.lock(a.task.out) : undefined;
  if (l === undefined) return false;
  const was = a.task.lock;
  if (!l) { if (!was) return false; delete a.task.lock; a.rev = ++box.last; return true; }
  const name = cleanText(l.name, 40, true) || "a lock", by = lockBy(box, l.holder);
  a.task.lock = {name, by, since: was && was.name === name && lockWaitNow(was, now) ? was.since : +l.since || now, at: now};
  a.task.lockAt = now;
  if (!was || was.by !== by || was.name !== name || !lockWaitNow(was, now)) a.rev = ++box.last;
  return true;
}
// The agents whose live jobs (services and Monitors aside) all wait on a lock.
function lockAgents(box, now) {
  const rows = [...box.agents, ...box.young];
  let changed = false;
  for (const a of rows) {
    if (a.task) continue;
    const jobs = sameRun(a) ? rows.filter(x => x.task && sameRun(x) && !x.task.service && x.task.type !== "monitor" && (x.parent === a.id || (a.aka && x.parent === a.aka) || (a.bg || []).includes(x.id))) : [];
    const locks = jobs.map(x => lockOf(x, now));
    const was = a.lockWait;
    if (!jobs.length || locks.some(l => !l)) { if (was) { delete a.lockWait; a.rev = ++box.last; changed = true; } continue; }
    const first = locks.reduce((m, l) => l.since < m.since ? l : m);
    a.lockWait = {name: first.name, by: first.by, since: first.since, at: now}; changed = true;
    if (!was || was.by !== first.by || was.name !== first.name || !lockWaitNow(was, now)) a.rev = ++box.last;
  }
  return changed;
}
// Orphaned (to-do #832: a 6-hour `until [ -s <task>.output ]; do sleep 5; done` on the empty output file of a task that
// had ended). A live job whose command is such a loop, on a task output file that is empty, held open by no process, and
// whose task's row (when there is one) is finished, can never end: after AGENT_RECONCILE_MISSES passes that say so it is
// flagged "Orphaned" under Needs a look, with Stop (agentsStop; the board asks first). task.orphan = {on, since, at, n}.
const ORPHAN_LOOP = /\b(?:until\s+(?:\[|test)\s+-s|while\s+(?:\[|test)\s+!\s+-s)\s+["']?(\S*\/tasks\/[\w-]{1,64}\.output)["']?(?=\s|;|$)/;
export const orphanWaitOf = cmd => (ORPHAN_LOOP.exec(String(cmd || "")) || [])[1] || "";
const orphanOut = (box, a) => { const p = a.task ? orphanWaitOf(a.task.cmd) : ""; if (!p) return null; const x = taskFind(box, taskOutputOf(p)); return {out: (x && x.task && x.task.out) || p, row: x && x.task && x !== a ? x : null}; };
export const orphanNow = (a, now = Date.now()) => !!(a && a.task && sameRun(a) && a.task.orphan && a.task.orphan.n >= AGENT_RECONCILE_MISSES && now - +a.task.orphan.at < 5 * 60 * 1000);
function orphanMark(box, a, facts, now) {
  const w = orphanOut(box, a), f = w && facts && typeof facts.awaited === "function" ? facts.awaited(w.out) : null;
  const was = a.task.orphan;
  if (w && !f) return false; // unknown this pass
  if (!w || !(f.empty === true && f.held === false && (!w.row || finished(w.row)))) { if (!was) return false; delete a.task.orphan; a.rev = ++box.last; return true; }
  const flagged = orphanNow(a, now);
  a.task.orphan = {on: w.row ? cleanText(w.row.label, 80, true).replace(/["\u201c\u201d{}]/g, "'") : was ? was.on : "", since: was ? was.since : now, at: now, n: Math.min((was ? +was.n || 0 : 0) + 1, 99)};
  if (orphanNow(a, now) !== flagged) a.rev = ++box.last;
  return true;
}
// Stop from the board (the route has checked who asked): an orphaned job, or (to-do #958) a live job under Needs a look
// as Stuck or "may be stuck" (agentStopsJob). agentsStopCheck throws 404 / 409 and answers the row; the server stops its
// processes, then agentsStopClose ends the row.
export const agentStopsJob = (a, kind) => !!a && jobStops(!!a.task, a.state, kind); // views/agents.mjs
export function agentsStopCheck(box, rawId, now = Date.now()) {
  const id = cleanId(rawId);
  const a = id && box.agents.find(x => x.id === id);
  if (!a) throw new AgentError("no such agent", 404);
  if (!agentStopsJob(a, orphanNow(a, now) ? "orphaned" : agentShow(a, now).kind)) throw new AgentError("only a job that is orphaned or stuck can be stopped from the board", 409);
  return a;
}
export function agentsStopClose(box, a, now = Date.now()) {
  if (!a.task || !sameRun(a)) return false;
  taskEnd(a, "stopped", "Stopped by " + USER_NAME, now, {}, WHY.user);
  a.stateBy = "board"; a.ended = WHY.user; delete a.stopBy; delete a.rc; delete a.task.orphan;
  a.rev = ++box.last;
  return true;
}
const jobBusyNow = (a, now) => !!(a && a.task && +a.task.busyAt > 0 && now - +a.task.busyAt < AGENT_BUSY_FRESH_MS);
// Since when a busy job has been quiet (its last new output, else its start), or 0: not busy now, or not quiet that long.
export function jobQuietSince(a, now = Date.now()) {
  if (!a || !a.task || !sameRun(a) || a.task.service || a.task.type === "monitor" || !jobBusyNow(a, now)) return 0;
  const out = jobOutLife(a);
  return out && now - out >= AGENT_STUCK_MS ? out : 0;
}
// A job that waits on something outside (a CI run, another job) polls: its CPU says nothing (to-do #405 stays as it was).
export const jobWaits = a => !!(a.task && (waitKeyOf(a.task.cmd) || /^(?:Wait|Poll|Block)/i.test(String(a.label || ""))));
// ps -axo pid=,ppid=,time=[,command=] as Map pid → {ppid, cpu (seconds), command?} (the command: bridge/lockwaits.mjs). time: macOS "12:34.56", Linux "[D-]HH:MM:SS".
export function psParse(text) {
  const m = new Map();
  for (const l of String(text || "").split("\n")) {
    const x = /^\s*(\d+)\s+(\d+)\s+(?:(\d+)-)?([\d:.]+)(?:\s+(\S.*?))?\s*$/.exec(l);
    if (!x) continue;
    let cpu = 0; for (const p of x[4].split(":")) cpu = cpu * 60 + (+p || 0);
    m.set(+x[1], {ppid: +x[2], cpu: cpu + (+x[3] || 0) * 86400, ...(x[5] ? {command: x[5]} : {})});
  }
  return m;
}
// Each key's processes: its roots and all their descendants, Map key → Map pid → cpu. procs: psParse's; roots: Map key →
// [pid]. One index of children for all keys; at most 500 processes a key.
export function procTrees(procs, roots) {
  const kids = new Map();
  for (const [pid, p] of procs) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(pid); }
  const out = new Map();
  for (const [key, pids] of roots) {
    const tree = new Map(), todo = [...pids];
    while (todo.length && tree.size < 500) { const pid = todo.pop(); if (tree.has(pid) || !procs.has(pid)) continue; tree.set(pid, procs.get(pid).cpu); for (const k of kids.get(pid) || []) todo.push(k); }
    out.set(key, tree);
  }
  return out;
}
// Did a job work between two samples {at, cpu: Map pid → seconds, sizes: Map file → bytes}? true: its processes (those
// in both samples: a short-lived child of a poll loop is in one) used AGENT_BUSY_CPU of the time between, or a file one
// of them writes grew. false: neither. null: no earlier sample, or no process known.
export function jobBusy(prev, cur) {
  if (!prev || !cur || !cur.cpu || !cur.cpu.size || !(cur.at > prev.at)) return null;
  let used = 0;
  for (const [pid, c] of cur.cpu) if (prev.cpu && prev.cpu.has(pid)) used += Math.max(0, c - prev.cpu.get(pid));
  if (used >= AGENT_BUSY_CPU * (cur.at - prev.at) / 1000) return true;
  if (cur.sizes && prev.sizes) for (const [file, n] of cur.sizes) if (prev.sizes.has(file) && n > prev.sizes.get(file)) return true;
  return false;
}
// What a stuck row last did, one short line: an agent's own last step (its hand status, else the hook's last tool call
// description), a job's last output line. Display only.
export function stuckWhat(a, now = Date.now()) {
  if (checkNow(a, now)) return a.check.why; // the Work check named it (story #170): its words, not "no output since it started"
  if (a.task) { const l = Array.isArray(a.task.tail) && a.task.tail.length ? a.task.tail[a.task.tail.length - 1] : ""; return l ? `last output "${clip(l, 80)}"` : "no output since it started"; }
  const t = handStatus(a) ? a.status : a.act && a.act.text || "";
  return t && t !== "Started" ? clip(t, 80) : "nothing since it started";
}
// The Work check's mark (story #170, bridge/workcheck.mjs): `check: {why, since, at}` on a live row the "work" watcher
// found stuck; `at` is its newest pass that said so. Said on the row (agentShow, stuckWhat) only while the watcher stands
// by it: a mark not said again for WORK_CHECK_FRESH_MS (two passes and slack) is stale.
export const WORK_CHECK_FRESH_MS = 25 * 60 * 1000;
// Seen (his tap, agentsSeen) after the mark was made puts it away until the reason changes (review R9).
export const checkNow = (a, now = Date.now()) => !!(a && a.check && sameRun(a) && typeof a.check.why === "string" && a.check.why && now - (+a.check.at || 0) < WORK_CHECK_FRESH_MS && !(+a.seenAt >= (+a.check.since || 0)));
// The stuck facts of a live row at `now`, or null: {what, since}. An agent: its silent stall (agentsStalls stores it). A
// job: AGENT_STUCK_MS with no new output and no busy mark (jobLife), unless it is a service or a Monitor (they are quiet
// by design) or he tapped Seen since.
export function agentStuck(a, now = Date.now()) {
  if (!a || !sameRun(a)) return null;
  if (checkNow(a, now)) return {what: a.check.why, since: +a.check.since || 0}; // the Work check found it stuck (story #170)
  if (!a.task) return a.stall && a.stall.reason === "silent" ? {what: stuckWhat(a, now), since: +a.stall.since || 0} : null;
  if (a.task.service || a.task.type === "monitor") return null;
  if (jobWaitOn(null, a)) return null; // to-do #1054: a wait is quiet by design, never stuck at the source
  const life = jobLife(a);
  if (!life || now - life < AGENT_STUCK_MS || +a.seenAt >= life) return null;
  return {what: stuckWhat(a, now), since: life};
}
// Pure: the stall a row is in at `now`, or null. {reason: "waiting-permission", what, since} | {reason: "silent", since}.
export function agentStallOf(a, now, {promptMs = AGENT_STALL_PROMPT_MS, silentMs = AGENT_STALL_SILENT_MS, facts = null, box = null} = {}) {
  if (!a || a.task || !sameRun(a) || !(a.auto || a.aka)) return null;
  const p = openPermission(a);
  if (p) return now - p.since >= promptMs ? {reason: "waiting-permission", what: p.what, since: p.since} : null;
  if (liveChildOf(box, a)) return null; // to-do #1054: it waits on its own live job or helper, which says how it is doing
  const life = lifeOf(box, a, facts);
  return life > 0 && now - life >= silentMs ? {reason: "silent", since: life} : null;
}
// A real event clears the stall (the next sweep sets it again if the facts still say so).
const unstall = a => { if (!a.stall) return false; delete a.stall; return true; };
// From the bridge's sweep: stores each live row's stall and answers [{id, label, reason, tool?, since}] for the rows that
// just turned stalled (one per stall: a row already stalled is not answered again). The caller saves the box when
// `changed`. facts.commitAt(a): the newest commit time in the row's worktree (ms), or 0.
export function agentsStalls(box, now = Date.now(), opts = {}) {
  ensure(box);
  const fresh = [];
  let changed = false;
  for (const a of [...box.agents, ...box.young]) {
    if (!a.task && sameRun(a) && opts.facts && typeof opts.facts.commit === "function" && commitSet(a, opts.facts.commit(a))) { a.rev = ++box.last; changed = true; } // issue #435: its newest commit, served on the card
    const s = agentStallOf(a, now, {...opts, box});
    if (!s) { if (unstall(a)) { a.rev = ++box.last; changed = true; } continue; }
    if (a.stall && a.stall.reason === s.reason && a.stall.since === s.since) continue;
    const was = a.stall;
    a.stall = {reason: s.reason, since: s.since, at: now, ...(s.what ? {what: s.what} : {})};
    a.rev = ++box.last; changed = true;
    if (!was) fresh.push({id: a.id, label: agentsLabelOf(box, a.id) || a.id, reason: s.reason, since: s.since, ...(s.what ? {tool: stallTool(s.what)} : {})});
  }
  return {changed, fresh};
}
// The newest commit (or any HEAD move) in a row's worktree, ms, or 0: its reflog's mtime, so no git runs in the sweep.
export function worktreeCommitAt(a) {
  const wt = a && typeof a.worktree === "string" ? a.worktree : "";
  if (!wt || !path.isAbsolute(wt)) return 0;
  try {
    let g = path.join(wt, ".git");
    if (fs.statSync(g).isFile()) { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, "utf8").slice(0, 2000)); if (!m) return 0; g = path.resolve(wt, m[1].trim()); }
    return fs.statSync(path.join(g, "logs", "HEAD")).mtimeMs;
  } catch { return 0; }
}
// The newest commit in a row's worktree (issue #435), from the tail of its reflog (no git process): {at (ms), sha (7),
// subject} or null. Only "commit…" entries (commit, amend, merge, initial) count: a checkout or reset is no commit.
export const COMMIT_SUBJECT_MAX = 120;
export function worktreeCommit(a) {
  const wt = a && typeof a.worktree === "string" ? a.worktree : "";
  if (!wt || !path.isAbsolute(wt)) return null;
  try {
    let g = path.join(wt, ".git");
    if (fs.statSync(g).isFile()) { const m = /^gitdir:\s*(.+)$/m.exec(fs.readFileSync(g, "utf8").slice(0, 2000)); if (!m) return null; g = path.resolve(wt, m[1].trim()); }
    const file = path.join(g, "logs", "HEAD"), size = fs.statSync(file).size, n = Math.min(size, 16384), buf = Buffer.alloc(n);
    const fd = fs.openSync(file, "r"); try { fs.readSync(fd, buf, 0, n, size - n); } finally { fs.closeSync(fd); }
    return reflogCommit(buf.toString("utf8"));
  } catch { return null; }
}
// Pure: the newest commit entry of reflog text, or null. A line: "<old> <new> <who> <<email>> <unix s> <tz>\t<message>".
export function reflogCommit(text) {
  const lines = String(text || "").split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = /^[0-9a-f]{40,64} ([0-9a-f]{40,64}) .*? (\d{9,11}) [+-]\d{4}\tcommit\b[^:]*: ?(.*)$/.exec(lines[i]);
    if (m) return {at: +m[2] * 1000, sha: m[1].slice(0, 7), subject: cleanText(m[3], COMMIT_SUBJECT_MAX, true)};
  }
  return null;
}
// Stores a row's newest commit; true when it changed (none: the field goes).
function commitSet(a, c) {
  if (!c || !(+c.at > 0)) { if (!a.commit) return false; delete a.commit; return true; }
  if (a.commit && a.commit.sha === c.sha && a.commit.at === c.at) return false;
  a.commit = {at: +c.at, sha: String(c.sha), subject: String(c.subject || "")};
  return true;
}
// "14:05": the Mac's local clock (the bridge and its clients are the same person's).
export const stallClock = t => { const d = new Date(+t || 0); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
// The ONE watcher line of a stall, built here from structured fields: the row id (ID_RE), the label (agentsLabelOf: one
// line, no double quotes, already on the board), a fixed reason word, the tool's name and the clock. No other worker text.
export function stallLine(n) {
  const id = ID_RE.test(String(n.id || "")) ? String(n.id) : "?";
  const label = cleanText(n.label, 80, true).replace(/["“”]/g, "'");
  const reason = n.reason === "waiting-permission" ? "waiting-permission " + stallTool(n.tool) : "silent";
  return `STALLED agent ${id} "${label}": ${reason} since ${stallClock(n.since)}`;
}
// The chat notes due (see AGENT_PROMPT_NOTE_MS): [{id, label, app, what}] for each prompt still open that long and not
// noted yet; each is marked noted, so the caller saves the box when the list is not empty.
export function agentsPromptNotes(box, now = Date.now(), wait = AGENT_PROMPT_NOTE_MS) {
  ensure(box);
  const out = [];
  for (const a of [...box.agents, ...box.young]) {
    if (!a.prompt || a.prompt.noted || finished(a) || now - (+a.prompt.at || 0) < wait) continue;
    a.prompt.noted = true;
    out.push({id: a.id, label: a.label || a.id, app: a.app || "", what: a.prompt.what, ...(a.prompt.why ? {why: a.prompt.why} : {})});
  }
  return out;
}
function autoEvent(box, ev, now) {
  ensure(box);
  if (!ev || typeof ev !== "object" || Array.isArray(ev)) throw new AgentError("an automatic event needs a JSON object");
  const event = String(ev.event == null ? "" : ev.event);
  if (!AGENT_AUTO_EVENTS.includes(event)) throw new AgentError("event must be one of " + AGENT_AUTO_EVENTS.join(", "));
  const idOf = (k, need) => {
    const v = ev[k] == null ? "" : String(ev[k]);
    if (!v && !need) return "";
    if (!ID_RE.test(v)) throw new AgentError(k + " must match " + ID_RE.source);
    return v;
  };
  const touch = a => { a.lastAt = now; delete a.quietAt; delete a.stall; a.rev = ++box.last; return {changed: true, agent: a}; }; // any real event ends a stall (agentsStalls)
  if (sessionPid(box, ev, now)) box.pidNew = true;

  if (event === "spawn") {
    const session = idOf("session", true), toolUseId = idOf("toolUseId", true);
    const note = {session, toolUseId, label: cleanText(ev.description, 80, true), model: cleanText(ev.model, 40, true), agentType: cleanText(ev.agentType, 40, true) || "general-purpose", brief: cleanText(ev.prompt, {bytes: AGENT_TEXT_MAX}), parent: idOf("parent", false), at: now};
    // the brief's "Worktree: … Branch: …" (#2009, the hook parses it): only well-formed fields are kept, nothing else of the prompt
    const place = {};
    for (const k of ["repo", "branch", "worktree"]) { try { const v = agentLinks({[k]: ev[k]})[k]; if (v != null) place[k] = v; } catch (err) {} } // a bad field is dropped alone
    if (place.worktree) { const alts = wtAltsOf(ev.worktrees); if (alts.length) place.alts = alts; note.place = place; }
    const todos = (Array.isArray(ev.todos) ? ev.todos : []).map(Number).filter(n => Number.isInteger(n) && n > 0 && n < 1e9).slice(0, AGENT_TODOS_MAX); // the brief's "To-do: #41" line (the hook parses it)
    if (todos.length) note.todos = [...new Set(todos)];
    if (todos.length && Number.isInteger(ev.part) && ev.part > 0 && ev.part < 100) note.part = ev.part; // its "Part: n" line (story #460 AC8)
    { const ref = ev.story == null ? null : storyRef(ev.story); if (ref) note.story = ref; } // the brief's "Story: owner/repo#12" line (story #282, the hook parses it)
    const steps = Array.isArray(ev.steps) ? stepsOf(ev.steps) : []; // the brief's numbered list (to-do #301, the hook parses it)
    if (steps.length >= 2) note.steps = steps.map(x => x.text);
    box.spawns = box.spawns.filter(s => s.toolUseId !== toolUseId && now - s.at < AGENT_SPAWN_MS);
    box.spawns.push(note);
    box.spawns = box.spawns.slice(-AGENT_SPAWNS_MAX);
    return {changed: true};
  }
  if (event === "session-end") {
    const session = idOf("session", true);
    if (["clear", "resume"].includes(String(ev.reason || ""))) return {changed: false}; // whether background agents outlive /clear or /resume is unknown (R11)
    let changed = false;
    for (const a of [...box.agents, ...box.young]) if (a.session === session && (a.auto || a.aka) && sameRun(a)) { if (a.task) taskEnd(a, "stopped", SESSION_ENDED, now, null, WHY.session); else { autoState(a, "stopped", SESSION_ENDED, now); a.stopBy = "auto"; a.ended = WHY.session; } touch(a); changed = true; }
    return {changed};
  }
  if (event === "failed") {
    const toolUseId = idOf("toolUseId", true);
    const a = [...box.agents, ...box.young].find(x => x.toolUseId === toolUseId && (x.auto || x.aka));
    if (!a || !sameRun(a)) return {changed: false};
    autoState(a, "failed", cleanText(String(ev.error || "").split("\n").find(l => l.trim()) || "The spawn failed", 300, true), now);
    return touch(a);
  }

  if (event === "call-end") { // a worker's Bash that ticked has ended (to-do #1104): its noted calls end with it
    const agentId = idOf("agentId", true), callId = idOf("callId", true), was = (box.calls || []).length;
    box.calls = (box.calls || []).filter(x => !(x.agentId === agentId && x.callId === callId));
    return {changed: box.calls.length !== was};
  }
  if (event === "tasks") return tasksSync(box, idOf("session", true), ev.tasks, !!ev.capped, now);
  if (event === "task") {
    const session = idOf("session", true), taskId = idOf("taskId", true), parent = idOf("agentId", false);
    if (parent && ID_RE.test(String(ev.callBg || ""))) for (const c of box.calls || []) if (c.agentId === parent && c.callId === String(ev.callBg)) c.bg = true; // a ticking Bash moved to the background: its note keeps its 11 minutes (to-do #1104)
    if (ev.ignore === true) { box.mainSession = session; box.taskIgnore = [...(box.taskIgnore || []).filter(x => x.id !== taskId), {id: taskId, session, at: now}].slice(-TASK_IGNORE_MAX); return {changed: true}; } // the watcher: never a row, also when a Stop lists it
    let changed = false, row = null;
    const p = parent ? autoFind(box, parent) : null;
    if (p && !p.task) { p.bg = [...(p.bg || []).filter(x => x !== taskId), taskId].slice(-AGENT_BG_MAX); changed = true; } // its own background work (#1784)
    const r = taskUpsert(box, session, {id: taskId, type: ev.type, label: ev.label, auto: ev.auto === true, cmd: ev.cmd, out: ev.out, status: "running", system: ev.system === true, service: ev.service === true}, parent && p ? parent : "", now);
    if (r) { changed = true; row = r; }
    return changed ? {changed: true, ...(row ? {agent: row} : {})} : {changed: false};
  }

  // a SubagentStop names the session's background work too (the same list as a Stop): it is read before the agent lookup
  let listedChanged = false;
  if (event === "stop" && Array.isArray(ev.tasks) && ID_RE.test(String(ev.session || ""))) listedChanged = tasksSync(box, String(ev.session), ev.tasks, !!ev.capped, now).changed;
  const agentId = idOf("agentId", true);
  let a = autoFind(box, agentId);
  if (a && a.task) a = null; // a task row is never an agent's
  // this agent's earlier foreground calls have ended: it makes a new one, or it stopped (to-do #1104)
  let callsGone = false;
  if (event === "activity" && ID_RE.test(String(ev.callId || ""))) callsGone = callsEnd(box, agentId, String(ev.callId)); // a new Bash call: the earlier ones ended
  if (event === "stop") callsGone = callsEnd(box, agentId, "", true);
  if (!a && event === "activity" && (ev.step || ev.stepsSelf === true)) return {changed: rowlessNote(box, ev, now) || callsGone || listedChanged};
  const create = (agentType) => {
    if (handTaken(box, agentId)) return null; // a hand-made row with that very id is reached only through --agent-link
    box.made = box.made.filter(t => now - t < 60000);
    if (box.made.length >= AGENT_NEW_PER_MIN) throw new AgentError("too many new agent rows; wait a minute", 429);
    box.made.push(now);
    const row = {id: agentId, auto: true, label: agentType || "agent", model: "", state: "running", startedAt: now, brief: "", messages: [], agentType: agentType || "", turns: 0, lastAt: now, stateAt: now, act: {text: "Started", at: now}};
    box.young.push(row);
    while (box.young.length > AGENTS_YOUNG_MAX) box.young.shift();
    return row;
  };
  // The spawn's note on its agent's row. Exact (the default): the note is this agent's for sure (its tool use id, or the
  // only note it could be). A guess (to-do #737: a start with two notes it could be; only the launch result or the
  // agent's own tool call names the spawn): the label, model and brief for the screen until the exact one replaces them,
  // never its steps, to-dos or place (a row ran with another worker's steps), and the note stays free for its agent.
  const fromSpawn = (row, s, guess = false) => {
    if (!s) return;
    const moved = !guess && (row.spawnGuess || (row.toolUseId && row.toolUseId !== s.toolUseId)); // it showed another spawn's note until now
    if (guess) { if (row.toolUseId || row.spawnGuess) return; row.spawnGuess = s.toolUseId; }
    else {
      if (moved) for (const x of box.spawns) if (x !== s && x.claimedBy === agentId) delete x.claimedBy;
      if (moved && row.steps && row.steps.every(x => !x.at) && !row.touched) delete row.steps; // the other note's list, never ticked
      if (moved && !row.touched) { delete row.todoIds; delete row.todoPart; }
      if (moved && row.storyAuto) { delete row.story; delete row.storyAuto; } // the other note's story: never one set by hand
      delete row.spawnGuess; s.claimedBy = agentId; row.toolUseId = s.toolUseId;
    }
    const own = (row.auto && !row.touched) || !!moved; // a hand-made (linked) or touched row keeps what it was given
    if (s.label && row.auto && !row.handLabel) row.label = s.label;
    if (s.model && !row.resolved && (own || !row.model)) row.model = s.model;
    if (s.brief && (own || !row.brief)) row.brief = s.brief;
    if (s.parent) row.parent = s.parent;
    if (!row.session) row.session = s.session;
    if (guess) return;
    if (s.place && s.place.alts) for (const p of s.place.alts) addAlt(row, p); // every path the brief's Worktree line named (to-do #400)
    if (s.place) setPlace(row, s.place); // never over a place set by hand, nor after --worktree none (placeOff)
    if (s.todos && !row.todoIds) { row.todoIds = s.todos; if (s.part) row.todoPart = s.part; } // the to-do rows it works on: server.mjs marks them started (on part n, story #460)
    if (s.story && !row.story && !row.storyOff) { row.story = s.story; row.storyAuto = true; } // its story (story #282): never over one set by hand
    if (s.steps && !(row.steps && row.steps.length)) row.steps = stepsOf(s.steps); // a list given by hand is kept
  };

  if (event === "start") {
    const session = idOf("session", false), agentType = cleanText(ev.agentType, 40, true);
    if (!a && ownerEndedAt(box, agentId) != null) return {changed: false}; // to-do #990: a finished agent whose row is archived, woken (its own leftover background work, or a message): never a fresh row ('general-purpose', "Waiting on its report" for a day). Its own next tool call or report brings its old row back (agentsUnarchive).
    if (!a) {
      a = create(agentType);
      if (!a) return {changed: false};
      if (session) a.session = session;
      const app = cleanId(ev.app); if (app) a.app = app;
      const exact = ID_RE.test(String(ev.toolUseId || "")) ? box.spawns.find(s => s.toolUseId === String(ev.toolUseId) && (!s.claimedBy || s.claimedBy === agentId)) : null;
      const notes = exact ? [exact] : box.spawns.filter(s => !s.claimedBy && s.session === session && s.agentType === (agentType || "general-purpose") && now - s.at < AGENT_SPAWN_MS).sort((p, q) => p.at - q.at);
      fromSpawn(a, notes[0], notes.length > 1); // two it could be: a guess for the screen only
      described(a, ev); // no note (missed, or older than AGENT_SPAWN_MS): the Agent description from its meta file (to-do #990)
    }
    a.turns = (+a.turns || 0) + 1;
    // a finished row is never reopened by a SubagentStart alone (to-do #187: a TaskStop after --agent-done sent one, and the
    // row read running, then 'silent', for 3 h). Only the agent's own next tool call (activity, below) or a hand
    // --agent-resumed moves it again (REOPENS).
    if (finished(a)) return {changed: true, quiet: true, agent: a};
    unrefuse(a, now);
    delete a.hb; delete a.stopBy;
    autoState(a, "running", a.turns > 1 ? "Resumed" : "Started", now);
    return touch(a);
  }
  if (event === "launched") {
    const toolUseId = idOf("toolUseId", false);
    const s = toolUseId ? box.spawns.find(x => x.toolUseId === toolUseId) : null;
    if (!a) { a = create(s ? s.agentType : cleanText(ev.agentType, 40, true)); if (!a) return {changed: false}; }
    fromSpawn(a, s);
    if (toolUseId) a.toolUseId = toolUseId;
    if (ev.resolvedModel) { const m = shortModel(ev.resolvedModel); if (m) { a.model = m; a.resolved = true; } }
    if (String(ev.status || "") === "completed" && (sameRun(a) || a.stopBy === "auto")) {
      const report = reportOf(ev.content);
      if (report && mayReport(a)) a.report = report;
      setResult(a, ev.result, ev.content, now);
      lateEnd(a); autoState(a, "done", "Finished: report delivered", now); delete a.stopBy;
      return {...touch(a), reported: true};
    }
    return touch(a);
  }
  if (!a) return {changed: listedChanged || callsGone};
  if (event === "prompt") {
    if (ev.clear === true) { if (!a.prompt) return {changed: false}; delete a.prompt; return touch(a); } // answered: the worker moved on (a sign of life)
    if (finished(a)) return {changed: false};
    const what = clip(jobCommand(ev.what) || "a tool", AGENT_PROMPT_MAX); // masked again here: the hook's masking is not trusted alone
    const key = PROMPT_KEY.test(String(ev.key || "")) ? String(ev.key) : "w:" + what;
    const why = Object.hasOwn(PROMPT_WHY, String(ev.why)) ? String(ev.why) : "";
    if (a.prompt && /^c:/.test(a.prompt.key) && why === "timeout") { a.prompt = {...a.prompt, what, key, why}; a.rev = ++box.last; return {changed: true, agent: a}; } // the card the sweep already turned into this prompt: same wait, same clock
    if (a.prompt && a.prompt.key === key) { // the same prompt re-sent; a new reason (its card timed out) is kept
      if (!why || a.prompt.why === why) return {changed: false};
      a.prompt.why = why; a.rev = ++box.last; return {changed: true, agent: a}; // the hook re-sent it (its card timed out): the worker did not move, so a stall stands
    }
    a.prompt = {what, key, at: now, ...(why ? {why} : {})};
    const y = box.young.indexOf(a);
    if (y >= 0 && promote(box, a)) { box.young.splice(y, 1); delete a.unlisted; } // listed at once: a stuck worker must not wait out its young time unseen
    return touch(a);
  }
  if (event === "refused") {
    if (finished(a)) return {changed: false};
    const what = clip(jobCommand(ev.what) || "a tool", AGENT_PROMPT_MAX); // masked again here: the hook's masking is not trusted alone
    const why = Object.hasOwn(REFUSED_WHY, String(ev.why)) ? String(ev.why) : "";
    a.refused = {what, at: now, ...(why ? {why} : {}), ...(cleanText(ev.reason, 200, true) ? {reason: cleanText(ev.reason, 200, true)} : {})};
    const y = box.young.indexOf(a);
    if (y >= 0 && promote(box, a)) { box.young.splice(y, 1); delete a.unlisted; } // listed at once, as a prompt is
    return touch(a);
  }
  if (event === "activity") {
    const mine = ID_RE.test(String(ev.toolUseId || "")) && a.toolUseId !== String(ev.toolUseId) && (a.auto || a.aka) ? box.spawns.find(s => s.toolUseId === String(ev.toolUseId) && (!s.claimedBy || s.claimedBy === agentId)) : null;
    if (mine) fromSpawn(a, mine); // the hook read which spawn made this agent (to-do #737): the row takes that note, whatever its start took
    const relabeled = described(a, ev), moved = unrefuse(a, now); // it went on past the refusal (to-do #990, msg #1081)
    const learned = actPlaceStep(box, a, ev, now) || !!mine || relabeled || moved; // its own `git worktree add` and --agent-step (to-do #400)
    const what = cleanText(ev.what, 300, true) || "Working";
    const revive = a.state === "waiting" || (finished(a) && a.stateBy !== "hand" && a.stateBy !== "board");
    const ciNew = ev.ci === true && !a.ciAt; // the hook saw a push, a PR or a CI wait (to-do #324): the steps-done line names it
    if (ev.ci === true) a.ciAt = now; // a real tool call from it (PreToolUse) runs a row an event ended again (REOPENS); one ended by hand or on the board moves only by hand
    if (!revive && !ciNew && a.act && a.act.text === what && !a.quietAt) {
      if (now - (+a.lastAt || 0) < 60000) { if (learned) { a.rev = ++box.last; return {changed: true, agent: a}; } return {changed: false}; }
      a.lastAt = now; unstall(a); a.rev = ++box.last; return {changed: true, agent: a}; // a new rev (at most once a minute): the line leads with this activity time (to-do #532), so the board must get it
    }
    if (revive) { if (finished(a)) delete a.hb; delete a.stopBy; autoState(a, "running", what, now); } // a new turn: the hand-back mark is per turn
    else a.act = {text: what, at: now};
    return touch(a);
  }
  if (event === "message") {
    const text = cleanText(ev.text, AGENT_MSG_MAX);
    if (!text) return {changed: false};
    a.messages.push({at: now, from: ev.from === "main" ? "main" : "agent", text});
    a.messages = a.messages.slice(-AGENT_MSGS_MAX);
    const st = ev.from === "main" && !a.task ? briefSteps(String(ev.text || "")) : null;
    const same = st && Array.isArray(a.steps) && st.length === a.steps.length && st.every((t, i) => cleanText(t, STEP_TEXT_MAX, true) === a.steps[i].text);
    if (st && !same) resumeBrief(a, String(ev.text || "")); // the same list again (a send-back already took it: issue #434) keeps its ticks
    return touch(a);
  }
  if (event === "handback") { // pre = an attempt; only post (PostToolUse, which fires: capture 049) is a delivery (code review F1)
    if (ev.phase !== "post") { if (a.hb === "pre" || a.hb === "post") return {changed: false}; a.hb = "pre"; return {changed: true, quiet: true, agent: a}; }
    const report = reportOf(ev.text);
    if (report && mayReport(a)) a.report = report;
    a.hb = "post";
    setResult(a, ev.result, ev.text, now);
    if (sameRun(a) || a.stopBy === "auto") { delete a.stopBy; lateEnd(a); autoState(a, "done", "Finished: report delivered", now); }
    return {...touch(a), reported: true};
  }
  if (event === "bg") {
    const taskId = idOf("taskId", true);
    a.bg = [...(a.bg || []).filter(x => x !== taskId), taskId].slice(-AGENT_BG_MAX);
    return {changed: true, quiet: true, agent: a};
  }
  // stop. The hook may add {repo, branch, worktree}: the agent's cwd when it is a linked git worktree (#2001); kept only
  // on a row with no place yet, and recorded whatever the row's state.
  const placed = setPlace(a, {repo: ev.repo, branch: ev.branch, worktree: ev.worktree});
  if (!sameRun(a)) { if (!placed) return {changed: listedChanged}; a.rev = ++box.last; return {changed: true, agent: a}; } // never touches paused, done, failed or stopped
  if (a.hb === "post") { autoState(a, "done", "Finished: report delivered", now); return touch(a); }
  if (a.hb === "pre") { autoState(a, "stopped", "Stopped; hand-back not delivered", now); a.stopBy = "auto"; return touch(a); }
  const inFlight = (Array.isArray(ev.inFlight) ? ev.inFlight : []).slice(0, AGENT_BG_MAX).map(String).filter(x => ID_RE.test(x));
  // its own work (#1784): bg events, the ids its transcript names (a Bash moved to the background, a Monitor, a background
  // agent: the hook reads them), and the agents it launched. background_tasks itself is the whole session's, no owner.
  const own = (Array.isArray(ev.own) ? ev.own : []).slice(0, AGENT_BG_MAX).filter(x => typeof x === "string" && ID_RE.test(x));
  const kids = [...box.agents, ...box.young].filter(x => x.parent === agentId && sameRun(x)).map(x => x.id);
  const mine = [...new Set([...(a.bg || []), ...own, ...kids])].filter(x => inFlight.includes(x));
  if (mine.length) { autoState(a, "waiting", `Waiting on its own background work (${mine.length})`, now); return touch(a); }
  autoState(a, "stopped", a.report ? "Stopped (reported earlier)" : (a.bg || []).length ? "Stopped; background work may still be running" : "Stopped without a report", now);
  a.stopBy = "auto";
  return touch(a);
}

// ---- background work rows (see AGENT_TASK_TYPES above)
const tasksBase = () => process.env.BRIDGE_TASKS_BASE || path.join("/private/tmp", "claude-" + (process.getuid ? process.getuid() : 0));
const PART_RE = /^[\w.-]{1,200}$/;
// The output path Claude Code gives a task: <base>/<project>/<session>/tasks/<id>.output, the base this user's own
// (claude-<uid>), the session and id the row's. Anything else is not kept (and never read).
export function taskOutOk(out, id, session) {
  if (typeof out !== "string" || out.length > 1000) return false;
  const base = tasksBase();
  if (!out.startsWith(base + "/")) return false;
  const parts = out.slice(base.length + 1).split("/");
  return parts.length === 4 && parts.every(x => PART_RE.test(x) && x !== "." && x !== "..") && parts[1] === session && parts[2] === "tasks" && parts[3] === id + ".output";
}
const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b[@-Z\\-_]/g;
const EXIT_RE = /^\[exited with code (-?\d{1,4})\]$/;
const STOP_RE = /^\[(killed|stopped|timed out)\]$/i; // Claude Code's last line of a task that was stopped (seen: [killed]) or ran out of time
// The end of a task's output file, as data: {lines (the last AGENT_TASK_TAIL_LINES, cleaned, 200 characters each), exit
// (the code on an `[exited with code N]` last line, else null), mtime} | {gone: true} (no file) | null (refused: not a
// plain file, a link, a path that is not the task's). Opens with O_NOFOLLOW and reads from the descriptor: never more
// than AGENT_TASK_TAIL_BYTES, never a FIFO (O_NONBLOCK, then fstat).
export function taskTail(out) {
  let real;
  try { real = fs.realpathSync(out); } catch (err) { return err && err.code === "ENOENT" ? {gone: true} : null; }
  let base; try { base = fs.realpathSync(tasksBase()); } catch (err) { return null; }
  if (real !== path.join(base, path.relative(tasksBase(), out))) return null; // a link anywhere on the way (a subagent's .output is a link to its transcript)
  let fd;
  try {
    fd = fs.openSync(out, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return null;
    const n = Math.min(st.size, AGENT_TASK_TAIL_BYTES), buf = Buffer.alloc(n);
    if (n) fs.readSync(fd, buf, 0, n, st.size - n);
    let text = buf.toString("utf8").replace(ANSI, "");
    if (st.size > n) text = text.slice(text.indexOf("\n") + 1); // a cut first line is dropped
    const lines = text.split("\n").map(l => { const parts = l.split("\r"); return parts[parts.length - 1]; }).map(l => cleanText(l, 200, true)).filter(Boolean);
    const m = lines.length ? EXIT_RE.exec(lines[lines.length - 1]) : null;
    const sm = !m && lines.length ? STOP_RE.exec(lines[lines.length - 1]) : null;
    if (m || sm) lines.pop();
    return {lines: lines.slice(-AGENT_TASK_TAIL_LINES), exit: m ? +m[1] : null, ...(sm ? {stop: /timed/i.test(sm[1]) ? "timeout" : "stopped", stopWord: sm[1].toLowerCase()} : {}), mtime: st.mtimeMs};
  } catch (err) { return err && err.code === "ENOENT" ? {gone: true} : null; } finally { if (fd != null) try { fs.closeSync(fd); } catch (err) {} }
}
const taskFind = (box, id) => [...box.agents, ...box.young].find(x => x.id === id) || null;
const taskStatus = s => { const x = String(s || "").toLowerCase(); return /^(completed?|done|finished|success)$/.test(x) ? "done" : /^(failed|error)$/.test(x) ? "failed" : /^(killed|stopped|cancell?ed)$/.test(x) ? "stopped" : "running"; };
// Ends a task row: the file's last word first (its exit code), else `state` with `line`. endedAt is the file's last change
// when that is earlier (a 10 s job found by the 60 s timer still counts as ended inside its first minute: never listed).
// `why` (docs/plans/2026-12-11-work-reconcile.md): the short reason a row was ended by inference rather than by its own
// finish, stored as `ended` and shown on the finished line ("ended: process gone"). The file's own last word wins over it.
// The Work check's end (#1421, bridge/workcheck.mjs WORK_CHECK_ENDS): a row whose process is gone or that waits on
// something already ended is ended by the bridge, not left for Claude to notice. A job keeps the exit its output shows;
// else stopped with the check's words as the reason. Its process (if any) is not killed. Answers whether it ended.
export function agentEndByCheck(box, a, why, now = Date.now()) {
  if (!a || finished(a) || !sameRun(a)) return false;
  const w = cleanText(why, 200, true) || "stuck";
  if (a.task) taskEnd(a, "stopped", "Ended by the Work check", now, null, w);
  else { autoState(a, "stopped", "Ended by the Work check", now); a.ended = w; }
  a.stopBy = "auto"; delete a.check; delete a.rc;
  a.rev = ++box.last;
  return true;
}
function taskEnd(a, state, line, now, t, why) {
  const tail = t || (a.task.out ? taskTail(a.task.out) : null);
  if (tail && tail.lines) { a.task.tail = tail.lines; a.task.mtime = tail.mtime; }
  if (tail && tail.exit != null) { a.task.exit = tail.exit; state = tail.exit === 0 ? "done" : "failed"; line = tail.exit === 0 ? "Finished" : "exit code " + tail.exit; why = ""; }
  if (tail && tail.exit == null && tail.stop) { if (tail.stop === "timeout") { state = "failed"; line = "Timed out"; } else { state = "stopped"; line = "Stopped"; } why = "output says " + (tail.stopWord || (tail.stop === "timeout" ? "timed out" : "stopped")); }
  autoState(a, state, line, now);
  if (why) a.ended = why;
  const end = tail && tail.mtime && tail.mtime < now && tail.mtime >= (+a.startedAt || 0) ? Math.round(tail.mtime) : now;
  a.endedAt = end; a.finishedAt = end;
}
// The hook's `system` / `service` flags (tools/bridge-hook.mjs reads them from the command, never sent), else the label's
// words: a system job runs the Roundhouse's own plumbing (hidden from the board's Work lane by default); a service is
// meant to run until stopped (tag "Service", status "up 1h", exempt from the 6 h staleness rule while its output file
// lives with no exit line). A Monitor is not a service by itself (to-do #958: most are waits, "until … done"): the hook
// says so from its command like any Bash; it is still never Stuck or "may be stuck" (agentStuck, taskLimit).
const SYSTEM_LABEL = /\bchanges?[- ]poll\b|\bto-?do[- ]sources[- ]poll\b|\bbridge watcher\b|\bterm-watch\b|\bupdate-bridges\b/i;
const LISTENER_LABEL = /^live updates for artifact\b/i;
const SERVICE_LABEL = /\b(?:serve[rs]?|serving|poll(?:s|er|ing)?|watch(?:es|er|ing)?|listen(?:s|er|ing)?|daemons?|on port \d+|ports? \d{2,5}|dev (?:server|bridge)|bridge server)\b/i;
const taskFlags = (a, t, label) => {
  let changed = false;
  // a page's own listener (the hook's `listener`; the label for a row from before it): served as the fact, and plumbing, so never counted
  if (!a.task.listener && (t.listener === true || (a.task.type === "monitor" && !a.task.cmd && LISTENER_LABEL.test(label)))) { a.task.listener = true; a.task.system = true; changed = true; }
  if (!a.task.system && (t.system === true || SYSTEM_LABEL.test(label))) { a.task.system = true; changed = true; }
  if (!a.task.service && a.task.type !== "workflow" && (t.service === true || (!/^(?:Waiting|Polling)\b/.test(label) && SERVICE_LABEL.test(String(label || "").replace(/\s*\([^()]*\)$/, ""))))) { a.task.service = true; changed = true; } // a wait is never a service; never by the place: "(x · watch)"
  return changed;
};
// A made-up label that says nothing gets a better one (2026-12-11): "Background command" or a wait named by a
// nameless file is made again from the command (else NO_COMMAND_LABEL); a wait on another job's output file
// ("Waiting for another job") takes that job's own label when the row is here and named ("Waiting for GitLab CI"), else
// the label of the agent that started it ("Waiting for: Fix !69's CI build break"); a description always wins (the
// caller never refines a named row).
// Pure in the label: the same inputs always give the same answer, so the hook's next copy of the old label never flips it.
const ANOTHER = /^Waiting for another job$/;
function refineLabel(box, label, cmd, parent) {
  let l = label;
  if (isBadLabel(l) || (l === NO_COMMAND_LABEL && cmd)) { const m = cmd ? cleanText(jobLabel(cmd), 80, true) : ""; l = m && !isBadLabel(m) ? m : NO_COMMAND_LABEL; }
  const other = ANOTHER.test(l) && taskOutputOf((/\S*\/tasks\/[\w-]{1,64}\.output\b/.exec(cmd || "") || [])[0]);
  if (other) {
    const x = taskFind(box, other) || [...box.agents, ...box.young].find(r => r.id === other && r.task);
    if (x && x.label && !ANOTHER.test(x.label) && !isBadLabel(x.label)) l = cleanText(/^Waiting for /.test(x.label) ? x.label : "Waiting for: " + x.label, 80, true);
  }
  if (ANOTHER.test(l) && parent) {
    const p = autoFind(box, parent) || [...box.agents, ...box.young].find(r => r.id === parent && !r.task);
    if (p && p.label && !p.task) l = cleanText("Waiting for: " + p.label, 80, true);
  }
  return l;
}
// A label the hook made up rather than a description (the type's word, or "Run <program> [<sub>]" from before
// tools/job-label.mjs knew the command): a later, better label replaces it.
const AUTO_LABEL = /^(?:Background command|Shell job|Monitor|Workflow|Run [\w.-]+)$/;
// Makes or refreshes one task row. Answers the row when something changed, else null. Never over a row that is not a
// task, a task of another session, or a finished one (an id is never revived).
function taskUpsert(box, session, t, parent, now) {
  const id = String(t.id || "");
  if (!ID_RE.test(id) || (box.taskIgnore || []).some(x => x.id === id)) return null;
  const type = AGENT_TASK_TYPES.includes(t.type) ? t.type : "shell";
  let label = cleanText(t.label, 80, true);
  const out = taskOutOk(t.out, id, session) ? t.out : "";
  const status = taskStatus(t.status);
  const cmd = typeof t.cmd === "string" ? cleanText(jobCommand(t.cmd), 300, true) : ""; // masked again here: never trust the sender's masking alone
  // a "description" that is only the command's text (an older hook sent it as a label): a made-up label instead
  if (label && t.auto !== true && cmd && isCommandText(label, cmd)) { label = cleanText(jobLabel(cmd), 80, true); t = {...t, auto: true}; }
  if (label && t.auto !== true && isBadLabel(label)) t = {...t, auto: true}; // a "description" that says nothing is not one
  if (t.auto === true || !label) { const was = taskFind(box, id) || {}; label = refineLabel(box, label || (type === "shell" ? NO_COMMAND_LABEL : ""), cmd || (was.task && was.task.cmd) || "", parent || was.parent); }
  let a = taskFind(box, id);
  if (a && (!a.task || a.session !== session || !sameRun(a))) return null;
  if (!a) {
    if (status !== "running") return null; // a task first seen finished is not news
    if (jobEndedBefore(box, id)) return null; // ended once, archived since: never a new row (AGENT_JOBS_ENDED_MAX)
    box.taskMade = (box.taskMade || []).filter(x => now - x < 60000); // its own budget: jobs never use up the agents' new rows
    if (box.taskMade.length >= AGENT_NEW_PER_MIN) return null;
    box.taskMade.push(now);
    a = {id, auto: true, label: label || (type === "monitor" ? "Monitor" : type === "workflow" ? "Workflow" : NO_COMMAND_LABEL), model: "", state: "running", startedAt: now, brief: "", messages: [], agentType: "", turns: 0, lastAt: now, stateAt: now, act: {text: "Running", at: now}, session, task: {type}};
    if (parent) a.parent = parent;
    if (cmd) a.task.cmd = cmd;
    if (t.auto === true || !label) a.task.autoLabel = true; else a.task.named = true; // named: a description, kept for good
    if (out) a.task.out = out;
    taskFlags(a, t, a.label);
    box.young.push(a);
    while (box.young.length > AGENTS_YOUNG_MAX) box.young.shift();
    a.rev = ++box.last;
    return a;
  }
  let changed = false;
  if (status === "running" && t.listed) { a.lastAt = Math.max(+a.lastAt || 0, now); box.taskAlive = true; } // listed running: alive (no rev: nothing shown changed)
  if (out && !a.task.out) { a.task.out = out; changed = true; }
  // a live row named by its own command's text is not named: it takes a made-up label now, and a better one later
  if (a.task.named && a.task.cmd && isCommandText(a.label, a.task.cmd)) {
    delete a.task.named; a.task.autoLabel = true;
    const l = cleanText(jobLabel(a.task.cmd), 80, true);
    if (l && l !== a.label) { a.label = l; changed = true; }
  }
  // a made-up label gives way (an old "Run gh" to "Waiting for GitHub CI"); a description never does. A row from before
  // the hook said `auto` is judged by its words (the old "Run <program>"), and then only by another made-up label.
  if (label && a.label !== label && !a.task.named && (a.task.autoLabel || (AUTO_LABEL.test(a.label) && (t.auto === true || /^(?:Background command|Shell job|Monitor|Workflow)$/.test(a.label))))) {
    a.label = label; changed = true;
    if (t.auto === true) a.task.autoLabel = true; else { delete a.task.autoLabel; a.task.named = true; }
  }
  if (cmd && a.task.cmd !== cmd) { a.task.cmd = cmd; changed = true; }
  if (parent && !a.parent) { a.parent = parent; changed = true; }
  if (taskFlags(a, t, a.label)) changed = true;
  if (status !== "running") { taskEnd(a, status, status === "done" ? "Finished" : status === "failed" ? "the command failed" : "Stopped", now); changed = true; }
  if (changed) a.rev = ++box.last;
  return changed ? a : null;
}
// A Stop / SubagentStop `background_tasks` list (the hook drops subagents and the watcher): makes the rows it has not seen,
// ends the ones listed as ended, and ends a running row of that session that the list no longer names once it has shown
// no new output for AGENT_TASK_GONE_MS (or has no output file). A capped list (more than the hook sends) ends nothing.
function tasksSync(box, session, list, capped, now) {
  if (!Array.isArray(list)) throw new AgentError("tasks must be a list");
  let changed = false;
  const named = new Set();
  for (const t of list.slice(0, 100)) {
    if (!t || typeof t !== "object" || !ID_RE.test(String(t.id || ""))) continue;
    named.add(String(t.id));
    if (taskUpsert(box, session, {...t, listed: true}, "", now)) changed = true;
  }
  if (box.taskAlive) { delete box.taskAlive; changed = true; }
  if (!capped) for (const a of [...box.agents, ...box.young]) {
    if (!a.task || a.session !== session || !sameRun(a) || named.has(a.id) || now - (+a.startedAt || 0) < AGENT_TASK_GRACE_MS) continue;
    const t = a.task.out ? taskTail(a.task.out) : null;
    if (t && t.exit == null && !t.stop && !t.gone && now - Math.max(+a.lastAt || 0, +t.mtime || 0) < AGENT_TASK_GONE_MS) continue; // still writing, or not long enough off the list
    taskEnd(a, "stopped", "No longer listed", now, t, "no longer listed"); a.rev = ++box.last; changed = true;
  }
  return {changed};
}
// Reads the output file of each live task row (at most every AGENT_TASK_POLL_MS a row; the clock lives here, not in the
// store): new output keeps it alive and refreshes its tail (rev at most every AGENT_TASK_REV_MS), an exit line ends it,
// a gone file stops it. Answers whether the box changed.
const taskPolled = new Map();
export function agentsTasksPoll(box, now = Date.now()) {
  let changed = false;
  for (const a of [...box.agents, ...box.young]) {
    if (!a.task || !a.task.out || !sameRun(a)) continue;
    if (now - (taskPolled.get(a.id) || 0) < AGENT_TASK_POLL_MS) continue;
    taskPolled.set(a.id, now);
    const t = taskTail(a.task.out);
    if (!t) continue;
    if (t.gone) { if (now - (+a.startedAt || 0) >= AGENT_TASK_GRACE_MS) { taskEnd(a, "stopped", "Output gone", now, {}, "output gone"); a.rev = ++box.last; changed = true; } continue; }
    if (t.exit != null || t.stop) { taskEnd(a, "done", "Finished", now, t); a.rev = ++box.last; changed = true; continue; }
    if (t.mtime !== a.task.mtime) {
      const fresh = JSON.stringify(t.lines) !== JSON.stringify(a.task.tail || []);
      if (fresh || a.task.outAt == null) a.task.outAt = fresh ? Math.min(now, Math.round(t.mtime)) : +a.startedAt || 0; // new output is a sign of life; the same lines again are not
      a.task.mtime = t.mtime; a.task.tail = t.lines; a.lastAt = Math.min(now, Math.round(t.mtime)); changed = true;
      if (fresh && now - (+a.task.tailAt || 0) >= AGENT_TASK_REV_MS) { a.task.tailAt = now; a.rev = ++box.last; }
    }
  }
  if (taskPolled.size > 500) for (const k of taskPolled.keys()) { taskPolled.delete(k); if (taskPolled.size <= 200) break; }
  return changed;
}

// The 60-second sweep (and on every read and automatic event): lapses pause requests (F3), marks quiet rows (30 min
// without an event), drops expired spawn notes, lists young rows that pass their young time or drops them when they ended before that
// untouched (review R3, 4.5). Bumps rev on each visible change. Answers whether anything changed.
// A service whose output file is still there with no exit line: its process lives (the output poll ends it when that changes).
const serviceLives = a => { if (!a.task.service || !a.task.out) return false; const t = taskTail(a.task.out); return !!t && !t.gone && t.exit == null && !t.stop; };
// When a job's owner finished, or null while it runs or none is known: its parent row (by id or aka), else the agent row
// whose `bg` names it, else an archived owner (box.ownerEnded). A live owner anywhere wins: never ended under one.
function ownerEnd(box, a) {
  const rows = [...box.agents, ...box.young].filter(x => !x.task && x !== a);
  const owners = rows.filter(x => (a.parent && (x.id === a.parent || x.aka === a.parent)) || (Array.isArray(x.bg) && x.bg.includes(a.id)));
  if (owners.some(x => !finished(x))) return null;
  if (owners.length) return Math.max(...owners.map(finishTime));
  const m = box.ownerEnded || {}, t = +(m[a.id] || (a.parent && m[a.parent]) || 0);
  return t > 0 ? t : null;
}
export function agentsSweep(box, now = Date.now()) {
  ensure(box);
  let changed = agentsTasksPoll(box, now);
  for (const a of [...box.agents, ...box.young]) if (a.task && sameRun(a) && taskFlags(a, {}, a.label)) { a.rev = ++box.last; changed = true; } // rows from before a rule was added get it too
  // a job whose agent has finished (report delivered, stopped, or ended by the reconcile) ends with it (2026-12-11:
  // seven "Wait for final loaded proof" rows "running 4-6h" long after their worker had reported). The process, if any is
  // left, is not killed here: the row only stops claiming the work is live.
  for (const a of [...box.agents, ...box.young]) {
    if (!a.task || !a.parent || !sameRun(a)) continue;
    const p = autoFind(box, a.parent) || [...box.agents, ...box.young].find(x => x.id === a.parent || x.aka === a.parent);
    if (!p || p.task || !finished(p) || serviceLives(a)) continue; // a server it left running is still a server
    taskEnd(a, "stopped", "Its agent finished", now, null, WHY.parent); a.rev = ++box.last; changed = true;
  }
  for (const a of [...box.agents, ...box.young]) if (a.task && sameRun(a) && jobEndedBefore(box, a.id)) { taskEnd(a, "stopped", "Ended earlier", now, null, WHY.again); a.rev = ++box.last; changed = true; } // listed again after its row was archived (AGENT_JOBS_ENDED_MAX)
  for (const a of [...box.agents, ...box.young]) { // a job whose owner ended (no parent row to go by): 'owner ended' once quiet 20 min
    if (!a.task || !sameRun(a) || serviceLives(a)) continue;
    const end = ownerEnd(box, a);
    if (end == null || now - Math.max(end, +a.task.mtime || 0, +a.startedAt || 0) < AGENT_TASK_OWNER_QUIET_MS) continue;
    taskEnd(a, "stopped", "Its owner ended", now, null, WHY.owner); a.rev = ++box.last; changed = true;
  }
  for (const a of [...box.agents, ...box.young]) { // a live made-up label that says nothing gets a better one (refineLabel)
    if (!a.task || !sameRun(a) || a.task.named) continue;
    const l = refineLabel(box, a.label, a.task.cmd, a.parent);
    if (l && l !== a.label) { a.label = l; a.task.autoLabel = true; a.rev = ++box.last; changed = true; }
  }
  for (const a of [...box.agents, ...box.young]) if (a.task && sameRun(a) && !serviceLives(a) && !(now - (+a.task.heldAt || 0) < 5 * 60 * 1000) && now - (+a.lastAt || +a.startedAt || now) >= AGENT_TASK_STALE_MS) { taskEnd(a, "stopped", "No sign of life for 6h", now, {}, "no sign of life for 6h"); a.rev = ++box.last; changed = true; }
  for (const a of box.agents) {
    if (a.state === "queued" && a.hb === "post") { a.state = "done"; a.endedAt = +a.stateAt || now; stampFinish(a, +a.stateAt || now); a.rev = ++box.last; changed = true; } // a row queued by hand after its report was delivered (before agentsApply kept it done)
    if (a.pending && !pendingLive(a, now)) { a.lapsed = a.pending; a.lapsedAt = now; delete a.pending; delete a.pendingAt; a.rev = ++box.last; changed = true; } // the row says it lapsed (story #151) until the next tap or state
    if ((a.auto || a.aka || a.progress) && !a.task && sameRun(a) && !a.quietAt && lifeAt(a) > 0 && ownQuiet(box, a, now, true)) { a.quietAt = now; a.rev = ++box.last; changed = true; } // waiting too (#1702): a dead build never wakes its agent
    else if (a.quietAt && !a.task && sameRun(a) && liveChildOf(box, a, true)) { delete a.quietAt; a.rev = ++box.last; changed = true; } // its own job lives: it waits (to-do #4191)
    // a card past its time (unanswered, or lost in a restart): on a live row it is the terminal prompt it fell back to,
    // never nothing (to-do #176: an unanswered permission stays listed until it is answered or the worker ends)
    if (a.ask && now >= (+a.ask.expiresAt || 0)) {
      if (!a.prompt && !a.task && sameRun(a) && !a.ask.retry) a.prompt = {what: clip((a.ask.tool ? a.ask.tool + ": " : "") + a.ask.what, AGENT_PROMPT_MAX), key: "c:" + a.ask.id, at: +a.ask.at || +a.ask.expiresAt || now, why: "timeout", noted: true}; // noted: the card already told him
      delete a.ask; a.rev = ++box.last; changed = true;
    }
    if (a.prompt && finished(a)) { delete a.prompt; a.rev = ++box.last; changed = true; } // an open prompt goes only with an answer (the hook's clear) or the worker's end
    if (a.refused && now - (+a.refused.at || 0) >= AGENT_LOOK_MS) { delete a.refused; a.rev = ++box.last; changed = true; } // the same for a refusal
    // a stopped-early or quiet row moves to Finished by itself after a day: time alone moves it, so the sweep bumps rev
    const s = agentShow(a, now), watch = s.group !== "finished" && (s.kind === "stopped-early" || s.kind === "quiet" || s.kind === "long" || (s.kind === "stalled" && !!a.task)); // time alone moves these
    if (a.grp && s.group === "finished") { a.rev = ++box.last; changed = true; }
    if (watch ? a.grp !== s.group : a.grp != null) { if (watch) a.grp = s.group; else delete a.grp; if (a.task) a.rev = ++box.last; changed = true; } // a job crossing its usual time moves group by time alone: the board must hear it
    if (a.task && sameRun(a)) { const bq = !!jobQuietSince(a, now) && s.kind === "working"; if (bq !== !!a.task.bq) { if (bq) a.task.bq = true; else delete a.task.bq; a.rev = ++box.last; changed = true; } } // "Running · quiet" comes and goes by the busy mark and by time: the board must hear it
    const tq = sameRun(a) ? (ticksLate(a, now) ? 1 : 0) | (activityQuiet(a, now) ? 2 : 0) : 0; // time alone turns "Step 1 of 5" into "Working · active … · step 1 of 5 checked off 12m ago", or "active" into "quiet for": the board must hear it
    if (tq !== (+a.tq || 0)) { if (tq) a.tq = tq; else delete a.tq; a.rev = ++box.last; changed = true; }
    const r = rankHold(a, s, now);
    if (r) { if (r === "moved") a.rev = ++box.last; changed = true; }
  }
  const n = box.spawns.length;
  box.spawns = box.spawns.filter(s => now - s.at < AGENT_SPAWN_MS);
  if (box.spawns.length !== n) changed = true;
  for (const a of [...box.young]) {
    if (now - (a.startedAt || 0) < youngMs) continue;
    if (!live(a) && (a.endedAt || 0) - (a.startedAt || 0) < youngMs && !a.unlisted) { box.young.splice(box.young.indexOf(a), 1); changed = true; continue; } // a helper that ended inside its young time: never listed
    box.young.splice(box.young.indexOf(a), 1);
    if (promote(box, a)) { delete a.unlisted; a.rev = ++box.last; changed = true; continue; }
    box.young.push(a); // no room (50 live rows): it waits here, counted as unlisted in the view, never dropped silently (F3)
    if (!a.unlisted) { a.unlisted = true; changed = true; }
  }
  for (const a of box.agents) if (finished(a) && !a.finishedAt) { stampFinish(a, finishTime(a)); changed = true; }
  if (archiveOld(box)) changed = true;
  return changed;
}
// The one-time job cleanup (to-do #187): the bridge runs it once at start, tools/agent-sweep.mjs runs it on a file (a dry run
// by default). `archive`: the archived rows (agentsArchiveRead); their jobs seed box.jobsEnded. Ends each live job row
// that ended once before (its id is archived), whose parent row has finished, or whose owner (an agent whose `bg` names it,
// or box.ownerEnded) has finished, with no quiet wait. A service whose output still lives is left (as agentsSweep does).
// Answers [{id, label, why, parent?}] for the rows it ended; the caller saves the box when the list is not empty.
export function agentsJobsCleanup(box, {archive = [], now = Date.now()} = {}) {
  ensure(box);
  jobsEndedAdd(box, archive.filter(a => a && a.task && finished(a) && ID_RE.test(String(a.id))).map(a => [a.id, finishTime(a)]));
  const out = [];
  for (const a of [...box.agents, ...box.young]) {
    if (!a.task || !sameRun(a)) continue;
    let why = "";
    if (jobEndedBefore(box, a.id)) why = WHY.again;
    else if (serviceLives(a)) continue;
    else if (a.parent) {
      const p = autoFind(box, a.parent) || [...box.agents, ...box.young].find(x => x.id === a.parent || x.aka === a.parent);
      if (p && !p.task && finished(p)) why = WHY.parent;
      else if (!p && box.ownerEnded && box.ownerEnded[a.parent]) why = WHY.owner;
    }
    if (!why && !a.parent && ownerEnd(box, a) != null) why = WHY.owner;
    if (!why) continue;
    taskEnd(a, "stopped", why === WHY.parent ? "Its agent finished" : why === WHY.owner ? "Its owner ended" : "Ended earlier", now, null, why);
    a.rev = ++box.last;
    out.push({id: a.id, label: a.label, why, ...(a.parent ? {parent: a.parent} : {})});
  }
  return out;
}
// ---- reconcile (docs/plans/2026-12-11-work-reconcile.md): live automatic rows checked against the machine.
// box.sessions {<session id>: {pid, at}} (store-only, never served): the Claude Code process of a session, sent by the hook
// only after it found <config dir>/sessions/<pid>.json naming that session. Session alive = that pid lives.
export const AGENT_SESSIONS_MAX = 50;
export const AGENT_RECONCILE_MISSES = 2;           // a miss must repeat on this many passes in a row before a row ends
export const AGENT_RECONCILE_GRACE_MS = 60 * 1000; // a row younger than this is never ended by the reconcile
export const AGENT_RECONCILE_QUIET_MS = 15 * 60 * 1000; // lsof unavailable: a job whose output is this old and whose session is gone
// A helper (an agent row with a parent agent, never a job) whose parent row is finished (done, failed, stopped): once it
// has gone quiet (quietAt, AGENT_QUIET_MS with no sign of life) and showed none since the parent finished, it ends
// 'parent finished' (it never got its own stop event); one that did show life after the parent finished ends only once
// quiet AGENT_ORPHAN_QUIET_MS ('no sign of life'). A helper whose parent is live, or with live helpers or jobs of its
// own, is never ended here: it shows its quiet badge.
export const AGENT_ORPHAN_QUIET_MS = 2 * 60 * 60 * 1000;
export const AGENT_IDLE_DONE_MS = 30 * 60 * 1000; // the backstop (to-do #990): a row stopped with no report whose task Claude Code says ended, idle this long, is done
// A row its own SubagentStop ended with no report ("Waiting on its report" on Now, for up to AGENT_LOOK_MS).
const stoppedEarly = a => !a.task && (a.auto || a.aka) && a.state === "stopped" && a.stopBy === "auto" && (!a.report || a.hb === "pre") && !a.ended;
// The backstop (to-do #990): such a row whose task Claude Code says ended (its meta file: finished, written after its
// last sign of life) and that has been idle AGENT_IDLE_DONE_MS is done, with the reason (`ended`) and no proved result
// (noResult: a to-do that closes on it never closes on this). Answers whether it did.
function idleDone(box, a, facts, now) {
  const e = facts && typeof facts.agentEnd === "function" ? facts.agentEnd(a) : null, life = lifeAt(a);
  if (!e || !e.finished || !(+e.metaAt >= life - 1000) || now - Math.max(life, +e.mtime || 0) < AGENT_IDLE_DONE_MS) return false;
  const at = Math.max(life, +a.endedAt || 0);
  autoState(a, "done", "Done: its task ended, then idle for " + Math.round(AGENT_IDLE_DONE_MS / 60000) + "m", now);
  a.ended = WHY.idle; a.endedAt = at; a.noResult = true; delete a.okBy; delete a.stopBy; delete a.rc;
  a.rev = ++box.last;
  return true;
}
const lifeAt = a => Math.max(+a.lastAt || 0, +a.startedAt || 0);
// A helper the reconcile ended by inference (its endedAt set back to its last sign of life) that then finishes for real:
// its real end replaces the guessed one (code review: else "ran" stops at the old guess).
function lateEnd(a) { if (a.ended === WHY.parent || a.ended === WHY.quiet) delete a.endedAt; }
function orphanWhy(box, a, now) {
  if (a.task || !a.parent || !a.quietAt) return "";
  if (a.prompt || a.ask) return ""; // waiting on a permission is alive, not orphaned (to-do #176: a builder on a git-commit prompt was ended 'parent finished')
  const rows = [...box.agents, ...box.young];
  const p = autoFind(box, a.parent) || rows.find(x => x.id === a.parent);
  if (!p) return now - lifeAt(a) >= AGENT_ORPHAN_QUIET_MS ? WHY.quiet : ""; // its parent's row is gone (archived, or never listed): only the 2 h rule
  if (p === a || !finished(p)) return "";
  if (p.state === "stopped" && p.stopBy === "auto" && !p.ended && p.hb !== "post") return now - lifeAt(a) >= AGENT_ORPHAN_QUIET_MS ? WHY.quiet : ""; // a parent that went idle without a report may be resumed (it was, to-do #176): only the 2 h rule
  if (rows.some(x => x !== a && sameRun(x) && (x.parent === a.id || (a.aka && x.parent === a.aka)))) return ""; // its own work still runs
  if (lifeAt(a) <= finishTime(p)) return WHY.parent;
  return now - lifeAt(a) >= AGENT_ORPHAN_QUIET_MS ? WHY.quiet : "";
}
function sessionPid(box, ev, now) {
  const pid = Math.floor(+ev.pid), session = String(ev.pidSession == null ? "" : ev.pidSession);
  if (!ID_RE.test(session)) return false;
  const m = box.sessions && typeof box.sessions === "object" ? box.sessions : (box.sessions = {});
  if (ev.pid === 0) { if (!m[session]) return false; delete m[session]; return true; } // the session now runs in a process the hook could not confirm: its old pid says nothing (code review 1)
  if (!(pid > 1 && pid < 1e8)) return false;
  const was = m[session];
  if (was && was.pid === pid && now - (+was.at || 0) < 10 * 60 * 1000) return false;
  delete m[session]; m[session] = {pid, at: now};
  const keys = Object.keys(m);
  if (keys.length > AGENT_SESSIONS_MAX) for (const k of keys.sort((x, y) => (+m[x].at || 0) - (+m[y].at || 0)).slice(0, keys.length - AGENT_SESSIONS_MAX)) delete m[k];
  return true;
}
// What the reconcile needs to look up outside the store: the live task rows' output files, the pids of their sessions.
export function agentsReconcileNeeds(box) {
  const rows = [...(box.agents || []), ...(box.young || [])].filter(a => sameRun(a) && (a.auto || a.aka));
  const outs = [...new Set(rows.filter(a => a.task && a.task.out).map(a => a.task.out))];
  const m = box.sessions || {}, pids = {};
  for (const a of rows) if (a.session && m[a.session] && +m[a.session].pid > 1) pids[a.session] = +m[a.session].pid;
  // live agent rows (not jobs): the server reads their Claude Code transcript's end and meta file (agentEnd below)
  const agents = [...rows, ...[...(box.agents || []), ...(box.young || [])].filter(stoppedEarly)].filter(a => !a.task && a.session && ID_RE.test(String(a.session))).map(a => ({id: a.id, agentId: a.aka || a.id, session: a.session})); // stoppedEarly: the backstop (to-do #990)
  const awaits = [...new Set(rows.map(a => orphanOut(box, a)).filter(Boolean).map(w => w.out))]; // the output files wait loops watch (orphanMark)
  const lost = [...new Set(wronglyEnded(box).flatMap(w => w.jobs.map(x => x.task.out)))];
  return {outs, pids, agents, awaits, lost};
}
// Workers the quiet rule ended (WHY.quiet) whose jobs ended only with them (WHY.parent), for as long as their to-do stays
// started (todos.mjs WORK_GUESS_MS): a job of theirs whose output a process still holds proves the end wrong (to-do
// #4191), and the reconcile gives both rows back. [{a, jobs}]
const WRONG_END_MS = 6 * 60 * 60 * 1000;
function wronglyEnded(box, now = Date.now()) {
  const rows = [...(box.agents || []), ...(box.young || [])], out = [];
  for (const a of rows) {
    if (a.task || a.state !== "stopped" || a.stopBy !== "auto" || a.stateBy !== "auto" || a.ended !== WHY.quiet || now - finishTime(a) >= WRONG_END_MS) continue;
    const jobs = rows.filter(x => x.task && x.task.out && !x.task.service && x.state === "stopped" && x.ended === WHY.parent && ownWork(a, x));
    if (jobs.length) out.push({a, jobs});
  }
  return out;
}
// An agent's end as its Claude Code files tell it (2026-12-11: a worker that died on "Login expired" showed Working):
// <config dir>/projects/<project>/<session>/subagents/agent-<id>.jsonl, whose last line is an API error message
// (isApiErrorMessage) when the run died on one, and agent-<id>.meta.json, which says finished: true once the run is
// over. dirs: the Claude config dirs to look in (~/.claude, ~/.claude-*). Answers {finished, error, mtime, metaAt,
// interrupted?} (interrupted: its last line is Claude Code's "[Request interrupted by user ...]") or
// null (no such file: unknown). Reads at most the last 64 KB; the path is found by the ids alone (both checked), never
// taken from a sender. `found` caches a path per agent.
// An agent's own transcript file (<config dir>/projects/<project>/<session>/subagents/agent-<id>.jsonl) from its ids
// alone, or "" (story #306's Show output reads it too, only when asked).
export function agentTranscriptFile(dirs, session, agentId) {
  if (!ID_RE.test(String(session || "")) || !/^[\w-]{1,64}$/.test(String(agentId || "")) || session === "." || session === "..") return "";
  for (const d of dirs) {
    let projects = []; try { projects = fs.readdirSync(path.join(d, "projects")); } catch { continue; }
    for (const p of projects) {
      const f = path.join(d, "projects", p, session, "subagents", "agent-" + agentId + ".jsonl");
      if (fs.existsSync(f)) return f;
    }
  }
  return "";
}
export function agentTranscriptEnd(dirs, session, agentId, found = new Map()) {
  if (!ID_RE.test(String(session || "")) || !/^[\w-]{1,64}$/.test(String(agentId || ""))) return null;
  const key = session + "/" + agentId;
  let file = found.get(key);
  if (typeof file === "number") { if (Date.now() - file < 5 * 60 * 1000) return null; file = ""; } // a miss is looked for again after 5 min
  if (!file || !fs.existsSync(file)) {
    file = agentTranscriptFile(dirs, session, agentId);
    if (!file) { found.set(key, Date.now()); if (found.size > 500) found.delete(found.keys().next().value); return null; }
    found.set(key, file);
    if (found.size > 500) found.delete(found.keys().next().value);
  }
  let fd, out = null;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd), n = Math.min(st.size, 64 * 1024), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, st.size - n);
    const lines = buf.toString("utf8").split("\n").filter(l => l.trim());
    let last = null; try { last = JSON.parse(lines[lines.length - 1] || "null"); } catch {}
    let error = "";
    if (last && last.isApiErrorMessage === true) {
      const c = last.message && Array.isArray(last.message.content) ? last.message.content : [];
      error = cleanText(c.map(x => x && typeof x.text === "string" ? x.text : "").join(" "), 200, true) || cleanText(last.error, 60, true) || "an API error";
    }
    // #1421: a run stopped at a refused or cancelled tool call ends on Claude Code's own "[Request interrupted by user"
    // line, and its meta file never says finished
    const c = last && last.type === "user" && last.message ? last.message.content : null;
    const said = typeof c === "string" ? c : Array.isArray(c) ? c.map(x => x && typeof x.text === "string" ? x.text : "").join(" ") : "";
    const interrupted = /^\s*\[Request interrupted by user/.test(said);
    out = {finished: false, error, mtime: st.mtimeMs, metaAt: 0, ...(interrupted ? {interrupted: true} : {})};
  } catch { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
  try {
    const m = file.replace(/\.jsonl$/, ".meta.json"), st = fs.statSync(m);
    if (st.size < 64 * 1024) { const j = JSON.parse(fs.readFileSync(m, "utf8")); out.finished = !!(j && j.finished === true); out.metaAt = st.mtimeMs; }
  } catch {}
  return out;
}
// The Claude config dirs on this Mac: BRIDGE_CLAUDE_DIRS (tests: colon-separated), else ~/.claude and ~/.claude-*.
export function claudeDirs() {
  if (process.env.BRIDGE_CLAUDE_DIRS != null) return process.env.BRIDGE_CLAUDE_DIRS.split(":").filter(Boolean);
  const h = os.homedir();
  let names = []; try { names = fs.readdirSync(h).filter(n => n === ".claude" || /^\.claude-[\w.-]+$/.test(n)); } catch {}
  return names.map(n => path.join(h, n));
}
// One pass. facts: {held: out path => true | false | null (some process holds it open / none does / unknown: not
// checked or lsof failed), busy: out path => true | false | null (jobBusy: the processes holding it used the CPU or
// wrote to their own files since the last pass), sessionAlive: session => true | false | null}. Unknown never ends a row; a miss ends it only
// on its AGENT_RECONCILE_MISSES-th pass in a row (a.rc, store-only). Answers {changed (save), ended: [{id, why}]}.
// A live hand-made row (no Claude agent, no job behind it: nothing else ever ends it) ends by itself (to-do #1287) when
//   - its worktree is gone and it showed no sign of life for AGENT_RECONCILE_QUIET_MS: "worktree gone"; or
//   - it was never started (made by a status, message, progress or done for an unknown id: no label, brief or folder of
//     its own) and showed no sign of life for AGENT_ORPHAN_QUIET_MS: "never started, no sign of life".
// facts.exists(path) → bool answers for the folder (tests); else the disk. Answers whether the row ended.
function handEnd(a, facts, now) {
  const life = Math.max(lifeAt(a), +a.statusAt || 0, +a.stateAt || 0, a.progress ? +a.progress.at || 0 : 0, ...(a.messages || []).map(m => +m.at || 0));
  if (now - (+a.startedAt || now) < AGENT_RECONCILE_GRACE_MS) return false;
  const exists = facts && typeof facts.exists === "function" ? facts.exists : p => fs.existsSync(p);
  let why = "";
  if (a.worktree && now - life >= AGENT_RECONCILE_QUIET_MS && exists(a.worktree) === false) why = WHY.wt;
  else if (!a.worktree && !a.handLabel && !a.brief && now - life >= AGENT_ORPHAN_QUIET_MS) why = WHY.never;
  if (!why) return false;
  autoState(a, "stopped", why === WHY.wt ? "Its worktree is gone" : "Never started; no sign of life", now);
  a.stopBy = "auto"; a.ended = why; a.endedAt = life || now; delete a.quietAt;
  return true;
}
export function agentsReconcile(box, facts, now = Date.now()) {
  ensure(box);
  const ask = (k, x) => { if (!x || !facts || typeof facts[k] !== "function") return null; const v = facts[k](x); return v === true || v === false ? v : null; };
  const alive = s => ask("sessionAlive", s);
  const ended = [];
  let changed = false;
  for (const {a, jobs} of wronglyEnded(box, now)) {
    const live = jobs.filter(x => ask("held", x.task.out) === true);
    if (!live.length || alive(a.session) === false) continue;
    for (const x of live) { autoState(x, "running", "Running", now); x.task.held = true; x.task.heldAt = now; x.rev = ++box.last; }
    autoState(a, "waiting", `Waiting on its own background work (${live.length})`, now); delete a.stopBy; a.rev = ++box.last;
    changed = true;
  }
  for (const a of [...box.agents, ...box.young]) {
    if (stoppedEarly(a)) { if (idleDone(box, a, facts, now)) { ended.push({id: a.id, why: WHY.idle}); changed = true; } continue; }
    if (sameRun(a) && !(a.auto || a.aka) && !a.task) { if (handEnd(a, facts, now)) { a.rev = ++box.last; ended.push({id: a.id, why: a.ended}); changed = true; } continue; }
    if (!sameRun(a) || !(a.auto || a.aka)) continue;
    if (!a.task) { // the agent's own transcript: an API error as its last line, or Claude Code's "finished" with no hook event since
      const e = facts && typeof facts.agentEnd === "function" ? facts.agentEnd(a) : null;
      const life = lifeAt(a), quiet = ownQuiet(box, a, now); // a worker that waits on its own live job has ended its turn: "finished" in its meta file is no end (to-do #4191)
      let end = "";
      if (e && e.error && (e.finished || now - (+e.mtime || now) >= 2 * 60 * 1000) && +e.mtime >= life - 1000) end = WHY.error;
      else if (e && e.finished && quiet && +e.metaAt >= life - 1000) end = WHY.quiet; // a meta file older than its last sign of life is a resumed run's old one (plan review 3)
      else if (e && e.interrupted && quiet && +e.mtime >= life - 1000) end = WHY.interrupted; // #1421: an interrupted run never writes finished
      if (end) {
        a.rc = (+a.rc || 0) + 1; changed = true;
        if (a.rc < AGENT_RECONCILE_MISSES) continue;
        autoState(a, "stopped", end === WHY.error ? cleanText("API error: " + e.error, 300, true) : end === WHY.interrupted ? "Interrupted; no sign of life since" : "No sign of life for 30m", now);
        a.stopBy = "auto"; a.ended = end; a.endedAt = Math.min(now, Math.max(life, +e.mtime || 0)) || now; delete a.quietAt; delete a.rc;
        a.rev = ++box.last;
        ended.push({id: a.id, why: end});
        continue;
      }
    }
    if (a.task && lockMark(box, a, facts, now)) changed = true;
    if (a.task && orphanMark(box, a, facts, now)) changed = true;
    if (a.task && !jobWaits(a) && ask("busy", a.task.out) === true) { a.task.busyAt = now; changed = true; } // at work, whatever it prints (to-do #750)
    if (a.task && ask("held", a.task.out) === true) { a.task.held = true; a.task.heldAt = now; changed = true; if (a.rc) delete a.rc; continue; } // a live writer: running, whatever its session or its quiet output; heldAt: the 6 h rule spares it (review F3)
    if (now - (+a.startedAt || now) < AGENT_RECONCILE_GRACE_MS) continue;
    const sess = alive(a.session);
    let why = "";
    if (a.task) {
      const out = a.task.out, isHeld = ask("held", out);
      // "process gone" only for a file a writer was once seen holding: a job whose output Claude Code writes itself (a
      // Bash moved to the background mid-run, a Monitor) is never held, and is left to its session and the 6 h rule
      if (isHeld === false && a.task.held) why = WHY.gone;
      else if (isHeld === false && a.task.type === "shell" && out && sess !== true && now - lifeAt(a) >= AGENT_RECONCILE_QUIET_MS) { const t = taskTail(out); if (t && !t.gone && t.mtime && now - t.mtime >= AGENT_RECONCILE_QUIET_MS) why = WHY.gone; } // its session not known alive, not listed running lately (code review 2) // never seen held (made while the bridge was down, or before the reconcile ran): no writer and no output for 15 min
      else if (sess === false && isHeld === null && out) { const t = taskTail(out); if (t && !t.gone && t.mtime && now - t.mtime >= AGENT_RECONCILE_QUIET_MS) why = WHY.gone; }
      if (!why && sess === false && !(out && isHeld === null)) why = WHY.session; // lsof unknown: only the 15-minute rule above ends a job with an output file (review F2)
    } else if (sess === false) why = WHY.session;
    if (!why) why = orphanWhy(box, a, now);
    if (!why) { if (a.rc) { delete a.rc; changed = true; } continue; }
    a.rc = (+a.rc || 0) + 1; changed = true;
    if (a.rc < AGENT_RECONCILE_MISSES) continue;
    if (a.task) taskEnd(a, "stopped", why === WHY.session ? SESSION_ENDED : "Its process is gone", now, null, why);
    else if (why === WHY.parent || why === WHY.quiet) { // its end is its last sign of life (an honest duration); finishedAt stays now
      autoState(a, "stopped", why === WHY.parent ? "Its parent finished" : "No sign of life for 2h", now); a.stopBy = "auto"; a.ended = why;
      a.endedAt = lifeAt(a) || now; delete a.quietAt;
    } else { autoState(a, "stopped", SESSION_ENDED, now); a.stopBy = "auto"; a.ended = why; }
    delete a.rc;
    a.rev = ++box.last;
    ended.push({id: a.id, why: a.ended || "its own last line"});
  }
  if (lockAgents(box, now)) changed = true;
  return {changed, ended};
}

// "This is wrong" (the board, docs/plans/2026-12-11-work-reconcile.md): the row's non-sensitive fields for the to-do it
// files, as text: never the brief, report, messages, output tail, paths or session id.
export function agentsWrongDetail(a, now = Date.now()) {
  const s = agentShow(a, now), iso = t => +t > 0 ? new Date(+t).toISOString() : "";
  const worker = a.task ? (a.task.type === "workflow" ? "workflow" : a.task.service ? "service" : "job") : "agent";
  const lines = [["Row", a.id], ["Tag", worker], ["State", a.state], ["Showed", s.line], ["Step", handStatus(a) ? cleanText(a.status, 300, true) : a.act && a.act.text || ""], ["Model", a.model], ["App", a.app], ["Repo", a.repo], ["Branch", a.branch], ["Started", iso(a.startedAt)], ["Last sign of life", iso(a.lastAt)], ["Ended", iso(a.endedAt)], ["Ended because", a.ended]];
  return cap(USER_REF) + " tapped \"This is wrong\" on this Work row in the board. Check what it really was and why the board had it wrong.\n\n" + lines.filter(([, v]) => v != null && v !== "").map(([k, v]) => k + ": " + String(v)).join("\n");
}
// Closes a row he says is wrong: a live row stops (`ended` "closed by the user"; no late event revives it), a finished one
// is left as it is. Answers whether the row changed.
export function agentsWrongClose(box, a, now = Date.now()) {
  if (!sameRun(a) && a.state !== "queued" && a.state !== "paused") return false;
  if (a.task) taskEnd(a, "stopped", "Closed by " + USER_NAME, now, {}, WHY.user); else autoState(a, "stopped", "Closed by " + USER_NAME, now);
  a.stateBy = "board"; a.ended = WHY.user; delete a.stopBy; delete a.rc; delete a.quietAt;
  a.rev = ++box.last;
  return true;
}

// Kept for callers of the old name: the sweep does the lapse.
export const agentsLapse = agentsSweep;

// Which state each request needs: pause a running agent, resume a paused one, stop either (story #151: a waiting agent
// is running too: it waits on its own tests or jobs). agentActions serves exactly these.
const requestFits = (a, act) => fitsState(a.state, act); // views/agents.mjs
// The row's line about an open or lapsed request (story #151), the same words on every client: {action, lapsed, line}, or
// null. A lapsed one shows until the next tap or any state the main session sets.
// The line is views/agents.mjs requestLine (the board makes it from action and lapsed).
export function agentRequest(a, now = Date.now()) {
  if (a.pending && pendingLive(a, now) && requestKnown(a.pending)) return {action: a.pending, lapsed: false, line: requestLine(a.pending, false)};
  if (a.lapsed && requestKnown(a.lapsed) && !finished(a)) return {action: a.lapsed, lapsed: true, line: requestLine(a.lapsed, true)};
  return null;
}
// A pause/resume/stop request from the panel (the route has already checked who asked). Throws 400 (not pause/resume), 404
// (no such agent) or 409 (pause needs a running agent, resume a paused one; to-do #925: another request still open). Answers {agent, fresh}: fresh is false when
// the same request is already pending (and not yet lapsed, AGENT_PENDING_MS), so a second tap queues no second row.
export function agentsRequest(box, rawId, action, now = Date.now()) {
  const act = String(action == null ? "" : action);
  if (!AGENT_ACTIONS.includes(act)) throw new AgentError("action must be pause, resume or stop");
  const id = cleanId(rawId);
  const a = id && box.agents.find(x => x.id === id);
  if (!a) throw new AgentError("no such agent", 404);
  if (a.task) throw new AgentError(act === "stop" ? "a background job is stopped from its row (orphaned or stuck), not by asking" : "a background job cannot be paused", 409);
  if (!requestFits(a, act)) throw new AgentError(`cannot ${act} an agent that is ${a.state}`, 409);
  if (a.pending === act && pendingLive(a, now)) return {agent: a, fresh: false};
  if (a.pending && pendingLive(a, now)) throw new AgentError(`a ${a.pending} request is already waiting for Claude`, 409); // to-do #925: a second, different tap never silently replaces the first
  a.pending = act; a.pendingAt = now; delete a.lapsed; delete a.lapsedAt;
  a.rev = ++box.last;
  return {agent: a, fresh: true};
}

// GET /v1/agents[?since=N]: every listed agent changed after rev N (all of them for 0), live first (newest start), then
// the finished ones in agents.json (newest finish). Young automatic rows are not listed. `status` is the hand-set line
// while it is newer than the row's last automatic state change, else the automatic step (act.text); the store's working
// fields (hb, bg, resolved, stopBy, dirty, changeOff, placeOff) are not served. Served on purpose: lastAt, stateAt, quietAt, stepAt (when `status` was said) and `show`. `finished` counts every finished row, archived ones included.
const handStatus = a => !!a.status && (+a.statusAt || 0) >= (+a.stateAt || 0);
// ---- identical waits (to-do #405: ten 'Wait/Block until main CI done' rows from three workers, all on one GitHub run).
// A live job that waits on something outside gets `wait: {key, on}`: the same key = the same wait, so the board folds
// them into one row ("3 waits on GitHub run 4924…"). From its command only (masked, tools/job-label.mjs): a GitHub run
// (`gh run view|watch <id>`), a PR's checks (`gh pr checks <n>`), with the repo of `-R`/`--repo` when given; a wait on
// another job's output file takes that job's key (or that job itself when it has none). Display only: nothing runs it.
const WAIT_REPO = /(?:^|\s)(?:-R|--repo)[\s=]+([\w.-]{1,100}\/[\w.-]{1,100})/;
export function waitKeyOf(cmd, label = "") {
  const c = String(cmd || "");
  const repo = (WAIT_REPO.exec(c) || [])[1] || "";
  const run = /\bgh\s+run\s+(?:view|watch)\s+(\d{5,20})\b/.exec(c) || /\bgh\s+(?:-R\s+\S+\s+)?run\s+(?:view|watch)\s+(\d{5,20})\b/.exec(c);
  // plain words (to-dos #375, #1067): "CI for PR #n" when the command or label names the PR, else just "CI"; a run id means nothing to him
  const inPr = /(?:--pr[\s=]+|\bPR\s*#?\s*)(\d{1,7})\b/i.exec(c) || /\bPR\s*#?\s*(\d{1,7})\b/i.exec(String(label || ""));
  if (run) return {key: `run:${repo}:${run[1]}`, on: (inPr ? `CI for PR #${inPr[1]}` : "CI") + (repo ? ` (${repo})` : "")};
  const pr = /\bgh\s+pr\s+checks\s+(\d{1,7})\b/.exec(c);
  if (pr) return {key: `pr:${repo}:${pr[1]}`, on: `CI for PR #${pr[1]}` + (repo ? ` (${repo})` : "")};
  return null;
}
function waitOf(box, a, seen = new Set()) {
  if (!a || !a.task || seen.has(a.id) || seen.size > 5) return null;
  seen.add(a.id);
  const own = waitKeyOf(a.task.cmd, a.label);
  if (own) return own;
  const other = taskOutputOf((/\S*\/tasks\/[\w-]{1,64}\.output\b/.exec(a.task.cmd || "") || [])[0]);
  if (!other) return null;
  const x = box ? [...box.agents, ...(box.young || [])].find(r => r.id === other && r.task) : null;
  return (x && waitOf(box, x, seen)) || {key: "job:" + other, on: x && x.label ? cleanText(x.label, 80, true) : "another job"};
}
// A wait loop's file: the absolute path a loop (`until` / `while`) tests, e.g. `until grep -q DONE <dir>/tasks/b1.output;
// do sleep 5; done`, `until [ -s <file> ]`, `while ! test -f <file>`. A task output file anywhere in the loop wins.
// "" when the command is no such loop (a path in a shell variable is unknown: ""). bridge/workcheck.mjs re-exports it.
const WAIT_LOOP = /(?:^|[\s;&|(])(?:until|while)\s/;
const WAIT_TASK_FILE = /["']?(\/\S*\/tasks\/[\w-]{1,64}\.output)\b/;
const WAIT_TESTED = /(?:\bgrep\b[^;|&]*?\s|\[\s+!?\s*-[sfe]\s+|\btest\s+!?\s*-[sfe]\s+)["']?(\/[^\s"';|&)]+)/;
export function waitedOutputOf(cmd) {
  const c = String(cmd || "");
  if (!WAIT_LOOP.test(c)) return "";
  const m = WAIT_TASK_FILE.exec(c) || WAIT_TESTED.exec(c);
  return m ? m[1] : "";
}
// What a live job waits on, in plain words, or "" when it is no wait (to-do #1054, his #1162: "it's weird if we have a
// wait inside of a job and then it's always popping up ... as stalled"). From its command and label only (display, and
// the rule that a wait is never Stuck): another agent (`--wait-agent <id>`), a GitHub run or a PR's checks (waitKeyOf), a
// CI wait or watch script, tools/warm-wait.mjs (its log), a loop on another job's output (that job's label) or on a file
// (its name) or on a command (the command), else a job its label calls a wait ("Wait for main CI" → "main CI").
const LABEL_WAIT = /^(?:Wait(?:ing)?|Poll(?:ing)?|Block(?:ing)?)(?:\s+(?:for|on|until|till))?\s+(.+)$/i;
export function jobWaitOn(box, a) {
  if (!a || !a.task || a.task.service || a.task.type === "monitor") return "";
  const c = String(a.task.cmd || "");
  const ag = /--wait-agent[\s=]+([\w.:-]{1,64})/.exec(c);
  if (ag) { const x = box ? [...(box.agents || []), ...(box.young || [])].find(r => !r.task && (r.id === ag[1] || r.aka === ag[1])) : null; return x && x.label ? cleanText(x.label, 60, true) : "agent " + ag[1]; }
  const k = waitKeyOf(c, a.label);
  if (k) return k.on;
  const f = waitedOutputOf(c), tid = f ? taskOutputOf(f) : "";
  if (tid && tid !== a.id) { const x = box ? [...(box.agents || []), ...(box.young || [])].find(r => r !== a && r.id === tid && r.task) : null; return x && x.label ? cleanText(x.label, 60, true) : "job " + tid; }
  if (/\bci[-_](?:wait|watch)\b|\bgitlab-ci-watch\b/.test(c)) return "CI";
  const ww = /\bwarm-wait(?:\.mjs)?\b[^|;&]*?--log[\s=]+["']?(\S+?)["']?(?=\s|$)/.exec(c);
  if (ww) return path.basename(ww[1]);
  if (/\bgh\s+run\s+watch\b/.test(c)) return "CI";
  if (/\bgh\s+pr\s+checks\b[^|;&]*--watch/.test(c)) return "CI";
  if (f) return path.basename(f);
  const loop = /(?:^|[\s;&|(])(?:until|while)\s+(?:!\s+)?(.+?)\s*;\s*do\b/.exec(c);
  if (loop && /\bsleep\b/.test(c) && !/^(?::|true|false)$/.test(loop[1].trim())) return clip(loop[1].trim().replace(/\s*(?:>|2>)\s*\/dev\/null|\s*2>&1/g, ""), 60);
  const l = LABEL_WAIT.exec(String(a.label || "").trim());
  return l ? clip(l[1].trim(), 60) : "";
}
// A job that is only a timer (`sleep 1700; echo waited`): when it ends (ms), else 0. Quiet by design: never under Needs a
// look, never judged by the Work check (to-do #994).
export const timerEndOf = a => {
  if (!a || !a.task || a.task.service || a.task.type === "monitor" || !sameRun(a) || !(+a.startedAt > 0)) return 0;
  const s = timerSeconds(a.task.cmd);
  return s ? +a.startedAt + s * 1000 : 0;
};
const shown = (a, now = Date.now(), box = null) => {
  const v = {...a};
  for (const k of ["lapsed", "lapsedAt", "hb", "bg", "resolved", "stopBy", "act", "statusAt", "toolUseId", "session", "handReport", "stateBy", "unlisted", "dirty", "grp", "rk", "changeOff", "placeOff", "placeAuto", "wtAlt", "hookTick", "spawnGuess", "task", "lockWait", "rc", "wrongTodo", "resultNew", "okBy", "todoIds", "todoPart", "storyAuto", "storyOff", "wt", "ciAt", "tq"]) delete v[k];
  if (!a.task && Array.isArray(a.todoIds) && a.todoIds.length) v.todos = a.todoIds; // the to-dos its brief named: the board's ticket card (story #282)
  if (a.wt && a.wt.state === "kept" && a.wt.note) v.worktreeNote = a.wt.note; // "worktree <path> kept: unpushed work" (to-do #133) // session ids stay on the Mac (F9)
  if (Array.isArray(a.steps)) v.steps = a.steps.map(x => ({text: x.text, done: !!x.at, ...(!x.at && a.state === "done" ? {missed: true} : {})})); // to-do #301: data, never the tick times; missed: the row is done and this step was never ticked (msgs #761-#762: "not reported")
  if (tickAt(a)) v.tickAt = tickAt(a); // the newest tick only: the {tick} token (to-do #313)
  if (Array.isArray(a.pastRuns)) v.pastRuns = a.pastRuns.map(r => ({endedAt: +r.endedAt || 0, steps: (r.steps || []).map(x => ({text: x.text, done: !!x.at}))})); // a send-back's earlier steps (issue #434), as data
  if (!a.task && a.commit && +a.commit.at > 0) v.commit = {at: +a.commit.at, sha: a.commit.sha, subject: a.commit.subject}; // issue #435: the newest commit in its worktree, as data
  if (a.sentBack) v.sentBack = {at: +a.sentBack.at || 0, why: a.sentBack.why || ""};
  v.worker = a.task ? (a.task.type === "workflow" ? "workflow" : a.task.service ? "service" : "job") : "agent"; // the row's tag: Agent, Job, Service, Workflow
  if (a.task && a.task.listener) v.listener = true; // a page's live updates, not work: no client draws it
  if (a.task && a.task.system) v.system = true; // the Roundhouse's own plumbing: the board hides it unless "Show system jobs"
  if (a.task && Array.isArray(a.task.tail) && a.task.tail.length) v.tail = a.task.tail; // the output's last lines, as data (never the output path)
  if (a.task && a.task.exit != null) v.exit = a.task.exit;
  if (!a.task && a.session && ID_RE.test(String(a.session)) && /^[\w-]{1,64}$/.test(String(a.aka || a.id))) v.output = true; // story #306: a Claude agent with a session: GET /v1/agents/<id>/output can read it (only when asked)
  if (a.task && a.task.cmd) v.cmd = a.task.cmd; // the command, masked (tools/job-label.mjs): only in the row's opened details
  if (a.task && !a.parent && a.session) v.by = box && (box.mainSession === a.session || (box.taskIgnore || []).some(x => x.session === a.session)) ? "main" : "session"; // who started it, as a word (F9: never the session id)
  if (!handStatus(a) && a.act && a.act.text) v.status = a.act.text;
  if (handStatus(a) && +a.statusAt > 0) v.stepAt = +a.statusAt; // when the hand-set status was said (the board shows its age; an automatic step's age is the line's "last step")
  if (a.ask) v.ask = {id: a.ask.id, kind: a.ask.kind, what: a.ask.what, ...(a.ask.retry ? {retry: true} : {})};
  if (a.stall) v.stall = {reason: a.stall.reason, since: +a.stall.since || 0}; // the chip's facts; what it waits on is in show.line
  if (checkNow(a, now)) v.check = {why: a.check.why, since: +a.check.since || 0}; else delete v.check; // story #170: the Work check's reason, as data
  { const r = agentShowSaid(a, now, box); v.show = r.show; v.say = r.say; } // say: the case and its facts, which the board words itself (views/agents.mjs agentWords)
  { const t = timerEndOf(a); if (t) { v.timerEnd = t; v.label = "Timer"; } } // to-do #994: the line's {timer} token
  v.actions = agentActions(a, v.show);
  { const r = agentRequest(a, now); if (r) v.request = r; else { delete v.pending; delete v.pendingAt; } } // a lapsed pending is never served as live
  if (v.show.kind === "stalled" && !(a.stall && a.stall.reason === "waiting-permission")) { const st = agentStuck(a, now); if (st && st.since) v.lastAt = st.since; } // the line's {last}: how long it has been stuck
  { const l = lockOf(a, now); if (l && v.show.kind === "waiting" && v.show.line === lockLine(l)) { v.lastAt = l.since; v.lock = {name: l.name, by: l.by, since: l.since}; } } // the line's {last}: how long it has waited; `lock`: the same facts as data (the board's job line)
  if (a.task && v.show.kind === "working") { const q = jobQuietSince(a, now); if (q) { v.lastAt = q; v.quietSince = q; } } // at work but printing nothing: "quiet 28m" counts from its last new output
  if (a.task && sameRun(a)) { const w = waitOf(box, a); if (w) v.wait = w; }
  // Times decided here (convention audit B2; to-do #179): a finished row always carries finishedAt (finishTime's fallbacks,
  // once, here), and a quiet row carries quietSince (its last sign of life) only when the bridge calls it quiet. A client
  // draws "quiet since" from quietSince alone and keeps no quiet rule of its own.
  if (finished(a)) v.finishedAt = finishTime(a);
  if (v.show.kind === "quiet") v.quietSince = lifeAt(a);
  if (a.refused && v.show.kind === "refused") v.refused = {what: a.refused.what, at: +a.refused.at || 0, ...(a.refused.why ? {why: a.refused.why} : {}), ...(a.refused.reason ? {reason: a.refused.reason} : {})};
  if (a.prompt && (v.show.kind === "prompt" || v.show.kind === "stalled")) v.prompt = {what: a.prompt.what, at: +a.prompt.at || 0, ...(a.prompt.why ? {why: a.prompt.why} : {})}; // never the key; not on a row finished by hand or the reconcile
  if (v.show.group === "working") v.show.rank = a.rk && a.rk.t != null ? a.rk.t : agentRank(a, v.show, now);
  return v;
};

// The Working tier a row would take now (#1836), before the hold; null outside Working.
export function agentRank(a, s = agentShow(a), now = Date.now()) {
  if (s.group !== "working") return null;
  if (s.tone === "grey") return 2;
  if (s.kind === "working" && now - Math.max(+a.lastAt || 0, +a.statusAt || 0, +a.stateAt || 0, +a.startedAt || 0) < AGENT_ACTIVE_MS) return 0; // a hand-made row steps by --agent-status
  return 1;
}
// Moves a row's served rank once its new one has held AGENT_RANK_HOLD_MS. Answers "moved" (the panel's order changes:
// bump rev), "kept" (only the store changed: save) or "" (nothing).
function rankHold(a, s, now) {
  const want = agentRank(a, s, now);
  if (want == null) { if (!a.rk) return ""; delete a.rk; return "kept"; }
  if (!a.rk) { a.rk = {t: want}; return "kept"; }   // a new Working row takes its tier at once
  if (want === a.rk.t) { if (a.rk.n == null) return ""; a.rk = {t: want}; return "kept"; } // came back before the hold: no move
  if (a.rk.n !== want) { a.rk = {t: a.rk.t, n: want, at: now}; return "kept"; }
  if (now - (+a.rk.at || now) < AGENT_RANK_HOLD_MS) return "";
  a.rk = {t: want};
  return "moved";
}

// The newest tick of a steps row (0 for none), and whether the row has gone AGENT_TICK_LATE_MS without one (from its start
// when none) while the hook still saw it work after that (to-do #313). All steps ticked is never late.
const tickAt = a => Array.isArray(a.steps) ? Math.max(0, ...a.steps.map(x => +x.at || 0)) : 0;
export function ticksLate(a, now = Date.now()) {
  if (!Array.isArray(a.steps) || !a.steps.length || a.steps.every(x => x.at)) return false;
  const ref = tickAt(a) || +a.startedAt || 0;
  return ref > 0 && now - ref >= AGENT_TICK_LATE_MS && +a.lastAt > ref;
}
const endedText = a => a.ended ? (/^ended\b/.test(a.ended) ? " \u00b7 " : " \u00b7 ended: ") + a.ended : "";
// (to-do #1054: the "may be stuck" rule by a job's usual time is gone. A job past its OWN deadline, or hung for hours, is
// the Work check's: bridge/workcheck.mjs wakes Claude; the board shows nothing alarming.)
// What the panel shows for a row (#1702 to #1704), first match wins. See the header for the fields and the time tokens.
export function agentShow(a, now = Date.now(), box = null) { return agentShowSaid(a, now, box).show; }
// The show and its `say` (the case and the facts its words need; served beside `show`, views/agents.mjs agentWords).
export function agentShowSaid(a, now = Date.now(), box = null) {
  const r = agentShowOwn(a, now, box), l = !a.task && r.show.group === "working" ? lockOf(a, now) : null;
  // an agent that only waits, on jobs that all wait on a lock: the lock's line, grey (its bar stays)
  if (!(l && (a.state === "waiting" || activityQuiet(a, now)))) return r;
  const say = {w: "lock", name: l.name, by: l.by, ...(r.show.bar ? {bar: r.show.bar} : {})};
  return {show: {...r.show, kind: "waiting", ...agentWords(say)}, say};
}
function agentShowOwn(a, now, box) {
  // the bridge picks the case (group, kind) and its facts; the words are views/agents.mjs agentWords
  const show = (group, kind, say) => { const w = agentWords(say); return {show: {group, kind, tone: w.tone, line: w.line, step: w.step, ...(w.bar ? {bar: w.bar} : {})}, say}; };
  const old = now - finishTime(a) >= AGENT_LOOK_MS;
  const hand = handStatus(a), h = hand ? {hand: true} : {};
  // stalled (to-do #176): first, so its chip is never hidden behind the card or prompt line it stalled on. A permission
  // stall needs the user (group "look": the board draws it first under Working); a silent one is the coordinator's
  // (grey under Working: the Work check wakes Claude, to-do #1054). Neither ever leaves Work by time.
  if (a.stall && !a.task && sameRun(a)) {
    const st = a.stall;
    if (st.reason === "waiting-permission") return show("look", "stalled", {w: "stall-prompt", what: st.what || "a tool", ...(a.prompt && a.prompt.why ? {why: a.prompt.why} : {})});
    return show("working", "stalled", {w: "stall-silent", what: stuckWhat(a, now)}); // {last}: shown() serves lastAt = the stall's since (the check's, when it named it)
  }
  if (a.ask && now < (+a.ask.expiresAt || 0) && !finished(a)) return show("look", "card", {w: "card", what: a.ask.what, ...(a.ask.retry ? {retry: true} : a.ask.kind === "blocked" ? {blocked: true} : {})});
  if (a.prompt && !finished(a)) return show("look", "prompt", {w: "prompt", what: a.prompt.what, ...(a.prompt.why ? {why: a.prompt.why} : {})});
  if (a.refused && !finished(a)) return show("look", "refused", {w: "refused", what: a.refused.what, ...(a.refused.why ? {why: a.refused.why} : {})});
  // Needs a look = the user has to act (#1784): an open card. A failed spawn, a stop with no report, leftover files and a quiet
  // row are the main session's housekeeping, shown grey (failed: red) under Working or Finished, never as his job.
  if (a.state === "failed") {
    const why = hand ? a.status : a.act && a.act.text || "";
    return show("finished", "failed", {w: "failed", ...(why ? {why} : {}), ...(a.ended ? {ended: a.ended} : {})});
  }
  if (timerEndOf(a)) return show("working", "working", {w: "timer"}); // to-do #994: a bare sleep is a timer, never work and never stuck
  // to-do #1054: what follows is Claude's, not his (the Work check wakes Claude): grey under Working, never "look"
  if (a.task && orphanNow(a, now)) return show("working", "orphaned", {w: "orphaned", ...(a.task.orphan.on ? {on: a.task.orphan.on} : {})});
  if (checkNow(a, now)) return show("working", "stalled", {w: "check", why: a.check.why}); // story #170: the Work check's reason; {last}: shown() serves lastAt = since it first found it
  if (a.task && lockOf(a, now)) return show("working", "waiting", {w: "lock", name: a.task.lock.name, by: a.task.lock.by}); // {last}: shown() serves lastAt = since when it waits
  if (a.task && sameRun(a)) {
    const on = jobWaitOn(box, a); // to-do #1054: a healthy wait is never Stuck, however long it waits
    if (on) return show("working", "waiting", {w: "job-wait", on});
    const stuck = agentStuck(a, now);
    if (stuck) return show("working", "stalled", {w: "job-stuck", what: stuck.what}); // past its own deadline or hung for hours: the Work check's (to-do #1054)
    if (jobQuietSince(a, now)) return show("working", "working", {w: "job-quiet"}); // {last}: shown() serves lastAt = its last new output
    return show("working", "working", {w: "job-running", ...(a.task.mtime ? {out: true} : {})});
  }
  const early = !a.task && a.state === "stopped" && a.stopBy === "auto" && (!a.report || a.hb === "pre") && !(a.act && a.act.text === SESSION_ENDED) && !a.ended; // a row the reconcile ended says why instead
  if (early && !a.seenAt && !old) return show("working", "stopped-early", {w: "early", ...h});
  if (sameRun(a) && a.quietAt && !(!a.task && liveChildOf(box, a))) { // to-do #1054: quiet while its own job runs says what it waits on (below)
    if (now - a.quietAt >= AGENT_LOOK_MS) return show("finished", "quiet", {w: "gone-quiet"});
    return show("working", "quiet", {w: "quiet"});
  }
  if (sameRun(a) && a.progress) { // #1786: the count, the last item, how long ago; the bar when the total is known
    const p = a.progress;
    return show("working", a.state === "waiting" ? "waiting" : "working", {w: "progress", done: p.done, total: p.total, ...(p.unit ? {unit: p.unit} : {}), ...(p.item ? {item: p.item} : {}), ...h});
  }
  if (sameRun(a) && a.steps && a.steps.length) { // to-do #301: the worker's ticked steps, as "Step k of N" and the bar
    const n = a.steps.length, k = a.steps.filter(x => x.at).length, kind = a.state === "waiting" ? "waiting" : "working";
    if (k >= n) return show("working", kind, {w: "steps-done", n, ...(a.ciAt >= (+a.startedAt || 0) ? {ci: true} : {}), ...h}); // every step ticked, no report yet (to-do #324): never "done", never a full green bar
    const late = ticksLate(a, now); // to-do #313: still working, just not ticking
    const kid = activityQuiet(a, now) ? liveChildOf(box, a) : null; // to-do #1054: quiet while its own job or helper runs is waiting, not a warning
    const quiet = activityQuiet(a, now) && !kid; // to-do #532: only no activity at all is a warning, never an old tick
    return show("working", kid ? "waiting" : kind, {w: "steps", k, n, ...(k && tickAt(a) ? {ticked: true} : {}), ...(kid ? {kid: childName(kid)} : quiet ? {quiet: true} : late ? {late: true} : {}), ...(a.lastAt ? {last: true} : {}), ...h});
  }
  if (a.state === "running" && activityQuiet(a, now) && liveChildOf(box, a)) return show("working", "waiting", {w: "kid-wait", on: childName(liveChildOf(box, a))}); // to-do #1054: how long it has waited, no stale step
  if (a.state === "running") return show("working", "working", activityQuiet(a, now) ? {w: "working", quiet: true} : {w: "working", ...(a.lastAt ? {last: true} : {})});
  if (a.state === "waiting") return show("working", "waiting", {w: "waiting", ...(a.lastAt ? {last: true} : {}), ...h});
  if (a.state === "queued") return show("idle", "queued", {w: "queued"}); // to-do #942: under the "Queued" group, as the Now tab counts it
  if (a.state === "paused") return show("idle", "paused", {w: "paused", ...(pendingLive(a, now) ? {pending: true} : {})}); // to-do #925: once he tapped Resume or Stop the row's request line says so; #942: no "Tap" (a mouse clicks)
  if (a.state === "done") {
    const ship = a.ship && a.ship.state;
    if (ship === "pending") return show("finished", "to-install", {w: "to-install", ...h});
    if (ship === "installed") return show("finished", "installed", {w: "installed", ...(a.ship.text ? {text: a.ship.text} : {}), ...h});
    return show("finished", "done", {w: "done", ...h});
  }
  if (a.ended === WHY.asked) return show("finished", "stopped", {w: "stopped-asked", who: USER_NAME, ...h});
  return show("finished", "stopped", {w: "stopped", ...(early ? {early: true} : {}), ...(a.ended ? {ended: a.ended} : {}), ...h});
}

// The card join (#1702): `card` is this agent's open card ({id, kind, what, expiresAt}) or null for none. Answers whether
// the row changed (then save). An unknown agent changes nothing.
// The plain label of an agent's row (a worker card names its worker by it), "" for an unknown id or a row with none.
// Display only: a row's label is written by agents, so nothing ever acts on it.
export function agentsLabelOf(box, agentId) {
  ensure(box);
  const a = ID_RE.test(String(agentId || "")) ? autoFind(box, String(agentId)) : null;
  return a ? (cleanText(a.label, 80, true) || "").replace(/["\u201c\u201d]/g, "'") : ""; // no double quotes: the card quotes the label, so it cannot close the quote and add words of its own
}
export function agentsAsk(box, agentId, card, now = Date.now()) {
  ensure(box);
  const a = ID_RE.test(String(agentId || "")) ? autoFind(box, String(agentId)) : null;
  if (!a) return false;
  if (!card) { if (!a.ask) return false; delete a.ask; a.rev = ++box.last; return true; }
  const tool = /^[\w.-]{1,60}$/.test(String(card.tool || "")) ? String(card.tool) : "";
  const ask = {id: String(card.id || "").slice(0, 64), kind: card.kind === "blocked" ? "blocked" : "permission", what: cleanText(card.what, 120, true) || "Use " + (cleanText(card.tool, 40, true) || "a tool"), expiresAt: +card.expiresAt || 0, ...(card.waits ? {retry: true} : {}), ...(tool ? {tool} : {}), at: a.ask && a.ask.id === String(card.id || "").slice(0, 64) && +a.ask.at > 0 ? +a.ask.at : +now || Date.now()}; // retry: a worker's refusal card (Retry / Leave it); at: when it opened (the stall clock)
  if (a.ask && a.ask.id === ask.id && a.ask.kind === ask.kind && a.ask.what === ask.what && a.ask.expiresAt === ask.expiresAt && !!a.ask.retry === !!ask.retry) return false;
  a.ask = ask; a.rev = ++box.last;
  const y = box.young.indexOf(a);
  if (y >= 0 && promote(box, a)) { box.young.splice(y, 1); delete a.unlisted; } // listed at once: a worker waiting on a card must not wait out its young time unseen
  return true;
}

// Seen (#1702): his tap on a row that needs a look and that no card explains. The bridge sets seenAt itself; the main
// session is not asked. Throws 404 (no such agent) or 409 (the row does not need a look, or it waits on a card).
export function agentsSeen(box, rawId, now = Date.now()) {
  const id = cleanId(rawId);
  const a = id && box.agents.find(x => x.id === id);
  if (!a) throw new AgentError("no such agent", 404);
  const s = agentShow(a, now);
  if (!agentCanSeen(s, a)) throw new AgentError("that agent does not need a look", 409); // still files a stopped-early row (#1784: no longer under Needs a look)
  a.seenAt = now; a.rev = ++box.last;
  return {agent: a, fresh: true};
}
export const agentsShown = (box, a, now = Date.now()) => shown(a, now, box);
// What his tap may ask of a row, decided here once (docs/plans/2026-12-12-convention-audit.md B2; to-do #126) and served
// as `actions`: "seen" (agentsSeen's rule), "pause" and "resume" (agentsRequest's). A client offers these and no others.
// Every kind agentShow answers (tests/served-contract.test.mjs holds the fixture to covering each one).
export const AGENT_SHOW_KINDS = ["orphaned", "stalled", "card", "prompt", "refused", "failed", "working", "stopped-early", "quiet", "waiting", "queued", "paused", "to-install", "installed", "done", "stopped"];
export const agentCanSeen = (s, a = null) => canSeen(!!(a && a.task), s.group, s.kind); // views/agents.mjs: a stuck job: Seen until its next output (to-do #405)
export const agentActions = (a, s) => agentActionsOf({job: !!a.task, state: a.state, kind: s.kind, group: s.group}); // views/agents.mjs: the board makes the same from the served row

// ---- unsaved files (#1702): `git status` in the agent's folders at its start and again when it stops. Several agents
// share a checkout, so the count is "files changed in that folder since this agent started", never proof of whose.
// The changed paths of the checkout holding `dir`: {repo: <its top folder>, name, paths, more} or null (not under root,
// not a folder, not a checkout, or git took over 3 s: ms, which only a test changes). Never throws; never run on a request's path.
export function agentsDirty(dir, root, ms = 3000) {
  return new Promise(resolve => {
    let d; try { d = fs.realpathSync(path.resolve(String(dir || ""))); } catch (err) { return resolve(null); }
    let r; try { r = fs.realpathSync(path.resolve(String(root || ""))); } catch (err) { return resolve(null); }
    if (!(d === r || d.startsWith(r + path.sep))) return resolve(null);
    try { if (!fs.statSync(d).isDirectory()) return resolve(null); } catch (err) { return resolve(null); }
    const git = (args, done) => execFile("git", ["--no-optional-locks", "-C", d, ...args], {timeout: ms, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024, env: {...process.env, GIT_TERMINAL_PROMPT: "0"}}, (err, out) => done(err ? null : String(out)));
    git(["rev-parse", "--show-toplevel"], top => {
      const repo = top && top.trim();
      if (!repo || !(repo === r || repo.startsWith(r + path.sep))) return resolve(null);
      git(["status", "--porcelain", "-z"], out => {
        if (out == null) return resolve(null);
        const parts = out.split("\0").filter(Boolean), paths = [];
        for (let i = 0; i < parts.length; i++) { const p = parts[i]; paths.push(p.slice(3)); if (/^[RC]/.test(p)) i++; } // a rename's old name follows it
        const info = {repo, name: path.basename(repo), paths: paths.slice(0, AGENT_DIRTY_MAX), more: paths.length > AGENT_DIRTY_MAX};
        // a linked worktree (an agent's own, #2001): its branch and the main checkout's folder name, for the row's links
        git(["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--abbrev-ref", "HEAD"], o => {
          const [gitDir, common, head] = String(o || "").split("\n").map(x => x.trim());
          if (gitDir && common && path.resolve(gitDir) !== path.resolve(common)) {
            info.linked = true;
            info.main = path.basename(path.basename(common) === ".git" ? path.dirname(common) : common.replace(/\.git$/, ""));
            if (head && head !== "HEAD") info.branch = head;
          }
          resolve(info);
        });
      });
    });
  });
}
// Keeps what was already changed in `info.repo` when the agent first touched it. `skip` (a path inside it, the file the
// agent is about to edit) is left out, so it counts as the agent's. Quiet: nothing the panel shows changes.
export function agentsDirtyStart(box, agentId, info, skip = "") {
  const a = info && autoFind(ensure(box), String(agentId));
  if (!a) return false;
  a.dirty = a.dirty || {};
  if (a.dirty[info.repo] || Object.keys(a.dirty).length >= AGENT_DIRTY_REPOS) return false;
  a.dirty[info.repo] = info.more ? null : info.paths.filter(p => p !== skip); // null = too many to compare: never counted
  return true;
}
// Whether a first look at checkout `repo` is still wanted for this agent (a known row that has not recorded it).
export const agentsDirtyNeeds = (box, agentId, repo) => { const a = autoFind(ensure(box), String(agentId)); return !!a && !(a.dirty && repo in a.dirty) && Object.keys(a.dirty || {}).length < AGENT_DIRTY_REPOS; };
export const agentsDirtyRepos = (box, agentId) => { const a = autoFind(ensure(box), String(agentId)); return a && a.dirty && !live(a) ? Object.keys(a.dirty).filter(k => a.dirty[k]) : []; };
// At the stop: `infos` are agentsDirty answers for agentsDirtyRepos. Stores unsaved {n, repo} (repo: the folders' names)
// on a finished row and bumps rev when it changed.
export function agentsDirtyStop(box, agentId, infos) {
  const a = autoFind(ensure(box), String(agentId));
  if (!a || live(a) || !a.dirty) return false;
  let n = 0; const names = [];
  for (const info of infos) {
    const was = info && a.dirty[info.repo];
    if (!was) continue;
    const had = new Set(was), k = info.paths.filter(p => !had.has(p)).length;
    if (k) { n += k; names.push(info.name); }
  }
  const next = n ? {n, repo: names.join(", ")} : null;
  // exactly one linked worktree among the folders it touched is where its work is (#2001, should-fix 9: the main checkout,
  // where its session started, does not count), unless the row already says
  const linked = infos.filter(x => x && x.linked && x.repo in a.dirty);
  const only = new Set(linked.map(x => x.repo)).size === 1 ? linked[0] : null;
  const placed = only ? setPlace(a, {repo: only.main, branch: only.branch, worktree: only.repo}) : false;
  if (placed) a.rev = ++box.last;
  if (JSON.stringify(a.unsaved || null) === JSON.stringify(next)) return placed;
  if (next) a.unsaved = next; else delete a.unsaved;
  a.rev = ++box.last;
  return true;
}
const finishedCount = box => (box.agents || []).filter(finished).length + (+box.archived || 0);
// The Finished tab's count (convention audit B2): the rows it lists (show.group "finished", which leaves out a stopped row
// still waiting on its report) plus the archived ones; `finished` without system jobs (the clients hide them by default),
// `finishedAll` with them.
export function agentsCounts(box, now = Date.now()) {
  const all = box.agents || [], group = new Map(all.map(a => [a, agentShow(a, now, box).group]));
  const rows = all.filter(a => group.get(a) === "finished"), arch = +box.archived || 0;
  const day = new Date(now); day.setHours(0, 0, 0, 0);
  return {finished: rows.filter(a => !(a.task && a.task.system)).length + arch, finishedAll: rows.length + arch,
    finishedToday: rows.filter(a => !a.task && !a.parent && finishTime(a) >= day.getTime()).length, now: agentsNow(all, group, now)};
}
// Live workers: agent rows (no task: a job, service or workflow has one) that no other agent started (`parent`), running,
// waiting or paused (queued is held back: no slot yet). ONE rule for the worker limit, QUEUE READY (bridge/queue.mjs) and
// the Work tab's headline, so the board and the queue never disagree (but for a new row's young time: queue.mjs queueWorkers
// counts it from its start, the headline once it is listed).
const WORKER_LIVE = ["running", "waiting", "paused"];
export const liveWorkerRows = rows => (rows || []).filter(a => a && !a.task && !a.parent && WORKER_LIVE.includes(a.state));
// The Work tab's headline and pills (docs/plans/2026-12-15-lanes-and-counts.md, part 2: "Now 20" was every unfinished
// row, most of them the agents' own test runs). Counted here once, so every client prints the same numbers:
//   agents: live workers (liveWorkerRows);  queued: workers not started yet;
//   needsYou: rows that need his own move, group "look" (an open card, a permission prompt, a refusal; to-do #1054: never
//   a stuck row, which is Claude's);
//   jobsUnder: unfinished jobs and workflows drawn under the listed agent that started them;  jobsOwn: the other ones
//   (launchd jobs, the main session's own);  services: unfinished TOP-LEVEL services (launchd ones, the main session's);
//   servicesDown: those that need a look, plus one that failed in the last day with no newer run of the same label.
// A service an agent started (`parent`: a throwaway dev server for its screenshots) is that agent's own work: it counts
// with the jobs, under its agent, and never as a service, up or down. (Two such servers that failed made the headline
// say "2 down" for a day: their retries had other labels, so nothing ever cleared them.)
// The Roundhouse's own plumbing (system jobs) is never counted: the clients hide it by default.
function agentsNow(all, group, now) {
  const rows = all.filter(a => !(a.task && a.task.system)), open = rows.filter(a => group.get(a) !== "finished");
  const listed = new Set();
  for (const a of open) if (!a.task) { listed.add(a.id); if (a.aka) listed.add(a.aka); }
  const own = a => !!(a.task && a.task.service && !a.parent); // a top-level service
  const jobs = open.filter(a => a.task && !own(a));
  const under = jobs.filter(a => group.get(a) !== "look" && a.parent && listed.has(a.parent)).length;
  const services = open.filter(own);
  const failed = rows.filter(a => own(a) && a.state === "failed" && now - finishTime(a) < AGENT_LOOK_MS
    && !rows.some(b => b !== a && own(b) && b.label === a.label && (+b.startedAt || 0) > (+a.startedAt || 0)));
  return {agents: liveWorkerRows(all).length, queued: all.filter(a => !a.task && !a.parent && a.state === "queued").length,
    needsYou: open.filter(a => group.get(a) === "look").length, jobsOwn: jobs.length - under, jobsUnder: under,
    services: services.length, servicesDown: services.filter(a => group.get(a) === "look").length + failed.length};
}
export function agentsView(box, since = 0, now = Date.now()) {
  const n = +since || 0;
  const unlisted = (box.young || []).filter(a => a.unlisted).length;
  return {last: box.last, agents: agentsOrder(box.agents.filter(a => (a.rev || 0) > n)).map(a => shown(a, now, box)), finished: finishedCount(box), counts: agentsCounts(box, now), ...(unlisted ? {unlisted} : {})};
}

// GET /v1/agents?finished=1[&before=ms][&limit=n] (#1644): finished rows, the newest finish first, those that finished
// before `before` (all for none), at most `limit` (50; 200 at most). `archived` is agentsArchiveRead's rows. A row in both
// the hot list and the archive (a crash between the two writes, or an archived id that ran again) is served once, the
// hot copy winning. Answers {last, agents, more, finished}.
export function agentsFinishedPage(box, archived = [], before = 0, limit = 50, now = Date.now()) {
  const b = +before || 0, n = Math.max(1, Math.min(AGENTS_PAGE_MAX, Math.floor(+limit) || 50));
  const seen = new Set(box.agents.filter(a => !finished(a)).map(a => a.id)), all = []; // a live row is not also finished
  for (const a of [...box.agents.filter(finished), ...[...archived].reverse()]) { if (seen.has(a.id) || !finished(a)) continue; seen.add(a.id); all.push(a); }
  const rows = all.filter(a => !b || finishTime(a) < b).sort((p, q) => finishTime(q) - finishTime(p));
  return {last: box.last, agents: rows.slice(0, n).map(a => shown({...a, finishedAt: finishTime(a)}, now, box)), more: rows.length > n, finished: finishedCount(box), counts: agentsCounts(box, now)};
}
