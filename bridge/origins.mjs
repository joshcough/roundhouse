// bridge/origins.mjs: what he set about where his messages come from (story #625): the names he gave his devices, and
// the apps whose messages he wants only in that app, not in the main chat. Per bridge, so every board on it (the Mac's,
// the iPhone's, the iPad's) shows the same. The bridge only keeps it; the words, the filter and what is left out are the
// board's (board/src/Component/Origins.purs). Served on GET /v1/watchers as host.origins (the boards already poll it);
// changed with POST /v1/board/origins, one change a call, his own tap only:
//   {device: <key>, name: "Desk Mac"}   ("" gives its own name back; key: views/origin.mjs deviceKey)
//   {app: "Tune Lab", only: true}     (false: in the main chat again)
// <state>/board-origins.json {"names": {<key>: name}, "only": [app name, ...]} (mode 600). A file that does not parse: nothing set.
// Pure: node:fs, node:path and views/origin.mjs.
import fs from "node:fs";
import path from "node:path";
import {cleanName, deviceKey} from "../views/origin.mjs";

export const ORIGINS_FILE = "board-origins.json";
export const ORIGINS_BODY_MAX = 1024, DEVICE_NAMES_MAX = 50, ONLY_APPS_MAX = 50, GIVEN_NAME_MAX = 40;
const fail = (code, message) => Object.assign(new Error(message), {code});
const isKey = k => typeof k === "string" && k !== "" && k !== "__proto__" && deviceKey(k) === k;

export function originsLoad(dir) {
  const out = {names: {}, only: []};
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, ORIGINS_FILE), "utf8"));
    if (j && j.names && typeof j.names === "object" && !Array.isArray(j.names))
      for (const [k, v] of Object.entries(j.names).slice(0, DEVICE_NAMES_MAX)) { const n = cleanName(v, GIVEN_NAME_MAX); if (isKey(k) && n) out.names[k] = n; }
    if (j && Array.isArray(j.only)) out.only = [...new Set(j.only.map(a => cleanName(a, 40)).filter(Boolean))].slice(0, ONLY_APPS_MAX);
  } catch { /* none yet */ }
  return out;
}

export function originsSave(dir, o) {
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, ORIGINS_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({names: o.names, only: o.only}) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
}

// One change on what is set → the new whole, or an error with its status.
export function originsChange(body, was) {
  const b = body && typeof body === "object" && !Array.isArray(body) ? body : {}, own = k => Object.hasOwn(b, k);
  if (own("device") && own("name") && !own("app")) {
    if (!isKey(b.device) || typeof b.name !== "string") throw fail(400, "a name is {device: key, name: words}");
    const name = cleanName(b.name, GIVEN_NAME_MAX), names = {...was.names};
    delete names[b.device];
    if (name) names[b.device] = name;
    if (Object.keys(names).length > DEVICE_NAMES_MAX) throw fail(409, `at most ${DEVICE_NAMES_MAX} devices have a name of their own`);
    return {...was, names};
  }
  if (own("app") && typeof b.only === "boolean" && !own("device")) {
    const app = cleanName(b.app, 40);
    if (!app) throw fail(400, "an app is named by its own name");
    const only = was.only.filter(a => a !== app);
    if (b.only) only.push(app);
    if (only.length > ONLY_APPS_MAX) throw fail(409, `at most ${ONLY_APPS_MAX} apps are left out of the chat`);
    return {...was, only};
  }
  throw fail(400, "a change is {device, name} or {app, only: true|false}");
}

// The notes that answer a message of an app he left out of the main chat: not counted on the icon (server.mjs pushBadge).
export function answersLeftOut(notes, msgs, only) {
  if (!only.length) return () => false;
  const out = new Set((msgs || []).filter(m => m && m.origin && only.includes(m.origin.appName)).map(m => m.id));
  return n => !!(n && n.replyTo && n.replyTo.kind === "msg" && out.has(n.replyTo.id));
}
