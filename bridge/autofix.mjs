// bridge/autofix.mjs: auto-fix (story #327, docs/plans/2026-12-18-autofix.md). With a repo's switch on, one of his own
// (role mine) draft or open changes whose pipeline turns failed, or that gets a new review comment, makes ONE For Claude
// to-do naming the change and the reason (the words of Fix it), never two for one event; at most AUTOFIX_MAX tries a
// change, then one For you row says auto-fix gave up. Review and watch changes are never armed. This file files, refreshes,
// ticks and parks to-dos and nothing else: no forge call, no merge, no process (imports: node:fs, node:path, ./changes.mjs,
// ./todos.mjs; tests/autofix.test.mjs holds the allow-list).
// State, <bridge state>/autofix.json (absent: every repo off; a file that does not parse: auto-fix does nothing):
//   {repos: {<repo key>: {on: true, at, seen?}}, changes: {<change id>: {repo, pipe, k, armedAt, base: [key], tries: [try], gaveUp}}}
//   repo key: changes.mjs changeRepoKey (owner/name, lowercased). A repo that is off has no entry.
//   try: {n, todo, at, keys: [key], adopted?}: one fix row (its own, or a red row another loop filed that it adopted).
// Event keys (each used once for good: in base, or in exactly one try's keys):
//   pipeline:<change id>:<k>   k counts the change's edges into "failed" (a row has no sha or run id). Known limit: a
//                              re-run that fails again between two Changes rounds with no other state seen is no new event.
//   comment:<review row ext>   one per review to-do (tools/review-comments.mjs: bots, his own and old comments already out)
// Never a second row for one red check (a pipeline key): an open red row of the CI watcher (source ci, ext
// ci:github:<repo>:<workflow>:<branch>) or of the merge queue (watch merge, key pr:<repo>:<n>:red) is ADOPTED; with none,
// while the CI watcher covers the repo the key is HELD (its row comes within a pass; a check it never files is not
// auto-fixed, Fix it covers it); otherwise auto-fix files its own row. The live merger's rows carry no repo: never matched.
// After a give-up, matching red rows are parked in Later (story #253), so the CI watcher's reopened row stops too.
// Switch on: what is true now (red, commented) is the baseline and is not fixed; only what happens after. Off: no new
// tries; its queued rows tick. The tries are kept, so off and on again cannot reset the cap.
import fs from "node:fs";
import path from "node:path";
import {changeRepoKey} from "./changes.mjs";
import {todosAdd, todoRefresh, todoAutoTick, todosAct, todoStarted} from "./todos.mjs";

export const AUTOFIX_MAX = 3;
export const AUTOFIX_REPOS_MAX = 50;
export const AUTOFIX_FILE = "autofix.json";
const REPO_KEY = /^[a-z0-9._-]{1,100}(\/[a-z0-9._-]{1,100}){0,4}$/;
const LIVE = s => s === "draft" || s === "open";
const lc = v => String(v == null ? "" : v).toLowerCase();
const fail = (code, message) => Object.assign(new Error(message), {code});

export const autofixEmpty = () => ({repos: {}, changes: {}});
// The state, or an empty one when there is no file; null when it does not parse (callers then do nothing).
export function autofixLoad(file) {
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch (err) { return autofixEmpty(); }
  try {
    const j = JSON.parse(raw);
    if (!j || typeof j !== "object" || Array.isArray(j)) return null;
    const st = autofixEmpty();
    for (const [k, v] of Object.entries(j.repos && typeof j.repos === "object" ? j.repos : {})) if (REPO_KEY.test(k) && v && v.on === true) st.repos[k] = {on: true, at: +v.at || 0, ...(v.seen ? {seen: true} : {})};
    for (const [id, e] of Object.entries(j.changes && typeof j.changes === "object" ? j.changes : {})) {
      if (!e || typeof e !== "object") continue;
      st.changes[id] = {repo: String(e.repo || ""), pipe: String(e.pipe || "none"), k: Math.max(0, Math.floor(+e.k || 0)), armedAt: +e.armedAt || 0,
        base: Array.isArray(e.base) ? e.base.map(String) : [],
        tries: (Array.isArray(e.tries) ? e.tries : []).filter(t => t && Number.isInteger(t.todo)).map(t => ({n: +t.n || 0, todo: t.todo, at: +t.at || 0, keys: Array.isArray(t.keys) ? t.keys.map(String) : [], ...(t.adopted ? {adopted: true} : {}), ...(+t.over ? {over: +t.over} : {})})),
        gaveUp: Number.isInteger(e.gaveUp) ? e.gaveUp : 0};
    }
    return st;
  } catch (err) { return null; }
}
export function autofixSave(file, st) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(st, null, 1));
  fs.renameSync(tmp, file);
}

