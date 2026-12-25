// tools/sim-silent.sh (to-do #845): every booted simulator is set to volume 0, one that cannot be is shut down, and a
// run whose simulator's volume came back fails. A stub `xcrun` stands in for simctl: no simulator boots, nothing plays.
// macOS only: the script reads the simulator's settings with plutil.
import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, chmodSync, mkdirSync, existsSync, readFileSync, readdirSync, statSync, utimesSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";

const script = join(dirname(fileURLToPath(import.meta.url)), "..", "tools", "sim-silent.sh");
const skip = process.platform !== "darwin" || !existsSync("/usr/bin/plutil");
const A = "AAAAAAAA-0000-0000-0000-000000000001", B = "BBBBBBBB-0000-0000-0000-000000000002";
const GONE = "CCCCCCCC-0000-0000-0000-000000000003";   // no such simulator: it cannot be booted
const LEFT = "Deleting-DDDDDDDD-0000-0000-0000-000000000004";   // where a delete moves a simulator's data
const plist = v => `<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>sim_volume</key><integer>${v}</integer></dict></plist>\n`;

const bootFile = t => `<plist version="1.0"><dict><key>EnvironmentVariables</key><dict>\n<key>SIMULATOR_BOOT_TIME</key>\n<string>${t}</string>\n</dict></dict></plist>\n`;

// A fake Mac: `booted` simulators at volume 60; `stuck` ones ignore the volume notification; `fresh` ones have no
// settings file yet and refuse the first `notReady` spawns, as a just-created simulator still starting up does;
// `booting` ones keep `simctl bootstatus` waiting until their name is taken out of the file `booting` (finishBoot).
// Every `simctl boot` sets the volume to 60 and gives the simulator a new boot time, as a real one does.
function mac({booted = [A], stuck = [], fresh = [], notReady = 0, booting = []} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "simsilent-"));
  const devices = join(dir, "Devices"), settings = u => join(devices, u, "data/var/run/simulatoraudio/audiosettings.plist");
  for (const u of booted) if (!fresh.includes(u)) { mkdirSync(dirname(settings(u)), {recursive: true}); writeFileSync(settings(u), plist(60)); }
  for (const u of booted) { mkdirSync(join(devices, u, "data/var/run"), {recursive: true}); writeFileSync(join(devices, u, "data/var/run/launchd_bootstrap.plist"), bootFile(1700000000)); }
  mkdirSync(join(dir, "temp"));
  writeFileSync(join(dir, "bootn"), "1700000000");
  writeFileSync(join(dir, "booted"), booted.map(u => `    iPad (${u}) (Booted) \n`).join(""));
  writeFileSync(join(dir, "stuck"), stuck.join("\n") + "\n");
  writeFileSync(join(dir, "calls"), "");
  writeFileSync(join(dir, "notready"), String(notReady));
  writeFileSync(join(dir, "booting"), booting.join("\n") + "\n");
  writeFileSync(join(dir, "xcrun"), `#!/bin/bash
echo "$*" >> '${dir}/calls'
[ "$1" = simctl ] || exit 1
case "$2" in
  list) if [ -e '${dir}/listfails' ]; then echo "simctl: no answer" >&2; exit 1; fi; echo "== Devices =="; cat '${dir}/booted' ;;
  spawn) n=$(cat '${dir}/notready'); if [ "$n" -gt 0 ]; then echo $((n - 1)) > '${dir}/notready'; echo "Unable to lookup in current state: Booting" >&2; exit 149; fi
    mkdir -p '${devices}'/"$3"/data/var/run/simulatoraudio
    if [ "$5" = -s ] && ! grep -q "$3" '${dir}/stuck'; then printf '%s' '${plist(0).replace(/\n/g, "")}' > '${devices}'/"$3"/data/var/run/simulatoraudio/audiosettings.plist; fi 2>/dev/null || true ;;
  bootstatus) while grep -q "$3" '${dir}/booting'; do sleep 0.1; done ;;
  boot) [ "$3" != '${GONE}' ] || { echo "Invalid device" >&2; exit 148; }; n=$(($(cat '${dir}/bootn') + 1)); echo "$n" > '${dir}/bootn'; r='${devices}'/"$3"/data/var/run; mkdir -p "$r/simulatoraudio"
    printf '%s' '${bootFile("BOOT_N")}' | sed "s/BOOT_N/$n/" > "$r/launchd_bootstrap.plist"
    printf '%s' '${plist(60).replace(/\n/g, "")}' 2>/dev/null > "$r/simulatoraudio/audiosettings.plist"
    echo "    iPad ($3) (Booted) " >> '${dir}/booted' ;;
  create) mkdir -p '${devices}/${B}/data'; echo '${B}' ;;
  launch) echo "launched at volume $(/usr/bin/plutil -extract sim_volume raw -o - '${devices}'/"$3"/data/var/run/simulatoraudio/audiosettings.plist)" ;;
  delete) [ -d '${devices}'/"$3" ] || { echo "Invalid device: $3" >&2; exit 148; }; [ ! -e '${dir}/deletefails' ] || { echo "no luck" >&2; exit 1; }
    mkdir -p '${dir}/temp/${LEFT}'; mv '${devices}'/"$3"/data '${dir}/temp/${LEFT}/'; rm -r '${devices}'/"$3" '${dir}/temp/${LEFT}' 2>/dev/null; exit 0 ;;
  shutdown) [ ! -e '${dir}/noshutdown' ] || exit 1; grep -v "$3" '${dir}/booted' > '${dir}/booted.new'; mv '${dir}/booted.new' '${dir}/booted' ;;
esac
`);
  chmodSync(join(dir, "xcrun"), 0o755);
  const run = (...args) => runEnv({}, ...args), runEnv = (env, ...args) => spawnSync("bash", [script, ...args], {encoding: "utf8",
    env: {PATH: `${dir}:/usr/bin:/bin`, HOME: dir, SIM_SILENT_DEVICES: devices, SIM_SILENT_TEMP: join(dir, "temp"), SIM_SILENT_WAIT: "2", SIM_SILENT_EVERY: "1", SIM_SILENT_BOOT: "1", ...env}});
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

