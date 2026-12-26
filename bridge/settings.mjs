// bridge/settings.mjs: the bridge's settings file (to-do #290, docs/phone-approvals.md "Bridge settings from the board or
// the app"). <state>/settings.json holds the settings he changes from the board's Settings sheet (Bridge) or from the
// app (signed with Face ID through the relay), so he never has to edit the launch agent or restart it by hand.
//
// Where a setting's value comes from, first match wins:
//   1. a flag on the bridge's command line (--phone-relay on, --mac-confirm, ...): pinned, the board shows it locked;
//   2. the settings file (what the board or the app saved);
//   3. the launch agent's environment (BRIDGE_PHONE_RELAY=on, ...: how a bridge was set up before this file existed);
//   4. the default (switches off, the relay ntfy.sh, new agents shown after 10 s).
// A setting marked live takes effect at once; the others are read at start and take effect after a restart (the
// board and the app say so and offer Restart bridge).
import fs from "node:fs";
import path from "node:path";
import {relayUrl} from "./phonerelay.mjs";

export const SETTINGS_FILE = "settings.json";
export const SETTINGS_BODY_MAX = 4096;
export const RESTART_EXIT = 75; // EX_TEMPFAIL: launchd's KeepAlive (true, or {SuccessfulExit: false}) starts it again

// The settings the board and the app may change. type: bool | url | seconds (a whole number of seconds, 0 to SECONDS_MAX;
// `choices` are what the board and the app offer, `default` its value when nothing sets it). flag: the command-line flag ("value": --x on|off,
// "presence": --x alone). live: applied without a restart. label and help: the words the board and the app show (one
// place, so both say the same; plain words: what it does for him, not where it is stored).
export const BRIDGE_SETTINGS = [
  {key: "phoneRelay", label: "Approve Claude's requests from your iPhone or iPad", help: "When Claude asks to do something, your paired iPhone or iPad gets the question and you can answer yes or no there.", type: "bool", flag: "--phone-relay", flagKind: "value", env: "BRIDGE_PHONE_RELAY", live: false},
  {key: "phoneRelayBoard", label: "Use chat, to-dos and notes away from home", help: "They work on your iPhone or iPad through the relay, with no home network or VPN. Needs your own relay.", type: "bool", flag: "--phone-relay-board", flagKind: "value", env: "BRIDGE_PHONE_RELAY_BOARD", live: false},
  {key: "phoneRelayUrl", label: "Relay address", help: "Carries messages between your Mac and your iPhone or iPad. Empty: ntfy.sh, enough for approving requests. Away from home needs your own relay.", type: "url", flag: "--phone-relay-url", flagKind: "value", env: "BRIDGE_PHONE_RELAY_URL", live: false},
  {key: "agentShowAfter", label: "Show new agents and jobs after", help: "A new agent or background job appears on the board once it has run this long, so quick ones don't flash by.", type: "seconds", choices: [0, 5, 10, 30, 60], default: 10, flag: "--agent-show-after", flagKind: "value", env: "BRIDGE_AGENT_SHOW_AFTER_S", live: true},
  {key: "macConfirm", label: "Approve requests on the board", help: "The Allow button works on the board too. Each time, a pop-up on the Mac asks you to confirm.", type: "bool", flag: "--mac-confirm", flagKind: "presence", env: "BRIDGE_MAC_CONFIRM", live: true},
  {key: "pushWorkDone", label: "Push when work finishes", help: "One push when a to-do or story in Work finishes: done, failed or needs you. Never one per agent.", type: "bool", default: true, flag: "--push-work-done", flagKind: "value", env: "BRIDGE_PUSH_WORK_DONE", live: true},
  {key: "finishedInChat", label: "Also say in Chat when a job finishes", help: "Off: a finished job is listed under Work, Finished, with its result. On: Chat gets a message for each one too.", type: "bool", flag: "--finished-in-chat", flagKind: "value", env: "BRIDGE_FINISHED_IN_CHAT", live: true},
  {key: "compactWhenDone", label: "Compact Claude when all work is finished", help: "When no worker runs, no question waits and Claude has been quiet a minute, the bridge types /compact into Claude's tmux window.", type: "bool", flag: "--compact-when-done", flagKind: "presence", env: "BRIDGE_COMPACT_WHEN_DONE", live: true},
];
const DEF = Object.fromEntries(BRIDGE_SETTINGS.map(d => [d.key, d]));
export const PRECEDENCE = "a command-line flag, then the settings file, then the launch agent's environment, then the default";

// A bool's text (a flag's value or an env var): on only for 1/on/true/yes; anything else is off.
export const onText = v => ["1", "on", "true", "yes"].includes(String(v == null ? "" : v).trim().toLowerCase());
export const SECONDS_MAX = 600;
const dflt = d => "default" in d ? d.default : d.type === "bool" ? false : "";
// A seconds value from text (a flag or an env var): a whole number 0..SECONDS_MAX, else undefined (nothing said).
const secondsText = v => { const t = String(v == null ? "" : v).trim(); if (!/^\d+$/.test(t)) return undefined; const n = Number(t); return n <= SECONDS_MAX ? n : undefined; };

