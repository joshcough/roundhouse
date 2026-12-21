// tests/activity.test.mjs — story #325: the Lock Screen's numbers (bridge/activity.mjs), the Live Activity pushes they
// call for (start, update, end), the widget's background push, the privacy switch (AC4), and a real bridge with a fake
// APNs sending them (AC2, AC5). tests/fixtures/live-activity.json is the contract the app's unit test decodes.
import test from "node:test";
import assert from "node:assert/strict";
import http2 from "node:http2";
import crypto from "node:crypto";
import {mkdtempSync, writeFileSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {activityNow, activityPlan, activityRest, activitySent, activityAps, contentState, widgetPlan, cardTitle, countLine, workingRows,
  ACTIVITY_REFRESH_MS, ACTIVITY_RETRY_MS, ACTIVITY_ROLL_MS, WIDGET_GAP_MS, ATTRIBUTES_TYPE} from "../bridge/activity.mjs";
import {createApns} from "../bridge/apns.mjs";
import {testPort} from "./helpers/port.mjs";
import {healthUp} from "./helpers/bridge-proc.mjs";
import {waitFor} from "./helpers/watcher.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const NOW = 1_800_000_000_000;
const TOKEN = "ab".repeat(32), LA = "cd".repeat(40), START = "ef".repeat(40), LA2 = "12".repeat(40);
let seq = 0;
const worker = (over = {}) => ({id: "w" + ++seq, label: "Fix the build", state: "running", startedAt: NOW - 1000, ...over});
const card = (over = {}) => ({id: "ask-" + ++seq, kind: "permission", status: "open", tool: "Bash", summary: "rm -rf build", expiresAt: NOW + 60000, createdAt: NOW - 500, ...over});

test("activity.mjs is pure: no imports at all", () => {
  const src = readFileSync(new URL("../bridge/activity.mjs", import.meta.url), "utf8");
  assert.equal(/^\s*import\s/m.test(src), false);
});

test("counts: running and waiting workers only; open unexpired cards and questions; for-you apart", () => {
  const s = activityNow({now: NOW, forYou: 4,
    workers: [worker(), worker({state: "waiting"}), worker({state: "paused"}), worker({state: "queued"}), worker({state: "done"}),
      worker({task: {type: "shell"}}), worker({parent: "w1"})],
    asks: [card(), card({kind: "blocked"}), card({kind: "question"}), card({status: "allowed"}), card({expiresAt: NOW - 1})]});
  assert.deepEqual({...s, detail: undefined}, {working: 2, waiting: 3, cards: 2, questions: 1, forYou: 4, detail: undefined});
  assert.equal(workingRows([worker({state: "paused"})]).length, 0, "a paused worker is not running");
  assert.deepEqual(activityNow({now: NOW}), {working: 0, waiting: 0, cards: 0, questions: 0, forYou: 0, detail: null});
});

test("detail: the oldest open card's title (never its command), else up to two working labels", () => {
  const s = activityNow({now: NOW, workers: [worker()], asks: [card({worker: "Ship it", createdAt: NOW - 100}), card({kind: "question", createdAt: NOW - 900})]});
  assert.equal(s.detail, "Claude has a question \u00B7 1 more", "the oldest, and how many more");
  const long = activityNow({now: NOW, asks: [card({worker: "y".repeat(200), createdAt: 1}), card({createdAt: 2}), card({createdAt: 3})]}).detail;
  assert.ok(long.length <= 80); assert.ok(long.endsWith(" \u00B7 2 more"), "a long name is cut, never the count");
  assert.equal(activityNow({now: NOW, asks: [card({worker: "Ship it"})]}).detail, 'Worker "Ship it" needs your OK');
  assert.ok(!activityNow({now: NOW, asks: [card()]}).detail.includes("rm -rf"), "the command never");
  assert.equal(activityNow({now: NOW, workers: [worker({label: "Old", startedAt: 1}), worker({label: "New", startedAt: 3}), worker({label: "Mid", startedAt: 2})]}).detail, "Working: New, Mid");
  assert.equal(activityNow({now: NOW, workers: [worker({label: "x".repeat(200)})]}).detail.length, 80);
  assert.equal(cardTitle({kind: "question", worker: "A"}), 'Worker "A" has a question');
});

test("AC4: the content-state carries the names line only for a device that turned names on", () => {
  const s = activityNow({now: NOW, workers: [worker()]});
  assert.deepEqual(contentState(s, false, NOW), {working: 1, waiting: 0, at: NOW / 1000});
  assert.deepEqual(contentState(s, true, NOW), {working: 1, waiting: 0, at: NOW / 1000, detail: "Working: Fix the build"});
  assert.equal("detail" in activityPlan({on: true, token: LA}, s, {}, NOW).content, false);
  assert.equal("detail" in widgetPlan({widget: true}, s, {}, NOW).payload, false);
  assert.equal(widgetPlan({widget: true, details: true}, s, {}, NOW).payload.detail, "Working: Fix the build");
  // names turned off: an update without them at once
  const on = activityPlan({on: true, token: LA, details: true}, s, {}, NOW), mem = activitySent({}, on, s, NOW);
  assert.equal(activityPlan({on: true, token: LA, details: false}, s, mem, NOW + 1000).event, "update");
  assert.equal(countLine({working: 2, waiting: 1}), "2 working \u00b7 1 needs you");
  assert.equal(countLine({working: 0, waiting: 3}), "3 need you");
});

test("plan: update on a change, quiet when unchanged, a refresh for the stale date, end at zero, once", () => {
  const la = {on: true, token: LA};
  const s1 = activityNow({now: NOW, workers: [worker()]});
  const p1 = activityPlan(la, s1, {}, NOW);
  assert.deepEqual([p1.event, p1.token, p1.priority], ["update", LA, 5]);
  let mem = activitySent({}, p1, s1, NOW);
  assert.equal(activityPlan(la, s1, mem, NOW + 10000), null, "same numbers: quiet");
  assert.equal(activityPlan(la, s1, mem, NOW + ACTIVITY_REFRESH_MS).event, "update", "the stale date moves");
  const s2 = activityNow({now: NOW, workers: [worker()], asks: [card()]});
  const p2 = activityPlan(la, s2, mem, NOW + 20000);
  assert.deepEqual([p2.event, p2.priority, p2.content.waiting], ["update", 10, 1], "more waiting on him: priority 10");
  mem = activitySent(mem, p2, s2, NOW + 20000);
  const s3 = activityNow({now: NOW, workers: [worker(), worker()], asks: [card()]});
  assert.equal(activityPlan(la, s3, mem, NOW + 30000).priority, 5, "a new worker alone: 5");
  const zero = activityNow({now: NOW});
  const pe = activityPlan(la, zero, mem, NOW + 40000);
  assert.deepEqual([pe.event, pe.priority], ["end", 10]);
  mem = activitySent(mem, pe, zero, NOW + 40000);
  assert.equal(activityPlan(la, zero, mem, NOW + 50000), null, "ended once");
  assert.equal(activityPlan({on: false, token: LA}, s1, {}, NOW), null, "switch off: nothing");
  assert.equal(activityPlan(null, s1, {}, NOW), null);
});

test("plan: one push-to-start per run; an ended token is never updated; the 8-hour roll ends and starts again", () => {
  const s = activityNow({now: NOW, workers: [worker()]}), zero = activityNow({now: NOW});
  const p = activityPlan({on: true, start: START}, s, {}, NOW);
  assert.deepEqual([p.event, p.token], ["start", START]);
  let mem = activitySent({}, p, s, NOW);
  assert.equal(activityPlan({on: true, start: START}, s, mem, NOW + 60 * 60 * 1000), null, "no second start while the run goes on");
  assert.equal(activityRest(mem, s), mem);
  mem = activityRest(mem, zero);
  assert.equal(activityPlan({on: true, start: START}, s, mem, NOW + 60 * 60 * 1000).event, "start", "a new run");
  assert.equal(activityPlan({on: true}, s, {}, NOW), null, "no token at all: the app updates it while open");
  const ended = {token: LA, endedToken: LA, event: "end", sig: "x", at: NOW};
  assert.equal(activityPlan({on: true, token: LA, start: START}, s, ended, NOW + 1000).event, "start", "the ended activity is gone: a new one");
  assert.equal(activityPlan({on: true, token: LA2, start: START}, s, ended, NOW + 1000).event, "update", "the new activity's token");
  assert.equal(activityPlan({on: true, token: LA}, s, {failAt: NOW}, NOW + 1000), null, "refused a moment ago");
  assert.equal(activityPlan({on: true, token: LA}, s, {failAt: NOW}, NOW + ACTIVITY_RETRY_MS).event, "update");
  // the roll: an activity pushed to for 7.5 h with work still going
  const la = {on: true, token: LA2, start: START};
  let m = activitySent({startAt: NOW - 1}, activityPlan(la, s, {}, NOW), s, NOW);
  assert.equal(m.since, NOW);
  const roll = activityPlan(la, s, m, NOW + ACTIVITY_ROLL_MS);
  assert.deepEqual([roll.event, roll.roll], ["end", true]);
  m = activitySent(m, roll, s, NOW + ACTIVITY_ROLL_MS);
  assert.equal(activityPlan({on: true, start: START}, s, m, NOW + ACTIVITY_ROLL_MS + 10000).event, "start", "the roll's end allows a new start");
  // a bridge restart forgets its memory; the registration's tokenAt still rolls the activity (code review 3)
  const restarted = activityPlan({on: true, token: LA2, tokenAt: NOW}, s, {}, NOW + ACTIVITY_ROLL_MS);
  assert.deepEqual([restarted.event, restarted.roll], ["end", true]);
  assert.equal(activityPlan({on: true, token: LA2, tokenAt: NOW}, s, {}, NOW + 1000).event, "update", "young: an update");
});

test("aps: start names the attributes type and has a numbers-only alert; end dismisses now; update has a stale date", () => {
  const s = activityNow({now: NOW, workers: [worker()], asks: [card({worker: "Secret label"})]});
  const start = activityAps({event: "start", content: contentState(s, false, NOW)}, NOW);
  assert.equal(start["attributes-type"], ATTRIBUTES_TYPE);
  assert.deepEqual(start.attributes, {});
  assert.deepEqual(start.alert, {title: "Roundhouse", body: "1 working \u00b7 1 needs you"});
  assert.equal("sound" in start, false, "no sound");
  assert.equal(start.timestamp, NOW / 1000);
  assert.equal(start["stale-date"], NOW / 1000 + 15 * 60);
  const end = activityAps({event: "end", content: contentState(activityNow({now: NOW}), false, NOW)}, NOW);
  assert.deepEqual([end.event, end["dismissal-date"], end["stale-date"]], ["end", NOW / 1000, undefined]);
  assert.ok(!JSON.stringify(start).includes("Secret label"));
});

test("contract: tests/fixtures/live-activity.json is what the bridge sends (the app decodes the same file)", () => {
  const s = activityNow({now: NOW, workers: [worker({label: "Piano build"})], asks: [card()]}), zero = activityNow({now: NOW});
  const want = {
    start: activityAps({event: "start", content: contentState(s, false, NOW)}, NOW),
    update: activityAps({event: "update", content: contentState(s, true, NOW)}, NOW),
    end: activityAps({event: "end", content: contentState(zero, false, NOW)}, NOW),
    widget: widgetPlan({widget: true, details: true}, s, {}, NOW).payload};
  const file = new URL("./fixtures/live-activity.json", import.meta.url);
  if (process.env.WRITE_FIXTURES) writeFileSync(file, JSON.stringify(want, null, 1) + "\n");
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), want);
});

