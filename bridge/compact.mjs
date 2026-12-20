// bridge/compact.mjs: Compact the main Claude from the board (to-do #516, docs/compact.md). Claude Code has no documented
// way for another process to run /compact in a live interactive session (no hook output, no API; the model cannot run
// it). So it works only when the main Claude runs inside tmux (bin/agent-console or bin/roundhouse-claude start it there
// when tmux is installed): the bridge types `/compact` and Return into that tmux pane, and only while the session is idle.
// Without tmux nothing here shows: no button, no setting, everything else works as before.
//
// The rules, all in this file so the board button, the setting and the tests share them:
//   - the target is the pane the hook saw (SessionStart's $TMUX socket and $TMUX_PANE), checked again at send time: the
//     pane must still exist, its process must be an ancestor of the registered Claude's pid, it must not be in copy mode,
//     and nobody may have typed in an attached tmux client in the last minute (his half-typed words are never sent);
//   - idle: the main thread's last hook was Stop, a while ago; no worker running, waiting or queued; no open question or
//     permission card; ear.off absent (he is not at the terminal).
import fs from "node:fs";
import path from "node:path";
import {execFile} from "node:child_process";

export const COMPACT_TEXT = "/compact";
export const COMPACT_IDLE_MS = 10 * 1000;      // the board button: the last Stop at least this long ago
export const COMPACT_AUTO_IDLE_MS = 60 * 1000; // the setting: everything quiet at least this long
export const COMPACT_TYPED_MS = 60 * 1000;     // a key typed in an attached tmux client this recently: never send
export const COMPACT_GAP_MS = 2 * 60 * 1000;   // two compacts from the bridge at least this far apart
const LIVE_WORKER = new Set(["running", "waiting", "queued"]);

// SessionStart's env: {socket, pane} when Claude runs inside tmux, else null. $TMUX is "<socket>,<server pid>,<session>".
export function tmuxTargetOf(env = process.env) {
  const t = String(env.TMUX || ""), pane = String(env.TMUX_PANE || "");
  if (!t || !pane) return null;
  const target = {socket: t.split(",")[0], pane};
  return validTarget(target) ? target : null;
}
export const validTarget = t => !!t && typeof t === "object" && typeof t.socket === "string" && typeof t.pane === "string" &&
  path.isAbsolute(t.socket) && t.socket.length <= 300 && !/[\0\n]/.test(t.socket) && /^%\d{1,6}$/.test(t.pane);

// The tmux binary: BRIDGE_TMUX, else the usual places (a launch agent's PATH has no Homebrew), else PATH. "" when none.
export function findTmux(env = process.env, exists = p => { try { return fs.statSync(p).isFile(); } catch { return false; } }) {
  if (env.BRIDGE_TMUX) return exists(env.BRIDGE_TMUX) ? env.BRIDGE_TMUX : "";
  const dirs = ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", ...String(env.PATH || "").split(":").filter(Boolean)];
  for (const d of dirs) { const p = path.join(d, "tmux"); if (exists(p)) return p; }
  return "";
}

const n = (k, one, many) => `${k} ${k === 1 ? one : many}`;
// Why the main Claude cannot be compacted right now, in his words ([] = it can). auto: the setting's stricter wait.
export function compactBlockers({session, hook, now = Date.now(), agents = [], todos = [], asks = 0, earOff = false, auto = false, idleMs = auto ? COMPACT_AUTO_IDLE_MS : COMPACT_IDLE_MS}) {
  if (!session) return ["No main Claude session is registered."];
  const out = [];
  const h = hook && hook.session === session.id ? hook : null;
  if (!h || h.event !== "Stop") out.push("Claude is in the middle of a turn.");
  else if (now - h.at < idleMs) out.push("Claude just finished a turn; try again in a few seconds.");
  const workers = agents.filter(a => !a.task && LIVE_WORKER.has(a.state)).length;
  if (workers) out.push(n(workers, "worker is", "workers are") + " still running.");
  const qs = todos.filter(t => t.source === "question" && !t.done).length;
  if (qs) out.push(n(qs, "question is", "questions are") + " waiting for you.");
  if (asks) out.push(n(asks, "card is", "cards are") + " waiting for an answer.");
  if (earOff) out.push("You are at the terminal (ear.off is set).");
  return out;
}

