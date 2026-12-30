// tools/install-lib.mjs: the pure parts of tools/install-agent-console.mjs (unit-tested in tests/install-agent-console.test.mjs):
// port, label and state-folder picks, the settings.json merge and its exact undo, a line diff. No file or network here.
import path from "node:path";
import { hookBlock, hookCommand, strip } from "./hook-entries.mjs";
import { HOME_LABEL, HOME_LABELS, isHomeLabel, currentLabel, legacyLabelOf, legacyOf } from "./legacy.mjs";

// The port a new install takes: the one an app on the same Mac looks at by itself (ThisMac.port in swift/Sources/BridgeChat/ThisMac.swift;
// a test holds the two together). Not 8787, which every bridge had before: there can be somebody else's on a Mac, so no app looks there.
export const APP_PORT = 8788, LAST_PORT = 8799;
export const DEFAULT_LABEL = "com.roundhouse.bridge";
export { HOME_LABEL, HOME_LABELS, isHomeLabel, currentLabel, legacyLabelOf }; // the home Mac's bridge (its current and old names): never ours, never touched

// The first port in APP_PORT..LAST_PORT that nothing listens on and no other launch agent names. busy and reserved are Sets.
export function pickPort(busy, reserved = new Set()) {
  for (let p = APP_PORT; p <= LAST_PORT; p++) if (!busy.has(p) && !reserved.has(p)) return p;
  return null;
}

// The port of this run: the one that was asked for, else the one an earlier install has (it is never moved), else a free one.
export async function choosePort({given, installed, listening, reserved = new Set()}) {
  if (given || installed) return +(given || installed);
  const busy = new Set();
  for (let p = APP_PORT; p <= LAST_PORT; p++) if (!reserved.has(p) && await listening(p)) busy.add(p);
  return pickPort(busy, reserved);
}

// What the installer says at its end about the apps on this Mac.
export const appsLine = port => port === APP_PORT ? "nothing to type: in an app on this Mac, open Settings, AI and press \"Use this Mac\""
  : `an app on this Mac looks at port ${APP_PORT} by itself, and this one is on ${port}: in the app open Settings, AI, "Another Mac, or another address" and type http://127.0.0.1:${port}`;

// com.roundhouse.bridge when nothing has that label, else com.roundhouse.bridge.<port>, else .<port>-2 ... taken is a Set of labels.
export function pickLabel(port, taken) {
  if (!taken.has(DEFAULT_LABEL)) return DEFAULT_LABEL;
  for (let i = 1; i < 100; i++) { const l = `${DEFAULT_LABEL}.${port}${i > 1 ? "-" + i : ""}`; if (!taken.has(l)) return l; }
  return null;
}

// ~/.roundhouse-bridge for APP_PORT when that folder is not there yet, else ~/.roundhouse-bridge-<port> (-2, -3 ... when
// that one is there too): never a folder another bridge already keeps its chat in. A folder still under its old name
// (tools/legacy.mjs) counts as there. exists(dir) -> bool.
export function pickState(home, port, exists) {
  const base = path.join(home, ".roundhouse-bridge");
  const taken = d => exists(d) || exists(legacyOf(d));
  if (port === APP_PORT && !taken(base)) return base;
  for (let i = 1; i < 100; i++) { const d = `${base}-${port}${i > 1 ? "-" + i : ""}`; if (!taken(d)) return d; }
  return null;
}

// token (optional): the bridge's --token; the hook, watcher and CLI read it as BRIDGE_TOKEN (tools/bridge-target.mjs)
export function envBlock(port, state, token = "") {
  return {BRIDGE_URL: `http://127.0.0.1:${port}`, BRIDGE_PORT: String(port), NR_HOOK_STATE: state, TERM_SEEN: path.join(state, "term-seen-ai"), ...(token ? {BRIDGE_TOKEN: token} : {})};
}

const isObj = v => v && typeof v === "object" && !Array.isArray(v);
const clone = v => JSON.parse(JSON.stringify(v));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Why settings.json cannot be merged safely, or "" when it can. Never "fixed" by replacing a value.
export function settingsProblem(json) {
  if (!isObj(json)) return "it is not a JSON object";
  if (json.hooks !== undefined && !isObj(json.hooks)) return `"hooks" is not an object`;
  for (const [ev, v] of Object.entries(json.hooks || {})) if (!Array.isArray(v)) return `"hooks"."${ev}" is not a list`;
  if (json.env !== undefined && !isObj(json.env)) return `"env" is not an object`;
  return "";
}

const allHooks = json => Object.entries(json.hooks || {}).flatMap(([ev, list]) => (Array.isArray(list) ? list : []).flatMap(g => g && Array.isArray(g.hooks) ? g.hooks.filter(Boolean).map(h => ({ev, matcher: g.matcher, hook: h})) : []));

