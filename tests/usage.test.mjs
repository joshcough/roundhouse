// tests/usage.test.mjs — GET /v1/usage (bridge/usage.mjs, #2006 item 11): the improve miner's history as token counts per
// model for the apps' Settings line. Counts only; a missing file is {available: false} (the line is hidden); read-only.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, readFileSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {usageFromHistory, usageRead, usageDay, USAGE_MAX_BYTES} from "../bridge/usage.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const u = (input, output, cw5, cw1, cr) => ({input, output, cache_write_5m: cw5, cache_write_1h: cw1, cache_read: cr, replies: 3});
const line = (date, coord, helper = {}) => JSON.stringify({date, coord, helper, weighted: 1, helpers_started: 0, asks_done: 1, typed_prompts: 0});

const HISTORY = [
  line("2026-11-30", {"claude-opus-5-5": u(1, 1, 1, 1, 1)}),                                  // 9 days before: outside the week
  line("2026-12-03", {"claude-opus-5-5": u(10, 20, 30, 40, 900)}, {"claude-fable-5-2": u(1, 2, 3, 0, 4)}),
  line("2026-12-07", {"claude-opus-5-5": u(100, 200, 0, 300, 400)}, {"claude-opus-5-5": u(1, 1, 1, 1, 1), "claude-sonnet-5-5": u(0, 5, 0, 0, 5)}),
  "not json",
  line("2026-12-20", {"claude-opus-5-5": u(1, 1, 1, 1, 1)}),                                  // after "today": ignored
].join("\n") + "\n";

test("counts per model: the newest day and the 7 days ending today, biggest first, every token kind summed", () => {
  const r = usageFromHistory(HISTORY, "2026-12-09");
  assert.equal(r.available, true);
  assert.deepEqual(r.day, {date: "2026-12-07", models: [{model: "claude-opus-5-5", tokens: 1005}, {model: "claude-sonnet-5-5", tokens: 10}]});
  assert.deepEqual(r.week, {since: "2026-12-03", until: "2026-12-09",
    models: [{model: "claude-opus-5-5", tokens: 2005}, {model: "claude-fable-5-2", tokens: 10}, {model: "claude-sonnet-5-5", tokens: 10}]});
  assert.equal(r.today, "2026-12-09");
  assert.doesNotMatch(JSON.stringify(r), /percent|plan|%/i, "no share of any plan");
});

test("nothing usable: not available", () => {
  assert.deepEqual(usageFromHistory("", "2026-12-09"), {available: false});
  assert.deepEqual(usageFromHistory("junk\n{\"date\":\"x\"}\n", "2026-12-09"), {available: false});
  assert.deepEqual(usageRead(path.join(tmpdir(), "no-such-history-" + process.pid + ".jsonl")), {available: false});
});

test("odd values are dropped, never served: model names by charset, negative and non-numbers as 0", () => {
  const r = usageFromHistory(line("2026-12-08", {"<script>": u(5, 5, 5, 5, 5), "claude-haiku-5-5": {input: -4, output: "9", cache_read: 7}}), "2026-12-09");
  assert.deepEqual(r.day.models, [{model: "claude-haiku-5-5", tokens: 7}]);
});

test("code review of #2006: whatever the file holds, every served value is a model name and a whole number", () => {
  const odd = [
    line("2026-12-07", {constructor: u(1, 2, 3, 4, 5), toString: u(1, 0, 0, 0, 0), "claude-opus-5-5": u(1, 1, 1, 1, 1)}, {constructor: u(5, 0, 0, 0, 0), valueOf: [1, 2]}),
    line("2026-12-08", {constructor: u(2, 0, 0, 0, 0), "claude-opus-5-5": {input: 1e400, output: 3, cache_read: 1e300}, hasOwnProperty: {input: NaN, output: 2.9}}, null),
    JSON.stringify({date: "2026-12-08x", coord: {m: u(9, 9, 9, 9, 9)}}), JSON.stringify(["2026-12-08"]), "null", "{\"date\":\"2026-12-09\",\"coord\":\"text from a transcript\"}",
  ].join("\n");
  const r = usageFromHistory(odd, "2026-12-09");
  assert.equal(r.available, true);
  for (const m of [...r.day.models, ...r.week.models]) {
    assert.match(m.model, /^[a-z0-9][a-z0-9.\-_]{0,63}$/i);
    assert.ok(Number.isSafeInteger(m.tokens) && m.tokens > 0, JSON.stringify(m));
    assert.deepEqual(Object.keys(m), ["model", "tokens"]);
  }
  assert.deepEqual(r.week.models, [{model: "constructor", tokens: 22}, {model: "claude-opus-5-5", tokens: 8}, {model: "hasOwnProperty", tokens: 2}, {model: "toString", tokens: 1}]);
  assert.deepEqual(r.day, {date: "2026-12-09", models: []}, "a day whose row holds text serves no models");
  assert.doesNotMatch(JSON.stringify(r), /transcript|function|native/);
});

