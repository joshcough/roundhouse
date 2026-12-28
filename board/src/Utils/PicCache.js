// To-do #2291: the chat's pictures kept on this device. Every open fetched each picture again (on a slow link a new
// note waited 27-34 s behind them); a picture's bytes never change for its id (bridge/board.mjs: an image id or a
// shot's time-stamped file name), so once fetched (or sent from here) it is drawn from here. IndexedDB, one record per
// bridge and picture ({id: bridge + "\n" + picture id, at, blob}); at most MAX pictures, the ones drawn longest ago go.
// Storage that is missing, blocked or full is never an error: the picture is fetched as before.
export const MAX = 300;
const DB = "roundhouse-board-pics";
// the blob behind each picture's object URL this page made (Api's, Native.js's, Pictures.bytesUrl's, this file's): the
// page's CSP lets a blob: URL be drawn but not fetched, so the bytes to keep are found here
const blobs = () => globalThis.__nrPicBlobs || (globalThis.__nrPicBlobs = new Map());
export const blobUrlImpl = blob => () => { const u = URL.createObjectURL(blob); blobs().set(u, blob); return u; };
export const revokeImpl = u => () => { if (typeof u === "string" && u.startsWith("blob:")) { blobs().delete(u); URL.revokeObjectURL(u); } };

let dbp = null;
const db = () => dbp || (dbp = new Promise((resolve, reject) => {
  const idb = globalThis.indexedDB;
  if (!idb) { reject(new Error("no IndexedDB")); return; }
  const r = idb.open(DB, 1);
  r.onupgradeneeded = () => { const st = r.result.createObjectStore("pics", {keyPath: "id"}); st.createIndex("at", "at"); };
  r.onsuccess = () => resolve(r.result);
  r.onerror = () => reject(r.error);
}).catch(e => { dbp = null; throw e; }));
const tx = (mode, f) => db().then(d => new Promise((resolve, reject) => {
  const t = d.transaction("pics", mode), out = f(t.objectStore("pics"));
  t.oncomplete = () => resolve(out && out.result);
  t.onerror = t.onabort = () => reject(t.error);
}));
const timeout = (p, ms) => Promise.race([p, new Promise(r => setTimeout(() => r(null), ms))]);

// an object URL of the kept picture, or "" (not kept, no bridge, no storage; never longer than 1.5 s)
export const getImpl = bridge => id => (onError, onSuccess) => {
  if (!bridge || !id) { onSuccess(""); return (e, ce, cs) => cs(); }
  timeout(tx("readonly", st => st.get(bridge + "\n" + id)), 1500).then(rec => {
    if (rec && rec.blob instanceof Blob && rec.blob.size > 0) {
      onSuccess(blobUrlImpl(rec.blob)());
      tx("readwrite", st => st.put({...rec, at: Date.now()})).catch(() => {}); // drawn now: kept longest
    } else onSuccess("");
  }, () => onSuccess(""));
  return (e, ce, cs) => cs();
};

// keep the picture an object URL this page made holds (fetched, or his own just sent); in the background, never an error
export const putImpl = bridge => id => url => () => {
  if (!bridge || !id || !url) return;
  (async () => {
    try {
      const blob = blobs().get(url);
      if (!blob || !blob.size) return;
      await tx("readwrite", st => st.put({id: bridge + "\n" + id, at: Date.now(), blob}));
      const n = await tx("readonly", st => st.count());
      if (n > MAX) await tx("readwrite", st => {
        let extra = n - MAX;
        const c = st.index("at").openCursor();
        c.onsuccess = () => { const cur = c.result; if (cur && extra > 0) { cur.delete(); extra--; cur.continue(); } };
        return c;
      });
    } catch (_) { /* storage full or blocked: fetched again next time */ }
  })();
};

export const removeImpl = bridge => id => () => { if (bridge && id) tx("readwrite", st => st.delete(bridge + "\n" + id)).catch(() => {}); };

// Story #512: the one screenshot he pressed Send on and that is not up yet, kept so a reload or the app closing loses
// nothing. Its `at` is never the oldest, so the clean-up above never takes it, and its read has no time limit.
const WAITING = "\nwaiting capture";
const aff = (p, none) => (onError, onSuccess) => { p().then(onSuccess, () => onSuccess(none)); return (e, ce, cs) => cs(); };
const NONE = {ok: false, bytes: new ArrayBuffer(0), mime: ""};
// true once it is kept; false when the device refuses
export const waitPutImpl = bridge => bytes => mime => aff(async () => {
  if (!bridge) return false;
  await tx("readwrite", st => st.put({id: bridge + WAITING, at: Number.MAX_SAFE_INTEGER, blob: new Blob([bytes], {type: mime})}));
  return true;
}, false);
export const waitGetImpl = bridge => aff(async () => {
  const rec = bridge ? await tx("readonly", st => st.get(bridge + WAITING)) : null;
  return rec && rec.blob instanceof Blob && rec.blob.size > 0 ? {ok: true, bytes: await rec.blob.arrayBuffer(), mime: rec.blob.type} : NONE;
}, NONE);
export const waitDropImpl = bridge => () => { if (bridge) tx("readwrite", st => st.delete(bridge + WAITING)).catch(() => {}); };
