# Work column grouped by ticket (story #282)

The owner (#1473): "an outer thing, which is the ticket being worked on, and then the agents would live under that, and
then jobs would live under the agents still." Two agents on one to-do (a worker and its reviewer) must read as one piece of
work. Today `AgentsHelpers.tree` draws Working / Paused / Queued groups of top rows, with jobs under the agent that started
them (`parent`); helper agents are top rows of their own, and nothing on the row says which to-do or story it is on.

## 1. The data: agent to ticket

What the bridge already knows (agents.mjs unless named):
- `a.todoIds`: the to-dos a spawn's brief named ("To-do: #n" / "Goal: to-do #n", to-do #1354, parsed by
  tools/bridge-hook.mjs and tools/brief-steps.mjs). `shown()` strips it today. A `moved` row loses it (line ~1342), and
  `link()` / the queued `held` copy (lines ~596, ~680) do not carry it.
- `a.story` (AGENT_LINK_KEYS, "owner/repo#12"): set ONLY by hand today (`--story`, through `agentsApply` and
  `agentLinks`); no spawn sets it, so story workers (the live #250 and #277 workers and their reviewers) have none.
- `a.parent` (id or `aka`): the agent that started a helper or a job.
- `todo.work.agent`: the newest worker on a to-do (server.mjs `workerOf`; also `--todo-start N --agent id`).
- A to-do's own `story`, and `GET /v1/stories` `on[]` (stories-store.mjs `storiesOn`: an agent is on a story through
  `work.agent`, `todoIds` or its own `story`). The bridge already serves `story` on agent and to-do rows; the board's
  Agent.purs and Todo.purs do not decode it yet.

Decision: the bridge serves only each row's OWN facts; the board resolves the ticket. A parent walk on the bridge would
need a rev bump on every child whenever a parent's facts change (spawn `activity` events, `moved`, archiving) and the
delta feed would miss them; the board already resolves `parent`/`aka` in `tree` and `startedBy`, and re-runs on every
agents, to-dos or stories refresh.

