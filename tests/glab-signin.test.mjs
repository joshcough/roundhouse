// tests/glab-signin.test.mjs: to-do #1069. A GitLab bridge said "not signed in" while glab worked in a terminal. The
// causes, each proved: (a) the bridge asked glab's default host while glab is signed in to another one; (b) the bridge,
// a launch agent, has a short PATH (no Homebrew) or none of the shell profile's GITLAB_TOKEN, GITLAB_HOST,
// GLAB_CONFIG_DIR or XDG_CONFIG_HOME; (c) glab failed for another reason, and the board hid it. Then Settings > Code
// host's GitLab host field and Check. Only a fake glab and throwaway bridges: never a real GitLab, never a live bridge.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {findGlab, pathWithBrew, signedInHosts, pickHost, glabSignin, glabLine, glabEnvHints, glabConfigFiles, gitlabHostOf} from "../bridge/glab.mjs";
import {addonsBridge, until} from "./helpers/addons-bridge.mjs";
import {tempDir} from "./helpers/temp.mjs";

const TOKEN = "glpat-abcdefghijklmnopqrstuvwxyz0123";
const AUTH_STATUS = `gitlab.com
  x gitlab.com: API call failed: GET https://gitlab.com/api/v4/user: 401 {message: 401 Unauthorized}
code.example.test
  ✓ Logged in to code.example.test as labber (/home/x/.config/glab-cli/config.yml)
  ✓ Git operations for code.example.test configured to use ssh protocol.
  ✓ Token: ${TOKEN}
`;

// A fake run for glabSignin: hosts signed in, glab's default, and what `glab api user` says for each host.
const fakeRun = ({def = "gitlab.com", signed = [], api = {}, calls = []} = {}) => async (args, host) => {
  calls.push([args.join(" "), host]);
  if (args[0] === "auth") return {out: "", err: signed.map(h => `${h}\n  ✓ Logged in to ${h} as labber (config.yml)\n  ✓ Token: ${TOKEN}`).join("\n"), code: signed.length ? 0 : 1};
  if (args[0] === "config") return {out: def + "\n", err: "", code: 0};
  const h = host || def;
  if (api[h]) return api[h];
  return signed.includes(h) ? {out: '{"username": "labber"}', err: "", code: 0} : {out: "", err: `glab: 401 Unauthorized (GET https://${h}/api/v4/user) token ${TOKEN}`, code: 1};
};
const ENV = {HOME: "/home/x", GITLAB_TOKEN: ""};
const has = () => true;

test("(a) the host is found the way glab finds it: the setting, glab's default when signed in there, else the one signed-in host", async () => {
  assert.deepEqual(signedInHosts(AUTH_STATUS), ["code.example.test"], "only the hosts it says are signed in, never the token line");
  assert.deepEqual(pickHost("set.example.test", "gitlab.com", ["code.example.test"]), {host: "set.example.test", from: "setting"});
  assert.deepEqual(pickHost("", "gitlab.com", ["gitlab.com", "code.example.test"]), {host: "gitlab.com", from: "default"});
  assert.deepEqual(pickHost("", "gitlab.com", ["code.example.test"]), {host: "code.example.test", from: "only"}, "glab's default is not signed in: the one that is");
  assert.deepEqual(pickHost("", "gitlab.com", ["a.example.test", "b.example.test"]), {why: "pick", hosts: ["a.example.test", "b.example.test"]});
  assert.deepEqual(pickHost("", "gitlab.com", []), {host: "gitlab.com", from: "default"}, "none signed in: ask the default for its own answer");
  assert.deepEqual(pickHost("", "{not a host}", []), {host: "", from: "default"});

  const calls = [];
  const r = await glabSignin("", fakeRun({signed: ["code.example.test"], calls}), {env: ENV, exists: has});
  assert.deepEqual(r, {login: "labber", host: "code.example.test", from: "only"});
  assert.deepEqual(calls.at(-1), ["api user", "code.example.test"], "GITLAB_HOST is the host it found");
  assert.deepEqual(await glabSignin("", fakeRun({def: "code.example.test", signed: ["code.example.test"]}), {env: ENV, exists: has}), {login: "labber", host: "code.example.test", from: "default"}, "#1070: glab's default already right");
  const pick = await glabSignin("", fakeRun({signed: ["a.example.test", "b.example.test"]}), {env: ENV, exists: has});
  assert.deepEqual([pick.why, pick.hosts], ["pick", ["a.example.test", "b.example.test"]]);
  assert.equal(pick.error, "glab is signed in to more than one GitLab host: a.example.test, b.example.test");
  assert.deepEqual(await glabSignin("b.example.test", fakeRun({signed: ["a.example.test", "b.example.test"]}), {env: ENV, exists: has}), {login: "labber", host: "b.example.test", from: "setting"});
});

