// The browser board's link to another bridge (to-do #351; docs/phone-approvals.md "A browser board"): the JS twin of the
// app's PhoneRelay.swift and PhoneLink.swift, on WebCrypto. The same wire, byte for byte (tests/browser-link.test.mjs
// holds it to tests/fixtures/phone-relay-vectors.json and to the real bridge and relay code):
//   "rh1." + base64url(nonce12 | AES-256-GCM ciphertext | tag16), AAD "rh1|v1|<direction>"; envelopes signed by the
//   device key (P-256, raw r|s); X25519 + HKDF-SHA256 for the channel.
// A browser keeps NO approve key: the pair message needs one, so one is made, signs that message, and is dropped. The
// pair body says kind "browser", and the bridge sends it no prompts and takes no approve signature from it.
// Keys live in IndexedDB as CryptoKey objects made non-extractable; nothing secret goes to localStorage.
//
// Two ways to reach a bridge: "relay" (its relay; a WebSocket listener, or polls when the relay allows CORS) and
// "direct" (the bridge's own relay at <address>/relay, bridge/localrelay.mjs: long polls).
// In the board, a JS shell answers Settings' profile messages like the app does (installShell), and while a remote
// profile is live, globalThis.nrLink.bridge stands in for the app's nrBridge handler (Bridge/Native.js), so the board
// runs the app's own path.

