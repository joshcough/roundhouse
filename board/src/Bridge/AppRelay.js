// A web app's road to its bridge through the relay, and the choice between it and the address (createRoads, below):
// the JS twin of NativeRelay.swift and BridgeRoad.swift (and BridgeClient.relayStream), over a paired browser link
// (Link.js createLink). Not used by the board itself (the board's calls go through Link.js installShell); a web app
// that calls its bridge with fetch vendors Link.js and this file and hands its bridge calls to createRoads (or straight
// to relayFetch), so every call it makes takes the right road without changing the code that makes it.
//
// What may go is checked here (appRefusal) before anything is sent: the board's routes (Link.js routeOk) and the
// app's native ones (NATIVE_ROUTES, bridge/board.mjs APP_NATIVE_RELAY_ROUTES written out; tests/app-relay.test.mjs
// holds both to tests/fixtures/parity/app-native-routes.json), a chat job's Stop (DELETE /v1/jobs/<id>), a chat's
// usage line (GET /v1/sessions/<key>) and Write part (/v1/parts: start, read, cancel, kept) among them. A refused call is
// answered 403 here and sent nowhere.
// The bridge checks again (bridge/phonerelay.mjs rpcCheck, then its app-board gate).
//
// A chat turn (POST /v1/chat/completions) carries no stream through the relay: the bridge answers 202 {job} at once,
// and the job is read every jobPollMs until it ends. relayFetch replays those reads as the OpenAI SSE stream the
// direct road would have sent (text deltas, the newest note as a "using …" reasoning line, the pieces of a tool call still
// being written, tool calls, [DONE]), so a caller's streaming loop runs unchanged; with stream false it answers the finished completion as JSON.
import {routeOk, QUERY_RE, RPC_UPLOAD_MAX} from "./Link.js";

const enc = new TextEncoder(), dec = new TextDecoder();

// bridge/board.mjs APP_NATIVE_RELAY_ROUTES and APP_NATIVE_RELAY_ID_ROUTES, written out.
export const NATIVE_ROUTES = new Set(["GET /v1/jobs", "POST /v1/apns/register", "POST /v1/transcribe", "GET /v1/transcribe/words",
  "POST /v1/chat/completions", "GET /v1/models", "GET /v1/inbox", "GET /v1/desk", "GET /v1/parts", "POST /v1/app-key"]);
