// bridge/watchers.mjs — Watchers (docs/plans/2026-12-15-watchers.md; to-dos #480, #483): jobs that run on a schedule, with
// no AI, and turn an outside event into a To do row. This file is pure: its imports are node:fs and node:path only (the
// scheduler's spawn, kill and clock are handed in by server.mjs).
// Phase 1, beats: a job OUTSIDE the bridge (the live merger, the nightly tests, an old launch agent) reports each pass, so
// one that fails or stops running shows on the board instead of looking like a quiet one.
//   - written only from a process on this Mac: `--service-beat <id> --label "<words>" [--every <seconds>] [--error "<text>"]`
//     → POST /v1/watchers {id, label, everySec?, error?} (server.mjs localCallerError)
//   - read: GET /v1/watchers → {watchers: [{id, label, at, everySec, nextAt, state, error?}]}. The boards read it (the Mac's
//     and, through the app's relay, the app's) for the Watchers line on the Work view.
// watchers-state.json: {watchers: {<id>: {label, at, everySec, error?, okAt?}}}. A beat replaces that watcher's entry
// (an error is kept only while the newest beat carries one); okAt is the last beat with no error.
// state, decided here and served (the board draws it): "error" when the newest beat carries one; "late" when no beat
// came for LATE_INTERVALS intervals (missed two runs); else "ok".
// Bounded: WATCHERS_MAX watchers (a new id past it drops the one heard from longest ago); id, label and error are capped;
// every is 10 s to 7 days (default 300 s). A bad field refuses the beat (400) and changes nothing.
// Phase 3, the bridge runs them (watcherScheduler below): the built-in watchers (WATCHER_TABLE: CI failures, issues and
// plans; Changes, the pull and merge requests of the Changes panel, to-do #510; Actions minutes, relay usage and disk space, the row watchers of to-do #485; worktree cleanup, to-do #501) are turned on in <state>/watchers.json (the board's Settings > Watchers, POST /v1/watchers/<id>), and the
// bridge runs each one's `--once` pass on its interval. Their entries in watchers-state.json are the bridge's own
// (by "bridge"); a beat under their id is refused.
import fs from "node:fs";
import path from "node:path";
import {readLimit, noteLimit, holdUntil, isRateLimited, limitText, WATCHER_WAIT_PREFIX} from "../tools/github-limit.mjs";
import {readGitlabLimit, noteGitlabLimit, holdGitlab, isGitlabLimited, gitlabLimitText} from "../tools/gitlab-limit.mjs";
import {redactSecrets, secretValues, tailLines} from "./redact.mjs";

export const WATCHERS_MAX = 20, WATCHER_LABEL_MAX = 60, WATCHER_ERROR_MAX = 200;
export const WATCHER_EVERY_MIN_S = 10, WATCHER_EVERY_MAX_S = 7 * 24 * 3600, WATCHER_EVERY_DEFAULT_S = 300;
export const LATE_INTERVALS = 2;
export const WATCHERS_BODY_MAX = 16384; // a beat with its actions (to-do #710)
export const WATCHER_ID = /^[a-z0-9][a-z0-9._-]{0,39}$/;
export const WATCHER_STATES = ["ok", "late", "error"];

const fail = (code, message) => Object.assign(new Error(message), {code});
// One line, at most max characters (an ellipsis marks the cut).
function line(v, max) {
  const s = String(v == null ? "" : v).replace(/\s+/g, " ").trim(), chars = [...s];
  return chars.length > max ? chars.slice(0, max - 1).join("").trimEnd() + "…" : s;
}

// watchers-state.json → {watchers: {id: entry}}; no file or one that does not parse → none (the next beat rewrites it).
// A beat's entry: {label, at, everySec, error?, okAt?}. A watcher the bridge runs (phase 3, by "bridge") also keeps
// {nextAt, startedAt?, pid?, exit?, fails?, failTodo?, interruptedAt? (its last pass was lost to a bridge restart)} and may have no `at` yet (never ran).
export function watchersLoad(file) {
  let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {watchers: {}}; }
  const out = {};
  const w = j && typeof j.watchers === "object" && !Array.isArray(j.watchers) ? j.watchers : {};
  const num = v => Number.isFinite(+v) && +v > 0 ? +v : 0;
  for (const [id, e] of Object.entries(w)) {
    if (!WATCHER_ID.test(id) || !e || typeof e.label !== "string") continue;
    const by = e.by === "bridge";
    if (!by && !Number.isFinite(+e.at)) continue;
    const x = {label: line(e.label, WATCHER_LABEL_MAX), ...(num(e.at) || !by ? {at: +e.at} : {}), everySec: everyOf(e.everySec), ...(e.error ? {error: line(e.error, WATCHER_ERROR_MAX)} : {}), ...(num(e.okAt) ? {okAt: +e.okAt} : {})};
    if (by) {
      x.by = "bridge";
      for (const k of ["nextAt", "startedAt", "pid", "fails", "failTodo", "interruptedAt", "waitUntil"]) if (num(e[k])) x[k] = Math.floor(+e[k]);
      if (x.waitUntil && typeof e.wait === "string" && e.wait) x.wait = line(e.wait, WATCHER_NOTE_MAX); else delete x.waitUntil;
      if (Number.isInteger(e.exit)) x.exit = e.exit;
      if (typeof e.note === "string" && e.note) x.note = line(e.note, WATCHER_NOTE_MAX);
      if (isObj(e.rows)) { const r = Object.entries(e.rows).filter(([k, v]) => ROW_KEY.test(k) && Number.isInteger(v) && v > 0).slice(0, WATCHER_ROWS_MAX); if (r.length) x.rows = Object.fromEntries(r); }
    }
    out[id] = x;
  }
  return {watchers: out};
}

export function watchersSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1), {mode: 0o600});
  fs.renameSync(tmp, file);
}

const everyOf = v => { const n = Math.floor(+v); return Number.isFinite(n) && n >= WATCHER_EVERY_MIN_S && n <= WATCHER_EVERY_MAX_S ? n : WATCHER_EVERY_DEFAULT_S; };

// POST /v1/watchers's body → the checked beat, or throws a 400.
export function watcherParse(b) {
  if (!b || typeof b !== "object" || Array.isArray(b)) throw fail(400, "a beat is {id, label, everySec?, error?}");
  const id = String(b.id == null ? "" : b.id);
  if (!WATCHER_ID.test(id)) throw fail(400, "id is lower case letters, digits, . _ or -, at most 40 (like ci-watch)");
  const label = line(b.label, WATCHER_LABEL_MAX);
  if (!label) throw fail(400, "a beat needs a label (the words the board shows)");
  let everySec = WATCHER_EVERY_DEFAULT_S;
  if (b.everySec != null) {
    const n = +b.everySec;
    if (!Number.isInteger(n) || n < WATCHER_EVERY_MIN_S || n > WATCHER_EVERY_MAX_S) throw fail(400, `every is whole seconds, ${WATCHER_EVERY_MIN_S} to ${WATCHER_EVERY_MAX_S}`);
    everySec = n;
  }
  const error = b.error == null ? "" : line(b.error, WATCHER_ERROR_MAX);
  return {id, label, everySec, ...(error ? {error} : {})};
}

// One beat into the box (at: the bridge's clock). Answers the stored entry.
export function watcherBeat(box, body, now) {
  const b = watcherParse(body);
  if (tableOf(b.id)) throw fail(400, b.id + " is a watcher the bridge runs itself; its passes are recorded by the bridge");
  const old = box.watchers[b.id];
  const e = {label: b.label, at: now, everySec: b.everySec, ...(b.error ? {error: b.error} : {})};
  const okAt = b.error ? old && old.okAt : now;
  if (okAt) e.okAt = okAt;
  if (!old) { // a new watcher past the cap: drop the one heard from longest ago
    const ids = Object.keys(box.watchers);
    if (ids.length >= WATCHERS_MAX) {
      const oldest = ids.sort((x, y) => box.watchers[x].at - box.watchers[y].at).slice(0, ids.length - WATCHERS_MAX + 1);
      for (const x of oldest) delete box.watchers[x];
    }
  }
  box.watchers[b.id] = e;
  return {id: b.id, ...e};
}

// The served state of one entry at now.
export function watcherState(e, now) {
  if (e.error) return "error";
  return now - e.at > LATE_INTERVALS * e.everySec * 1000 ? "late" : "ok";
}

// GET /v1/watchers: every watcher with its served state, newest beat first.
export function watchersView(box, now) {
  const list = Object.entries((box && box.watchers) || {}).map(([id, e]) => ({id, label: e.label, at: e.at, everySec: e.everySec, nextAt: e.at + e.everySec * 1000, state: watcherState(e, now), ...(e.error ? {error: e.error} : {}), ...(e.okAt ? {okAt: e.okAt} : {})}));
  list.sort((a, b) => b.at - a.at || (a.id < b.id ? -1 : 1));
  return {watchers: list};
}

// The CLI's one line for a beat's answer.
export const watcherBeatText = w => "watcher " + (w && w.id) + ": " + (w && w.error ? "error noted" : "ok") + (w && Number.isFinite(w.everySec) ? ", next due in " + Math.round(w.everySec / 60 * 10) / 10 + " min" : "");

