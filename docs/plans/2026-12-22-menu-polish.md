# What the UI review of #447 left: the group move's Undo, and the Claude menu's refusals (to-dos #2133, #2134)

All of it is the board's (thin bridge): the bridge already answers a group move with the rows it moved, and sends each
refusal's reason.

**A. To-do groups**
1. After a group's button, the toast says how many rows moved ("Moved 3 to-dos to Later", and how many did not), with
   Undo, for 15 s, and longer while the mouse or the keyboard is on it; the focus goes to Undo. Bringing a group back,
   and one row moved by its own button, get the same.
2. Undo sends only the rows the bridge said this move moved, and of those only the ones still where the move put them: a
   row ticked, brought back or changed since is left alone, and he is told. Any other move of a row takes it out of the
   Undo, which stays for the rest. (Pure: `movedWords`, `movedOne`, `movedAgain`, `undoRows`, `undoneWords` in
   TodosHelpers.) A second press within 0.4 s on a row's button is dropped: the next row has slid under the finger.
3. A closed row in Later has its "Bring back" inside the row, a real 44 pt button on touch; it leaves the floating bar.
   The graph's boxes keep it in theirs (a box has no room inside).

**B. A refused Compact, Clear or Restart**
4. One line for all three: warning sign, 13 px, `text` colour with a `bad` edge, a close button (44 pt on touch). It
   stays until closed (its button, or Esc) or the menu is opened again.
5. When Restart is refused for how Claude was started (no launcher, --continue, a start prompt, no tmux), the menu's
   item and the line both say how to start it (`restartHelp` in SessionMenu, from the bridge's reason).

**C. One word**
6. "Agent" in the menu, as in the Work lane. The board says the bridge's "N workers are still running" as
   "N agents have not finished": the bridge counts waiting and queued ones too.
