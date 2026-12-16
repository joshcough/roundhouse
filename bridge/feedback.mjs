// bridge/feedback.mjs — `--feedback "text" [--title t] [--area board|bridge|app|skills]` and `--feedback-flush` (to-do #96).
// Any session that hits friction with the Roundhouse files it as a GitHub issue (label "feedback") in FEEDBACK_REPO through
// `gh`, no running bridge needed. Same title as an open feedback issue: a comment on it instead. At most 10 a hour per machine.
// Text is scrubbed first (tokens out, paths under $HOME become ~). No gh, or gh fails: the item goes to
// <state>/feedback-outbox.jsonl and `--feedback-flush` retries it later.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {claudeMarked} from "../tools/stories-format.mjs";

export const FEEDBACK_REPO = process.env.ROUNDHOUSE_FEEDBACK_REPO || "joshcough/roundhouse"; // a fork points it at its own repo
export const FEEDBACK_AREAS = ["board", "bridge", "app", "skills"];
export const FEEDBACK_PER_HOUR = 10;

const TOKEN_RES = [
  /\b(?:gh[pousr]_|github_pat_)[A-Za-z0-9_]{16,}/g,
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}/g, // a JWT
];
export function scrub(text, home = os.homedir()) {
  let s = String(text == null ? "" : text);
  for (const re of TOKEN_RES) s = s.replace(re, "[token removed]");
  s = s.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+\/=-]{12,}/gi, "$1 [token removed]");
  s = s.replace(/\b((?:[A-Za-z_]*(?:token|secret|password|passwd|api[_-]?key)[A-Za-z_]*)\s*[=:]\s*)["']?[^\s"']{6,}["']?/gi, "$1[token removed]");
  if (home && home !== "/") s = s.split(home).join("~");
  return s;
}

const lines = f => { try { return fs.readFileSync(f, "utf8").split("\n").filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean); } catch { return []; } };

function gh(args, run) {
  const r = run("gh", args, {encoding: "utf8"});
  if (r.error) return {ok: false, err: r.error.code === "ENOENT" ? "gh is not installed" : r.error.message};
  if (r.status !== 0) return {ok: false, err: ((r.stderr || r.stdout || "").trim().split("\n").pop()) || "gh exited " + r.status};
  return {ok: true, out: (r.stdout || "").trim()};
}

// One item to GitHub: {ok, url, how: "created"|"commented"} or {ok: false, err}.
export function fileIssue(item, run = spawnSync) {
  const label = gh(["label", "create", "feedback", "-R", FEEDBACK_REPO, "--description", "Feedback from Roundhouse sessions", "--force"], run);
  if (!label.ok) return label;
  const open = gh(["issue", "list", "-R", FEEDBACK_REPO, "--label", "feedback", "--state", "open", "--limit", "100", "--json", "number,title,url"], run);
  if (!open.ok) return open;
  let found = null; try { found = JSON.parse(open.out || "[]").find(i => i.title === item.title) || null; } catch { /* an unreadable list: file a new one */ }
  // posted with the owner's gh login: the hidden mark says Claude wrote it (to-do 906)
  const body = claudeMarked(item.text + "\n\n---\nArea: " + (item.area || "unspecified") + " · filed " + new Date(item.t).toISOString() + " by `--feedback`");
  if (found) {
    const c = gh(["issue", "comment", String(found.number), "-R", FEEDBACK_REPO, "--body", body], run);
    return c.ok ? {ok: true, url: found.url, how: "commented"} : c;
  }
  const c = gh(["issue", "create", "-R", FEEDBACK_REPO, "--title", item.title, "--body", body, "--label", "feedback"], run);
  return c.ok ? {ok: true, url: c.out.split("\n").pop(), how: "created"} : c;
}

// The rate limit: timestamps of the last hour in <state>/feedback-rate.json.
function rateTake(stateDir, now, take) {
  const f = path.join(stateDir, "feedback-rate.json");
  let ts = []; try { ts = JSON.parse(fs.readFileSync(f, "utf8")).filter(t => now - t < 3600000); } catch { /* none yet */ }
  if (ts.length >= FEEDBACK_PER_HOUR) return false;
  if (take) { ts.push(now); fs.mkdirSync(stateDir, {recursive: true}); fs.writeFileSync(f, JSON.stringify(ts)); }
  return true;
}

// Returns the exit code; prints to out/err.
export function runFeedback({argv, stateDir, home = os.homedir(), run = spawnSync, now = Date.now(), out = console.log, err = console.error}) {
  const flag = n => { const i = argv.indexOf(n); return i >= 0 && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--") ? argv[i + 1] : ""; };
  const outbox = path.join(stateDir, "feedback-outbox.jsonl");
  const send = item => {
    if (!rateTake(stateDir, now, false)) return {limited: true};
    const r = fileIssue(item, run);
    if (r.ok) rateTake(stateDir, now, true);
    return r;
  };
  if (argv.includes("--feedback-flush")) {
    const items = lines(outbox);
    if (!items.length) { out("feedback outbox is empty"); return 0; }
    const left = []; let sent = 0, limited = false;
    for (const it of items) {
      if (limited) { left.push(it); continue; }
      const r = send(it);
      if (r.limited) { limited = true; left.push(it); } else if (r.ok) { sent++; out(r.url); } else { left.push(it); err("still not sent (" + r.err + "): " + it.title); }
    }
    if (left.length) fs.writeFileSync(outbox, left.map(l => JSON.stringify(l)).join("\n") + "\n"); else fs.rmSync(outbox, {force: true});
    out("feedback flush: " + sent + " sent, " + left.length + " left in the outbox" + (limited ? " (rate limit: " + FEEDBACK_PER_HOUR + " an hour)" : ""));
    return left.length ? 1 : 0;
  }
  const text = scrub(flag("--feedback"), home).trim();
  if (!text) { err('--feedback needs the text: --feedback "what happened and what would help" [--title t] [--area board|bridge|app|skills]'); return 2; }
  const area = flag("--area");
  if (area && !FEEDBACK_AREAS.includes(area)) { err("--area must be one of " + FEEDBACK_AREAS.join(", ")); return 2; }
  const title = (scrub(flag("--title"), home).trim() || text.split("\n")[0]).slice(0, 80).trim();
  const item = {t: now, title, text, area};
  const r = send(item);
  if (r.limited) { err("feedback rate limit: " + FEEDBACK_PER_HOUR + " an hour on this machine; try again later (not filed)"); return 1; }
  if (r.ok) { out(r.url); return 0; }
  fs.mkdirSync(stateDir, {recursive: true});
  fs.appendFileSync(outbox, JSON.stringify(item) + "\n");
  err("could not file the issue (" + r.err + "); saved to " + outbox + "; `--feedback-flush` retries it");
  return 0;
}
