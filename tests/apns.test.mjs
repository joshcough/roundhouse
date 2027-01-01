// tests/apns.test.mjs — push for new permission cards (#1093): the JWT, device registration, and a send against a local
// plaintext HTTP/2 server standing in for APNs. Real delivery needs the user's key and is not tested here.
import test from "node:test";
import assert from "node:assert/strict";
import http2 from "node:http2";
import crypto from "node:crypto";
import {mkdtempSync, writeFileSync, readFileSync, rmSync, utimesSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {createApns, makeJwt, askAlert, askBlurb, noteAlert, todoAlert, MAX_DEVICES, JWT_RETRY_FLOOR_MS, ASK_CATEGORY, ASK_APP_CATEGORY, BADGE_GAP_MS, forDevice} from "../bridge/apns.mjs";
import {testPort} from "./helpers/port.mjs";
import {healthUp} from "./helpers/bridge-proc.mjs";
import {waitFor} from "./helpers/watcher.mjs";
import {pairedApp} from "./helpers/app-key.mjs"; // a push on a loaded runner can take seconds
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const TOKEN = "ab".repeat(32), TOKEN2 = "cd".repeat(32);
const card = (over = {}) => ({id: "ask-abc12345", app: "guitar", tool: "Bash", summary: "gh pr merge 12", expiresAt: Date.now() + 600000, ...over});
function dirWithKey() {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-apns-")), {privateKey, publicKey} = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  writeFileSync(path.join(dir, "AuthKey_KEY1234567.p8"), privateKey.export({type: "pkcs8", format: "pem"}));
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({keyId: "KEY1234567", teamId: "TEAM123456"}));
  return {dir, publicKey};
}
function fakeApns(status = 200, reason = "") { // F.status / F.reason may be changed between pushes
  const seen = [], server = http2.createServer(), F = {seen, server, status, reason};
  server.on("stream", (stream, headers) => { let body = ""; stream.on("data", c => { body += c; }); stream.on("end", () => { seen.push({headers, body}); stream.respond({":status": F.status}); stream.end(F.reason ? JSON.stringify({reason: F.reason}) : ""); }); });
  return new Promise(r => server.listen(0, "127.0.0.1", () => r(Object.assign(F, {url: "http://127.0.0.1:" + server.address().port}))));
}
const jwtOf = seen => seen.headers.authorization.slice("bearer ".length);

test("apns: the JWT is ES256 with kid/iss/iat and verifies against the key's public half", () => {
  const {dir, publicKey} = dirWithKey(), pem = readFileSync(path.join(dir, "AuthKey_KEY1234567.p8"), "utf8");
  const [h, b, s] = makeJwt(pem, "KEY1234567", "TEAM123456", 1700000000).split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), {alg: "ES256", kid: "KEY1234567"});
  assert.deepEqual(JSON.parse(Buffer.from(b, "base64url")), {iss: "TEAM123456", iat: 1700000000});
  assert.ok(crypto.verify("sha256", Buffer.from(h + "." + b), {key: publicKey, dsaEncoding: "ieee-p1363"}, Buffer.from(s, "base64url")));
});

test("blurb: the description leads; with none, a short line from the tool name", () => {
  assert.equal(askBlurb({tool: "Bash", detail: "Merge the pull request", summary: "gh pr merge 12"}), "Merge the pull request");
  assert.equal(askBlurb({tool: "Bash", detail: "", summary: "gh pr merge 12"}), "Run a shell command");
  assert.equal(askBlurb({tool: "Edit", summary: "/x/y.js"}), "Edit /x/y.js");
  assert.equal(askBlurb({tool: "Mystery"}), "Use Mystery");
});

test("apns: the alert says what and how long is left", () => {
  const now = 1e12;
  assert.deepEqual(askAlert(card({expiresAt: now + 9 * 60000, summary: "rm -rf build", detail: "Delete the build  folder"}), now), {title: "Claude needs your OK", body: "Delete the build folder \u00b7 9 min left"});
  assert.equal(askAlert(card({expiresAt: now + 9 * 60000, summary: "ls", worker: "Fix the build", agent_type: "general-purpose"}), now).title, 'Worker "Fix the build" needs your OK');
});

test("apns: no key = off, one log line only, nothing sent", async () => {
  const logs = [], dir = mkdtempSync(path.join(tmpdir(), "nr-apns-")), p = createApns({dir, log: m => logs.push(m)});
  assert.equal((await p.notifyAsk(card())).off, true); await p.notifyAsk(card());
  assert.deepEqual(logs, ["APNs: no key — push off"]);
});

test("apns: register validates, stores, and replaces the same token", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-apns-")), p = createApns({dir});
  for (const bad of [{}, {app: "guitar", bundleId: "x", token: TOKEN}, {app: "guitar", bundleId: "com.a.b", token: "zz"}, {bundleId: "com.a.b", token: TOKEN}]) assert.throws(() => p.register(bad));
  p.register({app: "guitar", bundleId: "com.a.b", token: TOKEN.toUpperCase(), env: "development"});
  p.register({app: "tuner", bundleId: "com.a.c", token: TOKEN, env: "production"});
  const d = JSON.parse(readFileSync(path.join(dir, "devices.json"), "utf8"));
  assert.equal(d.length, 1); assert.equal(d[0].app, "tuner"); assert.equal(d[0].env, "production");
});

