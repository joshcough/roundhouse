// tests/actor.test.mjs — who is acting (bridge/actor.mjs; convention audit A5): "his own tap" needs real proof (the board's
// key, or a paired app's own key), never a header. The table: every rule × every actor, in the module and on a real
// bridge, where each "his own tap" endpoint is called by the board, a paired app, the CLI, a local program forging the
// app's headers, and a proxied caller with the app's header. The pairing itself: the Mac dialog (the fake runner, never a
// real dialog) or the approver's device on the decision listener.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {readFileSync, existsSync, statSync} from "node:fs";
import path from "node:path";
import {actorOf, allows, RULES, ACTORS, appKeyIssue, appKeyMatches, appKeyProof, hostIsHere, keyProof, hashKey, pairText, APP_KEYS_MAX} from "../bridge/actor.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {pairedApp} from "./helpers/app-key.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FAKE_CONFIRM = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const FAKE_WHOIS = new URL("./helpers/fake-whois.mjs", import.meta.url).pathname;
const LOGIN = "user@example.test", IPAD = "100.64.0.20", MAC = "100.64.0.10";

// What each rule allows, written out once more by hand: a change to RULES must change this too.
const WANT = {
  "question-tick": ["person"], "row-seen": ["person"], "rows-seen": ["person"], "question-decide": ["claude"],
  "tap-no-turn": ["person"], "tick-by-him": ["person"], "reply-answers": ["person"], "notices": ["person"],
  "agent-stop": ["person"], "agent-resume": ["person"], "tabs": ["person"], "origins": ["person"], "installs": ["person"], "dismiss-finished": ["person"], "chat-seen": ["person"], "star": ["person"], "transcript": ["person"],
  "compact": ["person"], "session-reset": ["person"], "story-order": ["person"], "todo-order": ["person"], "pacing": ["person", "claude"],
  "own-watcher-switch": ["person", "claude"],
};

test("actorOf: person only with the board's key or a paired app's key; a local program is claude; anything else unknown", () => {
  assert.equal(actorOf({board: true}), "person");
  assert.equal(actorOf({appKey: true}), "person");
  assert.equal(actorOf({appKey: true, local: true}), "person", "the Mac app is local and paired");
  assert.equal(actorOf({local: true}), "claude");
  assert.equal(actorOf({}), "unknown");
  assert.equal(actorOf(), "unknown");
});

test("RULES: every rule × every actor, as written out here", () => {
  assert.deepEqual(Object.keys(RULES).sort(), Object.keys(WANT).sort());
  for (const rule of Object.keys(WANT)) for (const a of ACTORS) assert.equal(allows(rule, a), WANT[rule].includes(a), `${rule} × ${a}`);
  assert.throws(() => allows("nope", "person"), /no such actor rule/);
});

test("app keys: only the hash is kept; a key matches its own device only; malformed input never matches; at most APP_KEYS_MAX", () => {
  const box = {devices: {}};
  const k = appKeyIssue(box, {device: "ipad-1", app: "chat", name: "My \"iPad\"\n"}, 1);
  assert.equal(box.devices["ipad-1"].hash, hashKey(k)); assert.ok(!JSON.stringify(box).includes(k), "the key itself is never stored");
  assert.equal(box.devices["ipad-1"].name, "My iPad");
  assert.equal(appKeyMatches(box, "ipad-1", k), true);
  for (const [d, key] of [["ipad-2", k], ["ipad-1", k + "x"], ["ipad-1", ""], ["", k], ["ipad-1", undefined], ["__proto__", k], ["ipad 1", k]]) assert.equal(appKeyMatches(box, d, key), false, JSON.stringify([d, key]));
  const k2 = appKeyIssue(box, {device: "ipad-1", app: "chat"}, 2);
  assert.equal(appKeyMatches(box, "ipad-1", k), false, "re-pairing replaces the old key");
  assert.equal(appKeyMatches(box, "ipad-1", k2), true);
  assert.throws(() => appKeyIssue(box, {device: "bad device"}, 3), e => e.code === 400);
  for (let i = 0; i < APP_KEYS_MAX + 3; i++) appKeyIssue(box, {device: "d" + i}, 10 + i);
  assert.equal(Object.keys(box.devices).length, APP_KEYS_MAX);
  assert.ok(!box.devices["ipad-1"], "the oldest pairing went first");
  assert.match(pairText({device: "ipad-1", app: "chat", name: "iPad"}), /act for you[\s\S]*App: chat[\s\S]*Device: iPad \(ipad-1\)/);
});

