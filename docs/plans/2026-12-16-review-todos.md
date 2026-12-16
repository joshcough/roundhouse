# New comments on my MRs and PRs become to-dos, with a count on the tab (story #178)

Story: joshcough/roundhouse#178, all criteria. PR body: `Part of #178`, then `Closes #178` once `stories check` passes.

## The ask, word for word

Review comments on his merge requests reach him only through a busy chat channel, so he misses them. The bridge already
polls his changes; it should tell him, plainly and at a glance.

- AC1: The Changes watcher spots a new comment by someone else on one of his open MRs or PRs within 5 minutes, on GitHub and GitLab
- AC2: Each one becomes a to-do in a new Reviews kind: who said what, on which MR, with a link straight to the comment
- AC3: The PRs tab shows a red count of open Reviews to-dos, seen from any tab, and it drops when one is handled
- AC4: A Reviews to-do closes by itself when he replies or the thread is resolved, or by hand
- AC5: His own comments and bots never make a to-do
- AC6: Works at phone and tablet width; a separate UI reviewer signs off

## Design

### Where it runs (AC1)

`tools/watch-changes.mjs` today imports the Changes poll template, which runs one round and calls `process.exit`. It
changes to: run the template as a child (`spawnSync(node, [TEMPLATE, ...pollArgs])`, its stdout and stderr passed
through, same environment), and when that round exits 0, run one **review pass** (`tools/review-comments.mjs`, new) in
the same watcher run. A failed round (exit 1) skips the review pass and exits 1 as before. So a comment is seen on the
same 5-minute pass that sees the change's `updatedAt` move (the watcher's interval is 300 s; WATCHER_TABLE unchanged).

The review pass:

1. Reads the bridge's change rows (`<bridge> --change-list --json`, the rows the round just wrote): his own (`role`
   mine, absent = mine) that are `draft` or `open`, with a url. The bridge's filters (ignored repos, age) already
   applied when they were written, so an ignored repo is never read.
2. Picks the changes to read: those whose `updated` differs from the review cache's `at` for that change, plus every
   change that has an open Reviews row in the cache (a resolved thread may not move `updatedAt`), at most 20 a pass,
   the longest-unread first. Nothing picked: no forge call at all.
3. Reads their comments:
   - **GitHub: ONE `gh api graphql` call a pass** for all picked pull requests, aliased (`p0`..`p19`), owner, repo
     and number as GraphQL variables, never in the query text: owner and repo with `-f` (always a string), only the
     number with `-F` (`-F` turns an owner or repo named `123` or `true` into a number or a boolean, and the query
     is refused). Each asks `comments(last: 50)`,
     `reviews(last: 30)` and `reviewThreads(last: 50) { isResolved path comments(last: 20) }`, each comment with
     `id url body createdAt author { login __typename }`, plus `viewer { login }` (his login, free). About 1 point a
     pull request. A rate-limit answer (`tools/github-limit.mjs` `isRateLimited`) is thrown so the pass waits like
     every GitHub watcher (`WATCHER-WAIT`, the limit file). **A partial answer is read, not thrown away**: when one
     alias fails (a repo he lost access to, one deleted or moved) GitHub still answers `data` for the others plus
     `errors`, and `gh` prints that body on stdout and exits 1. So the body is parsed whatever the exit code: an alias
     with a pull request is read; an alias that is null keeps its cache rows (below) and is not picked again until
     its `updated` moves or 1 hour has passed. No `data` at all and not a rate limit (login gone, a refused query):
     the pass fails (exit 1, last stderr line `changes: review comments: <reason>`), so the Watchers line shows it
     instead of the Reviews kind going quiet for good.
   - **GitLab**: `glab api projects/<group%2Frepo>/merge_requests/<iid>/discussions?per_page=100&page=<n>` per picked
     MR (`--hostname` from the url, argument list, no shell), and his username from `glab api user` once, kept in the
     cache. **Every page is read**: GitLab lists discussions oldest first and every system note (a push, a label, an
     approval) is a discussion of its own, so on a busy MR the new comments are past the first 100 and one page would
     never see them (the template reads one page only for a count; that is not enough here). Pages 1, 2, ... until a
     page has fewer than 100, at most 10 pages; an MR still full at page 10 counts as not read (it keeps its rows) and
     says so once on stderr. `glab api user` failing, or every picked MR failing, fails the pass like GitHub's "no
     data" above. GitLab has no shared hourly budget here; the cap of 20 bounds a pass.
4. Works out the open review items (pure function `openReviews`, below) and sends them as one to-do sync
   (`<bridge> --todo-sync-file`, `source: "review"`).
5. Saves the cache `<state>/review-comments-cache.json` (mode 600): `{since, me, changes: {<change id>: {at, rows}}}`.

