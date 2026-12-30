// bridge/actor.mjs: who is acting on a request (convention audit, docs/plans/2026-12-12-convention-audit.md, A5 / top 8).
// "His own tap" used to be any request with an x-nr-app header, written out at 8 sites; any local curl could send it.
// Now one answer, from real proof only:
//   person   the keyed web board (req.board: boardGate checked x-board-key), or an app whose x-nr-app-key matches the key
//            this bridge issued to its x-nr-device after a person proved the pairing (the bridge's own Mac dialog under
//            --mac-confirm, or the approver's device on the tailnet decision listener). x-nr-app alone proves nothing.
//   claude   a local program on this Mac with neither (the CLI, the hooks, a curl): Claude's side.
//   unknown  anything else (a proxied or remote request with no proof).
// RULES says which actors may do each "his own tap" thing; the server asks allows(rule, actor(req)) at every site.
// What this does not stop: a program that deliberately reads the board's key out of the page (bridge/macconfirm.mjs says
// so) or edits this bridge's state files. It stops a header, or a forgotten check, from making anyone "him".

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const ACTORS = ["person", "claude", "unknown"];
export const APP_KEY_HEADER = "x-nr-app-key";
export const APP_KEYS_MAX = 20; // paired devices kept; the oldest pairing goes first
export const PAIR_DENY_MS = 10 * 60000; // a device whose pairing was refused is not asked about again for this long
const DEVICE_RE = /^[\w.:-]{1,64}$/;

// The one decision. proof: {board, appKey, local}, each already checked by the caller.
export function actorOf({board = false, appKey = false, local = false} = {}) {
  if (board || appKey) return "person";
  if (local) return "claude";
  return "unknown";
}

// Each rule: the actors allowed. The table test (tests/actor.test.mjs) walks every rule × actor, here and on a real bridge.
export const RULES = Object.freeze({
  "question-tick": ["person"],     // POST /v1/todos/:id/action done|undo|delete on a question row: only he ticks his question
  "row-seen": ["person"],          // POST /v1/todos/:id/action seen: only he says he has seen a row
  "rows-seen": ["person"],         // POST /v1/todos/seen (Catch up's Mark all seen)
  "question-decide": ["claude"],   // POST /v1/todos/:id/action decide: the asking Claude's --question-close on this Mac, never his tap
  "tap-no-turn": ["person"],       // his own done/delete: rows that waited on it get no "Your turn" (he is looking at them)
  "tick-by-him": ["person"],       // todosAct's `his`: the tick is recorded as his
  "reply-answers": ["person"],     // POST /v1/terminal with replyTo: his reply that picks an option (to-do #683) or that the board marks as an answer (story #361) answers that question; a plain message, the lone open question
  "notices": ["person"],           // GET /v1/board/notices: only his board or his app takes (and acks) notices
  "agent-stop": ["person"],        // POST /v1/agents/:id/wrong {stop: true} on an agent row (story #151): only his tap asks the main session to stop one
  "dismiss-finished": ["person"],  // POST /v1/board/dismissed (to-do #1039): sending a Just finished row away on every board of this bridge
  "installs": ["person"],          // POST /v1/installs (to-do #3300): when new versions go on his devices, a pause, and Install on one that waits; Claude passes on what he said in the chat with --install-go
  "origins": ["person"],           // POST /v1/board/origins (story #625): a device's name, an app only in that app, on every board of this bridge
  "tabs": ["person"],              // POST /v1/board/tabs (to-do #1007): hiding or showing a lane's tab on every board of this bridge
  "chat-seen": ["person"],         // POST /v1/board/seen (to-do #2424): the board saw the chat, so the icon's unread badge drops on every device
  "star": ["person"],              // POST /v1/board/star (story #212): starring or unstarring a chat message on every board of this bridge
  "transcript": ["person"],       // GET /v1/board/transcript (story #152): Save transcript, the whole conversation as a file: his tap only, never the CLI
  "compact": ["person"],           // POST /v1/session/compact (to-do #516, #1492): Compact on the Mac's board or the app's, his tap only
  "session-reset": ["person"],     // POST /v1/session/clear and /v1/session/restart (story #357): Clear and Restart beside Compact, his tap only
  "agent-resume": ["person"],
  "pacing": ["person", "claude"],  // POST /v1/pacing (to-do #1952, #2489): the usage popover's Pacing on the Mac's board or a paired device (the app's board answers to "person" only); a program on this Mac keeps its local road (never a web page)
  "own-watcher-switch": ["person", "claude"], // POST /v1/watchers/<own-id> {on} (story #432): switching your own watcher on or off; the board, a paired app or a program on this Mac (adding one or changing its command is the Mac's board's or a program's there only)
  "todo-order": ["person"],        // POST /v1/todos/order (to-do #2496): his drag of a to-do on the Plan's Up next or Later, on the Mac's board or a paired device (to-do #2494); Claude sets a step with --todo-order instead
  "story-order": ["person"],       // POST /v1/stories/order (story #399): his drag on the Plan's Up next, on the Mac's board or a paired device (to-do #2494); Claude ranks with stories.mjs rank instead      // POST /v1/agents/:id/wrong {resume: true} on a paused agent row (to-do #925): only his tap asks the main session to resume one
});
export function allows(rule, actor) {
  const r = RULES[rule];
  if (!r) throw new Error("no such actor rule: " + rule);
  return r.includes(actor);
}

