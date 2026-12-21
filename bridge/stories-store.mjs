// bridge/stories-store.mjs — the stories snapshot (docs/stories.md, docs/plans/2026-12-16-stories.md sections 7 and 8):
// the ranked list of stories that the Stories watcher (tools/stories-poll.mjs) reads from the forge with `gh` and sends
// here. The bridge only stores and serves: it holds no token, makes no outgoing call and never runs `gh`. This file is
// pure: its imports are node:fs and node:path only (tests/stories-feed.test.mjs holds the allow-list).
//   - written only from a process on this Mac: --stories-sync-file <file> → POST /v1/stories (server.mjs localCallerError)
//       {repos: [{repo, private?} | {repo, error}], order: {ref, url} | {error} | null, stories: [story], errors: [text],
//        comments?: [{id, ref, title, url, body, at, login?}], posted?: [message number]}
//   - read: GET /v1/stories[?since=last] → {configured: true, last, checkedAt, repos, order, stories, errors, next, more?}
//     or {last, unchanged: true}; {configured: false, last: ""} with no file. The boards read it (BOARD_ROUTES).
// stories.json: {last, checkedAt, repos: [{repo, private?, error?, at?}], order, orderError?, stories, errors, more?}.
// A post replaces the snapshot. A repo sent as {repo, error} keeps the stories the stored snapshot had for it and shows
// the error: a failed read never empties the list or reads as "all closed". An order sent as {error} keeps each story's
// stored rank. Bounded: 20 repos, 300 stories (the first 300 as sent, ranked ones first; `more: true` past that); a bad
// field refuses the whole post (400, naming the story).
// What only the bridge knows is joined when the snapshot is served (storiesView): each story's `on` list, the open
// to-dos that carry its reference and the live agents on those to-dos (or carrying it themselves), and the one state the
// boards draw: not-trusted, done, dropped, blocked, doing or ready (first match wins). `last` covers the join too, so
// ?since=last is "unchanged" only while the to-dos and agents on the stories are as they were.
// Questions (to-do 876), in stories-talk.json: {since, seen: [comment id], replies: [{id, ref, text, at}]}. A trusted
// author's new comment on a story becomes one chat message (storiesComments: once each, by its id; comments from before
// the first sync are history, never messages). Claude's answer to such a message waits in `replies` until the watcher
// has posted it under the story (storiesReplyAdd, storiesReplies, storiesPosted).
import fs from "node:fs";
import path from "node:path";

export const STORIES_BODY_MAX = 2 * 1024 * 1024;
export const STORIES_REPOS_MAX = 20, STORIES_MAX = 300, STORIES_ERRORS_MAX = 20;
export const STORY_CAPS = {title: 200, why: 1000, criterion: 300, criteria: 20, links: 20, notes: 1000, other: 3, otherText: 1000, prs: 10, error: 200};
export const STORY_STATES = ["not-trusted", "done", "dropped", "blocked", "doing", "ready"];
export const STORY_COMMENT_MAX = 4000, STORY_COMMENTS_MAX = 100, STORY_SEEN_MAX = 1000;
export const STORY_REPLIES_MAX = 50, STORY_REPLY_KEEP_MS = 24 * 3600 * 1000;
const NAME = "[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}";
const REPO_RX = new RegExp("^" + NAME + "/" + NAME + "$");
const REF_RX = new RegExp("^(" + NAME + "/" + NAME + ")#([1-9][0-9]{0,8})$");
const URL_RX = /^https:\/\/[A-Za-z0-9._~:\/?#\[\]@!&'()*+,;=%-]{1,490}$/;
const TIME_RX = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:.]{5,15}(?:Z|[+-][0-9]{2}:[0-9]{2})$/;
const FLAGS = ["no-why", "no-criteria", "no-id", "same-id"];
const LIVE_AGENT = ["running", "waiting", "queued", "paused"];