const PARTS_JOB_RE = /^\/v1\/parts\/[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/;
export const NATIVE_ID_ROUTES = [
  ["POST", /^\/v1\/transcribe\/[0-9]{8}-[0-9]{6}-[a-z0-9]{4}\/sent$/],
  ["GET", /^\/v1\/jobs\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/],
  ["DELETE", /^\/v1\/jobs\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/],
  ["GET", /^\/v1\/sessions\/(?!\.\.?$)[A-Za-z0-9._~%!$&'()*+,;=:@-]{1,480}$/],
  ["GET", PARTS_JOB_RE], ["POST", PARTS_JOB_RE], ["DELETE", PARTS_JOB_RE],
  ["POST", /^\/v1\/parts\/[0-9]{8}-[0-9]{6}-[a-z0-9]{4}\/kept$/],
];
export const nativeRouteOk = (method, pathname) => NATIVE_ROUTES.has(method + " " + pathname) || NATIVE_ID_ROUTES.some(([m, re]) => m === method && re.test(pathname));

export const CHAT_PATH = "/v1/chat/completions", CHAT_BODY_MAX = RPC_UPLOAD_MAX, JSON_BODY_MAX = 64 * 1024;
// A Write part start (POST /v1/parts/<id>): the other parts' notes and the bars as text, up to the parts route's own cap
// (bridge/phonerelay.mjs RPC_WRITE_PART_MAX).
export const PART_BODY_MAX = 256 * 1024;
export const DICTATION_TYPE = "application/x-nr-dictation";
const JOB_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;

// x-nr-song as the bridge keys a session (server.mjs sanitizeSongKey: any other character becomes "_", trimmed, at most
// 160), so a chat keeps its one session whichever road it takes; null when nothing is left.
export function songKey(raw) {
  const s = String(raw == null ? "" : raw).replace(/[^\w./:@ -]/g, "_").trim().slice(0, 160).trim();
  return s || null;
}

// Why this call may not go through the relay, or null. call: {method, path, body: Uint8Array|null, type, song, job}.
export function appRefusal({method, path, body = null, type = "application/json", song = null, job = null}) {
  if (method !== "GET" && method !== "POST" && method !== "DELETE") return "only reads (GET), sends (POST) and a job's Stop (DELETE) go through the relay";
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("#") || /[\n\r]/.test(path)) return "this call goes to another address, which the relay never reaches";
  const q = path.indexOf("?"), pathname = q < 0 ? path : path.slice(0, q);
  if (q >= 0 && !QUERY_RE.test(path.slice(q + 1))) return "the app may not do this through the relay";
  if (!routeOk(method, pathname) && !nativeRouteOk(method, pathname)) return "the app may not do this through the relay";
  if (method !== "POST") return body == null || !body.length ? null : method === "GET" ? "a read carries no body" : "a stop carries no body";
  const t = String(type || "").split(";")[0].trim().toLowerCase();
  if (pathname === "/v1/transcribe") return t === DICTATION_TYPE && body && body.length ? (body.length <= RPC_UPLOAD_MAX ? null : "too long to send through the relay") : "a dictation clip is " + DICTATION_TYPE;
  if (pathname === "/v1/shot") return (t === "image/png" || t === "image/jpeg") && body ? (body.length <= RPC_UPLOAD_MAX ? null : "that picture is too big to send through the relay (at most 1 MB)") : "a picture is a PNG or a JPEG";
  if (pathname === "/v1/file") return t === "application/octet-stream" && body && body.length ? (body.length <= RPC_UPLOAD_MAX ? null : "too big to send through the relay (at most 1 MB)") : "a file is application/octet-stream";
  if ((song != null || job != null) && pathname !== CHAT_PATH) return "only a chat turn names a song or a job";
  if (job != null && !JOB_RE.test(job)) return "bad job";
  if (body == null) return null;
  if (t !== "application/json") return "the app sends JSON through the relay";
  const part = PARTS_JOB_RE.test(pathname);
  if (body.length > (pathname === CHAT_PATH ? CHAT_BODY_MAX : part ? PART_BODY_MAX : JSON_BODY_MAX)) return pathname === CHAT_PATH ? "this conversation is too long to send through the relay: start a new chat" : part ? "this part's request is too long to send through the relay (at most 256 KB): pick fewer bars" : "a message is at most 64 KB";
  let o; try { o = JSON.parse(dec.decode(body)); } catch (_) { o = null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return "the app sends a JSON object";
  if (pathname.startsWith("/v1/asks/") && Object.prototype.hasOwnProperty.call(o, "decision")) return "Allow / Deny through the relay is Phone approvals' (Face ID)";
  return null;
}

const jsonResponse = (status, o) => new Response(JSON.stringify(o), {status, headers: {"content-type": "application/json"}});
export const refusedResponse = why => jsonResponse(403, {error: {message: why, code: "app-board"}});
const abortError = () => { try { return new DOMException("The operation was aborted.", "AbortError"); } catch (_) { const e = new Error("aborted"); e.name = "AbortError"; return e; } };
const sleepFor = (ms, signal) => new Promise((resolve, reject) => {
  if (signal && signal.aborted) return reject(abortError());
  const t = setTimeout(() => { if (signal) signal.removeEventListener("abort", on); resolve(); }, ms);
  const on = () => { clearTimeout(t); reject(abortError()); };
  if (signal) signal.addEventListener("abort", on, {once: true});
});

async function bodyBytes(b) {
  if (b == null) return null;
  if (typeof b === "string") return enc.encode(b);
  if (b instanceof Uint8Array) return b;
  if (b instanceof ArrayBuffer) return new Uint8Array(b);
  if (ArrayBuffer.isView(b)) return new Uint8Array(b.buffer, b.byteOffset, b.byteLength);
  if (typeof b.arrayBuffer === "function") return new Uint8Array(await b.arrayBuffer()); // a Blob
  return enc.encode(String(b));
}

// A job read (GET /v1/jobs/:id, server.mjs jobView) as {status, text, note, error, content, calls,
// growing}; null: not JSON. growing: the calls still being written, each {index, id, name, arguments: all so far} (an older
// bridge sends none).
export function jobRead(text) {
  let j; try { j = JSON.parse(text); } catch (_) { return null; }
  if (!j || typeof j !== "object") return null;
  const last = Array.isArray(j.notes) && j.notes.length ? j.notes[j.notes.length - 1] : null;
  const note = typeof last === "string" ? last : last && typeof last.text === "string" ? last.text : "";
  const r = j.result && typeof j.result === "object" ? j.result : {};
  const calls = (Array.isArray(r.tool_calls) ? r.tool_calls : []).map((c, i) => {
    const f = (c && c.function) || c || {};
    const args = typeof f.arguments === "string" ? f.arguments : f.arguments != null ? JSON.stringify(f.arguments) : "{}";
    return typeof f.name === "string" ? {id: (c && typeof c.id === "string" && c.id) || "call_" + i, name: f.name, arguments: args} : null;
  }).filter(Boolean);
  const growing = (j.status === "running" && Array.isArray(j.growing) ? j.growing : []).map((g, i) => g && typeof g.arguments === "string"
    ? {index: Number.isInteger(g.index) ? g.index : i, id: typeof g.id === "string" ? g.id : "", name: typeof g.name === "string" ? g.name : "", arguments: g.arguments} : null).filter(Boolean);
  const error = typeof j.error === "string" ? j.error : j.error && typeof j.error.message === "string" ? j.error.message : "error";
  return {status: String(j.status || ""), text: typeof j.text === "string" ? j.text : "", note, error, content: typeof r.content === "string" ? r.content : null, calls, growing};
}
const sse = o => "data: " + JSON.stringify(o) + "\n\n";
const delta = d => sse({choices: [{index: 0, delta: d}]});

// relayFetch(link, {base, app}): a fetch-shaped function for calls under `base` (the bridge's address as the app knows
// it). link: {rpc(method, path, app, body, fields), rpcBytes(method, path, app, bytes, type, fields)} (Link.js
// createLink). A relay that does not answer is a TypeError, as a fetch that cannot reach its server.
export function relayFetch(link, {base, app = "chat", jobPollMs = 1500, jobMisses = 2} = {}) {
  const root = String(base || "").replace(/\/+$/, "");
  async function call(method, path, appId, bytes, type, fields) {
    try {
      if (bytes == null) return await link.rpc(method, path, appId, null, fields);
      if (String(type).split(";")[0].trim().toLowerCase() === "application/json") return await link.rpc(method, path, appId, dec.decode(bytes), fields);
      return await link.rpcBytes(method, path, appId, bytes, String(type).split(";")[0].trim().toLowerCase(), fields);
    } catch (err) { throw new TypeError("the relay did not answer (" + String(err && err.message || err) + ")"); }
  }
  const asResponse = a => new Response(a.status === 204 || a.status === 304 ? null : a.body, {status: a.status, headers: a.type ? {"content-type": a.type} : {}});
  // the job's reads, until it ends: each read handed to onRead; answers the last one (done or error), or throws
  async function follow(job, appId, signal, onRead) {
    let misses = 0;
    for (;;) {
      if (signal && signal.aborted) throw abortError();
      let a;
      try { a = await call("GET", "/v1/jobs/" + encodeURIComponent(job), appId, null, "", {}); misses = 0; }
      catch (err) { if (++misses <= jobMisses) { await sleepFor(jobPollMs, signal); continue; } throw new TypeError("the relay stopped answering mid-reply"); }
      if (a.status === 404) throw new TypeError("the bridge no longer has this reply");
      if (a.status !== 200) throw new TypeError("the job read answered " + a.status);
      const r = jobRead(dec.decode(a.body));
      if (!r) throw new TypeError("a job read that is not JSON");
      onRead(r);
      if (r.status === "done" || r.status === "error") return r;
      await sleepFor(jobPollMs, signal);
    }
  }
  function chatStream(job, appId, signal) {
    let shown = "", note = "";
    const grown = new Map(); // a call still being written: its text already handed on, by index
    const out = (ctl, s) => ctl.enqueue(enc.encode(s));
    const stream = new ReadableStream({
      async start(ctl) {
        try {
          const last = await follow(job, appId, signal, r => {
            if (r.note && r.note !== note) { note = r.note; out(ctl, delta({reasoning_content: "using " + r.note + "…"})); }
            if (r.status === "running" && r.text.startsWith(shown) && r.text.length > shown.length) { out(ctl, delta({content: r.text.slice(shown.length)})); shown = r.text; }
            for (const g of r.growing) {
              const had = grown.get(g.index) || "";
              if (g.arguments.length <= had.length || !g.arguments.startsWith(had)) continue;
              grown.set(g.index, g.arguments);
              out(ctl, delta({tool_call_piece: {...g, arguments: g.arguments.slice(had.length)}}));
            }
          });
          if (last.status === "error") out(ctl, sse({error: {message: last.error}}));
          else {
            const text = last.content != null ? last.content : last.text;
            if (text.startsWith(shown) && text.length > shown.length) out(ctl, delta({content: text.slice(shown.length)}));
            else if (!text.startsWith(shown) && text) out(ctl, delta({content: text})); // the final text is not the running one's continuation: say it whole
            if (last.calls.length) out(ctl, delta({tool_calls: last.calls.map((c, index) => ({index, id: c.id, type: "function", function: {name: c.name, arguments: c.arguments}}))}));
            out(ctl, sse({choices: [{index: 0, delta: {}, finish_reason: last.calls.length ? "tool_calls" : "stop"}]}));
          }
          out(ctl, "data: [DONE]\n\n");
          ctl.close();
        } catch (err) { ctl.error(err); }
      },
    });
    return new Response(stream, {status: 200, headers: {"content-type": "text/event-stream", "x-nr-road": "relay"}});
  }
  return async function fetchViaRelay(input, init = {}) {
    const req = typeof Request === "function" && input instanceof Request ? input : null;
    const url = String(req ? req.url : input);
    if (!root || !(url === root || url.startsWith(root + "/") || url.startsWith(root + "?"))) throw new TypeError("not this bridge's address: " + url);
    const path = url.slice(root.length) || "/";
    const method = String(init.method || (req && req.method) || "GET").toUpperCase();
    const headers = new Headers(init.headers || (req ? req.headers : undefined));
    const signal = init.signal || (req ? req.signal : undefined);
    if (signal && signal.aborted) throw abortError();
    const bytes = await bodyBytes(init.body !== undefined ? init.body : req && method !== "GET" ? await req.arrayBuffer() : null);
    const type = headers.get("content-type") || "application/json";
    const pathname = path.split("?")[0], chat = method === "POST" && pathname === CHAT_PATH;
    const appId = headers.get("x-nr-app") || app;
    const song = chat ? songKey(headers.get("x-nr-song")) : null, job = chat ? headers.get("x-nr-job") : null;
    const why = appRefusal({method, path, body: bytes, type, song, job});
    if (why) return refusedResponse(why);
    const fields = {...(song ? {song} : {}), ...(job ? {job} : {})};
    const a = await call(method, path, appId, bytes, type, fields);
    if (signal && signal.aborted) throw abortError();
    if (!chat || (a.status !== 202 && a.status !== 200)) return asResponse(a);
    let started; try { started = JSON.parse(dec.decode(a.body)); } catch (_) { started = null; }
    const id = started && typeof started.job === "string" ? started.job : job;
    if (!id) return asResponse(a); // a bridge that answered the turn whole (no job): hand it on as it came
    let wantsStream = true;
    try { wantsStream = JSON.parse(dec.decode(bytes)).stream !== false; } catch (_) { /* checked as JSON above */ }
    if (wantsStream) return chatStream(id, appId, signal);
    const last = await follow(id, appId, signal, () => {});
    if (last.status === "error") return jsonResponse(500, {error: {message: last.error}});
    const message = {role: "assistant", content: last.content != null ? last.content : last.text, ...(last.calls.length ? {tool_calls: last.calls.map(c => ({id: c.id, type: "function", function: {name: c.name, arguments: c.arguments}}))} : {})};
    return jsonResponse(200, {id, object: "chat.completion", choices: [{index: 0, message, finish_reason: last.calls.length ? "tool_calls" : "stop"}]});
  };
}

// ---- the road: the bridge's address on this network, else the relay (the JS twin of BridgeChat's BridgeRoad.swift)
//
// A paired app holds two roads to one bridge: its address (a LAN or tailnet name, which answers only on some networks)
// and the relay. createRoads picks per call, so every web app gets the same choice the same way:
//   "direct": the address, always; "relay": the relay, always;
//   "auto": the address while it answers (its answer kept `ttlMs`), else the relay. An unknown or stale answer is found
//     out on the call itself (a GET, given up after `probeMs`) or by one status probe first (any other call, so a send
//     never waits on a dead address and is never sent twice). A GET, or a chat turn (the bridge keys it by its x-nr-job,
//     so a second send is the same turn), that fails on the network goes again through the relay at once; any other
//     send that fails is not (its caller asks the bridge whether it arrived), but the next call takes the relay.
// opts: {direct(input, init): the page's own fetch; relay(): a fetch-shaped function for the relay (relayFetch over a
//   link), or a promise of one, asked for at each relayed call (the app keeps its own link); mode(): "auto" | "direct" | "relay", read at every call;
//   probeUrl(): the address's GET /v1/status (with the app's query); probeInit(): its headers; ttlMs, probeMs;
//   onRoad(road): the road in use changed ("direct" | "relay"); clock: {now, setTimeout, clearTimeout} (a test's own)}.
// Answers {fetch, probe, mark(up, at), reset(), state(): {road, up, at}}.
export const ROAD_TTL_MS = 60000, ROAD_PROBE_MS = 4000;
export const ROAD_MODES = ["auto", "direct", "relay"];
export const roadMode = v => ROAD_MODES.includes(v) ? v : "auto";
const CHAT_RE = /\/v1\/chat\/completions$/;

export function createRoads({direct, relay, mode = () => "auto", probeUrl, probeInit = () => ({}), ttlMs = ROAD_TTL_MS, probeMs = ROAD_PROBE_MS,
  onRoad = () => {}, clock = {}} = {}) {
  const now = clock.now || (() => Date.now());
  const setT = clock.setTimeout || ((f, ms) => setTimeout(f, ms)), clearT = clock.clearTimeout || (t => clearTimeout(t));
  const st = {road: null, up: null, at: 0};
  let probing = null;
  const use = road => { if (st.road !== road) { st.road = road; try { onRoad(road); } catch (_) { /* the app's own */ } } };
  const mark = (up, at = now()) => { st.up = up; st.at = at; use(up ? "direct" : "relay"); };
  const fresh = () => st.at > 0 && now() - st.at < ttlMs;
  async function viaRelay(input, init) {
    const f = await relay();
    use("relay");
    return f(input, init);
  }
  // the page's own fetch with a time limit; a time-out is a network failure, the caller's own abort stays an abort
  async function directFetch(input, init, ms) {
    if (!ms) return direct(input, init);
    const own = init && init.signal, ctl = new AbortController();
    let timedOut = false;
    const t = setT(() => { timedOut = true; ctl.abort(); }, ms);
    const onAbort = () => ctl.abort();
    if (own) { if (own.aborted) ctl.abort(); else own.addEventListener("abort", onAbort, {once: true}); }
    try { return await direct(input, {...(init || {}), signal: ctl.signal}); }
    catch (err) { if (timedOut) throw new TypeError("no answer from the bridge's address in " + ms / 1000 + " s"); throw err; }
    finally { clearT(t); if (own) own.removeEventListener("abort", onAbort); }
  }
  // one GET /v1/status to the address: any HTTP answer means it is there
  function probe() {
    if (probing) return probing;
    probing = (async () => {
      try { await directFetch(probeUrl(), {...probeInit(), cache: "no-store"}, probeMs); mark(true); }
      catch (_) { mark(false); }
      finally { probing = null; }
      return st.up;
    })();
    return probing;
  }
  async function roadFetch(input, init) {
    const m = roadMode(mode());
    if (m === "direct") { use("direct"); return direct(input, init); }
    if (m === "relay") return viaRelay(input, init);
    const url = typeof input === "string" ? input : input && typeof input.url === "string" ? input.url : String(input);
    const method = String((init && init.method) || (input && typeof input === "object" && input.method) || "GET").toUpperCase();
    const h = init && init.headers, job = !h ? null : typeof h.get === "function" ? h.get("x-nr-job") : Object.keys(h).some(k => k.toLowerCase() === "x-nr-job");
    const retry = method === "GET" || (method === "POST" && CHAT_RE.test(url.split("?")[0]) && !!job);
    if (!fresh() && method !== "GET") await probe();
    if (fresh() && st.up === false) return viaRelay(input, init);
    try {
      const r = await directFetch(input, init, fresh() ? 0 : probeMs);
      mark(true);
      return r;
    } catch (err) {
      if (init && init.signal && init.signal.aborted) throw err; // the caller's own Stop
      mark(false);
      if (retry) return viaRelay(input, init);
      throw err;
    }
  }
  return {
    fetch: roadFetch, probe, mark,
    reset() { st.up = null; st.at = 0; },
    state: () => ({...st}),
  };
}
