// tests/bridge-target.test.mjs — one resolver for "which bridge, which profile" (convention audit A1,
// docs/plans/2026-12-12-convention-audit.md; tools/bridge-target.mjs). Three parts:
//   1. the resolver's own rules, one row per environment (pure: nothing is contacted);
//   2. the tool table: every tool of this repo that talks to a bridge or reads a profile, run for real as a child
//      process with the HOME profile's environment, the WORK profile's, a home profile missing its bridge variables, and
//      no environment at all, against two recording bridges on throwaway ports. Each run must reach its own profile's
//      bridge and no other, or refuse and reach none;
//   3. a lint: no literal default port and no "~/.claude" built by hand outside the resolver.
// Only throwaway folders (mkdtemp) and ports (listen(0)) are used: HOME is a temp folder in every child, so the
// default profile's real folders and the live bridges are never touched.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {resolveBridge, configDir, writeProfile, BridgeTargetError, LEGACY_PORT, LEGACY_STATE_NAME} from "../tools/bridge-target.mjs";

const REPO = new URL("..", import.meta.url).pathname;
const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), "nr-target-" + p + "-"));

// ---------------------------------------------------------------- 1. the rules
test("resolver rules: each environment resolves to its own profile's bridge, or is refused", () => {
  const home = tmp("rules"), legacy = path.join(home, LEGACY_STATE_NAME), homeCfg = path.join(home, ".claude-home");
  const ok = (name, opts, want) => { const t = resolveBridge({home, need: [], ...opts}); for (const [k, v] of Object.entries(want)) assert.equal(t[k], v, `${name}: ${k}`); };
  const refused = (name, opts, re = /no bridge configured|name different|not JSON|no bridge state/) => assert.throws(() => resolveBridge({home, need: ["url", "state"], ...opts}), e => e instanceof BridgeTargetError && re.test(e.message), name);

  // no environment, no legacy folder: nothing names a bridge, so there is none (never a default port)
  refused("no env, fresh HOME", {env: {}});
  // home profile, both variables set (its settings.json env)
  ok("home env", {env: {CLAUDE_CONFIG_DIR: homeCfg, BRIDGE_URL: "http://127.0.0.1:18788/", NR_HOOK_STATE: "~/st-home"}}, {url: "http://127.0.0.1:18788", port: 18788, stateDir: path.join(home, "st-home"), configDir: homeCfg});
  // home profile missing its variables: refused even though the default profile's folder exists (the audit's failure)
  fs.mkdirSync(legacy);
  refused("home profile, no bridge variables", {env: {CLAUDE_CONFIG_DIR: homeCfg}});
  refused("home profile, BRIDGE_PORT only: state unknown", {env: {CLAUDE_CONFIG_DIR: homeCfg, BRIDGE_PORT: "18788"}}, /no bridge state/);
  // the default profile with its folder: its own bridge, as it always was
  ok("work env (default profile)", {env: {}}, {url: "http://127.0.0.1:" + LEGACY_PORT, stateDir: legacy, configDir: path.join(home, ".claude")});
  ok("CLAUDE_CONFIG_DIR=~/.claude is the default profile", {env: {CLAUDE_CONFIG_DIR: path.join(home, ".claude")}}, {port: LEGACY_PORT});
  // the default profile pointed elsewhere by halves: no mixing of a named bridge with the default state, or the reverse
  refused("default profile, other bridge named, no state", {env: {BRIDGE_URL: "http://127.0.0.1:18790"}}, /no bridge state/);
  refused("default profile, other state named, no bridge", {env: {NR_HOOK_STATE: path.join(home, "other")}}, /no bridge configured/);
  // contradictions are refused, not picked between
  refused("BRIDGE_URL and BRIDGE_PORT disagree", {env: {CLAUDE_CONFIG_DIR: homeCfg, BRIDGE_URL: "http://127.0.0.1:18788", BRIDGE_PORT: "18787", NR_HOOK_STATE: "/x"}}, /name different/);
  // the profile file: enough on its own (a launch agent with only CLAUDE_CONFIG_DIR)
  fs.mkdirSync(homeCfg, {recursive: true});
  fs.writeFileSync(path.join(homeCfg, "bridge.json"), JSON.stringify({url: "http://127.0.0.1:18788", state: "~/st-home", token: "tk"}));
  ok("home profile file only", {env: {CLAUDE_CONFIG_DIR: homeCfg}}, {url: "http://127.0.0.1:18788", stateDir: path.join(home, "st-home"), token: "tk"});
  // order: an option beats the environment, the environment beats the file
  ok("env beats file", {env: {CLAUDE_CONFIG_DIR: homeCfg, BRIDGE_URL: "http://127.0.0.1:18799"}}, {port: 18799});
  ok("option beats env", {env: {CLAUDE_CONFIG_DIR: homeCfg, BRIDGE_URL: "http://127.0.0.1:18799"}, port: 18800}, {port: 18800});
  fs.writeFileSync(path.join(homeCfg, "bridge.json"), "{nope");
  refused("unreadable profile file", {env: {CLAUDE_CONFIG_DIR: homeCfg}}, /not JSON/);
  // the config dir itself
  assert.equal(configDir({env: {}, home}), path.join(home, ".claude"));
  assert.equal(configDir({env: {CLAUDE_CONFIG_DIR: "~/.claude-home"}, home}), homeCfg);
});

