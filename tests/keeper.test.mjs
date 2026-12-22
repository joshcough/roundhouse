// tests/keeper.test.mjs — tools/keeper.mjs (#1854, #1855): the one AI comes back by itself, never twice,
// with a backoff, a pause file and a one-time note when the Claude login stops working.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {decide, decideLogin, loginBad, claudeCandidates, sessionEnv, startArgs, pass, stopPids, CFG, PROMPT, STUCK_SAY} from "../tools/keeper.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const MIN = 60000, T0 = 1_800_000_000_000;
const offline = (earAgo) => ({aiState: "offline", earAt: earAgo == null ? null : T0 - earAgo});

test("live or busy: nothing to do, and the backoff resets", () => {
  for (const aiState of ["live", "busy"]) {
    const d = decide({now: T0, bridge: {aiState, earAt: T0}, state: {starts: [T0 - 5 * MIN], gaveUpAt: T0 - MIN, notLiveSince: T0 - 9 * MIN}});
    assert.equal(d.action, "none"); assert.match(d.reason, /nothing to do/);
    assert.deepEqual(d.state.starts, []); assert.equal(d.state.gaveUpAt, null); assert.equal(d.state.notLiveSince, null);
  }
});

test("not live under 5 min: wait; at 5 min: start", () => {
  assert.equal(decide({now: T0, bridge: offline(4 * MIN)}).action, "none");
  const d = decide({now: T0, bridge: offline(5 * MIN)});
  assert.equal(d.action, "start"); assert.deepEqual(d.state.starts, [T0]);
  assert.equal(decide({now: T0, bridge: {aiState: "deaf", earAt: T0 - 6 * MIN}}).action, "start");
});

test("bridge restarted (no earAt): the clock starts at the keeper's first not-live pass", () => {
  let d = decide({now: T0, bridge: offline(null)});
  assert.equal(d.action, "none"); assert.equal(d.state.notLiveSince, T0);
  d = decide({now: T0 + 4 * MIN, bridge: offline(null), state: d.state});
  assert.equal(d.action, "none");
  d = decide({now: T0 + 5 * MIN, bridge: offline(null), state: d.state});
  assert.equal(d.action, "start");
});

test("another claude in the repo: never a second AI", () => {
  const d = decide({now: T0, bridge: offline(30 * MIN), others: [2524]});
  assert.equal(d.action, "none"); assert.match(d.reason, /never a second AI/); assert.deepEqual(d.state.starts, []);
});

test("off-file and an unreachable bridge: nothing", () => {
  assert.match(decide({now: T0, off: true, bridge: offline(60 * MIN)}).reason, /paused/);
  assert.equal(decide({now: T0, bridge: null}).action, "none");
});

test("grace lock: our started session gets 10 min; then it is quit and the next pass may start", () => {
  let d = decide({now: T0, bridge: offline(10 * MIN)});
  assert.equal(d.action, "start");
  d = decide({now: T0 + 2 * MIN, bridge: offline(12 * MIN), own: true, state: d.state});
  assert.equal(d.action, "none"); assert.match(d.reason, /waiting for it to register/);
  d = decide({now: T0 + 2 * MIN, bridge: offline(12 * MIN), own: false, state: d.state}); // its screen exited early: still inside grace → no second start
  assert.equal(d.action, "none");
  d = decide({now: T0 + 11 * MIN, bridge: offline(21 * MIN), own: true, state: d.state});
  assert.equal(d.action, "kill-own");
  d = decide({now: T0 + 13 * MIN, bridge: offline(23 * MIN), own: false, state: d.state});
  assert.equal(d.action, "start"); assert.equal(d.state.starts.length, 2);
});

