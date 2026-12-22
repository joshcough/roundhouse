// tests/claude-profile.test.mjs — one Claude profile per bridge (bridge/claude-profile.mjs, to-do #2228; the bug: #2088,
// the home board showed the work account's spend because the home bridge's `claude` children used the default profile).
// The rule itself, the CLI that sets it, and a real bridge with a logging fake claude: a chat turn and a compact each
// run under the bridge's profile, and none starts on a Mac with two profiles and none set. Temp folders only.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {claudeChildEnv, claudeProfile, claudeProfileText, profilesOnMac, readProfileSetting, sharedLoginUnsafe, PROFILE_FILE} from "../bridge/claude-profile.mjs";
import {main as profileCli} from "../tools/claude-profile.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {testPort} from "./helpers/port.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {waitFor} from "./helpers/wait.mjs";

// a home with the default profile (~/.claude) and a second one (~/.claude-home), and a bridge state folder
function mac(t, {second = true} = {}) {
  const home = tempDir(t, "rh-profile-"), state = path.join(home, "state");
  fs.mkdirSync(path.join(home, ".claude")); fs.mkdirSync(state);
  if (second) fs.mkdirSync(path.join(home, ".claude-home", "projects"), {recursive: true});
  fs.mkdirSync(path.join(home, ".claude-bridge-test")); // a bridge's state, not a profile: no settings.json, no projects/
  return {home, state, set: dir => fs.writeFileSync(path.join(state, PROFILE_FILE), JSON.stringify({configDir: dir}))};
}

test("profiles on the Mac are found by name: ~/.claude, and ~/.claude-<name> with settings.json or projects/", t => {
  const m = mac(t);
  fs.mkdirSync(path.join(m.home, ".claude-work")); fs.writeFileSync(path.join(m.home, ".claude-work", "settings.json"), "{}");
  assert.deepEqual(profilesOnMac(m.home), [".claude", ".claude-home", ".claude-work"].map(n => path.join(m.home, n)));
});

test("the rule: the setting, the bridge's own CLAUDE_CONFIG_DIR, both differing, a missing folder, one profile, two", t => {
  const m = mac(t), hp = path.join(m.home, ".claude-home");
  const two = claudeProfile({env: {}, stateDir: m.state, home: m.home});
  assert.match(two.error, /more than one Claude profile \(~\/\.claude, ~\/\.claude-home\) and this bridge has none set/);
  assert.match(two.error, /node tools\/claude-profile\.mjs --state ~\/state --set/);
  assert.throws(() => claudeChildEnv({PATH: "/bin"}, {env: {}, stateDir: m.state, home: m.home}), e => e.code === "CLAUDE_PROFILE");
  assert.deepEqual(claudeProfile({env: {CLAUDE_CONFIG_DIR: "~/.claude-home"}, stateDir: m.state, home: m.home}), {dir: hp, from: "env"});
  m.set(hp);
  assert.deepEqual(claudeProfile({env: {}, stateDir: m.state, home: m.home}), {dir: hp, from: "setting"});
  assert.equal(claudeChildEnv({PATH: "/bin"}, {env: {}, stateDir: m.state, home: m.home}).CLAUDE_CONFIG_DIR, hp);
  assert.deepEqual(claudeProfile({env: {CLAUDE_CONFIG_DIR: hp}, stateDir: m.state, home: m.home}), {dir: hp, from: "setting"}, "both set, the same: fine");
  assert.match(claudeProfile({env: {CLAUDE_CONFIG_DIR: path.join(m.home, ".claude")}, stateDir: m.state, home: m.home}).error, /two Claude profiles set/);
  // the default folder is never passed by name (Claude Code keys a named folder's login apart from the default's)
  m.set(path.join(m.home, ".claude"));
  assert.equal("CLAUDE_CONFIG_DIR" in claudeChildEnv({PATH: "/bin", CLAUDE_CONFIG_DIR: "/elsewhere"}, {env: {}, stateDir: m.state, home: m.home}), false);
  m.set(path.join(m.home, "gone"));
  assert.match(claudeProfile({env: {}, stateDir: m.state, home: m.home}).error, /~\/gone is not a folder/);
  fs.writeFileSync(path.join(m.state, PROFILE_FILE), "{nope");
  assert.match(readProfileSetting(m.state, m.home).error, /not valid JSON/);
  fs.writeFileSync(path.join(m.state, PROFILE_FILE), JSON.stringify({configDir: "relative/dir"}));
  assert.match(readProfileSetting(m.state, m.home).error, /must be a full path/);
  const one = mac(t, {second: false});
  assert.deepEqual(claudeProfile({env: {}, stateDir: one.state, home: one.home}), {dir: "", from: "default"}, "one profile: Claude Code's own default");
  assert.equal(claudeProfileText({dir: "", from: "default"}), "Claude Code's default (one profile on this Mac)");
  assert.equal(sharedLoginUnsafe(one.home), false); assert.equal(sharedLoginUnsafe(m.home), true, "two profiles: the Mac-wide keychain login is not handed on");
});

