// board/tools/fixtures.mjs: writes board/test/fixtures/*.json from what a real bridge serves: starts a throwaway bridge
// (its own port and state dir, browser lock on), seeds it with seed.mjs, reads every route the board reads, and saves
// the answers. The PureScript specs decode every file; tests/board-build.test.mjs re-runs this and fails when the shapes
// (the field names and types, not the times) moved without the fixtures.
//   node board/tools/fixtures.mjs [outDir]
import {spawn} from "node:child_process";
import http from "node:http";
import {mkdtempSync, rmSync, writeFileSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {seed} from "./seed.mjs";

const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// node:http, not fetch: fetch adds its own Sec-Fetch-Mode (cors), and the bridge gives the key only to a document load
export function req(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const r = http.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(body != null ? {"content-length": Buffer.byteLength(body)} : {})}}, res => {
      let t = ""; res.setEncoding("utf8"); res.on("data", d => { t += d; }); res.on("end", () => resolve({status: res.statusCode, text: t}));
    });
    r.on("error", reject); if (body != null) r.write(body); r.end();
  });
}

// port: the test passes one from tests/helpers/port.mjs (claimed, so no other test's bridge holds it); by hand, a random one.
export async function capture({port = 24000 + Math.floor(Math.random() * 2000)} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-board-fixtures-"));
  const child = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "pipe"]});
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  try {
    // the banner, or the bridge's own end: on a loaded runner a start can take well over 10 s, and a bridge that lost its
    // port must not have its seed and reads land on whatever server holds it
    for (let i = 0; i < 600 && !/jobs:/.test(out) && child.exitCode === null; i++) await sleep(100);
    if (!/jobs:/.test(out)) throw new Error("the throwaway bridge did not start:\n" + out);
    seed(port);
    const page = (await req(port, "GET", "/board/")).text, key = /name="board-key" content="([^"]*)"/.exec(page)[1];
    const H = {"x-board-key": key, "sec-fetch-site": "same-origin"};
    const post = await req(port, "POST", "/v1/terminal", {...H, origin: "http://127.0.0.1:" + port, "content-type": "application/json"}, JSON.stringify({text: "Sent from the board"}));
    if (post.status !== 200) throw new Error("send: " + post.status + " " + post.text);
    const get = async p => { const r = await req(port, "GET", p, H); if (r.status !== 200) throw new Error(p + ": " + r.status + " " + r.text); return JSON.parse(r.text); };
    return {agents: await get("/v1/agents"), todos: await get("/v1/todos"), changes: await get("/v1/changes"), graph: await get("/v1/todos/graph"), stories: await get("/v1/stories"), status: await get("/v1/status"), thread: await get("/v1/board/thread"), bridgeSettings: await get("/v1/bridge/settings"), search: await get("/v1/board/search?q=build"), send: JSON.parse(post.text)}; // search: story #326
  } finally { child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true}); }
}
// the shape of a JSON value: field names and types, arrays merged over their items (times and words left out)
export function shape(v) {
  if (Array.isArray(v)) { const m = {}; for (const x of v) { const s = shape(x); if (s && typeof s === "object" && !Array.isArray(s)) Object.assign(m, s); else m["*"] = s; } return [m]; }
  if (v && typeof v === "object") { const o = {}; for (const k of Object.keys(v).sort()) o[k] = shape(v[k]); return o; }
  return v === null ? "null" : typeof v;
}
// a fixture with what changes on every run masked: times (ms since 1970), ports, the temp dir, image ids, thread revs, the
// story feed's cursor, the bridge's start time and the checkout it runs from. tests/board-build.test.mjs compares a fresh
// capture with the committed files through this, so any other difference (a change, an agent, a count) is drift.
export function stable(v, key = "") {
  if (Array.isArray(v)) return v.map(x => stable(x, key));
  if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).map(k => [k, stable(v[k], k)]));
  if (typeof v === "number" && v >= 1e11) return "<time>";
  if (typeof v !== "string") return v;
  if (key === "rev") return "<rev>";
  if (v.startsWith("/") && v.includes("nr-board-fixtures-")) return "<tmp>";
  if (/^\d{9,}\.\w+$/.test(v)) return "<cursor>";
  return v.replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>").replace(/img_[0-9a-z]+/g, "img_<id>")
    .replace(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z$/, "<time>").replace(/^[\w./-]+ [0-9a-f]{12}$/, "<code>");
}
if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2] || fileURLToPath(new URL("../test/fixtures/", import.meta.url));
  mkdirSync(outDir, {recursive: true});
  const all = await capture();
  for (const [k, v] of Object.entries(all)) writeFileSync(path.join(outDir, k + ".json"), JSON.stringify(v, null, 1) + "\n");
  console.log("wrote " + Object.keys(all).map(k => k + ".json").join(", ") + " to " + outDir);
}