One pure board function, `ticketKey :: Array Agent -> Array Todo -> Array Story -> Agent -> Maybe Ticket`
(AgentsHelpers), first match wins:
1. own `story`: that story.
2. own `todos` (served `todoIds`) not empty: the first, `more` = the rest.
3. the open to-do whose `work.agent` is its id or `aka` (the same rule as `storiesOn`, so the Stories panel and Work agree).
4. a job, service or workflow (`isJob`): its parent agent's ticket (whatever group it is drawn in).
5. `parent` names a listed agent (by id or aka): that agent's ticket; at most 4 hops, cycle-safe. A helper's own brief wins.
6. none: Other.
Then a to-do ticket lifts to its story when the to-do row names one, so a story and its to-dos are ONE card. Story refs
compare lowercased (as `storiesOn`'s `key()`). Titles come from the to-do and story lists, else "To-do #41" / "Story #12".

## 2. What the bridge serves

- `GET /v1/agents` (and its delta and `?finished=1` pages, all via `shown()`): `todoIds` served as `todos: [41]` (agent
  rows only). `story` is already served. No ticket field, no rev rule.
- Spawn sets `story`: the brief line "Goal: story owner/repo#n" or "Story: owner/repo#n" (bridge-hook.mjs and
  brief-steps.mjs, next to the to-do parse) becomes `note.story`; `fromSpawn` sets `row.story` from it, never over a
  hand-set one.
- `link()` and the queued `held` copy also carry `todoIds`, so a hand row that links its automatic row keeps its ticket.
- No change to `counts` (`agentsCounts`): grouping is drawing only, so the headline, chips and pills keep their numbers.
- Contract: `tools/served-contract.mjs` seed gets a worker on to-do #41, its helper (parent link only), a story row and a
  row with none; `expect.rows` gains `todos` and `story`; regenerate `tests/contract/served.json`; update
  board/test/Test/ServedContractSpec.purs. Swift decodes agent rows (`AgentsPage`) but ignores unknown keys: no decoder
  change; the vendored copy under app/vendor is rebuilt by CI (never committed, see CLAUDE.md).
- Unit tests in a new agents-ticket test file: the story brief line parsed, `fromSpawn` keeps a hand story, `todos`
  served, link after start keeps `todoIds`.

## 3. The board layout (Work tab, Now list)

- Inside each existing group (Working, Paused, Queued), entries are grouped into ticket cards and Other. Cards and Other
  are ordered by the position of their first row in `inGroup` order, so one holding a needs-you row still comes first
  (to-do #1054). A card:
  header row `[▾] To-do #41 · <title>` (or `Story #282 · <title>`), a count "2 agents · 3 jobs", the worst state pill of
  its agents (needs-you orange > stuck > running), and a link that opens the to-do or story. Under it, the current
  `Entry` rendering unchanged: each agent row, its job folds under it (msg #806 folds kept).
- A ticket whose agents sit in two groups (worker Working, helper Queued) gets a card in each group; they share one fold
  key on purpose (folding a ticket folds it everywhere).
- A job that needs him (group "look", a top row in `tree` today) goes under its agent's card, as a top entry of the card.
- A card with ONE agent and no helpers still gets the header (consistent; the owner asked for the outer level), but compact:
  one line, no count.
- Collapse: tap the header; the state lives in a new `board.workTicketFolds` (like `workJobFolds`, "-key"/"+key"), default
  open. Folded: header only, plus any row that needs him (group "look") stays visible under it, as loud jobs do today.
  `treeIds` (the cursor) skips folded agents.
- Other: rows with no ticket, headed "Other", same rendering as today. When no row in the whole Now list has a ticket,
  no Other header is drawn (nothing changes for a session that never names to-dos).
- Counts and pills: chips and the Watchers/Services pills read `counts` and `kindCount` over rows, untouched (AC3). The
  card count is drawn from the rows in the card after the kind filters and hidden rows (`visibleRows`), so a card never
  says "2 agents" over one visible row; a card with nothing visible is not drawn.
- Huge text and phone width (390 px): the header is one flex row; the title wraps (never clipped), the count and pill go to
  a second line below 480 px; indents are 12 px per level, at most 2 levels (card, agent; jobs keep their current inset)
  so Huge at 390 px keeps 300+ px for the text. Follow nr/style-guide (tokens, 44 px tap target on the chevron).
- testIds: `ai.agents.ticket.<group>.<key>`, `.toggle`, `.open`; Other `ai.agents.ticket.<group>.other`.

## 4. Edge cases

- One agent on two to-dos (`more`): drawn once, under its first to-do; the card header lists "+ #42". Never two rows.
- A story and its to-do: one story card (the board's lift); its header lists the to-do numbers.
- An agent with `story` whose to-do names another story: rule 1 (its own `story`) wins.
- Finished agents leave Now as today; a card whose last agent finishes disappears. A live helper whose parent finished
  still resolves through the parent row while the board holds it (Finished rows are loaded); once gone: Other.
- Just finished: stays a flat list (it is a pointer to Finished); each row gets a small "To-do #41" tag from its ticket.
- Finished tab: flat as today (out of scope).
- Jobs with no listed agent (main session's, launchd): Other, as today's top rows.
- A `--todo-start N --agent id` or queued hand row with no `todoIds`: rule 3 (`work.agent`) places it.

## 5. Test plan

- Bridge: the new agents-ticket test file (above); served-contract regenerated and its test green; whole suite
  `nice -n 15 tools/test-clean-home.sh`.
- Board unit (board/test): each `ticketKey` rule, 4-hop cap, cycle, `aka`, lowercased refs, the story lift; grouping order; a two-group ticket; fold hides agents but keeps a needs-you
  row; card counts follow filters; `treeIds` order with folds; Other with no header when alone.
- UI review (AC4): a separate fresh reviewer walks Work at 390 px and desktop, Default and Huge text, with the seed of
  a worker + reviewer on one to-do, a story with two to-dos, and an Other row; signs off before merge.

## 6. Risks

- Briefs with no "To-do: #n" line land in Other: the coordinator skill already writes "Goal: to-do #n"; helpers inherit.
- Staleness: the board recomputes on every agents, to-dos or stories refresh; the bridge serves only own facts, which
  bump the row's rev when they change.
- Deeper nesting costs width at Huge: capped at 2 indents.

## 7. Steps (one worker each, in order)

1. Bridge: story brief line parsed into `note.story` and `row.story` (hook, brief-steps, `fromSpawn`); `todoIds` served as
   `todos` and kept by `link()` / `held`; unit tests.
2. Contract: seed rows in `tools/served-contract.mjs`, regenerate `served.json`, update ServedContractSpec.purs.
3. Board data: decode `todos`, `story` on Agent and `story` on Todo; `ticketKey`, ticket grouping per Now group,
   `ticketFolds` in `WorkView` (parse/show/toggle) and `treeIds` over cards; tests.
4. Board view (a): card header, fold pref wiring in Board.purs / Action.purs, Other, needs-you job placement.
5. Board view (b): Just finished ticket tag, CSS for Huge text and 390 px.
6. UI review (fresh reviewer, style guide), fixes, then close the story with `stories.mjs close --note`.
