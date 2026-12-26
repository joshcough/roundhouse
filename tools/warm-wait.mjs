#!/usr/bin/env node
// tools/warm-wait.mjs: run a slow command for a sub-agent and wait on it in steps of at most 4 minutes (to-do #1042).
// A sub-agent's prompt cache lasts 5 minutes: a worker that sits more than 5 minutes on a build, a whole test run or a
// background job re-writes its whole context when it goes on (about $0.95 each time). A foreground call that returns
// within 4 minutes and is then called again costs a cache read instead (about $0.03). The hook (tools/bridge-hook.mjs,
// tools/slow-command.mjs subagentWait) refuses a sub-agent's slow Bash call that is not run through this.
//   node tools/warm-wait.mjs --log <abs file> [--max <s, at most 240>] -- <command> [args...]
//        starts the command (detached, no shell: use `-- sh -c "<pipeline>"` for one), its output in <file>, then waits
//   node tools/warm-wait.mjs --log <abs file> [--max <s>]
//        waits on the one already started with that log
//   node tools/warm-wait.mjs --log <abs file> --until-done [-- <command> ...]
//        the zero-call wait (to-do #1350): returns only when the command has finished, however long. Run it with
//        run_in_background: true and end your turn: no model call is made until it exits, and its exit wakes you.
// Each call in a foreground Bash call needs timeout: 270000 (the Bash default, 2 minutes, would end every 4-minute step
// halfway and double the calls; the hook refuses a sub-agent's warm wait without it).
// Each call prints one of:
//   finished: exit <n> after <time>; the last lines of the output        (exit code: the command's own)
//   still running after <time> (pid <n>); its last line; "call again: ..." (exit code 75, STILL_RUNNING: never 0, so a
//   step tick chained after it with && (to-do #1043) runs only on the call that says finished)
//
// Check-ins or one wait? (to-do #1350, measured 2026-12-16/17 at home, docs/token-overhead.md "Waits"): a check-in
// re-reads the waiting agent's context from cache, about $0.048 at the day's mean (178k tokens, mostly Opus); one wait
// that lets the 5-minute cache go cold costs a rebuild on return, about $0.88 (the same context written again). So one
// rebuild buys about 18 check-ins, 72 minutes of waiting: below that the warm check-ins are cheaper, above it the
// zero-call wait is. That day every warm-wait run ended within 15 minutes (631 runs, 161 check-ins, $7.77), so the
// check-ins stay the default; past WARM_BUDGET_S of running, "still running" says to switch to --until-done (the
// ski-rental rule: never more than twice the cost of the better choice made in hindsight).
// <file>.state.json holds {pid, cmd, startedAt, job, exit?, endedAt?}. job: its record for the Processes list and its
// cleanup (tools/job-record.mjs); what the command starts through light.sh is recorded as running under it. A command that
// has been quiet for a while (no output, no CPU) says so at every check-in.
import {spawn} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {recordStart, recordEnd, quietFor} from "./job-record.mjs";

export const STILL_RUNNING = 75; // EX_TEMPFAIL
export const MAX_WAIT_S = 240, POLL_MS = 1000, TAIL_LINES = 20;
export const CHECKIN_USD = 0.048, REBUILD_USD = 0.88; // measured, see the head
export const WARM_BUDGET_S = Math.round(REBUILD_USD / CHECKIN_USD) * MAX_WAIT_S; // 18 check-ins: 72 minutes
export const QUIET_SAY_MS = 15 * 60 * 1000;
export const BASH_TIMEOUT_MS = 270000; // the Bash timeout a 4-minute step needs
const SELF = fileURLToPath(import.meta.url);
const alive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readState = f => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return null; } };
const writeState = (f, j) => { fs.writeFileSync(f + ".tmp", JSON.stringify(j) + "\n"); fs.renameSync(f + ".tmp", f); };
const ago = ms => { const s = Math.round(ms / 1000); return s < 60 ? s + " s" : Math.floor(s / 60) + " min " + (s % 60) + " s"; };
function tail(file, n) {
  let t = ""; try { const fd = fs.openSync(file, "r"); const size = fs.fstatSync(fd).size, len = Math.min(size, 64 * 1024); const b = Buffer.alloc(len); fs.readSync(fd, b, 0, len, size - len); fs.closeSync(fd); t = b.toString("utf8"); } catch { return ""; }
  return t.split("\n").filter(l => l.trim()).slice(-n).join("\n");
}

