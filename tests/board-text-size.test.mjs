// to-do #760 (msg #899: "didn't we have a font size setting? The text is too small for me"): Settings' Text size sets
// --ts on <html>; the build passes board.css through board/tools/text-scale.mjs, which multiplies every px text size by
// it. These pin the transform, that nothing in board.css escapes it, and that the build writes the scaled copy.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {scaleText, scaleDeclarations, unscaled, fixedSelector} from "../board/tools/text-scale.mjs";
import {sourceFiles} from "../board/tools/stamp.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = f => fs.readFileSync(path.join(ROOT, f), "utf8");
const TS = "var(--ts, 1)";

test("text size: a px font-size, line-height and font shorthand are multiplied by --ts", () => {
  assert.equal(scaleDeclarations(" font-size: 12px; color: red; "), ` font-size: calc(12px * ${TS}); color: red; `);
  assert.equal(scaleDeclarations("line-height: 18px"), `line-height: calc(18px * ${TS})`);
  assert.equal(scaleDeclarations("font: 14px/1.4 var(--sans);"), `font: calc(14px * ${TS})/1.4 var(--sans);`);
  assert.equal(scaleDeclarations("font: 600 10px var(--sans);"), `font: 600 calc(10px * ${TS}) var(--sans);`);
  assert.equal(scaleDeclarations("font: 12px/16px var(--mono);"), `font: calc(12px * ${TS})/calc(16px * ${TS}) var(--mono);`);
  assert.equal(scaleDeclarations("font-size: 12.5px !important;"), `font-size: calc(12.5px * ${TS}) !important;`);
});

test("text size: what is not a plain px text size is left alone", () => {
  for (const d of ["font: inherit;", "font-size: max(16px, 1em) !important;", "line-height: 1.4;", "font-size: 1.2em;", "min-height: 44px; height: 26px; width: 72px;", "max-height: 7.5em;"]) {
    assert.equal(scaleDeclarations(d), d);
  }
});

test("text size: rules inside @media are scaled; the graph's SVG text is not (its drawing is zoomed whole)", () => {
  const css = "@media (hover: none) {\n  .react-btn { opacity: .8; font-size: 16px; }\n}\n.graph text.s { font: 11px var(--mono); }\n.graph-legend { font: 12px var(--sans); }\n";
  const out = scaleText(css);
  assert.match(out, /\.react-btn \{ opacity: \.8; font-size: calc\(16px \* var\(--ts, 1\)\); \}/);
  assert.match(out, /\.graph text\.s \{ font: 11px var\(--mono\); \}/);
  assert.match(out, /\.graph-legend \{ font: calc\(12px \* var\(--ts, 1\)\) var\(--sans\); \}/);
  assert.equal(fixedSelector(".graph .gact .gr text.gl "), true);
  assert.equal(fixedSelector(".graph-sheet h2 "), false);
});

test("text size: every px text size in board.css is scaled in the served copy, and the body's own first", () => {
  const css = read("board/static/board.css");
  assert.ok(unscaled(css).length > 100, "board.css is written in px");
  const out = scaleText(css);
  assert.deepEqual(unscaled(out), [], "nothing is left at a fixed px size");
  assert.match(out, /html, body \{[^}]*font: calc\(14px \* var\(--ts, 1\)\)\/1\.4 var\(--sans\)/);
  assert.match(out, /font-size:\s*max\(16px,\s*1em\)\s*!important/, "#410's floor for text fields stays");
  assert.match(css, /svg\.graph \{ zoom: var\(--ts, 1\); \}/, "the graph's drawing grows as a whole");
  assert.equal(scaleText(out), out, "scaling twice changes nothing");
});

test("text size: the build writes the scaled board.css, and a changed transform makes the build stale", () => {
  const stamp = read("board/tools/stamp.mjs");
  assert.match(stamp, /writeFileSync\(path\.join\(OUT, "board\.css"\), scaleText\(/);
  assert.ok(sourceFiles().some(f => f.endsWith(path.join("tools", "text-scale.mjs"))));
});
