// tests/bridge-reports.test.mjs — the bridge handles a clean worker report itself (to-do #1049, bridge/reports.mjs): a
// clean report gives one chat note built from its proof and a For Claude row for not_done, with 0 coordinator wakes; a
// status other than done, a question, an unsigned UI review, a handoff for the user, a failed or mismatched merge or check,
// and a report with no proof each wake it once (one REPORT row). Last: real throwaway bridges with a fake gh, and the
// self-update after a merge to the bridge's own repo, which kills the bridge's whole process group as launchd would.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {writeFileSync, readFileSync, symlinkSync, existsSync, chmodSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {reportTriage, reportVerify, reportChange, reportNote, notDoneRow, queueSettled, nothingLeft, repoOfRemote, reportHandled} from "../bridge/reports.mjs";
import {proofRefusal} from "../bridge/proof-note.mjs";
import {formatRows, wakes} from "../tools/ear-core.mjs";
import {startBridgeProc, RUN_BRIDGE_PROFILE} from "./helpers/bridge-proc.mjs";
import {readState} from "./helpers/read-state.mjs";
import {tempDir} from "./helpers/temp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), TOOLS = path.join(HERE, "..", "tools");
const URL1 = "https://github.com/o/r/pull/1";
const clean = (over = {}) => ({status: "done", proof: "bridge-reports.test.mjs 9 of 9 pass", summary: "the bridge closes clean reports", commits: ["c1aaaaa r"], branch: "r:b1", change: URL1, not_done: "the docs page is not updated", ...over});
const row = (over = {}) => ({id: "w1", label: "Bridge handles reports", brief: "Steps:\n1. build", result: clean(), ...over});
const pr = (over = {}) => ({url: URL1, repo: "o/r", state: "MERGED", headRefName: "b1", commits: [{oid: "c1aaaaa0000"}], mergeCommit: {oid: "m1"}, ...over});

test("triage: a clean report needs no one; each judgment case is named", () => {
  assert.deepEqual(reportTriage(row()), []);
  assert.match(reportTriage(row({result: clean({status: "blocked"})})).join(), /status blocked/);
  assert.match(reportTriage(row({result: clean({question: "Which name?"})})).join(), /asks a question/);
  assert.match(reportTriage(row({result: clean({handoff: [{who: "Dana", what: "re-review"}]})})).join(), /handoff for a person/);
  assert.match(reportTriage(row({result: clean({handoff: [{who: "the user", what: "install it"}]})})).join(), /handoff for the user/);
  assert.deepEqual(reportTriage(row({result: clean({handoff: [{who: "coordinator", what: "start the next one"}]})})), [], "work for the AI is a For Claude row, no wake");
  assert.match(reportTriage(row({result: clean({proof: ""})})).join(), /no proof/);
  assert.match(reportTriage(row({result: null})).join(), /no JSON result block/);
  assert.match(reportTriage(row({brief: "Story: o/r#3\nSteps:\n1. x"})).join(), /Story job/);
  const ui = row({brief: "Steps...\nUI review: a fresh reviewer walks it"});
  assert.match(reportTriage(ui).join(), /reviewer has not signed off/);
  assert.deepEqual(reportTriage(ui, {entry: {signoff: {ok: true}}}), []);
  assert.match(reportTriage(ui, {entry: {signoff: {ok: false}}}).join(), /not signed off/);
});

test("verify: merged with its commits and branch; queued waits; mismatches, closed, red and unqueued wake", () => {
  assert.deepEqual(reportVerify(clean(), pr(), null), {state: "merged", sha: "m1"});
  assert.deepEqual(reportVerify(clean(), pr({state: "OPEN"}), {status: "queued", state: "waiting"}), {state: "wait"});
  assert.match(reportVerify(clean(), pr({state: "OPEN"}), null).why, /open and not in the merge queue/);
  assert.match(reportVerify(clean(), pr({state: "OPEN"}), {status: "queued", state: "red", url: URL1, why: "test"}).why, /check failed/);
  assert.match(reportVerify(clean(), pr({state: "CLOSED"}), null).why, /closed without a merge/);
  assert.match(reportVerify(clean({commits: ["deadbee r"]}), pr(), null).why, /deadbee is not on/);
  assert.deepEqual(reportVerify(clean({commits: ["c1aaaaa r", "beefbee other-repo"]}), pr(), null).state, "merged", "another repo's commit is not this PR's");
  assert.match(reportVerify(clean({branch: "r:other"}), pr(), null).why, /branch other/);
  assert.equal(queueSettled({status: "merged"}).state, "merged");
  assert.equal(queueSettled({status: "queued", state: "waiting"}), null);
  assert.match(queueSettled({status: "queued", state: "conflict", url: URL1}).why, /conflicts/);
  assert.deepEqual(reportChange(row({result: clean({change: ""})}), [{key: "o/r#4", url: "https://github.com/o/r/pull/4", agent: "w1"}]).ref.key, "o/r#4", "queued with --agent: found without change");
  assert.match(reportChange(row({result: clean({change: "shop!41"})})).why, /not a GitHub pull request/);
  assert.equal(reportChange(row({result: clean({change: ""})}), []), null);
});

