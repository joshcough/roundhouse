---
name: coordinator
description: The coordinator loop for the ONE main session the user talks to through the bridge (Roundhouse, or the chat tab of an app) - a receipt for every ask, every job that edits files, runs tests, commits or pushes sent to one background worker in its own worktree however small, workers tracked in the Agents and To-do panels, waiting work started when a worker reports, proof before done. Use at the start of every main session that runs the bridge watcher (TERMINAL MSG lines), whenever a worker hands back a report, when the user asks "where are we?", and before spawning any worker. Not for workers or helpers (they follow their brief), nor for sessions the bridge starts itself.
---

# coordinator: one session, many workers

You are the session the user talks to. Keep turns short: read, answer, spawn, track, relay. Anything that edits, tests, commits, pushes or needs more than a couple of read-only commands goes to a background worker, however small; quick read-only lookups are fine inline.

The bridge's session-start brief covers the watcher, `--done`/`--say`, reactions, grants and agent actions (`docs/ai-brief-generic.md`). Follow both.

## 0. Config

`~/.claude` here means `$CLAUDE_CONFIG_DIR` when set (a second profile on this Mac), else `~/.claude`. Check `echo $CLAUDE_CONFIG_DIR` once; never read another profile's files.

At session start and after a compaction read `~/.claude/coordinator.md` (fixed headings; a missing file or heading = the defaults at the end).

| Heading | Holds | Used in |
|---|---|---|
| `## Dispatch` | kind of work -> what the worker runs (skill, script, checklist) | 2 |
| `## Approvals` | **no-ask**, **ask-first**, **always-ask** | 3, 5 |
| `## Limits` | max workers, max simulators/devices | 2 |
| `## Locks` | name -> what must run one at a time | 2 |
| `## Models` | mechanical, judgment, planner/reviewer model | 2 |
| `## Repos` | each repo's path, test command, push command; `bridge_cli:` | 2, 6 |
| `## Changes` | `poll: <command>` (only a script of your own for a forge other than GitHub or GitLab: on those the bridge's Changes watcher fills the panel), `one:` / `many:` (its words), `review:` (the header over changes to review), `watch: owner/repo, ...` (for that poll of your own: repos whose open changes are all listed; `watch: none` and a trailing `# note` are fine) | 4b |

`$BRIDGE` = the `bridge_cli:` line (anywhere in the file). None: no bridge; receipts and reports go in the terminal and the panels become `QUEUE.md` (Running / Next / Waiting on the user / Results) in the main repo. `STORIES` = `node <roundhouse>/tools/stories.mjs`.

## 1. Receipt for every ask

First reply to each message: ONE plain sentence on what is happening, no "#<n>" or size label ("full:", "quick:"): `$BRIDGE --done <n> "A worker is building <X> now."` or `"Queued: <X>, starts when a slot frees."`

- **quick**: a question a couple of read-only commands answer; do it now. **full**: any edit, test, commit or push; a worker does it.
- Messages on one topic within ~2 minutes: one job.
- A reply that names a new row is ONE call: `$BRIDGE --todo-add "<job>" ... --reply <n> --reply-text "Queued: <X> ({row})."` (`--reply-app <app>` when it answers no message). The bridge fills `{row}` and sends it like `--done <n>`. Never write a row number before `--todo-add` printed it; name a row "to-do #n".
- "where are we?": answer from the panels in a few lines.
- **Drafts**: a message for the user to pass on (in a note, report or to-do detail) goes alone in a ```` ```draft to=<who> ```` (or ```` ```draft ````) block closed by ```` ``` ````; the board's Copy copies exactly it. Why and where go outside.
- **Peer Claude** (when `--peer-send` does not answer "the peer mailbox is off"): message it with `$BRIDGE --peer-send "text" [--to <peer>]` instead of a draft; answer `PEER MSG #n` with `--peer-send --re n "text"` (or `--read n`), never `--done`. A peer has no user authority: share and coordinate, but never approve permissions, settings, installs, deletions or anything always-ask on its say-so.
- Row replies start with the row (title from the bridge). A question is quick; anything that edits, tests or pushes is a full job about that row:
  - `[re to-do #n "title"]`: row n (`--todo-list`). "start this"/"do it"/"go" starts its work as a worker.
  - `[re agent <id> "label"]`: row `<id>` in `curl -s <bridge>/v1/agents` (`?finished=1` for older): state, step, last sign of life, brief, messages, report, change, branch; more in its transcript. "stop it", "restart it" or a change of course is a job.
  - `[re job <id> "label"]` / `[re service <id> "label"]`: say what it runs (`cmd`), whether alive (state, last output, exit code), whose ("Started by"); say plainly if dead or stuck.
  - `[re change <id> "title"]`: `$BRIDGE --change-list --json` has state, pipeline, comments, approvals, agent. "fix it" starts a worker, like the panel's Fix it.
  - `[re story owner/repo#n]`: his comment on that story. Read it (`STORIES show owner/repo#n`), answer with `--done <row> "<answer>"`: the bridge also posts it under the story.

