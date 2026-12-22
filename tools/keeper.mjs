#!/usr/bin/env node
// tools/keeper.mjs — brings the one AI back by itself (#1854) and notices a dead Claude login (#1855).
// One pass per run; launchd runs it every 120 s (com.roundhouse.claude-keeper, tools/keeper-install.sh).
// Plan: docs/plans/2026-12-04-claude-keeper.md.
//   node tools/keeper.mjs             one pass: maybe start a session in `screen -dmS nr-keeper`, maybe --say
//   node tools/keeper.mjs --dry-run   print what it would do; starts nothing, says nothing, writes nothing
// Pause: touch ~/.roundhouse-bridge/keeper.off. Log: ~/Library/Logs/roundhouse-keeper.log.
// A claude in the repo that has not listened for 20 min gets one note offering "restart claude"; that Roundhouse message makes the
// bridge write ~/.roundhouse-bridge/keeper.restart, and the next pass (only while the AI is not live) SIGTERMs that claude
// (SIGKILL after 30 s) and starts a fresh one.
// The session it starts is a plain interactive `claude` (the user's own defaultMode, nothing passed) WITHOUT
// NR_BRIDGE_CHILD: it must register as the real one AI. The keeper itself never runs `claude -p`.
// Env (tests and drills): KEEPER_STATE_DIR, KEEPER_BRIDGE, KEEPER_REPO, KEEPER_CLAUDE, KEEPER_LOG, KEEPER_TOKEN=off (skip the keychain).
import fs from "node:fs";
import {USER_REF, cap} from "../bridge/user-name.mjs";
import os from "node:os";
import path from "node:path";
import {execFileSync, spawn} from "node:child_process";
import {fileURLToPath} from "node:url";
import {resolveBridge, BridgeTargetError} from "./bridge-target.mjs";
import {claudeChildEnv, sharedLoginUnsafe} from "../bridge/claude-profile.mjs";
import {TOKEN_SERVICE, LEGACY_TOKEN_SERVICE, KEEPER_LOG, LEGACY_KEEPER_LOG, movePair, sayOnce} from "./legacy.mjs";

export const CFG = {
  notLiveMs: 5 * 60000,     // down this long before a start
  graceMs: 10 * 60000,      // a started session gets this long to register and start its watcher
  windowMs: 60 * 60000,     // backoff window
  maxStarts: 3,             // starts in the window without the AI going live → give up
  giveUpMs: 6 * 60 * 60000, // then try again after this long (one bad hour must not end 5 weeks)
  lockStaleMs: 10 * 60000,
  stuckSayMs: 20 * 60000,   // a claude in the repo that has not listened this long → one note offering "restart claude"
  killWaitMs: 30000,        // SIGTERM, then SIGKILL after this long
};
export const STUCK_SAY = "Claude has not listened for 20 min. Reply 'restart claude' to replace it.";
export const SCREEN_NAME = "nr-keeper";
export { TOKEN_SERVICE };
export const PROMPT = 'You were restarted by the keeper (tools/keeper.mjs): follow CLAUDE.md session start (bridge check, watcher, queue check, open-items), then send --say "Back after a restart" --app chat with this repo\'s bridge command line';
const ALIVE = new Set(["live", "busy"]);