test("writeProfile writes this profile's bridge.json once, and never replaces one that names another bridge", () => {
  const home = tmp("write"), cfg = path.join(home, ".claude-home");
  const env = {CLAUDE_CONFIG_DIR: cfg, BRIDGE_URL: "http://127.0.0.1:18788", NR_HOOK_STATE: path.join(home, "st")};
  const f = writeProfile({env, home});
  assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")), {url: "http://127.0.0.1:18788", state: path.join(home, "st")});
  assert.equal(writeProfile({env, home}), f, "the same values again: fine");
  assert.throws(() => writeProfile({env: {...env, BRIDGE_URL: "http://127.0.0.1:18787"}, home}), /already names/);
  assert.throws(() => writeProfile({env: {CLAUDE_CONFIG_DIR: path.join(home, ".claude-x")}, home}), BridgeTargetError);
});

// ---------------------------------------------------------------- 2. the tool table
function recorder() {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.method + " " + req.url.split("?")[0]);
    req.resume(); req.on("end", () => { res.writeHead(200, {"content-type": "application/json"}); res.end(JSON.stringify({ok: true, todos: [], msgs: [], last: 0, agents: [], changes: [], lists: []})); });
  });
  return new Promise(r => server.listen(0, "127.0.0.1", () => r({server, seen, port: server.address().port, url: "http://127.0.0.1:" + server.address().port})));
}
// a child with exactly this environment (no inherited bridge or profile variables), killed after `ms` or once `until` holds
function runTool(cmd, args, env, {input = null, ms = 8000, until = null, cwd} = {}) {
  return new Promise(resolve => {
    const c = spawn(cmd, args, {env: {PATH: process.env.PATH, TMPDIR: os.tmpdir(), BRIDGE_CLI_RETRY_MS: "0", ...env}, cwd: cwd || env.HOME, stdio: ["pipe", "pipe", "pipe"], detached: true});
    let out = "", err = "", done = false;
    c.stdout.on("data", d => out += d); c.stderr.on("data", d => err += d);
    // kill the whole group: a watcher's curl would otherwise outlive it and hit a recorder of the next case (a flake)
    const stop = () => { if (!done) { try { process.kill(-c.pid, "SIGKILL"); } catch { c.kill("SIGKILL"); } } };
    const timer = setTimeout(stop, ms), poll = until ? setInterval(() => { if (until()) setTimeout(stop, 200); }, 50) : null;
    c.on("close", code => { done = true; clearTimeout(timer); if (poll) clearInterval(poll); resolve({code, out, err}); });
    if (input != null) c.stdin.end(input); else c.stdin.end();
  });
}

