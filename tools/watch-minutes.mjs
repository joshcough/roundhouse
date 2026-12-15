#!/usr/bin/env node
// tools/watch-minutes.mjs: the GitHub Actions minutes watcher (bridge/watchers.mjs, id "minutes"; to-do #485). One pass,
// per owner (its own list in Settings > Watchers, else the CI watcher's owners: the signed-in user and orgs):
//   1. this month's Actions minutes from GitHub's billing API, with the user's own `gh` login:
//      users/<o>/settings/billing/actions or orgs/<o>/settings/billing/actions ({total_minutes_used, included_minutes}),
//      else the newer usage report users/<o>/settings/billing/usage or organizations/<o>/settings/billing/usage (minutes
//      weighted by runner: Linux 1x, Windows 2x, macOS 10x, against the plan's included minutes; any net charge means
//      the included minutes are used up).
//      A 403 or 404 (the token lacks the scope, or only an owner or billing manager may read it) is "not available":
//      said once in the watcher's note and not asked again for a day, never a failed pass.
//   2. the CI watcher's billing blocks (<state>/ci-watch-state.json: runs GitHub refused to start for billing) count as
//      used up too, so the minutes row is the ONE row about it (the CI watcher stops filing its own billing row while this
//      watcher is on).
// At or past the threshold (default 80%) or used up: one For You row per owner and month (its period, "2026-12": the
// bridge files it once a month at most, even across restarts, and a row he ticked stays ticked that month; to-do #692),
// ticked when back under (the 1st of the month, or the spending limit raised). Plain Node, no AI; it only reads GitHub,
// unless "pause" is on (to-do #705, see pauseOwner): then it also writes ONE Actions variable, CI_PAUSED, on the repos of
// an owner whose minutes are used up, so that their workflow jobs are skipped rather than refused (red, with an email).
//   node tools/watch-minutes.mjs [--once]   (the bridge runs it; WATCHER_CONFIG {threshold, owners}; WATCH_MINUTES_GH
//                                            replaces gh, the tests)
// Its own state: <state>/watch-minutes-state.json {na: {<owner>: {why, at}}, paused: {<owner>: {at, repos}}}. Exit 0 with one WATCHER-RESULT line;
// 1 when GitHub could not be asked at all (gh missing or signed out, a rate limit, the network).
import {spawnSync} from "node:child_process";
import path from "node:path";
import {readJson, watcherMain, writeJson} from "./watcher-pass.mjs";

export const NA_RETRY_MS = 24 * 3600e3;
export const PLAN_MINUTES = {free: 2000, pro: 3000, team: 3000, business: 3000, enterprise: 50000};
export const RATE_RX = /rate limit|HTTP 429|abuse detection/i;
const OWNER = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/;
const n = x => Math.round(Number(x)).toLocaleString("en-US");
const words = s => String(s).trim().split(/\s+/).filter(Boolean);

// gh as a function: args → {ok, j, err, status}. status: the HTTP status gh named (404, 403, ...), when it named one.
export function ghRunner(cmd = ["gh"]) {
  return args => {
    const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {encoding: "utf8", timeout: 60000, maxBuffer: 16 * 1024 * 1024});
    const err = ((r.stderr || "") + (r.error ? r.error.message : "")).trim();
    let j; try { j = r.status === 0 ? JSON.parse(r.stdout || "null") : undefined; } catch { j = undefined; }
    const m = /HTTP (\d{3})/.exec(err) || /"status":\s*"(\d{3})"/.exec(r.stdout || "");
    return {ok: r.status === 0 && j !== undefined, j, err: err.split("\n").filter(Boolean).pop() || (r.status === 0 ? "not JSON" : "failed"), status: m ? +m[1] : 0, missing: !!(r.error && r.error.code === "ENOENT")};
  };
}

const weight = sku => /mac/i.test(sku) ? 10 : /windows/i.test(sku) ? 2 : 1;
// The newer usage report → {used (weighted minutes), net (money past the included minutes)}.
export function fromUsageReport(j) {
  const items = j && Array.isArray(j.usageItems) ? j.usageItems : null;
  if (!items) return null;
  let used = 0, net = 0;
  for (const it of items) {
    if (!it || !/actions/i.test(String(it.product || ""))) continue;
    if (/minute/i.test(String(it.unitType || ""))) used += (+it.quantity || 0) * weight(String(it.sku || ""));
    net += +it.netAmount || 0;
  }
  return {used, net};
}

