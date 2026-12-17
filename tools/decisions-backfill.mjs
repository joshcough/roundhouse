#!/usr/bin/env node
// tools/decisions-backfill.mjs: the one-time backfill of the decisions files (story #247, bridge/decisions.mjs). The bridge
// marks only Catch up rows ticked since it started recording; this asks it to mark every older one too, once. It writes
// nothing the bridge owns: it leaves a request (<state>/decisions-backfill.json) that the bridge's next minute sweep acts
// on and removes (server.mjs decisionsSweep), so todos.json keeps one writer. The decisions watcher then writes them, one
// PR per repo, as for any other day.
//   node tools/decisions-backfill.mjs [--dry-run] [--state <dir>]
// --dry-run: the rows it would add, by repo, and those the repo-public word check would hold back (and why). Refused once
// the backfill has run (todos.json's decisionsBackfilled).
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {todosLoad} from "../bridge/todos.mjs";
import {decisionEntry, decisionRepo, entryProblem, BACKFILL_FILE, HOME_LABEL} from "../bridge/decisions.mjs";
import {privateWordsLoad, ownerNamesLoad} from "./public-words.mjs";
import {resolveBridge} from "./bridge-target.mjs";

// The plan for todos box: [{id, repo, day, why}] (why "" = it will be written), Catch up rows not yet marked.
export function backfillPlan(box, words = [], owners = []) {
  return (box.todos || []).filter(t => t && t.done && t.catchUp && !t.decision).map(t => { const e = decisionEntry(t, undefined, owners), r = decisionRepo(t); return {id: t.id, repo: r || HOME_LABEL, day: e.day, why: entryProblem(e, words, r)}; });
}

export function main(argv, env = process.env) {
  const si = argv.indexOf("--state");
  const dir = si >= 0 ? argv[si + 1] : resolveBridge({env, need: ["state"]}).stateDir;
  if (!dir) { console.error("no bridge state folder (give --state <dir>)"); return 2; }
  const box = todosLoad(path.join(dir, "todos.json"));
  if (box.decisionsBackfilled) { console.error(`the backfill already ran (${new Date(box.decisionsBackfilled).toISOString()}): nothing to do`); return 1; }
  const plan = backfillPlan(box, privateWordsLoad(dir), ownerNamesLoad(dir)), by = {};
  for (const p of plan) { const k = p.repo; by[k] = by[k] || {write: 0, held: 0}; by[k][p.why ? "held" : "write"]++; }
  for (const [repo, c] of Object.entries(by)) console.log(`${repo}: ${c.write} to write, ${c.held} held back`);
  for (const p of plan.filter(x => x.why)) console.log(`  held back: to-do #${p.id} (${p.day}): ${p.why}`);
  if (!plan.length) console.log("no older Catch up rows to record");
  if (argv.includes("--dry-run")) { console.log("dry run: nothing asked"); return 0; }
  fs.writeFileSync(path.join(dir, BACKFILL_FILE), JSON.stringify({at: Date.now(), rows: plan.length}) + "\n", {mode: 0o600});
  console.log(`asked the bridge to backfill ${plan.length} rows: its next minute sweep marks them, the decisions watcher writes them`);
  return 0;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