// settings.json with our hook entries (beside every other hook) and env keys. Any other bridge-hook.mjs entry (a checkout
// that moved, an earlier hook-install) is taken out, so one set runs; it is listed in `replaced` so the undo can put it back.
// prev: the record of an earlier run, whose `before` values are kept (a re-run must not record our own values as "before").
// Returns {next, record, changed}: record = {hookCommands, replaced, env: {K: {had, before, value}}}.
export function mergeSettings(json, {hook, port, state, token = ""}, prev = null) {
  const block = hookBlock("generic", hook), env = envBlock(port, state, token), cmd = hookCommand(hook);
  const ourCmds = [cmd, cmd + " --wait", cmd + " --retry-cards", cmd + " --ear-guard"];
  const wanted = Object.entries(block.hooks).flatMap(([ev, groups]) => groups.map(g => [ev, g]));
  const present = ([ev, g]) => ((json.hooks || {})[ev] || []).some(x => x && (x.matcher || "") === (g.matcher || "") && Array.isArray(x.hooks) && x.hooks.some(h => h && same(h, g.hooks[0])));
  const foreign = allHooks(json).filter(({hook: h}) => /bridge-hook\.mjs/.test(String(h.command || "")));
  const mineBefore = !!(prev && Array.isArray(prev.hookCommands) && prev.hookCommands.length);
  const hooksDone = foreign.length === wanted.length && wanted.every(present);
  let next = clone(json), replaced = [];
  if (!hooksDone) {
    // with no earlier record every entry taken out was someone else's (even one naming this very path); after our own run,
    // entries with our commands are the ones we added
    replaced = foreign.filter(({hook: h}) => !mineBefore || !ourCmds.includes(h.command)).map(({ev, matcher, hook: h}) => ({ev, ...(matcher !== undefined ? {matcher} : {}), hook: h}));
    next = strip(json).out;
    next.hooks = next.hooks || {};
    for (const [ev, g] of wanted) (next.hooks[ev] = next.hooks[ev] || []).push(clone(g));
  }
  const envRec = {};
  for (const [k, v] of Object.entries(env)) {
    const had = !!isObj(json.env) && Object.prototype.hasOwnProperty.call(json.env, k), before = had ? json.env[k] : null;
    const old = prev && prev.env && prev.env[k];
    envRec[k] = old ? {...old, value: v} : {had, before, value: v};
    if (!had || before !== v) { next.env = isObj(next.env) ? next.env : {}; next.env[k] = v; }
  }
  const prevReplaced = prev && Array.isArray(prev.replaced) ? prev.replaced : [];
  // hookCommands: what the undo takes out. None when every entry was already there before any run of ours.
  const added = mineBefore ? [...new Set([...prev.hookCommands, ...(hooksDone ? [] : ourCmds)])] : hooksDone ? [] : ourCmds; // an older run's record gains a command added since (--retry-cards), so the undo takes it out too
  return {next, changed: !same(next, json), record: {hookCommands: added, replaced: [...prevReplaced, ...replaced], env: envRec}};
}

// The undo of mergeSettings: our hook entries out (exactly our commands), the entries they replaced back, and each env key
// whose value is still ours put back as it was (deleted when it was not there). A key someone changed since is kept and
// listed in `kept`. Returns {next, kept}.
export function unmergeSettings(json, record) {
  const cmds = new Set(record.hookCommands || []), kept = [];
  let next = strip(json, h => cmds.has(String(h.command || ""))).out;
  for (const r of record.replaced || []) {
    next.hooks = isObj(next.hooks) ? next.hooks : {};
    const list = next.hooks[r.ev] = Array.isArray(next.hooks[r.ev]) ? next.hooks[r.ev] : [];
    if (!list.some(g => g && Array.isArray(g.hooks) && g.hooks.some(h => same(h, r.hook)))) list.push({...(r.matcher !== undefined ? {matcher: r.matcher} : {}), hooks: [clone(r.hook)]});
  }
  for (const [k, e] of Object.entries(record.env || {})) {
    if (!isObj(next.env) || !Object.prototype.hasOwnProperty.call(next.env, k)) continue;
    if (next.env[k] !== e.value) { kept.push(k); continue; }
    if (e.had) next.env[k] = e.before; else delete next.env[k];
  }
  if (isObj(next.env) && !Object.keys(next.env).length && !Object.keys(record.env || {}).some(k => record.env[k].had)) delete next.env;
  return {next, kept};
}

// A unified-style line diff (- before, + after) with `context` lines around each change. "" when equal.
export function lineDiff(a, b, context = 2) {
  const x = a.split("\n"), y = b.split("\n"), n = x.length, m = y.length;
  const L = Array.from({length: n + 1}, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = x[i] === y[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const ops = []; let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && x[i] === y[j]) { ops.push([" ", x[i]]); i++; j++; }
    else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) { ops.push(["-", x[i]]); i++; }
    else { ops.push(["+", y[j]]); j++; }
  }
  if (!ops.some(o => o[0] !== " ")) return "";
  const show = ops.map((o, k) => o[0] !== " " || ops.slice(Math.max(0, k - context), k + context + 1).some(p => p[0] !== " "));
  const out = []; let gap = false;
  ops.forEach((o, k) => { if (show[k]) { if (gap) out.push("   ..."); gap = false; out.push(o[0] + " " + o[1]); } else gap = true; });
  return out.join("\n");
}

export const pretty = json => JSON.stringify(json, null, 2) + "\n";

// The ports named in a launch agent's arguments (launchctl print output, or a plist's text): "--port" then a number.
export function portsIn(text) {
  const out = new Set(), re = /--port(?:<\/string>)?\s*(?:<string>)?\s*(\d{2,5})\b/g; let m;
  while ((m = re.exec(String(text)))) out.add(+m[1]);
  return out;
}
