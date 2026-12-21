// bridge/mergequeue.mjs — the merge queue (to-do #1042): a worker pushes, opens its PR, queues it and ends its job; no
// model waits on CI. The bridge's "merge" watcher (tools/merge-queue.mjs, every 2 minutes, no AI, the user's own gh)
// squash-merges a queued PR once every check is green, files a For Claude to-do when one is red (the failing check, its
// log tail, the branch and the worktree, so a fresh small worker can fix it) and sends the main session one line when it
// merges. A cold sub-agent cache costs about $0.95 a rebuild (5-minute cache); a worker waiting on CI paid that each time.
// Pure apart from node:fs: the queue file, its lock, the PR reference, the repo's own merge rule and the CLI's words.
//   <state>/merge-queue.json: {entries: [entry]}, written by the bridge (POST /v1/merge-queue, /v1/merge-queue/signoff)
//   and by the watcher's pass, both under <state>/merge-queue.lock (tools/file-lock.mjs).
//   entry: {key: "owner/repo#n", repo, number, url, at, status: "queued"|"merged"|"closed", branch?, worktree?, agent?,
//           ui?: true (a UI job: merged only with its reviewer's sign-off), signoff?: {ok, leftovers?, at},
//           state?: "waiting"|"held"|"red"|"conflict"|"signoff"|"no-checks"|"error", why?, sha?, red?: {sha, checks, tail},
//           rerun?: {sha, at, runs, refused?} (the one rerun of a red head: tools/rerun-once.mjs),
//           liveHeld?: {sha, at} (since when live has held this head: tools/live-hold.mjs, to-do #2161), doneAt?, fails?}
// A merged or closed entry is kept DONE_KEEP_MS (the board and --merge-queue-list show it), then dropped.
import fs from "node:fs";
import path from "node:path";
import {acquireLock} from "../tools/file-lock.mjs";