// The decision. Pure: everything it knows comes in as arguments.
//   bridge: null (unreachable) or {aiState, earAt}; others: pids of interactive claude sessions in the repo that are
//   not ours; own: our screen session is running; restart: the user sent "restart claude" (keeper.restart, written by the bridge).
//   Returns {action: none|start|kill-own|replace|give-up, reason, state, say?, kill?, clearRestart?}.
export function decide({now, off, bridge, others = [], own = false, restart = false, state = {}, cfg = CFG}) {
  const s = {notLiveSince: null, starts: [], gaveUpAt: null, stuckSaid: false, ...state};
  s.starts = (s.starts || []).filter(t => now - t < Math.max(cfg.windowMs, cfg.graceMs));
  const out = (action, reason, extra) => ({action, reason, state: s, ...extra});
  if (off) return out("none", "paused (keeper.off)");
  if (!bridge) return out("none", "bridge unreachable; nothing to do until it is back");
  if (ALIVE.has(bridge.aiState)) { s.notLiveSince = null; s.starts = []; s.gaveUpAt = null; s.stuckSaid = false; return out("none", `AI ${bridge.aiState}, nothing to do` + (restart ? " (restart request dropped: the AI is live)" : ""), restart ? {clearRestart: true} : {}); }
  if (!s.notLiveSince) s.notLiveSince = now;
  const since = bridge.earAt && bridge.earAt < now ? Math.min(bridge.earAt, s.notLiveSince) : s.notLiveSince;
  const down = now - since, min = t => Math.round(t / 60000) + " min";
  if (restart) { // his explicit ask: no 5 min wait, no give-up pause; still only while the AI is not live (checked above)
    s.gaveUpAt = null; s.stuckSaid = false; s.starts = [...s.starts, now];
    if (others.length || own) return out("replace", `${cap(USER_REF)} asked to restart claude; AI ${bridge.aiState || "offline"} for ${min(down)}: quitting ${[...others.map(p => "pid " + p), ...(own ? [SCREEN_NAME] : [])].join(", ")} and starting a fresh one`, {kill: others, clearRestart: true});
    return out("start", `${cap(USER_REF)} asked to restart claude; AI ${bridge.aiState || "offline"} for ${min(down)} and no claude in the repo`, {clearRestart: true});
  }
  if (down < cfg.notLiveMs) return out("none", `AI ${bridge.aiState || "offline"} for ${min(down)}; waiting until ${min(cfg.notLiveMs)}`);
  if (others.length) {
    const why = `AI ${bridge.aiState || "offline"} for ${min(down)}, but claude is already running in the repo (pid ${others.join(", ")}); never a second AI`;
    if (down >= cfg.stuckSayMs && !s.stuckSaid) { s.stuckSaid = true; return out("none", why + "; offering a restart", {say: STUCK_SAY}); }
    return out("none", why);
  }
  const last = s.starts.length ? Math.max(...s.starts) : 0;
  if (last && now - last < cfg.graceMs) return out("none", `started ${min(now - last)} ago; waiting for it to register`);
  if (own) {
    return out("kill-own", `our ${SCREEN_NAME} session never became the live AI; quitting it so the next pass can start again`);
  }
  if (s.gaveUpAt) {
    if (now - s.gaveUpAt < cfg.giveUpMs) return out("none", `gave up ${min(now - s.gaveUpAt)} ago; next try after ${min(cfg.giveUpMs)}`);
    s.gaveUpAt = null; s.starts = [];
  }
  const recent = s.starts.filter(t => now - t < cfg.windowMs);
  if (recent.length >= cfg.maxStarts) {
    s.gaveUpAt = now;
    return out("give-up", `${recent.length} starts in the last hour and the AI never came back`, {say: `Keeper: Claude did not come back after ${recent.length} restarts in the last hour. Trying again in ${Math.round(cfg.giveUpMs / 3600000)} h. A Claude login problem is the usual cause.`});
  }
  s.starts = [...s.starts, now];
  return out("start", `AI ${bridge.aiState || "offline"} for ${min(down)} and no claude in the repo`);
}

// Login health without a second AI: read the bridge's own job files. A job that ended since the last pass and failed
// (or answered with a bare login error) on a login reason → one note; a later clean job re-arms it.
const LOGIN_BAD = /not logged in|please run \/login|invalid api key|oauth token has expired|authentication_error|\b401\b/i;
export const loginBad = j => !!j && ((j.status === "error" && LOGIN_BAD.test(String(j.error || ""))) || (j.status === "done" && String(j.text || "").length < 200 && LOGIN_BAD.test(String(j.text || ""))));
export function decideLogin({now, jobs = [], state = {}}) {
  const s = {loginSeenAt: now - 10 * 60000, loginAlerted: false, ...state};
  const fresh = jobs.filter(j => j && j.ended > s.loginSeenAt && (j.status === "done" || j.status === "error")).sort((a, b) => a.ended - b.ended);
  let verdict = null, why = "";
  for (const j of fresh) {
    if (loginBad(j)) { verdict = "bad"; why = String(j.status === "error" ? j.error : j.text).replace(/\s+/g, " ").slice(0, 120); }
    else if (j.status === "done") verdict = "ok";
  }
  if (fresh.length) s.loginSeenAt = Math.max(...fresh.map(j => j.ended));
  if (verdict === "ok") s.loginAlerted = false;
  if (verdict === "bad" && !s.loginAlerted) { s.loginAlerted = true; return {state: s, say: `Claude login stopped working on the Mac (a bridge job said: ${why}). Restarts and Front Desk answers need it.`}; }
  return {state: s};
}