function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" ? body : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t, opts = {}) {
  const dir = tempDir(t, "nr-actor-");
  const port = testPort(), dport = opts.decide ? testPort() : 0;
  const env = {
    ...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", NR_TEST_PROFILE: "{}", BRIDGE_HOSTS: "",
    BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_MAC_CONFIRM_RUNNER: FAKE_CONFIRM, FAKE_CONFIRM_LOG: path.join(dir, "dialogs.jsonl"),
    ...(opts.decide ? {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport, BRIDGE_APPROVER: LOGIN, BRIDGE_APPROVER_IPS: IPAD, BRIDGE_SELF_IPS: MAC, BRIDGE_WHOIS: FAKE_WHOIS, BRIDGE_WHOIS_MS: "60000", FAKE_WHOIS: JSON.stringify({[IPAD]: LOGIN})} : {}),
    ...(opts.env || {}),
  };
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", ...(opts.macConfirm ? ["--mac-confirm"] : [])], {env, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out, {ready: opts.decide ? /decisions: http/ : null});
  const b = {port, dport, dir, out: () => out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.dreq = (method, p, headers, body) => raw(dport, method, p, headers, body);
  b.local = extra => ({"content-type": "application/json", ...(extra || {})});
  b.keyed = async (method, p, body) => { b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1]; return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: b.origin, "content-type": "application/json"} : {})}, body); };
  b.dialogs = () => { const f = path.join(dir, "dialogs.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []; };
  b.todo = async title => (await b.req("POST", "/v1/todos", b.local(), {title, detail: "why + steps", kind: "for-you"})).json.todo;
  b.question = async () => { await b.req("POST", "/v1/inbox", b.local(), {text: "QUESTION: q" + (++b.n) + "?", app: "chat"}); return (await b.req("GET", "/v1/todos", b.local())).json.todos.find(x => x.source === "question" && x.title === "q" + b.n + "?"); };
  b.done = async title => { const x = await b.todo(title); assert.equal((await b.req("POST", `/v1/todos/${x.id}/action`, b.local(), {action: "done"})).status, 200); assert.equal((await b.row(x.id)).unseen, true); return x; }; // the CLI may tick its own rows
  b.row = async id => (await b.req("GET", "/v1/todos", b.local())).json.todos.find(x => x.id === id);
  b.n = 0;
  return b;
}
const APP = {"x-nr-app": "chat", "x-nr-device": "ipad-1"};

test("pairing on --mac-confirm: his Allow in the Mac dialog gives the key (hash on disk, 0600); a Deny is 403 and the device is not asked again soon; the board pairs nothing", async t => {
  const b = await bridge(t, {macConfirm: true});
  assert.deepEqual((await b.req("GET", "/v1/app-key", APP)).json, {paired: false, pairing: "mac-confirm"});
  assert.equal((await b.req("POST", "/v1/app-key", b.local({"x-nr-device": "ipad-1"}), {})).status, 400, "x-nr-app required");
  assert.equal((await b.req("POST", "/v1/app-key", b.local({"x-nr-app": "chat"}), {})).status, 400, "x-nr-device required");
  assert.equal((await b.req("POST", "/v1/app-key", {...APP, "content-type": "text/plain"}, "{}")).status, 415);
  const r = await b.req("POST", "/v1/app-key", b.local(APP), {name: "My iPad"});
  assert.equal(r.status, 200, r.text); assert.equal(r.json.device, "ipad-1"); assert.ok(r.json.key.length >= 40);
  assert.match(b.dialogs()[0].text, /act for you[\s\S]*App: chat[\s\S]*My iPad \(ipad-1\)/); assert.match(b.dialogs()[0].title, /act for you/);
  const file = path.join(b.dir, "jobs", "state", "app-keys.json");
  assert.ok(!readFileSync(file, "utf8").includes(r.json.key), "only the hash on disk"); assert.equal(statSync(file).mode & 0o777, 0o600);
  assert.equal((await b.req("GET", "/v1/app-key", {...APP, "x-nr-app-key": r.json.key})).json.paired, true);
  assert.equal((await b.req("GET", "/v1/app-key", {...APP, "x-nr-device": "ipad-2", "x-nr-app-key": r.json.key})).json.paired, false, "another device with the same key is not paired");
  assert.equal((await b.keyed("POST", "/v1/app-key", {})).status, 403, "the board is never paired (it may not even call it)");
  const d = await bridge(t, {macConfirm: true, env: {FAKE_CONFIRM_OUT: "button returned:Deny, gave up:false"}});
  const no = await d.req("POST", "/v1/app-key", d.local(APP), {});
  assert.deepEqual([no.status, no.json.error.code], [403, "pair-refused"]);
  assert.equal((await d.req("POST", "/v1/app-key", d.local(APP), {})).status, 429, "a refused device is not asked about again at once");
  assert.equal(d.dialogs().length, 1, "one dialog only");
});

test("pairing with neither --mac-confirm nor a decision listener is refused; on the decision listener only the approver's device pairs", async t => {
  const off = await bridge(t);
  const r = await off.req("POST", "/v1/app-key", off.local(APP), {});
  assert.deepEqual([r.status, r.json.error.code], [403, "pair-off"]);
  const b = await bridge(t, {decide: true});
  assert.equal((await b.req("POST", "/v1/app-key", b.local(APP), {})).status, 403, "not on the main port");
  assert.equal((await b.dreq("POST", "/v1/app-key", b.local({...APP, "x-test-peer": MAC}), {})).status, 403, "never from the Mac itself");
  assert.equal((await b.dreq("POST", "/v1/app-key", b.local({...APP, "x-test-peer": "100.64.0.99"}), {})).status, 403, "never from another device");
  const ok = await b.dreq("POST", "/v1/app-key", b.local({...APP, "x-test-peer": IPAD}), {name: "iPad"});
  assert.equal(ok.status, 200, ok.text);
  assert.equal((await b.req("GET", "/v1/app-key", {...APP, "x-nr-app-key": ok.json.key})).json.paired, true);
});

test("the table, on a real bridge: each endpoint × the board, a paired app, the CLI, a local program forging the app's headers, a proxied app header", async t => {
  const b = await bridge(t, {macConfirm: true});
  const key = (await b.req("POST", "/v1/app-key", b.local(APP), {})).json.key;
  const callers = {
    board: {actor: "person", send: (m, p, body) => b.keyed(m, p, body)},
    "paired app": {actor: "person", send: (m, p, body) => b.req(m, p, b.local({...APP, "x-nr-app-key": key}), body)},
    cli: {actor: "claude", send: (m, p, body) => b.req(m, p, b.local(), body)},
    "forged app headers": {actor: "claude", send: (m, p, body) => b.req(m, p, b.local({...APP, "x-nr-app-key": "x".repeat(43), "tailscale-user-login": ""}), body)},
    "another device with the key": {actor: "claude", send: (m, p, body) => b.req(m, p, b.local({...APP, "x-nr-device": "ipad-2", "x-nr-app-key": key}), body)},
    "proxied app header": {actor: "unknown", send: (m, p, body) => b.req(m, p, b.local({...APP, "x-forwarded-for": "100.64.0.20"}), body)},
  };
  const ok = s => s === 200;
  const endpoints = {
    "question-tick": async c => { const q = await b.question(); const r = await c.send("POST", `/v1/todos/${q.id}/action`, {action: "done"}); return ok(r.status) && (await b.row(q.id)).done; },
    "row-seen": async c => { const x = await b.done("seen me"); const r = await c.send("POST", `/v1/todos/${x.id}/action`, {action: "seen"}); return ok(r.status) && !(await b.row(x.id)).unseen; },
    "rows-seen": async c => { const x = await b.done("seen us"); const r = await c.send("POST", "/v1/todos/seen", {ids: [x.id]}); return ok(r.status) && !(await b.row(x.id)).unseen; },
    "question-decide": async c => { const q = await b.question(); const r = await c.send("POST", `/v1/todos/${q.id}/action`, {action: "decide", decided: "blue"}); return ok(r.status) && (await b.row(q.id)).outcome === "decided by Claude"; },
    "reply-answers": async c => { await b.req("POST", "/v1/inbox", b.local(), {text: "QUESTION: pick" + (++b.n) + "? Options: blue (recommended) | red", app: "chat"}); const q = (await b.req("GET", "/v1/todos", b.local())).json.todos.find(x => x.source === "question" && x.title.startsWith("pick" + b.n + "?")); await c.send("POST", "/v1/terminal", {text: "blue", app: "chat", replyTo: {kind: "todo", id: q.id}}); return !!(await b.row(q.id)).done; }, // his option pick (to-do #683: a reply that picks nothing ticks nothing)
    "notices": async c => ok((await c.send("GET", "/v1/board/notices")).status),
    "agent-stop": async c => { const id = "stop" + (++b.n); await b.req("POST", "/v1/agents", b.local(), {id, event: "start"}); const r = await c.send("POST", `/v1/agents/${id}/wrong`, {stop: true}); const row = (await b.req("GET", "/v1/agents", b.local())).json.agents.find(x => x.id === id); return ok(r.status) && row.pending === "stop"; }, // story #151: Stop on an agent row asks the main session, his tap only
    "agent-resume": async c => { const id = "resume" + (++b.n); await b.req("POST", "/v1/agents", b.local(), {id, event: "start"}); await b.req("POST", "/v1/agents", b.local(), {id, event: "upsert", state: "paused"}); const r = await c.send("POST", `/v1/agents/${id}/wrong`, {resume: true}); const row = (await b.req("GET", "/v1/agents", b.local())).json.agents.find(x => x.id === id); return ok(r.status) && row.pending === "resume"; }, // to-do #925: Resume on a paused agent row asks the main session, his tap only
    "origins": async c => { const want = "Desk " + ++b.n; const r = await c.send("POST", "/v1/board/origins", {device: "desk-mac", name: want}); const got = (await b.req("GET", "/v1/watchers", b.local())).json.host.origins.names["desk-mac"]; return ok(r.status) && got === want; }, // story #625
    "tabs": async c => { const want = ++b.n % 2 ? ["jira"] : ["plan"]; const r = await c.send("POST", "/v1/board/tabs", {hidden: want}); const got = (await b.req("GET", "/v1/watchers", b.local())).json.host.hiddenTabs; return ok(r.status) && JSON.stringify(got) === JSON.stringify(want); }, // to-do #1007: Hide this tab, his tap only
    "star": async c => { const n = await b.req("POST", "/v1/inbox", b.local(), {text: "star me " + (++b.n), app: "chat"}); const id = n.json.id; const r = await c.send("POST", "/v1/board/star", {kind: "note", id, on: true}); const got = (await b.keyed("GET", "/v1/board/thread")).json.rows.find(x => x.kind === "note" && x.id === id); return ok(r.status) && !!(got && got.starred); }, // story #212: a star on a chat message, his tap only
    "transcript": async c => { await b.req("POST", "/v1/inbox", b.local(), {text: "save me " + (++b.n), app: "chat"}); const r = await c.send("GET", "/v1/board/transcript"); return ok(r.status) && r.json.markdown.includes("save me " + b.n); }, // story #152: Save transcript, his tap only
    "compact": async c => (await c.send("POST", "/v1/session/compact", {})).status === 409, // to-do #516/#1492: his tap passes the gate (409: no tmux in the test, so nothing is typed); anyone else is refused
    "session-reset": async c => (await c.send("POST", "/v1/session/clear", {})).status === 409 && (await c.send("POST", "/v1/session/restart", {})).status === 409, // story #357: his tap passes the gate (409: no tmux in the test, so nothing is typed or restarted); anyone else is refused
    "story-order": async c => { const n = 10 * ++b.n, mk = (x, rank) => ({ref: "o/a#" + x, title: "S" + x, url: "https://github.com/o/a/issues/" + x, open: true, trusted: true, rank, createdAt: "2026-12-01T00:00:00Z"}); await b.req("POST", "/v1/stories", b.local(), {repos: [{repo: "o/a"}], order: {ref: "o/a#1", url: "https://github.com/o/a/issues/1"}, stories: [mk(n, 1), mk(n + 1, 2)], errors: []}); const r = await c.send("POST", "/v1/stories/order", {ref: "o/a#" + (n + 1), top: true}); const top = (await b.req("GET", "/v1/stories", b.local())).json.stories[0].ref; return ok(r.status) && top === "o/a#" + (n + 1); }, // story #399: his drag on the Plan's Up next
    "todo-order": async c => { const x = await b.todo("order me " + (++b.n)), y = await b.todo("and me " + b.n); const r = await c.send("POST", "/v1/todos/order", {ids: [y.id, x.id], id: y.id, priority: "high"}); const [ry, rx] = [await b.row(y.id), await b.row(x.id)]; return ok(r.status) && ry.order === 1 && rx.order === 2 && ry.priority === "high"; }, // to-do #2496: his drag of a to-do on the Plan's Up next
    "installs": async c => { const when = ++b.n % 2 ? "ask" : "button"; const r = await c.send("POST", "/v1/installs", {when}); return ok(r.status) && (await b.req("GET", "/v1/installs", b.local())).json.when === when; }, // to-do #3300: when new versions go on, his tap only
    "dismiss-finished": async c => { const id = "jf" + (++b.n); const r = await c.send("POST", "/v1/board/dismissed", {id}); const got = (await b.req("GET", "/v1/watchers", b.local())).json.host.dismissedFinished; return ok(r.status) && got.includes(id); }, // to-do #1039: Dismiss on a Just finished row, his tap only
    "pacing": async c => { const mode = ++b.n % 2 ? "manual" : "auto"; const r = await c.send("POST", "/v1/pacing", {mode}); return ok(r.status) && (await b.req("GET", "/v1/pacing", b.local())).json.mode === mode; }, // to-do #1952, #2489: the Mac's board, a paired device or a program on this Mac; never a proxied call
    "chat-seen": async c => { const t = Date.now(); const r = await c.send("POST", "/v1/board/seen", {t}); return ok(r.status) && r.json.seen >= t; }, // to-do #2424: the chat seen (the icon's unread badge), his board or paired app only
  };
  endpoints["own-watcher-switch"] = async c => { const name = "switch me " + (++b.n), add = await b.req("POST", "/v1/watchers/own", b.local(), {name, command: "true", on: false}); const r = await c.send("POST", "/v1/watchers/" + add.json.id, {on: true}); const got = (await b.req("GET", "/v1/watchers", b.local())).json.watchers.find(w => w.id === add.json.id); return ok(r.status) && got.on === true; }; // story #432: on or off from the board, a paired app or the Mac; never a proxied call
  for (const [rule, run] of Object.entries(endpoints)) for (const [name, c] of Object.entries(callers)) {
    const want = allows(rule, c.actor);
    assert.equal(await run(c), want, `${rule} by ${name} (${c.actor}): want ${want ? "allowed" : "refused"}`);
  }
  // a refusal says why, with a code an app can act on
  const q = await b.question();
  const no = await callers["forged app headers"].send("POST", `/v1/todos/${q.id}/action`, {action: "done"});
  assert.deepEqual([no.status, no.json.error.code], [403, "person-proof"]);
});

// ---- to-do #3653: the Mac's address changed
test("keyProof: the words the app checks (the same vector as swift AppKeyTests); another device, address or question is another proof; nothing for an unknown device", () => {
  const key = "k-0123456789abcdef", nonce = "A".repeat(22), at = "192.168.7.31:8788";
  assert.equal(keyProof(hashKey(key), "ipad-1", at, nonce), "asSAMmbvKGu5WvG2K-9mU6WSzNsBXyHDqhtBbfv9QNQ");
  const box = {devices: {"ipad-1": {hash: hashKey(key)}}}, good = appKeyProof(box, "ipad-1", at, nonce);
  assert.equal(good, keyProof(hashKey(key), "ipad-1", at, nonce));
  assert.notEqual(appKeyProof(box, "ipad-1", "192.168.1.20:8788", nonce), good); assert.notEqual(appKeyProof(box, "ipad-1", at, "B".repeat(22)), good);
  for (const [d, h, n] of [["ipad-2", at, nonce], ["__proto__", at, nonce], ["ipad-1", "", nonce], ["ipad-1", at, "short"], ["ipad-1", at, null]]) assert.equal(appKeyProof(box, d, h, n), "");
});
test("hostIsHere: an IP address only when the call arrived at it", () => {
  for (const [host, at, want] of [["192.168.7.31:8788", "192.168.7.31", true], ["192.168.7.31:8788", "::ffff:192.168.7.31", true], ["192.168.7.66:8788", "192.168.7.31", false], ["[fd12::9]:8788", "fd12::9", true],
    ["[fd12::8]:8788", "fd12::9", false], ["localhost:8788", "127.0.0.1", true], ["localhost:8788", "192.168.7.31", false], ["mac.example", "192.168.7.31", true], ["", "192.168.7.31", false]]) assert.equal(hostIsHere(host, at), want, host + " at " + at);
});
test("the proof on a real bridge: answered with no token and no key, for a known device at this address only; a Host that is another address gets none", async t => {
  const b = await bridge(t, {macConfirm: true, env: {BRIDGE_TOKEN: "tok"}}), n = "N".repeat(22), auth = {authorization: "Bearer tok"};
  const key = (await b.req("POST", "/v1/app-key", b.local({...APP, ...auth}), {})).json.key;
  const ask = (h, q = n) => b.req("GET", "/v1/app-key/proof?nonce=" + q, {"x-nr-device": "ipad-1", ...h});
  assert.equal((await b.req("GET", "/v1/app-key", APP)).status, 401, "this bridge wants its token");
  const r = await ask();
  assert.deepEqual([r.status, r.json], [200, {proof: keyProof(hashKey(key), "ipad-1", "127.0.0.1:" + b.port, n)}]);
  assert.equal((await ask({host: "192.168.7.66:" + b.port})).status, 404, "passed on by somebody at another address");
  assert.equal((await ask({"x-nr-device": "ipad-2"})).status, 404); assert.equal((await ask({}, "short")).status, 404);
});
test("a device that is not approved is told so in its owner's words, with a notice that has a button; Ask for approval asks at once after a refusal; approved, both are gone", async t => {
  const b = await bridge(t, {macConfirm: true, env: {FAKE_CONFIRM_OUT: "button returned:Deny, gave up:false"}});
  const phone = {"x-nr-board": "app", "x-nr-app": "chat", "x-nr-device": "ipad-1", "x-nr-device-kind": "iPhone"}, post = (p, body, h = phone) => b.req("POST", p, b.local(h), body);
  const note = (await b.req("POST", "/v1/inbox", b.local(), {text: "QUESTION: shall we go? Options: Yes (recommended) | No", app: "chat"})).json.id, row = (await b.req("GET", "/v1/todos", b.local())).json.todos.find(x => x.source === "question");
  for (const [p, body] of [["/v1/board/star", {kind: "note", id: note, on: true}], ["/v1/board/tabs", {hidden: []}], ["/v1/board/dismissed", {id: "x"}], ["/v1/board/seen", {t: 1}], [`/v1/todos/${row.id}/action`, {action: "done"}]]) {
    const r = await post(p, body);
    assert.deepEqual([r.status, r.json.error], [403, {message: "this iPhone is not approved on your Mac yet", code: "person-proof"}], p);
  }
  assert.equal((await b.req("GET", "/v1/board/transcript", phone)).json.error.message, "this iPhone is not approved on your Mac yet");
  assert.match((await b.req("POST", "/v1/board/star", b.local(), {kind: "note", id: note, on: true})).json.error.message, /never the CLI/, "a program still reads why");
  const said = await post("/v1/terminal", {text: "Yes", replyTo: {kind: "todo", id: row.id}});
  assert.deepEqual([said.status, said.json.notCounted], [200, "this iPhone is not approved on your Mac yet"], "the words arrive, the question stays open");
  const st = (await b.req("GET", "/v1/status", phone)).json, n = st.notices.find(x => x.id === "not-approved");
  assert.equal(st.approved, false); assert.match(n.text, /^This iPhone is not approved: answers do not count/); assert.deepEqual(n.action, {kind: "approve", label: "Ask for approval"});
  assert.ok(!(await b.keyed("GET", "/v1/status")).json.notices.some(x => x.id === "not-approved"), "never on the Mac's own board");
  assert.equal((await b.req("GET", "/v1/status", phone)).json.notices.find(x => x.id === "not-approved").since, n.since, "since when, whoever asks in between");
  assert.equal((await post("/v1/app-key", {}, APP)).status, 403);
  assert.equal((await post("/v1/app-key", {}, APP)).status, 429, "by itself: not again soon");
  assert.equal((await post("/v1/app-key", {asked: true}, APP)).status, 403, "the person pressed the button: the window opened again"); assert.equal(b.dialogs().length, 2);
  const ok = {...phone, "x-nr-app-key": pairedApp(path.join(b.dir, "jobs", "state"))["x-nr-app-key"]}, st2 = (await b.req("GET", "/v1/status", ok)).json;
  assert.equal(st2.approved, true); assert.ok(!st2.notices.some(x => x.id === "not-approved"));
  const yes = await post("/v1/terminal", {text: "Yes", replyTo: {kind: "todo", id: row.id}}, ok);
  assert.equal(yes.json.notCounted, undefined); assert.equal((await b.row(row.id)).done, true, "his Yes closes the question");
});
