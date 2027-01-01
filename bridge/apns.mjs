// bridge/apns.mjs — Apple Push for new permission cards (#1093: an Allow card expired unseen), notes and
// "Your turn" to-dos (O3). Cards carry Allow/Deny (category NR_ASK, O1) and break through a Focus; every push carries the badge (O5),
// and a badge-only push (notifyBadge, at most one per device per 30 s) follows a decided or expired card and a ticked for-you to-do.
// Token auth: an ES256 JWT signed with the .p8 key, over HTTP/2 (node:http2 + node:crypto, no deps).
// Files, all under <state dir>/apns/: AuthKey_<KEYID>.p8, config.json {keyId, teamId}, devices.json
// (written by POST /v1/apns/register; the 20 most recent registrations; `muted: true` = registered but never pushed to). No key or config = push is off: one log line, nothing else.
// Profiles (to-do #329): an app with several bridges registers with each; a registration may name its `profile` (the
// app's id for this bridge) and `label` (its name), which every push to that device carries (`profile`, and the label
// as the alert's subtitle), and its `road`: "relay" when the app reaches this bridge through the phone relay (#337),
// where Allow / Deny must be signed in the app (Face ID), so its cards carry NR_ASK_APP, whose buttons open the app.
import fs from "node:fs";
import path from "node:path";
import http2 from "node:http2";
import crypto from "node:crypto";
import {doneLine} from "./notify.mjs";
import {onText} from "./whole-text.mjs";
import {reportResult} from "../tools/report-result.mjs";
import {activityPlan, activityRest, activitySent, activityAps, widgetPlan} from "./activity.mjs";

export const APNS_HOSTS = {production: "https://api.push.apple.com", development: "https://api.sandbox.push.apple.com"};
const JWT_TTL_MS = 50 * 60 * 1000; // Apple wants a token refreshed between 20 and 60 minutes
export const JWT_RETRY_FLOOR_MS = 20 * 60 * 1000; // after Invalid/ExpiredProviderToken: no new token for 20 min (TooManyProviderTokenUpdates otherwise), unless the key or config changed
export const MAX_DEVICES = 20; // devices.json keeps the most recent registrations; the user's few devices, never an open-ended list
const b64u = b => Buffer.from(b).toString("base64url");

export function makeJwt(pem, keyId, teamId, nowSec = Math.floor(Date.now() / 1000)) {
  const head = b64u(JSON.stringify({alg: "ES256", kid: keyId})), body = b64u(JSON.stringify({iss: teamId, iat: nowSec}));
  const sig = crypto.sign("sha256", Buffer.from(head + "." + body), {key: pem, dsaEncoding: "ieee-p1363"});
  return head + "." + body + "." + b64u(sig);
}

import {cardText} from "./cardtext.mjs";
const one = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim();
// What Claude is trying to do, in plain words (#1096): bridge/cardtext.mjs, shared with the Mac dialog and banner.
export const askBlurb = a => cardText(a).what;

export function askAlert(a, now = Date.now()) { // the notification text for one card
  const left = Math.max(0, Math.round((a.expiresAt - now) / 60000));
  const what = cardText(a).what.slice(0, 110);
  const w = one(a.worker).slice(0, 40); // a worker's card names the worker by its label (the sheet's headline does too)
  const title = a.kind === "question" ? (w ? `Worker "${w}" has a question` : "Claude has a question") : (w ? `Worker "${w}" needs your OK` : "Claude needs your OK");
  return {title, body: what + (left > 0 ? " · " + left + " min left" : " · expiring now")};
}

export function noteAlert(n) { // a note's notification: the first non-empty line, short; a note with pictures says so first (#1442)
  const first = reportResult(n.text) ? doneLine(n.text, "") || "" : String(n.text || "").split("\n").map(x => x.trim()).find(Boolean) || ""; // a worker's JSON never reaches a lock screen
  const k = Array.isArray(n.images) ? n.images.length : 0;
  const line = k ? (k > 1 ? "Claude sent " + k + " images" : "Claude sent an image") + (first ? ": " + first : "") : first || "New note";
  return {title: "Claude", body: line.length > 180 ? line.slice(0, 179) + "\u2026" : line};
}

