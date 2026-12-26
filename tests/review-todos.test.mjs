// tests/review-todos.test.mjs: story #178 (docs/plans/2026-12-16-review-todos.md). A new comment by someone else on one of
// his own open pull or merge requests becomes a Reviews to-do (tools/review-comments.mjs, the Changes watcher's review
// pass); it closes when he replies, the thread is resolved, the change ends, or by hand; his own comments and bots never
// make one; the PRs/MRs lane's red count is the bridge's counts.reviews. Fake gh and glab only: no forge is called.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {mkdirSync, writeFileSync, readFileSync, existsSync, chmodSync} from "node:fs";
import path from "node:path";
import {isBot, githubComments, gitlabComments, openReviews, reviewRow, githubQuery, repoOfUrl} from "../tools/review-comments.mjs";
import {todosSync, todosView, todosAct} from "../bridge/todos.mjs";
import {watchersLoad} from "../bridge/watchers.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const T0 = Date.parse("2026-12-16T10:00:00Z");
const iso = min => new Date(T0 + min * 60000).toISOString();
const ghc = (id, login, min, body = "a comment", extra = {}) => ({id, url: "https://github.com/me/app/pull/5#c-" + id, body, createdAt: iso(min), author: {login, __typename: extra.bot ? "Bot" : "User"}});

test("AC5: a bot is told by its account type or its name; his own comment never counts", () => {
  for (const [login, o, want] of [["dependabot[bot]", {}, true], ["ci", {typename: "Bot"}, true], ["project_12_bot_3f9a", {}, true], ["group_4_bot", {}, true], ["deploy-bot", {}, true],
    ["release_bot", {}, true], ["someone", {bot: true}, true], ["abbot", {}, false], ["alice", {typename: "User"}, false], ["robotics", {}, false]]) {
    assert.equal(isBot(login, o), want, login);
  }
  const all = githubComments({url: "u", comments: {nodes: [ghc("c1", "me", 5, "my note"), ghc("c2", "renovate[bot]", 6), ghc("c3", "ci-runner", 7, "x", {bot: true})]}, reviews: {nodes: []}, reviewThreads: {nodes: []}});
  assert.deepEqual(openReviews(all, "Me", T0), [], "his own (any case), a [bot] login, a Bot account: none");
  const gl = gitlabComments([{id: "d1", notes: [{id: 1, body: "added 2 commits", system: true, author: {username: "alice"}, created_at: iso(5)}]},
    {id: "d2", notes: [{id: 2, body: "pipeline passed", author: {username: "project_7_bot_ab12"}, created_at: iso(6)}]}], "https://git.example.com/g/r/-/merge_requests/3");
  assert.deepEqual(openReviews(gl, "me", T0), [], "a system note and a GitLab bot user: none");
});

