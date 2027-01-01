#!/usr/bin/env node
// tools/watch-processes.mjs: the process cleanup watcher (bridge/watchers.mjs, id "processes"; story #569). One pass a
// minute over the records of the tests, builds, servers and simulators our scripts started (bridge/processes.mjs):
//   - measures each: CPU since the last pass, when its output last grew, what runs below it (<state>/light/seen.json)
//   - a FINISHED job's (its worker reported, was stopped or failed) are stopped with everything below them, 5 minutes after
//     it finished, so a worker that is resumed keeps them. agents.json is read again just before; each process is stopped
//     by pid and start time, asked first (TERM), then after 5 s ended (KILL). A waiting one keeps its number in line for the
//     same command (tools/light.sh). A simulator is shut down, when it is still in the boot that was recorded and no
//     other job's command names it. One that is off already, whoever shut it down, leaves the list.
//   - a RUNNING job's is never stopped, paused or sent back in line. One with no output and no CPU for 15 minutes is told of
//     once (QUIET TEST, to the main session; tools/warm-wait.mjs tells its worker at the next check-in).
//   - what has no record, no known job, or is the main session's own is left alone.
// One chat line at most a pass, and only when it stopped something others waited behind. Plain Node, no AI.
//   node tools/watch-processes.mjs [--once] [--dry-run]    (the bridge runs it; WATCHER_CONFIG {dryRun})
// Dry run: decides and reports, stops nothing. Exit 0 with one WATCHER-RESULT line; 1 when ps or agents.json cannot be read.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {watcherMain, readJson, writeJson} from "./watcher-pass.mjs";
import {psNow} from "./job-record.mjs";
import {lightDir, recordsRead, callsRead, ownerOf, familyOf, isSame, lineRead, processesView, processVerdict, simUpDefault, SEEN_FILE, PROCESS_QUIET_MS} from "../bridge/processes.mjs";
import {jobWaits} from "../bridge/agents.mjs";

const QUIET_CPU = 0.05;       // less than this share of one core between two passes is no CPU (light.sh --status's own limit)
export const KILL_AFTER_MS = 5000;
const wait = ms => new Promise(r => setTimeout(r, ms));
const signal = (pid, sig) => { try { process.kill(pid, sig); } catch { /* gone */ } };
const mtime = f => { try { return Math.round(fs.statSync(f).mtimeMs); } catch { return 0; } };

// agents.json, or a throw: with no list of jobs nothing can be called finished.
export function boxRead(dir) { return JSON.parse(fs.readFileSync(path.join(dir, "agents.json"), "utf8")); }
// When a file one of these processes writes to as its output last grew; 0 when none does.
export function outputAt(pids) {
  const r = spawnSync("lsof", ["-w", "-a", "-p", pids.slice(0, 200).join(","), "-d", "1,2", "-F", "tn"], {encoding: "utf8", timeout: 20000});
  let reg = false, last = 0;
  for (const l of String(r.stdout || "").split("\n")) { if (l[0] === "t") reg = l.slice(1) === "REG"; else if (l[0] === "n" && reg) last = Math.max(last, mtime(l.slice(1))); }
  return last;
}
const simctl = args => spawnSync("xcrun", ["simctl", ...args], {encoding: "utf8", timeout: 60000});
// What simctl says is on, or null when it gave no answer (then nothing may be concluded from it).
const bootedNow = sim => { const r = sim(["list", "devices", "booted"]), text = String(r.stdout || ""); return r.status === 0 && text.includes("== Devices ==") ? text : null; };
// Off for certain: simctl answered, and does not name it.
const simOff = (r, text) => text !== null && !text.includes(r.udid);
// A minute: what is younger may just be starting.
const forget = (file, now) => { try { if (now - mtime(file) <= 60000) return false; fs.unlinkSync(file); return true; } catch { return true; } };

