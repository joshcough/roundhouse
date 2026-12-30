// views/origin.mjs: where one of his messages came from, in words (story #625): the app by its own name, and the device.
// The bridge stores what the app said (bridge/board.mjs originOf); the names people read are made here, by the board
// (board/src/Component/Origins.js, FFI) and for Claude's line (tools/ear-core.mjs originTag), so the two never differ.
// Nothing is guessed: what a message does not say is left out, and an older one shows what it has.
// Pure: no imports.

// A name as it may be shown and stored: one line, no control characters, nothing that closes Claude's "[…]" tag.
export const cleanName = (v, max = 60) => typeof v !== "string" ? "" : [...v.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}[\]()"<>]+/gu, " ").replace(/\s+/g, " ").trim()].slice(0, max).join("").trim();

// A host name ("Test-Mac.local") without its domain; any other name as it is.
const bare = n => /\s/.test(n) ? n : n.replace(/\..*$/, "");

// One device, however it says its name: "Sam's MacBook Pro" (the name in its settings), "Sams-MacBook-Pro.local" and
// "sams-macbook-pro.local" (its host name) are one. "" : no name. A name given in Settings is kept under this key.
export const deviceKey = name => bare(cleanName(name)).toLowerCase().replace(/['\u2018\u2019]/g, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 60);

// The name in words: a host name's dashes and small letters are undone, any other name stays as its owner wrote it.
const WORDS = {iphone: "iPhone", ipad: "iPad", ipod: "iPod", imac: "iMac", macbook: "MacBook", mac: "Mac"};
export function deviceWords(name) {
  const c = cleanName(name), n = bare(c);
  if (/\s/.test(c) || !/-/.test(n)) return Object.hasOwn(WORDS, n) ? WORDS[n] : n;
  return n.split("-").filter(Boolean).map(w => Object.hasOwn(WORDS, w) ? WORDS[w] : w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w).join(" ");
}

// "Sam's MacBook Pro" → "MacBook Pro": on the board every device is his. Only in front of the kind of device.
export const withoutOwner = words => words.replace(/^\S+s\s+(?=(?:MacBook|iMac|Mac|iPhone|iPad)\b)/, "").replace(/^\S+['\u2019]s\s+(?=\S)/, "") || words;

// What each of these devices is called: [{key, name}] → {key: words}. A name he gave (`names`, by key) wins; the owner's
// name is left off unless two devices would then read the same.
export function deviceNames(devices, names = {}) {
  const given = k => Object.hasOwn(names, k) ? names[k] : "", out = {}, short = {};
  for (const d of devices) short[d.key] = given(d.key) || withoutOwner(deviceWords(d.name));
  for (const d of devices) out[d.key] = !given(d.key) && devices.some(x => x.key !== d.key && short[x.key].toLowerCase() === short[d.key].toLowerCase()) ? deviceWords(d.name) : short[d.key];
  return out;
}

// Claude's words for a stored origin (docs/ai-brief-generic.md): "Tune Lab Dev 1.2 (34) · Sam's MacBook Pro", the kind
// of device behind a name that does not say it ("· BlueWhale (iPad)"). An app that does not name itself: the label alone.
const KIND_IN = {iPad: /ipad/i, iPhone: /iphone/i, Mac: /mac/i};
export function originTag(o) {
  if (!o || typeof o !== "object") return "";
  const label = String(o.label || "").replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 40), app = cleanName(o.appName, 40), device = cleanName(o.called, 40) || deviceWords(o.device || (app ? o.name : ""));
  if (!app && !(o.device && o.road !== "app")) { const own = label === "App" ? cleanName(o.name, 40) : ""; return label + (own ? ` (${own})` : ""); }
  const kind = Object.hasOwn(KIND_IN, o.kind || "") ? o.kind : "";
  const at = device ? device + (kind && !KIND_IN[kind].test(device) ? ` (${kind})` : "") : kind;
  return [app ? app + versionPart(o.version) : label, at].filter(Boolean).join(" \u00b7 ");
}
// A version as the apps send it: "1.2" or "1.2 (34)", the build in brackets. Anything else is not said.
export const cleanVersion = v => typeof v === "string" && /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,23}(?: \([0-9A-Za-z.+_-]{1,24}\))?$/.test(v) ? v : "";
const versionPart = v => cleanVersion(v) ? " " + v : "";
