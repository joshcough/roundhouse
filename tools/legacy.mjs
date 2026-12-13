// tools/legacy.mjs: the names this project had before it was Roundhouse, and the one-time moves to the new ones. Every
// old name in the JS tools lives here (the shell tools spell theirs out beside their own move), so one test
// (tests/scrub.test.mjs) can allow exactly this file and the rest of the tree stays free of them.
//
//   state folders and files   ~/.night-roll-<x>          -> ~/.roundhouse-<x>          (migrateHome / stateOrLegacy; the peers file is only read)
//   launchd labels            com.nrchat.<x>, com.nightroll.<x> -> com.roundhouse.<x>     (currentLabel; moved only when ours: migratableLabel)
//   keychain service          nightroll-claude-oauth     -> roundhouse-claude-oauth     (TOKEN_SERVICE, LEGACY_TOKEN_SERVICE)
//   keeper log                ~/Library/Logs/nightroll-keeper.log -> roundhouse-keeper.log
// The rule everywhere: if the new name is missing and the old one exists, use or move the old one and say so once;
// if the new name exists, the old one is never looked at. Two things are never moved, because something still on the old
// code may be using them: a file shared between bridges (the peers file: SHARED_NAMES; it is read under its old name
// instead), and a launch agent under an old label whose plist runs some other checkout's code (another bridge on this
// Mac; see migratableLabel).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const NEW_PREFIX = ".roundhouse-", OLD_PREFIX = ".night-roll-";

// A launch agent that is some other bridge's, which the installers never touch: the home Mac's. The first is the current
// name; the others are what it was called (the installers' guard still has to see an old install).
export const HOME_LABEL = "com.roundhouse.bridge.home";
export const LEGACY_HOME_LABELS = ["com.nightroll.bridge", "com.nrchat.bridge.home"];
export const HOME_LABELS = [HOME_LABEL, ...LEGACY_HOME_LABELS];
export const isHomeLabel = l => HOME_LABELS.includes(l);

// com.nrchat.bridge.8789 -> com.roundhouse.bridge.8789; a label already current, a home label or a foreign one is returned as it is.
export function currentLabel(label) {
  const l = String(label || "");
  if (isHomeLabel(l)) return l;
  const m = /^com\.(?:nrchat|nightroll)\.(.+)$/.exec(l);
  return m ? "com.roundhouse." + m[1] : l;
}
export const isLegacyLabel = l => currentLabel(l) !== String(l || "");
// The label an earlier installer used for the current label (com.roundhouse.bridge.8789 -> com.nrchat.bridge.8789), or null for a label that has no old name.
// A name only: whether that agent is ours to move is migratableLabel's question.
export const legacyLabelOf = l => /^com\.roundhouse\.(?:bridge(?:\..+)?|changes(?:\..+)?)$/.test(String(l)) && !isHomeLabel(l) ? "com.nrchat." + String(l).slice("com.roundhouse.".length) : null;

// The <string> values of a plist's ProgramArguments (unescaped), or [] when it has none or cannot be read.
export function plistProgram(text) {
  const m = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(String(text || ""));
  if (!m) return [];
  const un = s => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  return [...m[1].matchAll(/<string>([^<]*)<\/string>/g)].map(x => un(x[1]));
}
const realish = (p, fsx) => { try { return fsx.realpathSync(p); } catch { return path.resolve(p); } };
// Does the launch agent plist at plistPath run `entry` (this checkout's own file)? One of its ProgramArguments must be that
// very file (symlinks resolved). An unreadable plist, or one that runs anything else, is not ours.
export function plistRuns(plistPath, entry, {fsx = fs} = {}) {
  let text; try { text = fsx.readFileSync(plistPath, "utf8"); } catch { return false; }
  const want = realish(entry, fsx);
  return plistProgram(text).some(a => path.isAbsolute(a) && realish(a, fsx) === want);
}
// The old label to move to `label`: {old, plist, ours}. ours is true only when that old agent's plist exists and runs
// `entry`, this checkout's own program. Anything else under the old name (com.nrchat.bridge is also the label another
// bridge on the same Mac may still run under, from its own checkout) is never booted out, removed or renamed.
export function migratableLabel(label, entry, {home = os.homedir(), fsx = fs} = {}) {
  const old = legacyLabelOf(label);
  if (!old) return null;
  const plist = path.join(home, "Library/LaunchAgents", old + ".plist");
  if (!fsx.existsSync(plist)) return null;
  return {old, plist, ours: plistRuns(plist, entry, {fsx})};
}

