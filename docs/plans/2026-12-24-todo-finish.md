# Finishing a to-do: the card must not vanish under the pointer (to-do #2475)

## Summary

- **The problem.** On To do > Needs you, the tick that finishes a row took the card away at once. The row under it slid
  up under the pointer, so the next click landed on another to-do. The only Undo was a toast at the bottom of the window.
- **Built (A): the card stays where it is until you have moved on.** It is drawn finished, says where it goes
  ("Done. It stays here until you leave this list, then moves to Done.") and has its own Undo. It stays for as long as
  the pointer or the keyboard is on the list. Five seconds after you leave the list (on a phone: after your last touch
  on the list) it goes to its tab, and the toast offers Undo for 8 more seconds. Nothing to click, nothing to dismiss.
- **Not built:** (B) the toast alone, which is what the board did; (C) finished cards that stay until you clear them.
- **The bridge is unchanged.** Your last tick still closes the row at once, so Claude hears straight away. Only where the
  board draws the row for a few seconds is new.

## What happened

Reproduced in headless Chrome on a throwaway bridge with made-up rows (`node board/tools/finish.mjs <port> <dir> --repro`
on the build before this change): a row with three step boxes, two ticked, the pointer on the third.

| Before the last tick | After it (before this change) |
| --- | --- |
| ![the opened card, two of three steps ticked](../images/todo-finish/before-last-tick-wide.png) | ![the card gone, another row under the pointer, a toast](../images/todo-finish/b-toast-only-wide.png) |

The card is gone, "Label the cable box" is under the pointer, and the tick he just made was never seen to land.

## How other task apps finish an item

From using them; not re-checked against today's versions.

| App | When you tick the last thing |
| --- | --- |
| Things | The item stays in place, ticked, for a moment (or until the end of the day, or until you log it: a setting), then goes to the Logbook. |
| Apple Reminders | The item stays ticked for a second or two; another tick starts the wait again, so a run of ticks leaves together. |
| Todoist | The item goes at once; a toast offers Undo for a few seconds. |
| Google Tasks | The item moves to a "Completed" fold at the foot of the same list; a toast offers Undo. |
| Linear | The status changes in place; the issue only leaves if the view filters finished ones out. |

Two families: keep it in place for a while (Things, Reminders, Linear), or take it away and offer Undo (Todoist, Google
Tasks). The first never moves what is under the pointer; the second keeps the list true at every moment.

## The three behaviours

### A. Stays in place until you have moved on (built)

| Wide, the pointer still on the last box | Phone |
| --- | --- |
| ![the finished card in place with its line and Undo](../images/todo-finish/a-held-wide.png) | ![the same on a phone](../images/todo-finish/a-held-phone.png) |

- The card does not move, and nothing inside it moves: the line and its Undo are drawn under the step boxes, and the
  card's top keeps its chips, so the box you pressed is still under the pointer.
- It stays while the pointer is anywhere on the list (so a row never slides under a pointer that is on the next row),
  while the keyboard's focus is in the list, and while a tick is on its way. Any further tick starts the wait again, so
  several finished rows leave together.
- 5 s after the pointer has left the list it goes to its tab. A finger has no hover: there every touch or scroll on the
  list keeps it, and it goes 5 s after the last one; the line says so ("It moves to Done a few seconds after your last
  touch on this list."). It never goes while its line is out of view on a card that is on screen.
- Then the toast, as before: "Done: … · Undo" for 8 s. While an opened card is on screen there is no toast (one Undo at
  a time). Several cards leaving together get one note saying how many moved, with no single Undo.
- A closed row finished by its own box keeps its height: no line in it, it is struck through in place, and its Undo is
  the toast straight away.
- The tab's number drops at the tick; only the card waits.
- The keyboard's focus stays on the box that was pressed (and goes to it after Undo), so the list stays held.
- Changing tab (Needs you to Done) moves it at once: that is moving on.
- The same for the row's own box, for a step that hands the row to Claude ("Claude's move now. It stays here until you
  leave this list, then moves to Claude's work."), and for un-ticking a row on Done.

![after moving on: the list closed up, the toast with Undo](../images/todo-finish/a-moved-on-wide.png)

Cost: for a few seconds Needs you lists a row that is already done.

### B. Goes at once, Undo in a toast (what the board did)

The second picture under "What happened". The list is always true, and it is one tap to finish. But the rows move under
the pointer at the moment of the click, the tick is never seen, and Undo is far from where the eyes are. This is the
behaviour that was reported.

### C. Stays, finished, until you clear it

The card stays in Needs you, struck through, until you change tab or press a "Clear finished" button (Things with manual
logging). Nothing ever moves by itself. But Needs you stops being "what needs you": finished rows pile up, the tab's
number is wrong until you tidy, and tidying is a chore the list should not ask for.

## Why A

It is the only one of the three in which nothing moves at the moment of a click and nothing is left to tidy. Waiting for
the pointer to leave the list, not for a click elsewhere, means the moment is one you make anyway; the 5 s after it is
time to look back and press Undo.

## Limits

- On a phone the card leaves 5 s after the last touch on the list; the rows below then move up.
- Several held rows leaving together have no Undo in the toast; each is un-ticked on Done.
- A step that hands the row to Claude can still change the card's height above the boxes (the "your step" block goes).

## Where it lives

All in the board (the bridge serves and closes rows as before):

- `board/src/Component/TodosHelpers.purs`: `Held`, `holdOf`, `holdRows`, `heldLines`, `holdsTick`, `holdMs`.
- `board/src/Component/Board.purs`: `holds` in the state; `tick`, `tickStep`, `releaseHolds`, `UndoHeld`.
- `board/src/Component/TodosPanel.purs`: the held line and its Undo.
- Proof: `board/test/Test/TodoFinishSpec.purs`, and on the real page `node board/tools/finish.mjs`.
