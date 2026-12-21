# The To do lane on a phone, and a Reply that covers nothing (to-dos #2138, #2139, #2063)

All of it is the board's (thin bridge). Measured with `node board/tools/shots.mjs <port> --reply <out dir>`.

**Before** (390 and 440 px touch, Default text): the lane's rows start 297 px down it, 229 px of that its own controls
(From chips on two lines, tabs on two lines, the caption). Reply floats on the card's top edge, so it is outside its card
on every To do and PR row, and covers:
- touch: the group's "Move all N to Later", the Blocked heading, the row's "+N" and steps chip, "Bring back" of the row
  above, a PR's title link;
- mouse: Details on every Work card, "+N", the title and "Bring back" of the row above, a PR's title link.

**A. Filters on a phone (600 px and under)**
1. The From chips fold behind one "Filters" button, shut until tapped (kept per device, `todoFiltersOpen`). It sits in the
   space left on the tabs' second line, so it takes no height of its own; at Huge text it wraps to its own line.
2. It says what is on: "Filters: All", "Filters: Questions", "Filters: Reviews, only !41", accent when something is.
   Wider screens keep the chips as they are.

**B. Touch**
3. Reply is in the row: a 44 px button with its word ("Reply", "Answer", "Ask Claude") at the row's right. In a narrow
   lane the tags go under the title, so the title gains room. A row with "Bring back" or "Answer in Chat" has its buttons
   on one line under the title. An opened row has only the Reply in its detail.

**C. Mouse**
4. The same button is a small "↩" at the end of the head line (Work, To do and PRs), in the line's flow: quiet at rest,
   lit when the row is hovered, the cursor's or focused. Nothing floats, so nothing is covered.