// One owner's month: {used, included, exhausted} | {na: "why"}. me: the signed-in login (a user's endpoints are only
// for that login). Throws on what makes the whole pass fail (rate limit, gh missing).
export function ownerMinutes(gh, owner, me, now = new Date()) {
  const user = owner.toLowerCase() === String(me || "").toLowerCase();
  const fatal = r => { if (r.missing) throw new Error("gh is not installed"); if (RATE_RX.test(r.err)) throw new Error("GitHub rate limit"); if (r.status === 401) throw new Error("gh is not signed in (gh auth login)"); };
  const na = r => r.status === 403 || r.status === 404 || r.status === 410;
  const why = r => { const sc = (/"([a-z:_]+)" scope/.exec(r.err) || [])[1]; return sc ? `gh needs the ${sc} scope (gh auth refresh -s ${sc})` : r.status === 403 ? "only an owner or billing manager can read it" : "GitHub does not offer it to this login"; };
  const legacy = gh(["api", (user ? "users/" : "orgs/") + owner + "/settings/billing/actions"]);
  if (legacy.ok && legacy.j && Number.isFinite(+legacy.j.total_minutes_used)) {
    const used = +legacy.j.total_minutes_used, included = +legacy.j.included_minutes || 0;
    return {used, included, exhausted: (included > 0 && used >= included) || (+legacy.j.total_paid_minutes_used || 0) > 0};
  }
  if (!legacy.ok) { fatal(legacy); if (!na(legacy)) throw new Error(owner + ": " + legacy.err); }
  const y = now.getUTCFullYear(), m = now.getUTCMonth() + 1;
  const rep = gh(["api", (user ? "users/" : "organizations/") + owner + "/settings/billing/usage?year=" + y + "&month=" + m]);
  if (!rep.ok) { fatal(rep); if (na(rep)) return {na: why(/scope/.test(rep.err) ? rep : legacy)}; throw new Error(owner + ": " + rep.err); }
  const u = fromUsageReport(rep.j);
  if (!u) return {na: "GitHub's usage report had no items"};
  const plan = gh(["api", user ? "user" : "orgs/" + owner]);
  const name = plan.ok && plan.j && plan.j.plan ? String(plan.j.plan.name || "").toLowerCase() : "";
  const included = PLAN_MINUTES[name] || 0;
  return {used: u.used, included, weighted: true, exhausted: u.net > 0 || (included > 0 && u.used >= included)};
}

// The owners whose repos the CI watcher found blocked for billing (its state file's billing map: "owner/repo" → when
// GitHub last refused a run there), lower case → as written. Only a block of this month counts: the minutes reset on
// the 1st, and while CI is paused no run is refused or executed, so last month's block would otherwise never clear.
export function billedOwners(dir, now = Date.now()) {
  const st = readJson(path.join(dir, "ci-watch-state.json"));
  const b = st.billing && typeof st.billing === "object" ? Object.entries(st.billing).filter(([, at]) => !Number.isFinite(+at) || sameMonth(+at, now)).map(([r]) => r) : [];
  return new Map(b.map(r => r.split("/")[0]).filter(o => OWNER.test(o)).map(o => [o.toLowerCase(), o]));
}

// ---------------------------------------------------------------- pausing CI while the minutes are used up (to-do #705)
// A job GitHub refuses to start for billing is a red run and a failure email, though nothing failed. With "pause" on
// (off unless set), an owner whose minutes are used up gets the Actions variable CI_PAUSED = "true" on each of its
// repos that is not public (a public repo's minutes are free), and "false" again when they are not (the 1st of the
// month). A workflow job that carries `if: vars.CI_PAUSED != 'true'` is then skipped (grey: no runner, no minutes, no
// email) instead of refused. Repo variables, not one org variable: the `repo` scope every gh login has can write them,
// and they work for a user's repos too. Written when the answer changes, and for repos new since (one list an hour).
export const PAUSE_VAR = "CI_PAUSED";
const sameMonth = (a, b) => new Date(a).toISOString().slice(0, 7) === new Date(b).toISOString().slice(0, 7);
const REPO_NAME = /^[A-Za-z0-9_.-]{1,100}$/;

// The variable on one repo: true when it holds `value` now. PATCH, else (no such variable yet) POST.
function setRepoVar(gh, repo, value) {
  const up = gh(["api", "-X", "PATCH", "repos/" + repo + "/actions/variables/" + PAUSE_VAR, "-f", "value=" + value]);
  if (up.ok) return true;
  if (RATE_RX.test(up.err)) throw new Error("GitHub rate limit");
  if (up.status !== 404) return false;
  const mk = gh(["api", "-X", "POST", "repos/" + repo + "/actions/variables", "-f", "name=" + PAUSE_VAR, "-f", "value=" + value]);
  if (!mk.ok && RATE_RX.test(mk.err)) throw new Error("GitHub rate limit");
  return mk.ok;
}

