// tests/helpers/addons-bridge.mjs: a throwaway bridge for the add-on tests (tests/addons-bridge.test.mjs,
// tests/addons-install.test.mjs), with the fixture add-ons under tests/fixtures/ loaded through BRIDGE_ADDONS_DIRS.
//   b.req(method, path, headers, body)   a plain request (no key: a program on this Mac when it sends JSON)
//   b.local(method, path, body)          a program on this Mac (what the CLI sends)
//   b.keyed(method, path, body)          the Mac's own board (its key, a same-origin page)
//   b.app(method, path, body)            the app's board
import http from "node:http";
import * as httpx from "./http-request.mjs";
import path from "node:path";
import {spawn} from "node:child_process";
import {testPort} from "./port.mjs";
import {bridgeUp} from "./bridge-proc.mjs";
import {stopFirst, tempDir} from "./temp.mjs";

export const RUN = new URL("./run-bridge-profile.mjs", import.meta.url).pathname;
export const FIXTURES = new URL("../fixtures/addons", import.meta.url).pathname;
export const BAD_FIXTURES = new URL("../fixtures/addons-bad", import.meta.url).pathname;
export const sleep = ms => new Promise(r => setTimeout(r, ms));
export const until = async (f, ms = 10000) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) throw new Error("timed out"); await sleep(40); } };

export async function addonsBridge(t, {env = {}, args = [], dirs = [FIXTURES], before = [], dir = null, profile = {}, web = "none"} = {}) {
  dir = dir || tempDir(t, "rh-addons-");
  const state = path.join(dir, "jobs", "state");
  for (const f of [].concat(before)) f(state);
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", web, ...args],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_PHONE_RELAY: "", BRIDGE_PHONE_RELAY_BOARD: "", BRIDGE_SUPERVISED: "0",
      BRIDGE_ADDONS_DIRS: dirs.join(":"), BRIDGE_ADDONS_NO_TASKPOLICY: "1", NR_TEST_PROFILE: JSON.stringify(profile), ...env}, stdio: ["ignore", "pipe", "pipe"], detached: true}); // own group: stopProc kills the watcher scripts the bridge spawned too
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, dir, state, child, out: () => out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => new Promise((resolve, reject) => {
    const data = body == null ? null : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
  b.local = (method, p, body) => b.req(method, p, {"content-type": "application/json"}, body);
  b.keyed = async (method, p, body) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1];
    return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(method !== "GET" ? {origin: b.origin, "content-type": "application/json"} : {})}, body);
  };
  b.app = (method, p, body) => b.req(method, p, {"x-nr-board": "app", "x-nr-app": "chat", ...(body ? {"content-type": "application/json"} : {})}, body);
  b.addon = async (id, how = b.local) => (await how("GET", "/v1/addons")).json.addons.find(a => a.id === id);
  return b;
}
