// tests/diff.test.mjs — Changes on a Work row or an MRs row (story #322, bridge/diff.mjs, GET /v1/diff): the parsers,
// the secrets rule, a real temp repo read as a worktree and as a branch against its base (AC1), one file's rows (AC2),
// the size caps (AC4: too big says so with its counts, no diff is run), secrets listed as hidden and never read (AC4),
// and the route on a throwaway bridge, on every route list (AC5). Every repo, path and secret here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {execFileSync} from "node:child_process";
import {randomBytes} from "node:crypto";
import {mkdirSync, writeFileSync, realpathSync} from "node:fs";
import path from "node:path";
import {secretPath, parseNumstat, parseNameStatus, parseDiff, repoMatches, diffList, diffFile, whereForAgent, whereForChange, gitRunner, DIFF_MAX_FILES, DIFF_MAX_FILE_LINES, RELAY_FIT} from "../bridge/diff.mjs";
import {RPC_CHUNK, RPC_MAX_CHUNKS} from "../bridge/phonerelay.mjs";
import {appBoardRouteOk, boardRouteOk} from "../bridge/board.mjs";
import {routeOk as linkRouteOk, QUERY_RE} from "../board/src/Bridge/Link.js";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const ENV = {...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1"};
const git = (cwd, ...args) => execFileSync("git", args, {cwd, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]});
const lines = (n, w = "line") => Array.from({length: n}, (_, i) => w + " " + (i + 1)).join("\n") + "\n";

test("secretPath: .env and keys and credentials by name or folder; the example shapes and ordinary files are not", () => {
  for (const p of [".env", "app/.env", ".env.local", "prod.env", "certs/server.pem", "x.key", "id_rsa", "id_ed25519.pub", "config/credentials.json", "secrets.yml", ".npmrc", ".netrc", "home/.ssh/config", ".aws/config", "infra/main.tfvars", "AuthKey_ABC.p8", "service-account.json"]) assert.ok(secretPath(p), p);
  for (const p of [".env.example", ".env.sample", "src/env.ts", "README.md", "keyboard.js", "docs/secrets-policy-not.md".replace("secrets-policy-not", "policy"), "bridge/redact.mjs", "monkey.txt"]) assert.ok(!secretPath(p), p);
});

test("parseNumstat and parseNameStatus: counts, a rename's two names, a binary file", () => {
  const ns = parseNumstat("3\t1\ta.txt\0" + "0\t0\t\0b.txt\0c.txt\0" + "-\t-\timg.png\0");
  assert.deepEqual(ns, [{path: "a.txt", added: 3, removed: 1, binary: false}, {path: "c.txt", old: "b.txt", added: 0, removed: 0, binary: false}, {path: "img.png", added: 0, removed: 0, binary: true}]);
  assert.deepEqual(parseNameStatus("M\0a.txt\0R100\0b.txt\0c.txt\0A\0n.txt\0D\0gone.txt\0"), {"a.txt": "changed", "c.txt": "renamed", "n.txt": "added", "gone.txt": "deleted"});
});

test("parseDiff: hunk header, context, added and removed rows with old and new numbers; headers left out", () => {
  const d = "diff --git a/a.txt b/a.txt\nindex 1..2 100644\n--- a/a.txt\n+++ b/a.txt\n@@ -2,3 +2,3 @@ fn\n keep\n-old\n+new\n same\n\\ No newline at end of file\n";
  assert.deepEqual(parseDiff(d), [{k: "h", t: "@@ -2,3 +2,3 @@ fn"}, {k: "c", o: 2, n: 2, t: "keep"}, {k: "r", o: 3, t: "old"}, {k: "a", n: 3, t: "new"}, {k: "c", o: 4, n: 4, t: "same"}]);
  const long = parseDiff("@@ -1 +1 @@\n+" + "x".repeat(5000) + "\n")[1].t;
  assert.ok(long.length <= 2001 && long.endsWith("…"), "a very long line is cut");
});

