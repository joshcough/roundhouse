// tools/job-record.mjs: a record of something that runs, for the Processes list and its cleanup (bridge/processes.mjs says
// what is in one). tools/light.sh and tools/sim-silent.sh write their own; this is the Node side (tools/warm-wait.mjs).
// Never a reason not to run: every failure is swallowed.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {lightDir, psTable, PS_ARGS, PS_ENV, SEEN_FILE} from "../bridge/processes.mjs";

// The same folder tools/light.sh takes.
export function recordsDir(env = process.env) {
  if (env.LIGHT_DIR) return env.LIGHT_DIR;
  if (env.NR_HOOK_STATE && fs.existsSync(env.NR_HOOK_STATE)) return lightDir(env.NR_HOOK_STATE);
  return path.join("/tmp", "light-" + os.userInfo().uid);
}
export const psNow = () => psTable(spawnSync("ps", PS_ARGS, {encoding: "utf8", timeout: 10000, maxBuffer: 32 << 20, env: {...process.env, ...PS_ENV}}).stdout);
const flat = s => String(s == null ? "" : s).replace(/[\r\n\t]+/g, " ");

// Records pid, a process this one just started, as called by whoever called this one. Answers its id, or "".
export function recordStart({id, pid, cmd, log = "", cwd = process.cwd(), kind = "test", env = process.env, now = Date.now()}) {
  try {
    const dir = path.join(recordsDir(env), "jobs"), procs = psNow(), p = procs.get(pid);
    if (!p) return "";
    const chain = []; for (let q = process.ppid, n = 0; q > 1 && procs.has(q) && n < 20; q = procs.get(q).ppid, n++) chain.push(q + " " + procs.get(q).command.slice(0, 20000));
    const f = {state: "running", kind, pid, start: new Date(p.start).toUTCString().replace(/^\w+, (\d+) (\w+) (\d+) ([\d:]+) GMT$/, "$2 $1 $4 $3"), pgid: p.pgid, asked: now * 1000, began: Math.floor(now / 1000), cwd, cmd: cmd.slice(0, 300), log, agent: env.ROUNDHOUSE_AGENT_ID, session: env.CLAUDE_CODE_SESSION_ID, parent: env.ROUNDHOUSE_JOB_ID};
    fs.mkdirSync(dir, {recursive: true});
    const tmp = path.join(dir, ".new." + pid);
    fs.writeFileSync(tmp, [...Object.entries(f).map(([k, v]) => k + "=" + flat(v)), ...chain.map(c => "chain=" + flat(c))].join("\n") + "\n", {mode: 0o600});
    fs.renameSync(tmp, path.join(dir, id));
    return id;
  } catch { return ""; }
}
export function recordEnd(id, env = process.env) { try { fs.unlinkSync(path.join(recordsDir(env), "jobs", id)); } catch { /* gone */ } }
// How long this record, or one that runs under it, has been quiet, as the last cleanup pass saw it: ms, or 0.
export function quietFor(id, env = process.env, now = Date.now()) {
  try { const seen = JSON.parse(fs.readFileSync(path.join(recordsDir(env), SEEN_FILE), "utf8")); return Math.max(0, ...Object.entries(seen).filter(([k, s]) => (k === id || s.parent === id) && s.quietSince).map(([, s]) => now - s.quietSince)); } catch { return 0; }
}
