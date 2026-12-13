#!/bin/bash
# PreToolUse Bash hook. Refuses (exit 2) a command that runs git AND contains $name, ${ or $( : Claude Code cannot
# check a variable before it runs, so the git "ask" rules in settings.json may match and the command waits on a prompt.
# "Runs git" = git in command position (line start, or after ; & | ( ` or "rtk "). Text inside single quotes is literal
# (no expansion), so it is ignored: a commit message 'costs $5' passes. Reads the hook JSON on stdin; needs node.
IFS= read -r -d '' JS <<'JSEND'
let raw = ""; process.stdin.on("data", d => raw += d).on("end", () => {
  let cmd = ""; try { cmd = String(JSON.parse(raw).tool_input.command || ""); } catch { process.exit(0); }
  const s = cmd.replace(/'[^']*'/g, "''");
  const gitCmd = /(^|[;&|(`\n]|\brtk\s)\s*git\b/.test(s);
  const hasVar = /\$([A-Za-z_]|\{|\()/.test(s);
  if (gitCmd && hasVar) {
    process.stderr.write("Refused: a git command must not contain $name, ${...} or $(...) (it cannot be checked before it runs and waits on a prompt). Write the absolute paths out, e.g. git -C /abs/path status.\n");
    process.exit(2);
  }
});
JSEND
exec node -e "$JS"
