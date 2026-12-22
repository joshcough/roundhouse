// bridge/reports.mjs — the bridge handles a clean worker report itself (to-do #1049, msg #1147: the "middle path"). Before
// this, the coordinator read every report, checked the merge with gh, closed the row, ticked rows, filed not_done as a
// to-do, restarted the bridge after a Roundhouse merge and wrote the note: a model turn (and a cold cache) per report.
// Now the hook's SubagentHandback event (tools/bridge-hook.mjs, PostToolUse: the report as delivered, already parsed by
// tools/report-result.mjs) reaches POST /v1/agents/auto, and for a top-level worker (no parent: never a helper or a
// reviewer, whose report goes to its worker) the bridge:
//   1. triages it (reportTriage): wake the coordinator for a status other than done, a question, a handoff meant for the
//      user (his "Tell <who>" rows or his own), no proof, a note the proof rule would refuse, or a UI job whose reviewer
//      has not signed off (the merge queue's --merge-signoff);
//   2. verifies its change with gh (reportVerify): the PR's commits hold the report's commits, its branch is the
//      report's branch, and it is merged; one still in the merge queue waits for the queue (no model waits), and a PR
//      that is closed, red, in conflict, or open and not queued wakes the coordinator;
//   3. once merged: one chat note built from the report (reportNote: its proof, so it passes bridge/proof-note.mjs), a
//      For Claude to-do for not_done, the to-do settle (started and closes-on rows), and after a merge to the bridge's
//      own repo a detached self-update (server.mjs selfUpdateStart: after the note is written, so a restart never cuts
//      the handling off; the next bridge checks it runs the merge commit).
// A wake is one terminal row of kind "report" (REPORT line in tools/ear-core.mjs; it ends the watcher). A clean report
// makes none. The state lives in <state>/reports.json (REPORTS_FILE), so a row that is archived while its PR waits is
// still finished. Pure apart from node:fs/path: every gh and git answer is passed in.
import fs from "node:fs";
import path from "node:path";
import {resultHashes, resultBranch, handoffWho} from "../tools/report-result.mjs";
import {proofRefusal} from "./proof-note.mjs";
import {prRef, briefHasUiReview} from "./mergequeue.mjs";

export const REPORTS_FILE = "reports.json", SELF_UPDATE_FILE = "self-update.json", REPORTS_MAX = 200;
export const REPORT_KEEP_MS = 7 * 24 * 3600 * 1000;
// A self-update that has not restarted the bridge onto its merge commit by then wakes the coordinator.
export const SELF_UPDATE_GRACE_MS = 15 * 60 * 1000;
const one = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);