// A for-you to-do that just turned ready (O3, "Your turn"): its title, cut to 110.
export function todoAlert(t) {
  const title = one(t && t.title);
  return {title: "Your turn", body: title.length > 110 ? title.slice(0, 109) + "\u2026" : title || "A to-do is ready"};
}

// A Work card just finished (story #392): "Work finished" / "Work failed" / "Needs you", and the card's title (cut to 110).
export function cardAlert(c) {
  const title = one(c && c.title), words = {failed: "Work failed", "needs-you": "Needs you"}[c && c.outcome] || "Work finished";
  return {title: words, body: title.length > 110 ? title.slice(0, 109) + "\u2026" : title || "A card finished"};
}

// Allow / Deny on the notification itself (O1): the apps register category NR_ASK with an Allow that needs the device
// unlocked and a Deny. A question card needs the app (it has options to pick), so it gets no category.
export const ASK_CATEGORY = "NR_ASK";
// The same two buttons for a device on the relay (to-do #337): each opens the app on that card, which signs the answer
// with the approve key behind Face ID (the decision listener a background button uses is out of the relay's reach).
export const ASK_APP_CATEGORY = "NR_ASK_APP";
// To-do #4150: a card whose text was cut for the phone (`phone.cut`, server.mjs phoneSend) cannot be allowed there, and the
// two buttons come only as a pair: a device on the relay gets it without them, and the words say where. A tap opens the card.
export const CUT_WORDS = "too long for the phone: allow it on the Mac";
export function forRelay(o, a) {
  if (!o.aps.category) return o;
  if (!(a.phone && a.phone.cut)) return {...o, aps: {...o.aps, category: ASK_APP_CATEGORY}};
  const {category, ...aps} = o.aps;
  return {...o, aps: {...aps, alert: {...aps.alert, body: aps.alert.body + " \u00b7 " + CUT_WORDS}}};
}
// How a push ranks itself (O5): a card breaks through a Focus (time-sensitive; it expires unseen otherwise), a note and a
// to-do do not. The badge (`badge` below) is the device's app's unread chat notes (to-do #2424), the same number the apps set.
export function askAps(a, alert, badge) {
  const aps = {alert, sound: "default", "thread-id": "asks", "interruption-level": "time-sensitive", "relevance-score": 1};
  if (a.kind === "permission" || a.kind === "blocked") aps.category = ASK_CATEGORY;
  return withBadge(aps, badge);
}
const withBadge = (aps, badge) => { if (Number.isInteger(badge) && badge >= 0) aps.badge = badge; return aps; };
// One device's copy of a push (to-do #329): its profile id beside aps, and its label as the alert's subtitle ("Work"), so a
// phone with several bridges' profiles says which one spoke. A device registered with neither gets the push unchanged.
export function forDevice(base, d) {
  if (!d || (!d.profile && !d.label)) return base;
  const o = {...base, aps: {...base.aps}};
  if (d.label && o.aps.alert && typeof o.aps.alert === "object") o.aps.alert = {...o.aps.alert, subtitle: d.label};
  if (d.profile) o.profile = d.profile;
  return o;
}

// A badge-only push (#2006 should-fix 1): {aps: {badge}} and nothing else, so a device nobody opens still shows the right
// number after he read the chat on another device. At most one per BADGE_GAP_MS per device; a change
// inside the gap is sent once at its end, with the count at that moment.
export const BADGE_GAP_MS = 30000;