// The setting "Compact when all work is finished": compact once after work, not on every quiet minute. Work = a worker
// finished after the last compact, and the main thread has had a turn since (it read the worker's report).
export function autoCompactDue({session, hook, agents = [], lastCompactAt = 0, now = Date.now(), gapMs = COMPACT_GAP_MS}) {
  if (!session || !hook || hook.session !== session.id) return false;
  if (now - lastCompactAt < gapMs) return false;
  const finished = agents.filter(a => !a.task && ["done", "failed", "stopped"].includes(a.state)).map(a => +a.finishedAt || +a.endedAt || +a.stateAt || 0);
  const last = Math.max(0, ...finished);
  return last > lastCompactAt && hook.at > last;
}

// run(file, args) -> Promise<stdout>: the one way out (tests pass a fake). ppidOf(pid) -> Promise<number>.
export const execRun = (file, args) => new Promise((res, rej) => execFile(file, args, {timeout: 5000}, (err, out) => err ? rej(err) : res(String(out))));
export const psParent = async pid => +(await execRun("/bin/ps", ["-o", "ppid=", "-p", String(pid)])).trim() || 0;
async function isAncestor(anc, pid, ppidOf) {
  for (let p = pid, i = 0; p > 1 && i < 30; i++) { if (p === anc) return true; try { p = await ppidOf(p); } catch { return false; } }
  return false;
}
const sleep = ms => new Promise(r => setTimeout(r, ms));

// The pane checks every send makes (story #357: Compact, Clear, the wake line and Restart share them): the pane exists
// and holds the registered Claude. Answers {ok: true, S, inMode, start} or {ok: false, why}; start is the pane's start
// command (Restart reads it).
async function paneCheck({tmux, target, claudePid, run, ppidOf}) {
  if (!tmux) return {ok: false, why: "tmux is not installed."};
  if (!validTarget(target)) return {ok: false, why: "Claude is not running inside tmux."};
  const S = ["-S", target.socket];
  let line;
  try { line = (await run(tmux, [...S, "display-message", "-p", "-t", target.pane, "#{pane_pid} #{pane_in_mode} #{pane_dead} #{pane_start_command}"])).replace(/\n+$/, ""); }
  catch { return {ok: false, why: "Claude's tmux pane is gone."}; }
  const m = /^(\S+)\s+(\S+)\s+(\S+)\s?(.*)$/s.exec(line.trim()) || [];
  const [panePid, inMode, dead] = [m[1], m[2], m[3]].map(Number);
  if (!(panePid > 0) || dead) return {ok: false, why: "Claude's tmux pane is gone."};
  if (!(claudePid > 0) || !(await isAncestor(panePid, claudePid, ppidOf))) return {ok: false, why: "Claude is not running in the tmux pane it started in."};
  return {ok: true, S, inMode: !!inMode, start: String(m[4] || "")};
}

// Check the pane once more and type text + Return (/compact, /clear, the wake line). Answers {ok: true} or {ok: false, why}.
// Never into copy mode, never over a key typed in an attached tmux client in the last minute (his half-typed words).
export async function sendKeys({text, tmux, target, claudePid, run = execRun, ppidOf = psParent, now = Date.now(), pauseMs = 300}) {
  const p = await paneCheck({tmux, target, claudePid, run, ppidOf});
  if (!p.ok) return p;
  if (p.inMode) return {ok: false, why: "The tmux pane is in copy mode; leave it (q) first."};
  let typed = 0;
  try { typed = Math.max(0, ...(await run(tmux, [...p.S, "list-clients", "-F", "#{client_activity}"])).split("\n").map(Number).filter(x => x > 0)) * 1000; } catch { /* no clients: nobody is typing */ }
  if (typed && now - typed < COMPACT_TYPED_MS) return {ok: false, why: "Someone typed in Claude's terminal in the last minute."};
  try {
    await run(tmux, [...p.S, "send-keys", "-t", target.pane, "-l", String(text)]);
    await sleep(pauseMs); // the slash menu opens; Return then runs the one it shows
    await run(tmux, [...p.S, "send-keys", "-t", target.pane, "Enter"]);
  } catch (err) { return {ok: false, why: "tmux refused: " + String((err && err.message) || err).slice(0, 200)}; }
  return {ok: true};
}
export const sendCompact = o => sendKeys({...o, text: COMPACT_TEXT});
export const CLEAR_TEXT = "/clear";
export const sendClear = o => sendKeys({...o, text: CLEAR_TEXT});