// To-do #2846: every boot starts at volume 60, so a simulator shut down and booted again during one run is a new boot,
// not a volume that came back. The boot goes past the run's own `xcrun` (a full path, as xcodebuild boots one), so the
// watch alone must tell. `pause`: whether the watch gets a pass in between that sees it shut down.
const reboot = (m, {pause}) => {
  const wait = (cond, what) => `n=0; until ${cond}; do n=$((n + 1)); [ $n -lt 600 ] || { echo "gave up waiting for ${what}" >&2; exit 9; }; sleep 0.1; done`;
  const lists = `$(grep -c 'simctl list' '${join(m.dir, "calls")}')`;
  const passes = n => `l0=${lists}; ` + wait(`[ "${lists}" -ge $((l0 + ${n})) ]`, "the watch's passes");
  return [
    wait(`[ "$(/usr/bin/plutil -extract sim_volume raw -o - '${m.settings(A)}' 2>/dev/null)" = 0 ]`, "the first volume 0"), passes(2),
    `t0=$(date +%s)`, wait(`[ "$(date +%s)" -gt $((t0 + 2)) ]`, "the boot window"),
    `'${m.dir}/xcrun' simctl shutdown ${A}`, pause ? passes(2) : "", `'${m.dir}/xcrun' simctl boot ${A}`,
    wait(`[ "$(/usr/bin/plutil -extract sim_volume raw -o - '${m.settings(A)}' 2>/dev/null)" = 0 ]`, "volume 0 again"), passes(2),
  ].join("\n");
};
for (const pause of [true, false]) test(`sim-silent run: a simulator shut down and booted again is a new boot, not a come-back (${pause ? "seen shut down" : "between two passes"})`, {skip}, () => {
  const m = mac();
  const r = m.run("run", "--", "bash", "-c", reboot(m, {pause}));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`simulator ${A} was booted again: a new boot starts at volume 60; setting 0`));
  assert.doesNotMatch(r.stderr, /came back/);
  assert.match(r.stderr, /silent: 1 simulator\(s\)/);
  assert.equal(m.run("check").status, 0);
});

test("sim-silent run: simctl giving no answer is not a shutdown, so a volume that comes back after it still fails with 70", {skip}, () => {
  const m = mac(), fails = join(m.dir, "listfails");
  const r = m.run("run", "--", "bash", "-c", comeBack(m, {before: `touch '${fails}'; sleep 3; rm '${fails}'`, after: 2}));
  assert.equal(r.status, 70, r.stderr);
  assert.match(r.stderr, /volume came back \(60\)/);
});