test("review fixes: the only profile is used, not the empty default; the default folder is never named, from env either; symlinks are one profile", t => {
  const home = tempDir(t, "rh-profile-only-"), hp = path.join(home, ".claude-home");
  fs.mkdirSync(path.join(hp, "projects"), {recursive: true});
  assert.deepEqual(claudeProfile({env: {}, home}), {dir: hp, from: "only"});
  assert.equal(claudeChildEnv({PATH: "/bin"}, {env: {}, home}).CLAUDE_CONFIG_DIR, hp);
  const m = mac(t);
  assert.equal("CLAUDE_CONFIG_DIR" in claudeChildEnv({CLAUDE_CONFIG_DIR: path.join(m.home, ".claude")}, {stateDir: m.state, home: m.home}), false);
  fs.symlinkSync(path.join(m.home, ".claude-home"), path.join(m.home, "link"));
  m.set(path.join(m.home, ".claude-home"));
  assert.equal(claudeProfile({env: {CLAUDE_CONFIG_DIR: path.join(m.home, "link")}, stateDir: m.state, home: m.home}).dir, path.join(m.home, ".claude-home"));
});

test("tools/claude-profile.mjs: shows the refusal, --set writes the setting, then it is fine", t => {
  const m = mac(t), out = [], err = [];
  const run = argv => profileCli(argv, {env: {}, home: m.home, out: s => out.push(s), err: s => err.push(s)});
  assert.equal(run(["--state", m.state]), 1);
  assert.match(out.join("\n"), /none: This Mac has more than one Claude profile/);
  assert.equal(run(["--state", m.state, "--set", "~/.claude-home"]), 0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(m.state, PROFILE_FILE), "utf8")), {configDir: path.join(m.home, ".claude-home")});
  assert.match(out.join("\n"), /Claude profile: ~\/\.claude-home \(claude-profile\.json\)/);
  assert.equal(run(["--state", m.state, "--set", "~/nowhere"]), 2);
  assert.equal(run([]), 2);
});

// A real bridge: the fake claude logs "<CLAUDE_CONFIG_DIR or -> <args>" for every -p call.
test("bridge: chat turns and compacts run under the bridge's profile; with two on the Mac and none set, none starts", async t => {
  const m = mac(t), log = path.join(m.home, "calls.log"), bin = path.join(m.home, "fake-claude"), jobs = path.join(m.home, "jobs");
  fs.writeFileSync(bin, `#!/bin/sh
[ "$1" = "--version" ] && exit 0
printf '%s %s\\n' "\${CLAUDE_CONFIG_DIR:--}" "$*" >> "${log}"
cat >/dev/null
case "$*" in
  *"/compact"*)
    echo '{"type":"system","subtype":"compact_boundary","compact_metadata":{"pre_tokens":24000,"post_tokens":3000}}'
    echo '{"type":"result","subtype":"success","result":"","is_error":false,"total_cost_usd":0.01}' ;;
  *) echo '{"type":"result","subtype":"success","result":"ok","is_error":false,"total_cost_usd":0.002}' ;;
esac
`, {mode: 0o755});
  const port = testPort(), env = {...process.env, HOME: m.home, CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_KEYCHAIN_TOKEN: "off"};
  delete env.CLAUDE_CONFIG_DIR; // a launch agent's env: no profile of its own
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", jobs], {env, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  assert.match(out, /profile: +none: This Mac has more than one Claude profile/, "the banner says why no Claude starts");
  const base = "http://127.0.0.1:" + port;
  const ask = song => fetch(base + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json", "x-nr-song": song}, body: JSON.stringify({model: "claude-code", messages: [{role: "user", content: "hi"}]})}).then(r => r.text());
  const refused = await ask("song-a");
  assert.match(refused, /more than one Claude profile/, "the caller gets the reason: " + refused.slice(0, 300));
  assert.ok(!fs.existsSync(log), "no claude -p started");

  // the setting (state folder: <jobs>/state for a custom --jobs-dir), read at the next start: no restart
  const stateDir = path.join(jobs, "state"), hp = path.join(m.home, ".claude-home");
  fs.writeFileSync(path.join(stateDir, PROFILE_FILE), JSON.stringify({configDir: hp}));
  await ask("song-a");
  await waitFor(() => fs.existsSync(log) && fs.readFileSync(log, "utf8").trim().split("\n").length >= 1);
  const comp = await (await fetch(base + "/v1/sessions/song-a/compact", {method: "POST", headers: {"content-type": "application/json"}, body: "{}"})).json();
  assert.equal(comp.ok, true, JSON.stringify(comp));
  const calls = fs.readFileSync(log, "utf8").split("\n").filter(l => /^\S+ -p /.test(l)); // a call's first line (its system prompt runs on)
  assert.equal(calls.length, 2, calls.join(" / ").slice(0, 400));
  assert.ok(calls[0].startsWith(hp + " -p "), "the chat turn ran under the bridge's profile");
  assert.ok(calls[1].startsWith(hp + " -p --resume") && calls[1].includes("/compact"), "the compact too");
});
