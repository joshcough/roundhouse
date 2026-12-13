// tests/hook-install.test.mjs — tools/hook-install.mjs --write / --uninstall (work-ready plan B3b) on temp settings files
// only (HOME is a temp folder and every profile variable is dropped, tests/helpers/profile-free.mjs: nothing here can
// reach a real settings.json). Other hooks stay byte for byte,
// a backup comes first, a second --write adds nothing, --uninstall puts the original bytes back, and the generic profile
// registers the --wait entry for question cards.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, chmodSync, statSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {profileFree} from "./helpers/profile-free.mjs";

const INSTALL = new URL("../tools/hook-install.mjs", import.meta.url).pathname;
function sandbox() {
  const home = mkdtempSync(path.join(tmpdir(), "nr-hi-home-")), root = path.join(home, "work"), cli = path.join(home, "bridge.mjs");
  mkdirSync(root); mkdirSync(path.join(home, ".claude")); writeFileSync(cli, "");
  return {home, root, cli, settings: path.join(home, ".claude/settings.json"), state: path.join(home, ".roundhouse-bridge")};
}
// the default profile in a temp HOME, its state folder named (bridge-target.mjs): never the live session's profile
const run = (sb, ...args) => spawnSync(process.execPath, [INSTALL, ...args], {encoding: "utf8", env: profileFree({HOME: sb.home, NR_HOOK_STATE: sb.state})});
const generic = (sb, ...more) => run(sb, "--profile", "generic", "--root", sb.root, "--cli", sb.cli, ...more);
// someone's settings as they wrote them: odd spacing, other hooks (rtk, a plugin's) on the same events, other keys
const THEIRS = `{
    "model": "opus",
  "hooks": {
    "PreToolUse": [ { "matcher": "Bash", "hooks": [ { "type": "command", "command": "rtk hook rewrite" } ] } ],
    "Stop": [{"hooks": [{"type": "command", "command": "omc persist", "timeout": 3}]}]
  },
  "permissions": {"allow": ["Bash(ls:*)"]}
}
`;

test("--write merges beside other hooks after a backup; rtk and plugin entries are untouched; generic gets the --wait entry; a second --write adds nothing", () => {
  const sb = sandbox(); writeFileSync(sb.settings, THEIRS);
  const r = generic(sb, "--write");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /added 12 entries/);
  const j = JSON.parse(readFileSync(sb.settings, "utf8"));
  assert.equal(j.model, "opus"); assert.deepEqual(j.permissions, {allow: ["Bash(ls:*)"]});
  assert.deepEqual(j.hooks.PreToolUse[0], {matcher: "Bash", hooks: [{type: "command", command: "rtk hook rewrite"}]}, "rtk's entry first and unchanged");
  assert.deepEqual(j.hooks.Stop[0], {hooks: [{type: "command", command: "omc persist", timeout: 3}]});
  const wait = j.hooks.PreToolUse.find(g => g.matcher === "AskUserQuestion");
  assert.ok(wait && / --wait$/.test(wait.hooks[0].command) && wait.hooks[0].timeout === 1860, "the question-card entry");
  assert.ok(j.hooks.PreToolUse.some(g => g.matcher === "*" && /bridge-hook\.mjs"$/.test(g.hooks[0].command)));
  const baks = readdirSync(path.dirname(sb.settings)).filter(n => n.includes(".bak-"));
  assert.equal(baks.length, 1); assert.equal(readFileSync(path.join(path.dirname(sb.settings), baks[0]), "utf8"), THEIRS, "the backup is the exact original");
  assert.equal(JSON.parse(readFileSync(path.join(sb.state, "hook.json"), "utf8")).profile, "generic");
  const before = readFileSync(sb.settings, "utf8"), again = generic(sb, "--write");
  assert.match(again.stdout, /already has every entry; nothing changed/);
  assert.equal(readFileSync(sb.settings, "utf8"), before);
});

test("--uninstall removes only bridge-hook.mjs entries and, when nothing else changed, restores the original bytes", () => {
  const sb = sandbox(); writeFileSync(sb.settings, THEIRS);
  generic(sb, "--write");
  const r = run(sb, "--uninstall");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /removed 12 bridge-hook\.mjs entries/);
  assert.equal(readFileSync(sb.settings, "utf8"), THEIRS, "byte for byte");
  assert.match(run(sb, "--uninstall").stdout, /no bridge-hook\.mjs entry; nothing changed/);
});