test("(b) glab is looked for on PATH, then in Homebrew's folders; missing, it says where it looked", async t => {
  const brew = tempDir(t, "rh-glab-brew-"), empty = tempDir(t, "rh-glab-none-");
  fs.writeFileSync(path.join(brew, "glab"), "#!/bin/sh\n", {mode: 0o755});
  assert.equal(findGlab({PATH: "/usr/bin:/bin"}, [empty, brew]), path.join(brew, "glab"), "a launch agent's short PATH still finds Homebrew's glab");
  assert.equal(findGlab({PATH: brew + ":/usr/bin"}, [empty]), path.join(brew, "glab"));
  assert.equal(findGlab({PATH: "/nonexistent-rh"}, [empty]), "");
  fs.writeFileSync(path.join(empty, "glab"), "not runnable", {mode: 0o644});
  assert.equal(findGlab({PATH: ""}, [empty]), "", "a glab that cannot run is not glab");
  assert.equal(pathWithBrew("/usr/bin:/bin", ["/opt/homebrew/bin", "/usr/bin"]), "/usr/bin:/bin:/opt/homebrew/bin");
  const r = await glabSignin("", async () => ({missing: true, out: "", err: "", code: -1}), {env: ENV, exists: has});
  assert.equal(r.why, "missing");
  assert.deepEqual([r.error, r.fix, r.detail], ["glab, GitLab's command-line tool, was not found on the Mac", ["brew install glab", "glab auth login"], "The bridge looked on its PATH and in /opt/homebrew/bin and /usr/local/bin."]);
});

test("#1070 #1073 (b): what a launch agent lacks is said plainly, only when it applies, never a token", () => {
  assert.deepEqual(glabConfigFiles({HOME: "/home/x"}), ["/home/x/.config/glab-cli/config.yml", "/home/x/Library/Application Support/glab-cli/config.yml"]);
  assert.deepEqual(glabConfigFiles({HOME: "/home/x", XDG_CONFIG_HOME: "/xdg"}), ["/xdg/glab-cli/config.yml"]);
  assert.deepEqual(glabConfigFiles({HOME: "/home/x", GLAB_CONFIG_DIR: "/g"}), ["/g/config.yml"]);
  assert.deepEqual(glabConfigFiles({}), []);
  // glab's settings are where the bridge looks (either folder): nothing to add, glab's own line says the rest
  assert.deepEqual(glabEnvHints({HOME: "/home/x"}, f => f.includes("Application Support")), []);
  assert.deepEqual(glabEnvHints({HOME: "/home/x"}, f => f.includes(".config")), []);
  // none there: the shell profile may point glab elsewhere or hold its token; the fix keeps no secret in any file he writes
  const h = glabEnvHints({HOME: "/home/x"}, () => false);
  assert.equal(h.length, 1);
  assert.match(h[0], /^glab has no settings file where the bridge looks \(~\/\.config\/glab-cli\/config\.yml or ~\/Library\/Application Support\/glab-cli\/config\.yml\)\. If your shell profile sets GLAB_CONFIG_DIR, XDG_CONFIG_HOME or GITLAB_TOKEN, the bridge does not get it.*glab auth login --hostname <your GitLab host>\.$/);
  assert.deepEqual(glabEnvHints({GITLAB_TOKEN: TOKEN}, has), ["The bridge runs with no HOME, so glab cannot find its settings."]);
});

