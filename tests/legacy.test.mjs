// tests/legacy.test.mjs: the one-time moves from the names this project had before it was Roundhouse (tools/legacy.mjs): a
// state folder or file, a launchd label, the keychain item, the keeper's log, the retired app id and kind. The rule under test:
// the new name missing + the old one there = use or move the old one and say so once; the new one there = the old one is
// never touched. Everything runs in throwaway folders under a fake HOME; no launchctl, no keychain, no real home.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, chmodSync, readdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {stateUsedByOther, currentLabel, legacyLabelOf, isHomeLabel, HOME_LABELS, legacyOf, currentOf, stateOrLegacy, migrateState, movePair, sayOnce, plistProgram, plistRuns, migratableLabel, migrateHome} from "../tools/legacy.mjs";
import {DEFAULT_APP, DEFAULT_APPS, currentApp} from "../tools/apps.mjs";
import {pickState} from "../tools/install-lib.mjs";
import {resolveBridge} from "../tools/bridge-target.mjs";
import {peerConfig, peersFile} from "../bridge/peer.mjs";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmp = name => mkdtempSync(path.join(tmpdir(), "nr-legacy-" + name + "-"));
const clean = (...dirs) => dirs.forEach(d => rmSync(d, {recursive: true, force: true, maxRetries: 10}));

test("labels: an old launchd label maps to the new one; a home label, a current one and a foreign one stay as they are", () => {
  assert.equal(currentLabel("com.nrchat.bridge"), "com.roundhouse.bridge");
  assert.equal(currentLabel("com.nrchat.bridge.8789-2"), "com.roundhouse.bridge.8789-2");
  assert.equal(currentLabel("com.nightroll.claude-keeper"), "com.roundhouse.claude-keeper");
  assert.equal(currentLabel("com.nrchat.changes.home"), "com.roundhouse.changes.home");
  for (const l of ["com.roundhouse.bridge", "com.other.thing", ""]) assert.equal(currentLabel(l), l);
  for (const l of HOME_LABELS) assert.equal(currentLabel(l), l, l + " is the home Mac's: never renamed for it");
  assert.equal(legacyLabelOf("com.roundhouse.bridge.8789"), "com.nrchat.bridge.8789");
  assert.equal(legacyLabelOf("com.roundhouse.changes.home"), "com.nrchat.changes.home");
  assert.equal(legacyLabelOf("com.roundhouse.bridge.home"), null, "the home label has no old twin to move");
  assert.equal(legacyLabelOf("com.other.bridge"), null);
  assert.ok(isHomeLabel("com.roundhouse.bridge.home") && isHomeLabel("com.nightroll.bridge") && isHomeLabel("com.nrchat.bridge.home"));
  assert.ok(!isHomeLabel("com.roundhouse.bridge") && !isHomeLabel("com.nrchat.bridge"));
});

test("paths: legacyOf and currentOf are twins; stateOrLegacy prefers the new name and never invents one", () => {
  assert.equal(legacyOf("/h/.roundhouse-bridge-8789"), "/h/.night-roll-bridge-8789");
  assert.equal(currentOf("/h/.night-roll-peers.json"), "/h/.roundhouse-peers.json");
  assert.equal(legacyOf("/h/other"), null);
  assert.equal(currentOf("/h/.roundhouse-bridge"), null);
  const has = set => p => set.includes(p);
  assert.equal(stateOrLegacy("/h/.roundhouse-bridge", {exists: has(["/h/.night-roll-bridge"])}), "/h/.night-roll-bridge", "only the old one is there: use it");
  assert.equal(stateOrLegacy("/h/.roundhouse-bridge", {exists: has(["/h/.night-roll-bridge", "/h/.roundhouse-bridge"])}), "/h/.roundhouse-bridge", "both: the new one");
  assert.equal(stateOrLegacy("/h/.roundhouse-bridge", {exists: has([])}), "/h/.roundhouse-bridge", "neither: the new name, to be created");
});

