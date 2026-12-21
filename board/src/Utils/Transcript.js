// Story #152: Save transcript (Settings > General). The bridge pages the conversation (GET /v1/board/transcript?rows=1,
// bridge/transcript.mjs) and this board makes the Markdown file from those rows (views/transcript.mjs, shared with the
// bridge's answer to an older board); this device keeps where its last save ended, so the next save holds only what came after it.
// The mark is per device (this browser's or this app's localStorage) and per bridge (Utils/History.js historyKeyOf of
// Utils/Kept.js's key), and moves only once the file was really handed over: shared, or downloaded. A share he cancels
// keeps the old mark, so nothing is skipped.
// Handing the file over, the first that works: the app's own share sheet (nrNative op "share", which answers with an
// `nr-native` event {kind: "share", ok}), the browser's share sheet with the file (Web Share), else a download.
// Utils/History.js historyKeyOf, written out here: a foreign module cannot import another (spago copies each alone).
// tests/board-transcript.test.mjs holds the two equal.
import {transcriptMarkdown} from "../../../views/transcript.mjs"; // the same path in src/ and in spago's output/<Module>/foreign.js

export const historyKeyOf = k => typeof k === "string" && k ? k.split("|")[0] : null;

export const PREFIX = "board.transcript:";
const keyOf = keptKey => PREFIX + (historyKeyOf(keptKey) || "this");
const storage = () => { try { return globalThis.localStorage || null; } catch (_) { return null; } };

// {after, at, count}: the cursor to send, when the last save was, how many it held; after "" and at 0: never saved here.
export function markOf(keptKey, store = storage()) {
  try {
    const j = JSON.parse((store && store.getItem(keyOf(keptKey))) || "null");
    if (j && typeof j.after === "string" && Number.isFinite(j.at)) return {after: j.after, at: j.at, count: Number.isFinite(j.count) ? j.count : 0};
  } catch (_) { /* damaged: never saved */ }
  return {after: "", at: 0, count: 0};
}
export function markSet(keptKey, mark, store = storage()) {
  try { if (store) store.setItem(keyOf(keptKey), JSON.stringify({after: String(mark.after), at: +mark.at, count: +mark.count || 0})); } catch (_) { /* full or blocked: the next save holds it all again */ }
}

const pad = n => String(n).padStart(2, "0");
// roundhouse-chat-2026-12-17-150407.md, in this device's time (to the second: two saves in a minute differ)
export function fileName(now) {
  const d = new Date(now);
  return "roundhouse-chat-" + d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + "-" + pad(d.getHours()) + pad(d.getMinutes()) + pad(d.getSeconds()) + ".md";
}
// The line under Save transcript: when this device last saved, in its own words.
export function markLine(mark, now) {
  if (!mark || !mark.at) return "Not saved from this device yet: the first save holds the whole conversation.";
  const d = new Date(mark.at), today = new Date(now);
  const time = d.toLocaleTimeString("en-US", {hour: "numeric", minute: "2-digit"});
  const same = d.getFullYear() === today.getFullYear() && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
  const day = same ? "today" : d.toLocaleDateString("en-US", {month: "short", day: "numeric", ...(d.getFullYear() === today.getFullYear() ? {} : {year: "numeric"})});
  return "Last saved from this device " + day + " at " + time + ".";
}

// ---- handing the file over. env: {native, share, download} (tests give their own). → "shared" | "downloaded" | "cancelled" | "failed"
const inApp = () => { try { return location.protocol === "nr-board:" && !!(globalThis.webkit && globalThis.webkit.messageHandlers && globalThis.webkit.messageHandlers.nrNative); } catch (_) { return false; } };
export function liveEnv() {
  return {
    native: inApp() && globalThis.nrNativeFeatures && globalThis.nrNativeFeatures.share === true ? (name, text) => new Promise(resolve => {
      const on = e => { const d = e && e.detail; if (d && d.kind === "share") { globalThis.removeEventListener("nr-native", on); resolve(d.ok === true ? "shared" : "cancelled"); } };
      globalThis.addEventListener("nr-native", on);
      try { globalThis.webkit.messageHandlers.nrNative.postMessage({v: 1, op: "share", name, text}); } catch (_) { globalThis.removeEventListener("nr-native", on); resolve("failed"); }
    }) : null,
    share: (() => {
      try {
        const n = globalThis.navigator;
        if (!n || typeof n.share !== "function" || typeof n.canShare !== "function" || typeof File !== "function") return null;
        return async (name, text) => {
          const file = new File([text], name, {type: "text/markdown"});
          if (!n.canShare({files: [file]})) return "unsupported";
          await n.share({files: [file], title: name});
          return "shared";
        };
      } catch (_) { return null; }
    })(),
    download: (name, text) => {
      const url = URL.createObjectURL(new Blob([text], {type: "text/markdown;charset=utf-8"}));
      const a = document.createElement("a");
      a.href = url; a.download = name; a.style.display = "none";
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return "downloaded";
    },
  };
}
export async function handOver(name, text, env = liveEnv()) {
  if (env.native) return env.native(name, text);
  if (env.share) {
    try { const r = await env.share(name, text); if (r !== "unsupported") return r; }
    catch (e) { if (e && e.name === "AbortError") return "cancelled"; /* refused: download it instead */ }
  }
  try { return env.download ? env.download(name, text) : "failed"; } catch (_) { return "failed"; }
}

// ---- PureScript (Utils.Transcript)
export const markImpl = keptKey => () => markOf(keptKey);
export const markSetImpl = keptKey => mark => () => markSet(keptKey, mark);
export const markLineImpl = mark => now => markLine(mark, now);
export const fileNameImpl = now => fileName(now);
export const tzImpl = () => -new Date().getTimezoneOffset();
export const handOverImpl = name => text => (onError, onSuccess) => {
  handOver(name, text).then(onSuccess, () => onSuccess("failed"));
  return (e, onCErr, onCOk) => { onCOk(); };
};

// The file's text from the rows the bridge served (anything that is not a row is left out); tz: minutes east of UTC.
const rowOk = r => r && typeof r === "object" && (r.kind === "msg" || r.kind === "note") && Number.isFinite(r.t) && typeof r.who === "string" && typeof r.text === "string";
export const markdownOf = (rows, tz, now, continued) => transcriptMarkdown((Array.isArray(rows) ? rows : []).filter(rowOk).map(r => ({kind: r.kind, id: +r.id, t: r.t, who: r.who, text: r.text, pics: Number.isFinite(r.pics) ? r.pics : 0})), {tz, now, continued});
export const markdownImpl = rows => tz => now => continued => markdownOf(rows, tz, now, continued);
