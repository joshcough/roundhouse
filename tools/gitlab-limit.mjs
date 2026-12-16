// tools/gitlab-limit.mjs: GitLab's rate limit as a wait, not a failure (the GitLab side of tools/github-limit.mjs,
// docs/github-budget.md). GitLab answers a caller over its limit with HTTP 429 and says when to come back in
// Retry-After (seconds, or an HTTP date) or RateLimit-Reset (a Unix time). The GitLab watchers share one `glab` login,
// so they share its limit: the end goes to <state>/gitlab-limit.json, and every GitLab caller, and the bridge's
// scheduler (bridge/watchers.mjs), waits until then. Its line says "GitLab is limiting us until HH:MM".
//   - Retry-After or RateLimit-Reset given: wait until then (at most LIMIT_MAX_MS)
//   - neither: back off 5 minutes, then 10, 20, at most 60, a strike each (strikes kept while the 429s keep coming)
// Plain Node, no packages; nothing here calls GitLab.
import fs from "node:fs";
import path from "node:path";
import {readLimit, holdUntil, WATCHER_WAIT_PREFIX, SECONDARY_WAIT_MS, SECONDARY_WAIT_MAX_MS, LIMIT_MAX_MS} from "./github-limit.mjs";

export const GITLAB_LIMIT_FILE = "gitlab-limit.json";
// glab's words for a limit: the 429 status, "Too Many Requests", "rate limit".
export const GITLAB_RATE_RX = /\b429\b|too many requests|rate limit/i;
export const isGitlabLimited = text => GITLAB_RATE_RX.test(String(text || ""));

const hhmm = ms => { const d = new Date(ms); return String(d.getHours()).padStart(2, "0") + ":" + String(d.getMinutes()).padStart(2, "0"); };
export const gitlabLimitText = until => "GitLab is limiting us until " + hhmm(until);
export const gitlabWaitLine = until => WATCHER_WAIT_PREFIX + JSON.stringify({until, note: gitlabLimitText(until)});
export const readGitlabLimit = (dir, now = Date.now()) => readLimit(dir, now, GITLAB_LIMIT_FILE);
export const holdGitlab = (dir, until, why = "", now = Date.now()) => holdUntil(dir, until, why, now, GITLAB_LIMIT_FILE);

// When GitLab said to come back, from a 429's headers (lower-case names); null when it did not say.
export function retryAt(headers, now = Date.now()) {
  const h = headers || {};
  const ra = String(h["retry-after"] || "").trim();
  if (/^\d+$/.test(ra)) return now + Math.max(1, +ra) * 1000;
  if (ra && Number.isFinite(Date.parse(ra)) && Date.parse(ra) > now) return Date.parse(ra);
  const reset = String(h["ratelimit-reset"] || "").trim();
  if (/^\d{9,11}$/.test(reset) && +reset * 1000 > now) return +reset * 1000;
  return null;
}

// GitLab said 429: learn until when, write it down for every GitLab caller, answer {until, strikes}. A wait already on
// file that ends later is kept.
export function noteGitlabLimit(dir, {headers = {}, why = ""} = {}, now = Date.now()) {
  let old = {};
  try { old = dir ? JSON.parse(fs.readFileSync(path.join(dir, GITLAB_LIMIT_FILE), "utf8")) || {} : {}; } catch { old = {}; }
  const recent = +old.at && now - +old.at < SECONDARY_WAIT_MAX_MS * 2, strikes = recent ? +old.strikes || 0 : 0;
  const told = retryAt(headers, now);
  const got = told ? {until: Math.min(told, now + LIMIT_MAX_MS), resource: "retry-after", strikes: 0}
    : {until: now + Math.min(SECONDARY_WAIT_MAX_MS, SECONDARY_WAIT_MS * 2 ** Math.min(strikes, 4)), resource: "backoff", strikes: strikes + 1};
  const cur = readGitlabLimit(dir, now);
  const next = cur && cur.until > got.until ? {...got, until: cur.until} : got;
  if (dir) {
    const file = path.join(dir, GITLAB_LIMIT_FILE);
    try { fs.writeFileSync(file + ".tmp", JSON.stringify({until: next.until, resource: next.resource, strikes: next.strikes, at: now, why: String(why).split("\n")[0].slice(0, 200)}) + "\n", {mode: 0o600}); fs.renameSync(file + ".tmp", file); } catch { /* the wait still holds for this pass */ }
  }
  return next;
}
