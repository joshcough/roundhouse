// bridge/notify.mjs: one notice when an agent finishes or a card wants him (docs/plans/2026-12-11-agent-notify.md). The
// board shows it as a browser notification when a board tab that can is open (it long-polls GET /v1/board/notices);
// otherwise the bridge shows a native macOS notification. Never both. --mac-notify on|off / BRIDGE_MAC_NOTIFY /
// profile.macNotify turns the native one off (on by default on a Mac).
//
// Like macconfirm.mjs: the words reach AppleScript only as `on run argv` arguments, never spliced into the script, and
// osascript is spawned with an argv array (no shell), so no agent label can inject anything.

import {spawn} from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import {cardText} from "./cardtext.mjs";
import {reportResult} from "../tools/report-result.mjs";

export const NOTIFY_KINDS = ["done", "failed"];  // the agent states that notify (stopped does not: no report, housekeeping)
export const NOTIFY_LATE_MS = 2 * 60 * 1000;      // a row first seen already finished notifies only if it finished this recently
export const NOTICES_MAX = 50;                    // notices kept for the board
export const MAC_NOTIFIES_PER_MIN = 6;            // native banners a minute at most; the rest are dropped (logged)

// "on" | "off" from a flag/env/profile value, or null when unknown (the caller falls through to its default).
export function notifySetting(raw) {
  if (raw == null || raw === "") return null;
  const v = String(raw).trim().toLowerCase();
  if (["on", "yes", "1", "true"].includes(v)) return "on";
  if (["off", "no", "0", "false", "none"].includes(v)) return "off";
  return null;
}

// Printable, one line, bounded.
export const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

// The state a row notifies for now, or "" for none. Only top-level rows: a worker's own helpers (planner, reviewer:
// rows with a parent) would be noise. Never a background job's row (the Work panel's `task` rows): a dry run or a test
// finishing is not an agent finishing.
export const notifyKey = a => a && !a.parent && !a.task && NOTIFY_KINDS.includes(a.state) ? a.state : "";

// Compares the rows (listed and young: a top-level agent can finish or fail inside its first minute) with what was seen
// at the last save. Answers {seen, fire}: the new map (id -> key; a hand row's `aka` too, so the automatic row it folds
// in never notifies twice) and the rows to notify about. Only unfinished -> finished notifies (a failed -> done
// correction does not). `seen` null = the first look (at start): seeds the map, fires nothing (a restart never replays).
export function notifyChanges(seen, rows, now = Date.now()) {
  const next = new Map(), fire = [];
  for (const a of rows || []) {
    if (!a || !a.id) continue;
    const key = notifyKey(a);
    next.set(a.id, key);
    if (a.aka && !next.has(a.aka)) next.set(a.aka, key);
    if (!seen || !key) continue;
    const known = seen.has(a.id) || (a.aka && seen.has(a.aka));
    if (known) { if (!seen.get(a.id) && !(a.aka && seen.get(a.aka))) fire.push(a); continue; }
    if (now - (+a.finishedAt || +a.endedAt || 0) <= NOTIFY_LATE_MS) fire.push(a); // first seen already finished, just now
  }
  return {seen: next, fire};
}

