#!/usr/bin/env node
// tools/swift-nightly.sh and tools/install-swift-nightly.sh: a fake swift on PATH and a fake bridge CLI; a throwaway HOME
// and CLAUDE_CONFIG_DIR; the real swift, the real bridge and any launch agent are never touched.
//   node --test tests/swift-nightly.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {tempDir} from "./helpers/temp.mjs";

const TOOLS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools");
const cleanEnv = {...Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("BRIDGE_") && !k.startsWith("LIGHT_") && !k.startsWith("SWIFT_NIGHTLY") && k !== "CLAUDE_CONFIG_DIR" && k !== "NODE_TEST_CONTEXT")), LIGHT_BATTERY_CMD: "true"};
const tmp = t => { const d = tempDir(t, "swift-nightly-test-"); return d; };

// A red run's output the way swift test prints it: the failure is far from the end, under many passing lines.
const RED_OUTPUT = [
  "Test Case '-[FooTests.LanesTests testPolling]' started.",
  "/x/Tests/FooTests/LanesTests.swift:42: error: -[FooTests.LanesTests testPolling] : XCTAssertEqual failed: (\"1\") is not equal to (\"2\")",
  "Test Case '-[FooTests.LanesTests testPolling]' failed (0.512 seconds).",
  ...Array.from({length: 60}, (_, i) => `Test Case '-[FooTests.WindowTests test${i}]' passed (0.001 seconds).`),
  "Executed 61 tests, with 1 failure (0 unexpected)",
  "✘ Test run with 0 tests in 0 suites failed after 0.001 seconds.",
].join("\n");

