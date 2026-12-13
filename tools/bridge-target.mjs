#!/usr/bin/env node
// tools/bridge-target.mjs: the ONE answer to "which bridge and which Claude profile is this process?" (convention audit
// A1, docs/plans/2026-12-12-convention-audit.md). Every tool that talks to a bridge, keeps bridge state or reads a Claude
// config folder asks this module; none keeps its own default. claude-skills' tools reach it through their
// tools/bridge-target.mjs (which finds this checkout); shell tools run it: `node tools/bridge-target.mjs --get url`.
//
// Two profiles can share one Mac (home: CLAUDE_CONFIG_DIR=~/.claude-home with its own bridge; work: ~/.claude with the
// default one). A tool of one profile must never reach the other's bridge, state folder or config folder, so:
//   config dir: $CLAUDE_CONFIG_DIR, else ~/.claude (Claude Code's own rule).
//   each value, first found wins:  explicit option (a tool's --url/--port/--state flag)
//                                  > the environment (BRIDGE_URL, else BRIDGE_PORT [+ BRIDGE_HOST]; NR_HOOK_STATE; BRIDGE_TOKEN)
//                                  > the profile file <config dir>/bridge.json  {"url", "state", "token"?}
//                                  > the default profile's own bridge (see LEGACY), only for the default profile
//   anything else: REFUSED (BridgeTargetError) with a message naming what to set. There is no fallback port.
// LEGACY: the default profile (no CLAUDE_CONFIG_DIR, or it is ~/.claude) has always meant the bridge on 127.0.0.1:8787
// with state ~/.roundhouse-bridge. It is used only when that state folder exists (a bridge was installed there) and
// nothing else names a different bridge or state; a second profile never gets it. BRIDGE_URL and BRIDGE_PORT that name
// different ports are refused, not picked between.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stateOrLegacy } from "./legacy.mjs";

export const LEGACY_PORT = 8787;
export const LEGACY_HOSTPORT = "127.0.0.1:" + LEGACY_PORT;
export const LEGACY_STATE_NAME = ".roundhouse-bridge";
export const PROFILE_FILE = "bridge.json";

export class BridgeTargetError extends Error {}

const tilde = (p, home) => String(p).startsWith("~/") ? path.join(home, String(p).slice(2)) : String(p);
const trimUrl = u => String(u).trim().replace(/\/+$/, "");
const portOf = u => { try { const x = new URL(u); return +(x.port || (x.protocol === "https:" ? 443 : 80)); } catch { return null; } };

// The Claude config folder of this process: $CLAUDE_CONFIG_DIR, else ~/.claude.
export function configDir({env = process.env, home = env.HOME || os.homedir()} = {}) {
  return path.resolve(env.CLAUDE_CONFIG_DIR ? tilde(env.CLAUDE_CONFIG_DIR, home) : path.join(home, ".claude"));
}
export const isDefaultProfile = ({env = process.env, home = env.HOME || os.homedir()} = {}) => configDir({env, home}) === path.resolve(home, ".claude");

function readProfileFile(file) {
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch (err) { if (err && err.code === "ENOENT") return null; throw new BridgeTargetError(`cannot read ${file}: ${err.message}`); }
  let j; try { j = JSON.parse(raw); } catch { throw new BridgeTargetError(`${file} is not JSON; fix it or delete it (nothing was sent anywhere)`); }
  if (!j || typeof j !== "object" || Array.isArray(j)) throw new BridgeTargetError(`${file} is not a JSON object`);
  for (const k of ["url", "state", "token"]) if (j[k] !== undefined && (typeof j[k] !== "string" || !j[k])) throw new BridgeTargetError(`${file}: "${k}" must be a non-empty string`);
  if (j.url && !portOf(j.url)) throw new BridgeTargetError(`${file}: "url" is not a URL: ${j.url}`);
  return j;
}