test("backoff: 3 failed starts in an hour → give up with one note, try again after 6 h", () => {
  let st = {}, says = [], t = T0;
  const step = () => { const d = decide({now: t, bridge: offline(t - T0 + 10 * MIN), state: st}); st = d.state; if (d.say) says.push(d.say); return d.action; };
  assert.equal(step(), "start"); t += 11 * MIN;
  assert.equal(step(), "start"); t += 11 * MIN;
  assert.equal(step(), "start"); t += 11 * MIN;
  assert.equal(step(), "give-up"); assert.equal(says.length, 1); assert.match(says[0], /3 restarts/);
  for (let i = 0; i < 10; i++) { t += 30 * MIN; if (t - st.gaveUpAt >= CFG.giveUpMs) break; assert.equal(step(), "none"); }
  assert.equal(says.length, 1, "said once");
  t = st.gaveUpAt + CFG.giveUpMs;
  assert.equal(step(), "start");
  // the AI coming back clears it all
  const d = decide({now: t + MIN, bridge: {aiState: "live", earAt: t + MIN}, state: st});
  assert.deepEqual(d.state.starts, []); assert.equal(d.state.gaveUpAt, null);
});

test("login health: one note per outage, re-armed by a clean job, other errors ignored", () => {
  assert.ok(loginBad({status: "error", error: "Invalid API key · Please run /login"}));
  assert.ok(loginBad({status: "done", text: "OAuth token has expired. Please obtain a new token"}));
  assert.ok(!loginBad({status: "error", error: "not an answer"}));
  assert.ok(!loginBad({status: "error", error: "helper took longer than 25 s"}));
  assert.ok(!loginBad({status: "done", text: "x".repeat(300) + " Please run /login"}), "a long answer that quotes it is not an outage");
  let r = decideLogin({now: T0, jobs: [{ended: T0 - MIN, status: "error", error: "Not logged in · Please run /login"}]});
  assert.match(r.say, /Claude login stopped working/); assert.equal(r.state.loginAlerted, true);
  r = decideLogin({now: T0 + 2 * MIN, jobs: [{ended: T0 + MIN, status: "error", error: "Not logged in"}], state: r.state});
  assert.equal(r.say, undefined, "once");
  r = decideLogin({now: T0 + 4 * MIN, jobs: [{ended: T0 + 3 * MIN, status: "error", error: "not an answer"}], state: r.state});
  assert.equal(r.state.loginAlerted, true, "an unrelated error does not re-arm");
  r = decideLogin({now: T0 + 6 * MIN, jobs: [{ended: T0 + 5 * MIN, status: "done", text: "fine"}], state: r.state});
  assert.equal(r.state.loginAlerted, false);
  r = decideLogin({now: T0 + 8 * MIN, jobs: [{ended: T0 + 7 * MIN, status: "error", error: "401 authentication_error"}], state: r.state});
  assert.match(r.say, /login/);
  r = decideLogin({now: T0, jobs: [{ended: T0 - 60 * MIN, status: "error", error: "Not logged in"}]});
  assert.equal(r.say, undefined, "old jobs from before the first pass are not news");
});

test("process scan: interactive claude only, ours told apart by the nr-keeper screen", () => {
  const ps = [
    "  2524  1904 claude",
    "  2243     1 /Users/j/.local/bin/claude --chrome-native-host",
    "  3000  2999 /Users/j/.local/bin/claude -p --output-format stream-json",
    "  4000     1 SCREEN -U -dmS nr-keeper /bin/zsh -l -c exec 'claude' 'hi'",
    "  4001  4000 /bin/zsh -l -c exec claude hi",
    "  4002  4001 /Users/j/.local/share/claude/versions/2.1.336 hi",
    "  5000  1 node /x/bridge.mjs --claude full",
  ].join("\n");
  const r = claudeCandidates(ps);
  assert.equal(r.own, true);
  assert.deepEqual(r.procs, [{pid: 2524, ours: false}, {pid: 4002, ours: true}]);
  assert.equal(claudeCandidates("  1  0 claude").own, false);
});

