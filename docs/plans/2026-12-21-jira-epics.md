# Jira graph: stories in a frame per epic (story #428)

Why: the owner (#1963) cannot tell on the Jira graph which epic a story is in; he wants to open the Person epic and see
at once what is ready to start. Design by a Fable designer from screenshots of the graph on a 5-epic, 33-story fixture
(`board/test/fixtures/jira-graph-epics.json`).

## Data

No bridge change: every row's `links` already carry its `parent` (the poll asks Jira for `parent`; on Cloud that is
the epic) with the epic's key and summary. The epic's title is its own row's summary when a list holds it, else the
link's. A sub-task goes with its parent story's epic. All grouping is in the board (thin bridge, #1830).

## Design (Fable, 2026-12-21; what was taken)

- **Frames in one column**, at every width: each epic a frame (1px grid border, radius 12, faint panel2 fill) with a
  header above it: the epic key (mono, dim, a link to the epic in Jira), its title, and "2 ready · 9 open" (ready in
  `ok`). Order: as the epics are first met in the lists; then **No epic**; then **Linked, not in these lists** (dashed
  frame) for tickets only a link names.
- **Inside a frame**: `Graph.Layered` on that epic's stories and the arrows between them, the graph's rows kept (empty
  rows closed up), boxes with no arrow in the frame in a grid under them, ready ones first; the grid's columns fit the
  room (one column in a lane or on a phone).
- **Arrows across frames** are drawn, routed square in a gutter on the left: out under the blocker, left to the
  gutter (a lane of its own, 10 px apart), along it, then right over the waiting story and down into it; accent
  coloured so they read apart from the grey arrows inside a frame. They never cross a box.
- **Ready stands out**: the green outline and "Ready" stay; a faint green fill is added.
- **Epic chips** over the graph: All, then each epic's short name (its title up to " — ") with its ready count in
  green, then No epic. A chip shows that epic's frame first and alone, plus the stories in other frames its stories
  are linked to (in their own frames, so the arrows still say what waits on what). Remembered per browser.
- **Lead line**: with an epic picked, "Free to start in Person: …"; with All, none (the chips and the headers carry it).
- **Noise cut**: the "N epics not drawn" note; "Stories only" in the key; the key folds behind "Key".

## Not taken

Rounded corners on the cross arrows (straight polylines like the rest); a separate Framed engine beyond stacking
Layered drawings.

## Tests

Board `JiraGraphSpec.purs` on the new fixture: each story's group is its epic, sub-task follows its story, no epic
group, outside tickets in the Linked group; every box inside its frame's rect and frames never overlap; every arrow
still drawn, no cross arrow segment through a box; the chips' and headers' ready counts match the green boxes; a picked
epic draws its stories first plus the linked ones and the lead names only its keys.
