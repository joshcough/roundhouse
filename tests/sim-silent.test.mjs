// tools/sim-silent.sh (to-do #845): every booted simulator is set to volume 0, one that cannot be is shut down, and a
// run whose simulator's volume came back fails. A stub `xcrun` stands in for simctl: no simulator boots, nothing plays.
// macOS only: the script reads the simulator's settings with plutil.
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, chmodSync, mkdirSync, existsSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "tools", "sim-silent.sh");
const skip = process.platform !== "darwin" || !existsSync("/usr/bin/plutil");
const A = "AAAAAAAA-0000-0000-0000-000000000001", B = "BBBBBBBB-0000-0000-0000-000000000002";
const plist = v => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>sim_volume</key><integer>${v}</integer></dict></plist>\n`;

// A fake Mac: `booted` simulators at volume 60; `stuck` ones ignore the volume notification; `fresh` ones have no
// settings file yet and refuse the first `notReady` spawns, as a just-created simulator still starting up does;
// `booting` ones keep `simctl bootstatus` waiting until their name is taken out of the file `booting` (finishBoot).
function mac({booted = [A], stuck = [], fresh = [], notReady = 0, booting = []} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "simsilent-"));
  const devices = join(dir, "Devices"), settings = u => join(devices, u, "data/var/run/simulatoraudio/audiosettings.plist");
  for (const u of booted) if (!fresh.includes(u)) { mkdirSync(dirname(settings(u)), {recursive: true}); writeFileSync(settings(u), plist(60)); }
  writeFileSync(join(dir, "booted"), booted.map(u => `    iPad (${u}) (Booted) \n`).join(""));
  writeFileSync(join(dir, "stuck"), stuck.join("\n") + "\n");
  writeFileSync(join(dir, "calls"), "");
  writeFileSync(join(dir, "notready"), String(notReady));
  writeFileSync(join(dir, "booting"), booting.join("\n") + "\n");
  writeFileSync(join(dir, "xcrun"), `#!/bin/bash
echo "$*" >> '${dir}/calls'
[ "$1" = simctl ] || exit 1
case "$2" in
  list) echo "== Devices =="; cat '${dir}/booted' ;;
  spawn) n=$(cat '${dir}/notready'); if [ "$n" -gt 0 ]; then echo $((n - 1)) > '${dir}/notready'; echo "Unable to lookup in current state: Booting" >&2; exit 149; fi
    mkdir -p '${devices}'/"$3"/data/var/run/simulatoraudio
    if [ "$5" = -s ] && ! grep -q "$3" '${dir}/stuck'; then printf '%s' '${plist(0).replace(/\n/g, "")}' > '${devices}'/"$3"/data/var/run/simulatoraudio/audiosettings.plist; fi ;;
  bootstatus) while grep -q "$3" '${dir}/booting'; do sleep 0.1; done ;;
  shutdown) grep -v "$3" '${dir}/booted' > '${dir}/booted.new'; mv '${dir}/booted.new' '${dir}/booted' ;;