test("migrateState moves the old folder once, says so once, and never touches the old one when the new one is there", () => {
  const home = tmp("move");
  try {
    const oldDir = path.join(home, ".night-roll-bridge"), newDir = path.join(home, ".roundhouse-bridge");
    mkdirSync(oldDir); writeFileSync(path.join(oldDir, "inbox.json"), '{"notes":[]}');
    const said = [];
    const first = migrateState(newDir, {say: m => said.push(m)});
    assert.match(first, /moved .*\.night-roll-bridge to .*\.roundhouse-bridge/);
    assert.equal(said.length, 1);
    assert.ok(existsSync(path.join(newDir, "inbox.json")) && !existsSync(oldDir), "the contents moved with it");
    assert.equal(migrateState(newDir, {say: m => said.push(m)}), "", "the second run has nothing to move and says nothing");
    assert.equal(said.length, 1);
    // both there: the old one is left alone
    mkdirSync(oldDir); writeFileSync(path.join(oldDir, "keep.txt"), "x");
    assert.equal(migrateState(newDir), "");
    assert.ok(existsSync(path.join(oldDir, "keep.txt")) && !existsSync(path.join(newDir, "keep.txt")), "never merged, never overwritten");
    // neither there
    assert.equal(migrateState(path.join(home, ".roundhouse-nothing")), "");
    // a plain file moves the same way
    writeFileSync(path.join(home, ".night-roll-notes.json"), "{}");
    assert.match(migrateState(path.join(home, ".roundhouse-notes.json")), /moved/);
    assert.ok(existsSync(path.join(home, ".roundhouse-notes.json")));
    // but the peers file is shared with a bridge that may still be on the old code: never moved
    writeFileSync(path.join(home, ".night-roll-peers.json"), "{}");
    assert.equal(migrateState(path.join(home, ".roundhouse-peers.json")), "");
    assert.deepEqual(migrateHome(home), [], "migrateHome leaves it too");
    assert.ok(existsSync(path.join(home, ".night-roll-peers.json")) && !existsSync(path.join(home, ".roundhouse-peers.json")));
    // a failed move is reported and leaves the old one where it was
    const bad = {existsSync: p => p.endsWith(".night-roll-x"), renameSync() { throw new Error("EXDEV"); }};
    assert.match(migrateState(path.join(home, ".roundhouse-x"), {fsx: bad}), /could not move .*EXDEV.*using/);
    // movePair is the same rule for any pair (the keeper's log)
    writeFileSync(path.join(home, "old.log"), "l");
    assert.match(movePair(path.join(home, "new.log"), path.join(home, "old.log")), /moved/);
    assert.equal(readFileSync(path.join(home, "new.log"), "utf8"), "l");
  } finally { clean(home); }
});

test("sayOnce says a thing once per state folder and key", () => {
  const dir = tmp("once");
  try {
    const said = [];
    assert.equal(sayOnce(dir, "keychain", "hello", m => said.push(m)), true);
    assert.equal(sayOnce(dir, "keychain", "hello", m => said.push(m)), false);
    assert.equal(sayOnce(dir, "other", "again", m => said.push(m)), true);
    assert.deepEqual(said, ["hello", "again"]);
  } finally { clean(dir); }
});

test("the default app set is one value: ear-core, the server and term-watch.sh read it from tools/apps.mjs", () => {
  assert.equal(DEFAULT_APP, "chat");
  assert.equal(DEFAULT_APPS, "chat");
  assert.equal(currentApp("night-roll"), "chat", "the retired id reads as the default app");
  assert.equal(currentApp("guitar"), "guitar");
  assert.equal(currentApp("toString"), "toString", "an id that is merely an Object property is not a retired one");
  const printed = spawnSync(process.execPath, [path.join(ROOT, "tools/apps.mjs")], {encoding: "utf8"}).stdout.trim();
  assert.equal(printed, DEFAULT_APPS, "what term-watch.sh runs prints the same set");
  assert.equal(spawnSync(process.execPath, [path.join(ROOT, "tools/apps.mjs"), "--app"], {encoding: "utf8"}).stdout.trim(), DEFAULT_APP);
  const w = readFileSync(path.join(ROOT, "tools/term-watch.sh"), "utf8");
  assert.match(w, /APPS=\$\(node \$\{0:A:h\}\/apps\.mjs\)/, "the watcher takes its default set from apps.mjs, not from a list of its own");
  const e = readFileSync(path.join(ROOT, "tools/ear-core.mjs"), "utf8");
  assert.match(e, /AI_APPS = process\.env\.BRIDGE_AI_APPS \|\| DEFAULT_APPS/);
  const s = readFileSync(path.join(ROOT, "bridge/server.mjs"), "utf8");
  assert.match(s, /const AI_APPS = DEFAULT_APPS\.split\(","\)/);
});