// ---------------------------------------------------------------- phase 3: the watchers the bridge runs itself
// The table: each built-in watcher is one plain-Node script in tools/ whose `--once` makes ONE pass (no AI, the user's own
// `gh` login). `legacy`: the id its launch agent beat under before (that entry is hidden while this one is on).
// `rows`: the pass ends with one WATCHER-RESULT line (watcherResultLine) naming the rows that should be open now; the bridge
// files a new key as a For You row, updates one it has, and ticks one the result leaves out (onRows). `defaultOn`: on
// until he turns it off (true), or on when the thing it watches is set up ("configured": minutes when GitHub owners are
// named, relay when the phone relay is on); a watcher with neither is off until turned on. `config`: it gets its settings as
// WATCHER_CONFIG like a row watcher, but reports through the bridge CLI itself (Changes: --change-sync-file).
// `asksClaude`: the pass starts Claude Code, so on a bridge started without Claude (ctx.claudeOff) it is off whatever its
// default or a saved `on` says, until the owner switches it on there himself (withoutClaude: watchersConfigPatch).
// `group` (story #298): the WATCHER_GROUPS heading it sits under on the Work tab; every row must name one (checked below,
// so a new watcher with none stops the bridge at load).
export const WATCHER_TABLE = [
  // github(c, host): the pass talks to GitHub with these settings (docs/github-budget.md): it waits while GitHub limits us;
  // gitlab(c, host) the same for GitLab (tools/gitlab-limit.mjs). hostScript: the script it runs on that code host
  // (to-do #974: CI failures on a GitLab bridge reads GitLab pipelines, tools/gitlab-ci-watch.mjs)
  {id: "ci", label: "CI failures", group: "source", script: "ci-watch.mjs", everySec: 300, timeoutSec: 600, legacy: "ci-watch", github: (c, host) => host !== "gitlab", gitlab: (c, host) => host === "gitlab", hosts: ["github", "gitlab"], hostScript: {gitlab: "gitlab-ci-watch.mjs"}},
  {id: "issues", label: "Issues and plans", group: "source", script: "todo-sources-poll.mjs", everySec: 300, timeoutSec: 600, legacy: "todo-sources", github: c => Array.isArray(c.github) && c.github.length > 0},
  {id: "changes", label: "Changes", group: "source", script: "watch-changes.mjs", everySec: 300, timeoutSec: 600, config: true, github: c => c.forge !== "gitlab"},
  // Stories (docs/stories.md): the ranked list of stories for GET /v1/stories, and the questions asked in their comments
  {id: "stories", label: "Stories", group: "source", script: "stories-poll.mjs", everySec: 300, timeoutSec: 600, github: () => true, hosts: ["github"]},
  {id: "minutes", label: "Actions minutes", group: "source", script: "watch-minutes.mjs", everySec: 3600, timeoutSec: 300, rows: true, defaultOn: "configured", github: () => true, hosts: ["github"]},
  {id: "relay", label: "Relay usage", group: "roundhouse", script: "watch-relay.mjs", everySec: 900, timeoutSec: 120, rows: true, defaultOn: "configured"},
  {id: "disk", label: "Disk space", group: "computer", script: "watch-disk.mjs", everySec: 900, timeoutSec: 300, rows: true, defaultOn: true},
  {id: "worktrees", label: "Worktree cleanup", group: "computer", script: "watch-worktrees.mjs", everySec: 3600, timeoutSec: 900, rows: true, defaultOn: true},
  // Work check (story #170, bridge/workcheck.mjs): each row in Now judged; `lines`: its rows are not To-dos but marks on
  // the Work rows, and one WORK CHECK line to the main session per stuck row (server.mjs onRows)
  {id: "work", label: "Work check", group: "roundhouse", script: "watch-work.mjs", everySec: 600, timeoutSec: 120, rows: true, defaultOn: true, lines: true},
  // The merge queue (to-do #1042, bridge/mergequeue.mjs): squash-merges a queued PR on green checks, files a For Claude
  // row on red (its rows carry kind "for-claude"), and sends the main session one MERGE QUEUE line per merge (result.lines)
  {id: "merge", label: "Merge queue", group: "source", script: "merge-queue.mjs", everySec: 120, timeoutSec: 600, rows: true, defaultOn: true, github: () => true, hosts: ["github"]},
  // The decisions files (story #247, bridge/decisions.mjs): Catch up rows become dated entries in each repo's
  // docs/decisions.md, one PR per repo per day, sent into the merge queue
  {id: "decisions", label: "Decisions files", group: "roundhouse", script: "decisions-pr.mjs", everySec: 3600, timeoutSec: 600, rows: true, defaultOn: true, github: () => true, hosts: ["github"]},
  // Plan usage (docs/plans/2026-12-21-usage-watcher.md): asks Claude Code for the /usage figures (a control request, no
  // model turn) and keeps them in plan-usage.json; it files no rows, its note says what it read or why it could not
  {id: "plan", label: "Plan usage", group: "roundhouse", script: "watch-plan.mjs", everySec: 600, timeoutSec: 90, rows: true, defaultOn: true, asksClaude: true},
];
// Story #298: the Work tab's watcher groups, in the order they are drawn. "outside" holds the jobs outside the bridge
// that beat (POST /v1/watchers); the bridge's own name theirs in WATCHER_TABLE.
export const WATCHER_GROUPS = [
  {id: "source", label: "Source control"},
  {id: "roundhouse", label: "Roundhouse"},
  {id: "computer", label: "This computer"},
  {id: "outside", label: "Outside jobs"},
];
export const WATCHER_OUTSIDE_GROUP = "outside";
const groupOf = id => WATCHER_GROUPS.find(g => g.id === id);
// A table row with no group, or one not in WATCHER_GROUPS, is a mistake in this file: refuse to load.
for (const t of WATCHER_TABLE) if (!groupOf(t.group) || t.group === WATCHER_OUTSIDE_GROUP) throw new Error(`watcher ${t.id}: group must be one of ${WATCHER_GROUPS.filter(g => g.id !== WATCHER_OUTSIDE_GROUP).map(g => g.id).join(", ")}`);
// The served group fields of a watcher (group id and its heading).
const groupFields = gid => ({group: gid, groupLabel: groupOf(gid).label});
const groupRank = gid => WATCHER_GROUPS.findIndex(g => g.id === gid);
// hosts (story #175, docs/plans/2026-12-16-code-host.md): the code hosts a watcher works with; none: every host. On a
// bridge whose code host (bridge/codehost.mjs, ctx.host) is not listed, the watcher is off-host: off whatever the file
// says (offHost; the file's own `on` is kept as keptOn and written back as it was), left out of the served list and
// settings, refused by POST and Run now.
export const watcherHosts = id => { const t = tableOf(id); return t && t.hosts ? t.hosts : null; };
export const watcherOnHost = (id, host) => { const h = watcherHosts(id); return !host || !h || h.includes(host); };
const HOST_LABEL = {github: "GitHub", gitlab: "GitLab"};
export const offHostText = (id, host) => `${(tableOf(id) || {label: id}).label} works with ${(watcherHosts(id) || []).map(h => HOST_LABEL[h] || h).join(" or ")} only; this bridge's code host is ${HOST_LABEL[host] || host}`;
// A host change (POST /v1/code-host) turns these on when they can run with no more setup there (watcherReady).
export function watcherReady(id, cfg, host) {
  if (!watcherOnHost(id, host)) return false;
  if (id === "changes") return true; // your own requests need no list
  if (id === "ci") return host === "gitlab"; // GitLab: your own projects need no list (GitHub needs its owners picked)
  if (id === "issues") return host === "gitlab" ? !!(cfg.issues && cfg.issues.gitlab && cfg.issues.gitlab.length) : !!(cfg.issues && cfg.issues.github && cfg.issues.github.length);
  return false;
}
// The settings of the row watchers, beyond on and every: [key, min, max, default] (whole numbers).
export const WATCHER_NUMBERS = {
  minutes: [["threshold", 1, 100, 80]],
  relay: [["threshold", 1, 100, 80]],
  disk: [["minFreePct", 1, 50, 10], ["minFreeGB", 1, 10000, 20]],
  worktrees: [["stuckDays", 1, 90, 7], ["minIdleHours", 0, 168, 2]],
};
// The worktree cleanup watcher's folders (to-do #501): absolute or ~/ paths, at most WATCHER_PATHS_MAX each.
export const WATCHER_PATHS_MAX = 100;
const FOLDER = /^(~|~\/[^\0\n]{1,299}|\/[^\0\n]{1,299})$/;
export const WATCHER_ROWS_MAX = 20, WATCHER_NOTE_MAX = 200, WATCHER_ROW_TITLE_MAX = 200, WATCHER_ROW_DETAIL_MAX = 2000;
export const WATCHER_RESULT_PREFIX = "WATCHER-RESULT ";
export const WATCHER_OUT_KEEP = 1024 * 1024; // the tail of a row watcher's stdout kept for its result line (to-do #671: a 64 KB tail could cut a long line)
const ROW_KEY = /^[A-Za-z0-9][A-Za-z0-9._:@\/-]{0,99}$/;
const ROW_PERIOD = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,19}$/;
export const WATCHER_RUN_EVERY_MIN_S = 120, WATCHER_RUN_EVERY_MAX_S = 24 * 3600;
export const WATCHER_FAILS_ROW = 3; // failed passes in a row → one For You row (ticked by the next good pass)
export const WATCHER_BACKOFF_MAX_S = 3600;
export const WATCHER_KILL_GRACE_MS = 5000;
// Story #197: a pass's output (stdout and stderr as they come, its WATCHER- lines left out), live on its sheet while it
// runs and kept with its pass after: the last WATCHER_LIVE_MAX characters while it runs, WATCHER_OUTPUT_MAX kept with
// each of the newest WATCHER_OUTPUT_PASSES passes. Secrets are removed (bridge/redact.mjs) before either is served or
// written.
export const WATCHER_LIVE_MAX = 64 * 1024, WATCHER_OUTPUT_MAX = 16 * 1024, WATCHER_OUTPUT_PASSES = 5;
// The words a pass stopped at its time limit ends with (AC4): the watcher's state and its kept pass say so.
export const timeLimitText = sec => `ran past its ${sec < 60 ? sec + " s" : Math.round(sec / 60) + " min"} time limit and was stopped`;
const MACHINE_LINE = /^WATCHER-(RESULT|SUMMARY|WAIT) /;
// A pass's output as shown: its machine lines left out, cut to max at a line start, secrets removed.
export function watcherOutputView(raw, max, extra = []) {
  const shown = String(raw || "").split("\n").filter(l => !MACHINE_LINE.test(l)).join("\n");
  const t = tailLines(shown, max);
  return {text: redactSecrets(t.text, extra), cut: t.cut};
}
export const WATCHERS_CONFIG_FILE = "watchers.json";
export const WATCHERS_CONFIG_BODY_MAX = 64 * 1024;
const tableOf = id => WATCHER_TABLE.find(w => w.id === id);
const OWNER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const REPO = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
// A watched repo of the Changes watcher: owner/repo, or group/sub/repo on GitLab (the poll's own check).
export const CHANGES_REPO = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}(\/[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}){1,4}$/;
const HOST = /^[A-Za-z0-9]([A-Za-z0-9-]{0,62})(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}))*(:[0-9]{1,5})?$/;
export const CHANGES_WATCH_MAX = 50, CHANGES_RECENT_MAX = 90;
export const STORIES_REPOS_MAX = 20, STORIES_DONE_DAYS = 14, STORIES_DONE_DAYS_MAX = 90;
function isObj(v) { return !!v && typeof v === "object" && !Array.isArray(v); }

