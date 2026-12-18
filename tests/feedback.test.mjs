// tests/feedback.test.mjs — `--feedback` / `--feedback-flush` (to-do #96) against a fake gh on PATH. Never touches GitHub.
import test from "node:test";
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {scrub} from "../bridge/feedback.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const RUN = path.join(here, "helpers", "run-bridge.mjs"), FAKE = path.join(here, "helpers", "fake-gh-feedback.sh");

function box({noGh = false} = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "fb-"))), bin = path.join(home, "bin");
  fs.mkdirSync(bin);
  if (!noGh) fs.copyFileSync(FAKE, path.join(bin, "gh")), fs.chmodSync(path.join(bin, "gh"), 0o755);
  const log = path.join(home, "gh.log"), state = path.join(home, "state");
  const cli = (args, env = {}) => spawnSync(process.execPath, [RUN, ...args, "--state-dir", state], {encoding: "utf8",
    env: {PATH: bin + ":/usr/bin:/bin:" + path.dirname(process.execPath), HOME: home, FAKE_GH_LOG: log, ...env}});
  const calls = () => fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return {home, state, cli, calls, outbox: path.join(state, "feedback-outbox.jsonl")};
}

test("scrub: tokens go, paths under HOME become ~", () => {
  const s = scrub("key ghp_abcdefghijklmnopqrstuv1234 and Bearer abcdef0123456789abcdef and TOKEN=hunter2hunter2 at /Users/me/dev/x", "/Users/me");
  assert.ok(!s.includes("ghp_") && !s.includes("abcdef0123456789") && !s.includes("hunter2"), s);
  assert.ok(s.includes("~/dev/x") && !s.includes("/Users/me"), s);
});

test("files an issue with the label, scrubbed, and prints the URL", () => {
  const b = box();
  const r = b.cli(["--feedback", "board froze at " + b.home + "/dev/x with ghp_abcdefghijklmnopqrstuv1234", "--title", "Board froze", "--area", "board"]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "https://github.com/joshcough/roundhouse/issues/777");
  const c = b.calls();
  assert.ok(c.some(l => l.startsWith("label create feedback")), "label ensured");
  const make = c.find(l => l.startsWith("issue create"));
  assert.match(make, /--title Board froze/); assert.match(make, /--label feedback/); assert.match(make, /Area: board/);
  assert.ok(make.includes("~/dev/x") && !make.includes(b.home) && !make.includes("ghp_"), make);
});

test("an open feedback issue with the same title gets a comment, not a new issue", () => {
  const b = box();
  const r = b.cli(["--feedback", "again", "--title", "Board froze"], {FAKE_GH_ISSUES: JSON.stringify([{number: 12, title: "Board froze", url: "https://github.com/x/y/issues/12"}])});
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "https://github.com/x/y/issues/12");
  assert.ok(b.calls().some(l => l.startsWith("issue comment 12")));
  assert.ok(!b.calls().some(l => l.startsWith("issue create")));
});

test("rate limit: the 11th in an hour is refused", () => {
  const b = box();
  for (let i = 0; i < 10; i++) assert.equal(b.cli(["--feedback", "n" + i]).status, 0);
  const r = b.cli(["--feedback", "one too many"]);
  assert.equal(r.status, 1); assert.match(r.stderr, /rate limit/);
});

test("no gh, or gh failing: saved to the outbox, and --feedback-flush retries it", () => {
  const none = box({noGh: true});
  const r = none.cli(["--feedback", "no gh here", "--title", "T1"]);
  assert.equal(r.status, 0); assert.match(r.stderr, /outbox/);
  assert.equal(JSON.parse(fs.readFileSync(none.outbox, "utf8").trim()).title, "T1");
  const b = box();
  const f = b.cli(["--feedback", "net down", "--title", "T2"], {FAKE_GH_FAIL: "network down"});
  assert.match(f.stderr, /network down/);
  assert.equal(fs.readFileSync(b.outbox, "utf8").trim().split("\n").length, 1);
  const bad = b.cli(["--feedback-flush"], {FAKE_GH_FAIL: "still down"});
  assert.equal(bad.status, 1); assert.ok(fs.existsSync(b.outbox));
  const ok = b.cli(["--feedback-flush"]);
  assert.equal(ok.status, 0, ok.stderr); assert.match(ok.stdout, /issues\/777/); assert.ok(!fs.existsSync(b.outbox));
});

test("usage errors: no text, bad area", () => {
  const b = box();
  assert.equal(b.cli(["--feedback"]).status, 2);
  assert.equal(b.cli(["--feedback", "x", "--area", "nope"]).status, 2);
  assert.deepEqual(b.calls(), []);
});

test("home profile: the rate file goes to the profile's state folder, never ~/.roundhouse-bridge (#1446)", () => {
  const b = box(), mine = path.join(b.home, ".night-roll-bridge-home");
  const env = {NR_HOOK_STATE: mine, BRIDGE_URL: "http://127.0.0.1:1", CLAUDE_CONFIG_DIR: path.join(b.home, ".claude-home")};
  const run = args => spawnSync(process.execPath, [RUN, ...args], {encoding: "utf8", env: {PATH: path.join(b.home, "bin") + ":/usr/bin:/bin:" + path.dirname(process.execPath), HOME: b.home, FAKE_GH_LOG: path.join(b.home, "gh.log"), ...env}});
  const r = run(["--feedback", "a note", "--area", "bridge"]);
  assert.equal(r.status, 0, r.stderr);
  assert.ok(fs.existsSync(path.join(mine, "feedback-rate.json")));
  assert.ok(!fs.existsSync(path.join(b.home, ".roundhouse-bridge")));
  assert.ok(!fs.existsSync(path.join(b.home, ".roundhouse-test")));
  // no state folder named anywhere: refused, and nothing is created
  const none = spawnSync(process.execPath, [RUN, "--feedback", "a note"], {encoding: "utf8", env: {PATH: path.join(b.home, "bin") + ":/usr/bin:/bin:" + path.dirname(process.execPath), HOME: b.home, CLAUDE_CONFIG_DIR: path.join(b.home, ".claude-home")}});
  assert.equal(none.status, 2);
  assert.ok(!fs.existsSync(path.join(b.home, ".roundhouse-bridge")));
});
