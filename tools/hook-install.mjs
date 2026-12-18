#!/usr/bin/env node
// tools/hook-install.mjs (work-ready plan B3a, B3b): sets up tools/bridge-hook.mjs for a second Mac.
//   node tools/hook-install.mjs --profile generic --root ~/work [--root DIR…] [--cli PATH] [--state DIR] [--device NAME] [--stop-guard block|remind|off] [--force]
//        [--write [SETTINGS]]      also merge the hook entries into SETTINGS (default <this profile's config dir>/settings.json)
//   node tools/hook-install.mjs --uninstall [SETTINGS]   remove every entry that names bridge-hook.mjs, nothing else
// Writes <state>/hook.json (default: this profile's state folder, tools/bridge-target.mjs) and PRINTS the hook block. Without
// --write no settings file is read or edited. --write first copies the file to SETTINGS.bak-<date>, then ADDS entries
// beside every other hook (an entry already there is not added twice); --uninstall backs up the same way and removes only
// entries whose command names bridge-hook.mjs, so other hooks (rtk, plugins) stay byte for byte; when nothing else
// changed since the --write, it puts back the exact bytes of the backup that --write made. An existing hook.json is
// kept unless --force. `--profile home` writes no hook.json (its absence is the home profile) and prints the block.
// The generic profile answers questions with cards (AskUserQuestion), which takes the second PreToolUse entry, --wait.
// On a Mac with the home bridge's launch agent (com.roundhouse.bridge.home) a generic profile is refused for the folder the
// home hook reads, --force or not: the default state folder, unless homeHook() finds the home profile reads its own. There
// --uninstall, and a --write that would take out entries already there, are refused unless --force for the home profile's
// settings (any settings file when that profile is not known): those entries are the home Mac's live hook.
// --write takes out every bridge-hook.mjs entry first, whatever path it names (a checkout that moved), so one set runs.
// A "hooks" value that is not an object, or an event whose value is not a list, is refused, never replaced.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { HOOK, OURS, hookBlock, strip } from "./hook-entries.mjs";
import { configDir, resolveOrExit, LEGACY_STATE_NAME } from "./bridge-target.mjs";
import { HOME_LABELS, legacyOf, plistProgram } from "./legacy.mjs";
import { execFileSync } from "node:child_process";

