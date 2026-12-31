// bridge/phonerelay.mjs: the phone relay channel (docs/phone-approvals.md, docs/plans/2026-12-13-phone-approvals.md).
// An end-to-end encrypted channel between this bridge and the paired phone through an untrusted relay (ntfy.sh, or any
// ntfy-compatible server). OFF unless --phone-relay on / BRIDGE_PHONE_RELAY=on: while off nothing here is constructed,
// so no request, key or timer exists. The bridge only ever makes OUTBOUND HTTPS requests (POST a message, poll a topic).
// Approvals are the first user of the channel (server.mjs); other envelope types can ride it later.
//
// Wire: one relay message = "rh1." + base64url(nonce12 | AES-256-GCM ciphertext | tag16), AAD "rh1|<direction>".
// Plaintext: an envelope {v: 1, type, id, t, body[, sig]}. Phone → bridge envelopes are signed by the phone's device
// key (P-256, raw r|s); an answer's body is signed again by its approve key (Face ID on the phone).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import {appBoardRouteOk, appNativeRelayRouteOk, appBoardAppOf, deviceKindOf, BOARD_BODY_MAX, PARTS_JOB_RE} from "./board.mjs";
import {createLocalRelay} from "./localrelay.mjs";

export const PREFIX = "rh1.";
export const MAX_BODY = 4000;            // relay message bytes (ntfy.sh keeps a text message up to 4096 bytes)
export const SKEW_MS = 2 * 60 * 1000;    // an envelope's time may differ from ours by this much
export const SEEN_MS = 10 * 60 * 1000;   // ids and nonces are remembered this long (longer than SKEW_MS both ways)
export const PAIR_MS = 5 * 60 * 1000;    // a pairing code's life
export const PHONE_TTL_MS = 5 * 60 * 1000; // how long a prompt on the phone can be answered
export const DIRS = ["to-phone", "to-bridge"];

// The on/off reading: --phone-relay on, else BRIDGE_PHONE_RELAY 1/on/true/yes. Anything else (unset, a typo) is off.
export function phoneRelaySetting(flagValue, envValue) {
  const on = v => ["1", "on", "true", "yes"].includes(String(v == null ? "" : v).trim().toLowerCase());
  return flagValue != null && flagValue !== "" ? on(flagValue) : on(envValue);
}
// The app's board over the relay (rpc, below): --phone-relay-board on, else BRIDGE_PHONE_RELAY_BOARD. Off by default, and
// only ever on together with --phone-relay on.
export const phoneRelayBoardSetting = phoneRelaySetting;
// The relay URL: https only; plain http only to this Mac's loopback (tests). Answers {url} or {error}.
export function relayUrl(raw) {
  const s = String(raw == null || raw === "" ? "https://ntfy.sh" : raw).trim().replace(/\/+$/, "");
  let u; try { u = new URL(s); } catch { return {error: "not a URL: " + s.slice(0, 80)}; }
  if (u.username || u.password || u.search || u.hash) return {error: "the relay URL takes no user, query or fragment"};
  if (s.length > 100) return {error: "the relay URL is longer than 100 characters"};
  if (u.protocol === "https:") return {url: s};
  if (u.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname)) return {url: s};
  return {error: "the relay URL must be https:// (" + s.slice(0, 80) + ")"};
}

export const b64u = buf => Buffer.from(buf).toString("base64url");
export const unb64u = s => { if (typeof s !== "string" || !/^[A-Za-z0-9_-]*$/.test(s)) return null; return Buffer.from(s, "base64url"); };
const sha256 = data => crypto.createHash("sha256").update(data).digest();
const hkdf = (secret, info, n = 32) => Buffer.from(crypto.hkdfSync("sha256", secret, Buffer.from("roundhouse-relay-v1"), Buffer.from(info), n));

// From the pairing secret S (32 bytes, in the QR code) alone: the pairing key and topic, used for the two pairing
// messages only.
export function pairKeys(secret) {
  if (!Buffer.isBuffer(secret) || secret.length !== 32) throw new Error("the pairing secret is 32 bytes");
  return {key: hkdf(secret, "pair key"), topic: "rh-" + b64u(hkdf(secret, "pair topic", 16))};
}
// The channel: K = HKDF(X25519 shared secret, salt S), and from K the two topics and the pairing id. Someone who only saw
// the QR code (S and the bridge's public key) cannot compute it.
export function channelKeys(shared, secret) {
  if (!Buffer.isBuffer(shared) || shared.length !== 32) throw new Error("the shared secret is 32 bytes");
  const key = Buffer.from(crypto.hkdfSync("sha256", shared, secret, Buffer.from("roundhouse-relay-v1 channel key"), 32));
  const sub = (info, n) => Buffer.from(crypto.hkdfSync("sha256", key, Buffer.from("roundhouse-relay-v1"), Buffer.from(info), n));
  return {key, toPhone: "rh-" + b64u(sub("topic to-phone", 16)), toBridge: "rh-" + b64u(sub("topic to-bridge", 16)), pid: b64u(sub("pairing id", 16))};
}
// X25519: a fresh key pair (raw 32-byte public key, as CryptoKit's rawRepresentation), and the shared secret with a
// peer's raw public key (null for a bad key).
export function x25519Pair() {
  const {publicKey, privateKey} = crypto.generateKeyPairSync("x25519");
  return {privateKey, pub: Buffer.from(publicKey.export({format: "jwk"}).x, "base64url")};
}
export function x25519Shared(privateKey, peerB64u) {
  const raw = unb64u(peerB64u);
  if (!raw || raw.length !== 32) return null;
  try {
    const s = crypto.diffieHellman({privateKey, publicKey: crypto.createPublicKey({key: {kty: "OKP", crv: "X25519", x: b64u(raw)}, format: "jwk"})});
    return s.every(b => b === 0) ? null : s; // an all-zero secret means a small-order key
  } catch { return null; }
}
// What the QR code says: rhpair1:<S>:<the bridge's X25519 public key>:<relay URL>
export const pairPayload = (secret, bridgePub, url) => "rhpair1:" + b64u(secret) + ":" + b64u(bridgePub) + ":" + url;

// Seal an envelope (the exact plaintext bytes are returned too: a prompt's hash is over them).
export function seal(key, direction, env, {nonce = crypto.randomBytes(12)} = {}) {
  if (!DIRS.includes(direction)) throw new Error("bad direction");
  const plain = Buffer.from(JSON.stringify(env), "utf8");
  const c = crypto.createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(Buffer.from("rh1|v1|" + direction));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  const body = PREFIX + b64u(Buffer.concat([nonce, ct, c.getAuthTag()]));
  if (body.length > MAX_BODY) throw new Error("message too large for the relay (" + body.length + " bytes)");
  return {body, plain};
}
// Open a relay message: {env, plain} or null (wrong prefix, size, key, direction, tag, or not an envelope object).
export function open(key, direction, body) {
  if (typeof body !== "string" || !body.startsWith(PREFIX) || body.length > MAX_BODY) return null;
  const raw = unb64u(body.slice(PREFIX.length));
  if (!raw || raw.length < 12 + 16 + 2) return null;
  try {
    const d = crypto.createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    d.setAAD(Buffer.from("rh1|v1|" + direction));
    d.setAuthTag(raw.subarray(raw.length - 16));
    const plain = Buffer.concat([d.update(raw.subarray(12, raw.length - 16)), d.final()]);
    const env = JSON.parse(plain.toString("utf8"));
    if (!env || typeof env !== "object" || Array.isArray(env) || env.v !== 1 || typeof env.type !== "string" || typeof env.id !== "string" || !Number.isFinite(env.t) || !env.body || typeof env.body !== "object" || Array.isArray(env.body)) return null;
    return {env, plain};
  } catch { return null; }
}
export const newEnvelope = (type, body, now = Date.now()) => ({v: 1, type, id: b64u(crypto.randomBytes(16)), t: now, body});

// The text a phone signs for an envelope. The body is hashed as the exact JSON the phone sent (bodyJson): the envelope
// carries it as a string so no re-encoding can differ between Swift and Node.
export const envSigText = (direction, env) => ["rh1-env", direction, env.type, env.id, String(env.t), b64u(sha256(Buffer.from(String(env.bodyJson), "utf8")))].join("\n");
export const answerSigText = (pid, b) => ["rh1-answer", "v1", pid, b.ask, b.decision, b.ph, String(b.t), b.n].join("\n");
export const pairSigText = (env, b) => ["rh1-pair", env.id, String(env.t), b.x, b.device, b.approve, b.name].join("\n");

// A P-256 public key from its X9.63 form (65 bytes: 04 | x | y), as CryptoKit's x963Representation gives it; null if not one.
export function p256Key(x963b64u) {
  const raw = unb64u(x963b64u);
  if (!raw || raw.length !== 65 || raw[0] !== 4) return null;
  try { return crypto.createPublicKey({key: {kty: "EC", crv: "P-256", x: b64u(raw.subarray(1, 33)), y: b64u(raw.subarray(33))}, format: "jwk"}); } catch { return null; }
}
export function verifySig(pub, text, sigB64u) {
  const sig = unb64u(sigB64u);
  if (!pub || !sig || sig.length !== 64) return false;
  try { return crypto.verify("sha256", Buffer.from(text, "utf8"), {key: pub, dsaEncoding: "ieee-p1363"}, sig); } catch { return false; }
}
// The code the phone shows at pairing and the user types into the Mac's dialog: SHA-256 over the phone's three raw
// public keys (X25519, device, approve), 8 hex digits as XXXX-XXXX.
export function pairCode(xB64u, deviceB64u, approveB64u) {
  const h = sha256(Buffer.concat([xB64u, deviceB64u, approveB64u].map(k => unb64u(k) || Buffer.alloc(0)))).toString("hex").slice(0, 8).toUpperCase();
  return h.slice(0, 4) + "-" + h.slice(4);
}
export const promptHash = plain => b64u(sha256(plain));