test("pickState counts a state folder under its old name as taken, so an installer never builds beside a bridge's chat", () => {
  assert.equal(pickState("/h", 8787, d => d === "/h/.night-roll-bridge"), "/h/.roundhouse-bridge-8787");
  assert.equal(pickState("/h", 8789, d => d === "/h/.night-roll-bridge-8789"), "/h/.roundhouse-bridge-8789-2");
  assert.equal(pickState("/h", 8787, () => false), "/h/.roundhouse-bridge");
});

test("resolveBridge: the default profile with only the old state folder still finds it (used as it is, not moved)", () => {
  const home = tmp("resolve");
  try {
    mkdirSync(path.join(home, ".night-roll-bridge"));
    const t = resolveBridge({env: {}, home, need: ["url", "state"]});
    assert.equal(t.stateDir, path.join(home, ".night-roll-bridge"));
    assert.equal(t.url, "http://127.0.0.1:8787");
    assert.ok(!existsSync(path.join(home, ".roundhouse-bridge")), "resolving moves nothing");
    mkdirSync(path.join(home, ".roundhouse-bridge"));
    assert.equal(resolveBridge({env: {}, home, need: ["state"]}).stateDir, path.join(home, ".roundhouse-bridge"), "once the new one is there, it wins");
  } finally { clean(home); }
});

test("peers: a peers file that still names a folder by its old name finds the moved one (and the unmoved one)", () => {
  const home = tmp("peers");
  try {
    const mine = path.join(home, ".roundhouse-bridge-home"), theirs = path.join(home, ".night-roll-bridge");
    mkdirSync(mine); mkdirSync(theirs);
    const file = path.join(home, "peers.json");
    writeFileSync(file, JSON.stringify({peers: {home: path.join(home, ".night-roll-bridge-home"), work: theirs}}));
    const c = peerConfig(mine, file);
    assert.ok(c, "this bridge (named by its old folder name) is found");
    assert.equal(c.self, "home");
    assert.equal(c.peers.work, theirs, "a peer whose folder has not moved yet keeps its old path");
    mkdirSync(path.join(home, ".roundhouse-bridge"));
    assert.equal(peerConfig(mine, file).peers.work, path.join(home, ".roundhouse-bridge"), "once it has moved, the new path");
  } finally { clean(home); }
});

// ---- the shell tools: run for real with a fake HOME and stub launchctl/plutil/security on PATH
function stubs(dir, {security = null} = {}) {
  const bin = path.join(dir, "bin"); mkdirSync(bin, {recursive: true});
  const log = path.join(dir, "calls.log");
  const stub = (name, body) => { const f = path.join(bin, name); writeFileSync(f, "#!/bin/sh\n" + body + "\n"); chmodSync(f, 0o755); };
  stub("launchctl", `echo "launchctl $*" >> "${log}"`);
  stub("plutil", "exit 0");
  stub("claude", "exit 0");
  stub("node", `case "$1" in *legacy.mjs) exec "${process.execPath}" "$@";; esac\nexit 0`);
  if (security) stub("security", security);
  return {bin, log, path: bin + ":/usr/bin:/bin"};
}
const calls = log => existsSync(log) ? readFileSync(log, "utf8") : "";

