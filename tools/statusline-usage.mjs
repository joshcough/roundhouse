#!/usr/bin/env node
// tools/statusline-usage.mjs — a Claude Code status line command that records how much of the plan is used (story #364,
// docs/plans/2026-12-21-plan-usage.md). Claude Code pipes its status JSON on stdin after each API response; this keeps
// only `rate_limits` (window percentages and reset times) in <bridge state>/plan-usage.json, the bridge shows it on
// the board and, when pacing is on, sizes the worker cap from it. Nothing is fetched and no token is read.
//
// Turn it on per profile, in that profile's settings.json:
//   "statusLine": {"type": "command", "command": "node <roundhouse>/tools/statusline-usage.mjs"}
// It prints one short line ("plan: week 41% · 5h 12%"). Already have a status line? Keep it and pipe the same JSON
// here from your script with --quiet (records, prints nothing).
//   --quiet        record only, print nothing
//   --state <dir>  the bridge state folder (default: this profile's bridge, tools/bridge-target.mjs)
// It never breaks the status line: on any error it prints nothing and exits 0.
import {resolveBridge} from "./bridge-target.mjs";
import {fromStatusLine, recordUsage, usageView} from "../bridge/plan-usage.mjs";
import {shortLine} from "../views/plan-usage.mjs";

const MAX_IN = 512 * 1024;
const argv = process.argv.slice(2);
const flag = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : null; };

async function main() {
  let raw = "";
  for await (const chunk of process.stdin.setEncoding("utf8")) { raw += chunk; if (raw.length > MAX_IN) return; }
  let j; try { j = JSON.parse(raw); } catch { return; }
  const now = Date.now(), next = fromStatusLine(j, now);
  let reading = next || {windows: {}};
  try {
    const stateDir = resolveBridge({state: flag("--state"), need: ["state"]}).stateDir;
    reading = recordUsage(stateDir, next, now);
  } catch { /* no bridge for this profile: still print what this response said */ }
  if (argv.includes("--quiet")) return;
  const line = shortLine(usageView(reading, now));
  if (line) process.stdout.write(line + "\n");
}

main().catch(() => {}).finally(() => process.exit(0));