test("repoMatches: an origin URL names owner/name over https or ssh, never a longer name", () => {
  assert.ok(repoMatches("git@github.com:owner/proj.git", "owner/proj"));
  assert.ok(repoMatches("https://github.com/owner/proj", "owner/proj"));
  assert.ok(repoMatches("https://gitlab.example.com/group/sub/proj.git", "group/sub/proj"));
  assert.ok(!repoMatches("git@github.com:owner/proj2.git", "owner/proj"));
  assert.ok(!repoMatches("", "owner/proj"));
});

// A repo "proj" on main, a worktree on branch feat with a committed edit, a rename, a binary, a too-big file, a .env
// committed; then an uncommitted edit, an untracked file and an untracked secret.
function makeRepo(t) {
  const root = realpathSync(tempDir(t, "rh-diff-")), repo = path.join(root, "proj"), wt = path.join(root, "proj-wt", "feat");
  mkdirSync(repo);
  git(repo, "init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "a.txt"), lines(10));
  writeFileSync(path.join(repo, "b.txt"), lines(20, "b"));
  git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "base");
  git(repo, "remote", "add", "origin", "git@github.com:owner/proj.git");
  git(repo, "worktree", "add", "-q", "-b", "feat", wt);
  writeFileSync(path.join(wt, "a.txt"), lines(10).replace("line 3\n", "line three\n"));
  git(wt, "mv", "b.txt", "c.txt");
  writeFileSync(path.join(wt, "img.bin"), Buffer.from([0, 1, 2, 0, 3]));
  writeFileSync(path.join(wt, "big.txt"), lines(DIFF_MAX_FILE_LINES + 1));
  writeFileSync(path.join(wt, ".env"), "API_TOKEN=made-up-value-123\n");
  git(wt, "add", "-A"); git(wt, "commit", "-q", "-m", "feat work");
  writeFileSync(path.join(wt, "a.txt"), lines(10).replace("line 3\n", "line three\n") + "line 11\n");
  writeFileSync(path.join(wt, "new.txt"), "hello\nworld\n");
  writeFileSync(path.join(wt, "config.pem"), "-----BEGIN PRIVATE KEY-----\nmadeup\n");
  return {repo, wt};
}
const spy = () => { const real = gitRunner(), calls = []; return {calls, git: (args, cwd) => { calls.push(args); return real(args, cwd); }}; };
const byPath = r => Object.fromEntries(r.files.map(f => [f.path, f]));