const argv = process.argv.slice(2);
const flag = (name, dflt) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt; };
const all = name => argv.flatMap((a, i) => a === name && argv[i + 1] !== undefined ? [argv[i + 1]] : []);
const tilde = p => String(p).startsWith("~/") ? path.join(os.homedir(), String(p).slice(2)) : String(p);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const profile = flag("--profile", "");
const SETTINGS_DEFAULT = path.join(configDir(), "settings.json"); // this profile's (CLAUDE_CONFIG_DIR, else ~/.claude): bridge-target.mjs
const settingsArg = name => { const i = argv.indexOf(name); if (i < 0) return null; const v = argv[i + 1]; return path.resolve(tilde(v && !v.startsWith("--") ? v : SETTINGS_DEFAULT)); };
const stamp = () => new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").replace(".", "").replace("Z", ""); // to the ms: two runs a second apart never share a name
function readSettings(file) {
  if (!fs.existsSync(file)) return {raw: null, json: {}};
  const raw = fs.readFileSync(file, "utf8");
  try { const json = JSON.parse(raw); if (json && typeof json === "object" && !Array.isArray(json)) return {raw, json}; } catch {}
  console.error(`hook-install: ${file} is not a JSON object; nothing was changed.`); process.exit(5);
}
const modeOf = file => { try { return fs.statSync(file).mode & 0o777; } catch { return 0o600; } }; // a backup is as private as the file it copies (settings can hold keys in "env")
function backup(file, raw) { if (raw == null) return null; const b = `${file}.bak-${stamp()}`; fs.writeFileSync(b, raw, {flag: "wx", mode: modeOf(file)}); return b; }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const HOME_LABEL_HERE = HOME_LABELS.find(l => fs.existsSync(path.join(os.homedir(), "Library/LaunchAgents", l + ".plist"))) || ""; // the home Mac's launch agent, under its current or an old name
const HOME_MAC = !!HOME_LABEL_HERE;
const real = p => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
const sameDir = (a, b) => !!a && !!b && [a, legacyOf(a)].some(x => !!x && real(x) === real(b)); // a, or its old-name twin, is b
// Where the home Mac's hook really reads, {state, configDir}, or null when that is not known (then every guard assumes the
// worst: the default folder and any settings file). Known only when the home launch agent runs its bridge with --state-dir
// DIR and a Claude profile here (~/.claude or ~/.claude-*) names DIR as its hook state (settings.json "env".NR_HOOK_STATE,
// else bridge.json "state"): that profile is the home one, and its hook never reads another folder. A second profile on the
// same Mac may then own the default folder and its own settings file.
function homeHook() {
  if (!HOME_MAC) return null;
  const home = os.homedir(), plist = path.join(home, "Library/LaunchAgents", HOME_LABEL_HERE + ".plist");
  let text = ""; try { text = fs.readFileSync(plist, "utf8"); } catch { return null; }
  if (text.startsWith("bplist")) { try { text = execFileSync("/usr/bin/plutil", ["-convert", "xml1", "-o", "-", plist], {encoding: "utf8", stdio: ["ignore", "pipe", "ignore"]}); } catch { return null; } }
  const args = plistProgram(text), i = args.findIndex(a => a === "--state-dir" || a.startsWith("--state-dir="));
  const sd = i < 0 ? "" : args[i].startsWith("--state-dir=") ? args[i].slice(12) : args[i + 1] || "";
  if (!sd) return null; // a bridge on its default folder: the home hook may well read the default one
  const state = path.resolve(tilde(sd));
  const readJson = f => { try { const j = JSON.parse(fs.readFileSync(f, "utf8")); return j && typeof j === "object" ? j : {}; } catch { return {}; } };
  let dirs = []; try { dirs = fs.readdirSync(home).filter(n => /^\.claude(-.+)?$/.test(n)).map(n => path.join(home, n)); } catch {}
  for (const dir of dirs) {
    const env = readJson(path.join(dir, "settings.json")).env || {};
    const named = typeof env.NR_HOOK_STATE === "string" && env.NR_HOOK_STATE ? env.NR_HOOK_STATE : readJson(path.join(dir, "bridge.json")).state;
    if (typeof named === "string" && named && sameDir(path.resolve(tilde(named)), state)) return {state, configDir: dir};
  }
  return null;
}
const HOME_HOOK = homeHook();
// Is SETTINGS (a settings file) the home profile's, whose bridge-hook.mjs entries are the live hook? Unknown: yes.
const homeSettings = file => HOME_MAC && (!HOME_HOOK || real(path.dirname(file)) === real(HOME_HOOK.configDir));
const FORCE = argv.includes("--force");
if (argv.includes("--uninstall")) {
  const file = settingsArg("--uninstall");
  if (homeSettings(file) && !FORCE) { console.error(`hook-install: this Mac has the home bridge (${HOME_LABEL_HERE}); its bridge-hook.mjs entries in ${file} are the live hook. Nothing was changed (--force takes them out anyway).`); process.exit(3); }
  const {raw, json} = readSettings(file);
  const {out, removed} = strip(json);
  if (!removed) { console.log(`# ${file}: no bridge-hook.mjs entry; nothing changed`); process.exit(0); }
  // the backup --write made: when the file is that plus our entries and nothing else, its exact bytes come back
  const ours = fs.readdirSync(path.dirname(file)).filter(n => n.startsWith(path.basename(file) + ".bak-") && n.endsWith(".hook-install")).sort().reverse();
  const orig = ours.map(n => path.join(path.dirname(file), n)).find(b => { try { return same(JSON.parse(fs.readFileSync(b, "utf8")), out); } catch { return false; } });
  const b = backup(file, raw);
  fs.writeFileSync(file, orig ? fs.readFileSync(orig, "utf8") : JSON.stringify(out, null, 2) + "\n");
  console.log(`# removed ${removed} bridge-hook.mjs entr${removed === 1 ? "y" : "ies"} from ${file} (backup ${b}${orig ? "; restored the bytes of " + orig : ""})`);
  process.exit(0);
}
if (!["generic", "home"].includes(profile)) { console.error("hook-install: --profile generic (a second Mac) or --profile home"); process.exit(2); }
// the state folder: --state, else this profile's (bridge-target.mjs); a generic profile with neither is refused, never
// written into another profile's folder
const TARGET = resolveOrExit({state: flag("--state", null), need: profile === "generic" ? ["state"] : []}, {who: "hook-install"});
const STATE = TARGET.stateDir, LEGACY_STATE = path.join(os.homedir(), LEGACY_STATE_NAME);

const block = hookBlock(profile, HOOK);