const fail = (code, message) => Object.assign(new Error(message), {code});
const isObj = v => !!v && typeof v === "object" && !Array.isArray(v);
const cut = (s, max) => { const c = [...s]; return c.length > max ? c.slice(0, max - 1).join("").trimEnd() + "…" : s; };
// One line, at most max characters.
const line = (v, max) => cut(String(v == null ? "" : v).replace(/\s+/g, " ").trim(), max);
// A text of several lines, at most max characters.
const text = (v, max) => cut(String(v == null ? "" : v).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").trim(), max);

// "owner/repo#12" as the stores keep it, or null. A to-do's and an agent row's `story` field is checked with this: the
// shape only, never a call to the forge.
export function storyRef(v) {
  const m = REF_RX.exec(String(v == null ? "" : v).trim());
  return m && !m[1].includes("..") ? m[1] + "#" + +m[2] : null;
}
const key = ref => String(ref).toLowerCase();
const repoOf = ref => ref.slice(0, ref.lastIndexOf("#"));

export function storiesLoad(file) {
  let raw; try { raw = fs.readFileSync(file, "utf8"); } catch { return null; }
  try {
    const j = JSON.parse(raw);
    if (isObj(j) && Array.isArray(j.stories) && Array.isArray(j.repos)) return {last: +j.last || 0, checkedAt: +j.checkedAt || 0, repos: j.repos.filter(isObj), order: isObj(j.order) ? j.order : null, ...(j.orderError ? {orderError: String(j.orderError)} : {}), stories: j.stories.filter(s => isObj(s) && storyRef(s.ref)), errors: Array.isArray(j.errors) ? j.errors.filter(e => typeof e === "string") : [], ...(j.more ? {more: true} : {})};
  } catch { /* below */ }
  return {bad: true, last: 0, repos: [], stories: [], errors: []};
}
function save(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1), {mode: 0o600});
  fs.renameSync(tmp, file);
}
export const storiesSave = save;

function link(x, where) {
  if (!isObj(x)) throw fail(400, where + "not an object");
  const ref = storyRef(x.ref);
  if (!ref) throw fail(400, where + "ref is owner/repo#12");
  const title = line(x.title, STORY_CAPS.title);
  return {ref, open: x.open === true, ...(title ? {title} : {})};
}
function list(v, max, where, what) {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > max) throw fail(400, where + what + " is a list of at most " + max);
  return v;
}
const time = (v, where, what) => { const s = v == null ? "" : String(v); if (s && !TIME_RX.test(s)) throw fail(400, where + what + " is an ISO time"); return s; };

