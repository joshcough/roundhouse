// tests/merge-queue.test.mjs — the merge queue and the warm waits (to-do #1042). A worker pushes, opens its PR, queues it
// and stops; the bridge's "merge" watcher (tools/merge-queue.mjs) squash-merges on green, files a For Claude row on red,
// holds drafts and wip / do-not-merge labels, keeps a UI job open until its reviewer signs off (msg #1142), and a repo
// whose merges are by hand is never queued. The sub-agent guard (tools/slow-command.mjs subagentWait) and
// tools/warm-wait.mjs keep a waiting worker's 5-minute cache warm. Last: one real throwaway bridge with a fake gh.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {writeFileSync, readFileSync, mkdirSync, symlinkSync, existsSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {prRef, queueAdd, queueSignoff, repoMergeRule, briefHasUiReview, queueLoad, withQueue} from "../bridge/mergequeue.mjs";
import {mergePass, queuePass, checksState, NO_CHECKS_GRACE_MS} from "../tools/merge-queue.mjs";
import {watcherResultParse, watcherResultLine} from "../bridge/watchers.mjs";
import {subagentWait, subagentWaitText} from "../tools/slow-command.mjs";
import {startServer, sendJson} from "./helpers/fake-server.mjs";
import {sandbox, fixture, run, hookEnv} from "./helpers/hook-runner.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url)), TOOLS = path.join(HERE, "..", "tools");
const T = Date.parse("2026-12-16T12:00:00Z");

// A fake gh over a table: prs[key] = {view, checks, log, merge: "ok" | "<error>"}; calls are recorded.
function fakeGh(prs) {
  const calls = [];
  const gh = args => {
    calls.push(args.join(" "));
    const key = args[args.indexOf("-R") + 1] + "#" + args[2];
    const p = prs[key];
    if (args[0] === "pr" && args[1] === "view") return p ? {ok: true, out: JSON.stringify(p.view), err: ""} : {ok: false, out: "", err: "no pull requests found"};
    if (args[0] === "pr" && args[1] === "checks") return p.checks && p.checks.length ? {ok: true, out: JSON.stringify(p.checks), err: ""} : {ok: false, out: "", err: "no checks reported on the 'b' branch"};
    if (args[0] === "run" && args.includes("--json")) return {ok: true, out: JSON.stringify(Object.values(prs).find(x => x.run)?.run || {status: "completed", conclusion: "failure", attempt: 1}), err: ""};
    if (args[0] === "run" && args[1] === "rerun") return Object.values(prs).some(x => x.canRerun) ? {ok: true, out: "", err: ""} : {ok: false, out: "", err: "run 11 cannot be rerun"};
    if (args[0] === "run" && args[1] === "view") return {ok: true, out: "noise\n" + (Object.values(prs).find(x => x.log) || {}).log, err: ""};
    if (args[0] === "pr" && args[1] === "merge") { const r = p.merge || "ok"; if (r === "ok") { p.view.state = "MERGED"; return {ok: true, out: "", err: ""}; } return {ok: false, out: "", err: r}; }
    return {ok: false, out: "", err: "unknown " + args.join(" ")};
  };
  return {gh, calls};
}
const view = (over = {}) => ({number: 7, url: "https://github.com/o/r/pull/7", title: "Fix it", state: "OPEN", isDraft: false, labels: [], headRefName: "fix", headRefOid: "abc1234def", mergeable: "MERGEABLE", ...over});
const GREEN = [{name: "test", bucket: "pass", link: "https://github.com/o/r/actions/runs/11/job/22"}, {name: "lint", bucket: "skipping"}];
const RED = [{name: "test", bucket: "fail", link: "https://github.com/o/r/actions/runs/11/job/22"}, {name: "lint", bucket: "pass"}];
const entry = (over = {}) => ({key: "o/r#7", repo: "o/r", number: 7, url: "https://github.com/o/r/pull/7", at: T - 60000, status: "queued", state: "waiting", worktree: "/wt/fix", branch: "fix", agent: "a1", ...over});