test("sim-silent now and check: simctl giving no answer is an error, not 'no booted simulator'", {skip}, () => {
  const m = mac();
  writeFileSync(join(m.dir, "listfails"), "");
  assert.equal(m.run("now").status, 1);
  assert.equal(m.run("check").status, 1);
});

test("sim-silent run: the command's `simctl boot` returns at volume 0, so a launch right after it is silent, on every boot", {skip}, () => {
  const m = mac({booted: []});
  const r = m.runEnv({SIM_SILENT_EVERY: "60"}, "run", "--", "bash", "-c",
    `for i in 1 2 3; do xcrun simctl boot ${A} && xcrun simctl launch ${A} an.app; xcrun simctl shutdown ${A}; done`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "launched at volume 0\n".repeat(3));
});

test("sim-silent run: a launch in a simulator that is not at volume 0 yet waits for the 0; one that cannot be silenced gets no launch", {skip}, () => {
  const m = mac({booted: []}), loud = `'${m.dir}/xcrun' simctl boot ${A}; xcrun simctl launch ${A} an.app`;
  const r = m.runEnv({SIM_SILENT_EVERY: "60"}, "run", "--", "bash", "-c", loud);
  assert.equal(r.stdout, "launched at volume 0\n", r.stderr);
  const n = mac({booted: [], stuck: [A]});
  const q = n.runEnv({SIM_SILENT_EVERY: "60"}, "run", "--", "bash", "-c", loud.replaceAll(m.dir, n.dir));
  assert.doesNotMatch(q.stdout, /launched/);
  assert.notEqual(q.status, 0);
  assert.match(n.calls(), new RegExp(`simctl shutdown ${A}`));
});

test("sim-silent run: a simulator it creates or boots has volume 0 locked in its data before the boot", {skip}, () => {
  const m = mac({booted: [], stuck: [A, B]});   // stuck: a posted 0 does nothing, so only the lock can have done it
  mkdirSync(join(m.dir, "Devices", A, "data"), {recursive: true});
  const r = m.run("run", "--", "bash", "-c", `u=$(xcrun simctl create x y z); '${m.dir}/xcrun' simctl boot $u; xcrun simctl launch $u an.app; xcrun simctl boot ${A} && xcrun simctl launch ${A} an.app`);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "launched at volume 0\nlaunched at volume 0\n");
  for (const u of [A, B]) assert.equal(statSync(m.settings(u)).mode & 0o222, 0, "read-only");
  assert.match(r.stderr, new RegExp(`simulator ${A}: volume 0 locked`));
});

test("sim-silent now <udid>: locks the volume once it is 0, so the boot's own 60 that comes later changes nothing", {skip}, () => {
  const m = mac({booted: [A, B]});
  assert.equal(m.run("now", A).status, 0);
  assert.throws(() => writeFileSync(m.settings(A), plist(60)), /EACCES/);
  assert.match(m.run("check", A).stdout, /volume 0/);
  assert.equal(m.run("now").status, 0);
  assert.notEqual(statSync(m.settings(B)).mode & 0o200, 0, "one nobody named is set to 0, not locked");
});

test("sim-silent: a 0 left in the settings file by an earlier boot does not count as this boot's", {skip}, () => {
  const m = mac({stuck: [A]});
  writeFileSync(m.settings(A), plist(0));
  assert.equal(m.run("check").status, 0);
  utimesSync(m.settings(A), 1600000000, 1600000000);   // older than the boot time 1700000000
  const c = m.run("check");
  assert.equal(c.status, 1);
  assert.match(c.stdout, /volume unknown/);
  assert.equal(m.runEnv({SIM_SILENT_READY: "2"}, "now", A).status, 1);
});

// The simulators here have no data folder before their boot, so there is nothing to lock and the 0 must be posted.
test("sim-silent boot: boots, sets volume 0 and only then returns; exit 1 and shut down when that fails", {skip}, () => {
  const m = mac({booted: []});
  const r = m.run("boot", A);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`simulator ${A} is silent`));
  assert.equal(m.run("check").status, 0);
  const n = mac({booted: [], stuck: [A]});
  assert.equal(n.run("boot", A).status, 1);
  assert.match(n.calls(), new RegExp(`simctl shutdown ${A}`));
});

