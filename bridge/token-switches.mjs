// bridge/token-switches.mjs — the token switches (story #194): parts of Roundhouse that cost tokens and can be turned
// off, per bridge, in <state>/token-switches.json. The bridge is the only writer (POST /v1/tokens/switches, from the
// Mac's board); the bridge (wake lines) and the hook (spawns, tools/token-gate.mjs) read the file on every use, so a
// change takes effect for the next job with no restart. No file, or one that does not parse: every switch at its
// default (today's behaviour). The work check is the `work` watcher's own on/off (bridge/watchers.mjs): listed here so
// the Tokens view shows it beside its part, changed through POST /v1/watchers/work.
import fs from "node:fs";
import path from "node:path";

export const TOKEN_SWITCHES_FILE = "token-switches.json";
export const TOKEN_SWITCHES_BODY_MAX = 2048;

// part: the part of the report it sits beside. loses: what turning it off gives up, in plain words. type bool, or
// choice (a whole number among choices; 0 = no limit).
export const TOKEN_SWITCHES = [
  {key: "wakeReady", part: "watchers", type: "bool", default: true, label: "Wake Claude when a to-do is ready",
    loses: "A to-do that waited on a pull request or a worker is not started by itself; you start it from the board."},
  {key: "wakeIdle", part: "watchers", type: "bool", default: true, label: "Wake Claude about idle or stalled work",
    loses: "Nobody tells Claude about its rows that nobody is on, or a worker that stopped moving; you see them on the board."},
  {key: "workCheck", part: "watchers", type: "bool", default: true, watcher: "work", label: "Work check every 10 minutes",
    loses: "Stuck jobs and agents are not marked on the Work list, and Claude is not told about them."},
  {key: "fableReviewers", part: "reviewers", type: "bool", default: true, label: "Fable for reviewers",
    loses: "Reviewers run on Opus instead of Fable: cheaper, but a weaker second opinion."},
  {key: "planReview", part: "reviewers", type: "bool", default: true, label: "Plan review",
    loses: "A plan is built without a second agent reading it first."},
  {key: "uiReview", part: "reviewers", type: "bool", default: true, label: "UI review",
    loses: "A changed screen is merged without a fresh agent using it as a first-time user."},
  {key: "reviewRounds", part: "reviewers", type: "choice", choices: [0, 1, 2, 3], default: 0, label: "Review rounds per job",
    loses: "After this many rounds of one kind of review in a job, no further review runs; the rest is left to you.",
    choiceText: {0: "No limit", 1: "1", 2: "2", 3: "3"}},
  {key: "extraHelpers", part: "workers", type: "bool", default: true, label: "Workers may start helpers",
    loses: "A worker does its research and planning itself instead of handing parts to more agents (reviewers still run)."},
];
const DEF = Object.fromEntries(TOKEN_SWITCHES.map(d => [d.key, d]));

const valueOk = (d, v) => d.type === "bool" ? typeof v === "boolean" : Number.isInteger(v) && d.choices.includes(v);

// The file -> {key: value} for the switches it sets right (others ignored). Never throws.
export function readTokenSwitches(stateDir) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(stateDir, TOKEN_SWITCHES_FILE), "utf8")); } catch { return {}; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return {};
  const out = {};
  for (const [k, v] of Object.entries(j)) if (DEF[k] && !DEF[k].watcher && valueOk(DEF[k], v)) out[k] = v;
  return out;
}
// Every switch's value now (the file, else its default). watcherOn: the work watcher's on/off, when known.
export function tokenSwitchValues(stateDir, {watcherOn = null} = {}) {
  const f = readTokenSwitches(stateDir), out = {};
  for (const d of TOKEN_SWITCHES) out[d.key] = d.watcher ? (watcherOn == null ? d.default : !!watcherOn) : d.key in f ? f[d.key] : d.default;
  return out;
}
// A change {key: value} -> {values (the file's new contents), changed} or {error, status}. A watcher switch is refused
// here (it is changed through its watcher).
export function tokenSwitchChange(stateDir, body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !Object.keys(body).length) return {error: "a change is {switch: value}", status: 400};
  const values = readTokenSwitches(stateDir), changed = [], now = tokenSwitchValues(stateDir);
  for (const [k, v] of Object.entries(body)) {
    const d = DEF[k];
    if (!d) return {error: "no such switch: " + String(k).slice(0, 40), status: 400};
    if (d.watcher) return {error: `${d.label} is the ${d.watcher} watcher: change it with POST /v1/watchers/${d.watcher}`, status: 409};
    if (!valueOk(d, v)) return {error: `${d.label}: ${d.type === "bool" ? "true or false" : "one of " + d.choices.join(", ")}`, status: 400};
    if (now[k] !== v) changed.push(k);
    values[k] = v;
  }
  for (const k of Object.keys(values)) if (values[k] === DEF[k].default) delete values[k]; // the file holds only what differs from the default
  return {values, changed};
}
export function writeTokenSwitches(stateDir, values) {
  fs.mkdirSync(stateDir, {recursive: true});
  const file = path.join(stateDir, TOKEN_SWITCHES_FILE), tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(values, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
}
// The switches as the board shows them.
export function tokenSwitchView(stateDir, opts = {}) {
  const v = tokenSwitchValues(stateDir, opts);
  return TOKEN_SWITCHES.map(d => ({key: d.key, part: d.part, type: d.type, label: d.label, loses: d.loses, value: v[d.key], on: d.type === "bool" ? v[d.key] === true : v[d.key] === 0, // on: nothing cut (a limit of 0 is no limit)
    ...(d.choices ? {choices: d.choices.map(c => ({value: c, text: d.choiceText[c]}))} : {}), ...(d.watcher ? {watcher: d.watcher} : {})}));
}