test("keeper-install.sh moves the old launch agent, state folder and log once, and says so; a second run says nothing", () => {
  const dir = tmp("keeper"), home = path.join(dir, "home"), repo = path.join(dir, "repo");
  try {
    mkdirSync(path.join(home, "Library/LaunchAgents"), {recursive: true}); mkdirSync(path.join(home, "Library/Logs"), {recursive: true});
    mkdirSync(path.join(repo, "tools"), {recursive: true}); writeFileSync(path.join(repo, "tools/claude-bridge.mjs"), "");
    writeFileSync(path.join(home, "Library/LaunchAgents/com.nightroll.claude-keeper.plist"), `<plist><dict><key>ProgramArguments</key><array><string>/n/node</string><string>${path.join(ROOT, "tools/keeper.mjs")}</string></array></dict></plist>`);
    mkdirSync(path.join(home, ".night-roll-bridge")); writeFileSync(path.join(home, ".night-roll-bridge/inbox.json"), "{}");
    writeFileSync(path.join(home, "Library/Logs/nightroll-keeper.log"), "old log\n");
    const s = stubs(dir);
    const run = () => spawnSync("sh", [path.join(ROOT, "tools/keeper-install.sh"), "--i-want-auto-restart"], {encoding: "utf8", env: {HOME: home, PATH: s.path, KEEPER_REPO: repo}});
    const r1 = run();
    assert.equal(r1.status, 0, r1.stderr + r1.stdout);
    assert.match(r1.stdout, /moved the launch agent com\.nightroll\.claude-keeper to com\.roundhouse\.claude-keeper/);
    assert.match(r1.stdout, /moved ~\/\.night-roll-bridge to ~\/\.roundhouse-bridge/);
    assert.match(r1.stdout, /moved the log nightroll-keeper\.log to roundhouse-keeper\.log/);
    assert.ok(!existsSync(path.join(home, "Library/LaunchAgents/com.nightroll.claude-keeper.plist")), "the old plist is gone");
    assert.ok(existsSync(path.join(home, "Library/LaunchAgents/com.roundhouse.claude-keeper.plist")), "the new plist is written");
    assert.ok(existsSync(path.join(home, ".roundhouse-bridge/inbox.json")) && !existsSync(path.join(home, ".night-roll-bridge")));
    assert.equal(readFileSync(path.join(home, "Library/Logs/roundhouse-keeper.log"), "utf8"), "old log\n");
    assert.match(calls(s.log), /launchctl bootout gui\/\d+\/com\.nightroll\.claude-keeper/, "the old agent was unloaded");
    const r2 = run();
    assert.equal(r2.status, 0, r2.stderr);
    assert.doesNotMatch(r2.stdout, /moved/, "once is enough");
    const un = spawnSync("sh", [path.join(ROOT, "tools/keeper-install.sh"), "--uninstall"], {encoding: "utf8", env: {HOME: home, PATH: s.path}});
    assert.equal(un.status, 0, un.stderr);
    assert.deepEqual(readdirSync(path.join(home, "Library/LaunchAgents")), [], "--uninstall removes both names");
  } finally { clean(dir); }
});

test("keeper-token.sh: --check and --remove know the old keychain item; storing a token removes the old one", () => {
  const dir = tmp("token");
  try {
    const sec = path.join(dir, "keychain.txt");
    const s = stubs(dir, {security: `case "$1" in
  find-generic-password) grep -qx "$3" "${sec}" 2>/dev/null ;;
  delete-generic-password) grep -qx "$3" "${sec}" 2>/dev/null || exit 1; grep -vx "$3" "${sec}" > "${sec}.n"; mv "${sec}.n" "${sec}" ;;
  add-generic-password) echo "$4" >> "${sec}" ;;
esac`});
    const run = (...a) => spawnSync("sh", [path.join(ROOT, "tools/keeper-token.sh"), ...a], {encoding: "utf8", env: {HOME: dir, USER: "u", PATH: s.path}});
    assert.match(run("--check").stdout, /none stored/);
    writeFileSync(sec, "nightroll-claude-oauth\n");
    assert.match(run("--check").stdout, /stored under the old name nightroll-claude-oauth/);
    const store = run();
    assert.match(store.stdout, /the old item nightroll-claude-oauth was removed/);
    assert.match(store.stdout, /stored in the login keychain as roundhouse-claude-oauth/);
    assert.equal(readFileSync(sec, "utf8"), "roundhouse-claude-oauth\n");
    assert.match(run("--check").stdout, /^keeper token: stored\n/);
    writeFileSync(sec, "nightroll-claude-oauth\nroundhouse-claude-oauth\n");
    assert.match(run("--remove").stdout, /removed/);
    assert.equal(readFileSync(sec, "utf8"), "", "both names removed");
  } finally { clean(dir); }
});