// The switch: {repo, on}. Answers whether it changed. Throws {code: 400} with fixed words (a value is never echoed).
export function autofixSet(st, repo, on, now = Date.now()) {
  const k = lc(String(repo == null ? "" : repo).trim());
  if (!REPO_KEY.test(k) || k.includes("..")) throw fail(400, "repo is the repo's owner/name, as the MRs filters list it");
  if (on !== true && on !== false) throw fail(400, "on is true or false");
  if (!on) { if (!st.repos[k]) return false; delete st.repos[k]; return true; }
  if (st.repos[k]) return false;
  if (Object.keys(st.repos).length >= AUTOFIX_REPOS_MAX) throw fail(400, "at most " + AUTOFIX_REPOS_MAX + " repos have auto-fix on");
  st.repos[k] = {on: true, at: now};
  return true;
}

// Whether the CI watcher files red rows for a repo's PR branches: GitHub, on, every branch, the repo named or its owner
// named, not excluded. ci: the "ci" part of watchers.json (watcherConfigCheck's fields); host: the bridge's code host.
export function autofixCovers(ci, host) {
  const c = ci && typeof ci === "object" ? ci : {};
  if (host === "gitlab" || c.on !== true || c.branches === "default") return () => false;
  const list = v => (Array.isArray(v) ? v : []).map(lc);
  const owners = list(c.owners), repos = list(c.repos), exclude = list(c.exclude);
  return key => !!key && !exclude.includes(key) && (repos.includes(key) || owners.includes(key.split("/")[0]));
}

