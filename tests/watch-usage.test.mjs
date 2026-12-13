// tests/watch-usage.test.mjs — how to run the watcher has ONE source (tools/watch-usage.mjs, to-do #277): every doc that
// tells people how to run it carries watchStart(<its command>) between <!-- watch --> markers, word for word, and the
// session-start hook swaps a brief's block for the same words with the real command. Fix a drift with
// `node tools/watch-usage.mjs --write`.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {DOCS, blocksOf, watchStart, withWatchStart, monitorCall, MONITOR_DESC} from "../tools/watch-usage.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("watch usage: every doc in DOCS holds the one instruction (stream under Monitor, classic only without it), unchanged", () => {
  for (const f of DOCS) {
    const blocks = blocksOf(readFileSync(path.join(ROOT, f), "utf8"));
    assert.ok(blocks.length >= 1, f + " has a <!-- watch --> block");
    for (const b of blocks) assert.ok(b.ok, `${f}: the block drifted from tools/watch-usage.mjs (run node tools/watch-usage.mjs --write):\n${b.text}`);
  }
});

test("watch usage: no doc tells anyone to run the classic watcher outside the marked block (no stray 'run term-watch.sh in the background')", () => {
  for (const f of DOCS) {
    const outside = readFileSync(path.join(ROOT, f), "utf8").replace(/<!-- watch -->[\s\S]*?<!-- \/watch -->/g, "");
    assert.doesNotMatch(outside, /term-watch\.sh`?\s+(in|as) (the )?background|Start the watcher as a background command/i, f);
  }
});

test("watch usage: the words name the stream, Monitor, the script (so the Stop hook knows the task) and the fallback", () => {
  const w = watchStart("zsh ~/x/tools/term-watch.sh");
  assert.ok(w.includes(monitorCall("zsh ~/x/tools/term-watch.sh")));
  assert.match(w, /Monitor\(\{command: "zsh ~\/x\/tools\/term-watch\.sh --stream", description: "[^"]*term-watch\.sh[^"]*", timeout_ms: \d+\}\)/);
  assert.match(MONITOR_DESC, /term-watch\.sh/);
  assert.match(w, /No Monitor tool: run `zsh ~\/x\/tools\/term-watch\.sh` in the background/);
  assert.equal(withWatchStart("a <!-- watch -->old words<!-- /watch --> b", "zsh /w/term-watch.sh"), "a " + watchStart("zsh /w/term-watch.sh") + " b", "the hook's swap: markers gone, the real command in");
});