**History.** `since` is set on the first pass (now). A comment created before `since` never makes a to-do, so turning
this on does not flood him with every old comment. A change first seen later is read in full, but its comments older
than `since` still count as history.

**A change that could not be read** (one failed call, a cap left it out) keeps the rows it had in the cache, so a
failure never reads as "all answered". A change that is no longer his open one (merged, closed, gone from the bridge's
list) is dropped from the cache: its rows are not sent, so the sync closes them.

### The open rule (AC4, AC5)

Every comment is normalised to `{id, author, bot, at, body, url, path?, thread, resolvable, resolved}`:

- GitHub: a conversation comment and a review's body (not empty) are top-level, not resolvable. A review thread's
  comments share the thread; resolvable, `resolved = isResolved`.
- GitLab: a discussion's notes share the discussion; `system` notes are skipped; resolvable and resolved from the note.
  A note's link is the MR's `web_url` + `#note_<id>`.

A comment makes an open to-do when all hold:

- its author is not him (case-insensitive) and not a bot (AC5). Bot: GitHub `__typename == "Bot"` or a login ending
  `[bot]`; GitLab `author.bot == true` when sent, or a username `project_<n>_bot…` / `group_<n>_bot…` (GitLab's own
  bot users), or one ending `[bot]`, `-bot` or `_bot`;
- it is at or after `since`;
- not answered: in a resolvable thread, the thread is not resolved and he wrote nothing in that thread after it; a
  top-level comment (and a GitLab note in a non-resolvable discussion), he wrote nothing top-level, and nothing in
  that discussion, after it (AC4 "when he replies").

### The to-do (AC2)

`bridge/todos.mjs` gets a fifth source, `review`, an external row like issue, plan and ci:

- `ext`: `review:<github|gitlab>:<change id>:<comment id>` (TODO_EXT_RX takes `review`).
- `kind`: for-you (his move), `tag`: "Review", the To do lane's From chips get **Reviews**.
- `title`: `<author> on <change id>: <the comment's first line>` (300 max), e.g. `alice on app#5: Can we rename this?`.
- `detail`: the whole comment (2 KB), then `On <path>` for a line comment, then the change's title.
- `url`: the comment's own link. `repo`: the change's `owner/repo` (or `group/sub/repo`), from its url.
- `change`: the Changes row id (new optional sync field, checked by the change id's shape), served on the row.
- Sync semantics for `review`: the whole source is covered every sync: an open review row the file leaves out is
  ticked (doneBy "source", note "answered or resolved"), whatever its repo (`repos` lists the rows' repos, may be empty
  for this source only). Bounds: 200 rows a sync; more than 100 open: the newest 100 go.
- **By hand** (AC4): the row's action is **Done** (the existing dismiss; Undo brings it back). The dismiss signature
  of a review row is its `ext` alone (`todoSourceSig`), not title + url + event as for the other sources: the title
  holds the comment's first line, so with the shared signature an edit of a handled comment would reopen it, against
  "An edited comment: not new" below. A unit test: dismiss, sync the same ext with another title → still done. `todoActions` serves
  `dismiss` for it; the board labels dismiss on a review row "Done" with the title "Mark this comment handled".

### The count (AC3)

- `todosView` `counts.reviews`: the open review rows; `counts.reviewsBy`: `{<change id>: n}`. Served on GET /v1/todos
  (tests/contract/served.json regenerated by its test).
- Board (`board/`): the PRs/MRs lane chip in the lane bar carries a red badge with the number while `counts.reviews`
  > 0, whether that lane is on screen or not, with `aria-label`/`title` "N review comments to answer". Red
  (`bad-fill` #C23B48, white text, a deviation from the style guide's gold badge: the criterion asks for red; it is
  never colour alone: a number and words). It drops on the next todos round after a tick, a dismiss (the board
  applies its own dismiss at once) or a sync.
- In the PRs/MRs lane, a change with open review rows shows a chip "N comments to answer": a Secondary `.chip`
  (`panel2` fill, `grid` border) with its words in `bad`, like the lane's orange `look` chips, NOT a `bad-fill` chip
  (the style guide keeps a red fill off a row at rest: a red tappable chip on a row reads as Destructive; the status
  colour with its words is the guide's way). Only the lane-bar badge above is `bad-fill`. A tap opens the To do
  lane on the Reviews chip. So the count leads somewhere a first-time user can follow.
- Swift (`swift/Sources/BridgeChat/TodosStore.swift`): decodes source `review` (not "unknown"), so the app's own list
  draws the row with its tag and link. No other native work.

## Done-test

- AC1: `tests/review-todos.test.mjs` "bridge: a new comment on his open PR becomes a Reviews to-do on the next pass
  (GitHub)" and "(GitLab)": a throwaway bridge, the Changes watcher, a fake gh / glab; pass 1 no comment, pass 2 a
  comment → the row exists after that one pass; one `gh api graphql` call that pass; an unchanged pass makes no
  graphql call.
- AC2: the same tests check title (author, change id, text), url (the comment's link), tag Review, From chip Reviews
  (board spec).
- AC3: `board/test` spec: badge shown with the count on the PRs/MRs chip whether the lane is on or not, absent at 0;
  todos unit test of `counts.reviews` / `reviewsBy`; screenshots at 390 and 1194, Default and Huge.
- AC4: unit tests of `openReviews` (his reply in the thread, resolved thread, his later top-level comment) and the
  bridge test: next pass with his reply → row done by source; dismiss by hand → stays done on the next sync.
- AC5: unit tests: his own comment, a `[bot]` login, a `Bot` typename, a GitLab bot user, a system note: no row.
- AC6: UI reviewer (fresh, Fable) walks it on a throwaway bridge with made-up data, GitHub and GitLab, at 390 and
  1194 px, Default and Huge; screenshots under the scratch folder named in the proof.

## Sweep list

Bridge (todos.mjs, server sync route, cli `--todo-sync-file` passes `change`), tools (watch-changes, review-comments),
board (Todo types, TodosHelpers chips and tags, RowActions label, Board lane bar badge, ChangesPanel chip, CSS),
Swift TodosStore decode, docs (docs/github-budget.md Changes line, the to-do sources doc lines in todos.mjs header),
changelog.d/review-todos.md. Not: watchers.mjs (no new setting), the template's own rows.

## Steps

1. judgment: `tools/review-comments.mjs` (normalise, `openReviews`, the pass) with unit tests.
2. mechanical: todos.mjs source `review` (ext, tag, sync coverage, `change`, counts), server/cli pass-through, tests.
3. judgment: watch-changes.mjs runs the template as a child then the review pass; bridge tests with fake gh/glab.
4. judgment: board: badge, Reviews chip, tag, Done label, Changes chip; spec tests; Swift decode.
5. UI review, docs, changelog.

## Questions (each with the default used)

- A setting to turn it off? Default: none; it is part of the Changes watcher. Dismiss hides one.
- Comments on review-requested or watched changes? Default: no, only his own open ones (the story says "his").
- An edited comment? Default: not new (its id is the key); a dismissed one stays dismissed.

## Plan review

Reviewed against the code on this branch (2026-12-16). Five findings, each fixed in the design above.

1. **GitLab: one page of discussions misses new comments on a busy MR.** Discussions come oldest first and each
   system note is its own discussion, so past 100 the newest comments are on page 2 and never become to-dos (AC1).
   Changed: read every page (cap 10; over the cap = not read, rows kept).
2. **GitHub: one unreadable pull request stops every read, silently.** `gh api graphql` exits 1 on a partial answer
   (one alias NOT_FOUND / FORBIDDEN) and "any other failure keeps the rows" then throws the good aliases away, every
   pass, with nothing on the Watchers line. Changed: parse the body whatever the exit code, per-alias null = that
   change not read (and not re-picked each pass); no data at all fails the pass with a reason.
3. **A handled comment that is edited comes back.** The shared dismiss signature holds the title, which holds the
   comment's first line; the plan's own default says an edit is not new. Changed: a review row's signature is its ext.
4. **`-F` for owner and repo.** `gh` types `-F` values: an all-digit (or `true`/`false`/`null`) owner or repo name
   stops being a String and the whole query is refused every pass. Changed: `-f` for owner and repo, `-F` for the
   number only.
5. **The lane's red chip had no reason and reads as Destructive.** Changed: a Secondary chip with `bad` words; the
   `bad-fill` deviation stays only on the lane-bar badge, where its reason is given.

Not raised:

- Cost: about 0.5 to 1 point a pull request (53 connection requests each), a full pass of 20 about 11; a change with
  an open or handled-but-unanswered comment is re-read every pass (at most ~130 points an hour): fine.
- Windows (`comments(last: 50)`, `reviewThreads(last: 50)`, 20 a thread): a pull request with more than 50 threads
  loses the oldest; rare, accepted.
- AC1's 5 minutes: the pass after the forge's list shows the new `updatedAt` (GitHub's search index can lag a pass).
- Template as a child: its exit code, last stderr line and rate-limit words still reach bridge/watchers.mjs.
- `since`, the cache keeping rows of an unread change, merged or closed changes closing their rows.
- The open rule, the bot rule (a null author is nobody: no row), GitLab note links, node ids in `ext`.
- Whole-source sync with empty `repos`, the 100-row bound, `change` on the row, `counts.reviews` / `reviewsBy`.
- Source-done status words for a review row (the code on the branch already says "Answered", not "Issue closed").
- The lane-bar badge: `bad-fill` with white text, a number and words; shown whether the lane is on or not.
- Shell safety: argument lists only; forge text goes into the JSON file. No names of people, companies or products.