// A report with commits and no PR (issue #354): each commit must be on a remote branch of the repo it was made in. A
// commits entry may name that repo after the hash ("0a20eaa5 ~/dev/skills", "0a20eaa5 /abs/path"): that checkout is
// searched first, then the worker's worktree (a bare name like "roundhouse" is not a path: only the worktree). `git`
// runs git args and answers {ok, out}; `isDir` says whether a path is a folder; `home` expands "~". Answers the wake's
// reason, or "" when every commit is on a remote branch.
export const commitDir = (entry, home) => {
  const r = String(entry == null ? "" : entry).trim().split(/\s+/)[1] || "";
  if (r === "~" || r.startsWith("~/")) return home ? path.join(home, r.slice(1)) : "";
  return r.startsWith("/") ? path.resolve(r) : "";
};
// A bare name ("roundhouse", "OWNER/roundhouse", with or without a trailing "(note)") names a known repo: the checkout of
// that name beside the worktree's main checkout (the folder the repos live in), a configured repo dir (`repoDirs`) or folder of repos (`roots`) of that folder name or whose origin is that
// owner/repo, or the worktree's own repo (its origin, and the main checkout its worktree belongs to).
export const bareName = entry => String(entry == null ? "" : entry).trim().split(/\s+/)[1]?.replace(/\(.*$/, "").replace(/[,;]+$/, "").toLowerCase() || "";
const originRepo = async (git, d) => { const r = await git(["-C", d, "remote", "get-url", "origin"]); const m = r && r.ok ? /([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?\s*$/.exec(String(r.out || "").trim()) : null; return m ? m[1].toLowerCase() : ""; };
async function namedRepoDirs(name, worktree, {git, isDir, repoDirs, roots}) {
  if (!name || name.startsWith("/") || name.startsWith("~") || name.includes("..")) return [];
  const base = name.split("/").pop(), out = [];
  let own = "", common = "";
  if (worktree) {
    own = await originRepo(git, worktree);
    const c = await git(["-C", worktree, "rev-parse", "--path-format=absolute", "--git-common-dir"]);
    const cd = c && c.ok ? String(c.out || "").trim() : "";
    if (cd.endsWith("/.git")) common = path.dirname(cd);
  }
  if (!name.includes("/") && /^[\w][\w.-]*$/.test(name)) for (const root of [common && path.dirname(common), ...roots]) if (root) out.push(path.join(root, name));
  for (const d of repoDirs) if (path.basename(d).toLowerCase() === base && (!name.includes("/") || (await originRepo(git, d)) === name)) out.push(d);
  if (worktree && own && (own === name || own.split("/")[1] === name)) out.push(worktree, ...(common ? [common] : []));
  return out.filter(d => isDir(d));
}
export async function commitsOffRemote(result, worktree, {git, isDir = () => true, home = "", repoDirs = [], roots = []} = {}) {
  const entries = (isObj(result) && Array.isArray(result.commits) ? result.commits : []);
  const hashes = resultHashes(result);
  if (!hashes.length) return "";
  const dirsOf = async h => {
    const mine = entries.filter(c => String(c).trim().split(/\s+/)[0].toLowerCase() === h);
    const named = mine.map(c => commitDir(c, home)).filter(d => d && isDir(d));
    for (const c of mine) if (!commitDir(c, home)) named.push(...await namedRepoDirs(bareName(c), worktree, {git, isDir, repoDirs, roots}));
    return [...new Set([...named, ...(worktree ? [worktree] : [])])];
  };
  for (const h of hashes) {
    const dirs = await dirsOf(h);
    if (!dirs.length) return "it names commits but no PR, and the bridge knows no worktree to check them in";
    let on = false;
    for (const d of dirs) { const r = await git(["-C", d, "branch", "-r", "--contains", h]); if (r && r.ok && String(r.out || "").trim()) { on = true; break; } }
    if (!on) return `its commit ${h} is on no remote branch (looked in ${dirs.join(", ")})`;
  }
  return "";
}

// not_done that says nothing is left
export const nothingLeft = s => !one(s, 200) || /^(?:none|nothing|n\/?a|no|-+|—|nothing (?:left|else)|all done)\.?$/i.test(one(s, 200));

// ---- the store: {agents: {<agent id>: {state: "wait"|"done"|"woken", at, label, app?, key?, why?, note?, todo?, snap?}}}
// snap: what a waiting report needs once its PR merges (the result block, the label, the app, ui).
export function reportsLoad(dir) {
  try { const j = JSON.parse(fs.readFileSync(path.join(dir, REPORTS_FILE), "utf8")); if (isObj(j) && isObj(j.agents)) return {agents: j.agents}; } catch { /* none yet */ }
  return {agents: {}};
}
export function reportsSave(dir, box, now = Date.now()) {
  const keep = Object.entries(box.agents).filter(([, r]) => isObj(r) && (r.state === "wait" || now - (+r.at || 0) < REPORT_KEEP_MS)).slice(-REPORTS_MAX);
  const f = path.join(dir, REPORTS_FILE);
  fs.writeFileSync(f + ".tmp", JSON.stringify({agents: Object.fromEntries(keep)}, null, 1) + "\n", {mode: 0o600});
  fs.renameSync(f + ".tmp", f);
}

// Whether the bridge handles this row's report at all: a worker the main session started (no parent), delivered by its
// SubagentHandback (a foreground agent's result goes straight to its caller, which is awake anyway).
export const reportHandled = a => isObj(a) && !a.parent && !a.task;

export const reportLabel = a => one(a && (a.label || a.id), 80) || "a worker"; // also bridge/note-repeat.mjs: which agent a Finished note names
const label = reportLabel;

// The reasons to wake the coordinator that need no gh: [] when none. entry: the report's merge queue entry, if any.
export function reportTriage(a, {reviewer = "UI review:", entry = null} = {}) {
  const res = a && a.result;
  if (!res) return [a && a.invalid ? "its report is invalid: " + one(a.invalid, 160) : "its report has no JSON result block"];
  const why = [];
  if (a.invalid || res.invalid) why.push("its report is invalid: " + one(a.invalid || res.invalid, 160));
  if (res.status !== "done") why.push("status " + res.status);
  // the worker's own words (its question, a handoff's who and what) never go into the row: the coordinator reads them in the report
  if (one(res.question, 10)) why.push("it asks a question");
  const hands = (res.handoff || []).filter(h => handoffWho(h.who) !== "ai");
  if (hands.length) why.push(hands.some(h => handoffWho(h.who) === "user") ? "a handoff for the user" : `a handoff for a person (${hands.length}): a "Tell" row for the user`);
  if (!one(res.proof, 10)) why.push("it gives no proof");
  if (/^\s*Story:/m.test(String(a.brief || ""))) why.push("a Story job: its STORIES check is the coordinator's");
  if (briefHasUiReview(a.brief, reviewer) && !(entry && entry.signoff && entry.signoff.ok)) why.push("a UI job whose reviewer has not signed off (--merge-signoff)");
  return why;
}

// The report's change as a GitHub PR: {ref} (prRef), {why} when it names one the bridge cannot check, or null (none).
// entries: the merge queue's; a worker that queued its PR with --agent <id> is matched even when its report left change out.
export function reportChange(a, entries = []) {
  const res = (a && a.result) || {};
  if (res.change) { try { return {ref: prRef(res.change)}; } catch { return {why: `its change ${one(res.change, 80)} is not a GitHub pull request the bridge can check`}; } }
  const ids = [a && a.id, a && a.aka].filter(Boolean);
  const e = (entries || []).filter(x => x && ids.includes(x.agent)).pop();
  return e ? {ref: prRef(e.url || e.key)} : null;
}
export const queueEntryOf = (entries, ref) => ref ? (entries || []).find(e => e && e.key === ref.key) || null : null;

// The PR (gh pr view --json state,headRefName,commits,mergeCommit,url) against the report:
// {state: "merged", sha} | {state: "wait"} (open and queued) | {state: "wake", why}.
export function reportVerify(res, pr, entry) {
  if (!isObj(pr)) return {state: "wake", why: "gh could not read its PR"};
  const repoName = String(pr.repo || "").split("/").pop();
  const have = (pr.commits || []).map(c => String(c && (c.oid || c) || "").toLowerCase()).filter(Boolean);
  const mine = ((res && res.commits) || []).filter(c => { const r = String(c).trim().split(/\s+/)[1]; return !r || !repoName || r === repoName || r.endsWith("/" + repoName); });
  const missing = resultHashes({commits: mine}).filter(h => !have.some(o => o.startsWith(h)));
  if (missing.length) return {state: "wake", why: `its commit ${missing.slice(0, 3).join(", ")} is not on ${pr.url || "its PR"}`};
  const rb = resultBranch(res);
  if (rb && pr.headRefName && rb.branch !== pr.headRefName) return {state: "wake", why: `it names branch ${one(rb.branch, 80)}, but its PR's branch is ${one(pr.headRefName, 80)}`};
  if (pr.state === "MERGED") return {state: "merged", sha: String(pr.mergeCommit && pr.mergeCommit.oid || "")};
  if (pr.state === "CLOSED") return {state: "wake", why: `${pr.url || "its PR"} was closed without a merge`};
  if (entry && entry.status === "queued") return entry.state && !["waiting", "held", "error"].includes(entry.state) ? {state: "wake", why: queueWhy(entry)} : {state: "wait"};
  return {state: "wake", why: `${pr.url || "its PR"} is open and not in the merge queue`};
}
// A queued entry's state that needs judgment, as words (the merge queue has filed its For Claude row too).
export const queueWhy = e => ({red: `a check failed on ${e.url} (${one(e.why, 80)})`, conflict: `${e.url} conflicts with its base`, signoff: `${e.url} is green but its UI reviewer has not signed off`,
  "no-checks": `no checks ran on ${e.url}`, error: `the merge of ${e.url} failed: ${one(e.why, 100)}`})[e.state] || `${e.url}: ${one(e.state, 40)}`;
// A queue entry that settled since: the report's next step. {state: "merged"} | {state: "wake", why} | null (still waiting).
export function queueSettled(e) {
  if (!e) return {state: "wake", why: "its PR left the merge queue"};
  if (e.status === "merged") return {state: "merged"};
  if (e.status === "closed") return {state: "wake", why: `${e.url} was closed without a merge`};
  if (e.status === "queued" && ["red", "conflict", "signoff", "no-checks"].includes(e.state)) return {state: "wake", why: queueWhy(e)};
  if (e.status === "queued" && e.state === "error" && +e.fails >= 3) return {state: "wake", why: queueWhy(e)};
  return null;
}

// The For Claude row for not_done, or null.
export function notDoneRow(a) {
  const res = (a && a.result) || {};
  if (nothingLeft(res.not_done)) return null;
  return {title: `Left from ${label(a)}: ${one(res.not_done, 140)}`.slice(0, 200), kind: "for-claude", detail: [String(res.not_done), "", `(from worker ${label(a)}'s report; the bridge handled the rest)`].join("\n"), from: {agent: String(a.id)}};
}

// The chat note for a finished report: at most 4 short lines, no URLs, no markdown (to-do #1260; the full report stays behind
// the agent row). Line 1 what changed, then "Proved by:", "For you:", and "Left:" only when not_done names something.
const plain = (v, n) => { // one line, no markdown or URLs, cut at a word
  const t = one(String(v == null ? "" : v).replace(/https?:\/\/\S+/g, "").replace(/[*_`]+/g, "").replace(/\(\s*\)/g, ""), 2000).replace(/\s+([,.;:])/g, "$1").trim();
  return t.length <= n ? t : t.slice(0, n).replace(/\s+\S*$/, "").replace(/[,;:\s]+$/, "") + "...";
};
const firstSentence = (v, n) => { const t = plain(v, 2000), m = /^.*?[.!](?=\s|$)/.exec(t); return plain(m ? m[0] : t, n).replace(/\.$/, ""); };
export function reportNote(a, {todo = null} = {}) {
  const res = (a && a.result) || {};
  const sum = firstSentence(res.summary, 140);
  const lines = [sum ? `Finished: ${label(a)}. ${sum}.` : `Finished: ${label(a)}.`];
  lines.push(`Proved by: ${plain(res.proof, 160) || "nothing recorded"}`);
  const hand = (res.handoff || []).find(h => h && handoffWho(h.who) === "user");
  const q = plain(res.question, 140);
  let you = "nothing";
  if (res.status === "needs-decision" || res.status === "blocked") you = q ? `${res.status === "blocked" ? "unblock: " : "decide: "}${q}` : `${res.status}, see the agent row`;
  else if (hand) you = plain(hand.what || hand.draft || "a step is waiting", 140);
  else if (q) you = q;
  lines.push(`For you: ${you}`);
  if (!nothingLeft(res.not_done)) lines.push(`Left: ${plain(res.not_done, 100)}${todo ? ` (to-do #${todo})` : ""}`);
  return lines.join("\n");
}
// "" when the note may go, else why not (the same rule --say and --done apply: bridge/proof-note.mjs).
export const noteRefusal = text => proofRefusal(text);

// One REPORT row's text (tools/ear-core.mjs prints it as a REPORT line).
// tail (to-do #1354): the failing run's log tail the merge queue already read, so the coordinator needs no gh call to see it.
export const reportWakeText = (id, lbl, why, tail = "") => `agent ${id} "${one(lbl, 80).replace(/"/g, "'")}": ${why.map(w => one(w, 200)).join("; ")}. Read its report and decide.` + (tail ? "\n" + tail : "");
// The queue entry's red log tail as REPORT lines (to-do #1354): on a red-check REPORT the coordinator ran 25 gh log
// look-ups a day (1 to 4 calls each) to read what the merge queue had already read once. "" when the entry is not red.
export const RED_TAIL_LINES = 12, RED_TAIL_CHARS = 1200;
export function redTail(e) {
  if (!isObj(e) || e.state !== "red" || !isObj(e.red) || typeof e.red.tail !== "string" || !e.red.tail.trim()) return "";
  const lines = e.red.tail.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").split("\n").map(l => l.replace(/\s+$/, "")).filter(l => l.trim()).slice(-RED_TAIL_LINES);
  let t = lines.join("\n"); if (t.length > RED_TAIL_CHARS) t = t.slice(-RED_TAIL_CHARS).replace(/^[^\n]*\n/, "");
  return `Log tail of the first failing run (${(e.red.checks || []).map(c => one(c, 40)).join(", ") || "red"}), read once by the merge queue; no gh call needed:\n${t}`;
}

// ---- the hand-back gate (to-do #1354): what a worker can fix itself before its report reaches the coordinator. A done
// report the bridge would bounce (an invalid result block, no proof, a UI job whose reviewer has not signed off) cost a
// REPORT wake (15 a day, 70 coordinator calls, $4.19 measured), and usually a SendMessage back to the same worker. The hook
// asks before the hand-back (POST /v1/handback-check) and refuses it with these words; at most HANDBACK_GATE_MAX times per
// worker, then it goes through and the REPORT wake decides. a: the worker's row; res: its parsed result block (or null);
// problem: why there is none; entry: its PR's merge queue entry. [] when nothing to fix (or not a top-level worker).
export const HANDBACK_GATE_MAX = 2;
export function handbackFixes(a, res, problem = "", {reviewer = "UI review:", entry = null} = {}) {
  if (!reportHandled(a)) return [];
  if (!res) return [`your report has no usable result block (${one(problem || "none found", 160)}): end it with the JSON result block of your brief`];
  const out = [];
  if (res.invalid) out.push(`your result block is invalid: ${one(res.invalid, 160)}`);
  if (res.status !== "done") return out;
  if (!one(res.proof, 10)) out.push("your result block gives no proof: say what shows it works (test names and pass counts, a screenshot path, the commit on its remote)");
  if (briefHasUiReview(a.brief, reviewer) && !(entry && entry.signoff && entry.signoff.ok)) out.push(`your UI reviewer has not signed off${entry ? " on " + entry.url : ""}: finish the review loop first (fix its must-fixes, have it re-walk them), then record it with \`bridge.mjs --merge-signoff <PR URL> --rewalked "<what it re-walked>"\`. If that cannot happen, hand back with status blocked and say why`);
  return out;
}
export const handbackGateText = fixes => `Not delivered yet: the bridge would send this report back to the coordinator (a paid wake) because ${fixes.join("; and ")}. Fix that, then call SubagentHandback again with the whole report.`;

// ---- the self-update (to-do #1049): <state>/self-update.json {pending?: {sha, repo, key, agent, at, cmd}, last?: {...}}
export function selfUpdateLoad(dir) { try { const j = JSON.parse(fs.readFileSync(path.join(dir, SELF_UPDATE_FILE), "utf8")); return isObj(j) ? j : {}; } catch { return {}; } }
export function selfUpdateSave(dir, j) { const f = path.join(dir, SELF_UPDATE_FILE); fs.writeFileSync(f + ".tmp", JSON.stringify(j, null, 1) + "\n", {mode: 0o600}); fs.renameSync(f + ".tmp", f); }
// "owner/repo" from a git remote URL (ssh or https), or "".
export function repoOfRemote(u) {
  const m = /github\.com[:/]+([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(u || "").trim());
  return m ? m[1] : "";
}
