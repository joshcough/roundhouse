// bridge/decisions.mjs — the decisions files (story #247): every Catch up row (a decision Claude made that the user should
// know about, bridge/catchup.mjs) is also written, as a dated entry with its why and a link back, into docs/decisions.md
// of the repo it concerns, so nothing is lost if the Catch up column is never read. A row that names no repo goes to this
// project's own file (the bridge checkout's GitHub repo, or the watcher setting homeRepo).
//
// Two writers, one file each:
//   - the bridge (server.mjs, once a minute: decisionsMark) marks each new Catch up row in todos.json:
//       decision: {repo ("" = this project's own), day (YYYY-MM-DD, local, of its tick), state, pr?, why?}
//       state "pending" (waits for its day's PR), "pr" (written on the PR's branch: pr is its URL), "held" (why: the
//       repo-public word check refused it, tools/public-words.mjs). Only rows ticked since box.decisionsSince (set at
//       the first sweep) are marked; tools/decisions-backfill.mjs asks for the older ones once (BACKFILL_FILE).
//   - the "decisions" watcher (tools/decisions-pr.mjs, decisionsPass) reads todos.json, never writes it: for each repo
//       with pending entries of an earlier day, at most one PR a day (branch decisions-<today>), sent into the merge
//       queue (bridge/mergequeue.mjs). Its own file <state>/decisions-state.json: {repos: {repo: last PR day},
//       rows: {<to-do id>: {state, repo, pr?, why?, at}}}; the bridge copies rows into the to-dos' `decision` (results).
// Served (todos.mjs todosView) on a Catch up row as recorded: {repo, state, text, url?}: the board shows text as one line.
import {CATCH_UP_WORDS} from "./catchup.mjs";
import {publicWordsProblem, ownerRewrite, allowedKinds} from "../tools/public-words.mjs";

export const DECISIONS_PATH = "docs/decisions.md";
export const DECISIONS_STATE_FILE = "decisions-state.json";
export const BACKFILL_FILE = "decisions-backfill.json"; // tools/decisions-backfill.mjs's request; the bridge acts on it and removes it
export const HOME_LABEL = "Roundhouse"; // repo "" in words
export const STATE_ROWS_MAX = 2000;

const REPO_RX = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const one = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
export const dayKey = ms => { const d = new Date(ms); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };

// The GitHub repo (owner/repo) row t concerns, or "" (none: this project's own file). Its own repo, where it came from,
// a github.com link, a change or story reference.
export function decisionRepo(t) {
  const f = isObj(t && t.from) ? t.from : {};
  for (const v of [t && t.repo, f.repo]) if (typeof v === "string" && REPO_RX.test(v)) return v;
  for (const v of [f.url, t && t.url]) { const m = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)(?:[/?#]|$)/.exec(String(v || "")); if (m) return m[1].replace(/\.git$/, ""); }
  for (const v of [f.change, t && t.change, t && t.story]) { const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)[#!]\d+$/.exec(String(v || "")); if (m) return m[1]; }
  return "";
}

// The why of the decision, in one line: the row's own why, else its detail's first paragraph.
function whyOf(t) {
  const w = t.why || String(t.detail || "").split(/\n\s*\n/)[0];
  return one(String(w || "").replace(/^why:\s*/i, ""), 400);
}
// Links back: a github.com link of the row, its change as a pull request, its story as an issue.
function linksOf(t) {
  const f = isObj(t.from) ? t.from : {}, out = [];
  for (const v of [f.url, t.url]) if (/^https:\/\/github\.com\//.test(String(v || ""))) out.push(String(v));
  for (const v of [f.change, t.change]) { const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(String(v || "")); if (m) out.push(`https://github.com/${m[1]}/pull/${m[2]}`); }
  { const m = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/.exec(String(t.story || "")); if (m) out.push(`https://github.com/${m[1]}/issues/${m[2]}`); }
  return [...new Set(out)].slice(0, 3);
}
export const entryMarker = (day, id) => `<!-- decision ${day} #${id} -->`;

// Row t (a done Catch up row) → {id, day, marker, text}: its entry in a decisions file (markdown, the day heading apart).
// owners: the owner's name patterns (tools/public-words.mjs ownerNamesLoad): the name becomes "the owner" in the entry.
export function decisionEntry(t, day = dayKey(t.doneAt || t.created || Date.now()), owners = []) {
  const why = whyOf(t), note = one(t.doneNote, 300), links = linksOf(t);
  const lines = [`### ${one(t.title, 200) || "To-do #" + t.id}`, "",
    `- Worth knowing: ${CATCH_UP_WORDS[t.catchUp] || one(t.catchUp, 40) || "a decision"}`,
    ...(why ? [`- Why: ${why}`] : []),
    ...(note ? [`- What happened: ${note}`] : []),
    `- Link back: to-do #${t.id} (the To-do tab's Catch up)${links.length ? ", " + links.join(", ") : ""}`,
    "", entryMarker(day, t.id)];
  return {id: t.id, day, marker: entryMarker(day, t.id), text: ownerRewrite(lines.join("\n"), owners)};
}
// Why entry e may not go into a public repo, or "" (tools/public-words.mjs; words: the user's private words; repo: where
// it goes, for the product names that repo may carry, PRODUCT_ALLOW).
export const entryProblem = (e, words = [], repo = "") => publicWordsProblem(e.text, words, allowedKinds(repo));

const HEAD = "# Decisions\n\nDecisions made along the way that are worth knowing, one dated entry each. The bridge's decisions job\nwrites them here from its Catch up list; edit or remove an entry freely.\n";
// The file's new text: old (or a new file) with each entry not already in it (by its marker) added under its day heading.
// Days are kept in order: an entry for a day already in the file goes at the end of that day's section.
export function decisionsFileText(old, entries) {
  let s = old && old.trim() ? old.replace(/\s*$/, "\n") : HEAD;
  for (const e of [...entries].sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : a.id - b.id)) {
    if (s.includes(e.marker)) continue;
    const head = `\n## ${e.day}\n`;
    const days = [...s.matchAll(/^## (\d{4}-\d{2}-\d{2})$/gm)];
    const at = days.findIndex(m => m[1] === e.day);
    if (at >= 0) { const end = at + 1 < days.length ? days[at + 1].index : s.length; s = s.slice(0, end).replace(/\s*$/, "\n") + "\n" + e.text + "\n" + (end < s.length ? "\n" + s.slice(end) : ""); continue; }
    const later = days.find(m => m[1] > e.day);
    if (later) s = s.slice(0, later.index) + head.slice(1) + "\n" + e.text + "\n\n" + s.slice(later.index);
    else s = s.replace(/\s*$/, "\n") + head + "\n" + e.text + "\n";
  }
  return s;
}

// The bridge's minute step on todos box (mutates it; answers how many rows changed).
//   words: the user's private words; results: decisions-state.json's rows (the watcher's outcome per row);
//   backfill: mark every Catch up row, however old (once: box.decisionsBackfilled). New rows are checked here, so a
//   refused one is held at once, with its why.
export function decisionsMark(box, {now = Date.now(), words = [], owners = [], results = {}, backfill = false} = {}) {
  let n = 0;
  if (!Number.isFinite(box.decisionsSince)) { box.decisionsSince = now; n++; }
  if (backfill && !box.decisionsBackfilled) { box.decisionsBackfilled = now; n++; }
  for (const t of box.todos || []) {
    if (!t || !t.done || !t.catchUp) continue;
    if (!t.decision) {
      if (!backfill && !((t.doneAt || 0) >= box.decisionsSince)) continue;
      const e = decisionEntry(t, undefined, owners), why = entryProblem(e, words, decisionRepo(t));
      t.decision = {repo: decisionRepo(t), day: e.day, state: why ? "held" : "pending", ...(why ? {why} : {})};
      t.rev = ++box.last; n++;
      continue;
    }
    const r = results[String(t.id)];
    if (!isObj(r) || !["pr", "held"].includes(r.state)) continue;
    const next = {...t.decision, state: r.state, ...(r.repo && REPO_RX.test(r.repo) ? {repo: r.repo} : {})};
    delete next.pr; delete next.why;
    if (r.state === "pr" && typeof r.pr === "string" && /^https:\/\/github\.com\//.test(r.pr)) next.pr = r.pr;
    if (r.state === "held") next.why = one(r.why, 200) || "held back";
    if (JSON.stringify(next) !== JSON.stringify(t.decision)) { t.decision = next; t.rev = ++box.last; n++; }
  }
  return n;
}

// The served line of a row's decision (todosView), or null.
export function decisionServed(d) {
  if (!isObj(d)) return null;
  const repo = d.repo || HOME_LABEL;
  const num = (/\/pull\/(\d+)/.exec(d.pr || "") || [])[1];
  const text = d.state === "pr" ? `Decision logged in ${repo} (${DECISIONS_PATH}${num ? ", PR #" + num : ""})`
    : d.state === "held" ? `Decision not logged in ${repo}: held back, ${d.why || "the public word check refused it"}`
    : `Decision will be logged in ${repo} (${DECISIONS_PATH}, next daily PR)`;
  return {repo, state: d.state, text, ...(d.state === "pr" && d.pr ? {url: d.pr} : {})};
}

// ---------------------------------------------------------------- the watcher's pass (tools/decisions-pr.mjs)
const json = s => { try { return JSON.parse(s); } catch { return undefined; } };
const b64 = s => Buffer.from(s, "utf8").toString("base64");
const unb64 = s => Buffer.from(String(s || "").replace(/\s/g, ""), "base64").toString("utf8");
export const MANUAL_MERGE_RX = /\b(?:no auto-?merges?|never auto-?merge|do not auto-?merge|don't auto-?merge|merges? (?:are|is) (?:manual|by hand)|merge by hand only|merge queue: off)\b/i;

// The rows the pass works on: done Catch up rows marked pending, of a day before today, not yet settled by the pass.
export function pendingRows(box, state, today) {
  const rows = isObj(state.rows) ? state.rows : {};
  return (box.todos || []).filter(t => t && t.done && t.catchUp && isObj(t.decision) && t.decision.state === "pending" && t.decision.day < today && !isObj(rows[String(t.id)]));
}

// One repo's PR: branch decisions-<today> from the default branch, docs/decisions.md with the entries added (one commit,
// by author), a PR (or the open one on that branch). Answers {url, manual: "" | why it merges by hand, changed}.
// gh(args, input?) → {ok, out, err}.
export function openDecisionsPr(gh, repo, entries, {today, author}) {
  const call = (args, input) => { const r = gh(args, input); return r; };
  const must = (args, what, input) => { const r = call(args, input); if (!r.ok) throw new Error(`${repo}: ${what}: ${String(r.err || "failed").split("\n")[0].slice(0, 200)}`); return r; };
  const info = json(must(["api", `repos/${repo}`], "read the repo").out) || {};
  const base = String(info.default_branch || "main"), branch = `decisions-${today}`;
  const sha = ((json(must(["api", `repos/${repo}/git/ref/heads/${base}`], "read " + base).out) || {}).object || {}).sha;
  if (!/^[0-9a-f]{40}$/.test(String(sha))) throw new Error(`${repo}: no commit at ${base}`);
  const mk = call(["api", "-X", "POST", `repos/${repo}/git/refs`, "-f", `ref=refs/heads/${branch}`, "-f", `sha=${sha}`]);
  if (!mk.ok && !/already exists/i.test(mk.err)) throw new Error(`${repo}: make branch ${branch}: ${String(mk.err).split("\n")[0].slice(0, 200)}`);
  const cur = call(["api", `repos/${repo}/contents/${DECISIONS_PATH}?ref=${branch}`]);
  const curJ = cur.ok ? json(cur.out) || {} : {};
  if (!cur.ok && !/not found|404/i.test(cur.err)) throw new Error(`${repo}: read ${DECISIONS_PATH}: ${String(cur.err).split("\n")[0].slice(0, 200)}`);
  const old = cur.ok ? unb64(curJ.content) : "";
  const text = decisionsFileText(old, entries), changed = text !== old;
  if (changed) {
    const body = {message: `Decisions: ${entries.length} ${entries.length === 1 ? "entry" : "entries"} (${today})`, content: b64(text), branch, ...(curJ.sha ? {sha: curJ.sha} : {}), ...(author ? {author, committer: author} : {})};
    must(["api", "-X", "PUT", `repos/${repo}/contents/${DECISIONS_PATH}`, "--input", "-"], "write " + DECISIONS_PATH, JSON.stringify(body));
  }
  let url = "";
  const list = call(["pr", "list", "-R", repo, "--head", branch, "--state", "open", "--json", "url"]);
  const open = list.ok ? json(list.out) : null;
  if (Array.isArray(open) && open[0] && open[0].url) url = String(open[0].url);
  else {
    const prBody = `Decisions made along the way, added to ${DECISIONS_PATH} by the bridge's decisions job: one dated entry each, with its why and a link back. Opened and merged by the bridge's merge queue; edit the file freely.`;
    const r = must(["pr", "create", "-R", repo, "--head", branch, "--base", base, "--title", `Decisions: ${today}`, "--body", prBody], "open the PR");
    url = (String(r.out).match(/https:\/\/github\.com\/\S+\/pull\/\d+/) || [""])[0];
    if (!url) throw new Error(`${repo}: gh pr create printed no PR URL`);
  }
  // The repo's own merge rule (bridge/mergequeue.mjs repoMergeRule, read through the API: no checkout here)
  let manual = "";
  const rc = call(["api", `repos/${repo}/contents/.roundhouse.json?ref=${base}`]);
  if (rc.ok) { const j = json(unb64((json(rc.out) || {}).content)); if (isObj(j) && (j.merge === "manual" || j.merge === false)) manual = ".roundhouse.json says merges are by hand"; }
  if (!manual) { const cm = call(["api", `repos/${repo}/contents/CLAUDE.md?ref=${base}`]); if (cm.ok && MANUAL_MERGE_RX.test(unb64((json(cm.out) || {}).content))) manual = "its CLAUDE.md says merges are by hand"; }
  return {url, manual, changed, branch};
}

// The pass. box: todos.json (read only); state: decisions-state.json (mutated); words: private words; homeRepo: where
// rows with no repo go ("" = they wait); author: {name, email} or null; queue(url, branch): into the merge queue.
// Answers {opened: [{repo, url, n, manual}], held: [{id, why}], errors: [text], waiting: n}.
export function decisionsPass({box, state, gh, now = Date.now(), words = [], owners = [], homeRepo = "", author = null, queue = () => {}}) {
  const today = dayKey(now);
  if (!isObj(state.repos)) state.repos = {};
  if (!isObj(state.rows)) state.rows = {};
  const out = {opened: [], held: [], errors: [], waiting: 0};
  const byRepo = new Map();
  out.waiting = (box.todos || []).filter(t => t && t.done && t.catchUp && isObj(t.decision) && t.decision.state === "pending" && t.decision.day >= today).length; // today's: tomorrow's PR
  for (const t of pendingRows(box, state, today)) {
    const repo = t.decision.repo || homeRepo;
    if (!repo || !REPO_RX.test(repo)) { out.waiting++; continue; }
    if (!byRepo.has(repo)) byRepo.set(repo, []);
    byRepo.get(repo).push(t);
  }
  for (const [repo, rows] of byRepo) {
    if (state.repos[repo] === today) { out.waiting += rows.length; continue; } // one PR per repo per day
    const ok = [];
    for (const t of rows) {
      const e = decisionEntry(t, t.decision.day, owners), why = entryProblem(e, words, repo);
      if (why) { state.rows[String(t.id)] = {state: "held", repo, why, at: now}; out.held.push({id: t.id, why}); } else ok.push(e);
    }
    if (!ok.length) continue;
    try {
      const r = openDecisionsPr(gh, repo, ok, {today, author});
      state.repos[repo] = today;
      for (const e of ok) state.rows[String(e.id)] = {state: "pr", repo, pr: r.url, at: now};
      if (!r.manual) queue(r.url, r.branch);
      out.opened.push({repo, url: r.url, n: ok.length, manual: r.manual});
    } catch (err) { out.errors.push(String(err && err.message || err)); }
  }
  const keys = Object.keys(state.rows);
  if (keys.length > STATE_ROWS_MAX) for (const k of keys.sort((a, b) => (state.rows[a].at || 0) - (state.rows[b].at || 0)).slice(0, keys.length - STATE_ROWS_MAX)) delete state.rows[k];
  return out;
}
