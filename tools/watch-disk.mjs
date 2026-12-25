#!/usr/bin/env node
// tools/watch-disk.mjs: the disk space watcher (bridge/watchers.mjs, id "disk"; to-do #485). One pass: how much space is
// free on the disk that holds the bridge's state folder. When it is below BOTH thresholds (default 10% of the disk and
// 20 GB, Settings > Watchers), one For You row "Disk space low: <n> GB free (<p>%)" with the biggest folders Roundhouse
// itself keeps (its state folder and what is in it, its logs, the repo's worktrees and build folders) as hints; the row
// ticks itself when space is back above either threshold. Plain Node, no AI; it reads sizes (du) only while the space is
// low, and deletes nothing.
// Before that (to-do #3116): the main session gets ONE line when free space falls under TELL_GB (60 GB), and the next one
// only after it was back at TELL_AGAIN_GB (65 GB, so a disk that hovers at 60 is not told of every quarter hour). Kept in
// <state>/disk-told.json, written only by the bridge's own passes (a pass by hand sends no line). The line and the note
// also count the simulators that were deleted but left their disk space behind: the Deleting- names in one plain listing
// of the user's temporary folder, where simctl moves them (tools/sim-silent.sh delete is the delete that leaves none).
//   node tools/watch-disk.mjs [--once]      (the bridge runs it; WATCHER_CONFIG {minFreePct, minFreeGB})
// Exit 0 with one WATCHER-RESULT line (tools/watcher-pass.mjs); 1 when the disk cannot be read.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {watcherMain, readJson, writeJson} from "./watcher-pass.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const GB = 1024 ** 3;
export const HINTS_MAX = 8, DU_TIMEOUT_MS = 30000, DU_BUDGET_MS = 120000;

// The disk's numbers: {total, free} in bytes (free: what a user may still write).
export function diskOf(dir, statfs = fs.statfsSync) {
  const s = statfs(dir);
  return {total: Number(s.blocks) * Number(s.bsize), free: Number(s.bavail) * Number(s.bsize)};
}

// Low when free is below both thresholds (a big disk is not nagged at 10%, a small one not at 20 GB).
export function diskLow({total, free}, {minFreePct = 10, minFreeGB = 20} = {}) {
  const pct = total > 0 ? free / total * 100 : 100;
  return {low: pct < minFreePct && free < minFreeGB * GB, pct, freeGB: free / GB};
}

const gb = n => n >= 10 * GB ? Math.round(n / GB) + " GB" : n >= GB ? (Math.round(n / GB * 10) / 10) + " GB" : Math.max(1, Math.round(n / 1024 ** 2)) + " MB";
const tilde = p => { const h = os.homedir(); return p === h || p.startsWith(h + "/") ? "~" + p.slice(h.length) : p; };

export const TELL_GB = 60, TELL_AGAIN_GB = 65;
// The user's temporary folder as the system names it (TMPDIR may say another): simctl's own.
const userTemp = () => { const r = spawnSync("getconf", ["DARWIN_USER_TEMP_DIR"], {encoding: "utf8", timeout: 5000}); return r.status === 0 && String(r.stdout).trim() || os.tmpdir(); };
// How many half-deleted simulators lie there: one listing, no folder is opened. A delete that is still going counts too.
export function halfDeleted(dir = userTemp()) {
  try { return fs.readdirSync(dir).filter(n => n.startsWith("Deleting-")).length; } catch { return 0; }
}
// told (was the session told of this low already?) → {told, line?}: the line only on the way down.
export function diskTell({freeGB, pct}, told, half = 0) {
  if (freeGB >= TELL_AGAIN_GB) return {told: false};
  if (told || freeGB >= TELL_GB) return {told: !!told};
  return {told: true, line: `LOW DISK: ${gb(freeGB * GB)} free (${Math.round(pct)}%), under ${TELL_GB} GB.${half ? ` ${halfText(half)} in the temporary folder ($(getconf DARWIN_USER_TEMP_DIR)).` : ""} Said once, until ${TELL_AGAIN_GB} GB are free again.`};
}
const halfText = n => `${n} half-deleted simulator${n === 1 ? "" : "s"} (Deleting-)`;