export const MERGE_QUEUE_FILE = "merge-queue.json", MERGE_QUEUE_LOCK = "merge-queue.lock";
export const MERGE_QUEUE_MAX = 100, DONE_KEEP_MS = 24 * 3600 * 1000, LEFTOVERS_MAX = 600;
// Labels that hold a PR out of the queue while they are on it (any case; "do not merge" with spaces too).
export const HOLD_LABELS = /^(?:wip|do[- ]not[- ]merge|dont[- ]merge|hold)$/i;
export const SIGNOFF_LABEL = "ui-signed-off";
// A line in the repo's CLAUDE.md that says merges there are by hand. Kept explicit: plain "merge" talk never matches.
export const MANUAL_RX = /\b(?:no auto-?merges?|never auto-?merge|do not auto-?merge|don't auto-?merge|merges? (?:are|is) (?:manual|by hand)|merge by hand only|merge queue: off)\b/i;

const fail = (code, message) => Object.assign(new Error(message), {code});
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const one = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

// "https://github.com/o/r/pull/12", "o/r#12" or "o/r/pull/12" → {repo, number, url, key}; throws a 400 on anything else.
export function prRef(s) {
  const t = String(s || "").trim();
  let m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/pull\/(\d{1,9})(?:[/?#].*)?$/.exec(t) || /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:#|\/pull\/)(\d{1,9})$/.exec(t);
  if (!m || !REPO.test(m[1])) throw fail(400, `not a pull request: ${JSON.stringify(t.slice(0, 80))} (give its URL, https://github.com/owner/repo/pull/12, or owner/repo#12)`);
  const repo = m[1], number = +m[2];
  return {repo, number, url: `https://github.com/${repo}/pull/${number}`, key: `${repo}#${number}`};
}

export function queueLoad(dir) {
  let j; try { j = JSON.parse(fs.readFileSync(path.join(dir, MERGE_QUEUE_FILE), "utf8")); } catch { return {entries: []}; }
  const entries = isObj(j) && Array.isArray(j.entries) ? j.entries.filter(e => isObj(e) && typeof e.key === "string" && REPO.test(String(e.repo)) && Number.isInteger(e.number)) : [];
  return {entries};
}
export function queueSave(dir, box, now = Date.now()) {
  const keep = box.entries.filter(e => e.status === "queued" || !(now - (+e.doneAt || 0) > DONE_KEEP_MS)).slice(-MERGE_QUEUE_MAX);
  const f = path.join(dir, MERGE_QUEUE_FILE);
  fs.writeFileSync(f + ".tmp", JSON.stringify({entries: keep}, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(f + ".tmp", f);
}
// Read, change and write the queue under its lock: fn(box) → any answer.
export function withQueue(dir, what, fn, now = Date.now()) {
  const release = acquireLock(path.join(dir, MERGE_QUEUE_LOCK), what, {waitMs: 10000, name: "merge queue lock"});
  try { const box = queueLoad(dir); const r = fn(box); queueSave(dir, box, now); return r; } finally { release(); }
}

// The repo's own rule: "" when the queue may merge it, else why not. dir: the worker's worktree (or any checkout).
//   <dir>/.roundhouse.json {"merge": "manual"} (or false), or a CLAUDE.md line matching MANUAL_RX.
export function repoMergeRule(dir) {
  if (!dir) return "";
  try { const j = JSON.parse(fs.readFileSync(path.join(dir, ".roundhouse.json"), "utf8")); if (isObj(j) && (j.merge === "manual" || j.merge === false)) return `.roundhouse.json says "merge": ${JSON.stringify(j.merge)}`; } catch { /* none */ }
  let md = ""; try { md = fs.readFileSync(path.join(dir, "CLAUDE.md"), "utf8"); } catch { return ""; }
  const l = md.split("\n").find(x => MANUAL_RX.test(x));
  return l ? `its CLAUDE.md says: "${one(l.replace(/^[\s>*-]+/, ""), 140)}"` : "";
}

// A UI job (to-do #1042, msg #1142): the agent's brief holds the UI reviewer line (tools/ui-brief.mjs DEFAULT_REVIEWER, or the
// profile's own), so its PR merges only with the reviewer's sign-off.
// A brief with a line starting "Tiny UI:" is no UI job: the owner reviews it, so no sign-off is needed (msg #1499).
export const briefHasUiReview = (brief, reviewer = "UI review:") => typeof brief === "string" && !!reviewer && brief.includes(reviewer) && !brief.split("\n").some(l => l.trimStart().startsWith("Tiny UI:"));

// POST /v1/merge-queue's body → the entry added (or the one already there, queued again). ctx: {now, rule(dir) → "",
// uiOf(agent, worktree) → bool}. Throws 400 (bad body) or 409 (the repo merges by hand).
export function queueAdd(box, b, {now = Date.now(), rule = repoMergeRule, uiOf = () => false} = {}) {
  if (!isObj(b)) throw fail(400, "the body is an object");
  const ref = prRef(b.pr);
  const worktree = b.worktree == null || b.worktree === "" ? "" : String(b.worktree);
  if (worktree && !path.isAbsolute(worktree)) throw fail(400, "--worktree is an absolute path");
  const why = rule(worktree);
  if (why) throw fail(409, `${ref.key} is not queued: merges in this repo are by hand (${why}). Report the PR as open, "merge by hand", and stop.`);
  const agent = one(b.agent, 80), branch = one(b.branch, 200);
  const ui = b.ui === true || uiOf(agent, worktree);
  let e = box.entries.find(x => x.key === ref.key);
  const again = !!e;
  if (!e) { e = {key: ref.key, repo: ref.repo, number: ref.number, url: ref.url}; box.entries.push(e); }
  Object.assign(e, {at: now, status: "queued", state: "waiting"});
  for (const k of ["doneAt", "why", "fails"]) delete e[k];
  if (worktree) e.worktree = worktree;
  if (branch) e.branch = branch;
  if (agent) e.agent = agent;
  if (ui) e.ui = true;
  return {entry: e, again};
}

// POST /v1/merge-queue/signoff {pr, ok, rewalked (needed when ok), leftovers?}: the UI reviewer's verdict, recorded on the entry (queued or not yet).
export function queueSignoff(box, b, now = Date.now()) {
  if (!isObj(b)) throw fail(400, "the body is an object");
  const ref = prRef(b.pr);
  let e = box.entries.find(x => x.key === ref.key);
  if (!e) { e = {key: ref.key, repo: ref.repo, number: ref.number, url: ref.url, at: now, status: "queued", state: "waiting", ui: true}; box.entries.push(e); }
  e.ui = true;
  // to-do #1082: a sign-off says what the reviewer re-walked after the last round of fixes (the confirmation pass); without it, no sign-off
  const rewalked = typeof b.rewalked === "string" ? one(b.rewalked, LEFTOVERS_MAX) : "";
  if (b.ok !== false && !rewalked) throw fail(400, "a sign-off needs the confirmation pass: after the last round of fixes the reviewer re-walks them once. Add --rewalked \"<what the reviewer re-walked>\" (or --not-signed --leftovers \"...\").");
  e.signoff = {ok: b.ok !== false, at: now, ...(rewalked ? {rewalked} : {}), ...(b.leftovers ? {leftovers: one(b.leftovers, LEFTOVERS_MAX)} : {})};
  return e;
}

const STATE_TEXT = {waiting: "waiting for its checks", held: "held", red: "a check failed (a For Claude to-do has it)", conflict: "conflicts with its base (a For Claude to-do has it)",
  signoff: "green, waiting for the UI reviewer's sign-off (a For Claude to-do has it)", "no-checks": "no checks ran (a For Claude to-do has it)", error: "the merge failed"};
export function entryText(e) {
  if (!isObj(e) || !e.key) return "(no entry)";
  const s = e.status === "queued" ? STATE_TEXT[e.state] || "queued" : e.status;
  return `${e.key} ${s}${e.why ? ": " + e.why : ""}${e.ui ? (e.signoff ? (e.signoff.ok ? " · UI signed off" : " · UI not signed off") : " · UI sign-off needed") : ""}`;
}
export const queuedText = (e, again) => `merge ${again ? "queued again" : "queued"}: ${e.key}${e.ui ? " (a UI job: it merges only once its reviewer signs off: --merge-signoff)" : ""}. ` +
  "The bridge squash-merges it when every check is green and tells the main session; a red check becomes a For Claude to-do. Report \"merge queued\" and stop: do not wait on CI.";
export const listText = box => box && Array.isArray(box.entries) && box.entries.length ? box.entries.map(entryText).join("\n") : "the merge queue is empty";
