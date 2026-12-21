# Compact with a note: what Claude should keep (to-do #2064)

Compact on the board gets an optional note, passed on as Claude Code's `/compact <instructions>`. An empty note compacts
exactly as before.

## How the note reaches Claude

| Session | Route | Delivery | Note |
|---|---|---|---|
| The main Claude (a terminal session in tmux), the board's Compact | `POST /v1/session/compact` | `tmux send-keys -l "<text>"`, then `Enter` | yes, from the board's box |
| The main Claude without tmux | the same | none: no button, 409 | no |
| A bridge chat (an app's chat tab) | `POST /v1/sessions/:key/compact` | one argument of `claude -p --resume` | yes, in the route; no app screen asks for one yet |
| The setting "Compact when all work is finished", the warm auto-compact | none | as above | never |

Both use `execFile`/`spawn` with an argument list, so no shell reads the note. The board's road is the risky one,
because the text is typed into Claude's prompt box:

- A line break (or Esc, Tab, any control character) would press a key. `compactNote()` in bridge/compact.mjs folds
  every run of white space and control characters to one space.
- Return right after `\` makes a new line instead of sending; right after `@word` it picks a file from the menu; and
  tmux reads an argument that ends in `;` as the end of a command. So one space follows the note.
- The text always starts with `/compact `, so it is never a tmux flag, a claude flag, or another slash command.
- Whatever is on the screen takes the keys. A real try on a throwaway Claude showed it: a Claude dialog
  (/auto-mode-setup) was up after the note and Return went in, and nothing was compacted. How it came up is not known
  (it did not happen again offline). So with a note the bridge reads the pane (`promptBox()`): it types only at an empty
  prompt, and presses Return only once the prompt holds exactly the text. A plain `/compact` is sent as before.
- At most 500 characters after folding (Claude Code turns a long burst into a paste placeholder). Over that: 400 with a
  plain sentence, nothing typed. Not a string, or not JSON: 400. A body over 16 KB: 413.
- The log says how long the note was, never its words.

## Board

- `status.compact.noteMax` (500) says this bridge takes a note. Without it (an older bridge under an app's newer board)
  Compact runs at once as before, so a note is never silently dropped.
- Compact, in the Claude menu or as the plain button on the apps' board, opens a box in the menu's place: "What should
  Claude keep? (optional)", Cancel (Secondary) and Compact (Primary). The focus goes to the text box.
- Return is a new line, Cmd or Ctrl+Return compacts, Esc closes: the same as the plan's question box.
- A failed request leaves the box open with the note and the bridge's reason. Esc or a press outside keeps the draft;
  Cancel and a sent compact drop it.

## Tests

tests/compact.test.mjs, tests/bridge.test.mjs (chat route), board specs CompactHeaderSpec and Batch2Spec; then a fresh
reviewer at 1280 and 390 px on a throwaway bridge with a fake tmux.
