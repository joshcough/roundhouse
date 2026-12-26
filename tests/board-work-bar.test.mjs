// To-do #2463, #3324: Work's controls are in the lane's own title row, as Chat's All | Starred: "Now 5" | "Done" as one
// segmented control, then the signs for expand and filter (its menu holds Agents / Jobs / Services / Watchers), ⋯ and ×. Read from board/static/board.css (a branch never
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

test("#3324: one row that never wraps; the word WORK gives way first, no control and neither half's word ever does", () => {
  const H = ".p-agents > .lane-head";
  assert.match(body(`${H} > .lane-line`), /flex-wrap:\s*nowrap/);
  assert.match(body(`${H} .pane-title`), /min-width:\s*0/);
  assert.match(css, /@container work-head \(max-width: 400px\) \{[^@]*?\.pane-title \{ display: none/);
  assert.match(body(".work-seg .subtab"), /white-space:\s*nowrap/);
  for (const sel of [".work-seg .seg-finished", ".chip.work-filter", ".chip.work-expand"]) assert.match(body(sel), /flex:\s*none/);
  assert.doesNotMatch(css, /\.work-bar\b/, "the row of its own is gone");
});

test("#3324: the filter's menu is over the list and under its own button, which closes it again", () => {
  const H = ".p-agents > .lane-head", z = s => +(body(s).match(/z-index:\s*(\d+)/g) || [""]).at(-1).replace(/\D/g, "");
  assert.ok(z(`${H}:has(.work-filter-menu) .chip.work-filter`) > z(`${H} .work-filter-backdrop`));
  assert.ok(z(`${H} .work-filter-menu`) > z(`${H} .work-filter-backdrop`));
});

test("#2463: the old two-row pieces are gone: no Show: pills, no phone-only Filters fold", () => {
  for (const old of [/\.chip\.kind\b/, /\.filters-toggle\b/, /\.kinds-label\b/, /\.filters-name\b/, /\.expand-name\b/]) assert.doesNotMatch(css, old);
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

test("#2463 UI review: the chosen half looks as the other lanes' switches do (#3324)", () => {
  assert.match(body(".work-seg .subtab.on"), /background:\s*var\(--panel2\)/);
  assert.match(body(".work-seg .subtab"), /min-height:\s*30px/);
  assert.match(body(".chip.work-filter"), /min-height:\s*36px/);
});

test("#2463: a kind in the menu is a checkbox (role and aria-checked) and the button says it opens a popup", () => {
  assert.match(panel, /"role"\) "checkbox"/);
  assert.match(panel, /"aria-checked"/);
  assert.match(panel, /"aria-haspopup"\) "true"/);
  assert.match(panel, /WorkKind k/); // the same action as before: toggleKind, saved as board.workKindsOff
});