test("(c) glab's own reason is shown: the host asked and glab's first line, with the token taken out", async () => {
  const r = await glabSignin("", fakeRun({signed: []}), {env: {HOME: "/home/x"}, exists: () => false});
  assert.deepEqual([r.why, r.host, r.from], ["signin", "gitlab.com", "default"]);
  assert.deepEqual([r.error, r.said, r.fix], ["glab is not signed in to gitlab.com", "glab: 401 Unauthorized (GET https://gitlab.com/api/v4/user) token (hidden)", ["glab auth login --hostname gitlab.com"]], "the cause first, the command alone, glab's own line last");
  // UI review 1: a typo in the GitLab host shows where glab IS signed in
  const typo = await glabSignin("wrong.example.test", fakeRun({signed: ["code.example.test"]}), {env: ENV, exists: has});
  assert.deepEqual([typo.error, typo.signedIn], ["glab is not signed in to wrong.example.test. It is signed in to code.example.test", ["code.example.test"]]);
  assert.equal(r.hints.length, 1, "a sign-in failure carries the launch agent hint when it applies");
  assert.deepEqual((await glabSignin("", fakeRun({signed: []}), {env: {HOME: "/home/x"}, exists: has})).hints, [], "glab's settings found: only glab's own line");
  assert.ok(!JSON.stringify(r).includes(TOKEN), "never a token");
  const net = await glabSignin("code.example.test", fakeRun({api: {"code.example.test": {out: "", err: "dial tcp: lookup code.example.test: no such host\nmore", code: 1}}}), {env: ENV, exists: has});
  assert.deepEqual([net.why, net.host, net.hints], ["failed", "code.example.test", undefined]);
  assert.deepEqual([net.error, net.said], ["glab could not reach code.example.test", "dial tcp: lookup code.example.test: no such host"]);
  const odd = await glabSignin("code.example.test", fakeRun({api: {"code.example.test": {out: "<html>", err: "", code: 0}}}), {env: ENV, exists: has});
  assert.equal(odd.error, "glab answered from code.example.test but named no user");
  assert.equal(glabLine(`Authorization: Bearer ${TOKEN}`), "Authorization: (hidden) (hidden)");
  assert.equal(glabLine("\n\n  first\nsecond"), "first");
  assert.deepEqual(["https://code.example.test/", " code.example.test ", "http://u@code.example.test:8443/g/p?x", "code.example.test"].map(gitlabHostOf), ["code.example.test", "code.example.test", "code.example.test:8443", "code.example.test"]);
  assert.ok(glabLine("x".repeat(400)).length <= 160);
});

// A fake glab that reads its world from glab-hosts beside it: line 1 glab's default host, line 2 the signed-in hosts.
function fakeGlab(dir, def, signed) {
  fs.writeFileSync(path.join(dir, "glab-hosts"), def + "\n" + signed.join(" ") + "\n");
  fs.writeFileSync(path.join(dir, "glab"), `#!/bin/sh
D=$(dirname "$0")
DEF=$(sed -n 1p "$D/glab-hosts"); SIGNED=$(sed -n 2p "$D/glab-hosts")
case "$1 $2" in
"auth status") for h in $SIGNED; do echo "$h" >&2; echo "  ✓ Logged in to $h as labber (config.yml)" >&2; echo "  ✓ Token: ${TOKEN}" >&2; done; exit 0;;
"config get") echo "$DEF";;
"api user") H=\${GITLAB_HOST:-$DEF}; for h in $SIGNED; do [ "$h" = "$H" ] && { echo '{"username": "labber"}'; exit 0; }; done; echo "glab: 401 Unauthorized (GET https://$H/api/v4/user)" >&2; exit 1;;
esac
`, {mode: 0o755});
}
function fakeTools(t) {
  const tools = tempDir(t, "rh-glab-tools-");
  const ok = `console.log("WATCHER-RESULT " + JSON.stringify({rows: []}));\n`;
  for (const f of ["watch-disk.mjs", "watch-worktrees.mjs", "watch-processes.mjs", "watch-relay.mjs", "watch-minutes.mjs", "ci-watch.mjs", "gitlab-ci-watch.mjs", "todo-sources-poll.mjs", "stories-poll.mjs"]) fs.writeFileSync(path.join(tools, f), ok);
  fs.writeFileSync(path.join(tools, "watch-changes.mjs"), `import fs from "node:fs";
fs.writeFileSync(process.env.NR_HOOK_STATE + "/changes-pass.json", JSON.stringify({path: process.env.PATH, gitlabHost: process.env.GITLAB_HOST || ""}));
`);
  return tools;
}
const gitlabState = s => { fs.mkdirSync(s, {recursive: true}); fs.writeFileSync(path.join(s, "code-host.json"), JSON.stringify({host: "gitlab"})); fs.writeFileSync(path.join(s, "watchers.json"), JSON.stringify({changes: {on: true, forge: "gitlab"}})); };
const read = f => JSON.parse(fs.readFileSync(f, "utf8"));