test("install-changes-poll.sh moves a poll agent installed under the old label (com.nrchat.changes) once", () => {
  const dir = tmp("changes"), home = path.join(dir, "home"), agents = path.join(home, "Library/LaunchAgents");
  try {
    mkdirSync(agents, {recursive: true});
    writeFileSync(path.join(agents, "com.nrchat.changes.home.plist"), `<plist><dict><key>ProgramArguments</key><array><string>/n/node</string><string>${path.join(ROOT, "claude/tools/github-changes-poll.mjs")}</string></array></dict></plist>`);
    const s = stubs(dir);
    const run = (...a) => spawnSync("bash", [path.join(ROOT, "claude/tools/install-changes-poll.sh"), ...a], {encoding: "utf8", env: {HOME: home, PATH: s.path + ":" + path.dirname(process.execPath), CLAUDE_CONFIG_DIR: path.join(home, ".claude-home"), LAUNCH_AGENTS_DIR: agents, BRIDGE_URL: "http://127.0.0.1:9", NR_HOOK_STATE: path.join(home, "state")}});
    const r1 = run();
    assert.equal(r1.status, 0, r1.stderr + r1.stdout);
    assert.match(r1.stdout, /moved the launch agent com\.nrchat\.changes\.home to com\.roundhouse\.changes\.home/);
    assert.deepEqual(readdirSync(agents), ["com.roundhouse.changes.home.plist"]);
    assert.doesNotMatch(run().stdout, /moved the launch agent/, "once is enough");
  } finally { clean(dir); }
});

test("install-changes-poll.sh and keeper-install.sh never stop or remove an old-label agent that runs another checkout's code", () => {
  const dir = tmp("foreign"), home = path.join(dir, "home"), agents = path.join(home, "Library/LaunchAgents");
  try {
    mkdirSync(agents, {recursive: true}); mkdirSync(path.join(home, "Library/Logs"), {recursive: true});
    const other = `<plist><dict><key>ProgramArguments</key><array><string>/n/node</string><string>/elsewhere/skills/tools/github-changes-poll.mjs</string></array></dict></plist>`;
    writeFileSync(path.join(agents, "com.nrchat.changes.home.plist"), other);
    const s = stubs(dir);
    const env = {HOME: home, PATH: s.path + ":" + path.dirname(process.execPath), CLAUDE_CONFIG_DIR: path.join(home, ".claude-home"), LAUNCH_AGENTS_DIR: agents, BRIDGE_URL: "http://127.0.0.1:9", NR_HOOK_STATE: path.join(home, "state")};
    const r = spawnSync("bash", [path.join(ROOT, "claude/tools/install-changes-poll.sh")], {encoding: "utf8", env});
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stdout, /left the launch agent com\.nrchat\.changes\.home as it is/);
    assert.equal(readFileSync(path.join(agents, "com.nrchat.changes.home.plist"), "utf8"), other, "the other poll's plist is untouched");
    const un = spawnSync("bash", [path.join(ROOT, "claude/tools/install-changes-poll.sh"), "--uninstall"], {encoding: "utf8", env});
    assert.equal(un.status, 0, un.stderr);
    assert.ok(existsSync(path.join(agents, "com.nrchat.changes.home.plist")), "--uninstall leaves it too");
    assert.doesNotMatch(calls(s.log), /bootout gui\/\d+\/com\.nrchat\./, "never booted out");
    // the keeper: an old-label keeper from another checkout
    const repo = path.join(dir, "repo"); mkdirSync(path.join(repo, "tools"), {recursive: true}); writeFileSync(path.join(repo, "tools/claude-bridge.mjs"), "");
    const kp = path.join(agents, "com.nightroll.claude-keeper.plist"), kother = other.replace("skills/tools/github-changes-poll.mjs", "old/tools/keeper.mjs");
    writeFileSync(kp, kother);
    const k = spawnSync("sh", [path.join(ROOT, "tools/keeper-install.sh"), "--i-want-auto-restart"], {encoding: "utf8", env: {HOME: home, PATH: s.path, KEEPER_REPO: repo}});
    assert.equal(k.status, 0, k.stderr + k.stdout);
    assert.match(k.stdout, /left the launch agent com\.nightroll\.claude-keeper as it is/);
    const ku = spawnSync("sh", [path.join(ROOT, "tools/keeper-install.sh"), "--uninstall"], {encoding: "utf8", env: {HOME: home, PATH: s.path}});
    assert.equal(ku.status, 0, ku.stderr);
    assert.equal(readFileSync(kp, "utf8"), kother);
    assert.doesNotMatch(calls(s.log), /bootout gui\/\d+\/com\.nightroll\./, "never booted out");
  } finally { clean(dir); }
});

