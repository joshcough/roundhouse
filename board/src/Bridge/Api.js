// To-do #2270: an upload (POST /v1/shot, /v1/file) that says how far it got. fetch cannot tell how much of a body is
// sent, so an upload is an XMLHttpRequest: its upload progress goes to onProgress (0 to 1, once per whole percent), and it
// ends as status 0 ("the bridge is not answering") when nothing moved for idleMs: no byte sent while sending, no answer
// once all is sent; and at once when the device says it went offline. A slow link that keeps moving is never cut off.
// Same headers and same connect-src as fetch.
// EffectFnAff: (onError, onSuccess) -> canceler. Never fails: answers {status, text}.
export const xhrPostImpl = req => onProgress => (onError, onSuccess) => {
  let alive = true, timer = null, shown = -1;
  const gone = () => { try { x.abort(); } catch (_) { /* gone */ } done({status: 0, text: ""}); };
  const off = () => { try { globalThis.removeEventListener("offline", gone); } catch (_) { /* no window */ } };
  const done = r => { if (alive) { alive = false; clearTimeout(timer); off(); onSuccess(r); } };
  const idle = ms => { clearTimeout(timer); timer = setTimeout(() => { try { x.abort(); } catch (_) { /* gone */ } done({status: 0, text: ""}); }, ms); };
  const tell = f => { const pct = Math.floor(Math.max(0, Math.min(1, f)) * 100); if (pct !== shown) { shown = pct; try { onProgress(pct / 100)(); } catch (_) { /* the page went on */ } } };
  let x;
  try {
    x = new XMLHttpRequest();
    x.open("POST", req.url, true);
    for (const [k, v] of req.headers) x.setRequestHeader(k, v);
    x.upload.onprogress = e => { if (!alive) return; if (e.lengthComputable && e.total > 0) tell(e.loaded / e.total); idle(req.idleMs); };
    x.upload.onload = () => { if (alive) { tell(1); idle(req.answerMs); } };
    x.onload = () => done({status: x.status, text: String(x.responseText || "")});
    x.onerror = () => done({status: 0, text: ""});
    x.onabort = () => done({status: 0, text: ""});
    x.ontimeout = () => done({status: 0, text: ""});
    try { globalThis.addEventListener("offline", gone); } catch (_) { /* no window */ }
    idle(req.idleMs);
    x.send(req.body);
  } catch (_) { done({status: 0, text: ""}); }
  return (cancelError, onCancelerError, onCancelerSuccess) => { alive = false; clearTimeout(timer); off(); try { if (x) x.abort(); } catch (_) { /* gone */ } onCancelerSuccess(); };
};

export const browserOnline = () => typeof navigator === "undefined" || navigator.onLine !== false;