// The file: {values} (only known keys with the right type; a URL must pass relayUrl), plus notes for what was dropped.
// Missing: no values, no note. Not a plain file, writable by others, or not a JSON object: ignored whole, with a note.
export function readSettingsFile(file) {
  let st; try { st = fs.lstatSync(file); } catch { return {values: {}, notes: []}; }
  if (!st.isFile() || (st.mode & 0o022) !== 0) return {values: {}, notes: [`ignoring ${file}: not a plain file writable by you alone`]};
  let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {values: {}, notes: [`ignoring ${file}: not JSON`]}; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return {values: {}, notes: [`ignoring ${file}: not a JSON object`]};
  const values = {}, notes = [];
  for (const [k, v] of Object.entries(j)) {
    const d = DEF[k];
    if (!d) { notes.push(`${file}: unknown setting ${String(k).slice(0, 40)} ignored`); continue; }
    const bad = valueError(d, v);
    if (bad) { notes.push(`${file}: ${k} ignored: ${bad}`); continue; }
    values[k] = v;
  }
  return {values, notes};
}
function valueError(d, v) {
  if (d.type === "bool") return typeof v === "boolean" ? "" : "not true or false";
  if (d.type === "seconds") return Number.isInteger(v) && v >= 0 && v <= SECONDS_MAX ? "" : `not a whole number of seconds from 0 to ${SECONDS_MAX}`;
  if (typeof v !== "string") return "not text";
  if (v === "") return "";
  const u = relayUrl(v);
  return u.error || "";
}
export function writeSettingsFile(file, values) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + "." + process.pid + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(values, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(tmp, file);
}

// What the command line says, per setting: {value} for a setting its flag sets, else nothing.
export function flagValues(argv) {
  const out = {};
  for (const d of BRIDGE_SETTINGS) {
    const i = argv.indexOf(d.flag);
    if (i < 0) continue;
    if (d.flagKind === "presence") { out[d.key] = true; continue; }
    const raw = argv[i + 1];
    if (raw === undefined || raw === "") continue;
    if (d.type === "seconds") { const n = secondsText(raw); if (n !== undefined) out[d.key] = n; continue; }
    out[d.key] = d.type === "bool" ? onText(raw) : String(raw);
  }
  return out;
}

// Every setting's value and where it came from: {key: {value, source: flag | file | env | default}}.
export function resolveSettings({flags = {}, file = {}, env = {}}) {
  const out = {};
  for (const d of BRIDGE_SETTINGS) {
    if (Object.prototype.hasOwnProperty.call(flags, d.key)) out[d.key] = {value: flags[d.key], source: "flag"};
    else if (Object.prototype.hasOwnProperty.call(file, d.key)) out[d.key] = {value: file[d.key], source: "file"};
    else if (d.type === "seconds" && secondsText(env[d.env]) !== undefined) out[d.key] = {value: secondsText(env[d.env]), source: "env"};
    else if (d.type !== "seconds" && env[d.env] != null && String(env[d.env]).trim() !== "") out[d.key] = {value: d.type === "bool" ? onText(env[d.env]) : String(env[d.env]).trim(), source: "env"};
    else out[d.key] = {value: dflt(d), source: "default"};
  }
  return out;
}

// A change from the board or the app: {key: value | null} (null takes the key out of the file, so the launch agent's
// environment or the default applies again). Answers {values (the file's new contents), changed: [keys]} or
// {error, status}. A setting a flag pins is refused (the flag would win anyway: a saved value would only mislead).
export function settingsChange(fileValues, body, flags = {}) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return {error: "a change is a JSON object of settings", status: 400};
  const keys = Object.keys(body);
  if (!keys.length) return {error: "nothing to change", status: 400};
  const values = {...fileValues}, changed = [];
  for (const k of keys) {
    const d = DEF[k];
    if (!d) return {error: "no such setting: " + String(k).slice(0, 40), status: 400};
    if (Object.prototype.hasOwnProperty.call(flags, k)) return {error: `${d.label} is set by ${d.flag} on the bridge's command line; change it there`, status: 409};
    let v = body[k];
    if (d.type === "url" && typeof v === "string") v = v.trim();
    if (v === null || (d.type === "url" && v === "")) { if (k in values) { delete values[k]; changed.push(k); } continue; }
    const bad = valueError(d, v);
    if (bad) return {error: `${d.label}: ${bad}`, status: 400};
    if (d.type === "url") v = relayUrl(v).url;
    if (values[k] !== v) { values[k] = v; changed.push(k); }
  }
  return {values, changed};
}

// The settings as the board and the app show them. running: the values this process started with (a live setting's
// current value); pending: saved, but takes effect only after a restart. Where a value came from is served as `source`
// only: the board words it (views/settings.mjs sourceText; thin bridge M13), the app too (BridgeAdminView fromText).
export function settingsView(resolved, running) {
  return BRIDGE_SETTINGS.map(d => {
    const r = resolved[d.key], run = running[d.key];
    return {key: d.key, label: d.label, help: d.help, type: d.type, value: r.value, source: r.source, pinned: r.source === "flag", live: d.live,
      running: run, pending: !d.live && run !== r.value, ...(d.type === "url" ? {shown: relayUrl(r.value).url || r.value} : {}), ...(d.choices ? {choices: d.choices} : {})};
  });
}

// Whether something starts the bridge again when it exits (Restart bridge is offered only then): BRIDGE_SUPERVISED=1/0
// decides when set; else a launchd job (XPC_SERVICE_NAME is its label; a Terminal window's is 0 or application.*).
export function supervisor(env = process.env) {
  if (env.BRIDGE_SUPERVISED != null && String(env.BRIDGE_SUPERVISED).trim() !== "") return onText(env.BRIDGE_SUPERVISED) ? "supervised" : "";
  const x = String(env.XPC_SERVICE_NAME || "");
  return x && x !== "0" && !x.startsWith("application.") ? "launchd" : "";
}
