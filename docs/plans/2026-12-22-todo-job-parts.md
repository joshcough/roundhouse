# A job in parts: one Working card with a checklist (story #460, AC1-AC5)

Josh #2055: a job of several PRs is one to-do with parts, shown as one card in Working with every part ticked off as it
merges. This PR: the bridge stores the parts and ticks them from merges (script, no model turn); the board draws the
card. Later (AC7, AC8): a story's parts as GitHub sub-issues, and the build loop running one worker per part.

Not the same thing as to-do #283's "detail as parts" (why / steps / done when, `todoParts`): those are the words of one
row. Job parts are units of work, each with its own worker and PR. The stored field is `parts`; the functions are
`jobPart*` so the two never mix.

## Data (bridge/todos.mjs)

`parts: [{n, title, agent?, label?, change?, url?, st?, parked?, done?, doneAt?, doneNote?}]` on a for-claude or open row,
at most 12. `n` is 1-based and stable. `st` is the part's worker's state as last seen (running, waiting, done, failed,
stopped): a fact, the board words it. `url`: the change's link once the settle has seen it.

- Add: `--todo-add "T" --part "first" --part "second"` (body.parts).
- Change: `--todo-part <row> "<title>"` adds one; `--todo-part <row> <n> [--agent <id>|none] [--change <id>|none]
  [--park|--unpark] [--done|--undo]` (action `part`, this Mac only).
- A worker that starts on the row (its brief's `To-do: #n`, or --todo-start) is put on the first open, unparked part
  with no worker (or the one it already holds). `Part: <n>` in the brief would pick one: left to AC8.

## Ticking (todosSettle, the one-minute loop; never a model turn)

For each open row with parts, each part not done and not parked:
- its worker: `st` follows the agent; a worker that reported done (agentOk) gives the part its change (agent.change);
  done with no change at all ticks the part ("done, no PR").
- its change merged (a swept one counts for 24 h): the part is ticked, `doneNote` "PR <ref> merged".
- every part done: the row ticks (doneBy auto, "all N parts done"). A parked part keeps the row open.
- the row's own `work` no longer ticks a row with an open part: when its worker lands, `work` is dropped instead, so the
  row is ready for the next part's worker.

## The card (board; views/parts.mjs is the shared words)

- `jobPartsView(parts)`: each part's state (done, running, waiting, parked) and word, and the summary
  ("2 of 5 done · 1 running · 1 parked").
- In Working: a to-do whose parts are started (one done or one with a worker) and not finished (an unparked part open)
  is a card under Working even while no agent runs (between parts), so it never leaves and comes back. All open parts
  parked: it leaves Working (only one part being done is then not confusing) and stays in To do.
- The card (and the To do row's detail) lists every part: done ones ticked with their PR link, the running one marked
  with its worker, waiting ones plain, parked ones dimmed and worded "Parked". A state is never colour alone.

## Coordinator (AC5)

The coordinator skill gets one line: a job of several PRs is one to-do with `--part` lines, never several rows. A test
reads the skill for it.
