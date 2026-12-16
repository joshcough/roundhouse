#!/usr/bin/env node
// tools/watch-work.mjs: the Work check watcher (bridge/watchers.mjs, id "work"; story #170, docs/plans/2026-12-16-work-check.md).
// One pass over every row in Now (the bridge's agents.json, read only): a dead process (a job whose writer is gone, a row
// whose Claude session ended), a wait loop on a job that already ended, an agent that has not moved since the last pass.
// Plain Node, no AI: one `ps` and one `lsof` (argv only, no shell), a stat per awaited file, and the worktrees' reflog
// times. It prints one WATCHER-RESULT line naming the stuck rows (bridge/workcheck.mjs workCheck); the bridge marks them
// and sends the main session one WORK CHECK line per row per reason (none when nothing is new). Its own memory, the last
// pass's sign of life per agent, is <state>/work-check.json, with the wakes per week (to-do #1054: `wakes.weeks`
// {"2026-W51": {wakes, real, false}}; bridge/workcheck.mjs workCheckWakes says what counts as real).
//   node tools/watch-work.mjs [--once]      (the bridge runs it every 10 min; Settings > Watchers)
// Exit 0 with the result line; 1 when agents.json cannot be read.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {watcherMain, readJson, writeJson} from "./watcher-pass.mjs";
import {agentsLoad, sameRun, worktreeCommitAt} from "../bridge/agents.mjs";
import {workCheck, workCheckWakes, waitedOutputOf, weekOf} from "../bridge/workcheck.mjs";

export const MEMORY_FILE = "work-check.json";
const LSOF = process.env.BRIDGE_LSOF || (fs.existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof");
const PS = process.env.BRIDGE_PS || (fs.existsSync("/bin/ps") ? "/bin/ps" : "ps");
const TOOL_ENV = {PATH: "/usr/sbin:/usr/bin:/bin"};

// The pids running now (a Set), or null (ps failed: unknown).
export function pidsNow(run = () => spawnSync(PS, ["-axo", "pid="], {encoding: "utf8", timeout: 5000, maxBuffer: 16 << 20, env: TOOL_ENV})) {
  const r = run();
  if (!r || r.status !== 0) return null;
  return new Set(String(r.stdout).split("\n").map(l => +l.trim()).filter(n => n > 0));
}
// Which of these files some process holds open: Map file → true | false, or null (lsof failed: unknown). A file that does
// not exist is held by nobody.
export function heldNow(files, run = args => spawnSync(LSOF, args, {encoding: "utf8", timeout: 5000, maxBuffer: 1 << 20, env: TOOL_ENV})) {
  const m = new Map(), there = [];
  for (const f of files) { if (fs.existsSync(f)) there.push(f); else m.set(f, false); }
  if (!there.length) return m;
  const r = run(["-F", "n", "--", ...there]);
  if (!r || (r.status !== 0 && r.status !== 1) || r.error) return null; // exit 1: some file held by nobody (normal)
  const names = new Set(String(r.stdout || "").split("\n").filter(l => l[0] === "n").map(l => l.slice(1)));
  for (const f of there) { let real = f; try { real = fs.realpathSync(f); } catch { /* gone meanwhile */ } m.set(f, names.has(f) || names.has(real)); }
  return m;
}

// The files the check may ask about: each live job's own output and each file a wait loop reads.
export function filesOf(box) {
  const out = new Set();
  for (const a of [...box.agents, ...box.young]) {
    if (!sameRun(a) || !a.task) continue;
    if (a.task.out && path.isAbsolute(a.task.out)) out.add(a.task.out);
    const w = waitedOutputOf(a.task.cmd);
    if (w && path.isAbsolute(w)) out.add(w);
  }
  for (const a of [...box.agents, ...box.young]) if (a.task && a.task.out && path.isAbsolute(a.task.out) && [...out].some(f => f.endsWith("/" + a.id + ".output"))) out.add(a.task.out); // an awaited job's own path (it may differ: /tmp vs /private/tmp)
  return [...out].slice(0, 400);
}

export function pass({dir, now = Date.now(), pids = pidsNow, held = heldNow}) {
  const file = path.join(dir, "agents.json");
  if (fs.existsSync(file)) { try { JSON.parse(fs.readFileSync(file, "utf8")); } catch (err) { throw new Error("agents.json cannot be read: " + err.message); } }
  const box = agentsLoad(file);
  const live = pids(), files = held(filesOf(box));
  const facts = {
    held: f => files ? (files.has(f) ? files.get(f) : null) : null,
    pidAlive: pid => live ? live.has(pid) : null,
    fileAge: f => { try { return now - fs.statSync(f).mtimeMs; } catch { return null; } },
    commitAt: worktreeCommitAt,
  };
  const memFile = path.join(dir, MEMORY_FILE);
  const was = readJson(memFile);
  const r = workCheck(box, facts, was, now);
  const wakes = workCheckWakes(was.wakes, box, r.rows, now);
  try { writeJson(memFile, {...r.mem, wakes}); } catch { /* read-only: the next pass compares with nothing */ }
  const n = [...box.agents, ...box.young].filter(sameRun).length;
  const wk = wakes.weeks[weekOf(now)], rate = wk ? ` \u00b7 this week ${wk.wakes} wake${wk.wakes === 1 ? "" : "s"}, ${wk.real} real, ${wk.false} false` : "";
  return {rows: r.rows, summary: {checked: `${n} row${n === 1 ? "" : "s"} in Now`, found: (r.rows.length ? `${r.rows.length} stuck` : "every row fine") + rate}};
}

watcherMain(import.meta, "work", ({dir}) => pass({dir}));
