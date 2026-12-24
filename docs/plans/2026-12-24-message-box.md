# The message box shows formatting as you type (#527)

## Summary

- **Chosen: a small editor of our own**, one custom element (`<message-box>`) in the place of the `<textarea>`.
- What it holds is always the plain Markdown you typed. The look is only drawn over it, so what is sent cannot change.
- Bold, italic, code words, code blocks, bullets and numbers show as typed. Their marks hide when the caret is elsewhere.
- The browser still does the typing itself, so autocorrect, dictation and accents reach the box the normal way.
- Undo is the box's own: the first undo after a look appears gives the plain characters back.
- A paste of several lines offers one button: "Make it a code block".
- **Today's text box stays.** Settings > General > Message box turns the new one off, and the board goes back to it by
  itself on a page where the new one fails or cannot run.
- Off at first on touch devices and in the app: no real iPhone or iPad has run it. The tests drive headless Chromium.

## The choice

| | Own editor on contenteditable | Ready-made (Lexical, ProseMirror, CodeMirror 6) | Styled layer behind a plain text box |
|---|---|---|---|
| Look | Marks can hide, code is monospaced, bullets are bullets | The same | Every letter must keep its width: no monospaced code beside prose, no real bold, marks never hide |
| What is sent | The box's own text | Lexical and ProseMirror hold a tree and write Markdown back from it, which changes `*` to `-`, spacing, half-typed marks. CodeMirror holds the text | The box's own text |
| Size, licence | About 25 KB of source, ours | All MIT; three or more packages each, and the board has no npm run-time packages today | About 5 KB, ours |
| The build | One PureScript foreign module | Works with the bundler; CodeMirror adds style sheets at run time, which the board's CSP has to allow | One foreign module |
| iPhone dictation, autocorrect | The browser types, we read the result back and never redraw while text is being composed. The risk of the three we must watch | The most tested | Untouched |
| Undo | Our own history | Theirs | The browser's |
| Pasted pictures, drafts, replies | Same handlers: the element has `value`, `readOnly` and `input` events like a text box | Each needs an adapter | Untouched |
| Screen readers | A multi-line text field with its name; hidden marks are not read | The same | Untouched, but the look is not announced |

The layer is the safest and was close. It loses because it cannot show what was asked for: a code block with its columns
lined up inside a message. A ready-made editor loses on "the same Markdown as today", or (CodeMirror) on weight for five
kinds of look.

## How it works

- `board/src/Utils/MessageText.js`: the rules, no DOM. Text to lines and pieces (joined, they are the text again), and
  what Return, Backspace, a cut and "make it a code block" do. A mark is a look only where the chat would draw it
  (`Utils.Markdown`), except a fence with no partner yet: that stays plain characters while you type it.
- `board/src/Utils/MessageBox.js`: the element. One `div` per line. Plain typing is the browser's; Return, paste, cuts
  over lines, and undo go through the rules. Only lines whose look changed are redrawn, never during composition.
- Return inside a code block adds a line, also on a Mac where Return sends. Return on an empty last line leaves the
  block, and so do the arrow keys. Command-Return sends from anywhere. Shift-Return always adds a line.
