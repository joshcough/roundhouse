// helpers/temp.mjs (to-do #506): a test's processes are stopped, and waited for, before its temp folders are removed,
// whichever order the test registered them in; and no test file removes a folder in an after hook of its own.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync, mkdtempSync, readdirSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {tempDir, removeAfter, stopFirst} from "./helpers/temp.mjs";

// a stand-in for a bridge's pollers: writes a new file into the folder every 2 ms until it is killed
const WRITER = `const fs = require("fs"), p = require("path"); let n = 0;
setInterval(() => { try { fs.mkdirSync(p.join(process.argv[1], "jobs", "state"), {recursive: true}); fs.writeFileSync(p.join(process.argv[1], "jobs", "state", "f" + n++), "x"); } catch {} }, 2);
process.stdout.write("up\\n");`;
const writer = async dir => {
  const c = spawn(process.execPath, ["-e", WRITER, dir], {stdio: ["ignore", "pipe", "inherit"], detached: true});
  await new Promise(r => c.stdout.once("data", r));
  return c;
};

for (const order of ["folder first", "process first"]) {
  test(`the process is stopped before its folder goes (${order})`, async t => {
    let dir, child;
    await t.test("inner", async st => {
      if (order === "folder first") { dir = tempDir(st, "rh-temp-test-"); child = stopFirst(st, await writer(dir)); }
      else { dir = mkdtempSync(path.join(tmpdir(), "rh-temp-test-")); child = stopFirst(st, await writer(dir)); removeAfter(st, dir); }
      // unref'd, as startBridgeProc leaves its bridges: the wait for its exit must still hold the test open
      child.unref(); child.stdout.unref?.();
      await new Promise(r => setTimeout(r, 50));
      assert.ok(existsSync(path.join(dir, "jobs", "state")));
    });
    assert.ok(child.exitCode !== null || child.signalCode !== null, "the writer has exited");
    assert.equal(existsSync(dir), false, "the folder is gone");
  });
}

test("stop functions run newest first, all before any removal; removeAfter takes a path made elsewhere", async t => {
  const seen = [];
  let dir, other;
  await t.test("inner", st => {
    dir = tempDir(st, "rh-temp-test-");
    stopFirst(st, () => seen.push(["a", existsSync(dir)]));
    other = removeAfter(st, tempDir(t, "rh-temp-test-other-")); // owned by t too, removed here first
    stopFirst(st, async () => { await new Promise(r => setTimeout(r, 20)); seen.push(["b", existsSync(dir)]); });
  });
  assert.deepEqual(seen, [["b", true], ["a", true]]);
  assert.equal(existsSync(dir), false);
  assert.equal(existsSync(other), false);
});

// The guard (code over convention): a test file or helper that removes a folder must do it through helpers/temp.mjs, so
// the next test can't put the removal back in an after hook ahead of the bridge's stop.
test("no test file removes a folder in an after hook of its own", () => {
  const dir = new URL(".", import.meta.url).pathname;
  const files = [...readdirSync(dir).filter(f => f.endsWith(".test.mjs")), ...readdirSync(path.join(dir, "helpers")).filter(f => f.endsWith(".mjs") && f !== "temp.mjs").map(f => "helpers/" + f)];
  const hits = [];
  for (const f of files) {
    const s = readFileSync(path.join(dir, f), "utf8");
    // each after hook's body, up to its matching close paren
    for (const m of s.matchAll(/\bafter\(/g)) {
      let depth = 0, i = m.index + m[0].length - 1;
      for (; i < s.length; i++) { if (s[i] === "(") depth++; else if (s[i] === ")" && --depth === 0) break; }
      const body = s.slice(m.index, i + 1);
      if (/\brm(Sync)?\(|rimraf/.test(body)) hits.push(`${f}:${s.slice(0, m.index).split("\n").length}`);
    }
  }
  assert.deepEqual(hits, [], "use tempDir / removeAfter / stopFirst from helpers/temp.mjs");
});