test("AC1 a worktree: committed and uncommitted work and untracked files against main, with counts; AC4 secrets hidden, too big flagged", async t => {
  const {repo, wt} = makeRepo(t), s = spy();
  const where = await whereForAgent({worktree: wt, branch: "feat", repo: "proj"}, [repo], {git: s.git});
  assert.equal(where.mode, "worktree");
  const r = await diffList({kind: "agent", id: "w1", label: "made up"}, where, {git: s.git});
  const f = byPath(r);
  assert.equal(r.base, "main");
  assert.deepEqual([f["a.txt"].added, f["a.txt"].removed], [2, 1], "the uncommitted line counts too");
  assert.equal(f["c.txt"].status, "renamed"); assert.equal(f["c.txt"].old, "b.txt");
  assert.equal(f["img.bin"].binary, true);
  assert.equal(f["big.txt"].tooBig, true); assert.equal(f["big.txt"].added, DIFF_MAX_FILE_LINES + 1, "too big still says its counts");
  assert.deepEqual(f["new.txt"], {path: "new.txt", added: 2, removed: 0, binary: false, status: "added", untracked: true});
  assert.deepEqual(f[".env"], {path: ".env", status: "added", hidden: true}, "a secret is listed with no counts");
  assert.equal(f["config.pem"].hidden, true, "an untracked secret too");
  assert.ok(!JSON.stringify(r).includes("made-up-value"), "never its contents");
  assert.equal(r.total.files, 7); assert.equal(r.more, 0);

  const a = await diffFile({kind: "agent", id: "w1"}, where, "a.txt", {git: s.git});
  assert.deepEqual(a.lines.filter(l => l.k !== "c" && l.k !== "h"), [{k: "r", o: 3, t: "line 3"}, {k: "a", n: 3, t: "line three"}, {k: "a", n: 11, t: "line 11"}]);
  const n = await diffFile({kind: "agent", id: "w1"}, where, "new.txt", {git: s.git});
  assert.deepEqual(n.lines.filter(l => l.k === "a").map(l => l.t), ["hello", "world"], "an untracked file is all added");
  const big = await diffFile({kind: "agent", id: "w1"}, where, "big.txt", {git: s.git});
  assert.deepEqual([big.tooBig, big.lines.length, big.added], [true, 0, DIFF_MAX_FILE_LINES + 1]);

  s.calls.length = 0;
  for (const p of [".env", "config.pem"]) await assert.rejects(diffFile({kind: "agent", id: "w1"}, where, p, {git: s.git}), e => e.code === 403 && e.errCode === "secret", p);
  await assert.rejects(diffFile({kind: "agent", id: "w1"}, where, "../outside.txt", {git: s.git}), e => e.code === 422, "only a path the list names");
  assert.ok(!s.calls.some(c => c.includes(".env") || c.includes("config.pem")), "git never ran on a secret: " + JSON.stringify(s.calls));
  assert.ok(!s.calls.some(c => c.includes("diff") && c.includes("big.txt")), "no diff is run for a too-big file");
});

test("AC1 a branch (no worktree) and an MRs row: committed work only, against the base; the repo found by origin", async t => {
  const {repo} = makeRepo(t);
  const w = await whereForAgent({branch: "feat", repo: "proj"}, [repo]);
  assert.equal(w.mode, "branch");
  const f = byPath(await diffList({kind: "agent", id: "w1"}, w));
  assert.deepEqual([f["a.txt"].added, f["a.txt"].removed], [1, 1], "the uncommitted line does not count");
  assert.equal(f["new.txt"], undefined);
  const c = await whereForChange({id: "owner/proj#3", repo: "owner/proj", source: "feat", target: "main"}, [repo]);
  const cl = await diffList({kind: "change", id: "owner/proj#3"}, c);
  assert.equal(cl.base, "main"); assert.ok(byPath(cl)["c.txt"]);
  await assert.rejects(whereForChange({repo: "owner/other", source: "feat"}, [repo]), e => e.code === 422 && /Can't find/.test(e.message));
  await assert.rejects(whereForChange({repo: "owner/proj", source: "nope"}, [repo]), e => e.code === 422 && /not on this Mac/.test(e.message));
  await assert.rejects(whereForAgent({worktree: "/no/such/place"}, [repo]), e => e.code === 422);
  await assert.rejects(whereForAgent({}, [repo]), e => e.code === 422 && /no worktree or branch/.test(e.message));
});

test("review: a file name with glob characters is read literally, never as a pattern that pulls in .env", async t => {
  const {repo, wt} = makeRepo(t);
  writeFileSync(path.join(wt, ".en[v]"), "plain\n");
  git(wt, "add", "-A"); git(wt, "commit", "-q", "-m", "a glob name"); // tracked, so its diff goes through a pathspec
  const where = await whereForAgent({worktree: wt, branch: "feat", repo: "proj"}, [repo]);
  const f = await diffFile({kind: "agent", id: "w1"}, where, ".en[v]");
  assert.ok(!JSON.stringify(f).includes("made-up-value"), "the secret's rows never come with it");
  assert.deepEqual(f.lines.filter(l => l.k === "a").map(l => l.t), ["plain"]);
});

test("review: a worktree folder now on another branch is not this row's work: its branch is read instead", async t => {
  const {repo, wt} = makeRepo(t);
  git(wt, "stash", "-u", "-q"); git(wt, "checkout", "-q", "-b", "other");
  const w = await whereForAgent({worktree: wt, branch: "feat", repo: "proj"}, [repo]);
  assert.equal(w.mode, "branch"); assert.equal(w.ref, "feat");
});

test("AC4 a worktree outside the repos the bridge reads is refused", async t => {
  const {wt} = makeRepo(t), other = realpathSync(tempDir(t, "rh-diff-other-"));
  await assert.rejects(whereForAgent({worktree: wt}, [other]), e => e.code === 422 && /not in a repo the bridge watches/.test(e.message));
});

test("AC4 more files than the list holds: the first ones, sorted, and `more` counts the rest", async t => {
  const root = realpathSync(tempDir(t, "rh-diff-many-")), repo = path.join(root, "many");
  mkdirSync(repo); git(repo, "init", "-q", "-b", "main");
  writeFileSync(path.join(repo, "x"), "x\n"); git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "base");
  git(repo, "checkout", "-q", "-b", "lots");
  for (let i = 0; i <= DIFF_MAX_FILES; i++) writeFileSync(path.join(repo, "f" + String(i).padStart(4, "0") + ".txt"), "n\n");
  git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "many");
  const r = await diffList({kind: "agent", id: "x"}, await whereForAgent({branch: "lots", repo: "many"}, [repo]));
  assert.equal(r.files.length, DIFF_MAX_FILES); assert.equal(r.more, 1); assert.equal(r.total.files, DIFF_MAX_FILES + 1); assert.equal(r.total.added, DIFF_MAX_FILES + 1);
});

