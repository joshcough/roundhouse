// tools/slow-command.mjs: is this Bash call a slow one run in the FOREGROUND? The hook (tools/bridge-hook.mjs, PreToolUse)
// refuses such a call from the registered main AI only (never a worker or subagent), because a foreground command holds
// the person's chat message until it ends (msgs #682-#683: `brew install tmux` held a reply for 2 min 20 s).
//
// Why Claude Code does not save us: it moves a running foreground command to the background so that a waiting message
// can reach the AI ("Command was moved to the background ... so that a message that arrived while it was running can
// reach you"), but only after the command has run about 60 s, and a Monitor event (how term-watch.sh --stream delivers
// chat messages) does not trigger it: in the main session's transcript every move came 63-83 s in, after a subagent
// hand-back or a task notification, and `brew install tmux` (22:00:09-22:02:29 on 2026-12-14) with only a watcher
// event queued at 43 s was never moved.
//
// Slow means: an explicit Bash timeout over 30 s, or a command word from the known-slow list below. The list is kept
// conservative (installs, builds, whole test runs, clones, downloads, waits) so quick reads (ls, cat, git status,
// curl to the local bridge) always pass. There is no escape hatch: run it with run_in_background: true, or hand it to a worker.

export const SLOW_FG_TEXT = "This command is likely slow, and in the foreground it holds the person's chat messages until it ends. Rerun it with run_in_background: true (or hand it to a worker).";
export const SLOW_TIMEOUT_MS = 30000;

// [label, regex source]: the regex must match as the command itself (at the start, or after ; & | ( { ` or a newline,
// past wrappers such as nice -n 15, time, env X=1, sh), outside quotes and heredoc bodies: `cat tools/test.sh` and
// `grep "brew install"` are reads, not runs.
const SLOW = [
  ["brew install", "brew\\s+(?:install|reinstall|upgrade|update|bundle)\\b"],
  ["package install", "(?:npm|pnpm|yarn|bun)\\s+(?:install|i|ci|add|update|upgrade)\\b"],
  ["pip install", "pip3?\\s+install\\b"],
  ["npm test", "(?:npm|pnpm|yarn)\\s+(?:run\\s+)?test\\b"],
  ["xcodebuild", "xcodebuild\\b(?!\\s+-(?:version|showsdks|help)\\b)"],
  ["swift build", "swift\\s+(?:build|test|package\\s+(?:resolve|update))\\b"],
  ["cargo build", "cargo\\s+(?:build|test|install)\\b"],
  ["whole test run", "(?:\\S*/)?(?:test-clean-home|test)\\.sh\\b"],
  ["bridge update", "(?:\\S*/)?update-bridges\\.sh\\b"],
  ["live build", "(?:\\S*/)?live\\.sh\\b[^\\n;&|]*--build\\b"],
  ["device install", "(?:\\S*/)?build-ipad\\.sh\\b"],
  ["git clone", "git\\s+(?:-C\\s+\\S+\\s+)?clone\\b"],
  ["docker", "docker(?:-compose)?\\s+(?:build|pull|push|run|compose|buildx)\\b"],
  ["release download", "gh\\s+release\\s+download\\b"],
  ["CI wait", "gh\\s+(?:run\\s+watch|pr\\s+checks\\b[^\\n;&|]*--watch)\\b"],
  ["download", "(?:curl|wget)\\b[^\\n;&|]*(?:/releases/download/|objects\\.githubusercontent\\.com)"],
];

// The command with heredoc bodies removed (a commit message or a script fed on stdin is text, not commands).
function withoutHeredocs(cmd) {
  const lines = String(cmd).split("\n"), out = [];
  let end = null;
  for (const line of lines) {
    if (end !== null) { if (line.trim() === end) end = null; continue; }
    out.push(line);
    const m = /<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/.exec(line);
    if (m) end = m[2];
  }
  return out.join("\n");
}

const WRAP = "(?:(?:nice(?:\\s+-n)?(?:\\s+-?\\d+)?|time|nohup|sudo|command|exec|caffeinate(?:\\s+-\\w+)*|env|sh|bash|zsh|[A-Za-z_]\\w*=\\S*)\\s+)*";
// true when `re` matches as a command outside quotes (quotes are counted, not parsed, as the hook's other guards do)
function asCommand(cmd, re) {
  const rx = new RegExp("(?:^|[;&|({`\\n])\\s*" + WRAP + "(" + re + ")", "g");
  for (let m; (m = rx.exec(cmd));) {
    const before = cmd.slice(0, m.index + m[0].length - m[1].length);
    if ((before.split("'").length - 1) % 2 === 0 && (before.split('"').length - 1) % 2 === 0) return true;
  }
  return false;
}

// "" when the call is fine in the foreground; else a short label of why it is slow
export function slowForeground(input) {
  if (!input || input.run_in_background === true) return "";
  const t = Number(input.timeout);
  if (Number.isFinite(t) && t > SLOW_TIMEOUT_MS) return "a timeout over 30 s";
  const cmd = withoutHeredocs(input.command || "");
  for (const [label, re] of SLOW) if (asCommand(cmd, re)) return label;
  if (asCommand(cmd, "sleep\\s+(?:[6-9]|\\d{2,}|5\\.\\d*[1-9])")) return "sleep over 5 s";
  return "";
}

