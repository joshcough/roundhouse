// android/tools/dev-world.mjs: a THROWAWAY relay and bridge for trying the Android app on the emulator (docs/android.md,
// "Try it on the emulator"). Never the live bridges' ports (8787, 8788): both run on free ports, with temporary state.
//   node android/tools/dev-world.mjs [--seed]
// It starts the relay's real Worker code on 127.0.0.1 and a bridge with the relay and "the app over the relay" on, asks
// that bridge for a pairing text and prints it. adb reverse makes the relay's port the emulator's own 127.0.0.1 (a relay
// on plain http is allowed only at localhost). The Mac's code dialog is played by dev-code-entry.mjs: write the code the
// app shows into the printed file. Ctrl-C stops it all and removes the state.
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {relayServer, bridgeOn} from "../../tests/helpers/relay-world.mjs";
import {seed} from "../../board/tools/seed.mjs";

const ADB = path.join(process.env.ANDROID_HOME || path.join(process.env.HOME, "Library/Android/sdk"), "platform-tools/adb");
const cleanups = [];
const t = {after: f => cleanups.push(f)};
const stop = async () => { for (const f of cleanups.reverse()) { try { await f(); } catch { /* going anyway */ } } rmSync(dir, {recursive: true, force: true}); process.exit(0); };
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, stop);

const dir = mkdtempSync(path.join(tmpdir(), "rh-android-world-"));
const relay = await relayServer(t);
const codeFile = path.join(dir, "code.txt");
const b = bridgeOn(t, {dir, relayUrl: relay.url, env: {BRIDGE_MAC_CONFIRM_RUNNER: fileURLToPath(new URL("./dev-code-entry.mjs", import.meta.url)), DEV_CODE_FILE: codeFile, BRIDGE_PHONE_POLL_MS: "200"}});
await b.start();
if ([8787, 8788].includes(b.port)) throw new Error("dev-world.mjs never runs on a live bridge's port");
if (process.argv.includes("--seed")) seed(b.port);
const relayPort = new URL(relay.url).port;
const r = spawnSync(ADB, ["reverse", "tcp:" + relayPort, "tcp:" + relayPort], {encoding: "utf8"});
const key = (/name="board-key" content="([^"]*)"/.exec((await b.get("/board/")).text) || [])[1];
const origin = "http://127.0.0.1:" + b.port;
const pair = JSON.parse((await b.post("/v1/phone/pair", {}, {"x-board-key": key, "sec-fetch-site": "same-origin", origin})).text);
writeFileSync(path.join(dir, "pairing.txt"), pair.text + "\n");
console.log(JSON.stringify({bridge: origin, board: origin + "/board/", relay: relay.url, adbReverse: r.status === 0 ? "ok" : (r.stderr || "failed").trim(),
  pairing: pair.text, pairingFile: path.join(dir, "pairing.txt"), codeFile, state: dir, say: `node tests/helpers/run-bridge.mjs --port ${b.port} --say "<text>" --app chat`}, null, 1));
setInterval(() => {}, 1 << 30);