test("the note: at most 4 short lines, no URLs; proof rule passes; names the not_done row", () => {
  const n = reportNote(row(), {todo: 12});
  assert.equal(proofRefusal(n), "");
  assert.equal(n, "Finished: Bridge handles reports. the bridge closes clean reports.\nProved by: bridge-reports.test.mjs 9 of 9 pass\nFor you: nothing\nLeft: the docs page is not updated (to-do #12)");
  const long = reportNote(row({result: clean({summary: "**Changed** the finish note. " + "More detail about it. ".repeat(40) + URL1, proof: "**Tests:** " + "all pass ".repeat(60) + URL1 + " " + URL1, not_done: "none"})}));
  assert.ok(long.split("\n").length <= 4 && long.length < 400, long);
  assert.doesNotMatch(long, /https?:|\*\*/);
  assert.match(long, /^Finished: Bridge handles reports\. Changed the finish note\.\n/);
  const nd = reportNote(row({result: clean({status: "needs-decision", question: "Keep the old name?", default: "keep", not_done: ""})}));
  assert.match(nd, /^For you: decide: Keep the old name\?$/m);
  assert.match(reportNote(row({result: clean({handoff: [{who: "the user", what: "install it on the iPad"}], not_done: ""})})), /^For you: install it on the iPad$/m);
  const bare = reportNote(row({result: {status: "done", proof: "", not_done: ""}}));
  assert.equal(bare, "Finished: Bridge handles reports.\nProved by: nothing recorded\nFor you: nothing");
  assert.match(notDoneRow(row()).title, /^Left from Bridge handles reports: the docs page/);
  for (const s of ["", "none", "Nothing.", "n/a", "-"]) { assert.ok(nothingLeft(s), s); assert.equal(notDoneRow(row({result: clean({not_done: s})})), null); }
  assert.equal(repoOfRemote("git@github.com:joshcough/roundhouse.git"), "joshcough/roundhouse");
  assert.equal(repoOfRemote("https://github.com/o/r"), "o/r");
  assert.equal(reportHandled({id: "x"}), true); assert.equal(reportHandled({id: "x", parent: "w"}), false, "a helper's report goes to its worker");
});

test("the watcher: a REPORT row is a wake and says what to decide", () => {
  const m = {id: 4, app: "chat", kind: "report", text: 'agent w1 "X": status blocked. Read its report and decide.'};
  assert.ok(wakes(m));
  assert.match(formatRows([m])[0], /^REPORT #4 \[chat\] \(the bridge's, not from the user\): agent w1 "X": status blocked/);
});

// ---- real throwaway bridges with a fake gh
const FAKE_GH = `import fs from "node:fs";
const f = process.env.FAKE_GH_FILE, prs = JSON.parse(fs.readFileSync(f, "utf8")), a = process.argv.slice(2);
fs.appendFileSync(f + ".calls", a.join(" ") + "\\n");
const key = a[a.indexOf("-R") + 1] + "#" + a[2], p = prs[key];
const out = (s, code = 0) => { process.stdout.write(s); process.exit(code); }, err = s => { process.stderr.write(s); process.exit(1); };
if (a[0] === "pr" && a[1] === "view") p ? out(JSON.stringify(p.view)) : err("no pull requests found");
if (a[0] === "pr" && a[1] === "checks") out(JSON.stringify(p.checks));
if (a[0] === "run" && a[1] === "view") out("x\\nFAIL 1");
if (a[0] === "pr" && a[1] === "merge") { p.view.state = "MERGED"; p.view.mergeCommit = {oid: "m" + a[2]}; fs.writeFileSync(f, JSON.stringify(prs)); out(""); }
err("unknown");
`;
const GREEN = [{name: "test", bucket: "pass", link: ""}];
const RED = [{name: "test", bucket: "fail", link: "https://github.com/o/r/actions/runs/11/job/22"}];
function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, path: p, method, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}
// Waits for the event itself, with no time limit: these waits used to give a bridge pass 15 s, and a slow runner needs
// longer with nothing wrong (to-do #3984). It fails when the thing can no longer happen (the bridge B is gone); a wait
// that hangs says each minute what it waits for.
const gone = B => B.child.exitCode !== null || B.child.signalCode !== null;
const until = async (what, fn, B = null) => {
  const name = () => typeof what === "function" ? what() : what;
  for (let said = Date.now(); ;) {
    const dead = !!B && gone(B), v = await fn(); // asked before fn, so what it wrote just before it went still counts
    if (v) return v;
    if (dead) throw new Error("the bridge exited, so this never happens: " + name());
    if (Date.now() - said >= 60000) { said = Date.now(); console.error("still waiting for " + name().split("\n")[0]); }
    await new Promise(r => setTimeout(r, 100));
  }
};
const view = (n, over = {}) => ({number: n, url: `https://github.com/o/r/pull/${n}`, title: "Change " + n, state: "OPEN", isDraft: false, labels: [], headRefName: "b" + n, headRefOid: "h" + n, mergeable: "MERGEABLE", commits: [{oid: `c${n}aaaa0000`}], ...over});