// Ids and nonces seen in the last SEEN_MS: seen(x) is true when x was already there (and remembers it otherwise).
// from: [[x, at]] a previous run kept (createPhoneRelay's resume file); seen.dump() gives them back.
export function seenSet(now = () => Date.now(), ms = SEEN_MS, from = []) {
  const m = new Map(Array.isArray(from) ? from.filter(e => Array.isArray(e) && typeof e[0] === "string" && Number.isFinite(e[1])) : []);
  const sweep = t => { for (const [k, at] of m) if (t - at > ms) m.delete(k); };
  const seen = x => { const t = now(); sweep(t); if (m.has(x)) return true; m.set(x, t); return false; };
  seen.dump = () => { sweep(now()); return [...m]; };
  return seen;
}

// ---- the relay protocol's version (to-do #333). The app sends its own as `pv` on every rpc; the bridge answers each
// call with what that version reads, and puts its own on every rpc-reply piece. A version below PROTOCOL_MIN is answered
// 426 "update-app" (the app says "Update the app", never "not answering"). The history:
//   1  the app of f0545b47 and before: answers of at most RPC_MAX_CHUNKS pieces; it sends no pv.
//   2  long answers (a picture's, up to RPC_LONG_CHUNKS pieces, each with the whole answer's size and sha), ?thumb=1, pv.
// An rpc with no pv is version 1, unless it asks for ?thumb=1 (the builds of e5b4e0b7 to c1edf569: version 2 with no pv).
export const PROTOCOL = 2, PROTOCOL_MIN = 1;
export function rpcProtocolOf(b) {
  if (b && Number.isInteger(b.pv) && b.pv >= 0 && b.pv < 1000) return b.pv;
  return b && typeof b.path === "string" && /[?&]thumb=1(&|$)/.test(b.path) ? 2 : 1;
}
// The most pieces one answer may take for this call: a picture's (rpcLongAnswerOk) to an app that reads long answers.
export const rpcAnswerMax = (pv, method, pathname) => pv >= 2 && rpcLongAnswerOk(method, pathname) ? RPC_LONG_CHUNKS : RPC_MAX_CHUNKS;
export const UPDATE_APP = "Update the app: this bridge is newer than the app and no longer speaks its relay protocol";

export const POLL_MAX_BYTES = 256 * 1024, POLL_MAX_MSGS = 200;
// A phone → bridge envelope, checked: decrypts, fresh, unseen, body carried as bodyJson and signed by the device key.
// Answers {env, body} or {error}. devicePub null: the signature check is the caller's (the pair message brings its key).
export function readFromPhone(key, devicePub, body, seen, now = Date.now()) {
  const o = open(key, "to-bridge", body);
  if (!o) return {error: "does not decrypt (not ours)"};
  const env = o.env;
  if (typeof env.bodyJson !== "string") return {error: "no bodyJson"};
  let b; try { b = JSON.parse(env.bodyJson); } catch { return {error: "bodyJson is not JSON"}; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return {error: "bodyJson is not an object"};
  if (!(Math.abs(now - env.t) <= SKEW_MS)) return {error: "stale or future time", ageMs: now - env.t};
  if (!/^[A-Za-z0-9_-]{22}$/.test(env.id)) return {error: "bad id"};
  if (devicePub && !verifySig(devicePub, envSigText("to-bridge", env), env.sig)) return {error: "device signature does not verify"};
  if (seen("env:" + env.id)) return {error: "replayed envelope"};
  return {env, body: b};
}

// The log's words for a stale message's age (to-do #402): one signed minutes before is what a Mac that slept (or a
// bridge that was off) reads when it wakes, never something to run late.
export function staleWords(ageMs) {
  if (!Number.isFinite(ageMs)) return "";
  if (ageMs < 0) return " (dated " + Math.round(-ageMs / 1000) + " s ahead of this Mac's clock)";
  const min = Math.round(ageMs / 60000);
  return " (sent " + (min >= 1 ? min + " min" : Math.round(ageMs / 1000) + " s") + " ago: this Mac was asleep or the bridge was off then)";
}

// The relay's HTTP side (ntfy's API). fetchImpl is injectable for tests; every call has a timeout. socket(): the
// Roundhouse relay's held-open listener (relay/src/core.mjs GET /<topic>/ws), which replaces polling.
// A poll may carry up to 200 messages of 4 KB (a picture's pieces), so it gets longer than a post.
export function relayClient(base, {fetchImpl = globalThis.fetch, timeoutMs = 3000, pollTimeoutMs = 10000, WebSocketImpl = globalThis.WebSocket} = {}) {
  const call = async (url, init, ms = timeoutMs) => {
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), ms);
    try { return await fetchImpl(url, {...init, signal: ctl.signal}); } finally { clearTimeout(timer); }
  };
  return {
    async post(topic, body) {
      const r = await call(base + "/" + topic, {method: "POST", headers: {"content-type": "text/plain", "firebase": "no"}, body});
      if (!r.ok) throw new Error("relay answered " + r.status);
      return true;
    },
    // Messages after `since` (a relay message id or a unix time in seconds): [{id, message}], oldest first.
    async poll(topic, since) {
      const r = await call(base + "/" + topic + "/json?poll=1&since=" + encodeURIComponent(String(since)), {method: "GET"}, pollTimeoutMs);
      if (!r.ok) throw new Error("relay answered " + r.status);
      const text = (await r.text()).slice(0, POLL_MAX_BYTES);
      return text.split("\n").slice(0, POLL_MAX_MSGS).filter(Boolean).map(l => { try { return JSON.parse(l); } catch { return null; } })
        .filter(m => m && m.event === "message" && typeof m.id === "string" && typeof m.message === "string").map(m => ({id: m.id, message: m.message}));
    },
    // One WebSocket on a topic: the kept messages after `since`, then each new one, to onMessage({id, message}).
    // Answers {send, close}; onOpen / onClose(code) tell the caller (which reconnects).
    // "pong" is the relay's answer to our "ping" (Cloudflare answers it without waking the topic): onPong, the heartbeat.
    socket(topic, since, {onMessage, onOpen = () => {}, onClose = () => {}, onUnreadable = () => {}, onPong = () => {}}) {
      const ws = new WebSocketImpl(base.replace(/^http/, "ws") + "/" + topic + "/ws?since=" + encodeURIComponent(String(since)));
      let done = false;
      const end = code => { if (!done) { done = true; onClose(code); } };
      ws.onopen = () => onOpen();
      ws.onmessage = e => {
        if (typeof e.data !== "string") return onUnreadable("not text");
        if (e.data === "pong") return onPong();
        if (e.data.length > 16384) return onUnreadable("longer than 16 KB");
        let m; try { m = JSON.parse(e.data); } catch { return onUnreadable("not JSON"); }
        if (m && m.event === "message" && typeof m.id === "string" && typeof m.message === "string") onMessage({id: m.id, message: m.message});
        else if (!(m && m.event && m.event !== "message")) onUnreadable("not a relay message");
      };
      ws.onclose = e => end(e && e.code || 1006);
      ws.onerror = () => { try { ws.close(); } catch { /* closed */ } end(1006); };
      return {send: t => { try { ws.send(t); } catch { /* closing */ } }, close: () => { done = true; try { ws.close(); } catch { /* closed */ } }};
    },
    // Today's usage of a topic on the Roundhouse relay ({day, requests, ...}), or null (ntfy.sh, an older relay).
    async usage(topic) {
      const r = await call(base + "/" + topic + "/usage", {method: "GET"});
      if (!r.ok) return null;
      const j = await r.json().catch(() => null);
      return j && typeof j.day === "string" && Number.isFinite(j.requests) ? j : null;
    },
  };
}

// Cloudflare's free plan: 100,000 requests a day, reset at 00:00 UTC. The board warns at 80% and alarms at 95%.
export const FREE_DAILY = 100000, USAGE_WARN = 80, USAGE_ERROR = 95;
export const usageLevel = pct => pct >= USAGE_ERROR ? "error" : pct >= USAGE_WARN ? "warn" : "ok";
// The bridge's view of the relay's count for today: {today, limit, pct, level, day, source: "relay"}. Only this bridge's
// device topics, as the relay counted them: Cloudflare's own number (bridge/cfusage.mjs, source "cloudflare") is higher
// (the account's other requests, old pairings' topics, requests the Worker answers itself).
export function usageSummary(parts, limit = FREE_DAILY) {
  const ok = parts.filter(Boolean);
  if (!ok.length) return null;
  const day = ok.map(p => p.day).sort().pop(), today = ok.filter(p => p.day === day).reduce((n, p) => n + p.requests, 0);
  const raw = today / limit * 100, pct = Math.round(raw * 10) / 10;
  return {today, limit, pct, level: usageLevel(raw), day, source: "relay"};
}

// ---- the bridge's side: pairing, the pairing file, sending, polling, dispatch. Built only when the setting is on.
export const IDLE_MS = 30 * 24 * 3600e3;   // a pairing unused this long is void
export const POLL_MS = 6000;               // ntfy.sh allows about one request per 5 s per address, with a burst
const printable = (v, n) => String(v == null ? "" : v).replace(/[^\x20-\x7e]/g, "").trim().slice(0, n);