test("apns: devices.json keeps only the 20 most recent registrations", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-apns-")); let t = 1e12;
  const p = createApns({dir, now: () => t++});
  for (let i = 0; i < MAX_DEVICES + 5; i++) p.register({app: "guitar", bundleId: "com.a.b", token: i.toString(16).padStart(2, "0").repeat(32), env: "development"});
  const d = p.devices();
  assert.equal(d.length, MAX_DEVICES);
  assert.equal(d[0].token, "05".repeat(32), "the five oldest fell off"); assert.equal(d.at(-1).token, "18".repeat(32));
  p.register({app: "guitar", bundleId: "com.a.b", token: "05".repeat(32), env: "development"}); // a refresh of the oldest moves it to the newest end; the next oldest falls off
  assert.equal(p.devices().length, MAX_DEVICES); assert.equal(p.devices().at(-1).token, "05".repeat(32)); assert.equal(p.devices()[0].token, "06".repeat(32));
});

test("apns: after Apple refuses the provider token, no new token for 20 min unless the key or config changed", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(403, "InvalidProviderToken"); t.after(() => F.server.close());
  let clock = 1e12; const logs = [], p = createApns({dir, hosts: {development: F.url}, log: m => logs.push(m), now: () => clock});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN, env: "development"});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN2, env: "development"});
  assert.deepEqual(await p.notifyAsk(card()), {sent: 0, tried: 2});
  assert.equal(F.seen.length, 1, "the first refusal stops the round: the other device would fail the same way");
  assert.match(logs.at(-1), /refused the provider token \(InvalidProviderToken\)/);
  clock += 5 * 60000;
  const r = await p.notifyAsk(card());
  assert.equal(F.seen.length, 1, "nothing sent inside the floor"); assert.equal(r.sent, 0); assert.equal(r.waiting, JWT_RETRY_FLOOR_MS - 5 * 60000);
  // The user fixes config.json: the next push mints a fresh token at once
  F.status = 200; F.reason = "";
  const cfgFile = path.join(dir, "config.json"); utimesSync(cfgFile, new Date(), new Date(Date.now() + 5000));
  clock += 1000;
  assert.deepEqual(await p.notifyAsk(card()), {sent: 2, tried: 2});
  assert.equal(F.seen.length, 3); assert.notEqual(jwtOf(F.seen[1]), jwtOf(F.seen[0]), "a new token, not the refused one");
  // refused again, nothing changed: the floor itself passing is the other way out
  F.status = 403; F.reason = "ExpiredProviderToken";
  clock += 60000; await p.notifyAsk(card()); assert.equal(F.seen.length, 4);
  clock += JWT_RETRY_FLOOR_MS - 1; assert.equal((await p.notifyAsk(card())).waiting, 1); assert.equal(F.seen.length, 4);
  F.status = 200; F.reason = "";
  clock += 1; assert.equal((await p.notifyAsk(card())).sent, 2); assert.equal(F.seen.length, 6); assert.notEqual(jwtOf(F.seen[4]), jwtOf(F.seen[3]));
});

test("apns: a card is pushed to its app's devices only, with topic, collapse-id and expiration; no app = all", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN, env: "development"});
  p.register({app: "tuner", bundleId: "com.j.tuner", token: TOKEN2, env: "development"});
  const a = card(), r = await p.notifyAsk(a, true);
  assert.deepEqual(r, {sent: 1, tried: 1}); assert.equal(F.seen.length, 1);
  const {headers, body} = F.seen[0];
  assert.equal(headers[":path"], "/3/device/" + TOKEN); assert.equal(headers["apns-topic"], "com.j.guitar");
  assert.equal(headers["apns-collapse-id"], a.id); assert.equal(headers["apns-push-type"], "alert");
  assert.equal(headers["apns-expiration"], String(Math.floor(a.expiresAt / 1000))); assert.match(headers.authorization, /^bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  const j = JSON.parse(body); assert.equal(j.aps.alert.title, "Claude needs your OK"); assert.match(j.aps.alert.body, /^Run a shell command/); assert.ok(!j.aps.alert.body.includes("gh pr merge"), "plain words, not the raw command"); assert.equal(j.ask, a.id);
  assert.equal((await p.notifyAsk(card(), false)).sent, 2);
});

test("apns: a dead token (410) is dropped from devices.json", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(410, "Unregistered"); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url}, log: () => {}});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN, env: "development"});
  assert.equal((await p.notifyAsk(card())).sent, 0); assert.equal(p.devices().length, 0);
});

test("apns: bridge endpoint registers a device, and a new card pushes to it (real bridge process, fake APNs)", async t => {
  const F = await fakeApns(); t.after(() => F.server.close());
  const {dir} = dirWithKey(), {spawn} = await import("node:child_process"), port = testPort(), jobs = mkdtempSync(path.join(tmpdir(), "nr-apnsb-"));
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs],
    {stdio: "ignore", env: {...process.env, BRIDGE_APNS_DIR: dir, BRIDGE_APNS_TEST_HOST: F.url, BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort()}}); // a card someone can decide (work-ready plan A1)
  stopFirst(t, child);
  const base = "http://127.0.0.1:" + port, post = (p, b, headers = {"x-nr-app": "guitar"}) => fetch(base + p, {method: "POST", headers, body: typeof b === "string" ? b : JSON.stringify(b)}).then(async r => ({status: r.status, body: await r.json()}));
  await healthUp(base);
  const reg = {app: "guitar", bundleId: "com.j.guitar", token: TOKEN, env: "development"};
  assert.equal((await post("/v1/apns/register", {app: "guitar", bundleId: "x", token: TOKEN})).status, 400);
  const noApp = await post("/v1/apns/register", reg, {});
  assert.equal(noApp.status, 400); assert.match(noApp.body.error.message, /x-nr-app/);
  const big = await post("/v1/apns/register", JSON.stringify({...reg, pad: "x".repeat(5000)}));
  assert.equal(big.status, 413, "a registration is a few short strings; 4 KB is plenty");
  assert.deepEqual((await post("/v1/apns/register", reg)).body, {ok: true, push: true});
  // to-do #3677: the app is registered with Apple only while this says true, and a key put in later needs no restart
  const push = async () => (await (await fetch(base + "/v1/status?app=guitar")).json()).push, cfg = path.join(dir, "config.json"), had = readFileSync(cfg);
  assert.equal(await push(), true);
  rmSync(cfg); assert.equal(await push(), false);
  writeFileSync(cfg, had); assert.equal(await push(), true);
  const a = {id: "ask-bridge-0001", kind: "permission", tool: "Bash", summary: "npm publish", detail: "Publish the package", app: "guitar"};
  assert.equal((await post("/v1/asks", a)).status, 200);
  await waitFor(() => F.seen.length);
  assert.equal(F.seen.length, 1); assert.match(F.seen[0].body, /Publish the package/);
  await post("/v1/asks", a); await new Promise(r => setTimeout(r, 300));
  assert.equal(F.seen.length, 1, "the same id again is not a second push");
});

