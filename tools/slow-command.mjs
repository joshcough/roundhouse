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