// ---- the app's board over the channel (docs/phone-approvals.md "The app over the relay"). The phone sends
// rpc {rid, method, path, app, body, etag}, signed by its device key (no Face ID; method GET, POST, or DELETE only on the
// native routes that name it: a chat job's Stop, a Write part job's cancel), so the allowlist is the app's board's
// list exactly (bridge/board.mjs APP_BOARD_ROUTES and BOARD_ID_ROUTES): never a decision (Allow / Deny), pairing, forget,
// notices or anything else. The server then runs the call through its own app-board gate, so the board's narrowing and
// caps apply again. The answer is rpc-reply {rid, i, n, status, type, etag, z, data}: the response bytes, raw-deflated,
// base64url, cut into RPC_CHUNK-character pieces (each relay message stays under 4 KB); or {rid, i: 0, n: 1, status,
// type, etag, same: true} when the phone already holds those exact bytes (its etag matches).
// A send, and the pairing message, may also say deviceKind (iPad, iPhone or Mac; to-do #3047): where a chat message came from.
export const RPC_CHUNK = 2400, RPC_MAX_CHUNKS = 96, RPC_BODY_MAX = 2500, RPC_RESPONSE_MAX = 4 * 1024 * 1024;
export const RPC_QUERY_RE = /^[A-Za-z0-9._~%&=+:,-]*$/;
// A long request (a picture, a long message): its body does not fit one envelope, so the phone sends the rpc as a head,
// {rid, method, path, app, parts: n, size, sha, type} with no body, then n rpc-part envelopes {rid, i, data}: the body's
// bytes, base64url, cut into RPC_PART_CHUNK characters (each relay message stays under 4 KB). Every piece is its own
// envelope, signed by the device key, fresh and unseen like any other. The bridge runs the call only when every piece
// came and the bytes' length and sha256 are the head's (rpcAssembler); then the same route, checks and caps apply as
// for a short call. A picture is POST /v1/shot, image/png or image/jpeg, at most RPC_UPLOAD_MAX (the phone shrinks a
// bigger one); a long JSON body is at most the board's own BOARD_BODY_MAX (a chat turn's, RPC_CHAT_MAX; a Write part
// start's, RPC_WRITE_PART_MAX).
export const RPC_PART_CHUNK = 2400, RPC_UPLOAD_MAX = 1024 * 1024, RPC_OPEN_MAX = 2, RPC_PART_MS = 3 * 60 * 1000;
// A dictation clip (to-do #305) is POST /v1/transcribe, application/x-nr-dictation (one JSON line, then 16 kHz AAC: about
// 240 KB a minute), at most RPC_UPLOAD_MAX too (about 4 minutes; a longer one keeps the phone's own words).
export const RPC_DICTATION_TYPE = "application/x-nr-dictation";
// A file from the iPhone or iPad (story #277) is POST /v1/file?name=…, application/octet-stream, at most RPC_UPLOAD_MAX: it
// cannot be shrunk as a picture is, so a bigger one is refused with "at most 1 MB" (on the Mac's network it may be 10 MB).
export const RPC_FILE_TYPE = "application/octet-stream";
export const RPC_LONG_TYPES = Object.freeze({"application/json": BOARD_BODY_MAX, "image/png": RPC_UPLOAD_MAX, "image/jpeg": RPC_UPLOAD_MAX, [RPC_DICTATION_TYPE]: RPC_UPLOAD_MAX, [RPC_FILE_TYPE]: RPC_UPLOAD_MAX});
// A chat turn (POST /v1/chat/completions, to-do #349) carries the whole conversation and the app's tool list: its JSON
// may be longer than the board's, up to RPC_UPLOAD_MAX like a picture.
export const RPC_CHAT_PATH = "/v1/chat/completions", RPC_CHAT_MAX = RPC_UPLOAD_MAX;
// A Write part start (POST /v1/parts/<id>, to-do #443) carries the other parts' notes and, for a Claude writer, the bars
// as text: its JSON may be longer than the board's, up to the parts route's own cap (bridge/addons/write-part/addon.mjs BODY_MAX).
export const RPC_WRITE_PART_MAX = 256 * 1024;
// A chat turn's two headers, carried in the rpc as fields (the bridge sets them on its own call): song (x-nr-song, the
// chat's session key; the bridge's sanitizeSongKey characters) and job (x-nr-job, the bridge's job id rule). Only a chat
// turn carries them.
export const RPC_SONG_RE = /^[\w./:@ -]{1,160}$/, RPC_JOB_RE = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/;
// The routes whose body is not JSON, and the types each takes (only in pieces).
const RPC_RAW_ROUTES = Object.freeze({"/v1/shot": ["image/png", "image/jpeg"], "/v1/transcribe": [RPC_DICTATION_TYPE], "/v1/file": [RPC_FILE_TYPE]});
export const rpcPartsFor = size => Math.max(1, Math.ceil(Math.ceil(size * 4 / 3) / RPC_PART_CHUNK)); // unpadded base64url
export const RPC_PARTS_MAX = rpcPartsFor(RPC_UPLOAD_MAX);
// Why a JSON body may not go (a short call's body, or a long one once joined), or "".
function rpcJsonError(pathname, text) {
  let o; try { o = JSON.parse(text); } catch { return "the app's board sends JSON"; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return "the app's board sends a JSON object";
  if (pathname.startsWith("/v1/asks/") && Object.prototype.hasOwnProperty.call(o, "decision")) return "the app's board never decides a card";
  return "";
}
// A phone's rpc body, checked in full: {rid, method, path, pathname, app, body, etag[, long]}, or {error[, rid]} (with a
// rid the phone is told why; without one there is no one to tell). long: {n, size, sha, type} for a head (above).
export function rpcCheck(b, {min = PROTOCOL_MIN} = {}) {
  if (!b || typeof b !== "object" || typeof b.rid !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(b.rid)) return {error: "bad rid"};
  const fail = error => ({rid: b.rid, error});
  const pv = rpcProtocolOf(b);
  if (pv < min) return {rid: b.rid, error: UPDATE_APP + " (the app's protocol " + pv + ", this bridge's at least " + min + ")", code: "update-app", status: 426, pv};
  if (b.method !== "GET" && b.method !== "POST" && b.method !== "DELETE") return fail("the app's board only reads (GET) and sends (POST); DELETE only stops a chat job or a Write part job");
  if (typeof b.path !== "string" || b.path.length > 1024 || !b.path.startsWith("/") || b.path.includes("#")) return fail("the app's board may not do this");
  const q = b.path.indexOf("?"), pathname = q < 0 ? b.path : b.path.slice(0, q), query = q < 0 ? "" : b.path.slice(q + 1);
  if (!RPC_QUERY_RE.test(query)) return fail("the app's board may not do this");
  let parsed; try { parsed = new URL(pathname, "http://x").pathname; } catch { return fail("the app's board may not do this"); }
  if (parsed !== pathname || /(^|\/)\.\.?(\/|$)/.test(pathname)) return fail("the app's board may not do this"); // nothing the URL parser would fold
  if (RPC_ADMIN_PATHS.has(pathname) && b.method === "POST") return fail("bridge settings and restart need Face ID: the app's Bridge settings send them signed (admin), never as a board call");
  if (!appBoardRouteOk(b.method, pathname) && !appNativeRelayRouteOk(b.method, pathname)) return fail("the app's board may not do this");
  const app = appBoardAppOf(b.app);
  if (app.error) return fail(app.error);
  if (b.etag != null && (typeof b.etag !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(b.etag))) return fail("bad etag");
  const chat = pathname === RPC_CHAT_PATH && b.method === "POST";
  if (b.song != null && (!chat || typeof b.song !== "string" || !RPC_SONG_RE.test(b.song))) return fail(chat ? "bad song" : "only a chat turn names a song");
  if (b.job != null && (!chat || typeof b.job !== "string" || !RPC_JOB_RE.test(b.job))) return fail(chat ? "bad job" : "only a chat turn names a job");
  const shot = pathname === "/v1/shot", file = pathname === "/v1/file", raw = Object.prototype.hasOwnProperty.call(RPC_RAW_ROUTES, pathname) ? RPC_RAW_ROUTES[pathname] : null, ok = {rid: b.rid, method: b.method, path: b.path, pathname, app: app.app, body: null, etag: b.etag || "", pv};
  if (deviceKindOf(b.deviceKind)) ok.deviceKind = b.deviceKind; // iPad, iPhone or Mac (to-do #3047); an older app says nothing, a word this bridge does not know is not said
  if (pathname === "/v1/terminal") for (const k of ["appName", "appVersion", "deviceName"]) if (typeof b[k] === "string") ok[k] = b[k].slice(0, 100); // story #625: a message names its app and device (bridge/board.mjs saidOf cleans them); an older app says nothing
  if (chat) { if (b.song != null) ok.song = b.song; if (b.job != null) ok.job = b.job; }
  if (b.parts != null) { // a long request's head: the body follows in pieces
    if (b.method !== "POST" || b.body != null) return fail("only a send comes in pieces, and its body is in the pieces");
    const partsStart = PARTS_JOB_RE.test(pathname) && b.type === "application/json";
    const max = chat && b.type === "application/json" ? RPC_CHAT_MAX : partsStart ? RPC_WRITE_PART_MAX : Object.prototype.hasOwnProperty.call(RPC_LONG_TYPES, b.type) ? RPC_LONG_TYPES[b.type] : 0;
    if (!max) return fail("a long request is JSON, a picture as image/png or image/jpeg, a file as " + RPC_FILE_TYPE + ", or a dictation clip");
    if (raw ? !raw.includes(b.type) : b.type !== "application/json") {
      if (pathname === "/v1/transcribe") return fail("a dictation clip is " + RPC_DICTATION_TYPE);
      if (file) return fail("a file is " + RPC_FILE_TYPE);
      if (b.type === RPC_FILE_TYPE) return fail("only POST /v1/file takes a file");
      return fail(shot ? "a picture is image/png or image/jpeg" : b.type === RPC_DICTATION_TYPE ? "only POST /v1/transcribe takes a dictation clip" : "only POST /v1/shot takes a picture");
    }
    if (!Number.isInteger(b.size) || b.size < 1 || b.size > max) return fail(shot || file ? "too big to send through the relay (at most 1 MB)" : "too long to send through the relay");
    if (b.parts !== rpcPartsFor(b.size)) return fail("the pieces do not add up to the size");
    if (typeof b.sha !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(b.sha)) return fail("bad sha");
    return {...ok, long: {n: b.parts, size: b.size, sha: b.sha, type: b.type}};
  }
  if (shot) return fail("a picture comes in pieces through the relay");
  if (file) return fail("a file comes in pieces through the relay");
  if (raw) return fail("a dictation clip comes in pieces through the relay");
  if (b.method !== "POST") { if (b.body != null) return fail(b.method === "GET" ? "a read carries no body" : "a stop carries no body"); }
  else if (b.body != null) {
    if (typeof b.body !== "string" || Buffer.byteLength(b.body) > RPC_BODY_MAX) return fail("too long to send in one message: send it in pieces");
    const e = rpcJsonError(pathname, b.body);
    if (e) return fail(e);
    ok.body = b.body;
  }
  return ok;
}
// Long requests' pieces, kept until each call is whole (the bridge's side of the head and rpc-part, above). At most
// maxOpen calls at a time; a call whose pieces have not all come ttlMs after its head is dropped (unanswered: the phone
// gives up on its own). start(c): a checked head, {ok} or {error}. piece(b): an rpc-part's body: null while pieces are
// missing, {call} (the head's call with bodyBuf and type) when it is whole, {error[, rid]} otherwise (with a rid, the
// call is dropped and the phone is told why; a piece for no open call has no one to tell).
export function rpcAssembler({now = () => Date.now(), maxOpen = RPC_OPEN_MAX, ttlMs = RPC_PART_MS} = {}) {
  const open = new Map();
  const sweep = () => { for (const [r, a] of open) if (now() - a.at > ttlMs) open.delete(r); };
  return {
    start(c) {
      sweep();
      if (!c || !c.long) return {error: "not a long request"};
      if (open.has(c.rid)) return {error: "that call is already open"};
      if (open.size >= maxOpen) return {error: "slow down: another long request is still on its way", busy: true}; // to-do #2270: a 429, tried again
      open.set(c.rid, {c, at: now(), parts: new Array(c.long.n).fill(null), got: 0});
      return {ok: true};
    },
    // from: the sending device's pid (the head's c.to); a piece from another device is a piece for no open call
    piece(b, from) {
      sweep();
      const a = b && typeof b === "object" && typeof b.rid === "string" ? open.get(b.rid) : null;
      if (!a || (from != null && a.c.to != null && a.c.to !== from)) return {error: "a piece for no open call"};
      const {n, size, sha, type} = a.c.long, last = n - 1, drop = error => { open.delete(b.rid); return {rid: b.rid, error}; };
      if (!Number.isInteger(b.i) || b.i < 0 || b.i > last) return drop("a piece out of range");
      if (typeof b.data !== "string" || !/^[A-Za-z0-9_-]+$/.test(b.data) || b.data.length > RPC_PART_CHUNK || (b.i < last && b.data.length !== RPC_PART_CHUNK)) return drop("a bad piece");
      if (a.parts[b.i] != null) return a.parts[b.i] === b.data ? null : drop("two different pieces in one place");
      a.parts[b.i] = b.data;
      if (++a.got < n) return null;
      open.delete(b.rid);
      const buf = unb64u(a.parts.join(""));
      if (!buf || buf.length !== size || b64u(sha256(buf)) !== sha) return {rid: b.rid, error: "the pieces do not match their head"};
      if (type === "application/json") { const e = rpcJsonError(a.c.pathname, buf.toString("utf8")); if (e) return {rid: b.rid, error: e}; }
      return {call: {...a.c, bodyBuf: buf, type}};
    },
    open: () => { sweep(); return open.size; },
  };
}
// The phone's side (tests; the Swift twin is PhoneRelay.rpcSplit): a long request's head fields and its pieces.
export function rpcSplit(rid, buf, type) {
  const data = b64u(buf), n = rpcPartsFor(buf.length);
  return {head: {parts: n, size: buf.length, sha: b64u(sha256(buf)), type}, pieces: Array.from({length: n}, (_, i) => ({rid, i, data: data.slice(i * RPC_PART_CHUNK, (i + 1) * RPC_PART_CHUNK)}))};
}
// ---- bridge settings and restart from the phone (to-do #290; bridge/settings.mjs). Never an rpc (the device key alone is
// on the phone without Face ID): the phone sends admin {rid, op, args, t, n, asig}, asig by its APPROVE key (Face ID, as
// an Allow) over adminSigText; the bridge answers with rpc-reply under the same rid. op: settings (args: the change, JSON
// text), restart (args "{}") or forget (args {id}: one paired device, this one or another). A relay setting changes only at the next restart, and a restart happens only after its
// answer is sent, so turning the relay off from the phone never cuts off the answer it is waiting for.
export const RPC_ADMIN_PATHS = new Set(["/v1/bridge/settings", "/v1/bridge/restart"]);
export const ADMIN_OPS = ["settings", "restart", "forget"]; // forget (to-do #341): args {id}, a paired device's pid
export const adminSigText = (pid, b) => ["rh1-admin", "v1", pid, b.rid, b.op, b64u(sha256(Buffer.from(String(b.args), "utf8"))), String(b.t), b.n].join("\n");
// {rid, op, args (an object)} or {error[, rid]}. verify(text, sig): the paired phone's approve key; nonceSeen(n): replay.
export function adminCheck(b, {pid, verify, nonceSeen, now = Date.now()}) {
  if (!b || typeof b !== "object" || typeof b.rid !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(b.rid)) return {error: "bad rid"};
  const fail = error => ({rid: b.rid, error});
  if (!ADMIN_OPS.includes(b.op)) return fail("no such bridge action");
  if (typeof b.args !== "string" || Buffer.byteLength(b.args) > RPC_BODY_MAX) return fail("bad args");
  let args; try { args = JSON.parse(b.args); } catch { return fail("args are not JSON"); }
  if (!args || typeof args !== "object" || Array.isArray(args)) return fail("args are not a JSON object");
  if (!Number.isFinite(b.t) || Math.abs(now - b.t) > SKEW_MS) return fail("stale or future time");
  if (typeof b.n !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(b.n)) return fail("bad nonce");
  if (typeof b.asig !== "string" || !verify(adminSigText(pid, b), b.asig)) return fail("not signed with Face ID (approve key)");
  if (nonceSeen(b.n)) return fail("replayed");
  return {rid: b.rid, op: b.op, args};
}
export const rpcEtag = buf => b64u(crypto.createHash("sha256").update(buf).digest().subarray(0, 16));
// A long answer (to-do #321): a picture he sent or the AI's (GET /v1/shots/<name>, /v1/images/<id>) may take up to
// RPC_LONG_CHUNKS pieces instead of RPC_MAX_CHUNKS (about 430 KB of picture instead of 170 KB); every other answer keeps
// the short cap. Every piece of a long answer also carries the whole answer's size and sha256 (the phone checks them
// after joining, as the bridge checks a long request's head). The cap stays under the relay's KEEP_COUNT (300 kept
// messages a topic: a phone that polls must still find every piece) and well under its POSTS_PER_MIN (600), and the
// bridge sends one long answer at a time. ?thumb=1 on those routes answers a smaller JPEG (the app asks for it), so a
// long answer is the exception: a picture bigger than the cap even then is answered 413 "too large".
export const RPC_LONG_CHUNKS = 240;
export const RPC_PICTURE_RE = /^\/v1\/(shots|images)\//;
export const rpcLongAnswerOk = (method, pathname) => method === "GET" && RPC_PICTURE_RE.test(String(pathname));
// The rpc-reply bodies for one answer (each is one envelope's body), or null when it is too big for the relay.
// deflated: the raw-deflated bytes when the caller already has them (the server deflates without blocking).
// max: the most pieces (RPC_LONG_CHUNKS for a picture's answer); past RPC_MAX_CHUNKS each piece carries size and sha.
// pv: the bridge's PROTOCOL, on every piece (the bridge always sends it; the shared vectors are of a piece without).
export function rpcReplies(rid, status, type, buf, etag = "", deflated = null, max = RPC_MAX_CHUNKS, {pv} = {}) {
  const tag = rpcEtag(buf), head = {rid, status, type: String(type || "").slice(0, 100), etag: tag, ...(pv != null ? {pv} : {})};
  if (etag && etag === tag && status === 200) return [{...head, i: 0, n: 1, same: true}];
  const data = b64u(deflated || zlib.deflateRawSync(buf)), n = Math.max(1, Math.ceil(data.length / RPC_CHUNK));
  if (n > Math.min(max, RPC_LONG_CHUNKS)) return null;
  const whole = n > RPC_MAX_CHUNKS ? {size: buf.length, sha: b64u(sha256(buf))} : {};
  return Array.from({length: n}, (_, i) => ({...head, ...whole, i, n, z: "deflate-raw", data: data.slice(i * RPC_CHUNK, (i + 1) * RPC_CHUNK)}));
}
// The phone's side of rpcReplies (tests; the Swift twin is PhoneRelay.rpcJoin): the bytes, from all n pieces.
export const rpcJoin = parts => zlib.inflateRawSync(unb64u([...parts].sort((a, b) => a.i - b.i).map(p => p.data).join("")));
// The phone's whole check (tests; the Swift twin is PhoneRelay.read + rpcJoin): the bytes, or null when a piece is
// missing, out of range, or the pieces disagree; a long answer (n > RPC_MAX_CHUNKS) must carry size and sha, and match them.
export function rpcJoinChecked(parts) {
  if (!parts.length) return null;
  const {n, size, sha} = parts[0];
  if (!Number.isInteger(n) || n < 1 || n > RPC_LONG_CHUNKS || parts.length !== n || new Set(parts.map(p => p.i)).size !== n || parts.some(p => !Number.isInteger(p.i) || p.i < 0 || p.i >= n || p.n !== n || p.size !== size || p.sha !== sha)) return null;
  if (n > RPC_MAX_CHUNKS && (!Number.isInteger(size) || typeof sha !== "string")) return null;
  let buf; try { buf = rpcJoin(parts); } catch { return null; }
  if (size != null && (buf.length !== size || b64u(sha256(buf)) !== sha)) return null;
  return buf;
}

// createPhoneRelay({url, dir, codeDialog, hasWork, log, fetchImpl, now, pollMs}) — url: a checked relay URL; dir: the
// pairing folder (<state>/phone-relay); codeDialog(text): the Mac dialog, answers the typed code or null; hasWork():
// whether something waits on the phones (the bridge polls their topics only then).
// board: the app's board rides the channel too (rpc): while paired, the bridge then polls each phone's topic all the
// time, every idleMs, and every fastMs for ACTIVE_MS after that phone last sent something.
// live: on the Roundhouse relay (not ntfy.sh) the bridge holds a WebSocket on each phone's topic instead of polling it
// (an idle socket costs nothing; docs/phone-approvals.md "What it costs"), and polls only while that socket is down.
//
// Several devices (to-do #341): every paired iPhone or iPad has its own channel (its own key exchange, so its own key,
// topics and pairing id `pid`, which is also its id here), its own cursor and socket. Pairing adds one; Forget removes
// one. The pairing file keeps the list ({v: 2, devices: [...]}); the first device's fields stay at the top level too,
// so a bridge from before this still reads that one. A single-device file from before is read as a list of one and
// rewritten in the list form at once: nothing to pair again.
export const ACTIVE_MS = 2 * 60 * 1000;
export const SOCKET_PING_MS = 45000;           // Cloudflare closes a WebSocket that is silent for about 100 s
// A socket that has not answered a ping (nor sent anything) this long after it is dead though no close came (the Mac
// slept, the network moved, the relay lost it; to-do #402): closed and opened again at once, and polled meanwhile.
export const SOCKET_PONG_MS = 15000;
// A timer tick this late means the Mac slept in between: every socket is pinged at once, so a dead one is found in
// SOCKET_PONG_MS instead of at the next ping.
export const WAKE_GAP_MS = 30000;
export const USAGE_EVERY_MS = 10 * 60 * 1000;   // the relay's count for today, read this often while paired (2 requests a device)
export const MAX_DEVICES = 8;                   // the user's few iPhones and iPads, never an open-ended list
export const isNtfy = url => /^https:\/\/ntfy\.sh$/.test(url);
// ---- surviving a restart (to-do #333). The bridge keeps, in <dir>/resume.json, where it is on the phone's topic (the
// last relay message it handled), the relay ids of the last RESUME_IDS it handled, and the envelope ids it saw (SEEN_MS):
// a new run starts its socket after that message, never 30 s back, so a call the last run already answered (a chat
// message he sent) never runs twice, and a message that came twice (by the poll and by the socket) is handled once,
// quietly. Written at most every RESUME_WRITE_MS, and at stop.
export const RESUME_FILE = "resume.json", RESUME_IDS = 500, RESUME_WRITE_MS = 250;
// ---- a phone's message dropped or unreadable: one log line per reason at most every NOTE_EVERY_MS, the next one
// saying how many more there were meanwhile. So a flood (a replay, a stranger on the topic) is seen, not a wall.
export const NOTE_EVERY_MS = 10000;
export function noteGate(log, {now = () => Date.now(), everyMs = NOTE_EVERY_MS} = {}) {
  const last = new Map();
  return (reason, line) => {
    const t = now(), r = last.get(reason);
    if (r && t - r.at < everyMs) { r.more++; return false; }
    log(line + (r && r.more ? ` (and ${r.more} more like it in the last ${Math.round((t - r.at) / 1000)} s)` : ""));
    last.set(reason, {at: t, more: 0});
    return true;
  };
}
// ---- the relay's per-topic cap (relay/src/core.mjs POSTS_PER_MIN, 600 a minute): the bridge counts its own posts to
// the phone's topic. A picture's long answer waits while the last minute holds PACE_LONG_MAX (480) of them, so the short
// answers (status, the chat) always have room; a post the relay still refuses (429) is sent again after 1, 2 and 4 s.
export const PACE_LONG_MAX = 480, POST_RETRY_MS = [1000, 2000, 4000];
export const pollCadence = url => isNtfy(url) ? {idleMs: 15000, fastMs: POLL_MS} : {idleMs: 5000, fastMs: 1000};
// One stored device, checked: the parsed keys added, or null (why goes to log).
function deviceFrom(j, log, where) {
  const key = unb64u(j && j.key), device = p256Key(j && j.device), approve = p256Key(j && j.approve);
  if (!key || key.length !== 32 || !device || !approve || !/^rh-[\w-]{22}$/.test(j.toPhone) || !/^rh-[\w-]{22}$/.test(j.toBridge) || typeof j.pid !== "string" || !/^[\w-]{22}$/.test(j.pid)) { log(`phone relay: ignoring a device in ${where}: bad shape`); return null; }
  const {keyBuf, devicePub, approvePub, rt, devices, ...plain} = j; // a v2 file's top level mirrors its first device
  return {...plain, v: 1, keyBuf: key, devicePub: device, approvePub: approve, rt: {cursor: null, sock: null, sockOpen: false, sockFails: 0, sockRetryAt: 0, sockPingAt: 0, chain: Promise.resolve(), activeAt: 0, touchedAt: 0, seenAt: 0, lastBoardPoll: 0, usage: []}};
}
const plainOf = d => { const {keyBuf, devicePub, approvePub, rt, ...plain} = d; return plain; };

export function createPhoneRelay({url, dir, codeDialog, hasWork = () => false, log = () => {}, fetchImpl, WebSocketImpl = globalThis.WebSocket, live, local = false, now = () => Date.now(), pollMs = POLL_MS, board = false, idleMs, fastMs, usageEveryMs = USAGE_EVERY_MS, cfUsage = null, retryMs = POST_RETRY_MS, paceMax = PACE_LONG_MAX, pingMs = SOCKET_PING_MS, pongMs = SOCKET_PONG_MS, sleep = ms => new Promise(r => setTimeout(r, ms))}) {
  const cad = pollCadence(url);
  idleMs = idleMs || cad.idleMs; fastMs = fastMs || cad.fastMs;
  if (live == null) live = !isNtfy(url) && typeof WebSocketImpl === "function";
  const relay = relayClient(url, {fetchImpl, WebSocketImpl});
  // local (to-do #351): the bridge's own relay at /relay/ (bridge/localrelay.mjs), for a browser paired by direct
  // address. A device paired through it has via "local": its two topics live here, in memory, and the bridge reads
  // them in process (always "live"); everything else about it is any device's.
  const localRelay = local ? createLocalRelay({allowed: t => localAllowed(t), now}) : null, localClient = localRelay && localRelay.client();
  const relayOf = d => d.via === "local" && localClient ? localClient : relay;
  const liveOf = d => d.via === "local" ? !!localClient : live;
  function localAllowed(topic) {
    if (pairing && topic === pairing.pk.topic && now() < pairing.expiresAt + 60000) return true; // the browser reads "paired" just after
    return devices.some(d => d.via === "local" && (d.toBridge === topic || d.toPhone === topic));
  }
  const file = dir + "/pairing.json", resumeFile = dir + "/" + RESUME_FILE;
  const handlers = new Map(), note = noteGate(log, {now});
  let devices = loadDevices(), pairing = null, lastNote = "", polling = false;
  const byPid = pid => devices.find(d => d.pid === pid) || null;
  const canApprove = d => d.kind !== "browser";
  const info = d => ({pid: d.pid, name: d.name, ...(d.kind ? {kind: d.kind} : {}), ...(d.deviceKind ? {deviceKind: d.deviceKind} : {}), ...(d.via ? {via: d.via} : {})});
  // where the last run left off, per device (RESUME_FILE): {v: 2, devices: {<pid>: {cursor, ids}}, seen}. A device not
  // in it (just paired, or the file is gone) starts 30 s back, as before.
  const resumed = loadResume(), seen = seenSet(now, SEEN_MS, resumed.seen);
  for (const d of devices) resumeDevice(d);
  function loadResume() {
    let j; try { j = JSON.parse(fs.readFileSync(resumeFile, "utf8")); } catch { return {devices: {}, seen: []}; }
    if (j && typeof j.pid === "string" && !j.devices) j = {devices: {[j.pid]: {cursor: j.cursor, ids: j.ids}}, seen: j.seen}; // the one-device form
    return {devices: j && j.devices && typeof j.devices === "object" && !Array.isArray(j.devices) ? j.devices : {}, seen: j && Array.isArray(j.seen) ? j.seen : []};
  }
  function resumeDevice(d) {
    const r = resumed.devices[d.pid] || {};
    d.rt.cursor = typeof r.cursor === "string" && /^[A-Za-z0-9]{1,32}$/.test(r.cursor) ? r.cursor : null;
    d.rt.handled = new Set(Array.isArray(r.ids) ? r.ids.filter(x => typeof x === "string" && x.length <= 64).slice(-RESUME_IDS) : []);
    d.rt.posted = [];
  }
  let resumeTimer = null;
  function saveResume() {
    if (resumeTimer) { clearTimeout(resumeTimer); resumeTimer = null; }
    try {
      if (!devices.length) { fs.rmSync(resumeFile, {force: true}); return; }
      fs.mkdirSync(dir, {recursive: true, mode: 0o700});
      const tmp = resumeFile + "." + process.pid + ".tmp";
      const per = Object.fromEntries(devices.map(d => [d.pid, {cursor: d.rt.cursor, ids: [...d.rt.handled].slice(-RESUME_IDS)}]));
      fs.writeFileSync(tmp, JSON.stringify({v: 2, devices: per, seen: seen.dump()}), {mode: 0o600});
      fs.renameSync(tmp, resumeFile);
    } catch (err) { note("resume", "phone relay: could not keep its place on a device's topic: " + err.message); }
  }
  const resumeSoon = () => { if (!resumeTimer) { resumeTimer = setTimeout(saveResume, RESUME_WRITE_MS); resumeTimer.unref && resumeTimer.unref(); } };
  // this bridge's posts to a device's topic in the last minute (the relay's per-topic cap)
  const postsLastMinute = d => { const t = now(), p = d.rt.posted; while (p.length && t - p[0] >= 60000) p.shift(); return p.length; };

  function loadDevices() {
    let st; try { st = fs.lstatSync(file); } catch { return []; }
    if (!st.isFile() || (st.mode & 0o077) !== 0) { log(`phone relay: ignoring ${file}: not a plain file readable by you alone`); return []; }
    let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { log(`phone relay: ignoring ${file}: not JSON`); return []; }
    if (!j || typeof j !== "object" || Array.isArray(j)) { log(`phone relay: ignoring ${file}: bad shape`); return []; }
    const single = !Array.isArray(j.devices), raw = single ? [j] : j.devices.slice(0, MAX_DEVICES);
    const out = [];
    let changed = single;
    for (const r of raw) {
      const d = deviceFrom(r, log, file);
      if (!d || out.some(x => x.pid === d.pid)) { changed = true; continue; }
      if (now() - (+d.lastUsedAt || +d.pairedAt || 0) > IDLE_MS) { log(`phone relay: "${printable(d.name, 32)}" was unused for 30 days: void (pair it again)`); changed = true; continue; }
      log(`phone relay: paired with "${printable(d.name, 32)}" (code ${d.code}) since ${new Date(+d.pairedAt).toISOString()}`);
      out.push(d);
    }
    if (changed && (out.length || !single)) {
      try { save(out); if (single && out.length) log("phone relay: the pairing file now keeps a list of devices (the paired device stays paired)"); } catch (err) { log("phone relay: " + err.message); }
    }
    return out;
  }
  function save(list = devices) {
    if (!list.length) { fs.rmSync(file, {force: true}); return; }
    fs.mkdirSync(dir, {recursive: true, mode: 0o700});
    try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    const tmp = file + "." + process.pid + ".tmp", all = list.map(plainOf);
    fs.writeFileSync(tmp, JSON.stringify({...all[0], v: 2, devices: all}), {mode: 0o600});
    fs.renameSync(tmp, file);
  }
  const touch = d => { d.rt.seenAt = now(); if (now() - d.rt.touchedAt > 3600e3) { d.rt.touchedAt = now(); d.lastUsedAt = now(); try { save(); } catch (err) { log("phone relay: " + err.message); } } };

  // ---- pairing
  function startPairing() {
    const secret = crypto.randomBytes(32), x = x25519Pair(), pk = pairKeys(secret);
    if (pairing && pairing.localSub) pairing.localSub.close();
    const p = pairing = {secret, x, pk, expiresAt: now() + PAIR_MS, since: Math.floor(now() / 1000) - 5, cursor: null, candidate: null, state: "waiting", why: ""};
    // a browser pairing by direct address posts on this bridge's own relay (local): heard here at once
    if (localClient) p.localSub = localClient.socket(pk.topic, "all", {onMessage: m => { if (pairing === p && !p.done && !p.answering) onPairMessage(p, m.message, "local").catch(err => log("phone relay: " + err.message)); }});
    log("phone relay: pairing open for 5 minutes");
    return {payload: pairPayload(secret, x.pub, url), expiresAt: pairing.expiresAt};
  }
  const endPairing = (state, why) => { if (pairing) { pairing.state = state; pairing.why = why; pairing.done = true; log(`phone relay: pairing ${state}${why ? ": " + why : ""}`); } };
  async function onPairMessage(p, message, via = "relay") {
    const r = readFromPhone(p.pk.key, null, message, seen, now());
    if (r.error) { note("pair", "phone relay: pairing message dropped: " + r.error); return; }
    const {env, body: b} = r, dev = p256Key(b.device), appr = p256Key(b.approve), xr = unb64u(b.x);
    if (env.type !== "pair" || !dev || !appr || !xr || xr.length !== 32 || typeof b.name !== "string") { note("pair", "phone relay: pairing message dropped: bad shape"); return; }
    if (!verifySig(dev, envSigText("to-bridge", env), env.sig) || !verifySig(appr, pairSigText(env, b), b.asig)) { note("pair", "phone relay: pairing message dropped: a signature does not verify"); return; }
    if (p.candidate) { if (p.candidate.device !== b.device) endPairing("cancelled", "two devices answered one pairing code: start again"); return; }
    // kind "browser" (to-do #351): a browser board, which keeps no approve key: it gets no prompts, and no approve
    // signature from it ever counts (verifyApprove)
    const kind = b.kind === "browser" ? "browser" : "";
    const shared = x25519Shared(p.x.privateKey, b.x);
    if (!shared) { note("pair", "phone relay: pairing message dropped: bad X25519 key"); return; }
    const name = printable(b.name, 32) || "a device", code = pairCode(b.x, b.device, b.approve);
    p.candidate = {device: b.device, via, kind}; p.state = "confirm";
    p.confirming = confirmPairing(p, b, name, code, shared, dev, appr, via, kind); // not awaited: the poll goes on, so a second phone still cancels
  }
  async function confirmPairing(p, b, name, code, shared, dev, appr, via = "relay", kind = "") {
    const typed = await codeDialog(kind === "browser"
      ? `${/android/i.test(name) ? "The Android app" : "A browser"} named "${name}" wants to use this bridge's board${via === "local" ? " by its address" : " through the relay"} (it can read the board and chat, never approve anything).\n\nType the 8-character code it shows. If you did not just copy or scan the pairing code from this Mac's board, press Cancel.`
      : `A device named "${name}" wants to connect to Roundhouse on this Mac. It can then answer for you when Claude asks for permission.\n\nType the 8-character code its screen shows. If you did not just scan the code on this Mac, press Cancel.`);
    if (pairing !== p || p.done) return; // cancelled or replaced meanwhile
    if (now() > p.expiresAt) return endPairing("expired", "the code was too late");
    const norm = String(typed == null ? "" : typed).toUpperCase().replace(/[^0-9A-F]/g, "");
    if (typed == null) return endPairing("failed", "cancelled at the Mac");
    if (norm !== code.replace("-", "")) return endPairing("failed", "the typed code did not match the device's");
    const ck = channelKeys(shared, p.secret);
    // replaces: the pairing this same app held before (it pairs again): that entry goes, so no stale twin stays behind
    const old = typeof b.replaces === "string" ? byPid(b.replaces) : null;
    if (old) { dropDevice(old); log(`phone relay: "${printable(old.name, 32)}" paired again: its old pairing is gone`); }
    if (devices.length >= MAX_DEVICES) { const oldest = [...devices].sort((x, y) => (x.rt.seenAt || +x.lastUsedAt || 0) - (y.rt.seenAt || +y.lastUsedAt || 0))[0]; dropDevice(oldest); log(`phone relay: ${MAX_DEVICES} devices at most: "${printable(oldest.name, 32)}" (used longest ago) is forgotten`); }
    const d = deviceFrom({key: b64u(ck.key), toPhone: ck.toPhone, toBridge: ck.toBridge, pid: ck.pid, device: b.device, approve: b.approve, name, code, pairedAt: now(), lastUsedAt: now(), ...(kind ? {kind} : {}), ...(deviceKindOf(b.deviceKind) ? {deviceKind: b.deviceKind} : {}), ...(via === "local" ? {via} : {})}, log, "a pairing");
    d.rt.seenAt = now(); resumeDevice(d);
    devices.push(d); save(); saveResume();
    p.answering = true; // its own "paired" on the local topic is heard by its own listener: not a pairing message
    try { await (via === "local" && localClient ? localClient : relay).post(p.pk.topic, seal(p.pk.key, "to-phone", newEnvelope("paired", {code, pid: ck.pid}, now())).body); } catch (err) { log("phone relay: could not tell the phone it is paired (" + err.message + "); it will see prompts anyway"); }
    endPairing("paired", "");
    log(`phone relay: paired with "${name}" (code ${code}); ${devices.length} device${devices.length === 1 ? "" : "s"} now`);
  }
  function dropDevice(d) { dropSocket(d); devices = devices.filter(x => x !== d); }

  // ---- sending and polling
  // send(type, body, pid): to that one device; answers {env, plain, pid}. Throws when it is not paired or the relay fails.
  // paced: a long answer's piece (waits for room under the relay's per-topic cap, paceMax a minute on that device's
  // topic). until: give up then (the device stopped waiting). A 429 is sent again after retryMs; anything else throws.
  async function send(type, body, pid, {paced = false, until = Infinity} = {}) {
    const d = pid ? byPid(pid) : devices.length === 1 ? devices[0] : null;
    if (!d) throw new Error(devices.length ? "no such device is paired" : "no device is paired");
    if (paced) while (postsLastMinute(d) >= paceMax) { if (now() > until) throw new Error("the device stopped waiting for it"); await sleep(250); }
    for (let i = 0; ; i++) {
      const env = newEnvelope(type, body, now()), s = seal(d.keyBuf, "to-phone", env);
      d.rt.posted.push(now());
      try { await relayOf(d).post(d.toPhone, s.body); return {env, plain: s.plain, pid: d.pid}; }
      catch (err) {
        if (!/answered 429/.test(err.message) || i >= retryMs.length || now() + retryMs[i] > until) throw err;
        note("429", "phone relay: the relay said slow down (429): sending again in " + retryMs[i] / 1000 + " s");
        await sleep(retryMs[i]);
      }
    }
  }
  // broadcast(type, body): to every paired device, each its own envelope. Answers [{env, plain, pid}] for those the relay
  // took (in device order); throws only when none did.
  // approvers: only the devices that can approve (never a browser, to-do #351): a prompt goes to these alone.
  async function broadcast(type, body, {approvers = false} = {}) {
    const to = approvers ? devices.filter(canApprove) : devices;
    if (!to.length) throw new Error(devices.length ? "no paired device can approve" : "no device is paired");
    const rs = await Promise.allSettled(to.map(d => send(type, body, d.pid)));
    const ok = rs.filter(r => r.status === "fulfilled").map(r => r.value);
    if (!ok.length) throw rs[0].reason;
    return ok;
  }
  // One message on a phone's topic (polled or pushed), in order: the cursor moves past it whatever it was. One the relay
  // delivered before (by the poll and the socket, or to the last run) is passed over quietly.
  async function handle(d, m) {
    d.rt.cursor = m.id;
    const seenIds = d.rt.handled;
    if (seenIds.has(m.id)) return;
    seenIds.add(m.id);
    if (seenIds.size > RESUME_IDS) seenIds.delete(seenIds.values().next().value);
    resumeSoon();
    const r = readFromPhone(d.keyBuf, d.devicePub, m.message, seen, now());
    if (r.error) { note("drop:" + r.error, `phone relay: message from "${printable(d.name, 32)}" dropped: ${r.error}${r.ageMs != null ? staleWords(r.ageMs) : ""}`); return; }
    touch(d); d.rt.activeAt = now();
    const h = handlers.get(r.env.type);
    if (!h) { note("type", "phone relay: message dropped: unknown type " + printable(r.env.type, 20)); return; }
    // a call that changes something (a send, an answer, a setting) is written down before it runs: a restart (even a
    // kill) right after never runs it twice. A read, a piece or a watch may: the debounced write is enough for those.
    if (!(r.env.type === "rpc" && r.body.method === "GET") && r.env.type !== "rpc-part" && r.env.type !== "watch") saveResume();
    try { await h(r.body, r.env, info(d)); } catch (err) { log("phone relay: " + r.env.type + ": " + err.message); }
  }
  // ---- the held-open listener (live only), one per device. Messages are handled one at a time, in order; a closed
  // socket is opened again after 1, 2, 4 ... s (at most 10 min: an older relay has no socket), and meanwhile the topic is
  // polled as before.
  function ensureSocket(d) {
    const rt = d.rt;
    if (!liveOf(d) || rt.sock || now() < rt.sockRetryAt) return;
    const sock = rt.sock = relayOf(d).socket(d.toBridge, rt.cursor || Math.floor(now() / 1000) - 30, {
      onUnreadable: why => note("socket:" + why, "phone relay: a message on a device's topic could not be read: " + why),
      onPong: () => { if (rt.sock === sock) rt.sockHeardAt = now(); },
      onOpen: () => { if (rt.sock === sock) { rt.sockOpen = true; rt.sockFails = 0; rt.sockPingAt = rt.sockHeardAt = now(); if (lastNote) { log("phone relay: the relay answers again"); lastNote = ""; } } },
      onMessage: m => { if (rt.sock === sock) rt.sockHeardAt = now(); rt.chain = rt.chain.then(() => rt.sock === sock && byPid(d.pid) === d && m.id !== rt.cursor ? handle(d, m) : null).catch(err => log("phone relay: " + err.message)); },
      onClose: () => { if (rt.sock !== sock) return; rt.sock = null; rt.sockOpen = false; rt.sockFails++; rt.sockRetryAt = now() + Math.min(600000, 1000 * 2 ** Math.min(10, rt.sockFails - 1)); },
    });
  }
  function dropSocket(d) { const rt = d.rt; if (rt.sock) { const s = rt.sock; rt.sock = null; rt.sockOpen = false; s.close(); } }
  // ---- today's count (live only). cfUsage (bridge/cfusage.mjs): an async reader of Cloudflare's own number for the
  // account, exact; it answers null while no Analytics token is set up. Otherwise, or when Cloudflare cannot be read, the relay's: every device's two
  // channel topics, added up (cloudflareError says why Cloudflare's was not used).
  let usage = null, usageAt = 0, usageReading = false;
  async function readUsage() {
    if (!live || usageReading) return usage;
    usageReading = true; usageAt = now();
    try {
      const cf = cfUsage ? await cfUsage().catch(err => ({error: String(err && err.message || err)})) : null;
      if (cf && !cf.error) usage = cf;
      else if (devices.length) {
        const r = usageSummary(await Promise.all(devices.filter(d => d.via !== "local").flatMap(d => [relay.usage(d.toBridge), relay.usage(d.toPhone)]).map(p => p.catch(() => null))));
        usage = r ? {...r, ...(cf ? {cloudflareError: cf.error} : {})} : usage;
      }
    } finally { usageReading = false; }
    return usage;
  }
  async function pollDevice(d) {
    const msgs = await relayOf(d).poll(d.toBridge, d.rt.cursor || Math.floor(now() / 1000) - 30);
    for (const m of msgs) { if (byPid(d.pid) !== d) return; await handle(d, m); }
  }
  // which: the devices to poll this time (default: every one whose socket is down)
  async function tick(which) {
    if (polling) return;
    polling = true;
    let failed = null;
    try {
      const p = pairing;
      if (p && !p.done && now() > p.expiresAt) endPairing("expired", "nobody paired within 5 minutes");
      if (p && !p.done) {
        try {
          const msgs = await relay.poll(p.pk.topic, p.cursor || p.since);
          for (const m of msgs) { p.cursor = m.id; await onPairMessage(p, m.message); if (p.done) break; }
        } catch (err) { failed = err; }
      }
      if (hasWork() || board) {
        for (const d of which || devices.filter(x => !x.rt.sockOpen)) {
          try { await pollDevice(d); } catch (err) { failed = failed || err; } // one device's trouble never holds up another's
        }
      }
    } finally { polling = false; }
    if (failed) {
      const note = "phone relay: cannot reach the relay (" + failed.message + "); prompts stay on the Mac";
      if (note !== lastNote) log(note);
      lastNote = note;
    } else if (lastNote) { log("phone relay: the relay answers again"); lastNote = ""; }
  }
  // One tick every pollMs while pairing or a card is out on the phones (approvals), as before; with board on, also each
  // device every fastMs while it is active and every idleMs otherwise. live: the sockets instead, polled only while down.
  let tickAt = now();
  const timer = setInterval(() => {
    const woke = now() - tickAt > WAKE_GAP_MS; // the Mac slept since the last tick: check every socket now
    tickAt = now();
    if (woke && devices.some(d => d.rt.sockOpen)) log("phone relay: this Mac was asleep; checking the relay sockets");
    for (const d of devices) {
      ensureSocket(d);
      const rt = d.rt;
      if (!rt.sockOpen) continue;
      if (rt.sockPingAt > (rt.sockHeardAt || 0) && now() - rt.sockPingAt >= pongMs) { // no pong: dead without a word
        note("deaf:" + d.pid, `phone relay: the relay socket for "${printable(d.name, 32)}" stopped answering; opening a new one`);
        dropSocket(d); rt.sockRetryAt = 0; ensureSocket(d);
        continue;
      }
      if (woke || now() - rt.sockPingAt >= pingMs) { rt.sockPingAt = now(); rt.sock.send("ping"); }
    }
    if (live && (devices.length || cfUsage) && now() - usageAt >= usageEveryMs) readUsage().catch(() => {});
    if (localRelay) localRelay.sweep();
    if ((pairing && !pairing.done) || (devices.length && hasWork() && devices.some(d => !d.rt.sockOpen))) return void tick();
    if (board) {
      const due = devices.filter(d => !d.rt.sockOpen && now() - d.rt.lastBoardPoll >= (now() - d.rt.activeAt < ACTIVE_MS ? fastMs : idleMs) - 5);
      if (due.length) { for (const d of due) d.rt.lastBoardPoll = now(); tick(due); }
    }
  }, board ? Math.min(pollMs, fastMs) : pollMs);
  timer.unref();

  const view = d => ({id: d.pid, name: d.name, code: d.code, pairedAt: d.pairedAt, lastSeenAt: Math.max(d.rt.seenAt || 0, +d.lastUsedAt || 0, +d.pairedAt || 0), ...(liveOf(d) ? {live: d.rt.sockOpen} : {}),
    ...(d.kind === "browser" ? {kind: "browser"} : {}), ...(d.via === "local" ? {via: "local"} : {})});
  return {
    url,
    startPairing,
    send,
    broadcast,
    tick,
    on: (type, fn) => handlers.set(type, fn),
    paired: () => devices.length > 0,
    approvers: () => devices.some(canApprove), // a device that can answer a prompt (never a browser)
    local: localRelay,
    devices: () => devices.map(view),
    device: pid => { const d = byPid(pid); return d ? info(d) : null; },
    verifyApprove: (pid, text, sig) => { const d = byPid(pid); return !!d && canApprove(d) && verifySig(d.approvePub, text, sig); },
    nonceSeen: n => seen("nonce:" + n),
    // forget(pid): that device; with no pid, every device. Answers the names forgotten.
    forget(pid) {
      const gone = pid ? devices.filter(d => d.pid === pid) : devices;
      for (const d of gone) dropDevice(d);
      if (!devices.length && !(usage && usage.source === "cloudflare")) usage = null;
      try { save(); } catch (err) { log("phone relay: " + err.message); }
      saveResume();
      for (const d of gone) log(`phone relay: "${printable(d.name, 32)}" forgotten`);
      return gone.map(d => d.name);
    },
    pairingDone: () => pairing && pairing.confirming ? pairing.confirming : Promise.resolve(),
    // paired: the first device (older boards read only that); devices: all of them
    status: () => ({relay: url, devices: devices.map(view), paired: devices.length ? {name: devices[0].name, code: devices[0].code, pairedAt: devices[0].pairedAt} : null,
      pairing: pairing ? {state: pairing.state, expiresAt: pairing.expiresAt, ...(pairing.why ? {why: pairing.why} : {})} : null,
      ...(live ? {live: devices.some(d => d.rt.sockOpen)} : {}), ...(usage ? {usage} : {})}),
    readUsage,
    live: pid => pid ? !!(byPid(pid) && byPid(pid).rt.sockOpen) : devices.some(d => d.rt.sockOpen),
    stop: () => { clearInterval(timer); for (const d of devices) dropSocket(d); if (pairing && pairing.localSub) pairing.localSub.close(); saveResume(); },
    note,
    postsLastMinute: pid => { const d = pid ? byPid(pid) : devices[0]; return d ? postsLastMinute(d) : 0; },
  };
}

// ---- pushing changes to the phone (docs/phone-approvals.md "What it costs"). Instead of the phone asking for the board
// every 3 s, it sends `watch` {app} (again every few minutes while the board is on its screen) and holds its answers;
// meanwhile the bridge reads these paths itself (on this Mac, no relay request) every checkMs and, when one changed,
// sends one `changed` {paths} for all that changed (at most every minMs). The phone then asks again for those only.
export const WATCH_MS = 5 * 60 * 1000, PUSH_CHECK_MS = 2000, PUSH_MIN_MS = 5000;
export const PUSH_PATHS = ["/v1/status", "/v1/agents", "/v1/todos", "/v1/board/thread", "/v1/changes"];
// read(path) answers the bytes of GET path (null: no answer); send(body) sends `changed`. Answers {watch, watching, stop}.
export function changeWatch({read, send, now = () => Date.now(), checkMs = PUSH_CHECK_MS, minMs = PUSH_MIN_MS, paths = PUSH_PATHS, log = () => {}}) {
  let until = 0, timer = null, busy = false, sentAt = 0;
  const base = new Map(), pending = new Set();
  async function check() {
    if (busy) return;
    if (now() > until) { clearInterval(timer); timer = null; base.clear(); pending.clear(); return; }
    busy = true;
    try {
      for (const p of paths) {
        let buf = null; try { buf = await read(p); } catch { buf = null; }
        if (!buf) continue;
        const h = rpcEtag(buf);
        if (base.has(p) && base.get(p) !== h) pending.add(p);
        base.set(p, h);
      }
      if (pending.size && now() - sentAt >= minMs) {
        const list = [...pending]; pending.clear(); sentAt = now();
        try { await send({paths: list}); } catch (err) { list.forEach(p => pending.add(p)); log("phone relay: changed not sent: " + err.message); }
      }
    } finally { busy = false; }
  }
  return {
    async watch() {
      const fresh = !timer;
      until = now() + WATCH_MS;
      if (fresh) { await check(); timer = setInterval(check, checkMs); timer.unref && timer.unref(); }
    },
    watching: () => !!timer && now() <= until,
    wanted: () => now() <= until, // asked for and not over yet, its first look at the paths included
    check,
    stop() { until = 0; if (timer) clearInterval(timer); timer = null; },
  };
}

// Whose watch it is: one per pairing AND app. Two apps of one device can share a pairing, and each reads the board as
// itself; with one watch per pairing the second app's `watch` ended the first one's, which then never heard `changed`.
// make(pid, app) answers a changeWatch. A watch that ran out goes when another starts; at most maxApps a device (each one
// reads the board's paths every 2 s), the one renewed longest ago goes first.
export function watchBook(make, {maxApps = 8} = {}) {
  const devices = new Map(); // pid → Map(app → changeWatch), the last renewed at the end
  return {
    watch(pid, app) {
      if (!devices.has(pid)) devices.set(pid, new Map());
      const apps = devices.get(pid), w = apps.get(app) || make(pid, app);
      apps.delete(app);
      for (const [a, x] of apps) if (!x.wanted() || apps.size >= maxApps) { x.stop(); apps.delete(a); }
      apps.set(app, w);
      return w.watch();
    },
    apps: pid => [...(devices.get(pid) || new Map()).keys()],
    forget(pid) { for (const w of (devices.get(pid) || new Map()).values()) w.stop(); devices.delete(pid); },
  };
}

// ---- the Mac's address on this network, for the paired phone (to-do #1318). The pairing code carries no address, and
// an app built with no built-in one (tools/build-ipad.sh on a Mac without Tailscale, an App Store build) knew none: a
// phone on the same Wi-Fi then went through the relay. The paired phone asks once over the relay (GET /v1/status?lan=1,
// end-to-end encrypted, its device key signed it) and is told where this bridge listens on the LAN and the token it
// asks of other machines; the app keeps that as the profile's address, so "Automatic" takes it on the same Wi-Fi.
// lanUrls: the bridge's own http addresses that another machine could reach: none while it listens on loopback only;
// its host when it listens on one address; on 0.0.0.0 / :: every non-internal IPv4, private ranges first, never a
// link-local (169.254) one; on :: (dual stack) also every non-internal IPv6 after them, never a link-local (fe80::/10)
// one, which needs a zone the phone cannot know. To-do #1954: the app tries each in turn when its saved address stops
// answering (a new hotel, a new lease), so every one counts. ifaces: os.networkInterfaces()'s shape.
export function lanUrls({host, port, ifaces = {}}) {
  const h = String(host || "").trim(), p = +port;
  if (!h || !Number.isInteger(p) || p <= 0 || p > 65535) return [];
  if (h === "localhost" || /^127\./.test(h) || h === "::1") return [];
  if (h !== "0.0.0.0" && h !== "::") return [`http://${h.includes(":") ? "[" + h + "]" : h}:${p}`];
  const v4 = Object.values(ifaces).flat().filter(i => i && !i.internal && (i.family === "IPv4" || i.family === 4)).map(i => String(i.address))
    .filter(a => /^\d+\.\d+\.\d+\.\d+$/.test(a) && !/^169\.254\./.test(a));
  const priv = a => /^10\./.test(a) || /^192\.168\./.test(a) || /^172\.(1[6-9]|2\d|3[01])\./.test(a);
  const v6 = h !== "::" ? [] : Object.values(ifaces).flat().filter(i => i && !i.internal && (i.family === "IPv6" || i.family === 6)).map(i => String(i.address))
    .filter(a => /^[0-9a-f:.]+$/i.test(a) && a.includes(":") && !/^fe[89ab]/i.test(a) && a !== "::1" && !/^::ffff:/i.test(a));
  return [...new Set([...v4.filter(priv), ...v4.filter(a => !priv(a))])].map(a => `http://${a}:${p}`)
    .concat([...new Set(v6.map(a => a.toLowerCase()))].map(a => `http://[${a}]:${p}`));
}

// ---- which bridge this is (to-do #3434). Every scan makes a new pairing with new keys, so two apps of one device that each
// scanned this bridge's code could not tell that it is one Mac. The paired phone is told this id with `lan`. It is random,
// says nothing about the Mac and opens nothing; two bridges on one Mac have two. "" when the folder cannot be written.
export function bridgeId(dir) {
  const file = path.join(dir, "bridge-id"), read = () => { try { const s = fs.readFileSync(file, "utf8").trim(); return /^[\w-]{16,64}$/.test(s) ? s : ""; } catch { return ""; } };
  const there = read();
  if (there) return there;
  try {
    fs.mkdirSync(dir, {recursive: true});
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, crypto.randomBytes(16).toString("base64url") + "\n", {mode: 0o600});
    fs.renameSync(tmp, file);
  } catch { return ""; }
  return read();
}