test("a file over the cap, a directory, or bytes that are not text: not available, never thrown", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-bridge-usage-big-"));
  try {
    const big = path.join(dir, "big.jsonl"), bin = path.join(dir, "bin.jsonl");
    writeFileSync(big, (line("2026-12-08", {"claude-opus-5-5": u(1, 1, 1, 1, 1)}) + "\n").repeat(Math.ceil((USAGE_MAX_BYTES + 1) / 200)));
    assert.ok(statSync(big).size > USAGE_MAX_BYTES);
    assert.deepEqual(usageRead(big), {available: false});
    assert.deepEqual(usageRead(dir), {available: false});
    writeFileSync(bin, Buffer.from([0xff, 0xfe, 0x00, 0x0a, 0x7b, 0x00, 0xc3, 0x28, 0x0a]));
    assert.deepEqual(usageRead(bin), {available: false});
  } finally { rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("usageDay is the local calendar day", () => {
  assert.equal(usageDay(new Date(2026, 0, 5, 23, 59)), "2026-01-05");
});

test("route: GET /v1/usage serves the file's counts, reads it without changing it, refuses POST; a missing file is not available", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-bridge-usage-")), file = path.join(dir, "history.jsonl");
  const ROUTE_HISTORY = HISTORY + line(usageDay(new Date()), {"claude-opus-5-5": u(1, 2, 3, 4, 5)}) + "\n"; // the route counts the real week: a row dated today (the fixed dates aged out on 2026-12-14)
  writeFileSync(file, ROUTE_HISTORY);
  const before = statSync(file).mtimeMs;
  const port = testPort(), portB = testPort(), portC = testPort();
  const boot = (usageFile, p, more = []) => {
    const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(p), "--jobs-dir", path.join(dir, "jobs-" + p), "--no-claude", ...more],
      {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_USAGE_FILE: usageFile}, stdio: ["ignore", "pipe", "pipe"]});
    let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
    return {child, ready: async () => { await bridgeUp(child, () => out); }};
  };
  const a = boot(file, port, ["--web", "open"]), b = boot(path.join(dir, "missing.jsonl"), portB), c = boot(file, portC, ["--web", "none", "--token", "s3cret"]);
  t.after(() => { a.child.kill("SIGKILL"); b.child.kill("SIGKILL"); c.child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  await a.ready(); await b.ready(); await c.ready();
  const r = await fetch(`http://127.0.0.1:${port}/v1/usage`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.available, true);
  assert.ok(j.week.models.length >= 1 && j.week.models.every(m => typeof m.model === "string" && Number.isInteger(m.tokens)));
  assert.deepEqual(Object.keys(j).sort(), ["available", "day", "today", "week"]);
  assert.equal((await fetch(`http://127.0.0.1:${port}/v1/usage`, {method: "POST", headers: {"content-type": "application/json"}, body: "{}"})).status, 405);
  assert.equal(readFileSync(file, "utf8"), ROUTE_HISTORY, "the file is untouched");
  assert.equal(statSync(file).mtimeMs, before);
  // Who may read it (code review of #2006): exactly the other read routes' rules. --web open answers pages like GET /v1/inbox
  // does; --web none refuses a page; a token is asked for; the file is named only by the environment, never by the request.
  const inbox = await fetch(`http://127.0.0.1:${port}/v1/inbox`);
  assert.equal(r.headers.get("access-control-allow-origin"), inbox.headers.get("access-control-allow-origin"));
  const other = path.join(dir, "other.jsonl"); writeFileSync(other, JSON.stringify({date: "2026-01-01", coord: {"model-from-the-request": {input: 7}}}) + "\n");
  const asked = await (await fetch(`http://127.0.0.1:${port}/v1/usage?file=${encodeURIComponent(other)}&BRIDGE_USAGE_FILE=${encodeURIComponent(other)}`, {headers: {"x-usage-file": other, "x-bridge-usage-file": other}})).json();
  assert.deepEqual(asked, j, "a request cannot name another file");
  const locked = `http://127.0.0.1:${portC}/v1/usage`, auth = {authorization: "Bearer s3cret"};
  assert.equal((await fetch(locked)).status, 401, "the token, when the bridge has one");
  const app = await fetch(locked, {headers: auth});
  assert.equal(app.status, 200); assert.equal(app.headers.get("access-control-allow-origin"), null, "--web none: no page may read the answer");
  assert.equal((await app.json()).available, true);
  assert.equal((await fetch(locked, {headers: {...auth, origin: "http://evil.example"}})).status, 403, "--web none refuses a web page");
  assert.equal((await fetch(locked, {headers: {...auth, "sec-fetch-site": "cross-site"}})).status, 403);
  const m = await fetch(`http://127.0.0.1:${portB}/v1/usage`);
  assert.equal(m.status, 200);
  assert.deepEqual(await m.json(), {available: false});
});