// The folders Roundhouse keeps that may be worth a look: [{path, why}]. root: this checkout.
export function candidates(stateDir, root = path.resolve(HERE, ".."), {home = os.homedir(), git = args => spawnSync("git", args, {encoding: "utf8", timeout: 10000})} = {}) {
  const out = [], seen = new Set();
  const add = (p, why) => { try { if (!seen.has(p) && fs.statSync(p).isDirectory()) { seen.add(p); out.push({path: p, why}); } } catch { /* absent */ } };
  add(stateDir, "the bridge's state folder");
  try { for (const n of fs.readdirSync(stateDir)) add(path.join(stateDir, n), "in the bridge's state folder"); } catch { /* unreadable */ }
  for (const b of ["board/output", "board/.spago", "board/node_modules", "node_modules", "app/.build", "relay/node_modules"]) add(path.join(root, b), "a build folder (rebuilt when needed)");
  const w = git(["-C", root, "worktree", "list", "--porcelain"]);
  if (w && w.status === 0) {
    const trees = String(w.stdout).split("\n").map(l => (/^worktree (.+)$/.exec(l) || [])[1]).filter(Boolean);
    trees.forEach((p, i) => { if (p !== root) add(p, i === 0 ? "this repo's main checkout" : "a worktree of this repo: git worktree remove it once its branch is merged"); });
  }
  return out;
}
// Log files the bridge's launch agents write (~/Library/Logs/*bridge*.log, *roundhouse*): [{path, bytes}].
export function logFiles(home = os.homedir()) {
  const dir = path.join(home, "Library", "Logs");
  let names = []; try { names = fs.readdirSync(dir); } catch { return []; }
  return names.filter(n => /bridge|roundhouse/i.test(n) && /\.log$/.test(n)).map(n => { try { return {path: path.join(dir, n), bytes: fs.statSync(path.join(dir, n)).size}; } catch { return null; } }).filter(Boolean);
}
// A folder's size in bytes (du -sk), or null (too slow, unreadable).
export function duBytes(p, run = (cmd, args) => spawnSync(cmd, args, {encoding: "utf8", timeout: DU_TIMEOUT_MS})) {
  const r = run("du", ["-sk", p]);
  const n = r && r.status === 0 ? parseInt(String(r.stdout), 10) : NaN;
  return Number.isFinite(n) ? n * 1024 : null;
}
// The biggest of them, biggest first; a folder inside another listed one is still shown (the state folder's parts say where).
export function hints(stateDir, {root, home, du = duBytes, clock = Date.now} = {}) {
  const t0 = clock(), sized = [];
  for (const c of candidates(stateDir, root, home ? {home} : {})) {
    if (clock() - t0 > DU_BUDGET_MS) break;
    const bytes = du(c.path);
    if (bytes != null && bytes >= 50 * 1024 ** 2) sized.push({...c, bytes});
  }
  for (const f of logFiles(home)) if (f.bytes >= 50 * 1024 ** 2) sized.push({path: f.path, why: "a bridge log (safe to empty while the bridge is stopped)", bytes: f.bytes});
  return sized.sort((a, b) => b.bytes - a.bytes).slice(0, HINTS_MAX);
}

export function diskRow(v, hs, stateDir, cfg) {
  const lines = [
    `The disk that holds the bridge's state (${tilde(stateDir)}) has ${gb(v.freeGB * GB)} free (${Math.round(v.pct)}%), below this watcher's thresholds (${cfg.minFreePct}% and ${cfg.minFreeGB} GB). A full disk stops the bridge from saving messages and to-dos, and builds and tests fail.`,
    "",
    hs.length ? "The biggest folders Roundhouse keeps:" : "No Roundhouse folder is big (over 50 MB): the space is used elsewhere on this Mac.",
    ...hs.map(h => `  ${gb(h.bytes).padStart(7)}  ${tilde(h.path)}: ${h.why}`),
    "",
    "Steps:",
    "1. Free space: remove merged worktrees, empty old logs, or clear the system's own (System Settings, General, Storage).",
    "2. Nothing here is deleted by the watcher.",
    "This row ticks itself when the free space is back above either threshold.",
  ];
  return {key: "disk", title: `Disk space low: ${gb(v.freeGB * GB)} free (${Math.round(v.pct)}%)`, detail: lines.join("\n")};
}

export function diskPass({cfg, dir, env = {}}, {statfs, hintsOf = hints, simulators} = {}) {
  const c = {minFreePct: 10, minFreeGB: 20, ...cfg};
  const v = diskLow(diskOf(dir, statfs), c);
  const half = halfDeleted(simulators), file = path.join(dir, "disk-told.json");
  let lines = {};
  if (env.WATCHER_BY_BRIDGE) {
    const was = !!readJson(file).told, t = diskTell(v, was, half);
    if (t.told !== was) writeJson(file, {told: t.told});
    if (t.line) lines = {lines: [t.line]};
  }
  const note = `${gb(v.freeGB * GB)} free (${Math.round(v.pct)}%)${half ? "; " + halfText(half) : ""}`;
  if (!v.low) return {rows: [], note, ...lines};
  return {rows: [diskRow(v, hintsOf(dir), dir, c)], note: "low: " + note, ...lines};
}

watcherMain(import.meta, "disk", ctx => diskPass(ctx));
