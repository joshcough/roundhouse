// tests/notices.test.mjs — notices (to-do #309): GET /v1/status `notices`, the one list of what is wrong or worth knowing
// (bridge/served.mjs noticesOf), which the board draws in its header instead of a bar each. The pure parts here; a real
// bridge on a free high port for what the route serves (the not-listening window shortened by env).
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {noticesOf, noticeClock, usageWarningText, pctText, groupedText, APPROVALS_OFF_TEXT, NOTICE_LEVELS, NOTICE_ACTIONS, aiText} from "../bridge/served.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

test("noticesOf: nothing when all is well; Claude not running or not listening is a warning; approvals off and the relay's 95% are errors, first", () => {
  assert.deepEqual(noticesOf({aiState: "live"}), []);
  assert.deepEqual(noticesOf({aiState: "busy"}), [], "busy is only the dot's label: it comes and goes with every turn");
  assert.deepEqual(noticesOf({aiState: "offline"}), [{id: "ai-offline", level: "warning", text: aiText("offline").warning}]);
  assert.deepEqual(noticesOf({aiState: "deaf"}).map(n => n.id), ["ai-deaf"]);
  const w = {notListening: true, notice: "Claude isn't listening: no watcher has run since 9:41 PM.", downSince: 1234};
  assert.deepEqual(noticesOf({aiState: "deaf", watcher: w}), [{id: "not-listening", level: "warning", text: w.notice, since: 1234}], "one notice, the watcher's words, not two");
  assert.deepEqual(noticesOf({aiState: "dreaming"}).map(n => [n.id, n.level]), [["ai-unknown", "warning"]]);
  const all = noticesOf({aiState: "offline", approvalsOffRefusal: true, usage: {today: 96000, limit: 100000, level: "error"}});
  assert.deepEqual(all.map(n => [n.id, n.level]), [["approvals-off", "error"], ["relay-budget", "error"], ["ai-offline", "warning"]]);
  assert.equal(all[0].text, APPROVALS_OFF_TEXT);
  assert.deepEqual(all[1].action, {kind: "settings", label: "Settings"});
  for (const n of all) { assert.ok(NOTICE_LEVELS.includes(n.level)); if (n.action) assert.ok(NOTICE_ACTIONS.includes(n.action.kind)); }
});

test("the relay budget: a warning from 80%, an error from 95%, by the fuller of the two limits; the meter's own words", () => {
  assert.equal(usageWarningText({today: 79000, limit: 100000, level: "ok"}), null);
  assert.equal(usageWarningText(null), null);
  assert.equal(noticesOf({usage: {today: 81234, limit: 100000, level: "warn"}})[0].text, "The relay has used 81.2% of Cloudflare's free 100,000 requests for today. The count resets at 00:00 UTC.");
  assert.match(usageWarningText({today: 10, limit: 100000, durableObjects: 95000, level: "error"}), /^The relay has used 95% of .* stop until 00:00 UTC; prompts stay on the Mac\.$/);
  assert.equal(noticesOf({usage: {today: 81234, limit: 100000, level: "warn"}})[0].level, "warning");
  assert.deepEqual([pctText(81.24), pctText(80), pctText(99.96), groupedText(1234567), groupedText(100)], ["81.2", "80", "100", "1,234,567", "100"]);
});

test("noticeClock: a notice keeps the time it was first served; one that goes and comes back starts again; its own since wins", () => {
  const stamp = noticeClock(), a = {id: "a", level: "warning", text: "A"}, b = {id: "b", level: "error", text: "B", since: 7};
  assert.deepEqual(stamp([a, b], 100).map(n => n.since), [100, 7]);
  assert.deepEqual(stamp([a, b], 200).map(n => n.since), [100, 7]);
  assert.deepEqual(stamp([b], 300).map(n => n.since), [7]);
  assert.deepEqual(stamp([a], 400).map(n => n.since), [400]);
});

test("GET /v1/status serves notices: Claude not running, then not listening once an AI registers with no watcher, then none while a watcher polls", async t => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-notices-"));
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 10}));
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_WATCH_ALIVE_MS: "1500", BRIDGE_NOT_LISTENING_MS: "700"}});
  const B = "http://127.0.0.1:" + port, get = p => fetch(B + p).then(r => r.json());
  let st = await get("/v1/status");
  assert.deepEqual(st.notices.map(n => n.id), ["ai-offline"]);
  const since = st.notices[0].since;
  assert.ok(since > 0 && since <= Date.now());
  await sleep(50);
  assert.equal((await get("/v1/status")).notices[0].since, since, "the same notice keeps its time across polls");
  await fetch(B + "/v1/ai-session", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({session: "sess-notice-1", terminal: "tab-1", pid: process.pid})});
  await sleep(900);
  st = await get("/v1/status");
  assert.deepEqual(st.notices.map(n => [n.id, n.level]), [["not-listening", "warning"]], JSON.stringify(st.notices));
  assert.equal(st.notices[0].text, st.watcher.notice);
  assert.equal(st.notices[0].since, st.watcher.downSince);
  await get("/v1/terminal?since=0&app=chat&ear=1");
  assert.deepEqual((await get("/v1/status")).notices, [], "a watcher polled: nothing to say");
});