// ---- app keys: STATE_DIR/app-keys.json {devices: {<device>: {hash, app, name, at, kind?}}}; only sha256 hashes are kept.
export const hashKey = key => crypto.createHash("sha256").update(String(key)).digest("hex");
export const validDevice = d => typeof d === "string" && DEVICE_RE.test(d);
export function appKeysLoad(file) {
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && typeof j.devices === "object" && j.devices && !Array.isArray(j.devices)) return j; } catch { /* none yet */ }
  return {devices: {}};
}
export function appKeysSave(file, box) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(box, null, 1), {mode: 0o600});
  fs.renameSync(tmp, file);
}
// Does this device's key match? Timing-safe; false for anything missing or malformed.
export function appKeyMatches(box, device, key) {
  if (!validDevice(device) || typeof key !== "string" || key.length < 16 || key.length > 200) return false;
  const rec = box && box.devices && Object.prototype.hasOwnProperty.call(box.devices, device) ? box.devices[device] : null;
  if (!rec || typeof rec.hash !== "string" || rec.hash.length !== 64) return false;
  return crypto.timingSafeEqual(Buffer.from(hashKey(key)), Buffer.from(rec.hash));
}
// Whether the device's record still stands. A key given over the relay (rec.phone: that pairing's id) is good only while
// that phone is paired: forgetting the phone ends its key too. phoneThere(pid): is it paired now.
export const appKeyStands = (box, device, phoneThere) => {
  const rec = box && box.devices && Object.prototype.hasOwnProperty.call(box.devices, device) ? box.devices[device] : null;
  return !!rec && (!rec.phone || !!phoneThere(rec.phone));
};
// To-do #3653: "is this address my Mac?", asked by a paired app before it sends its key to an address that is new to it
// (GET /v1/app-key/proof?nonce=, no key and no token in the request). The answer is made with the hash this bridge keeps
// of that device's key, which only this Mac and the app (from its key) have; the address the app called is in it, so an
// answer fetched from the real Mac by somebody at another address does not fit. The hash never leaves. "" : no such device.
const NONCE_RE = /^[A-Za-z0-9_-]{22,64}$/;
export const validNonce = n => typeof n === "string" && NONCE_RE.test(n);
export const keyProof = (hash, device, host, nonce) => crypto.createHmac("sha256", String(hash)).update(["roundhouse app key", device, String(host).toLowerCase(), nonce].join("\n")).digest("base64url");
export function appKeyProof(box, device, host, nonce) {
  if (!validDevice(device) || !validNonce(nonce) || !host) return "";
  const rec = box && box.devices && Object.prototype.hasOwnProperty.call(box.devices, device) ? box.devices[device] : null;
  return rec && typeof rec.hash === "string" && rec.hash.length === 64 ? keyProof(rec.hash, device, host, nonce) : "";
}
// Is `host` (a Host header) an address of ours for a call that arrived at `localAddress`? An IP address must be the very
// one the call arrived at: a Host of somebody else's address is a call passed on. A name passed the bridge's Host rule.
export function hostIsHere(host, localAddress) {
  const h = String(host || "").trim().toLowerCase(), name = h.startsWith("[") ? h.slice(1, h.indexOf("]")) : h.replace(/:\d+$/, "");
  const at = String(localAddress || "").toLowerCase().replace(/^::ffff:/, "");
  if (name === "localhost") return at === "::1" || /^127\./.test(at);
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || name.includes(":") ? name === at : !!name;
}
// A new key for the device (replacing any it had); returns the key itself, which is never stored. kind: iPad, iPhone or
// Mac when the app said so (bridge/board.mjs deviceKindOf, checked by the caller), kept for its messages' origin.
export function appKeyIssue(box, {device, app, name, kind, phone}, now) {
  if (!validDevice(device)) throw Object.assign(new Error("x-nr-device must be 1 to 64 of letters, digits, . : _ -"), {code: 400});
  const key = crypto.randomBytes(32).toString("base64url");
  box.devices[device] = {hash: hashKey(key), app: clean(app, 40), name: clean(name, 60), at: now, ...(kind ? {kind} : {}), ...(phone ? {phone} : {})};
  const ids = Object.keys(box.devices).sort((a, b) => (box.devices[b].at || 0) - (box.devices[a].at || 0));
  for (const id of ids.slice(APP_KEYS_MAX)) delete box.devices[id];
  return key;
}
const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029"\u201c\u201d]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);

// What a person reads when a tap from a device that is not approved is refused. It follows "Star not saved: ".
export const notApprovedText = kind => `this ${kind || "device"} is not approved on your Mac yet`;

// The Mac dialog's words for a pairing, from the request's device, app and name, cleaned and one line each.
export function pairText({device, app, name}) {
  return [
    "An app asks Roundhouse to act for you: to answer Claude's questions, tick off your to-dos and mark things as seen.",
    "App: " + (clean(app, 40) || "unnamed"),
    "Device: " + (clean(name, 60) || "unnamed") + " (" + clean(device, 64) + ")",
    "Allow only if you just opened this app on that device yourself.",
  ].join("\n\n");
}