esac
`);
  chmodSync(join(dir, "xcrun"), 0o755);
  const run = (...args) => runEnv({}, ...args), runEnv = (env, ...args) => spawnSync("bash", [script, ...args], {encoding: "utf8",
    env: {PATH: `${dir}:/usr/bin:/bin`, HOME: dir, SIM_SILENT_DEVICES: devices, SIM_SILENT_WAIT: "2", SIM_SILENT_EVERY: "1", SIM_SILENT_BOOT: "1", ...env}});
  return {dir, settings, run, runEnv, calls: () => readFileSync(join(dir, "calls"), "utf8"),
    finishBoot: `printf '\\n' > '${join(dir, "booting")}'`};
}

test("sim-silent now: sets every booted simulator to volume 0 and says so", {skip}, () => {
  const m = mac({booted: [A, B]});
  assert.equal(m.run("check").status, 1, "volume 60 is not silent");
  const r = m.run("now");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`simulator ${A} is silent`));
  assert.match(r.stderr, new RegExp(`simulator ${B} is silent`));
  assert.match(m.calls(), new RegExp(`simctl spawn ${A} notifyutil -s com.apple.springboard.volumestate 0`));
  const c = m.run("check");
  assert.equal(c.status, 0);
  assert.match(c.stdout, new RegExp(`${A} volume 0`));
});

test("sim-silent now: a simulator that will not go to volume 0 is shut down and the exit is 1", {skip}, () => {
  const m = mac({stuck: [A]});
  const r = m.run("now", A);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /NOT silent.*shutting it down/);
  assert.match(m.calls(), new RegExp(`simctl shutdown ${A}`));
});

test("sim-silent now: a fresh simulator is waited for until it takes the post, then silenced", {skip}, () => {
  const m = mac({fresh: [A], notReady: 2});
  const r = m.runEnv({SIM_SILENT_READY: "20"}, "now", A);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`simulator ${A} took the post after \\d+s`));
  assert.match(r.stderr, new RegExp(`simulator ${A} is silent`));
  assert.doesNotMatch(m.calls(), /shutdown/);
});

test("sim-silent now: a simulator that never takes the post is shut down and the error is named", {skip}, () => {
  const m = mac({fresh: [A], notReady: 1000});
  const r = m.runEnv({SIM_SILENT_READY: "4"}, "now", A);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /never took the post in 4s \(set: Unable to lookup in current state: Booting\)/);
  assert.match(r.stderr, /NOT silent.*last post: set: Unable to lookup/);
  assert.match(m.calls(), new RegExp(`simctl shutdown ${A}`));
});

test("sim-silent run: silences while the command runs, passes its exit status on, and gives it SIM_SILENT=1", {skip}, () => {
  const m = mac();
  const r = m.run("run", "--", "bash", "-c", `sleep 2; echo "env=$SIM_SILENT"; exit 3`);
  assert.equal(r.status, 3, r.stderr);
  assert.match(r.stdout, /env=1/);
  assert.match(r.stderr, /silent: 1 simulator\(s\) at volume 0 in every one of \d+ checks/);
  assert.equal(m.run("check").status, 0);
});

// The command waits on what the watch does, never on a fixed sleep (to-do #933: a busy Mac ran the watch's first pass
// late, so a write at 4 s still fell in the boot window and the run passed). It writes 60 only once the watch has
// silenced A and begun a later pass (so seen/A is stamped) and SIM_SILENT_BOOT (1 s) has passed on the whole-second
// clock, then waits until the watch has set 0 again. Each wait gives up after 60 s, and the run then fails.
test("sim-silent run: a volume that comes back during the run is set to 0 again and fails the run with 70", {skip}, () => {
  const m = mac();
  const wait = (cond, what) => `n=0; until ${cond}; do n=$((n + 1)); [ $n -lt 600 ] || { echo "gave up waiting for ${what}" >&2; exit 9; }; sleep 0.1; done`;
  const r = m.run("run", "--", "bash", "-c", [
    wait(`awk '/notifyutil -s/ {s = 1} s && /simctl list/ {f = 1} END {exit !f}' '${join(m.dir, "calls")}'`, "the watch's next pass"),
    `t0=$(date +%s)`, wait(`[ "$(date +%s)" -gt $((t0 + 1)) ]`, "the boot window"),
    `printf '%s' '${plist(60).replace(/\n/g, "")}' > '${m.settings(A)}'`,
    wait(`[ "$(/usr/bin/plutil -extract sim_volume raw -o - '${m.settings(A)}' 2>/dev/null)" = 0 ]`, "volume 0 again"),
  ].join("\n"));
  assert.equal(r.status, 70, r.stderr);
  assert.match(r.stderr, /volume came back \(60\)/);
  assert.match(r.stderr, /NOT SILENT/);
  assert.equal(m.run("check").status, 0, "and it is silent again");
});

test("sim-silent run: a volume published during the simulator's boot is set to 0 again and does not fail the run", {skip}, () => {
  // SIM_SILENT_WAIT 8: a 60 that lands between the watch's post and its first poll (a loaded Mac) needs the 2 s re-post inside the wait; the default test wait of 2 s has none (to-do #1067)
  const m = mac();
  const r = m.runEnv({SIM_SILENT_BOOT: "30", SIM_SILENT_WAIT: "8"}, "run", "--", "bash", "-c", `sleep 2; printf '%s' '${plist(60).replace(/\n/g, "")}' > '${m.settings(A)}'; sleep 3`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(m.run("check").status, 0);
});

// To-do #1744: another run booted a simulator while this run's watch was up; the watch silenced it early in its boot,
// and SpringBoard published its default 60 more than SIM_SILENT_BOOT seconds later, still booting (a busy Mac). That is
// its boot, not a volume coming back: set 0 again, no failure. Once its boot has finished, a returning volume fails.
const comeBack = (m, {before = "", after = 1} = {}) => {
  const wait = (cond, what) => `n=0; until ${cond}; do n=$((n + 1)); [ $n -lt 600 ] || { echo "gave up waiting for ${what}" >&2; exit 9; }; sleep 0.1; done`;
  return [
    wait(`awk '/notifyutil -s/ {s = 1} s && /simctl list/ {f = 1} END {exit !f}' '${join(m.dir, "calls")}'`, "the watch's next pass"),
    before,
    `t0=$(date +%s)`, wait(`[ "$(date +%s)" -gt $((t0 + ${after})) ]`, "the boot window"),
    `printf '%s' '${plist(60).replace(/\n/g, "")}' > '${m.settings(A)}'`,
    wait(`[ "$(/usr/bin/plutil -extract sim_volume raw -o - '${m.settings(A)}' 2>/dev/null)" = 0 ]`, "volume 0 again"),
  ].join("\n");
};

test("sim-silent run: a volume published while the simulator is still booting is set to 0 again and does not fail the run", {skip}, () => {
  const m = mac({booting: [A]});
  const r = m.run("run", "--", "bash", "-c", comeBack(m, {after: 2}) + `\n${m.finishBoot}; sleep 1`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`simulator ${A} is still booting: its boot set volume 60; setting 0 again`));
  assert.doesNotMatch(r.stderr, /NOT SILENT|came back/);
  assert.match(m.calls(), new RegExp(`simctl bootstatus ${A}`));
  assert.equal(m.run("check").status, 0);
});

test("sim-silent run: once the simulator has finished booting, a volume that comes back fails the run with 70", {skip}, () => {
  const m = mac({booting: [A]});
  const r = m.run("run", "--", "bash", "-c", comeBack(m, {before: m.finishBoot, after: 2}));
  assert.equal(r.status, 70, r.stderr);
  assert.match(r.stderr, /volume came back \(60\)/);
  assert.equal(m.run("check").status, 0);
});

test("sim-silent run: a boot that never finishes counts as finished after SIM_SILENT_READY, so a come-back still fails", {skip}, () => {
  const m = mac({booting: [A]});
  const r = m.runEnv({SIM_SILENT_READY: "3"}, "run", "--", "bash", "-c", comeBack(m, {after: 5}));
  assert.equal(r.status, 70, r.stderr);
  assert.match(r.stderr, /volume came back \(60\)/);
});

test("sim-silent run: a simulator that cannot be silenced is shut down and the run fails with 70", {skip}, () => {
  const m = mac({stuck: [A]});
  const r = m.run("run", "--", "bash", "-c", "sleep 4; exit 0");
  assert.equal(r.status, 70, r.stderr);
  assert.match(m.calls(), new RegExp(`simctl shutdown ${A}`));
});

test("sim-silent: no command is a usage error", {skip}, () => {
  assert.equal(mac().run("run", "--").status, 2);
  assert.equal(mac().run().status, 2);
});
