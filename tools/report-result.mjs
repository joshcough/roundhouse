// tools/report-result.mjs — a worker's result block (docs/plans in claude-skills: 2026-12-12-instructions-to-code.md,
// items 1 and 2): the LAST JSON object in a report whose `status` is done, needs-decision, blocked or failed. Used by the
// hook (it reads the whole hand-back before clipping the text to 8 KB, so a long report keeps its block) and by the bridge
// (bridge/agents.mjs: a report that came without the hook's field). Pure: no imports, no I/O.
// Every field is cut to a size and its type checked; nothing here is ever run, only stored and shown.
export const RESULT_STATUSES = ["done", "needs-decision", "blocked", "failed"];
export const RESULT_SCAN_BYTES = 256 * 1024; // the tail of the text searched (a report is far smaller)
const SCAN_STARTS = 400;        // `{` positions tried from the end, at most
const OBJECT_MAX = 64 * 1024;   // a result block longer than this is not one (bounds the work)
const MAX = {question: 1000, default: 500, proof: 2000, summary: 1000, not_done: 2000, branch: 300, change: 300};

// THE schema of a worker's report: the one place the fields and their meanings are written. The brief templates in the
// coordinator skill are generated from it (`node tools/report-result.mjs --result-template`) and a test fails when one drifts.
export const REPORT_FIELDS = [
  {name: "status", example: "done|needs-decision|blocked|failed", meaning: "how the job ended (required)"},
  {name: "question", example: "", meaning: "needs-decision only: the one question for the user"},
  {name: "default", example: "", meaning: "needs-decision only: what you did meanwhile / will do if no answer"},
  {name: "proof", example: "what shows it works: test names + pass counts, screenshot paths, commit on remote", meaning: "what shows it works"},
  {name: "summary", example: "one plain sentence: what changed", meaning: "free text, one sentence, for the banner and the result row"},
  {name: "commits", example: ["<hash> <repo>"], meaning: "commit hashes, \"<hash> <repo>\""},
  {name: "branch", example: "<repo>:<branch> or empty", meaning: "the branch the work is on"},
  {name: "change", example: "<change id> or empty", meaning: "a change (PR/MR) id only, e.g. \"owner/repo#12\" or its URL: never a sentence (that goes in summary)"},
  {name: "not_done", example: "what is left or unproved", meaning: "what is left or unproved"},
  {name: "handoff", example: [{who: "", what: "", link: "", draft: ""}], meaning: "optional: one entry per thing left for another person; who is a real person, never the coordinator, Claude or the user"},
];
// The JSON template a brief shows the worker, built from REPORT_FIELDS (one field per line group, as the skill prints it).
export const reportTemplate = () => "{" + REPORT_FIELDS.map(f => JSON.stringify(f.name) + ":" + JSON.stringify(f.example)).join(",\n ") + "}";
// A change id is one token: an id ("owner/repo#12", "shop!41"), "#12", or a URL. A sentence is not one.
export const isChangeId = v => typeof v === "string" && /^[^\s]{1,300}$/.test(v.trim()) && /[#!\/]\d|^https?:\/\//.test(v.trim());
export const RESULT_COMMITS_MAX = 20, RESULT_HANDOFF_MAX = 5;
// Who a handoff's `who` really is: "ai" (the coordinator, Claude, a worker: work for the AI, never a "Tell ..." row for
// the user), "user" (the user himself: his own to-do, not someone to tell) or "person" (anyone else: a "Tell <who>" row).
const HANDOFF_AI = /^(?:the\s+|my\s+|your\s+)?(?:coordinator|claude|me|myself|self|ai|assistant|main(?:\s+session)?|main\s+claude|worker|agent|orchestrator|bridge)\b/i;
const HANDOFF_USER = /^(?:the\s+)?(?:user|you|yourself|owner)\b/i;
export function handoffWho(who) {
  const w = String(who || "").trim().replace(/^[@"'`(\[]+/, "");
  if (HANDOFF_AI.test(w)) return "ai";
  if (HANDOFF_USER.test(w)) return "user";
  return "person";
}
const HANDOFF_MAX = {who: 80, what: 2000, link: 500, draft: 4000}; // what: a row title, kept whole (to-do #2190; 200 cut #1976 mid-word)

const str = (v, max) => typeof v === "string" ? v.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max) : "";

// The end of the JSON object that starts at s[i] ("{"), or -1: braces counted outside strings.
function objectEnd(s, i) {
  let depth = 0, inStr = false, esc = false;
  for (let k = i, stop = Math.min(s.length, i + OBJECT_MAX); k < stop; k++) {
    const c = s[k];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === "\"") inStr = false; continue; }
    if (c === "\"") inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return k;
  }
  return -1;
}

