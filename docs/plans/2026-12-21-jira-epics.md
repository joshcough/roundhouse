# Jira graph: stories in a frame per epic (story #428)

Why: the owner (#1963) cannot tell on the Jira graph which epic a story is in; he wants to open the Person epic and see
at once what is ready to start. Design by a Fable designer from screenshots of the graph on a 5-epic, 33-story fixture
(`board/test/fixtures/jira-graph-epics.json`).

## Data

No bridge change: every row's `links` already carry its `parent` (the poll asks Jira for `parent`; on Cloud that is
the epic) with the epic's key and summary. The epic's title is its own row's summary when a list holds it, else the
link's. A sub-task goes with its parent story's epic. All grouping is in the board (thin bridge, #1830).

## Design (Fable, 2026-12-21; what was taken)

- **Frames side by side** when wide, and one column on a phone or in a lane (#2053; first built as one column,
  then as rows of frames, which on real data still left one narrow column and Fit at 18%). The frames go in columns
  (tallest first into the shortest column, each column listing its frames in order) or in rows, whichever lets the
  whole drawing show biggest in a panel half as tall as it is wide: each epic a frame (1px grid border, radius 12, faint panel2 fill) with a
  header above it: the epic key (mono, dim, a link to the epic in Jira), its title, and "2 ready · 9 open" (ready in
  `ok`). Order: as the epics are first met in the lists; then **No epic**; then **Linked, not in these lists** (dashed
  frame) for tickets only a link names.
- **Inside a frame**: `Graph.Layered` on that epic's stories and the arrows between them, the graph's rows kept (empty
  rows closed up), boxes with no arrow in the frame in a grid under them, ready ones first; the grid's columns fit the
  room (one column on a phone). The rows inside a frame come from its own arrows only, so a chain through another
  epic leaves no empty gap. A frame with no arrow (often Linked) uses 2 to 4 grid columns, whichever is nearest square.
- **No arrow leaves its frame** (#2046). The first build drew arrows across frames in a blue gutter; on real data
  that was "a million arrows". Now a link to an open story in another frame is a line on the waiting box: "Waits on
  Organizations", "Also waits on Cases" (when it also waits inside its own frame), "Waits on KEY-1 (no epic)" or
  "(not listed)"; a second frame adds "+N" and all of them are in the box's tooltip.
- **Ready stands out**: the green outline and "Ready" stay; a faint green fill is added.
- **Epic chips** over the graph: All, then each epic's short name (its title up to " — ") with its ready count in
  green, then No epic. A chip shows that epic's frame first and alone, plus the stories in other frames its stories
  are linked to (in their own frames, so the arrows still say what waits on what). Remembered per browser.
- **Lead line**: with an epic picked, "Free to start in Person: …"; with All, none (the chips and the headers carry it).
- **Noise cut**: the "N epics not drawn" note; "Stories only" in the key; the key folds behind "Key".

## Not taken

Arrows across frames in any form (gutter, on hover): the "Waits on" line carries them.

## Tests

Board `JiraGraphSpec.purs` on the new fixture: each story's group is its epic, sub-task follows its story, no epic
group, outside tickets in the Linked group; every box inside its frame's rect and frames never overlap; every arrow
drawn only inside a frame (no edge leaves its frame), and every open blocker in another frame named on the box in
words that fit; the chips' and headers' ready counts match the green boxes; a picked
epic draws its stories first plus the linked ones and the lead names only its keys.
