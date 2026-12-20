// tests/jira.test.mjs — the web board's Jira lane (docs/plans/2026-12-10-jira.md): bridge/jira.mjs (bounds, refusals,
// keep-on-error, last/unchanged), the CLI's --jira-sync-file / --jira-clear and /v1/jira on a real bridge (this Mac
// writes, a web page and the board key may only read).
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {mkdtempSync, rmSync, writeFileSync, readFileSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {jiraParse, jiraSync, jiraView, jiraLoad, jiraSave, jiraText, JIRA_LISTS_MAX, JIRA_ROWS_MAX} from "../bridge/jira.mjs";
import {jiraArgs} from "../bridge/server.mjs";
import {boardRouteOk} from "../bridge/board.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const row = (n, extra = {}) => ({key: "ABC-" + n, summary: "Ticket " + n, status: "To Do", cat: "new", assignee: "Sam", type: "Story", url: "https://acme.atlassian.net/browse/ABC-" + n, ...extra});
const snap = lists => ({host: "acme.atlassian.net", lists});

test("jiraSync: a snapshot replaces the last, last moves only on a real change, at and checkedAt are the bridge's", () => {
  const box = {last: 0, lists: []};
  assert.equal(jiraSync(box, snap([{name: "Ready", jql: "status = Ready", rows: [row(1), row(2)], at: 5, total: 9}]), 100), true);
  assert.equal(box.last, 1); assert.equal(box.checkedAt, 100);
  assert.deepEqual(box.lists[0], {name: "Ready", jql: "status = Ready", rows: [row(1), row(2)], total: 9, at: 100});
  assert.equal(jiraSync(box, snap([{name: "Ready", jql: "status = Ready", rows: [row(1), row(2)], total: 9}]), 200), false, "the same lists: no change");
  assert.equal(box.last, 1); assert.equal(box.checkedAt, 200);
  assert.equal(jiraSync(box, snap([{name: "Ready", jql: "status = Ready", rows: [row(2)], more: true}, {name: "Sprint", jql: "sprint in openSprints()", group: "status", rows: []}]), 300), true);
  assert.equal(box.last, 2);
  assert.deepEqual(box.lists.map(l => [l.name, l.rows.length, l.more, l.group]), [["Ready", 1, true, undefined], ["Sprint", 0, undefined, "status"]]);
  assert.deepEqual(jiraView(box, "2"), {last: 2, unchanged: true, checkedAt: 300});
  assert.equal(jiraView(box, "1").configured, true);
  assert.deepEqual(jiraView(null, null), {configured: false, last: 0});
});

test("jiraSync: a failed list keeps its old rows (same name and jql) and shows the error; a changed jql keeps nothing", () => {
  const box = {last: 0, lists: []};
  jiraSync(box, snap([{name: "Ready", jql: "status = Ready", rows: [row(1)], total: 4}]), 10);
  jiraSync(box, snap([{name: "Ready", jql: "status = Ready", error: "HTTP 503: down"}]), 20);
  assert.deepEqual(box.lists[0], {name: "Ready", jql: "status = Ready", rows: [row(1)], total: 4, at: 10, error: "HTTP 503: down"});
  jiraSync(box, snap([{name: "Ready", jql: "status = Done", error: "HTTP 400: bad jql"}]), 30);
  assert.deepEqual(box.lists[0].rows, [], "a new query's error does not show the old query's rows");
  const other = {last: 0, lists: []};
  jiraSync(other, snap([{name: "Ready", jql: "status = Ready", rows: [row(1)]}]), 1);
  jiraSync(other, {host: "other.atlassian.net", lists: [{name: "Ready", jql: "status = Ready", error: "x"}]}, 2);
  assert.deepEqual(other.lists[0].rows, [], "another host's rows are never kept");
});

test("jiraParse: bounds and refusals name the list and row; nothing is half-applied", () => {
  const box = {last: 0, lists: []};
  jiraSync(box, snap([{name: "Ready", jql: "status = Ready", rows: [row(1)]}]), 1);
  const before = JSON.stringify(box);
  const bad = [
    [null, /a Jira sync/], [{host: "a b", lists: []}, /host/], [{host: "acme.atlassian.net"}, /lists is a list/],
    [snap(Array.from({length: JIRA_LISTS_MAX + 1}, (_, i) => ({name: "L" + i, jql: "x", rows: []}))), /at most 20 lists/],
    [snap([{name: "", jql: "x", rows: []}]), /list 1: needs a name/],
    [snap([{name: "A", jql: "x", rows: []}, {name: "A", jql: "y", rows: []}]), /list 2: .*used twice/],
    [snap([{name: "A", jql: "", rows: []}]), /jql/], [snap([{name: "A", jql: "x".repeat(1001), rows: []}]), /jql/],
    [snap([{name: "A", jql: "x", group: "assignee", rows: []}]), /group/],
    [snap([{name: "A", jql: "x"}]), /rows is a list/],
    [snap([{name: "A", jql: "x", rows: Array.from({length: JIRA_ROWS_MAX + 1}, (_, i) => row(i + 1))}]), /at most 200 rows/],
    [snap([{name: "A", jql: "x", rows: [row(1, {key: "abc-1"})]}]), /list 1: row 1: key/],
    [snap([{name: "A", jql: "x", rows: [row(1), row(1)]}]), /row 2: ABC-1 is listed twice/],
    [snap([{name: "A", jql: "x", rows: [row(1, {summary: "  "})]}]), /summary/],
    [snap([{name: "A", jql: "x", rows: [row(1, {cat: "blocked"})]}]), /cat/],
    [snap([{name: "A", jql: "x", rows: [row(1, {url: "javascript:alert(1)"})]}]), /url/],
    [snap([{name: "A", jql: "x", rows: [row(1, {url: "https://u:p@evil.example/x"})]}]), /url/],
    [snap([{name: "A", jql: "x", rows: [row(1)], total: -1}]), /total/],
  ];
  for (const [body, rx] of bad) assert.throws(() => jiraSync(box, body, 2), e => e.code === 400 && rx.test(e.message), JSON.stringify(body).slice(0, 100));
  assert.equal(JSON.stringify(box), before);
  const long = jiraParse(snap([{name: "N".repeat(80), jql: "x", rows: [row(1, {summary: "s".repeat(400), status: "t".repeat(100), assignee: "\u0000a\nb"})], error: ""}]));
  assert.equal(long.lists[0].name.length, 60); assert.equal(long.lists[0].rows[0].summary.length, 300); assert.equal(long.lists[0].rows[0].status.length, 80);
  assert.equal(jiraParse(snap([{name: "A", jql: "x", error: "e".repeat(500)}])).lists[0].error.length, 200);
});

// ---- story #363 (docs/plans/2026-12-21-jira-graph.md): a row's blocks links and parent, for the Jira tab's graph
const link = (key, rel = "blocks", extra = {}) => ({key, rel, summary: "Linked " + key, status: "To Do", cat: "new", ...extra});

test("jira links: checked, kept with the row, repeated ones once; none sent, no links key; a links change moves last", () => {
  const box = {last: 0, lists: []};
  jiraSync(box, snap([{name: "A", jql: "x", rows: [row(1, {links: [link("ABC-2"), link("OPS-7", "blockedBy", {cat: "done", status: "Done"}), link("ABC-9", "parent", {summary: ""}), link("ABC-2")]}), row(2)]}]), 1);
  assert.deepEqual(box.lists[0].rows[0].links, [link("ABC-2"), link("OPS-7", "blockedBy", {cat: "done", status: "Done"}), link("ABC-9", "parent", {summary: "ABC-9"})], "no summary: the key");
  assert.equal("links" in box.lists[0].rows[1], false);
  jiraSync(box, snap([{name: "A", jql: "x", rows: [row(1, {links: [link("ABC-1")]})]}]), 1);
  assert.equal("links" in box.lists[0].rows[0], false, "a link to itself is dropped");
  jiraSync(box, snap([{name: "A", jql: "x", rows: [row(1, {links: [link("ABC-2")]}), row(2)]}]), 1);
  const last = box.last;
  assert.equal(jiraSync(box, snap([{name: "A", jql: "x", rows: [row(1), row(2)]}]), 2), true, "links gone is a change");
  assert.equal(box.last, last + 1);
});

test("jira links: a bad link refuses the post, naming the list, row and link", () => {
  const box = {last: 0, lists: []};
  const bad = [
    [{links: [link("nope")]}, /list 1: row 1: link 1: key is like ABC-123/],
    [{links: [link("ABC-2", "relates")]}, /rel is blocks, blockedBy or parent/],
    [{links: [link("ABC-2", "blocks", {cat: "weird"})]}, /link 1: cat is/],
    [{links: Array.from({length: 11}, (_, i) => link("ABC-" + (i + 10)))}, /links is a list of at most 10/],
    [{links: "ABC-2"}, /links is a list/],
  ];
  for (const [extra, rx] of bad) assert.throws(() => jiraSync(box, snap([{name: "A", jql: "x", rows: [row(1, extra)]}]), 1), rx, JSON.stringify(extra).slice(0, 60));
  assert.equal(box.last, 0);
});

test("jira links: the board's fixture is what the bridge serves for the hand-written Jira answer (poll → bridge → board)", async () => {
  const {jiraIssue} = await import("../tools/todo-sources-poll.mjs");
  const fx = JSON.parse(readFileSync(new URL("./fixtures/jira-graph/search.json", import.meta.url), "utf8"));
  const rows = fx.issues.map(x => jiraIssue({host: "acme.atlassian.net"}, x));
  const box = {last: 0, lists: []};
  jiraSync(box, {host: "acme.atlassian.net", lists: [{name: "Rate limiting", jql: "project = ABC AND statusCategory != Done", rows: rows.slice(0, 3)}, {name: "Epics and bugs", jql: "project = ABC AND type in (Epic, Bug)", rows: rows.slice(3)}]}, 1796855055315);
  const board = JSON.parse(readFileSync(new URL("../board/test/fixtures/jira-graph.json", import.meta.url), "utf8"));
  assert.deepEqual(JSON.parse(JSON.stringify(jiraView(box))), board, "board/test/fixtures/jira-graph.json is out of date: rebuild it from tests/fixtures/jira-graph/search.json");
});

test("jira.mjs is pure: node:fs and node:path only", () => {
  const src = readFileSync(new URL("../bridge/jira.mjs", import.meta.url), "utf8");
  assert.deepEqual(src.split("\n").filter(l => /^import /.test(l)), ['import fs from "node:fs";', 'import path from "node:path";']);
});

test("jiraLoad / jiraSave: mode 600, a file that does not parse reads as not configured", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-jira-")), f = path.join(dir, "jira.json");
  assert.equal(jiraLoad(f), null);
  const box = {last: 0, lists: []}; jiraSync(box, snap([{name: "A", jql: "x", rows: [row(1)]}]), 1); jiraSave(f, box);
  assert.equal(statSync(f).mode & 0o777, 0o600);
  assert.deepEqual(jiraLoad(f).lists[0].rows, [row(1)]);
  writeFileSync(f, "{nope");
  assert.equal(jiraView(jiraLoad(f)).configured, false);
  assert.match(jiraView(jiraLoad(f)).error, /does not parse/);
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

test("--jira-sync-file / --jira-clear parse; the board may read /v1/jira and never write it; jiraText", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-jira-")), f = path.join(dir, "l.json");
  writeFileSync(f, JSON.stringify(snap([{name: "A", jql: "x", rows: []}])));
  assert.deepEqual(jiraArgs(["--jira-sync-file", f], "--jira-sync-file"), {method: "POST", path: "/v1/jira", body: snap([{name: "A", jql: "x", rows: []}])});
  assert.deepEqual(jiraArgs(["--jira-clear"], "--jira-clear"), {method: "POST", path: "/v1/jira", body: {clear: true}});
  writeFileSync(f, "[]");
  assert.throws(() => jiraArgs(["--jira-sync-file", f], "--jira-sync-file"), /must hold/);
  assert.throws(() => jiraArgs(["--jira-sync-file"], "--jira-sync-file"), /needs a file/);
  assert.ok(boardRouteOk("GET", "/v1/jira")); assert.ok(!boardRouteOk("POST", "/v1/jira"));
  assert.equal(jiraText({lists: [{name: "A", rows: [1, 2]}, {name: "B", rows: [], error: "HTTP 500"}]}), "jira: A 2, B 0 (not updated: HTTP 500)");
  rmSync(dir, {recursive: true, force: true, maxRetries: 10});
});

// ---------------------------------------------------------------- a real bridge
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function bridge(t) {
  const dir = tempDir(t, "nr-jira-");
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  return {port, dir, out: () => out};
}
function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(data != null ? {"content-type": "application/json", "content-length": Buffer.byteLength(data)} : {}), ...(headers || {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
const cli = (port, ...a) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, ...a, "--port", String(port)], {env: {...process.env, NR_TEST_PROFILE: "{}"}, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { out += d; });
  c.on("exit", code => resolve({code, out}));
});

