// To-do #989 (the reviewer's small points on story #178): the Review tag and the comments chip follow the style guide's
// colours (no orange), the toast sits above the Notifications pill, and no word "forge" reaches a user. The change
// filter, the extra amber chip and the empty caption are specs in board/test/Test/ReviewTodosSpec.purs.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = p => fs.readFileSync(path.join(ROOT, p), "utf8");
const css = read("board/static/board.css").replace(/\/\*[\s\S]*?\*\//g, "");
const rule = sel => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(r => r[1].split(",").map(x => x.trim()).includes(sel)).map(r => r[2]).join(";");

test("#989: the Review tag and the comments-to-answer chip use the guide's text and grid colours, not warn", () => {
  for (const sel of [".src-tag.src-review .src-kind", ".chip.reviews-chip"]) {
    const body = rule(sel);
    assert.ok(body, sel + " has a rule");
    assert.ok(!/warn|#e89a4b/i.test(body), sel + " is not orange: " + body);
  }
  assert.match(rule(".chip.reviews-chip"), /border-color:\s*var\(--grid\)/);
});

test("#989: the toast is lifted above the Notifications pill, at 44 px touch size too", () => {
  assert.match(rule(".toast"), /bottom:\s*calc\(52px/);
  assert.match(css, /@media \(pointer: coarse\)\s*\{\s*\.toast\s*\{\s*bottom:\s*calc\(72px/);
});

test("#989: the user-facing words say GitHub or GitLab, never forge", () => {
  const text = [...read("board/src/Component/TodosPanel.purs").matchAll(/HP\.title \(?"([^"]*)"/g)].map(m => m[1]).join("\n") + read("board/src/Component/TodosPanel.purs").match(/"Open " <> [^\n]*/)[0];
  assert.ok(!/forge/i.test(text), "titles on the To do lane: " + text);
  assert.ok(!/forge/i.test(read("bridge/todos.mjs").match(/source === "review" \? "[^"]*"/)[0]), "the done note of a review row");
});

test("#1037: while the toast shows, the lanes scroll past their last row by its height (it hid rows at Huge)", () => {
  assert.match(rule("body:has(.toast) .pane:not(.p-chat)"), /padding-bottom:\s*calc\(4em/);
});

test("#1037: the Notifications pill uses the guide's tokens, no off-palette hex greys", () => {
  for (const sel of [".nr-notify", ".nr-notify:hover", ".nr-notify.on", ".nr-notify.blocked"]) {
    const body = rule(sel);
    assert.ok(body, sel + " has a rule");
    assert.ok(!/#[0-9a-f]{3,6}\b/i.test(body), sel + " has no hex colour: " + body);
  }
});

test("#1037: Fix it on a change card is the guide's secondary text colour, not the open row's green; Reply clears the change number on a phone", () => {
  assert.match(rule(".row.change .fix .chip"), /color:\s*var\(--text\)/);
  // to-do #2139: Reply no longer floats over the card's edge; the head keeps room for it at its right, past the number
  assert.match(css, /@media \(pointer: coarse\)\s*\{[^@]*\.row\.change > \.row-head\s*\{[^}]*padding-right:\s*calc\(72px/);
});

test("#1037: failed checks use the guide's bad colour", () => {
  assert.match(rule(".fact-pipeline-failed"), /color:\s*var\(--bad\)/);
});
