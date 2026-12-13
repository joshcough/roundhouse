#!/usr/bin/env node
// tools/agent-sweep.mjs — the one-time job cleanup (to-do #187) on an agents.json file, for a look before the bridge runs
// it itself at start (bridge/agents.mjs agentsJobsCleanup): ends the background-job rows whose agent has finished, or that
// ended once before and were listed again. Reads the archive beside the file (<name>-finished.jsonl).
//   node tools/agent-sweep.mjs <agents.json>            dry run: prints what it would end, writes nothing
//   node tools/agent-sweep.mjs <agents.json> --write    ends them in the file (never while a bridge uses it)
import path from "node:path";
import {agentsLoad, agentsSave, agentsArchiveRead, agentsJobsCleanup} from "../bridge/agents.mjs";

const args = process.argv.slice(2), write = args.includes("--write"), file = args.find(a => !a.startsWith("--"));
if (!file || args.some(a => a.startsWith("--") && a !== "--write")) {
  console.error("usage: node tools/agent-sweep.mjs <agents.json> [--write]");
  process.exit(2);
}
const abs = path.resolve(file), box = agentsLoad(abs);
if (!(box.last || box.agents.length || box.young.length)) { console.error("agent-sweep: no agents in " + abs); process.exit(1); }
const ended = agentsJobsCleanup(box, {archive: agentsArchiveRead(abs)});
const verb = write ? "ended" : "would end";
for (const e of ended) console.log(`${verb} ${e.id} "${e.label}" (${e.why}${e.parent ? ", parent " + e.parent : ""})`);
console.log(`${ended.length} job row${ended.length === 1 ? "" : "s"} ${verb}${write ? "" : " (dry run: nothing written)"}`);
if (write && ended.length) agentsSave(abs, box);
