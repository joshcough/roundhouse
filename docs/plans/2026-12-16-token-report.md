# Token report and token switches (story #194)

Story: joshcough/roundhouse#194, all criteria (AC1-AC7), word for word in the story. The user's words: on a
pay-per-token account every part of the system costs money with no cap; before more people switch it on they need a
detailed breakdown of where tokens go, above all the OVERHEAD Roundhouse adds beyond plain terminal Claude Code, kept
apart from work they would do anyway, a switch for each costly part, and a README section with measured numbers.

## Done-test (proof per criterion)

| AC | Proof |
|---|---|
| AC1 | `tests/tokens-report.test.mjs`: a fixture projects folder (main session + workers + reviewers, two days) gives per-day and per-week tokens and cost split into exactly the six parts `main`, `workers`, `reviewers`, `watchers`, `hooks`, `skills`, summing to the total; screenshot of the Tokens tab |
| AC2 | same test: each part's `items` (which watcher line, which skill, which kind of job) with tokens, cost and share; `method` names what is measured and what is estimated; screenshot |
| AC3 | `tests/tokens-switches.test.mjs`: every switchable part has a switch with a `loses` sentence; the view draws it beside the part (PureScript test + screenshot) |
| AC4 | same test: POST /v1/tokens/switches writes `<state>/token-switches.json`; the next gate decision / wake row follows it with no restart (hook test spawning the real hook; bridge test for wake rows) |
| AC5 | test: the bridge reads only `<CLAUDE_CONFIG_DIR>/projects` or the projects folder its own hook reported; with neither it reads nothing (never `~/.claude` by default); a decoy `.credentials.json` / other folder beside it is never opened (fs spy) |
| AC6 | test: `overhead` and `baseline` totals; headline = overhead; coding workers and first-round code reviews are baseline; screenshot |
| AC7 | README "What it costs in tokens" rewritten from `node tools/token-report.mjs` on the folder `tests/helpers/token-fixture.mjs` writes (a generic fixture run), per feature per day and per wake, method, switches; docs-check passes |

## Model of the overhead (decided)

Each API call's cost (usage x price per model; prices in `bridge/token-prices.json`, same numbers as the improve
miner's signals.json) is assigned to exactly one part and item:

1. **Helpers** (subagents/agent-*.jsonl + meta.json). Role from `tools/helper-kind.mjs` (one classifier, shared with the
   gate): reviewer (code, plan, ui), planner, worker, helper. Kind of job for workers: build, fix, test, docs, research,
   other (description words). Parts: reviewers -> `reviewers`; planners, workers and helpers -> `workers`.
   Overhead: plan reviews, UI reviews, extra review rounds (a second+ reviewer of one kind under the same parent agent,
   or a description saying round 2 / re-review), planners, and helpers spawned by a worker (spawnDepth >= 2, not a
   reviewer: "extra helpers"). Baseline: workers at depth 1 and the first code review.
2. **Main session** (the coordinator, `<project>/<session>.jsonl`). Each call belongs to the wake that began its turn:
   the last non-tool-result user line before it. Wake kinds: his typed prompt or a TERMINAL MSG / GRANT / ANSWER /
   REACTION / QUESTION EXPIRED line (`asks`, baseline); TODO READY / QUEUE READY (`watchers: ready`), TODO IDLE /
   STALLED (`watchers: idle`), WORK CHECK (`watchers: work check`), PEER MSG (`watchers: peer`), Monitor expiry, WATCH
   lines and the classic watcher's exit (`watchers: watcher upkeep`) - all overhead, part `watchers`; a worker's
   hand-back / finished / failed / "waiting on its own background work" notice and AGENT ACTION (`main: worker
   reports`, overhead: relaying); session start and compaction rebuild (`main: session start`, baseline); another
   background command finishing (`main: background jobs`, baseline).
