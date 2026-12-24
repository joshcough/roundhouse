// To-do #2463: the Work panel's top bar is ONE line at every width: Now | Finished as one segmented control, then one
// Filter button whose menu holds Agents / Jobs / Services / Watchers. Read from board/static/board.css (a branch never
// carries the built bridge/board/). The real-pixel check at a 450 px and a 760 px lane and at 320 and 390 touch, with
// the menu's kinds filtering and kept after a reload: node board/tools/shots.mjs <port> --workbar <out dir>.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = fs.readFileSync(path.join(ROOT, "board/static/board.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const panel = fs.readFileSync(path.join(ROOT, "board/src/Component/AgentsPanel.purs"), "utf8");

// the declarations of every top-level rule whose selector list holds exactly `sel`
const body = sel => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(m => m[1].split(",").map(x => x.trim()).includes(sel)).map(m => m[2]).join(";");

test("#2463: the bar never wraps; the Now half gives way (an ellipsis) before the Filter button does", () => {
  assert.match(body(".work-bar"), /display:\s*flex/);
  assert.match(body(".work-bar"), /flex-wrap:\s*nowrap/);
  assert.match(body(".work-seg"), /min-width:\s*0/);
  const now = body(".work-seg .now-tab");
  for (const d of [/min-width:\s*0/, /overflow:\s*hidden/, /text-overflow:\s*ellipsis/]) assert.match(now, d);
  assert.match(body(".work-seg .subtab"), /white-space:\s*nowrap/);
  assert.match(body(".chip.work-filter"), /flex:\s*none/);
  assert.match(body(".chip.work-filter"), /margin-left:\s*auto/);
  assert.match(body(".work-seg .seg-finished"), /flex:\s*none/);
});

test("#2463: the old two-row pieces are gone: no Show: pills, no phone-only Filters fold", () => {
  for (const old of [/\.chip\.kind\b/, /\.filters-toggle\b/, /\.kinds-label\b/, /\.work-bar \.kinds\b/]) assert.doesNotMatch(css, old);
  assert.doesNotMatch(panel, /"Show:"/);
  assert.doesNotMatch(panel, /filtersToggle/);
});

test("#2463: the menu floats (a press outside closes it) and every control is 44 px under a finger", () => {
  assert.match(body(".work-filter-menu"), /position:\s*absolute/);
  assert.match(body(".work-filter-backdrop"), /position:\s*fixed/);
  const z = s => +(body(s).match(/z-index:\s*(\d+)/) || [])[1];
  assert.ok(z(".work-filter-menu") > z(".work-filter-backdrop"), "the menu sits over its backdrop");
  const coarse = [...css.matchAll(/@media \(pointer: coarse\) \{([^@]*?)\}\s*\}/g)].map(m => m[1]).join("\n");
  for (const sel of [".work-seg .subtab", ".chip.work-filter", ".kind-row"]) assert.ok(coarse.includes(sel), `${sel} 44 px under a finger`);
});

test("#2463 UI review: the chosen half has the gold underline of a chosen tab; a phone's Filter is the funnel alone", () => {
  assert.match(body(".work-seg .subtab.on"), /box-shadow:\s*inset 0 -2px 0 var\(--gold\)/);
  assert.match(css, /@media \(max-width: 600px\) \{[^@]*?\.chip\.work-filter \.filters-name \{[^}]*clip-path/);
  assert.match(body(".work-seg .subtab"), /min-height:\s*36px/);
  assert.match(body(".chip.work-filter"), /min-height:\s*36px/);
});

test("#2463: a kind in the menu is a checkbox (role and aria-checked) and the button says it opens a popup", () => {
  assert.match(panel, /"role"\) "checkbox"/);
  assert.match(panel, /"aria-checked"/);
  assert.match(panel, /"aria-haspopup"\) "true"/);
  assert.match(panel, /WorkKind k/); // the same action as before: toggleKind, saved as board.workKindsOff
});
