// views/agents.mjs: the words of a Work row (thin bridge, audit M1). Pure functions of what the bridge serves, so the
// board (Bridge/Types/Agent.js, by FFI) makes a row's sentence, tone, step flag, bar, taps and request line itself, and the
// bridge (bridge/agents.mjs) serves the same fields, made here, for its other clients (termboard, the legacy Swift
// panels, the contract fixture). Which case a row is in stays the bridge's (agentShowOwn: it reads the store, the other
// rows and the clock); it serves that case and the facts its words need as the row's `say`: {w: <case>, ...facts}.
// No imports: the views folder is loaded by the board as it is.

// Why a worker's prompt is at the terminal and not a card (the hook's `why`; anything else is dropped).
export const PROMPT_WHY = {
  "no-path": "no card: this bridge takes no approvals (start it with --mac-confirm or a decision address)",
  "not-ai": "no card: not a worker of the main AI",
  "down": "no card: the bridge did not take it",
  "timeout": "its card went unanswered",
};
// Why a refused call stands (the hook's `why`).
export const REFUSED_WHY = {
  "no-path": "no card: this bridge takes no approvals (start it with --mac-confirm or a decision address)",
  "not-ai": "no card: not a worker of the main AI",
  "down": "no card: the bridge did not take it",
  "timeout": "its Retry card went unanswered",
  "again": "refused again after your Retry; it can't be allowed from here, so do it yourself if you want it",
};
const whyOf = (table, k) => typeof k === "string" && Object.hasOwn(table, k) ? " (" + table[k] + ")" : "";
const endedText = ended => ended ? (/^ended\b/.test(ended) ? " \u00b7 " : " \u00b7 ended: ") + ended : "";
export const lockLine = (name, by) => `Waiting for ${name} \u00b7 held by ${by} \u00b7 {last}`;

// The row's words from its `say`: {tone: green|orange|red|grey, line, step, bar?}, or null for a case this file does not
// know (a newer bridge's: the client keeps the served words). `line` keeps its time tokens ({last}, {last-ago}, {state},
// {when}, {ship}, {stall}, {tick}, {timer}), which the client fills as they tick. `step` false: the row's status line
// would only repeat the sentence. A fact named `bar` is the row's bar as it is (an agent waiting on a lock keeps its own).
export function agentWords(say) {
  if (!say || typeof say !== "object") return null;
  const s = say, hand = !!s.hand;
  const out = (tone, line, step, bar = s.bar) => ({tone, line, step, ...(bar ? {bar} : {})});
  switch (s.w) {
    case "stall-prompt": return out("orange", `stalled: waiting-permission since {stall} \u00b7 ${s.what || "a tool"}` + whyOf(PROMPT_WHY, s.why), false);
    case "stall-silent": return out("grey", `Quiet for {last} \u00b7 last: ${s.what}`, false);
    case "card": return out("orange", (s.retry ? "Refused by auto mode, waits for your Retry: " : s.blocked ? "Asked for your OK: " : "Waiting for your OK in Chat: ") + s.what, true);
    case "prompt": return out("orange", "Waiting on a permission prompt at the terminal: " + s.what + whyOf(PROMPT_WHY, s.why) + " \u00b7 asked {last-ago}", false);
    case "refused": return out("orange", "Refused: " + s.what + whyOf(REFUSED_WHY, s.why), false);
    case "failed": return out("red", (s.why ? "Failed: " + s.why : "Failed") + endedText(s.ended) + " \u00b7 {when}", false);
    case "timer": return out("grey", "Timer \u00b7 {timer} left", false);
    case "orphaned": return out("grey", `Waiting on ${s.on || "a job"} \u00b7 it ended without output \u00b7 {state}`, false);
    case "check": return out("grey", `Claude was told: ${s.why} \u00b7 {last}`, false);
    case "lock": return out("grey", lockLine(s.name, s.by), false);
    case "job-wait": return out("grey", `Waiting on ${s.on} \u00b7 {state}`, false);
    case "job-stuck": return out("grey", `Quiet for {last} \u00b7 ${s.what}`, false);
    case "job-quiet": return out("green", "Running \u00b7 quiet {last}", false);
    case "job-running": return out("green", "Running in the background" + (s.out ? " \u00b7 last output {last-ago}" : " \u00b7 {state}"), false);
    case "early": return out("grey", "Waiting on its report", hand);
    case "gone-quiet": return out("grey", "Went quiet {last} ago. Probably gone.", true);
    case "quiet": return out("grey", "Quiet for {last}", true);
    case "progress": {
      const unit = s.unit ? " " + s.unit : "";
      const count = s.total > 0 ? `${s.done} of ${s.total}${unit}` : `${s.done}${unit} done`;
      return out("green", count + (s.item ? " \u00b7 last: " + s.item : "") + " \u00b7 {last-ago}", hand, s.total > 0 ? {done: Math.min(s.done, s.total), total: s.total} : null);
    }
    case "steps-done": return out("green", "Steps done \u00b7 " + (s.ci ? "waiting on GitHub's tests" : "finishing up"), hand, {done: s.n, total: s.n, open: true});
    case "steps": {
      const ticked = s.ticked ? `step ${s.k} of ${s.n} checked off {tick} ago` : "no steps checked off yet";
      const kid = typeof s.kid === "string";
      const line = kid ? `Waiting on ${s.kid} \u00b7 ` + ticked : s.quiet ? "Working \u00b7 quiet for {last} \u00b7 " + ticked : s.late ? "Working \u00b7 active {last-ago} \u00b7 " + ticked : `Step ${s.k + 1} of ${s.n}` + (s.last ? " \u00b7 active {last-ago}" : "");
      return out(s.quiet ? "orange" : kid ? "grey" : "green", line, hand, {done: s.k, total: s.n});
    }
    case "kid-wait": return out("grey", `Waiting on ${s.on} \u00b7 {last}`, false);
    case "working": return s.quiet ? out("orange", "Working \u00b7 quiet for {last}", true) : out("green", s.last ? "Working \u00b7 active {last-ago}" : "Working", true);
    case "waiting": return out("green", "Waiting on its own tests or background work" + (s.last ? " \u00b7 active {last-ago}" : ""), hand);
    case "queued": return out("grey", "Waiting its turn", true);
    case "paused": return out("grey", s.pending ? "Paused" : "Paused until you resume it.", true);
    case "to-install": return out("orange", "Done, not on your iPad yet \u00b7 {when}", hand);
    case "installed": return out("green", "Done and installed" + (s.text ? " (" + s.text + ")" : "") + " \u00b7 {ship}", hand);
    case "done": return out("grey", "Done \u00b7 {when}", hand);
    case "stopped-asked": return out("grey", "Stopped as " + s.who + " asked \u00b7 {when}", hand);
    case "stopped": return out("grey", (s.early ? "Stopped early" : "Stopped") + endedText(s.ended) + " \u00b7 {when}", hand || !s.early);
    default: return null;
  }
}

