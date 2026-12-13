#!/usr/bin/env node
// tools/watch-usage.mjs: how to run the watcher, in ONE place (to-do #277). The session-start hook, the Stop hook and the
// hand-over note (tools/bridge-hook.mjs) print watchStart(); every doc that tells people how to run the watcher holds the
// same words between <!-- watch --> and <!-- /watch --> markers, with that doc's own command, and
// tests/watch-usage.test.mjs fails when one drifts. The hook also swaps the marked block in a brief for watchStart() with
// the real command when it injects it, so the session never reads a stale copy.
//   node tools/watch-usage.mjs            print the instruction for `zsh ~/roundhouse/tools/term-watch.sh`
//   node tools/watch-usage.mjs --write    rewrite the marked block in every doc in DOCS (each keeps its own command)
//
// The stream (term-watch.sh --stream) never exits on a message: under the Monitor tool each line it prints wakes the
// session, so a forgotten relaunch cannot leave messages waiting. The classic form (exit per message, relaunch each time)
// is only the fallback for a client without the Monitor tool.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

export const MONITOR_TIMEOUT_MS = 3600000; // Monitor's most; it may cap lower, and its expiry is itself a notification
export const MONITOR_DESC = "bridge watcher (term-watch.sh --stream)"; // names the script, so the Stop hook and the Agents panel know the task
export const monitorCall = cmd => `Monitor({command: "${cmd} --stream", description: "${MONITOR_DESC}", timeout_ms: ${MONITOR_TIMEOUT_MS}})`;
export const watchStart = cmd =>
  `Start the watcher ONCE with the Monitor tool: \`${monitorCall(cmd)}\`. ` +
  "Each line it prints wakes you; it never exits on a message, so start it again only when the Monitor ends. " +
  `No Monitor tool: run \`${cmd}\` in the background, alone in its own response, and start it again each time it exits.`;

export const OPEN = "<!-- watch -->", CLOSE = "<!-- /watch -->";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DOCS = ["README.md", "docs/install.md", "docs/setup.md", "docs/one-ai-brief.md", "docs/ai-brief-generic.md"];
const BLOCK = /<!-- watch -->([\s\S]*?)<!-- \/watch -->/g;
const cmdIn = block => { const m = /command: "(.+?) --stream"/.exec(block); return m ? m[1] : null; };
// every marked block in a text: [{text, cmd, ok}]
export const blocksOf = text => [...String(text).matchAll(BLOCK)].map(m => ({text: m[1], cmd: cmdIn(m[1]), ok: !!cmdIn(m[1]) && m[1] === watchStart(cmdIn(m[1]))}));
// a brief as the hook injects it: each marked block becomes watchStart(cmd), markers gone
export const withWatchStart = (text, cmd) => String(text).replace(BLOCK, () => watchStart(cmd));

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--write")) {
    for (const f of DOCS) {
      const p = path.join(ROOT, f), text = fs.readFileSync(p, "utf8");
      const next = text.replace(BLOCK, (all, inner) => OPEN + watchStart(cmdIn(inner) || "zsh ~/roundhouse/tools/term-watch.sh") + CLOSE);
      if (next !== text) { fs.writeFileSync(p, next); console.log("rewrote " + f); }
    }
  } else console.log(watchStart("zsh ~/roundhouse/tools/term-watch.sh"));
}
