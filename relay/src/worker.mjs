// relay/src/worker.mjs: the Roundhouse relay on Cloudflare Workers (docs/phone-approvals.md, "Your own relay").
// The Worker checks the address (relay/src/core.mjs route) and hands each topic to its own Durable Object, so one topic's
// messages are kept in one place and handled one request at a time. Nothing here can read a message: they are sealed
// end to end by the bridge and the phone.
import {route, createTopic, createUsage, ndjson, utcDay, KEEP_MS, MAX_SOCKETS} from "./core.mjs";

// CORS (to-do #351): a browser board talks to the relay too. Everything here is sealed end to end and no request carries
// a credential, so any page may read what it could read anyway: "*", never with credentials.
export const CORS = Object.freeze({"access-control-allow-origin": "*", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, firebase", "access-control-max-age": "600"});
const headers = type => ({"content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff", ...CORS});
const answer = (status, body, type = "application/json") => new Response(typeof body === "string" ? body : JSON.stringify(body), {status, headers: headers(type)});

// The body as text, or null past max bytes (read no further than that, with or without a Content-Length).
export async function cappedText(request, max) {
  if (+(request.headers.get("content-length") || 0) > max) return null;
  if (!request.body) return "";
  const reader = request.body.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    n += value.length;
    if (n > max) { reader.cancel().catch(() => {}); return null; }
    parts.push(value);
  }
  const all = new Uint8Array(n);
  let at = 0; for (const p of parts) { all.set(p, at); at += p.length; }
  return new TextDecoder().decode(all);
}

// The runtime's WebSocket pieces, in one place so the tests (node has no WebSocketPair) can stand in for them.
export const rt = {
  pair: () => { const p = new WebSocketPair(); return Object.values(p); },
  upgraded: client => new Response(null, {status: 101, webSocket: client}),
};

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, {status: 204, headers: CORS}); // a browser's preflight: the Worker answers it, no topic woken
    const url = new URL(request.url), r = route(request.method, url.pathname, url.searchParams);
    if (r.error) return answer(r.error[0], {error: r.error[1]});
    if (r.kind === "home") return answer(200, "Roundhouse relay: it stores and forwards sealed messages, and reads none.\n", "text/plain; charset=utf-8");
    if (r.kind === "ws" && (request.headers.get("upgrade") || "").toLowerCase() !== "websocket") return answer(426, {error: "this address is a WebSocket"});
    return env.TOPICS.get(env.TOPICS.idFromName(r.topic)).fetch(request);
  },
};

// One topic. Storage: the Durable Object's own (SQLite-backed on the free plan). An alarm clears a topic nobody used for
// KEEP_MS (today's usage count stays). Every request, alarm and incoming WebSocket message is counted and the count
// written at once (core.mjs createUsage). Listeners hold a hibernatable WebSocket (state.acceptWebSocket): while nothing
// is posted the object sleeps and the open sockets cost nothing; a post wakes it, and it sends the message to each
// (outgoing WebSocket messages are free). "ping" is answered "pong" by Cloudflare itself, without waking the object.
export class Topic {
  constructor(state) {
    this.state = state;
    this.topic = null;
    this.usage = createUsage({load: () => state.storage.get("usage"), save: v => state.storage.put("usage", v)});
    try { state.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong")); } catch { /* an older runtime, or tests */ }
  }
  open(name) {
    if (!this.topic) this.topic = createTopic(name, {load: () => this.state.storage.get("msgs"), save: list => this.state.storage.put("msgs", list)});
    return this.topic;
  }
  // The clearing alarm, moved to KEEP_MS from now only when it is due within half of that: each setAlarm is a row written
  // (Cloudflare's free plan: 100,000 a day), so a busy topic writes it every few hours, not on every post.
  async keep() {
    const at = await this.state.storage.getAlarm();
    if (!at || at < Date.now() + KEEP_MS / 2) await this.state.storage.setAlarm(Date.now() + KEEP_MS);
  }
  async fetch(request) {
    const url = new URL(request.url), r = route(request.method, url.pathname, url.searchParams);
    await this.usage.add("http");
    if (r.error) return answer(r.error[0], {error: r.error[1]});
    const topic = this.open(r.topic);
    if (r.kind === "usage") return answer(200, await this.usage.read());
    if (r.kind === "ws") {
      const old = this.state.getWebSockets();
      for (const ws of old.slice(0, Math.max(0, old.length - MAX_SOCKETS + 1))) { try { ws.close(1013, "too many listeners"); } catch { /* gone */ } }
      const [client, server] = rt.pair();
      this.state.acceptWebSocket(server);
      for (const m of await topic.poll(r.since)) server.send(JSON.stringify(m));
      await this.keep();
      return rt.upgraded(client);
    }
    if (r.kind === "post") {
      const text = await cappedText(request, 4096);
      if (text == null) return answer(413, {error: "a message is at most 4096 bytes"});
      const res = await topic.post(text);
      if (res.status === 200) {
        const line = JSON.stringify(res.json);
        for (const ws of this.state.getWebSockets()) { try { ws.send(line); } catch { /* closing */ } }
        await this.keep();
      }
      return answer(res.status, res.json);
    }
    return answer(200, ndjson(await topic.poll(r.since)), "application/x-ndjson");
  }
  // A listener sends nothing but "ping" (answered by the auto-response); anything else is counted and ignored.
  async webSocketMessage() { await this.usage.add("ws"); }
  async webSocketClose(ws, code) { try { ws.close(code === 1005 || code === 1006 ? 1000 : code); } catch { /* closed */ } }
  async alarm() {
    await this.usage.add("alarms");
    const live = this.state.getWebSockets ? this.state.getWebSockets().length : 0;
    if (live || (this.topic && !(await this.topic.expired()))) return void (await this.state.storage.setAlarm(Date.now() + KEEP_MS));
    const u = await this.usage.read();
    await this.state.storage.deleteAll();
    if (u.day === utcDay(Date.now())) await this.state.storage.put("usage", {day: u.day, http: u.http, ws: u.ws, alarms: u.alarms});
    this.topic = null;
    this.usage = createUsage({load: () => this.state.storage.get("usage"), save: v => this.state.storage.put("usage", v)});
  }
}