test("AC4 a file whose rows do not compress past the relay's room answers tooBig for every client; the room fits the relay", async () => {
  assert.ok(RELAY_FIT <= RPC_CHUNK * RPC_MAX_CHUNKS * 3 / 4, "the cap is under what the relay carries");
  const rnd = () => randomBytes(1)[0] / 256;
  const noise = () => Array.from({length: 100}, () => { const c = 35 + Math.floor(rnd() * 91); return String.fromCharCode(c === 92 ? 33 : c); }).join("");
  const body = Array.from({length: 1960}, () => "+" + noise()).join("\n") + "\n";
  assert.ok(body.length < 200 * 1024, "under the byte cap, so only the relay check can catch it");
  const fake = async args => {
    if (args[0] === "merge-base") return {ok: true, code: 0, out: "a".repeat(40) + "\n"};
    if (args[0] === "log") return {ok: true, code: 0, out: "b".repeat(40) + " 1700000000\n"};
    if (args.includes("--numstat")) return {ok: true, code: 0, out: "1960\t0\tnoise.txt\0"};
    if (args.includes("--name-status")) return {ok: true, code: 0, out: "A\0noise.txt\0"};
    return {ok: true, code: 0, out: "diff --git a/noise.txt b/noise.txt\n--- /dev/null\n+++ b/noise.txt\n@@ -0,0 +1,1960 @@\n" + body};
  };
  const r = await diffFile({kind: "agent", id: "x"}, {dir: "/made/up", mode: "branch", ref: "feat", base: "main"}, "noise.txt", {git: fake});
  assert.deepEqual([r.tooBig, r.lines.length, r.added], [true, 0, 1960]);
});

test("review: credentials- or secrets-named code is shown; a fork's change and an ended change say why there is nothing", async t => {
  assert.ok(!secretPath("app/tools/secrets.sh") && !secretPath("lib/credentials.ts"));
  assert.ok(secretPath("secrets.json") && secretPath("config/credentials.yml"));
  const {repo} = makeRepo(t);
  await assert.rejects(whereForChange({repo: "owner/proj", source: "main", target: "main"}, [repo]), e => e.code === 422 && /fork/.test(e.message));
  await assert.rejects(whereForChange({repo: "owner/proj", source: "feat", target: "main", state: "merged"}, [repo]), e => e.code === 422 && /merged/.test(e.message));
});