// Why a report has no usable result block (shown on the worker row as "Report invalid: <why>"): `text` is the whole report.
export function reportProblem(text) {
  const t = typeof text === "string" ? text : "";
  const r = reportResult(text);
  if (r) return r.invalid || "";
  if (!/\{/.test(t)) return "the report has no JSON result block (text only)";
  return /"status"/.test(t) ? "the result block's status is not done, needs-decision, blocked or failed, or the JSON is cut off" : "the result block has no status";
}

// The cleaned result block of `text` (a string, or an object that already is one), or null when there is none.
export function reportResult(text) {
  if (text && typeof text === "object" && !Array.isArray(text)) return cleanResult(text);
  if (typeof text !== "string" || !text.includes("status")) return null;
  const s = text.length > RESULT_SCAN_BYTES ? text.slice(-RESULT_SCAN_BYTES) : text;
  let tries = 0;
  for (let i = s.lastIndexOf("{"); i >= 0 && tries < SCAN_STARTS; i = i > 0 ? s.lastIndexOf("{", i - 1) : -1, tries++) {
    const end = objectEnd(s, i);
    if (end < 0) continue;
    let j; try { j = JSON.parse(s.slice(i, end + 1)); } catch { continue; }
    const r = cleanResult(j);
    if (r) return r;
  }
  return null;
}

// {status, question?, default?, proof?, not_done?, commits?, branch?, change?, handoff?} with only well-typed, cut
// fields; null when `j` has no known status.
export function cleanResult(j) {
  if (!j || typeof j !== "object" || Array.isArray(j)) return null;
  const status = String(j.status == null ? "" : j.status).trim().toLowerCase();
  if (!RESULT_STATUSES.includes(status)) return null;
  const out = {status};
  for (const k of Object.keys(MAX)) { const v = str(j[k], MAX[k]); if (v) out[k] = v; }
  if (out.change && !isChangeId(out.change)) { // a sentence in `change`: kept as the summary (never matched to a change), and the report is flagged
    if (!out.summary) out.summary = out.change.slice(0, MAX.summary);
    delete out.change;
    out.invalid = "change must be a change id, not a sentence (put the sentence in summary)";
  }
  if (typeof j.invalid === "string" && j.invalid.trim() && !out.invalid) out.invalid = str(j.invalid, 300); // set by the hook's own pass
  const commits = (Array.isArray(j.commits) ? j.commits : typeof j.commits === "string" ? j.commits.split(",") : []).map(c => str(c, 200)).filter(Boolean).slice(0, RESULT_COMMITS_MAX);
  if (commits.length) out.commits = commits;
  const hand = (Array.isArray(j.handoff) ? j.handoff : []).filter(h => h && typeof h === "object" && !Array.isArray(h)).map(h => {
    const o = {};
    for (const k of Object.keys(HANDOFF_MAX)) { const v = str(h[k], HANDOFF_MAX[k]); if (v) o[k] = k === "draft" ? v : v.replace(/\s+/g, " "); }
    return o;
  }).filter(h => h.who && h.what).slice(0, RESULT_HANDOFF_MAX);
  if (hand.length) out.handoff = hand;
  return out;
}

// The commit hashes in a result's `commits` ("<hash> <repo>", or a bare hash): lower-case hex 7 to 40, no repeats.
export const resultHashes = r => [...new Set(((r && r.commits) || []).map(c => String(c).trim().split(/\s+/)[0].toLowerCase()).filter(h => /^[0-9a-f]{7,40}$/.test(h)))];
// A result's `branch` ("<repo>:<branch>", or a bare branch): {repo?, branch} or null.
export function resultBranch(r) {
  const s = String((r && r.branch) || "").trim();
  if (!s) return null;
  const m = /^([A-Za-z0-9_][A-Za-z0-9._\/-]{0,99}):([A-Za-z0-9_][A-Za-z0-9._\/-]{0,199})$/.exec(s);
  return m ? {repo: m[1], branch: m[2]} : {branch: s};
}

if (process.argv[2] === "--result-template" && import.meta.url === "file://" + process.argv[1]) console.log(reportTemplate());
