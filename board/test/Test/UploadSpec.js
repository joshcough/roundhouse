// To-do #2270: fakes for an upload's progress. The app's `nrBridge` that sends `nr-upload` events for the call it was
// given (as BoardShell does for each relay piece), on a window stand-in; and an XMLHttpRequest that sends its body in
// steps (Bridge/Api.js xhrPostImpl).
import {keepAsIs, ladderFor} from "../Utils.Pictures/foreign.js";

const sleep = ms => new Promise(r => setTimeout(r, ms));
const win = () => {
  if (!globalThis.__uploadWin) {
    const t = new EventTarget();
    globalThis.__uploadWin = t;
    globalThis.addEventListener = (n, f) => t.addEventListener(n, f);
    globalThis.removeEventListener = (n, f) => t.removeEventListener(n, f);
    globalThis.dispatchEvent = e => t.dispatchEvent(e);
  }
  return globalThis.__uploadWin;
};
const tell = (id, sent, total) => win().dispatchEvent(new CustomEvent("nr-upload", {detail: {id, sent, total}}));

// pieces: how many pieces it "sends", every `every` ms, before it answers; other: also an event for another call's id
export const installPieces = pieces => every => () => {
  win();
  globalThis.webkit = {messageHandlers: {nrBridge: {postMessage: async m => {
    for (let i = 0; i <= pieces; i++) { tell("not-" + m.id, 1, 1); tell(m.id, i, pieces); await sleep(every); }
    return {id: m.id, status: 200, type: "application/json", body: JSON.stringify({path: "/x/shots/s.png"}), base64: false};
  }}}};
};
export const removePieces = () => { delete globalThis.webkit; };

// An XMLHttpRequest that sends `steps` progress events `every` ms apart, then answers 200 (or never, when hang).
export const installXhr = steps => every => hang => () => {
  globalThis.XMLHttpRequest = class {
    constructor() { this.upload = {}; this.headers = []; this.status = 0; this.responseText = ""; }
    open(method, url) { this.method = method; this.url = url; }
    setRequestHeader(k, v) { this.headers.push([k, v]); }
    abort() { this.aborted = true; if (this.onabort) this.onabort(); }
    async send(body) {
      globalThis.__lastXhr = this;
      const total = body.byteLength;
      for (let i = 1; i <= steps; i++) {
        await sleep(every);
        if (this.aborted) return;
        this.upload.onprogress && this.upload.onprogress({lengthComputable: true, loaded: Math.round(total * i / steps), total});
      }
      if (hang) return;
      this.upload.onload && this.upload.onload();
      this.status = 200; this.responseText = JSON.stringify({path: "/x/shots/x.jpg"});
      this.onload && this.onload();
    }
  };
};
export const removeXhr = () => { delete globalThis.XMLHttpRequest; };
export const lastXhrHeaders = () => JSON.stringify((globalThis.__lastXhr || {}).headers || []);
export const bytes = n => new Uint8Array(n).buffer;

// Pictures.js's budget, as plain values
export const keeps = road => size => width => height => kind => keepAsIs(road, {size, width, height, kind});
export const firstRung = road => width => height => { const r = ladderFor(road, width, height)[0]; return [r.width, r.height, Math.round(r.quality * 100)]; };
export const rungs = road => width => height => ladderFor(road, width, height).length;

// Api.js's upload with a short idle time (the board's is 45 s): EffectFnAff {status, text}
import {xhrPostImpl} from "../Bridge.Api/foreign.js";
export const xhrPostShort = idleMs => onProgress => xhrPostImpl({url: "../v1/shot", headers: [["x-board-key", "k"]], body: new ArrayBuffer(1000), idleMs, answerMs: idleMs})(onProgress);
