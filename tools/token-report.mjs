#!/usr/bin/env node
// tools/token-report.mjs — where this profile's tokens went over the last 7 days, split into the main session, workers,
// reviewers, watchers, hooks and briefs, and skills, with what Roundhouse adds (overhead) kept apart from the work you
// would do anyway (baseline). Story #194; the method is in bridge/tokens.mjs and docs/token-overhead.md.
//   node tools/token-report.mjs [--projects <dir>] [--json] [--days 7] [--now <ISO>]
//   node tools/token-report.mjs --projects <dir> --cache <file> --out <file> [--from env|hook]   (the bridge's scan)
// Without --projects: CLAUDE_CONFIG_DIR's projects folder; with neither, it reads nothing (never ~/.claude by guess).
// Prints counts under fixed labels only: no transcript text, no file names.
import fs from "node:fs";
import path from "node:path";
import {buildReport, projectsDirOf} from "../bridge/tokens.mjs";

const argv = process.argv.slice(2);
const flag = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const has = n => argv.includes(n);

const fmtTok = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n));
const usd = n => "$" + n.toFixed(2);
const pct = x => Math.round(x * 100) + "%";

export function reportText(r) {
  if (!r.available) return "No transcripts known for this profile (set CLAUDE_CONFIG_DIR or pass --projects).";
  const L = [];
  L.push(`Last ${r.days} days (${r.daysUsed} with use), ${r.calls} API calls. Per day = average over days with use.`);
  L.push(`Added by Roundhouse (overhead): ${fmtTok(r.overhead.perDay.tokens)} tokens, ${usd(r.overhead.perDay.usd)} a day; ${fmtTok(r.overhead.week.tokens)}, ${usd(r.overhead.week.usd)} a week (${pct(r.overhead.costShare)} of cost).`);
  L.push(`Work you would do anyway (baseline): ${fmtTok(r.baseline.perDay.tokens)} tokens, ${usd(r.baseline.perDay.usd)} a day; ${fmtTok(r.baseline.week.tokens)}, ${usd(r.baseline.week.usd)} a week.`);
  for (const p of r.parts) {
    L.push(`\n${p.label}: ${fmtTok(p.perDay.tokens)}/day ${usd(p.perDay.usd)}/day, week ${fmtTok(p.week.tokens)} ${usd(p.week.usd)} (${pct(p.costShare)} of cost)${p.fable ? `; Fable ${usd(p.fable.week.usd)}` : ""}`);
    for (const i of p.items) L.push(`  ${i.overhead ? "+" : " "} ${i.label}: ${fmtTok(i.week.tokens)} ${usd(i.week.usd)} (${pct(i.costShare)})${i.wakes != null ? `, ${i.wakes} wakes${i.perWake ? `, ${fmtTok(i.perWake.tokens)} ${"$" + i.perWake.usd.toFixed(3)} a wake` : ""}` : ""}`);
  }
  L.push("\n+ = overhead. Measured: " + r.method.measured.join(" ") + "\nEstimated: " + r.method.estimated.join(" "));
  return L.join("\n");
}

async function main() {
  const given = flag("--projects");
  const prof = given ? {dir: path.resolve(given), from: flag("--from") || "flag"} : projectsDirOf();
  const now = flag("--now") ? Date.parse(flag("--now")) : Date.now();
  const cacheFile = flag("--cache");
  let cache = {}; if (cacheFile) try { cache = JSON.parse(fs.readFileSync(cacheFile, "utf8")) || {}; } catch { cache = {}; }
  // --helper-sessions <the bridge's sessions.json>: the session ids its own chat helper ran under (only the ids are read)
  const helperSessions = new Set();
  if (flag("--helper-sessions")) try { for (const v of Object.values(JSON.parse(fs.readFileSync(flag("--helper-sessions"), "utf8")) || {})) if (v && typeof v.id === "string") helperSessions.add(v.id); } catch {}
  const {report, cache: next} = await buildReport({dir: prof.dir, from: prof.from, cache, now, days: +(flag("--days") || 7), helperSessions});
  report.at = Date.now();
  const write = (f, j) => { const tmp = f + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(j), {mode: 0o600}); fs.renameSync(tmp, f); };
  if (cacheFile) write(cacheFile, next);
  if (flag("--out")) return write(flag("--out"), report);
  console.log(has("--json") ? JSON.stringify(report, null, 1) : reportText(report));
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(err => { console.error("token-report: " + err.message); process.exit(1); });