test("the keeper's Claude gets the bridge's profile, and none starts when the Mac has two and none is set (to-do #2228)", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "keeper-home-")), state = path.join(home, "state");
  try {
    fs.mkdirSync(path.join(home, ".claude")); fs.mkdirSync(path.join(home, ".claude-home", "projects"), {recursive: true}); fs.mkdirSync(state);
    assert.throws(() => sessionEnv({PATH: "/bin"}, "", {env: {}, stateDir: state, home}), /more than one Claude profile/);
    fs.writeFileSync(path.join(state, "claude-profile.json"), JSON.stringify({configDir: path.join(home, ".claude-home")}));
    assert.equal(sessionEnv({PATH: "/bin"}, "", {env: {}, stateDir: state, home}).CLAUDE_CONFIG_DIR, path.join(home, ".claude-home"));
    // set inside the login shell's command too, so its own files cannot change it
    assert.match(startArgs("claude", "go", "/p/home").at(-1), /^exec env CLAUDE_CONFIG_DIR='\/p\/home' 'claude' 'go'$/);
    assert.match(startArgs("claude", "go", "").at(-1), /^exec env -u CLAUDE_CONFIG_DIR 'claude'/);
  } finally { fs.rmSync(home, {recursive: true, force: true}); }
});

test("the session is the real one AI: no bridge-child markers; the token only in its env", () => {
  const env = sessionEnv({PATH: "/bin", NR_BRIDGE_CHILD: "1", CLAUDECODE: "1"}, "tok-secret");
  assert.equal(env.NR_BRIDGE_CHILD, undefined); assert.equal(env.CLAUDECODE, undefined);
  assert.equal(env.CLAUDE_CODE_OAUTH_TOKEN, "tok-secret");
  assert.equal(sessionEnv({PATH: "/bin"}, "").CLAUDE_CODE_OAUTH_TOKEN, undefined);
  const a = startArgs("/Users/j/.local/bin/claude");
  assert.deepEqual(a.slice(0, 6), ["-U", "-dmS", "nr-keeper", "/bin/zsh", "-l", "-c"]);
  assert.ok(!/(^|\s)(-p|--print|--permission-mode|--dangerously)/.test(a[6]), "plain interactive claude in his own mode");
  assert.ok(a[6].includes("Back after a restart") && a[6].includes("--app chat"));
  assert.ok(!PROMPT.includes("\n"), "one line");
});

async function fakeBridge(body) {
  const srv = http.createServer((req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify(body)); });
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  return {url: `http://127.0.0.1:${srv.address().port}`, close: () => new Promise(r => srv.close(r))};
}
function tmpEnv(bridge) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "keeper-"));
  fs.mkdirSync(path.join(dir, "repo"));
  fs.mkdirSync(path.join(dir, "state")); fs.mkdirSync(path.join(dir, "profile"));
  fs.writeFileSync(path.join(dir, "state", "claude-profile.json"), JSON.stringify({configDir: path.join(dir, "profile")})); // to-do #2228: this bridge's profile
  return {dir, env: {KEEPER_STATE_DIR: path.join(dir, "state"), KEEPER_BRIDGE: bridge, KEEPER_REPO: path.join(dir, "repo"), KEEPER_LOG: path.join(dir, "keeper.log"), KEEPER_CLAUDE: "/nonexistent/claude", KEEPER_TOKEN: "off"}};
}