test("sim-silent: a simulator that does not boot gives simctl's own error at once, no wait for its volume", {skip}, () => {
  const m = mac({booted: []}), t0 = Date.now();
  assert.equal(m.run("run", "--", "bash", "-c", `xcrun simctl boot ${GONE}`).status, 148);
  assert.equal(m.run("boot", GONE).status, 1);
  assert.ok(Date.now() - t0 < 60000, "not the 120 s of SIM_SILENT_READY");
  assert.doesNotMatch(m.calls(), /shutdown|spawn/);
});

const folders = (m, f = "Devices") => readdirSync(join(m.dir, f)).sort();
test("sim-silent delete: a locked simulator leaves nothing on disk, where a bare simctl delete leaves its Deleting- folder; others stay", {skip}, () => {
  const bare = mac(); assert.equal(bare.run("now", A).status, 0);
  spawnSync(join(bare.dir, "xcrun"), ["simctl", "delete", A]);
  assert.deepEqual([folders(bare), folders(bare, "temp")], [[], [LEFT]], "the fault this command is for");
  const m = mac({booted: [A, B]}); assert.equal(m.run("now", A, B).status, 0);
  const r = m.run("delete", A.toLowerCase());
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`simulator ${A} is deleted, nothing of it is left`));
  assert.deepEqual([folders(m), folders(m, "temp")], [[B], []]);
  assert.equal(statSync(m.settings(B)).mode & 0o222, 0, "the other one keeps its lock");
  assert.doesNotMatch(m.calls(), new RegExp(`simctl (shutdown|delete) ${B}`));
});

test("sim-silent delete: a folder that stays is said loudly with exit 1; an old Deleting- folder of another is not this one's", {skip}, () => {
  const m = mac(), stuck = join(m.dir, "Devices", A, "data/other");
  mkdirSync(stuck); writeFileSync(join(stuck, "f"), ""); chmodSync(stuck, 0o555);
  let r = m.runEnv({SIM_SILENT_GONE: "1"}, "delete", A);
  chmodSync(join(m.dir, "temp", LEFT, "data/other"), 0o755);
  assert.equal(r.status, 1);
  assert.match(r.stderr, new RegExp(`simulator ${A} is NOT GONE`)); assert.match(r.stderr, new RegExp(`STILL ON DISK: .*${LEFT}`));
  const n = mac(); mkdirSync(join(n.dir, "temp", "Deleting-old", "data"), {recursive: true});
  r = n.run("delete", A);
  assert.equal(r.status, 0, r.stderr); assert.deepEqual([folders(n), folders(n, "temp")], [[], ["Deleting-old"]], "never touched");
});

test("sim-silent delete: takes full udids only, and nothing is deleted when one argument is not", {skip}, () => {
  for (const args of [[], ["all"], ["unavailable"], ["booted"], ["iPad"], [A, "all"], [A + "0"], ["../" + A]]) {
    const m = mac(), r = m.run("delete", ...args);
    assert.equal(r.status, 2, args.join(" ")); assert.equal(m.calls(), ""); assert.deepEqual(folders(m), [A]);
  }
});

test("sim-silent delete: the lock never comes off a simulator that stays: not shut down, no answer, or a refused delete", {skip}, () => {
  for (const [f, rx] of [["noshutdown", /does not shut down/], ["listfails", /does not list/], ["deletefails", /NOT GONE \(no luck\)/]]) {
    const m = mac(); assert.equal(m.run("now", A).status, 0); writeFileSync(join(m.dir, f), "");
    const r = m.run("delete", A);
    assert.equal(r.status, 1); assert.match(r.stderr, rx);
    assert.equal(statSync(m.settings(A)).mode & 0o222, 0, f); assert.equal(statSync(dirname(m.settings(A))).mode & 0o222, 0, f);
  }
});

test("sim-silent run: the command's own `simctl delete <udid>` unlocks and checks too; a name or `all` goes to simctl as it is", {skip}, () => {
  const m = mac({booted: []});
  const r = m.run("run", "--", "bash", "-c", `u=$(xcrun simctl create x y z); xcrun simctl boot $u; xcrun simctl delete $u && '${script}' delete ${A}; xcrun simctl delete all; true`);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, new RegExp(`simulator ${B} is deleted`)); assert.deepEqual([folders(m), folders(m, "temp")], [[], []]);
  assert.match(r.stderr, new RegExp(`simulator ${A} is NOT GONE \\(Invalid device`));
  assert.equal(m.calls().match(/simctl delete/g).length, 3, "one real delete each"); assert.match(m.calls(), /simctl delete all/);
});
