// A fake `nrBridge` handler on globalThis (the app's WKScriptMessageHandlerWithReply): answers by path, keeps the
// last message it was given.
let last = null;
const json = (status, v) => Promise.resolve({id: last.id, status, type: "application/json", body: JSON.stringify(v), base64: false});
const answers = {
  "/v1/status": () => json(200, {ok: true}),
  "/v1/terminal": () => json(200, {id: 5}),
  "/v1/shot": () => json(200, {path: "/x/shots/s.png"}),
  "/v1/todos/1/action": () => json(403, {error: {message: "the app's board may not do this", code: "app-board"}}),
  "/v1/images/img_1": () => Promise.resolve({id: last.id, status: 200, type: "image/png", body: btoa("\x89PNG"), base64: true}),
  "/v1/images/img_2": () => json(404, {error: {message: "no such picture"}}),
  "/v1/never": () => new Promise(() => {}),
  "/v1/reject": () => Promise.reject(new Error("not the shape")),
  "/v1/odd": () => Promise.resolve("nonsense"),
};
export const installFake = () => {
  last = null;
  globalThis.webkit = {messageHandlers: {nrBridge: {postMessage: m => { last = m; return (answers[m.path] || (() => json(500, {error: {message: "no fake"}})))(); }}}};
};
export const removeFake = () => { delete globalThis.webkit; last = null; };
export const lastMessage = () => last === null ? "" : JSON.stringify(last);
export const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]).buffer;