const enc = new TextEncoder(), dec = new TextDecoder();
const subtle = () => globalThis.crypto.subtle;
const rand = n => globalThis.crypto.getRandomValues(new Uint8Array(n));
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- bytes
export const b64u = bytes => {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
export const unb64u = s => {
  if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) return null;
  try {
    if (s.length % 4 === 1) return null;
    const t = atob(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4));
    const b = new Uint8Array(t.length);
    for (let i = 0; i < t.length; i++) b[i] = t.charCodeAt(i);
    return b;
  } catch (_) { return null; }
};
const b64 = bytes => { const s = b64u(bytes); return s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - s.length % 4) % 4); };
const unb64 = s => { try { return unb64u(String(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")); } catch (_) { return null; } };
const concat = (...parts) => { const n = parts.reduce((a, p) => a + p.length, 0), out = new Uint8Array(n); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
export const sha256 = async bytes => new Uint8Array(await subtle().digest("SHA-256", bytes));

// ---- keys (bridge/phonerelay.mjs pairKeys, channelKeys, pairCode)
const SALT = enc.encode("roundhouse-relay-v1");
async function hkdf(ikm, salt, info, n) {
  const k = await subtle().importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  return new Uint8Array(await subtle().deriveBits({name: "HKDF", hash: "SHA-256", salt, info: enc.encode(info)}, k, n * 8));
}
export async function pairKeys(secret) {
  return {key: await hkdf(secret, SALT, "pair key", 32), topic: "rh-" + b64u(await hkdf(secret, SALT, "pair topic", 16))};
}
export async function channelKeys(shared, secret) {
  const key = await hkdf(shared, secret, "roundhouse-relay-v1 channel key", 32);
  const sub = (info, n) => hkdf(key, SALT, info, n);
  return {key, toPhone: "rh-" + b64u(await sub("topic to-phone", 16)), toBridge: "rh-" + b64u(await sub("topic to-bridge", 16)), pid: b64u(await sub("pairing id", 16))};
}
export async function pairCode(x, device, approve) {
  const h = Array.from((await sha256(concat(x, device, approve))).subarray(0, 4), b => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return h.slice(0, 4) + "-" + h.slice(4);
}
// an AES-GCM key from raw bytes; extractable false unless a test asks
export const aesKey = (raw, extractable = false) => subtle().importKey("raw", raw, {name: "AES-GCM"}, extractable, ["encrypt", "decrypt"]);

// ---- sealing (PhoneRelay.seal / open)
export const PREFIX = "rh1.", MAX_BODY = 4000;
const aad = dir => enc.encode("rh1|v1|" + dir);
export async function seal(key, dir, plain, nonce = rand(12)) {
  const ct = new Uint8Array(await subtle().encrypt({name: "AES-GCM", iv: nonce, additionalData: aad(dir)}, key, plain));
  const body = PREFIX + b64u(concat(nonce, ct));
  if (body.length > MAX_BODY) throw new Error("message too large for the relay (" + body.length + " bytes)");
  return body;
}
export async function open(key, dir, body) {
  if (typeof body !== "string" || !body.startsWith(PREFIX) || body.length > MAX_BODY) return null;
  const raw = unb64u(body.slice(PREFIX.length));
  if (!raw || raw.length < 30) return null;
  try { return new Uint8Array(await subtle().decrypt({name: "AES-GCM", iv: raw.subarray(0, 12), additionalData: aad(dir)}, key, raw.subarray(12))); }
  catch (_) { return null; }
}

// ---- what is signed
export const envSigText = async (dir, type, id, t, bodyJson) => ["rh1-env", dir, type, id, String(t), b64u(await sha256(enc.encode(bodyJson)))].join("\n");
export const pairSigText = (id, t, x, device, approve, name) => ["rh1-pair", id, String(t), x, device, approve, name].join("\n");
export const randomId = () => b64u(rand(16));
const sign = async (privateKey, text) => new Uint8Array(await subtle().sign({name: "ECDSA", hash: "SHA-256"}, privateKey, enc.encode(text)));
export const newSigner = () => subtle().generateKey({name: "ECDSA", namedCurve: "P-256"}, false, ["sign"]); // private key never extractable
export const publicX963 = async pub => new Uint8Array(await subtle().exportKey("raw", pub)); // 04 | x | y, as CryptoKit's x963Representation

// A browser → bridge envelope: body as exact JSON text, signed by the device key, sealed for the bridge.
export async function envelope(key, type, body, devicePrivate, {t = Date.now(), id = randomId()} = {}) {
  const bodyJson = JSON.stringify(body);
  const sig = await sign(devicePrivate, await envSigText("to-bridge", type, id, t, bodyJson));
  return seal(key, "to-bridge", enc.encode(JSON.stringify({v: 1, type, id, t, body: {}, bodyJson, sig: b64u(sig)})));
}

// ---- what the bridge sends (PhoneRelay.read): {type, ...} or null
export const PROTOCOL = 2, RPC_MAX_PARTS = 96, RPC_LONG_MAX_PARTS = 240, RPC_PART_CHUNK = 2400, RPC_INLINE_MAX = 2400, RPC_UPLOAD_MAX = 1024 * 1024;
export async function read(key, body) {
  const plain = await open(key, "to-phone", body);
  if (!plain) return null;
  let o; try { o = JSON.parse(dec.decode(plain)); } catch (_) { return null; }
  if (!o || o.v !== 1 || typeof o.type !== "string" || !o.body || typeof o.body !== "object") return null;
  const b = o.body, s = k => typeof b[k] === "string" ? b[k] : "";
  switch (o.type) {
    case "paired": return {type: "paired", code: s("code"), pid: s("pid")};
    case "changed": return Array.isArray(b.paths) && b.paths.length <= 16 ? {type: "changed", paths: b.paths.filter(p => typeof p === "string" && ((p.startsWith("/v1/") && p.length <= 64) || p === "*"))} : null;
    case "rpc-reply": {
      const tooNew = s("rid") && Number.isInteger(b.pv) && b.pv > PROTOCOL ? {type: "too-new", rid: s("rid")} : null;
      const {i, n, status} = b;
      if (!s("rid") || !Number.isInteger(i) || !Number.isInteger(n) || !Number.isInteger(status) || n < 1 || n > RPC_LONG_MAX_PARTS || i < 0 || i >= n) return tooNew;
      const same = b.same === true;
      if (!same && s("z") !== "deflate-raw") return tooNew;
      if (n > RPC_MAX_PARTS && !(Number.isInteger(b.size) && b.size >= 0 && typeof b.sha === "string" && b.sha.length === 43)) return tooNew;
      return {type: "rpc-reply", part: {rid: s("rid"), i, n, status, type: s("type"), etag: s("etag"), same, data: s("data"), size: Number.isInteger(b.size) ? b.size : null, sha: typeof b.sha === "string" ? b.sha : null}};
    }
    default: return {type: o.type};
  }
}
export async function inflateRaw(z) {
  if (z.length === 0 || (z.length === 2 && z[0] === 3 && z[1] === 0)) return new Uint8Array(0);
  const ds = new DecompressionStream("deflate-raw"), w = ds.writable.getWriter();
  w.write(z).catch(() => {}); w.close().catch(() => {});
  const r = ds.readable.getReader(), parts = [];
  let n = 0;
  for (;;) {
    const {done, value} = await r.read();
    if (done) break;
    n += value.length;
    if (n > 4 * 1024 * 1024) { r.cancel().catch(() => {}); throw new Error("answer too large"); }
    parts.push(value);
  }
  return concat(...parts);
}
// The bytes of an rpc answer from all its pieces (any order); null when a piece is missing, they disagree, or a long
// answer is not the size and sha256 its pieces name.
export async function rpcJoin(parts) {
  if (!parts.length) return null;
  const f = parts[0];
  if (parts.length !== f.n || new Set(parts.map(p => p.i)).size !== f.n || parts.some(p => p.n !== f.n || p.size !== f.size || p.sha !== f.sha)) return null;
  if (f.n > RPC_MAX_PARTS && (f.size == null || f.sha == null)) return null;
  const z = unb64u([...parts].sort((a, b) => a.i - b.i).map(p => p.data).join(""));
  if (!z) return null;
  let out; try { out = await inflateRaw(z); } catch (_) { return null; }
  if (f.size != null && f.sha != null && (out.length !== f.size || b64u(await sha256(out)) !== f.sha)) return null;
  return out;
}
// A long request's head fields and its pieces (bridge/phonerelay.mjs rpcSplit, PhoneRelay.rpcSplit).
export const rpcPartsFor = size => Math.max(1, Math.ceil(Math.ceil(size * 4 / 3) / RPC_PART_CHUNK));
export async function rpcSplit(rid, bytes, type) {
  const data = b64u(bytes), n = rpcPartsFor(bytes.length);
  return {head: {parts: n, size: bytes.length, sha: b64u(await sha256(bytes)), type}, pieces: Array.from({length: n}, (_, i) => ({rid, i, data: data.slice(i * RPC_PART_CHUNK, (i + 1) * RPC_PART_CHUNK)}))};
}

// ---- the pairing text: rhpair1:<S>:<the bridge's X25519 key>:<relay URL> (the board's QR code, or its Copy)
export function relayAllowed(s) {
  let u; try { u = new URL(s); } catch (_) { return false; }
  if (u.username || u.password || u.search || u.hash) return false;
  return u.protocol === "https:" || (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname));
}
export function parsePayload(text) {
  const t = String(text || "").trim(), parts = t.split(":");
  if (parts.length < 4 || parts[0] !== "rhpair1") throw new Error("That is not a pairing text: copy it from Pair a device on that Mac's board.");
  const secret = unb64u(parts[1]), bridgeKey = unb64u(parts[2]), relay = parts.slice(3).join(":");
  if (!secret || secret.length !== 32 || !bridgeKey || bridgeKey.length !== 32) throw new Error("That pairing text is damaged: copy it again.");
  if (!relayAllowed(relay)) throw new Error("That pairing text names a relay that is not https.");
  return {secret, bridgeKey, relay};
}
// A direct address: http(s), a host, no path beyond "/" (the bridge's own relay is <address>/relay).
export function addressOf(raw) {
  let u; try { u = new URL(String(raw || "").trim()); } catch (_) { return null; }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username || u.password || u.search || u.hash || !u.hostname) return null;
  return u.origin;
}

// ---- the app's route check (BoardRelay.refusal; bridge/board.mjs APP_BOARD_ROUTES + BOARD_ID_ROUTES): a call the
// board may not make is refused here and sent nowhere. Held to tests/fixtures/parity/app-board-routes.json.
export const ROUTES = new Set([
  "GET /v1/agents", "GET /v1/todos", "GET /v1/todos/graph", "GET /v1/changes", "GET /v1/jira", "GET /v1/stories", "GET /v1/status", "GET /v1/board/thread",
  "POST /v1/terminal", "POST /v1/inbox/react", "POST /v1/shot", "POST /v1/file", "POST /v1/todos/seen", "POST /v1/todos/later", "GET /v1/bridge/settings", "GET /v1/watchers", "GET /v1/processes", "GET /v1/addons", "GET /v1/tokens",
  "POST /v1/board/origins", // story #625: a device's name, an app left out of the main chat
  "POST /v1/board/tabs", // to-do #1007: Hide this tab / Show
  "POST /v1/installs", // to-do #3300: when new versions go on, and Install
  "GET /v1/board/search", // story #326: search everything
  "POST /v1/board/dismissed", // to-do #1039: Dismiss on a Just finished row
  "POST /v1/board/seen", // to-do #2424: the chat seen, so the icon's unread badge drops
  "POST /v1/board/star", "GET /v1/board/stars", // story #212: star a chat message; the Starred list
  "GET /v1/board/pictures", // story #592: every picture of the chat, paged
  "GET /v1/board/transcript", // story #152: Save transcript
  "GET /v1/diff", // story #322: Changes on a Work or MRs row
  "POST /v1/session/compact", // to-do #516, #1492: Compact
  "POST /v1/session/clear", "POST /v1/session/restart", // to-do #1834: Clear and Restart
  "POST /v1/pacing", // to-do #2489: the usage popover's Pacing (a paired device's tap)
  "POST /v1/stories/order", "POST /v1/todos/order", // to-do #2494: moving a story or a to-do on the Plan (a paired device's move)
]);
export const ID_ROUTES = [
  ["POST", /^\/v1\/todos\/[1-9][0-9]{0,8}\/action$/],
  ["POST", /^\/v1\/asks\/[A-Za-z0-9_-]{8,64}$/],
  ["GET", /^\/v1\/images\/img_[a-z0-9]{6,40}$/],
  ["POST", /^\/v1\/agents\/([A-Za-z0-9_.:-]{1,64})\/wrong$/],
  ["POST", /^\/v1\/agents\/([A-Za-z0-9_.:-]{1,64})\/react$/], // story #170, to-do #2017: Ask Claude on a Work row (the bridge and BoardRelay.swift pass it)
  ["GET", /^\/v1\/agents\/([A-Za-z0-9_.:-]{1,64})\/output$/], // story #306: Show output on an agent row
  ["POST", /^\/v1\/processes\/[A-Za-z0-9_.-]{1,100}\/stop$/], // story #569: Stop on a row of the Processes list
  ["GET", /^\/v1\/watchers\/[a-z0-9][a-z0-9_-]{0,39}$/], // a watcher's card (to-do #710)
  ["POST", /^\/v1\/watchers\/own-[a-z0-9][a-z0-9-]{0,35}$/], // story #432: your own watcher on or off
  ["GET", /^\/v1\/shots\/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z(-[1-9][0-9]?)?\.(png|jpg)$/],
];
export const QUERY_RE = /^[A-Za-z0-9._~%&=+:,-]*$/;
export function routeOk(method, pathname) {
  if (ROUTES.has(method + " " + pathname)) return true;
  for (const [m, re] of ID_ROUTES) {
    if (m !== method) continue;
    const hit = re.exec(pathname);
    if (!hit) continue;
    return !(hit[1] === "." || hit[1] === "..");
  }
  return false;
}
export function refusal({method, path, body = null, bodyType = null, want = "json", bodyBase64 = false}) {
  if (method !== "GET" && method !== "POST") return "the app's board only reads (GET) and sends (POST)";
  if (typeof path !== "string" || !path.startsWith("/") || path.includes("#") || /[\n\r]/.test(path)) return "the app's board may not do this";
  const q = path.indexOf("?"), pathname = q < 0 ? path : path.slice(0, q);
  if (q >= 0 && !QUERY_RE.test(path.slice(q + 1))) return "the app's board may not do this";
  if (!routeOk(method, pathname)) return "the app's board may not do this";
  const picture = pathname.startsWith("/v1/images/") || pathname.startsWith("/v1/shots/");
  if (want === "bytes") { if (!picture) return "only a picture is fetched as bytes"; }
  else if (want !== "json") return "the app's board may not do this";
  if (method === "GET") return body == null && bodyType == null && !bodyBase64 ? null : "a read carries no body";
  if (pathname === "/v1/shot") {
    if (body == null || !bodyBase64 || (bodyType !== "image/png" && bodyType !== "image/jpeg")) return "a picture is a PNG or a JPEG, base64";
    const bytes = unb64(body);
    if (!bytes) return "a picture is a PNG or a JPEG, base64";
    if (bytes.length > 10 * 1024 * 1024) return "a picture is at most 10 MB";
    return null;
  }
  if (pathname === "/v1/file") { // story #277: any file, its bytes base64 (bridge/files.mjs)
    if (body == null || !bodyBase64 || bodyType !== "application/octet-stream") return "a file is its bytes, base64, as application/octet-stream";
    const bytes = unb64(body);
    if (!bytes || !bytes.length) return "a file is its bytes, base64, as application/octet-stream";
    if (bytes.length > 10 * 1024 * 1024) return "too big: a file is at most 10 MB";
    return null;
  }
  if (body != null) {
    if (bodyType !== "application/json" || bodyBase64) return "the app's board sends JSON";
    if (enc.encode(body).length > 64 * 1024) return "a board message is at most 64 KB";
  } else if (bodyType != null || bodyBase64) return "the app's board sends JSON";
  if (pathname.startsWith("/v1/asks/")) {
    let o; try { o = JSON.parse(body); } catch (_) { o = null; }
    if (!o || typeof o !== "object" || Array.isArray(o)) return "an answer is a JSON object";
    if (Object.prototype.hasOwnProperty.call(o, "decision")) return "the app's board never decides a card";
  }
  return null;
}
// A picture the board shows asks for the bridge's thumbnail through the relay (BoardRelay.relayRequest).
export const relayPath = (method, path, want) => method === "GET" && want === "bytes" && !path.includes("?") && (path.startsWith("/v1/shots/") || path.startsWith("/v1/images/")) ? path + "?thumb=1" : path;

// ---- transports: post, poll, listen. relay: a Roundhouse relay or ntfy (CORS: a relay deployed before to-do #351 sends
// none, so a post goes no-cors after the first refusal and replies come on the WebSocket, which needs no CORS).
// direct: a bridge's own relay (long polls, no WebSocket).
export const PING_EVERY_MS = 45000, PING_DEAD_MS = 15000;
export function transport(base, {direct = false, fetchImpl = (...a) => globalThis.fetch(...a), WebSocketImpl = globalThis.WebSocket, clock = () => Date.now()} = {}) {
  let opaque = false;
  const ntfy = /^https:\/\/ntfy\.sh$/.test(base);
  const call = async (url, init, ms) => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
    try { return await fetchImpl(url, {...init, signal: ctl.signal, credentials: "omit", cache: "no-store", referrerPolicy: "no-referrer"}); } finally { clearTimeout(timer); }
  };
  const parse = text => text.split("\n").slice(0, 200).filter(Boolean).map(l => { try { return JSON.parse(l); } catch (_) { return null; } })
    .filter(m => m && m.event === "message" && typeof m.id === "string" && typeof m.message === "string").map(m => ({id: m.id, message: m.message}));
  const t = {
    base, direct,
    async post(topic, body) {
      const init = {method: "POST", headers: {"content-type": "text/plain"}, body};
      if (opaque) { await call(base + "/" + topic, {...init, mode: "no-cors"}, 8000); return; }
      let r;
      try { r = await call(base + "/" + topic, init, 8000); }
      catch (err) {
        if (direct || !(err instanceof TypeError)) throw err;
        await call(base + "/" + topic, {...init, mode: "no-cors"}, 8000); // a relay without CORS: the post went; say no more
        opaque = true;
        return;
      }
      if (!r.ok) { const e = new Error("relay answered " + r.status); e.status = r.status; throw e; }
    },
    async poll(topic, since, wait = 0) {
      const r = await call(base + "/" + topic + "/json?poll=1&since=" + encodeURIComponent(String(since)) + (wait ? "&wait=" + wait : ""), {method: "GET"}, (wait + 10) * 1000);
      if (!r.ok) { const e = new Error("relay answered " + r.status); e.status = r.status; throw e; }
      return parse((await r.text()).slice(0, 256 * 1024));
    },
    // A held-open listener: the relay's WebSocket, or (direct) a long-poll loop. null: none (ntfy.sh: poll).
    listen(topic, since, {onMessage, onClose}) {
      let done = false, cursor = since;
      const end = () => { if (!done) { done = true; onClose(); } };
      if (direct) {
        (async () => {
          while (!done) {
            let msgs; try { msgs = await t.poll(topic, cursor, 25); } catch (_) { return end(); }
            for (const m of msgs) { if (done) return; cursor = m.id; onMessage(m.id, m.message); }
          }
        })();
        return {cancel() { done = true; }};
      }
      if (ntfy || typeof WebSocketImpl !== "function") return null;
      let ws; try { ws = new WebSocketImpl(base.replace(/^http/, "ws") + "/" + topic + "/ws?since=" + encodeURIComponent(String(since))); } catch (_) { return null; }
      // A socket can die without a word (story #250: the Android app's, minutes into the background): the relay answers
      // every "ping" with "pong", so one that heard nothing for PING_DEAD_MS after a ping is dead. alive() says so
      // (and pings when due), so a caller whose own timers run late still finds out on its next call.
      let heardAt = clock(), pingAt = heardAt; // just opened: heard, no ping owed
      const sendPing = (t = clock()) => { pingAt = t; try { ws.send("ping"); } catch (_) { /* closing */ } };
      const ping = setInterval(() => sendPing(), PING_EVERY_MS);
      ws.onmessage = e => {
        heardAt = clock();
        if (typeof e.data !== "string" || e.data.length > 16384) return;
        let m; try { m = JSON.parse(e.data); } catch (_) { return; }
        if (m && m.event === "message" && typeof m.id === "string" && typeof m.message === "string" && !done) onMessage(m.id, m.message);
      };
      ws.onclose = () => { clearInterval(ping); end(); };
      ws.onerror = () => { try { ws.close(); } catch (_) { /* closed */ } };
      return {
        cancel() { done = true; clearInterval(ping); try { ws.close(); } catch (_) { /* closed */ } },
        alive(t = clock()) {
          if (pingAt > heardAt && t - pingAt > PING_DEAD_MS) return false;
          if (t - pingAt >= PING_EVERY_MS && ws.readyState === 1) sendPing(t);
          return true;
        },
      };
    },
  };
  return t;
}
export const transportFor = (p, opts = {}) => p.kind === "direct" ? transport(p.address + "/relay", {...opts, direct: true}) : transport(p.relay, opts);

const stopped = () => Object.assign(new Error("Pairing stopped."), {stopped: true});
// ---- pairing (PhoneLink.pair + refresh). via: {kind: "relay"} or {kind: "direct", address}. onCode(code): the code to
// type at the Mac, as soon as it is known. Answers the profile to keep (its keys are CryptoKeys, never extractable).
export async function pair({text, name, via = {kind: "relay"}, onCode = () => {}, cancelled = () => false, timeoutMs = 5 * 60 * 1000, transportOpts = {}, now = () => Date.now()}) {
  const p = parsePayload(text);
  const address = via.kind === "direct" ? addressOf(via.address) : null;
  if (via.kind === "direct" && !address) throw new Error("That address is not http(s)://host[:port].");
  let x;
  try { x = await subtle().generateKey({name: "X25519"}, false, ["deriveBits"]); }
  catch (_) { throw new Error("This browser cannot pair (no X25519 in WebCrypto): use a current Chrome, Safari or Firefox."); }
  const bridgePub = await subtle().importKey("raw", p.bridgeKey, {name: "X25519"}, false, []);
  const shared = new Uint8Array(await subtle().deriveBits({name: "X25519", public: bridgePub}, x.privateKey, 256));
  if (shared.every(b => b === 0)) throw new Error("That pairing text is damaged: copy it again.");
  const device = await newSigner(), approve = await newSigner(); // approve: signs the pair message, then is dropped
  const xr = new Uint8Array(await subtle().exportKey("raw", x.publicKey)), dr = await publicX963(device.publicKey), ar = await publicX963(approve.publicKey);
  const nm = String(name || "").replace(/[^\x20-\x7e]/g, "").trim().slice(0, 32) || "A browser";
  const id = randomId(), t = now(), xs = b64u(xr), ds = b64u(dr), as = b64u(ar);
  const asig = await sign(approve.privateKey, pairSigText(id, t, xs, ds, as, nm));
  const pk = await pairKeys(p.secret), pairKey = await aesKey(pk.key);
  const tr = via.kind === "direct" ? transport(address + "/relay", {...transportOpts, direct: true}) : transport(p.relay, transportOpts);
  const since = String(Math.floor(now() / 1000) - 5);
  await tr.post(pk.topic, await envelope(pairKey, "pair", {x: xs, device: ds, approve: as, name: nm, asig: b64u(asig), kind: "browser"}, device.privateKey, {t, id}));
  const code = await pairCode(xr, dr, ar), ch = await channelKeys(shared, p.secret);
  onCode(code);
  // the bridge answers "paired" {code, pid} on the pairing topic once the code was typed at the Mac
  const end = now() + timeoutMs;
  let found = false;
  const check = async (body) => { const m = await read(pairKey, body); if (m && m.type === "paired" && m.code === code && m.pid === ch.pid) found = true; };
  if (via.kind === "direct") {
    let cursor = since;
    while (!found && now() < end) {
      if (cancelled()) throw stopped();
      let msgs; try { msgs = await tr.poll(pk.topic, cursor, 20); } catch (err) { if (err.status === 404) throw new Error("The pairing ended on the Mac (cancelled, expired or refused)."); await sleep(1000); continue; }
      for (const m of msgs) { cursor = m.id; await check(m.message); }
    }
  } else {
    let cursor = since, l = null, failed = false;
    const heard = [];
    l = tr.listen(pk.topic, since, {onMessage: (id, body) => heard.push(body), onClose: () => { failed = true; }});
    while (!found && now() < end) {
      if (cancelled()) { if (l) l.cancel(); throw stopped(); }
      while (heard.length) await check(heard.shift());
      if (found) break;
      if (!l || failed) { try { for (const m of await tr.poll(pk.topic, cursor)) { cursor = m.id; await check(m.message); } } catch (_) { /* a relay without CORS: the listener is the way */ } }
      await sleep(700);
    }
    if (l) l.cancel();
  }
  if (!found) throw new Error("The Mac did not confirm the pairing in time: start again.");
  const relayHost = via.kind === "direct" ? address : p.relay;
  return {id: randomId(), name: nm, kind: via.kind === "direct" ? "direct" : "relay", relay: via.kind === "direct" ? "" : p.relay, address: address || "",
    origin: new URL(relayHost).origin, key: await aesKey(ch.key), device: device.privateKey, toPhone: ch.toPhone, toBridge: ch.toBridge, pid: ch.pid, code, pairedAt: now()};
}

// ---- one live profile's calls (PhoneLink.rpc, reply, pump, rpcPart, handle)
export const PUSH_PATHS = new Set(["/v1/status", "/v1/agents", "/v1/todos", "/v1/todos/graph", "/v1/board/thread", "/v1/changes"]);
const isPicture = path => path.startsWith("/v1/shots/") || path.startsWith("/v1/images/");
const pathnameOf = k => k.split("?")[0];
// Only song and job, only when given (anything else in fields is not the rpc's).
const chatFields = f => ({...(f && typeof f.song === "string" ? {song: f.song} : {}), ...(f && typeof f.job === "string" ? {job: f.job} : {})});
export const UPDATE_APP = {status: 426, type: "application/json", body: enc.encode(JSON.stringify({error: {message: "Update the board: the bridge speaks a newer relay protocol", code: "update-app"}}))};

export function createLink(p, {transportOpts = {}, now = () => Date.now(), rpcTimeoutMs = 25000, pictureTimeoutMs = 60000, pollEveryMs = 600, watchRenewMs = 240000} = {}) {
  const tr = transportFor(p, transportOpts);
  const waiting = new Map(), early = new Map(), cache = new Map(), tooNewEarly = new Set();
  let fresh = new Set(), cursor = null, listener = null, live = false, fails = 0, retryAt = 0, watchSentAt = 0, pumping = false, polling = false, stopped = false;
  const L = {sent: 0, local: 0, profile: p};
  function startListening() {
    if (stopped || listener || now() < retryAt) return;
    const since = cursor || String(Math.floor(now() / 1000) - 600);
    const me = {};
    const l = tr.listen(p.toPhone, since, {onMessage: (id, body) => { if (listener === me.l) { fails = 0; handle(id, body); } }, onClose: () => { if (listener !== me.l) return; listener = null; live = false; fresh = new Set(); fails++; retryAt = now() + Math.min(60000, 1000 * 2 ** Math.min(6, fails - 1)); }});
    if (!l) return;
    me.l = l; listener = l; live = true; fresh = new Set();
  }
  function stopListening() { if (listener) { const l = listener; listener = null; l.cancel(); } live = false; fresh = new Set(); }
  async function pollChannel() {
    if (polling) return;
    polling = true;
    try { for (const m of await tr.poll(p.toPhone, cursor || String(Math.floor(now() / 1000) - 600))) await handle(m.id, m.message); }
    finally { polling = false; }
  }
  let chain = Promise.resolve();
  function handle(id, body) { // in order: each message is opened after the one before
    chain = chain.then(async () => {
      cursor = id;
      const m = await read(p.key, body);
      if (!m) return;
      if (m.type === "rpc-reply") return rpcPart(m.part);
      if (m.type === "too-new") { const w = waiting.get(m.rid); if (w) { waiting.delete(m.rid); w.resolve(UPDATE_APP); } else tooNewEarly.add(m.rid); return; }
      if (m.type === "changed") {
        if (m.paths.includes("*")) { fresh = new Set(); watchSentAt = 0; return; }
        fresh = new Set([...fresh].filter(k => !m.paths.some(q => pathnameOf(k) === q || pathnameOf(k).startsWith(q + "/"))));
      }
    }).catch(() => {});
    return chain;
  }
  async function rpcPart(part) {
    const w = waiting.get(part.rid);
    if (!w) {
      if (!early.has(part.rid) && early.size >= 32) early.clear();
      const list = early.get(part.rid) || [];
      if (list.length < RPC_LONG_MAX_PARTS) { list.push(part); early.set(part.rid, list); }
      return;
    }
    if (part.n > RPC_MAX_PARTS && !isPicture(w.path)) { waiting.delete(part.rid); return w.reject(new Error("bad reply")); }
    w.parts.set(part.i, part);
    if (w.parts.size < part.n) return;
    waiting.delete(part.rid);
    if (part.same) {
      const c = cache.get(w.path);
      if (c && c.etag === part.etag) { if (live && PUSH_PATHS.has(pathnameOf(w.path))) fresh.add(w.path); return w.resolve(c.answer); }
      return w.reject(new Error("bad reply"));
    }
    const data = await rpcJoin([...w.parts.values()]);
    if (!data) return w.reject(new Error("bad reply"));
    const a = {status: part.status, type: part.type, body: data};
    if (w.path && part.status === 200 && part.etag && !isPicture(w.path)) {
      if (!cache.has(w.path) && cache.size >= 32) { cache.clear(); fresh = new Set(); }
      cache.set(w.path, {etag: part.etag, answer: a});
      if (live && PUSH_PATHS.has(pathnameOf(w.path))) fresh.add(w.path);
    }
    w.resolve(a);
  }
  function reply(rid, path) {
    return new Promise((resolve, reject) => {
      if (tooNewEarly.delete(rid)) return resolve(UPDATE_APP);
      waiting.set(rid, {resolve, reject, path, deadline: now() + (isPicture(path) ? pictureTimeoutMs : rpcTimeoutMs), parts: new Map()});
      const e = early.get(rid); early.delete(rid);
      for (const part of e || []) rpcPart(part);
      pump();
    });
  }
  async function pump() {
    if (pumping) return;
    pumping = true;
    try {
      while (waiting.size && !stopped) {
        if (!live) { try { await pollChannel(); } catch (_) { /* the next round tries again */ } }
        let expired = false;
        for (const [rid, w] of waiting) if (now() > w.deadline) { waiting.delete(rid); expired = true; w.reject(new Error("timed out")); }
        if (expired && live) { stopListening(); watchSentAt = 0; retryAt = 0; startListening(); }
        if (!waiting.size) break;
        await sleep(pollEveryMs);
      }
    } finally { pumping = false; }
  }
  async function postPatiently(topic, body) {
    for (let tries = 0; ; tries++) {
      try { return await tr.post(topic, body); }
      catch (err) { if (err.status !== 429 || tries >= 7) throw err; await sleep(1500); }
    }
  }
  // One board call: answers {status, type, body: Uint8Array}; throws when the bridge did not answer.
  // fields: a chat turn's song and job (bridge/phonerelay.mjs rpcCheck; PhoneLink.rpc's fields), carried in the rpc.
  L.rpc = async (method, path, app, body = null, fields = {}) => {
    if (body != null && enc.encode(body).length > RPC_INLINE_MAX) return L.rpcBytes(method, path, app, enc.encode(body), "application/json", fields);
    // a listener that stopped hearing the relay: drop it (and the copies it kept fresh), then listen again
    if (listener && listener.alive && !listener.alive()) { stopListening(); watchSentAt = 0; retryAt = 0; }
    startListening();
    const watching = live && now() - watchSentAt < watchRenewMs;
    if (method === "GET" && watching && fresh.has(path) && cache.has(path)) { L.local++; return cache.get(path).answer; }
    if (method !== "GET") fresh = new Set();
    if (live && !watching) {
      watchSentAt = now();
      try { await tr.post(p.toBridge, await envelope(p.key, "watch", {app}, p.device)); } catch (err) { watchSentAt = 0; throw err; }
    }
    L.sent++;
    const rid = randomId(), b = {rid, method, path, app, pv: PROTOCOL, ...chatFields(fields)};
    if (body != null) b.body = body;
    if (method === "GET" && cache.has(path)) b.etag = cache.get(path).etag;
    const answer = reply(rid, method === "GET" ? path : "");
    try { await tr.post(p.toBridge, await envelope(p.key, "rpc", b, p.device)); }
    catch (err) { const w = waiting.get(rid); if (w) { waiting.delete(rid); w.reject(err); } }
    return answer;
  };
  // A long request (a picture, a long message): the head, then the pieces, each its own signed envelope.
  // To-do #2270: onPiece(sent, total) after the head and after each piece, so the page can show how far it got.
  L.rpcBytes = async (method, path, app, bytes, type, fields = {}, onPiece = null) => {
    startListening();
    const rid = randomId(), split = await rpcSplit(rid, bytes, type);
    const answer = reply(rid, "");
    try {
      await postPatiently(p.toBridge, await envelope(p.key, "rpc", {rid, method, path, app, pv: PROTOCOL, ...chatFields(fields), ...split.head}, p.device));
      const total = split.pieces.length, told = (sent) => { try { if (onPiece) onPiece(sent, total); } catch (_) { /* the page went on */ } };
      told(0);
      for (const [i, piece] of split.pieces.entries()) { await postPatiently(p.toBridge, await envelope(p.key, "rpc-part", piece, p.device)); told(i + 1); }
    } catch (err) { const w = waiting.get(rid); if (w) { waiting.delete(rid); w.reject(err); } }
    return answer;
  };
  L.stop = () => { stopped = true; stopListening(); for (const [, w] of waiting) w.reject(new Error("stopped")); waiting.clear(); };
  L.live = () => live;
  return L;
}

// ---- storage: IndexedDB (CryptoKeys stay CryptoKeys: structured clone keeps them non-extractable), or memory (tests)
export function memoryStore() {
  const m = new Map();
  return {all: async () => [...m.values()], put: async p => { m.set(p.id, p); }, del: async id => { m.delete(id); }};
}
export function idbStore(name = "roundhouse-link") {
  const db = () => new Promise((resolve, reject) => {
    const r = globalThis.indexedDB.open(name, 1);
    r.onupgradeneeded = () => r.result.createObjectStore("profiles", {keyPath: "id"});
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  const run = (mode, f) => db().then(d => new Promise((resolve, reject) => {
    const tx = d.transaction("profiles", mode), st = tx.objectStore("profiles"), r = f(st);
    tx.oncomplete = () => { d.close(); resolve(r && r.result); };
    tx.onerror = () => { d.close(); reject(tx.error); };
  }));
  return {all: () => run("readonly", st => st.getAll()).then(x => x || []), put: p => run("readwrite", st => st.put(p)), del: id => run("readwrite", st => st.delete(id))};
}

// ---- the board's side: which profile is live, the shell (Settings' profiles), and the nrBridge stand-in
const ACTIVE = "roundhouse.link.active"; // {id, origin}: not secret (no key in it); read before the page draws
// A pairing started on a page whose CSP does not yet allow its relay or address: the form's words wait in this tab's
// sessionStorage across one reload to /board/?link=<origin>, are read once and removed at once (at most 5 minutes old).
const PENDING = "roundhouse.link.pending";
const readActive = storage => { try { const a = JSON.parse(storage.getItem(ACTIVE) || "null"); return a && typeof a.id === "string" && typeof a.origin === "string" ? a : null; } catch (_) { return null; } };
export const BOARD_APP = "chat";
// The page's address for a profile: /board/ (This Mac) or /board/?link=<its origin> (the bridge adds it to connect-src).
export const boardUrlFor = (origin, hash = "") => "/board/" + (origin ? "?link=" + encodeURIComponent(origin) : "") + hash;

// A page with no bridge of its own (story #250, the Android app: android/web/shell.js sets globalThis.nrStandalone
// before the board loads): {name, scan?: () => Promise<text>}. Its profiles are all it has (no This Mac), no ?link and
// no reload to reach a relay (the app's page may reach any https address and the LAN), and a new pairing is used at once.
export const standaloneOf = win => { try { const s = win && win.nrStandalone; return s && typeof s === "object" ? s : null; } catch (_) { return null; } };

export function installShell({win = globalThis, store = null, storage = globalThis.localStorage, session = globalThis.sessionStorage} = {}) {
  if (!win || !win.crypto || !win.crypto.subtle) return null;
  const st = store || (win.indexedDB ? idbStore() : null);
  if (!st) return null;
  const alone = standaloneOf(win);
  const active = readActive(storage);
  const here = alone ? (active ? active.origin : "") : (() => { try { return new URL(win.location.href).searchParams.get("link") || ""; } catch (_) { return ""; } })();
  const pending = alone ? null : (() => { try { const v = JSON.parse(session.getItem(PENDING) || "null"); session.removeItem(PENDING); return v && v.origin === here && Date.now() - v.at < 5 * 60 * 1000 ? v : null; } catch (_) { return null; } })();
  // the live profile's page must carry its ?link (its connect-src); a page with no live profile carries none, except
  // while a pairing it started runs there
  if (!alone && !pending && active && here !== active.origin) { win.location.replace(boardUrlFor(active.origin, win.location.hash)); return {redirecting: true}; }
  if (!alone && !pending && !active && here) { win.location.replace(boardUrlFor("", win.location.hash)); return {redirecting: true}; }
  // with nothing paired yet, the app opens on Settings, where Add profile is
  if (alone && !active) { try { if (!win.location.hash || win.location.hash === "#" || win.location.hash === "#/") win.location.hash = "#/settings"; } catch (_) { /* no location */ } }
  let note = "", busy = false, link = null, code = "", failed = false, stopPair = false;
  const resume = pending ? {name: pending.name || "", url: pending.url || "", pairing: pending.pairing || ""} : null; // what the form held before the reload
  const loaded = st.all().catch(() => []);
  const liveProfile = active ? loaded.then(list => list.find(p => p.id === active.id) || null) : Promise.resolve(null);
  const emit = detail => { try { win.dispatchEvent(new win.CustomEvent("nr-native", {detail})); } catch (_) { /* no window */ } };
  const host = u => { try { return new URL(u).host; } catch (_) { return u; } };
  async function shell() {
    const list = (await st.all().catch(() => [])).sort((a, b) => a.pairedAt - b.pairedAt);
    const thisMac = alone ? [] : [{id: "this", name: "This Mac", kind: "this", summary: "The bridge that served this page", url: "", hasToken: false, paired: false}];
    emit({kind: "shell", paste: true, admin: false, prefs: [], note, pairing: busy && !stopPair, code: stopPair ? "" : code, failed, ...(resume ? {resume} : {}), active: active ? active.id : alone ? "" : "this", ...(alone ? {alone: true, scan: typeof alone.scan === "function"} : {}),
      profiles: [...thisMac,
        ...list.map(p => ({id: p.id, name: p.name, kind: p.kind, summary: (p.kind === "direct" ? "Direct · " + host(p.address) : "Relay · " + host(p.relay)) + " · code " + p.code, url: p.kind === "direct" ? p.address : "", hasToken: false, paired: true, relay: p.kind === "direct" ? "" : host(p.relay)}))]});
  }
  const say = (t, bad = false) => { note = t; failed = bad; return shell(); };
  const fail = t => say(t, true);
  // a new page load always (the same address with only its hash changed would not reload)
  const reloadAt = origin => {
    if (alone) { try { win.location.hash = origin ? "" : "#/settings"; } catch (_) { /* no location */ } return win.location.reload(); } // one page: the board on its new profile
    if (origin === here) win.location.reload(); else win.location.replace(boardUrlFor(origin, "#/settings"));
  };
  async function use(id) {
    if (id === "this") { storage.removeItem(ACTIVE); return reloadAt(""); }
    const p = (await st.all()).find(q => q.id === id);
    if (!p) return say("That profile is gone.");
    storage.setItem(ACTIVE, JSON.stringify({id: p.id, origin: p.origin}));
    return reloadAt(p.origin);
  }
  async function add(m, kind) {
    if (busy && stopPair) { while (busy) await new Promise(r => setTimeout(r, 40)); } // the stopped one is still ending
    if (busy) return fail("A pairing is already under way.");
    // the app's camera: no pasted text, so the QR code on that Mac's board is read here
    if (alone && typeof alone.scan === "function" && !String(m.pairing || "").trim()) {
      let text = "";
      try { text = String(await alone.scan() || "").trim(); } catch (err) { return fail(String(err && err.message || err)); }
      if (!text) return fail("Nothing scanned. Press Add profile to try again, or paste the pairing text there.");
      m = {...m, pairing: text};
    }
    // the page may reach only its own bridge and the live profile's origin (CSP): first reload where it may reach this one
    let origin;
    try {
      const p = parsePayload(m.pairing || "");
      origin = kind === "direct" ? addressOf(m.url) : new URL(p.relay).origin;
      if (!origin) throw new Error("That address is not http(s)://host[:port].");
    } catch (err) { return fail(String(err && err.message || err)); }
    if (!alone && origin !== here) {
      try { session.setItem(PENDING, JSON.stringify({at: Date.now(), origin, kind, name: m.name || "", url: m.url || "", pairing: m.pairing || ""})); } catch (_) { return fail("This browser keeps nothing for the page: it cannot pair."); }
      win.location.replace(boardUrlFor(origin, "#/settings"));
      return undefined;
    }
    busy = true; stopPair = false;
    // kept while it waits: a reload now cannot carry the pairing on (its keys live in this page), but the words come back
    if (!alone) { try { session.setItem(PENDING, JSON.stringify({at: Date.now(), origin, kind, name: m.name || "", url: m.url || "", pairing: m.pairing || "", waiting: true})); } catch (_) { /* not kept */ } }
    try {
      await say("Pairing…");
      const p = await pair({text: m.pairing || "", name: m.name || (alone && alone.name) || "", via: kind === "direct" ? {kind: "direct", address: m.url} : {kind: "relay"},
        onCode: c => { code = c; return say("Type " + c + " in the dialog on that Mac. Waiting for it…"); }, cancelled: () => stopPair});
      await st.put(p);
      if (alone) { note = ""; return use(p.id); } // the app: the new profile is the one in use (as on the iPhone)
      busy = false; code = "";
      await say("Paired with " + (kind === "direct" ? host(p.address) : "the bridge through " + host(p.relay)) + " (code " + p.code + "). Press Use to switch to it.");
    } catch (err) { busy = false; code = ""; if (err && err.stopped) await say("Pairing stopped."); else await fail(/failed to fetch|networkerror|load failed/i.test(String(err && err.message)) ? "Could not reach that Mac's relay. Check the connection and try again." : String(err && err.message || err)); }
    finally { busy = false; code = ""; if (!alone) { try { session.removeItem(PENDING); } catch (_) { /* gone */ } } }
  }
  async function onMessage(m) {
    if (!m || typeof m !== "object" || m.v !== 1) return;
    if (m.op === "shell") return shell();
    if (m.op !== "profile") return; // pref, admin, cards, dictation: nothing in a browser
    const id = typeof m.id === "string" ? m.id : "";
    switch (m.action) {
      case "switch": return use(id);
      case "addRelay": return add(m, "relay");
      case "addDirect": return add(m, "direct");
      case "cancelPair": if (busy) { stopPair = true; return say("Pairing stopped."); } return undefined; // Close on the sheet: the wait ends within a second
      case "edit": {
        const p = (await st.all()).find(q => q.id === id);
        if (p && typeof m.name === "string" && m.name.trim()) { p.name = m.name.trim().slice(0, 40); await st.put(p); }
        return say("");
      }
      case "remove": {
        if (id === "this") return say("This Mac stays.");
        await st.del(id);
        if (active && active.id === id) { if (alone) { storage.removeItem(ACTIVE); return reloadAt(""); } return use("this"); }
        return say("Deleted here. To end its pairing on that Mac too, press Forget on that device in its board's Settings.");
      }
      case "test": {
        if (!active) return say(alone ? "No profile is in use." : "This Mac: the page's own bridge.");
        const t0 = Date.now();
        try { const a = await bridge.postMessage({v: 1, method: "GET", path: "/v1/status", want: "json", body: null, bodyType: null, bodyBase64: false}); return say(a.status === 200 ? "Answered in " + (Date.now() - t0) + " ms." : a.status ? "It answered " + a.status + "." : "It did not answer."); }
        catch (_) { return say("It did not answer."); }
      }
      case "pair": return say("To pair again, delete this profile and add it again with a new pairing text.");
      default: return undefined;
    }
  }
  // the app's nrBridge, for the live profile: the route check, then a signed rpc; answers the page's reply shape
  const bridge = {
    async postMessage(m) {
      const why = refusal({method: m.method, path: m.path, body: m.body, bodyType: m.bodyType, want: m.want, bodyBase64: m.bodyBase64 === true});
      if (why) return {status: 403, type: "application/json", body: JSON.stringify({error: {message: why, code: "app-board"}}), base64: false};
      if (!link) { const p = await liveProfile; if (!p) return {status: 0, type: "", body: "", base64: false}; link = createLink(p); }
      try {
        const path = relayPath(m.method, m.path, m.want);
        let a;
        if (m.bodyBase64) {
          const bytes = unb64(m.body);
          if (bytes.length > RPC_UPLOAD_MAX) return {status: 413, type: "application/json", body: JSON.stringify({error: {message: "too big to send through the relay (at most 1 MB)", code: "relay-size"}}), base64: false};
          // to-do #2270: each piece sent is an nr-upload event with this call's id (Native.js callUpImpl), as the app sends them
          const tell = (sent, total) => { try { win.dispatchEvent(new CustomEvent("nr-upload", {detail: {id: m.id, sent, total}})); } catch (_) { /* no window */ } };
          a = await link.rpcBytes(m.method, path, BOARD_APP, bytes, m.bodyType, {}, tell);
        } else a = await link.rpc(m.method, path, BOARD_APP, m.body == null ? null : m.body);
        if (m.want === "bytes" && a.status === 200) return {status: 200, type: a.type, body: b64(a.body), base64: true};
        return {status: a.status, type: a.type, body: dec.decode(a.body), base64: false};
      } catch (_) { return {status: 0, type: "", body: "", base64: false}; }
    },
  };
  // the app has no bridge of its own: the stand-in answers every call ("not answering" until a profile is live)
  const api = {native: {postMessage: m => { onMessage(m).catch(() => {}); }}, bridge: alone || (active && active.origin === here) ? bridge : null, active, shell, alone: !!alone};
  if (pending && pending.waiting) setTimeout(() => { fail("Pairing stopped when the page reloaded. Press Pair to start again.").catch(() => {}); }, 0);
  else if (pending) setTimeout(() => { add(pending, pending.kind === "direct" ? "direct" : "relay").catch(() => {}); }, 0);
  win.nrLink = api;
  return api;
}

// Bridge.Link.install (PureScript): the browser's shell, never inside the app (whose handlers are its own).
export const install = () => {
  try {
    if (typeof location !== "undefined" && location.protocol === "nr-board:") return;
    if (globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.nrBridge) return;
    installShell();
  } catch (_) { /* no shell: Settings shows This Mac alone */ }
};