// The session's environment: the real one AI, so no bridge-child markers; the stored token when there is one. With
// profile ({stateDir, env?, home?}): the bridge's Claude profile as CLAUDE_CONFIG_DIR (bridge/claude-profile.mjs, to-do
// #2228); throws ClaudeProfileError when none is set and the Mac has more than one.
export function sessionEnv(base, token, profile = null) {
  let env = {...base};
  for (const k of ["NR_BRIDGE_CHILD", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]) delete env[k];
  if (!env.LANG) env.LANG = "en_US.UTF-8";
  if (token) env.CLAUDE_CODE_OAUTH_TOKEN = token;
  if (profile) env = claudeChildEnv(env, {env: profile.env || base, stateDir: profile.stateDir, ...(profile.home ? {home: profile.home} : {})});
  return env;
}
const q = s => "'" + String(s).replace(/'/g, "'\\''") + "'";
// configDir: the profile, set inside the command (to-do #2228), since the login shell's own files could change the env;
// "" clears it there (the default profile). undefined: the env is left as the shell has it.
export const startArgs = (claude, prompt = PROMPT, configDir) => ["-U", "-dmS", SCREEN_NAME, "/bin/zsh", "-l", "-c",
  `exec ${configDir === undefined ? "" : configDir ? "env CLAUDE_CONFIG_DIR=" + q(configDir) + " " : "env -u CLAUDE_CONFIG_DIR "}${q(claude)} ${q(prompt)}`];

// Interactive claude processes: argv[0] is claude (or a versions/<n> binary), not -p/--print, not a helper mode.
export function claudeCandidates(psText) {
  const rows = [];
  for (const line of String(psText).split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/); if (!m) continue;
    rows.push({pid: +m[1], ppid: +m[2], args: m[3]});
  }
  const byPid = new Map(rows.map(r => [r.pid, r]));
  const ownScreen = rows.filter(r => /^(\S*\/)?screen\s.*-dmS\s+nr-keeper(\s|$)/i.test(r.args)).map(r => r.pid);
  const ours = pid => { for (let r = byPid.get(pid), hops = 0; r && hops < 20; r = byPid.get(r.ppid), hops++) if (ownScreen.includes(r.pid)) return true; return false; };
  const claude = rows.filter(r => {
    const argv0 = r.args.split(/\s+/)[0];
    if (!(/(^|\/)claude$/.test(argv0) || /\/claude\/versions\/[^/\s]+$/.test(argv0))) return false;
    const tok = r.args.split(/\s+/);
    if (["mcp", "update", "doctor", "setup-token", "config", "install"].includes(tok[1])) return false; // a subcommand, not a session
    return !tok.some(t => ["-p", "--print", "--chrome-native-host", "--version", "-v"].includes(t));
  });
  return {own: ownScreen.length > 0, procs: claude.map(r => ({pid: r.pid, ours: ours(r.pid)}))};
}

// ---------------------------------------------------------------- I/O
const HOME = os.homedir();
export function paths(env = process.env) {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // the bridge and its state folder: KEEPER_BRIDGE / KEEPER_STATE_DIR, else this profile's (tools/bridge-target.mjs, audit
  // A1); a profile that names neither throws BridgeTargetError and the pass does nothing
  const t = resolveBridge({env, url: env.KEEPER_BRIDGE || null, state: env.KEEPER_STATE_DIR || null, need: ["url", "state"]});
  const stateDir = t.stateDir;
  return {
    stateDir, here,
    state: path.join(stateDir, "keeper.json"), lock: path.join(stateDir, "keeper.lock"), off: path.join(stateDir, "keeper.off"), restart: path.join(stateDir, "keeper.restart"), jobs: path.join(stateDir, "jobs"),
    bridge: t.url,
    repo: keeperRepo(env),
    claude: env.KEEPER_CLAUDE || "claude",
    log: env.KEEPER_LOG || path.join(HOME, "Library/Logs", KEEPER_LOG),
  };
}
// The repo the keeper serves: KEEPER_REPO (keeper-install.sh writes it into the launch agent). There is no default:
// which checkout a Mac's AI lives in is that Mac's own, and a pass without it does nothing.
function keeperRepo(env) { if (!env.KEEPER_REPO) throw new BridgeTargetError("KEEPER_REPO is not set (the repo the keeper serves; tools/keeper-install.sh writes it into the launch agent). Nothing was done."); return env.KEEPER_REPO; }
// The repo's own CLI, for the keeper's notes: tools/bridge.mjs, or the name it had before Roundhouse.
export const repoCli = repo => ["tools/bridge.mjs", "tools/claude-bridge.mjs"].map(f => path.join(repo, f)).find(f => fs.existsSync(f)) || path.join(repo, "tools/bridge.mjs");
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return d; } };
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

