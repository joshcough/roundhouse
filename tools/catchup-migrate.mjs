#!/usr/bin/env node
// One-off (to-do #150): apply the Catch up rule (bridge/catchup.mjs) to the rows already waiting in Catch up. A routine
// row is marked seen (it stays in todos.json and shows under Done: nothing is deleted); a row worth his time stays unseen
// and gains `catchUp: <why>`.
//
//   node tools/catchup-migrate.mjs <todos.json>            dry run: before/after counts and the rows it would keep
//   node tools/catchup-migrate.mjs <todos.json> --apply    writes it (a copy of the file first: <todos.json>.pre-catchup-<ms>)
//   node tools/catchup-migrate.mjs <todos.json> --revert <copy>
//                                                          undo: rows unseen in <copy> that are still done and seen go
//                                                          back to Catch up
//
// The write is load, change, atomic rename; the bridge also rewrites todos.json on every change, so run it when nothing is
// ticking (a change the bridge makes in the same instant would be lost to whichever write lands second).
import fs from "node:fs";
import {catchUpReason, CATCH_UP_WORDS} from "../bridge/catchup.mjs";

// Pure: the plan for box (a parsed todos.json). Answers {before, after, keep: [{id, why, title}], seen: [ids], counts}.
export function catchUpPlan(box) {
  const unseen = (box.todos || []).filter(t => t && t.done && t.unseen);
  const keep = [], seen = [], counts = {};
  for (const t of unseen) {
    const why = catchUpReason(t);
    const kindOf = t.source === "question" ? "question " + (t.outcome || "?") : t.kind === "result" ? "result" : t.source ? t.source + " " + (t.doneBy || "?") : t.kind + " ticked by " + (t.doneBy || "?");
    counts[kindOf] = counts[kindOf] || {keep: 0, seen: 0};
    if (why) { keep.push({id: t.id, why, title: t.title}); counts[kindOf].keep++; } else { seen.push(t.id); counts[kindOf].seen++; }
  }
  return {before: unseen.length, after: keep.length, keep, seen, counts};
}

// Applies plan to box (mutates it): routine rows lose unseen, kept rows gain catchUp. Answers the number changed.
export function catchUpApply(box, plan) {
  const s = new Set(plan.seen), k = new Map(plan.keep.map(x => [x.id, x.why]));
  let n = 0;
  for (const t of box.todos) {
    if (s.has(t.id) && t.unseen) { delete t.unseen; t.rev = ++box.last; n++; }
    else if (k.has(t.id) && t.catchUp !== k.get(t.id)) { t.catchUp = k.get(t.id); t.rev = ++box.last; n++; }
  }
  return n;
}

// Rows unseen in `before` that are done and seen in box now go back to unseen (mutates box). Answers their ids.
export function catchUpRevert(box, before) {
  const was = new Set((before.todos || []).filter(t => t && t.done && t.unseen).map(t => t.id)), out = [];
  for (const t of box.todos) if (was.has(t.id) && t.done && !t.unseen) { t.unseen = true; t.rev = ++box.last; out.push(t.id); }
  return out;
}

const read = f => { const j = JSON.parse(fs.readFileSync(f, "utf8")); if (!j || !Array.isArray(j.todos)) throw new Error(f + " has no todos list"); return j; };
const write = (f, j) => { const tmp = f + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(j, null, 1)); fs.renameSync(tmp, f); };

function main(argv) {
  const file = argv[0];
  if (!file || file.startsWith("--")) { console.error("usage: node tools/catchup-migrate.mjs <todos.json> [--apply | --revert <copy>]"); return 2; }
  const box = read(file);
  const ri = argv.indexOf("--revert");
  if (ri >= 0) {
    if (!argv[ri + 1]) { console.error("--revert needs the copy --apply made"); return 2; }
    const ids = catchUpRevert(box, read(argv[ri + 1]));
    if (ids.length) write(file, box);
    console.log(ids.length ? "back in Catch up: #" + ids.join(", #") : "nothing to revert");
    return 0;
  }
  const plan = catchUpPlan(box);
  console.log(`Catch up before: ${plan.before}; after: ${plan.after} (${plan.seen.length} routine rows marked seen, still listed under Done)`);
  console.log("\nby kind (keep / marked seen):");
  for (const [k, c] of Object.entries(plan.counts).sort((a, b) => b[1].keep + b[1].seen - a[1].keep - a[1].seen)) console.log(`  ${k}: ${c.keep} / ${c.seen}`);
  console.log("\nkept in Catch up:");
  for (const x of plan.keep) console.log(`  #${x.id} [${CATCH_UP_WORDS[x.why] || x.why}] ${x.title}`);
  if (!argv.includes("--apply")) { console.log("\ndry run: nothing written (add --apply to write)"); return 0; }
  const copy = file + ".pre-catchup-" + Date.now();
  fs.copyFileSync(file, copy);
  const n = catchUpApply(box, plan);
  write(file, box);
  console.log(`\nwritten: ${n} rows changed; copy of the old file: ${copy}\nundo: node tools/catchup-migrate.mjs ${file} --revert ${copy}`);
  return 0;
}

if (import.meta.url === "file://" + process.argv[1] || process.argv[1] && fs.realpathSync(process.argv[1]) === new URL(import.meta.url).pathname) process.exitCode = main(process.argv.slice(2));
