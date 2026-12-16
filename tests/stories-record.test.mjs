// tests/stories-record.test.mjs: a finished story is the one place to read what was done (story #173, docs/stories.md
// "The finished record"). tools/stories.mjs pr-check (the CI gate), summary, backfill and recheck against the fake forge
// (tests/helpers/fake-gh-stories.mjs), and the stories workflow that runs them on GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {FAKE, issue} from "./helpers/fake-gh-stories.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {SUMMARY_MARK, CLAUDE_MARK, closingRefs, imagesIn, firstParagraph, isQuestion} from "../tools/stories-format.mjs";

const ROOT = new URL("..", import.meta.url).pathname;
const CLI = path.join(ROOT, "tools/stories.mjs");

function forge(t, state) {
  const dir = tempDir(t, "rh-record-"), file = path.join(dir, "forge.json");
  fs.writeFileSync(file, JSON.stringify(state));
  const base = ["--gh", `"${process.execPath}" "${FAKE}" "${file}"`, "--state-dir", path.join(dir, "state"), "--repos", "o/app", "--lock-wait", "1"];
  const read = () => JSON.parse(fs.readFileSync(file, "utf8"));
  return {
    state: read, set(fn) { const s = read(); fn(s); fs.writeFileSync(file, JSON.stringify(s)); },
    issue: n => read().issues.find(i => i.repo === "o/app" && i.number === n),
    run(...args) { const r = spawnSync(process.execPath, [CLI, ...args, ...base], {encoding: "utf8", timeout: 60000}); return {status: r.status, out: r.stdout, err: r.stderr}; },
  };
}
const ok = r => { assert.equal(r.status, 0, r.err + r.out); return r; };
const TWO = "## Why\nBecause.\n\n## Acceptance criteria\n- [ ] AC1: The list shows rank 1 first\n- [ ] AC2: A blocked story says what blocks it\n";
const PR = (n, o = {}) => ({number: n, url: `https://github.com/o/app/pull/${n}`, title: o.title || "PR " + n, state: o.state || "MERGED", merged: o.merged ?? true, body: o.body || `The list is drawn in rank order.\n\nCloses #2`,
  authorAssociation: o.assoc || "OWNER", headRefName: "b" + n, headRefOid: o.head || "sha" + n, repository: {nameWithOwner: "o/app"}, mergeCommit: o.merged === false ? null : {abbreviatedOid: "m" + n},
  commits: {totalCount: o.total || 2, nodes: [{commit: {abbreviatedOid: "c1" + n, messageHeadline: "First step"}}, {commit: {abbreviatedOid: "c2" + n, messageHeadline: "Second step"}}]}});
function world(extra = {}) {
  return {repos: {"o/app": {private: false, labels: ["story"]}, "o/secret": {private: true, labels: ["story"]}}, log: [], pulls: [], runs: [],
    issues: [issue("o/app", 2, {title: "The list shows the order", body: TWO}), issue("o/app", 3, {title: "A bug", labels: ["bug"]})], ...extra};
}
const summaries = i => i.comments.filter(c => c.body.includes(SUMMARY_MARK));