test("AC5 routes: GET /v1/diff is on the board's list, the app's board list and the relay check; nothing else on that path", () => {
  assert.ok(boardRouteOk("GET", "/v1/diff") && appBoardRouteOk("GET", "/v1/diff") && linkRouteOk("GET", "/v1/diff"));
  for (const bad of [["POST", "/v1/diff"], ["GET", "/v1/diff/x"], ["GET", "/v1/diffs"]]) assert.ok(!boardRouteOk(...bad) && !appBoardRouteOk(...bad) && !linkRouteOk(...bad), bad.join(" "));
  assert.ok(QUERY_RE.test("change=owner%2Fproj%2333&file=src%2Fa%20b.ts"), "a percent-encoded query passes the relay's rule");
});

function raw(port, method, p, headers) {
  return new Promise((resolve, reject) => {
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); r.end();
  });
}

test("AC1/AC2/AC4/AC5 the route on a throwaway bridge: a Work row and an MRs row list and show; a secret is 403; bad asks are plain errors", async t => {
  const {repo, wt} = makeRepo(t), dir = tempDir(t, "rh-diff-bridge-"), state = path.join(dir, "jobs", "state"), now = Date.now();
  mkdirSync(state, {recursive: true});
  writeFileSync(path.join(state, "watchers.json"), JSON.stringify({worktrees: {repos: [repo]}}));
  const row = (id, over) => ({id, auto: true, label: "Work " + id, model: "opus", state: "running", startedAt: now, lastAt: now, stateAt: now, rev: 5, ...over});
  writeFileSync(path.join(state, "agents.json"), JSON.stringify({last: 10, agents: [row("w1", {worktree: wt, branch: "feat", repo: "proj"}), row("w2", {})]}));
  writeFileSync(path.join(state, "changes.json"), JSON.stringify({last: 1, changes: [{id: "owner/proj#3", ref: "#3", repo: "owner/proj", title: "Made up", source: "feat", target: "main", state: "open", created: now, rev: 1}]}));
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", LIVE_REPOS_FILE: path.join(dir, "none.json")}});

  const l = await raw(port, "GET", "/v1/diff?agent=w1");
  assert.equal(l.status, 200, l.text);
  assert.equal(l.json.mode, "worktree"); assert.equal(l.json.target.label, "Work w1");
  assert.ok(l.json.files.find(f => f.path === ".env").hidden);
  const key = (/name="board-key" content="([^"]*)"/.exec((await raw(port, "GET", "/board/")).text) || [])[1];
  const keyed = await raw(port, "GET", "/v1/diff?agent=w1&file=a.txt", {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port});
  assert.equal(keyed.status, 200, "the board's own page reads it: " + keyed.text);
  assert.ok(keyed.json.lines.some(l => l.k === "a" && l.t === "line three"));
  const ch = await raw(port, "GET", "/v1/diff?change=" + encodeURIComponent("owner/proj#3"));
  assert.equal(ch.status, 200, ch.text); assert.equal(ch.json.mode, "branch"); assert.equal(ch.json.target.kind, "change");

  const sec = await raw(port, "GET", "/v1/diff?agent=w1&file=.env");
  assert.equal(sec.status, 403); assert.equal(sec.json.error.code, "secret"); assert.ok(!sec.text.includes("made-up-value"));
  assert.equal((await raw(port, "GET", "/v1/diff?agent=w2")).status, 422, "no worktree or branch: a plain line, not a missing route");
  assert.equal((await raw(port, "GET", "/v1/diff?agent=nobody")).status, 422);
  assert.equal((await raw(port, "GET", "/v1/diff")).status, 400, "names nothing");
  assert.equal((await raw(port, "GET", "/v1/diff?agent=w1&change=x")).status, 400, "names two");
  assert.notEqual((await raw(port, "POST", "/v1/diff?agent=w1")).status, 200, "read only");
});
