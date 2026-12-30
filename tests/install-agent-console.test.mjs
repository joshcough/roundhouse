// tests/install-agent-console.test.mjs: the pure parts of tools/install-agent-console.mjs (tools/install-lib.mjs) — port,
// label and state picks, the settings.json merge and its exact undo — plus the uninstall's "nothing recorded" path and a
// --dry-run that writes nothing, both with a temp HOME and config dir (nothing here reaches launchctl or ~/.claude).
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import crypto from "node:crypto";
import {mkdtempSync, readdirSync, mkdirSync, writeFileSync, readFileSync, chmodSync, existsSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {pickPort, pickLabel, pickState, portsIn, envBlock, mergeSettings, unmergeSettings, settingsProblem, lineDiff, pretty} from "../tools/install-lib.mjs";
import {profileFree} from "./helpers/profile-free.mjs";
import {hookBlock} from "../tools/hook-entries.mjs";

const HOOK = "/src/roundhouse/tools/bridge-hook.mjs", opts = {hook: HOOK, port: 8789, state: "/h/.roundhouse-bridge-8789"};
const THEIRS = {model: "opus", hooks: {PreToolUse: [{matcher: "Bash", hooks: [{type: "command", command: "rtk hook rewrite"}]}], Stop: [{hooks: [{type: "command", command: "omc persist", timeout: 3}]}]}, env: {FOO: "1"}, permissions: {allow: ["Bash(ls:*)"]}};

test("pickPort: the first free port from 8788, never one that is busy or that another launch agent names, never 8787", () => {
  assert.equal(pickPort(new Set()), 8788);
  assert.equal(pickPort(new Set([8788, 8789])), 8790);
  assert.equal(pickPort(new Set([8788]), new Set([8789])), 8790, "8789 is reserved by a launch agent even while it restarts");
  assert.equal(pickPort(new Set(Array.from({length: 12}, (_, i) => 8788 + i))), null);
});

test("portsIn reads --port from launchctl print output and from plist text", () => {
  assert.deepEqual([...portsIn("arguments = {\n\t\t--port\n\t\t8788\n\t\t--host")], [8788]);
  assert.deepEqual([...portsIn("<string>--port</string>\n    <string>8787</string>")], [8787]);
  assert.deepEqual([...portsIn("no port here")], []);
});

test("pickLabel and pickState never take one that is there", () => {
  assert.equal(pickLabel(8787, new Set()), "com.roundhouse.bridge");
  assert.equal(pickLabel(8789, new Set(["com.roundhouse.bridge", "com.roundhouse.bridge.home"])), "com.roundhouse.bridge.8789");
  assert.equal(pickLabel(8789, new Set(["com.roundhouse.bridge", "com.roundhouse.bridge.8789"])), "com.roundhouse.bridge.8789-2");
  assert.equal(pickState("/h", 8788, () => false), "/h/.roundhouse-bridge");
  assert.equal(pickState("/h", 8788, d => d === "/h/.roundhouse-bridge"), "/h/.roundhouse-bridge-8788");
  assert.equal(pickState("/h", 8787, () => false), "/h/.roundhouse-bridge-8787");
  assert.equal(pickState("/h", 8789, () => false), "/h/.roundhouse-bridge-8789");
  assert.equal(pickState("/h", 8789, d => d === "/h/.roundhouse-bridge-8789"), "/h/.roundhouse-bridge-8789-2");
});

test("mergeSettings adds the hook entries beside other hooks and the env block beside other keys; merging twice changes nothing", () => {
  const {next, changed, record} = mergeSettings(THEIRS, opts);
  assert.ok(changed);
  assert.equal(next.model, "opus"); assert.deepEqual(next.permissions, THEIRS.permissions);
  assert.deepEqual(next.hooks.PreToolUse[0], THEIRS.hooks.PreToolUse[0], "rtk's entry stays first and unchanged");
  assert.deepEqual(next.hooks.Stop[0], THEIRS.hooks.Stop[0]);
  assert.equal(next.hooks.SessionStart[0].hooks[0].command, `node "${HOOK}"`);
  assert.ok(next.hooks.PreToolUse.some(g => g.matcher === "AskUserQuestion"));
  assert.deepEqual(next.env, {FOO: "1", ...envBlock(8789, opts.state)});
  assert.deepEqual(record.hookCommands, [`node "${HOOK}"`, `node "${HOOK}" --wait`, `node "${HOOK}" --retry-cards`, `node "${HOOK}" --ear-guard`]);
  assert.deepEqual(record.replaced, []);
  const again = mergeSettings(next, opts, record);
  assert.equal(again.changed, false);
  assert.deepEqual(again.record, record, "a second run keeps the first run's record");
  assert.deepEqual(THEIRS.hooks.PreToolUse.length, 1, "the input is not mutated");
});

test("unmergeSettings puts back exactly what was there: other hooks and keys, no env block it did not have", () => {
  const {next, record} = mergeSettings(THEIRS, opts);
  const {next: back, kept} = unmergeSettings(next, record);
  assert.deepEqual(back, THEIRS); assert.deepEqual(kept, []);
  const empty = mergeSettings({}, opts);
  assert.deepEqual(unmergeSettings(empty.next, empty.record).next, {}, "from no settings at all back to nothing");
});

test("an env key that was there with another value: the change is visible in the diff, recorded, and the undo restores it", () => {
  const before = {env: {BRIDGE_PORT: "8787", OTHER: "x"}};
  const {next, record} = mergeSettings(before, opts);
  assert.equal(next.env.BRIDGE_PORT, "8789");
  assert.deepEqual(record.env.BRIDGE_PORT, {had: true, before: "8787", value: "8789"});
  assert.match(lineDiff(pretty(before), pretty(next)), /^- +"BRIDGE_PORT": "8787",$/m);
  assert.match(lineDiff(pretty(before), pretty(next)), /^\+ +"BRIDGE_PORT": "8789",$/m);
  assert.deepEqual(unmergeSettings(next, record).next, before);
  // a re-run keeps the original "before", not our own value
  assert.deepEqual(mergeSettings(next, opts, record).record.env.BRIDGE_PORT.before, "8787");
});

test("a key changed by hand after the install is kept by the undo, and named", () => {
  const {next, record} = mergeSettings({}, opts);
  next.env.BRIDGE_URL = "http://127.0.0.1:9999";
  const {next: back, kept} = unmergeSettings(next, record);
  assert.deepEqual(kept, ["BRIDGE_URL"]);
  assert.deepEqual(back, {env: {BRIDGE_URL: "http://127.0.0.1:9999"}});
});

test("older bridge-hook.mjs entries (another path) are replaced, recorded, and put back by the undo", () => {
  const old = {hooks: hookBlock("generic", "/old/bridge-src/tools/bridge-hook.mjs").hooks};
  const {next, record} = mergeSettings(old, opts);
  assert.equal(record.replaced.length, 15); // 12 + StopFailure and the ear guard on Stop and StopFailure (story #362)
  assert.ok(!JSON.stringify(next).includes("/old/"), "one set runs");
  const back = unmergeSettings(next, record).next;
  const cmds = o => JSON.stringify(o).match(/node [^,]*bridge-hook\.mjs[^,]*/g).sort();
  assert.deepEqual(cmds(back), cmds(old));
});

test("entries already there before any run (a hand install with the same path) are not ours: the undo leaves them", () => {
  const already = {hooks: hookBlock("generic", HOOK).hooks, env: envBlock(8789, opts.state)};
  const {changed, record} = mergeSettings(already, opts);
  assert.equal(changed, false);
  assert.deepEqual(record.hookCommands, []);
  assert.deepEqual(unmergeSettings(already, record).next, already);
});

test("settingsProblem refuses shapes it would have to replace", () => {
  assert.equal(settingsProblem({}), "");
  assert.match(settingsProblem([]), /not a JSON object/);
  assert.match(settingsProblem({hooks: []}), /"hooks" is not an object/);
  assert.match(settingsProblem({hooks: {Stop: {}}}), /"hooks"."Stop" is not a list/);
  assert.match(settingsProblem({env: "x"}), /"env" is not an object/);
});

test("lineDiff: empty when equal, - and + lines with context otherwise", () => {
  assert.equal(lineDiff("a\nb\n", "a\nb\n"), "");
  assert.equal(lineDiff("a\nb\nc", "a\nB\nc"), "  a\n- b\n+ B\n  c");
});

const SCRIPT = new URL("../tools/install-agent-console.mjs", import.meta.url).pathname;
test("--uninstall with nothing recorded removes nothing; --dry-run writes nothing", () => {
  const home = mkdtempSync(path.join(tmpdir(), "nr-iac-")), env = {...process.env, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude")};
  const u = spawnSync(process.execPath, [SCRIPT, "--uninstall", "--yes"], {encoding: "utf8", env});
  assert.equal(u.status, 0, u.stderr); assert.match(u.stdout, /Nothing to remove/);
  const d = spawnSync(process.execPath, [SCRIPT, "--dry-run", "--from", "/nonexistent", "--port", "18999", "--label", "com.roundhouse.bridge.unittest"], {encoding: "utf8", env});
  // on a machine without claude on PATH (CI) the prerequisite check stops it first: also nothing written
  assert.ok(d.status === 0 || /Stopped: missing/.test(d.stderr), d.stdout + d.stderr);
  if (d.status === 0) assert.match(d.stdout, /Dry run: \d+ change\(s\) shown, nothing changed/);
  assert.deepEqual(readdirSync(home), [], "the temp HOME is still empty");
});

test("the installer refuses beside com.roundhouse.bridge.home and the message says how to get past it (--with-home-bridge)", () => {
  const home = mkdtempSync(path.join(tmpdir(), "nr-inst-home-")), cfg = mkdtempSync(path.join(tmpdir(), "nr-inst-cfg-"));
  mkdirSync(path.join(home, "Library/LaunchAgents"), {recursive: true});
  writeFileSync(path.join(home, "Library/LaunchAgents/com.roundhouse.bridge.home.plist"), "<plist/>");
  const run = (...a) => spawnSync(process.execPath, [path.resolve("tools/install-agent-console.mjs"), "--dry-run", "--config-dir", cfg, ...a], {encoding: "utf8", env: {PATH: process.env.PATH, HOME: home, CLAUDE_CONFIG_DIR: cfg}});
  const r = run();
  assert.notEqual(r.status, 0);
  assert.match(r.stderr + r.stdout, /com\.roundhouse\.bridge\.home, which is the bridge here/);
  assert.match(r.stderr + r.stdout, /run again with --with-home-bridge/);
  assert.match(r.stderr + r.stdout, /--config-dir DIR/);
  const r2 = run("--with-home-bridge");
  assert.doesNotMatch(r2.stderr + r2.stdout, /which is the bridge here/, "the flag gets past the guard (other prerequisites may still be missing)");
  rmSync(home, {recursive: true, force: true}); rmSync(cfg, {recursive: true, force: true});
});

test("--token: envBlock and mergeSettings put BRIDGE_TOKEN in the env block; no token, no key; the undo takes it out", () => {
  assert.equal(envBlock(8789, "/s").BRIDGE_TOKEN, undefined);
  assert.equal(envBlock(8789, "/s", "tok").BRIDGE_TOKEN, "tok");
  const {next, record} = mergeSettings(THEIRS, {...opts, token: "tok"});
  assert.equal(next.env.BRIDGE_TOKEN, "tok");
  assert.deepEqual(record.env.BRIDGE_TOKEN, {had: false, before: null, value: "tok"});
  assert.deepEqual(unmergeSettings(next, record).next, THEIRS);
});

// A dry run on a throwaway HOME and config dir with a fake git, gh, claude and launchctl first on PATH: it must name the
// roundhouse repo in every clone, run no clone, and carry --token to the launch agent, the env block and the checks without
// ever printing it.
const darwin = process.platform === "darwin" ? false : "the installer is macOS only";
function sandbox() {
  const home = mkdtempSync(path.join(tmpdir(), "nr-iac-")), bin = path.join(home, "fakebin"), log = path.join(home, "fake.log");
  mkdirSync(bin);
  for (const n of ["git", "gh", "claude", "launchctl"]) {
    writeFileSync(path.join(bin, n), `#!/bin/sh\necho "${n} $*" >> "${log}"\n[ "${n}" = launchctl ] && [ "$1" = print ] && exit 1\nexit 0\n`);
    chmodSync(path.join(bin, n), 0o755);
  }
  const env = profileFree({HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude-x"), PATH: `${bin}:${process.env.PATH}`});
  return {home, log, env, read: () => existsSync(log) ? readFileSync(log, "utf8") : ""};
}
test("dry run: clones the roundhouse repo with plain git (the default URL, or --from BASE/roundhouse); runs no clone", {skip: darwin}, () => {
  const a = sandbox();
  const r = spawnSync(process.execPath, [SCRIPT, "--dry-run", "--port", "18998", "--label", "com.roundhouse.bridge.unittest", "--src", path.join(a.home, "src")], {encoding: "utf8", env: a.env});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /git clone -q \S+\/roundhouse(\.git)? \S+\/src\/roundhouse/);
  assert.doesNotMatch(a.read(), /clone/, "a dry run clones nothing");
  const b = sandbox();
  const f = spawnSync(process.execPath, [SCRIPT, "--dry-run", "--from", "https://example.invalid/org", "--port", "18998", "--label", "com.roundhouse.bridge.unittest", "--src", path.join(b.home, "src")], {encoding: "utf8", env: b.env});
  assert.equal(f.status, 0, f.stdout + f.stderr);
  assert.match(f.stdout, /git clone -q https:\/\/example\.invalid\/org\/roundhouse /);
});
test("dry run --token: reaches the launch agent args and the settings env, is masked in everything printed, and writes nothing", {skip: darwin}, () => {
  const a = sandbox();
  const r = spawnSync(process.execPath, [SCRIPT, "--dry-run", "--token", "tok-SECRET-123", "--port", "18998", "--label", "com.roundhouse.bridge.unittest", "--src", path.join(a.home, "src")], {encoding: "utf8", env: a.env});
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const all = r.stdout + r.stderr;
  assert.doesNotMatch(all, /tok-SECRET-123/, "the token is never printed");
  assert.match(all, /bridge-agent\.mjs --install .*--token \*\*\*/, "the launch agent gets --token");
  assert.match(all, /"BRIDGE_TOKEN": "\*\*\*"/, "the settings env block gets BRIDGE_TOKEN");
  // to-do #2228: the bridge's Claude profile goes into its state folder, so its Claude children never use another profile's login
  assert.match(all, /4b\. This bridge's Claude profile \(claude-profile\.json\)/);
  assert.ok(all.includes(`"configDir": "${path.join(a.home, ".claude-x")}"`), "the profile it is installed for");
  assert.doesNotMatch(a.read(), /clone/);
  assert.deepEqual(readdirSync(a.home).sort(), ["fake.log", "fakebin"], "nothing else was written to the throwaway HOME");
  const none = spawnSync(process.execPath, [SCRIPT, "--dry-run", "--port", "18998", "--label", "com.roundhouse.bridge.unittest", "--src", path.join(a.home, "src")], {encoding: "utf8", env: a.env});
  assert.doesNotMatch(none.stdout, /BRIDGE_TOKEN|--token/, "no --token, no token anywhere");
});

// A Claude's Bash tool has no terminal: without --yes the first question cannot be answered, so the installer stops
// there, says how to go on (--dry-run to the user, then --yes), and changes nothing.
test("no terminal and no --yes: stops at the first question with the --dry-run / --yes message, changes nothing", {skip: darwin}, () => {
  const a = sandbox();
  const r = spawnSync(process.execPath, [SCRIPT, "--port", "18998", "--label", "com.roundhouse.bridge.unittest", "--src", path.join(a.home, "src")], {encoding: "utf8", env: a.env, input: ""});
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /No terminal to answer in\. Show your user the --dry-run, then run again with --yes after they OK it\./);
  assert.equal(r.stdout.match(/Do it\?/g).length, 1, "only the first question is asked");
  assert.doesNotMatch(a.read(), /clone/, "nothing was cloned");
  assert.deepEqual(readdirSync(a.home).filter(n => n !== "fake.log").sort(), ["fakebin"], "nothing was written to the throwaway HOME");
});

// to-do #2228: claude-profile.json is the install's own file: --uninstall takes it out while it is as written
test("--uninstall removes the claude-profile.json it wrote, and keeps one edited since", () => {
  const home = mkdtempSync(path.join(tmpdir(), "nr-iac-prof-")), cfg = path.join(home, ".claude-x"), state = path.join(home, "state");
  mkdirSync(cfg, {recursive: true}); mkdirSync(state);
  const env = {...process.env, HOME: home, CLAUDE_CONFIG_DIR: cfg};
  const sha = t => crypto.createHash("sha256").update(t).digest("hex"), text = JSON.stringify({configDir: cfg}, null, 2) + "\n";
  const write = (body, sum) => { writeFileSync(path.join(state, "claude-profile.json"), body); writeFileSync(path.join(cfg, "agent-console-install.json"), JSON.stringify({version: 1, cloned: [], created: {claudeProfile: {path: path.join(state, "claude-profile.json"), sum}}})); };
  write(text, sha(text));
  const u = spawnSync(process.execPath, [SCRIPT, "--uninstall", "--yes"], {encoding: "utf8", env});
  assert.equal(u.status, 0, u.stdout + u.stderr);
  assert.ok(!existsSync(path.join(state, "claude-profile.json")), "the untouched file went");
  write(JSON.stringify({configDir: "/elsewhere"}), sha(text));
  const k = spawnSync(process.execPath, [SCRIPT, "--uninstall", "--yes"], {encoding: "utf8", env});
  assert.equal(k.status, 0, k.stdout + k.stderr);
  assert.ok(existsSync(path.join(state, "claude-profile.json")), "an edited one stays");
  rmSync(home, {recursive: true, force: true});
});

// to-do #535: the dev skills and their agents are recorded one by one; --uninstall takes out each that is as installed
// and keeps an edited one.
test("--uninstall removes recorded dev skills and agents that are untouched, keeps an edited one", () => {
  const home = mkdtempSync(path.join(tmpdir(), "nr-iac-dev-")), cfg = path.join(home, ".claude");
  const env = {...process.env, HOME: home, CLAUDE_CONFIG_DIR: cfg};
  const loop = path.join(cfg, "skills/build-loop"), agents = path.join(cfg, "agents");
  mkdirSync(loop, {recursive: true}); mkdirSync(agents, {recursive: true});
  writeFileSync(path.join(loop, "SKILL.md"), "x\n");
  writeFileSync(path.join(agents, "rh-builder.md"), "b\n"); writeFileSync(path.join(agents, "rh-verifier.md"), "v\n");
  writeFileSync(path.join(agents, ".roundhouse-installed"), "rh-builder.md 0\n");
  const sha = t => crypto.createHash("sha256").update(t).digest("hex");
  const dirSum = d => spawnSync("bash", ["-c", 'cd "$1" && find . -type f ! -name .installed-sum ! -name .installed-from | LC_ALL=C sort | while IFS= read -r f; do shasum -a 256 "$f"; done | shasum -a 256 | cut -d" " -f1', "_", d], {encoding: "utf8"}).stdout.trim();
  writeFileSync(path.join(cfg, "agent-console-install.json"), JSON.stringify({version: 1, cloned: [], created: {
    dirs: [agents],
    skills: [{path: loop, sum: dirSum(loop)}],
    agents: [{path: path.join(agents, "rh-builder.md"), sum: sha("b\n")}, {path: path.join(agents, "rh-verifier.md"), sum: sha("edited before\n")}],
  }}));
  const u = spawnSync(process.execPath, [SCRIPT, "--uninstall", "--yes"], {encoding: "utf8", env});
  assert.equal(u.status, 0, u.stdout + u.stderr);
  assert.ok(!existsSync(loop), "the untouched skill went");
  assert.ok(!existsSync(path.join(agents, "rh-builder.md")), "the untouched agent went");
  assert.ok(existsSync(path.join(agents, "rh-verifier.md")), "the edited agent stayed");
  assert.match(u.stdout, /rh-verifier\.md \(edited since the install; kept\)/);
  rmSync(home, {recursive: true, force: true});
});