// An owner's repos that are not public (nor archived, nor a fork): names, or {err}. user: the signed-in login itself.
function privateRepos(gh, owner, user) {
  const names = [];
  for (let page = 1; page <= 10; page++) {
    const l = gh(["api", (user ? "user/repos?affiliation=owner&visibility=private" : "orgs/" + owner + "/repos?type=all") + "&per_page=100&page=" + page]);
    if (!l.ok || !Array.isArray(l.j)) { if (RATE_RX.test(l.err)) throw new Error("GitHub rate limit"); return {err: l.err}; }
    for (const x of l.j) if (x && typeof x.name === "string" && REPO_NAME.test(x.name) && x.private === true && !x.archived && !x.fork) names.push(x.name);
    if (l.j.length < 100) break;
  }
  return {names};
}

// One owner. was: its entry in the state ({at, repos: [names set to "true"]}) or undefined; want: paused now?
// Answers {entry (the new state entry, or undefined), said (words for the note, or "")}.
export function pauseOwner(gh, owner, user, was, want, now) {
  if (!want && !was) return {entry: undefined, said: ""};
  if (!want) { // un-pause: every repo it was set on goes back to "false"; one that would not take it is tried again
    const left = was.repos.filter(r => !setRepoVar(gh, owner + "/" + r, "false"));
    return left.length ? {entry: {...was, repos: left}, said: `${owner}: could not clear ${PAUSE_VAR} on ${left.length} repo${left.length === 1 ? "" : "s"}`} : {entry: undefined, said: `${owner}: CI un-paused (${PAUSE_VAR}=false)`};
  }
  const l = privateRepos(gh, owner, user);
  if (l.err) return {entry: was, said: `${owner}: could not list its repos to pause CI (${l.err})`};
  const names = l.names;
  const have = new Set(was ? was.repos : []);
  const done = [...have], failed = [];
  for (const r of names) if (!have.has(r)) (setRepoVar(gh, owner + "/" + r, "true") ? done : failed).push(r);
  const fresh = done.length - have.size;
  return {entry: {at: was ? was.at : now, repos: done}, said: failed.length ? `${owner}: could not set ${PAUSE_VAR} on ${failed.length} repo${failed.length === 1 ? "" : "s"}` : fresh ? `${owner}: CI paused in ${fresh} repo${fresh === 1 ? "" : "s"} (${PAUSE_VAR}=true)` : ""};
}

export function minutesRow(owner, user, m, threshold, now = new Date()) {
  const reset = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString().slice(0, 10);
  const pct = m.included > 0 ? Math.round(m.used / m.included * 100) : null;
  const billing = user ? "https://github.com/settings/billing" : "https://github.com/organizations/" + owner + "/settings/billing";
  const head = m.exhausted
    ? (m.blocked && !m.included ? `GitHub refused to start workflow runs for ${owner} for billing (seen by the CI watcher): its Actions minutes are used up or the spending limit is reached.` : `${owner} has used its included GitHub Actions minutes this month` + (m.included ? ` (${n(m.used)} of ${n(m.included)})` : "") + ". Workflows stop, or are charged, until the minutes reset.")
    : `${owner} has used ${pct}% of this month's included GitHub Actions minutes (${n(m.used)} of ${n(m.included)}${m.weighted ? ", Windows and macOS minutes counted 2x and 10x" : ""}); this watcher warns at ${threshold}%.`;
  const detail = [
    head,
    `The minutes reset on the 1st of next month (${reset}). Local test gates still run, so merging goes on.`,
    "",
    "Steps:",
    "1. Nothing, if the month is nearly over; or run fewer or shorter workflows (path filters, fewer macOS jobs).",
    `2. To keep workflows running past the included minutes, raise the spending limit: ${billing}`,
    `This row ticks itself when the minutes are back under ${threshold}% (the 1st of the month, or the limit raised).`,
  ].join("\n");
  return {key: "minutes:" + owner.toLowerCase(), period: now.toISOString().slice(0, 7), title: m.exhausted ? `GitHub Actions minutes are used up (${owner})` : `GitHub Actions minutes at ${pct}% (${owner})`, detail};
}