test("--uninstall after he changed something else keeps his change and still takes out only ours", () => {
  const sb = sandbox(); writeFileSync(sb.settings, THEIRS);
  generic(sb, "--write");
  const j = JSON.parse(readFileSync(sb.settings, "utf8")); j.theme = "dark"; j.hooks.PostToolUse.push({hooks: [{type: "command", command: "echo mine"}]});
  writeFileSync(sb.settings, JSON.stringify(j));
  run(sb, "--uninstall");
  const after = JSON.parse(readFileSync(sb.settings, "utf8"));
  assert.equal(after.theme, "dark");
  assert.deepEqual(after.hooks.PostToolUse, [{hooks: [{type: "command", command: "echo mine"}]}]);
  assert.deepEqual(after.hooks.PreToolUse, [{matcher: "Bash", hooks: [{type: "command", command: "rtk hook rewrite"}]}]);
  assert.ok(!JSON.stringify(after).includes("bridge-hook.mjs"));
  assert.ok(!("SessionStart" in after.hooks), "an event left empty goes");
});

test("--write into a missing file creates it; a file that is not JSON is refused untouched; home gets no --wait entry; without --write nothing is read or written", () => {
  const sb = sandbox();
  assert.equal(generic(sb, "--write").status, 0);
  assert.ok(existsSync(sb.settings));
  const sb2 = sandbox(); writeFileSync(sb2.settings, "{ not json");
  const bad = generic(sb2, "--write");
  assert.equal(bad.status, 5); assert.equal(readFileSync(sb2.settings, "utf8"), "{ not json");
  const sb3 = sandbox(), home = run(sb3, "--profile", "home", "--write");
  assert.equal(home.status, 0, home.stderr);
  const hj = JSON.parse(readFileSync(sb3.settings, "utf8"));
  assert.ok(!hj.hooks.PreToolUse.some(g => g.matcher === "AskUserQuestion"), "home keeps refusing questions: no waiting entry");
  assert.ok(!existsSync(path.join(sb3.state, "hook.json")), "home writes no hook.json");
  const sb4 = sandbox(); writeFileSync(sb4.settings, THEIRS);
  const p = generic(sb4);
  assert.match(p.stdout, /"AskUserQuestion"/); assert.match(p.stdout, /--write/);
  assert.equal(readFileSync(sb4.settings, "utf8"), THEIRS);
  assert.deepEqual(readdirSync(path.dirname(sb4.settings)), ["settings.json"], "no backup either");
});

test("backups are as private as the settings file they copy (it can hold keys in env): 0600 stays 0600 for --write and --uninstall", () => {
  const sb = sandbox(); writeFileSync(sb.settings, THEIRS); chmodSync(sb.settings, 0o600);
  assert.equal(generic(sb, "--write").status, 0);
  assert.equal(run(sb, "--uninstall").status, 0);
  const dir = path.dirname(sb.settings), baks = readdirSync(dir).filter(n => n.includes(".bak-"));
  assert.equal(baks.length, 2);
  for (const n of baks) assert.equal(statSync(path.join(dir, n)).mode & 0o777, 0o600, n);
  assert.equal(statSync(sb.settings).mode & 0o777, 0o600);
});

// ---- code review of work-ready batch 2
const homeMac = sb => { mkdirSync(path.join(sb.home, "Library/LaunchAgents"), {recursive: true}); writeFileSync(path.join(sb.home, "Library/LaunchAgents/com.roundhouse.bridge.home.plist"), "<plist/>"); };
const hookCommands = j => Object.values(j.hooks || {}).flat().flatMap(g => g.hooks).map(h => h.command).filter(c => /bridge-hook\.mjs/.test(c));

