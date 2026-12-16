// bridge/tabs.mjs: the board's hidden tabs (to-do #1007): a lane he never uses (Jira at home, say) taken off the lane
// bar, per bridge, so every board on it (the Mac's, the app's, a phone's) leaves it out. Hidden from a lane's ⋯ menu
// ("Hide this tab"), shown again from Settings > General > Hidden tabs. Served on GET /v1/watchers as host.hiddenTabs
// (the boards already poll it); changed with POST /v1/board/tabs {hidden: [slug, ...]} (the whole list), his own tap only.
// <state>/board-tabs.json {"hidden": [slug, ...]} (mode 600). A file that does not parse, or a slug this bridge does
// not know: left out (never a lane that cannot be shown again).
// Pure: node:fs and node:path only.
import fs from "node:fs";
import path from "node:path";

export const TABS_FILE = "board-tabs.json";
export const TABS_BODY_MAX = 1024;
// The board's lanes (board/src/Component/Lanes.purs laneSlug), in its order.
export const TAB_SLUGS = ["chat", "agents", "todos", "mrs", "plan", "jira"];
const fail = (code, message) => Object.assign(new Error(message), {code});
const canon = xs => TAB_SLUGS.filter(s => xs.includes(s));

// → the hidden slugs, in TAB_SLUGS order (none: no file, or a file that does not parse)
export function tabsLoad(dir) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(dir, TABS_FILE), "utf8"));
    if (j && Array.isArray(j.hidden)) return canon(j.hidden.filter(x => typeof x === "string"));
  } catch { /* none yet */ }
  return [];
}

export function tabsSave(dir, hidden) {
  fs.mkdirSync(dir, {recursive: true});
  const file = path.join(dir, TABS_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify({hidden}) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
}

// A change {hidden: [slug, ...]} → the new list, or an error with its status. `plan`: whether this bridge has the Plan
// lane (its code host can fill it); without it, at least one of the other lanes must stay, so hiding the last tab the
// board would show is refused here as on the board.
export function tabsChange(body, {plan = true} = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Array.isArray(body.hidden)) throw fail(400, "a change is {hidden: [tab, ...]}");
  const bad = body.hidden.find(x => typeof x !== "string" || !TAB_SLUGS.includes(x));
  if (bad !== undefined) throw fail(400, "no such tab: " + JSON.stringify(String(bad).slice(0, 40)) + " (" + TAB_SLUGS.join(", ") + ")");
  const hidden = canon(body.hidden);
  const shown = TAB_SLUGS.filter(s => (plan || s !== "plan") && !hidden.includes(s));
  if (!shown.length) throw fail(409, "at least one tab stays: show another before you hide this one");
  return hidden;
}