// One story of a post, checked. Throws a 400 naming where.
function story(s, where, repos) {
  if (!isObj(s)) throw fail(400, where + "not an object");
  const ref = storyRef(s.ref);
  if (!ref) throw fail(400, where + "ref is owner/repo#12");
  where = where.replace(/: $/, " (" + ref + "): ");
  if (!repos.has(key(repoOf(ref)))) throw fail(400, where + "its repo is not one this post read");
  const title = line(s.title, STORY_CAPS.title);
  if (!title) throw fail(400, where + "needs a title");
  const url = String(s.url == null ? "" : s.url);
  if (!URL_RX.test(url)) throw fail(400, where + "url is not an https link");
  if (typeof s.open !== "boolean" || typeof s.trusted !== "boolean") throw fail(400, where + "open and trusted are true or false");
  const reason = s.reason == null ? "" : String(s.reason);
  if (!["", "completed", "not_planned"].includes(reason)) throw fail(400, where + "reason is completed, not_planned or empty");
  let rank = null;
  if (s.rank != null) { rank = +s.rank; if (!Number.isInteger(rank) || rank < 1 || rank > 100000) throw fail(400, where + "rank is a whole number, 1 or more"); }
  const out = {ref, title, url, open: s.open, ...(s.open ? {} : {reason: reason || "not_planned"}), trusted: s.trusted, rank: s.open ? rank : null, createdAt: time(s.createdAt, where, "createdAt"), ...(s.open ? {} : {closedAt: time(s.closedAt, where, "closedAt")})};
  if (!s.trusted) return out; // title only: its text is never stored
  out.why = text(s.why, STORY_CAPS.why);
  out.criteria = list(s.criteria, STORY_CAPS.criteria, where, "criteria").map((c, i) => {
    if (!isObj(c)) throw fail(400, where + "criterion " + (i + 1) + " is not an object");
    const id = c.id == null ? null : String(c.id);
    if (id != null && !/^AC[1-9][0-9]{0,3}$/.test(id)) throw fail(400, where + "criterion " + (i + 1) + ": id is like AC2");
    return {id, text: line(c.text, STORY_CAPS.criterion), done: c.done === true, dropped: c.dropped === true};
  });
  out.notes = text(s.notes, STORY_CAPS.notes);
  out.other = list(s.other, STORY_CAPS.other, where, "other").map(o => ({heading: line(isObj(o) ? o.heading : "", 200), text: text(isObj(o) ? o.text : "", STORY_CAPS.otherText)}));
  out.flags = list(s.flags, FLAGS.length, where, "flags").filter(f => FLAGS.includes(f));
  out.format = s.format === true;
  if (s.waitsOnOwner === true) out.waitsOnOwner = true; // the waits-on-owner label (#1394)
  if (s.cut === true) out.cut = true;
  out.blockedBy = list(s.blockedBy, STORY_CAPS.links, where, "blockedBy").map((x, i) => link(x, where + "blocker " + (i + 1) + ": "));
  out.blocks = list(s.blocks, STORY_CAPS.links, where, "blocks").map((x, i) => link(x, where + "blocks " + (i + 1) + ": "));
  out.prs = list(s.prs, STORY_CAPS.prs, where, "prs").map((p, i) => {
    const w = where + "pull request " + (i + 1) + ": ";
    if (!isObj(p) || !Number.isInteger(p.number) || p.number < 1) throw fail(400, w + "needs a number");
    const u = String(p.url == null ? "" : p.url), state = String(p.state == null ? "" : p.state).toLowerCase();
    if (!URL_RX.test(u)) throw fail(400, w + "url is not an https link");
    if (!["open", "closed", "merged"].includes(state)) throw fail(400, w + "state is open, closed or merged");
    return {number: p.number, url: u, state, branch: line(p.branch, 100), ...(p.part === true ? {part: true} : {})};
  });
  return out;
}

// The served order: ranked (by rank), then not ranked (oldest first), then closed (closed lately first); ties keep
// the order given.
function rankSort(stories) {
  const at = s => String(s.createdAt || ""), closed = s => String(s.closedAt || "");
  return stories.map((s, i) => [s, i]).sort(([a, i], [c, j]) => {
    const group = s => !s.open ? 2 : s.rank != null ? 0 : 1, ga = group(a), gc = group(c);
    if (ga !== gc) return ga - gc;
    if (ga === 0) return a.rank - c.rank || i - j;
    if (ga === 1) return at(a).localeCompare(at(c)) || i - j;
    return closed(c).localeCompare(closed(a)) || i - j;
  }).map(([s]) => s);
}

