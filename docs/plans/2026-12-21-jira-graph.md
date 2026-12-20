# Jira graph: a what-blocks-what graph in the Jira tab (story #363)

Why: on the owner's machine the work is in Jira (ABC-...). The board's Jira tab (#/jira, `board/src/Component/JiraPanel.purs`)
lists the tickets but not how they depend on each other. the owner (via the coordinator, 2026-12-20): the graph belongs in
the Jira tab, built from the Jira data the bridge already has, drawn with the Plan view's graph code (story #177).

## What exists (kept as it is)

- `tools/todo-sources-poll.mjs` (the Issues and plans watcher) reads his Jira lists (`issues.jira.lists` in
  watchers.json, each a name and a JQL query, plus "Assigned to me"), with the token from the macOS keychain or a
  mode-600 file. It posts `{host, lists}` with `--jira-sync-file`; `bridge/jira.mjs` checks and stores it and serves
  `GET /v1/jira`. The bridge holds no Jira login and makes no outgoing call.
- The Jira tab: list chips (All, each list), the tickets grouped by status category, a ticket page with Open in Jira; a
  made-up sample when Jira is not connected.
- The Plan view's graph: `Component.GraphPanel` (SVG, `Graph.Layout`), fed `{nodes, edges}`, with `dim` and `dashed`.

## Design

1. **No new source, no new setting, no new login (AC1, AC4).** The graph shows the tickets of the lists the Jira tab
   shows (its chip: All or one list; its filter box applies). Credentials stay the poll's keychain item or token file.
2. **Links in the existing fetch (AC2).** Every list search also asks for `issuelinks` and `parent`. Each row gains
   `links: [{key, rel, summary, status, cat}]` (at most 30): rel `blocks` / `blockedBy` from a link whose type is
   Jira's Blocks (or whose outward words contain "blocks"), and `parent` from the `parent` field (Cloud: epics too).
   On issue X, `outwardIssue` Y means X blocks Y; `inwardIssue` Y means Y blocks X. The link's own fields give the
   other ticket's summary and status, so a ticket outside the lists can still be drawn. Other link types are left out.
   `bridge/jira.mjs` checks links like rows (a bad one refuses the post, naming the list and row); none sent: none
   kept (an older poll's rows read as before).
3. **The graph (AC1, AC2).** The Jira lane joins `graphLanes`: the lane head gets the List / Graph switch (and `g`),
   saved in the layout like To do, MRs and Plan. `Component.JiraGraph.ticketGraph` builds from the shown issues:
   a node per ticket (id = key, label key, title summary, status Jira's status name); a node for each linked ticket not
   shown (dimmed, its url `https://<host>/browse/KEY`); edges blocks (blocker → the one that waits, from either end,
   once; `done` when the blocker is done) and parent (child → parent, dashed). GraphPanel draws a Jira box as an SVG
   link to the ticket (new tab, keyboard-focusable), sub line "KEY · Status", done tickets faded, in progress outlined.
   Tickets with no links sit in the lone grid ("No links"). The chips, the list lines and the checked line stay above.
   The sample (Jira not connected) gets two made-up links so its graph shows what the tab does.
4. **Live work (AC3).** An open to-do carries a ticket when its `ext` is `issue:jira:<host>/KEY` or its title names
   KEY as a whole word; a live agent (running, waiting, queued, paused; not a job) when its label or brief names KEY
   as a whole word or one of its to-dos carries it. Only keys that are nodes. The box's second line is the first piece
   of work ("Agent: label", "To-do #12: title") with "+N" for more; the box's aria-label names them all.
5. **Fixture (AC4).** `tests/fixtures/jira-graph/search.json`: hand-written to the documented shape of a Jira Cloud
   `/rest/api/3/search/jql` answer (this Mac has no Jira; AC5 checks a real one): blocks links from both ends, an epic
   parent, a ticket outside the list (OPS-7, done), a Relates link (left out), a ticket with no links. The poll test runs
   the existing fake Jira on it; `board/test/fixtures/jira-graph.json` is what the bridge then serves (a test keeps the
   two in step), and the board spec decodes it. The dev board (`board/tools/dev.mjs`) loads it, with an agent and a
   to-do naming tickets, for the UI review.

## Tests (one file at a time, under light.sh)

- `tests/todo-sources.test.mjs`: the fields asked; links from the fixture (both ends, parent, outside, Relates left
  out, cap); rows without links unchanged for mine's to-do rows.
- `tests/jira.test.mjs`: links checked and kept, a bad link refuses the post, the board fixture matches poll → bridge.
- Board `JiraGraphSpec.purs`: decode; nodes, dimmed outside tickets, edges, dashed parents; the picked list and the
  filter; live work matching; the box is a link with key and status; the lane's graph mode renders; no links → every
  ticket a lone box, nothing else changes.

## Not in scope

Server's Epic Link custom field (Cloud's `parent` covers epics; added later if the work Jira is Server); Jira writes;
AC5 (the owner checks the real ABC tickets on the owner's machine).

## Plan review (Fable, 2026-12-20, on the first version that put the graph on the Plan view)

Still applies: no env credentials; the fixture called hand-written; link directions spelled out; urls passed beside the
nodes (not a new `Node` field); dead AC3 matches (story refs) cut. Gone with the move to the Jira tab: the Plan lane's
GitLab gate, the `jiraGraph` setting and its watchers allow-list.

## Plan review 2 (Fable, 2026-12-20, on this version)

Taken: links capped at 10 a row with 120-character summaries, the bridge's Jira post limit 4 MB, and the poll drops
the links (never the rows) past 3 MB (a 20 x 200 test); explicit LJira branches in Board's graphProps, the Wide sheet's
name and the lane body (an open ticket page wins over the graph); JiraBox in Component.JiraGraph; the poll drops odd,
self and repeated links; a cycle test; a Lanes round trip for graph: ["jira"]. With Jira not connected the List / Graph
switch is not offered (the sample tab is as before).
