#!/usr/bin/env node
// tools/recall-eval.mjs: the decision-recall eval (story #493 AC4, docs/plans/2026-12-23-decision-recall.md). Reads the
// cases from <state>/recall/eval.json (never from a repo: they name the owner's messages):
//   {"cases": [{"agent": "<finished worker id>", "msg": <the owner's correction, a chat row number>}],
//    "controls": ["<finished worker id>", ...]}
// For each case it runs that worker's brief (agents-finished.jsonl) through recall with the index cut to chat rows at the
// correction's time (newer rows and current-state to-do/story text left out), and counts the blocks that hold the
// correction's row. Controls: briefs with no known correction, for how often a block appears at all. Prints numbers only.
//   node tools/recall-eval.mjs [--state <dir>] [--json]
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {resolveBridge} from "./bridge-target.mjs";
import {openIndex, refresh, recallFor, fitHits, workRefusal, DIR} from "./recall.mjs";

export function briefsOf(dir, ids) {
  const want = new Set(ids), out = new Map();
  let raw = ""; try { raw = fs.readFileSync(path.join(dir, "agents-finished.jsonl"), "utf8"); } catch { return out; }
  for (const l of raw.split("\n")) { if (!l || !want.size) continue; let a; try { a = JSON.parse(l); } catch { continue; } if (a && want.has(a.id) && typeof a.brief === "string") out.set(a.id, {brief: a.brief, label: String(a.label || ""), startedAt: +a.startedAt || 0}); }
  return out;
}
export function runEval(dir, spec) {
  const cases = Array.isArray(spec.cases) ? spec.cases : [], controls = Array.isArray(spec.controls) ? spec.controls : [];
  const briefs = briefsOf(dir, [...cases.map(c => c.agent), ...controls]);
  const db = openIndex(dir);
  try {
    refresh(db, dir);
    const tOf = db.prepare("SELECT t FROM docs WHERE key = ?");
    const rows = cases.map(c => {
      const b = briefs.get(c.agent), at = tOf.get("msg:" + c.msg);
      if (!b || !at) return {agent: c.agent, msg: c.msg, found: false, missing: !b ? "brief" : "msg"};
      const kept = fitHits(recallFor(db, dir, b.brief, {description: b.label, until: at.t, kinds: ["msg"], now: at.t, noRefresh: true}));
      const rank = kept.findIndex(h => h.key === "msg:" + c.msg);
      return {agent: c.agent, msg: c.msg, found: rank >= 0, lines: kept.length};
    });
    const ctrl = controls.map(id => { const b = briefs.get(id); if (!b) return {agent: id, missing: "brief"}; const kept = fitHits(recallFor(db, dir, b.brief, {description: b.label, until: b.startedAt, kinds: ["msg"], now: b.startedAt, noRefresh: true})); return {agent: id, lines: kept.length}; });
    const ok = rows.filter(r => !r.missing), hit = ok.filter(r => r.found).length, cOk = ctrl.filter(r => !r.missing);
    return {cases: rows, found: hit, of: ok.length, missing: rows.length - ok.length, controls: ctrl, controlBlocks: cOk.filter(r => r.lines > 0).length, controlOf: cOk.length, controlLines: cOk.reduce((n, r) => n + r.lines, 0)};
  } finally { db.close(); }
}
export function main(argv, env = process.env) {
  const val = f => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : null; };
  let target; try { target = resolveBridge({env, need: ["state"], state: val("--state")}); } catch (e) { console.error("recall-eval: " + e.message); return 2; }
  const dir = target.stateDir, refusal = workRefusal({url: target.url || "", stateDir: dir, env});
  if (refusal) { console.error("recall-eval: " + refusal); return 2; }
  let spec; try { spec = JSON.parse(fs.readFileSync(path.join(dir, DIR, "eval.json"), "utf8")); } catch { console.error(`recall-eval: no ${path.join(dir, DIR, "eval.json")}`); return 2; }
  const r = runEval(dir, spec);
  if (argv.includes("--json")) { console.log(JSON.stringify(r, null, 1)); return 0; }
  for (const c of r.cases) console.log(`${c.found ? "found " : c.missing ? "skip  " : "missed"} msg #${c.msg} (worker ${c.agent})${c.missing ? " no " + c.missing : ""}`);
  console.log(`corrections found: ${r.found}/${r.of}${r.missing ? ` (${r.missing} skipped)` : ""}`);
  if (r.controlOf) console.log(`controls with a block: ${r.controlBlocks}/${r.controlOf}, ${r.controlLines} lines in all`);
  return 0;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