// POST /v1/stories's snapshot → {repos, order, orderError?, stories, errors, more?} (all checked), or throws a 400.
export function storiesParse(b, old) {
  if (!isObj(b)) throw fail(400, "a stories sync is {repos, order, stories, errors}");
  if (!Array.isArray(b.repos) || !b.repos.length || b.repos.length > STORIES_REPOS_MAX) throw fail(400, "repos is a list of 1 to " + STORIES_REPOS_MAX + " repos");
  if (!Array.isArray(b.stories)) throw fail(400, "stories is a list");
  const oldRepos = new Map(((old && old.repos) || []).map(r => [key(r.repo), r]));
  const read = new Set(), failed = new Set(), names = new Set();
  const repos = b.repos.map((r, i) => {
    const where = "repo " + (i + 1) + ": ";
    if (!isObj(r) || typeof r.repo !== "string" || !REPO_RX.test(r.repo) || r.repo.includes("..")) throw fail(400, where + "repo is owner/repo");
    if (names.has(key(r.repo))) throw fail(400, where + r.repo + " is listed twice");
    names.add(key(r.repo));
    const was = oldRepos.get(key(r.repo));
    if (r.error != null && r.error !== "") { failed.add(key(r.repo)); return {repo: r.repo, ...(was && was.private ? {private: true} : {}), error: line(r.error, STORY_CAPS.error), ...(was && was.at ? {at: was.at} : {})}; }
    read.add(key(r.repo));
    return {repo: r.repo, ...(r.private === true ? {private: true} : {})};
  });
  let order = null, orderError = "";
  if (isObj(b.order) && b.order.error != null && b.order.error !== "") { orderError = line(b.order.error, STORY_CAPS.error); order = (old && old.order) || null; }
  else if (b.order != null) {
    const ref = isObj(b.order) ? storyRef(b.order.ref) : null, url = isObj(b.order) ? String(b.order.url || "") : "";
    if (!ref || !URL_RX.test(url)) throw fail(400, "order is {ref: owner/repo#12, url} or {error}");
    order = {ref, url};
  }
  const seen = new Set();
  const more = b.stories.length > STORIES_MAX || b.more === true;
  const fresh = b.stories.slice(0, STORIES_MAX).map((s, i) => {
    const out = story(s, "story " + (i + 1) + ": ", read);
    if (seen.has(key(out.ref))) throw fail(400, "story " + (i + 1) + ": " + out.ref + " is listed twice");
    seen.add(key(out.ref));
    return out;
  });
  const was = new Map(((old && old.stories) || []).map(s => [key(s.ref), s]));
  if (orderError) for (const s of fresh) { const w = was.get(key(s.ref)); if (s.open && s.rank == null && w && w.rank != null) s.rank = w.rank; }
  // a repo whose read failed keeps the stories the stored snapshot had for it
  const kept = ((old && old.stories) || []).filter(s => failed.has(key(repoOf(s.ref))) && !seen.has(key(s.ref)));
  const ranked = rankSort([...fresh, ...kept]).slice(0, STORIES_MAX);
  const errors = list(b.errors, 200, "", "errors").slice(0, STORIES_ERRORS_MAX).map(e => line(e, STORY_CAPS.error)).filter(Boolean);
  return {repos, order, ...(orderError ? {orderError} : {}), stories: ranked, errors, ...(more ? {more: true} : {})};
}

// Apply a post to the box (mutates; answers whether anything changed). talk: his moves not yet written to the order
// issue (story #399) go in again before the compare.
export function storiesSync(box, b, now = Date.now(), talk = null) {
  const next = storiesParse(b, box);
  if (talk) storiesMovesApply(next, talk, now);
  const shape = x => JSON.stringify({repos: (x.repos || []).map(r => ({...r, at: undefined})), order: x.order || null, orderError: x.orderError || "", stories: x.stories || [], errors: x.errors || [], more: !!x.more});
  const changed = shape(box) !== shape(next);
  box.repos = next.repos.map(r => (r.error ? r : {...r, at: now}));
  box.order = next.order;
  if (next.orderError) box.orderError = next.orderError; else delete box.orderError;
  box.stories = next.stories; box.errors = next.errors;
  if (next.more) box.more = true; else delete box.more;
  box.checkedAt = now;
  delete box.bad;
  if (changed) box.last = (+box.last || 0) + 1;
  return changed;
}