test("one pass against a fake bridge: live → logged, state written, lock released", async () => {
  const b = await fakeBridge({session: "s1", aiState: "live", aiLive: true, earAt: Date.now()});
  const {dir, env} = tmpEnv(b.url);
  try {
    const lines = await pass({env});
    assert.match(lines.join("\n"), /none: AI live, nothing to do/);
    assert.match(fs.readFileSync(env.KEEPER_LOG, "utf8"), /AI live, nothing to do/);
    assert.ok(fs.existsSync(path.join(env.KEEPER_STATE_DIR, "keeper.json")));
    assert.ok(!fs.existsSync(path.join(env.KEEPER_STATE_DIR, "keeper.lock")));
  } finally { await b.close(); fs.rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("dry run while offline: says it would start, starts nothing, writes nothing", async () => {
  const b = await fakeBridge({session: null, aiState: "offline", aiLive: false, earAt: Date.now() - 30 * MIN});
  const {dir, env} = tmpEnv(b.url);
  try {
    const out = (await pass({env, dryRun: true})).join("\n");
    assert.match(out, /\[dry-run\] start: AI offline for 30 min/);
    assert.match(out, /screen nr-keeper/);
    assert.ok(out.includes("profile " + path.join(dir, "profile")), "the start names the bridge's profile: " + out);
    assert.ok(!fs.existsSync(env.KEEPER_LOG)); assert.ok(!fs.existsSync(path.join(env.KEEPER_STATE_DIR, "keeper.json")));
    fs.writeFileSync(path.join(env.KEEPER_STATE_DIR, "keeper.off"), "");
    assert.match((await pass({env, dryRun: true})).join("\n"), /paused/);
  } finally { await b.close(); fs.rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("a held lock skips the pass", async () => {
  const b = await fakeBridge({aiState: "offline", earAt: null});
  const {dir, env} = tmpEnv(b.url);
  try {
    fs.mkdirSync(env.KEEPER_STATE_DIR, {recursive: true});
    fs.writeFileSync(path.join(env.KEEPER_STATE_DIR, "keeper.lock"), `${process.pid} ${Date.now()}\n`);
    assert.match((await pass({env})).join("\n"), /holds the lock/);
  } finally { await b.close(); fs.rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("a claude that stopped listening: one note at 20 min offering 'restart claude'", () => {
  let d = decide({now: T0, bridge: offline(19 * MIN), others: [2524]});
  assert.equal(d.say, undefined);
  d = decide({now: T0, bridge: offline(20 * MIN), others: [2524], state: d.state});
  assert.equal(d.action, "none"); assert.equal(d.say, STUCK_SAY);
  assert.equal(STUCK_SAY, "Claude has not listened for 20 min. Reply 'restart claude' to replace it.");
  d = decide({now: T0 + 30 * MIN, bridge: offline(50 * MIN), others: [2524], state: d.state});
  assert.equal(d.say, undefined, "once");
  d = decide({now: T0 + 31 * MIN, bridge: {aiState: "live", earAt: T0 + 31 * MIN}, state: d.state});
  assert.equal(d.state.stuckSaid, false, "re-armed once it listens again");
});

test("restart request: replaces the deaf claude, never while the AI is live", () => {
  let d = decide({now: T0, bridge: {aiState: "live", earAt: T0}, others: [2524], restart: true});
  assert.equal(d.action, "none"); assert.equal(d.clearRestart, true, "dropped, not kept for later");
  d = decide({now: T0, bridge: {aiState: "busy", earAt: T0 - 30 * MIN}, others: [2524], restart: true});
  assert.equal(d.action, "none");
  d = decide({now: T0, bridge: {aiState: "deaf", earAt: T0 - 2 * MIN}, others: [2524], restart: true});
  assert.equal(d.action, "replace", "his ask skips the 5 min wait"); assert.deepEqual(d.kill, [2524]); assert.equal(d.clearRestart, true);
  assert.deepEqual(d.state.starts, [T0]);
  d = decide({now: T0, bridge: offline(30 * MIN), own: true, restart: true});
  assert.equal(d.action, "replace"); assert.deepEqual(d.kill, []);
  d = decide({now: T0, bridge: offline(30 * MIN), restart: true, state: {gaveUpAt: T0 - MIN}});
  assert.equal(d.action, "start", "no claude left: just start, even during a give-up pause");
  assert.equal(decide({now: T0, off: true, bridge: offline(30 * MIN), others: [1], restart: true}).action, "none");
});

test("stopPids: SIGTERM, wait, SIGKILL the ones still running", async () => {
  const sent = [], alive = new Set([1, 2]);
  const left = await stopPids([1, 2], {kill: (p, sig) => { sent.push(`${p}:${sig}`); if (p === 1) alive.delete(1); }, alive: p => alive.has(p), sleep: async () => {}, waitMs: 2000});
  assert.deepEqual(left, [2]);
  assert.deepEqual(sent, ["1:SIGTERM", "2:SIGTERM", "2:SIGKILL"]);
});

test("dry run with a restart file and a deaf claude elsewhere: nothing is killed or removed", async () => {
  const b = await fakeBridge({aiState: "deaf", earAt: Date.now() - 30 * MIN});
  const {dir, env} = tmpEnv(b.url);
  try {
    fs.mkdirSync(env.KEEPER_STATE_DIR, {recursive: true});
    fs.writeFileSync(path.join(env.KEEPER_STATE_DIR, "keeper.restart"), "{}");
    const out = (await pass({env, dryRun: true})).join("\n");
    assert.match(out, /start: The user asked to restart claude/); // the temp repo has no claude: a plain start
    assert.ok(fs.existsSync(path.join(env.KEEPER_STATE_DIR, "keeper.restart")));
  } finally { await b.close(); fs.rmSync(dir, {recursive: true, force: true, maxRetries: 10}); }
});

test("bridge: an exact 'restart claude' message writes keeper.restart and still queues; anything else does not", async t => {
  const {spawn} = await import("node:child_process");
  const dir = tempDir(t, "keeper-bridge-"), state = path.join(dir, "state");
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--state-dir", state, "--no-claude"],
    {env: {...process.env, BRIDGE_KEYCHAIN_TOKEN: "off", BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const B = "http://127.0.0.1:" + port, file = path.join(state, "keeper.restart");
  const send = text => fetch(B + "/v1/terminal", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text, app: "chat"})}).then(r => r.json());
  await send("restart claude please");
  await send("Restart the claude");
  assert.ok(!fs.existsSync(file), "only the exact words");
  const r = await send("  Restart Claude \n");
  assert.ok(r.id, "queued as usual");
  const j = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(j.id, r.id); assert.equal(j.app, "chat");
  const rows = await fetch(B + "/v1/terminal?since=0&app=chat").then(x => x.json());
  assert.ok(rows.msgs.some(m => m.id === r.id && /restart claude/i.test(m.text)));
});

test("bridge, no keeper here (work-ready plan B4): 'restart claude' still writes keeper.restart, and a note says to start Claude in the terminal; a fresh keeper.json means no note", async t => {
  const {spawn} = await import("node:child_process");
  const dir = tempDir(t, "keeper-note-"), state = path.join(dir, "state");
  const port = testPort();
  const child = spawn(process.execPath, [new URL("./helpers/run-bridge.mjs", import.meta.url).pathname, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--state-dir", state, "--no-claude"],
    {env: {...process.env, BRIDGE_KEYCHAIN_TOKEN: "off", BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const B = "http://127.0.0.1:" + port, file = path.join(state, "keeper.restart"), NOTE = "No auto-restart on this Mac: start Claude in the terminal";
  const send = text => fetch(B + "/v1/terminal", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({text, app: "chat"})}).then(r => r.json());
  const notes = async () => (await fetch(B + "/v1/inbox?since=0&app=chat").then(x => x.json())).notes.filter(n => n.text === NOTE).length;
  await send("restart claude");
  assert.ok(fs.existsSync(file), "keeper.restart written as before");
  assert.equal(await notes(), 1, "no keeper.json: the note");
  fs.rmSync(file);
  fs.writeFileSync(path.join(state, "keeper.json"), "{}"); // a keeper that ran a moment ago
  await send("restart claude");
  assert.ok(fs.existsSync(file), "written again");
  assert.equal(await notes(), 1, "a fresh keeper.json: no second note");
  const old = (Date.now() - 11 * 60000) / 1000; fs.utimesSync(path.join(state, "keeper.json"), old, old);
  await send("restart claude");
  assert.equal(await notes(), 2, "a keeper last seen 11 min ago counts as none");
});

test("keeper-install.sh without both --i-want-auto-restart and KEEPER_REPO refuses (exit 3) and names --i-want-auto-restart and KEEPER_REPO; nothing is written", async () => {
  const {spawnSync} = await import("node:child_process");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "keeper-home-"));
  const script = new URL("../tools/keeper-install.sh", import.meta.url).pathname;
  for (const [args, env] of [[[], {}], [["--i-want-auto-restart"], {}], [[], {KEEPER_REPO: path.join(home, "repo")}]]) {
    const r = spawnSync("sh", [script, ...args], {encoding: "utf8", env: {PATH: "/usr/bin:/bin", HOME: home, ...env}});
    assert.equal(r.status, 3, JSON.stringify([args, env]) + r.stderr);
    assert.match(r.stderr, /--i-want-auto-restart/); assert.match(r.stderr, /KEEPER_REPO=/); assert.match(r.stderr, /Nothing was installed/);
  }
  assert.deepEqual(fs.readdirSync(home), [], "no LaunchAgents, Logs or state folder");
});