export function parseArgs(argv) {
  const dd = argv.indexOf("--");
  const own = dd >= 0 ? argv.slice(0, dd) : argv, cmd = dd >= 0 ? argv.slice(dd + 1) : [];
  const get = k => { const i = own.indexOf(k); return i >= 0 ? own[i + 1] : undefined; };
  const log = get("--log");
  if (!log || !path.isAbsolute(log)) throw new Error("--log <absolute file> is required");
  const max = get("--max") == null ? MAX_WAIT_S : +get("--max");
  if (!Number.isFinite(max) || max < 1) throw new Error("--max is seconds, 1 to " + MAX_WAIT_S);
  return {log, max: Math.min(MAX_WAIT_S, max), cmd, child: own.includes("--child"), untilDone: own.includes("--until-done")};
}

// The detached runner: runs the command with its output in the log, then writes its exit code.
async function runChild({log, cmd}) {
  const st = log + ".state.json";
  const out = fs.openSync(log, "a");
  const c = spawn(cmd[0], cmd.slice(1), {stdio: ["ignore", out, out]});
  writeState(st, {...readState(st), childPid: c.pid});
  const code = await new Promise(r => { c.on("exit", (code, sig) => r(code == null ? (sig ? 128 : 1) : code)); c.on("error", e => { fs.appendFileSync(log, "warm-wait: " + e.message + "\n"); r(127); }); });
  writeState(st, {...readState(st), exit: code, endedAt: Date.now()});
  if (process.env.ROUNDHOUSE_JOB_ID) recordEnd(process.env.ROUNDHOUSE_JOB_ID);
}

export async function main(argv = process.argv.slice(2), {now = Date.now} = {}) {
  const a = parseArgs(argv);
  if (a.child) { await runChild(a); return 0; }
  const st = a.log + ".state.json";
  let s = readState(st);
  if (a.cmd.length) {
    if (s && s.exit == null && alive(s.pid)) { console.log(`already running (pid ${s.pid}, started ${ago(now() - s.startedAt)} ago) with this log: wait on it with --log ${a.log} and no command`); }
    else {
      fs.mkdirSync(path.dirname(a.log), {recursive: true});
      fs.writeFileSync(a.log, "");
      const job = "w" + now() + "-" + process.pid;
      const c = spawn(process.execPath, [SELF, "--log", a.log, "--child", "--", ...a.cmd], {detached: true, stdio: "ignore", env: {...process.env, ROUNDHOUSE_JOB_ID: job}});
      c.unref();
      s = {pid: c.pid, cmd: a.cmd.join(" ").slice(0, 300), startedAt: now(), job};
      writeState(st, s);
      recordStart({id: job, pid: c.pid, cmd: a.cmd.join(" "), log: a.log});
    }
  }
  if (!s) { console.error(`no command was started with the log ${a.log}: start one with --log ${a.log} -- <command>`); return 2; }
  const end = a.untilDone ? Infinity : now() + a.max * 1000;
  for (;;) {
    s = readState(st) || s;
    if (s.exit != null) { console.log(`finished: exit ${s.exit} after ${ago((s.endedAt || now()) - s.startedAt)} (${s.cmd})\n` + tail(a.log, TAIL_LINES)); return s.exit; }
    if (!alive(s.pid)) { console.log(`finished: the runner (pid ${s.pid}) is gone with no exit code written (killed?) after ${ago(now() - s.startedAt)}\n` + tail(a.log, TAIL_LINES)); return 1; }
    if (now() + POLL_MS > end) break;
    await new Promise(r => setTimeout(r, POLL_MS));
  }
  const ran = now() - s.startedAt;
  const next = ran >= WARM_BUDGET_S * 1000
    ? `it has run past ${WARM_BUDGET_S / 60} minutes, where a check-in every 4 minutes costs more than one cache rebuild: switch to the zero-call wait. Run, with run_in_background: true, node ${SELF} --log ${a.log} --until-done\nthen end your turn; its exit wakes you when the command finishes.`
    : `call again now (keeps your cache warm), with Bash timeout: ${BASH_TIMEOUT_MS}: node ${SELF} --log ${a.log}${a.max === MAX_WAIT_S ? "" : " --max " + a.max}`;
  const quiet = quietFor(s.job);
  if (quiet >= QUIET_SAY_MS) console.log(`QUIET: no output and no CPU for ${ago(quiet)}. It may hang: look at it, and if it does, stop pid ${s.pid} and what it started.`);
  console.log(`still running after ${ago(ran)} (pid ${s.pid}): ${tail(a.log, 1).slice(0, 200) || "no output yet"}\n${next}`);
  return STILL_RUNNING;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === SELF) main().then(c => process.exit(c), e => { console.error("warm-wait: " + e.message); process.exit(2); });
