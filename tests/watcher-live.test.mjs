// tests/watcher-live.test.mjs — story #197: a watcher's run as it happens. While a pass runs, its sheet (GET
// /v1/watchers/<id>) carries how long it has run and its output so far, secrets removed; after it, the pass keeps its
// output (the newest few do) and its result; a pass past its time limit is stopped and says so.
import test from "node:test";
import assert from "node:assert/strict";
import {EventEmitter} from "node:events";
import {spawn} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {writeFileSync, mkdirSync, readFileSync} from "node:fs";
import path from "node:path";
import {redactSecrets, secretValues, tailLines, REDACTED} from "../bridge/redact.mjs";
import {watcherScheduler, watcherHistoryAdd, watcherHistoryLoad, watcherPass, watcherOutputView, timeLimitText, watcherResultLine, watcherSummaryLine,
  WATCHER_OUTPUT_PASSES, WATCHER_OUTPUT_MAX, WATCHER_LIVE_MAX} from "../bridge/watchers.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const T = Date.parse("2026-12-17T12:00:00Z");
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;

// ---------------------------------------------------------------- the redaction pass
test("redact: tokens, keys, Authorization and Cookie headers, URL credentials, key=value secrets, private keys, exact values", () => {
  const gh = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
  const cases = [
    ["token " + gh + " used", gh],
    ["pat github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz", "github_pat_11ABCDEFG"],
    ["glab glpat-abcdefghij0123456789 ok", "glpat-abcdefghij"],
    ["slack xoxb-123456789012-abcdefABCDEF", "xoxb-123456789012"],
    ["aws AKIAIOSFODNN7EXAMPLE here", "AKIAIOSFODNN7EXAMPLE"],
    ["key sk-ant-api03-abcdefghijklmnopqrstuv", "sk-ant-api03"],
    ["openai sk-proj-abcdefghijklmnopqrstuvwxyz012345", "sk-proj-abcdefghijkl"],
    ["google AIzaSyA1234567890abcdefghijklmnopqrstuv", "AIzaSyA1234567890"],
    ["jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U", "dozjgNryP4J3"],
    ["curl -H 'Authorization: Bearer abcdef0123456789xyz' https://api", "abcdef0123456789xyz"],
    ["Authorization: token deadbeefcafe1234", "deadbeefcafe1234"],
    ["authorization=Basic dXNlcjpwYXNzd29yZA==", "dXNlcjpwYXNzd29yZA"],
    ["Proxy-Authorization: Negotiate YIIabc123456", "YIIabc123456"],
    ["Cookie: session=abc123; other=zzz999", "abc123"],
    ["Set-Cookie: sid=s3cr3tvalue; Path=/", "s3cr3tvalue"],
    ["git fetch https://oauth2:hunter2hunter2@gitlab.example.com/g/p.git", "hunter2hunter2"],
    ["clone https://x-access-token:abc123xyz789@github.com/o/r", "abc123xyz789"],
    ["remote https://justatoken12345@github.com/o/r", "justatoken12345"],
    ["GITHUB_TOKEN=abcdef123456 npm test", "abcdef123456"],
    ["PRIVATE-TOKEN: zzzyyyxxx111", "zzzyyyxxx111"],
    ['{"api_key": "k-0987654321", "name": "x"}', "k-0987654321"],
    ["password: correct-horse-battery", "correct-horse"],
    ["GET /x?access_token=qwertyuiop123&page=2", "qwertyuiop123"],
    ["client_secret=Zq9Zq9Zq9Zq9", "Zq9Zq9Zq9Zq9"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAA\n-----END OPENSSH PRIVATE KEY-----", "b3BlbnNzaC1rZXktdjEAAAA"],
  ];
  for (const [text, secret] of cases) {
    const out = redactSecrets(text);
    assert.ok(!out.includes(secret), `${JSON.stringify(text)} → ${JSON.stringify(out)} still holds ${secret}`);
    assert.ok(out.includes("redacted"), out);
  }
  // the words around a secret stay; plain output is left as it is
  assert.equal(redactSecrets("curl -H 'Authorization: Bearer abcdef0123456789xyz' https://api"), "curl -H 'Authorization: " + REDACTED + "' https://api");
  assert.equal(redactSecrets("git fetch https://oauth2:pw123456@gitlab.example.com/g/p.git"), "git fetch https://" + REDACTED + "@gitlab.example.com/g/p.git");
  const plain = "4 repos watched, 2 read (37 runs)\nCI failed: me/app CI on main https://github.com/me/app/actions/runs/1\nauthor: someone, 12 tokens left";
  assert.equal(redactSecrets(plain), plain);
  assert.equal(redactSecrets("ok: every workflow green"), "ok: every workflow green");
  // exact values (the environment's secrets), longest first; short ones never blank common words
  assert.equal(redactSecrets("x my-own-bridge-key y", ["my-own-bridge-key", "abc"]), "x " + REDACTED + " y");
  assert.deepEqual(secretValues({BRIDGE_TOKEN: "abcdefgh", GITLAB_PAT: "zzzzzzzz", PATH: "/usr/bin:/bin", HOME: "/Users/x", SHORT_TOKEN: "abc", MY_PASSWORD: "p4ssw0rd!"}).sort(), ["abcdefgh", "p4ssw0rd!", "zzzzzzzz"]);
  assert.equal(redactSecrets(null), ""); assert.equal(redactSecrets(""), "");
});

test("redact: a cut tail starts at a line, so half a secret is never left to slip past", () => {
  const t = tailLines("aaaa ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ\nline two\nline three", 25);
  assert.deepEqual(t, {text: "line two\nline three", cut: true});
  assert.deepEqual(tailLines("short", 25), {text: "short", cut: false});
  // the output view: machine lines out, cut, redacted
  const v = watcherOutputView("reading o/r\n" + watcherSummaryLine({checked: "1 repo"}) + "\nGH_TOKEN=abcdef0123 set\n" + watcherResultLine({rows: []}) + "\ndone", 1000);
  assert.deepEqual(v, {text: "reading o/r\nGH_TOKEN=" + REDACTED + " set\ndone", cut: false});
});

// ---------------------------------------------------------------- the scheduler: live, kept, time limit
function world(t, cfg = {ci: {on: true, owners: ["me"]}, minutes: {on: false}, disk: {on: false}, worktrees: {on: false}, processes: {on: false}, work: {on: false}, merge: {on: false}, decisions: {on: false}, plan: {on: false}}) {
  const dir = tempDir(t, "nr-live-");
  writeFileSync(path.join(dir, "watchers.json"), JSON.stringify(cfg));
  let clock = T; const kids = [], kills = [], timers = [];
  const spawn = (cmd, args, opts) => {
    const c = new EventEmitter(); c.stdout = new EventEmitter(); c.stderr = new EventEmitter();
    c.pid = 2000 + kids.length; c.opts = opts;
    c.say = d => c.stdout.emit("data", Buffer.from(d)); c.warn = d => c.stderr.emit("data", Buffer.from(d));
    c.finish = code => { c.emit("exit", code, null); c.emit("close", code, null); };
    kids.push(c); return c;
  };
  const history = path.join(dir, "watchers-history.json");
  const s = watcherScheduler({stateFile: path.join(dir, "watchers-state.json"), historyFile: history, configDir: dir, toolsDir: "/tools", node: "/node",
    env: {BRIDGE_URL: "http://127.0.0.1:1", BRIDGE_TOKEN: "the-bridge-key-123", HOME: "/home/x"}, spawn, kill: (pid, sig) => kills.push([pid, sig]), now: () => clock,
    setTimer: (fn, ms) => { const x = {fn, ms}; timers.push(x); return x; }, clearTimer: x => { if (x) x.cleared = true; }});
  return {dir, s, kids, kills, timers, history: () => watcherHistoryLoad(history), at: ms => { clock = ms; }};
}

test("scheduler: a running pass's output is served live (time so far, its limit), secrets removed; null when it is not running", t => {
  const w = world(t);
  assert.equal(w.s.live("ci"), null);
  w.s.runNow("ci");
  const c = w.kids[0];
  c.say("reading me/app\n"); c.warn("gh: using token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123 the-bridge-key-123\n");
  w.at(T + 4200);
  let l = w.s.live("ci");
  assert.deepEqual({...l, output: undefined}, {id: "ci", startedAt: T, elapsedMs: 4200, limitSec: 600, output: undefined, cut: false});
  assert.equal(l.output, "reading me/app\ngh: using token " + REDACTED + " " + REDACTED + "\n", "a known token shape and the bridge's own key");
  assert.equal(w.s.live("issues"), null, "another watcher is not running");
  c.say("WATCHER-SUMMARY " + JSON.stringify({checked: "1 repo"}) + "\nmore\n");
  l = w.s.live("ci");
  assert.ok(!l.output.includes("WATCHER-SUMMARY"), "machine lines are not shown"); assert.match(l.output, /more\n$/);
  // a long run: the newest WATCHER_LIVE_MAX characters, cut at a line
  c.say(("x".repeat(99) + "\n").repeat(Math.ceil(WATCHER_LIVE_MAX / 100) + 50));
  l = w.s.live("ci");
  assert.equal(l.cut, true); assert.ok(l.output.length <= WATCHER_LIVE_MAX); assert.ok(l.output.startsWith("x".repeat(99) + "\n"));
  w.at(T + 9000); c.finish(0);
  assert.equal(w.s.live("ci"), null);
  const p = w.history().ci[0];
  assert.equal(p.ok, true); assert.equal(p.startedAt, T); assert.equal(p.at, T + 9000);
  assert.ok(p.output.length <= WATCHER_OUTPUT_MAX && p.cut === true && /x{99}\n$/.test(p.output), "the kept output: its tail, cut at a line");
});

test("scheduler: a pass's output and result are kept; only the newest few keep their output; a stored secret is removed on read too", t => {
  const w = world(t);
  for (let i = 0; i < WATCHER_OUTPUT_PASSES + 2; i++) {
    w.s.runNow("ci"); const c = w.kids.at(-1);
    c.say("pass " + i + " Authorization: Bearer abcdefgh12345678\n");
    const last = i === WATCHER_OUTPUT_PASSES + 1;
    if (last) c.warn("boom\n");
    w.at(T + (i + 1) * 1000); c.finish(last ? 1 : 0);
  }
  const h = w.history().ci;
  assert.equal(h.length, WATCHER_OUTPUT_PASSES + 2);
  assert.equal(h[0].output, "pass " + (WATCHER_OUTPUT_PASSES + 1) + " Authorization: " + REDACTED + "\nboom\n");
  assert.equal(h.filter(p => p.output).length, WATCHER_OUTPUT_PASSES, "older passes drop their output");
  const failed = h.find(p => !p.ok);
  assert.equal(failed.error, "boom"); assert.match(failed.output, /^pass \d+ .*\nboom\n$/, "stdout and stderr in the order they came");
  // a file holding a secret (an older bridge, a hand edit) is redacted when read
  const f = path.join(w.dir, "h2.json");
  writeFileSync(f, JSON.stringify({ci: [{at: T, output: "token=abcdef9876543 ok"}]}));
  assert.equal(watcherHistoryLoad(f).ci[0].output, "token=" + REDACTED + " ok");
  assert.equal(watcherPass({at: T, output: "x".repeat(WATCHER_OUTPUT_MAX + 10) + "\nend"}).output, "end");
  watcherHistoryAdd(f, "ci", {at: T + 1, output: "new"});
  assert.equal(watcherHistoryLoad(f).ci[0].output, "new");
});

test("scheduler: a pass past its time limit is stopped by group and says so: the watcher's error, and the kept pass with its output", t => {
  const w = world(t);
  w.s.runNow("ci");
  const c = w.kids[0];
  c.say("waiting on GitHub...\n");
  assert.equal(w.timers[0].ms, 600000);
  w.at(T + 600000); w.timers[0].fn();
  assert.deepEqual(w.kills, [[-c.pid, "SIGTERM"]]);
  w.timers[1].fn(); assert.deepEqual(w.kills.at(-1), [-c.pid, "SIGKILL"]);
  c.finish(null);
  const e = JSON.parse(readFileSync(path.join(w.dir, "watchers-state.json"), "utf8")).watchers.ci;
  assert.equal(e.error, "ran past its 10 min time limit and was stopped");
  const p = w.history().ci[0];
  assert.deepEqual([p.ok, p.timedOut, p.limitSec, p.error, p.output], [false, true, 600, "ran past its 10 min time limit and was stopped", "waiting on GitHub...\n"]);
  assert.equal(timeLimitText(120), "ran past its 2 min time limit and was stopped"); assert.equal(timeLimitText(45), "ran past its 45 s time limit and was stopped");
});

// ---------------------------------------------------------------- the bridge: GET /v1/watchers/<id> while a pass runs
function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}