test("prRef: a PR URL or owner/repo#n; anything else is refused", () => {
  assert.deepEqual(prRef("https://github.com/o/r/pull/7"), {repo: "o/r", number: 7, url: "https://github.com/o/r/pull/7", key: "o/r#7"});
  assert.equal(prRef("o/r#7").key, "o/r#7");
  assert.equal(prRef("https://github.com/o/r/pull/7/files").key, "o/r#7");
  for (const bad of ["", "7", "o/r", "https://gitlab.com/o/r/-/merge_requests/7", "o/r#x"]) assert.throws(() => prRef(bad), /not a pull request/, bad);
});

test("a repo whose merges are by hand is never queued (CLAUDE.md line or .roundhouse.json); plain merge talk does not count", t => {
  const d = tempDir(t, "rh-mq-");
  assert.equal(repoMergeRule(d), "");
  writeFileSync(path.join(d, "CLAUDE.md"), "# Notes\n- A rejected push = pull --no-rebase, merge, push.\n");
  assert.equal(repoMergeRule(d), "", "merge talk is not a rule");
  writeFileSync(path.join(d, "CLAUDE.md"), "# Notes\n- Merges are by hand: the owner reviews each PR.\n");
  assert.match(repoMergeRule(d), /CLAUDE\.md says: "Merges are by hand/);
  assert.throws(() => queueAdd({entries: []}, {pr: "o/r#7", worktree: d}), e => e.code === 409 && /by hand/.test(e.message));
  const d2 = tempDir(t, "rh-mq-");
  writeFileSync(path.join(d2, ".roundhouse.json"), JSON.stringify({merge: "manual"}));
  assert.match(repoMergeRule(d2), /"merge": "manual"/);
  assert.throws(() => queueAdd({entries: []}, {pr: "o/r#7", worktree: "rel/path"}, {rule: () => ""}), /absolute/);
});

test("queueAdd: one entry per PR, queued again on a second add; UI jobs are marked; a sign-off is recorded", () => {
  const box = {entries: []};
  const a = queueAdd(box, {pr: "https://github.com/o/r/pull/7", worktree: "/wt/fix", agent: "a1"}, {now: T, rule: () => "", uiOf: id => id === "a1"});
  assert.equal(a.again, false); assert.equal(a.entry.ui, true); assert.equal(a.entry.status, "queued");
  a.entry.status = "merged"; a.entry.doneAt = T;
  const b = queueAdd(box, {pr: "o/r#7"}, {now: T + 1, rule: () => ""});
  assert.equal(b.again, true); assert.equal(box.entries.length, 1); assert.equal(b.entry.status, "queued"); assert.equal(b.entry.doneAt, undefined);
  queueSignoff(box, {pr: "o/r#7", ok: false, leftovers: "the empty state has no text"}, T);
  assert.deepEqual(box.entries[0].signoff, {ok: false, at: T, leftovers: "the empty state has no text"});
  assert.throws(() => queueSignoff(box, {pr: "o/r#7"}, T), /confirmation pass/, "an ok sign-off without the re-walk is refused");
  queueSignoff(box, {pr: "o/r#7", rewalked: "the final fixes"}, T);
  assert.deepEqual(box.entries[0].signoff, {ok: true, at: T, rewalked: "the final fixes"});
  assert.equal(briefHasUiReview("Steps...\nUI review: a fresh reviewer walks it\n"), true);
  assert.equal(briefHasUiReview("No UI change: bridge only"), false);
  assert.equal(briefHasUiReview("Tiny UI: one CSS rule\nUI review: skipped\n"), false, "a Tiny UI brief needs no sign-off");
});

test("a red check is rerun once per head (to-dos #2094, #2088): nothing filed while it runs; green merges, red again files the row", () => {
  const e8 = () => entry({key: "o/r#8", number: 8, url: "https://github.com/o/r/pull/8"});
  const p = {view: view({number: 8}), checks: RED, log: "FAIL 1 test", canRerun: true, run: {status: "in_progress", conclusion: "", attempt: 1}};
  const {gh, calls} = fakeGh({"o/r#8": p});
  const reruns = () => calls.filter(c => c.startsWith("run rerun"));
  let es = [e8()];
  const saved = [];
  const pass = min => mergePass(es, {gh, now: T + min * 60000, save: (k, patch) => saved.push([k, patch, reruns().length])});
  assert.equal(pass(0).rows.length, 0); assert.deepEqual(reruns(), [], "the run is still going");
  p.run = {status: "completed", conclusion: "failure", attempt: 1};
  const r = pass(2);
  assert.deepEqual(reruns(), ["run rerun 11 -R o/r --failed"]); assert.deepEqual([r.rows, r.lines], [[], []]);
  assert.deepEqual(saved, [["o/r#8", {rerun: {sha: "abc1234def", at: T + 120000, runs: {11: 1}}}, 0]], "written down before the rerun is asked for");
  assert.equal(es[0].state, "waiting"); assert.match(es[0].why, /^test: red once; rerunning/);
  // a restart: the entry as it was stored
  es = [{...e8(), ...saved[0][1]}];
  assert.equal(pass(4).rows.length, 0); assert.equal(reruns().length, 1);
  p.run = {status: "completed", conclusion: "failure", attempt: 2};
  const r3 = pass(20);
  assert.equal(r3.rows.length, 1); assert.equal(r3.rows[0].title, "CI red: o/r#8 test"); assert.equal(reruns().length, 1);
  assert.equal(pass(22).rows.length, 1, "the row stays while it is red");
  p.checks = GREEN;
  assert.equal(pass(24).rows.length, 0); assert.equal(es[0].status, "merged");
});

test("a refused rerun, or a red check outside Actions, is filed at once and stays filed", () => {
  for (const checks of [RED, [{name: "ext", bucket: "fail", link: "https://ci.example/9"}]]) {
    const {gh, calls} = fakeGh({"o/r#7": {view: view(), checks, log: "FAIL"}});
    const es = [entry()];
    assert.equal(mergePass(es, {gh, now: T}).rows.length, 1); assert.equal(mergePass(es, {gh, now: T + 120000}).rows.length, 1);
    assert.equal(calls.filter(c => c.startsWith("run rerun")).length, checks === RED ? 1 : 0);
  }
});

test("queuePass writes the rerun mark to the queue file, so the next process does not rerun", t => {
  const d = tempDir(t, "rh-mq-");
  withQueue(d, "seed", box => { box.entries.push(entry()); }, T);
  const p = {view: view(), checks: RED, log: "FAIL", canRerun: true}, {gh, calls} = fakeGh({"o/r#7": p});
  queuePass(d, {gh: args => { if (args[1] === "rerun") assert.equal(queueLoad(d).entries[0].rerun.sha, "abc1234def"); return gh(args); }, now: T});
  queuePass(d, {gh, now: T + 120000});
  assert.equal(calls.filter(c => c.startsWith("run rerun")).length, 1);
  assert.equal(queueLoad(d).entries[0].state, "waiting");
});

test("the pass: green merges (squash, pinned to the head); red files a For Claude row with the check, log tail, branch and worktree", () => {
  const prs = {"o/r#7": {view: view(), checks: GREEN}, "o/r#8": {view: view({number: 8, title: "Break it", headRefOid: "bad0000"}), checks: RED, log: "test.mjs:12 expected 1, got 2\nFAIL 1 test"}};
  const {gh, calls} = fakeGh(prs);
  const es = [entry(), entry({key: "o/r#8", number: 8, url: "https://github.com/o/r/pull/8", branch: "break", worktree: "/wt/break"})];
  const r = mergePass(es, {gh, now: T});
  assert.ok(calls.includes("pr merge 7 -R o/r --squash --match-head-commit abc1234def"), calls.join("\n"));
  assert.ok(!calls.some(c => c.startsWith("pr merge 8")), "red is never merged");
  assert.equal(es[0].status, "merged");
  assert.deepEqual(r.lines, ['merged o/r#7 "Fix it" (job a1) on green checks']);
  assert.equal(r.rows.length, 1);
  const row = r.rows[0];
  assert.equal(row.kind, "for-claude"); assert.equal(row.key, "pr:o/r:8:red");
  assert.equal(row.title, "CI red: o/r#8 test");
  assert.match(row.detail, /FAIL 1 test/); assert.match(row.detail, /Branch: break/); assert.match(row.detail, /Worktree: \/wt\/break/); assert.match(row.detail, /Do not wait on CI/);
  assert.equal(es[1].status, "queued"); assert.equal(es[1].state, "red");
  // the row is a valid watcher result (kind and lines pass the bridge's check)
  assert.deepEqual(watcherResultParse(watcherResultLine({rows: r.rows, lines: r.lines})).rows[0].kind, "for-claude");
  // the next pass reads no log again for the same head; a fix pushed and green merges, and the row leaves the result
  const before = calls.filter(c => c.endsWith("--log-failed")).length;
  mergePass(es, {gh, now: T + 1});
  assert.equal(calls.filter(c => c.endsWith("--log-failed")).length, before, "one log read per head");
  Object.assign(prs["o/r#8"], {view: view({number: 8, title: "Break it", headRefOid: "fixed00"}), checks: GREEN});
  const r3 = mergePass(es, {gh, now: T + 2});
  assert.equal(r3.rows.length, 0); assert.equal(es[1].status, "merged");
});

test("the pass: drafts and wip / do-not-merge labels are held; pending waits; no checks files a row only after the grace", () => {
  const prs = {"o/r#7": {view: view({isDraft: true}), checks: GREEN}};
  const {gh, calls} = fakeGh(prs);
  const es = [entry()];
  let r = mergePass(es, {gh, now: T});
  assert.equal(es[0].state, "held"); assert.equal(r.rows.length, 0); assert.ok(!calls.some(c => c.startsWith("pr merge")));
  for (const name of ["wip", "do-not-merge", "Do Not Merge"]) {
    prs["o/r#7"].view = view({labels: [{name}]});
    mergePass(es, {gh, now: T}); assert.equal(es[0].state, "held", name); assert.ok(!calls.some(c => c.startsWith("pr merge")), name);
  }
  prs["o/r#7"].view = view(); prs["o/r#7"].checks = [{name: "test", bucket: "pending"}];
  r = mergePass(es, {gh, now: T}); assert.equal(es[0].state, "waiting"); assert.equal(r.rows.length, 0);
  prs["o/r#7"].checks = [];
  r = mergePass(es, {gh, now: T}); assert.equal(r.rows.length, 0, "inside the grace");
  r = mergePass(es, {gh, now: T + NO_CHECKS_GRACE_MS}); assert.equal(r.rows[0].key, "pr:o/r:7:nochecks"); assert.ok(!calls.some(c => c.startsWith("pr merge")), "never merged on no checks");
  prs["o/r#7"].checks = GREEN; prs["o/r#7"].view = view({mergeable: "CONFLICTING"});
  r = mergePass(es, {gh, now: T}); assert.equal(r.rows[0].key, "pr:o/r:7:conflict"); assert.equal(es[0].status, "queued");
  prs["o/r#7"].view = view({state: "CLOSED"});
  r = mergePass(es, {gh, now: T}); assert.equal(es[0].status, "closed"); assert.match(r.lines[0], /closed without a merge/);
  assert.deepEqual(checksState([{bucket: "cancel", name: "x"}]).state, "fail");
});

test("a UI job (msg #1142): green but not signed off stays open with 'Reviewer did not sign off: <leftovers>'; signed off (or labelled) merges", () => {
  const prs = {"o/r#7": {view: view(), checks: GREEN}};
  const {gh, calls} = fakeGh(prs);
  const es = [entry({ui: true})];
  let r = mergePass(es, {gh, now: T});
  assert.equal(r.rows[0].title, "Reviewer did not sign off: no sign-off was recorded"); assert.equal(r.rows[0].kind, "for-claude");
  es[0].signoff = {ok: false, at: T, leftovers: "the empty state has no text; focus ring missing"};
  r = mergePass(es, {gh, now: T});
  assert.equal(r.rows[0].title, "Reviewer did not sign off: the empty state has no text; focus ring missing");
  assert.ok(!calls.some(c => c.startsWith("pr merge")), "not merged without the sign-off");
  prs["o/r#7"].view = view({labels: [{name: "ui-signed-off"}]});
  r = mergePass(es, {gh, now: T}); assert.equal(es[0].status, "merged", "the label counts as the sign-off");
  const es2 = [entry({ui: true, signoff: {ok: true, at: T}})]; prs["o/r#7"].view = view();
  r = mergePass(es2, {gh, now: T}); assert.equal(es2[0].status, "merged"); assert.equal(r.rows.length, 0);
});

test("queuePass writes the new state under the lock and keeps an entry queued again meanwhile", t => {
  const d = tempDir(t, "rh-mq-");
  withQueue(d, "test", box => { box.entries.push(entry()); });
  const {gh} = fakeGh({"o/r#7": {view: view(), checks: GREEN}});
  const r = queuePass(d, {gh, now: T});
  assert.equal(r.lines.length, 1); assert.equal(queueLoad(d).entries[0].status, "merged");
});

// ---- the sub-agent guard and the warm wait
test("subagentWait: CI waits, long sleeps, wait loops, whole test runs and builds are refused for a sub-agent; the warm forms pass", () => {
  const refused = [["gh pr checks 3 --watch", "ci"], ["gh run watch 9", "ci"], ["/a/claude-skills/tools/ci-wait.sh 12 -R o/r", "ci"], ["sleep 300", "slow"], ["sleep 5m", "slow"],
    ["until gh pr view 1 | grep -q MERGED; do sleep 60; done", "slow"], ["nice -n 15 tools/test-clean-home.sh", "slow"], ["xcodebuild -scheme App build", "slow"], ["swift test", "slow"], ["~/bin/update-bridges.sh", "slow"]];
  for (const [command, kind] of refused) { assert.equal(subagentWait({command}).kind, kind, command); assert.equal(subagentWait({command, run_in_background: true}).kind, kind, "background: " + command); }
  assert.equal(subagentWait({command: "ls", timeout: 300000}).kind, "slow");
  for (const command of ["git status", "sleep 30", "npm ci", "tools/test.sh one AppTests/Foo", "git commit -m \"gh run watch\""]) assert.equal(subagentWait({command}), "", command);
  for (const command of ["node /x/tools/warm-wait.mjs --log /tmp/a.log -- nice -n 15 tools/test-clean-home.sh", "node /x/tools/warm-wait.mjs --log /tmp/a.log", "node /x/tools/bridge.mjs --wait-agent abc --max 240", "node /x/tools/bridge.mjs --wait-agent abc"]) assert.equal(subagentWait({command, timeout: 270000}), "", command);
  assert.match(subagentWaitText({kind: "ci", label: "a CI wait"}, {cli: "/b/bridge.mjs"}), /--merge-queue <PR URL>.*report "merge queued" and stop/);
  assert.match(subagentWaitText({kind: "slow", label: "a wait loop"}, {tools: "/b/tools"}), /\/b\/tools\/warm-wait\.mjs --log/);
});

test("the hook refuses a sub-agent's CI wait and whole test run, lets the main AI's background ones and the warm wait through", async t => {
  const sb = sandbox();
  const srv = await startServer((req, res, rec) => { if (rec.path === "/v1/ai-session") return sendJson(res, 200, {session: "sess-ai-1"}); if (rec.path === "/v1/grants") return sendJson(res, 200, {granted: false}); sendJson(res, 404, {}); });
  t.after(() => srv.close());
  const call = (input, over = {}) => run(fixture("pre-tool-use-bash", sb, {tool_input: {description: "Wait for the checks to finish", ...input}, ...over}), hookEnv(sb, {BRIDGE_URL: srv.url, NR_HOOK_NOW: "2026-12-15T03:00:00"}));
  const out = r => r.json && r.json.hookSpecificOutput;
  const sub = {agent_id: "a123", agent_type: "general-purpose"};
  let r = await call({command: "gh pr checks 12 --watch", run_in_background: true}, sub);
  assert.equal(out(r).permissionDecision, "deny"); assert.match(out(r).permissionDecisionReason, /--merge-queue/);
  r = await call({command: "nice -n 15 tools/test-clean-home.sh"}, sub);
  assert.equal(out(r).permissionDecision, "deny"); assert.match(out(r).permissionDecisionReason, /warm-wait\.mjs --log/);
  assert.equal((await call({command: "node /x/tools/warm-wait.mjs --log /tmp/s.log -- nice -n 15 tools/test-clean-home.sh", timeout: 270000}, sub)).out, "");
  r = await call({command: "node /x/tools/warm-wait.mjs --log /tmp/s.log"}, sub);
  assert.equal(out(r).permissionDecision, "deny", "a check-in with no timeout"); assert.match(out(r).permissionDecisionReason, /timeout: 270000/);
  assert.equal((await call({command: "node /x/tools/warm-wait.mjs --log /tmp/s.log --until-done", run_in_background: true}, sub)).out, "", "the zero-call wait");
  assert.equal((await call({command: "nice -n 15 tools/test-clean-home.sh", run_in_background: true})).out, "", "the main AI is not a sub-agent");
  writeFileSync(path.join(sb.state, "hook.json"), JSON.stringify({profile: "home", guards: {subagentWaits: false}}));
  assert.equal((await call({command: "gh run watch 9"}, sub)).out, "", "guards.subagentWaits: false turns it off");
});

test("warm-wait: starts the command, returns within --max while it runs, then reports its exit and output", t => {
  const d = tempDir(t, "rh-ww-"), log = path.join(d, "run.log"), ww = path.join(TOOLS, "warm-wait.mjs");
  let r = spawnSync(process.execPath, [ww, "--log", log, "--max", "1", "--", "sh", "-c", "echo first; sleep 3; echo second; exit 4"], {encoding: "utf8"});
  assert.equal(r.status, 75); assert.match(r.stdout, /still running after/); assert.match(r.stdout, /call again now/);
  r = spawnSync(process.execPath, [ww, "--log", log, "--max", "10"], {encoding: "utf8"});
  assert.equal(r.status, 4); assert.match(r.stdout, /finished: exit 4/); assert.match(r.stdout, /first\nsecond/);
  r = spawnSync(process.execPath, [ww, "--log", path.join(d, "none.log")], {encoding: "utf8"});
  assert.equal(r.status, 2);
});

test("warm waits (to-do #1350): a foreground check-in needs a Bash timeout that covers its 4-minute step; --until-done only in the background", () => {
  const ww = "node /x/tools/warm-wait.mjs --log /tmp/a.log", wa = "node /x/tools/bridge.mjs --wait-agent w1";
  for (const [input, why] of [
    [{command: ww}, /no Bash timeout/], [{command: ww + " -- npm test"}, /no Bash timeout/], [{command: wa}, /no Bash timeout/],
    [{command: ww + " --max 240", timeout: 200000}, /timeout of 200 s, shorter than its 240 s step/],
    [{command: ww + " --max 170", timeout: 200000}, /step of 170 s/], [{command: wa + " --max 60", timeout: 270000}, /step of 60 s/],
    [{command: ww + " --until-done", timeout: 600000}, /--until-done\) in the foreground/], [{command: wa + " --until-done"}, /in the foreground/],
  ]) { const w = subagentWait(input); assert.equal(w.kind, "step", input.command); assert.match(w.label, why, input.command); }
  for (const input of [{command: ww, timeout: 270000}, {command: ww + " --max 200", timeout: 215000}, {command: ww + " && node /x/tools/bridge.mjs --agent-step --self 2", timeout: 255000},
    {command: ww + " --until-done", run_in_background: true}, {command: wa + " --until-done", run_in_background: true}, {command: ww + " -- npm test", run_in_background: true}]) assert.equal(subagentWait(input), "", input.command);
  const text = subagentWaitText({kind: "step", label: "no Bash timeout"}, {cli: "/b/bridge.mjs", tools: "/b/tools"});
  assert.match(text, /timeout: 270000/); assert.match(text, /--until-done/); assert.match(text, /run_in_background: true/);
});