if (profile === "generic") {
  const roots = all("--root").map(r => path.resolve(tilde(r)));
  if (!roots.length) { console.error("hook-install: --root DIR is required (the folders whose Claude sessions the chat may reach), e.g. --root ~/work"); process.exit(2); }
  for (const r of roots) if (!fs.existsSync(r)) { console.error(`hook-install: --root ${r} does not exist`); process.exit(2); }
  const cli = path.resolve(tilde(flag("--cli", path.resolve(HERE, "bridge.mjs"))));
  if (!fs.existsSync(cli)) { console.error(`hook-install: --cli ${cli} does not exist (the bridge launcher the session answers with, e.g. <repo>/tools/bridge.mjs)`); process.exit(2); }
  // --stop-guard: what the Stop hook does when the registered AI ends a turn with no watcher (default for generic: block while no watcher is alive, remind for owed rows; remind or off soften both: to-do #277)
  const stopGuard = flag("--stop-guard", "");
  if (stopGuard && !["block", "remind", "off"].includes(stopGuard)) { console.error(`hook-install: --stop-guard ${stopGuard}: use block, remind or off`); process.exit(2); }
  const hj = {profile: "generic", roots, cli, ...(flag("--device", "") ? {device: flag("--device", "")} : {}), ...(stopGuard ? {stopGuard} : {})};
  const file = path.join(STATE, "hook.json");
  // A generic hook.json in the folder the home hook reads turns its rules off at the next hook run (code review 2026-12-08).
  // Its bridge is the home launch agent (HOME_LABELS, tools/legacy.mjs): refuse that folder, which is the default one
  // unless homeHook() shows the home profile reads its own (a Mac with two Claude profiles).
  if (HOME_MAC && (HOME_HOOK ? sameDir(STATE, HOME_HOOK.state) || sameDir(HOME_HOOK.state, STATE) : STATE === LEGACY_STATE || STATE === legacyOf(LEGACY_STATE))) {
    console.error(`hook-install: this Mac has the home bridge (${HOME_LABEL_HERE}), whose hook reads ${file}; a generic profile there would switch the home rules off. Nothing was written. (--state DIR writes one elsewhere.)`);
    process.exit(3);
  }
  if (fs.existsSync(file) && !FORCE) {
    console.log(`# ${file} already exists and was kept (--force replaces it):\n${fs.readFileSync(file, "utf8").trim()}`);
  } else {
    fs.mkdirSync(STATE, {recursive: true});
    fs.writeFileSync(file, JSON.stringify(hj, null, 2) + "\n");
    console.log(`# wrote ${file}:\n${JSON.stringify(hj, null, 2)}`);
  }
} else console.log("# profile home: no hook.json (its absence is the home profile); nothing written");

const writeTo = settingsArg("--write");
if (writeTo) {
  const {raw, json} = readSettings(writeTo);
  const refuse = why => { console.error(`hook-install: ${writeTo}: ${why}; nothing was changed. Fix it by hand, then run again.`); process.exit(5); };
  if (json.hooks !== undefined && (!json.hooks || typeof json.hooks !== "object" || Array.isArray(json.hooks))) refuse(`"hooks" is not an object`);
  for (const ev of Object.keys(block.hooks)) if (json.hooks && json.hooks[ev] !== undefined && !Array.isArray(json.hooks[ev])) refuse(`"hooks"."${ev}" is not a list`);
  // every bridge-hook.mjs entry there (any path), and whether each one we register is among them as it is
  const theirs = Object.values(json.hooks || {}).flatMap(list => Array.isArray(list) ? list : []).flatMap(g => g && Array.isArray(g.hooks) ? g.hooks : []).filter(h => h && OURS.test(String(h.command || "")));
  const wanted = Object.entries(block.hooks).flatMap(([ev, groups]) => groups.map(g => [ev, g]));
  const has = ([ev, g]) => (json.hooks && json.hooks[ev] || []).some(x => x && (x.matcher || "") === (g.matcher || "") && Array.isArray(x.hooks) && x.hooks.some(h => h && h.command === g.hooks[0].command && h.timeout === g.hooks[0].timeout));
  const already = theirs.length === wanted.length && wanted.every(has);
  const {out: next, removed} = already ? {out: json, removed: 0} : strip(json);
  if (removed && homeSettings(writeTo) && !FORCE) { console.error(`hook-install: this Mac has the home bridge (${HOME_LABEL_HERE}); ${writeTo} already has ${removed} bridge-hook.mjs entr${removed === 1 ? "y" : "ies"} (the live hook), which --write would replace. Nothing was changed (--force replaces them).`); process.exit(3); }
  let added = 0;
  if (!already) {
    next.hooks = next.hooks || {};
    for (const [ev, g] of wanted) { (next.hooks[ev] = next.hooks[ev] || []).push(g); added++; }
  }
  if (already) console.log(`# ${writeTo} already has every entry; nothing changed`);
  else {
    const b = raw == null ? null : `${writeTo}.bak-${stamp()}.hook-install`;
    if (b) fs.writeFileSync(b, raw, {flag: "wx", mode: modeOf(writeTo)});
    fs.mkdirSync(path.dirname(writeTo), {recursive: true});
    fs.writeFileSync(writeTo, JSON.stringify(next, null, 2) + "\n");
    console.log(`# added ${added} entr${added === 1 ? "y" : "ies"} to ${writeTo}${removed ? ` in place of ${removed} older bridge-hook.mjs entr${removed === 1 ? "y" : "ies"}` : ""}${b ? " (backup " + b + "; --uninstall takes them out again)" : ""}; every other hook was kept`);
  }
  process.exit(0);
}

console.log(`
# Merge this into the "hooks" object of ${SETTINGS_DEFAULT} by hand, or run again with --write (it backs the file up first). Keep every other
# hook you have: add these entries beside them, do not replace an event's list.
${JSON.stringify(block, null, 2)}

# The hook talks to ${TARGET.url ? "the bridge on " + TARGET.url : "no bridge yet: this profile names none"} and keeps its state in ${STATE || "(none named)"}; both come from BRIDGE_URL and NR_HOOK_STATE in this profile's settings.json "env", else ${TARGET.profileFile} (tools/bridge-target.mjs).${STATE ? `
# At the terminal and not reading the chat? touch ${path.join(STATE, "ear.off")} (rm it to listen again).` : ""}`);
