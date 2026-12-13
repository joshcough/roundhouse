// tests/helpers/fake-server.mjs — a real node:http server on a random
// 127.0.0.1 port that records every request (method, path, headers, body)
// BEFORE the handler runs, so a test asserts on what the library actually
// sent even when the handler 404s. SSE helpers speak the OpenAI stream shape.
import http from "node:http";

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}
export function sendJson(res, status, obj, headers = {}) {
  res.writeHead(status, {"content-type": "application/json", ...headers});
  res.end(JSON.stringify(obj));
}
export function sseStart(res, headers = {}) { res.writeHead(200, {"content-type": "text/event-stream", ...headers}); }
export function sse(res, obj) { res.write("data: " + JSON.stringify(obj) + "\n\n"); }
export function sseDone(res) { res.write("data: [DONE]\n\n"); res.end(); }
export function sseText(res, words, headers) { sseStart(res, headers); for (const w of words) sse(res, {choices: [{delta: {content: w}}]}); sse(res, {choices: [{delta: {}, finish_reason: "stop"}]}); sseDone(res); }

export function startServer(handler) {
  const requests = [];
  const srv = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://x");
    const raw = await readBody(req);
    let json = null;
    if (raw.length) { try { json = JSON.parse(raw.toString("utf8")); } catch (err) { /* not JSON (an uploaded image) */ } }
    const rec = {method: req.method, path: url.pathname, query: url.searchParams, headers: req.headers, raw, json};
    requests.push(rec);
    try { await handler(req, res, rec); } catch (err) { if (!res.headersSent) sendJson(res, 500, {error: String(err && err.message || err)}); else res.end(); }
  });
  return new Promise(resolve => srv.listen(0, "127.0.0.1", () => resolve({
    requests, url: "http://127.0.0.1:" + srv.address().port,
    close: () => new Promise(r => srv.close(r)),
  })));
}