test("bridge: --jira-sync-file stores a snapshot; GET /v1/jira serves it and ?since; a web page's POST and a keyed board POST are refused; --jira-clear", async t => {
  const B = await bridge(t);
  assert.deepEqual((await raw(B.port, "GET", "/v1/jira")).json, {configured: false, last: 0}, "no Jira: not configured");
  const dir = tempDir(t, "nr-jira-");
  const f = path.join(dir, "l.json");
  writeFileSync(f, JSON.stringify(snap([{name: "Ready", jql: "status = Ready", rows: [row(1, {summary: "<b>$(whoami)</b>"})]}, {name: "Broken", jql: "x", error: "HTTP 400: no"}])));
  const r = await cli(B.port, "--jira-sync-file", f);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /jira: Ready 1, Broken 0 \(not updated: HTTP 400: no\)/);
  const g = (await raw(B.port, "GET", "/v1/jira")).json;
  assert.equal(g.configured, true); assert.equal(g.host, "acme.atlassian.net");
  assert.equal(g.lists[0].rows[0].summary, "<b>$(whoami)</b>", "Jira text is data, stored as sent");
  assert.deepEqual((await raw(B.port, "GET", "/v1/jira?since=" + g.last)).json.unchanged, true);
  assert.equal(statSync(path.join(B.dir, "jobs", "state", "jira.json")).mode & 0o777, 0o600);
  assert.doesNotMatch(B.out(), /whoami|Ticket/, "the log has counts only, never Jira text");
  const web = await raw(B.port, "POST", "/v1/jira", {origin: "https://evil.example"}, snap([]));
  assert.equal(web.status, 403);
  const page = await raw(B.port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  assert.ok(key, "the board page has its key");
  {
    const keyedGet = await raw(B.port, "GET", "/v1/jira", {"x-board-key": key, "sec-fetch-site": "same-origin"});
    assert.equal(keyedGet.status, 200, keyedGet.text); assert.equal(keyedGet.json.lists.length, 2);
    const keyedPost = await raw(B.port, "POST", "/v1/jira", {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + B.port}, snap([]));
    assert.equal(keyedPost.status, 403);
  }
  assert.equal((await raw(B.port, "POST", "/v1/jira", {}, {host: "acme.atlassian.net", lists: [{name: "A", jql: "x", rows: [{key: "nope"}]}]})).status, 400);
  assert.equal((await raw(B.port, "GET", "/v1/jira")).json.lists.length, 2, "a refused post changes nothing");
  const c = await cli(B.port, "--jira-clear");
  assert.equal(c.code, 0, c.out);
  const cleared = (await raw(B.port, "GET", "/v1/jira")).json;
  assert.equal(cleared.configured, false);
  assert.ok(cleared.last > g.last, "a clear moves last on, never back");
  assert.equal((await cli(B.port, "--jira-sync-file", f)).code, 0);
  const again = (await raw(B.port, "GET", "/v1/jira?since=" + g.last)).json;
  assert.equal(again.configured, true, "a board holding the old last gets the new snapshot, not unchanged");
  assert.ok(again.last > cleared.last);
  const u = await cli(B.port, "--jira-nope");
  assert.equal(u.code, 2); assert.match(u.out, /unknown command --jira-nope/);
});