function lockTake(file, now) {
  for (let i = 0; i < 2; i++) {
    try { const fd = fs.openSync(file, "wx"); fs.writeSync(fd, `${process.pid} ${now}\n`); fs.closeSync(fd); return true; }
    catch (e) {
      if (e.code !== "EEXIST") throw e;
      const [pid, at] = String(fs.readFileSync(file, "utf8")).trim().split(/\s+/).map(Number);
      if (pid && pidAlive(pid) && now - at < CFG.lockStaleMs) return false;
      fs.rmSync(file, {force: true}); // stale: its pass died or is long over
    }
  }
  return false;
}

async function bridgeState(base) {
  try {
    const r = await fetch(base + "/v1/ai-session", {signal: AbortSignal.timeout(4000)});
    if (!r.ok) return null;
    const j = await r.json();
    return {aiState: j.aiState || (j.aiLive ? "live" : "offline"), earAt: j.earAt || j.aiSeenAt || null, session: j.session || null};
  } catch { return null; }
}

function repoClaude(repo) { // interactive claude sessions whose cwd is inside the repo
  const ps = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,args="], {encoding: "utf8", maxBuffer: 16 * 1024 * 1024});
  const {own, procs} = claudeCandidates(ps);
  if (!procs.length) return {own, others: [], ours: []};
  let lsof = "";
  try { lsof = execFileSync("/usr/sbin/lsof", ["-a", "-p", procs.map(p => p.pid).join(","), "-d", "cwd", "-Fpn"], {encoding: "utf8"}); } catch (e) { lsof = String(e.stdout || ""); }
  const cwd = new Map(); let cur = 0;
  for (const l of lsof.split("\n")) { if (l[0] === "p") cur = +l.slice(1); else if (l[0] === "n" && cur) cwd.set(cur, l.slice(1)); }
  const inRepo = p => { const c = cwd.get(p.pid); return !!c && (c === repo || c.startsWith(repo + "/")); };
  return {own, others: procs.filter(p => !p.ours && inRepo(p)).map(p => p.pid), ours: procs.filter(p => p.ours).map(p => p.pid)};
}

function recentJobs(dir, since) {
  const out = [];
  let names = []; try { names = fs.readdirSync(dir); } catch { return out; }
  for (const f of names) {
    if (!f.endsWith(".json")) continue;
    const p = path.join(dir, f);
    try { if (fs.statSync(p).mtimeMs <= since) continue; } catch { continue; }
    const j = readJSON(p, null); if (j) out.push({ended: +j.ended || 0, status: j.status, error: j.error, text: j.text});
  }
  return out;
}