// → {url, port, hostport, stateDir, configDir, token, profileFile, source: {url, state}}. Values not found are null;
// a name in `need` ("url", "state") that is not found throws BridgeTargetError. opts: url, port, host, state, token
// (a tool's own flags), env, home (default env.HOME, so an env object given for a test or a child names its own home).
export function resolveBridge({env = process.env, home = env.HOME || os.homedir(), url = null, port = null, host = null, state = null, token = null, need = ["url"]} = {}) {
  const cfg = configDir({env, home}), def = isDefaultProfile({env, home});
  const profileFile = path.join(cfg, PROFILE_FILE);
  const file = readProfileFile(profileFile) || {};
  const hostOf = () => host || env.BRIDGE_HOST || "127.0.0.1";
  const h = x => x === "0.0.0.0" ? "127.0.0.1" : x;
  let u = null, us = null;
  if (url) { u = trimUrl(url); us = "option"; }
  else if (port) { u = `http://${h(hostOf())}:${+port}`; us = "option"; }
  else {
    if (env.BRIDGE_URL && env.BRIDGE_PORT && portOf(trimUrl(env.BRIDGE_URL)) !== +env.BRIDGE_PORT)
      throw new BridgeTargetError(`BRIDGE_URL (${env.BRIDGE_URL}) and BRIDGE_PORT (${env.BRIDGE_PORT}) name different bridges; fix this profile's settings.json env. Nothing was sent.`);
    if (env.BRIDGE_URL) { u = trimUrl(env.BRIDGE_URL); us = "env"; }
    else if (env.BRIDGE_PORT) { u = `http://${h(hostOf())}:${+env.BRIDGE_PORT}`; us = "env"; }
    else if (file.url) { u = trimUrl(file.url); us = "file"; }
  }
  if (u && !portOf(u)) throw new BridgeTargetError(`not a bridge URL: ${u}`);
  let s = null, ss = null;
  if (state) { s = path.resolve(tilde(state, home)); ss = "option"; }
  else if (env.NR_HOOK_STATE) { s = path.resolve(tilde(env.NR_HOOK_STATE, home)); ss = "env"; }
  else if (file.state) { s = path.resolve(tilde(file.state, home)); ss = "file"; }
  const defaultState = path.join(home, LEGACY_STATE_NAME), legacyUrl = "http://" + LEGACY_HOSTPORT;
  const legacyState = stateOrLegacy(defaultState); // a folder still under its old name (tools/legacy.mjs) is used as it is until the bridge moves it
  const legacyOk = def && fs.existsSync(legacyState) && (!u || portOf(u) === LEGACY_PORT && /\/\/(127\.0\.0\.1|localhost)(:|$)/.test(u)) && (!s || s === legacyState || s === defaultState);
  if (!u && legacyOk) { u = legacyUrl; us = "default profile"; }
  if (!s && legacyOk) { s = legacyState; ss = "default profile"; }
  const tok = token || env.BRIDGE_TOKEN || file.token || "";
  const where = def ? `the default profile (${cfg})` : `profile ${cfg} (CLAUDE_CONFIG_DIR)`;
  const fix = `set BRIDGE_URL and NR_HOOK_STATE in that profile's settings.json "env", or write ${profileFile} as {"url": "http://127.0.0.1:<port>", "state": "<bridge state folder>"}`;
  if (need.includes("url") && !u) throw new BridgeTargetError(`no bridge configured for ${where}: nothing names its bridge and there is no default to fall back to; ${fix}. Nothing was sent.`);
  if (need.includes("state") && !s) throw new BridgeTargetError(`no bridge state folder configured for ${where}; ${fix}. Nothing was written.`);
  return {url: u, port: u ? portOf(u) : null, hostport: u ? u.replace(/^https?:\/\//, "") : null, stateDir: s, configDir: cfg, token: tok, profileFile, source: {url: us, state: ss}};
}

// For tools whose only answer to "no bridge" is to stop: the target, or the message on stderr and exit(code).
export function resolveOrExit(opts = {}, {who = "bridge", code = 2} = {}) {
  try { return resolveBridge(opts); } catch (err) { if (!(err instanceof BridgeTargetError)) throw err; console.error(`${who}: ${err.message}`); process.exit(code); }
}

// <config dir>/bridge.json from what this process resolves now (url and state required), so launch agents and helpers
// started with only CLAUDE_CONFIG_DIR find the same bridge. A file already there that names something else is refused.
export function writeProfile(opts = {}) {
  const t = resolveBridge({...opts, need: ["url", "state"]});
  const want = {url: t.url, state: t.stateDir};
  const old = readProfileFile(t.profileFile);
  if (old && (old.url && trimUrl(old.url) !== want.url || old.state && path.resolve(tilde(old.state, opts.home || (opts.env || process.env).HOME || os.homedir())) !== want.state))
    throw new BridgeTargetError(`${t.profileFile} already names ${JSON.stringify(old)}; not replaced (delete it first if that is wrong)`);
  fs.mkdirSync(t.configDir, {recursive: true});
  fs.writeFileSync(t.profileFile, JSON.stringify({...(old || {}), ...want}, null, 2) + "\n");
  return t.profileFile;
}

// CLI for shell tools: node tools/bridge-target.mjs [--need url,state] --get url|port|hostport|state|config|token|json
// Prints the one value (json: the whole target) or, refused, the message on stderr and exit 2.
//   node tools/bridge-target.mjs --write-profile    writes <config dir>/bridge.json (writeProfile)
if (process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))) { // realpath: /var is /private/var
  const a = process.argv.slice(2), f = (n, d) => { const i = a.indexOf(n); return i >= 0 && a[i + 1] !== undefined ? a[i + 1] : d; };
  if (a.includes("--write-profile")) {
    try { console.log("wrote " + writeProfile()); process.exit(0); } catch (err) { if (!(err instanceof BridgeTargetError)) throw err; console.error("bridge-target: " + err.message); process.exit(2); }
  }
  const get = f("--get", "json");
  const keys = {url: "url", port: "port", hostport: "hostport", state: "stateDir", config: "configDir", token: "token"};
  if (get !== "json" && !keys[get]) { console.error("usage: bridge-target.mjs [--need url,state] --get url|port|hostport|state|config|token|json"); process.exit(2); }
  const need = f("--need", get === "state" ? "state" : get === "config" || get === "token" ? "" : "url").split(",").filter(Boolean);
  const t = resolveOrExit({need}, {who: "bridge-target"});
  console.log(get === "json" ? JSON.stringify(t) : t[keys[get]] == null ? "" : String(t[keys[get]]));
}