// Restart (story #357): only a pane a Roundhouse launcher started (tools/tmux-launch.mjs: `exec env … claude …`), so the
// bridge never kills a shell or a Claude it did not start; then `respawn-pane -k` reruns that same command, with its
// env (CLAUDE_CONFIG_DIR: the profile) in its own start folder. A bare --resume or -r would open a picker nobody answers.
// The words of a sh command line as tools/tmux-launch.mjs quotes them ('…', '\'' inside, backslash escapes). Enough
// to read the launcher's own line back; anything stranger only ever makes Restart refuse.
export function shellWords(s) {
  const out = []; let w = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (/\s/.test(ch)) { if (w !== null) out.push(w); w = null; continue; }
    if (w === null) w = "";
    if (ch === "'") { const j = s.indexOf("'", i + 1); if (j < 0) return [...out, w + s.slice(i + 1)]; w += s.slice(i + 1, j); i = j; }
    else if (ch === "\\" && i + 1 < s.length) { w += s[++i]; }
    else w += ch;
  }
  if (w !== null) out.push(w);
  return out;
}
// claude's flags that take a value (its --help). One not listed here makes the word after it count as a start prompt,
// so an unknown flag only ever makes Restart refuse, never rerun a prompt.
const VALUE_FLAGS = new Set(["--model", "--fallback-model", "--settings", "--setting-sources", "--add-dir", "--permission-mode", "--permission-prompt-tool",
  "--allowedTools", "--allowed-tools", "--disallowedTools", "--disallowed-tools", "--tools", "--mcp-config", "--append-system-prompt", "--system-prompt",
  "--append-system-prompt-file", "--system-prompt-file", "--output-format", "--input-format", "--agents", "--agent", "--plugin-dir", "--betas", "--max-turns",
  "--max-budget-usd", "--json-schema", "--name"]);
export function launcherCommand(cmd) {
  const c = String(cmd || "").trim().replace(/^"(.*)"$/s, "$1");
  if (!/^exec env /.test(c)) return {ok: false, why: "Claude was not started by a Roundhouse launcher (bin/agent-console or bin/roundhouse-claude), so the bridge will not restart it."};
  const words = shellWords(c), at = words.indexOf("claude");
  if (at < 0) return {ok: false, why: "Claude was not started by a Roundhouse launcher (bin/agent-console or bin/roundhouse-claude), so the bridge will not restart it."};
  // The launch's own arguments come back on a restart (plan review 1): --continue or --resume would bring the old
  // conversation back, -p would run once and quit, and a start prompt would run again. Any of them: no Restart.
  const args = words.slice(at + 1);
  const bad = args.find(a => /^(-c|--continue|-r|--resume|-p|--print|--session-id|--fork-session|--from-pr|--teleport)(=|$)/.test(a));
  if (bad) return {ok: false, why: `Claude was started with ${bad.replace(/=.*/, "")}, so a restart would not start it fresh.`};
  // a word that is not a flag is a value only right after a flag known to take one (code review 1); any other is a prompt
  const prompt = args.findIndex((a, i) => !a.startsWith("-") && !(i > 0 && VALUE_FLAGS.has(args[i - 1])));
  if (prompt >= 0) return {ok: false, why: "Claude was started with a prompt, so a restart would run that prompt again."};
  return {ok: true};
}
export async function restartFacts({tmux, target, claudePid, run = execRun, ppidOf = psParent}) { // {ok} or {ok: false, why}: may it restart?
  const p = await paneCheck({tmux, target, claudePid, run, ppidOf});
  return p.ok ? launcherCommand(p.start) : p;
}
export async function sendRestart({tmux, target, claudePid, run = execRun, ppidOf = psParent}) {
  const f = await restartFacts({tmux, target, claudePid, run, ppidOf});
  if (!f.ok) return f;
  try { await run(tmux, ["-S", target.socket, "respawn-pane", "-k", "-t", target.pane]); }
  catch (err) { return {ok: false, why: "tmux refused: " + String((err && err.message) || err).slice(0, 200)}; }
  return {ok: true};
}
