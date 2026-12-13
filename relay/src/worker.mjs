// relay/src/worker.mjs: the Roundhouse relay on Cloudflare Workers (docs/phone-approvals.md, "Your own relay").
// The Worker checks the address (relay/src/core.mjs route) and hands each topic to its own Durable Object, so one topic's
// messages are kept in one place and handled one request at a time. Nothing here can read a message: they are sealed
// end to end by the bridge and the phone.
import {route, createTopic, ndjson, KEEP_MS} from "./core.mjs";

const headers = type => ({"content-type": type, "cache-control": "no-store", "x-content-type-options": "nosniff"});
const answer = (status, body, type = "application/json") => new Response(typeof body === "string" ? body : JSON.stringify(body), {status, headers: headers(type)});

export default {
  async fetch(request, env) {
    const url = new URL(request.url), r = route(request.method, url.pathname, url.searchParams);
    if (r.error) return answer(r.error[0], {error: r.error[1]});
    if (r.kind === "home") return answer(200, "Roundhouse relay: it stores and forwards sealed messages, and reads none.\n", "text/plain; charset=utf-8");
    return env.TOPICS.get(env.TOPICS.idFromName(r.topic)).fetch(request);
  },
};

// One topic. Storage: the Durable Object's own (SQLite-backed on the free plan). An alarm clears a topic nobody used for
// KEEP_MS.
export class Topic {
  constructor(state) {
    this.state = state;
    this.topic = null;
  }
  async fetch(request) {
    const url = new URL(request.url), r = route(request.method, url.pathname, url.searchParams);
    if (r.error) return answer(r.error[0], {error: r.error[1]});
    if (!this.topic) this.topic = createTopic(r.topic, {load: () => this.state.storage.get("msgs"), save: list => this.state.storage.put("msgs", list)});
    if (r.kind === "post") {
      const len = +(request.headers.get("content-length") || 0);
      if (len > 4096) return answer(413, {error: "a message is at most 4096 bytes"});
      const res = await this.topic.post(await request.text());
      if (res.status === 200) await this.state.storage.setAlarm(Date.now() + KEEP_MS);
      return answer(res.status, res.json);
    }
    return answer(200, ndjson(await this.topic.poll(r.since)), "application/x-ndjson");
  }
  async alarm() {
    if (this.topic && !(await this.topic.expired())) return void (await this.state.storage.setAlarm(Date.now() + KEEP_MS));
    await this.state.storage.deleteAll();
    this.topic = null;
  }
}