test("apns: on a bridge with no decision listener (work-ready plan A1) a permission card is not posted, so nothing is pushed", async t => {
  const F = await fakeApns(); t.after(() => F.server.close());
  const {dir} = dirWithKey(), {spawn} = await import("node:child_process"), port = testPort(), jobs = mkdtempSync(path.join(tmpdir(), "nr-apnsb-"));
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs],
    {stdio: "ignore", env: {...process.env, BRIDGE_APNS_DIR: dir, BRIDGE_APNS_TEST_HOST: F.url, BRIDGE_DECIDE_ADDR: ""}});
  stopFirst(t, child);
  const base = "http://127.0.0.1:" + port, post = (p, b) => fetch(base + p, {method: "POST", headers: {"x-nr-app": "guitar"}, body: JSON.stringify(b)}).then(async r => ({status: r.status, body: await r.json()}));
  await healthUp(base);
  assert.deepEqual((await post("/v1/apns/register", {app: "guitar", bundleId: "com.j.guitar", token: TOKEN, env: "development"})).body, {ok: true, push: true});
  const r = await post("/v1/asks", {id: "ask-bridge-0002", kind: "permission", tool: "Bash", summary: "npm publish", app: "guitar"});
  assert.deepEqual(r.body, {id: "ask-bridge-0002", decidable: false});
  await new Promise(r => setTimeout(r, 800));
  assert.equal(F.seen.length, 0, "no push for a card nobody can press");
});

test("apns: a note for app chat pushes its first line to that app's devices (Roundhouse); other apps' devices get nothing", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  p.register({app: "tuner", bundleId: "com.j.tuner", token: TOKEN2, env: "development"});
  const r = await p.notifyNote({id: 42, app: "chat", text: "\n  Done: the build is on your iPad.\nSecond line"});
  assert.deepEqual(r, {sent: 1, tried: 1});
  const {headers, body} = F.seen[0], j = JSON.parse(body);
  assert.equal(headers["apns-topic"], "com.j.chat"); assert.equal(headers["apns-collapse-id"], "note-42");
  assert.deepEqual(j.aps.alert, {title: "Claude", body: "Done: the build is on your iPad."}); assert.equal(j.note, 42); assert.equal(j.aps["thread-id"], "notes");
  assert.deepEqual(await p.notifyNote({id: 43, app: "guitar", text: "x"}), {sent: 0, tried: 0});
});

test("noteAlert: a note with pictures says so, then the caption (#1442)", () => {
  assert.equal(noteAlert({text: "plain words"}).body, "plain words");
  assert.equal(noteAlert({text: "the new icon\nmore", images: [{id: "img_a"}]}).body, "Claude sent an image: the new icon");
  assert.equal(noteAlert({text: "", images: [{id: "img_a"}, {id: "img_b"}]}).body, "Claude sent 2 images");
});

test("apns: a muted device (the app's own switch off, #1475) is kept but skipped; registering again unmuted brings it back", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development", muted: true});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN2, env: "development"});
  assert.deepEqual(p.devices().map(d => !!d.muted), [true, false]);
  assert.deepEqual(await p.notifyNote({id: 50, app: "chat", text: "hi"}), {sent: 1, tried: 1});
  assert.deepEqual(await p.notifyAsk({id: "ask-m1", app: "chat", tool: "Bash", summary: "ls", expiresAt: Date.now() + 60000}, false), {sent: 1, tried: 1});
  assert.ok(F.seen.every(x => x.headers[":path"].endsWith(TOKEN2)), "only the unmuted device");
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  assert.equal(p.devices().some(d => d.muted), false);
  assert.deepEqual(await p.notifyNote({id: 51, app: "chat", text: "hi"}), {sent: 2, tried: 2});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development", muted: "yes"});
  assert.equal(p.devices().some(d => d.muted), false, "only a real true mutes");
});

// ---- O1 / O5 / O3 (docs/plans/2026-12-09-competitors-and-improvements.md §5)
test("apns O1+O5: permission and blocked cards carry NR_ASK, time-sensitive, relevance 1; a question card no category", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  for (const kind of ["permission", "blocked", "question"]) await p.notifyAsk(card({id: "ask-" + kind, kind, app: "chat"}));
  const aps = F.seen.map(s => JSON.parse(s.body).aps);
  assert.equal(ASK_CATEGORY, "NR_ASK");
  assert.deepEqual(aps.map(a => a.category), ["NR_ASK", "NR_ASK", undefined], "a question needs the app: no buttons");
  assert.deepEqual(aps.map(a => [a["interruption-level"], a["relevance-score"]]), [["time-sensitive", 1], ["time-sensitive", 1], ["time-sensitive", 1]]);
  assert.ok(aps.every(a => !("badge" in a)), "no badge source: no badge key");
  assert.deepEqual(Object.keys(JSON.parse(F.seen[0].body)).sort(), ["app", "aps", "ask"], "nothing new beside aps");
});