3. **Text carved out** of every call (main and helpers), with the improve miner's method (lib/sources.mjs): each turn's
   exact context growth split between the pieces that arrived in it (chars weighted, scaled to the exact growth), and
   every carried piece re-read by each later call until a compaction. A carved piece costs its new tokens at the call's
   new-input rate plus its re-reads at the call's cache-read rate (capped at the call's cost); the rest of the call
   stays with its wake or helper. Pieces: hook text (start-up brief, hook notes) -> `hooks`; a worker's brief (the
   first user line of a helper) -> `hooks: worker briefs`; skill text by skill name, and the skill list -> `skills`
   (Roundhouse's own skills coordinator, stories, build-loop, review-loop: overhead; others: baseline); bridge CLI
   commands and their receipts in the main session -> `main: bridge commands` split by --done replies, --say notes,
   --agent-step ticks, other (overhead: receipts and notes); the watcher line block itself -> `watchers: watcher
   lines` (overhead).

Measured: usage per call (exact), cost (list prices), wake counts. Estimated: the split of a call's growth between
pieces, wake attribution (a turn may also do work he asked for earlier), helper role and job kind (words of the
description). The `method` field and the view say this.

### Review: fixes to the model (plan review 2026-12-16)

- **Review: R1, review rounds cannot be told as written.** `agent-*.meta.json` holds `{agentType, description,
  toolUseId, model, spawnDepth, finished}`: no parent id, and every helper of a session, at any depth, sits in the one
  `<session>/subagents/` folder. And the repo's own loops start several reviewers in ONE round (review-loop: `rh-verifier`
  `find` once per axis, then `triage`; build-loop: `criteria`, then `judge` + `triage` each round), while the main
  session reviews many jobs under one "parent". "A second+ reviewer of one kind under the same parent" would call most
  first-round reviews overhead. Rule instead, ONE pure function in `tools/helper-kind.mjs` used by the report and the
  gate: parent = the file (session or agent) whose assistant line holds the `Agent`/`Task` tool_use with id
  `meta.toolUseId`; key = parent + review kind + the worktree the brief names (move `briefPlace` out of bridge-hook.mjs
  into a shared module); within a key, round 1 runs until the parent changes a file (Edit / Write / MultiEdit /
  NotebookEdit) or spawns a non-reviewer, and the next reviewer spawn after that opens round 2, and so on. Every
  reviewer of round 1 is baseline; rounds 2+ are `reviewers: extra rounds` (overhead). No parent found, or a main-session
  spawn whose brief names no worktree: round 1 (baseline), never limited, and the method says so. Fixture: the
  review-loop shape (find, find, triage, builder, rule, final) and two jobs reviewed by the main session.
- **Review: R2, the classifier must know the shipped agent types.** `agentType` first, words second: `rh-verifier` ->
  reviewer (code; item named by its task word: criteria, judge, find, triage, rule, final), `rh-builder` -> worker
  (build). A builder's brief CONTAINS the reviewer line ("UI review: before you report, spawn ..."), so a UI review is a
  brief or description that STARTS with the rule's reviewer text ("UI review:"), never one that contains it; the same
  for "Plan review". Test both ways round (a UI builder brief is a worker; a reviewer brief is a UI review).
- **Review: R3, wake kind when the header is not in the wake line.** In the classic watcher form the turn begins with
  the background command's exit notice and the TERMINAL MSG / TODO READY header arrives in a later TOOL RESULT; the
  hook's hand-over and owed rows arrive as hook attachments. As written, every such turn, his own asks included, lands in
  `watchers: watcher upkeep` and inflates the headline. Rule: a wake is the most recent header line wherever it arrived
  (user line, tool result, hook attachment), and it takes the calls from there on; a watcher exit or Monitor event
  takes the kind of the first header that follows it before the next wake; only a turn with no header at all (expiry,
  relaunch) is upkeep. Several headers at once: `asks` wins over the bridge's own kinds. Fixture: Monitor form, classic
  form and a hook hand-over.
