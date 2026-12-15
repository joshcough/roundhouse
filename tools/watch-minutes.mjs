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
// ticked when back under (the 1st of the month, or the spending limit raised). Plain Node, no AI; it only reads GitHub.
//   node tools/watch-minutes.mjs [--once]   (the bridge runs it; WATCHER_CONFIG {threshold, owners}; WATCH_MINUTES_GH
//                                            replaces gh, the tests)
// Its own state: <state>/watch-minutes-state.json {na: {<owner>: {why, at}}}. Exit 0 with one WATCHER-RESULT line;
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

// The owners whose repos the CI watcher found blocked for billing (its state file's billing map: "owner/repo" → since),
// lower case → as written.
export function billedOwners(dir) {
  const st = readJson(path.join(dir, "ci-watch-state.json"));
  const b = st.billing && typeof st.billing === "object" ? Object.keys(st.billing) : [];
  return new Map(b.map(r => r.split("/")[0]).filter(o => OWNER.test(o)).map(o => [o.toLowerCase(), o]));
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
  const blocked = billedOwners(dir);
  if (!owners.length && !blocked.size) return {rows: [], note: "no GitHub owners (tick them under CI failures, or set this watcher's own)"};
  const stFile = path.join(dir, "watch-minutes-state.json"), st = readJson(stFile);
  st.na = st.na && typeof st.na === "object" ? st.na : {};
  const me = gh(["api", "user"]);
  if (!me.ok || !me.j || typeof me.j.login !== "string") { if (me.missing) throw new Error("gh is not installed"); if (RATE_RX.test(me.err)) throw new Error("GitHub rate limit"); throw new Error("gh is not signed in (" + me.err + ")"); }
  const rows = [], na = [], at = new Date(now);
  for (const o of owners) {
    let m = null;
    const was = st.na[o];
    if (was && now - (+was.at || 0) < NA_RETRY_MS) na.push(o + ": " + was.why);
    else {
      const r = ownerMinutes(gh, o, me.j.login, at);
      if (r.na) { st.na[o] = {why: r.na, at: now}; na.push(o + ": " + r.na); } else { delete st.na[o]; m = r; }
    }
    const isBlocked = blocked.has(o.toLowerCase());
    if (!m && !isBlocked) continue;
    const mm = m ? {...m, exhausted: m.exhausted || isBlocked, blocked: isBlocked} : {used: 0, included: 0, exhausted: true, blocked: true};
    const pct = mm.included > 0 ? mm.used / mm.included * 100 : 0;
    if (mm.exhausted || pct >= threshold) rows.push(minutesRow(o, o.toLowerCase() === me.j.login.toLowerCase(), mm, threshold, at));
  }
  // a blocked repo of an owner not listed here (the CI watcher's `repos`) still gets its row
  for (const [low, o] of blocked) if (!owners.some(x => x.toLowerCase() === low)) rows.push(minutesRow(o, low === me.j.login.toLowerCase(), {used: 0, included: 0, exhausted: true, blocked: true}, threshold, at));
  for (const k of Object.keys(st.na)) if (!owners.includes(k)) delete st.na[k];
  writeJson(stFile, st);
  return {rows, ...(na.length ? {note: "not available for " + na.join("; ")} : {})};
}

watcherMain(import.meta, "minutes", ctx => {
  const r = minutesPass(ctx, {gh: ghRunner(ctx.env.WATCH_MINUTES_GH ? words(ctx.env.WATCH_MINUTES_GH) : ["gh"])});
  const n = (ctx.cfg && Array.isArray(ctx.cfg.owners) ? ctx.cfg.owners : []).length;
  return {...r, summary: {checked: `the Actions minutes of ${n} owner${n === 1 ? "" : "s"}`}}; // the card's words (to-do #710)
});