test("apns O5: a note is active at 0.5; every push carries the badge from the bridge's count; a broken count leaves it out", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  let n = 3;
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}, badge: () => n});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  await p.notifyNote({id: 7, app: "chat", text: "hi"});
  await p.notifyAsk(card({app: "chat", kind: "permission"}));
  await p.notifyTodo({id: 4, title: "Test it"}, ["chat"]);
  const aps = F.seen.map(s => JSON.parse(s.body).aps);
  assert.deepEqual(aps.map(a => a.badge), [3, 3, 3]);
  assert.deepEqual([aps[0]["interruption-level"], aps[0]["relevance-score"]], ["active", 0.5]);
  n = 0; await p.notifyNote({id: 8, app: "chat", text: "hi"});
  assert.equal(JSON.parse(F.seen.at(-1).body).aps.badge, 0, "zero clears the icon");
  const bad = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}, badge: () => { throw new Error("x"); }});
  await bad.notifyNote({id: 9, app: "chat", text: "hi"});
  assert.equal("badge" in JSON.parse(F.seen.at(-1).body).aps, false);
});

test("apns #2424: each device gets its own app's number (the badge is asked with the device's app)", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const asked = [];
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}, badge: app => { asked.push(app); return app === "chat" ? 4 : 1; }});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN2, env: "development"});
  await p.notifyAsk(card({app: "chat"}), false);
  assert.deepEqual(F.seen.map(s => [s.headers["apns-topic"], JSON.parse(s.body).aps.badge]).sort(), [["com.j.chat", 4], ["com.j.guitar", 1]]);
  assert.deepEqual(await p.notifyBadge(), {sent: 0, tried: 0}, "each device already has its number");
  assert.ok(asked.every(a => a === "chat" || a === "guitar"));
});

test("apns O3: notifyTodo — Your turn + the title (cut to 110), thread todos, collapse todo-<id>, payload {aps, todo}; only the given apps, muted skipped; off = nothing", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN2, env: "development"});
  p.register({app: "chat", bundleId: "com.j.chat", token: "ef".repeat(32), env: "development", muted: true});
  assert.deepEqual(await p.notifyTodo({id: 12, title: "Test the Piano build on your phone"}, ["chat"]), {sent: 1, tried: 1});
  const {headers, body} = F.seen[0], j = JSON.parse(body);
  assert.equal(headers["apns-collapse-id"], "todo-12"); assert.equal(headers["apns-topic"], "com.j.chat");
  assert.deepEqual(j, {aps: {alert: {title: "Your turn", body: "Test the Piano build on your phone"}, sound: "default", "thread-id": "todos", "interruption-level": "active"}, todo: 12});
  assert.equal(todoAlert({title: "x".repeat(200)}).body.length, 110);
  const off = createApns({dir: mkdtempSync(path.join(tmpdir(), "nr-apns-off-")), log: () => {}});
  assert.deepEqual(await off.notifyTodo({id: 1, title: "x"}, ["chat"]), {sent: 0, off: true});
});

