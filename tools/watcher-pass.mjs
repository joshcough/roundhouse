// tools/watcher-pass.mjs: the shared start and end of a row watcher's pass (bridge/watchers.mjs WATCHER_TABLE `rows`:
// tools/watch-minutes.mjs, tools/watch-relay.mjs, tools/watch-disk.mjs). Each is plain Node, no AI, and makes ONE pass:
// it reads its settings, looks, and prints one WATCHER-RESULT line naming the rows that should be open now. The bridge
// files, updates and ticks those rows (it is the only writer); a pass never talks to the bridge itself.
//   - settings: WATCHER_CONFIG (JSON, the bridge sets it), else that watcher's part of <state>/watchers.json (a run by hand)
//   - the state folder: NR_HOOK_STATE (the bridge sets it), else this profile's (tools/bridge-target.mjs)
//   - exit 0 with the result line; exit 1 with the reason as the last stderr line (the Watchers line's error)
import fs from "node:fs";
import {fileURLToPath} from "node:url";
import {resolveBridge} from "./bridge-target.mjs";
import {watcherResultLine, watcherSummaryLine, watchersConfigLoad} from "../bridge/watchers.mjs";
import {blockingStdio} from "../bridge/stdio.mjs";

export function watcherStateDir(env = process.env) {
  if (env.NR_HOOK_STATE) return env.NR_HOOK_STATE;
  const t = resolveBridge({env, need: ["state"]});
  if (!t.stateDir) throw new Error("this profile names no bridge state folder");
  return t.stateDir;
}

export function watcherConfig(id, env = process.env, dir = null) {
  if (env.WATCHER_CONFIG) { const j = JSON.parse(env.WATCHER_CONFIG); if (j && typeof j === "object" && !Array.isArray(j)) return j; throw new Error("WATCHER_CONFIG is not an object"); }
  return watchersConfigLoad(dir || watcherStateDir(env))[id];
}

// A small JSON state file of a watcher's own (mode 600); none or unreadable → {}.
export function readJson(file) { try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return j && typeof j === "object" && !Array.isArray(j) ? j : {}; } catch { return {}; } }
export function writeJson(file, j) { fs.writeFileSync(file + ".tmp", JSON.stringify(j, null, 1) + "\n", {mode: 0o600}); fs.renameSync(file + ".tmp", file); }

// Run `pass({cfg, dir, env})` → {rows, note?, summary?} when this file is the script being run; print the result line
// (and before it the summary line, when the pass gives one).
export function watcherMain(meta, id, pass) {
  if (!process.argv[1] || fs.realpathSync(process.argv[1]) !== fileURLToPath(meta.url)) return;
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    const lines = fs.readFileSync(fileURLToPath(meta.url), "utf8").split("\n").slice(1);
    console.log(lines.slice(0, Math.max(0, lines.findIndex(l => !l.startsWith("//")))).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(0);
  }
  blockingStdio(); // to-do #671: the result line is written whole before the exit (bridge/stdio.mjs)
  (async () => {
    const env = process.env, dir = watcherStateDir(env);
    const {summary, ...r} = await pass({cfg: watcherConfig(id, env, dir), dir, env});
    if (summary) console.log(watcherSummaryLine(summary)); // {checked?, found?, actions?}: the watcher's card (to-do #710)
    console.log(watcherResultLine(r));
    return 0;
  })().then(c => process.exit(c), e => { console.error(id + ": " + String(e && e.message || e).split("\n")[0]); process.exit(1); });
}
