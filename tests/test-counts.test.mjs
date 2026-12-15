// app/tools/test-counts.sh: unittest.sh and uitest.sh count only real XCTest result lines (to-do #890).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "tools", "test-counts.sh");
const counts = (log) => {
  const f = join(mkdtempSync(join(tmpdir(), "counts-")), "test.log");
  writeFileSync(f, log);
  const r = spawnSync("bash", [script, f], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const [passed, failed] = r.stdout.trim().split(" ").map(Number);
  return { passed, failed };
};
const pass = (t) => `Test Case '-[RoundhouseChatTests.BoardShellTests ${t}]' started.\nTest Case '-[RoundhouseChatTests.BoardShellTests ${t}]' passed (0.012 seconds).\n`;

// Captured from PR #155's ios-app job (attempt 1): the app's log line cut a result line in two, and the old
// grep "Test Case .*failed" counted it as a failure though xcodebuild said 0 failures and exited 0.
const interleaved = pass("testCSPHoldsOnTheScheme")
  + "Test Case '-[RoundhouseChatTests.BoardShellTests testEveryOtherDeviceShowsTheBundledBoard]' started.\n"
  + "Test Case '-[Ro2026-12-15 23:15:36.998228+0000 RoundhouseChat[9460:32417] [Default] Task <63D82528-874E-4B5D-88C2-4CD55018428E>.<1> HTTP load failed, 0/0 bytes (error code: -1004 [1:61])\n"
  + "), NSLocalizedDescription=Could not connect to the server.Test Case '-[RoundhouseChatTests.BoardShellTests testEveryOtherDeviceShowsTheBundledBoard]' passed (0.012 seconds).\n"
  + "2026-12-15 23:15:31.076675+0000 RoundhouseChat[9460:32971] [ProcessSuspension] ProcessAssertion::acquireSync Failed to acquire RBS assertion\n"
  + pass("testTheMessageGate")
  + "Test Suite 'All tests' passed at 2026-12-15 23:15:43.543.\n"
  + "\t Executed 3 tests, with 0 failures (0 unexpected) in 3.925 (4.781) seconds\n";

test("a log line cut into a result line is not a failure", () => {
  assert.ok(/Test Case .*failed/.test(interleaved), "the old pattern matched this log");
  assert.deepEqual(counts(interleaved), { passed: 3, failed: 0 });
});

test("a real failure still counts", () => {
  const log = pass("testA")
    + "/Users/runner/work/App/Tests/BoardSettingsTests.swift:42: error: -[RoundhouseChatTests.BoardSettingsTests testTheDictationChoiceTheBoardDraws] : XCTAssertEqual failed\n"
    + "Test Case '-[RoundhouseChatTests.BoardSettingsTests testTheDictationChoiceTheBoardDraws]' failed (0.097 seconds).\n"
    + "\t Executed 2 tests, with 1 failure (0 unexpected) in 0.2 (0.3) seconds\n";
  assert.deepEqual(counts(log), { passed: 1, failed: 1 });
});

test("xcodebuild's own summary counts a failure the result lines lost", () => {
  const log = pass("testA") + "\t Executed 2 tests, with 1 test skipped and 2 failures (1 unexpected) in 0.2 (0.3) seconds\n";
  assert.deepEqual(counts(log), { passed: 1, failed: 2 });
});

test("the parallel-testing form counts too", () => {
  const log = "Test case 'BoardShellTests.testA()' passed on 'Clone 1 of iPhone 16' (0.003 seconds)\n"
    + "Test case 'BoardShellTests.testB()' failed on 'Clone 1 of iPhone 16' (0.004 seconds)\n";
  assert.deepEqual(counts(log), { passed: 1, failed: 1 });
});

test("no tests ran: 0 0", () => assert.deepEqual(counts("** TEST EXECUTE FAILED **\n"), { passed: 0, failed: 0 }));