// Who is on each story: the open to-dos that carry its reference, the live agents on those to-dos (the row's worker,
// or an agent whose brief named the to-do), and a live agent row that carries the reference itself.
// todos: the to-do store's rows; agents: the agent store's rows. → Map key(ref) → [{kind, id, label, state}], an agent
// also with repo, branch, worktree and change when its row has them (story #177).
export function storiesOn(todos = [], agents = []) {
  const out = new Map(), add = (ref, e) => { const k = key(ref), l = out.get(k) || []; if (!l.some(x => x.kind === e.kind && String(x.id) === String(e.id))) l.push(e); out.set(k, l); };
  const live = (agents || []).filter(a => isObj(a) && a.id != null && LIVE_AGENT.includes(a.state));
  // story #177: where the agent's work is (the row's own link fields, already checked by agents.mjs agentLinks)
  const place = a => Object.fromEntries(["repo", "branch", "worktree", "change"].filter(k => typeof a[k] === "string" && a[k] !== "").map(k => [k, line(a[k], 300)]));
  const agent = a => ({kind: "agent", id: String(a.id), label: line(a.label || a.id, 120), state: a.state, ...place(a)});
  for (const t of todos || []) {
    const ref = isObj(t) && !t.done ? storyRef(t.story) : null;
    if (!ref) continue;
    add(ref, {kind: "todo", id: t.id, label: line(t.title, 200), state: t.work && t.work.agent ? "started" : "open"});
    for (const a of live) if ((t.work && t.work.agent != null && String(t.work.agent) === String(a.id)) || (Array.isArray(a.todoIds) && a.todoIds.includes(t.id))) add(ref, agent(a));
  }
  for (const a of live) { const ref = storyRef(a.story); if (ref) add(ref, agent(a)); }
  return out;
}

// The one state the boards draw (the plan's table: first match wins). → {state, worked?}
export function storyState(s, on) {
  if (!s.trusted) return {state: "not-trusted"};
  if (!s.open) return {state: s.reason === "completed" ? "done" : "dropped"};
  const pr = (s.prs || []).some(p => p.state === "open");
  if ((s.blockedBy || []).some(b => b.open)) return {state: "blocked", ...(on.length || pr ? {worked: true} : {})};
  if (pr || on.some(x => x.kind === "agent" && ["running", "waiting", "queued"].includes(x.state))) return {state: "doing"};
  return {state: "ready"};
}

// A short, stable mark of a text (FNV-1a): the join's part of `last`.
function mark(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); }

// GET /v1/stories: the snapshot with the join, or {last, unchanged} when the caller's since is the current last.
export function storiesView(box, since, {todos = [], agents = []} = {}) {
  if (!box || box.bad) return {configured: false, last: "", ...(box && box.bad ? {error: "stories.json does not parse; the watcher's next pass rewrites it"} : {})};
  const on = storiesOn(todos, agents);
  const stories = box.stories.map(s => { const o = on.get(key(s.ref)) || []; return {...s, on: o, ...storyState(s, o)}; });
  const last = box.last + "." + mark(JSON.stringify(stories.map(s => [s.ref, s.state, s.worked || false, s.on])));
  if (since != null && since !== "" && last === String(since)) return {last, unchanged: true, checkedAt: box.checkedAt};
  const next = stories.find(s => s.state === "ready" && !s.on.length);
  return {configured: true, last, checkedAt: box.checkedAt, repos: box.repos, order: box.order || null, ...(box.orderError ? {orderError: box.orderError} : {}), stories, errors: box.errors || [], next: next ? next.ref : null, ...(box.more ? {more: true} : {})};
}

// The CLI's one line for a sync answer.
export function storiesText(j) {
  const n = (j.stories || []).length, bad = (j.repos || []).filter(r => r.error);
  return "stories: " + n + (n === 1 ? " story" : " stories") + " in " + (j.repos || []).length + (((j.repos || []).length === 1) ? " repo" : " repos") + (bad.length ? " (not updated: " + bad.map(r => r.repo + ": " + r.error).join("; ") + ")" : "") + (j.changed === false ? " (no change)" : "") +
    (j.comments ? ", " + j.comments + (j.comments === 1 ? " new comment" : " new comments") : "") + ((j.replies || []).length ? ", " + j.replies.length + (j.replies.length === 1 ? " answer" : " answers") + " to post" : "");
}