async function bridge(t, {dir, tools, prs, env = {}}) {
  const ghFile = path.join(tools, "prs.json"), ghScript = path.join(tools, "fake-gh.mjs");
  if (!existsSync(ghScript)) { writeFileSync(ghScript, FAKE_GH); symlinkSync(path.join(TOOLS, "merge-queue.mjs"), path.join(tools, "merge-queue.mjs")); }
  if (prs) writeFileSync(ghFile, JSON.stringify(prs));
  const e = {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools + "/", BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh"), MERGE_QUEUE_GH: ghScript, FAKE_GH_FILE: ghFile, BRIDGE_SELF_REPO: "o/self", BRIDGE_SELF_UPDATE: "off", ...env};
  const B = await startBridgeProc(t, {script: RUN_BRIDGE_PROFILE, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: e});
  const st = path.join(dir, "jobs", "state");
  const cli = (...a) => spawnSync(process.execPath, [path.join(TOOLS, "bridge.mjs"), "--port", String(B.port), ...a], {encoding: "utf8", env: {...process.env, ...e}});
  const ev = async body => { const r = await raw(B.port, "POST", "/v1/agents/auto", {}, body); assert.equal(r.status, 200, r.text); };
  // a worker as the hook reports it: the spawn (its brief), the background launch, its start, its delivered hand-back
  const worker = async (id, result, brief = "Steps:\n1. build\nTick: node /x/bridge.mjs --agent-step --self <n>") => {
    await ev({event: "spawn", session: "s1", toolUseId: "tu_" + id, description: "Job " + id, agentType: "general-purpose", prompt: brief});
    await ev({event: "launched", agentId: id, toolUseId: "tu_" + id, status: "async_launched"});
    await ev({event: "start", session: "s1", agentId: id, agentType: "general-purpose"});
    await ev({event: "handback", agentId: id, phase: "post", text: "report\n" + JSON.stringify(result), result});
  };
  const read = f => readState(path.join(st, f)); // waits out a file the bridge is in the middle of writing
  const handled = id => ((read("reports.json") || {agents: {}}).agents || {})[id];
  // the bridge records a report before it answers the hand-back, and ends every check it starts (done, wait or woken)
  const settled = id => { assert.ok(handled(id), id + ": the bridge took no note of its report\n" + B.out()); return until(() => id + " handled\n" + B.out(), () => { const h = handled(id); return h && h.state !== "checking" ? h : null; }, B); };
  const terms = () => ((read("terminal.json") || {}).msgs || []);
  const notes = () => ((read("inbox.json") || {}).notes || []).filter(n => n.from === "bridge");
  const page = await raw(B.port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const mergeState = () => ((read("watchers-state.json") || {watchers: {}}).watchers || {}).merge || {};
  const runMerge = async () => { const at0 = mergeState().at || 0; const r = await raw(B.port, "POST", "/v1/watchers/merge/run", {"x-board-key": key, "sec-fetch-site": "same-origin"}, {}); assert.equal(r.status, 200, r.text); const done = await until(() => "merge pass\n" + B.out(), () => { const w = mergeState(); return w.at > at0 && !w.pid ? w : null; }, B); assert.ok(!done.error, "merge pass: " + done.error + "\n" + B.out()); return done; };
  const todos = async () => (await raw(B.port, "GET", "/v1/todos?all=1")).json.todos || [];
  return {B, st, cli, worker, handled, settled, terms, notes, runMerge, todos, ghFile};
}
const wakeRows = (terms, id) => terms.filter(m => m.kind === "report" && m.text.includes(`agent ${id} `));

test("readState waits out a writer stopped between truncating a file and writing it; no file is null; a broken one is named", async t => {
  const f = path.join(tempDir(t, "rh-rs-"), "terminal.json");
  assert.equal(readState(f), null);
  writeFileSync(f, '{"msgs": [1]}');
  const child = spawn(process.execPath, ["-e", `const fs = require("fs"), fd = fs.openSync(process.argv[1], "w"); console.log("torn"); setTimeout(() => fs.writeSync(fd, '{"msgs": [1, 2]}'), 300);`, f], {stdio: ["ignore", "pipe", "inherit"]});
  await new Promise(r => child.stdout.once("data", r));
  assert.deepEqual(readState(f), {msgs: [1, 2]});
  writeFileSync(f, '{"msgs": [');
  assert.throws(() => readState(f, {tries: 3}), /terminal\.json never became whole JSON/);
});

test("bridge: a clean report is handled with 0 wakes (one note, the not_done row); each judgment case wakes the coordinator once", async t => {
  const dir = tempDir(t, "rh-rpb-"), tools = tempDir(t, "rh-rpt-");
  const prs = {"o/r#1": {view: view(1), checks: GREEN}, "o/r#2": {view: view(2, {state: "MERGED", mergeCommit: {oid: "m2"}})},
    "o/r#3": {view: view(3), checks: GREEN}, "o/r#4": {view: view(4, {state: "MERGED", mergeCommit: {oid: "m4"}})}, "o/r#5": {view: view(5), checks: RED},
    "o/r#6": {view: view(6, {state: "CLOSED"})}, "o/r#7": {view: view(7)}};
  const b = await bridge(t, {dir, tools, prs});
  const ok = (n, over = {}) => ({status: "done", proof: `suite ${n}: 12 of 12 pass`, summary: "change " + n, commits: [`c${n}aaaa r`], branch: "r:b" + n, change: `https://github.com/o/r/pull/${n}`, not_done: "", ...over});

  // clean, queued: waits for the merge queue with no wake and no note, then one note and the not_done row
  assert.equal(b.cli("--merge-queue", "https://github.com/o/r/pull/1", "--agent", "wclean").status, 0);
  await b.worker("wclean", ok(1, {not_done: "the docs page is not updated"}));
  assert.equal((await b.settled("wclean")).state, "wait");
  assert.equal(b.notes().length, 0);
  await b.runMerge();
  const h = await b.settled("wclean");
  assert.equal(h.state, "done", b.B.out());
  const [note] = b.notes();
  assert.ok(note, b.B.out()); assert.equal(b.notes().length, 1);
  assert.equal(proofRefusal(note.text), "");
  assert.match(note.text, /^Proved by: suite 1: 12 of 12 pass$/m);
  const left = (await b.todos()).find(x => /^Left from Job wclean: the docs page/.test(x.title));
  assert.ok(left && left.kind === "for-claude" && !left.done, (await b.todos()).map(x => x.title).join("\n"));
  assert.match(note.text, new RegExp(`to-do #${left.id}`)); assert.equal(h.todo, left.id);
  // already merged: handled at once
  await b.worker("wmerged", ok(2));
  assert.equal((await b.settled("wmerged")).state, "done");
  assert.equal(b.notes().length, 2);
  assert.equal(b.terms().filter(wakes).length, 0, "0 wakes for clean reports: " + JSON.stringify(b.terms()));
  assert.equal(b.terms().filter(m => m.kind === "report" || m.kind === "merge").length, 0, "no REPORT row, no MERGE QUEUE line: " + JSON.stringify(b.terms()));

  // each judgment case: one REPORT row, no note
  const cases = [
    ["wblocked", ok(2, {status: "blocked"}), /status blocked/],
    ["wquestion", ok(2, {status: "needs-decision", question: "Which name?", default: "the short one"}), /asks a question/],
    ["whandoff", ok(2, {handoff: [{who: "Dana", what: "re-review the copy"}]}), /handoff for a person/],
    ["wnoproof", ok(2, {proof: ""}), /no proof/],
    ["wmismatch", ok(4, {commits: ["deadbee r"]}), /deadbee is not on/],
    ["wclosed", ok(6), /closed without a merge/],
    ["wunqueued", ok(7), /open and not in the merge queue/],
  ];
  for (const [id, res, why] of cases) {
    await b.worker(id, res);
    assert.equal((await b.settled(id)).state, "woken", id);
    const w = wakeRows(b.terms(), id);
    assert.equal(w.length, 1, id + ": " + JSON.stringify(b.terms())); assert.match(w[0].text, why, id);
  }
  // an unsigned UI job, and a queued PR whose check goes red
  assert.equal(b.cli("--merge-queue", "o/r#3", "--agent", "wui").status, 0);
  await b.worker("wui", ok(3), "Steps:\n1. build\nUI review: a fresh reviewer walks it\nTick: node /x/bridge.mjs --agent-step --self <n>");
  assert.equal((await b.settled("wui")).state, "woken");
  assert.match(wakeRows(b.terms(), "wui")[0].text, /reviewer has not signed off/);
  assert.equal(b.cli("--merge-queue", "o/r#5", "--agent", "wred").status, 0);
  await b.worker("wred", ok(5));
  assert.equal((await b.settled("wred")).state, "wait");
  await b.runMerge();
  assert.equal((await b.settled("wred")).state, "woken", b.B.out());
  assert.match(wakeRows(b.terms(), "wred")[0].text, /check failed on https:\/\/github\.com\/o\/r\/pull\/5/);
  assert.match(wakeRows(b.terms(), "wred")[0].text, /\nLog tail of the first failing run \(test\), read once by the merge queue; no gh call needed:\nx\nFAIL 1$/, "the queue's log tail rides on the REPORT line (to-do #1354)");
  assert.equal(b.notes().length, 2, "no note for any judgment case");
  assert.equal(b.terms().filter(m => m.kind === "report").length, cases.length + 2, "one wake each");
});

test("bridge: the hand-back gate sends a fixable done report back to its worker (at most twice), never a helper's or a clean one", async t => {
  const dir = tempDir(t, "rh-hbb-"), tools = tempDir(t, "rh-hbt-");
  const b = await bridge(t, {dir, tools, prs: {}});
  const check = async body => { const r = await raw(b.B.port, "POST", "/v1/handback-check", {}, body); assert.equal(r.status, 200, r.text); return r.json; };
  const start = async (id, brief, extra = {}) => {
    const ev = async body => assert.equal((await raw(b.B.port, "POST", "/v1/agents/auto", {}, body)).status, 200);
    await ev({event: "spawn", session: "s1", toolUseId: "tu_" + id, description: "Job " + id, agentType: "general-purpose", prompt: brief, ...extra});
    await ev({event: "launched", agentId: id, toolUseId: "tu_" + id, status: "async_launched"});
    await ev({event: "start", session: "s1", agentId: id, agentType: "general-purpose"});
  };
  const ok = {status: "done", proof: "suite 3 of 3 pass", summary: "x", change: "https://github.com/o/r/pull/3"};
  await start("wui", "Steps:\n1. build\nUI review: a fresh reviewer walks it\nTick: node /x/bridge.mjs --agent-step --self <n>");
  assert.match((await check({agentId: "wui", result: ok})).deny, /^Not delivered yet: .*UI reviewer has not signed off/);
  assert.match((await check({agentId: "wui", result: ok})).deny, /UI reviewer/);
  assert.deepEqual(await check({agentId: "wui", result: ok}), {}, "the third goes through: the REPORT wake decides");
  await start("wplain", "Steps:\n1. build\nTick: node /x/bridge.mjs --agent-step --self <n>");
  assert.deepEqual(await check({agentId: "wplain", result: ok}), {});
  assert.match((await check({agentId: "wplain", problem: "the report has no JSON result block (text only)"})).deny, /no usable result block/);
  assert.match((await check({agentId: "wplain", result: {...ok, change: "the PR I opened"}})).deny, /change must be a change id/);
  await start("whelper", "Review it", {parent: "wplain"});
  assert.deepEqual(await check({agentId: "whelper", problem: "text only"}), {}, "a helper reports to its worker");
  assert.deepEqual(await check({agentId: "nobody", problem: "x"}), {});
  assert.equal((await raw(b.B.port, "POST", "/v1/handback-check", {}, {})).status, 400);
});

test("bridge: after a merge to its own repo the bridge updates itself detached, after the note; a launchd-style group kill does not stop the update; the next bridge checks it runs the merge", async t => {
  const dir = tempDir(t, "rh-rps-"), tools = tempDir(t, "rh-rpu-");
  // a throwaway checkout (BRIDGE_SELF_GIT_DIR): the bridge "runs" commit P; the PR merged as M on top of it; the update
  // checks M out, so the next bridge runs M (no dependence on this checkout's history: CI clones one commit deep)
  const repo = tempDir(t, "rh-rpg-"), g = (...a) => { const r = spawnSync("git", ["-C", repo, ...a], {encoding: "utf8"}); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  g("init", "-q"); g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "P"); const P = g("rev-parse", "HEAD");
  g("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "M"); const head = g("rev-parse", "HEAD");
  g("checkout", "-q", P);
  const marker = path.join(tools, "updated"), script = path.join(tools, "update.sh"), scriptPid = marker + ".pid", killed = marker + ".killed";
  // kills the bridge's whole process group (what launchctl kickstart -k does to a job), then writes the marker: the
  // marker exists only if this script outlived the bridge it was started by
  // (node does the kill: dash, the CI's /bin/sh, refuses "kill -9 -- -<pgid>", so the group lived on there)
  // its pid first, so the test sees it die without a marker; the marker is moved into place, never read half written
  writeFileSync(script, `#!/bin/sh\necho $$ > "${scriptPid}.tmp" && mv "${scriptPid}.tmp" "${scriptPid}"\nsleep 0.3\n"${process.execPath}" -e 'process.kill(-Number(process.env.ROUNDHOUSE_BRIDGE_PID), "SIGKILL")' && touch "${killed}"\nsleep 1\ngit -C "${repo}" checkout -q "$ROUNDHOUSE_SELF_UPDATE_SHA"\necho "$ROUNDHOUSE_SELF_UPDATE_SHA" > "${marker}.tmp" && mv "${marker}.tmp" "${marker}"\n`); chmodSync(script, 0o755);
  const prs = {"o/self#9": {view: {...view(9), url: "https://github.com/o/self/pull/9", state: "MERGED", mergeCommit: {oid: head}, commits: [{oid: "c9aaaa0000"}]}}};
  const b = await bridge(t, {dir, tools, prs, env: {BRIDGE_SELF_UPDATE: script, BRIDGE_SELF_GIT_DIR: repo}});
  await b.worker("wself", {status: "done", proof: "the suite: 40 of 40 pass", commits: ["c9aaaa self"], change: "https://github.com/o/self/pull/9"});
  assert.equal((await b.settled("wself")).state, "done", b.B.out());
  // the bridge records the pending update and starts the script in the same turn as "done": once it answers again (or is
  // gone, killed by that script) both have happened
  await raw(b.B.port, "GET", "/board/").catch(() => {});
  assert.ok(readState(path.join(b.st, "self-update.json"))?.pending, "no self-update was started\n" + b.B.out());
  const alive = () => { try { process.kill(Number(readFileSync(scriptPid, "utf8")), 0); return true; } catch (e) { return e.code === "ENOENT"; } }; // no pid file yet: still coming
  await until(() => "the update ran\n" + b.B.out(), () => !alive() || existsSync(marker));
  assert.ok(existsSync(marker), "the update script died before it finished (did the group kill take it?)\n" + b.B.out());
  assert.equal(readFileSync(marker, "utf8").trim(), head);
  assert.ok(existsSync(killed), "the script could not kill the bridge's group");
  await until("the bridge is gone", () => gone(b.B)); // the group kill took the bridge
  const inbox = JSON.parse(readFileSync(path.join(b.st, "inbox.json"), "utf8")).notes.filter(n => n.from === "bridge");
  assert.equal(inbox.length, 1, "the note was written before the restart"); assert.match(inbox[0].text, /^Finished: /);
  assert.equal(JSON.parse(readFileSync(path.join(b.st, "self-update.json"), "utf8")).pending.sha, head);
  // the next bridge on the same state: runs the merge commit, says so in its log, and clears the pending update
  const b2 = await bridge(t, {dir, tools, env: {BRIDGE_SELF_UPDATE: script, BRIDGE_SELF_GIT_DIR: repo}});
  assert.match(b2.B.out(), /self-update: runs [0-9a-f]{12}/); // checked before the banner bridge() waited for
  const su = JSON.parse(readFileSync(path.join(b.st, "self-update.json"), "utf8"));
  assert.equal(su.pending, undefined); assert.equal(su.last.ok, true); assert.equal(su.last.sha, head);
  assert.equal(b2.terms().filter(m => m.kind === "report").length, 0);
});