// ---- sub-agents: warm waits (to-do #1042)
// A sub-agent's prompt cache lasts 5 minutes (Claude Code's default for everything outside the main conversation). A
// worker that blocks longer than that, or ends its turn to wait on a background job, re-writes its whole context when it
// goes on: about $0.95 a time, 536 times a week at home. So the hook refuses a sub-agent's Bash call that is expected to
// block past about 4.5 minutes, in the foreground or as a background wait, and names the warm form: CI goes to the merge
// queue (bridge.mjs --merge-queue), a slow command runs through tools/warm-wait.mjs (returns within 4 minutes, called
// again until it says finished), a helper or reviewer is waited on with bridge.mjs --wait-agent <id>.
// The warm forms themselves (to-do #1350): a check-in in the foreground must carry a Bash timeout that covers its whole
// step, and a step of at least 200 s. Measured on 2026-12-17: half the check-ins came early (no timeout, so the Bash
// default of 2 minutes cut them; or --max 170 to fit a 200 s timeout), about twice the calls the waits needed. The
// zero-call form (--until-done) has no end, so it must run with run_in_background: true.
export const SUBAGENT_TIMEOUT_MS = 270000, SUBAGENT_SLEEP_S = 240, MIN_STEP_S = 200, STEP_S = 240;
// The slow list's long-running entries (installs are left out: they are short and rarely waited on twice).
const SUB_SLOW = new Set(["npm test", "xcodebuild", "swift build", "cargo build", "whole test run", "bridge update", "live build", "device install", "docker"]);
const CI_WAIT = "gh\\s+(?:run\\s+watch|pr\\s+checks\\b[^\\n;&|]*--watch)\\b|(?:\\S*/)?ci-wait\\.sh\\b";
const WARM = /(?:^|[;&|(\s])(?:\S*\/)?warm-wait\.mjs\b|--wait-agent\b/;

// "" when a sub-agent's call is fine; else {kind: "ci"|"slow", label}
export function subagentWait(input) {
  if (!input) return "";
  const cmd = withoutHeredocs(input.command || "");
  if (asCommand(cmd, CI_WAIT)) return {kind: "ci", label: "a CI wait"};
  if (WARM.test(cmd) && !asCommand(cmd, "sleep\\s+\\d")) return warmStep(cmd, input); // the warm forms themselves
  const t = Number(input.timeout);
  if (input.run_in_background !== true && Number.isFinite(t) && t > SUBAGENT_TIMEOUT_MS) return {kind: "slow", label: "a timeout over 4.5 minutes"};
  const m = /(?:^|[;&|({`\n])\s*(?:nice(?:\s+-n)?(?:\s+-?\d+)?\s+)?sleep\s+(\d+(?:\.\d+)?)\s*([smh]?)/.exec(cmd);
  if (m) { const s = +m[1] * (m[2] === "m" ? 60 : m[2] === "h" ? 3600 : 1); if (s > SUBAGENT_SLEEP_S) return {kind: "slow", label: "a sleep over 4 minutes"}; }
  if (/(?:^|[;&|({`\n])\s*(?:while|until)\b[\s\S]*\bsleep\b/.test(cmd)) return {kind: "slow", label: "a wait loop"};
  for (const [label, re] of SLOW) if (SUB_SLOW.has(label) && asCommand(cmd, re) && !(label === "whole test run" && asCommand(cmd, "(?:\\S*/)?test\\.sh\\s+one\\b"))) return {kind: "slow", label}; // test.sh one <Target>: one class, short
  return "";
}
// A warm form's step: "" when fine, else {kind: "step", label}
function warmStep(cmd, input) {
  const bg = input.run_in_background === true;
  if (/(?:^|\s)--until-done\b/.test(cmd)) return bg ? "" : {kind: "step", label: "a wait with no end (--until-done) in the foreground"};
  if (bg) return "";
  const m = /(?:^|\s)--max[\s=]+(\d+)/.exec(cmd), step = m ? Math.min(STEP_S, +m[1]) : STEP_S, t = Number(input.timeout);
  if (step < MIN_STEP_S) return {kind: "step", label: `a check-in step of ${step} s`};
  if (!Number.isFinite(t) || t < step * 1000 + 15000) return {kind: "step", label: Number.isFinite(t) ? `a Bash timeout of ${Math.round(t / 1000)} s, shorter than its ${step} s step` : `no Bash timeout (the 2-minute default ends its ${step} s step early)`};
  return "";
}
export function subagentWaitText(w, {cli = "bridge.mjs", tools = "tools"} = {}) {
  const head = `Refused for a sub-agent: ${w.label} blocks you past 4.5 minutes, and your 5-minute prompt cache then goes cold (about $0.95 to rebuild; a check-in every 4 minutes costs about $0.03).`;
  if (w.kind === "step") return `Refused for a sub-agent: ${w.label}. Every early return is one more model call that re-reads your whole context. Give the Bash call timeout: ${SUBAGENT_TIMEOUT_MS} and leave --max out (each check-in then covers 4 minutes): \`node ${tools}/warm-wait.mjs --log <abs path>.log [-- <command>]\`, \`node ${cli} --wait-agent <id>\`. For a wait you expect to last over 72 minutes, add --until-done and run it with run_in_background: true, then end your turn: no call is made until it finishes, and its exit wakes you.`;
  if (w.kind === "ci") return `${head} Never wait on CI: push, open the PR, then \`node ${cli} --merge-queue <PR URL> --worktree <your worktree> --agent <your agent id if you know it>\`; report "merge queued" and stop. The bridge merges it on green and files a to-do if it goes red.`;
  return `${head} Run it in the foreground through the warm wait instead, with Bash timeout: ${SUBAGENT_TIMEOUT_MS}: \`node ${tools}/warm-wait.mjs --log <abs path>.log -- <command> [args]\` (a pipeline: \`-- sh -c "<pipeline>"\`). It returns within 4 minutes; while it says "still running", call \`node ${tools}/warm-wait.mjs --log <same path>.log\` again (same timeout). To wait on a helper or reviewer: \`node ${cli} --wait-agent <its agent id>\`, again until it says finished. A wait you expect to last over 72 minutes: add --until-done, run it with run_in_background: true and end your turn (no calls until it finishes).`;
}