test("a throwaway GitLab bridge under a launch agent's PATH: finds Homebrew's glab, the signed-in host, hands both to its watchers, and the host field sets it", async t => {
  const brew = tempDir(t, "rh-glab-brew-");
  fakeGlab(brew, "gitlab.com", ["code.example.test"]);
  const b = await addonsBridge(t, {env: {BRIDGE_WATCHERS_TOOLS: fakeTools(t), BRIDGE_WATCHERS_GLAB: "", BRIDGE_GLAB_DIRS: brew, PATH: "/usr/bin:/bin", BRIDGE_WATCHERS_TICK_MS: "200"}, before: gitlabState});
  let w = (await b.keyed("GET", "/v1/watchers?settings=1")).json;
  assert.deepEqual(w.glab, {login: "labber", host: "code.example.test", from: "only"}, "(a)+(b): Homebrew's glab, the host it is signed in to");
  // the watchers get Homebrew's folders and the host the check found
  fs.rmSync(path.join(b.state, "changes-pass.json"), {force: true});
  assert.equal((await b.keyed("POST", "/v1/watchers/changes/run", {})).status, 200);
  const pass = await until(() => { try { return read(path.join(b.state, "changes-pass.json")); } catch { return null; } }, 15000);
  assert.ok(pass.path.split(":").includes(brew), "the watchers' PATH has Homebrew's folders: " + pass.path);
  assert.equal(pass.gitlabHost, "code.example.test");
  assert.ok(!b.out().includes(TOKEN) && !JSON.stringify(w).includes(TOKEN), "no token in the log or the page");

  // several hosts, none chosen: the page says so and lists them
  fakeGlab(brew, "gitlab.com", ["a.example.test", "b.example.test"]);
  let r = await b.keyed("POST", "/v1/code-host", {gitlabHost: ""});
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.glab.why, r.json.glab.hosts], ["pick", ["a.example.test", "b.example.test"]]);
  // the field and Check: saved for the whole bridge and checked at once
  r = await b.keyed("POST", "/v1/code-host", {gitlabHost: " b.example.test "});
  assert.deepEqual(r.json.glab, {login: "labber", host: "b.example.test", from: "setting"});
  assert.equal(read(path.join(b.state, "watchers.json")).changes.gitlabHost, "b.example.test");
  w = (await b.keyed("GET", "/v1/watchers?settings=1")).json;
  assert.deepEqual([w.settings.changes.gitlabHost, w.glab.login, w.glab.host], ["b.example.test", "labber", "b.example.test"]);
  // a wrong host: glab's own reason, the host asked
  r = await b.keyed("POST", "/v1/code-host", {gitlabHost: "wrong.example.test"});
  assert.deepEqual([r.json.glab.why, r.json.glab.host], ["signin", "wrong.example.test"]);
  assert.equal(r.json.glab.error, "glab is not signed in to wrong.example.test. It is signed in to a.example.test, b.example.test");
  assert.match(r.json.glab.said, /^glab: 401 Unauthorized/);
  // a pasted address is taken as its host
  r = await b.keyed("POST", "/v1/code-host", {gitlabHost: "https://b.example.test/some/group"});
  assert.deepEqual([r.status, r.json.glab && r.json.glab.login], [200, "labber"]);
  r = await b.keyed("POST", "/v1/code-host", {gitlabHost: "wrong.example.test"});
  assert.equal((await b.keyed("POST", "/v1/code-host", {gitlabHost: "not a host"})).status, 400);
  assert.equal((await b.keyed("POST", "/v1/code-host", {gitlabHost: "not a host"})).json.error.message, 'Not saved: "not a host" is not a host name. Type one like gitlab.example.com, or leave it empty.');
  assert.equal((await b.app("POST", "/v1/code-host", {gitlabHost: "b.example.test"})).status, 403, "the app's board may not change it");
  assert.equal(read(path.join(b.state, "watchers.json")).changes.gitlabHost, "wrong.example.test");
});

test("a throwaway GitLab bridge with no glab anywhere says glab was not found and where it looked; a GitHub bridge has no GitLab host field", async t => {
  const none = tempDir(t, "rh-glab-none-");
  const b = await addonsBridge(t, {env: {BRIDGE_WATCHERS_TOOLS: fakeTools(t), BRIDGE_WATCHERS_GLAB: "", BRIDGE_GLAB_DIRS: none, PATH: "/usr/bin:/bin"}, before: gitlabState});
  const w = (await b.keyed("GET", "/v1/watchers?settings=1")).json;
  assert.equal(w.glab.why, "missing");
  assert.equal(w.glab.error, "glab, GitLab's command-line tool, was not found on the Mac");
  assert.match(w.glab.detail, /looked on its PATH and in /);
  fs.writeFileSync(path.join(b.state, "code-host.json"), JSON.stringify({host: "github"}));
  assert.equal((await b.keyed("POST", "/v1/code-host", {gitlabHost: "b.example.test"})).status, 409);
});
