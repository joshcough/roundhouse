// tests/agent-console.test.mjs — bin/agent-console against a temp config and a fake bridge: profile selection
// (named, by folder prefix, longest prefix, default), the --dry-run plan (start / open / run lines), --help, errors.
// Nothing real is started, opened or contacted: the "up" bridge is an in-test server answering /health with 401.
import test from "node:test";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {createServer} from "node:http";
import {tmpdir} from "node:os";
import path from "node:path";

const BIN = new URL("../bin/agent-console", import.meta.url).pathname;

const listen = srv => new Promise(r => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
async function freePort() { const s = createServer(); const p = await listen(s); await new Promise(r => s.close(r)); return p; }
function run(args, {cwd, config, extraEnv = {}}) {
  return new Promise(resolve => execFile(process.execPath, [BIN, ...args], {cwd, encoding: "utf8", env: {...process.env, ROUNDHOUSE_TMUX_BIN: "none", AGENT_CONSOLE_CONFIG: config, ...extraEnv}},
    (err, stdout, stderr) => resolve({code: err ? err.code : 0, stdout, stderr})));
}

async function setup(t) {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "agent-console-")));
  for (const d of ["a", "a/inner", "a/inner/deep", "b", "other", "extra/x"]) mkdirSync(path.join(root, d), {recursive: true});
  const srv = createServer((req, res) => { res.statusCode = req.url === "/health" ? 401 : 404; res.end(); });
  const up = await listen(srv), down = await freePort();
  t.after(() => { srv.close(); rmSync(root, {recursive: true, force: true, maxRetries: 10}); });
  const config = path.join(root, "profiles");
  writeFileSync(config, `# test profiles
default = alpha

[alpha]
port = ${up}
label = com.example.alpha
config_dir = ${root}/cfg-alpha
folder = ${root}/a

[inner]
port = ${up}
start = echo start-inner
folder = ${root}/a/inner

[beta]
port = ${down}
start = node bridge.mjs --port ${down}
folder = ${root}/b
prefixes = ${root}/extra
`);
  return {root, config, up, down};
}

test("--help prints usage and exits 0", async t => {
  const {root, config} = await setup(t);
  const r = await run(["--help"], {cwd: root, config});
  assert.equal(r.code, 0);
  assert.match(r.stdout, /^usage: agent-console \[profile\] \[folder\]/);
});

test("profile by folder prefix, longest prefix wins, else the default", async t => {
  const {root, config} = await setup(t);
  const pick = async cwd => (await run(["--dry-run", "--no-browser"], {cwd, config})).stdout.split("\n")[0];
  assert.equal(await pick(path.join(root, "a")), "profile: alpha");
  assert.equal(await pick(path.join(root, "a/inner/deep")), "profile: inner");
  assert.equal(await pick(path.join(root, "extra/x")), "profile: beta");
  assert.equal(await pick(path.join(root, "other")), "profile: alpha");
});

test("dry-run, bridge up: no start line, opens the board, runs claude in the cwd with CLAUDE_CONFIG_DIR and the args after --", async t => {
  const {root, config, up} = await setup(t);
  const r = await run(["alpha", "--dry-run", "--", "--model", "opus", "two words"], {cwd: path.join(root, "a/inner/deep"), config});
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, [
    "profile: alpha",
    `bridge: up (127.0.0.1:${up})`,
    `would open: http://127.0.0.1:${up}/board/`,
    `would run: cd ${root}/a/inner/deep && CLAUDE_CONFIG_DIR=${root}/cfg-alpha claude --model opus 'two words'`,
    ""].join("\n"));
});

test("dry-run, bridge down: the start command; a named profile outside its folders runs in its folder; --no-browser", async t => {
  const {root, config, down} = await setup(t);
  const r = await run(["beta", "--dry-run", "--no-browser"], {cwd: path.join(root, "other"), config});
  assert.equal(r.code, 0, r.stderr);
  assert.equal(r.stdout, [
    "profile: beta",
    `bridge: down (127.0.0.1:${down})`,
    `would start: node bridge.mjs --port ${down}`,
    `would run: cd ${root}/b && claude`,
    ""].join("\n"));
});

test("dry-run, down with a launchd label: kickstart line; explicit folder argument wins", async t => {
  const {root, config, down} = await setup(t);
  const cfg = path.join(root, "profiles2");
  writeFileSync(cfg, `[solo]\nport = ${down}\nlabel = com.example.solo\nfolder = ${root}/b\n`);
  const r = await run(["solo", path.join(root, "other"), "--dry-run", "--no-browser"], {cwd: root, config: cfg});
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`would start: launchctl kickstart -k gui/${process.getuid()}/com\\.example\\.solo\n`));
  assert.match(r.stdout, new RegExp(`would run: cd ${root}/other && claude\n`));
});

test("unknown profile, missing config and unknown option fail with a message", async t => {
  const {root, config} = await setup(t);
  let r = await run(["nope", "x", "--dry-run"], {cwd: root, config});
  assert.equal(r.code, 1); assert.match(r.stderr, /no profile "nope".*have: alpha, inner, beta/);
  r = await run(["--dry-run"], {cwd: root, config: path.join(root, "missing")});
  assert.equal(r.code, 1); assert.match(r.stderr, /no config at/);
  r = await run(["--bogus"], {cwd: root, config});
  assert.equal(r.code, 1); assert.match(r.stderr, /unknown option --bogus/);
});

// to-do #516 (docs/compact.md): with tmux installed claude runs inside `tmux new-session -A` (the board's Compact needs
// it); `tmux = off` or no tmux runs it directly as before. ROUNDHOUSE_TMUX_BIN stands in for an installed tmux.
test("tmux installed: claude runs inside tmux new-session -A -s roundhouse-<profile>; tmux = off or = <name> in the profile", async t => {
  const {root, config, up} = await setup(t);
  const tm = {ROUNDHOUSE_TMUX_BIN: "/fake/bin/tmux", PATH: "/usr/bin:/bin"};
  let r = await run(["alpha", "--dry-run", "--no-browser", "--", "--model", "opus"], {cwd: path.join(root, "a"), config, extraEnv: tm});
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, new RegExp(`would run \\(inside tmux session roundhouse-alpha\\): /fake/bin/tmux new-session -A -s roundhouse-alpha -c ${root}/a 'exec env PATH=/usr/bin:/bin CLAUDE_CONFIG_DIR=${root}/cfg-alpha claude --model opus'\n`));
  r = await run(["alpha", "--dry-run", "--no-browser"], {cwd: path.join(root, "a"), config, extraEnv: {...tm, TMUX: "/tmp/tmux-1/default,1,0"}});
  assert.match(r.stdout, /would run: cd .* claude\n/, "already inside tmux: directly");
  const cfg = path.join(root, "profiles3");
  writeFileSync(cfg, `[off]\nport = ${up}\nfolder = ${root}/b\ntmux = off\n[named]\nport = ${up}\nfolder = ${root}/b\ntmux = main.one\n`);
  r = await run(["off", "--dry-run", "--no-browser"], {cwd: root, config: cfg, extraEnv: tm});
  assert.match(r.stdout, new RegExp(`would run: cd ${root}/b && claude\n`));
  r = await run(["named", "--dry-run", "--no-browser"], {cwd: root, config: cfg, extraEnv: tm});
  assert.match(r.stdout, /new-session -A -s main-one /, "a tmux session name has no dots");
});