// One pass's measuring: the new seen.json. A record that is over loses its file here (the watcher is what removes them).
// booted(): simctl's answer, asked for only when a recorded simulator's boot file still matches (it does after a shutdown too).
export function measure(dir, {procs, box, now, outAt = outputAt, simUp = simUpDefault, booted = () => null}) {
  const records = recordsRead(dir), was = readJson(path.join(dir, SEEN_FILE)), calls = callsRead(dir), seen = {};
  for (const r of records) {
    const s = was[r.id] || {}, file = path.join(dir, "jobs", r.id), family = r.udid ? [] : familyOf(r, procs, s.kids);
    if (r.udid ? !simUp(r) || simOff(r, booted()) : !family.length) {
      if (!forget(file, now)) seen[r.id] = s;
      continue;
    }
    const o = ownerOf(r, {box, calls, records, seen: was}), sure = o.sure === "sure" && !r.agent, cpus = Object.fromEntries(family.map(f => [f.pid + "@" + f.start, procs.get(f.pid).cpu]));
    let used = 0; for (const [k, c] of Object.entries(cpus)) used += Math.max(0, c - ((s.cpus || {})[k] || 0));
    const busy = !s.at || used >= QUIET_CPU * Math.max(1, now - s.at) / 1000;
    const out = Math.max(s.outAt || 0, r.udid || r.state === "waiting" ? 0 : r.log ? mtime(r.log) : (r.slot && mtime(path.join(dir, r.slot, "out"))) || outAt(family.map(f => f.pid)));
    seen[r.id] = {at: now, ...(r.parent ? {parent: r.parent} : {}), ...(sure ? {by: "call", agent: o.job.main ? "" : o.job.id} : {}), cpus, cpu: Object.values(cpus).reduce((a, b) => a + b, 0),
      cpuAt: busy || !s.cpuAt ? now : s.cpuAt, ...(out ? {outAt: out} : {}), kids: family.filter(f => f.pid !== r.pid).map(f => [f.pid, f.start]), ...(s.told ? {told: s.told} : {})};
    // the callers' command lines were only needed to find the job: they do not stay on disk once it is known for sure
    if (r.state !== "waiting" && r.chain.length && (sure || r.agent)) { try { const tmp = path.join(dir, "jobs", ".new.w" + process.pid); fs.writeFileSync(tmp, fs.readFileSync(file, "utf8").split("\n").filter(l => !/^chain=/.test(l)).join("\n"), {mode: 0o600}); fs.renameSync(tmp, file); } catch { /* gone */ } }
  }
  return seen;
}

// Stops these processes, each only while it is still the one that was seen: [{pid, start}] → how many were there.
export async function stopFamily(family, {ps = psNow, kill = signal, sleep = wait, afterMs = KILL_AFTER_MS} = {}) {
  const there = () => { const procs = ps(); return family.filter(f => f.pid !== process.pid && f.pid !== process.ppid && isSame(procs, f.pid, f.start)); };
  const first = there();
  for (const f of first) kill(f.pid, "SIGTERM");
  for (let t = 0; t < afterMs && there().length; t += 500) await sleep(500);
  for (const f of there()) kill(f.pid, "SIGKILL");
  return first.length;
}

// Stops one recorded thing: a process with its family, or a simulator. Answers true when it was there.
export async function stopOne(dir, id, deps = {}) {
  const r = recordsRead(dir).find(x => x.id === id), seen = readJson(path.join(dir, SEEN_FILE))[id] || {};
  if (!r) return false;
  if (r.udid) {
    const sim = deps.simctl || simctl, on = deps.booted ? deps.booted() : bootedNow(sim), file = path.join(dir, "jobs", id);
    if (on === null) return false;
    if (simOff(r, on)) { forget(file, Date.now()); return false; }
    if (sim(["shutdown", r.udid]).status !== 0) return false;
    try { fs.unlinkSync(file); } catch { /* gone */ } // its boot file stays and would keep it in the list
    return true;
  }
  return await stopFamily(familyOf(r, (deps.ps || psNow)(), seen.kids), deps) > 0;
}

