// app/tools/check-release.sh --intents: Apple rejects an upload (error 90626) when App Intent text contains "mac".
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const script = join(root, "app", "tools", "check-release.sh");
const fixtures = join(root, "tests", "fixtures", "intents-mac");
const run = (dir) => spawnSync("bash", [script, "--intents", dir], { encoding: "utf8" });

test("intent check fails on every intent text that contains mac, any case", () => {
  const r = run(join(fixtures, "bad"));
  assert.equal(r.status, 1, r.stdout + r.stderr);
  const failed = r.stdout.split("\n").filter((l) => l.startsWith("FAIL:"));
  for (const s of ["Send to the MAC", "Sends a message to Claude on your Mac.", "Machine name", "Which macro?",
                   "iMac chat", "Tell my Mac in \\(.applicationName)", "Mac send"])
    assert.ok(failed.some((l) => l.endsWith(`"${s}"`)), `not caught: ${s}\n${r.stdout}`);
  assert.equal(failed.length, 7, r.stdout);
  assert.match(r.stdout, /error 90626/);
});

test("intent check passes clean intent text and ignores run-time dialog words", () => {
  const r = run(join(fixtures, "good"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /intent wording OK/);
});

test("the app's own intents pass", () => {
  const r = run(join(root, "app", "App"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