const SHORT_MAX = 120;
const cut = (s, n) => s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, "") + "\u2026" : s;
// The first sentence of a text, one line, at most `n` characters.
export function firstSentence(text, n = SHORT_MAX) {
  const t = clean(text, 4000);
  const m = t.match(/^.*?[.!?](?=\s|$)/);
  return cut(m && m[0].length >= 8 ? m[0] : t, n);
}
const STATUS_WORDS = {done: "finished", "needs-decision": "needs a decision", blocked: "is blocked", failed: "failed"};
// One short human line for an agent's final text: a worker's JSON becomes "<label> finished: <first sentence of change>",
// anything else "<label>: <first sentence>". Never JSON, never braces. Null when there is nothing to say.
export function doneLine(text, label) {
  const raw = String(text || "");
  const o = reportResult(raw);
  let line;
  if (o) {
    const st = String(o.status || "done").toLowerCase();
    const word = STATUS_WORDS[st] || "finished";
    const what = firstSentence(st === "done" ? o.summary || o.proof : o.question || o.summary || o.not_done || o.proof, SHORT_MAX);
    line = (label ? label + " " : "") + word + (what ? ": " + what : "");
  } else {
    const t = raw.trim();
    if (/^[\[{]/.test(t) || /^```/.test(t)) { // JSON that does not parse (cut off): pull the change out, else say nothing
      const m = t.match(/"change"\s*:\s*"((?:[^"\\]|\\.)*)/);
      line = m ? (label ? label + " finished: " : "") + firstSentence(m[1].replace(/\\n/g, " ").replace(/\\"/g, '"')) : (label ? label + " finished" : "");
    } else { const f = firstSentence(t); line = f && label ? label + ": " + f : f; }
  }
  line = clean(line, 400).replace(/[{}]/g, "");
  return line || null;
}

// The words for a finished row: {kind, agent, title, body}.
export function agentNotice(a) {
  const label = clean(a.label || a.id, 80) || "An agent";
  const failed = a.state === "failed";
  const title = failed ? "Agent failed" : "Agent done", agent = String(a.id), kind = failed ? "failed" : "done";
  if (failed) { const why = clean(a.status || (a.act && a.act.text) || "", 160); return {kind, agent, title, body: label + (why ? ": " + why : "")}; }
  const line = doneLine(a.report, label);
  return {kind, agent, title, body: line || label + " finished"};
}

// The words for a new card (the stored card, never the request): {kind, agent, ask, app, title, body}. ask and app let an
// app that already got the card by Apple push leave the banner out (docs/plans/2026-12-11-app-parity.md).
export function cardNotice(c) {
  const what = clean(c.kind === "question" ? c.summary : cardText(c).what, 160);
  const who = clean(c.worker, 40) ? "Worker \"" + clean(c.worker, 40) + "\"" : clean(c.agent_type, 40); // a worker card names its label, not the agent type
  return {kind: c.kind === "question" ? "question" : "ask", agent: String(c.agent_id || ""), ask: String(c.id || ""), app: clean(c.app, 40), title: c.kind === "question" ? "Claude has a question" : c.retry || c.waits ? "A worker was refused" : "Claude needs your OK", body: (who ? who + ": " : "") + what};
}

// The script takes its text and title as arguments: nothing from a row is ever part of the AppleScript source.
export const NOTIFY_SCRIPT = ["on run argv", "display notification (item 1 of argv) with title (item 2 of argv)", "end run"];

// Which program posts the Mac banner. osascript's `display notification` belongs to Script Editor, so a click on it opens
// Script Editor; terminal-notifier owns its banner and opens a URL on click. (The Roundhouse app does not post bridge
// banners yet.) Answers "terminal-notifier" when it is on `pathDirs`, else "osascript".
export function notifierChoice(pathDirs = String(process.env.PATH || "").split(path.delimiter), exists = p => { try { fs.accessSync(p, fs.constants.X_OK); return fs.statSync(p).isFile(); } catch { return false; } }) {
  return pathDirs.some(d => d && exists(path.join(d, "terminal-notifier"))) ? "terminal-notifier" : "osascript";
}
export const NOTIFY_CLICK_WARNING = "notification clicks open Script Editor: install terminal-notifier (brew install terminal-notifier)";

// The board address a banner opens: the page, with the row's anchor (the board's element id row-agent-<id>, or row-ask-<id>).
export function noticeUrl(base, n) {
  const id = n && (n.ask ? "ask:" + n.ask : n.agent ? "agent:" + n.agent : "");
  return String(base || "").replace(/\/+$/, "") + "/board/" + (id ? "#row-" + encodeURIComponent(id.replace(/!/g, "_").replace(/:/g, "-")) : "");
}

// [command, args] for one banner. `url` is what a click opens (terminal-notifier only). `runner` (tests) is a .mjs run with
// node and (text, title, url).
export function notifyArgv(body, title, runner = "", url = "", notifier = notifierChoice()) {
  const b = clean(body, 240) || " ", t = clean(title, 80) || "Claude", u = /^https?:\/\//.test(url) ? url : "";
  if (runner && /\.m?js$/.test(runner)) return [process.execPath, [runner, b, t, u]];
  if (notifier === "terminal-notifier" && u) return ["terminal-notifier", ["-title", t, "-message", b, "-open", u, "-group", "roundhouse-bridge"]];
  return ["osascript", [...NOTIFY_SCRIPT.flatMap(l => ["-e", l]), "--", b, t]]; // "--": a text starting with - is never an option
}

// Shows a native notification; never throws, never waits for more than 10 s. `runner` (BRIDGE_MAC_NOTIFY_RUNNER, tests
// only) is a .mjs run with node and the same two arguments.
export function runNotify(body, title, {runner = "", url = "", notifier, log = () => {}} = {}) {
  const [cmd, args] = notifyArgv(body, title, runner, url, notifier);
  let child;
  try { child = spawn(cmd, args, {stdio: "ignore"}); } catch (err) { log("notify: " + err.message); return; }
  const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} }, 10000);
  timer.unref();
  child.on("error", err => { clearTimeout(timer); log("notify: " + err.message); });
  child.on("close", () => clearTimeout(timer));
}
