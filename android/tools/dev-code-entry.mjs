// The Mac's pairing-code dialog, played for android/tools/dev-world.mjs (BRIDGE_MAC_CONFIRM_RUNNER): never a real
// dialog. Waits up to 3 minutes for DEV_CODE_FILE to hold the code the app shows, then "types" it. No file: Cancel.
import fs from "node:fs";
const end = Date.now() + 180000;
const tick = () => {
  let code = ""; try { code = fs.readFileSync(process.env.DEV_CODE_FILE || "", "utf8").trim(); } catch { /* not yet */ }
  if (code) { process.stdout.write(`button returned:Pair, text returned:${code}, gave up:false\n`); process.exit(0); }
  if (Date.now() > end) process.exit(1);
  setTimeout(tick, 200);
};
tick();
