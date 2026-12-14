// A stand-in for the Mac's pairing-code dialog (BRIDGE_MAC_CONFIRM_RUNNER, tests only; bridge/macconfirm.mjs
// runCodeEntry): never a real dialog. Logs its arguments (text, title) to FAKE_CONFIRM_LOG, then waits (up to 10 s)
// for FAKE_CODE_FILE to hold the code the device shows, and types it, as he would. No file: Cancel.
import fs from "node:fs";
const [text, title] = process.argv.slice(2);
if (process.env.FAKE_CONFIRM_LOG) fs.appendFileSync(process.env.FAKE_CONFIRM_LOG, JSON.stringify({text, title}) + "\n");
const end = Date.now() + 10000;
const tick = () => {
  let code = ""; try { code = fs.readFileSync(process.env.FAKE_CODE_FILE || "", "utf8").trim(); } catch { /* not yet */ }
  if (code) { process.stdout.write(`button returned:Pair, text returned:${code}, gave up:false\n`); process.exit(0); }
  if (Date.now() > end) process.exit(1);
  setTimeout(tick, 50);
};
tick();
