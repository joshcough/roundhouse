# Files from chat: what is left of story #277 (folders, the Mac app)

PR #279 shipped most of story #277: on the Mac a dropped file becomes its absolute path in the box (POST
/v1/board/paths, Finder's selection then Spotlight, keyed board only, never on the relay); on iPhone and iPad any file
is uploaded to `<state>/files`. Open: AC5 (files **or folders**, in a browser **and in the Mac app**) and AC8 (UI
review incl. the Mac app; the owner's one try).

## What is wrong today

1. **A dropped folder.** Chrome and WebKit put a folder in `dataTransfer.files` as a File with no type and a small
   size. `addShots` sends it to `locateFiles`; the bridge already accepts a folder (`looksLike`: a directory matches by
   name alone, tests/files.test.mjs). But when the lookup misses (Finder refused, Spotlight finds two `Plans`), the
   folder falls into `missed`, is "uploaded instead", and the chip shows "couldn't read that file": a folder can never
   be uploaded. The note even says it was uploaded. Same for a folder copied in Finder and pasted.
2. **The Mac app.** It is an iOS app on the Mac (`MacShell`, WKWebView) that loads the same keyed board
   (`native` is false there), so the drop takes the same code. Nobody has dropped a file into it yet.

## Changes

### Board: know a folder (board/src/Utils/Pictures.js)
- `droppedFiles` and `pastedFiles`: for each `DataTransferItem` of kind `file`, `webkitGetAsEntry()` (WebKit and
  Chrome both have it; read during the event, the only time it works). A directory's File goes into a module
  `WeakSet`. New export `fileIsFolder :: File -> Boolean` reads it. No entry API: false (as today).
- Order kept: `files` from `dataTransfer.files`, matched to items by index (both lists are in the same order; when the
  counts differ, nothing is marked).

### Board: folders are paths only (board/src/Component/Board.purs `addShots`)
- `docs0` keeps folders (they are not pictures). The lookup is asked as today.
- A folder never goes to the tray or `/v1/file`, anywhere:
  - the Mac, found: its path is typed like a file's (escaped by `terminalPath`), "Added the path of Plans".
  - the Mac, not found: left out; the note says "Couldn't find the folder Plans on this Mac." (+ the Finder hint
    when Finder was refused). Files missed beside it keep today's "uploaded instead" wording, counted without folders.
  - the app (iPhone/iPad, `native`) or the lookup refused: "A folder can't be sent: pick the files in it." No upload.
- The note text moves to one pure function `dropNote :: { found :: Array String, missedFiles :: Array {name,size},
  missedFolders :: Array String, finderRefused :: Boolean } -> String` (Board helpers module) so a spec covers each
  wording; `addShots` only gathers the lists. Wording follows nr/style-guide (plain, short, one line).

### Bridge
- No change. `/v1/board/paths` already takes a folder (name only, `size` ignored for a directory), keyed board only;
  `/v1/file` never sees a folder. The bridge still never reads a dropped path; it only stats candidates by name.

### The Mac app
- No code change planned. The walk below proves (or disproves) that WKWebView on the Mac hands the page the drop.
  If it does not, the fallback is a native `UIDropInteraction` on the shell that types `loadInPlaceFileRepresentation`
  URLs; that is a separate change and goes to not_done, not this PR.

## Security (unchanged rules, checked again)
- A path is text in his message; the bridge does not open, copy or upload what it names.
- The lookup runs only on the keyed board on the bridge's Mac (`BOARD_LOCAL_ROUTES`), refused for the app's board and
  over the relay (existing tests stay green).
- Uploads stay as #279 built them: `<state>/files`, 0700/0600, timestamp name, fixed extension table, 10 MB LAN /
  1 MB relay. Folders never upload, so no new size or traversal case.

## Tests (only what this touches; each through claude/tools/light.sh)
- `board/test/Test/ShotsSpec.purs`: `dropNote` for: one file found; two found; a folder found; a folder missed; a
  folder missed + a file uploaded; Finder refused hint; the app's folder line.
- `tests/files.test.mjs`: one more `fromSpotlight` case, a folder with two same-named candidates → null (so the board's
  "couldn't find the folder" path is reachable), plus the existing folder-by-selection case.
- `cd board && npm test` (spago test) for the spec; `node --test tests/files.test.mjs`.
- `node tools/built-files.mjs --restore` before committing; changelog `changelog.d/files-from-chat.md`.

## UI review (headless Chromium only)
- A throwaway bridge (`board/tools/dev.mjs` on its own port, never 8787/8788) with `BRIDGE_FINDER_CMD` and
  `BRIDGE_MDFIND_CMD` set to fake scripts, so no Finder prompt appears on this Mac and the walk can make a hit and a miss.
- The reviewer drops files through synthetic `DataTransfer` drops (a folder cannot be faked by a synthetic drop, so
  a test hook is not added; the folder wording is shown by the spec and by a real drop in my own walk if Chromium
  headless allows it, else listed in not_done).
- Widths 412 and 1280, Default and Huge text. Two rounds, then a confirmation pass, then `--merge-signoff`.

## Not done here (needs the owner's Mac or device)
- Dragging a real file and a folder from Finder into the Mac app and into Safari/Chrome (headless cannot drag from
  Finder); the first Finder Automation prompt is his click.
- AC8's one try with a PDF on iPhone/iPad.

## After the plan review (Fable, 2026-12-18)
- Taken: Spotlight may not name a folder by name alone. `looksLike` with fuzzy (Spotlight) now needs the modified time
  within 2 s for a folder too, when the board sent one; Finder's selection stays name-only (bridge/files.mjs + test).
- Taken: `/v1/board/paths` also answers `folders: [bool]` from the stat it already makes, so the board words a found
  folder ("Added the path of the folder Plans") even when the entry API said nothing (a paste).
- Taken: `droppedFiles` takes each File from its own item (`getAsFile()` beside `webkitGetAsEntry()`); `dataTransfer.files`
  only when there are no items. No index matching.
- Taken: the guard lives in `addFile`, the one caller of `/v1/file`: a marked folder is never posted; a file with no
  type whose bytes cannot be read gets "can't be read: if it is a folder, pick the files in it" (the paste backstop).
- Taken: `dropNote` gets `looked :: Boolean` (false: the app, or the lookup refused) and each missed file's `fits`, so
  every wording is pure and in the spec; more than 20 dropped keeps folders past the 20th as folders.
- Taken: the walk drops a real file and a real folder through CDP `Input.dispatchDragEvent` (headless Chromium).
- Not taken, the Mac app's native drop (`UIDropInteraction`): WKWebView's own content view takes a drop before any
  interaction on the web view, so taking it first means covering the page; that cannot be tried here (no drag from
  Finder headless, no running Mac app walk). The board path already works there if the page gets the drop: Finder's
  selection matches by name and size, not by the copy's time. AC5 stays open until the owner drags a file and a folder
  into the Mac app; the PR says "Part of #277".
- Not taken: `text/uri-list` (Chrome and Safari do not give file URLs); iPhone/iPad folder code beyond the wording.