// ci-watch.mjs extOf's branch cleaning (kept in step by a test).
const cleanBranch = b => String(b).replace(/[^A-Za-z0-9._\/#@!+=-]/g, "-").replace(/\.\.+/g, ".");
const numberOf = id => (/[!#](\d+)$/.exec(String(id)) || [])[1] || "";
// The open red rows other loops filed for change c (decision 6), oldest first: the CI watcher's for its branch, the merge
// queue's for its number. Compared lowercased (gh keeps the case of owner and repo).
export function autofixRedRows(c, todos) {
  const R = changeRepoKey(c), N = numberOf(c.id), B = c.source ? lc(cleanBranch(c.source)) : "";
  if (!R) return [];
  const ciPre = "ci:github:" + R + ":", mq = N ? "pr:" + R + ":" + N + ":red" : null;
  return todos.filter(t => !t.done && (
    (t.source === "ci" && B && lc(t.ext).startsWith(ciPre) && (/^\d+:(.*)$/.exec(lc(t.ext).slice(ciPre.length)) || [])[1] === B) ||
    (mq && t.watch && t.watch.id === "merge" && lc(t.watch.key) === mq)));
}

const reviewRows = (c, todos) => todos.filter(t => t.source === "review" && t.change === c.id && t.ext);
const keyOfReview = t => "comment:" + t.ext;
const used = e => new Set([...e.base, ...e.tries.flatMap(t => t.keys)]);
const rowOf = (todos, id) => todos.find(t => t.id === id) || null;
// A try is over when its row is done or gone, or its worker reported done and the change is waiting on its merge.
// A try is over for good once seen over (review 1: the CI watcher reopens the same row on its next red run; that is a new
// try, never the old one alive again): `over` is stamped by the pass.
const tryLive = (todos, tr) => { if (tr.over) return false; const t = rowOf(todos, tr.todo); return !!t && !t.done && !(t.work && t.work.st === "merge"); };
export const autofixArmed = (c, st) => !!c && (c.role || "mine") === "mine" && LIVE(c.state) && !!st.repos[changeRepoKey(c)];

// The reasons a try's keys name now, in Fix it's words ("pipeline failed, 2 new comments").
function reasons(keys) {
  const p = keys.some(k => k.startsWith("pipeline:")), n = keys.filter(k => k.startsWith("comment:")).length;
  return [p ? "pipeline failed" : "", n ? n + " new comment" + (n === 1 ? "" : "s") : ""].filter(Boolean).join(", ");
}
export const autofixTitle = (c, keys, n) => "Fix change " + c.id + ": " + reasons(keys) + " (auto-fix " + n + " of " + AUTOFIX_MAX + ")";
// One plain detail (a fold rewrites it whole: todoRefresh changes title and detail only).
export function autofixDetail(c, keys, todos, repo) {
  const links = keys.filter(k => k.startsWith("comment:")).map(k => todos.find(t => t.source === "review" && keyOfReview(t) === k)).filter(Boolean).map(t => t.url || "").filter(Boolean);
  const pipe = keys.some(k => k.startsWith("pipeline:"));
  const steps = [c.url ? "Open the change: " + c.url : "Open change " + c.id + "."];
  if (pipe) steps.push("Find why its checks failed, fix it on its branch" + (c.source ? " " + c.source : "") + " and push.");
  if (links.length) steps.push("Answer or resolve each new comment" + (pipe ? "" : " (fix the code on its branch" + (c.source ? " " + c.source : "") + " and push when one asks for a change)") + ":\n" + links.map(u => "   " + u).join("\n"));
  return ["Auto-fix is on for " + repo + ": " + reasons(keys) + " on " + c.id + ". Nothing is merged by auto-fix.", "",
    "Steps:", ...steps.map((s, i) => (i + 1) + ". " + s), "",
    "Done when " + [pipe ? "the checks are green" : "", links.length ? "the comments are answered" : ""].filter(Boolean).join(" and ") + "."].join("\n");
}
function giveUpDetail(c, parked) {
  return ["Claude had " + AUTOFIX_MAX + " fix tries on " + c.id + " and it still needs work. Auto-fix stops here so a loop cannot burn tokens.",
    ...(parked.length ? ["", "Its red CI row" + (parked.length === 1 ? " #" + parked[0] + " is" : "s " + parked.map(n => "#" + n).join(", ") + " are") + " in Later: bring it back to let Claude try again."] : []),
    "", "Steps:", "1. " + (c.url ? "Open the change: " + c.url : "Open change " + c.id + "."), "2. Fix it yourself, or tap Fix it on its row in the PRs (or MRs) tab to send Claude once more; auto-fix itself stays stopped for this change."].join("\n");
}

// One pass over the changes (served or stored rows) and the to-dos. Mutates st and tbox (the to-dos box: rows filed,
// refreshed, ticked, parked) and answers {changed, todosChanged, filed: [ids for-claude], gaveUp: [ids], ticked, parked,
// adopted, held} (ids and counts only: what the caller logs). covers: autofixCovers(...). A to-do the store refuses (200
// open) is skipped and its key stays fresh: the next pass tries again.
export function autofixPass(st, {changes = [], tbox, covers = () => false, now = Date.now()} = {}) {
  const out = {changed: false, todosChanged: false, filed: [], gaveUp: [], ticked: [], parked: [], adopted: 0, held: 0};
  const todos = tbox.todos, byId = new Map(changes.map(c => [c.id, c]));
  const findChange = id => byId.get(id) || null;
  const tick = (id, note) => { if (todoAutoTick(tbox, id, note, now)) { out.ticked.push(id); out.todosChanged = true; } };
  const ownQueued = (e) => e.tries.filter(tr => !tr.adopted && tryLive(todos, tr) && !todoStarted(rowOf(todos, tr.todo)));
  // Each pass: a try whose row is done, gone or waiting on its merge is stamped over (for good: the CI watcher reopens the
  // same row on a new red run, which is a new try). A row auto-fix filed (its `autofix` field) that no try names, open, is
  // taken back as a try, and a give-up row as gaveUp: a crash between the to-dos' save and this state's cannot file twice.
  const settleTries = (e, id) => {
    for (const tr of e.tries) if (!tr.over && !tryLive(todos, tr)) { tr.over = now; out.changed = true; }
    for (const t of todos) {
      if (!t.autofix || t.autofix.change !== id || t.autofix.healed) continue;
      if (t.autofix.gaveUp) { if (!e.gaveUp) { e.gaveUp = t.id; out.changed = true; } continue; }
      if (!t.done && !e.tries.some(x => x.todo === t.id)) { e.tries.push({n: +t.autofix.n || e.tries.length + 1, todo: t.id, at: +t.created || now, keys: []}); out.changed = true; }
    }
  };
  // changes that ended or left the store: their entries go (a reopened change starts at 0)
  for (const id of Object.keys(st.changes)) {
    const c = byId.get(id), e = st.changes[id];
    if (c && LIVE(c.state)) continue;
    if (!c) for (const tr of ownQueued(e)) tick(tr.todo, "Auto-fix: its change is no longer tracked");
    delete st.changes[id]; out.changed = true;
  }
  for (const c of changes) {
    if (!LIVE(c.state)) continue;
    const R = changeRepoKey(c), repo = R ? st.repos[R] : null;
    let e = st.changes[c.id];
    if (!autofixArmed(c, st)) { // off, or no longer his: queued rows tick; the entry (and its count) stays
      if (e) for (const tr of ownQueued(e)) tick(tr.todo, "Auto-fix was turned off for " + (e.repo || "its repo"));
      if (e) settleTries(e, c.id);
      if (e && e.pipe !== (c.pipeline || "none")) { e.pipe = c.pipeline || "none"; out.changed = true; }
      continue;
    }
    const reviews = reviewRows(c, todos), openKeys = reviews.filter(t => !t.done).map(keyOfReview);
    if (!e) {
      // found again from the to-dos (a lost autofix.json must not file twice), else new: fresh when the repo was already
      // on at an earlier pass (a new PR), baseline when the switch just went on
      const mine = todos.filter(t => t.autofix && t.autofix.change === c.id && !t.autofix.healed);
      const fresh = !!repo.seen && !mine.length;
      e = st.changes[c.id] = {repo: R, pipe: fresh ? "none" : c.pipeline || "none", k: 0, armedAt: repo.at, base: fresh ? [] : openKeys.slice(),
        tries: mine.filter(t => !t.autofix.gaveUp).map(t => ({n: +t.autofix.n || 0, todo: t.id, at: +t.created || now, keys: []})), gaveUp: (mine.find(t => t.autofix.gaveUp) || {}).id || 0};
      if (!fresh && c.pipeline === "failed") { e.k = 1; e.base.push("pipeline:" + c.id + ":1"); }
      out.changed = true;
    } else if (e.armedAt !== repo.at) { // switched off and on again: what is true now is the new baseline; the tries stay
      e.armedAt = repo.at; e.repo = R;
      for (const k of openKeys) if (!e.base.includes(k)) e.base.push(k);
      if (c.pipeline === "failed") { if (e.pipe !== "failed") e.k++; const k = "pipeline:" + c.id + ":" + e.k; if (!used(e).has(k)) e.base.push(k); }
      e.pipe = c.pipeline || "none";
      out.changed = true;
    }
    if (c.pipeline === "failed" && e.pipe !== "failed") { e.k++; out.changed = true; } // an edge: a new pipeline event
    if (e.pipe !== (c.pipeline || "none")) { e.pipe = c.pipeline || "none"; out.changed = true; }
    settleTries(e, c.id); // review 1 and 2: tries seen over stay over; rows filed but lost from the state are found again
    // a queued own row whose reasons are all gone ticks (running and canceled are not gone: a push to a red PR must not
    // burn a try; the next failure is folded in)
    for (const tr of ownQueued(e)) {
      const gone = tr.keys.every(k => k.startsWith("pipeline:") ? c.pipeline === "passed" || c.pipeline === "none" || !c.pipeline : !openKeys.includes(k));
      if (tr.keys.length && gone) tick(tr.todo, "Auto-fix: no longer needed (" + (c.pipeline === "passed" ? "checks green" : "answered") + ")");
    }
    const usedKeys = used(e);
    const pipeKey = c.pipeline === "failed" && e.k ? "pipeline:" + c.id + ":" + e.k : null;
    const freshPipe = pipeKey && !usedKeys.has(pipeKey) ? pipeKey : null;
    const freshComments = openKeys.filter(k => !usedKeys.has(k));
    const red = autofixRedRows(c, todos).filter(t => !t.later || e.gaveUp);
    // heal: an own queued row for a pipeline only, when another loop's red row now covers it
    for (const tr of ownQueued(e)) {
      if (!tr.keys.length || !tr.keys.every(k => k.startsWith("pipeline:")) || !red.length) continue;
      tick(tr.todo, "Auto-fix: covered by #" + red[0].id);
      { const old = rowOf(todos, tr.todo); if (old && old.autofix) old.autofix.healed = true; } // not taken back as a try of its own
      tr.todo = red[0].id; tr.adopted = true; out.adopted++; out.changed = true;
    }
    const newTry = (keys, adoptRow) => { // answers whether the keys were used
      if (e.gaveUp) return false;
      if (e.tries.length >= AUTOFIX_MAX) { giveUp(); return false; }
      const n = e.tries.length + 1;
      if (adoptRow) { e.tries.push({n, todo: adoptRow.id, at: now, keys, adopted: true}); out.adopted++; out.changed = true; return true; }
      let t = null;
      const body = {title: autofixTitle(c, keys, n), kind: "for-claude", detail: autofixDetail(c, keys, todos, R), closesOn: ["change:" + c.id + ":ended"], from: {change: c.id, ...(/^https?:\/\//.test(String(c.url || "")) ? {url: c.url} : {})}};
      try { t = todosAdd(tbox, body, now, () => null, findChange, {changes, inherit: true}); }
      catch (err) { try { delete body.from; t = todosAdd(tbox, body, now, () => null, findChange, {changes, inherit: true}); } catch (err2) { return false; } }
      t.autofix = {change: c.id, n};
      e.tries.push({n, todo: t.id, at: now, keys});
      out.filed.push(t.id); out.todosChanged = true; out.changed = true;
      return true;
    };
    function giveUp() {
      if (e.gaveUp) return;
      const parked = red.filter(t => !t.later && !todoStarted(t)).map(t => t.id);
      const body = {title: "Auto-fix gave up on " + c.id + " after " + AUTOFIX_MAX + " tries" + (reasons([...(freshPipe ? [freshPipe] : []), ...freshComments]) ? ": " + reasons([...(freshPipe ? [freshPipe] : []), ...freshComments]) : ""), kind: "for-you", detail: giveUpDetail(c, parked), closesOn: ["change:" + c.id + ":ended"], from: {change: c.id, ...(/^https?:\/\//.test(String(c.url || "")) ? {url: c.url} : {})}};
      let t; try { t = todosAdd(tbox, body, now, () => null, findChange, {changes, inherit: true}); } catch (err) { try { delete body.from; t = todosAdd(tbox, body, now, () => null, findChange, {changes, inherit: true}); } catch (err2) { return; } }
      t.autofix = {change: c.id, gaveUp: true};
      e.gaveUp = t.id; out.gaveUp.push(t.id); out.todosChanged = true; out.changed = true;
    }
    // a red check: adopt another loop's row, hold while the CI watcher will file one, else ours
    let ownKeys = freshComments.slice();
    if (freshPipe) {
      const tr = red.length ? e.tries.find(x => x.adopted && red.some(t => t.id === x.todo) && tryLive(todos, x)) : null;
      if (tr) { tr.keys.push(freshPipe); out.changed = true; } // already adopted: the same row, the same try
      else if (red.length) newTry([freshPipe], red[0]);
      else if (covers(R)) out.held++;
      else ownKeys = [freshPipe, ...ownKeys];
    }
    if (ownKeys.length) {
      const q = ownQueued(e).slice(-1)[0];
      const busy = e.tries.some(tr => !tr.adopted && tryLive(todos, tr) && todoStarted(rowOf(todos, tr.todo)));
      if (q) { // folded into the queued row: no new row
        q.keys.push(...ownKeys);
        if (todoRefresh(tbox, q.todo, autofixTitle(c, q.keys, q.n), autofixDetail(c, q.keys, todos, R))) out.todosChanged = true;
        out.changed = true;
      } else if (!busy) newTry(ownKeys, null); // a started worker is on it: the keys wait for its row to end
    }
    // after a give-up the other loops' red rows are parked, so the CI watcher's reopened row stops too
    if (e.gaveUp) for (const t of red) if (!t.later && !t.done && !todoStarted(t)) {
      try { const r = todosAct(tbox, t.id, "later", now, {}, () => null, findChange, false); if (r && r.changed) { out.parked.push(t.id); out.todosChanged = true; } } catch (err) { /* a row that cannot be parked stays */ }
    }
  }
  for (const r of Object.values(st.repos)) if (!r.seen) { r.seen = true; out.changed = true; }
  return out;
}

// What GET /v1/changes adds (overlaid on changesView's answer): top {max, repos} and, per his own draft or open row,
// autofixRepo (the key the switch takes) and autofix {state: queued | running | gave-up, n, max, todo} while one holds.
// changes: the served rows. Answers {top, rows: Map(id → fields)}; top is null when no row of his is live and no repo is on.
export function autofixServed(st, changes, todos) {
  const rows = new Map();
  for (const c of changes) {
    if ((c.role || "mine") !== "mine" || !LIVE(c.state)) continue;
    const R = changeRepoKey(c), f = {};
    if (R) f.autofixRepo = R;
    const e = st && st.changes[c.id];
    if (e) {
      const live = e.tries.filter(tr => tryLive(todos, tr)), g = e.gaveUp ? rowOf(todos, e.gaveUp) : null;
      const running = live.filter(tr => todoStarted(rowOf(todos, tr.todo)));
      if (live.length) { const tr = (running.length ? running : live).slice(-1)[0]; f.autofix = {state: running.length ? "running" : "queued", n: tr.n, max: AUTOFIX_MAX, todo: tr.todo}; }
      else if (g && !g.done) f.autofix = {state: "gave-up", n: e.tries.length, max: AUTOFIX_MAX, todo: g.id};
    }
    if (Object.keys(f).length) rows.set(c.id, f);
  }
  const repos = Object.keys((st && st.repos) || {}).sort();
  return {top: rows.size || repos.length ? {max: AUTOFIX_MAX, repos} : null, rows};
}
// The overlay on an answer of changesView's shape (a copy; the answer is left alone). An `unchanged` answer is left as it is.
export function autofixOverlay(view, st, todos) {
  if (!view || !Array.isArray(view.changes)) return view;
  const s = autofixServed(st, view.changes, todos);
  if (!s.top) return view;
  return {...view, autofix: s.top, changes: view.changes.map(c => s.rows.has(c.id) ? {...c, ...s.rows.get(c.id)} : c)};
}