// A real bridge process with a fake APNs: the badge it counts, and the one "Your turn" push per row.
async function pushBridge(t, {key = true, gap = 0, work = false} = {}) { // work: the finished-card push (story #392) is off unless asked, so the to-do tests count only their own pushes
  const F = await fakeApns(); t.after(() => F.server.close());
  const dir = key ? dirWithKey().dir : mkdtempSync(path.join(tmpdir(), "nr-apns-nokey-"));
  const {spawn} = await import("node:child_process"), port = testPort(), jobs = tempDir(t, "nr-apnsb-");
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs],
    {stdio: ["ignore", "pipe", "ignore"], env: {...process.env, BRIDGE_APNS_DIR: dir, BRIDGE_APNS_TEST_HOST: F.url, BRIDGE_DECIDE_ADDR: "127.0.0.1:" + testPort(), BRIDGE_PUSH_WORK_DONE: work ? "on" : "off", ...(gap ? {BRIDGE_BADGE_GAP_MS: String(gap)} : {})}});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; });
  const base = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  await healthUp(base);
  const post = (p, b, h = H) => fetch(base + p, {method: "POST", headers: h, body: JSON.stringify(b)}).then(async r => ({status: r.status, body: await r.json()}));
  assert.equal((await post("/v1/apns/register", {app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"}, {"x-nr-app": "chat"})).status, 200);
  const settle = async () => { await new Promise(r => setTimeout(r, 300)); };
  return {F, base, post, settle, log: () => out, file: path.join(jobs, "state", "todos.json"), status: async () => (await (await fetch(base + "/v1/status?app=chat")).json())};
}

// To-do #2424: the icon said 15 (cards + for-you to-dos) whatever he read. The badge is his unread chat notes now.
test("bridge #2424: the badge is his unread chat notes (not routine, newer than what the board saw); cards and to-dos are not on it; pushes and GET /v1/status agree", async t => {
  const B = await pushBridge(t, {gap: 100});
  assert.equal((await B.status()).badge, 0);
  await B.post("/v1/todos", {title: "Sign in to Xcode", detail: "why + steps"}); // a ready for-you to-do: not a message
  assert.equal((await B.post("/v1/asks", {id: "ask-badge-p01", kind: "permission", tool: "Bash", summary: "ls", app: "chat"})).status, 200);
  await waitFor(() => B.F.seen.length >= 1);
  assert.equal(JSON.parse(B.F.seen[0].body).aps.badge, 0, "a card is not an unread message");
  assert.equal((await B.status()).badge, 0);
  assert.equal((await B.status()).activity.forYou, 1, "the Lock Screen still counts the to-do");
  for (const text of ["First note", "Second note"]) assert.equal((await B.post("/v1/inbox", {text, app: "chat"})).status, 200);
  await waitFor(() => alerts(B.F).filter(j => j.note).length >= 2);
  assert.deepEqual(alerts(B.F).filter(j => j.note).map(j => j.aps.badge), [1, 2], "each note's push carries the unread count with it");
  assert.equal((await B.status()).badge, 2);
  assert.equal((await B.post("/v1/inbox", {text: "other app", app: "guitar"})).status, 200);
  assert.equal((await B.status()).badge, 2, "another app's note is not on this app's badge");
  // he reads the chat: the board sends the newest note's time it showed
  const notes = (await (await fetch(B.base + "/v1/inbox?app=chat")).json()).notes;
  const APP = {"content-type": "application/json", ...pairedApp(path.dirname(B.file))};
  const r = await B.post("/v1/board/seen", {t: notes.at(-1).t}, APP);
  assert.deepEqual([r.status, r.body.badge], [200, 0]);
  // to-do #3415: the trace says who moved it, from which note to which, with no words; and what the app found on its icon
  await fetch(B.base + "/v1/status?app=chat&icon=15&set=0", {headers: APP});
  await fetch(B.base + "/v1/status?app=chat&icon=77&set=0"); // a program on this Mac is no device
  await waitFor(() => /told 0 unread/.test(B.log()));
  const lines = B.log().split("\n").filter(l => /^(chat read|icon) \[/.test(l));
  assert.match(lines[0], new RegExp(`^chat read \\[chat\\] \\S+Z by \\S.*: note none -> #${notes.at(-1).id}, unread 2 -> 0$`));
  assert.match(lines[1], /showed 15 as the app came up, the app itself last set 0, unread now 0 \(NOT/);
  assert.match(lines[2], /told 0 unread$/);
  assert.doesNotMatch(lines.join("\n"), /showed 77|First note|Second note/);
  assert.equal((await B.status()).badge, 0, "read: zero");
  await waitFor(() => badgeOnly(B.F).includes(0));
  assert.equal(badgeOnly(B.F).at(-1), 0, "a badge-only push clears the other devices");
  assert.equal((await B.post("/v1/board/seen", {t: notes[0].t}, APP)).body.badge, 0, "a device that saw less never raises it again");
  assert.equal((await B.post("/v1/board/seen", {t: 1}, {"content-type": "application/json"})).status, 403, "the CLI cannot mark it read");
  assert.equal((await B.post("/v1/inbox", {text: "Third note", app: "chat"})).status, 200);
  assert.equal((await B.status()).badge, 1, "a new note after the read: one");
});

test("bridge O3: a for-you row the bridge moves to ready pushes Your turn once; for-claude/open/result, a hand unblock, a second settle and an added-ready row do not", async t => {
  const B = await pushBridge(t);
  const agent = b => B.post("/v1/agents", b);
  const add = b => B.post("/v1/todos", {detail: "why + steps", ...b}).then(r => r.body.todo.id);
  assert.equal((await agent({id: "w1", event: "start", label: "Piano build"})).status, 200);
  const mine = await add({title: "Test the Piano build on your phone", blockedBy: ["agent:w1"]});
  await add({title: "Upload it", kind: "for-claude", blockedBy: ["agent:w1"]});
  await add({title: "Decide later", kind: "open", blockedBy: ["agent:w1"]});
  await add({title: "Read the finding", kind: "result", blockedBy: ["agent:w1"]});
  const hand = await add({title: "Unblocked by hand", blockedBy: ["agent:w1"]});
  await add({title: "Ready at once"});
  await B.settle();
  assert.equal(B.F.seen.length, 0, "nothing while the agent runs, nothing for a row added ready");
  assert.equal((await B.post("/v1/todos/" + hand + "/action", {action: "unblock"})).status, 200);
  await B.settle();
  assert.equal(B.F.seen.length, 0, "a hand unblock: he is looking at it");
  await agent({id: "w1", event: "done", state: "done"});
  await fetch(B.base + "/v1/todos");
  await waitFor(() => B.F.seen.length); // the push, not a fixed 300 ms (failed under a loaded full run)
  await B.settle();
  assert.equal(B.F.seen.length, 1, "one push: the for-you row only");
  const j = JSON.parse(B.F.seen[0].body);
  assert.deepEqual([j.aps.alert, j.todo, B.F.seen[0].headers["apns-collapse-id"], j.aps["interruption-level"], j.aps["thread-id"]], [{title: "Your turn", body: "Test the Piano build on your phone"}, mine, "todo-" + mine, "active", "todos"]);
  const stored = JSON.parse(readFileSync(B.file, "utf8")).todos.find(x => x.id === mine);
  assert.ok(stored.pushedAt > 0, "pushedAt stored");
  assert.equal("pushedAt" in (await (await fetch(B.base + "/v1/todos")).json()).todos.find(x => x.id === mine), false, "never served");
  // blocked again and ready again: still once per row
  await agent({id: "w2", event: "start", label: "Second"});
  // (block is a this-Mac action: the test runs on this Mac)
  assert.equal((await B.post("/v1/todos/" + mine + "/action", {action: "block", waitsOn: ["agent:w2"]})).status, 200);
  await agent({id: "w2", event: "done", state: "done"});
  await fetch(B.base + "/v1/todos"); await fetch(B.base + "/v1/todos"); await B.settle();
  assert.equal(B.F.seen.length, 1, "never a second push for the same row");
});

test("bridge O3: with APNs off nothing is pushed and nothing is marked", async t => {
  const B = await pushBridge(t, {key: false});
  await B.post("/v1/agents", {id: "w1", event: "start", label: "x"});
  const id = (await B.post("/v1/todos", {title: "Mine", detail: "why", blockedBy: ["agent:w1"]})).body.todo.id;
  await B.post("/v1/agents", {id: "w1", event: "done", state: "done"});
  await fetch(B.base + "/v1/todos"); await B.settle();
  assert.equal(B.F.seen.length, 0);
  assert.equal(JSON.parse(readFileSync(B.file, "utf8")).todos.find(x => x.id === id).pushedAt, undefined);
});

// ---- #2006 should-fixes 1-3: the badge-only push, no Your turn after his own tap, the badge's to-do count cached
const sleep = ms => new Promise(r => setTimeout(r, ms));
test("apns should-fix 1: notifyBadge sends {aps: {badge}} only, priority 5, every unmuted device; an unchanged number is skipped; inside the gap one trailing push carries the latest count", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  let n = 2;
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}, badge: () => n, badgeGapMs: 300});
  assert.equal(BADGE_GAP_MS, 30000);
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN2, env: "development"});
  p.register({app: "chat", bundleId: "com.j.chat", token: "ef".repeat(32), env: "development", muted: true});
  assert.deepEqual(await p.notifyBadge(), {sent: 2, tried: 2});
  assert.deepEqual(F.seen.map(s => JSON.parse(s.body)), [{aps: {badge: 2}}, {aps: {badge: 2}}], "no alert, no sound, no content-available");
  assert.deepEqual([F.seen[0].headers["apns-priority"], F.seen[0].headers["apns-push-type"], F.seen[0].headers["apns-collapse-id"]], ["5", "alert", "badge"]);
  assert.deepEqual(await p.notifyBadge(), {sent: 0, tried: 0}, "same number: nothing");
  n = 1; assert.deepEqual(await p.notifyBadge(), {sent: 0, tried: 0, later: 2}, "inside the gap: later");
  n = 0; await p.notifyBadge();
  assert.equal(F.seen.length, 2);
  await sleep(450);
  assert.deepEqual(F.seen.slice(2).map(s => JSON.parse(s.body).aps.badge), [0, 0], "one trailing push per device, the latest count");
  await p.notifyNote({id: 1, app: "chat", text: "hi"}); // carries badge 0 too
  await sleep(350);
  assert.deepEqual(await p.notifyBadge(), {sent: 0, tried: 0}, "the alert push already gave each device this number");
  const off = createApns({dir: mkdtempSync(path.join(tmpdir(), "nr-apns-off-")), log: () => {}, badge: () => 1});
  assert.deepEqual(await off.notifyBadge(), {sent: 0, off: true});
});

