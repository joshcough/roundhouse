#!/usr/bin/env node
// tools/known-red.mjs: a fault main already has turns one run red, not every run after it (to-do #3272: GitHub mails the
// owner for each red run, and one broken test on main made every merge and every pull request red too). Used by the `test` job of
// .github/workflows/test.yml, in two parts:
//   1. as a node --test reporter it writes each failed test as one JSON line {name, file}, then {"end": true};
//   2. node tools/known-red.mjs --status <the suite's exit code> --failed <that file> --out <json>
//      compares them with the tests that failed in main's last finished run (its artifacts red-tests-* / known-red-*) and
//      decides this run's exit code.
// Green although a test failed ONLY when every failed test failed in main's last finished run too. Everything else is
// red: a new failed test, a test file that crashed, a suite that ended early or could not start, no answer from GitHub.
// Nothing is skipped: every test runs, each known fault is named in a warning on the run, and main itself goes red again
// a day after the last red one (REMIND_MS), so a fault cannot stay unseen. A pull request that repairs it is simply green.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

export const REMIND_MS = 24 * 3600 * 1000;
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export default async function* reporter(source) {
  for await (const {type, data} of source) {
    if (type !== "test:fail" || data.nesting !== 0 || data.todo !== undefined || data.skip !== undefined) continue;
    yield JSON.stringify({name: data.name, file: data.file ? path.relative(ROOT, data.file) : ""}) + "\n";
  }
  yield JSON.stringify({end: true}) + "\n";
}

export const keyOf = t => t.file + " > " + t.name;
// a file that crashed shows as a test named like the file: its cause can be anything, so it is never a known one
const isFile = t => !t.file || /\.test\.mjs$/.test(t.name);

export function readFailed(text) {
  const rows = String(text).split("\n").filter(Boolean).map(l => JSON.parse(l));
  return {complete: rows.some(r => r.end), failed: rows.filter(r => !r.end)};
}

// main: is this a push to main? before: main's last failures, [{name, file, since}], or null when they could not be read.
// → {exit, known, fresh, out}; out: this run's failures for the next one; since: when main last went red for it.
export function decide({status, failed, complete, before, main, now}) {
  const was = new Map((before || []).map(t => [keyOf(t), t]));
  const known = failed.filter(t => !isFile(t) && was.has(keyOf(t))), fresh = failed.filter(t => !known.includes(t));
  const due = main && known.some(t => now - (Date.parse(was.get(keyOf(t)).since) || 0) >= REMIND_MS);
  const pass = status === 0 || (status === 1 && complete && failed.length > 0 && !fresh.length && !due);
  const since = t => pass && was.has(keyOf(t)) ? was.get(keyOf(t)).since : new Date(now).toISOString();
  return {exit: pass ? 0 : status, known, fresh, due, out: failed.map(t => ({...t, since: since(t)}))};
}

// The tests that failed in main's last finished run of this workflow; null when GitHub gives no answer.
export function mainFailures({gh, repo, runId, dir}) {
  const r = gh(["run", "list", "-R", repo, "--workflow", "test.yml", "--branch", "main", "--event", "push", "--limit", "20", "--json", "databaseId,conclusion"]);
  if (!r.ok) return null;
  const last = JSON.parse(r.out).find(x => String(x.databaseId) !== String(runId) && ["success", "failure"].includes(x.conclusion));
  if (!last) return null;
  if (!gh(["run", "download", String(last.databaseId), "-R", repo, "-p", "red-tests-*", "-p", "known-red-*", "-D", dir]).ok) return null;
  return fs.readdirSync(dir).flatMap(d => JSON.parse(fs.readFileSync(path.join(dir, d, "red-tests.json"), "utf8")));
}

function cli(argv, env) {
  const arg = k => argv[argv.indexOf(k) + 1], status = Number(arg("--status"));
  const {complete, failed} = fs.existsSync(arg("--failed")) ? readFailed(fs.readFileSync(arg("--failed"), "utf8")) : {complete: false, failed: []};
  let before = null;
  if (status !== 0 && failed.length) {
    const gh = a => { const r = spawnSync("gh", a, {encoding: "utf8", timeout: 60000}); if (r.status !== 0) console.log(`known-red: gh ${a[0]} ${a[1]}: ${String(r.stderr || r.error || "").trim().split("\n")[0]}`); return {ok: r.status === 0, out: r.stdout || ""}; };
    try { before = mainFailures({gh, repo: env.GITHUB_REPOSITORY, runId: env.GITHUB_RUN_ID, dir: fs.mkdtempSync(path.join(env.RUNNER_TEMP || os.tmpdir(), "main-red-"))}); }
    catch (e) { console.log("known-red: main's last failures could not be read: " + e.message); }
  }
  const d = decide({status, failed, complete, before, main: env.GITHUB_EVENT_NAME === "push" && env.GITHUB_REF === "refs/heads/main", now: Date.now()});
  fs.writeFileSync(arg("--out"), JSON.stringify(d.out));
  const esc = s => s.replace(/%/g, "%25").replace(/\r?\n/g, "%0A");
  for (const t of d.known) console.log(`::warning title=Known fault on main::${esc(keyOf(t))}`);
  for (const t of d.fresh) console.log(`::error title=Failed test::${esc(keyOf(t))}`);
  if (d.due) console.log("known-red: main has had this fault for a day or more: red once a day until it is repaired");
  if (status !== 0 && d.exit === 0) {
    console.log(`known-red: ${d.known.length} failed, all of them in main's last run too: this run adds no fault`);
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, "known=true\n");
  }
  return d.exit;
}
// loaded as a reporter, argv[1] is node --test's first pattern ("tests/*.test.mjs"), not a file
if (process.argv.includes("--status") && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(cli(process.argv.slice(2), process.env));
