// bridge/localrelay.mjs: the bridge's own tiny relay, for a browser board paired by direct address (to-do #351,
// docs/phone-approvals.md "A browser board"). The same small part of ntfy's API as relay/src/core.mjs (whose topic
// logic it reuses, in memory), served by the bridge at /relay/:
//   POST /relay/<topic>                          text body (at most 4096 bytes)
//   GET  /relay/<topic>/json?poll=1&since=X      NDJSON of the kept messages after X
//        ...&wait=N                              held open up to N s (at most 25) while there is nothing new
// It is not an open door: it takes only the topics `allowed(topic)` names (the pairing opened on this Mac's keyed board,
// and the channel topics of browsers paired through it); every other topic is 404. What crosses is sealed and signed
// end to end exactly as through the relay, so like the relay it trusts no caller: CORS is `*` with no credentials.
// The bridge itself reads and writes its side in process (client()), so it never makes a request to itself.
import {createTopic, ndjson, TOPIC_RE, MAX_MESSAGE} from "../relay/src/core.mjs";

export const LOCAL_PREFIX = "/relay";
export const WAIT_MAX_S = 25, WAITERS_MAX = 4, TOPICS_MAX = 40;
export const CORS = Object.freeze({"access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type", "access-control-max-age": "600"});
const HEADERS = {"cache-control": "no-store", "x-content-type-options": "nosniff", ...CORS};

// allowed(topic): may this topic be used now. now: the clock (tests).
export function createLocalRelay({allowed = () => false, now = () => Date.now()} = {}) {
  const topics = new Map(); // name -> {t, waiters: Set<fn>, subs: Set<fn>}
  const open = name => {
    let x = topics.get(name);
    if (!x) {
      if (topics.size >= TOPICS_MAX) sweep();
      if (topics.size >= TOPICS_MAX) return null;
      let msgs = [];
      x = {t: createTopic(name, {load: async () => msgs, save: async l => { msgs = l; }}, {now}), waiters: new Set(), subs: new Set()};
      topics.set(name, x);
    }
    return x;
  };
  // topics no longer allowed go, with their messages
  function sweep() { for (const [name, x] of topics) if (!allowed(name)) { for (const w of x.waiters) w(); topics.delete(name); } }
  async function post(name, text) {
    if (!TOPIC_RE.test(name) || !allowed(name)) return {status: 404, json: {error: "no such topic"}};
    const x = open(name);
    if (!x) return {status: 503, json: {error: "too many topics"}};
    const r = await x.t.post(text);
    if (r.status === 200) {
      const m = {id: r.json.id, message: r.json.message};
      for (const w of [...x.waiters]) w();
      for (const s of [...x.subs]) { try { s(m); } catch { /* the subscriber's own trouble */ } }
    }
    return r;
  }
  async function poll(name, since) {
    if (!TOPIC_RE.test(name) || !allowed(name)) return null;
    const x = open(name);
    return x ? x.t.poll(since) : null;
  }
  return {
    post, poll, sweep,
    topics: () => [...topics.keys()],
    // The bridge's own side, in the shape of phonerelay.mjs relayClient: post, poll, and a "socket" that is an in-process
    // subscription (the kept messages after `since`, then each new one).
    client() {
      return {
        async post(topic, body) { const r = await post(topic, body); if (r.status !== 200) throw new Error("relay answered " + r.status); return true; },
        async poll(topic, since) { return ((await poll(topic, String(since))) || []).map(m => ({id: m.id, message: m.message})); },
        socket(topic, since, {onMessage, onOpen = () => {}, onClose = () => {}, onPong = () => {}}) {
          if (!allowed(topic)) { queueMicrotask(() => onClose(1008)); return {send() {}, close() {}}; }
          const x = open(topic);
          if (!x) { queueMicrotask(() => onClose(1013)); return {send() {}, close() {}}; }
          let done = false;
          const sub = m => { if (!done) onMessage(m); };
          x.subs.add(sub);
          queueMicrotask(async () => { if (done) return; onOpen(); for (const m of await x.t.poll(String(since))) sub({id: m.id, message: m.message}); });
          // in-process, it never dies without a word: a "ping" is answered at once (phonerelay.mjs's heartbeat)
          return {send(t) { if (!done && t === "ping") queueMicrotask(() => { if (!done) onPong(); }); }, close() { if (!done) { done = true; x.subs.delete(sub); } }};
        },
        async usage() { return null; },
      };
    },
    // The HTTP side. Answers true when it answered (every /relay request is answered here).
    async handle(req, res, url) {
      const send = (status, body, type = "application/json") => { res.writeHead(status, {"content-type": type, ...HEADERS}); res.end(typeof body === "string" ? body : JSON.stringify(body)); return true; };
      if (req.method === "OPTIONS") { res.writeHead(204, HEADERS); res.end(); return true; }
      const parts = url.pathname.slice(LOCAL_PREFIX.length).split("/").slice(1);
      const name = parts[0] || "";
      if (!TOPIC_RE.test(name) || !allowed(name)) { req.resume(); return send(404, {error: "no such topic"}); }
      if (parts.length === 1 && req.method === "POST") {
        if (+(req.headers["content-length"] || 0) > MAX_MESSAGE) { req.resume(); return send(413, {error: "a message is at most 4096 bytes"}); }
        const bufs = []; let n = 0, over = false;
        for await (const d of req) { n += d.length; if (n > MAX_MESSAGE) { over = true; break; } bufs.push(d); }
        if (over) return send(413, {error: "a message is at most 4096 bytes"});
        const r = await post(name, Buffer.concat(bufs).toString("utf8"));
        return send(r.status, r.json);
      }
      if (parts.length === 2 && parts[1] === "json" && req.method === "GET") {
        if (url.searchParams.get("poll") !== "1") return send(400, {error: "this relay answers polls (poll=1)"});
        const since = url.searchParams.get("since") || "all";
        if (!/^(all|\d{1,12}|[A-Za-z0-9]{1,32})$/.test(since)) return send(400, {error: "bad since"});
        const wait = Math.max(0, Math.min(WAIT_MAX_S, Math.floor(+url.searchParams.get("wait") || 0)));
        let list = await poll(name, since);
        if (list == null) return send(404, {error: "no such topic"});
        const x = topics.get(name);
        if (!list.length && wait && x && x.waiters.size < WAITERS_MAX) {
          await new Promise(resolve => {
            const done = () => { clearTimeout(timer); x.waiters.delete(done); resolve(); };
            const timer = setTimeout(done, wait * 1000);
            x.waiters.add(done);
            res.on("close", done);
          });
          if (res.destroyed || res.writableEnded) return true;
          list = (await poll(name, since)) || [];
        }
        return send(200, ndjson(list), "application/x-ndjson");
      }
      req.resume();
      return send(405, {error: "POST /relay/<topic> or GET /relay/<topic>/json?poll=1"});
    },
  };
}