const short = p => { const w = p.cmd.replace(/(^|\s)\/\S*\//g, "$1"); return w.length > 70 ? w.slice(0, 69) + "…" : w; };
const mins = ms => { const m = Math.max(0, Math.round(ms / 60000)); return m === 1 ? "1 minute" : m + " minutes"; };

export async function processesPass({cfg = {}, dir: state}, deps = {}) {
  const {now = Date.now(), ps = psNow, read = boxRead, simUp = simUpDefault, quietMs = PROCESS_QUIET_MS} = deps, dir = lightDir(state), dry = cfg.dryRun === true;
  if (!fs.existsSync(path.join(dir, "jobs"))) return {rows: [], note: "nothing was started yet"};
  const procs = ps(); if (!procs.size) throw new Error("ps gave no answer");
  let on; const booted = () => on === undefined ? on = bootedNow(deps.simctl || simctl) : on; // asked at most once a pass
  const seen = measure(dir, {procs, box: read(state), now, outAt: deps.outAt, simUp, booted}), save = () => writeJson(path.join(dir, SEEN_FILE), seen);
  save();
  const view = () => processesView(dir, {procs, box: read(state), now, quietMs, simUp, waits: jobWaits});
  const v = view(), actions = [], lines = [], line = lineRead(dir, procs);
  for (const p of v.processes) if (seen[p.id]) { if (p.quietSince) seen[p.id].quietSince = p.quietSince; if (!p.quiet) delete seen[p.id].told; }
  save();
  let blocked = null, stopped = 0;
  // the one that holds a slot first: what called it then ends by itself, with its exit status written
  for (const p of v.processes.filter(x => processVerdict(x, now) === "stop").sort((a, b) => (b.slot ? 1 : 0) - (a.slot ? 1 : 0))) {
    const fresh = view().processes, again = fresh.find(x => x.id === p.id); // agents.json as it is now: a worker resumed a moment ago keeps its test
    if (!again || processVerdict(again, now) !== "stop") continue;
    if (p.udid && fresh.some(x => x.id !== p.id && x.cmd.includes(p.udid) && !(x.job && x.job.finished))) continue; // another job's test runs in it
    const what = `${short(p)}, left by "${p.job.label}"${p.startedAt ? `, ${mins(now - p.startedAt)} old` : ""}${p.quiet ? `, quiet for ${mins(now - p.quietSince)}` : ""}`;
    if (dry) { actions.push({did: "would stop", text: what}); stopped++; continue; }
    if (!await stopOne(dir, p.id, {...deps, booted})) continue; // it ended with the one before it
    stopped++; actions.push({did: "stopped", text: what});
    const waiting = [...line].filter(([pid, w]) => pid !== p.pid && (!w.lanes || w.lane === (/^small/.test(p.slot) ? "small" : "big"))).length;
    if (p.slot && waiting && !blocked) blocked = {p, waiting};
  }
  for (const p of v.processes.filter(x => processVerdict(x, now) === "tell")) {
    if (seen[p.id].told) continue;
    actions.push({did: dry ? "would tell" : "told", text: `${short(p)} of "${p.job.label}" is quiet`});
    if (dry) continue;
    seen[p.id].told = now;
    lines.push(`QUIET TEST: "${p.job.label.slice(0, 50)}" (${p.job.id}): no CPU, ${p.outAt ? "no output" : "output not known"} for ${mins(now - p.quietSince)}: ${short(p)}. Not stopped; ask its worker to look.`);
  }
  save();
  if (blocked) lines.unshift(`CLEANUP: Stopped a leftover of "${blocked.p.job.label.slice(0, 60)}": ${short(blocked.p)}. ${blocked.waiting === 1 ? "1 test was" : blocked.waiting + " tests were"} waiting behind it.`);
  const n = k => v.processes.filter(p => p.state === k).length, unknown = v.processes.filter(p => !p.job).length;
  return {rows: [], note: `${dry ? "dry run: " : ""}${n("running") + n("left")} running, ${n("waiting")} waiting${unknown ? `, ${unknown} not known` : ""}; ${stopped ? (dry ? "would stop " : "stopped ") + stopped : "nothing to stop"}`, ...(lines.length ? {lines} : {}), summary: {checked: `${v.processes.length} processes`, ...(actions.length ? {actions} : {found: "nothing left behind"})}};
}

watcherMain(import.meta, "processes", ctx => processesPass({...ctx, cfg: {...ctx.cfg, ...(process.argv.includes("--dry-run") ? {dryRun: true} : {})}}));