test("widget plan: a change goes out, then at most one per 10 min; the numbers then", () => {
  const a = activityNow({now: NOW, workers: [worker()], forYou: 1});
  const w = widgetPlan({widget: true}, a, {}, NOW);
  assert.deepEqual(w.payload, {working: 1, waiting: 0, cards: 0, questions: 0, forYou: 1, at: NOW / 1000});
  const mem = {sig: w.sig, at: NOW};
  assert.equal(widgetPlan({widget: true}, a, mem, NOW + 1000), null, "unchanged");
  const b = activityNow({now: NOW, forYou: 2});
  assert.equal(widgetPlan({widget: true}, b, mem, NOW + 1000), null, "inside the gap");
  assert.equal(widgetPlan({widget: true}, b, mem, NOW + WIDGET_GAP_MS).payload.forYou, 2);
  assert.equal(widgetPlan({on: true}, b, {}, NOW), null, "no widget: nothing");
});

// ---- apns: registration and the pushes against a local HTTP/2 server standing in for Apple

function dirWithKey() {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-la-")), {privateKey} = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"});
  writeFileSync(path.join(dir, "AuthKey_KEY1234567.p8"), privateKey.export({type: "pkcs8", format: "pem"}));
  writeFileSync(path.join(dir, "config.json"), JSON.stringify({keyId: "KEY1234567", teamId: "TEAM123456"}));
  return dir;
}
function fakeApns() {
  const seen = [], server = http2.createServer(), F = {seen, server, status: 200, reason: ""};
  server.on("stream", (stream, headers) => { let body = ""; stream.on("data", c => { body += c; }); stream.on("end", () => { seen.push({headers, body: JSON.parse(body)}); stream.respond({":status": F.status}); stream.end(F.reason ? JSON.stringify({reason: F.reason}) : ""); }); });
  return new Promise(r => server.listen(0, "127.0.0.1", () => r(Object.assign(F, {url: "http://127.0.0.1:" + server.address().port}))));
}
const reg = (la, over = {}) => ({app: "chat", bundleId: "com.j.chat", token: TOKEN, env: "development", la, ...over});

