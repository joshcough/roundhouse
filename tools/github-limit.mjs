// tools/github-limit.mjs: one place that knows GitHub is limiting us (docs/github-budget.md). Every GitHub watcher, the
// Stories CLI and the live merger share one `gh` login, so they share its limits (5,000 GraphQL points and 5,000 REST
// calls an hour, plus GitHub's secondary limits on bursts). When one of them is told "rate limit", it asks GitHub when
// the limit ends (`gh api rate_limit`, which costs nothing), writes that time to <state>/github-limit.json, and every
// GitHub caller waits until then instead of failing each pass. The bridge's scheduler reads the same file and does not
// start a GitHub watcher before then (bridge/watchers.mjs); its line says "GitHub is limiting us until HH:MM".
//   - a primary limit (the hour's points or calls are used up): wait for that resource's reset time
//   - a secondary limit (too much at once; remaining is not 0): wait 5 minutes, then 10, 20, at most 60, a strike each
//   - no answer from `gh api rate_limit`: wait 15 minutes
// A watcher that hit the limit prints the WATCHER-WAIT line (waitLine) and exits 0: the bridge records a wait, not a
// failure. Plain Node, no packages; nothing runs through a shell.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export const LIMIT_FILE = "github-limit.json";
export const WATCHER_WAIT_PREFIX = "WATCHER-WAIT ";
export const SECONDARY_WAIT_MS = 5 * 60 * 1000, SECONDARY_WAIT_MAX_MS = 60 * 60 * 1000;
export const UNKNOWN_WAIT_MS = 15 * 60 * 1000;
export const LIMIT_MAX_MS = 2 * 60 * 60 * 1000; // never wait longer than this on one answer (a wrong clock, a bad file)
// gh's words for a limit: "API rate limit exceeded", "API rate limit already exceeded for user ID", "You have exceeded a
// secondary rate limit", HTTP 429, "abuse detection".
export const RATE_RX = /rate limit|HTTP 429|abuse detection/i;
export const isRateLimited = text => RATE_RX.test(String(text || ""));

const hhmm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
// The words every GitHub watcher shows while it waits.
export const limitText = until => "GitHub is limiting us until " + hhmm(until);

function readFile(file) { try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return j && typeof j === "object" ? j : {}; } catch { return {}; } }

// → {until, resource, strikes} while the limit holds, else null. file: another host's limit file (tools/gitlab-limit.mjs).
export function readLimit(dir, now = Date.now(), file = LIMIT_FILE) {
  if (!dir) return null;
  const j = readFile(path.join(dir, file)), until = +j.until || 0;
  return until > now && until - now <= LIMIT_MAX_MS ? {until, resource: String(j.resource || ""), strikes: +j.strikes || 0} : null;
}

// What `gh api rate_limit` says (it is free: it counts against no limit). → {graphql, core, search: {remaining, reset (ms)}} | null
export function rateLimits(gh = ["gh"]) {
  const r = spawnSync(gh[0], [...gh.slice(1), "api", "rate_limit"], {encoding: "utf8", timeout: 20000});
  if (r.status !== 0) return null;
  let j; try { j = JSON.parse(r.stdout); } catch { return null; }
  const res = j && j.resources;
  if (!res || typeof res !== "object") return null;
  const one = x => x && Number.isFinite(+x.remaining) && Number.isFinite(+x.reset) ? {remaining: +x.remaining, reset: +x.reset * 1000} : null;
  return {graphql: one(res.graphql), core: one(res.core), search: one(res.search)};
}

// The time to wait until, from gh's error text and the rate_limit answer (null: no answer).
export function untilFrom(text, limits, now, strikes = 0) {
  const t = String(text || "");
  if (limits) {
    const order = /graphql/i.test(t) ? ["graphql", "core", "search"] : /search/i.test(t) ? ["search", "core", "graphql"] : ["core", "graphql", "search"];
    for (const k of order) { const x = limits[k]; if (x && x.remaining <= 0 && x.reset > now) return {until: Math.min(x.reset, now + LIMIT_MAX_MS), resource: k, strikes: 0}; }
    const wait = Math.min(SECONDARY_WAIT_MAX_MS, SECONDARY_WAIT_MS * 2 ** Math.min(strikes, 4));
    return {until: now + wait, resource: "secondary", strikes: strikes + 1};
  }
  return {until: now + UNKNOWN_WAIT_MS, resource: "unknown", strikes};
}

// gh said "rate limit": learn until when, write it down for every caller, answer it. A wait already on file that ends
// later is kept (two callers hitting the limit at once agree on the later end).
// deps: {gh (argv of gh), now, limits (tests: the rate_limit answer, or null)}
export function noteLimit(dir, text, {gh = ["gh"], now = Date.now(), limits} = {}) {
  const old = dir ? readFile(path.join(dir, LIMIT_FILE)) : {};
  const recent = +old.at && now - +old.at < SECONDARY_WAIT_MAX_MS * 2;
  const got = untilFrom(text, limits === undefined ? rateLimits(gh) : limits, now, recent ? +old.strikes || 0 : 0);
  const cur = readLimit(dir, now);
  const next = cur && cur.until > got.until ? {...got, until: cur.until, resource: cur.resource} : got;
  if (dir) {
    const file = path.join(dir, LIMIT_FILE);
    try { fs.writeFileSync(file + ".tmp", JSON.stringify({until: next.until, resource: next.resource, strikes: next.strikes, at: now, why: String(text || "").split("\n")[0].slice(0, 200)}) + "\n", {mode: 0o600}); fs.renameSync(file + ".tmp", file); } catch { /* the wait still holds for this pass */ }
  }
  return next;
}

// A wait someone else learned (a watcher's WATCHER-WAIT line): kept on file unless a later end is there already.
export function holdUntil(dir, until, why = "", now = Date.now(), name = LIMIT_FILE) {
  const cur = readLimit(dir, now, name);
  if (!dir || (cur && cur.until >= until) || !(until > now)) return;
  const file = path.join(dir, name);
  try { fs.writeFileSync(file + ".tmp", JSON.stringify({until, resource: "watcher", strikes: 0, at: now, why: String(why).slice(0, 200)}) + "\n", {mode: 0o600}); fs.renameSync(file + ".tmp", file); } catch { /* best effort */ }
}

// The line a watcher prints when it waits; the bridge's scheduler reads the last one (bridge/watchers.mjs).
export const waitLine = until => WATCHER_WAIT_PREFIX + JSON.stringify({until, note: limitText(until)});