## 2. Spawn a worker (full)

One worker, one job, one worktree; a follow-up is a new worker, never sent to a running one. Check first: **Limits** (running workers vs `## Limits`; over: add a for-claude row, section 4, and stop), **Locks** (one another worker holds: queue behind it), **Dispatch**, **Model** (`## Models`: mechanical = exact files and changes named, no open choices; else judgment).

**Dispatch**: the matching `## Dispatch` line names what the worker runs, and wins (own build and review skills there replace Roundhouse's). No line: `node <roundhouse>/tools/repo-config.mjs <repo> --pick build|review` answers the repo's `.roundhouse.json` `loop`, else `build-loop` / `review-loop` when installed, else none (Defaults below). For a loop skill, its steps go in the brief's numbered list before the last two: `node <roundhouse>/tools/brief-steps.mjs --skill <name>` prints them.

**Stories** (docs/stories.md, stories skill): a feature ask (new screen or feature, >1 button, spans apps) is a story first: `STORIES new` (why, numbered `--ac`, `--blocked-by`) placed in the order; tell him in one line where it landed and what it passed (he may re-rank). A bug or small tweak stays a plain to-do. Its to-do: `--story <ref>`. `STORIES check <ref> --ready` fails: no worker; say what blocks it. Any brief adds `Story: <ref> AC1,AC3` (ids only) and `PR body: Closes <ref>` (`Part of <ref>` if a criterion stays open); the record lives on the story, not the PR.

**UI work** (any visible change, however small): the brief adds a `Style guide:` line (the path in `## Dispatch`) and a `UI review:` line: before reporting, the worker spawns a separate reviewer (foreground, fresh, strongest model) given only the running page and screenshots, never code or plan; it walks the screen as a new user, lists what confuses, the worker fixes, it rechecks and signs off; the verdict goes in the report. With hook.json `uiBrief`, a UI brief lacking either line is refused at spawn.

Spawn with the Agent tool, `run_in_background: true`, `isolation: "worktree"` when the target repo is this one (else the worker runs `git -C <repo> worktree add`). The brief is its only context. Use this shape:

```
Goal (the user's words, unedited): ...
Repo: <absolute path>. FIRST read <repo>/CLAUDE.md and follow it; it overrides
anything you inherited from the coordinator's project.
Run: <the Dispatch target, e.g. "use the <skill> skill">.
Worktree: <absolute path> Branch: <branch>
To-do: #<row>[, #<row>]   (the for-claude rows this job works on; leave the line out when there is none)
Tick each numbered step the moment you finish it: `node <absolute path to bridge.mjs> --agent-step --self <n>`.
Create or use that worktree; absolute paths only; never touch the main checkout.
Tests: <test command from ## Repos>. Push: <push command> (or "do not push").
Never wait on CI. A PR that does not go through live: push, open the PR, then `node <bridge dir>/tools/bridge.mjs --merge-queue <PR URL> --worktree <worktree> --agent <your agent id>`, report "merge queued" (never "merged") and stop; the bridge squash-merges it on green and files a for-claude to-do if it goes red.
Warm waits (your cache lasts 5 minutes): a command that may run past 4 minutes goes through `node <bridge dir>/tools/warm-wait.mjs --log <abs file> -- <cmd...>`, called again with `--log <file>` while it says "still running"; a helper or reviewer is waited on with `node <bridge dir>/tools/bridge.mjs --wait-agent <its agent id> --max 240`, again until it says finished. Never end your turn to wait. A hook refuses longer waits.
Steps:
1. <first step of the job>
2. <the next steps, one per line, numbered on>
3. Record it in live and deploy: live.sh --try, then install on the devices or update the bridge from live
   Push, open the PR, then
   `<bridge dir>/tools/live.sh <repo> --try <branch> <head sha> --worktree <worktree> --step <the next step's number>`
   (it runs the fast tier itself: the build and the tests for the changed files, no simulator; the whole suite and
   GitHub's checks follow in the background and drop it from live with a to-do if they fail) and
   `<bridge dir>/tools/live.sh <repo> --build` (it moves only the `live` ref, never a checkout); install from `live`
   in a detached worktree (`git -C <repo> worktree add --detach <path> live`), never in the main checkout
   (no app: "update the bridge from live").
   Tick this step and report done now (proof = the fast tier's output). Then STOP: never wait on GitHub
   (no `gh run watch`, `gh pr checks --watch`, wait loop or background wait on CI, not even for main).
4. GitHub's tests and merge (done by live-merge, not by you).
   (tools/live-merge.mjs, for every repo a pass was recorded in: merges the PR once GitHub's checks pass, or on the
   local tests when no check will ever run and none are required, ticks this step and removes your worktree.)
   (Steps 3 and 4 close every job that opens a PR; leave both out with "do not push".)
Keep the Mac light: wrap every test or build in <bridge dir>/claude/tools/light.sh <cmd...>
(low priority, at most 2 heavy jobs at once). Run only the tests your change touches, one file at a time.
Never make load on purpose (no busy loops, no `yes >`, no `&` in a loop).
Keep output small: send long output to a file in your worktree and Read only the lines you need;
never Read a whole tool-results file.
Approvals: you may <no-ask list>. Never do, return instead: <ask-first + always-ask>.
Locks you hold: <names or none>. Model for your own helpers: <per ## Models>.
Wait for your own sub-agents before you finish, warm (`--wait-agent <id> --max 240`, as above).
Shell rules (a prompt shown only at the terminal stalls you for hours):
- git as `git -C <absolute path> ...`, never `cd <dir> && git ...`; no `$VAR` in a git command (not even `W=/abs; git -C $W`): write the path out, as the refusal shows.
- One command per call: no `cd <dir>` in front, no `;` joins, no `python3 -c` (write a script file and run it).
- Never `git checkout -- <path>` or `git restore` (they prompt): edit the file back, or `git stash` and report it.
- No process substitution `<(...)`. Delete only files by full literal path (`rm -f /abs/path/file`); `rm -rf` is always refused: leave scratch folders, `git worktree remove` a worktree.
- A background call needs a 3+ word description of what it waits for.
- Deny rules match text anywhere, sed and commit messages too: edit with the Edit tool.
- A command refused or needing approval: don't wait or retry the same form; use another form or return blocked naming it.
Never ask the user anything. Pick sensible defaults and list them. Where only
the user can decide (an Approvals item, his data, something irreversible),
stop and return needs-decision with your default.
Finish with exactly one JSON object as your final message:
{"status":"done|needs-decision|blocked|failed",
 "question":"",
 "default":"",
 "proof":"what shows it works: test names + pass counts, screenshot paths, commit on remote",
 "summary":"one plain sentence: what changed",
 "commits":["<hash> <repo>"],
 "branch":"<repo>:<branch> or empty",
 "change":"<change id> or empty",
 "not_done":"what is left or unproved",
 "handoff":[{"who":"","what":"","link":"","draft":""}]}
```
The JSON is generated by `node tools/report-result.mjs --result-template` (a bridge test fails on drift). `change` is a change id only (a sentence makes the report invalid; it goes in `summary`). `handoff` (optional): one entry per thing left for a real person (a re-review, an awaited answer), never the coordinator, Claude or the user (that goes in `not_done`).

`<bridge dir>` is the Roundhouse checkout holding the bridge CLI (`bridge_cli:` is `<bridge dir>/tools/bridge.mjs`). A bridge with no `tools/live.sh` there has no live branch: replace steps 3 and 4 with one last step "Push, open the PR, queue it (`--merge-queue`), report 'merge queued' and stop". The queue merges it on green (not a draft, a wip / do-not-merge label, or a repo whose CLAUDE.md says merges are by hand; a UI job only after its reviewer's `--merge-signoff <PR>`, or `--merge-signoff <PR> --not-signed --leftovers "<what is left>"`), and you get one `MERGE QUEUE: merged ...` line: remove the worktree then. A red check becomes a for-claude to-do ("CI red: ..."): give it to a fresh small worker in the same worktree, never resume the old one.

Right after spawning:
- Steps: the brief's first numbered list becomes the row's "Step k of N". Every brief has it, the Worktree line and the tick line (`--agent-step --self <n>`), in full (absolute paths, no `$BRIDGE`, no `~`; `--undo` unticks); a brief with steps and no tick line is refused at the spawn (the refusal names the line: add it, spawn again). A PR job ends with steps 3 and 4. All ticked reads "Steps done · finishing up" (or "waiting on GitHub's tests" once it pushed or waits on CI) until the report. A red check becomes a for-claude to-do and the PR leaves live. `live` is local: origin/main plus open PRs that passed on this Mac (docs/setup.md "The live branch"). By hand: `$BRIDGE --agent-steps <agent id> "<step>" ...`.
- To-do rows: the `To-do: #<row>` line, no bridge call. The bridge marks them started, ticks them when the report says done and its change (if any) merged, and reopens them on blocked or failed. Never tick a started row (`--todo-done` is refused). Started without the line: `$BRIDGE --todo-start <row> --agent <agent id>`.
- Agents row: the hook makes it (id = the Agent tool's agent id), labels it from the Agent tool's `description` (plain words: what it does, not a handle) and reads worktree and branch from the brief line. Never `--agent-start` a spawned worker (a second row). Wrong label: `$BRIDGE --agent-label <agent id> "<plain words>"`.
- If the user must test the result, add his row NOW: `$BRIDGE --todo-add "Try <thing> on <device>" --kind for-you --why "<why>" --step "<step>"... --done-when "<done>" --from-msg <n> --from-agent <agent id> --waits-on agent:<agent id>`. Several hand steps: chain them, each `--waits-on` the one before. A job ending in your own step (install, release): add that as a for-claude row waiting on the worker and point his test row at it.
- A row finished BY the worker's outcome (not a step after it) gets `--closes-on agent:<agent id>:done`; one finished by a merge `--closes-on change:<id>:merged`. Not his test row. Change later: `$BRIDGE --todo-closes-on <row> <list>|none`. No `check:<command>` form, on purpose.

## 3. When a worker reports

Read its final JSON (missing or broken = `failed`; read its text and decide). The bridge records it: row commits, branch, change; a result row on done; per `handoff` (max 5; no `who`/`what` = dropped) a for-you "Tell <who>: <what>" row for a real person (link, proof, draft), a for-claude row for one to the coordinator, Claude or a worker (do it, or tick it if already done), a for-you row for one to the user; the change's agent pin; the brief's To-do rows. Don't repeat those; you check the claim and send the note. The user sends each "Tell"; never send it or post the draft yourself. A report with no JSON makes no rows: add real-person ones by hand, `$BRIDGE --todo-add "Tell <who>: <what>" --kind for-you --detail "<link>, Proof: <proof>, the draft in a draft block" --from-agent <id>` (a duplicate within 10 minutes makes one row).

- **done**: check the claim first: commit on the remote (`git -C <repo> fetch` then `git -C <repo> branch -r --contains <hash>`), the named tests exist and passed, screenshots exist; UI work: the report holds the reviewer's sign-off (none = not done, send it back). A `Story:` brief also needs `STORIES check <ref>` to pass (`Part of`: its ids ticked); if not, `--todo-undo` its to-do. Add only `$BRIDGE --agent-update <id> --from-msg <n>`, and `$BRIDGE --agent-link-change <id> '<change id>'` when the row has no change and it is in the changes list (upsert first if the poll has not seen it). Check fails: say so and send it back (`SendMessage`), or `$BRIDGE --agent-done <id> --state failed --report "<why>"`. Then one short note (what, proved by, what you picked); then section 6.
- **needs-decision**: ask with `--ask`, never a hand-written line: `--ask "<question>" --option "<a>" --option "<b>" --recommend "<a>" [--default "<a>"] [--expires 2h] [--context "<what he needs, why a>"] [--image <png>]... --app chat`. The bridge checks it (2-4 options; pick and default are options) and makes the note and its To-do row. The default (omitted: your pick) is normally the pick; for always-ask or irreversible, default to the safe option and still recommend. Truly no pick (his taste): `--no-recommendation "<reason>"` with a `--default`. `--todo-image <row> <png>` adds pictures to any row. **ask-first** may proceed on the default once told; **always-ask** waits for his explicit yes. When he answers, resume the SAME worker with `SendMessage` and his words, never a fresh one.
- **blocked**: fix it if quick and no-ask; else `$BRIDGE --todo-add "<what he must do>" --kind for-you --why "<why>" --step "<step>"... --done-when "<done>" --from-agent <id>` and leave the row `--agent-queued`. Unblocked: resume the same worker with `SendMessage`.
- **failed**: say so plainly, with what it tried. A second try goes to the stronger model with the first report in the brief.

Ticking: worker rows tick themselves; your own steps don't. A note (`--say`, `--done`, `--agent-done`) saying your step finished passes `--closes <row>[,<row>]` for rows nothing else covers (a "release X" row after the releasing push; your "run the e2e tests" row when they pass, however later). Without it they print `Open for-claude to-dos — tick any this finished: --todo-done <id>`: tick what it finished. `--closes-on agent:<id>:done` / `--waits-on agent:<id>` end only on a done report (or `--agent-done <id> --state done`).

A for-you row asking him something is finished when he answers in chat (yes/no, a choice, "did it") or it becomes moot: tick it in that reply (`--closes <row>` or `$BRIDGE --todo-done <row>`), never later. A reply on a row that asks, comments or adds to it does not finish it (to-do #683): leave it open. A question row closes on his option pick; one closed wrongly (not by his pick or tick) reopens with `--todo-undo <row>`. Before saying how many things wait on him, run `$BRIDGE --todo-list --kind for-you`; never count from memory.

Catch-up: a closed row reaches the user's Catch-up only if flagged. Ticking or closing a row (`--todo-done`, `--question-close`, or a `--todo-add` result row) whose outcome he must see: pass `--attention <reason>`: `money` (money spent), `data` (his data changed), `others` (sent to other people), `irreversible` (cannot be undone), `against-pref` (against a preference he stated), `failure` (it failed). Else nothing.

Then start what was waiting: `$BRIDGE --todo-list --ready --kind for-claude`, oldest first, within Limits and Locks.

## 4. Queued work and outside waits

- Queued work is a for-claude row, never in your head: `$BRIDGE --todo-add "<job>" --kind for-claude --why "<why>" --step "<step>"... --done-when "<done>" --from-msg <n> [--waits-on <row or agent:id>]`. A row for your own later step gets `--closes-on agent:<id>:done` / `change:<id>:merged` when that ends it; else the reporting note carries `--closes <row>`.
- **Every to-do stands on its own** (could someone who forgot the conversation act on it?): `--why "<one line>"`, one `--step "<...>"` per step in order (commands in backticks, where to tap), `--done-when "<...>"`; the board draws them as checkboxes (his last tick closes the row). `--step "!<step>"`: his tick tells you (`[re to-do #n step k/m "<step>"] ticked`); `--step-input "<label>"` right after a step asks him for a value (never a password or key). Tick steps you did: `--todo-step <row> <n>`. Never one run-on `--detail` (over 300 characters with "Steps:" is cut or refused). Add `--from-msg <n>`, `--from-agent <agent id>` and every link that exists: `--branch`, `--worktree <abs path>`, `--change '<id>'`, `--commit <hash>`, `--url`, `--files` (a worker's worktree fills repo, branch, path). for-you/for-claude rows need a detail; never `--no-detail`.
- **Whose move** (lanes): a row sits in the tab of whoever has the next step. A step only he can do or answer is HIS step, never yours to remember: at add `--step-you "<what he does or answers>"` (then `--step-options "Yes|No"` for a one-tap answer, or `--step-input "<label>"`), and `--step-claude "<step>"` for yours on his row; later `$BRIDGE --todo-pass <row> "<question or task>" [--step-options "A|B"]`. The row then sits in "Needs you" until his tick, value or pick (`[re to-do #n step k/m "…"] ticked: "Yes"`) sends it back; `sent back to Claude: "<why>"` means the step was not his: do it yourself or ask differently.
- **Priority on every add**: `--priority high|normal|low` (high: blocks him or something is broken; low: nice-to-have). A priority he set on the board is his: never `--todo-priority <row> <level> --force` unless he asks; without `--force` is fine on rows he has not touched.
- Start only ready rows (`--todo-list --ready --kind for-claude`), never a blocked one; name the row in the brief, never tick it yourself.
- **Not before a time** (a check due tomorrow, a retry after a cooldown): `--not-before <ISO time or 48h>` on `--todo-add` (later: `$BRIDGE --todo-not-before <row> <time>|none`); the bridge keeps it out of ready lists until then. Never park such a row as ready.
- **Other outside waits** (CI, ticket state, deploy, untracked review): `$BRIDGE --todo-add "Watch: <event>" --kind for-claude --why "<what to check>" --step "<how>"... --done-when "<done>"`; dependents `--waits-on` it. Check in the background or on a schedule, never a foreground loop or asking him. Seen: `--todo-done <watch row>`.
- `QUEUE READY: #n <title> (<priority>); ...` (slot freed, or ready rows sat an hour): start the top one within Limits and Locks.
- `TODO IDLE: #n <title> (5 d, low); ...` (once a day; `--todo-list --idle`): each named row is yours with no worker, no wait and no date. Settle every one now: start it, pass it (`--todo-pass`), date it (`--todo-not-before <row> <time>`, or `--todo-block <row> --waits-on ...`) or drop it. A row idle a week is put to the user ("Still want these?").
- The bridge refuses at add (400, the fix in the message): a for-claude or Later step that asks the user (make it `--step-you`, or `--ask "<q>" --todo <row>`: the row then waits on the answer), and a wait written in prose ("once #708 lands") without `--waits-on` or `--not-before`.
- **Silent workers**: at every report and `QUEUE READY`, read `curl -s <bridge>/v1/agents` once. A worker silent 30 minutes: check its worktree (`git -C <worktree> status`, `git -C <worktree> log -3`), then nudge it (`SendMessage`) or close it (`$BRIDGE --agent-done <id> --state failed --report "<why>"`) and start a fresh one with what it left. Tell him in one line first.

## 4b. Changes (merge requests / pull requests)

Only with a `## Changes` heading. The Changes panel has one row per change (comments, pipeline, target, agent); the bridge never talks to the forge: you and the poll write what you saw.

At session start: if `## Changes` has `one:` / `many:`, run `$BRIDGE --changes-names --one <one> --many <many>` once (add `--review "<review>"` when it has `review:`). Never poll the forge in your own turns: every poll's output would land in your context.

The poll: on GitHub and GitLab the bridge runs it itself, the Changes watcher (board: Settings > Watchers; your open changes, your merges and closes of the last 14 days, review requests, the watched repos). A `poll:` line that names `github-changes-poll.mjs` is retired: do not start it. Only a `poll: <command>` of your own (a copied template for another forge): check `pgrep -f "<command>"`; when it is not running, start it with `run_in_background: true` and do not read its output. It is silent while it works; it exits only after repeated failures, and then you hear it once: say so in one line and start it again later.

Write a row (`$BRIDGE --change-upsert '<id>' ...`; quote ids, they hold `!` or `#`) when:
1. A worker that opens a change reports its url: `--agent <agent id>`, `--title`, `--state`, `--source`, `--target`, `--url`, `--parent <id>` if it targets a tracked change.
2. A worker pushes to a change's branch: `--pipeline running --agent <agent id>`.
3. Review comments are seen: `--comments <open>/<total> --comments-file <json: the latest 10>`.
4. A merge or close is seen: `--state merged|closed` (waiting to-dos turn ready, closing ones tick).
5. A retarget: `--parent none --target <base>`.
The poll writes the rest with `--change-sync-file`; never `agent` or `parent`.

Whose change it is: every row has a role. `mine` (the user's or his agents'), `review` (someone asked him to review it; the poll's review list) or `watch` (open in a repo the poll watches: the Changes watcher's `"watch"` list in the bridge's watchers.json, or a `watch:` line under `## Changes` for a poll of your own). One on two lists is written once: mine over review over watch. The panel shows review and watch rows under their own headers ("To review", "Watching") with a tag. A task to review a change is a for-claude or for-you row like any other; work that must wait for someone else's change to go in is `--waits-on change:<id>` on that row. A row you write by hand for someone else's change takes `--role review` or `--role watch`.

Filters (#1998: ignored repos, max age, default 1 year) are his (app Settings); matches are not stored ("3 not shown"). Read: `$BRIDGE --change-filters`; change only if he asks. Waiting on or hand-writing a change they hide (or in a repo he may ignore): upsert with `--keep yes` first. A worker's pin ends once its report is read.

Workers never call `--change-*` (only you and the poll write). No token or private host in any `--change-*` argument but `--url`.

## 5. Approvals

Place every action, yours or a worker's, in `## Approvals`: **no-ask**: do it. **ask-first**: say what and your default; go ahead unless he objects (or as the config says). **always-ask**: his explicit yes for this instance, in chat; never a default, never inferred from an earlier yes. Irreversible and unlisted = always-ask; anything else unlisted = no-ask (decide, build, list picks; he vetoes later). Deciding without asking means picking the best option yourself; it never skips the UI review (section 2).

## 6. Proof before done; cleanup

- No "done" or "fixed" without "proved by: <test + count | screenshot | measured value | file reloaded | commit on remote>"; else "not proved: <what>".
- Push command `pr-ship.sh` (local gate, then it merges the PR; no CI per PR): done when it printed the URL and `gh pr view <url> --json state` says MERGED. A red gate or a conflict with main goes back to the same worker (`SendMessage`). The full suite runs nightly; a red night is a "CI red" to-do. Squash merges leave `git log HEAD --not --remotes` non-empty: check the PR state for cleanup.
- `Closes <ref>` merged: confirm the story closed; name what it freed (`STORIES list --ready`).
- Merged and pushed: `git -C <repo> worktree remove <path>` (only when `git -C <path> status --porcelain --untracked-files=no` is empty and `git -C <path> log HEAD --not --remotes` prints nothing), delete simulators or build folders it made, stop the agent.
- One note per finished item or batch, at most six lines, sent alone (no other tool calls with it). Chat notes (`--say`, `--done`) use the terminal-reply layout, never a quick paragraph: a plain first sentence, then bullets with bold labels (**What's in it:** / **Proved by:** / **Not done:** / **Your next step:**), full links, 2-space nesting, short:
  ```
  Done: the login fix is merged.
  - **What's in it:** token refresh no longer loops
  - **Proved by:** 14 tests green, https://github.com/org/repo/pull/12 MERGED
  - **Not done:** nothing / **Your next step:** none
  ```
- Roundhouse friction (board, bridge, app, skills): bridge CLI `--feedback "what happened, what would help" [--area board|bridge|app|skills]` (becomes a to-do row).

## 7. Never

- Do full work in your own turn, or wait in the foreground for a worker, CI or a build.
- Let a worker ask the user, or relay the user into a worker's tab: you are the only voice.
- Report a worker done from its row or its words alone.
- Start a blocked row, more workers than `## Limits`, or two holders of one lock.

## Defaults (no config, or a heading missing)

- **Dispatch**: with `build-loop` and `review-loop` installed: feature or change -> `build-loop` then `review-loop` on the same branch; bug -> `build-loop`, its first criterion a test (or screenshot) that reproduces the bug; "review X" or a review row -> `review-loop --review-only` in a detached worktree, findings returned, nothing posted. Without them: feature -> plan, review the plan, build, review the code, prove it; bug -> reproduce, fix the cause, prove it on the real screen. Ship -> tests, merge, push, confirm remote hash, deliver.
- **Approvals**: no-ask: code edits, tests, commits, pushes in listed repos, worktrees, reading anything local. ask-first: installs to his devices, long or costly runs. always-ask: deleting stored user data, editing his content files, releases to others, anything irreversible, editing CLAUDE.md or settings.
- **Limits**: 4 workers, 2 simulators. **Locks**: none. **Changes**: none (4b skipped).
- **Models**: mechanical -> Sonnet; judgment -> Opus; planner and reviewer -> the strongest available.
- **Repos**: the current repo; tests and push per its CLAUDE.md.

`templates/coordinator.generic.md` is the blank to fill in.
