// bridge/todo-job-parts.mjs: a job in parts (story #460, docs/plans/2026-12-22-todo-job-parts.md). A to-do of several
// PRs keeps them as `parts` on the one row, so the board draws one Working card with a checklist instead of several rows
// that leave Working and come back. Not to-do #283's detail parts (why / steps / done when): those are words of one row.
//   parts: [{n, title, issue?, agent?, label?, change?, url?, st?, parked?, done?, doneAt?, doneNote?}], at most JOB_PARTS_MAX.
//   issue: its GitHub sub-issue (owner/repo#m; story #460 AC7, tools/stories.mjs parts).
//   n: 1-based, stable. agent / label: the part's worker. change: its PR (a Changes row id); url: that change's link,
//   copied by the settle. st: the worker's state as last seen (a fact; views/parts.mjs words it). parked: not doing it
//   now (it keeps the row open). done / doneAt / doneNote: ticked by its merge (or by hand, --todo-part <row> <n> --done).
// Ticking is the settle's (bridge/todos.mjs todosSettle, the one-minute loop): never a model turn. Pure: the callers save.
import {agentOk, TODO_SWEPT_MS} from "./todos.mjs";

export const JOB_PARTS_MAX = 12;
export const JOB_PART_TITLE_MAX = 200;
const fail = (code, message) => Object.assign(new Error(message), {code});
const one = (s, n) => String(s == null ? "" : s).replace(/\s+/g, " ").trim().slice(0, n);
const refOf = c => c.ref || ((/[!#]\d+$/.exec(c.id) || [])[0]) || c.id;
const CHANGE_RX = /^[A-Za-z0-9._!#/-]{1,80}$/;
const ISSUE_RX = /^[A-Za-z0-9_.-]{1,39}\/[A-Za-z0-9_.-]{1,100}#[1-9]\d{0,8}$/;
// A part's sub-issue (owner/repo#m), "" for none; anything else is refused.
function issueArg(v) {
  const x = one(v, 160);
  if (!x || x.toLowerCase() === "none") return "";
  if (!ISSUE_RX.test(x) || x.includes("..")) throw fail(400, "a part's issue is owner/repo#12, not " + JSON.stringify(x.slice(0, 60)));
  return x;
}

// The parts of a new row from the CLI's --part list (an array of titles, or one string): [] when none.
export function jobPartsParse(list) {
  const items = (Array.isArray(list) ? list : list == null ? [] : [list]).map(x => one(x, JOB_PART_TITLE_MAX + 1)).filter(Boolean);
  if (items.length > JOB_PARTS_MAX) throw fail(400, "at most " + JOB_PARTS_MAX + " parts on a to-do");
  for (const s of items) if (s.length > JOB_PART_TITLE_MAX) throw fail(400, "a part's title is at most " + JOB_PART_TITLE_MAX + " characters");
  return items.map((title, k) => ({n: k + 1, title}));
}

// Whether a part is still to do (not done, not parked), and whether the row's parts are all done.
export const jobPartOpen = p => !p.done && !p.parked;
export const jobPartsAllDone = t => Array.isArray(t.parts) && t.parts.length > 0 && t.parts.every(p => p.done);
export const jobPartsHasOpen = t => Array.isArray(t.parts) && t.parts.some(p => !p.done);

// A worker started on row t (its brief's "To-do: #n", or --todo-start): put it on the part it already holds, else the part
// its brief's "Part: n" names (a.todoPart; story #460 AC8) when that one is open with no worker (else on none: a worker
// briefed for one part never takes another, whose merge would then tick it unbuilt), else, with no "Part:" line, the
// first open part with no worker. Answers whether a part changed.
export function jobPartAssign(t, a) {
  if (!Array.isArray(t.parts) || !a || !a.id) return false;
  if (t.parts.some(p => jobPartOpen(p) && (p.agent === a.id || (a.aka && p.agent === a.aka)))) return false;
  const p = a.todoPart ? t.parts.find(x => x.n === a.todoPart && jobPartOpen(x) && !x.agent) : t.parts.find(x => jobPartOpen(x) && !x.agent);
  if (!p) return false;
  p.agent = a.id; p.label = one(a.label || a.id, 80); p.st = a.state || "running";
  return true;
}

// The action `part` (this Mac only; the CLI's --todo-part): body {title} adds one; body {n, agent?, change?, park?, done?}
// changes part n. agent / change "none" clears it. Answers {changed, part}.
export function jobPartAct(t, body, findAgent, findChange, now) {
  const b = body && typeof body === "object" ? body : {};
  if (t.done) throw fail(400, "#" + t.id + " is done; mark it not done first");
  const parts = Array.isArray(t.parts) ? t.parts : [];
  if (b.n == null || b.n === "") {
    const title = one(b.title, JOB_PART_TITLE_MAX + 1);
    if (!title) throw fail(400, "part needs a title (--todo-part " + t.id + " \"<what this part does>\") or a part number");
    if (title.length > JOB_PART_TITLE_MAX) throw fail(400, "a part's title is at most " + JOB_PART_TITLE_MAX + " characters");
    if (parts.length >= JOB_PARTS_MAX) throw fail(400, "#" + t.id + " already has " + JOB_PARTS_MAX + " parts");
    const p = {n: parts.reduce((m, x) => Math.max(m, x.n), 0) + 1, title};
    if (b.issue != null) { const i = issueArg(b.issue); if (i) p.issue = i; }
    t.parts = [...parts, p];
    return {changed: true, part: p};
  }
  const p = parts.find(x => x.n === +String(b.n).replace(/^#/, ""));
  if (!p) throw fail(404, "#" + t.id + " has no part " + String(b.n).slice(0, 12) + (parts.length ? " (parts 1 to " + parts.length + ")" : " (it has no parts: --todo-part " + t.id + " \"<title>\" adds one)"));
  const before = JSON.stringify(p);
  if (b.title != null && one(b.title, JOB_PART_TITLE_MAX)) p.title = one(b.title, JOB_PART_TITLE_MAX);
  if (b.issue != null && b.issue !== "") { const i = issueArg(b.issue); if (i) p.issue = i; else delete p.issue; }
  if (b.agent != null && b.agent !== "") {
    const v = one(b.agent, 64);
    if (v.toLowerCase() === "none") { delete p.agent; delete p.label; delete p.st; }
    else { const a = findAgent(v); if (!a) throw fail(400, "no agent " + v + ": start it first"); p.agent = a.id; p.label = one(a.label || a.id, 80); p.st = a.state || "running"; }
  }
  if (b.change != null && b.change !== "") {
    const v = one(b.change, 80);
    if (v.toLowerCase() === "none") { delete p.change; delete p.url; }
    else {
      if (!CHANGE_RX.test(v)) throw fail(400, "a change is a Changes row id (owner/repo#12), not " + JSON.stringify(v));
      const c = findChange(v);
      p.change = c ? c.id : v;
      if (c && c.url) p.url = String(c.url).slice(0, 300); else delete p.url;
    }
  }
  if (b.park === true) p.parked = true;
  if (b.park === false) delete p.parked;
  if (b.done === true && !p.done) { p.done = true; p.doneAt = now; p.doneNote = "ticked by hand"; delete p.parked; }
  if (b.done === false && p.done) { delete p.done; delete p.doneAt; delete p.doneNote; }
  return {changed: JSON.stringify(p) !== before, part: p};
}

// One open row's parts against the loaded agents and changes (null: not loaded, those checks wait). Each open part:
// st follows its worker; a worker that reported done gives the part its change; done with no change at all ticks it;
// its change merged ticks it. Answers {moved, ticked: [n]}.
export function jobPartsSettle(t, agents, changes, swept, now) {
  let moved = false;
  const ticked = [];
  const findChange = id => {
    if (!changes) return null;
    let x = changes.find(y => y && y.id === id);
    if (!x && Array.isArray(swept)) { const tomb = swept.find(s => s && s.row && s.row.id === id && now - (+s.at || 0) < TODO_SWEPT_MS); if (tomb) x = tomb.row; }
    return x || null;
  };
  const tick = (p, note) => { p.done = true; p.doneAt = now; p.doneNote = note; ticked.push(p.n); moved = true; };
  for (const p of t.parts || []) {
    if (p.done) continue;
    if (p.agent && agents) {
      const a = agents.find(y => y.id === p.agent) || agents.find(y => y.aka === p.agent);
      if (a) {
        const st = a.state === "done" && !agentOk(a) ? "reported" : a.state || "";
        if ((p.st || "") !== st) { if (st) p.st = st; else delete p.st; moved = true; }
        if (agentOk(a) && !p.change && a.change) { p.change = a.change; moved = true; }
        if (agentOk(a) && !p.change && !p.parked) { tick(p, "done by " + (p.label || p.agent) + " (no PR)"); continue; }
      }
    }
    if (p.change && changes) {
      const c = findChange(p.change);
      if (c && c.url && p.url !== c.url) { p.url = String(c.url).slice(0, 300); moved = true; }
      if (c && c.state === "merged") tick(p, "PR " + refOf(c) + " merged");
    }
  }
  return {moved, ticked};
}

// The part a row waits on next (story #460 AC8): the first open part with no worker, or null. After a part ticks, a row
// with one is ready again (todosSettle answers it in ready: TODO READY names the part).
export const jobPartNext = t => Array.isArray(t.parts) ? t.parts.find(p => jobPartOpen(p) && !p.agent) || null : null;
// The TODO READY text of row t: its title, and the part to start when it has one ("Job · part 2 of 3: Draw the card").
export function jobPartReadyText(t) {
  const p = jobPartNext(t);
  return p ? t.title + " · part " + p.n + " of " + t.parts.length + ": " + p.title + (p.issue ? " (" + p.issue + ")" : "") : t.title;
}

// The served parts: as stored (every key absent when empty).
export const jobPartsServed = parts => parts.map(p => {
  const out = {n: p.n, title: p.title};
  for (const k of ["issue", "agent", "label", "change", "url", "st", "doneNote"]) if (p[k]) out[k] = p[k];
  if (p.parked) out.parked = true;
  if (p.done) { out.done = true; if (p.doneAt) out.doneAt = p.doneAt; }
  return out;
});