test("AC4: open until he replies in the thread, the thread is resolved, or he answers a top-level comment; history before `since` is not new", () => {
  const pr = t => ({url: "https://github.com/me/app/pull/5", comments: {nodes: t.top || []}, reviews: {nodes: t.reviews || []}, reviewThreads: {nodes: t.threads || []}});
  // a line comment in a thread
  let c = githubComments(pr({threads: [{id: "t1", isResolved: false, path: "src/a.js", comments: {nodes: [ghc("r1", "alice", 5, "Rename this?")]}}]}));
  assert.deepEqual(openReviews(c, "me", T0).map(x => [x.id, x.path]), [["r1", "src/a.js"]]);
  c = githubComments(pr({threads: [{id: "t1", isResolved: false, comments: {nodes: [ghc("r1", "alice", 5), ghc("r2", "me", 6, "done")]}}]}));
  assert.deepEqual(openReviews(c, "me", T0), [], "he replied in the thread");
  c = githubComments(pr({threads: [{id: "t1", isResolved: true, comments: {nodes: [ghc("r1", "alice", 5)]}}]}));
  assert.deepEqual(openReviews(c, "me", T0), [], "the thread is resolved");
  c = githubComments(pr({top: [ghc("c9", "me", 9, "answered")], threads: [{id: "t1", isResolved: false, comments: {nodes: [ghc("r1", "alice", 5)]}}]}));
  assert.equal(openReviews(c, "me", T0).length, 1, "a top-level comment of his does not answer a line thread");
  c = githubComments(pr({threads: [{id: "t1", isResolved: false, comments: {nodes: [ghc("r1", "alice", 5), ghc("r2", "me", 6), ghc("r3", "alice", 7, "still?")]}}]}));
  assert.deepEqual(openReviews(c, "me", T0).map(x => x.id), ["r3"], "a new comment after his reply is open again");
  // top-level: a conversation comment and a review's own words
  c = githubComments(pr({top: [ghc("c1", "bob", 5, "Ship it?")], reviews: [{id: "v1", url: "https://github.com/me/app/pull/5#v1", body: "Two nits", submittedAt: iso(6), author: {login: "carol"}}, {id: "v2", body: "", submittedAt: iso(7), author: {login: "dan"}}]}));
  assert.deepEqual(openReviews(c, "me", T0).map(x => x.id), ["c1", "v1"], "an approval with no words is not a comment");
  c = githubComments(pr({top: [ghc("c1", "bob", 5), ghc("c2", "me", 8, "yes")], reviews: [{id: "v1", body: "late", submittedAt: iso(9), author: {login: "carol"}}]}));
  assert.deepEqual(openReviews(c, "me", T0).map(x => x.id), ["v1"], "his later top-level comment answers the ones before it");
  c = githubComments(pr({top: [ghc("c1", "bob", -5)]}));
  assert.deepEqual(openReviews(c, "me", T0), [], "before the first pass: history");
  // GitLab: a resolvable discussion and a plain note
  const url = "https://git.example.com/g/sub/r/-/merge_requests/3";
  const n = (id, user, min, extra = {}) => ({id, body: "note " + id, author: {username: user}, created_at: iso(min), ...extra});
  let g = gitlabComments([{id: "d1", notes: [n(11, "alice", 5, {resolvable: true, resolved: false, position: {new_path: "lib/x.rb"}})]}, {id: "d2", individual_note: true, notes: [n(12, "bob", 6)]}], url);
  assert.deepEqual(openReviews(g, "me", T0).map(x => [x.id, x.url, x.path || ""]), [["11", url + "#note_11", "lib/x.rb"], ["12", url + "#note_12", ""]]);
  g = gitlabComments([{id: "d1", notes: [n(11, "alice", 5, {resolvable: true, resolved: true})]}, {id: "d2", notes: [n(12, "bob", 6)]}, {id: "d3", notes: [n(13, "me", 7)]}], url);
  assert.deepEqual(openReviews(g, "me", T0), [], "resolved; and his later note answers the plain one");
  g = gitlabComments([{id: "d1", notes: [n(11, "alice", 5, {resolvable: true, resolved: false}), n(14, "me", 6, {resolvable: true, resolved: false})]}], url);
  assert.deepEqual(openReviews(g, "me", T0), [], "his reply in the discussion");
});