// The old twin of a path whose last part starts .roundhouse- (a state folder or the peers file), else null.
export function legacyOf(p) {
  const base = path.basename(String(p || ""));
  return base.startsWith(NEW_PREFIX) ? path.join(path.dirname(p), OLD_PREFIX + base.slice(NEW_PREFIX.length)) : null;
}
// The new twin of an old path (~/.night-roll-bridge-8789 -> ~/.roundhouse-bridge-8789), else null.
export function currentOf(p) {
  const base = path.basename(String(p || ""));
  return base.startsWith(OLD_PREFIX) ? path.join(path.dirname(p), NEW_PREFIX + base.slice(OLD_PREFIX.length)) : null;
}
// The path to read: p when it exists (or has no old twin), else its old twin when that exists, else p. Moves nothing.
export function stateOrLegacy(p, {exists = fs.existsSync} = {}) {
  if (exists(p)) return p;
  const old = legacyOf(p);
  return old && exists(old) ? old : p;
}
// Files more than one bridge reads (a peer on the old code still reads the old name): read under the old name when the
// new one is missing (stateOrLegacy), never moved.
export const SHARED_NAMES = [".roundhouse-peers.json"];
// Is the state folder `dir` (an old-name folder) in use by a launch agent running some other checkout's code? Looks at every
// ~/Library/LaunchAgents/*.plist whose program is not under `checkout` (this checkout's root): it uses `dir` when its
// ProgramArguments name it with --state-dir, or give a --jobs-dir inside it, or when it is a bridge (claude-bridge.mjs or
// bridge/server.mjs) with neither flag, whose default folder is ~/.night-roll-bridge. Returns the plist's file name, or "".
const BRIDGE_PROG = /(?:^|\/)(?:claude-bridge\.mjs|bridge\/server\.mjs)$/;
export function stateUsedByOther(dir, checkout, {home = os.homedir(), fsx = fs} = {}) {
  const want = realish(dir, fsx), root = realish(checkout, fsx);
  const abs = v => realish(String(v).replace(/^~(?=\/|$)/, home).replace(/^\$HOME(?=\/|$)/, home), fsx);
  let files; try { files = fsx.readdirSync(path.join(home, "Library/LaunchAgents")).filter(f => f.endsWith(".plist")); } catch { return ""; }
  for (const f of files) {
    let text; try { text = fsx.readFileSync(path.join(home, "Library/LaunchAgents", f), "utf8"); } catch { continue; }
    const args = plistProgram(text);
    if (args.some(a => path.isAbsolute(a) && (realish(a, fsx) + path.sep).startsWith(root + path.sep))) continue; // ours
    const val = name => { const i = args.findIndex(a => a === name || a.startsWith(name + "=")); return i < 0 ? null : args[i].startsWith(name + "=") ? args[i].slice(name.length + 1) : args[i + 1]; };
    const sd = val("--state-dir"), jd = val("--jobs-dir");
    if (sd != null && abs(sd) === want) return f;
    if (sd == null && jd != null && realish(path.dirname(abs(jd)), fsx) === want) return f;
    if (sd == null && jd == null && args.some(a => BRIDGE_PROG.test(a)) && realish(path.join(home, OLD_PREFIX + "bridge"), fsx) === want) return f;
  }
  return "";
}
// The message for a refused move, or "" when `old` may be moved.
export function refuseMove(old, checkout, opts) {
  const f = stateUsedByOther(old, checkout, opts);
  return f ? `${old} is in use by another bridge's launch agent (${f}), so it is not moved to the new name. Start this bridge with --state-dir <a folder of its own>.` : "";
}
const HERE = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

// Move the old twin of p to p when p is missing and the old one exists. Returns the message to show (once: the move itself
// is what makes the next call say nothing), or "". `say` gets it too when given. A failed move is reported, not thrown, and
// leaves the old one in place (stateOrLegacy then still finds it). A shared file (SHARED_NAMES) is never moved: "".
// An old folder some other checkout's launch agent uses is never moved: this throws (code STATE_IN_USE) so the caller refuses to start.
export function migrateState(p, opts = {}) {
  if (SHARED_NAMES.includes(path.basename(String(p || "")))) return "";
  const old = legacyOf(p), fsx = opts.fsx || fs;
  if (old && !fsx.existsSync(p) && fsx.existsSync(old)) {
    const why = refuseMove(old, opts.checkout || HERE, opts);
    if (why) throw Object.assign(new Error(why), {code: "STATE_IN_USE"});
  }
  return movePair(p, old, opts);
}
// The same for any pair: move `old` to `p` when p is missing and old exists.
export function movePair(p, old, {say = null, fsx = fs} = {}) {
  if (!old || fsx.existsSync(p) || !fsx.existsSync(old)) return "";
  let msg;
  try { fsx.renameSync(old, p); msg = `moved ${old} to ${p} (the name changed with the rename to Roundhouse)`; }
  catch (err) { msg = `could not move ${old} to ${p} (${err.message}); using ${old} as it is`; }
  if (say) say(msg);
  return msg;
}
// The same for a bridge's state folder given as it will be used, e.g. at the bridge's start.
export const migrateHome = (home = os.homedir(), names = [".roundhouse-bridge"], opts) => names.map(n => migrateState(path.join(home, n), opts)).filter(Boolean);

// The keychain item the keeper's token lives in. Reading tries the current one, then the old one.
export const TOKEN_SERVICE = "roundhouse-claude-oauth";
export const LEGACY_TOKEN_SERVICE = "nightroll-claude-oauth";
// The keeper's log (under ~/Library/Logs).
export const KEEPER_LOG = "roundhouse-keeper.log";
export const LEGACY_KEEPER_LOG = "nightroll-keeper.log";

// Say `msg` once per state folder for `key` (a marker file records that it was said); `say` is called only the first time.
export function sayOnce(stateDir, key, msg, say = m => console.error(m)) {
  try {
    const f = path.join(stateDir, ".legacy-said-" + key.replace(/[^\w.-]/g, "_"));
    if (fs.existsSync(f)) return false;
    fs.mkdirSync(stateDir, {recursive: true}); fs.writeFileSync(f, new Date().toISOString() + "\n");
  } catch { /* no state folder to write to: say it every time rather than never */ }
  say(msg);
  return true;
}

// node tools/legacy.mjs in-use <dir>: exit 0 (and say why) when another checkout's launch agent uses <dir>, 3 when none does (any other exit counts as in use); for the shell installers.
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname) && process.argv[2] === "in-use") {
  const why = refuseMove(process.argv[3], HERE);
  if (why) { console.error(why); process.exit(0); }
  process.exit(3);
}
