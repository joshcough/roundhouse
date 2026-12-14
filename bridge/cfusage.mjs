// bridge/cfusage.mjs: Cloudflare's own count of today's requests (to-do #359), for the relay usage bars on the board.
// The relay counts what reaches its topics (relay/src/core.mjs createUsage), but Cloudflare's free plan limit is for the
// whole account: every Worker request (a 404, the home page, other Workers) and, separately, every Durable Object
// request. Only Cloudflare's GraphQL Analytics API has that number, so with a read-only token the bridge asks it.
//
// Optional. <state>/cloudflare-analytics.json {"accountId": "...", "token": "..."} (a file only you can read: mode 600),
// or the launch agent's BRIDGE_CF_ACCOUNT_ID and BRIDGE_CF_ANALYTICS_TOKEN. The token needs one permission:
// Account > Account Analytics > Read. Read each time, so adding the file needs no restart. Without it, the board shows
// the relay's own count. The token is sent only to api.cloudflare.com and never shown or logged.
import fs from "node:fs";
import {FREE_DAILY, usageLevel} from "./phonerelay.mjs";

export const CF_FILE = "cloudflare-analytics.json";
export const CF_GRAPHQL = "https://api.cloudflare.com/client/v4/graphql";

// {accountId, token}, null (not set up), or {error} (set up wrongly: the board says why, in his words).
export function cfCredentials(file, env = process.env) {
  let st = null;
  try { st = fs.lstatSync(file); } catch { /* none */ }
  let j = null;
  if (st) {
    if (!st.isFile()) return {error: file + " is not a plain file"};
    if ((st.mode & 0o077) !== 0) return {error: file + " can be read by others: chmod 600 it"};
    try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { return {error: file + " is not JSON"}; }
  } else if (env.BRIDGE_CF_ACCOUNT_ID || env.BRIDGE_CF_ANALYTICS_TOKEN) j = {accountId: env.BRIDGE_CF_ACCOUNT_ID, token: env.BRIDGE_CF_ANALYTICS_TOKEN};
  else return null;
  const accountId = String(j && j.accountId || "").trim(), token = String(j && j.token || "").trim();
  if (!/^[0-9a-f]{32}$/.test(accountId)) return {error: "the Cloudflare account id is not 32 hex characters"};
  if (!/^[A-Za-z0-9_-]{20,200}$/.test(token)) return {error: "the Cloudflare token does not look like one"};
  return {accountId, token};
}

const WORKERS_Q = `query ($a: String!, $s: Time!, $e: Time!) { viewer { accounts(filter: {accountTag: $a}) {
  workersInvocationsAdaptive(limit: 10000, filter: {datetime_geq: $s, datetime_leq: $e}) { sum { requests } } } } }`;
const DO_Q = `query ($a: String!, $d: Date!) { viewer { accounts(filter: {accountTag: $a}) {
  durableObjectsInvocationsAdaptiveGroups(limit: 10000, filter: {date_geq: $d, date_leq: $d}) { sum { requests } } } } }`;

// The sum of `requests` over one dataset's rows, or {error}.
export function cfSum(json, dataset) {
  if (!json || typeof json !== "object") return {error: "not JSON"};
  if (Array.isArray(json.errors) && json.errors.length) return {error: String(json.errors[0] && json.errors[0].message || "error").slice(0, 160)};
  const acct = json.data && json.data.viewer && Array.isArray(json.data.viewer.accounts) ? json.data.viewer.accounts[0] : null;
  if (!acct || !Array.isArray(acct[dataset])) return {error: "no such account (check the account id)"};
  let n = 0;
  for (const row of acct[dataset]) { const r = row && row.sum && row.sum.requests; if (Number.isFinite(r)) n += r; }
  return {n};
}

// Today's (UTC) count: {today, limit, pct, level, day, source: "cloudflare", durableObjects?} or {error}.
// today: the account's Worker requests (what the dashboard calls Worker invocations); durableObjects: the account's
// Durable Object requests (a limit of its own, also 100,000 a day). level: the higher of the two.
export async function cfUsage({accountId, token}, {fetchImpl = globalThis.fetch, now = () => Date.now(), limit = FREE_DAILY, timeoutMs = 15000} = {}) {
  const t = new Date(now()), day = t.toISOString().slice(0, 10);
  const ask = async (query, variables) => {
    let r;
    try {
      r = await fetchImpl(CF_GRAPHQL, {method: "POST", headers: {authorization: "Bearer " + token, "content-type": "application/json"},
        body: JSON.stringify({query, variables}), signal: AbortSignal.timeout(timeoutMs)});
    } catch (err) { return {error: "cannot reach Cloudflare (" + String(err && err.message || err).slice(0, 80) + ")"}; }
    if (r.status === 401 || r.status === 403) return {error: "Cloudflare refused the token (" + r.status + "): it needs Account Analytics: Read"};
    const j = await r.json().catch(() => null);
    if (!r.ok && !(j && j.errors)) return {error: "Cloudflare answered " + r.status};
    return j;
  };
  const w = await ask(WORKERS_Q, {a: accountId, s: day + "T00:00:00Z", e: t.toISOString().slice(0, 19) + "Z"});
  if (w && w.error && !w.data) return {error: w.error};
  const ws = cfSum(w, "workersInvocationsAdaptive");
  if (ws.error) return {error: "Cloudflare: " + ws.error};
  const d = await ask(DO_Q, {a: accountId, d: day});
  const ds = d && !(d.error && !d.data) ? cfSum(d, "durableObjectsInvocationsAdaptiveGroups") : {error: "unread"};
  const durableObjects = ds.error ? null : ds.n;
  const raw = Math.max(ws.n, durableObjects || 0) / limit * 100;
  return {today: ws.n, limit, pct: Math.round(ws.n / limit * 1000) / 10, level: usageLevel(raw), day, source: "cloudflare", ...(durableObjects != null ? {durableObjects} : {})};
}