// ---------------------------------------------------------------- questions and answers (to-do 876)
// stories-talk.json → {since, seen, replies}; no file → a new one whose `since` is now (older comments are history).
export function storiesTalkLoad(file, now = Date.now()) {
  try {
    const j = JSON.parse(fs.readFileSync(file, "utf8"));
    if (isObj(j) && Number.isFinite(+j.since)) return {since: +j.since, seen: Array.isArray(j.seen) ? j.seen.map(String).slice(-STORY_SEEN_MAX) : [], replies: Array.isArray(j.replies) ? j.replies.filter(r => isObj(r) && Number.isInteger(r.id) && storyRef(r.ref) && typeof r.text === "string") : [],
      moves: Array.isArray(j.moves) ? j.moves.filter(m => isObj(m) && Number.isInteger(m.id) && storyRef(m.ref) && isObj(m.place) && Number.isFinite(+m.at)) : [], moveNext: Number.isInteger(j.moveNext) && j.moveNext > 0 ? j.moveNext : 1};
  } catch { /* none yet */ }
  return {since: now, seen: [], replies: [], moves: [], moveNext: 1};
}
export const storiesTalkSave = save;

// The comments of a post that are new: each {id, ref, title, url, body, login} once, ever. One that does not check is
// left out (it never refuses the snapshot); one written before `since` is history.
export function storiesComments(talk, comments) {
  const fresh = [], seen = new Set(talk.seen);
  for (const c of (Array.isArray(comments) ? comments : []).slice(0, STORY_COMMENTS_MAX)) {
    if (!isObj(c)) continue;
    const id = /^[1-9][0-9]{0,18}$/.test(String(c.id)) ? String(c.id) : "", ref = storyRef(c.ref), at = Date.parse(c.at), body = text(c.body, STORY_COMMENT_MAX);
    if (!id || !ref || !body || !Number.isFinite(at) || seen.has(id) || at <= talk.since) continue;
    const url = URL_RX.test(String(c.url || "")) ? String(c.url) : "", login = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(String(c.login || "")) ? String(c.login) : "";
    seen.add(id); talk.seen.push(id);
    fresh.push({id, ref, title: line(c.title, STORY_CAPS.title), url, body, login});
  }
  talk.seen = talk.seen.slice(-STORY_SEEN_MAX);
  return fresh;
}
// The words of the chat message a comment becomes: "[re story owner/repo#12] <the comment>".
export const storyMessageText = c => "[re story " + c.ref + "] " + c.body;

// Claude answered message `msg`, which was a comment on `ref`: the answer waits here until the watcher has posted it.
export function storiesReplyAdd(talk, {msg, ref, text: t}, now = Date.now()) {
  const r = storyRef(ref), body = text(t, 60000);
  if (!r || !body || !Number.isInteger(msg) || msg < 1) return null;
  const e = {id: msg, ref: r, text: body, at: now};
  talk.replies = [...talk.replies.filter(x => x.id !== msg), e].slice(-STORY_REPLIES_MAX);
  return e;
}
// The answers still to post (one older than a day is given up: its story never took it).
export function storiesReplies(talk, now = Date.now()) {
  talk.replies = talk.replies.filter(r => now - r.at < STORY_REPLY_KEEP_MS);
  return talk.replies.map(r => ({id: r.id, ref: r.ref, text: r.text}));
}
// The watcher posted these (message numbers). Answers how many left the list.
export function storiesPosted(talk, ids) {
  const gone = new Set((Array.isArray(ids) ? ids : []).map(Number)), n = talk.replies.length;
  talk.replies = talk.replies.filter(r => !gone.has(r.id));
  return n - talk.replies.length;
}

// ---------------------------------------------------------------- his order (story #399)
// A drag on the Plan's Up next (POST /v1/stories/order {ref, before | after: ref} or {ref, top: true}, his tap only).
// The bridge never writes the order issue: the move is put into the stored snapshot at once (the boards and the queue's
// "ready stories" read that order) and waits in stories-talk.json's `moves` until the Stories watcher has written it to
// the order issue (stories.mjs rank, the same write) and said so ({moved: [id]}). Until then each sync is given the
// moves again, so a pass that read the issue before the write does not undo them. One older than a day is dropped.
export const STORY_MOVES_MAX = 50, STORY_MOVE_KEEP_MS = 24 * 3600 * 1000;

