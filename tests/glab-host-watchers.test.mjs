// tests/glab-host-watchers.test.mjs: to-do #999. On a GitLab bridge with no host set, glab's own default host may be
// one it is not signed in to (it answers "Unauthenticated."), while the sign-in check finds the host it IS signed in
// to. The Merge requests watcher still failed with "ERROR" after the bridge handed its watchers the check's host: the
// first pass after a start runs before the check has answered (a watcher that was due runs at the first tick), and a
// failed or slow check cleared the host again. Now every GitLab watcher finds the host by the same rule itself, and a
// glab failure shows glab's own line. Only a fake glab (shaped like glab 1.9x) and throwaway bridges: never a real
// GitLab, never a live bridge.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {glabHost, glabLine, glabSignin} from "../bridge/glab.mjs";
import {watchersLoad} from "../bridge/watchers.mjs";
import {addonsBridge, until} from "./helpers/addons-bridge.mjs";
import {tempDir} from "./helpers/temp.mjs";

const SIGNED = "code.example.test";
// glab 1.9x boxes an error: a blank line, a bare "ERROR", a blank line, then the reason (all on stderr)
const BOXED = "          \n   ERROR  \n          \n  Unauthenticated.                                \n\n";

// A fake glab: <dir>/world.json says which hosts are signed in, glab's default, how long `auth status` takes and how
// glab fails; each call is logged with the host it asked (--hostname, else GITLAB_HOST, else the default).
function fakeGlab(dir, world) {
  fs.writeFileSync(path.join(dir, "world.json"), JSON.stringify({def: "gitlab.com", signed: [SIGNED], authMs: 0, ...world}));
  fs.writeFileSync(path.join(dir, "glab"), `#!${process.execPath}
const fs = require("fs"), path = require("path");
const dir = ${JSON.stringify(dir)};
const w = JSON.parse(fs.readFileSync(path.join(dir, "world.json"), "utf8"));
const a = process.argv.slice(2);
const hi = a.indexOf("--hostname"), host = hi >= 0 ? a[hi + 1] : process.env.GITLAB_HOST || w.def;
fs.appendFileSync(path.join(dir, "calls.log"), a.join(" ") + " [host " + host + "]\\n");
if (a[0] === "auth" && a[1] === "status") {
  const t = Date.now() + w.authMs; while (Date.now() < t) { /* a slow check, like glab asking each host */ }
  process.stderr.write(w.def + "\\n  x " + w.def + ": API call failed: 401 Unauthorized\\n" + w.signed.map(h => h + "\\n  ✓ Logged in to " + h + " as labber (config.yml)\\n").join(""));
  process.exit(w.signed.length ? 0 : 1);
}
if (a[0] === "config" && a[1] === "get") { console.log(w.def); process.exit(0); }
if (a[0] !== "api") { console.error("fake glab: unknown call " + a.join(" ")); process.exit(1); }
if (!w.signed.includes(host)) { if (w.empty) process.exit(0); process.stderr.write(${JSON.stringify(BOXED)}); process.exit(1); }
const p = a[a.length - 1], head = a.includes("-i") ? "HTTP/1.1 200 OK\\nContent-Type: application/json\\n\\n" : "";
const out = v => { process.stdout.write(head + JSON.stringify(v)); process.exit(0); };
const now = new Date().toISOString();
const mr = {iid: 7, title: "Fix the thing", web_url: "https://${SIGNED}/grp/svc/-/merge_requests/7", state: "opened", draft: false, source_branch: "fix", target_branch: "main", source_project_id: 1, target_project_id: 1, updated_at: now, author: {username: "labber"}, user_notes_count: 0, references: {full: "grp/svc!7"}};
if (p === "user") out({username: "labber"});
if (p.startsWith("merge_requests?scope=created_by_me&state=opened")) out([mr]);
if (p.startsWith("merge_requests?")) out([]);
if (/merge_requests\\/7\\/discussions/.test(p)) out([]);
if (/merge_requests\\/7\\/approvals$/.test(p)) out({approvals_required: 0, approved_by: []});
if (/merge_requests\\/7$/.test(p)) out({...mr, head_pipeline: {status: "success"}});
if (p.startsWith("projects?")) out([]);
console.error("fake glab: unknown path " + p); process.exit(1);
`, {mode: 0o755});
}
const calls = dir => { try { return fs.readFileSync(path.join(dir, "calls.log"), "utf8"); } catch { return ""; } };
// A GitLab bridge, no host set, the Changes watcher on (CI failures as asked), and Changes already due: it runs at the
// bridge's first tick, as on a restart after a pass was missed
function gitlabState(ci) {
  return s => {
    fs.mkdirSync(s, {recursive: true});
    fs.writeFileSync(path.join(s, "code-host.json"), JSON.stringify({host: "gitlab"}));
    fs.writeFileSync(path.join(s, "watchers.json"), JSON.stringify({disk: {on: false}, worktrees: {on: false}, processes: {on: false}, ci: {on: ci}, changes: {on: true, forge: "gitlab", watch: []}}));
    fs.writeFileSync(path.join(s, "watchers-state.json"), JSON.stringify({watchers: {changes: {label: "Merge requests", everySec: 300, by: "bridge", nextAt: 1}}}));
  };
}
async function gitlabBridge(t, world, {ci = false} = {}) {
  const fake = tempDir(t, "rh-glabw-");
  fakeGlab(fake, world);
  const b = await addonsBridge(t, {env: {BRIDGE_WATCHERS_TOOLS: "", BRIDGE_WATCHERS_GLAB: "", BRIDGE_GLAB_DIRS: fake, PATH: fake + ":/usr/bin:/bin", BRIDGE_WATCHERS_TICK_MS: "200", GITLAB_HOST: ""}, before: gitlabState(ci)});
  b.fake = fake;
  b.entry = id => (watchersLoad(path.join(b.state, "watchers-state.json")).watchers || {})[id] || {};
  b.passDone = (id, after = 0) => until(() => { const e = b.entry(id); return e.at > after && !e.pid ? e : null; }, 45000);
  b.runNow = async id => { const at = b.entry(id).at || 0; const r = await b.keyed("POST", "/v1/watchers/" + id + "/run", {}); assert.equal(r.status, 200, r.text); return b.passDone(id, at); };
  return b;
}

