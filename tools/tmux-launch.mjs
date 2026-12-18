// tools/tmux-launch.mjs: how bin/agent-console and bin/roundhouse-claude start claude (to-do #516, docs/compact.md).
// With tmux installed (and not turned off), claude runs inside `tmux new-session -A -s <name>`: the bridge can then type
// /compact for the board's Compact button. -A attaches to the session when it is already running, so running the
// launcher again (a new tab, after closing one) gets the same Claude back. Without tmux, turned off, or already inside
// tmux: claude runs directly, exactly as before.
import fs from "node:fs";
import path from "node:path";

// mode: "off" | "on" | "" (the default: on when tmux is installed) | a session name (on, with that name).
export const tmuxMode = raw => {
  const v = String(raw == null ? "" : raw).trim();
  if (/^(off|no|0|false)$/i.test(v)) return {on: false};
  if (v === "" || /^(on|yes|1|true|auto)$/i.test(v)) return {on: true, name: ""};
  return {on: true, name: sessionName(v)};
};
// tmux session names: no "." or ":" (tmux reads them as window and pane parts).
export const sessionName = s => String(s || "").replace(/[^\w-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "claude";
// The plain launcher's default name, from CLAUDE_CONFIG_DIR: ~/.claude-home -> claude-home, none or ~/.claude -> claude.
export const nameForConfig = dir => { const b = dir ? path.basename(String(dir)).replace(/^\./, "") : ""; return sessionName(b || "claude"); };

export function findOnPath(bin, env = process.env, exists = p => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } }) {
  for (const d of String(env.PATH || "").split(":").filter(Boolean)) { const p = path.join(d, bin); if (exists(p)) return p; }
  return "";
}
// The tmux to use: ROUNDHOUSE_TMUX_BIN (a path, or "none": tests and drills), else tmux on PATH, else "".
export const tmuxBin = (env = process.env) => env.ROUNDHOUSE_TMUX_BIN ? (env.ROUNDHOUSE_TMUX_BIN === "none" ? "" : env.ROUNDHOUSE_TMUX_BIN) : findOnPath("tmux", env);
const q = s => (/^[\w@%+=:,./-]+$/.test(s) ? s : `'${String(s).replace(/'/g, `'\\''`)}'`);

// What to run: {file, args, tmux: bool, why}. env: the caller's environment (TMUX says it is already inside tmux).
// setEnv: variables claude needs that tmux would not pass (an existing tmux server keeps its own environment).
// unsetEnv: variables the command must not see: a tmux server started by another profile holds its own copy and every new
// session inherits it, so a variable the caller does not have is cleared inside the command (`env -u`), never in the server.
export function launchPlan({env = process.env, tmux = tmuxBin(env), mode = "", name, dir, args = [], setEnv = {}, unsetEnv = ["CLAUDE_CONFIG_DIR"]}) {
  const m = tmuxMode(mode), direct = why => ({file: "claude", args, tmux: false, why});
  if (!m.on) return direct("tmux is turned off");
  if (!tmux) return direct("tmux is not installed");
  if (env.TMUX) return direct("already inside tmux");
  const vars = {PATH: env.PATH || "/usr/bin:/bin", ...setEnv};
  const unset = unsetEnv.filter(k => !(k in vars)).flatMap(k => ["-u", k]);
  const cmd = ["exec", "env", ...unset, ...Object.entries(vars).map(([k, v]) => `${k}=${v}`), "claude", ...args].map(q).join(" ");
  return {file: tmux, args: ["new-session", "-A", "-s", m.name || sessionName(name), ...(dir ? ["-c", dir] : []), cmd], tmux: true, why: "inside tmux session " + (m.name || sessionName(name))};
}