test("migratableLabel: an old-label agent is ours only when its plist runs this checkout's own entry (com.nrchat.bridge may be another bridge)", () => {
  const home = tmp("label"), agents = path.join(home, "Library/LaunchAgents");
  try {
    mkdirSync(agents, {recursive: true});
    const entry = path.join(ROOT, "tools/bridge.mjs");
    const plist = prog => `<?xml version="1.0"?><plist><dict><key>Label</key><string>com.nrchat.bridge</string><key>ProgramArguments</key><array>${prog.map(a => "<string>" + a + "</string>").join("")}</array></dict></plist>`;
    assert.deepEqual(plistProgram(plist(["/n/node", "/a &amp; b/x.mjs"])), ["/n/node", "/a & b/x.mjs"]);
    assert.deepEqual(plistProgram("<plist/>"), []);
    assert.equal(migratableLabel("com.roundhouse.bridge", entry, {home}), null, "no old plist: nothing to move");
    assert.equal(migratableLabel("com.roundhouse.bridge.home", entry, {home}), null, "a home label has no old name");
    // another bridge on the same Mac: same old label, another checkout's bridge.mjs
    writeFileSync(path.join(agents, "com.nrchat.bridge.plist"), plist(["/n/node", "/Volumes/x/other-checkout/tools/bridge.mjs", "--port", "8787"]));
    assert.deepEqual(migratableLabel("com.roundhouse.bridge", entry, {home}), {old: "com.nrchat.bridge", plist: path.join(agents, "com.nrchat.bridge.plist"), ours: false});
    assert.equal(plistRuns(path.join(agents, "com.nrchat.bridge.plist"), entry), false);
    // an agent this checkout installed before the rename
    writeFileSync(path.join(agents, "com.nrchat.bridge.plist"), plist(["/n/node", entry, "--port", "8787"]));
    assert.equal(migratableLabel("com.roundhouse.bridge", entry, {home}).ours, true);
    assert.equal(plistRuns(path.join(home, "missing.plist"), entry), false, "an unreadable plist is not ours");
  } finally { clean(home); }
});

test("bridge-agent --install never boots out or removes com.nrchat.bridge when its plist runs another checkout's bridge", async t => {
  const dir = tmp("agent"), home = path.join(dir, "home"), agents = path.join(home, "Library/LaunchAgents");
  const net = await import("node:net");
  const held = await new Promise(r => { const sv = net.createServer().listen(0, "127.0.0.1", () => r(sv)); });
  t.after(() => { held.close(); clean(dir); });
  mkdirSync(agents, {recursive: true});
  const s = stubs(dir);
  writeFileSync(path.join(s.bin, "launchctl"), `#!/bin/sh\necho "launchctl $*" >> "${s.log}"\n[ "$1" = print ] && exit 1\nexit 0\n`); // nothing is loaded here
  const other = `<plist><dict><key>ProgramArguments</key><array><string>/n/node</string><string>/elsewhere/old-checkout/tools/bridge.mjs</string></array></dict></plist>`;
  writeFileSync(path.join(agents, "com.nrchat.bridge.plist"), other);
  const run = () => spawnSync(process.execPath, [path.join(ROOT, "tools/bridge-agent.mjs"), "--install", "--port", String(held.address().port)], {encoding: "utf8", env: {HOME: home, PATH: s.path}});
  const r = run();
  assert.equal(r.status, 3, "stopped by the held port, after the label step: " + r.stderr + r.stdout);
  assert.match(r.stdout, /left the launch agent com\.nrchat\.bridge as it is/);
  assert.equal(readFileSync(path.join(agents, "com.nrchat.bridge.plist"), "utf8"), other, "its plist is untouched");
  assert.doesNotMatch(calls(s.log), /bootout gui\/\d+\/com\.nrchat\.bridge/, "never booted out");
  // the same label written by this checkout before the rename: moved
  writeFileSync(path.join(agents, "com.nrchat.bridge.plist"), other.replace("/elsewhere/old-checkout/tools/bridge.mjs", path.join(ROOT, "tools/bridge.mjs")));
  const r2 = run();
  assert.match(r2.stdout, /moved the launch agent com\.nrchat\.bridge to com\.roundhouse\.bridge/);
  assert.ok(!existsSync(path.join(agents, "com.nrchat.bridge.plist")));
  assert.match(calls(s.log), /bootout gui\/\d+\/com\.nrchat\.bridge/);
});