// the four environments; HOME is a fresh temp folder in each (with no default-profile folder, so the default profile's
// own bridge is never a fallback here: that rule is covered above without a network)
function envs(H, W) {
  const home = tmp("home"), work = tmp("work"), bare = tmp("bare"), half = tmp("half");
  const workCfg = path.join(work, ".claude");
  fs.mkdirSync(workCfg, {recursive: true});
  fs.writeFileSync(path.join(workCfg, "bridge.json"), JSON.stringify({url: W.url, state: path.join(work, "state-work")}));
  return [
    {name: "home env", want: "home", env: {HOME: home, CLAUDE_CONFIG_DIR: path.join(home, ".claude-home"), BRIDGE_URL: H.url, NR_HOOK_STATE: path.join(home, "state-home")}, state: path.join(home, "state-home"), cfg: path.join(home, ".claude-home")},
    {name: "work env", want: "work", env: {HOME: work}, state: path.join(work, "state-work"), cfg: workCfg},
    {name: "home profile, bridge variables missing", want: null, env: {HOME: half, CLAUDE_CONFIG_DIR: path.join(half, ".claude-home")}},
    {name: "no env", want: null, env: {HOME: bare}},
  ];
}

const sessionStart = cwd => JSON.stringify({session_id: "s-target", transcript_path: path.join(cwd, "t.jsonl"), cwd, hook_event_name: "SessionStart", source: "startup"});
const TOOLS = [
  {tool: "CLI (bridge/server.mjs main)", run: e => runTool(process.execPath, [path.join(REPO, "tests/helpers/run-bridge.mjs"), "--todo-list"], e.env)},
  {tool: "termboard", run: e => runTool(process.execPath, [path.join(REPO, "bridge/termboard.mjs"), "--once"], e.env)},
  {tool: "hook (bridge-hook.mjs)", run: e => { const root = fs.mkdtempSync(path.join(e.env.HOME, "root-")); return runTool(process.execPath, [path.join(REPO, "tools/bridge-hook.mjs")], {...e.env, NR_HOOK_ROOT: root, NR_HOOK_CLI: "/nonexistent"}, {input: sessionStart(root), cwd: root}); }, refuseExit: 0},
  {tool: "watcher (term-watch.sh)", zsh: true, run: (e, until) => runTool("zsh", [path.join(REPO, "tools/term-watch.sh")], e.env, {ms: 6000, until})},
  {tool: "doctor", run: e => runTool(process.execPath, [path.join(REPO, "tools/bridge-doctor.mjs")], {...e.env, NR_DOCTOR_TAILSCALE: ""})},
  {tool: "keeper (--dry-run)", run: e => runTool(process.execPath, [path.join(REPO, "tools/keeper.mjs"), "--dry-run"], {...e.env, KEEPER_TOKEN: "off", KEEPER_CLAUDE: "/nonexistent/claude", KEEPER_REPO: path.join(e.env.HOME, "repo"), KEEPER_LOG: path.join(e.env.HOME, "keeper.log")})},
  // writes, no bridge: the state folder and settings file must be this profile's
  {tool: "hook-install --write", files: true, run: e => { const root = fs.mkdtempSync(path.join(e.env.HOME, "root-")), cli = path.join(root, "bridge.mjs"); fs.writeFileSync(cli, ""); return runTool(process.execPath, [path.join(REPO, "tools/hook-install.mjs"), "--profile", "generic", "--root", root, "--cli", cli, "--write"], e.env); }},
];

const haveZsh = (() => { try { return fs.existsSync("/bin/zsh") || fs.existsSync("/usr/bin/zsh"); } catch { return false; } })();