// ---- what a tap may ask of a row (docs/plans/2026-12-12-convention-audit.md B2; to-do #126), from the served row:
// `job` (worker is not "agent"), `state`, and the bridge's show `kind` and `group`. A client offers these and no others.
export const sameRun = state => state === "running" || state === "waiting";
// Which state each request needs: pause a running agent, resume a paused one, stop either (story #151: a waiting agent
// is running too: it waits on its own tests or jobs).
export const requestFits = (state, act) => act === "pause" ? state === "running" : act === "resume" ? state === "paused" : act === "stop" ? ["running", "waiting", "paused"].includes(state) : false;
// A job that is orphaned or stuck may be stopped from the board (to-do #958).
export const jobStops = (job, state, kind) => !!job && sameRun(state) && (kind === "orphaned" || kind === "stalled" || kind === "long");
// Seen: a row that needs a look and that no card explains (a stuck job: Seen until its next output, to-do #405).
export const canSeen = (job, group, kind) => group !== "finished" && (["stopped-early", "quiet", "long"].includes(kind) || (kind === "stalled" && !!job));
export function agentActionsOf({job, state, kind, group}) {
  const out = [];
  if (jobStops(job, state, kind)) out.push("stop");
  if (canSeen(job, group, kind)) out.push("seen");
  if (!job && state === "running") out.push("pause");
  if (!job && state === "paused") out.push("resume");
  if (!job && requestFits(state, "stop")) out.push("stop"); // story #151: asks the main session
  return out;
}

// The row's line about an open or lapsed pause/resume/stop request (story #151).
export const REQUEST_LAPSE_MIN = 10;
const REQUEST_WORDS = {pause: "Pause", resume: "Resume", stop: "Stop"};
export const requestKnown = action => typeof action === "string" && Object.hasOwn(REQUEST_WORDS, action);
export const requestLine = (action, lapsed) => !requestKnown(action) ? "" : lapsed
  ? `${REQUEST_WORDS[action]} request not answered in ${REQUEST_LAPSE_MIN} min \u00b7 tap ${REQUEST_WORDS[action]} to ask again`
  : REQUEST_WORDS[action] + " requested \u00b7 waiting for Claude";
