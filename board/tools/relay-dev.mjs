// board/tools/relay-dev.mjs (to-do #2010): dev.mjs over the RELAY, as a phone away from home reaches its Mac. Three
// throwaway pieces, nothing live touched:
//   - a relay: the real Worker code (relay/src) on 127.0.0.1, as tests/helpers/relay-world.mjs serves it;
//   - "the Mac": a bridge on <port>, seeded by seed.mjs like dev.mjs, Claude off, the app over the relay on, its
//     pairing dialog played by tests/helpers/fake-code-entry.mjs (it types the code written to codeFile(<port>));
//   - "the page": a bridge on <port>+1 with nothing in it, serving the board the browser opens.
// A browser on the page pairs with the Mac through the relay (shots.mjs pairRelay: Settings > Connection > Add profile,
// the pairing text, the code) and from then on every board call goes as a sealed rpc through the relay.
//   node board/tools/relay-dev.mjs [port]          (default 24581; never 8787 or 8788)
import http from "node:http";
import {spawn} from "node:child_process";
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {seed, seedReviews, seedLongTodos, seedLater, seedGroups, seedDiffRepo} from "./seed.mjs";
import {relayServer} from "../../tests/helpers/relay-world.mjs";

// where the Mac's stand-in dialog reads the code the browser shows (shots.mjs pairRelay writes it)
export const codeFile = port => path.join(tmpdir(), `nr-relay-dev-${port}.code`);

// The Mac bridge's pairing text (rhpair1:…), as its own board's Pair a device asks for it: the board key from its page.
export async function pairText(port) {
  // node:http, as tests/browser-link.test.mjs asks for it: fetch adds sec-fetch-mode, and the page gives no key to a fetch
  const call = (method, p, headers = {}, body = "") => new Promise((resolve, reject) => {
    const r = http.request({host: "127.0.0.1", port, method, path: p, timeout: 15000, headers: {host: "127.0.0.1:" + port, ...(body ? {"content-type": "application/json", "content-length": Buffer.byteLength(body)} : {}), ...headers}}, res => { let s = ""; res.on("data", d => { s += d; }); res.on("end", () => resolve({status: res.statusCode, text: s})); });
    r.on("timeout", () => r.destroy(new Error(method + " " + p + ": no answer"))); r.on("error", reject); r.end(body);
  });
  const key = (/name="board-key" content="([^"]*)"/.exec((await call("GET", "/board/")).text) || [])[1] || "";
  const r = await call("POST", "/v1/phone/pair", {"x-board-key": key, "sec-fetch-site": "same-origin", origin: "http://127.0.0.1:" + port}, "{}");
  let j = {}; try { j = JSON.parse(r.text); } catch {}
  if (r.status !== 200 || !/^rhpair1:/.test(j.text || "")) throw new Error("no pairing text from the bridge on " + port + ": HTTP " + r.status + " " + r.text.slice(0, 200));
  return j.text;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = +(process.argv[2] || 24581), pagePort = port + 1;
  for (const p of [port, pagePort]) if (p === 8787 || p === 8788) { console.error(`relay-dev.mjs never runs on a live bridge's port (8787 work, 8788 home; got ${p})`); process.exit(1); }
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-relay-dev-")));
  const relay = await relayServer({after: () => {}});
  const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
  const CODE_ENTRY = fileURLToPath(new URL("../../tests/helpers/fake-code-entry.mjs", import.meta.url));
  const diffRepo = seedDiffRepo(dir);
  const macJobs = path.join(dir, "mac-jobs"), pageJobs = path.join(dir, "page-jobs");
  mkdirSync(path.join(macJobs, "state"), {recursive: true});
  mkdirSync(path.join(pageJobs, "state"), {recursive: true});
  writeFileSync(path.join(macJobs, "state", "watchers.json"), JSON.stringify({worktrees: {repos: [diffRepo.repo]}}));
  // to-do #2489: a plan reading, so the top bar's usage chip and its popover (Pacing) are there to tap
  const now = Date.now();
  writeFileSync(path.join(macJobs, "state", "plan-usage.json"), JSON.stringify({windows: {five_hour: {used: 22, resetsAt: now + 2 * 3600e3, at: now, from: "statusline"}, seven_day: {used: 38, resetsAt: now + 3.5 * 86400e3, at: now, from: "statusline"}}}));
  const base = {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: ""};
  const mac = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", macJobs], {env: {...base, BRIDGE_PHONE_RELAY: "on", BRIDGE_PHONE_RELAY_BOARD: "on", BRIDGE_PHONE_RELAY_URL: relay.url, BRIDGE_BOARD: "on", BRIDGE_MAC_CONFIRM_RUNNER: CODE_ENTRY, FAKE_CODE_FILE: codeFile(port), FAKE_CONFIRM_LOG: path.join(dir, "dialogs.jsonl")}, stdio: ["ignore", "pipe", "inherit"]});
  const page = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(pagePort), "--jobs-dir", pageJobs], {env: base, stdio: ["ignore", "ignore", "inherit"]});
  let out = "";
  mac.stdout.on("data", d => {
    out += d;
    if (/jobs:/.test(out) && !out.includes("SEEDED")) {
      out += "SEEDED";
      seed(port, diffRepo.wt); seedReviews(port); seedLongTodos(port); seedLater(port); seedGroups(port);
      console.log(`\nrelay:  ${relay.url}\nmac:    http://127.0.0.1:${port}/board/  (seeded; pairing dialog reads ${codeFile(port)})\npage:   http://127.0.0.1:${pagePort}/board/  (open this one; pair it with: node board/tools/shots.mjs ${pagePort} --pair-relay ${port})\nstate:  ${dir}  (Ctrl-C stops all three and removes it)`);
    }
  });
  const stop = () => { for (const c of [mac, page]) if (c.exitCode === null && c.signalCode === null) c.kill("SIGKILL"); try { rmSync(dir, {recursive: true, force: true}); } catch {} try { rmSync(codeFile(port), {force: true}); } catch {} };
  process.on("exit", stop);
  for (const c of [mac, page]) c.on("exit", code => process.exit(code ?? 0));
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(0));
}
