# Thin bridge M5: the served words move to the board (to-do #2045, #2167)

Audit: docs/plans/2026-12-21-bridge-audit.md, row M5. Same method as M2 and M4: the pure word functions go to a shared
file, `views/words.mjs`; the board runs them by FFI; `bridge/served.mjs` re-exports them, so the bridge serves the same
fields, made by the same file, for its other clients. Also the To do chips' time words left from #455 (to-do #2167).
Built on #455 (merged into #452's branch) and #456 (open): both are merged into this branch.

## The audit's claims, checked

| Claim | Checked | What happens |
|---|---|---|
| `aiText` is words | True. The board also had its own table for an older bridge (ConnHelpers `connState`, `chatWarning`) | MOVE: the board makes the label, tip and warning from `aiState` (views/words.mjs `aiText`); its own table goes |
| `spanText`/`agoText` | Not served: the clients already format the times. The board had a PureScript copy (Utils.Time), pace.mjs a JS copy | ONE COPY: the board's `span`/`ago`/`secondsAgo` and pace.mjs call views/words.mjs |
| `shownText` | Overstated. The bridge strips the app's `<context>` block and tag before serving; the raw text is never served, so the board cannot make it | STAYS in bridge/served.mjs. Serving the raw text (with its context block) would be more API, not less |
| `usageWarningText`, `pctText`/`groupedText` | True. The board had a PureScript copy of each (Phone.purs) | ONE COPY: the board's Settings meter words call views/words.mjs |
| `noticesOf` | Overstated. The list is the server's memory: `since` is stamped by the server when it first sees a notice (noticeClock), the relay usage is served only to the Mac's board, and the watcher notices are server.mjs's words | STAYS (the list). Its words (`aiText` warnings, `APPROVALS_OFF_TEXT`, `usageWarningText`) come from views/words.mjs; the board's older-bridge copy of the approvals line does too |
| error codes STAY | True | unchanged |
| `replyWho` (not in the audit) | Stored with the quote when it is made | unchanged |

## The To do chips' time words (to-do #2167; decided: the device's time zone)

`notBeforeText`, `todoRepeatText` and the run record's words move to views/todos.mjs with an optional zone. The bridge
calls them with none (the Mac's zone, as before: byte for byte); the board calls them in the device's zone, at draw time:

- a start time's chip ("from Dec 14 21:00"),
- the repeat chip ("daily 07:00 · next Dec 19 07:00", "· due since …", "· paused", "· due now"),
- a finished run's line and chip ("Run 3 · Dec 19 07:12", from the row's `doneAt`, else `created`).

The schedule's own words (`repeat.text`, "daily 07:00") stay the served ones: a wall time in the Mac's zone, as typed.

## Who still reads the served fields (kept, made by the same files)

- `aiText`: the legacy Swift panels (BridgeStatus.swift, BridgeMonitor.swift, Texts.swift) and ServedContractTests.
- `notices`: the board (the list and its `since`). Nothing else.
- `chips[].text`, `waits[].label`, `repeat`, `runOf.text` (Mac's zone): the CLI (--todo-list `todosText`, waitText),
  termboard, the legacy Swift To do panel. Siri reads none of them.
- `spanText`/`agoText` re-exported by bridge/served.mjs for termboard and tools/served-contract.mjs.

## Edges

- A newer bridge's AI state this board does not know: the board shows its own unknown words (label "Claude: state
  unknown"), not the newer bridge's served words.
- A to-do chip's time on a device in another zone than the Mac: the device's clock (the decision). The schedule text
  beside it stays the Mac's wall time.

## Proof

- tests/words-views.test.mjs: the board's words equal the bridge's served ones for every state, case and usage level.
- tests/todo-chip-times.test.mjs: a Mac in New York and an iPad in Manila: the served chips are the Mac's, the board's
  the iPad's; in the same zone they are equal.
- Board specs (ServedContractSpec, a time-chip spec); the contract tests, one file at a time; the fixtures unchanged.
- Before/after headless Chromium row texts and pictures of the To do tabs and the header at 1280 and 390 px.
