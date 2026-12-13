#!/bin/bash
# PreToolUse Bash hook (plan item 8): refuses (exit 2, the reason on stderr) a command that is an obvious load generator,
# so a worker cannot swamp the Mac (it locked up on 2026-12-12 under ~32 busy loops). NOT installed by default:
# tools/install-load-guard.sh copies it and prints (or, with --write, merges) the settings entry.
# Refused, each with the reason and the way to do it instead:
#   1. `yes` with its output going to a file, /dev/null or the background (`yes > f`, `yes &`); `yes | cmd` is fine
#   2. an endless loop with no pause in it: `while true` / `while :` / `while [ 1 ]` / `while ((1))` / `until false` /
#      `for ((;;))` when the command has no sleep, wait or read anywhere
#   3. a background `&` inside a loop body (`for i in ...; do job & done`: one job per item, unbounded)
#   4. more than LOAD_GUARD_MAX_BG (default 3) background `&` jobs in one command
#   5. xargs -P / --max-procs 0 (no limit) or above LOAD_GUARD_MAX_PROCS (default 4)
#   6. a fork bomb (`f(){ f|f& };f`), stress / stress-ng, and dd from /dev/zero or /dev/urandom with no count=
# Only the shell's own words are read: text inside quotes and here-document bodies (commit messages, briefs, test data)
# is left out first, so writing ABOUT `while true` is never refused. Bad or missing JSON: allowed (exit 0).
# Heavy but finite work (test suites, builds) is not refused here: it goes through tools/light.sh.
IFS= read -r -d '' JS <<'JSEND'
let raw = ""; process.stdin.on("data", d => raw += d).on("end", () => {
  let cmd = ""; try { cmd = String(JSON.parse(raw).tool_input.command || ""); } catch { process.exit(0); }
  const MAX_BG = +process.env.LOAD_GUARD_MAX_BG > 0 ? +process.env.LOAD_GUARD_MAX_BG : 3;
  const MAX_P = +process.env.LOAD_GUARD_MAX_PROCS > 0 ? +process.env.LOAD_GUARD_MAX_PROCS : 4;
  // here-document bodies out (<<EOF, <<-'EOF', <<"EOF" ... EOF; not <<< here-strings), then quoted text and comments out
  const lines = cmd.split("\n"), kept = [];
  for (let i = 0; i < lines.length; i++) {
    kept.push(lines[i]);
    for (const m of lines[i].matchAll(/(?<!<)<<-?(?!<)\s*(['"]?)([A-Za-z_][\w.-]*)\1/g)) { while (++i < lines.length && lines[i].replace(/^\t+/, "") !== m[2]); }
  }
  const s = kept.join("\n").replace(/\\["'`]/g, "").replace(/'[^']*'/g, "''").replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/(^|\s)#[^\n]*/g, "$1");
  const at = "(?:^|[;&|(`{\\n]|\\$\\(|\\bthen\\b|\\bdo\\b|\\belse\\b)\\s*"; // a command's start
  const has = re => re.test(s);
  const refuse = why => { process.stderr.write("Refused (load guard): " + why + "\n"); process.exit(2); };
  if (has(new RegExp(at + "yes\\b[^|;&\\n]*(>|&(?!&))"))) refuse("`yes` into a file, /dev/null or the background only burns CPU. Pipe it into the command that needs it (`yes | cmd`), or drop it.");
  const endless = new RegExp(at + "(while\\s+(true|:|\\[\\s*1\\s*\\]|\\(\\(\\s*1\\s*\\)\\))|until\\s+false|for\\s*\\(\\(\\s*;\\s*;\\s*\\)\\))(?=[\\s;]|$)");
  if (has(endless) && !has(/\b(sleep|wait|read)\b/)) refuse("an endless loop with no sleep, wait or read in it spins a core. Put a `sleep` in it, or loop over a fixed list.");
  const bg = s.replace(/&&|[<>]&|&>|\|&/g, " "); // what is left of & is a background job
  if ([...bg.matchAll(/\bdo\b([^]*?)\bdone\b/g)].some(m => m[1].includes("&"))) refuse("a background `&` inside a loop starts one job per item, with no limit. Run them one at a time, or use `xargs -P 2`; tests and builds go through claude-skills/tools/light.sh.");
  const n = (bg.match(/&/g) || []).length;
  if (n > MAX_BG) refuse(`${n} background jobs in one command (the limit is ${MAX_BG}). Run them one after another; tests and builds go through claude-skills/tools/light.sh.`);
  const p = /\bxargs\b[^|;\n]*?(?:-P\s*|--max-procs[=\s]\s*)(\d+)/.exec(s);
  if (p && (+p[1] === 0 || +p[1] > MAX_P)) refuse(`xargs -P ${p[1]} runs ${+p[1] === 0 ? "as many jobs as it can" : p[1] + " jobs at once"} (the limit is ${MAX_P}). Use -P 2.`);
  if (/([A-Za-z_:][\w:]*)\s*\(\)\s*\{[^}]*\1\s*\|\s*\1\s*&/.test(s)) refuse("a fork bomb.");
  if (has(new RegExp(at + "(stress|stress-ng)\\b"))) refuse("stress tools make load on purpose, on a Mac someone works on. Test with tiny sleeps instead.");
  if (/\bdd\b[^|;&\n]*\bif=\/dev\/(zero|u?random)\b/.test(s) && !/\bdd\b[^|;&\n]*\bcount=/.test(s)) refuse("dd from /dev/zero or /dev/urandom with no count= never ends. Add count=.");
});
JSEND
exec node -e "$JS"