test("peersFile reads ~/.roundhouse-peers.json, else the old name in place; it never renames or moves the shared file", () => {
  const home = tmp("peersfile");
  try {
    const oldF = path.join(home, ".night-roll-peers.json"), newF = path.join(home, ".roundhouse-peers.json");
    assert.equal(peersFile({home, env: {}}), newF, "neither there: the new name (the mailbox is off)");
    writeFileSync(oldF, '{"peers":{}}');
    for (let i = 0; i < 3; i++) assert.equal(peersFile({home, env: {}}), oldF, "only the old one: read where it is");
    assert.equal(readFileSync(oldF, "utf8"), '{"peers":{}}', "still there, unchanged");
    assert.ok(!existsSync(newF), "no new file appears");
    writeFileSync(newF, "{}");
    assert.equal(peersFile({home, env: {}}), newF, "the new one wins once it exists");
    assert.ok(existsSync(oldF), "and the old one is still left alone");
    assert.equal(peersFile({home, env: {BRIDGE_PEERS_FILE: "/x/p.json"}}), "/x/p.json");
  } finally { clean(home); }
});

test("a bridge started on a state folder that only exists under its old name moves it and says so (the app id and kind of old rows still read)", async t => {
  const {startBridgeProc, RUN_BRIDGE} = await import("./helpers/bridge-proc.mjs");
  const dir = tmp("server"), state = path.join(dir, ".roundhouse-bridge-t"), old = path.join(dir, ".night-roll-bridge-t");
  t.after(() => clean(dir));
  mkdirSync(old);
  // rows written before the rename: the retired app id on a note and a terminal row, a to-do of the retired kind, a top-level status line
  writeFileSync(path.join(old, "inbox.json"), JSON.stringify({last: 1, notes: [{id: 1, t: Date.now(), app: "night-roll", from: "claude", text: "an old note"}]}));
  writeFileSync(path.join(old, "terminal.json"), JSON.stringify({last: 1, msgs: [{id: 1, t: Date.now(), receivedAt: Date.now(), app: "night-roll", text: "an old message", acked: true}]}));
  writeFileSync(path.join(old, "todos.json"), JSON.stringify({last: 1, next: 0, todos: [{id: 1, title: "an old to-do", kind: "for-josh", created: 1, done: false, detail: "d", from: {at: 1}}]}));
  writeFileSync(path.join(old, "status.json"), JSON.stringify({now: {text: "old status", t: 1}, recent: [{text: "old status", t: 1}]}));
  const b = await startBridgeProc(t, {script: RUN_BRIDGE, args: ["--no-claude", "--web", "none", "--state-dir", state, "--jobs-dir", path.join(state, "jobs")], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TOKEN: "", BRIDGE_DECIDE_ADDR: ""}});
  assert.match(b.out(), /moved .*\.night-roll-bridge-t to .*\.roundhouse-bridge-t/, "it says so");
  assert.ok(!existsSync(old), "the old folder is gone");
  const get = async p => (await fetch(`http://127.0.0.1:${b.port}${p}`)).json();
  assert.deepEqual((await get("/v1/inbox?app=chat")).notes.map(n => n.text), ["an old note"], "a note of the retired app id reads as the default app");
  assert.deepEqual((await get("/v1/inbox?app=night-roll")).notes.map(n => n.text), ["an old note"], "an old client asking for the retired id gets the same");
  assert.deepEqual((await get("/v1/terminal?since=0&app=chat")).msgs.map(m => m.text), ["an old message"]);
  assert.equal((await get("/v1/status?app=chat")).now.text, "old status");
  assert.deepEqual((await get("/v1/todos")).todos.map(x => x.kind), ["for-you"], "the retired kind reads as for-you");
});

// #202: a state folder some other checkout's launch agent uses is never moved.
const plistOf = args => `<plist><dict><key>ProgramArguments</key><array>${args.map(a => `<string>${a}</string>`).join("")}</array></dict></plist>`;
function withAgents(dir, agents) {
  const home = path.join(dir, "home"); mkdirSync(path.join(home, "Library/LaunchAgents"), {recursive: true});
  for (const [name, args] of Object.entries(agents)) writeFileSync(path.join(home, "Library/LaunchAgents", name + ".plist"), plistOf(args));
  mkdirSync(path.join(home, ".night-roll-bridge")); writeFileSync(path.join(home, ".night-roll-bridge/inbox.json"), "{}");
  return home;
}
const OTHER = "/elsewhere/other-checkout";