test("warm-wait --until-done: one call that returns only when the command finished (no 'still running')", t => {
  const d = tempDir(t, "rh-wwu-"), log = path.join(d, "run.log"), ww = path.join(TOOLS, "warm-wait.mjs");
  let r = spawnSync(process.execPath, [ww, "--log", log, "--max", "1", "--until-done", "--", "sh", "-c", "sleep 3; echo late; exit 3"], {encoding: "utf8"});
  assert.equal(r.status, 3); assert.doesNotMatch(r.stdout, /still running/); assert.match(r.stdout, /finished: exit 3/); assert.match(r.stdout, /late/);
  r = spawnSync(process.execPath, [ww, "--log", log, "--until-done"], {encoding: "utf8"}); // a waiter on a finished log
  assert.equal(r.status, 3);
});

test("warm-wait: past 72 minutes (18 check-ins, one cache rebuild) 'still running' says to switch to the zero-call wait", async t => {
  const {main, WARM_BUDGET_S, CHECKIN_USD, REBUILD_USD} = await import(path.join(TOOLS, "warm-wait.mjs"));
  assert.equal(WARM_BUDGET_S, 72 * 60); assert.equal(Math.round(REBUILD_USD / CHECKIN_USD), 18);
  const d = tempDir(t, "rh-wwb-"), log = path.join(d, "run.log");
  const child = spawn("sleep", ["30"], {stdio: "ignore"}); t.after(() => child.kill());
  const lines = [], orig = console.log; console.log = s => lines.push(String(s));
  try {
    writeFileSync(log + ".state.json", JSON.stringify({pid: child.pid, cmd: "sleep 30", startedAt: Date.now() - 10 * 60000}));
    assert.equal(await main(["--log", log, "--max", "1"]), 75);
    assert.match(lines.at(-1), /call again now .*timeout: 270000/); assert.doesNotMatch(lines.at(-1), /--until-done/);
    writeFileSync(log + ".state.json", JSON.stringify({pid: child.pid, cmd: "sleep 30", startedAt: Date.now() - 73 * 60000}));
    assert.equal(await main(["--log", log, "--max", "1"]), 75);
    assert.match(lines.at(-1), /past 72 minutes/); assert.match(lines.at(-1), /--until-done/); assert.match(lines.at(-1), /run_in_background: true/);
  } finally { console.log = orig; }
});