test("AC2: the row says who said what, on which change, and links straight to the comment", () => {
  const change = {id: "app#5", title: "Add a thing", url: "https://github.com/me/app/pull/5"};
  const r = reviewRow({id: "PRRC_kw1", author: "alice", body: "Can we rename this?\nIt reads oddly.", url: "https://github.com/me/app/pull/5#discussion_r1", path: "src/a.js", at: T0}, change, "github");
  assert.deepEqual([r.ext, r.title, r.url, r.repo, r.change], ["review:github:app#5:PRRC_kw1", "alice on app#5: Can we rename this?", "https://github.com/me/app/pull/5#discussion_r1", "me/app", "app#5"]);
  assert.match(r.detail, /^Can we rename this\?\nIt reads oddly\.\n\nOn src\/a\.js\n\nIn app#5: Add a thing$/);
  assert.equal(repoOfUrl("https://git.example.com/g/sub/r/-/merge_requests/3"), "g/sub/r");
  const q = githubQuery([{owner: "me", name: "app", number: 5}, {owner: "o", name: "x", number: 9}]);
  assert.match(q, /^query\(\$o0: String!, \$n0: String!, \$p0: Int!, \$o1: String!/);
  assert.ok(!q.includes("me/app") && !q.includes('"me"'), "owner and name are variables, never query text");
});

test("AC4, AC3: the bridge's review rows: a sync covers the whole source, a tick is a dismiss that sticks, counts.reviews and reviewsBy", () => {
  const box = {last: 0, next: 0, todos: []};
  const row = (k, change = "app#5") => ({ext: "review:github:" + change + ":" + k, title: "alice on " + change + ": " + k, repo: "me/app", url: "https://github.com/me/app/pull/5#" + k, change});
  let r = todosSync(box, {source: "review", repos: ["me/app"], rows: [row("a"), row("b"), row("c", "app#6")]}, T0);
  assert.equal(r.added.length, 3);
  let v = todosView(box, null, {now: T0});
  assert.equal(v.counts.reviews, 3); assert.deepEqual(v.counts.reviewsBy, {"app#5": 2, "app#6": 1});
  const a = v.todos.find(t => t.ext.endsWith(":a"));
  assert.deepEqual([a.tag, a.kind, a.change, a.actions], ["Review", "for-you", "app#5", ["done"]]);
  assert.equal(v.counts.forYou, 3, "a review row waits on his reply: counted in Needs you (unlike an issue row, his backlog)");
  // by hand: the tick is a dismiss: the next sync that still lists it keeps it done
  todosAct(box, a.id, "done", T0 + 1, {}, undefined, undefined, true);
  v = todosView(box, null, {now: T0 + 1});
  assert.equal(v.counts.reviews, 2, "the count drops at once");
  const done = v.todos.find(t => t.id === a.id);
  assert.deepEqual([done.done, done.status.text, done.actions], [true, "Handled", ["undo"]]);
  todosSync(box, {source: "review", repos: ["me/app"], rows: [row("a"), row("b"), row("c", "app#6")]}, T0 + 2);
  assert.equal(todosView(box, null, {now: T0 + 2}).counts.reviews, 2, "the same comment never comes back");
  todosSync(box, {source: "review", repos: ["me/app"], rows: [{...row("a"), title: "alice on app#5: a (edited)"}, row("b"), row("c", "app#6")]}, T0 + 2);
  assert.equal(todosView(box, null, {now: T0 + 2}).counts.reviews, 2, "nor when it is edited");
  // by itself: a sync that leaves a row out ticks it, whatever its repo; an empty sync ticks every one
  r = todosSync(box, {source: "review", repos: ["me/app"], rows: [row("b")]}, T0 + 3);
  v = todosView(box, null, {now: T0 + 3});
  assert.equal(v.counts.reviews, 1);
  assert.equal(v.todos.find(t => t.ext.endsWith(":c")).doneBy, "source");
  todosSync(box, {source: "review", repos: [], rows: []}, T0 + 4);
  assert.equal(todosView(box, null, {now: T0 + 4}).counts.reviews, 0);
  assert.throws(() => todosSync(box, {source: "review", repos: ["me/app"], rows: [{...row("z"), url: ""}]}, T0), /needs the comment's link/);
  assert.throws(() => todosSync(box, {source: "issue", repos: ["me/app"], rows: [{ext: "issue:github:me/app#1", title: "x", repo: "me/app", change: "app#1"}]}, T0), /change is a review row's/);
  assert.throws(() => todosSync(box, {source: "issue", repos: [], rows: []}, T0), /repos is the list/, "only the review source may name no repos");
});

// ---------------------------------------------------------------- a real throwaway bridge, fake gh and glab
const FAKE = (name, dir) => `#!${process.execPath}
const fs = require("fs"), path = require("path");
const dir = ${JSON.stringify(dir)};
const a = process.argv.slice(2);
fs.appendFileSync(path.join(dir, "calls.log"), ${JSON.stringify(name)} + " " + a.map(x => x.startsWith("query=") ? "query=<...>" : x).join(" ") + "\\n");
const w = JSON.parse(fs.readFileSync(path.join(dir, "world.json"), "utf8"));
const out = v => { process.stdout.write(JSON.stringify(v === undefined ? [] : v)); process.exit(0); };
${name === "gh" ? `
if (a[0] === "api" && a[1] === "graphql") {
  if (w.gqlFail) { console.error(w.gqlFail); process.exit(1); }
  const v = {}; for (let i = 2; i < a.length; i++) if (a[i] === "-f" || a[i] === "-F") { const [k, ...r] = a[i + 1].split("="); v[k] = r.join("="); }
  const data = {viewer: {login: "me"}};
  for (let i = 0; v["o" + i]; i++) data["p" + i] = {pullRequest: (w.gql || {})[v["o" + i] + "/" + v["n" + i] + "#" + v["p" + i]] || null};
  out({data});
}
if (a[0] === "api" && a[1] === "rate_limit") out({resources: {graphql: {remaining: 0, reset: Math.floor(Date.now() / 1000) + 600}}});
if (a[0] === "search" && a.includes("--review-requested")) out([]);
if (a[0] === "search" && a.includes("--closed")) out([]);
if (a[0] === "search") out(w.mine);
if (a[0] === "pr" && a[1] === "view") out(w.view[a[2]]);
` : `
const p = a[a.length - 1];
if (p === "user") out({username: "me"});
if (p.startsWith("merge_requests?scope=created_by_me&state=opened")) out(w.glMine);
if (p.startsWith("merge_requests?")) out([]);
const m = /merge_requests\\/(\\d+)(\\/.*)?$/.exec(p);
if (m && m[2] === "/discussions?per_page=100&page=1") out(w.glDiscussions || []);
if (m && String(m[2] || "").startsWith("/discussions?per_page=100&page=")) out([]);
if (m && m[2] === "/approvals") out({});
if (m) out(w.glView);
`}
console.error("fake ${name}: unknown call " + a.join(" ")); process.exit(1);
`;

function raw(port, method, p, headers = {}, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const req = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {...(data ? {"content-type": "application/json"} : {}), ...headers}}, res => {
      let text = ""; res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, json, text}); });
    });
    req.on("error", reject); if (data) req.write(data); req.end();
  });
}

