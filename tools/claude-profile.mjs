#!/usr/bin/env node
// tools/claude-profile.mjs — show or set which Claude profile a bridge's Claude children use (bridge/claude-profile.mjs,
// to-do #2228). The bridge reads the setting at every start of a Claude child: no restart needed.
//   node tools/claude-profile.mjs --state <bridge state folder>                    what it uses now, or why it starts none
//   node tools/claude-profile.mjs --state <bridge state folder> --set <config dir>  write <state>/claude-profile.json
// Exit 0 when the bridge can start Claude children, 1 when it refuses, 2 on a usage error.
import {pathToFileURL} from "node:url";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {claudeProfile, claudeProfileText, writeProfileSetting} from "../bridge/claude-profile.mjs";

export function main(argv, {env = process.env, home = os.homedir(), out = s => console.log(s), err = s => console.error(s)} = {}) {
  const flag = n => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : ""; };
  const state = flag("--state"), set = flag("--set");
  if (!state || (argv.includes("--set") && !set)) { err("usage: node tools/claude-profile.mjs --state <bridge state folder> [--set <Claude config folder>]"); return 2; }
  const stateDir = path.resolve(state.replace(/^~(?=\/|$)/, home));
  if (!fs.existsSync(stateDir)) { err(`${stateDir} does not exist (the bridge's --state-dir)`); return 2; }
  if (set) {
    try { out("wrote " + writeProfileSetting(stateDir, set, home)); } catch (e) { err(e.message); return 2; }
  }
  // the bridge's own env is not this shell's: judge the setting alone, as a launch agent with no CLAUDE_CONFIG_DIR would
  const p = claudeProfile({env: {}, stateDir, home});
  out("Claude profile: " + claudeProfileText(p, home));
  if (!p.error && env.CLAUDE_CONFIG_DIR && p.dir && path.resolve(env.CLAUDE_CONFIG_DIR.replace(/^~(?=\/|$)/, home)) !== p.dir) out(`note: this shell's CLAUDE_CONFIG_DIR is ${env.CLAUDE_CONFIG_DIR}; a bridge started from it would refuse (two profiles set)`);
  return p.error ? 1 : 0;
}

if (process.argv[1] && pathToFileURL(fs.realpathSync(process.argv[1])).href === import.meta.url) process.exit(main(process.argv.slice(2)));