// A move as POST /v1/stories/order sends it → {ref, place: {top: true} | {before: ref} | {after: ref}}, or throws a 400.
export function storiesMoveParse(b) {
  if (!isObj(b)) throw fail(400, "a move is {ref, before | after: ref} or {ref, top: true}");
  const ref = storyRef(b.ref);
  if (!ref) throw fail(400, "ref is owner/repo#12");
  const given = ["top", "before", "after"].filter(k => b[k] != null && b[k] !== false);
  if (given.length !== 1) throw fail(400, "give one of top, before, after");
  if (given[0] === "top") { if (b.top !== true) throw fail(400, "top is true"); return {ref, place: {top: true}}; }
  const anchor = storyRef(b[given[0]]);
  if (!anchor) throw fail(400, given[0] + " is owner/repo#12");
  if (key(anchor) === key(ref)) throw fail(400, "a story is not moved next to itself");
  return {ref, place: {[given[0]]: anchor}};
}

// Put one move into the stories (mutates their ranks and order). → true, or a reason it cannot (the story is not open,
// or the anchor is not an open story in the order).
function applyMove(box, m) {
  const ranked = box.stories.filter(s => s.open && s.rank != null).sort((a, c) => a.rank - c.rank);
  const me = box.stories.find(s => key(s.ref) === key(m.ref));
  if (!me || !me.open) return m.ref + " is not an open story on the list";
  const rest = ranked.filter(s => s !== me);
  let at = 0;
  if (!m.place.top) {
    const anchor = m.place.before || m.place.after, i = rest.findIndex(s => key(s.ref) === key(anchor));
    if (i < 0) return anchor + " is not a ranked open story";
    at = m.place.before ? i : i + 1;
  }
  rest.splice(at, 0, me);
  rest.forEach((s, i) => { s.rank = i + 1; });
  box.stories = rankSort(box.stories);
  return true;
}

// His move: checked against the snapshot, put into it and kept for the watcher. → the move kept ({id, ref, place, at}),
// or throws (404: no such open story; 409: the anchor is not ranked).
export function storiesMoveAdd(box, talk, move, now = Date.now()) {
  if (!box || box.bad || !Array.isArray(box.stories)) throw fail(404, "there is no stories list yet");
  const why = applyMove(box, move);
  if (why !== true) throw fail(/is not an open story/.test(why) ? 404 : 409, why);
  const id = talk.moveNext || 1;
  talk.moveNext = id + 1;
  const e = {id, ref: move.ref, place: move.place, at: now};
  // a later move of the same story replaces the earlier one (the last place is what he wants)
  talk.moves = [...(talk.moves || []).filter(x => key(x.ref) !== key(move.ref)), e].slice(-STORY_MOVES_MAX);
  box.last = (+box.last || 0) + 1;
  return e;
}

// The moves still to write, in the order he made them (one older than a day is given up). → [{id, ref, top?|before?|after?}]
export function storiesMoves(talk, now = Date.now()) {
  talk.moves = (talk.moves || []).filter(m => now - m.at < STORY_MOVE_KEEP_MS);
  return talk.moves.map(m => ({id: m.id, ref: m.ref, ...m.place}));
}

// A fresh snapshot from the watcher: his moves not yet written go in again. → how many applied.
export function storiesMovesApply(box, talk, now = Date.now()) {
  let n = 0;
  for (const m of (talk.moves || []).filter(x => now - x.at < STORY_MOVE_KEEP_MS)) if (applyMove(box, m) === true) n++;
  return n;
}

// The watcher wrote these (move ids), or gave them up. Answers how many left the list.
export function storiesMoved(talk, ids) {
  const gone = new Set((Array.isArray(ids) ? ids : []).map(Number)), n = (talk.moves || []).length;
  talk.moves = (talk.moves || []).filter(m => !gone.has(m.id));
  return n - talk.moves.length;
}
