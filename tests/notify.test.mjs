// tests/notify.test.mjs — one notice when an agent finishes or a card opens (bridge/notify.mjs, board/static/notify.js):
// to a board tab that long-polls GET /v1/board/notices, else the Mac's own notification. The Mac one is always the fake
// runner (tests/helpers/fake-confirm.mjs logs its two arguments): no test pops a real notification.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdtempSync, rmSync, readFileSync, existsSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {notifySetting, notifyChanges, notifyKey, agentNotice, cardNotice, notifyArgv, NOTIFY_SCRIPT, notifierChoice, noticeUrl, NOTIFY_CLICK_WARNING} from "../bridge/notify.mjs";
import {BOARD_ROUTES, BOARD_FILES} from "../bridge/board.mjs";
import {STATIC} from "../board/tools/stamp.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {pairedApp} from "./helpers/app-key.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FAKE = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const local = {"content-type": "application/json"};

function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = http.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t, args, env) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-notify-"));
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", ...(args || ["--mac-notify", "on"])],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_MAC_NOTIFY: "", BRIDGE_MAC_NOTIFY_RUNNER: FAKE, FAKE_CONFIRM_LOG: path.join(dir, "notes.jsonl"), NR_TEST_PROFILE: "{}", ...(env || {})}, stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => { child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, dir, out: () => out};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async p => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1];
    return b.req("GET", p, {"x-board-key": b.key, "sec-fetch-site": "same-origin"});
  };
  b.agent = body => b.req("POST", "/v1/agents", local, body);
  b.notes = () => { const f = path.join(dir, "notes.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []; };
  return b;
}
const waitFor = async (f, ms = 3000) => { for (let i = 0; i < ms / 50 && !f(); i++) await sleep(50); return f(); };

test("notify.mjs: the setting, the diff (seeded, once, top-level only, no stopped, no correction, aka folded, young), the words, the script never holds the text", () => {
  for (const v of ["on", "1", " TRUE "]) assert.equal(notifySetting(v), "on");
  for (const v of ["off", "0", "no"]) assert.equal(notifySetting(v), "off");
  for (const v of [undefined, "", "maybe"]) assert.equal(notifySetting(v), null);
  const now = 1e12;
  const row = (id, state, extra) => ({id, state, label: id, ...extra});
  // first look seeds, fires nothing (a restart never replays)
  let r = notifyChanges(null, [row("a", "done"), row("b", "running")], now);
  assert.deepEqual(r.fire, []);
  r = notifyChanges(r.seen, [row("a", "done"), row("b", "done")], now);
  assert.deepEqual(r.fire.map(a => a.id), ["b"]);
  r = notifyChanges(r.seen, [row("a", "done"), row("b", "done")], now);
  assert.deepEqual(r.fire, [], "once");
  r = notifyChanges(r.seen, [row("a", "done"), row("b", "failed")], now);
  assert.deepEqual(r.fire, [], "a done -> failed correction does not notify again");
  r = notifyChanges(r.seen, [row("c", "running"), row("d", "running", {parent: "x"}), row("e", "running")], now);
  r = notifyChanges(r.seen, [row("c", "failed"), row("d", "done", {parent: "x"}), row("e", "stopped")], now);
  assert.deepEqual(r.fire.map(a => a.id), ["c"], "a helper (parent) and a stopped row do not notify");
  // first seen already finished: only if just now
  r = notifyChanges(r.seen, [row("f", "done", {finishedAt: now - 1000}), row("g", "done", {finishedAt: now - 10 * 60000})], now);
  assert.deepEqual(r.fire.map(a => a.id), ["f"]);
  // a hand row folds in the finished automatic row (--agent-link): no second notice
  r = notifyChanges(null, [row("hand", "running"), row("auto1", "running")], now);
  r = notifyChanges(r.seen, [row("hand", "running"), row("auto1", "done")], now);
  assert.deepEqual(r.fire.map(a => a.id), ["auto1"]);
  r = notifyChanges(r.seen, [row("hand", "done", {aka: "auto1"})], now);
  assert.deepEqual(r.fire, [], "the linked row is the same agent");
  assert.equal(notifyKey(row("x", "waiting")), "");
  // words
  const n = agentNotice({id: "w1", state: "done", label: "Fix\u0007 the \"tuner\"", report: "\nAll green.\nmore"});
  assert.deepEqual(n, {kind: "done", agent: "w1", title: "Agent done", body: "Fix the \"tuner\": All green."});
  assert.equal(agentNotice({id: "w2", state: "failed", label: "x", act: {text: "spawn failed"}}).body, "x: spawn failed");
  assert.equal(cardNotice({kind: "question", summary: "Which one?", agent_id: "a9"}).title, "Claude has a question");
  assert.equal(cardNotice({kind: "permission", what: "Run rm", agent_type: "builder"}).body, "builder: Run rm");
  assert.equal(cardNotice({kind: "permission", what: "Run rm", agent_type: "general-purpose", worker: "Fix the build"}).body, 'Worker "Fix the build": Run rm');
  // osascript: the text only as run arguments, after "--" (a label starting with - is never an option)
  const evil = "-e \" & (do shell script \"touch /tmp/x\") & \"";
  const [cmd, args] = notifyArgv(evil, "Agent done");
  assert.equal(cmd, "osascript");
  const at = args.indexOf("--");
  assert.ok(at > 0 && args[at + 1] === evil.trim() && args[at + 2] === "Agent done");
  assert.ok(!args.slice(0, at).some(a => a.includes("shell")), "the script never holds the text");
  assert.ok(NOTIFY_SCRIPT.join("\n").includes("display notification (item 1 of argv) with title (item 2 of argv)"));
  // wiring: route, file, build list
  assert.ok(BOARD_ROUTES.has("GET /v1/board/notices"));
  assert.equal(BOARD_FILES["/board/notify.js"][0], "notify.js");
  assert.ok(STATIC.includes("notify.js"));
  const html = readFileSync(new URL("../bridge/board/index.html", import.meta.url), "utf8");
  assert.ok(html.indexOf('src="notify.js"') > 0 && html.indexOf('src="notify.js"') < html.indexOf('src="board.js"'), "notify.js runs before board.js removes the key");
});

test("no board tab: a finished agent pops ONE Mac notification (fake); done again, a helper, a stopped row: none", async t => {
  const b = await bridge(t);
  assert.equal((await b.agent({id: "w1", event: "start", label: "Fix the tuner"})).status, 200);
  assert.equal((await b.agent({id: "w1", event: "done", report: "All green."})).status, 200);
  assert.ok(await waitFor(() => b.notes().length === 1), b.out());
  assert.deepEqual(b.notes()[0], {text: "Fix the tuner: All green.", title: "Agent done"});
  await b.agent({id: "w1", event: "done", report: "again"});
  await b.agent({id: "w2", event: "start", label: "x"}); await b.agent({id: "w2", event: "done", state: "stopped"});
  await sleep(400);
  assert.equal(b.notes().length, 1, b.out());
  // a question card: a notice too
  assert.equal((await b.req("POST", "/v1/asks", local, {id: "q-notify-0001", kind: "question", session: "s1", questions: [{question: "Which tuner?", options: [{label: "A"}, {label: "B"}]}]})).status, 200);
  assert.ok(await waitFor(() => b.notes().length === 2), b.out());
  assert.deepEqual(b.notes()[1], {text: "Which tuner?", title: "Claude has a question"});
});

test("a board tab long-polling: the notice goes to it, not the Mac; a fresh tab sees nothing old; the notices route is the board's only", async t => {
  const b = await bridge(t, ["--mac-notify", "on"], {BRIDGE_NOTICE_ACK_MS: "800"});
  assert.equal((await b.req("GET", "/v1/board/notices")).status, 403, "not without the board key");
  await b.agent({id: "w1", event: "start", label: "Fix the tuner"});
  const head = (await b.keyed("/v1/board/notices")).json;
  assert.equal(head.last, 0); assert.deepEqual(head.notices, []); assert.ok(head.boot);
  const held = b.keyed(`/v1/board/notices?since=0&boot=${head.boot}&wait=5`);
  await sleep(200);
  await b.agent({id: "w1", event: "done", report: "All green."});
  const got = (await held).json;
  assert.equal(got.notices.length, 1, JSON.stringify(got));
  assert.deepEqual({...got.notices[0], at: 0}, {n: 1, at: 0, kind: "done", agent: "w1", title: "Agent done", body: "Fix the tuner: All green."});
  const next = b.keyed(`/v1/board/notices?since=1&boot=${got.boot}&ack=1&wait=2`); // the ack: the tab showed #1
  await sleep(1200);
  assert.deepEqual(b.notes(), [], "never both: the Mac shows nothing");
  assert.deepEqual((await next).json.notices, []);
  // a cursor from another start: the head only, no replay
  const other = (await b.keyed(`/v1/board/notices?since=0&boot=older&wait=1`)).json;
  assert.deepEqual(other.notices, []); assert.equal(other.last, 1);
});

test("a paired app long-polling: it takes the notice and acks it, so the Mac shows nothing; no ack: the Mac shows it", async t => {
  const b = await bridge(t, ["--mac-notify", "on", "--board-page", "off"], {BRIDGE_NOTICE_ACK_MS: "700"});
  const APP = pairedApp(path.join(b.dir, "jobs", "state"));
  const app = p => b.req("GET", p, APP);
  assert.equal((await b.req("GET", "/v1/board/notices")).status, 403, "neither the board key nor an app");
  assert.equal((await b.req("GET", "/v1/board/notices", {"x-nr-app": "chat", "x-nr-device": "ipad-1"})).status, 403, "an app's headers without its key: never a taker");
  await b.agent({id: "w1", event: "start", label: "Fix the tuner"});
  await b.agent({id: "w2", event: "start", label: "Tidy"});
  const head = (await app("/v1/board/notices")).json;
  assert.equal(head.last, 0); assert.ok(head.boot);
  const held = app(`/v1/board/notices?since=0&boot=${head.boot}&wait=5`);
  await sleep(200);
  await b.agent({id: "w1", event: "done", report: "All green."});
  const got = (await held).json;
  assert.equal(got.notices.length, 1, JSON.stringify(got));
  assert.equal(got.notices[0].body, "Fix the tuner: All green.");
  const next = app(`/v1/board/notices?since=1&boot=${got.boot}&ack=1&wait=3`); // the app showed #1
  await sleep(1100);
  assert.deepEqual(b.notes(), [], "never both: the app showed it, the Mac shows nothing");
  await b.agent({id: "w2", event: "done", state: "failed"}); // the held poll takes #2; the app never acks it
  assert.equal((await next).json.notices.length, 1);
  assert.ok(await waitFor(() => b.notes().length === 1), b.out());
  assert.equal(b.notes()[0].title, "Agent failed");
});

test("a board tab and the Mac app both polling: only the tab gets the notice (never twice on this Mac); one hanging up keeps the other's presence", async t => {
  const b = await bridge(t, ["--mac-notify", "on"], {BRIDGE_NOTICE_ACK_MS: "700"});
  const APP = pairedApp(path.join(b.dir, "jobs", "state"), {device: "mac-1"});
  const app = p => b.req("GET", p, APP);
  await b.agent({id: "w1", event: "start", label: "Fix the tuner"});
  await b.agent({id: "w2", event: "start", label: "Tidy"});
  const head = (await b.keyed("/v1/board/notices")).json;
  const tab = b.keyed(`/v1/board/notices?since=0&boot=${head.boot}&wait=5`);
  const mac = app(`/v1/board/notices?since=0&boot=${head.boot}&wait=5`);
  await sleep(200);
  await b.agent({id: "w1", event: "done", report: "All green."});
  assert.equal((await tab).json.notices.length, 1);
  const m = (await mac).json;
  assert.deepEqual(m.notices, [], "the Mac app is told none while a board tab takes them");
  assert.equal(m.last, 1, "its cursor still moves");
  // two held polls; one hangs up: the other still takes the next notice (no Mac banner)
  const tab2 = b.keyed(`/v1/board/notices?since=1&boot=${head.boot}&ack=1&wait=5`);
  const ac = new AbortController();
  const gone = fetch(`http://127.0.0.1:${b.port}/v1/board/notices?since=1&boot=${head.boot}&wait=5`, {headers: APP, signal: ac.signal}).catch(() => null);
  await sleep(200); ac.abort(); await gone; await sleep(100);
  await b.agent({id: "w2", event: "done", report: "ok"});
  assert.equal((await tab2).json.notices.length, 1);
  await b.keyed(`/v1/board/notices?since=2&boot=${head.boot}&ack=2`);
  await sleep(1000);
  assert.deepEqual(b.notes(), [], "never both");
});

test("a board tab that takes a notice but never comes back (frozen, closed): the Mac shows it after the ack time", async t => {
  const b = await bridge(t, ["--mac-notify", "on"], {BRIDGE_NOTICE_ACK_MS: "500"});
  await b.agent({id: "w1", event: "start", label: "Fix the tuner"});
  const head = (await b.keyed("/v1/board/notices")).json;
  const held = b.keyed(`/v1/board/notices?since=0&boot=${head.boot}&wait=5`);
  await sleep(200);
  await b.agent({id: "w1", event: "done", state: "failed"});
  assert.equal((await held).json.notices.length, 1);
  assert.ok(await waitFor(() => b.notes().length === 1), b.out());
  assert.equal(b.notes()[0].title, "Agent failed");
});

test("a tab that polls past a notice without showing it (its Notification failed, a fresh cursor): the Mac shows it", async t => {
  const b = await bridge(t, ["--mac-notify", "on"], {BRIDGE_NOTICE_ACK_MS: "600"});
  await b.agent({id: "w1", event: "start", label: "Fix the tuner"});
  const head = (await b.keyed("/v1/board/notices")).json;
  const held = b.keyed(`/v1/board/notices?since=0&boot=${head.boot}&wait=5`);
  await sleep(200);
  await b.agent({id: "w1", event: "done"});
  assert.equal((await held).json.notices.length, 1);
  const next = b.keyed(`/v1/board/notices?since=1&boot=${head.boot}&ack=0&wait=2`);
  assert.ok(await waitFor(() => b.notes().length === 1), b.out());
  await next;
});

test("--mac-notify off: no board tab, nothing shown, the log says why", async t => {
  const b = await bridge(t, ["--mac-notify", "off"]);
  await b.agent({id: "w1", event: "start", label: "x"}); await b.agent({id: "w1", event: "done"});
  await sleep(400);
  assert.deepEqual(b.notes(), []);
  assert.match(b.out(), /not shown \(no board tab, --mac-notify off\)/);
});

test("a worker's JSON final becomes one short human line (notice, push note, hand report, cut-off JSON), never braces", async () => {
  const {noteAlert} = await import("../bridge/apns.mjs");
  const worker = {status: "done", question: "", default: "", proof: "gate green\n12 tests pass", commits: ["a1b2c3d roundhouse"], branch: "readable-done",
    change: "Agent-done notices now show a short line instead of the worker's JSON. The full report stays on the card.", not_done: "", handoff: []};
  const pretty = JSON.stringify(worker, null, 2);
  for (const report of [pretty, JSON.stringify(worker), "Report:\n```json\n" + pretty + "\n```"]) {
    const n = agentNotice({id: "w1", label: "donenote", state: "done", report});
    assert.equal(n.body, "donenote finished: Agent-done notices now show a short line instead of the worker's JSON.");
    assert.ok(!/[{}"]/.test(n.body) && n.body.length <= 200);
  }
  assert.equal(agentNotice({id: "w1", label: "x", state: "done", report: JSON.stringify({status: "needs-decision", question: "Which port? Pick one.", change: ""})}).body, "x needs a decision: Which port?");
  assert.equal(agentNotice({id: "w1", label: "x", state: "done", report: pretty.slice(0, 40)}).body, "x finished", "cut-off JSON: no braces");
  assert.equal(agentNotice({id: "w1", label: "x", state: "done", report: "Fixed the toast. More words follow here."}).body, "x: Fixed the toast.");
  assert.equal(agentNotice({id: "w1", label: "x", state: "done", report: "A".repeat(500)}).body.length <= 125, true);
  assert.equal(agentNotice({id: "w1", label: "x", state: "done"}).body, "x finished");
  assert.equal(noteAlert({text: pretty}).body, "Agent-done notices now show a short line instead of the worker's JSON.".replace(/^/, "finished: "));
});

test("the banner program: terminal-notifier owns the click and opens the board at the row; else osascript", () => {
  const yes = (...hit) => p => hit.includes(p);
  assert.equal(notifierChoice(["/a", "/b"], yes("/b/terminal-notifier")), "terminal-notifier");
  assert.equal(notifierChoice(["/a", "/b"], yes()), "osascript");
  const url = noticeUrl("http://127.0.0.1:8788/", {agent: "w!1"});
  assert.equal(url, "http://127.0.0.1:8788/board/#row-agent-w_1");
  assert.equal(noticeUrl("http://127.0.0.1:8788", {ask: "7"}), "http://127.0.0.1:8788/board/#row-ask-7");
  assert.equal(noticeUrl("http://127.0.0.1:8788", {}), "http://127.0.0.1:8788/board/");
  const [cmd, args] = notifyArgv("Body text", "Agent done", "", url, "terminal-notifier");
  assert.equal(cmd, "terminal-notifier");
  assert.deepEqual(args, ["-title", "Agent done", "-message", "Body text", "-open", url, "-group", "roundhouse-bridge"]);
  assert.equal(notifyArgv("b", "t", "", url, "osascript")[0], "osascript");
  assert.equal(notifyArgv("b", "t", "", "", "terminal-notifier")[0], "osascript", "no URL: nothing to open");
  assert.equal(notifyArgv("b", "t", "", "file:///etc/passwd", "terminal-notifier")[0], "osascript", "only http(s) is ever opened");
  assert.match(NOTIFY_CLICK_WARNING, /Script Editor.*brew install terminal-notifier/);
  // a fake terminal-notifier on PATH is found and gets the argument contract
  const dir = mkdtempSync(path.join(tmpdir(), "tn-"));
  writeFileSync(path.join(dir, "terminal-notifier"), "#!/bin/sh\n", {mode: 0o755});
  assert.equal(notifierChoice([dir]), "terminal-notifier");
  assert.equal(notifierChoice([path.join(dir, "none")]), "osascript");
});
