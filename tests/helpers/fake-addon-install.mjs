// tests/helpers/fake-addon-install.mjs: the installer of the tests' add-on (tests/fixtures/addons/echo/install.mjs runs
// it; tests/addons-install.test.mjs). What it does is the one word in <data folder>/test-mode (default "ok"):
//   ok      two steps with progress, writes model.bin, ADDON {"done": true}
//   held    as ok, but stays at its first step until <data folder>/go exists (a test that reads that step, on a slow runner)
//   hang    one step, then waits for ever (its pid in <data folder>/pid, a child's in child-pid): cancel, restart
//   silent  prints nothing and waits for ever: the "no output" limit
//   fail    a line on stderr and exit 3 (no ADDON line: the exit code decides)
//   error   ADDON {"error": "no network"} and exit 1
// --remove deletes model.bin (and data.txt only with --data); --check exits 0 when model.bin is there.
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";

const dir = process.env.ADDON_DATA_DIR, args = process.argv.slice(2);
const say = o => console.log("ADDON " + JSON.stringify(o));
const sleep = ms => new Promise(r => setTimeout(r, ms));
fs.mkdirSync(dir, {recursive: true});
fs.writeFileSync(path.join(dir, "last-run.json"), JSON.stringify({args, env: Object.keys(process.env).sort(), state: process.env.BRIDGE_STATE_DIR, id: process.env.ADDON_ID, cwd: process.cwd()}));
let mode = "ok"; try { mode = fs.readFileSync(path.join(dir, "test-mode"), "utf8").trim() || "ok"; } catch { /* default */ }
const model = path.join(dir, "model.bin");

if (args.includes("--check")) { if (fs.existsSync(model)) { console.log("echo: OK"); process.exit(0); } console.log("echo: no model"); process.exit(1); }
if (args.includes("--remove")) {
  say({step: "Removing the model"});
  fs.rmSync(model, {force: true});
  if (args.includes("--data")) fs.rmSync(path.join(dir, "data.txt"), {force: true});
  say({done: true}); process.exit(0);
}
if (mode === "silent") { fs.writeFileSync(path.join(dir, "pid"), String(process.pid)); await sleep(3600e3); }
if (mode === "fail") { console.log("starting"); console.error("boom: the download broke"); process.exit(3); }
if (mode === "error") { say({step: "Downloading the model", pct: 0.1}); say({error: "no network"}); process.exit(1); }
say({step: "Downloading the model", pct: 0.25});
if (mode === "hang") {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 3600e3)"], {stdio: "ignore"}); // in this script's process group
  fs.writeFileSync(path.join(dir, "child-pid"), String(child.pid));
  fs.writeFileSync(path.join(dir, "pid"), String(process.pid));
  await sleep(3600e3);
}
console.log("a plain line of output");
await sleep(150);
if (mode === "held") while (!fs.existsSync(path.join(dir, "go"))) await sleep(20);
say({step: "Downloading the model", pct: 0.75});
fs.writeFileSync(model, "x".repeat(2048));
say({step: "Trying it once"});
await sleep(50);
say({done: true});