const badgeOnly = F => F.seen.map(s => JSON.parse(s.body)).filter(j => !j.aps.alert).map(j => j.aps.badge);
const alerts = F => F.seen.map(s => JSON.parse(s.body)).filter(j => j.aps.alert);
test("bridge #2424: an answered card and its routine note leave the badge alone (no badge-only push)", async t => {
  const B = await pushBridge(t, {gap: 100});
  assert.equal((await B.post("/v1/asks", {id: "ask-badge-q02", kind: "question", app: "chat", questions: [{question: "Which?", options: [{label: "A"}, {label: "B"}]}]})).status, 200);
  await waitFor(() => B.F.seen.length);
  assert.equal((await B.post("/v1/asks/ask-badge-q02", {answers: {"Which?": "A"}})).status, 200); // writes a routine "Answered:" note
  await B.settle();
  assert.deepEqual(badgeOnly(B.F), [], "a card answered and its routine note: the number did not change");
  assert.equal((await B.status()).badge, 0);
});

test("bridge should-fix 2: no Your turn for a row his own (paired) app tick or delete made ready; Claude's tick, or a bare x-nr-app header, still pushes", async t => {
  const B = await pushBridge(t, {gap: 100});
  const add = b => B.post("/v1/todos", {detail: "why + steps", kind: "for-claude", ...b}).then(r => r.body.todo.id);
  const APP = {"content-type": "application/json", ...pairedApp(path.dirname(B.file))};
  const a1 = await add({title: "First"}), w1 = await add({title: "Waits on first", kind: "for-you", blockedBy: [String(a1)]});
  const a2 = await add({title: "Second"}), w2 = await add({title: "Waits on second", kind: "for-you", blockedBy: [String(a2)]});
  const a3 = await add({title: "Third"}), w3 = await add({title: "Waits on third", kind: "for-you", blockedBy: [String(a3)]});
  assert.equal((await B.post("/v1/todos/" + a1 + "/action", {action: "done"}, APP)).status, 200);
  assert.equal((await B.post("/v1/todos/" + a2 + "/action", {action: "delete"}, APP)).status, 200);
  await B.settle();
  assert.deepEqual(alerts(B.F), [], "his tick / delete: he is looking at it");
  const rows = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.ok([w1, w2].every(id => !(rows.find(x => x.id === id).waits || []).length), "both are ready");
  assert.equal((await B.post("/v1/todos/" + a3 + "/action", {action: "done"}, {"content-type": "application/json", "x-nr-app": "chat"})).status, 200); // --todo-done from this Mac, a forged app header proves nothing
  await waitFor(() => alerts(B.F).length);
  assert.deepEqual(alerts(B.F).map(j => [j.aps.alert.title, j.todo]), [["Your turn", w3]]);
});