test("glab's own line: the boxed 'ERROR' header and colour codes are skipped", () => {
  assert.equal(glabLine(BOXED), "Unauthenticated.");
  assert.equal(glabLine("\x1b[31m ERROR \x1b[0m\n\n  \x1b[1m401 Unauthorized\x1b[0m\n"), "401 Unauthorized");
  assert.equal(glabLine("Error:\nno token found"), "no token found");
});

test("the sign-in check calls glab's \"Unauthenticated.\" a sign-in to do (with its command), not a host it could not reach", async () => {
  const run = async (args, host) => args[0] === "auth" ? {out: "", err: "", code: 1} : args[0] === "config" ? {out: "gitlab.com\n", err: "", code: 0} : {out: "", err: BOXED, code: 1};
  const r = await glabSignin("", run, {env: {HOME: "/home/x"}, exists: () => true});
  assert.deepEqual([r.why, r.error, r.said, r.fix], ["signin", "glab is not signed in to gitlab.com", "Unauthenticated.", ["glab auth login --hostname gitlab.com"]]);
});

test("glabHost: the same rule as the sign-in check, for the watcher scripts", () => {
  const run = (signed, def = "gitlab.com") => args => args[0] === "auth" ? {out: "", err: signed.map(h => `${h}\n  ✓ Logged in to ${h} as labber (x)\n`).join(""), code: 0} : {out: def + "\n", err: "", code: 0};
  assert.deepEqual(glabHost({env: {}, run: run([SIGNED])}), {host: SIGNED, from: "only"}, "glab's default is not signed in: the one that is");
  assert.deepEqual(glabHost({setting: "set.example.test", env: {GITLAB_HOST: SIGNED}, run: () => { throw new Error("no call"); }}), {host: "set.example.test", from: "setting"});
  assert.deepEqual(glabHost({env: {GITLAB_HOST: SIGNED}, run: () => { throw new Error("no call"); }}), {host: SIGNED, from: "env"}, "the bridge's host, with no glab call");
  assert.deepEqual(glabHost({env: {}, run: run([SIGNED, "gitlab.com"])}), {host: "gitlab.com", from: "default"});
  assert.match(glabHost({env: {}, run: run(["a.example.test", "b.example.test"])}).error, /more than one GitLab host \(a\.example\.test, b\.example\.test\); choose one under Settings > Code host/);
  assert.match(glabHost({env: {}, run: () => ({missing: true})}).error, /not found/);
});

test("a GitLab bridge with no host set: Merge requests lists the MRs of the signed-in host, even on the pass before the sign-in check answers", async t => {
  const b = await gitlabBridge(t, {authMs: 2500});
  const e = await b.passDone("changes"); // due at start: it ran at the first tick, while the bridge's own check was still out
  assert.equal(e.error, undefined, "a good pass:\n" + calls(b.fake) + "\n" + b.out().slice(-3000));
  const rows = (await b.keyed("GET", "/v1/changes")).json.changes;
  assert.ok(rows.some(c => c.id === "grp/svc!7"), JSON.stringify(rows.map(c => c.id)));
  assert.match(calls(b.fake), /^api merge_requests\?scope=created_by_me&state=opened&per_page=100 \[host code\.example\.test\]$/m);
  assert.doesNotMatch(calls(b.fake), /^api .*\[host gitlab\.com\]$/m, "no glab api call went to glab's default host");
  // and the next pass, with the bridge's check done (its host handed over: no second look at glab's sign-in)
  const w = (await b.keyed("GET", "/v1/watchers?settings=1")).json;
  assert.deepEqual([w.glab.login, w.glab.host], ["labber", SIGNED]);
  const before = calls(b.fake).split("\n").filter(l => l.startsWith("auth status")).length;
  assert.equal((await b.runNow("changes")).error, undefined);
  assert.equal(calls(b.fake).split("\n").filter(l => l.startsWith("auth status")).length, before, "the bridge's GITLAB_HOST is used as it is");
});

test("a glab failure shows glab's own line and the host asked, never 'ERROR' or a JSON parse error", async t => {
  const b = await gitlabBridge(t, {signed: []});
  let e = await b.passDone("changes");
  assert.equal(e.error, "glab: Unauthenticated. (asked gitlab.com)");
  fakeGlab(b.fake, {signed: [], empty: true}); // a glab that fails with no word and exit 0
  e = await b.runNow("changes");
  assert.equal(e.error, "glab: printed nothing (asked gitlab.com)");
  assert.doesNotMatch(e.error, /JSON|^ERROR/);
});

test("the GitLab CI watcher asks the same host (--hostname), with no host set", async t => {
  const b = await gitlabBridge(t, {}, {ci: true});
  await b.passDone("changes");
  const e = await b.runNow("ci");
  assert.equal(e.error, undefined, calls(b.fake) + "\n" + b.out().slice(-3000));
  assert.match(calls(b.fake), /^api -i --hostname code\.example\.test projects\?/m);
});