test("--write after the checkout moved: every old bridge-hook.mjs entry (any path) goes first, so one set runs; other hooks in the same group stay", () => {
  const sb = sandbox(), old = 'node "/old/place/bridge-src/tools/bridge-hook.mjs"';
  const j = JSON.parse(THEIRS);
  j.hooks.PreToolUse.push({matcher: "*", hooks: [{type: "command", command: old, timeout: 5}]}, {matcher: "AskUserQuestion", hooks: [{type: "command", command: old + " --wait", timeout: 1860}]});
  j.hooks.Stop[0].hooks.push({type: "command", command: old, timeout: 5}); // shares a group with omc's
  j.hooks.SessionStart = [{hooks: [{type: "command", command: old, timeout: 5}]}];
  writeFileSync(sb.settings, JSON.stringify(j, null, 2));
  const r = generic(sb, "--write");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /added 12 entries .* in place of 4 older bridge-hook\.mjs entries/);
  const after = JSON.parse(readFileSync(sb.settings, "utf8")), cmds = hookCommands(after);
  assert.equal(cmds.length, 12, "one set");
  assert.ok(cmds.every(c => !c.includes("/old/place/")), "no old path left");
  assert.deepEqual(after.hooks.Stop[0], {hooks: [{type: "command", command: "omc persist", timeout: 3}]}, "omc kept, the old entry beside it gone");
  assert.deepEqual(after.hooks.PreToolUse[0], {matcher: "Bash", hooks: [{type: "command", command: "rtk hook rewrite"}]});
  assert.match(generic(sb, "--write").stdout, /already has every entry; nothing changed/, "a second run changes nothing");
});

test("on the home Mac (com.roundhouse.bridge.home plist): --uninstall, and a --write that would replace entries, are refused unless --force; a first --write still adds", () => {
  const sb = sandbox(); homeMac(sb); writeFileSync(sb.settings, THEIRS);
  const first = run(sb, "--profile", "home", "--write");
  assert.equal(first.status, 0, first.stderr);
  const live = readFileSync(sb.settings, "utf8");
  const un = run(sb, "--uninstall");
  assert.equal(un.status, 3); assert.match(un.stderr, /home bridge/);
  assert.equal(readFileSync(sb.settings, "utf8"), live, "untouched");
  const j = JSON.parse(live); j.hooks.Stop.push({hooks: [{type: "command", command: 'node "/moved/tools/bridge-hook.mjs"', timeout: 5}]});
  writeFileSync(sb.settings, JSON.stringify(j, null, 2));
  const moved = readFileSync(sb.settings, "utf8"), w = run(sb, "--profile", "home", "--write");
  assert.equal(w.status, 3); assert.match(w.stderr, /live hook/);
  assert.equal(readFileSync(sb.settings, "utf8"), moved, "untouched");
  assert.deepEqual(readdirSync(path.dirname(sb.settings)).filter(n => n.includes(".bak-")).length, 1, "no backup from a refusal");
  assert.equal(run(sb, "--profile", "home", "--write", "--force").status, 0);
  assert.equal(hookCommands(JSON.parse(readFileSync(sb.settings, "utf8"))).length, 11);
  const forced = run(sb, "--uninstall", "--force");
  assert.equal(forced.status, 0, forced.stderr);
  assert.deepEqual(hookCommands(JSON.parse(readFileSync(sb.settings, "utf8"))), []);
  assert.equal(generic(sb, "--write").status, 3, "generic still refused for the default state folder");
});

test("a hooks value that is not an object, or an event that is not a list, is refused with a message, never replaced", () => {
  for (const bad of [{hooks: {Stop: {hooks: []}}}, {hooks: {PreToolUse: "rtk"}}, {hooks: []}, {hooks: "x"}]) {
    const sb = sandbox(), text = JSON.stringify(bad);
    writeFileSync(sb.settings, text);
    const r = generic(sb, "--write");
    assert.equal(r.status, 5, text); assert.match(r.stderr, /is not (a list|an object); nothing was changed/);
    assert.equal(readFileSync(sb.settings, "utf8"), text);
    assert.deepEqual(readdirSync(path.dirname(sb.settings)), ["settings.json"], "no backup either");
  }
  const sb = sandbox(); writeFileSync(sb.settings, JSON.stringify({hooks: {Notification: "someone else's, not ours to judge"}}));
  assert.equal(generic(sb, "--write").status, 0, "an event we do not register is left alone");
});
