#!/bin/bash
# PreToolUse Bash hook. Refuses (exit 2) `cd <dir> && git ...` (or `cd <dir>; git ...`): it prompts. Use `git -C <abs path> ...`.
# Text inside single quotes is ignored. Reads the hook JSON on stdin; needs node.
IFS= read -r -d '' JS <<'JSEND'
let raw = ""; process.stdin.on("data", d => raw += d).on("end", () => {
  let cmd = ""; try { cmd = String(JSON.parse(raw).tool_input.command || ""); } catch { process.exit(0); }
  const s = cmd.replace(/'[^']*'/g, "''");
  if (/(^|[;&|(`\n])\s*cd\s+[^;&|\n]*?(&&|;|\n)\s*(rtk\s+)?git\b/.test(s)) {
    process.stderr.write("Refused: do not `cd <dir> && git ...`. Use git -C <absolute path> ... instead.\n");
    process.exit(2);
  }
});
JSEND
exec node -e "$JS"
