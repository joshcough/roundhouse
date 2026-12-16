// tests/watch-usage.test.mjs — how to run the watcher has ONE source (tools/watch-usage.mjs, to-do #277): every doc that
// tells people how to run it carries watchStart(<its command>) between <!-- watch --> markers, word for word, and the
// session-start hook swaps a brief's block for the same words with the real command. Fix a drift with
// `node tools/watch-usage.mjs --write`.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {DOCS, blocksOf, watchStart, withWatchStart, bashStart, MONITOR_DESC} from "../tools/watch-usage.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("watch usage: every doc in DOCS holds the one instruction (a background Bash, no Monitor), unchanged", () => {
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

// to-do #1038: a Monitor expires every 30 min and each expiry was a paid wake; the background Bash exits only on a row
// that needs the session, so an idle hour costs none. The words must say so, and never start a Monitor or --stream.
test("watch usage: the words start the classic watcher as a background Bash (no Monitor, no --stream) and restart it first thing in the turn it ends", () => {
  const w = watchStart("zsh ~/x/tools/term-watch.sh");
  assert.ok(w.includes(bashStart("zsh ~/x/tools/term-watch.sh")));
  assert.match(w, /run_in_background: true, alone in its own response: `zsh ~\/x\/tools\/term-watch\.sh`/);
  assert.doesNotMatch(w, /Monitor\(|term-watch\.sh --stream/, "no Monitor call and no --stream to copy");
  assert.match(w, /never the Monitor tool/);
  assert.match(w, /FIRST tool call of the turn that handles what it printed/);
  assert.match(MONITOR_DESC, /term-watch\.sh/);
  assert.equal(withWatchStart("a <!-- watch -->old words<!-- /watch --> b", "zsh /w/term-watch.sh"), "a " + watchStart("zsh /w/term-watch.sh") + " b", "the hook's swap: markers gone, the real command in");
});
