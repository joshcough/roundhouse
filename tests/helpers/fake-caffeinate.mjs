#!/usr/bin/env node
// tests/helpers/fake-caffeinate.mjs — stands in for /usr/bin/caffeinate in tests/awake.test.mjs (BRIDGE_AWAKE_BIN): logs
// its pid and argv to FAKE_CAFFEINATE_LOG, then lives until killed or until the -w pid is gone (as caffeinate -w does).
import fs from "node:fs";
const args = process.argv.slice(2), w = args.indexOf("-w"), watch = w >= 0 ? +args[w + 1] : 0;
fs.appendFileSync(process.env.FAKE_CAFFEINATE_LOG, JSON.stringify({pid: process.pid, args}) + "\n");
setInterval(() => { if (watch) { try { process.kill(watch, 0); } catch { process.exit(0); } } }, 100);
