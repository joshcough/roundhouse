#!/bin/bash
# PreToolUse Bash hook (to-do #845): refuses (exit 2, the reason on stderr) a command that boots an iOS simulator or
# runs tests on one outside the silence guard, so no simulator makes sound on a Mac someone works at. NOT installed by
# default: tools/install-sim-guard.sh copies it and prints (or, with --write, merges) the settings entry.
# Refused, unless the command itself goes through sim-silent.sh (`sim-silent.sh run -- ...`, or `... && sim-silent.sh now`):
#   1. `simctl boot ...` and `simctl bootstatus ... -b` (which boots)
#   2. `xcodebuild ... test` / `test-without-building`, unless its destination is the Mac (platform=macOS)
# A repo's own test runner (tools/test.sh, app/tools/unittest.sh, ...) is a different command and is not refused: it
# calls sim-silent.sh itself. Only the shell's own words are read: here-document bodies and comments are left out, and
# quoted text is read only for the destination. Bad or missing JSON: allowed (exit 0).
IFS= read -r -d '' JS <<'JSEND'
let raw = ""; process.stdin.on("data", d => raw += d).on("end", () => {
  let cmd = ""; try { cmd = String(JSON.parse(raw).tool_input.command || ""); } catch { process.exit(0); }
  const lines = cmd.split("\n"), kept = [];
  for (let i = 0; i < lines.length; i++) {
    kept.push(lines[i]);
    for (const m of lines[i].matchAll(/(?<!<)<<-?(?!<)\s*(['"]?)([A-Za-z_][\w.-]*)\1/g)) { while (++i < lines.length && lines[i].replace(/^\t+/, "") !== m[2]); }
  }
  const body = kept.join("\n");
  const s = body.replace(/\\["'`]/g, "").replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/(^|\s)#[^\n]*/g, "$1");
  if (/\bsim-silent\.sh\b/.test(s)) process.exit(0);
  const how = " Run it as `tools/sim-silent.sh run -- <command>` (after a boot of your own: `tools/sim-silent.sh now <udid>`), or use the repo's test runner, which does.";
  const refuse = why => { process.stderr.write("Refused (silent simulators): " + why + how + "\n"); process.exit(2); };
  if (/\bsimctl\s+boot\b/.test(s) || /\bsimctl\s+bootstatus\b[^;&|\n]*\s-b\b/.test(s)) refuse("this boots a simulator outside the silence guard; a simulator plays through this Mac's speakers until its volume is set to 0.");
  if (/\bxcodebuild\b[^;&|\n]*\s(test|test-without-building)(?=\s|$)/.test(s) && !/platform=macOS/.test(body)) refuse("this runs tests on a simulator outside the silence guard.");
});
JSEND
exec node -e "$JS"