test("AC1 pr-check: a PR that closes a story fails while a criterion is open or ticked without proof, and passes once each is ticked with proof", t => {
  const f = forge(t, world({pulls: [{repo: "o/app", number: 9, body: "Draws it.\n\nCloses #2", closes: []}]}));
  let r = f.run("pr-check", "o/app#9");
  assert.equal(r.status, 1, r.out + r.err);
  assert.match(r.out, /o\/app#2: NOT DONE \(The list shows the order\)\n {2}open: AC1\n {2}open: AC2\n {2}Tick each with proof/);
  ok(f.run("tick", "o/app#2", "AC1", "--proof", "tests/list.test.mjs \"rank order\""));
  f.set(s => { s.issues.find(i => i.number === 2).body = s.issues.find(i => i.number === 2).body.replace("- [ ] AC2", "- [x] AC2"); }); // ticked on the website: no proof
  r = f.run("pr-check", "https://github.com/o/app/pull/9");
  assert.equal(r.status, 1);
  assert.match(r.out, /ticked without proof: AC2/);
  assert.doesNotMatch(r.out, /AC1/);
  ok(f.run("tick", "o/app#2", "AC2", "--proof", "screenshot docs/shots/blocked.png"));
  r = ok(f.run("pr-check", "o/app#9"));
  assert.match(r.out, /o\/app#2: every criterion is ticked with proof/);
  assert.equal(JSON.parse(ok(f.run("pr-check", "o/app#9", "--json")).out).ok, true);
});

test("AC1 pr-check: GitHub's own closing links count with no keyword; Part of, a non-story, a PR closing nothing and an unreadable story pass", t => {
  const f = forge(t, world({pulls: [
    {repo: "o/app", number: 10, body: "No keyword here.", closes: ["o/app#2"]},
    {repo: "o/app", number: 11, body: "Part of #2. Fixes #3.", closes: ["o/app#3"]},
    {repo: "o/app", number: 12, body: "Tidy.", closes: []},
    {repo: "o/app", number: 13, body: "Closes o/gone#4", closes: []},
  ]}));
  assert.equal(f.run("pr-check", "o/app#10").status, 1, "the sidebar link closes the story on merge, so it is checked");
  const part = ok(f.run("pr-check", "o/app#11"));
  assert.match(part.out, /o\/app#3: skipped \(not a story\)/);
  assert.doesNotMatch(part.out, /o\/app#2/);
  assert.match(ok(f.run("pr-check", "o/app#12")).out, /closes no issue/);
  const gone = ok(f.run("pr-check", "o/app#13"));
  assert.match(gone.err, /warning: o\/gone#4 cannot be read/);
  f.set(s => { s.pulls.push({repo: "o/app", number: 14, body: "Closes #2", closes: [], baseRefName: "feature"}); });
  assert.match(ok(f.run("pr-check", "o/app#14")).out, /goes into feature, not the default branch: it will close no issue/);
  assert.equal(f.run("pr-check", "o/app#99").status, 1, "no such PR");
  assert.equal(f.run("pr-check", "not-a-ref").status, 2);
  assert.deepEqual(f.state().log, [], "the gate writes nothing");
});

test("AC1 closingRefs reads GitHub's keywords and nothing else", () => {
  const refs = closingRefs("Closes #2, fixes o/b#3. Resolved: https://github.com/o/c/issues/4\nPart of #5\nclosed #6 and Refs #7. Enclosed #8", "o/app");
  assert.deepEqual(refs.map(r => r.repo + "#" + r.number), ["o/app#2", "o/b#3", "o/c#4", "o/app#6"]);
});

test("AC1 the workflow: callable from another repo, the gate runs pr-check on every PR change, a tick re-runs it, a close posts the summary", () => {
  const wf = fs.readFileSync(path.join(ROOT, ".github/workflows/stories.yml"), "utf8");
  assert.match(wf, /^on:\n {2}workflow_call:/m, "another repo calls it with uses: joshcough/roundhouse/.github/workflows/stories.yml@main");
  assert.ok(wf.includes("repository: " + "joshcough/roundhouse"), "another repo checks out the tools");
  assert.match(wf, /gate:[\s\S]*github\.event_name == 'pull_request'[\s\S]*stories\.mjs" pr-check "\$REPO#\$PR"/);
  assert.match(wf, /recheck:[\s\S]*github\.event_name == 'issue_comment'[\s\S]*stories\.mjs" recheck "\$REPO#\$NUM" --workflow/);
  assert.match(wf, /summary:[\s\S]*github\.event_name == 'issues'[\s\S]*stories\.mjs" summary "\$REPO#\$NUM" --post/);
  for (const job of ["gate", "recheck", "summary"]) assert.match(wf, new RegExp(`\\n {2}${job}:\\n(?: {4}.*\\n)*? {4}timeout-minutes:`), job + " has a timeout");
  const caller = fs.readFileSync(path.join(ROOT, ".github/workflows/stories-gate.yml"), "utf8");
  assert.match(caller, /pull_request:\n {4}types: \[opened, edited, synchronize, reopened\]/);
  assert.match(caller, /issue_comment:/);
  assert.match(caller, /issues:\n {4}types: \[closed, edited\]/);
  assert.match(caller, /actions: write/);
  assert.match(caller, /uses: \.\/\.github\/workflows\/stories\.yml/);
});

test("AC1 recheck: after a tick, the newest gate run of each open PR that closes the story is re-run", t => {
  const f = forge(t, world({runs: [{id: 70, workflow: "stories-gate.yml", head_sha: "sha5", event: "pull_request"}, {id: 71, workflow: "stories-gate.yml", head_sha: "sha5", event: "pull_request"}, {id: 72, workflow: "tests.yml", head_sha: "sha5", event: "pull_request"}]}));
  f.set(s => { s.issues.find(i => i.number === 2).prs = [PR(5, {state: "OPEN", merged: false}), PR(4)]; });
  const r = ok(f.run("recheck", "o/app#2", "--workflow", "stories-gate.yml"));
  assert.match(r.out, /#5: re-ran stories-gate\.yml run 71/);
  assert.deepEqual(f.state().log, ["POST repos/o/app/actions/runs/71/rerun"], "only the newest run of the open PR");
  assert.match(ok(f.run("recheck", "o/app#3", "--workflow", "stories-gate.yml")).out, /not a story/);
  f.set(s => { s.refuseRerun = true; });
  assert.match(ok(f.run("recheck", "o/app#2", "--workflow", "stories-gate.yml")).out, /GitHub refused to re-run run 71 .*re-run it by hand/, "a refused re-run is a note: a red recheck would paint main red");
  f.set(s => { s.refuseRerun = false; s.runs.push({id: 73, workflow: "stories-gate.yml", head_sha: "sha5", event: "pull_request", status: "in_progress"}); s.log = []; });
  assert.match(ok(f.run("recheck", "o/app#2", "--workflow", "stories-gate.yml", "--wait", "0")).out, /run 73 is still in_progress: not re-run/);
  assert.deepEqual(f.state().log, []);
  assert.equal(f.run("recheck", "o/app#2", "--workflow", "../x").status, 2);
});

test("AC2 summary: what changed, each criterion with its proof, PRs and commits, screenshots, what was not done", t => {
  const f = forge(t, world());
  f.set(s => { const i = s.issues.find(i => i.number === 2); i.prs = [PR(4, {total: 25, body: "## Summary\nThe list is drawn in rank order.\n\n![list](https://github.com/user-attachments/assets/abc)\n\nCloses #2"})];
    i.mentions = [PR(6, {title: "Blocked label", body: "Part of #2\n\nThe blocker is named."}), PR(7, {body: "Part of #2", assoc: "NONE"})]; });
  ok(f.run("tick", "o/app#2", "AC1", "--proof", "tests/list.test.mjs \"rank order\", screenshot docs/shots/list.png"));
  const text = ok(f.run("summary", "o/app#2")).out;
  assert.match(text, /^## Summary\nStill open\.\n\n### What changed\n- #4 PR 4 \(merged\): The list is drawn in rank order\.\n- #6 Blocked label \(merged, part of this story\): The blocker is named\.\n/);
  assert.match(text, /### Criteria\n- \[x\] AC1: The list shows rank 1 first\n {2}Proof: tests\/list\.test\.mjs "rank order", screenshot docs\/shots\/list\.png\n- \[ \] AC2: A blocked story says what blocks it\n {2}Not met\.\n/);
  assert.match(text, /### Pull requests and commits\n- https:\/\/github\.com\/o\/app\/pull\/4: merged, merge commit m4\n {2}- c14 First step\n {2}- c24 Second step\n {2}- and 23 more\n- https:\/\/github\.com\/o\/app\/pull\/6/);
  assert.doesNotMatch(text, /pull\/7/, "an untrusted author's PR is not part of the record");
  assert.match(text, /### Screenshots\n- docs\/shots\/list\.png\n- !\[\]\(https:\/\/github\.com\/user-attachments\/assets\/abc\)\n/);
  assert.match(text, /### Not done\n- AC2: A blocked story says what blocks it \(not met\)\n/);
  assert.ok(text.trimEnd().endsWith(SUMMARY_MARK + "\n" + CLAUDE_MARK));
  assert.equal(isQuestion(text), false, "the Stories watcher never hands a summary to chat as a question");
  assert.deepEqual(f.state().log.filter(l => !l.includes("/comments") && !/PATCH repos\/o\/app\/issues\/2$/.test(l)), [], "summary without --post writes nothing");
  assert.equal(f.run("summary", "o/app#2", "--post").status, 1, "an open story's summary is posted when it closes");
});

test("AC2 close posts exactly one summary before it closes; a second run edits it; a bot's summary is edited, an untrusted one is not", t => {
  const f = forge(t, world());
  f.set(s => { s.issues.find(i => i.number === 2).prs = [PR(4)]; });
  ok(f.run("tick", "o/app#2", "AC1", "--proof", "test a"));
  ok(f.run("tick", "o/app#2", "AC2", "--proof", "test b"));
  const before = f.state().log.length;
  ok(f.run("close", "o/app#2"));
  const log = f.state().log.slice(before);
  assert.deepEqual(log, ["POST repos/o/app/issues/2/comments", "PATCH repos/o/app/issues/2"], "the summary, then the close");
  let i = f.issue(2);
  assert.equal(summaries(i).length, 1);
  assert.match(summaries(i)[0].body, /^## Summary\nClosed as completed\./);
  assert.match(summaries(i)[0].body, /### Not done\n- Nothing\.|### Not done\nNothing\./);
  // the workflow the close fires runs summary --post: it finds this comment and leaves it, or edits it
  assert.match(ok(f.run("summary", "o/app#2", "--post")).out, /summary (unchanged|edited)/);
  assert.equal(summaries(f.issue(2)).length, 1, "one summary per story");
  // a summary the CI's bot posted is edited in place; one with the mark from anyone else is ignored
  f.set(s => { const x = s.issues.find(i => i.number === 2); x.comments = x.comments.filter(c => !c.body.includes(SUMMARY_MARK));
    x.comments.push({id: 801, body: "fake " + SUMMARY_MARK, createdAt: "2026-12-16T00:00:00Z", authorAssociation: "NONE", login: "stranger"}, {id: 802, body: "old " + SUMMARY_MARK, createdAt: "2026-12-16T00:00:01Z", authorAssociation: "NONE", login: "github-actions"}); });
  assert.match(ok(f.run("summary", "o/app#2", "--post")).out, /summary edited/);
  i = f.issue(2);
  assert.equal(i.comments.find(c => c.id === 801).body, "fake " + SUMMARY_MARK);
  assert.match(i.comments.find(c => c.id === 802).body, /^## Summary/);
  assert.equal(summaries(i).length, 2, "no new comment was added");
});

test("AC2 a story closed as not planned gets a summary that says why", t => {
  const f = forge(t, world());
  ok(f.run("close", "o/app#2", "--not-planned", "--reason", "Superseded by the board"));
  const s = summaries(f.issue(2));
  assert.equal(s.length, 1);
  assert.match(s[0].body, /^## Summary\nClosed as not planned\./);
  assert.match(s[0].body, /### Not done\n- AC1: The list shows rank 1 first \(not met\)\n- AC2: .*\n- Not planned: Superseded by the board\n/);
  // a note added by hand stays when the summary is written again without one (the workflow, backfill)
  ok(f.run("summary", "o/app#2", "--post", "--not-done", "AC2 was left open: no test shows it"));
  assert.match(summaries(f.issue(2))[0].body, /- Not planned: Superseded by the board\n- Note: AC2 was left open: no test shows it\n/);
  ok(f.run("backfill", "--post"));
  assert.match(summaries(f.issue(2))[0].body, /- Note: AC2 was left open: no test shows it\n/);
  assert.equal(summaries(f.issue(2)).length, 1);
});

test("AC2 a public story's summary never names a private repo: its pull requests are left out and a private reference is blanked", t => {
  const f = forge(t, world());
  f.set(s => { const i = s.issues.find(i => i.number === 2);
    i.prs = [PR(4, {body: "Draws it, like o/secret#9 does.\n\nCloses #2"})];
    i.mentions = [{...PR(5, {title: "Secret work", body: "Part of o/app#2"}), url: "https://github.com/o/secret/pull/5", repository: {nameWithOwner: "o/secret", isPrivate: true}}]; });
  const text = ok(f.run("summary", "o/app#2")).out;
  assert.doesNotMatch(text, /o\/secret|Secret work/);
  assert.match(text, /- #4 PR 4 \(merged\): Draws it, like \(a private reference\) does\./);
});

test("AC3 backfill lists closed stories with no summary or unproven criteria, with their PRs; --post posts one summary each, once", t => {
  const done = "## Why\nW.\n\n## Acceptance criteria\n- [x] AC1: One\n";
  const f = forge(t, world());
  f.set(s => {
    s.issues.push(issue("o/app", 5, {title: "Closed bare", state: "CLOSED", stateReason: "COMPLETED", closedAt: "2026-12-15T00:00:00Z", prs: [PR(8)]}),
      issue("o/app", 6, {title: "Closed right", state: "CLOSED", stateReason: "COMPLETED", body: done, comments: [{id: 1, body: "AC1 met: test x", createdAt: "2026-12-15T00:00:00Z", authorAssociation: "OWNER"}, {id: 2, body: "s " + SUMMARY_MARK, createdAt: "2026-12-15T00:00:01Z", authorAssociation: "OWNER"}]}),
      issue("o/app", 7, {title: "Closed, ticked, no summary", state: "CLOSED", stateReason: "COMPLETED", body: done, comments: [{id: 3, body: "AC1 met: test y", createdAt: "2026-12-15T00:00:00Z", authorAssociation: "OWNER"}]}),
      issue("o/app", 8, {title: "Untrusted", state: "CLOSED", stateReason: "COMPLETED", assoc: "NONE"}));
  });
  const list = JSON.parse(ok(f.run("backfill", "--json")).out).stories;
  assert.deepEqual(list.map(r => [r.ref, r.open, r.summary]), [["o/app#5", ["AC1"], false], ["o/app#7", [], false]]);
  assert.deepEqual(list[0].prs.map(p => [p.number, p.merged, p.mergeCommit]), [[8, true, "m8"]]);
  assert.match(ok(f.run("backfill")).out, /o\/app#5 {2}Closed bare\n {2}open: AC1\n {2}closed by: #8 merged m8 PR 8\n {2}summary: none yet/);
  assert.match(ok(f.run("backfill", "--post")).out, /o\/app#5[\s\S]*summary: added https:\/\/github\.com\/o\/app\/issues\/5[\s\S]*o\/app#7[\s\S]*summary: added/);
  assert.equal(summaries(f.issue(5)).length, 1);
  assert.match(summaries(f.issue(5))[0].body, /- \[ \] AC1: It works\n {2}Not met\./);
  assert.equal(summaries(f.issue(6)).length, 1, "a story with its record is left alone");
  assert.equal(f.issue(8).comments.length, 0, "an untrusted story gets nothing");
  ok(f.run("backfill", "--post"));
  assert.equal(summaries(f.issue(5)).length, 1, "a second run adds no second summary");
  assert.deepEqual(JSON.parse(ok(f.run("backfill", "--json")).out).stories.map(r => r.ref), ["o/app#5"], "#5 stays listed while AC1 is not met");
});

test("AC2 the record's helpers: images, a PR's first paragraph", () => {
  assert.deepEqual(imagesIn("see ![a](https://x/y.png) and <img src=\"https://u/v\"> and docs/s/one.jpg, docs/s/one.jpg"), ["https://x/y.png", "https://u/v", "docs/s/one.jpg"]);
  assert.equal(firstParagraph("<!-- t -->\n## Summary\n- Draws the list.\n- Names the blocker.\n\nMore.\n\nCloses #2"), "Draws the list. Names the blocker.");
  assert.equal(firstParagraph("Closes #2"), "");
});

test("AC4 the stories skill, the loop rules and the coordinator's brief say the story, not the PR, holds the finished record", () => {
  const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
  assert.match(read("claude/skills/stories/SKILL.md"), /The story, not the pull request, is where the finished record lives/);
  assert.match(read("claude/skills/_loop/rules.md"), /the story, not the PR, (is where the finished record lives|holds the record)/i);
  assert.match(read("claude/skills/coordinator/SKILL.md"), /the record lives on the story/);
  assert.match(read("docs/stories.md"), /## The finished record/);
});