// opts: dir (the apns/ folder), hosts (override, tests), log (console.log), now (clock, tests), badge (app => that app's
// unread chat notes, bridge/chatread.mjs; asked per device, with the device's app; a throw or a non-number leaves it out), badgeGapMs (tests).
// Returns {register, notifyAsk, notifyNote, notifyTodo, notifyCard, notifyBadge, configured, devices}.
export function createApns({dir, hosts = APNS_HOSTS, log = console.log, now = Date.now, badge = null, badgeGapMs = BADGE_GAP_MS}) {
  const badgeNow = app => { if (!badge) return null; try { const n = badge(app); return Number.isInteger(n) && n >= 0 ? n : null; } catch (err) { return null; } };
  // icon: false (to-do #3668): the app is looking at another Mac now. The icon is that Mac's; a number from here would overwrite it.
  const numberOf = (d, of = badgeNow) => d.icon === false ? null : of(d.app);
  const badged = (o, d) => { const n = numberOf(d); return n == null ? o : {...o, aps: {...o.aps, badge: n}}; }; // one device's copy with its app's number
  const DEV_FILE = path.join(dir, "devices.json");
  let cfg, warned = false, jwt = null, jwtAt = 0, jwtSig = "", rejected = null; // rejected: {at, sig} after Apple refused the token
  const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch (err) { return d; } };
  const mtime = f => { try { return String(fs.statSync(f).mtimeMs); } catch (err) { return "-"; } };
  function load() { // re-read each time: the user drops the key in while the bridge runs
    const cfgFile = path.join(dir, "config.json"), c = readJson(cfgFile, null);
    if (!c || !c.keyId || !c.teamId) return null;
    const keyFile = path.join(dir, "AuthKey_" + String(c.keyId).replace(/[^\w]/g, "") + ".p8");
    let pem; try { pem = fs.readFileSync(keyFile, "utf8"); } catch (err) { return null; }
    return {keyId: String(c.keyId), teamId: String(c.teamId), pem, sig: mtime(cfgFile) + "|" + mtime(keyFile)}; // sig changes when either file is rewritten
  }
  const configured = () => !!(cfg = load());
  const devices = () => { const d = readJson(DEV_FILE, []); return Array.isArray(d) ? d : []; };
  const save = list => { fs.mkdirSync(dir, {recursive: true}); fs.writeFileSync(DEV_FILE, JSON.stringify(list, null, 1)); };

  // `la` (story #325): {on: the Live Activity switch, details: names on the Lock Screen, widget: the app has the widgets,
  // start: the push-to-start token, token: the running activity's token}; tokens are hex. Throws on a bad one.
  function laOf(v) {
    if (typeof v !== "object" || Array.isArray(v)) throw new Error("la must be an object");
    const o = {on: v.on === true, details: v.details === true, widget: v.widget === true};
    for (const k of ["start", "token"]) {
      if (v[k] == null || v[k] === "") continue;
      const t = String(v[k]).toLowerCase();
      if (!/^[0-9a-f]{32,400}$/.test(t)) throw new Error("la." + k + " must be a hex token");
      o[k] = t;
    }
    return o;
  }

  // {app, bundleId, token, env, muted?, icon?, profile?, label?, road?, forget?, la?}; same token again just refreshes it (and its
  // mute, profile, label and road). forget: true drops the token (a profile deleted in the app). `relay`: the call came
  // through the phone relay (server.mjs: an rpc), which makes the road "relay" whatever the body says. Throws a
  // string-message Error on bad input.
  function register(b, {relay = false} = {}) {
    const app = String(b && b.app || "").replace(/[^\w.-]/g, "_").slice(0, 40), bundleId = String(b && b.bundleId || ""), token = String(b && b.token || "").toLowerCase();
    const env = b && b.env === "production" ? "production" : "development";
    if (!app) throw new Error("app is required");
    if (!/^[\w.-]{3,120}$/.test(bundleId)) throw new Error("bundleId looks wrong");
    if (!/^[0-9a-f]{32,200}$/.test(token)) throw new Error("token must be the hex device token");
    if (b.profile != null && !/^[\w-]{1,64}$/.test(String(b.profile))) throw new Error("profile looks wrong");
    const all = devices(), old = all.find(d => d.token === token), list = all.filter(d => d.token !== token);
    if (b.forget === true) { save(list); return {ok: true, push: configured(), forgot: true}; }
    const d = {app, bundleId, token, env, at: now()};
    if (b.muted === true) d.muted = true; // the app's own Notifications switch is off (#1475): kept, but never pushed to
    if (b.icon === false) d.icon = false; // not the live Mac (to-do #3668): its pushes say nothing about the icon's number
    if (b.profile != null) d.profile = String(b.profile);
    const label = one(b.label).slice(0, 40);
    if (label) d.label = label;
    if (relay || b.road === "relay") d.road = "relay";
    if (b.la != null) { // story #325: the Live Activity and widget switches and tokens
      d.la = laOf(b.la);
      // when the bridge first heard of this activity token: the 8-hour roll survives a bridge restart (code review 3)
      if (d.la.token) d.la.tokenAt = old && old.la && old.la.token === d.la.token && old.la.tokenAt ? old.la.tokenAt : now();
    }
    list.push(d);
    save(list.sort((x, y) => (x.at || 0) - (y.at || 0)).slice(-MAX_DEVICES)); // oldest registrations fall off past the cap
    return {ok: true, push: configured()};
  }

  function send(host, d, payload, headers) { // one request on a fresh HTTP/2 session; resolves {status, reason}
    return new Promise(resolve => {
      let done = false; const fin = r => { if (!done) { done = true; try { client.close(); } catch (e) {} resolve(r); } };
      const client = http2.connect(host);
      client.on("error", err => fin({status: 0, reason: err.message}));
      const req = client.request({":method": "POST", ":path": "/3/device/" + d.token, ...headers});
      let status = 0, data = "";
      req.on("response", h => { status = h[":status"]; });
      onText(req, s => { data += s; });
      req.on("end", () => { let reason = ""; try { reason = JSON.parse(data).reason || ""; } catch (e) {} fin({status, reason}); });
      req.on("error", err => fin({status: 0, reason: err.message}));
      req.setTimeout(10000, () => { req.close(); fin({status: 0, reason: "timeout"}); });
      req.end(payload);
    });
  }

  // a = a card (id, app, summary, tool, expiresAt); appGiven false = the card named no app, so every device gets it
  async function notifyAsk(a, appGiven = true) {
    if (!configured()) { if (!warned) { warned = true; log("APNs: no key — push off"); } return {sent: 0, off: true}; }
    const t = now();
    const targets = devices().filter(d => !d.muted && (!appGiven || d.app === a.app));
    if (rejected && rejected.sig === cfg.sig && t - rejected.at < JWT_RETRY_FLOOR_MS) { // Apple refused the last token and nothing changed: minting another now would only get TooManyProviderTokenUpdates
      return {sent: 0, tried: targets.length, waiting: JWT_RETRY_FLOOR_MS - (t - rejected.at)};
    }
    if (!jwt || rejected || jwtSig !== cfg.sig || t - jwtAt > JWT_TTL_MS) { jwt = makeJwt(cfg.pem, cfg.keyId, cfg.teamId, Math.floor(t / 1000)); jwtAt = t; jwtSig = cfg.sig; rejected = null; } // a changed key/config takes effect on the next push
    const alert = askAlert(a, t);
    const base = {aps: askAps(a, alert, null), ask: a.id, app: a.app};
    return pushAll(targets, d => {
      const o = badged(forDevice(base, d), d);
      return d.road === "relay" ? forRelay(o, a) : o; // a copy: base serves every device
    }, String(a.id).slice(0, 64), Math.floor(a.expiresAt / 1000), t);
  }

  // A note (a reply, --say/--done) for an app that asked for note pushes (Roundhouse): the first line, so a closed app still hears Claude.
  // The app hides the banner itself while it is in front (its chat already shows the note).
  async function notifyNote(n) {
    if (!configured()) { if (!warned) { warned = true; log("APNs: no key — push off"); } return {sent: 0, off: true}; }
    const t = now();
    const targets = devices().filter(d => !d.muted && d.app === n.app);
    if (!targets.length) return {sent: 0, tried: 0};
    if (rejected && rejected.sig === cfg.sig && t - rejected.at < JWT_RETRY_FLOOR_MS) return {sent: 0, tried: targets.length, waiting: JWT_RETRY_FLOOR_MS - (t - rejected.at)};
    if (!jwt || rejected || jwtSig !== cfg.sig || t - jwtAt > JWT_TTL_MS) { jwt = makeJwt(cfg.pem, cfg.keyId, cfg.teamId, Math.floor(t / 1000)); jwtAt = t; jwtSig = cfg.sig; rejected = null; }
    const base = {aps: withBadge({alert: noteAlert(n), sound: "default", "thread-id": "notes", "interruption-level": "active", "relevance-score": 0.5}, null), note: n.id, app: n.app};
    return pushAll(targets, d => badged(forDevice(base, d), d), "note-" + n.id, Math.floor(t / 1000) + 86400, t);
  }

  // "Your turn" (O3): a for-you to-do the bridge itself moved from blocked to ready, to the devices of `apps` (the note-push
  // apps: Roundhouse). The payload carries the row's id and its title only; a tap opens the To-do panel on that row.
  async function notifyTodo(row, apps) {
    if (!configured()) { if (!warned) { warned = true; log("APNs: no key — push off"); } return {sent: 0, off: true}; }
    const t = now();
    const targets = devices().filter(d => !d.muted && (apps || []).includes(d.app));
    if (!targets.length) return {sent: 0, tried: 0};
    if (rejected && rejected.sig === cfg.sig && t - rejected.at < JWT_RETRY_FLOOR_MS) return {sent: 0, tried: targets.length, waiting: JWT_RETRY_FLOOR_MS - (t - rejected.at)};
    if (!jwt || rejected || jwtSig !== cfg.sig || t - jwtAt > JWT_TTL_MS) { jwt = makeJwt(cfg.pem, cfg.keyId, cfg.teamId, Math.floor(t / 1000)); jwtAt = t; jwtSig = cfg.sig; rejected = null; }
    const base = {aps: withBadge({alert: todoAlert(row), sound: "default", "thread-id": "todos", "interruption-level": "active"}, null), todo: row.id};
    return pushAll(targets, d => badged(forDevice(base, d), d), "todo-" + row.id, Math.floor(t / 1000) + 86400, t);
  }

  // A Work card finished (story #392): one push per card, to the devices of `apps`; collapse id per card, so a card that restarts
  // and finishes again replaces its earlier banner. c: {key, title, outcome}.
  async function notifyCard(c, apps) {
    if (!configured()) { if (!warned) { warned = true; log("APNs: no key — push off"); } return {sent: 0, off: true}; }
    const t = now();
    const targets = devices().filter(d => !d.muted && (apps || []).includes(d.app));
    if (!targets.length) return {sent: 0, tried: 0};
    if (rejected && rejected.sig === cfg.sig && t - rejected.at < JWT_RETRY_FLOOR_MS) return {sent: 0, tried: targets.length, waiting: JWT_RETRY_FLOOR_MS - (t - rejected.at)};
    if (!jwt || rejected || jwtSig !== cfg.sig || t - jwtAt > JWT_TTL_MS) { jwt = makeJwt(cfg.pem, cfg.keyId, cfg.teamId, Math.floor(t / 1000)); jwtAt = t; jwtSig = cfg.sig; rejected = null; }
    const base = {aps: withBadge({alert: cardAlert(c), sound: "default", "thread-id": "work", "interruption-level": "active"}, null), card: String(c.key).slice(0, 80)};
    return pushAll(targets, d => badged(forDevice(base, d), d), ("card-" + String(c.key).replace(/[^\w.-]/g, "_")).slice(0, 64), Math.floor(t / 1000) + 86400, t);
  }

  // Badge-only (should-fix 1): every unmuted device, each at most once per badgeGapMs; a device whose last known number
  // (from any push) is already this one is skipped. Inside the gap one timer sends the then-current count at the gap's end.
  const badgeLast = new Map(); // token → {at: last badge-only push, n: the last number any push gave it}
  let badgeTimer = null;
  async function notifyBadge() {
    if (!configured()) { if (!warned) { warned = true; log("APNs: no key — push off"); } return {sent: 0, off: true}; }
    const t = now(), due = [], waits = [], nOf = new Map(); // app → its number, asked once per round
    const numberFor = app => { if (!nOf.has(app)) nOf.set(app, badgeNow(app)); return nOf.get(app); };
    for (const d of devices().filter(x => !x.muted)) {
      const n = numberOf(d, numberFor);
      if (n == null) continue;
      const L = badgeLast.get(d.token);
      if (L && L.n === n) continue;
      if (L && L.at && t - L.at < badgeGapMs) waits.push(L.at + badgeGapMs - t); else due.push(d);
    }
    if (waits.length && !badgeTimer) {
      badgeTimer = setTimeout(() => { badgeTimer = null; notifyBadge().catch(err => log("APNs: " + err.message)); }, Math.max(...waits));
      if (badgeTimer.unref) badgeTimer.unref();
    }
    if (!due.length) return {sent: 0, tried: 0, ...(waits.length ? {later: waits.length} : {})};
    if (rejected && rejected.sig === cfg.sig && t - rejected.at < JWT_RETRY_FLOOR_MS) return {sent: 0, tried: due.length, waiting: JWT_RETRY_FLOOR_MS - (t - rejected.at)};
    if (!jwt || rejected || jwtSig !== cfg.sig || t - jwtAt > JWT_TTL_MS) { jwt = makeJwt(cfg.pem, cfg.keyId, cfg.teamId, Math.floor(t / 1000)); jwtAt = t; jwtSig = cfg.sig; rejected = null; }
    for (const d of due) badgeLast.set(d.token, {at: t, n: (badgeLast.get(d.token) || {}).n});
    return pushAll(due, d => ({aps: {badge: numberFor(d.app)}}), "badge", Math.floor(t / 1000) + 3600, t, "5");
  }

  // The Lock Screen (story #325, bridge/activity.mjs): for each device that registered `la`, the Live Activity push its
  // numbers call for (start, update, end; push type liveactivity on <bundle>.push-type.liveactivity) and, for one with the
  // widget, a background push with the counts. `s` is activityNow()'s answer. A dead activity token drops that token
  // only; the device stays. Called every ACTIVITY_TICK_MS; quiet when nothing changed.
  const laMem = new Map(), widgetMem = new Map(); // device token → activitySent's memory / {sig, at}
  async function notifyActivity(s) {
    if (!configured()) return {sent: 0, off: true};
    const t = now(), jobs = [];
    for (const d of devices()) {
      if (!d.la) continue;
      const mem = activityRest(laMem.get(d.token) || {}, s);
      laMem.set(d.token, mem);
      const p = activityPlan(d.la, s, mem, t);
      if (p) jobs.push({d, kind: "la", p});
      const w = widgetPlan(d.la, s, widgetMem.get(d.token) || {}, t);
      if (w) jobs.push({d, kind: "widget", w});
    }
    if (!jobs.length) return {sent: 0, tried: 0};
    if (rejected && rejected.sig === cfg.sig && t - rejected.at < JWT_RETRY_FLOOR_MS) return {sent: 0, tried: jobs.length, waiting: JWT_RETRY_FLOOR_MS - (t - rejected.at)};
    if (!jwt || rejected || jwtSig !== cfg.sig || t - jwtAt > JWT_TTL_MS) { jwt = makeJwt(cfg.pem, cfg.keyId, cfg.teamId, Math.floor(t / 1000)); jwtAt = t; jwtSig = cfg.sig; rejected = null; }
    let sent = 0; const drop = []; // [device token, "token"|"start"]
    for (const j of jobs) {
      const d = j.d, la = j.kind === "la";
      const to = la ? j.p.token : d.token;
      const body = la ? {aps: activityAps(j.p, t)} : {aps: {"content-available": 1}, activity: j.w.payload};
      const r = await send(hosts[d.env] || hosts.development, {token: to}, JSON.stringify(body), {
        authorization: "bearer " + jwt, "apns-topic": la ? d.bundleId + ".push-type.liveactivity" : d.bundleId,
        "apns-push-type": la ? "liveactivity" : "background", "apns-priority": String(la ? j.p.priority : 5),
        "apns-expiration": String(Math.floor(t / 1000) + 3600), "content-type": "application/json"});
      if (r.status === 200) {
        sent++;
        if (la) laMem.set(d.token, activitySent(laMem.get(d.token) || {}, j.p, s, t)); else widgetMem.set(d.token, {sig: j.w.sig, at: t});
        if (la && j.p.event === "end") drop.push([d.token, "token", j.p.token]); // an ended activity's token is dead (plan review 1)
        continue;
      }
      log(`APNs: ${d.app} ${la ? "activity " + j.p.event : "widget"} ${String(to).slice(0, 8)}… ${r.status} ${r.reason}`);
      if (r.reason === "ExpiredProviderToken" || r.reason === "InvalidProviderToken") { rejected = {at: t, sig: cfg.sig}; break; }
      // a dead activity token: drop it (a dead device token is the alert pushes' to drop)
      if (la && (r.status === 410 || r.reason === "BadDeviceToken" || r.reason === "Unregistered")) drop.push([d.token, j.p.event === "start" ? "start" : "token", j.p.token]);
      if (la) laMem.set(d.token, {...(laMem.get(d.token) || {}), failAt: t}); // a refused push is tried again a minute later, not every tick
      else widgetMem.set(d.token, {...(widgetMem.get(d.token) || {}), at: t});
    }
    // only the token that was pushed to: a registration that brought a new one meanwhile keeps it
    if (drop.length) save(devices().map(d => {
      const gone = drop.filter(x => x[0] === d.token);
      if (!gone.length || !d.la) return d;
      const la = {...d.la}; for (const [, k, tok] of gone) if (la[k] === tok) delete la[k];
      if (!la.token) delete la.tokenAt;
      return {...d, la};
    }));
    return {sent, tried: jobs.length};
  }

  // payload: one object for every device, or d => that device's (forDevice: its profile and label).
  async function pushAll(targets, payload, collapseId, expiresSec, t, priority = "10") {
    let sent = 0; const dead = new Set();
    const of = typeof payload === "function" ? payload : () => payload;
    for (const d of targets) {
      const o = of(d), n = o && o.aps && Number.isInteger(o.aps.badge) ? o.aps.badge : null;
      const r = await send(hosts[d.env] || hosts.development, d, JSON.stringify(o), {
        authorization: "bearer " + jwt, "apns-topic": d.bundleId, "apns-push-type": "alert", "apns-priority": priority,
        "apns-collapse-id": collapseId, "apns-expiration": String(expiresSec), "content-type": "application/json"});
      if (r.status === 200) { sent++; if (n != null) badgeLast.set(d.token, {at: (badgeLast.get(d.token) || {}).at || 0, n}); }
      else {
        log(`APNs: ${d.app} ${d.token.slice(0, 8)}… ${r.status} ${r.reason}`);
        if (r.status === 410 || r.reason === "BadDeviceToken" || r.reason === "Unregistered" || r.reason === "DeviceTokenNotForTopic") dead.add(d.token);
        if (r.reason === "ExpiredProviderToken" || r.reason === "InvalidProviderToken") { // every device would fail the same way; stop, and hold the floor
          rejected = {at: t, sig: cfg.sig};
          log(`APNs: Apple refused the provider token (${r.reason}); next token in ${Math.round(JWT_RETRY_FLOOR_MS / 60000)} min, or at once after the key or config.json changes`);
          break;
        }
      }
    }
    if (dead.size) save(devices().filter(d => !dead.has(d.token)));
    return {sent, tried: targets.length};
  }
  // Any device to watch the numbers for (server.mjs skips its tick otherwise).
  const wantsActivity = () => devices().some(d => d.la && (d.la.on || d.la.widget));
  return {register, notifyAsk, notifyNote, notifyTodo, notifyCard, notifyBadge, notifyActivity, wantsActivity, configured, devices};
}