test("stateUsedByOther: another checkout's bridge (by default folder, --state-dir, --jobs-dir) uses the folder; this checkout's and unrelated agents do not", () => {
  const dir = tmp("used");
  try {
    const home = withAgents(dir, {
      "a.other-default": ["/n/node", OTHER + "/tools/claude-bridge.mjs", "--port", "8787"],
      "b.mine": ["/n/node", path.join(ROOT, "bridge/server.mjs")],
      "c.unrelated": ["/usr/bin/true"],
    });
    const old = path.join(home, ".night-roll-bridge");
    assert.equal(stateUsedByOther(old, ROOT, {home}), "a.other-default.plist", "a bridge with no --state-dir would default to the folder");
    rmSync(path.join(home, "Library/LaunchAgents/a.other-default.plist"));
    assert.equal(stateUsedByOther(old, ROOT, {home}), "", "this checkout's own agent and an unrelated one do not count");
    writeFileSync(path.join(home, "Library/LaunchAgents/d.flag.plist"), plistOf(["/n/node", OTHER + "/bridge/server.mjs", "--state-dir", old]));
    assert.equal(stateUsedByOther(old, ROOT, {home}), "d.flag.plist");
    writeFileSync(path.join(home, "Library/LaunchAgents/d.flag.plist"), plistOf(["/n/node", OTHER + "/bridge/server.mjs", "--state-dir=~/.night-roll-bridge"]));
    assert.equal(stateUsedByOther(old, ROOT, {home}), "d.flag.plist", "= form and ~ are understood");
    writeFileSync(path.join(home, "Library/LaunchAgents/d.flag.plist"), plistOf(["/n/node", OTHER + "/bridge/server.mjs", "--state-dir", path.join(home, ".somewhere-else")]));
    assert.equal(stateUsedByOther(old, ROOT, {home}), "", "a bridge with its own --state-dir does not use it");
    writeFileSync(path.join(home, "Library/LaunchAgents/d.flag.plist"), plistOf(["/n/node", OTHER + "/bridge/server.mjs", "--jobs-dir", path.join(old, "jobs")]));
    assert.equal(stateUsedByOther(old, ROOT, {home}), "d.flag.plist", "--jobs-dir inside the folder");
  } finally { clean(dir); }
});

test("migrateState refuses (STATE_IN_USE) to move a folder another checkout's bridge uses, and moves it when only this checkout's bridge runs", () => {
  const dir = tmp("refuse");
  try {
    const home = withAgents(dir, {"x.other": ["/n/node", OTHER + "/tools/claude-bridge.mjs"], "x.mine": ["/n/node", path.join(ROOT, "bridge/server.mjs")]});
    const nu = path.join(home, ".roundhouse-bridge");
    assert.throws(() => migrateState(nu, {home}), {code: "STATE_IN_USE", message: /--state-dir/});
    assert.ok(existsSync(path.join(home, ".night-roll-bridge/inbox.json")) && !existsSync(nu), "nothing moved");
    rmSync(path.join(home, "Library/LaunchAgents/x.other.plist"));
    assert.match(migrateState(nu, {home}), /moved/);
    assert.ok(existsSync(path.join(nu, "inbox.json")));
  } finally { clean(dir); }
});

test("keeper-install.sh leaves ~/.night-roll-bridge alone when another checkout's bridge uses it, and still installs", () => {
  const dir = tmp("keeper-foreign"), repo = path.join(dir, "repo");
  try {
    const home = withAgents(dir, {"x.other": ["/n/node", OTHER + "/tools/claude-bridge.mjs"]});
    mkdirSync(path.join(home, "Library/Logs"), {recursive: true});
    mkdirSync(path.join(repo, "tools"), {recursive: true}); writeFileSync(path.join(repo, "tools/claude-bridge.mjs"), "");
    const s = stubs(dir);
    const r = spawnSync("sh", [path.join(ROOT, "tools/keeper-install.sh"), "--i-want-auto-restart"], {encoding: "utf8", env: {HOME: home, PATH: s.path, KEEPER_REPO: repo}});
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.match(r.stderr, /left ~\/\.night-roll-bridge where it is/);
    assert.ok(existsSync(path.join(home, ".night-roll-bridge/inbox.json")), "the other bridge's folder is untouched");
    assert.ok(existsSync(path.join(home, ".roundhouse-bridge")), "the keeper uses its own folder");
    assert.ok(!existsSync(path.join(home, ".roundhouse-bridge/inbox.json")));
  } finally { clean(dir); }
});
