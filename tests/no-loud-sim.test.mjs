// claude/hooks/no-loud-sim.sh (to-do #845): a command that boots a simulator or tests on one outside tools/sim-silent.sh
// is refused; the guard itself, a repo's own runner, Mac tests and text that only mentions the commands are not.
import {test} from "node:test";
import assert from "node:assert/strict";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

const hook = join(dirname(fileURLToPath(import.meta.url)), "..", "claude", "hooks", "no-loud-sim.sh");
const run = command => spawnSync("bash", [hook], {encoding: "utf8", input: JSON.stringify({tool_input: {command}})});

test("no-loud-sim: refuses a bare boot or simulator test run and says how to run it", () => {
  for (const c of ["xcrun simctl boot ABC", "xcrun simctl bootstatus ABC -b", `xcodebuild -scheme X -destination "id=ABC" test`,
    `cd App && nice -n 10 xcodebuild test-without-building -destination 'platform=iOS Simulator,name=iPad'`]) {
    const r = run(c);
    assert.equal(r.status, 2, c);
    assert.match(r.stderr, /Refused \(silent simulators\).*sim-silent\.sh run --/);
  }
});

test("no-loud-sim: allows the guard, a runner, Mac tests, builds, read-only simctl and text about the commands", () => {
  for (const c of ["tools/sim-silent.sh run -- xcodebuild test -scheme X", "xcrun simctl boot ABC && tools/sim-silent.sh now ABC",
    "tools/test.sh one Target/Class", `xcodebuild test -scheme X -destination "platform=macOS"`, "xcodebuild build-for-testing -scheme X",
    "xcrun simctl list devices booted", "xcrun simctl bootstatus ABC", `git commit -m "xcodebuild test and simctl boot"`,
    "cat > note.txt <<'EOF'\nxcrun simctl boot ABC\nEOF", "swift test"]) {
    assert.equal(run(c).status, 0, c);
  }
});

test("no-loud-sim: input that is not the hook's JSON is allowed", () => {
  assert.equal(spawnSync("bash", [hook], {encoding: "utf8", input: "not json"}).status, 0);
});
