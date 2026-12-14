// tests/relay-meter.test.mjs — the relay meter's count (to-do #359): Cloudflare's own number from its GraphQL Analytics
// API (bridge/cfusage.mjs) when a read-only token is set up, else the relay's own; and the bridge's choice between them
// (bridge/phonerelay.mjs readUsage). Cloudflare is played by a fake fetch: nothing here leaves the machine.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {tmpdir} from "node:os";
import {cfCredentials, cfUsage, cfSum, CF_GRAPHQL} from "../bridge/cfusage.mjs";
import {createPhoneRelay, usageSummary, usageLevel} from "../bridge/phonerelay.mjs";

const ACCT = "0123456789abcdef0123456789abcdef", TOKEN = "AbCdEf0123456789_-AbCdEf0123456789xyzXYZ";
const tmp = t => { const d = fs.mkdtempSync(path.join(tmpdir(), "rh-meter-")); t.after(() => fs.rmSync(d, {recursive: true, force: true})); return d; };
const rows = (dataset, ...ns) => ({data: {viewer: {accounts: [{[dataset]: ns.map(n => ({sum: {requests: n}}))}]}}});

// A fake api.cloudflare.com: answers each query by its dataset; records what was asked.
function fakeCf({workers = [24000, 680], dos = [3100], status = 200, doErrors = false} = {}) {
  const calls = [];
  const fetchImpl = async (url, o) => {
    const body = JSON.parse(o.body);
    calls.push({url, auth: o.headers.authorization, query: body.query, variables: body.variables});
    if (status !== 200) return new Response("{}", {status});
    if (body.query.includes("workersInvocationsAdaptive")) return Response.json(rows("workersInvocationsAdaptive", ...workers));
    if (doErrors) return Response.json({data: null, errors: [{message: "unknown field"}]});
    return Response.json(rows("durableObjectsInvocationsAdaptiveGroups", ...dos));
  };
  return {calls, fetchImpl};
}

test("credentials: the file (mode 600) or the launch agent's env; a file others can read, or a bad id or token, says why", t => {
  const d = tmp(t), f = path.join(d, "cloudflare-analytics.json");
  assert.equal(cfCredentials(f, {}), null, "not set up: nothing");
  assert.deepEqual(cfCredentials(f, {BRIDGE_CF_ACCOUNT_ID: ACCT, BRIDGE_CF_ANALYTICS_TOKEN: TOKEN}), {accountId: ACCT, token: TOKEN});
  fs.writeFileSync(f, JSON.stringify({accountId: ACCT, token: TOKEN}), {mode: 0o644});
  fs.chmodSync(f, 0o644);
  assert.match(cfCredentials(f, {}).error, /can be read by others: chmod 600/);
  fs.chmodSync(f, 0o600);
  assert.deepEqual(cfCredentials(f, {}), {accountId: ACCT, token: TOKEN}, "the file wins over the env");
  fs.writeFileSync(f, JSON.stringify({accountId: "nope", token: TOKEN}));
  assert.match(cfCredentials(f, {}).error, /32 hex/);
  fs.writeFileSync(f, JSON.stringify({accountId: ACCT, token: "x y"}));
  assert.match(cfCredentials(f, {}).error, /does not look like one/);
  fs.writeFileSync(f, "{");
  assert.match(cfCredentials(f, {}).error, /not JSON/);
});

test("cfUsage: today's UTC day of the account's Worker requests (all its Workers) and Durable Object requests, with the bearer token", async () => {
  const cf = fakeCf(), now = () => Date.parse("2026-12-14T03:20:11Z");
  const u = await cfUsage({accountId: ACCT, token: TOKEN}, {fetchImpl: cf.fetchImpl, now});
  assert.deepEqual(u, {today: 24680, limit: 100000, pct: 24.7, level: "ok", day: "2026-12-14", source: "cloudflare", durableObjects: 3100});
  assert.equal(cf.calls.length, 2);
  for (const c of cf.calls) { assert.equal(c.url, CF_GRAPHQL); assert.equal(c.auth, "Bearer " + TOKEN); assert.equal(c.variables.a, ACCT); }
  assert.deepEqual([cf.calls[0].variables.s, cf.calls[0].variables.e], ["2026-12-14T00:00:00Z", "2026-12-14T03:20:11Z"], "from 00:00 UTC, when the free plan resets, to now");
  assert.equal(cf.calls[1].variables.d, "2026-12-14");
});

test("cfUsage: the level is the higher of the two limits; Durable Objects unreadable still gives the Worker count; a refused token says which permission", async () => {
  const now = () => Date.parse("2026-12-14T20:00:00Z"), c = {accountId: ACCT, token: TOKEN};
  assert.equal((await cfUsage(c, {fetchImpl: fakeCf({workers: [40000], dos: [96000]}).fetchImpl, now})).level, "error", "the Durable Objects' limit runs out first");
  assert.equal((await cfUsage(c, {fetchImpl: fakeCf({workers: [80000], dos: [10]}).fetchImpl, now})).level, "warn");
  const noDo = await cfUsage(c, {fetchImpl: fakeCf({workers: [500], doErrors: true}).fetchImpl, now});
  assert.equal(noDo.today, 500);
  assert.equal("durableObjects" in noDo, false);
  assert.match((await cfUsage(c, {fetchImpl: fakeCf({status: 403}).fetchImpl, now})).error, /Account Analytics: Read/);
  assert.match((await cfUsage(c, {fetchImpl: async () => { throw new Error("offline"); }, now})).error, /cannot reach Cloudflare/);
  assert.deepEqual(cfSum({data: {viewer: {accounts: []}}}, "workersInvocationsAdaptive"), {error: "no such account (check the account id)"});
});

test("the meter's math: 80% warns, 95% alarms, the relay's own count says it is the relay's", () => {
  assert.equal(usageLevel(49.9), "ok"); assert.equal(usageLevel(80), "warn"); assert.equal(usageLevel(95), "error");
  assert.deepEqual(usageSummary([{day: "2026-12-14", requests: 504}]), {today: 504, limit: 100000, pct: 0.5, level: "ok", day: "2026-12-14", source: "relay"});
});

test("readUsage: Cloudflare's number when the token works (even before a device is paired); none set up or no devices: nothing", async t => {
  const make = cfUsage => createPhoneRelay({url: "https://relay.example", dir: tmp(t), live: true, WebSocketImpl: function () {}, cfUsage, usageEveryMs: 1e9});
  const ok = make(async () => ({today: 24680, limit: 100000, pct: 24.7, level: "ok", day: "2026-12-14", source: "cloudflare"}));
  t.after(() => ok.stop());
  assert.equal((await ok.readUsage()).source, "cloudflare");
  assert.equal(ok.status().usage.today, 24680);
  const none = make(async () => null);
  t.after(() => none.stop());
  assert.equal(await none.readUsage(), null, "no token and no paired device: no meter");
});
