#!/usr/bin/env node
// tools/watch-usage.mjs: how to run the watcher, in ONE place (to-do #277). The session-start hook, the Stop hook and the
// hand-over note (tools/bridge-hook.mjs) print watchStart(); every doc that tells people how to run the watcher holds the
// same words between <!-- watch --> and <!-- /watch --> markers, with that doc's own command, and
// tests/watch-usage.test.mjs fails when one drifts. The hook also swaps the marked block in a brief for watchStart() with
// the real command when it injects it, so the session never reads a stale copy.
//   node tools/watch-usage.mjs            print the instruction for `zsh ~/roundhouse/tools/term-watch.sh`
//   node tools/watch-usage.mjs --write    rewrite the marked block in every doc in DOCS (each keeps its own command)
//
// The classic form (to-do #1038): run under the Bash tool with run_in_background, it exits only when something needs the
// session (a message, a GRANT, a question answer, an agent action) or after ~105 min with WATCH RENEW, so an idle hour
// costs no wake. The session restarts it as the first tool call of the turn that handles what it printed. The stream
// (term-watch.sh --stream) under the Monitor tool is retired for the main session: Claude Code caps every Monitor at
// 30 minutes, and each expiry was a paid wake that re-read the whole context (577 a week, about $9 a day).
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

export const MONITOR_DESC = "bridge watcher (term-watch.sh --stream)"; // an older session's Monitor: names the script, so the Stop hook and the Agents panel know the task
// The restart, said the same way everywhere: the Bash tool, in the background, no --stream, no Monitor.
export const bashStart = cmd => `the Bash tool, run_in_background: true, alone in its own response: \`${cmd}\``;
export const watchStart = cmd =>
  `Start the watcher with ${bashStart(cmd)} (no --stream, never the Monitor tool: each 30-min Monitor expiry is a paid wake). ` +
  "Idle it costs nothing: it exits only when something needs you, or with WATCH RENEW. " +
  "Each time it exits, start it again as the FIRST tool call of the turn that handles what it printed.";

export const OPEN = "<!-- watch -->", CLOSE = "<!-- /watch -->";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const DOCS = ["README.md", "docs/install.md", "docs/setup.md", "docs/one-ai-brief.md", "docs/ai-brief-generic.md"];
const BLOCK = /<!-- watch -->([\s\S]*?)<!-- \/watch -->/g;
// the command in a block: the Bash form (watchStart), else an older block's Monitor form (so --write moves it over)
const cmdIn = block => { const m = /run_in_background: true, alone in its own response: `([^`]+)`/.exec(block) || /command: "(.+?) --stream"/.exec(block); return m ? m[1] : null; };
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
