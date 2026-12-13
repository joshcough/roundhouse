// relay/src/core.mjs: the Roundhouse relay's logic, with no Cloudflare in it (tests run it in node).
// It speaks the small part of ntfy's API that bridge/phonerelay.mjs and the app's PhoneRelayClient use, so either side
// works against ntfy.sh or this relay with no code change:
//   POST /<topic>                       text body (at most 4096 bytes) → {id, time, event: "message", topic, message}
//   GET  /<topic>/json?poll=1&since=X   NDJSON, oldest first, of the kept messages after X: a message id, a unix time in
//                                       seconds (messages at or after it), or "all"
//   GET  /<topic>/ws?since=X            a WebSocket (Upgrade: websocket): first the kept messages after X, then every new
//                                       one as it is posted, one JSON message each (ntfy's /ws shape). The client sends
//                                       nothing but "ping" (answered "pong" without waking the topic). Held open, it
//                                       replaces polling: an idle listener costs no requests.
//   GET  /<topic>/usage                 {day, requests, http, ws, alarms}: what this topic cost today (UTC), in
//                                       Cloudflare's units (each HTTP request and alarm 1, each incoming WebSocket
//                                       message 1/20). The bridge adds its two topics up for the board.
// The relay is untrusted by design (docs/phone-approvals.md): every message is end-to-end encrypted and signed, so it
// only stores and forwards. Topics are the channel's own names (rh- + 22 base64url characters), anything else is 404.
// A topic keeps its last KEEP_COUNT messages for at most KEEP_MS, and takes at most POSTS_PER_MIN messages a minute.

export const TOPIC_RE = /^rh-[A-Za-z0-9_-]{22}$/;
export const MAX_MESSAGE = 4096, KEEP_MS = 12 * 3600e3, KEEP_COUNT = 300, POSTS_PER_MIN = 600, POLL_MAX = 200;
export const MAX_SOCKETS = 4;          // listeners per topic (the bridge or the phone, plus a reconnect or two)
export const USAGE_FLUSH_MS = 60000;   // the day's count is written to storage at most once a minute (storage writes are metered too)

// What a request asks for: {kind: "post"|"poll"|"ws"|"usage"|"home", topic, since} or {error: [status, message]}.
export function route(method, pathname, searchParams) {
  if (method === "GET" && (pathname === "/" || pathname === "")) return {kind: "home"};
  const parts = pathname.split("/").slice(1);
  if (!TOPIC_RE.test(parts[0] || "")) return {error: [404, "no such topic"]};
  if (parts.length === 1 && method === "POST") return {kind: "post", topic: parts[0]};
  const sinceOf = () => searchParams.get("since") || "all";
  const sinceOk = since => /^(all|\d{1,12}|[A-Za-z0-9]{1,32})$/.test(since);
  if (parts.length === 2 && parts[1] === "json" && method === "GET") {
    if (searchParams.get("poll") !== "1") return {error: [400, "this relay answers polls (poll=1) or a WebSocket (/ws)"]};
    const since = sinceOf();
    if (!sinceOk(since)) return {error: [400, "bad since"]};
    return {kind: "poll", topic: parts[0], since};
  }
  if (parts.length === 2 && parts[1] === "ws" && method === "GET") {
    const since = sinceOf();
    if (!sinceOk(since)) return {error: [400, "bad since"]};
    return {kind: "ws", topic: parts[0], since};
  }
  if (parts.length === 2 && parts[1] === "usage" && method === "GET") return {kind: "usage", topic: parts[0]};
  return {error: [405, "POST /<topic>, GET /<topic>/json?poll=1, /<topic>/ws or /<topic>/usage"]};
}

const ALNUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
// A message id: 12 characters, letters and digits (ntfy's shape), random.
export function newId(rand = n => crypto.getRandomValues(new Uint8Array(n))) {
  return Array.from(rand(12), b => ALNUM[b % 62]).join("");
}

// One topic's messages. store: {load(): Promise<array|undefined>, save(array): Promise} (a Durable Object's storage in
// the Worker, a variable in tests). Everything for one topic runs in one place, one request at a time.
export function createTopic(topic, store, {now = () => Date.now(), id = newId} = {}) {
  let msgs = null;
  const posts = [];
  const live = async () => {
    if (!msgs) msgs = (await store.load()) || [];
    const cut = now() / 1000 - KEEP_MS / 1000;
    if (msgs.length && msgs[0].time < cut) msgs = msgs.filter(m => m.time >= cut);
    return msgs;
  };
  return {
    // A message: {status, json} with the stored message, or an error status.
    async post(text) {
      if (typeof text !== "string" || new TextEncoder().encode(text).length > MAX_MESSAGE) return {status: 413, json: {error: "a message is at most 4096 bytes"}};
      const t = now();
      while (posts.length && t - posts[0] >= 60000) posts.shift();
      if (posts.length >= POSTS_PER_MIN) return {status: 429, json: {error: "too many messages on this topic: slow down"}};
      posts.push(t);
      const list = await live();
      const m = {id: id(), time: Math.floor(t / 1000), event: "message", topic, message: text};
      list.push(m);
      if (list.length > KEEP_COUNT) list.splice(0, list.length - KEEP_COUNT);
      await store.save(list);
      return {status: 200, json: m};
    },
    // The kept messages after `since`: an id (an id no longer kept: all of them, as ntfy does), unix seconds, or "all".
    async poll(since) {
      const list = await live();
      let out;
      if (since === "all") out = list;
      else if (/^\d+$/.test(since)) out = list.filter(m => m.time >= +since);
      else { const i = list.findIndex(m => m.id === since); out = i < 0 ? list : list.slice(i + 1); }
      return out.slice(0, POLL_MAX);
    },
    expired: async () => (await live()).length === 0,
  };
}

export const ndjson = list => list.map(m => JSON.stringify(m)).join("\n") + (list.length ? "\n" : "");

// The UTC day of a time, as Cloudflare resets its free plan's daily limits (00:00 UTC).
export const utcDay = ms => new Date(ms).toISOString().slice(0, 10);
export const FREE_DAILY = 100000;
// One topic's usage today. store: {load(): Promise<{day, http, ws, alarms}|undefined>, save(v)}. Counts in memory and
// writes at most every USAGE_FLUSH_MS (and on read), so counting costs no storage write per request; a count not yet
// written when Cloudflare evicts the object is lost (a minute's worth at most).
export function createUsage(store, {now = () => Date.now()} = {}) {
  let u = null, savedAt = 0, dirty = false;
  const cur = async () => {
    if (!u) { u = (await store.load()) || null; savedAt = now(); }
    const day = utcDay(now());
    if (!u || u.day !== day) { u = {day, http: 0, ws: 0, alarms: 0}; dirty = true; }
    return u;
  };
  const flush = async (force) => { if (dirty && (force || now() - savedAt >= USAGE_FLUSH_MS)) { savedAt = now(); dirty = false; await store.save({...u}); } };
  const units = v => v.http + v.alarms + Math.ceil(v.ws / 20);
  return {
    async add(kind, n = 1) { const v = await cur(); v[kind] += n; dirty = true; await flush(false); },
    async read() { const v = await cur(); await flush(true); return {day: v.day, requests: units(v), http: v.http, ws: v.ws, alarms: v.alarms}; },
    flush: () => flush(true),
  };
}