export function readToken({stateDir = null, say = m => console.error(m)} = {}) { // the value is never printed or logged
  const get = service => { try { return execFileSync("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000}).trim(); } catch { return ""; } };
  const v = get(TOKEN_SERVICE);
  if (v) return v;
  const old = get(LEGACY_TOKEN_SERVICE); // the item stored before the rename: used as it is (a secret is not copied through a command line)
  if (old) { const msg = `keeper: using the keychain item ${LEGACY_TOKEN_SERVICE} (the old name); run sh tools/keeper-token.sh to store the token as ${TOKEN_SERVICE}`; if (stateDir) sayOnce(stateDir, "keychain", msg, say); else say(msg); }
  return old;
}

// SIGTERM, wait up to waitMs for each to exit, SIGKILL the rest. Returns the pids that needed SIGKILL.
export async function stopPids(pids, {kill = (p, sig) => process.kill(p, sig), alive = pidAlive, sleep = ms => new Promise(r => setTimeout(r, ms)), waitMs = CFG.killWaitMs} = {}) {
  for (const p of pids) { try { kill(p, "SIGTERM"); } catch { /* already gone */ } }
  for (let waited = 0; waited < waitMs && pids.some(alive); waited += 500) await sleep(500);
  const left = pids.filter(alive);
  for (const p of left) { try { kill(p, "SIGKILL"); } catch { /* gone */ } }
  return left;
}

function say(P, text) {
  try { execFileSync(process.execPath, [repoCli(P.repo), "--say", text, "--app", "chat"], {cwd: P.repo, stdio: "ignore", timeout: 20000}); return true; } catch { return false; }
}

export async function pass({dryRun = false, now = Date.now(), env = process.env} = {}) {
  const P = paths(env);
  const lines = [];
  const log = msg => { const l = `${new Date(now).toISOString()} ${dryRun ? "[dry-run] " : ""}${msg}`; lines.push(l); if (!dryRun) { try { fs.mkdirSync(path.dirname(P.log), {recursive: true}); fs.appendFileSync(P.log, l + "\n"); } catch { /* the log is best effort */ } } };
  if (!dryRun && !env.KEEPER_LOG) { const moved = movePair(P.log, path.join(path.dirname(P.log), LEGACY_KEEPER_LOG)); if (moved) log(moved); } // the log kept under its old name: moved once
  fs.mkdirSync(P.stateDir, {recursive: true});
  if (!dryRun && !lockTake(P.lock, now)) { log("another keeper pass holds the lock; skipping"); return lines; }
  try {
    const state = readJSON(P.state, {});
    const off = fs.existsSync(P.off), restart = fs.existsSync(P.restart);
    const bridge = await bridgeState(P.bridge);
    const rc = repoClaude(P.repo);
    const d = decide({now, off, bridge, others: rc.others, own: rc.own, restart, state});
    const l = off ? {state: d.state} : decideLogin({now, jobs: recentJobs(P.jobs, (d.state.loginSeenAt || now - 10 * 60000) - 60000), state: d.state});
    const next = l.state;
    log(`${d.action}: ${d.reason}` + (bridge ? ` [aiState ${bridge.aiState}, earAt ${bridge.earAt ? new Date(bridge.earAt).toISOString() : "none"}, session ${bridge.session || "none"}]` : "") + (rc.others.length || rc.ours.length ? ` [claude in repo: others ${rc.others.join(",") || "-"}, ours ${rc.ours.join(",") || "-"}]` : ""));
    let start = d.action === "start";
    if (d.action === "replace") {
      const again = await bridgeState(P.bridge), now2 = repoClaude(P.repo); // the AI may have come back while we looked: then hands off
      if (!again || ALIVE.has(again.aiState)) log(`replace: called off (AI ${again ? again.aiState : "bridge unreachable"})`);
      else {
        const pids = (d.kill || []).filter(p => now2.others.includes(p)); // still in the repo, still not ours
        log(`replace: SIGTERM ${pids.join(", ") || "-"}${rc.own ? ", quit screen " + SCREEN_NAME : ""}`);
        if (!dryRun) {
          if (rc.own) { try { execFileSync("/usr/bin/screen", ["-S", SCREEN_NAME, "-X", "quit"], {stdio: "ignore", timeout: 5000}); } catch (e) { log("quit failed: " + e.message); } }
          const hard = await stopPids(pids);
          if (hard.length) log(`replace: SIGKILL ${hard.join(", ")} (still running after ${CFG.killWaitMs / 1000} s)`);
        }
        start = true;
      }
    }
    if (d.clearRestart && !dryRun) fs.rmSync(P.restart, {force: true});
    if (start) {
      const shared = sharedLoginUnsafe(); // two profiles: the one keychain login could be the other's (to-do #2228)
      const token = env.KEEPER_TOKEN === "off" || shared ? "" : readToken({stateDir: P.stateDir, say: log});
      let senv = null; try { senv = sessionEnv(process.env, token, {env, stateDir: P.stateDir}); } catch (e) { log("start refused: " + e.message); } // to-do #2228
      if (senv) log(`start: screen ${SCREEN_NAME} in ${P.repo}, ${P.claude} (login token from keychain: ${token ? "yes" : "no"}; profile ${senv.CLAUDE_CONFIG_DIR || "the default"})`);
      if (!dryRun && senv) {
        const child = spawn("/usr/bin/screen", startArgs(P.claude, PROMPT, senv.CLAUDE_CONFIG_DIR || ""), {cwd: P.repo, env: senv, detached: true, stdio: "ignore"});
        child.on("error", e => log("start failed: " + e.message));
        child.unref();
      }
    } else if (d.action === "kill-own") {
      log(`quit: screen -S ${SCREEN_NAME} -X quit`);
      if (!dryRun) { try { execFileSync("/usr/bin/screen", ["-S", SCREEN_NAME, "-X", "quit"], {stdio: "ignore", timeout: 5000}); } catch (e) { log("quit failed: " + e.message); } }
    }
    for (const text of [d.say, l.say].filter(Boolean)) { log(`say: ${text}`); if (!dryRun && !say(P, text)) log("say failed (bridge CLI)"); }
    if (!dryRun) fs.writeFileSync(P.state, JSON.stringify(next, null, 1));
  } finally { if (!dryRun) fs.rmSync(P.lock, {force: true}); }
  return lines;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dryRun = process.argv.includes("--dry-run");
  pass({dryRun}).then(lines => { if (dryRun) for (const l of lines) console.log(l); }, err => { console.error("keeper: " + (err instanceof BridgeTargetError ? err.message : err && err.stack || err)); process.exit(err instanceof BridgeTargetError ? 2 : 1); });
}
