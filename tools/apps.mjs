// tools/apps.mjs: the ONE default app set. Every place that needs "which apps does the AI listen to when nothing says" asks
// here: tools/ear-core.mjs (the hook's set), bridge/server.mjs (which rows the ear owes) and tools/term-watch.sh (the
// watcher's set: `node tools/apps.mjs` prints it). The default app is where a note, message or status line with no app goes.
// RETIRED_APPS: an old app id still found in state files or sent by an old client; it reads as the app named here.
export const DEFAULT_APP = "chat";
export const DEFAULT_APPS = DEFAULT_APP; // comma list, as the bridge's ?app= takes it
export const RETIRED_APPS = {"night-roll": "chat"};
export const currentApp = id => Object.prototype.hasOwnProperty.call(RETIRED_APPS, id) ? RETIRED_APPS[id] : id;

import fs from "node:fs";
import { fileURLToPath } from "node:url";
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) console.log(process.argv[2] === "--app" ? DEFAULT_APP : DEFAULT_APPS);
