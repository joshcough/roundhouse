// tests/cli-big-output.test.mjs — to-do #671: a child's JSON is read whole, past the 64 KB a pipe holds. On macOS a
// Node process's stdout to a pipe is asynchronous, so `console.log(big); process.exit(0)` cut the Changes poll's
// `--change-list --json --all` at exactly 65536 bytes ("Unterminated string in JSON at position 65536"), and the
// Changes watcher failed every pass. The CLI and a row watcher's pass now exit only once their output is written.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {watcherResultParse} from "../bridge/watchers.mjs";

const RUN_BRIDGE = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;

// The child's whole stdout, read slowly (as a busy parent does): the child must not exit with output still queued.
function run(argv, env = {}) {
  return new Promise(res => {
    const c = spawn(process.execPath, argv, {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, ...env}});
    const out = [], err = [];
    c.stdout.on("data", d => { out.push(d); c.stdout.pause(); setTimeout(() => c.stdout.resume(), 5); });
    c.stderr.on("data", d => err.push(d));
    c.on("close", code => res({code, out: Buffer.concat(out).toString("utf8"), err: Buffer.concat(err).toString("utf8")}));
  });
}

// ~300 KB of stored changes, the way a bridge with many watched repos answers GET /v1/changes.
const CHANGES = Array.from({length: 1200}, (_, i) => ({id: `owner/repo#${i}`, url: `https://github.com/owner/repo/pull/${i}`, repo: "owner/repo", state: i % 3 ? "open" : "merged", role: "mine", title: "A change with a longish title, number " + i + " ".padEnd(120, "x")}));

test("#671: --change-list --json --all prints all of a 300 KB answer through a pipe", async t => {
  const server = http.createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({changes: CHANGES, filters: {ignoreRepos: [], maxAgeDays: 0}})); });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  t.after(() => server.close());
  const port = String(server.address().port);
  const r = await run([RUN_BRIDGE, "--port", port, "--change-list", "--json", "--all"]);
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.length > 300 * 1024, "over 300 KB: " + r.out.length);
  const j = JSON.parse(r.out);
  assert.equal(j.length, CHANGES.length);
  assert.equal(j.at(-1).id, CHANGES.at(-1).id);
});

test("#671: a row watcher's pass prints its whole result line after 200 KB of log", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "rh-big-out-"));
  const script = path.join(dir, "big-pass.mjs");
  const lib = new URL("../tools/watcher-pass.mjs", import.meta.url).href;
  // 20 rows of 2000-char details plus 200 KB of log lines before the result: the result line itself is ~45 KB
  writeFileSync(script, `import {watcherMain} from ${JSON.stringify(lib)};
watcherMain(import.meta, "big", async () => { console.log("log ".repeat(50000)); return {rows: Array.from({length: 20}, (_, i) => ({key: "k" + i, title: "row " + i, detail: "d".repeat(2000)}))}; });
`);
  const r = await run([script, "--once"], {WATCHER_CONFIG: "{}", NR_HOOK_STATE: dir});
  assert.equal(r.code, 0, r.err);
  const res = watcherResultParse(r.out);
  assert.ok(res, "the result line is whole");
  assert.equal(res.rows.length, 20);
});