test("bridge should-fix 3: the Lock Screen's to-do count follows the file (an outside edit shows on the next status)", async t => {
  const B = await pushBridge(t);
  await B.post("/v1/todos", {title: "One", detail: "why + steps"});
  assert.equal((await B.status()).activity.forYou, 1);
  assert.equal((await B.status()).activity.forYou, 1, "the cached count");
  const box = JSON.parse(readFileSync(B.file, "utf8"));
  box.todos.push({...box.todos[0], id: 999, title: "Two", rev: ++box.last});
  writeFileSync(B.file, JSON.stringify(box));
  assert.equal((await B.status()).activity.forYou, 2, "a rewritten file is read again");
});

test("bridge code review of should-fix 1: a session's cards closed together send no badge-only push (cards are not on the badge)", async t => {
  const B = await pushBridge(t, {gap: 60000}); // a trailing push would never arrive inside this test
  const LOCAL = {"content-type": "application/json"};
  for (const n of [1, 2, 3]) assert.equal((await B.post("/v1/asks", {id: "ask-badge-g0" + n, kind: "permission", session: "sess-gone-1", tool: "Bash", summary: "ls " + n, app: "chat", hash: "h".repeat(64)})).status, 200);
  await waitFor(() => alerts(B.F).length >= 3);
  assert.deepEqual(alerts(B.F).map(j => j.aps.badge), [0, 0, 0]);
  assert.equal((await B.post("/v1/asks-gone", {session: "sess-gone-1"}, LOCAL)).body.closed.length, 3);
  await B.settle();
  assert.deepEqual(badgeOnly(B.F), [], "the number did not change: nothing sent");
});

test("bridge #2012: a for-you row ticked by its closes-on sends no alert; a row it frees gets its Your turn", async t => {
  const B = await pushBridge(t, {gap: 100});
  assert.equal((await B.post("/v1/agents", {id: "w9", event: "start", label: "Scroll fix"})).status, 200);
  const id = (await B.post("/v1/todos", {title: "Test the scroll fix", detail: "why + steps", closesOn: ["agent:w9:done"]})).body.todo.id;
  const next = (await B.post("/v1/todos", {title: "Then the release", detail: "why + steps", blockedBy: [String(id)]})).body.todo.id;
  assert.equal((await B.status()).activity.forYou, 1);
  assert.equal((await B.post("/v1/agents", {id: "w9", event: "done", state: "done"})).status, 200);
  const rows = (await (await fetch(B.base + "/v1/todos")).json()).todos;
  assert.deepEqual([rows.find(x => x.id === id).done, rows.find(x => x.id === id).doneBy], [true, "auto"]);
  await waitFor(() => alerts(B.F).length);
  await B.settle();
  assert.deepEqual(alerts(B.F).map(j => [j.aps.alert.title, j.todo]), [["Your turn", next]], "only the freed row pushes; the tick itself is silent");
  assert.equal((await B.status()).activity.forYou, 1, "one ticked, one freed");
  assert.equal((await B.post("/v1/agents", {id: "w8", event: "start", label: "Docs"})).status, 200);
  await B.post("/v1/todos/" + next + "/action", {action: "block", closesOn: ["agent:w8:done"]});
  assert.equal((await B.post("/v1/agents", {id: "w8", event: "done", state: "done"})).status, 200);
  await fetch(B.base + "/v1/todos");
  await waitFor(async () => (await B.status()).activity.forYou === 0);
  assert.equal(alerts(B.F).length, 1, "and no alert");
});

// to-do #329 / #337: an app with several bridge profiles registers with each, naming the profile and its label; a device
// on the relay gets the card's buttons that open the app (the answer is signed there, behind Face ID).
test("apns #329: a registration's profile and label ride every push to that device (label = subtitle); others unchanged", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development", profile: "6F1C2D3E-AAAA-BBBB-CCCC-0123456789AB", label: "  Office\nA  "});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN2, env: "development"});
  assert.deepEqual(p.devices().map(d => [d.profile, d.label]), [["6F1C2D3E-AAAA-BBBB-CCCC-0123456789AB", "Office A"], [undefined, undefined]]);
  await p.notifyAsk(card({app: "chat", kind: "permission"}));
  await p.notifyNote({id: 7, app: "chat", text: "hi"});
  await p.notifyTodo({id: 4, title: "Test it"}, ["chat"]);
  const by = tok => F.seen.filter(s => s.headers[":path"].endsWith(tok)).map(s => JSON.parse(s.body));
  const mine = by(TOKEN), other = by(TOKEN2);
  assert.equal(mine.length, 3); assert.equal(other.length, 3);
  assert.ok(mine.every(o => o.aps.alert.subtitle === "Office A" && o.profile === "6F1C2D3E-AAAA-BBBB-CCCC-0123456789AB"));
  assert.ok(other.every(o => !("subtitle" in o.aps.alert) && !("profile" in o)), "a device registered without a profile: the push as before");
  assert.deepEqual(Object.keys(other[0]).sort(), ["app", "aps", "ask"]);
  assert.throws(() => p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, profile: "../x"}), /profile/);
});

test("apns #337: a device on the relay gets NR_ASK_APP on a card; a direct one keeps NR_ASK; a question none", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"}, {relay: true});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN2, env: "development", road: "direct"});
  p.register({app: "chat", bundleId: "com.j.chat", token: "ef".repeat(32), env: "development", road: "relay"});
  assert.deepEqual(p.devices().map(d => d.road), ["relay", undefined, "relay"]);
  await p.notifyAsk(card({id: "ask-p", app: "chat", kind: "permission"}));
  await p.notifyAsk(card({id: "ask-q", app: "chat", kind: "question"}));
  const cat = (tok, id) => F.seen.map(s => ({tok: s.headers[":path"], o: JSON.parse(s.body)})).find(x => x.tok.endsWith(tok) && x.o.ask === id).o.aps.category;
  assert.equal(ASK_APP_CATEGORY, "NR_ASK_APP");
  assert.equal(cat(TOKEN, "ask-p"), "NR_ASK_APP");
  assert.equal(cat(TOKEN2, "ask-p"), "NR_ASK", "one device's category never leaks into another's push");
  assert.equal(cat("ef".repeat(32), "ask-p"), "NR_ASK_APP");
  assert.equal(cat(TOKEN, "ask-q"), undefined);
});