- **Review: R4, briefs: count the written side too.** The miner books a brief twice ("written + read"): the output
  tokens of the call that wrote the `Agent` prompt (chars/4, at most the call's output, at the OUTPUT rate) and the
  helper's first user line. The plan carved only the read side; output costs five times input, so the larger half was
  left in the wake (often `asks`, baseline). Carve both into `hooks: worker briefs`. For bridge commands say it plainly:
  the words of a `--done` reply are baseline (a plain session writes its reply too); the command wrapper, the receipt
  and `--say` / `--agent-step` are overhead.
- **Review: R5, one count per message id across ALL files.** The miner's `seen` set spans every file; a resumed or
  forked session's new file repeats earlier lines with the same `message.id`. A per-file cache alone counts them twice.
  Files are read in sorted path order, an id counts in the first file that has it, and the cache keeps what makes that
  repeatable (each file's ids, hashed, or a rescan of the files that share ids). Fixture: a second session file
  repeating the first one's replies; the total does not move.
- **Review: R6, the bridge's own helper sessions.** The bridge starts `claude -p --session-id <id>` children (the chat
  helper and the route judge, server.mjs `childEnv`) that keep transcripts in the BRIDGE's config folder. Where that is
  this profile's projects folder they would read as main-session `asks` (baseline) though they are pure overhead: give
  them their own item `workers: bridge chat helper` (overhead), told by the session ids the bridge keeps for its chats.
  Where the bridge's folder is another profile's, they are not read (AC5), and the method says "the bridge's own chat
  helper is not counted here".

## Switches (per bridge, `<state>/token-switches.json`, read on every use: no restart)

| key | part | off means | enforced by |
|---|---|---|---|
| wakeReady | watchers | no TODO READY / QUEUE READY lines: a row that waited is not started by itself | server.mjs skips those terminalAdd calls |
| wakeIdle | watchers | no TODO IDLE / STALLED lines: nobody nudges Claude about idle rows or a stalled worker | server.mjs skips those terminalAdd calls |
| work check | watchers | stuck rows are not marked and Claude is not told | the existing `work` watcher on/off (POST /v1/watchers/work) shown here too |
| fableReviewers | reviewers | reviewers run on Opus, not Fable | hook PreToolUse refuses a reviewer spawn with a Fable model, naming opus |
| planReview | reviewers | no second read of a plan before building | hook refuses a plan-review spawn |
| uiReview | reviewers | no first-time-user walk of a screen before merge | hook refuses a UI-review spawn, and the UI brief rule stops asking for a reviewer line |
| reviewRounds (0 = no limit, 1, 2, 3) | reviewers | fewer fix-and-review-again rounds | hook counts review spawns per parent agent and kind (`<state>/review-rounds.json`) and refuses past the limit |
| extraHelpers | workers | a worker may spawn reviewers only | hook refuses a non-review spawn from inside a worker (agent_id set) |

Defaults: all on, rounds no limit (today's behaviour). The hook reads the switches file itself (it already has the
bridge's state folder), so a bridge that is down never blocks a spawn; the bridge is the only writer (POST
/v1/tokens/switches, from the Mac's board only). A refusal says which switch and where to turn it back on.

### Review: fixes to the switches

- **Review: S1, fableReviewers misses an inherited model.** `rh-verifier` has no `model:` line and a spawn with no
  `model` runs on the parent's model, so a reviewer started from a Fable session runs on Fable with nothing for "a
  spawn with a Fable model" to match. Off means: a reviewer spawn must NAME a model that is not Fable (`model: "opus"`),
  else it is refused with that exact fix; `subagent_type: "fork"` (always the parent's model) is refused for a reviewer
  too. The hook cannot rewrite the call (it makes no permission decision, tests/hook-no-allow.test.mjs).
- **Review: S2, reviewRounds.** Counted with R1's rule, not "spawns per parent and kind": with the limit at 1 the
  written rule would refuse review-loop's `triage` right after `find` and the loop could never reach its gate. State:
  one small file per parent (`<state>/review-rounds/<parent id>`, like `agent-act/`), never one shared JSON (hooks of
  parallel workers run at once and would lose each other's writes); it records the last reviewer spawn per key and
  "changed since" (set by that parent's Edit / Write / non-review spawn). Written only when every other refusal has
  passed. A main-session spawn with no worktree in its brief is never limited.
- **Review: S3, a refusal must say what to do instead.** A worker whose brief orders a UI review, or a loop whose next
  step is a reviewer, has no way on after "refused". Each refusal ends with the way on: uiReview / planReview off ->
  "carry on without it and say in your report that it was skipped (switch <name> is off)"; reviewRounds -> "stop the
  fix rounds here and report what is still open"; extraHelpers -> "do it yourself".
- **Review: S4, both spawn sites.** bridge-hook.mjs builds the Agents row for a spawn in `agentEvent` (`event:
  "spawn"`, skipped today when `badDescription || untickedBrief || uiMissing`). The gate's refusal joins that
  condition, or every refused spawn leaves a row that never ends. With uiReview off, `uiBriefMissing` stops requiring
  the reviewer line only; the style-guide line stays required.
- **Review: S5, wake gates.** Skip only the `terminalAdd` (+ `terminalNotify`) lines: `todosReadyRows` also sends the
  "Your turn" push for his own rows, and `todoIdleSettled` also files the "Still want these?" row; both stay.

## Profile (AC5)

Projects folder, first match: the bridge's own `CLAUDE_CONFIG_DIR` + `/projects`; else the folder its registered AI
session's hook reported at SessionStart (the hook sends `path.join(configDir(), "projects")`, from the Claude Code
process's own environment; the bridge keeps it with the session); else none, and the view says "no transcripts known
yet". Never `~/.claude` by default (a bridge's launch agent has no CLAUDE_CONFIG_DIR: the default would be another
profile). Read: `<projects>/*/*.jsonl`, `<projects>/*/*/subagents/agent-*.jsonl` and their `.meta.json`, nothing
else, modified in the last 8 days. Output: counts and the fixed labels above only; no transcript text, no file names.

**Review: P1.** POST /v1/ai-session takes any caller today (no `localCallerError`), and the bridge would then read
whatever folder the body names: another profile's, from a page or the tailnet. Take `projects` only from a caller on
this Mac (`localCallerError(req)` null and not `req.board` / `req.appBoard`), only an absolute path whose last part is
`projects`, and keep it in `ai-session.json`: the handler rebuilds `aiSession` field by field, so add it there and carry
the old value over when a registration sends none (else it is gone after the next compaction's re-registration or a
bridge restart, and the view falls back to "no transcripts known yet"). A refused registration (409) changes nothing.
Test: a non-local POST with `projects` leaves the folder unchanged.

## Steps

1. **judgment** `tools/helper-kind.mjs` (role, review kind, job kind) + `bridge/token-prices.json` + `bridge/tokens.mjs`
   (streaming reader, wake and text accounting, parts/items/overhead/baseline, per day and per week, per wake), cache
   `<state>/tokens-cache.json` keyed by file size+mtime. `tools/token-report.mjs` CLI (`--projects`, `--json`,
   `--days`). Fixture `tests/fixtures/tokens/projects/...` (generated, made-up text). Tests first.
2. **judgment** Scan off the event loop: GET /v1/tokens answers the last report and starts a `nice` child
   (`tools/token-report.mjs --cache`) when it is older than 10 minutes; `scanning: true` while it runs.
3. **mechanical** `bridge/token-switches.mjs` (definitions, read, change), GET /v1/tokens, POST /v1/tokens/switches
   (board only), wake gates in server.mjs, hook gate (`tools/token-gate.mjs`, pure, + 6 lines in bridge-hook.mjs), hook
   sends `projects` on registration. Tests.
4. **judgment** Board: Settings tab "Tokens" (SettingsTab, Bridge/Types/Tokens.purs, Component/TokensSettings.purs,
   Board.purs load + toggle actions, CSS). Headline: overhead per day and per week, then baseline; then each part with
   tokens, cost, share, its items, and its switches beside it with the `loses` line; the method at the end.
5. UI review (2 rounds max), README + docs/token-overhead.md section, changelog, stories ticks, suite, PR.

**Review: D1 (AC7).** The fixture is made-up text, so its per-day totals say nothing about real cost; printed as
"measured" they mislead the reader the section is for. Per wake and per feature: use real sizes of the repo's own text
(the brief, the skill, a watcher line, a receipt, a worker brief), which `tools/token-overhead.mjs` already measures
with no transcript, priced with `bridge/token-prices.json`. Per day: the fixture run, labelled as an example day with
its wake counts stated ("12 asks, 3 workers, ..."), next to the one command that measures your own. `tests/
token-overhead.test.mjs` holds budgets for the old numbers: keep it passing, do not delete it.

## Sweep list

Web board (Settings > Tokens). The native app shows the bundled board, so it gets the tab with no Swift change; app
vendored files are built on main only. No other app.

## Questions (default used)

- Is a worker's whole brief overhead? Default: yes (`hooks: worker briefs`): in plain terminal use there is no brief.
- Are planners overhead? Default: yes (a workflow step beyond writing the code).
- Cost basis: list prices per million tokens from the improve miner, editable in one JSON file; a pay-per-token account
  with other prices scales the same way.

## Review: not raised (checked, judged fine)

- Six parts match AC1's list; overhead / baseline split and the headline match AC6.
- The hook reading the switches file itself (same state folder as the bridge): no restart, a down bridge blocks nothing.
- Work check through the existing `work` watcher switch: stored in this bridge's `watchers.json`, already live.
- Never defaulting to `~/.claude`; the read set (`*/*.jsonl`, `*/*/subagents/agent-*.jsonl` + meta) matches the layout.
- Scan in a `nice` child with a 10-minute age and a cache: light enough for the Mac.
- Settings tab: `SettingsTab` takes a new tab and section id with no change elsewhere; the app gets it with the board.
- POST /v1/tokens/switches on the watchers' gate (`req.board` or a local caller).
- Prices in one JSON file, list prices; skill names shown only on the local board, README from the repo's own text.
- The 8-day window gives one whole week; long session files are streamed whole and filtered by each call's time.
