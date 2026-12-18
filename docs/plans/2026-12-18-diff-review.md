# Diff review: a worker's changes on the board and phone, with comments (story #322)

The one thing that still sends the owner back to the Mac: reading what a worker changed. An opened Work row and an
opened MRs row get a **Changes** button: the changed files with +/- counts, a file's unified diff, comments on a line or
a file, and Send, which puts them in chat as one message. Git only (the worktree or branch on this Mac); no forge call.

The template is story #306, Show output: a read-only route read only on a tap (`bridge/agent-output.mjs`, the handler
in `bridge/server.mjs`, `Bridge.Types.AgentOutput`, `OutputShow` in `Board.purs`, `AgentOutputSpec.purs`). Copy its
shape end to end; the differences are below.

## (a) Bridge: `bridge/diff.mjs` and `GET /v1/diff`

**Module.** New `bridge/diff.mjs`: imports `node:fs`, `node:path`, `node:child_process` (execFile), `./redact.mjs`,
`./worktrees.mjs` (worktreeList). Pure parts exported for tests (`secretPath`, `parseNumstat`, `capFile`, `diffQuery`
checks, `pickBase`, `repoMatches`); the git runner is injected (`{git}` option), so most tests need no repo.

**Route.** One exact route, `GET /v1/diff`, query only:
- `agent=<Work row id>` or `change=<MRs row id>` (exactly one), and optionally `file=<path>`.
- No `file`: the list. With `file`: that file's diff.
- Why one exact route and not `/v1/agents/<id>/diff`: a change id holds `/`, `#`, `!` (`CHANGE_ID`), which do not fit
  a path segment; an exact route is one line in every list. The relay's query rule is `[A-Za-z0-9._~%&=+:,-]*`, so
  the board percent-encodes every other byte (also `!'()*`, which `encodeURIComponent` leaves): one pure
  `diffQuery` helper in the board, tested.
- Auth: added to `BOARD_ROUTES` and `APP_BOARD_ROUTES` (bridge/board.mjs; a test pins their equality), so the keyed
  board, the app's board and the relay rpc (whose list is `appBoardRouteOk`) all reach it. Same gate as the output
  route; read-only; no actor rule. Rate: 60 a minute (`rateGate`), one git run at a time per request.

**Which folder.**
- Work row (`agents.json`: `worktree`, `branch`, `repo`, `change`; bridge/agents.mjs `AGENT_LINK_KEYS`):
  1. `worktree` set and still a folder: diff the **working tree** there (uncommitted and untracked work included).
  2. else `branch` (+ `repo`): find the repo (below), diff the **branch** (committed only; the answer says so).
  3. neither: 404 "This row has no worktree or branch."
- MRs row (`changes.json`: `repo` forge path, `source`, `target`): find the repo, diff `origin/<source>` (else the
  local `<source>`), committed only. The answer carries `asOf` (the head commit's time): the bridge does not fetch.
  - Only a `draft` or `open` row (a merged one's branch is gone, or its merge-base is its own head: an empty list that
    reads as "nothing changed"); any other state: 404 "This change has ended."
  - `source === target` is a fork's change (its main into main; `agentChangeFor` and `changesView` skip it the same
    way): `origin/<source>` is then our own target branch and the diff would be empty or wrong. 404 "This change comes
    from a fork: its branch is not on this Mac." The row has no head sha and no fork flag, so another fork branch whose
    name also exists on `origin` cannot be told apart: accepted, and the facts line names the ref it read
    ("origin/x as of 14:02").
- A Work row's linked change is `agentChangeFor(row, changes)` (bridge/agents.mjs), not the raw `change` field: it
  already refuses two candidates and forks.