test("AC1, AC2, AC4, AC5: the Changes watcher makes a Reviews to-do on the pass after a comment (GitHub, then GitLab); one graphql call; closes on his reply", async t => {
  const fake = tempDir(t, "nr-rv-"), dir = tempDir(t, "nr-rv-"), agents = tempDir(t, "nr-rv-"), port = testPort();
  for (const n of ["gh", "glab"]) { writeFileSync(path.join(fake, n), FAKE(n, fake)); chmodSync(path.join(fake, n), 0o755); }
  const world = w => writeFileSync(path.join(fake, "world.json"), JSON.stringify(w));
  const calls = () => existsSync(path.join(fake, "calls.log")) ? readFileSync(path.join(fake, "calls.log"), "utf8") : "";
  const gql = () => calls().split("\n").filter(l => l.startsWith("gh api graphql")).length;
  const url = "https://github.com/me/app/pull/5";
  const at = min => new Date(Date.now() + min * 60000).toISOString();
  const pr = updatedAt => ({repository: {name: "app", nameWithOwner: "me/app"}, number: 5, title: "Add a thing", url, state: "OPEN", isDraft: false, updatedAt, author: {login: "me"}, commentsCount: 0});
  const view = updatedAt => ({number: 5, title: "Add a thing", url, state: "OPEN", isDraft: false, headRefName: "thing", baseRefName: "main", updatedAt, author: {login: "me"}, mergeable: "MERGEABLE", statusCheckRollup: [], comments: [], reviews: []});
  const node = (comments, threads = []) => ({url, comments: {nodes: comments}, reviews: {nodes: []}, reviewThreads: {nodes: threads}});
  const c = (id, login, min, body, typename = "User") => ({id, url: url + "#issuecomment-" + id, body, createdAt: at(min), author: {login, __typename: typename}});
  const u0 = at(0);
  world({mine: [pr(u0)], view: {[url]: view(u0)}, gql: {"me/app#5": node([])}});
  const st = path.join(dir, "jobs", "state");
  mkdirSync(st, {recursive: true});
  writeFileSync(path.join(st, "watchers.json"), JSON.stringify({disk: {on: false}, worktrees: {on: false}, processes: {on: false}, changes: {on: true}}));
  const env = {...process.env, PATH: fake + path.delimiter + process.env.PATH, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_WATCHERS_TICK_MS: "200",
    BRIDGE_WATCHERS_GH: path.join(fake, "no-such-gh"), BRIDGE_WATCHERS_LAUNCH_AGENTS: agents};
  delete env.WATCHER_BY_BRIDGE;
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude"], {env, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  stopFirst(t, child);
  await bridgeUp(child, () => out);
  const page = await raw(port, "GET", "/board/");
  const key = (/name="board-key" content="([^"]*)"/.exec(page.text) || [])[1];
  const board = {"x-board-key": key, "sec-fetch-site": "same-origin"};
  const until = async (f, ms = 30000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out:\n" + out); await new Promise(r => setTimeout(r, 100)); } };
  const entry = () => watchersLoad(path.join(st, "watchers-state.json")).watchers.changes;
  const runNow = async () => { const was = (entry() || {}).at || 0; const r = await raw(port, "POST", "/v1/watchers/changes/run", board, {}); assert.equal(r.status, 200, r.text); await until(() => { const e = entry(); return e && e.at > was && !e.pid; }); const e = entry(); assert.equal(e.error, undefined, "a good pass:\n" + out); return e; };
  const todos = async () => (await raw(port, "GET", "/v1/todos")).json;
  const reviews = async () => (await todos()).todos.filter(x => x.source === "review" && !x.done);

  // pass 1: no comment yet (and it sets `since`, so the comments below are new)
  await runNow();
  assert.equal(gql(), 1, "the first pass reads the change once");
  assert.deepEqual(await reviews(), []);
  await runNow();
  assert.equal(gql(), 1, "nothing moved and nothing open: no graphql call");

  // pass 3: alice comments, the change's updatedAt moves; his own comment and a bot's make nothing
  const u1 = at(2);
  world({mine: [pr(u1)], view: {[url]: view(u1)}, gql: {"me/app#5": node([c("11", "alice", 1, "Can we rename this?"), c("12", "me", 0.5, "a note to self"), c("13", "ci-helper[bot]", 1.6, "coverage 80%"), c("14", "lint", 1.7, "3 warnings", "Bot")])}});
  await runNow();
  assert.equal(gql(), 2, "ONE graphql call for the pass");
  let rv = await reviews();
  assert.equal(rv.length, 1, JSON.stringify(rv));
  assert.deepEqual([rv[0].title, rv[0].url, rv[0].tag, rv[0].change, rv[0].kind], ["alice on app#5: Can we rename this?", url + "#issuecomment-11", "Review", "app#5", "for-you"]);
  let j = await todos();
  assert.deepEqual([j.counts.reviews, j.counts.reviewsBy], [1, {"app#5": 1}]);
  const w = (await raw(port, "GET", "/v1/watchers")).json.watchers.find(x => x.id === "changes");
  assert.equal(w.state === "error", false);

  // pass 4: nothing moved, a row is open: read again (a resolve may not move updatedAt), still one call
  await runNow();
  assert.equal(gql(), 3);
  assert.equal((await reviews()).length, 1);

  // pass 5: he replies: the row closes by itself
  const u2 = at(4);
  world({mine: [pr(u2)], view: {[url]: view(u2)}, gql: {"me/app#5": node([c("11", "alice", 1, "Can we rename this?"), c("15", "me", 3, "Renamed")])}});
  await runNow();
  assert.deepEqual(await reviews(), []);
  j = await todos();
  assert.equal(j.counts.reviews, 0);
  assert.equal(j.todos.find(x => x.source === "review").doneBy, "source");

  // a rate limit: the pass waits (not a failure), the row it had stays
  const u3 = at(6);
  world({mine: [pr(u3)], view: {[url]: view(u3)}, gql: {"me/app#5": node([c("16", "bob", 5, "One more thing")])}});
  await runNow();
  assert.equal((await reviews()).length, 1);
  world({mine: [pr(at(8))], view: {[url]: view(at(8))}, gqlFail: "GraphQL: API rate limit exceeded for user ID 1."});
  assert.equal((await raw(port, "POST", "/v1/watchers/changes/run", board, {})).status, 200);
  const e = await until(() => { const x = entry(); return x && x.waitUntil && !x.pid ? x : null; });
  assert.equal(e.error, undefined, "a wait, not a failure");
  assert.match(e.wait, /GitHub is limiting us until/);
  assert.equal((await reviews()).length, 1, "a failed read never reads as answered");
  assert.ok(existsSync(path.join(st, "github-limit.json")), "the limit file is written for every GitHub caller");
  writeFileSync(path.join(st, "github-limit.json"), "{}");

  // GitLab: the bridge's code host moves; a note on his MR becomes a row with its #note link
  const glUrl = "https://git.example.com/grp/sub/svc/-/merge_requests/7";
  const mr = upd => ({iid: 7, title: "Fix the thing", web_url: glUrl, state: "opened", draft: false, source_branch: "fix", target_branch: "main", source_project_id: 1, target_project_id: 1, updated_at: upd, author: {username: "me"}, user_notes_count: 1, references: {full: "grp/sub/svc!7"}});
  const g1 = at(10);
  world({glMine: [mr(g1)], glView: {...mr(g1), head_pipeline: {status: "success"}}, glDiscussions: [{id: "dd1", notes: [{id: 701, body: "Why this default?", author: {username: "carol"}, created_at: at(9), resolvable: true, resolved: false, position: {new_path: "app/x.rb"}}]},
    {id: "dd2", notes: [{id: 702, body: "pipeline note", author: {username: "project_3_bot_ab"}, created_at: at(9)}]}]});
  assert.equal((await raw(port, "POST", "/v1/code-host", board, {host: "gitlab"})).status, 200);
  assert.equal((await raw(port, "POST", "/v1/watchers/changes", board, {gitlabHost: "git.example.com"})).status, 200);
  await runNow();
  rv = await reviews();
  assert.deepEqual(rv.map(x => [x.title, x.url, x.change]), [["carol on grp/sub/svc!7: Why this default?", glUrl + "#note_701", "grp/sub/svc!7"]], "the GitHub row closed with its host; the GitLab one is new");
  assert.match(calls(), /glab api --hostname git\.example\.com projects\/grp%2Fsub%2Fsvc\/merge_requests\/7\/discussions\?per_page=100/);
  // resolved on GitLab: closes
  world({glMine: [mr(at(12))], glView: {...mr(at(12)), head_pipeline: {status: "success"}}, glDiscussions: [{id: "dd1", notes: [{id: 701, body: "Why this default?", author: {username: "carol"}, created_at: at(9), resolvable: true, resolved: true}]}]});
  await runNow();
  assert.deepEqual(await reviews(), []);
});