// ---- one real throwaway bridge: a fake worker queues its PRs with the CLI; the watcher merges on green, files on red,
// and holds a UI job until its reviewer signs off
const FAKE_GH = `import fs from "node:fs";
const f = process.env.FAKE_GH_FILE, prs = JSON.parse(fs.readFileSync(f, "utf8")), a = process.argv.slice(2);
fs.appendFileSync(f + ".calls", a.join(" ") + "\\n");
const key = a[a.indexOf("-R") + 1] + "#" + a[2], p = prs[key];
const out = (s, code = 0) => { process.stdout.write(s); process.exit(code); }, err = s => { process.stderr.write(s); process.exit(1); };
if (a[0] === "pr" && a[1] === "view") p ? out(JSON.stringify(p.view)) : err("no pull requests found");
if (a[0] === "pr" && a[1] === "checks") out(JSON.stringify(p.checks));
if (a[0] === "run" && a[1] === "view") out("x\\n" + Object.values(prs).map(x => x.log || "").join(""));
if (a[0] === "pr" && a[1] === "merge") { p.view.state = "MERGED"; fs.writeFileSync(f, JSON.stringify(prs)); out(""); }
err("unknown");
`;
function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, path: p, method, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}

test("bridge: a fake worker queues PRs; the merge queue merges the green one (one MERGE QUEUE line), files the red one For Claude, and holds the UI job until it is signed off", async t => {
  const tools = tempDir(t, "rh-mqt-"), dir = tempDir(t, "rh-mqb-"), port = testPort();
  symlinkSync(path.join(TOOLS, "merge-queue.mjs"), path.join(tools, "merge-queue.mjs"));
  const ghFile = path.join(tools, "prs.json"), ghScript = path.join(tools, "fake-gh.mjs");
  writeFileSync(ghScript, FAKE_GH);
  const v = (n, title, sha) => ({number: n, url: `https://github.com/o/r/pull/${n}`, title, state: "OPEN", isDraft: false, labels: [], headRefName: "b" + n, headRefOid: sha, mergeable: "MERGEABLE"});
  writeFileSync(ghFile, JSON.stringify({"o/r#1": {view: v(1, "Green change", "g1"), checks: GREEN}, "o/r#2": {view: v(2, "Red change", "r2"), checks: RED, log: "suite.test.mjs: expected 3 got 4\nFAIL 1"}, "o/r#3": {view: v(3, "UI change", "u3"), checks: GREEN}}));
  const env = {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TOOLS: tools + "/", BRIDGE_WATCHERS_TICK_MS: "200", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh"), MERGE_QUEUE_GH: ghScript, FAKE_GH_FILE: ghFile};
  const child = spawn(process.execPath, [path.join(HERE, "helpers/run-bridge-profile.mjs"), "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"], {env, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  stopFirst(t, child);
  await bridgeUp(child, () => out);
  const st = path.join(dir, "jobs", "state");
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const cli = (...a) => spawnSync(process.execPath, [path.join(TOOLS, "bridge.mjs"), "--port", String(port), ...a], {encoding: "utf8", env});
  const mergeState = () => { try { return JSON.parse(readFileSync(path.join(st, "watchers-state.json"), "utf8")).watchers.merge || {}; } catch { return {}; } };
  const runNow = async () => { const at0 = mergeState().at || 0; const r = await raw(port, "POST", "/v1/watchers/merge/run", board, {}); assert.equal(r.status, 200, r.text); const until = Date.now() + 15000; for (;;) { const w = mergeState(); if (w.at > at0 && !w.pid) return w; if (Date.now() > until) throw new Error("no pass:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const todos = async () => (await raw(port, "GET", "/v1/todos?all=1")).json.todos || [];

  // the fake worker: push, open the PR, queue it, stop
  const wt = tempDir(t, "rh-mqw-");
  let q = cli("--merge-queue", "https://github.com/o/r/pull/1", "--worktree", wt, "--agent", "w1");
  assert.equal(q.status, 0, q.stderr); assert.match(q.stdout, /^merge queued: o\/r#1\..*Report "merge queued" and stop/);
  assert.equal(cli("--merge-queue", "o/r#2", "--worktree", wt, "--branch", "b2").status, 0);
  assert.equal(cli("--merge-queue", "o/r#3", "--ui-review").status, 0);
  const manual = tempDir(t, "rh-mqm-"); writeFileSync(path.join(manual, "CLAUDE.md"), "- No auto-merge here: the owner merges.\n");
  q = cli("--merge-queue", "o/r#4", "--worktree", manual);
  assert.equal(q.status, 3); assert.match(q.stderr, /by hand/);

  let w = await runNow();
  const calls = () => readFileSync(ghFile + ".calls", "utf8");
  assert.match(calls(), /pr merge 1 -R o\/r --squash --match-head-commit g1/);
  assert.doesNotMatch(calls(), /pr merge 2|pr merge 3/);
  // the MERGE QUEUE line lands after reportsAfterQueue() resolves, a moment after the pass is saved: wait for it
  const mergeLines = () => { try { return JSON.parse(readFileSync(path.join(st, "terminal.json"), "utf8")).msgs.filter(m => m.kind === "merge"); } catch { return []; } };
  for (const until = Date.now() + 10000; !mergeLines().length && Date.now() < until;) await new Promise(r => setTimeout(r, 50));
  const term = mergeLines();
  assert.deepEqual(term.map(m => m.text), ['merged o/r#1 "Green change" (job w1) on green checks']);
  let list = await todos();
  const red = list.find(x => x.title === "CI red: o/r#2 test");
  assert.ok(red, "filed:\n" + list.map(x => x.title).join("\n") + "\n" + out); assert.equal(red.kind, "for-claude"); assert.match(red.detail, /FAIL 1/); assert.match(red.detail, /Branch: b2/);
  const ui = list.find(x => x.title === "Reviewer did not sign off: no sign-off was recorded");
  assert.ok(ui && ui.kind === "for-claude" && !ui.done);
  assert.match(w.note || "", /2 queued/);

  // the reviewer names leftovers: the row says them; then it signs off, and the queue merges and ticks the row
  assert.equal(cli("--merge-signoff", "o/r#3", "--not-signed", "--leftovers", "the empty state has no text").status, 0);
  await runNow();
  list = await todos();
  assert.ok(list.find(x => x.title === "Reviewer did not sign off: the empty state has no text" && !x.done), list.map(x => x.title).join("\n"));
  assert.doesNotMatch(calls(), /pr merge 3/);
  assert.equal(cli("--merge-signoff", "o/r#3", "--rewalked", "the empty state and focus ring, after round 2").status, 0);
  await runNow();
  assert.match(calls(), /pr merge 3 -R o\/r --squash/);
  assert.equal((await todos()).find(x => x.id === ui.id).done, true, "signed off and merged: its row ticks");
  // the red PR gets a fix pushed and goes green: merged, and its row ticks itself
  const prs = JSON.parse(readFileSync(ghFile, "utf8")); prs["o/r#2"].checks = GREEN; prs["o/r#2"].view.headRefOid = "r2fix"; writeFileSync(ghFile, JSON.stringify(prs));
  await runNow();
  assert.equal((await todos()).find(x => x.id === red.id).done, true);
  const l = cli("--merge-queue-list");
  assert.match(l.stdout, /o\/r#1 merged/); assert.match(l.stdout, /o\/r#2 merged/); assert.match(l.stdout, /o\/r#3 merged · UI signed off/);
  assert.ok(existsSync(path.join(st, "merge-queue.json")));
});
