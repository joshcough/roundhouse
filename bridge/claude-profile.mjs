// bridge/claude-profile.mjs — which Claude profile (config folder) the Claude children of this bridge use (to-do #2228,
// docs/plans/2026-12-22-claude-profile.md). Two profiles can share a Mac (work: ~/.claude, Claude Code's default; home:
// CLAUDE_CONFIG_DIR=~/.claude-home). A launch agent has no CLAUDE_CONFIG_DIR, so a bridge that passed its own env on
// started every `claude` under the default profile's login: the home board once showed the work account's spend (#2088).
// The rule, in one place:
//   - the setting: configDir in <state>/claude-profile.json (the install writes it; tools/claude-profile.mjs --set), or a
//     CLAUDE_CONFIG_DIR in the bridge's own env. Both set and different: refused. Read at every start: no restart needed.
//   - neither set: with more than one profile in use on this Mac, refused (never the default by guess); with one or none,
//     Claude Code's own default.
// Profiles in use are found by name only: ~/.claude when it is a folder, and each ~/.claude-<name> folder that holds
// settings.json or projects/. Nothing inside ~/.claude is opened.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {configDir} from "../tools/bridge-target.mjs";

export const PROFILE_FILE = "claude-profile.json";
export class ClaudeProfileError extends Error { constructor(m) { super(m); this.code = "CLAUDE_PROFILE"; } }

const isDir = p => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const exists = p => { try { fs.statSync(p); return true; } catch { return false; } };
const tilde = (p, home) => String(p).replace(/^~(?=\/|$)/, home);
const real = p => { try { return fs.realpathSync(p); } catch { return p; } }; // a symlinked folder is the same profile
const short = (p, home) => p === home || p.startsWith(home + "/") ? "~" + p.slice(home.length) : p;
export const defaultConfigDir = (home = os.homedir()) => configDir({env: {}, home}); // the resolver's own rule (tools/bridge-target.mjs)

/** The Claude profiles in use on this Mac, by folder name: ~/.claude, then ~/.claude-<name> with settings.json or projects/. */
export function profilesOnMac(home = os.homedir()) {
  const out = [];
  if (isDir(defaultConfigDir(home))) out.push(defaultConfigDir(home));
  let names = []; try { names = fs.readdirSync(home); } catch { names = []; }
  for (const n of names.sort()) {
    if (!/^\.claude-./.test(n)) continue;
    const d = path.join(home, n);
    if (isDir(d) && (exists(path.join(d, "settings.json")) || isDir(path.join(d, "projects")))) out.push(d);
  }
  return out;
}

/** The setting in <state>/claude-profile.json → {dir} ("" when there is none) or {error}. */
export function readProfileSetting(stateDir, home = os.homedir()) {
  if (!stateDir) return {dir: ""};
  const file = path.join(stateDir, PROFILE_FILE);
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch (err) { return err.code === "ENOENT" ? {dir: ""} : {error: `${file} could not be read (${err.code || err.message}), so this bridge starts no Claude.`}; }
  let j; try { j = JSON.parse(raw); } catch { return {error: `${file} is not valid JSON, so this bridge starts no Claude. Set it again: node tools/claude-profile.mjs --state ${stateDir} --set <config folder>`}; }
  const v = j && typeof j.configDir === "string" ? j.configDir.trim() : "";
  if (!v) return {error: `${file} names no configDir, so this bridge starts no Claude. Set it: node tools/claude-profile.mjs --state ${stateDir} --set <config folder>`};
  if (!path.isAbsolute(tilde(v, home))) return {error: `${file}: configDir must be a full path (got ${v}), so this bridge starts no Claude.`};
  return {dir: path.resolve(tilde(v, home))};
}

/** This bridge's profile → {dir, from: "setting"|"env"|"only"|"default"} (dir "" for Claude Code's own default) or {error}. */
export function claudeProfile({env = process.env, stateDir = "", home = os.homedir()} = {}) {
  const s = readProfileSetting(stateDir, home);
  if (s.error) return {error: s.error};
  const fromEnv = env.CLAUDE_CONFIG_DIR ? path.resolve(tilde(env.CLAUDE_CONFIG_DIR, home)) : "";
  if (fromEnv && s.dir && real(fromEnv) !== real(s.dir)) return {error: `This bridge has two Claude profiles set: ${short(s.dir, home)} (${path.join(stateDir, PROFILE_FILE)}) and ${short(fromEnv, home)} (CLAUDE_CONFIG_DIR in its environment), so it starts no Claude. Make them the same.`};
  const dir = s.dir || fromEnv;
  if (dir) return isDir(dir) ? {dir, from: s.dir ? "setting" : "env"} : {error: `This bridge's Claude profile ${short(dir, home)} is not a folder, so it starts no Claude.`};
  const all = profilesOnMac(home);
  if (all.length > 1) {
    const how = stateDir ? `node tools/claude-profile.mjs --state ${short(stateDir, home)} --set <config folder>` : "set CLAUDE_CONFIG_DIR";
    return {error: `This Mac has more than one Claude profile (${all.map(d => short(d, home)).join(", ")}) and this bridge has none set, so it starts no Claude: the default would use another profile's login. Set it: ${how}`};
  }
  // one profile and it is not the default folder (only ~/.claude-home, say): that one, never the empty default
  if (all.length === 1 && all[0] !== defaultConfigDir(home)) return {dir: all[0], from: "only"};
  return {dir: "", from: "default"};
}

/** True when the Mac has more than one profile: a login kept outside the profiles (the keychain item roundhouse-claude-oauth,
 *  one per Mac user) would then be some profile's account, not surely this bridge's, so it is not handed to a Claude child. */
export const sharedLoginUnsafe = (home = os.homedir()) => profilesOnMac(home).length > 1;

/** The env for a Claude child: `base` with CLAUDE_CONFIG_DIR set to this bridge's profile; throws ClaudeProfileError when refused.
 *  The default folder (~/.claude) is never passed as CLAUDE_CONFIG_DIR: Claude Code keys a named folder's login apart from the
 *  default's, so naming it would lose the default profile's login. */
export function claudeChildEnv(base, {env = base, stateDir = "", home = os.homedir()} = {}) {
  const p = claudeProfile({env, stateDir, home});
  if (p.error) throw new ClaudeProfileError(p.error);
  const out = {...base};
  if (p.dir && real(p.dir) !== real(defaultConfigDir(home))) out.CLAUDE_CONFIG_DIR = p.dir;
  else delete out.CLAUDE_CONFIG_DIR;
  return out;
}

/** One line for the bridge's banner and the doctor: which profile its Claude children use, or why none start. */
export function claudeProfileText(p, home = os.homedir()) {
  if (p.error) return "none: " + p.error;
  if (!p.dir) return "Claude Code's default (one profile on this Mac)";
  return short(p.dir, home) + (p.from === "setting" ? ` (${PROFILE_FILE})` : p.from === "only" ? " (the only profile on this Mac)" : " (CLAUDE_CONFIG_DIR)");
}

/** Write the setting (the install and tools/claude-profile.mjs). Returns the file's path. */
export function writeProfileSetting(stateDir, configDir, home = os.homedir()) {
  const dir = path.resolve(tilde(configDir, home));
  if (!isDir(dir)) throw new ClaudeProfileError(`${configDir} is not a folder`);
  fs.mkdirSync(stateDir, {recursive: true});
  const file = path.join(stateDir, PROFILE_FILE), tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({configDir: dir}, null, 2) + "\n");
  fs.renameSync(tmp, file);
  return file;
}
