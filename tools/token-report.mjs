#!/usr/bin/env node
// tools/token-report.mjs — where this profile's tokens went over the last 7 days, split into the main session, workers,
// reviewers and watchers, call by call, with what Roundhouse adds (overhead: low, best and high) kept apart from the
// work you would do anyway (baseline). Story #194; the method is in bridge/tokens.mjs and docs/token-overhead.md.
//   node tools/token-report.mjs [--projects <dir>] [--json] [--days 7] [--now <ISO>]
//   node tools/token-report.mjs --projects <dir> --cache <file> --out <file> [--from env|hook]   (the bridge's scan)
// Without --projects: CLAUDE_CONFIG_DIR's projects folder; with neither, it reads nothing (never ~/.claude by guess).
// Prints counts under fixed labels only: no transcript text, no file names.
import fs from "node:fs";
import path from "node:path";
import {buildReport, projectsDirOf} from "../bridge/tokens.mjs";
import {wordedReport} from "../views/tokens.mjs";

const argv = process.argv.slice(2);
const flag = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const has = n => argv.includes(n);

const fmtTok = n => n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? Math.round(n / 1e3) + "k" : String(Math.round(n));
const usd = n => "$" + n.toFixed(2);
const pct = x => Math.round(x * 100) + "%";

export function reportText(served) {
  const r = wordedReport(served); // the parts', items' and method's words (views/tokens.mjs)
  if (!r.available) return "No transcripts known for this profile (set CLAUDE_CONFIG_DIR or pass --projects).";
  const L = [], R = r.overhead.range, S = r.sources;
  const day = x => `${usd(x.perDay.usd)} a day`;
  L.push(`Last ${r.days} days (${r.daysUsed} with use), ${r.calls} API calls, ${usd(r.total.perDay.usd)} a day in all. Per day = average over days with use.`);
  L.push(`Added by Roundhouse (overhead), best estimate: ${usd(R.best.perDay.usd)} a day, ${pct(R.best.costShare)} of cost (low ${usd(R.low.perDay.usd)} ${pct(R.low.costShare)}, high ${usd(R.high.perDay.usd)} ${pct(R.high.costShare)}).`);
  L.push(`Work you would do anyway (baseline, best estimate): ${usd(r.baseline.perDay.usd)} a day.`);
  L.push(`\nWhere the overhead comes from (a day):`);
  L.push(`  Coordinator session, all of it: ${day(S.coordinator)} (answering you ${day(S.coordinator.answering)}, relaying and wakes ${day(S.coordinator.relay)})`);
  L.push(`  Bridge-only calls in workers and reviewers: ${day(S.bridgeOnly)} (${S.bridgeOnly.calls} calls)`);
  if (S.polls) L.push(`  Warm-wait check-ins (waiting again on a running command or helper): ${day(S.polls)} (${S.polls.calls} calls)`);
  L.push(`  Cache rebuilds after a 5+ minute pause: ${day(S.rebuilds)} (${S.rebuilds.calls} calls; after going idle ${day(S.rebuilds.idle)}, after a slow command or wait ${day(S.rebuilds.wait)})`);
  L.push(`  Helpers a worker started: ${day(S.extraHelpers)}`);
  if (S.chatHelper.week.usd > 0) L.push(`  The bridge's own chat helper: ${day(S.chatHelper)}`);
  L.push(`  Low: the coordinator less answering, the bridge-only calls and the check-ins. Best: the whole coordinator, the bridge-only calls, the check-ins, idle rebuilds, half the helpers. High: every rebuild and helper too.`);
  for (const p of r.parts) {
    L.push(`\n${p.label}: ${fmtTok(p.perDay.tokens)}/day ${usd(p.perDay.usd)}/day, week ${fmtTok(p.week.tokens)} ${usd(p.week.usd)} (${pct(p.costShare)} of cost)${p.fable ? `; Fable ${usd(p.fable.week.usd)}` : ""}`);
    for (const i of p.items) L.push(`  ${i.weight.low ? "+" : i.weight.best ? "~" : i.weight.high ? "?" : " "} ${i.label}: ${fmtTok(i.week.tokens)} ${usd(i.week.usd)} (${pct(i.costShare)}), ${i.calls} calls${i.wakes != null ? `, ${i.wakes} wakes${i.perWake ? `, ${fmtTok(i.perWake.tokens)} ${"$" + i.perWake.usd.toFixed(3)} a wake` : ""}` : ""}`);
  }
  L.push("\n+ = overhead in every estimate, ~ = in best and high (helpers: half in best), ? = in high only. Measured: " + r.method.measured.join(" ") + "\nEstimated: " + r.method.estimated.join(" "));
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
  console.log(has("--json") ? JSON.stringify(wordedReport(report), null, 1) : reportText(report)); // --out (the bridge's scan) stays words-free
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(err => { console.error("token-report: " + err.message); process.exit(1); });
