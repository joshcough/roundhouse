// tests/ax-lost.test.mjs: app/tools/ax-lost.sh names the UI tests to run once more only when the simulator's accessibility
// server was the run's one and only error (to-do #3272).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {tempDir} from "./helpers/temp.mjs";

const SH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../app/tools/ax-lost.sh");
const T = n => `-[RoundhouseChatUITests.BoardShellUITests ${n}]`;
const lost = n => `<unknown>:0: error: ${T(n)} : Failed to get matching snapshots: Error getting main window kAXErrorServerNotFound\nTest Case '${T(n)}' failed (83.552 seconds).\n`;
const passed = `Test Case '${T("testOk")}' passed (1.000 seconds).\n`;

test("only the lost tests, and nothing when anything else went wrong", t => {
  const f = path.join(tempDir(t, "ax-lost-"), "test.log");
  const run = (text, status = 65) => { fs.writeFileSync(f, text); const r = spawnSync("bash", [SH, f, String(status)], {encoding: "utf8"}); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  assert.equal(run(passed + lost("testA") + lost("testB")), "BoardShellUITests/testA\nBoardShellUITests/testB\n");
  assert.equal(run(passed), "");
  assert.equal(run(lost("testA") + `/x/S.swift:9: error: ${T("testB")} : XCTAssertTrue failed\nTest Case '${T("testB")}' failed (1.000 seconds).\n`), "", "a real failure beside it");
  assert.equal(run(lost("testA") + `Test Case '${T("testB")}' failed (1.000 seconds).\n`), "", "a failure with no error line");
  assert.equal(run(lost("testA"), 70), "", "xcodebuild itself failed");
});
