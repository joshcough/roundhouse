# Jira graph: Jira tickets on the Plan view's blocks graph (story #363)

Why: on the work Mac the work is in Jira (SDPC-...), so the Plan graph (story #177, `board/src/Component/PlanGraph.purs`)
shows none of it. This adds Jira tickets, their blocks links and their parent/epic links to that graph, with the agents
and to-dos working on each ticket.

## What exists (kept as it is)

- `tools/todo-sources-poll.mjs` (the Issues and plans watcher) already talks to Jira: host, email, token from the macOS
  keychain or a mode-600 file (`issues.jira` in `<state>/watchers.json`), never in argv, logs or the bridge. It posts
  `{host, lists}` with `--jira-sync-file`; `bridge/jira.mjs` checks and stores it (`jira.json`) and serves `GET /v1/jira`.
- The bridge holds no Jira login and makes no outgoing call. That stays true.

## Design

1. **Source setting (AC1, AC4).** `issues.jiraGraph` in watchers.json: a project key (`SDPC`) or a JQL query (one line,
   at most 1000 characters; "" clears it). Checked by `watcherConfigCheck` (bridge/watchers.mjs), written by the board
   as `POST /v1/watchers/issues {jiraGraph}` (the existing route, Mac board only; `watchersConfigPatch`'s issues
   allow-list gains it), served by `watcherSettingsView`'s hand-built issues view (it is not a secret). A bare `^[A-Z][A-Z0-9_]{0,19}# Jira graph: Jira tickets on the Plan view's blocks graph (story #363)

Why: on the work Mac the work is in Jira (SDPC-...), so the Plan graph (story #177, `board/src/Component/PlanGraph.purs`)
shows none of it. This adds Jira tickets, their blocks links and their parent/epic links to that graph, with the agents
and to-dos working on each ticket.

## What exists (kept as it is)

- `tools/todo-sources-poll.mjs` (the Issues and plans watcher) already talks to Jira: host, email, token from the macOS
  keychain or a mode-600 file (`issues.jira` in `<state>/watchers.json`), never in argv, logs or the bridge. It posts
  `{host, lists}` with `--jira-sync-file`; `bridge/jira.mjs` checks and stores it (`jira.json`) and serves `GET /v1/jira`.
- The bridge holds no Jira login and makes no outgoing call. That stays true.

## Design

1. **Source setting (AC1, AC4).** `issues.jiraGraph` in watchers.json: a project key (`SDPC`) or a JQL query (one line,
   at most 1000 characters; "" clears it). Checked by `watcherConfigCheck` (bridge/watchers.mjs), written by the board
   as `POST /v1/watchers/issues {jiraGraph}` (the existing route, Mac board only; `watchersConfigPatch`'s issues
   allow-list gains it), served by `watcherSettingsView`'s hand-built issues view (it is not a secret).  becomes `project = "KEY" AND statusCategory != Done ORDER BY created DESC`.
   Board: Settings › Watchers › Issues and plans gets a card "Jira tickets on the Plan graph": a text field, Save, Clear,
   and a hint; when Jira is not connected it says so (the field still saves; nothing is fetched).
2. **Credentials (AC4).** Only the poll's existing setup (keychain item or mode-600 token file, `issues.jira`). No env
   fallback (plan review: the poll runs under the bridge's launch agent, which has no shell env, and an env token would
   be inherited by every child it spawns). Nothing new is stored in the board, watchers.json or jira.json.
3. **Fetch (poll).** With Jira configured and `jiraGraph` set, one more JQL search per round (same paging, cap 200) with
   fields `summary, status, issuetype, assignee, issuelinks, parent` (+ `jira.epicField`, an optional custom-field id
   such as `customfield_10014` for Server's Epic Link: a bare key, drawn only when that epic is already a node). A pure `jiraGraphOf(jc, issues)` builds:
   - nodes: the query's tickets, plus the tickets their links name (from the link's own `fields`: summary, status)
     marked `outside: true`; at most 300 nodes.
   - edges `{from, to, kind}`: `blocks` (link type named Blocks, or whose outward words contain "block"): from the
     blocker to the one that waits, from either side's link, de-duplicated; `parent`: from the child to its parent or
     epic. At most 1000; both ends always among the nodes.
   A failed graph fetch sends `{source, jql, error}`: the bridge keeps the old nodes and shows the error.
4. **Store and serve.** `jiraParse` accepts an optional `graph: {source, jql, nodes, edges, more?, error?}` (bounded,
   every field checked like a row; an edge whose end is not a node refuses the post). Kept in jira.json, served as
   `graph` by `GET /v1/jira`. No `graph` sent: none stored, none served (the board then draws what it drew before).
5. **Board graph (AC1, AC2).** `Bridge.Types.Jira` decodes `graph`. `PlanGraph.storyGraph` takes the Jira graph too:
   a node per ticket, `type: "jira"`, id = key, label = key, title = summary, status = Jira's status name, `url`
   (a key → url list in `GraphPanel.Props`, like `dim` and `dashed`; `Node` is unchanged). Outside tickets are dimmed, as outside GitHub issues are; done tickets faded.
   Blocks edges are drawn like story blockers (solid, `done` when the blocker is done); parent edges dashed. A Jira box
   is an SVG link to the ticket (`target=_blank`, keyboard-focusable), sub line "KEY · Status".
   The Plan graph shows even with no GitHub stories when Jira nodes exist (the work Mac may have none, and may be a
   GitLab bridge): the Plan lane is offered (`planOk`) when the Jira graph has nodes, `PlanPanel.render` draws the graph
   before its `missing` / `notSetUp` / no-stories gates, and `graphProps` does not wait on `plan.loaded` for Jira. The legend
   gains one sentence for Jira when Jira boxes are drawn.
6. **Live work (AC3).** On the board: an open to-do carries a ticket when its `ext` is `issue:jira:<host>/KEY`, its
   title names KEY as a whole word; a live agent when its label or brief names KEY as a whole word, or one of its
   to-dos carries it. Only keys that are nodes. (A story field takes only owner/repo#12, so it never carries a key.) The box's second line becomes the work
   ("● agent label" / "☐ #12", "+2" for more) and the aria-label names them all.
7. **Fixture (AC4).** `tests/fixtures/jira-graph/search.json` (hand-written to the documented shape of a Cloud `/rest/api/3/search/jql` answer with
   issuelinks both ways, a parent epic, an outside ticket, a non-blocks link) and `myself.json`. Tests drive the poll
   against the existing fake Jira serving it; board specs decode `board/test/fixtures/jira.json` with a graph. The dev
   board's seed (`board/tools/seed.mjs`) builds its graph from the same fixture, so the UI review sees it.

## Tests (one file at a time, under light.sh)

- `tests/jira.test.mjs`: graph parse (bounds, bad key, dangling edge refused, error keeps old nodes, absent → none served).
- `tests/todo-sources.test.mjs`: `jiraGraphOf` on the fixture (nodes, outside, blocks both ways de-duplicated, parent,
  non-blocks ignored); a round with `jiraGraph` sends `graph`; without it sends none; a graph change alone bumps `last`.
- `tests/watchers.test.mjs`: `jiraGraph` accepted (key, JQL), refused (too long, newline), served in the settings view.
- Board: `JiraGraphSpec.purs`: decode, merged nodes and edges, dashed parent keys, live work matching, no Jira → the
  story graph unchanged.

## Not in scope

Real Jira writes; Jira on the to-do graph; AC5 (Josh checks the real SDPC tickets on the work Mac).

## Plan review (Fable, 2026-12-20)

Taken: Plan lane gates on a GitLab bridge or with no stories; the watchersConfigPatch allow-list and settings view;
env fallback cut; fixture called hand-written; link directions spelled out; graph kept through jiraLoad, jiraSync's
change test and jiraView; dead AC3 matches cut; urls in Props, not on Node; quoted project key.