- Finding a repo: candidates are `reposOf` (tools/watch-worktrees.mjs: `live-repos.json`, the worktrees watcher's
  `repos` and `roots`) plus each git folder right under a `hook.json` root (the code folders). A candidate matches when
  `git remote get-url origin` ends in `<repo>` or `<repo>.git` after `/` or `:`, or (a Work row's short `repo`) its
  folder name equals it. Two matches or none: 404 "Can't find this repo on this Mac." Never a guess.
  - The roots: the bridge has no reader for them today (only `tools/bridge-hook.mjs`, a hook script that cannot be
    imported, and its default is `~/work`). Read `roots` from `<state>/hook.json` when it has them; when it has none,
    use the parent folders of the repos `reposOf` found (what `reposOf` itself does). Never the hook's `~/work` default.
  - `reposOf` and `worktreeList` run git with `spawnSync` (one `rev-parse` per repo): on every tap that stops the whole
    bridge for as long as the repos take. The candidate list (main path, origin url, folder name) is kept for 60 s in
    memory; only the diff calls below run per request, and those are async.

**Base.** `git merge-base <head> origin/<base>`, where `<base>` is the MRs row's `target`; for a Work row its linked
change's target, else `origin/HEAD`'s branch, else `main`, else `master`. No merge-base: 404 with a plain line.

**Git calls** (execFile, argument lists, never a shell; `-C <folder>`; `--no-ext-diff --no-textconv -c core.quotepath=off`;
env `GIT_TERMINAL_PROMPT=0`, `GIT_OPTIONAL_LOCKS=0`; 10 s timeout; `maxBuffer` 4 MB; every path after `--`):
- list, worktree: `diff --numstat -z -M <base>` plus `ls-files --others --exclude-standard -z` (untracked: counted by
  reading at most the per-file byte cap, `lstat`, never through a symlink).
- list, branch: `diff --numstat -z -M <base> <ref>`.
- file: `diff -M -U3 <base> [<ref>] -- <old path> <path>`; untracked: `diff --no-index -- /dev/null <path>` (exit 1 is
  its normal answer).
- Untracked files are bounded: a path ending in `/` (a nested repo) or not a regular file is skipped; lines are counted
  only for the untracked files among the 300 served, each read up to the per-file byte cap. Past that an untracked
  file counts in `total.files` only and the list carries `partial: true` (the facts line says "at least +340"). Without
  this a worker's un-ignored build folder (10,000 files) is read whole on one tap.
- A git call that times out or passes `maxBuffer` is not a 500: the list answers 413 "Too many changes to list here."
  (with what numstat gave, if it finished); a file answers `{tooBig: true, added, removed}` from its numstat row.

**Output.**
- list: `{target: {kind: "agent"|"change", id, label}, mode: "worktree"|"branch", branch, base, baseSha, headSha, asOf,
  files: [{path, old?, added, removed, binary, status: "added"|"deleted"|"renamed"|"changed", untracked?, hidden?,
  tooBig?}], total: {files, added, removed}, more: n}`.
- file: `{path, old?, added, removed, binary, lines: [{k: "h"|"c"|"a"|"r", o?, n?, t}], tooBig?, hidden?}`: hunk
  header, context, added, removed, with old and new line numbers. Parsed on the bridge so the board draws rows, not text.

**Size caps** (constants in diff.mjs; AC4):
- list: 300 files served, sorted by path; `more` is how many were left out; `total` always counts all of them.
- a file: over 2,000 changed lines (from numstat, so no diff is run), over 200 KB of diff, or binary:
  `{tooBig: true, added, removed}` (binary: `{binary: true}`), no `lines`. A line over 2,000 characters is cut with "…".
- whole answer: the relay carries 96 pieces of 2,400 base64 characters = 172,800 bytes **after deflate**
  (`RPC_MAX_CHUNKS`, `RPC_CHUNK`; a diff answer is not a picture, so it never gets the long cap). 200 KB of diff that
  does not compress (hashes, base64, minified text) passes that, and the server then answers 413 "too large to send
  through the relay": the phone fails where the Mac shows it. So the bridge checks the real thing, not a guess: after
  building a file answer, `zlib.deflateRawSync(json).length > RELAY_FIT` (150,000 bytes, a constant in diff.mjs, tested
  against `RPC_CHUNK * RPC_MAX_CHUNKS * 3 / 4`) turns it into `{tooBig: true, added, removed}` for every client (one
  behaviour on the Mac and the phone). The list is held the same way: files are dropped from the end into `more`
  until it fits. Test: an answer of 190 KB of random text is `tooBig`; a capped answer always gives
  `rpcReplies(...) !== null`.

**Secrets** (AC4). `secretPath(path)` on the bridge, by base name and folder, case-insensitive: `.env`, `.env.*`
(not `.env.example`, `.env.sample`, `.env.template`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`,
`*.mobileprovision`, `id_rsa*`, `id_dsa*`, `id_ecdsa*`, `id_ed25519*`, `credentials*`, `secrets*`, `secret.*`, `.npmrc`,
`.netrc`, `.pypirc`, `*.tfvars`, `*.tfstate`, anything under `.ssh/`, `.aws/`, `.gnupg/`. The three name rules
(`credentials*`, `secrets*`, `secret.*`) do not hide source code: a file ending `.sh`, `.mjs`, `.js`, `.ts`, `.purs`,
`.swift`, `.kt`, `.py`, `.rb`, `.go`, `.rs`, `.md` is shown (this repo's own `app/tools/secrets.sh` would otherwise never
be reviewable; `redactSecrets` still runs on its lines). Test: `app/tools/secrets.sh` shown, `secrets.json` and
`config/credentials.yml` hidden. Decision: **listed as
hidden**, not omitted: `{path, hidden: true}` with no counts, so the reviewer knows the worker touched it. A `file=`
request for one answers 403 and git is never run on it (an old or new name that matches hides a rename too). Second
guard: every served line goes through `redactSecrets` (bridge/redact.mjs), as the output route does.

**Safety.**
- The folder: its real path must be a worktree that `git worktree list` of a candidate repo names, or lie under a
  `hook.json` root; else 404. The row's stored path is never trusted alone.
- `file` must equal a path in the list just computed (so no `..`, no absolute path, no option, nothing outside the
  change); refs are the row's own, checked against `^[A-Za-z0-9_][A-Za-z0-9._/-]{0,199}$` and passed after the options.
- Nothing is written, fetched, checked out or stored; no git lock is taken.

## (b) Board

- **Types** `board/src/Bridge/Types/Diff.purs`: `DiffList`, `DiffFile`, `DiffLine`, decoders, `DiffView` (Loading /
  Shown / Failed, as `OutputView`).
- **API** `MonadBridge.purs`: `diffList :: Target -> m (Either ApiError Json)`, `diffFile :: Target -> String -> m ...`
  (GET `../v1/diff?...` built by `DiffHelpers.diffQuery`). `MockBridge` already answers by path: no change.
- **Button.** `Changes` chip in the opened details:
  - Work row (`AgentsPanel.purs`, beside the Output section): shown when the row has a `worktree` or a `branch`.
  - MRs row (`ChangesPanel.purs`): an MRs row has **no opened state** (`row c` always draws every line; there is no
    toggle, only the keyboard cursor). So the chip is on every row that can answer: in the row's own lines above
    `fixLine`, shown when `state` is `draft` or `open`, it has a `source`, and `source /= target` (the bridge's own
    rules above). The AC's "opened MRs row" is met by the row as it is always drawn; do not add an open/close state.
  - Nothing is read before the tap.
- **View.** New `board/src/Component/DiffPanel.purs`, a sheet (`sheet` / `sheet-body`, `role="dialog"`, as
  `WatcherCard.sheet`): full screen at phone width, a centered panel on a wide window. Two steps in one sheet:
  1. Files: title ("Changes: <worker label>" or "Changes: PR #12 <title>"), one line of facts ("12 files · +340 −58 ·
     against main · uncommitted work included" or "as of 14:02, last fetch"), then one row per file: path (the folder
     dim, the name plain, middle-cut when long), `+12 −3` (colour **and** the signs), a comment count when it has any.
     Hidden: "not shown: may hold secrets". Too big / binary: the counts and "too big to show" / "binary". "and 40
     more files" when `more > 0`. No files: "Nothing differs from main." (not a blank sheet, not an error).
  2. A file: Back, the path, the diff, "Comment on this file". Each line: old and new numbers (hidden under 480 px,
     where only the new number shows), a `+` / `−` / space gutter, the text in mono 12/16.
- **Wrap, not sideways scroll** (decision): long lines wrap (`white-space: pre-wrap; overflow-wrap: anywhere`) with
  a hanging indent under the gutter. A sideways-scrolling block fights the lane swipe on a phone and hides the end of
  every long line. A "Wrap" chip turns it off on a wide window only (a device pref, `Utils.Prefs`).
- **Comments.** Tapping a line (44 px under a finger: the whole row is the target) opens a small box under it with
  Save and Cancel; a saved comment draws under its line with Edit and Delete. The sheet's foot holds "Send 3 comments"
  (Primary) and "Discard" (Secondary, asks first), on both steps. After Send: "Sent to Claude", the sheet stays.
- **Pure helpers** `board/src/Component/DiffHelpers.purs`: `diffQuery`, `factsLine`, `fileWords`, `pathParts`,
  `commentKey`, `addComment` / `editComment` / `dropComment`, `reviewMessage`, `sendLabel`. Tests in
  `board/test/Test/DiffSpec.purs` (added to `board/test/Main.purs`).
- **State** in `Board.purs`: `diff :: Maybe { target, list :: DiffView, file :: Maybe { path, view }, drafts }`;
  actions `DiffOpen Target`, `DiffFile String`, `DiffBack`, `DiffClose`, `DiffComment…`, `DiffSend`, `DiffDiscard`.
- **CSS** `board/static/board.css`: `.diff-sheet`, `.diff-files`, `.diff-line` (`.a` on the `ok` token at low
  alpha, `.r` on `bad`), tokens from the style guide only; Default and Huge text sizes both hold.

## (c) Comments and the message

- **Model**: `{ file, line :: Maybe { n :: Int, side :: "new"|"old" }, quote :: String, text }`. A removed line is
  `side: "old"` with its old number. `quote` is the line's text, cut to 120 characters. At most 50 comments, 1,000
  characters each. Those two caps do not keep the message under `BOARD_TEXT_MAX` (20,000: 50 x 1,000 is 50,000, and the
  bridge answers 400 for the whole send), so the limit that counts is the built message: Save is refused when
  `String.length (reviewMessage ...)` with the new comment would pass 19,000, with "Send these comments first" under
  the box (`sendLabel` / a `canAdd` helper, tested with 19 comments of 1,000 characters).
- **Kept where** (decision): on the board only, never on the bridge. In memory per target, and mirrored to one device
  pref (`Utils.Prefs`, a per-bridge key `diffDrafts`, added to `BRIDGE_KEYS`) so an app sent to the background and
  reloaded does not lose typed comments. Cleared on Send and Discard. No new route, no new file on the Mac.
- **The message** (one `POST /v1/terminal`, plain text, built by `reviewMessage`):

```
Review of worker "diff-review" (branch diff-review), 3 comments:
- bridge/diff.mjs:42: why is this sync?
  > +  const out = execFileSync("git", args)
- bridge/diff.mjs:17 (removed line): keep this check
  > -  if (!ok) return null
- board/src/Component/DiffPanel.purs (file): split the list from the file view
```

  For an MRs row the first line is `Review of PR #12 "Title" (owner/repo, branch x), 1 comment:` ("MR !12" on GitLab,
  from the board's code-host word). Comments sorted by file, then line. A failed send keeps the comments and says
  "Not sent" with Try again (the `fixError` pattern).

## (d) Phone and the native app: the sweep

The board is the feature; the shells only pass the call. Every list that must gain `GET /v1/diff`:

| Where | What | Held by |
|---|---|---|
| `bridge/board.mjs` | `BOARD_ROUTES`, `APP_BOARD_ROUTES` | `tests/board.test.mjs`, `tests/board-app.test.mjs` |
| `bridge/phonerelay.mjs` | nothing: `rpcCheck` uses `appBoardRouteOk`; check the query passes `RPC_QUERY_RE` | `tests/phone-relay.test.mjs` |
| `board/src/Bridge/Link.js` | `ROUTES` (browser paired by address, Android) | `tests/fixtures/parity/app-board-routes.json` |
| `swift/Sources/BridgeChat/BoardRelay.swift` | `routes` (the iOS / Mac app) | `swift/Tests/BridgeChatTests/BoardRelayTests.swift`, same fixture |
| `tests/fixtures/parity/app-board-routes.json` | rows: allowed `GET /v1/diff?agent=w1`, `...&file=a%2Fb.mjs`; refused `POST /v1/diff` | both halves |
| `tests/relay-parity.test.mjs` | reads every `../v1/...` the board fetches: must find the route reachable | itself |
| `swift/Sources/BridgeChat/StubBridge.swift` | demo mode: answer a canned list and one file, so the button is not dead with no Mac | `DemoBridgeTests.swift` |
| `swift/Sources/BridgeChat/BoardDevicePrefs.swift` | `bridgeKeys` gains `diffDrafts` (the Swift twin of `BRIDGE_KEYS`; without it the app keeps the drafts as one device-wide value shared by every bridge, under its 16 KB value cap); the Wrap pref goes in `DEVICE_KEYS` | `tests/board-prefs.test.mjs` (pins the two lists equal, and every key to one kind) |
| `android/web/shell.js` | nothing expected (it rides `Link.js`); confirm by grep | n/a |
| `docs/architecture.md` (HTTP API table), `docs/app.md` if it lists routes | one line | n/a |

`app/vendor/*` and `bridge/board/` are built on main: never committed here (`node tools/built-files.mjs --restore`).
The app needs a new build to carry the Swift list; until then its board gets "the app's board may not do this", so the
board shows "Update the app to see changes here" for that refusal (code `app-board`) instead of a bare failure.

Phone layout (390 px): the sheet is full screen, the foot bar sticks above the home indicator (safe-area inset), file
rows are at least 44 px, the diff wraps, no sideways scroll anywhere on the page (the `--focus` rule).

## (e) Done-test per AC

| AC | Proof |
|---|---|
| AC1 list with counts, worktree or branch against base | `tests/diff.test.mjs`: a temp repo with a base commit, a committed change, an uncommitted edit, an untracked file, a rename, a binary: list and counts for the worktree and for the branch; merge-base against `origin/<base>`. `DiffSpec.purs`: the Changes button on an opened Work row (none when closed or with no worktree and no branch) and on an MRs row (always drawn; none when merged, closed, with no source, or a fork's `source == target`); one GET on the tap. `tests/diff.test.mjs` also: a merged row and a fork row answer 404 with their lines; a repo with no worktrees is found through the roots |
| AC2 unified diff, phone width, web and app | `tests/diff.test.mjs`: lines with kinds and numbers. `DiffSpec.purs`: the file view from a mock answer. `board/tools/shots.mjs <port> --diff <dir>`: 390 touch and 1194, Default and Huge, fails on sideways scroll or a target under 44 px. App: `BoardRelayTests` passes the route; a picture of the built app is not_done unless a device or silent simulator is allowed |
| AC3 line and file comments, one message | `DiffSpec.purs`: add, edit, delete; `reviewMessage` for a worker and for a PR, a line, a removed line and a file; Send posts once to `../v1/terminal`; a failed send keeps the comments |
| AC4 too big says so; secrets never shown | `tests/diff.test.mjs`: 2,001 changed lines and a 300 KB line answer `tooBig` with counts and run no file diff; 301 files give `more: 1`; `.env`, `x.pem`, `config/credentials.json`, a rename to `.env`: `hidden`, a `file=` request is 403, and the git runner was never called with that path; `.env.example` and `app/tools/secrets.sh` are shown. 190 KB of text that does not compress is `tooBig`, and every capped answer fits the relay; 400 untracked files read at most 300; a git timeout is `tooBig` / 413, not 500 |
| AC5 tests and screenshot | The files above plus the route's gate in `tests/board-app.test.mjs` (keyed board, app's board, no key: 401/403; traversal and unknown ids: 404). PNGs at 390 and 1194 (iPad) attached to the PR |

## (f) Questions (defaults taken unless the owner says otherwise)

1. MRs row: fetch before diffing? Default **no** (the bridge makes no network git call); the view says "as of <time>".
2. A branch with no folder on this Mac (someone else's MR): default "Can't find this repo on this Mac", no forge call.
3. Comments also posted to the PR on the forge? Default **no**: chat only, as the story says.
4. Syntax colouring: default **no** in this story (added / removed only).

## Build steps

Tests run one file at a time through `claude/tools/light.sh`: `node --test tests/<file>`; the board:
`npm test` in `board/` (spago test). Never the whole suite in a loop.

1. (judgment) `bridge/diff.mjs`: `secretPath`, `parseNumstat`, `parseDiff`, caps, `pickBase`, `repoMatches`, the two
   entry points `diffList(target, deps)` and `diffFile(target, path, deps)`. Test: `tests/diff.test.mjs`.
2. (judgment) `bridge/server.mjs`: the `GET /v1/diff` handler (row lookup as the output route does, including the
   archive; rate gate; plain error lines). `bridge/board.mjs`: the two route sets. Tests: `tests/board.test.mjs`,
   `tests/board-app.test.mjs`, a relay-fit case in `tests/phone-relay.test.mjs`.
3. (mechanical) The sweep of (d): `Link.js`, `BoardRelay.swift`, the parity fixture, `StubBridge.swift`. Tests:
   `tests/relay-parity.test.mjs`, `tests/app-relay.test.mjs`, `swift test --filter BoardRelayTests` and
   `--filter DemoBridgeTests`.
4. (mechanical) `Bridge/Types/Diff.purs`, `MonadBridge.purs` (`diffList`, `diffFile`), `Action.purs`.
5. (judgment) `DiffHelpers.purs` and `DiffSpec.purs` first (message format, query encoding, comment edits), then
   `DiffPanel.purs`, the buttons in `AgentsPanel.purs` and `ChangesPanel.purs`, the state and handlers in `Board.purs`,
   the `diffDrafts` pref (`Utils/Prefs.js` `BRIDGE_KEYS` **and** `BoardDevicePrefs.swift` `bridgeKeys`; test:
   `tests/board-prefs.test.mjs`), `board/static/board.css`.
6. (mechanical) `board/tools/seed.mjs`: a seeded Work row whose worktree is a temp repo made by `dev.mjs` (a text
   change, a long line, a too-big file, a `.env`), and an MRs row on it. `board/tools/shots.mjs --diff`.
7. (judgment) UI review: a throwaway bridge (`node board/tools/dev.mjs <port>`, never 8787 or 8788), the style guide,
   a separate reviewer walks it as a new user at 390 and 1194, Default and Huge; fix, then sign off.
8. (mechanical) `docs/architecture.md` route line, `changelog.d/diff-review.md`,
   `node tools/built-files.mjs --restore`, the PR with `Closes #322` and the two pictures.

Out of scope: approve / merge buttons, forge review comments, syntax colours, side-by-side view, staging or reverting.

## Plan review

Checked against the code on this branch (2026-12-18). Fixed in place above:

1. **MRs rows have no opened state.** `ChangesPanel.purs` draws every row whole; "the opened row" and the test "none
   when closed" could not be built. The chip is on every draft or open row with a source; no new toggle.
2. **A capped answer could still miss the relay.** The cap was 200 KB of diff; the relay holds 172,800 bytes after
   deflate, so text that does not compress got 413 on the phone only. The bridge now measures the deflated answer.
3. **50 comments of 1,000 characters is 50,000**, over `BOARD_TEXT_MAX` (20,000): the send would be refused whole. The
   limit is now the built message's length, checked on Save.
4. **`diffDrafts` needs the Swift list too.** `BoardDevicePrefs.bridgeKeys` twins `BRIDGE_KEYS`;
   `tests/board-prefs.test.mjs` fails without it, and the app would share drafts across bridges.
5. **Fork and ended MRs rows gave a wrong or empty diff** (`source === target`; a merged branch). Both now answer 404
   with a plain line and have no chip. The link from a Work row is `agentChangeFor`, not the raw field.
6. **"A hook.json root" is not readable by the bridge** and defaults to `~/work`; `reposOf` alone misses a repo with no
   worktrees. Roots are now defined, and the repo list is kept 60 s because `reposOf` runs git with `spawnSync`.
7. **Untracked files were read without a bound**, and a git timeout or full buffer had no answer: both would stall or
   500 on exactly the big case AC4 names. Bounded to the served files; failures answer `tooBig` / 413.
8. **`secrets*` / `credentials*` hid source code** (this repo's `app/tools/secrets.sh`). Code extensions are shown.

Not raised:
- The route lists (`BOARD_ROUTES`, `APP_BOARD_ROUTES`, `Link.js` `ROUTES`, `BoardRelay.routes`, the fixture) and the query rule are as the plan says; `%2F`, `%23`, `%21` pass `RPC_QUERY_RE` on all three sides.
- `tests/relay-parity.test.mjs` finds `"../v1/diff?..."` by its literal; `rateGate`, `worktreeList`, `redactSecrets`, `StubBridge.swift`, `shots.mjs`, `seed.mjs`, `light.sh` exist as named.
- The rpc path cap is 1,024 characters: a path of about 100 CJK characters (9 each when encoded) would be refused; too rare to design for.
- A fork branch whose name also exists on `origin` cannot be told from ours (the row has no head sha); noted in (a).
- The "Update the app" line for code `app-board` may never show (the bundled board ships with its Swift list); harmless.
- `MockBridge` "answers by path" was not checked beyond its existing use for the output route.
- `-M` numstat with `-z` gives a rename as three NUL fields; left to `parseNumstat`'s rename test.