// A row watcher's result, as its last stdout line: {rows: [{key, title, detail?, period?, kind?}], note?, lines?}. kind
// "for-claude" files a For Claude row (the merge queue's red PRs); lines: one-line notes for the main session. period (the minutes
// watcher's month, "2026-12"): at most one row per key and period, a ticked one stays ticked (bridge/todos.mjs
// watcherRowsApply). note: one line the Settings part
// shows under the watcher ("not available for <owner>: ..."), kept until a later result says otherwise.
export const watcherResultLine = r => WATCHER_RESULT_PREFIX + JSON.stringify(r);
// The result in a pass's stdout (its last WATCHER-RESULT line), checked; null when there is none or it does not check.
export function watcherResultParse(out) {
  const l = String(out || "").split("\n").filter(x => x.startsWith(WATCHER_RESULT_PREFIX)).pop();
  if (!l) return null;
  let j; try { j = JSON.parse(l.slice(WATCHER_RESULT_PREFIX.length)); } catch { return null; }
  if (!isObj(j) || !Array.isArray(j.rows) || j.rows.length > WATCHER_ROWS_MAX) return null;
  const rows = [], keys = new Set();
  for (const r of j.rows) {
    if (!isObj(r) || typeof r.key !== "string" || !ROW_KEY.test(r.key) || keys.has(r.key)) return null;
    const title = line(r.title, WATCHER_ROW_TITLE_MAX);
    if (!title) return null;
    const detail = r.detail == null ? "" : String(r.detail).replace(/\r\n?/g, "\n").trim().slice(0, WATCHER_ROW_DETAIL_MAX);
    if (r.period != null && (typeof r.period !== "string" || !ROW_PERIOD.test(r.period))) return null;
    keys.add(r.key);
    if (r.kind != null && r.kind !== "for-you" && r.kind !== "for-claude") return null;
    rows.push({key: r.key, title, ...(detail ? {detail} : {}), ...(r.period ? {period: r.period} : {}), ...(r.kind === "for-claude" ? {kind: "for-claude"} : {})});
  }
  const note = j.note == null ? "" : line(j.note, WATCHER_NOTE_MAX);
  // lines (the merge queue): at most WATCHER_ROWS_MAX one-line notes for the main session, each sent once
  if (j.lines != null && (!Array.isArray(j.lines) || j.lines.length > WATCHER_ROWS_MAX || j.lines.some(x => typeof x !== "string"))) return null;
  const lines = (j.lines || []).map(x => line(x, WATCHER_ROW_TITLE_MAX)).filter(Boolean);
  return {rows, ...(note ? {note} : {}), ...(lines.length ? {lines} : {})};
}

// One watcher's settings, checked (a bad one throws a 400 naming the key). ci: {on, everySec, owners, repos, exclude,
// branches "all" | "default", errorLines}; issues: {on, everySec} plus its sources (github, gitlab, plans, jira: checked
// by tools/todo-sources-poll.mjs itself, kept here as they are).
// ctx: what the bridge knows of the things watched, for the "configured" defaults: {relay: the phone relay is on,
// ciOwners: the CI watcher's owners}. A watcher with a default and no `on` of his own carries auto: true (never written
// to the file, so the default follows the setup: watchersConfigFile).
export function watcherConfigCheck(id, c, ctx = {}) {
  const t = tableOf(id);
  if (!t) throw fail(404, "no watcher " + JSON.stringify(String(id).slice(0, 40)) + " (" + WATCHER_TABLE.map(w => w.id).join(", ") + ")");
  if (c != null && !isObj(c)) throw fail(400, id + ": the settings are an object");
  c = c || {};
  if (c.on != null && typeof c.on !== "boolean") throw fail(400, id + ": on is true or false");
  const auto = c.on == null && t.defaultOn != null;
  const out = {on: auto ? defaultOn(t, c, ctx) : c.on === true, everySec: t.everySec, ...(auto ? {auto: true} : {})};
  if (c.everySec != null) {
    const n = +c.everySec;
    if (!Number.isInteger(n) || n < WATCHER_RUN_EVERY_MIN_S || n > WATCHER_RUN_EVERY_MAX_S) throw fail(400, `${id}: every is whole seconds, ${WATCHER_RUN_EVERY_MIN_S} to ${WATCHER_RUN_EVERY_MAX_S}`);
    out.everySec = n;
  }
  if (t.asksClaude) {
    if (c.withoutClaude != null && typeof c.withoutClaude !== "boolean") throw fail(400, id + ": withoutClaude is true or false");
    if (c.on === true && c.withoutClaude === true) out.withoutClaude = true;
    if (ctx.claudeOff) {
      out.claudeOff = true;
      if (!out.withoutClaude) { out.on = false; if (c.on === true) out.keptOn = true; } // an `on` from elsewhere: kept in the file, does not count here
    }
  }
  if (id === "ci") {
    const list = (k, rx, what) => {
      const v = c[k] == null ? [] : c[k];
      if (!Array.isArray(v) || v.length > 200 || v.some(x => typeof x !== "string" || !rx.test(x) || x.includes(".."))) throw fail(400, "ci: " + k + " is a list of " + what);
      return [...new Set(v)];
    };
    out.owners = list("owners", OWNER, "GitHub owners");
    // a GitLab bridge (to-do #974) names projects, which may sit in subgroups (group/sub/project); kept on either host
    // (the GitHub pass reads the owner/repo ones only), so a host change never turns the file bad
    out.repos = list("repos", CHANGES_REPO, "owner/repo (group/sub/project on GitLab)");
    out.exclude = list("exclude", CHANGES_REPO, "owner/repo (group/sub/project on GitLab)");
    if (c.branches != null && c.branches !== "all" && c.branches !== "default") throw fail(400, "ci: branches is \"all\" or \"default\"");
    out.branches = c.branches || "all";
    if (c.errorLines != null && typeof c.errorLines !== "boolean") throw fail(400, "ci: errorLines is true or false");
    out.errorLines = c.errorLines !== false;
  } else if (WATCHER_NUMBERS[id]) {
    for (const [k, lo, hi, def] of WATCHER_NUMBERS[id]) {
      if (c[k] == null) { out[k] = def; continue; }
      const n = +c[k];
      if (!Number.isInteger(n) || n < lo || n > hi) throw fail(400, `${id}: ${k} is a whole number, ${lo} to ${hi}`);
      out[k] = n;
    }
    if (id === "worktrees") {
      if (c.dryRun != null && typeof c.dryRun !== "boolean") throw fail(400, "worktrees: dryRun is true or false");
      out.dryRun = c.dryRun === true;
      for (const k of ["repos", "roots", "skip"]) {
        const v = c[k] == null ? [] : c[k];
        if (!Array.isArray(v) || v.length > WATCHER_PATHS_MAX || v.some(x => typeof x !== "string" || !FOLDER.test(x) || x.split("/").includes(".."))) throw fail(400, "worktrees: " + k + " is a list of folders (absolute or ~/...)");
        out[k] = [...new Set(v)];
      }
    }
    if (id === "minutes") {
      const v = c.owners == null ? [] : c.owners;
      if (!Array.isArray(v) || v.length > 100 || v.some(x => typeof x !== "string" || !OWNER.test(x) || x.includes(".."))) throw fail(400, "minutes: owners is a list of GitHub owners");
      out.owners = [...new Set(v)];
      // to-do #705: while an owner's minutes are used up, set the Actions variable CI_PAUSED on its private repos
      if (c.pause != null && typeof c.pause !== "boolean") throw fail(400, "minutes: pause is true or false");
      out.pause = c.pause === true;
    }
  } else if (id === "changes") {
    if (c.forge != null && c.forge !== "github" && c.forge !== "gitlab") throw fail(400, "changes: forge is \"github\" or \"gitlab\"");
    out.forge = c.forge || "github";
    if (c.review != null && typeof c.review !== "boolean") throw fail(400, "changes: review is true or false");
    out.review = c.review !== false;
    if (c.recentDays != null && (!Number.isInteger(+c.recentDays) || +c.recentDays < 0 || +c.recentDays > CHANGES_RECENT_MAX)) throw fail(400, `changes: recentDays is a whole number, 0 to ${CHANGES_RECENT_MAX}`);
    out.recentDays = c.recentDays == null ? 14 : +c.recentDays;
    const w = c.watch == null ? [] : c.watch;
    if (!Array.isArray(w) || w.length > CHANGES_WATCH_MAX || w.some(x => typeof x !== "string" || !CHANGES_REPO.test(x) || x.includes(".."))) throw fail(400, `changes: watch is a list of at most ${CHANGES_WATCH_MAX} repos (owner/repo, or group/sub/repo)`);
    out.watch = [...new Set(w)];
    // story #175: the watched repos of the other code host, kept while this bridge is on the other one (never served,
    // never sent to a pass; a host change swaps them: watchersHostSwitch)
    if (c.watchKept != null) {
      if (!isObj(c.watchKept) || Object.keys(c.watchKept).some(k => k !== "github" && k !== "gitlab")) throw fail(400, "changes: watchKept is {github?, gitlab?}");
      const kept = {};
      for (const [k, v] of Object.entries(c.watchKept)) {
        if (!Array.isArray(v) || v.length > CHANGES_WATCH_MAX || v.some(x => typeof x !== "string" || !CHANGES_REPO.test(x) || x.includes(".."))) throw fail(400, "changes: watchKept." + k + " is a list of repos");
        if (v.length) kept[k] = [...new Set(v)];
      }
      if (Object.keys(kept).length) out.watchKept = kept;
    }
    if (c.gitlabHost != null && c.gitlabHost !== "" && (typeof c.gitlabHost !== "string" || !HOST.test(c.gitlabHost))) throw fail(400, "changes: gitlabHost is a host name (gitlab.example.com), or empty for glab's own default");
    out.gitlabHost = c.gitlabHost || "";
  } else if (id === "stories") {
    // the repos that hold stories and the repo of the order issue (tools/stories.mjs reads the same part)
    const v = c.repos == null ? [] : c.repos;
    if (!Array.isArray(v) || v.length > STORIES_REPOS_MAX || v.some(x => typeof x !== "string" || !REPO.test(x) || x.includes(".."))) throw fail(400, `stories: repos is a list of at most ${STORIES_REPOS_MAX} repos (owner/repo)`);
    out.repos = [...new Set(v)];
    if (c.order != null && c.order !== "" && (typeof c.order !== "string" || !REPO.test(c.order) || c.order.includes(".."))) throw fail(400, "stories: order is the repo that holds the order issue (owner/repo)");
    out.order = c.order || "";
    if (c.doneDays != null && (!Number.isInteger(+c.doneDays) || +c.doneDays < 1 || +c.doneDays > STORIES_DONE_DAYS_MAX)) throw fail(400, `stories: doneDays is a whole number, 1 to ${STORIES_DONE_DAYS_MAX}`);
    out.doneDays = c.doneDays == null ? STORIES_DONE_DAYS : +c.doneDays;
    if (out.on && !out.repos.length) throw fail(400, "stories: name the repos that hold stories before turning it on (repos: [owner/repo, ...], order: owner/repo)");
  } else if (id === "work" || id === "plan") {
    // on and every only
  } else {
    for (const k of ["github", "gitlab", "plans"]) {
      if (c[k] == null) continue;
      if (!Array.isArray(c[k]) || c[k].length > 200) throw fail(400, "issues: " + k + " is a list");
      out[k] = c[k];
    }
    if (c.jira != null) { if (!isObj(c.jira)) throw fail(400, "issues: jira is an object"); out.jira = c.jira; }
  }
  if (id === "changes" && ctx.host) out.forge = ctx.host; // the service follows the bridge's code host
  if (!watcherOnHost(id, ctx.host)) {
    out.on = false; out.offHost = true; delete out.auto;
    if (typeof c.on === "boolean") out.keptOn = c.on;
  }
  return out;
}