test("tool table: home env, work env, half-set home env and no env each reach their own bridge or refuse", async t => {
  const H = await recorder(), W = await recorder();
  t.after(() => { H.server.close(); W.server.close(); });
  const rows = [];
  for (const T of TOOLS) {
    if (T.zsh && !haveZsh) { t.diagnostic("skipped " + T.tool + ": no zsh"); continue; }
    for (const e of envs(H, W)) {
      H.seen.length = 0; W.seen.length = 0;
      const r = await T.run(e, () => H.seen.length + W.seen.length > 0);
      const label = `${T.tool} with ${e.name}`;
      const msg = `${label}: exit ${r.code}\n${r.err.slice(0, 600)}\n${r.out.slice(0, 300)}`;
      if (T.files) {
        const hj = e.want ? path.join(e.state, "hook.json") : null;
        if (e.want) {
          assert.equal(r.code, 0, msg);
          assert.ok(fs.existsSync(hj), label + ": hook.json in this profile's state folder");
          assert.ok(fs.existsSync(path.join(e.cfg, "settings.json")), label + ": settings.json in this profile's config folder");
        } else {
          assert.equal(r.code, 2, msg);
          assert.match(r.err, /no bridge state folder configured/, msg);
          assert.deepEqual(fs.readdirSync(e.env.HOME).filter(n => !n.startsWith("root-")), [], label + ": nothing written");
        }
        rows.push(label + ": " + (e.want ? "own folders" : "refused"));
        continue;
      }
      const mine = e.want === "home" ? H : e.want === "work" ? W : null, other = e.want === "home" ? W : H;
      if (mine) {
        assert.ok(mine.seen.length > 0, label + ": reached its own bridge\n" + msg);
        assert.deepEqual(other.seen, [], label + ": never the other profile's bridge");
      } else {
        assert.deepEqual([...H.seen, ...W.seen], [], label + ": reached no bridge at all");
        assert.equal(r.code, T.refuseExit ?? 2, msg);
        assert.match(r.err + r.out, /no bridge (state folder )?configured|names no bridge/, msg);
      }
      rows.push(label + ": " + (mine ? (mine === H ? "home bridge" : "work bridge") : "refused"));
    }
  }
  t.diagnostic(rows.join("\n"));
});

// ---------------------------------------------------------------- 3. the lint
test("lint: no literal default port and no hand-built ~/.claude outside the resolver", () => {
  const walk = d => fs.readdirSync(d, {withFileTypes: true}).flatMap(x => { const p = path.join(d, x.name); return x.isDirectory() ? (["node_modules", "board", "fixtures"].includes(x.name) ? [] : walk(p)) : [p]; });
  // allowed: the resolver; the installer's free-port scan (a range to pick from, never a target)
  const ALLOW = new Set(["tools/bridge-target.mjs", "tools/install-lib.mjs", "tools/install-agent-console.mjs"]);
  const PORT = new RegExp("\\b" + LEGACY_PORT + "\\b"), HOME_CLAUDE = /(homedir\(\)|\bHOME\b|\bhome\b)[^;\n]*["'`]\.claude["'`/]/;
  const hits = [];
  for (const dir of ["tools", "bridge"]) for (const f of walk(path.join(REPO, dir))) {
    const rel = path.relative(REPO, f);
    if (!/\.(mjs|sh)$/.test(f) || ALLOW.has(rel)) continue;
    fs.readFileSync(f, "utf8").split("\n").forEach((l, i) => {
      const s = l.trim();
      if (s.startsWith("//") || s.startsWith("#")) return;
      const code = s.replace(/\s\/\/ .*$/, "");
      if (PORT.test(code) || HOME_CLAUDE.test(code)) hits.push(`${rel}:${i + 1}: ${s.slice(0, 140)}`);
    });
  }
  assert.deepEqual(hits, [], "ask tools/bridge-target.mjs (resolveBridge / configDir) instead");
});