test("apns #4150: a card cut for the phone has no Allow on a relay device's notification, and says why; a direct device keeps both", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"}, {relay: true});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN2, env: "development"});
  const card = (id, cut) => ({id, app: "chat", kind: "permission", tool: "Bash", summary: "ls", what: "Write the tests", expiresAt: Date.now() + 60000, phone: {cut, until: Date.now() + 60000}});
  await p.notifyAsk(card("ask-cut", true)); await p.notifyAsk(card("ask-whole", false));
  const aps = (tok, ask) => F.seen.map(s => ({tok: s.headers[":path"], o: JSON.parse(s.body)})).find(x => x.tok.endsWith(tok) && x.o.ask === ask).o.aps;
  assert.equal(aps(TOKEN, "ask-cut").category, undefined);
  assert.match(aps(TOKEN, "ask-cut").alert.body, /^Write the tests .*too long for the phone: allow it on the Mac$/);
  assert.equal(aps(TOKEN2, "ask-cut").category, "NR_ASK"); assert.doesNotMatch(aps(TOKEN2, "ask-cut").alert.body, /too long/);
  assert.equal(aps(TOKEN, "ask-whole").category, "NR_ASK_APP"); assert.doesNotMatch(aps(TOKEN, "ask-whole").alert.body, /too long/);
});

test("apns #3668: a device whose live Mac is another one (icon: false) gets its pushes without a number, and no number-only push", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}, badge: () => 15});
  const reg = over => p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development", profile: "a1", ...over});
  reg({icon: false});
  assert.equal(p.devices()[0].icon, false);
  await p.notifyNote({id: 1, app: "chat", text: "hi"});
  await p.notifyAsk(card({app: "chat"}));
  await p.notifyTodo({id: 7, title: "x"}, ["chat"]);
  await p.notifyCard({key: "k", title: "x"}, ["chat"]);
  assert.equal(F.seen.length, 4, "the messages themselves still come");
  assert.ok(F.seen.every(s => !("badge" in JSON.parse(s.body).aps)));
  assert.deepEqual(await p.notifyBadge(), {sent: 0, tried: 0});
  reg({}); // live again
  await p.notifyNote({id: 2, app: "chat", text: "hi"});
  assert.equal(JSON.parse(F.seen.at(-1).body).aps.badge, 15);
});

test("apns #329: forget drops the token; registering again without profile clears the old label", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-apns-")), p = createApns({dir});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development", label: "Home", profile: "a1"});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN2, env: "development"});
  assert.equal(p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, forget: true}).forgot, true);
  assert.deepEqual(p.devices().map(d => d.token), [TOKEN2]);
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN2, env: "development", label: "Home"});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN2, env: "development"});
  assert.equal(p.devices()[0].label, undefined);
  const base = {aps: {alert: {title: "t", body: "b"}}, ask: "x"};
  assert.equal(forDevice(base, {}), base);
  assert.deepEqual(forDevice(base, {label: "W"}).aps.alert, {title: "t", body: "b", subtitle: "W"});
  assert.deepEqual(base.aps.alert, {title: "t", body: "b"}, "the shared payload is never changed");
  assert.deepEqual(forDevice({aps: {badge: 2}}, {label: "W", profile: "p"}), {aps: {badge: 2}, profile: "p"}, "a badge-only push gets no alert");
});

test("apns story #392: notifyCard — one push per card to the chat devices, collapse id per card, payload {aps, card}; off = nothing", async t => {
  const {dir} = dirWithKey(), F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir, hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development"});
  p.register({app: "guitar", bundleId: "com.j.guitar", token: TOKEN2, env: "development"});
  assert.deepEqual(await p.notifyCard({key: "story:o/r#9", title: "Metronome", outcome: "failed"}, ["chat"]), {sent: 1, tried: 1});
  const {headers, body} = F.seen[0], j = JSON.parse(body);
  assert.equal(headers["apns-collapse-id"], "card-story_o_r_9");
  assert.deepEqual(j, {aps: {alert: {title: "Work failed", body: "Metronome"}, sound: "default", "thread-id": "work", "interruption-level": "active"}, card: "story:o/r#9"});
  const off = createApns({dir: mkdtempSync(path.join(tmpdir(), "nr-apns-off-")), log: () => {}});
  assert.deepEqual(await off.notifyCard({key: "todo:1", title: "x", outcome: "done"}, ["chat"]), {sent: 0, off: true});
});

test("bridge story #392: a card's agent finishing pushes one 'Work finished'; the switch off pushes none", async t => {
  for (const work of [true, false]) {
    const B = await pushBridge(t, {work});
    await B.post("/v1/agents", {id: "w1", event: "start", label: "Fix the tick"});
    await B.settle();
    assert.equal(B.F.seen.filter(s => JSON.parse(s.body).card).length, 0, "a running agent pushes nothing");
    await B.post("/v1/agents", {id: "w1", event: "done", state: "done"});
    await B.settle(); await B.settle();
    const cards = B.F.seen.map(s => JSON.parse(s.body)).filter(j => j.card);
    assert.deepEqual(cards.map(j => [j.aps.alert.title, j.aps.alert.body]), work ? [["Work finished", "Fix the tick"]] : []);
  }
});
