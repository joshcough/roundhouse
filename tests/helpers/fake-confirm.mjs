// A stand-in for the Mac confirmation dialog (BRIDGE_MAC_CONFIRM_RUNNER, tests only): never pops a real dialog. Logs its
// two arguments (text, title) as a JSON line to FAKE_CONFIRM_LOG, waits FAKE_CONFIRM_DELAY ms, prints FAKE_CONFIRM_OUT
// (osascript's shape; default his Allow) and exits FAKE_CONFIRM_CODE (default 0).
import fs from "node:fs";
const [text, title] = process.argv.slice(2);
if (process.env.FAKE_CONFIRM_LOG) fs.appendFileSync(process.env.FAKE_CONFIRM_LOG, JSON.stringify({text, title}) + "\n");
setTimeout(() => {
  process.stdout.write((process.env.FAKE_CONFIRM_OUT ?? "button returned:Allow, gave up:false") + "\n");
  process.exit(+(process.env.FAKE_CONFIRM_CODE || 0));
}, +(process.env.FAKE_CONFIRM_DELAY || 0));