export function minutesPass({cfg, dir}, {gh = ghRunner(), now = Date.now()} = {}) {
  const threshold = Number.isFinite(+cfg.threshold) ? +cfg.threshold : 80;
  const owners = [...new Set((Array.isArray(cfg.owners) ? cfg.owners : []).filter(o => typeof o === "string" && OWNER.test(o)))];
  const blocked = billedOwners(dir, now);
  const stFile = path.join(dir, "watch-minutes-state.json"), st = readJson(stFile);
  st.paused = st.paused && typeof st.paused === "object" ? st.paused : {};
  for (const [o, e] of Object.entries(st.paused)) if (!OWNER.test(o) || !e || !Array.isArray(e.repos)) delete st.paused[o];
  const pause = cfg.pause === true;
  if (!owners.length && !blocked.size && !Object.keys(st.paused).length) return {rows: [], note: "no GitHub owners (tick them under CI failures, or set this watcher's own)"};
  st.na = st.na && typeof st.na === "object" ? st.na : {};
  const me = gh(["api", "user"]);
  if (!me.ok || !me.j || typeof me.j.login !== "string") { if (me.missing) throw new Error("gh is not installed"); if (RATE_RX.test(me.err)) throw new Error("GitHub rate limit"); throw new Error("gh is not signed in (" + me.err + ")"); }
  const rows = [], na = [], at = new Date(now), state = new Map(); // state: owner → true (used up), false (known not), null (not known)
  for (const o of owners) {
    let m = null;
    const was = st.na[o];
    if (was && now - (+was.at || 0) < NA_RETRY_MS) na.push(o + ": " + was.why);
    else {
      const r = ownerMinutes(gh, o, me.j.login, at);
      if (r.na) { st.na[o] = {why: r.na, at: now}; na.push(o + ": " + r.na); } else { delete st.na[o]; m = r; }
    }
    const isBlocked = blocked.has(o.toLowerCase());
    state.set(o, isBlocked || (m ? !!m.exhausted : null));
    if (!m && !isBlocked) continue;
    const mm = m ? {...m, exhausted: m.exhausted || isBlocked, blocked: isBlocked} : {used: 0, included: 0, exhausted: true, blocked: true};
    const pct = mm.included > 0 ? mm.used / mm.included * 100 : 0;
    if (mm.exhausted || pct >= threshold) rows.push(minutesRow(o, o.toLowerCase() === me.j.login.toLowerCase(), mm, threshold, at));
  }
  // a blocked repo of an owner not listed here (the CI watcher's `repos`) still gets its row
  for (const [low, o] of blocked) if (!owners.some(x => x.toLowerCase() === low)) { state.set(o, true); rows.push(minutesRow(o, low === me.j.login.toLowerCase(), {used: 0, included: 0, exhausted: true, blocked: true}, threshold, at)); }
  // CI paused while used up ("pause"): not known (the billing API will not say, no block seen) keeps a pause of this
  // month and ends one of an earlier month
  const said = [];
  for (const o of Object.keys(st.paused)) if (!state.has(o)) state.set(o, null);
  if (pause || Object.keys(st.paused).length) { // "pause" turned off: what it paused is un-paused
    for (const [o, used] of state) {
      const was = st.paused[o], want = pause && (used === true || (used === null && !!was && sameMonth(was.at, now)));
      const r = pauseOwner(gh, o, o.toLowerCase() === me.j.login.toLowerCase(), was, want, now);
      if (r.entry) st.paused[o] = r.entry; else delete st.paused[o];
      if (r.said) said.push(r.said);
      if (want && rows.length) for (const row of rows) if (row.key === "minutes:" + o.toLowerCase()) row.detail += `\nCI is paused there meanwhile (${PAUSE_VAR}=true): jobs that check it are skipped, not failed.`;
    }
  }
  for (const k of Object.keys(st.na)) if (!owners.includes(k)) delete st.na[k];
  writeJson(stFile, st);
  const note = [...said, ...(na.length ? ["not available for " + na.join("; ")] : [])].join("; ");
  return {rows, ...(note ? {note} : {})};
}

watcherMain(import.meta, "minutes", ctx => {
  const r = minutesPass(ctx, {gh: ghRunner(ctx.env.WATCH_MINUTES_GH ? words(ctx.env.WATCH_MINUTES_GH) : ["gh"])});
  const n = (ctx.cfg && Array.isArray(ctx.cfg.owners) ? ctx.cfg.owners : []).length;
  return {...r, summary: {checked: `the Actions minutes of ${n} owner${n === 1 ? "" : "s"}`}}; // the card's words (to-do #710)
});
