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
- On from the start everywhere. It began off on touch devices; on 2026-12-26 it was tried in the app's own web view on an
  iPad and an iPhone simulator with the system's keyboard (below), and turned on there too.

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

## On an iPad and an iPhone

What the app's web view does that a computer's browser does not, and what the box does about it. Checked with the keys on
the screen in `app/App/UITests/MessageBoxUITests.swift`, and as played edits in WebKit in `board/tools/message-box-webkit.mjs`.

- **A corrected word** comes as "replace this range". The browser does it, also when the word is alone on its line. A
  correction that is refused leaves the word selected, and the keyboard types its space over it: the word is lost. So the
  box refuses one only in code, and then takes the selection off the word.
- **In code** nothing is corrected, and the keyboard's curly quotes, long dash and dots are the plain characters. The
  capital it gives a line's first letter stays: a page can turn that off for a whole box, not for one line.
- **Undo** over the keyboard (also a shake, or three fingers) asks the browser for a step of its own. Return, a paste and
  a new look are the box's, so it was dead too early. The box has the browser make one step for each (`step`).
- **After a send** the keyboard went on from the old words: no capital, and the first word not corrected. The focus goes
  to a hidden text box and back in one go (`renew`); the keyboard stays up.
- **Dictated text** is written again as it is heard. Put in the place of a bullet's only words it took the bullet too;
  not any more. The system's own dictation key cannot be run in a simulator.
- **A tap** moves nothing: iOS puts the caret at a word's edge, so showing the marks there moved the lines under his
  finger. They show at the next key. A tap at the end of a line that ends in a bold word writes on after the mark.
