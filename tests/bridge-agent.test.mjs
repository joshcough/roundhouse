// tools/tests/bridge-agent.test.mjs: `node --test tools/tests/bridge-agent.test.mjs`. Runs bridge-agent.mjs with HOME set
// to a temp folder, so nothing here reads or writes the real ~/Library. No case can install anything: each one either
// only prints, or runs against a port this test itself holds (so the port refusal would stop it if the first one did not).
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const AGENT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../tools/bridge-agent.mjs");
const fakeHome = withHomeBridge => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "nr-agent-home-"));
  fs.mkdirSync(path.join(home, "Library/LaunchAgents"), {recursive: true});
  if (withHomeBridge) fs.writeFileSync(path.join(home, "Library/LaunchAgents/com.roundhouse.bridge.home.plist"), "<plist/>\n");
  return home;
};
const run = (home, ...args) => spawnSync(process.execPath, [AGENT, ...args], {encoding: "utf8", env: {...process.env, HOME: home}});
const heldPort = () => new Promise(resolve => { const s = net.createServer().listen(0, "127.0.0.1", () => resolve({port: s.address().port, close: () => s.close()})); });

test("--install on a Mac with the home bridge's launch agent refuses with exit 4 before the port check and writes nothing", async t => {
  const home = fakeHome(true), held = await heldPort(); t.after(held.close);
  for (const extra of [[], ["--label", "com.other.bridge"]]) {
    const r = run(home, "--install", "--port", String(held.port), ...extra);
    assert.equal(r.status, 4, "exit 4 (the home refusal), not 3 (the port refusal): " + r.stderr);
    assert.match(r.stderr, /com\.roundhouse\.bridge\.home/);
    assert.match(r.stderr, /nothing was installed/);
  }
  assert.deepEqual(fs.readdirSync(path.join(home, "Library/LaunchAgents")), ["com.roundhouse.bridge.home.plist"], "no plist of ours was written");
  assert.equal(fs.existsSync(path.join(home, "Library/Logs")), false, "not even the log folder");
});

test("--print on that Mac says --install would refuse, and still shows a plist with the helper off, web pages refused, 127.0.0.1 and KeepAlive", async t => {
  const home = fakeHome(true), held = await heldPort(); t.after(held.close);
  const r = run(home, "--print", "--port", String(held.port));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /# --install would refuse: this Mac has the home bridge/);
  const args = [...r.stdout.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]);
  for (const a of ["--no-claude", "--web", "none", "--host", "127.0.0.1", "com.roundhouse.bridge"]) assert.ok(args.includes(a), "the plist names " + a);
  assert.ok(!args.includes("--claude"), "nothing turns the helper on");
  assert.match(r.stdout, /<key>KeepAlive<\/key><true\/>/);
  assert.match(r.stdout, /<key>RunAtLoad<\/key><true\/>/);
  assert.deepEqual(fs.readdirSync(path.join(home, "Library/LaunchAgents")), ["com.roundhouse.bridge.home.plist"], "--print writes nothing");
});

test("--answer-apps turns on the helper that only reads, and nothing else changes", () => {
  const home = fakeHome(false), args = (...x) => [...run(home, "--print", ...x).stdout.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]);
  const off = args(), on = args("--answer-apps"), at = on.indexOf("--claude");
  assert.equal(on[at + 1], "read");
  assert.deepEqual([...on.slice(0, at), "--no-claude", ...on.slice(at + 2)], off);
});

test("the home labels (current and old) are refused by --install and --uninstall (exit 2), on any Mac", () => {
  const home = fakeHome(false);
  for (const label of ["com.roundhouse.bridge.home", "com.nightroll.bridge"]) for (const verb of ["--install", "--uninstall"]) assert.equal(run(home, verb, "--label", label).status, 2, label + " " + verb);
});

test("--token goes into the plist's environment as BRIDGE_TOKEN, never onto the command line (ps would show it)", () => {
  const home = fakeHome(true);
  const r = run(home, "--print", "--token", "s3cret-tok");
  assert.equal(r.status, 0, r.stderr);
  const args = r.stdout.slice(r.stdout.indexOf("<key>ProgramArguments</key>"), r.stdout.indexOf("</array>"));
  assert.ok(!args.includes("s3cret-tok") && !args.includes("--token"), "not in ProgramArguments");
  assert.match(r.stdout, /<key>BRIDGE_TOKEN<\/key><string>s3cret-tok<\/string>/);
  assert.doesNotMatch(run(home, "--print").stdout, /BRIDGE_TOKEN/, "no token, no key");
});

test("node: Homebrew's stable link is preferred over a node earlier on PATH (a version manager's)", () => {
  const home = fakeHome(true), mk = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "nr-node-")); fs.writeFileSync(path.join(d, "node"), "#!/bin/sh\n", {mode: 0o755}); return d; };
  const brew = mk(), nvm = mk();
  const r = spawnSync(process.execPath, [AGENT, "--print"], {encoding: "utf8", env: {...process.env, HOME: home, PATH: nvm + ":/usr/bin:/bin", NR_AGENT_NODE_DIRS: "/nonexistent:" + brew}});
  assert.equal(r.status, 0, r.stderr);
  const first = /<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(r.stdout)[1];
  assert.equal(first, path.join(brew, "node"));
  const r2 = spawnSync(process.execPath, [AGENT, "--print"], {encoding: "utf8", env: {...process.env, HOME: home, PATH: nvm + ":/usr/bin:/bin", NR_AGENT_NODE_DIRS: "/nonexistent"}});
  assert.equal(/<key>ProgramArguments<\/key>\s*<array>\s*<string>([^<]*)<\/string>/.exec(r2.stdout)[1], path.join(nvm, "node"), "no Homebrew node: PATH's");
});

test("--state-dir and --usage-file (a second bridge for a second Claude profile): own state and jobs folders, own usage file; without them the plist is as before", () => {
  const home = fakeHome(false);
  const r = run(home, "--print", "--port", "8788", "--label", "com.roundhouse.bridge.home", "--state-dir", "~/.roundhouse-bridge-home", "--usage-file", "~/.claude-home/improve/history.jsonl");
  assert.equal(r.status, 0, r.stderr);
  const args = [...r.stdout.matchAll(/<string>([^<]*)<\/string>/g)].map(m => m[1]);
  const at = a => args[args.indexOf(a) + 1];
  assert.equal(at("--state-dir"), path.join(home, ".roundhouse-bridge-home"));
  assert.equal(at("--jobs-dir"), path.join(home, ".roundhouse-bridge-home/jobs"));
  assert.equal(at("--port"), "8788");
  assert.match(r.stdout, new RegExp(`<key>BRIDGE_USAGE_FILE</key><string>${path.join(home, ".claude-home/improve/history.jsonl")}</string>`));
  const plain = run(home, "--print").stdout;
  assert.doesNotMatch(plain, /--state-dir|--jobs-dir|BRIDGE_USAGE_FILE/, "no options, no change");
});
