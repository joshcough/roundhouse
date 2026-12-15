// tests/token-scope.test.mjs — to-do #587: a bridge opened to the home Wi-Fi (--host 0.0.0.0) with BRIDGE_TOKEN_SCOPE=remote
// asks its token only of other machines. A process on this Mac (the hook, the CLI, the watcher, the Mac board) needs no
// copy; a caller from another machine without the right bearer gets 401; a web page on this Mac is still refused.
// /health tells another machine only {ok}. The peer is set with BRIDGE_TESTS_PEER_HEADER, as the decision tests do.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {startBridgeProc, RUN_BRIDGE_PROFILE} from "./helpers/bridge-proc.mjs";
import {profileFree} from "./helpers/profile-free.mjs";

const TOK = "tok-lan-587", LAN = "192.168.1.50";

function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t, scope, web = "none") {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-tokscope-"));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 10}));
  const env = profileFree({NR_TEST_PROFILE: "{}", BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", BRIDGE_HOSTS: "", BRIDGE_TOKEN: TOK, ...(scope != null ? {BRIDGE_TOKEN_SCOPE: scope} : {})});
  const b = await startBridgeProc(t, {script: RUN_BRIDGE_PROFILE, args: ["--no-claude", "--web", web, "--jobs-dir", path.join(dir, "jobs")], env});
  b.req = (p, headers) => raw(b.port, "GET", p, headers);
  // the web board in a browser on this Mac: the page's key, and the headers a browser adds to the page's own fetches
  b.keyed = async (method, p, body, extra) => {
    b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("/board/")).text) || [])[1];
    return raw(b.port, method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", ...(method === "POST" ? {origin: "http://127.0.0.1:" + b.port, "content-type": "application/json"} : {}), ...(extra || {})}, body);
  };
  b.cli = (...a) => new Promise(r => { const c = spawn(process.execPath, [RUN_BRIDGE_PROFILE, ...a, "--port", String(b.port)], {env: profileFree({NR_TEST_PROFILE: "{}", HOME: dir, NR_HOOK_STATE: path.join(dir, "jobs", "state")}), stdio: ["ignore", "pipe", "pipe"]}); let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; }); c.on("close", code => r({code, out: o})); });
  return b;
}
const fromLan = extra => ({"x-test-peer": LAN, ...(extra || {})});

test("BRIDGE_TOKEN_SCOPE=remote: this Mac needs no token (curl and the CLI); another machine without it or with a wrong one is 401, with it 200", async t => {
  const b = await bridge(t, "remote");
  assert.match(b.out(), /token required from other machines/);
  assert.equal((await b.req("/v1/jobs")).status, 200, "loopback, no token");
  const cli = await b.cli("--say", "from the Mac, no token");
  assert.equal(cli.code, 0, cli.out);
  assert.equal((await b.req("/v1/jobs", fromLan())).status, 401, "the LAN without a token");
  assert.equal((await b.req("/v1/jobs", fromLan({authorization: "Bearer nope"}))).status, 401, "the LAN with a wrong token");
  assert.equal((await b.req("/v1/jobs", fromLan({authorization: "Bearer " + TOK}))).status, 200, "the LAN with the token");
  assert.equal((await b.req("/v1/jobs", {"x-forwarded-for": LAN})).status, 401, "a proxy on this Mac carrying another machine's call is not this Mac");
  assert.equal((await b.req("/v1/doctor")).json.tokenScope, "remote");
});

test("BRIDGE_TOKEN_SCOPE=remote never lets a web page on this Mac in without the token (--web open)", async t => {
  const b = await bridge(t, "remote", "open");
  assert.equal((await b.req("/v1/jobs", {origin: "http://evil.test"})).status, 401);
  assert.equal((await b.req("/v1/jobs", {"sec-fetch-site": "cross-site"})).status, 401);
  assert.equal((await b.req("/v1/jobs")).status, 200);
});

test("without BRIDGE_TOKEN_SCOPE, or with a value it does not know, every caller still needs the token", async t => {
  for (const scope of [null, "remot"]) {
    const b = await bridge(t, scope);
    assert.match(b.out(), /\(token required\)/);
    assert.equal((await b.req("/v1/jobs")).status, 401, String(scope));
    assert.equal((await b.req("/v1/jobs", {authorization: "Bearer " + TOK})).status, 200, String(scope));
    assert.equal((await b.req("/v1/doctor", {authorization: "Bearer " + TOK})).json.tokenScope, undefined);
  }
});

test("/health: this Mac gets commit, branch and watcher; another machine only {ok: true}", async t => {
  const b = await bridge(t, "remote");
  const local = (await b.req("/health")).json;
  assert.equal(local.ok, true); assert.ok("commit" in local && "branch" in local && "watcher" in local);
  assert.deepEqual((await b.req("/health", fromLan())).json, {ok: true});
  assert.deepEqual((await b.req("/health", fromLan({authorization: "Bearer " + TOK}))).json, {ok: true});
});

test("BRIDGE_TOKEN_SCOPE=remote: the web board in a browser on this Mac never asks for the token (reads and writes with its key); without the key or from another machine it still does", async t => {
  const b = await bridge(t, "remote");
  assert.ok(b.key || (await b.keyed("GET", "/v1/todos")), "the page hands the key to a browser on this Mac");
  for (const p of ["/v1/todos", "/v1/agents", "/v1/inbox?app=chat", "/v1/terminal?app=chat"]) {
    const r = await b.keyed("GET", p);
    assert.notEqual(r.status, 401, p + ": " + r.text);
  }
  const send = await b.keyed("POST", "/v1/terminal", {text: "from the Mac board, no token"});
  assert.equal(send.status, 200, send.text);
  assert.ok([401, 403].includes((await b.req("/v1/todos", {"sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + b.port})).status), "a page without the key is still refused");
  assert.equal((await b.keyed("GET", "/v1/todos", null, {"x-test-peer": LAN})).status, 403, "the key is no use from another machine");
});

test("without the scope the board still needs the token with its key (today's rule)", async t => {
  const b = await bridge(t, null);
  assert.equal((await b.keyed("GET", "/v1/todos")).status, 401);
  assert.equal((await b.keyed("GET", "/v1/todos", null, {authorization: "Bearer " + TOK})).status, 200);
});