// swiftExit: what the fake swift exits with; open: the fake CLI's --todo-list output.
function rig(t, {swiftExit = 0, open = "", listFails = false, output = RED_OUTPUT} = {}) {
  const root = tmp(t), home = path.join(root, "home"), pkg = path.join(root, "swift"), bin = path.join(root, "bin");
  for (const d of [home, pkg, bin]) fs.mkdirSync(d, {recursive: true});
  const swiftLog = path.join(root, "swift.log"), cliLog = path.join(root, "cli.log"), openF = path.join(root, "open.txt"), outF = path.join(root, "out.txt");
  fs.writeFileSync(openF, open); fs.writeFileSync(outF, output + "\n");
  fs.writeFileSync(path.join(bin, "swift"), `#!/bin/sh\necho "$PWD|$*|nice=$(ps -o ni= -p $$ | tr -d " ")|held=$LIGHT_HELD" >> "${swiftLog}"\ncat "${outF}"\nexit ${swiftExit}\n`, {mode: 0o755});
  const cli = path.join(root, "bridge.mjs");
  fs.writeFileSync(cli, `import fs from "node:fs";
fs.appendFileSync(${JSON.stringify(cliLog)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (process.argv[2] === "--todo-list") { if (${listFails}) { console.error("bridge down"); process.exit(1); } process.stdout.write(fs.readFileSync(${JSON.stringify(openF)}, "utf8")); }
`);
  const run = (extra = {}, script = path.join(TOOLS, "swift-nightly.sh")) => spawnSync("bash", [script], {encoding: "utf8", env: {...cleanEnv, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude-home"), PATH: `${bin}:${process.env.PATH}`, SWIFT_NIGHTLY_DIR: pkg, SWIFT_NIGHTLY_CLI: cli, LIGHT_DIR: path.join(root, "light"), LIGHT_NICE: "5", ...extra}});
  const lines = f => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim().split("\n") : []);
  const all = () => lines(cliLog).map(l => JSON.parse(l));
  // cli(): the to-do calls; beats(): the Watchers beats (bridge/watchers.mjs), one per run that reached swift test
  return {root, home, run, swift: () => lines(swiftLog), cli: () => all().filter(c => c[0] !== "--service-beat"), beats: () => all().filter(c => c[0] === "--service-beat"), all};
}

test("green: swift test runs in the package folder under light.sh; nothing is filed", t => {
  const r = rig(t, {output: "all good"});
  const p = r.run();
  assert.equal(p.status, 0, p.stderr);
  const [line, ...more] = r.swift();
  assert.equal(more.length, 0);
  const [cwd, args, nice, held] = line.split("|");
  assert.equal(fs.realpathSync(cwd), fs.realpathSync(path.join(r.root, "swift")));
  assert.equal(args, "test");
  assert.ok(Number(nice.slice(5)) >= 5, "run under light.sh's nice (LIGHT_NICE=5, more when this test is itself niced): " + nice);
  assert.match(held, /slot\.1$/, "holding a light.sh slot");
  assert.deepEqual(r.cli(), [], "no to-do call when green");
  assert.deepEqual(r.beats(), [["--service-beat", "swift-nightly", "--label", "Swift nightly tests", "--every", "86400", "--checked=swift test in " + path.join(r.root, "swift"), "--found=green"]], "one ok beat for the Watchers line, with its words for the card (to-do #710)");
});

test("red: one for-claude to-do whose detail names the failing test and its error line, though they are far from the end", t => {
  const r = rig(t, {swiftExit: 1});
  const keep = path.join(r.root, "last-run.log");
  const p = r.run({SWIFT_NIGHTLY_LOG: keep});
  assert.equal(p.status, 1);
  assert.match(p.stdout, /LanesTests testPolling\]' failed/, "the agent's own log names it too");
  const calls = r.cli();
  assert.deepEqual(calls[0], ["--todo-list"]);
  const add = calls[1];
  assert.equal(add[0], "--todo-add");
  assert.equal(add[1], "Swift nightly tests red");
  assert.equal(add[add.indexOf("--kind") + 1], "for-claude");
  const detail = add[add.indexOf("--detail") + 1];
  assert.match(detail, /swift test exited 1/);
  assert.match(detail, /Failed:\n[\s\S]*LanesTests\.swift:42: error: [\s\S]*XCTAssertEqual failed/);
  assert.match(detail, /Test Case '-\[FooTests\.LanesTests testPolling\]' failed \(0\.512 seconds\)/);
  assert.doesNotMatch(detail.split("Last lines:")[0], /passed|Test run with 0 tests/, "only failures above the tail");
  assert.match(detail, /whole log: .*last-run\.log/);
  assert.equal(fs.readFileSync(keep, "utf8").trim(), RED_OUTPUT, "the whole output is kept");
  assert.equal(calls.length, 2);
  assert.deepEqual(r.all().at(-1), ["--service-beat", "swift-nightly", "--label", "Swift nightly tests", "--every", "86400", "--error=swift test exited 1", "--checked=swift test in " + path.join(r.root, "swift"), "--found=red (exit 1)"], "the run ends with a failing beat");
});

test("red with a build error: the error: line is in the detail", t => {
  const r = rig(t, {swiftExit: 1, output: "Compiling Foo\n/x/Sources/Foo/A.swift:3:5: error: cannot find 'bar' in scope\nerror: fatalError"});
  r.run();
  const add = r.cli()[1];
  assert.match(add[add.indexOf("--detail") + 1], /Failed:\n\/x\/Sources\/Foo\/A\.swift:3:5: error: cannot find 'bar' in scope\nerror: fatalError/);
});

test("red with an open to-do of that title (old or new wording): none added", t => {
  for (const open of ["#201 [for Claude] Swift nightly tests red (old-repo) · normal priority\n", "#202 [for Claude] Swift nightly tests red · normal\n"]) {
    const r = rig(t, {swiftExit: 1, open});
    const p = r.run();
    assert.equal(p.status, 1);
    assert.match(p.stdout, /already open/);
    assert.deepEqual(r.cli(), [["--todo-list"]]);
  }
});

test("red and the bridge cannot be read: no blind add, still exit 1", t => {
  const r = rig(t, {swiftExit: 1, listFails: true});
  const p = r.run();
  assert.equal(p.status, 1);
  assert.deepEqual(r.cli(), [["--todo-list"]]);
  assert.match(p.stderr, /no to-do filed/);
});

test("a missing swift folder: exit 2, swift never runs", t => {
  const r = rig(t);
  const p = r.run({SWIFT_NIGHTLY_DIR: path.join(r.root, "nope")});
  assert.equal(p.status, 2);
  assert.deepEqual(r.swift(), []);
  assert.deepEqual(r.beats(), [], "no beat: swift test never ran");
});

const plistValue = (x, key) => (x.match(new RegExp(`<key>${key}</key><string>([^<]*)</string>`)) || [])[1];
const unxml = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

test("installer --print: daily 3:00, the checkout's script first and the installed copy second, the profile's bridge env, no token; writes nothing", t => {
  const home = tmp(t), cfg = path.join(home, ".claude-home"), checkout = path.join(home, "co");
  fs.mkdirSync(checkout);
  const p = spawnSync("bash", [path.join(TOOLS, "install-swift-nightly.sh"), "--print", "--checkout", checkout], {encoding: "utf8", env: {...cleanEnv, HOME: home, CLAUDE_CONFIG_DIR: cfg, BRIDGE_PORT: "8788", BRIDGE_URL: "http://127.0.0.1:8788", BRIDGE_TOKEN: "s3cret", LAUNCH_AGENTS_DIR: path.join(home, "LA")}});
  assert.equal(p.status, 0, p.stderr);
  const x = p.stdout;
  assert.match(x, /<key>Label<\/key><string>com\.nrchat\.swiftnightly\.home<\/string>/);
  const args = [...x.match(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/)[1].matchAll(/<string>([^<]*)<\/string>/g)].map(m => unxml(m[1]));
  assert.deepEqual([args[0], args[1], args[3]], ["/bin/bash", "-c", "swift-nightly"]);
  assert.equal(args[4], path.join(checkout, "tools/swift-nightly.sh"));
  assert.equal(args[5], path.join(home, "Library/Application Support/com.nrchat.swiftnightly.home/swift-nightly.sh"));
  assert.equal(plistValue(x, "SWIFT_NIGHTLY_DIR"), path.join(checkout, "swift"));
  assert.equal(plistValue(x, "SWIFT_NIGHTLY_CLI"), path.join(checkout, "tools/bridge.mjs"));
  assert.equal(plistValue(x, "SWIFT_NIGHTLY_LOG"), path.join(home, "Library/Logs/com.nrchat.swiftnightly.home.last-run.log"));
  assert.match(x, /<key>StartCalendarInterval<\/key>\s*<dict>\s*<key>Hour<\/key><integer>3<\/integer>\s*<key>Minute<\/key><integer>0<\/integer>\s*<\/dict>/);
  assert.doesNotMatch(x, /Weekday/);
  assert.match(x, /<key>BRIDGE_PORT<\/key><string>8788<\/string>/);
  assert.doesNotMatch(x, /s3cret|BRIDGE_TOKEN/);
  assert.ok(!fs.existsSync(path.join(home, "LA")));
  assert.ok(!fs.existsSync(path.join(home, "Library")));
  if (process.platform === "darwin") {
    const f = path.join(home, "p.plist"); fs.writeFileSync(f, x);
    assert.equal(spawnSync("plutil", ["-lint", f], {encoding: "utf8"}).status, 0);
  }
  // The launcher itself: the first script that exists runs; neither: exit 127, saying so.
  const a = path.join(home, "a.sh"), b = path.join(home, "b.sh");
  fs.writeFileSync(b, "echo ran-b\n");
  const launch = (...files) => spawnSync(args[0], [args[1], args[2], args[3], ...files], {encoding: "utf8"});
  assert.equal(launch(a, b).stdout, "ran-b\n", "the checkout's script is gone: the copy runs");
  fs.writeFileSync(a, "echo ran-a\n");
  assert.equal(launch(a, b).stdout, "ran-a\n", "the checkout's script wins when it is there");
  const none = launch(path.join(home, "x"), path.join(home, "y"));
  assert.equal(none.status, 127); assert.match(none.stderr, /no script at/);
  assert.equal(spawnSync("bash", [path.join(TOOLS, "install-swift-nightly.sh"), "--print", "--hour", "24"], {encoding: "utf8", env: {...cleanEnv, HOME: home}}).status, 2);
});

test("installer writes the plist and a working copy of the script and light.sh; --uninstall removes both", t => {
  const home = tmp(t), la = path.join(home, "LA");
  const env = {...cleanEnv, HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude-x"), BRIDGE_URL: "http://127.0.0.1:1", NR_HOOK_STATE: home, LAUNCH_AGENTS_DIR: la};
  const p = spawnSync("bash", [path.join(TOOLS, "install-swift-nightly.sh"), "--no-load"], {encoding: "utf8", env});
  assert.equal(p.status, 0, p.stderr);
  const copy = path.join(home, "Library/Application Support/com.nrchat.swiftnightly.x");
  for (const f of ["swift-nightly.sh", "light.sh"]) assert.equal(fs.readFileSync(path.join(copy, f), "utf8"), fs.readFileSync(path.join(TOOLS, f), "utf8"));
  assert.ok(fs.existsSync(path.join(la, "com.nrchat.swiftnightly.x.plist")));
  // the copy runs on its own (its light.sh beside it), against the package and CLI the plist names
  const r = rig(t, {output: "ok"});
  assert.equal(r.run({}, path.join(copy, "swift-nightly.sh")).status, 0);
  assert.equal(r.swift().length, 1);
  const u = spawnSync("bash", [path.join(TOOLS, "install-swift-nightly.sh"), "--uninstall"], {encoding: "utf8", env});
  assert.equal(u.status, 0, u.stderr);
  assert.ok(!fs.existsSync(copy)); assert.ok(!fs.existsSync(path.join(la, "com.nrchat.swiftnightly.x.plist")));
});