// A CI watcher that prints its environment's secret and a token, then waits for a "go" file before it ends.
const SLOW_CI = `import fs from "node:fs";
console.log("starting with " + process.env.WATCH_TEST_TOKEN);
console.error("curl -H 'Authorization: Bearer abcdefghijklmnop0123' https://api.github.com");
const go = process.env.NR_HOOK_STATE + "/go";
const t = setInterval(() => { if (fs.existsSync(go)) { clearInterval(t); console.log("all green"); console.log("WATCHER-SUMMARY " + JSON.stringify({found: "every workflow green"})); process.exit(0); } }, 50);
`;

test("bridge: the sheet serves the running pass live (elapsed, limit, output with secrets removed), then the kept pass with its output", async t => {
  const tools = tempDir(t, "nr-livetools-");
  writeFileSync(path.join(tools, "ci-watch.mjs"), SLOW_CI);
  const dir = tempDir(t, "nr-livebridge-"), port = testPort(), st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  writeFileSync(path.join(st, "watchers.json"), JSON.stringify({disk: {on: false}, worktrees: {on: false}, processes: {on: false}, work: {on: false}, merge: {on: false}, decisions: {on: false}, plan: {on: false}, ci: {on: true, owners: ["me"]}}));
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools, BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh"), WATCH_TEST_TOKEN: "s3cret-value-from-env"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const until = async (f, ms = 15000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const card = async () => raw(port, "GET", "/v1/watchers/ci", board);

  let c = await card();
  assert.equal(c.json.limitSec, 600); assert.equal(c.json.live, undefined);
  assert.equal((await raw(port, "POST", "/v1/watchers/ci/run", board, {})).status, 200);
  c = await until(async () => { const r = await card(); return r.json.live && /Authorization/.test(r.json.live.output) && /starting/.test(r.json.live.output) && r; });
  assert.equal(c.json.watcher.state, "running");
  const l = c.json.live;
  assert.equal(l.limitSec, 600); assert.ok(l.elapsedMs >= 0 && l.elapsedMs < 15000); assert.ok(l.startedAt > 0);
  assert.ok(!l.output.includes("s3cret-value-from-env"), l.output); assert.ok(!l.output.includes("abcdefghijklmnop0123"), l.output);
  assert.match(l.output, /starting with \[redacted\]/);
  // the app's board reads it too (read only)
  const app = await raw(port, "GET", "/v1/watchers/ci", {"x-nr-board": "app", "x-nr-app": "chat"});
  assert.ok(app.json.live && !app.json.live.output.includes("s3cret"));
  writeFileSync(path.join(st, "go"), "");
  c = await until(async () => { const r = await card(); return !r.json.live && r.json.passes.length && r; });
  const p = c.json.passes[0];
  assert.equal(p.ok, true); assert.equal(p.found, "every workflow green");
  assert.match(p.output, /starting with \[redacted\]/); assert.match(p.output, /all green/); assert.ok(!p.output.includes("WATCHER-SUMMARY"));
  assert.ok(!p.output.includes("s3cret-value-from-env"));
});
