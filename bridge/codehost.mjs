// bridge/codehost.mjs: the bridge's code host (story #175, docs/plans/2026-12-16-code-host.md): GitHub or GitLab, one
// setting per bridge, chosen in the board's Settings > General. The watchers, their settings and the add-ons offer only
// what works with it (bridge/watchers.mjs `hosts`, bridge/addons.mjs manifest `hosts`).
// <state>/code-host.json {"host": "github" | "gitlab", "back"?: {<host>: {<watcher id>: <its on before>}}} (mode 600).
// back: what a change turned on when it left <host>, as it was before; changing back to <host> puts it back as it
// was (a host tried and left again leaves nothing on). No file: "gitlab" when the Changes watcher in
// watchers.json is already set to GitLab (a bridge set up for GitLab before this setting existed), else "github".
// A file that does not parse or names no known host is read as that same guess, with `bad` saying so.
// Pure: node:fs and node:path only.
import fs from "node:fs";
import path from "node:path";

export const CODE_HOST_FILE = "code-host.json";
export const CODE_HOST_BODY_MAX = 1024;
// cli: the command each host's watchers use, with its own stored login (no token is kept by the bridge).
export const CODE_HOSTS = [
  {id: "github", label: "GitHub", cli: "gh"},
  {id: "gitlab", label: "GitLab", cli: "glab"},
];
export const DEFAULT_CODE_HOST = "github";
export const codeHostOf = id => CODE_HOSTS.find(h => h.id === id) || null;
export const codeHostLabel = id => (codeHostOf(id) || {label: String(id)}).label;
const fail = (code, message) => Object.assign(new Error(message), {code});

// A host id from a request: one of CODE_HOSTS, or a 400.
export function codeHostCheck(v) {
  if (typeof v !== "string" || !codeHostOf(v)) throw fail(400, "host is " + CODE_HOSTS.map(h => JSON.stringify(h.id)).join(" or "));
  return v;
}

// The guess with no file: the Changes watcher's own forge, when it is GitLab.
function guess(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, "watchers.json"), "utf8"));
    if (j && j.changes && j.changes.forge === "gitlab") return {host: "gitlab", from: "guess"};
  } catch { /* none */ }
  return {host: DEFAULT_CODE_HOST, from: "default"};
}

// → {host, from: "file" | "guess" | "default", bad?}
export function codeHostLoad(dir) {
  let raw; try { raw = fs.readFileSync(path.join(dir, CODE_HOST_FILE), "utf8"); } catch { return guess(dir); }
  try {
    const j = JSON.parse(raw);
    if (j && typeof j === "object" && codeHostOf(j.host)) return {host: j.host, from: "file", ...(backOf(j.back) ? {back: backOf(j.back)} : {})};
  } catch { /* below */ }
  return {...guess(dir), bad: CODE_HOST_FILE + " does not name GitHub or GitLab; using " + codeHostLabel(guess(dir).host) + " until it is changed here"};
}

function backOf(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) return null;
  const out = {};
  for (const [h, m] of Object.entries(b)) {
    if (!codeHostOf(h) || !m || typeof m !== "object" || Array.isArray(m)) continue;
    const e = Object.fromEntries(Object.entries(m).filter(([id, v]) => /^[a-z0-9][a-z0-9._-]{0,39}$/.test(id) && typeof v === "boolean"));
    if (Object.keys(e).length) out[h] = e;
  }
  return Object.keys(out).length ? out : null;
}

export function codeHostSave(dir, host, back = null) {
  codeHostCheck(host);
  fs.mkdirSync(dir, {recursive: true});
  const f = path.join(dir, CODE_HOST_FILE), tmp = f + "." + process.pid + ".tmp";
  const b = backOf(back);
  fs.writeFileSync(tmp, JSON.stringify({host, ...(b ? {back: b} : {})}) + "\n", {mode: 0o600});
  fs.renameSync(tmp, f);
}

// GET /v1/code-host's body (both boards; editable: the Mac's keyed board).
export function codeHostView(c, editable) {
  return {host: c.host, label: codeHostLabel(c.host), from: c.from, hosts: CODE_HOSTS.map(({id, label}) => ({id, label})), editable: !!editable, ...(c.bad ? {bad: c.bad} : {})};
}
