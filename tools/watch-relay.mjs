#!/usr/bin/env node
// tools/watch-relay.mjs: the relay usage watcher (bridge/watchers.mjs, id "relay"; to-do #485). One pass: today's
// request count of the phone relay (the count the board's usage bars show: Cloudflare's own when a read-only Analytics
// token is set up, bridge/cfusage.mjs, else the relay's), against the free plan's daily limit (100,000 requests, Workers
// and Durable Objects each; it resets at 00:00 UTC). At or past the threshold (default 80%, Settings > Watchers), one For
// You row; it ticks itself when the day resets (or the count is back under). Plain Node, no AI, no request of its own:
// the bridge hands it the count it already keeps.
//   node tools/watch-relay.mjs [--once]   (the bridge runs it; WATCHER_CONFIG {threshold}, RELAY_ON "1" | "0",
//                                          RELAY_USAGE the bridge's {today, limit, day, source, durableObjects?} or "")
// Exit 0 with one WATCHER-RESULT line (tools/watcher-pass.mjs).
import {watcherMain} from "./watcher-pass.mjs";

const n = x => Number(x).toLocaleString("en-US");

// {rows, note} from the bridge's count. now: the clock (the day is UTC, as the relay's).
export function relayPass({cfg, env}, now = Date.now()) {
  const threshold = cfg && Number.isFinite(+cfg.threshold) ? +cfg.threshold : 80;
  if (env.RELAY_ON !== "1") return {rows: [], note: "the phone relay is off on this bridge: nothing to watch"};
  let u = null; try { u = env.RELAY_USAGE ? JSON.parse(env.RELAY_USAGE) : null; } catch { u = null; }
  if (!u || !Number.isFinite(+u.today) || !Number.isFinite(+u.limit) || +u.limit <= 0) return {rows: [], note: "no count yet (the relay reads it every few minutes while a device is paired)"};
  const day = new Date(now).toISOString().slice(0, 10);
  if (u.day !== day) return {rows: [], note: "a new day (UTC): the count starts again"};
  const used = Math.max(+u.today, Number.isFinite(+u.durableObjects) ? +u.durableObjects : 0), limit = +u.limit;
  const pct = used / limit * 100, shown = Math.round(pct);
  const what = Number.isFinite(+u.durableObjects) && +u.durableObjects > +u.today ? "Durable Object requests" : "requests";
  const note = `${shown}% of today's free ${what} (${n(used)} of ${n(limit)}, ${u.source === "cloudflare" ? "Cloudflare's count" : "the relay's own count"})`;
  if (pct < threshold) return {rows: [], note};
  const reset = new Date(Date.parse(day + "T00:00:00Z") + 24 * 3600e3);
  const detail = [
    `The phone relay has used ${shown}% of today's free ${what}: ${n(used)} of ${n(limit)} (${u.source === "cloudflare" ? "Cloudflare's own count for the account" : "the relay's count of this bridge's topics; Cloudflare's number for the account can be higher"}).`,
    `Past the limit Cloudflare refuses requests until the day resets at 00:00 UTC (${reset.toLocaleString("en-GB", {hour: "2-digit", minute: "2-digit", weekday: "short"})} here): the app's board and approvals on paired devices stop working until then.`,
    "",
    "Steps:",
    "1. Nothing, if the day is nearly over; or close the app's board on devices you are not using (it polls).",
    "2. To raise the limit, move the relay's Cloudflare account to a paid plan.",
    `This row ticks itself when the day resets or the count is back under ${threshold}%.`,
  ].join("\n");
  return {rows: [{key: "relay", title: `Relay usage at ${shown}% of today's free limit`, detail}], note};
}

watcherMain(import.meta, "relay", ctx => relayPass(ctx));