function defaultOn(t, c, ctx) {
  if (t.defaultOn === true) return true;
  if (t.id === "minutes") return (Array.isArray(c.owners) && c.owners.length > 0) || (Array.isArray(ctx.ciOwners) && ctx.ciOwners.length > 0);
  if (t.id === "relay") return !!ctx.relay;
  return false;
}
// The minutes watcher's owners: its own, else the CI watcher's.
export const minutesOwners = cfg => (cfg.minutes && cfg.minutes.owners.length ? cfg.minutes.owners : (cfg.ci && cfg.ci.owners) || []);

// The whole file, checked: every watcher of the table, each with its defaults.
export function watchersConfigCheck(j, ctx = {}) {
  const out = {};
  for (const t of WATCHER_TABLE) out[t.id] = watcherConfigCheck(t.id, isObj(j) ? j[t.id] : null, {...ctx, ciOwners: out.ci && out.ci.on ? out.ci.owners : []});
  if (isObj(j) && isObj(j.migrated)) out.migrated = {from: Array.isArray(j.migrated.from) ? j.migrated.from.filter(x => typeof x === "string").slice(0, 4) : [], at: Number.isFinite(+j.migrated.at) ? +j.migrated.at : 0};
  return out;
}

// The one-time step from the launch-agent days: <state>/ci-watch.json {owners, repos, exclude} and <state>/todo-sources.json
// {github, gitlab, plans, jira, ci, ciOrg} folded into watchers.json (both on, as they were running). The old files are
// left as they are. Answers the folded config, or null when there is nothing to fold.
export function watchersMigrate(dir) {
  const read = f => { try { return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")); } catch { return undefined; } };
  const cw = read("ci-watch.json"), ts = read("todo-sources.json");
  if (!isObj(cw) && !isObj(ts)) return null;
  const from = [], j = {};
  const strs = v => Array.isArray(v) ? v.filter(x => typeof x === "string") : [];
  if (isObj(cw)) { from.push("ci-watch.json"); j.ci = {on: true, owners: strs(cw.owners).filter(x => OWNER.test(x)), repos: strs(cw.repos).filter(x => REPO.test(x)), exclude: strs(cw.exclude).filter(x => REPO.test(x)), branches: "all"}; }
  if (isObj(ts)) {
    from.push("todo-sources.json");
    const issues = {};
    for (const k of ["github", "gitlab", "plans"]) if (Array.isArray(ts[k]) && ts[k].length) issues[k] = ts[k];
    if (isObj(ts.jira)) issues.jira = ts.jira;
    if (Object.keys(issues).length) j.issues = {on: true, ...issues};
    const ciOwners = ts.ci === "all" && typeof ts.ciOrg === "string" && OWNER.test(ts.ciOrg) ? [ts.ciOrg] : [];
    const ciRepos = Array.isArray(ts.ci) ? strs(ts.ci).filter(x => REPO.test(x)) : [];
    if (ciOwners.length || ciRepos.length) {
      // the poll watched main only: alone, it stays that way ("default"); next to ci-watch.json, the union on every branch
      const c = j.ci || {on: true, owners: [], repos: [], exclude: [], branches: "default"};
      c.owners = [...new Set([...c.owners, ...ciOwners])]; c.repos = [...new Set([...c.repos, ...ciRepos])];
      j.ci = c;
    }
  }
  try { return {...watchersConfigCheck(j), migrated: {from, at: Date.now()}}; } catch { return {...watchersConfigCheck({}), migrated: {from, at: Date.now()}}; }
}

// <state>/watchers.json, read; absent → the one-time migration (written at once, so it runs once), else every watcher off.
// A file that does not parse or check is read as all off (and left for him to see), never a crash. A file (or a migration)
// with no "changes" part gets the Changes poll's settings once, when ctx.changesFrom() finds that poll (changesMigrateFind).
export function watchersConfigLoad(dir, ctx = {}) {
  const f = path.join(dir, WATCHERS_CONFIG_FILE);
  const found = () => { try { return typeof ctx.changesFrom === "function" ? ctx.changesFrom() : null; } catch { return null; } };
  const save = j => { try { watchersSave(f, j); } catch { /* read-only: asked again next time */ } };
  let raw; try { raw = fs.readFileSync(f, "utf8"); } catch { raw = null; }
  if (raw == null) {
    const m = watchersMigrate(dir), ch = found();
    if (m || ch) { const file = withChanges(m ? watchersConfigFile(m) : {}, ch); save(file); return watchersConfigCheck(file, ctx); }
    return watchersConfigCheck({}, ctx);
  }
  let j;
  try { j = JSON.parse(raw); watchersConfigCheck(j, ctx); } catch {
    const off = watchersConfigCheck({}, ctx);
    for (const t of WATCHER_TABLE) { off[t.id].on = false; delete off[t.id].auto; }
    return {...off, bad: true};
  }
  if (isObj(j) && !("changes" in j)) { const ch = found(); if (ch) { j = withChanges(j, ch); save(j); } }
  return watchersConfigCheck(j, ctx);
}
function withChanges(j, ch) {
  if (!ch) return j;
  const was = isObj(j.migrated) && Array.isArray(j.migrated.from) ? j.migrated.from : [];
  return {...j, changes: ch.changes, migrated: {from: [...was, ch.from], at: Date.now()}};
}

// ---------------------------------------------------------------- phase 5: the Changes poll, found once (to-do #510)
// Before the Changes watcher, the Changes panel was filled by a poll that a launch agent kept running
// (claude/tools/install-changes-poll.sh, gone: com.roundhouse.changes[.x], before the rename com.nrchat.changes[.x]) or
// that the coordinator started from the `poll:` line under `## Changes` in coordinator.md. Found here, its settings become
// the "changes" part of watchers.json, on (it was running): the forge, the `watch:` repos, the recent days, the review list.
// Only the ready-made poll (github-changes-poll.mjs, or changes-poll.example.mjs run as it is) is taken over; a poll with
// commands of its own (--list, --lookup, --watch-cmd, --recent-list, a --review-list command) is left alone (null).
// The old agent and the `poll:` line are left as they are: a poll of this version steps aside by itself while the bridge
// runs the watcher (GET /v1/changes says so); an older copy has to be stopped by hand (docs/setup.md).

// The lines of a coordinator.md's `## Changes` section.
export function changesSection(text) {
  const out = []; let on = false;
  for (const l of String(text || "").split("\n")) { if (/^#{1,6}\s/.test(l)) { on = /^##\s+Changes\s*$/.test(l); continue; } if (on) out.push(l); }
  return out;
}
const words = s => [...String(s).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);
const POLL_SCRIPT = /(^|\/)(github-changes-poll|changes-poll\.example)\.mjs$/;

// The poll's settings as the watcher's: from coordinator.md's text and the poll's argument list (a launch agent's, after
// node; none: the `poll:` line's). null: no poll, or one with commands of its own.
export function changesFromPoll(text, args = null, env = {}) {
  const lines = changesSection(text);
  const vals = k => lines.map(l => new RegExp("^\\s*[-*]?\\s*" + k + ":\\s*(.*)$", "i").exec(l)).filter(Boolean).map(m => m[1].replace(/\s+#.*$/, "").trim());
  const a = args || words(vals("poll")[0] || "");
  const script = a.find(x => POLL_SCRIPT.test(x));
  if (!script) return null;
  if (["--list", "--lookup", "--watch-cmd", "--recent-list"].some(x => a.includes(x))) return null;
  const flag = n => { const i = a.lastIndexOf(n); return i >= 0 ? a[i + 1] : undefined; };
  const rl = flag("--review-list");
  if (rl != null && rl !== "none") return null;
  const forge = String(flag("--forge") || env.FORGE || vals("forge")[0] || "github").toLowerCase();
  if (forge !== "github" && forge !== "gitlab") return null;
  const rd = flag("--recent-days");
  const recentDays = rd != null && Number.isInteger(+rd) ? Math.min(CHANGES_RECENT_MAX, Math.max(0, +rd)) : /github-changes-poll/.test(script) ? 14 : 0;
  const watch = [];
  a.forEach((x, i) => { if (x === "--watch" && a[i + 1]) watch.push(a[i + 1]); });
  for (const v of vals("watch")) if (!/^none$/i.test(v)) watch.push(...v.split(/[\s,]+/).filter(Boolean));
  const host = String(env.GITLAB_HOST || "");
  return {on: true, forge, review: rl !== "none", recentDays, watch: [...new Set(watch.filter(r => CHANGES_REPO.test(r) && !r.includes("..")))].slice(0, CHANGES_WATCH_MAX), ...(forge === "gitlab" && HOST.test(host) ? {gitlabHost: host} : {})};
}

// A launch agent's plist: its environment and its program arguments (plain plist XML, as the installers wrote it).
export function plistInfo(text) {
  const dec = v => v.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const env = {}, em = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(String(text));
  if (em) for (const m of em[1].matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)) env[dec(m[1])] = dec(m[2]);
  const pm = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(String(text));
  return {env, args: pm ? [...pm[1].matchAll(/<string>([^<]*)<\/string>/g)].map(m => dec(m[1])) : []};
}

// The poll that fills THIS bridge, as {changes, from: "coordinator.md"}, or null. agentsDir: ~/Library/LaunchAgents;
// port and stateDir: this bridge's; ownConfigDir: the bridge's own profile folder, used only when ownIsThis (that profile
// names this bridge). A plist names this bridge by its BRIDGE_URL or BRIDGE_PORT (this port) or NR_HOOK_STATE (this folder).
// profileDir(env): the config folder a plist's environment names (tools/bridge-target.mjs configDir, handed in).
export function changesMigrateFind({agentsDir, home, port, stateDir, profileDir, ownConfigDir = null, ownIsThis = false}) {
  const read = f => { try { return fs.readFileSync(f, "utf8"); } catch { return null; } };
  const tilde = v => String(v).replace(/^~(?=\/|$)/, home);
  const portOf = u => { try { const x = new URL(u); return +x.port || (x.protocol === "https:" ? 443 : 80); } catch { return 0; } };
  let names = []; try { names = fs.readdirSync(agentsDir).filter(n => /^com\.(roundhouse|nrchat)\.changes(\.[A-Za-z0-9_-]+)?\.plist$/.test(n)).sort(); } catch { names = []; }
  for (const n of names) {
    const p = plistInfo(read(path.join(agentsDir, n)) || "");
    const e = p.env;
    const ours = (e.BRIDGE_URL && portOf(e.BRIDGE_URL) === port) || (e.BRIDGE_PORT && +e.BRIDGE_PORT === port) || (e.NR_HOOK_STATE && path.resolve(tilde(e.NR_HOOK_STATE)) === path.resolve(stateDir));
    if (!ours) continue;
    const cfgDir = profileDir({...e, HOME: home});
    const c = changesFromPoll(read(path.join(cfgDir, "coordinator.md")) || "", p.args.slice(1), e);
    if (c) return {changes: c, from: "coordinator.md"};
  }
  if (ownConfigDir && ownIsThis) {
    const c = changesFromPoll(read(path.join(ownConfigDir, "coordinator.md")) || "");
    if (c) return {changes: c, from: "coordinator.md"};
  }
  return null;
}

// The config as written: a default `on` (auto) is left out, so it keeps following the setup.
export function watchersConfigFile(cfg) {
  const out = {};
  for (const [k, v] of Object.entries(cfg)) {
    if (k === "bad") continue;
    if (isObj(v) && v.offHost) { const {offHost, keptOn, on, ...rest} = v; out[k] = keptOn == null ? rest : {...rest, on: keptOn}; continue; } // eslint-disable-line no-unused-vars
    if (isObj(v) && v.claudeOff) { const {claudeOff, keptOn, auto, on, ...rest} = v, own = keptOn != null ? keptOn : auto ? null : on; out[k] = own == null ? rest : {...rest, on: own}; continue; } // eslint-disable-line no-unused-vars
    if (!isObj(v) || !v.auto) { out[k] = v; continue; }
    const {auto, on, ...rest} = v; // eslint-disable-line no-unused-vars
    out[k] = rest;
  }
  return out;
}

// Story #175 (docs/plans/2026-12-16-code-host.md section 5, step 2a): on a code host change, the Changes watcher's
// watched repos move with the host: `watch` (the old host's repos) is kept as watchKept[from], and watchKept[to] (or
// nothing) becomes `watch`. Works on the file as it is (nothing else in it changes). Answers false, changing nothing,
// when watchers.json is missing a "changes" part or does not parse.
export function watchersHostSwitch(dir, from, to) {
  const f = path.join(dir, WATCHERS_CONFIG_FILE);
  let j; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { return false; }
  if (!isObj(j) || !isObj(j.changes) || from === to) return false;
  const c = {...j.changes}, kept = isObj(c.watchKept) ? {...c.watchKept} : {};
  const was = Array.isArray(c.watch) ? c.watch : [];
  if (was.length) kept[from] = was; else delete kept[from];
  c.watch = Array.isArray(kept[to]) ? kept[to] : [];
  delete kept[to];
  if (Object.keys(kept).length) c.watchKept = kept; else delete c.watchKept;
  watchersSave(f, {...j, changes: c});
  return true;
}

// Story #175 (review 3): what was set up and does not run on this host, in words: each off-host watcher he had on (or
// whose default would be on: minutes with owners named), and the other host's repos of Issues and plans.
export function codeHostStopped(cfg, host) {
  const out = [];
  if (!host || !cfg) return out;
  for (const t of WATCHER_TABLE) {
    const c = cfg[t.id];
    if (!c || !c.offHost) continue;
    const ci = cfg.ci || {};
    const would = c.keptOn === true || (c.keptOn == null && t.id === "minutes" && ((c.owners || []).length > 0 || ((ci.keptOn != null ? ci.keptOn : ci.on) === true && (ci.owners || []).length > 0)));
    if (would) out.push(t.label);
  }
  const i = cfg.issues || {};
  if (host === "gitlab" && (i.github || []).length) out.push(plural(i.github.length, "GitHub repo") + " of Issues and plans");
  if (host === "github" && (i.gitlab || []).length) out.push(plural(i.gitlab.length, "GitLab project") + " of Issues and plans");
  return out;
}

// Story #175 (UI review): what a change to `to` would do, for the board to say before it is made: {hides: the labels of
// the watchers that do not work with `to`, turnsOn: the ids it would turn on}. back: the code host file's `back`
// (changing back to a host puts its watchers back as they were, and turns nothing else on).
// shows: the labels of the watchers `to` brings back (they do not work with the host now); restores: {id: on} put back.
export function codeHostPreview(cfg, to, back = null, from = null) {
  const hides = WATCHER_TABLE.filter(t => !watcherOnHost(t.id, to)).map(t => t.label);
  const shows = from ? WATCHER_TABLE.filter(t => watcherOnHost(t.id, to) && !watcherOnHost(t.id, from)).map(t => t.label) : [];
  const restore = back && back[to];
  const turnsOn = restore ? [] : WATCHER_TABLE.filter(t => cfg[t.id] && !cfg[t.id].on && watcherReady(t.id, cfg, to)).map(t => t.id);
  return {hides, turnsOn, shows, restores: restore ? {...restore} : {}};
}

// A change from the board: {on?, everySec?, owners?, repos?, exclude?, branches?, errorLines?} merged into that watcher's
// settings, checked, written. Answers the new config. On a bridge without Claude a watcher that asks Claude Code is switched
// on only by the owner, on the Mac's board (ctx.byOwner): kept as withoutClaude, so no default, script or older `on` counts.
export function watchersConfigPatch(dir, id, patch, ctx = {}) {
  if (!isObj(patch)) throw fail(400, "a change is {on?, everySec?, ...}");
  const cfg = watchersConfigLoad(dir, ctx);
  if (!tableOf(id)) throw fail(404, "no watcher " + JSON.stringify(String(id).slice(0, 40)));
  if (!watcherOnHost(id, ctx.host)) throw fail(409, offHostText(id, ctx.host));
  if (id === "changes" && ctx.host && "forge" in patch) throw fail(400, "changes: the service follows the bridge's code host (Settings > General)");
  const allowed = id === "ci" ? ["on", "everySec", "owners", "repos", "exclude", "branches", "errorLines"]
    : id === "changes" ? ["on", "everySec", "forge", "review", "recentDays", "watch", "gitlabHost"]
    : id === "stories" ? ["on", "everySec", "repos", "order", "doneDays"]
    : ["on", "everySec", ...(WATCHER_NUMBERS[id] || []).map(x => x[0]), ...(id === "minutes" ? ["owners", "pause"] : []), ...(id === "worktrees" ? ["dryRun", "repos", "roots", "skip"] : [])];
  for (const k of Object.keys(patch)) if (!allowed.includes(k)) throw fail(400, id + ": " + JSON.stringify(k.slice(0, 40)) + " is not a setting here (" + allowed.join(", ") + ")");
  const {auto, offHost, keptOn, claudeOff, ...was} = cfg[id]; // eslint-disable-line no-unused-vars
  if (auto) delete was.on; // still the default unless this change names it
  if (claudeOff && keptOn != null) was.on = keptOn;
  if (claudeOff && patch.on === true && !ctx.byOwner) throw fail(403, tableOf(id).label + " asks Claude Code, and this bridge runs without Claude: only its owner switches it on, in Settings > Watchers on the Mac's board");
  const own = claudeOff && "on" in patch ? {withoutClaude: patch.on === true} : {};
  const file = watchersConfigFile({...cfg, [id]: watcherConfigCheck(id, {...was, ...patch, ...own}, {...ctx, ciOwners: cfg.ci.on ? cfg.ci.owners : []})});
  watchersSave(path.join(dir, WATCHERS_CONFIG_FILE), file);
  return watchersConfigCheck(file, ctx);
}

// GET /v1/watchers with the bridge-run table: each built-in watcher (on or off) first, then the beats of jobs outside the
// bridge (a legacy launch agent's beat hidden while the bridge runs that watcher). A run watcher's state: off, running,
// error (its last pass failed), late (the scheduler missed two intervals), new (on, never ran yet), else ok.
// The name a watcher is shown by: the Changes watcher is named for its host (to-do #974: the board's Settings and Work
// lane call it the same), every other one by its table label.
const servedLabel = (t, c) => t.id === "changes" ? (c && c.forge === "gitlab" ? "Merge requests" : "Pull requests") : t.label;
export function watchersViewAll(box, cfg, now, {running = null} = {}) {
  const beats = watchersView({watchers: Object.fromEntries(Object.entries((box && box.watchers) || {}).filter(([id, e]) => e.by !== "bridge" && !tableOf(id)))}, now).watchers;
  const hidden = new Set(WATCHER_TABLE.filter(t => cfg[t.id] && cfg[t.id].on).map(t => t.legacy));
  const run = WATCHER_TABLE.filter(t => !(cfg[t.id] && cfg[t.id].offHost)).map(t => {
    const c = cfg[t.id] || {on: false, everySec: t.everySec}, e = (box && box.watchers && box.watchers[t.id]) || {};
    const at = e.at || 0, nextAt = e.nextAt || (at ? at + c.everySec * 1000 : now);
    const waiting = !!(e.waitUntil && e.waitUntil > now && e.wait);
    const state = !c.on ? "off" : running === t.id ? "running" : e.error ? "error" : waiting ? "limited" : !at ? "new" : now - nextAt > LATE_INTERVALS * c.everySec * 1000 ? "late" : "ok";
    return {id: t.id, label: servedLabel(t, c), ...groupFields(t.group), ...(at ? {at} : {}), everySec: c.everySec, nextAt, state, ...(e.error ? {error: e.error} : {}), ...(waiting && c.on ? {wait: e.wait, waitUntil: e.waitUntil} : {}), ...(e.okAt ? {okAt: e.okAt} : {}), by: "bridge", on: !!c.on, ...(e.fails ? {fails: e.fails} : {}), ...(e.note && c.on ? {note: e.note} : {}), ...(e.rows && c.on ? {open: Object.keys(e.rows).length} : {})};
  });
  // story #298: served in WATCHER_GROUPS order (table order within a group), so the board draws each group once
  const grouped = run.map((w, i) => [w, i]).sort((a, b) => groupRank(a[0].group) - groupRank(b[0].group) || a[1] - b[1]).map(([w]) => w);
  const outside = beats.filter(w => !hidden.has(w.id)).map(({id, label, ...rest}) => ({id, label, ...groupFields(WATCHER_OUTSIDE_GROUP), ...rest}));
  return {watchers: [...grouped, ...outside]};
}

// The board's settings for one watcher (no secrets: issues' Jira block is reduced to its host and the counts).
// host (story #175): the bridge's code host; the issues watcher then counts only that host's repos (its poll reads no other).
export function watcherSettingsView(cfg, host = null) {
  const out = {};
  for (const t of WATCHER_TABLE) {
    const c = cfg[t.id];
    if (!c || c.offHost) continue; // story #175: only the watchers that work with the bridge's code host
    const {auto, watchKept, keptOn, withoutClaude, ...shown} = c; // eslint-disable-line no-unused-vars
    out[t.id] = t.id === "issues" ? {on: c.on, everySec: c.everySec, sources: {github: host === "gitlab" ? 0 : (c.github || []).length, gitlab: host === "github" ? 0 : (c.gitlab || []).length, plans: (c.plans || []).length, jira: !!c.jira}}
      : t.id === "minutes" ? {...shown, watched: minutesOwners(cfg)} : {...shown};
  }
  return out;
}

// The scheduler: each watcher that is on gets ONE pass (`node tools/<script> --once`) when due, as a detached child in
// its own process group, niced, one watcher at a time; a pass longer than its timeout is killed by group. After each
// pass its entry in watchers-state.json says how it went: {at, startedAt, exit, error?, okAt?, nextAt, fails}. A failed
// pass backs off (every, 2x, 4x, ... at most an hour); WATCHER_FAILS_ROW in a row call onFailing once (a For You row),
// the next good pass calls onRecovered. nextAt is in the file, so a bridge restart neither runs a watcher early nor
// twice: a pass still running when the bridge stopped (its pid in the file) is killed at start and tried a minute on,
// as interrupted, never as failed (no error, no backoff, no fail counted).
// Everything outside is injected (spawn, kill, the clock, the files), so the tests drive it with fakes.
// A row watcher (table `rows`) gets its own settings as WATCHER_CONFIG (JSON) in its environment, and every one envFor(id); a good
// pass's WATCHER-RESULT goes to onRows(id, label, rows, have) → {key: todo id} (have: the same map from the last pass),
// kept in its entry as `rows`, with the result's note. clearRows(id) ticks them all (the watcher turned off).
//   deps: {stateFile, configDir, toolsDir, node, env, spawn, kill, now, log, onFailing(id, label, error) → todo id,
//          onRecovered(id, todoId), onRows, envFor(id) → {env}, configCtx() → ctx (watchersConfigLoad), setTimer, clearTimer,
//          historyFile (to-do #710: each pass kept there, watcherHistoryAdd; none: not kept)}
// onRows may answer {out: <the map>, actions: [{did, text, todo}]} (the rows it filed and ticked, for the pass's history).
// report(id, {actions?, checked?, found?}): what the bridge did for the pass running now (a --todo-sync-file it sent, the
// changes it wrote), added to that pass; ignored when that watcher is not the one running.
// What an older bridge wrote for a pass it lost to a restart (counted as a failure then; start() undoes it).
const RESTART_ERROR = "stopped by a bridge restart";

export function watcherScheduler(deps) {
  const {stateFile, configDir, toolsDir, node = process.execPath, env = {}, spawn, kill, now = Date.now, log = () => {}, onFailing = () => 0, onRecovered = () => {}, onRows = (id, label, rows, have) => have, envFor = () => ({}), configCtx = () => ({}), setTimer = setTimeout, clearTimer = clearTimeout, historyFile = null} = deps;
  const remember = (id, p) => { if (!historyFile) return; try { watcherHistoryAdd(historyFile, id, p); } catch (err) { log("watcher " + id + ": history: " + err.message); } };
  const cfgLoad = () => watchersConfigLoad(configDir, configCtx());
  const hostNow = () => { try { return configCtx().host || null; } catch { return null; } }; // story #175: WATCHER_HOST for the pass
  let running = null; // {id, pid, timer, killTimer, out, err, log (story #197: both as they came), startedAt, limitSec, secrets}
  const load = () => watchersLoad(stateFile), save = box => watchersSave(stateFile, box);
  const entryOf = (box, t) => box.watchers[t.id] || (box.watchers[t.id] = {label: t.label, everySec: t.everySec, by: "bridge"});
  const alive = pid => { try { kill(pid, 0); return true; } catch (err) { return err.code === "EPERM"; } };
  const killGroup = (pid, sig) => { try { kill(-pid, sig); } catch { /* gone */ } };

  // At bridge start: a pass the last bridge left running is stopped (its result would never be read); nothing runs at
  // once: each watcher keeps its nextAt, a new one starts a staggered half minute on.
  function start() {
    const box = load(), cfg = cfgLoad(), t0 = now();
    WATCHER_TABLE.forEach((t, i) => {
      const e = box.watchers[t.id];
      if (e && e.pid) {
        if (alive(e.pid)) { killGroup(e.pid, "SIGKILL"); log(`watcher ${t.id}: stopped the pass the last bridge left running`); }
        // not a failure (msg #681): interrupted, run again a minute on; at, error and fails stay as the
        // last finished pass left them
        e.interruptedAt = t0; e.nextAt = t0 + 60000;
        remember(t.id, {at: t0, startedAt: e.startedAt, interrupted: true});
        delete e.pid; delete e.startedAt;
      }
      if (e && e.error === RESTART_ERROR) { // an older bridge counted the restart as a failed pass: undo that
        delete e.error; e.fails = (e.fails || 1) - 1; if (!e.fails) delete e.fails;
        e.nextAt = t0 + 60000;
      }
      if (cfg[t.id].on) { const x = entryOf(box, t); if (!x.nextAt) x.nextAt = t0 + 30000 * (i + 1); }
    });
    save(box);
  }

  function due(t, cfg, e, at) { return cfg[t.id].on && (!e || !e.nextAt || e.nextAt <= at); }

  // One look: start the first due watcher, if none is running. Answers the id started, or null.
  function tick() {
    if (running) return null;
    const cfg = cfgLoad(), box = load(), at = now();
    const t = WATCHER_TABLE.find(x => due(x, cfg, box.watchers[x.id], at));
    if (!t) return null;
    return runOne(t, cfg, box, at);
  }

  function argsOf(t) {
    const h = hostNow(), script = path.join(toolsDir, (t.hostScript && h && t.hostScript[h]) || t.script);
    return t.id === "issues" || t.id === "stories" ? [script, "--once", "--watchers", path.join(configDir, WATCHERS_CONFIG_FILE)] : [script, "--once"];
  }

  // A GitHub watcher while GitHub limits us (tools/github-limit.mjs: <state>/github-limit.json): no pass is started; it
  // waits until the limit ends and says so once, as a wait (no failure, no backoff, no failing row).
  // to-do #974: the same for a GitLab watcher while GitLab limits us (<state>/gitlab-limit.json).
  // forgeOf: which host's limit this pass is under ("github", "gitlab" or null).
  const forgeOf = (t, cfg) => { const c = cfg[t.id], h = hostNow(); return !c ? null : t.gitlab && t.gitlab(c, h) ? "gitlab" : t.github && t.github(c, h) ? "github" : null; };
  const limitOf = (t, cfg, at) => { const f = forgeOf(t, cfg); return f === "gitlab" ? readGitlabLimit(configDir, at) : f === "github" ? readLimit(configDir, at) : null; };

  function runOne(t, cfg, box, at) {
    const e = entryOf(box, t);
    const lim = limitOf(t, cfg, at);
    if (lim) { finish(t, {exit: 0, error: "", wait: {until: lim.until, note: (forgeOf(t, cfg) === "gitlab" ? gitlabLimitText : limitText)(lim.until)}, skipped: true}); return null; }
    let child, own = {};
    try {
      // envFor reaches every watcher (to-do #999: the GitLab CI watcher, too, asks the host the sign-in check found)
      own = {...(t.rows || t.config ? (() => { const {auto, watchKept, ...c} = cfg[t.id]; return {WATCHER_CONFIG: JSON.stringify(t.id === "minutes" ? {...c, owners: minutesOwners(cfg)} : c)}; })() : {}), ...envFor(t.id)}; // eslint-disable-line no-unused-vars
      child = spawn("/usr/bin/nice", ["-n", "15", node, ...argsOf(t)], {detached: true, stdio: ["ignore", "pipe", "pipe"], env: {...env, ...own, WATCHER_BY_BRIDGE: "1", ...(hostNow() ? {WATCHER_HOST: hostNow()} : {})}});
    } catch (err) { finish(t, {exit: -1, error: "could not start: " + err.message}); return null; }
    running = {id: t.id, pid: child.pid, out: "", err: "", log: "", startedAt: at, limitSec: t.timeoutSec || 600, acts: [], said: {}, secrets: secretValues({...env, ...own})};
    e.startedAt = at; e.pid = child.pid; e.label = t.label; e.everySec = cfg[t.id].everySec;
    save(box);
    const me = running;
    const keep = (k, d) => { me[k] = (me[k] + d).slice(k === "out" ? (t.rows ? -WATCHER_OUT_KEEP : -65536) : -4096); me.log = (me.log + d).slice(-2 * WATCHER_LIVE_MAX); };
    if (child.stdout) child.stdout.on("data", d => running === me && keep("out", String(d)));
    if (child.stderr) child.stderr.on("data", d => running === me && keep("err", String(d)));
    me.timer = setTimer(() => {
      me.timedOut = true; killGroup(me.pid, "SIGTERM");
      me.killTimer = setTimer(() => killGroup(me.pid, "SIGKILL"), WATCHER_KILL_GRACE_MS);
    }, (t.timeoutSec || 600) * 1000);
    child.on("error", err => { if (running === me) end(t, me, -1, "could not start: " + err.message); });
    // a row watcher's result is its stdout's last line: "close" comes once the pipes are drained ("exit" may come first)
    child.on(t.rows ? "close" : "exit", (code, sig) => { if (running === me) end(t, me, code == null ? -1 : code, sig && !me.timedOut ? "stopped (" + sig + ")" : ""); });
    log(`watcher ${t.id}: pass started`);
    return t.id;
  }

  function end(t, me, code, why) {
    clearTimer(me.timer); clearTimer(me.killTimer);
    running = null;
    const lastLine = s => String(s).split("\n").map(l => l.trim()).filter(Boolean).pop() || "";
    let error = me.timedOut ? timeLimitText(me.limitSec) : code === 0 ? "" : why || lastLine(me.err).replace(/^[a-z-]+: /, "") || "exit " + code;
    let result = !error && t.rows ? watcherResultParse(me.out) : null;
    if (!error && t.rows && !result && !watcherWaitParse(me.out)) error = "the pass ended without its result line";
    const sum = watcherSummaryParse(me.out);
    // GitHub limited the pass: its WATCHER-WAIT line, or (an older script, a forge CLI's own words) a rate-limit error,
    // which waits for the time on file, else 15 minutes (the bridge never runs gh itself here: it would block)
    let wait = watcherWaitParse(me.out);
    const forge = forgeOf(t, cfgLoad());
    if (!wait && error && forge === "gitlab" && isGitlabLimited(error)) {
      const at = now(), cur = readGitlabLimit(configDir, at), until = cur ? cur.until : noteGitlabLimit(configDir, {why: error}, at).until;
      wait = {until, note: gitlabLimitText(until)};
    }
    if (!wait && error && forge === "github" && isRateLimited(error)) {
      const at = now(), cur = readLimit(configDir, at), until = cur ? cur.until : noteLimit(configDir, error, {limits: null, now: at}).until;
      wait = {until, note: limitText(until)};
    }
    if (wait) { error = ""; if (t.rows) result = null; }
    const o = watcherOutputView(me.log, WATCHER_OUTPUT_MAX, me.secrets);
    finish(t, {again: !!me.again, exit: code, error, wait, startedAt: me.startedAt, result, output: o.text, cut: o.cut, timedOut: !!me.timedOut, limitSec: me.limitSec, summary: {checked: sum.checked || me.said.checked, found: sum.found || me.said.found, actions: [...me.acts, ...(sum.actions || [])]}});
  }

  function finish(t, {exit, error, startedAt, result = null, summary = {}, again = false, wait = null, skipped = false, output = "", cut = false, timedOut = false, limitSec = 0}) {
    const box = load(), e = entryOf(box, t), cfg = cfgLoad(), at = now();
    const acts = [...(summary.actions || [])];
    const every = (cfg[t.id] && cfg[t.id].everySec) || t.everySec;
    if (wait) { // GitHub limits us: the last good pass's at, okAt, rows and note stay; said once, not every pass
      const was = e.waitUntil && e.waitUntil > at;
      delete e.pid; delete e.startedAt; delete e.interruptedAt; delete e.error;
      e.waitUntil = wait.until; e.wait = wait.note; e.everySec = every;
      e.nextAt = Math.max(wait.until + 30000, at + WATCHER_EVERY_MIN_S * 1000);
      save(box);
      const forge = forgeOf(t, cfg); // every watcher of that host waits for the same end
      if (forge === "gitlab") holdGitlab(configDir, wait.until, wait.note, at); else if (forge === "github") holdUntil(configDir, wait.until, wait.note, at);
      if (!was) { remember(t.id, {at, startedAt, found: wait.note, actions: acts, output}); log(`watcher ${t.id}: ${wait.note}`); }
      return;
    }
    delete e.waitUntil; delete e.wait;
    e.at = at; e.exit = exit; e.everySec = every; delete e.pid; delete e.startedAt; delete e.interruptedAt;
    if (startedAt) e.startedAt = startedAt;
    if (!error) {
      delete e.error; e.okAt = at;
      if (e.failTodo) { try { onRecovered(t.id, e.failTodo); acts.push({did: "ticked", text: "works again: its failing row", todo: e.failTodo}); } catch (err) { log("watcher " + t.id + ": " + err.message); } delete e.failTodo; }
      delete e.fails;
      e.nextAt = at + every * 1000;
      if (result) {
        if (result.note) e.note = result.note; else delete e.note;
        try {
          const r = onRows(t.id, t.label, result.rows, e.rows || {}, result);
          const m = isObj(r) && Array.isArray(r.actions) ? r.out : r;
          if (isObj(r) && Array.isArray(r.actions)) acts.push(...r.actions);
          if (isObj(m) && Object.keys(m).length) e.rows = m; else delete e.rows;
        } catch (err) { log("watcher " + t.id + ": rows: " + err.message); }
      }
    } else {
      e.error = line(error, WATCHER_ERROR_MAX);
      e.fails = (e.fails || 0) + 1;
      e.nextAt = at + Math.max(every, Math.min(WATCHER_BACKOFF_MAX_S, every * 2 ** (e.fails - 1))) * 1000;
      if (e.fails >= WATCHER_FAILS_ROW && !e.failTodo) { try { const id = onFailing(t.id, t.label, e.error); if (id) { e.failTodo = id; acts.push({did: "filed", text: "failing " + e.fails + " passes in a row", todo: id}); } } catch (err) { log("watcher " + t.id + ": " + err.message); } }
    }
    if (again) e.nextAt = at; // Run now came while this pass ran: what it asked for may be newer than what the pass read
    save(box);
    const found = summary.found || (result ? result.note || (result.rows.length ? plural(result.rows.length, "row") + " true now" : "nothing to report") : "");
    remember(t.id, {at, startedAt, error, checked: summary.checked, found, actions: acts, output, ...(cut ? {cut: true} : {}), ...(timedOut ? {timedOut: true, limitSec} : {})});
    log(`watcher ${t.id}: pass ${error ? "failed" : "ok"}`); // the id only: the error is on the board
  }

  // Run now (the board's button, an answer --done leaves for the Stories watcher): due at once; started on this call when
  // nothing else runs. While that watcher's own pass runs, one more pass follows it (the pass may have read before the ask).
  function runNow(id) {
    const t = tableOf(id);
    if (!t) throw fail(404, "no watcher " + JSON.stringify(String(id).slice(0, 40)));
    if (!watcherOnHost(id, hostNow())) throw fail(409, offHostText(id, hostNow()));
    if (running && running.id === id) { running.again = true; return {started: false, running: true}; }
    const box = load(), e = entryOf(box, t);
    e.nextAt = now(); save(box);
    if (running) return {started: false, queued: true};
    const cfg = cfgLoad();
    return {started: !!runOne(t, cfg, load(), now())};
  }

  // The watcher turned off: the rows it filed tick (nothing watches them now), and its note goes.
  function clearRows(id) {
    const t = tableOf(id);
    if (!t || !t.rows) return;
    const box = load(), e = box.watchers[id];
    if (!e || (!e.rows && !e.note)) return;
    try { onRows(id, t.label, [], e.rows || {}); } catch (err) { log("watcher " + id + ": rows: " + err.message); return; }
    delete e.rows; delete e.note;
    save(box);
  }

  // The bridge stopping: the running pass goes with it (its group), so nothing is left behind.
  // Its exit is not read (running is let go first): the pid stays in the file, so the next start marks it interrupted.
  function stop() { if (running) { const me = running; running = null; clearTimer(me.timer); clearTimer(me.killTimer); killGroup(me.pid, "SIGTERM"); } }

  // What the bridge did for the pass running now (see the top): added to it, or nothing when id is not running.
  function report(id, {actions = [], checked = "", found = ""} = {}) {
    if (!running || running.id !== id) return false;
    running.acts.push(...actions);
    if (checked) running.said.checked = checked;
    if (found) running.said.found = running.said.found ? running.said.found + "; " + found : found;
    return true;
  }

  // Story #197: the pass running now, for its sheet: {id, startedAt, elapsedMs, limitSec, output, cut}; null when id
  // (or nothing) is not running. Its output: the newest WATCHER_LIVE_MAX characters, secrets removed.
  function live(id) {
    if (!running || running.id !== id) return null;
    const o = watcherOutputView(running.log, WATCHER_LIVE_MAX, running.secrets);
    return {id, startedAt: running.startedAt, elapsedMs: Math.max(0, now() - running.startedAt), limitSec: running.limitSec, output: o.text, cut: o.cut};
  }

  return {start, tick, runNow, stop, clearRows, report, live, running: () => running && running.id};
}

// ---------------------------------------------------------------- the passes: what each watcher did (to-do #710)
// Each watcher keeps its last WATCHER_PASSES_MAX passes in <state>/watchers-history.json, newest first, so its card on the
// board can say what it checked, what it found and what it did. One pass: {at, startedAt?, ok, checked?, found?,
// actions?: [{did, text, todo?, url?}], more?: <actions left out>, error?, interrupted?}.
//   - checked and found: the pass's own words, from its WATCHER-SUMMARY line (watcherSummaryLine; any watcher may print
//     one, the last one counts) or, for a job outside the bridge, from its beat (--checked, --found, --actions-json);
//   - actions: what came of it, each a link where there is one: the to-dos the bridge filed, updated, ticked or reopened
//     for it (a row watcher's rows; the CI and issues watchers' --todo-sync-file while their pass runs; the failing row),
//     the changes it moved, a job's merged PRs.
// GET /v1/watchers/<id> serves them (server.mjs), with the to-dos they name as they are now.
export const WATCHER_HISTORY_FILE = "watchers-history.json";
export const WATCHER_PASSES_MAX = 20, WATCHER_ACTIONS_MAX = 12, WATCHER_SUMMARY_MAX = 200, WATCHER_ACTION_TEXT_MAX = 160;
export const WATCHER_SUMMARY_PREFIX = "WATCHER-SUMMARY ";
const DID = /^[a-z][a-z -]{0,23}$/;
const HTTPS = /^https:\/\/[^\s"<>\\]{1,500}$/;

export const watcherSummaryLine = s => WATCHER_SUMMARY_PREFIX + JSON.stringify(s);

// One action, checked: {did, text, todo?, url?}; null when it does not check (it is left out, never a failed pass).
export function watcherAction(a) {
  if (!isObj(a)) return null;
  const did = String(a.did == null ? "" : a.did).trim().toLowerCase();
  const text = line(a.text, WATCHER_ACTION_TEXT_MAX);
  if (!DID.test(did) || !text) return null;
  const out = {did, text};
  if (a.todo != null) { const n = +a.todo; if (Number.isInteger(n) && n > 0 && n < 1e9) out.todo = n; }
  if (typeof a.url === "string" && HTTPS.test(a.url)) out.url = a.url;
  return out;
}

// {checked?, found?, actions?} from a body (a summary line or a beat); every part optional, a bad action left out.
export function watcherSummaryCheck(j) {
  if (!isObj(j)) return {};
  const out = {};
  for (const k of ["checked", "found"]) { const s = j[k] == null ? "" : line(j[k], WATCHER_SUMMARY_MAX); if (s) out[k] = s; }
  if (Array.isArray(j.actions)) { const a = j.actions.slice(0, 200).map(watcherAction).filter(Boolean); if (a.length) out.actions = a; }
  return out;
}

// A pass's wait (tools/github-limit.mjs waitLine): the last WATCHER-WAIT line → {until, note}; none or a bad one → null.
export function watcherWaitParse(out) {
  const l = String(out || "").split("\n").map(x => x.trim()).filter(x => x.startsWith(WATCHER_WAIT_PREFIX)).pop();
  if (!l) return null;
  try { const j = JSON.parse(l.slice(WATCHER_WAIT_PREFIX.length)); const until = Math.floor(+j.until); return until > 0 ? {until, note: line(j.note || limitText(until), WATCHER_NOTE_MAX)} : null; } catch { return null; }
}

// A pass's summary: the last WATCHER-SUMMARY line in its stdout; none or one that does not parse → {}.
export function watcherSummaryParse(out) {
  const l = String(out || "").split("\n").filter(x => x.startsWith(WATCHER_SUMMARY_PREFIX)).pop();
  if (!l) return {};
  try { return watcherSummaryCheck(JSON.parse(l.slice(WATCHER_SUMMARY_PREFIX.length))); } catch { return {}; }
}

// One pass as stored: bounded (WATCHER_ACTIONS_MAX actions; `more` counts the rest).
export function watcherPass(p) {
  const s = watcherSummaryCheck(p);
  const at = Math.floor(+p.at) || 0;
  const out = {at, ...(Number.isFinite(+p.startedAt) && +p.startedAt > 0 && +p.startedAt <= at ? {startedAt: Math.floor(+p.startedAt)} : {}), ok: !p.error && !p.interrupted};
  if (s.checked) out.checked = s.checked;
  if (s.found) out.found = s.found;
  const acts = s.actions || [], more = acts.length - WATCHER_ACTIONS_MAX + (Number.isInteger(p.more) && p.more > 0 ? p.more : 0);
  if (acts.length) out.actions = acts.slice(0, WATCHER_ACTIONS_MAX);
  if (more > 0) out.more = more;
  if (p.error) out.error = line(p.error, WATCHER_ERROR_MAX);
  if (p.interrupted) out.interrupted = true;
  if (p.timedOut) { out.timedOut = true; const n = Math.floor(+p.limitSec); if (n > 0) out.limitSec = n; }
  // story #197: its output, secrets removed again (a file an older bridge wrote, or one edited by hand)
  if (typeof p.output === "string" && p.output) { const o = tailLines(p.output, WATCHER_OUTPUT_MAX); out.output = redactSecrets(o.text); if (o.cut || p.cut) out.cut = true; }
  else if (p.cut) out.cut = true;
  return out;
}

// <state>/watchers-history.json → {<id>: [pass, newest first]}; no file or one that does not parse → none.
export function watcherHistoryLoad(file) {
  let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {}; }
  const out = {};
  if (!isObj(j)) return out;
  for (const [id, list] of Object.entries(j)) {
    if (!WATCHER_ID.test(id) || !Array.isArray(list)) continue;
    const ps = list.filter(isObj).map(watcherPass).filter(p => p.at > 0).slice(0, WATCHER_PASSES_MAX);
    if (ps.length) out[id] = ps;
  }
  return out;
}

// One pass in front of that watcher's list (the oldest past WATCHER_PASSES_MAX goes). keep: the ids still known (a beat's
// id the bridge no longer has goes with its entry). Answers the stored pass.
export function watcherHistoryAdd(file, id, pass, keep = null) {
  const h = watcherHistoryLoad(file), p = watcherPass(pass);
  // story #197: only the newest WATCHER_OUTPUT_PASSES keep their output (the file stays small)
  h[id] = [p, ...(h[id] || [])].slice(0, WATCHER_PASSES_MAX).map((x, i) => { if (i < WATCHER_OUTPUT_PASSES || !x.output) return x; const {output, cut, ...rest} = x; return rest; }); // eslint-disable-line no-unused-vars
  if (keep) for (const k of Object.keys(h)) if (k !== id && !keep.has(k)) delete h[k];
  watchersSave(file, h);
  return p;
}

// What a watcher watches (one line) and what its next pass will look at, in words, from its settings (no secrets).
// A job outside the bridge: its own words when it is one Roundhouse ships, else a plain line.
const BEAT_ABOUT = {
  "live-merge": ["Lands what is in live: merges each PR whose tests passed here once GitHub's checks pass, then rebuilds live", "every branch recorded in live: its PR's state and checks"],
  "swift-nightly": ["Runs the Swift package's tests each night and files a to-do when they are red", "swift test in this checkout's swift/ folder"],
};
const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);
const names = (list, max = 4) => list.length <= max ? list.join(", ") : list.slice(0, max).join(", ") + " and " + (list.length - max) + " more";
export function watcherAbout(id, cfg, host = null) { // host (story #175): the issues line names only that host's list
  const c = (cfg && cfg[id]) || {};
  switch (id) {
    case "ci": {
      const parts = [];
      if ((c.owners || []).length) parts.push("the repos of " + names(c.owners));
      if ((c.repos || []).length) parts.push(names(c.repos));
      const what = parts.length ? parts.join(" and ") : "no repos yet (Settings > Watchers)";
      return {about: "GitHub Actions runs that fail become For Claude to-dos; each ticks itself when its workflow is green again",
        next: what + (c.branches === "default" ? ", default branch only" : ", every branch") + ((c.exclude || []).length ? ", less " + plural(c.exclude.length, "excluded repo") : "") + ": the runs of repos pushed in the last day, with a red run, or not read for an hour"};
    }
    case "issues": {
      const s = [];
      if (host !== "gitlab" && (c.github || []).length) s.push(plural(c.github.length, "GitHub repo"));
      if (host !== "github" && (c.gitlab || []).length) s.push(plural(c.gitlab.length, "GitLab project"));
      if ((c.plans || []).length) s.push(plural(c.plans.length, "plans folder"));
      if (c.jira) s.push("Jira");
      return {about: "Open issues and unticked plan lines become to-dos; each ticks itself when its issue closes or its line is ticked", next: s.length ? s.join(", ") : "no sources yet"};
    }
    case "changes": {
      const s = ["your open " + (c.forge === "gitlab" ? "merge requests on GitLab" : "pull requests on GitHub")];
      if (c.review !== false) s.push("the ones waiting on your review");
      if (c.recentDays) s.push("yours merged or closed in the last " + plural(c.recentDays, "day"));
      if ((c.watch || []).length) s.push("every open one in " + names(c.watch));
      return {about: "Fills the Changes panel with pull and merge requests", next: s.join("; ")};
    }
    case "stories": return {about: "Reads the stories (issues labelled story) and their order for the plan; a question you write in a story's comments comes to chat, and Claude's answer is posted under it",
      next: (c.repos || []).length ? "the stories of " + names(c.repos) + (c.order ? "; the order issue in " + c.order : "; no order repo yet") : "no repos yet (its repos and its order repo)"};
    case "minutes": { const o = cfg ? minutesOwners(cfg) : []; return {about: "GitHub Actions minutes used this month; a For You row at " + (c.threshold || 80) + "%", next: o.length ? "the Actions minutes of " + names(o) : "no owners yet (its own, or the CI watcher's)"}; }
    case "relay": return {about: "The phone relay's free requests today; a For You row at " + (c.threshold || 80) + "%", next: "the relay's own count for today"};
    case "disk": return {about: "Free space on this Mac's disk; a For You row under " + (c.minFreePct || 10) + "% and " + (c.minFreeGB || 20) + " GB free", next: "the free space of the disk the bridge runs on"};
    case "worktrees": return {about: c.dryRun ? "Finds git worktrees whose work is merged (dry run: it reports, removes nothing)" : "Removes clean git worktrees whose work is merged; a row for one kept too long",
      next: "the worktrees of the live merger's repos" + ((c.repos || []).length ? ", " + plural(c.repos.length, "repo") : "") + ((c.roots || []).length ? ", " + plural(c.roots.length, "folder") : "") + "; idle at least " + plural(c.minIdleHours == null ? 2 : c.minIdleHours, "hour")};
    case "work": return {about: "Judges every row in Now: a dead process, a wait on a job that already ended, an agent that has not moved. A stuck row says why, and Claude gets one line about it", next: "every row in Now"};
    case "plan": return {about: "How much of the Claude plan is used, for the chip at the top: asks Claude Code for its own usage figures, with no AI turn and no tokens" + (c.claudeOff ? ". This bridge runs without Claude, so it is off until you switch it on; it then asks only for the usage figures and never runs a model" : ""), next: "Claude Code's usage figures, unless they were read in the last 5 minutes"};
    default: {
      const b = BEAT_ABOUT[id];
      return b ? {about: b[0], next: b[1]} : {about: "A job outside the bridge that reports each of its passes here", next: "what its own settings name"};
    }
  }
}