test("apns: register keeps la (switches and hex tokens), refuses a bad token, and a body without la has none", () => {
  const p = createApns({dir: mkdtempSync(path.join(tmpdir(), "nr-la-"))});
  p.register(reg({on: true, details: "yes", widget: true, token: LA.toUpperCase(), start: ""}));
  const first = p.devices()[0].la;
  assert.equal(typeof first.tokenAt, "number", "when the bridge first heard of the activity token");
  assert.deepEqual({...first, tokenAt: 0}, {on: true, details: false, widget: true, token: LA, tokenAt: 0});
  p.register(reg({on: true, details: true, token: LA}));
  assert.equal(p.devices()[0].la.tokenAt, first.tokenAt, "the same token again keeps its stamp");
  assert.throws(() => p.register(reg({on: true, token: "zz"})), /la.token must be a hex token/);
  assert.throws(() => p.register(reg([])), /la must be an object/);
  p.register(reg(undefined));
  assert.equal("la" in p.devices()[0], false);
  assert.equal(p.wantsActivity(), false);
});

test("apns: liveactivity pushes go to the activity token on <bundle>.push-type.liveactivity; the widget's is a background push; a muted device still gets them", async t => {
  const F = await fakeApns(); t.after(() => F.server.close());
  const p = createApns({dir: dirWithKey(), hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register(reg({on: true, widget: true, token: LA}, {muted: true}));
  assert.equal(p.wantsActivity(), true);
  const s = activityNow({now: Date.now(), workers: [worker({startedAt: Date.now()})]});
  assert.deepEqual(await p.notifyActivity(s), {sent: 2, tried: 2});
  const [la, w] = F.seen;
  assert.equal(la.headers[":path"], "/3/device/" + LA);
  assert.deepEqual([la.headers["apns-push-type"], la.headers["apns-topic"], la.headers["apns-priority"]], ["liveactivity", "com.j.chat.push-type.liveactivity", "5"]);
  assert.deepEqual([la.body.aps.event, la.body.aps["content-state"].working, la.body.aps["content-state"].detail], ["update", 1, undefined]);
  assert.equal(w.headers[":path"], "/3/device/" + TOKEN);
  assert.deepEqual([w.headers["apns-push-type"], w.headers["apns-topic"], w.headers["apns-priority"]], ["background", "com.j.chat", "5"]);
  assert.deepEqual([w.body.aps, w.body.activity.working, "detail" in w.body.activity], [{"content-available": 1}, 1, false]);
  assert.deepEqual(await p.notifyActivity(s), {sent: 0, tried: 0}, "unchanged: quiet");
  const end = await p.notifyActivity(activityNow({now: Date.now()}));
  assert.equal(end.sent, 1, "the end (the widget waits out its gap)");
  assert.equal(F.seen[2].body.aps.event, "end");
  assert.equal("token" in p.devices()[0].la, false, "an ended activity's token is dropped");
  assert.equal(p.devices()[0].muted, true);
});

test("apns: a dead activity token is dropped, the device stays; push off sends nothing", async t => {
  const F = await fakeApns(); t.after(() => F.server.close());
  F.status = 410; F.reason = "Unregistered";
  const p = createApns({dir: dirWithKey(), hosts: {development: F.url, production: F.url}, log: () => {}});
  p.register(reg({on: true, token: LA, start: START}));
  await p.notifyActivity(activityNow({now: Date.now(), workers: [worker()]}));
  assert.deepEqual(p.devices()[0].la, {on: true, details: false, widget: false, start: START});
  assert.equal(p.devices().length, 1);
  const off = createApns({dir: mkdtempSync(path.join(tmpdir(), "nr-la-off-"))});
  assert.deepEqual(await off.notifyActivity(activityNow({now: Date.now(), workers: [worker()]})), {sent: 0, off: true});
});

// ---- a real bridge process: GET /v1/status's `activity`, and the tick that pushes it

test("bridge: GET /v1/status counts workers and cards; a registered activity is updated by push and ended at zero", async t => {
  const F = await fakeApns(); t.after(() => F.server.close());
  const {spawn} = await import("node:child_process"), port = testPort(), jobs = tempDir(t, "nr-lab-");
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--no-claude", "--port", String(port), "--jobs-dir", jobs],
    {stdio: "ignore", env: {...process.env, BRIDGE_APNS_DIR: dirWithKey(), BRIDGE_APNS_TEST_HOST: F.url, BRIDGE_ACTIVITY_TICK_MS: "200"}});
  stopFirst(t, child);
  const base = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  await healthUp(base);
  const post = (p, b, h = H) => fetch(base + p, {method: "POST", headers: h, body: JSON.stringify(b)}).then(async r => ({status: r.status, body: await r.json()}));
  const status = async () => (await (await fetch(base + "/v1/status?app=chat")).json()).activity;
  assert.deepEqual(await status(), {working: 0, waiting: 0, cards: 0, questions: 0, forYou: 0, detail: null});
  // the worker first: a tick between the two would see nobody working, end the activity and drop its token
  assert.equal((await post("/v1/agents", {id: "w1", event: "start", label: "Piano build"})).status, 200);
  assert.equal((await post("/v1/apns/register", reg({on: true, token: LA}), {"x-nr-app": "chat"})).status, 200);
  const a = await status();
  assert.deepEqual([a.working, a.waiting, a.detail], [1, 0, "Working: Piano build"]);
  const isUpdate = s => s.body.aps && s.body.aps.event === "update";
  await waitFor(() => F.seen.some(isUpdate));
  const u = F.seen.find(isUpdate);
  assert.deepEqual([u.headers["apns-push-type"], u.body.aps["content-state"].working], ["liveactivity", 1]);
  assert.equal("detail" in u.body.aps["content-state"], false, "names are off for this device");
  assert.equal((await post("/v1/agents", {id: "w1", event: "done", state: "done"})).status, 200);
  assert.equal((await status()).working, 0);
  await waitFor(() => F.seen.some(s => s.body.aps && s.body.aps.event === "end"));
});