test("the pass: a partial GitHub answer is read (the change it would not answer keeps its rows and waits); no answer at all fails the pass; GitLab reads every page", async t => {
  const {reviewPass} = await import("../tools/review-comments.mjs");
  const d = tempDir(t, "nr-rvp-");
  const js = (name, body) => { const f = path.join(d, name); writeFileSync(f, `#!${process.execPath}\nconst fs = require("fs"), path = require("path"); const dir = ${JSON.stringify(d)}; const a = process.argv.slice(2);\n${body}\n`); chmodSync(f, 0o755); return f; };
  const bridge = js("bridge", `if (a[0] === "--change-list") { process.stdout.write(fs.readFileSync(path.join(dir, "changes.json"), "utf8")); process.exit(0); }
if (a[0] === "--todo-sync-file") { fs.copyFileSync(a[1], path.join(dir, "sent.json")); process.exit(0); }
process.exit(2);`);
  const gh = js("gh", `fs.appendFileSync(path.join(dir, "gh.log"), a[0] + " " + a[1] + "\\n"); const w = JSON.parse(fs.readFileSync(path.join(dir, "gh.json"), "utf8")); if (w.out) process.stdout.write(JSON.stringify(w.out)); if (w.err) console.error(w.err); process.exit(w.code || 0);`);
  const glab = js("glab", `const p = a[a.length - 1]; fs.appendFileSync(path.join(dir, "glab.log"), p + "\\n"); if (p === "user") { process.stdout.write(JSON.stringify({username: "me"})); process.exit(0); }
const n = +(/page=(\\d+)$/.exec(p) || [0, 0])[1]; const list = n === 1 ? Array.from({length: 100}, (_, i) => ({id: "s" + i, notes: [{id: 9000 + i, system: true, body: "x", created_at: "2026-12-16T09:00:00Z", author: {username: "me"}}]})) : n === 2 ? [{id: "d", notes: [{id: 77, body: "Late note", created_at: new Date(Date.now() + 60000).toISOString(), author: {username: "erin"}}]}] : [];
process.stdout.write(JSON.stringify(list));`);
  const sent = () => JSON.parse(readFileSync(path.join(d, "sent.json"), "utf8"));
  const ch = (id, n, updated) => ({id, url: "https://github.com/me/app/pull/" + n, state: "open", role: "mine", updated, title: "T" + n});
  writeFileSync(path.join(d, "changes.json"), JSON.stringify([ch("app#1", 1, "u1"), ch("app#2", 2, "u1")]));
  const later = new Date(Date.now() + 60000).toISOString();
  const pr = {url: "https://github.com/me/app/pull/1", comments: {nodes: [{id: "c1", url: "https://github.com/me/app/pull/1#c1", body: "Hm?", createdAt: later, author: {login: "alice", __typename: "User"}}]}, reviews: {nodes: []}, reviewThreads: {nodes: []}};
  writeFileSync(path.join(d, "gh.json"), JSON.stringify({code: 1, err: "GraphQL: Could not resolve to a PullRequest with the number of 2.", out: {data: {viewer: {login: "me"}, p0: {pullRequest: pr}, p1: {pullRequest: null}}}}));
  let r = reviewPass({bridge: [bridge], dir: d, gh: [gh], now: Date.now()});
  assert.equal(r.read, 1, "the alias that answered is read although gh exited 1");
  assert.deepEqual(sent().rows.map(x => x.title), ["alice on app#1: Hm?"]);
  r = reviewPass({bridge: [bridge], dir: d, gh: [gh], now: Date.now()});
  assert.equal(r.asked, 1, "the one GitHub would not answer is not asked again every pass (app#1 is: it has an open row)");
  writeFileSync(path.join(d, "gh.json"), JSON.stringify({code: 1, err: "HTTP 502: Bad Gateway"}));
  assert.throws(() => reviewPass({bridge: [bridge], dir: d, gh: [gh], now: Date.now()}), /gh api graphql: HTTP 502/);
  // GitLab: the 101st discussion is on page 2
  const g = tempDir(t, "nr-rvg-");
  for (const f of ["bridge", "glab"]) { writeFileSync(path.join(g, f), readFileSync(path.join(d, f), "utf8").replace(JSON.stringify(d), JSON.stringify(g))); chmodSync(path.join(g, f), 0o755); }
  writeFileSync(path.join(g, "changes.json"), JSON.stringify([{id: "grp/r!4", url: "https://git.example.com/grp/r/-/merge_requests/4", state: "open", updated: "x", title: "MR"}]));
  r = reviewPass({bridge: [path.join(g, "bridge")], forge: "gitlab", dir: g, glab: [path.join(g, "glab")], now: Date.now() - 1000});
  assert.deepEqual(JSON.parse(readFileSync(path.join(g, "sent.json"), "utf8")).rows.map(x => [x.title, x.url]), [["erin on grp/r!4: Late note", "https://git.example.com/grp/r/-/merge_requests/4#note_77"]]);
  assert.match(readFileSync(path.join(g, "glab.log"), "utf8"), /page=1\n.*page=2\n$/, "page 2 was short: the end");
});
