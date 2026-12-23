# Token overhead: what Roundhouse adds to a Claude Code session

Roundhouse runs inside ordinary Claude Code sessions. This page counts the tokens it adds on top of plain Claude Code:
text it puts into the context (the session-start brief, the coordinator skill, hook notes, watcher lines, CLI receipts)
and text it makes the model write (CLI commands). The user's own words and the replies themselves are not counted: a
plain session reads and writes those too.

Rerun it any time: `node tools/token-overhead.mjs` (add `--json`, `--api`, or `--transcripts <dir>`; see the end).

## What it costs (24 hours after the first cuts, 2026-12-17)

One person's home use on one Mac, at list prices, from the built-in report. The first token cuts (#209, #211) went live
on 2026-12-16 at 11:55 UTC; the after-measure is the 24 hours from then. #214 to #217 landed in its first hour.

| | Before: 5 full days | Before: week average | After: 24 hours |
|---|---:|---:|---:|
| Total a day | $388 | $437 | $517 |
| Overhead, best estimate (low to high) | $96, 25% (14% to 34%) | $122, 28% (13% to 37%) | $105, 20% (16% to 26%) |
| With warm-wait check-ins counted as overhead (the report does since #1350) | about 25% | about 28% | $115, 22% |

Sources, a day (before = the week average):

| Source | Before | After | Which model runs it | Switch that cuts it |
|---|---:|---:|---|---|
| The coordinator session, all of it | $63 (941 calls, 228k tokens and 6.7¢ a call) | $67 (1,019 calls, 218k and 6.6¢) | the main session's model | none |
| Cache rebuilds after going idle 5+ minutes (workers, reviewers) | $43 | $4 | that agent's model | none |
| Cache rebuilds after a slow command or wait | $31 | $25 | that agent's model | none |
| Warm-wait check-ins (overhead since #1350; first counted as $48 with the calls that start the command) | about $0 | $17 (397 calls) | that agent's model | none |
| Bridge-only calls in workers and reviewers (check-ins are the row above) | $10 (177 calls) | $20.48 (437 calls) | that agent's model | none |
| Helpers a worker started (half in the best estimate) | $14 | $12 | the model picked for each job | Workers may start helpers |

What it means: idle rebuilds nearly vanished ($43 to $4), and warm-wait check-ins took a smaller part of their place
($17). The audit first put the check-ins at $48 and the day at about 29%, but that count held every call that ran
`tools/warm-wait.mjs`, including the 631 calls that start the command (about $37): those run the job itself and would
be made anyway. Counted alone, the check-ins put the day at 22% (best estimate, $115 a day; see "Waits" below). The coordinator's cost per call did not move.
The text Roundhouse adds (the tables below) is a small part: the cost is calls, each re-reading a large context.

An 8-hour workday: see the table in the [README](../README.md#what-it-costs-in-tokens) (home: about $34, $58 and $81
of overhead against about $96, $191 and $287 of work, 22-26%; a work setup with Opus reviews and Sonnet
implementation: about $28, $46 and $64 against $52, $104 and $156, 29-35%). The 3-worker case is extrapolated.

Why two "before" columns: the week to the cut holds 6.4 days of data (the first transcript is from 2026-12-10 03:38
UTC) and its last day was an outlier ($1,067, overhead 32.5%, $238 of cache rebuilds, $284 of Fable in workers). Its
daily totals, 24 hours from 11:55 UTC each: $53, $371, $441, $36, $506, $585, $1,067. The 5 full days before the
outlier ($371 to $585) are the fairer line. The after-day was busy: 88 agents started by the coordinator and 69 by other
agents (70 and 21 a day before); Fable ran reviewers and only the hardest builds (workers' Fable $6 against $61 a day).

By model, after: Opus 5.5 $349 (67%), Fable 5.2 $143 (28%), Sonnet 5.5 $25 (5%); before, a day: $312 (71%), $117 (27%),
$8 (2%). Reviewers, which are baseline: $131 a day (25%), almost all Fable, against $66 (15%).

### How the 24 hours were measured

`tools/token-report.mjs` reports whole local days ending at `--now` and leaves out calls after it. A window that starts
mid-day is two runs from the same local midnight, subtracted on the window totals (the `week` fields of `--json`):

```
node tools/token-report.mjs --json --now 2026-12-17T11:55:00Z --days 2 > a.json   # midnight 12-16 to the window end
node tools/token-report.mjs --json --now 2026-12-16T11:55:00Z --days 1 > b.json   # same midnight to the window start
```

(Days are the machine's local days; here UTC+8.) Without `--cache`: a cached account made for an earlier `--now` is reused, cut short, for a later `--now`.
Classification does not depend on `--now`, so nothing is lost or counted twice at the cut. Two independent
scripts re-read every transcript, counted each call once by message id, and matched the report's totals to the cent
(after: 8,468 calls, $517.20; the week before: 44,585 calls, $3,059.66). Check-ins are the calls that
only waited again (`tools/warm-wait.mjs` with no command, or `--wait-agent`; corrected by #1350); a separate reviewer
checked every other figure here. The `--cache` reuse bug is fixed (#1350): a cached account now records the `--now` it
was cut at and is reused only for that `--now`, or when it covers the whole file.

### Waits: check-ins or one long wait (to-do #1350)

A worker's prompt cache lasts 5 minutes. While it waits on a slow command or a helper it can check in every 4 minutes
(each check-in is a call that re-reads its context from cache) or make one wait that costs no call until it ends (as
the coordinator's watcher does, #209) and rebuild its cache on return. Measured on the same 24 hours (subagent
transcripts, list prices):

| | Figure |
|---|---:|
| A check-in (mean: 178k tokens of context, mostly Opus) | 4.8¢ |
| A cache rebuild on return (the same context written again, less the read it replaces) | 88¢ |
| Break-even: check-ins one rebuild buys | 18, 72 minutes of waiting |
| warm-wait runs, all ended within 15 minutes; check-ins | 631; 161 ($7.77) |
| `--wait-agent` waits (12 over 15 minutes, 1 over an hour); check-ins | 54; 121 ($4.66) |
| Every wait as one zero-call wait instead (a rebuild on each over 5 minutes) | about $70 a day more |
| Check-ins that came early (no Bash timeout, so its 2-minute default cut the step; or `--max 170`) | about half; median step 107 s |

So the check-ins stay for waits under 72 minutes, with whole 4-minute steps: the hook refuses a sub-agent's warm wait
whose Bash timeout does not cover its step, or whose step is under 200 s (about 90 fewer check-ins, $3 to $5 a day).
Past 72 minutes `tools/warm-wait.mjs` and `--wait-agent` say to switch to `--until-done`, run in the background: no
call until it ends (the ski-rental rule: never more than twice the cost of the better choice made in hindsight). That
day it would have changed nothing: no warm-wait run lasted that long.

Watchers are scripts and use no model; a watcher wake is one main-session turn, 10 to 24 cents the day after. Reviews
count as work you would do anyway. The README's "What it costs in tokens" has the per-wake and review tables with
their switches. Token counts are exact (transcript usage); which calls count as overhead is a judgement, hence the
range.

### The coordinator's calls by kind (to-do #1354)

The same 24 hours, the coordinator session alone: 1,019 calls, $66.99 (about 6.6 cents a call, nearly all of it
re-reading its context). By what woke it: a watcher exit 111 times (507 calls, $34.80), a worker finishing 78 times
(284 calls, $17.43) plus its hand-back message 90 times (90 calls, $6.14), a background command 25 times ($4.67).
By what a call did (a call can do several): ending a turn with text 235 calls ($13.14, one per turn, needed);
re-arming the watcher and reading its output 135 ($11.90, one per exit: Claude Code's notification carries no output);
spawning 87 ($7.17); `--todo-start`/`--todo-closes-on` after a spawn 83 ($5.39; 53 calls did nothing else, $3.33);
gh look-ups 87 ($4.49); `update-bridges.sh` 59 ($3.10); `--read` 48 ($2.85). REPORT rows: 40 a day, 189 calls, $11.42.

Three cuts, built in code (expected saving from these counts, at the same day's volume):

| Cut | Calls a day | Saving a day |
|---|---|---|
| A spawn whose brief opens `Goal: to-do #n` links the row itself (71 of 197 briefs used that line, not `To-do: #n`), and the spawn's result says no `--todo-start` is needed | 53 | $3.33 |
| A worker's done hand-back the bridge would bounce (invalid result block, no proof, UI review not signed off) is refused back to the worker (`POST /v1/handback-check`, at most twice), so no REPORT wake | 70 (15 REPORT rows) | $4.19 |
| A red-check REPORT line carries the merge queue's log tail, so no gh log look-up follows | 25 | $1.47 |

About $9 a day, 14% of the coordinator's $67. The worker that fixes its own report pays a few warm calls instead
(about 5 cents each). Not cut, and why: the watcher re-arm (one call per exit is the floor while the notification
carries no output), the turn-ending text, and the 30 wakes a day where Claude Code sends both a hand-back message and an
"Agent finished" notice that end in text only ($1.93): those are Claude Code's own.

The sections below measure the text Roundhouse adds. Text length alone undercounts the cost: each piece of text also
causes calls, and each call re-reads the whole context. The built-in report ("The token report and its switches",
below) counts the calls.

## Results (measured 2026-12-15)

Token counts are estimates: characters / 2.7 (see Method). No API key was available, so `--api` was not used.

### Fixed: once per session

| Item | Characters | Tokens | When |
|---|---:|---:|---|
| SessionStart brief, home profile (`docs/one-ai-brief.md` + role line) | 8,119 | 3,007 | main session at start, and again after each compaction |
| SessionStart brief, generic profile (`docs/ai-brief-generic.md` + role line) | 4,819 | 1,785 | same |
| `coordinator` entry in the skill list | 692 | 256 | every session and worker where the skill is installed |
| `coordinator` skill body (`claude/skills/coordinator/SKILL.md`, the one copy every install takes) | 25,955 | 9,613 | main session, each time the skill loads (start, after compaction) |
| coordinator config (`~/.claude/coordinator.md`, generic template size) | 1,839 | 681 | main session, read when the skill loads |
| **Main session total, home profile** | | **13,557** | |
| **Main session total, generic profile** | | **12,335** | |

Roundhouse adds nothing to `CLAUDE.md`: no installer writes to it.

The hook caps brief + role line at 9,500 characters (Claude Code files away a hook's context past 10,000). The home
brief once ran past that and lost its last section; it was shortened from 9,499 to 8,119 characters delivered (to-do
#539), owed rows after a compaction now get only the room the brief leaves, and `tests/brief-fit.test.mjs` fails if
either profile's brief is cut. The briefs have their own budgets in `tests/token-overhead.test.mjs`.

### Before and after (2026-12-15)

Same method, same machine. Before is the first measurement (the real-world rows below are from then and were not
rerun). After is this checkout's skill, which since to-do #570 is the only copy: the trimmed text and the improve
loop's changes were ported into it, and every installer copies it from here.

An earlier version of this table said 11,299 tokens (30,506 characters) for the skill "as installed". That read the
installed file a minute before the trimmed copy (22,662 characters, 8,393 tokens) was installed: the size was of the
copy before the trim. The tool now prints the file it measured, its size and when it last changed, so a stale read
shows.

| Item | Before (tokens) | After (tokens) |
|---|---:|---:|
| Main session start, home profile | 16,540 | 13,557 |
| Coordinator skill body | 12,107 | 9,613 |
| Start-up brief, home profile | 3,518 | 3,007 |
| Per chat message (watcher line + reply command) | 90 | 90 |
| Per worker brief (boilerplate + skill-list entry) | 1,717 | 1,753 |

The start-up cost fell about 18% and the skill body about 21%. The worker brief shape grew a little with the new
coordinator rules (one command per call, keep output small, the fast tier). Chat messages are unchanged.

### Per event

| Item | Characters | Tokens | When |
|---|---:|---:|---|
| Hook context per prompt, tool call or stop | 0 | 0 | every UserPromptSubmit, PreToolUse, PostToolUse, Stop while the watcher runs |
| Watcher line per chat message (header, DICTATED line, LAST) | 120 | 44 | each chat message |
| `--done` reply: the command around the reply text + receipt | 125 | 46 | each answered message |
| `--say` note: the command around the text + receipt | 124 | 46 | each unprompted note |
| `--agent-step` tick: command + receipt | 131 | 49 | each worker step |
| Worker brief boilerplate (the skill's brief shape) | 4,041 | 1,497 | each worker, once |
| Worker report JSON shape | 417 | 154 | each worker, once |
| Past decisions block at its cap (tools/recall.mjs, story #493) | 1,080 | 400 | each worker the coordinator starts, when the owner said something on its topic |
| Hook hand-over (watcher was down), wrapper around one message | 774 | 287 | rare |
| Stop refused because no watcher is alive | 599 | 222 | rare |
| Refusal of a worker brief with steps but no tick line (names the line to add) | 366 | 136 | rare |

The Past decisions block is a cap, not a typical size: it is left out when nothing matches, and it holds whole lines
only. Its 400 tokens were added to the worker budget in tests/token-overhead.test.mjs (after the 10%), a deliberate
choice: up to 400 tokens a worker for fewer repeated corrections (docs/plans/2026-12-23-decision-recall.md).

The Monitor tool's own notification wrapper around a watcher line is Claude Code's, not counted here; the transcript
numbers below include it.

### Real world: 16 main sessions and 369 worker transcripts on one machine

From `--transcripts`, usage fields and sizes only. Tokens are context tokens per API call (input + cache write + cache
read) plus output, summed over calls.

| Main session (the coordinator) | |
|---|---:|
| API calls | 3,793 |
| Chat messages handled (distinct TERMINAL MSG rows) | 192 |
| API calls per chat message | 19.8 |
| Mean context per call | 213,156 tokens |
| Tokens per chat message (all, mostly cache reads) | 4.2 million |
| Output tokens per chat message | 8,277 |
| Roundhouse text re-read per chat message | ~312,000 |
| **Roundhouse share of the main session's context reads** | **7.4%** |

| Workers | |
|---|---:|
| API calls per job | 56 |
| Tokens per job (all, mostly cache reads) | 7.6 million |
| Output tokens per job | 35,380 |
| Roundhouse text re-read per job | ~112,000 |
| **Roundhouse share of a worker's context reads** | **1.5%** |

What the main session's share is made of: the coordinator skill (11 loads, 75,688 tokens loaded), the brief (23,406
tokens over its starts and compactions), CLI calls (1,228 calls, ~214,000 tokens of command and receipt text, the reply
text left out), watcher wrappers (~29,000 tokens over 215 events) and hook notes (11, ~2,500 tokens). Each stays in the
context until the next compaction, so every later call reads it again. Most of that re-reading is cache reads, which
are billed at a tenth of the input price; cache writes cost 1.25 times the input price and output tokens more than
input, so the share of the bill is close to the share of tokens above but not the same.

So: a coordinator session carries about 13,000 tokens of Roundhouse text from the start, and in real use about 7% of
what it reads is Roundhouse's. A worker carries about 1,800 tokens (its brief's boilerplate and the skill-list entry),
about 1.5% of what it reads.

## The token report and its switches (story #194)

The tables above measure the text Roundhouse adds. **Settings > Tokens** (GET /v1/tokens, `bridge/tokens.mjs`; the
same in a terminal: `node tools/token-report.mjs`, `--now <ISO>` to end the week earlier) measures what it all cost:
every API call of the last 7 days in this profile's transcripts, priced per model (`bridge/token-prices.json`), each
call booked in full to one item of four parts (main session, workers, reviewers, watchers), by why the call happened
(to-do #1041; it used to size overhead by the length of Roundhouse text, which missed the calls that text causes).
Every review (code, extra rounds, plan, UI) and every coding or plan-writing worker is baseline: work you would do
anyway. The review switches still cut their reviews: they cut baseline, not overhead.

- **Main session**: each call belongs to the wake that began its turn. Your message (through any road: the watcher,
  the classic watcher's output, the hook handing rows over) is yours, and that turn is split call by call: calls that
  do work are "answering you"; calls that only ran bridge commands, re-armed the watcher or waited are relaying. A
  watcher line (TODO READY, QUEUE READY, TODO IDLE, STALLED, WORK CHECK, PEER MSG, the watcher restarting) is the
  watchers'; a worker's report or wait is relaying. A main session that never ran Roundhouse is plain Claude Code.
- **Bridge-only calls**: a worker's or reviewer's call whose only tools were bridge commands (`--agent-step` ticks,
  receipts) counts in full as overhead.
- **Cache rebuilds**: a worker's or reviewer's call after a pause of 5 minutes or more that writes more than half of a
  context over 40,000 tokens. Its cache-write cost is a rebuild "after going idle" when the call before it ended a turn
  (the agent was resumed or woken), else "after a slow command or wait"; the rest of the call stays with its job.
- **Helpers**: their meta (description, agent type, depth, parent) says worker, reviewer (code, plan, UI) or plan
  writer. A code review is a second round when its worker edited a file after the previous review started; reviewers
  started together (a loop's finders, its triage) are one round. Helpers a worker starts that are not reviewers are
  half overhead in the best estimate (none in the low, all in the high), and the bridge's own chat helper is overhead
  (its sessions are in `sessions.json`).
- **Low, best, high**: each item has a weight in each estimate (`ITEMS` in `bridge/tokens.mjs`); the headline is the
  best estimate, and `overhead.range` and `sources` in the JSON give the rest.
- **Read only**: `<CLAUDE_CONFIG_DIR>/projects`, else the projects folder the profile's own hook reported to the bridge
  (only from a program on this Mac), else nothing: never `~/.claude` by guess. Only `*.jsonl` sessions, subagent files
  and their `.meta.json`; a message id counted once across files. Only counts are served.

The switches (`bridge/token-switches.mjs`, `<state>/token-switches.json`) are read on every use: the bridge checks the
wake switches before it adds a TODO READY, QUEUE READY, TODO IDLE or STALLED line (the rows still show on the board);
the hook (`tools/token-gate.mjs`) checks the spawn switches before an Agent call: Fable for reviewers (a reviewer must
name a non-Fable model), plan review, UI review (the UI brief rule then stops asking for a reviewer line), review
rounds per job (per worker and kind, `<state>/review-rounds/`), workers may start helpers. The work check is the `work`
watcher's own switch. A refusal says which switch and what to do instead.

`tests/tokens-report.test.mjs` checks the report against the audit's figures (within 5%) on a made-up week built to
the audit's measured costs (`tests/helpers/token-audit-fixture.mjs`), and its arithmetic on another made-up folder
(`tests/helpers/token-fixture.mjs`). Both are test data only, never quoted as a measurement.

## How sure these are

- **The token estimate.** Characters / 2.7 is calibrated on this machine's transcripts: the context grew by 2.7-2.8
  characters a token across a coordinator skill load, and by 2.3 (middle half 2.1-2.4, over 3,023 calls) across large
  tool results, which are denser. The common rule of thumb of 4 characters a token would undercount by about a third.
  Expect roughly ±15% on any one item; `--api` gives exact counts.
- **Chat messages** are counted from TERMINAL MSG rows the session read. Rows read some other way (a hand-typed
  `curl` of the bridge) are missed, which makes the per-message numbers high.
- **The main session does more than chat.** It also spawns and tracks workers, reads their reports and runs CLI
  commands for the board. Tokens per chat message is all of that divided by the messages, not the cost of one reply.
- **The share is a lower bound on what Roundhouse causes** and an upper bound on what it adds as text. It counts only
  text Roundhouse puts in the context. It does not count the work its workflow asks for (every job in its own worker,
  proof before done), which plain Claude Code might do differently or not at all; that is a choice of workflow, not
  overhead, and cannot be read from transcripts.
- **One machine, a few weeks.** 16 main sessions, most of them short test sessions; one long session dominates.
  Rerun on your own transcripts.

## Method

`tools/token-overhead.mjs` measures from the checkout, never from retyped copies:

- The SessionStart text is what `tools/bridge-hook.mjs` prints, run as Claude Code runs it, against a stand-in bridge
  on a random local port, in a temporary state folder (the caller's `BRIDGE_*` settings are dropped, so a real bridge
  is never reached). The same run with the watcher marked alive checks that prompts, tool calls and stops get nothing.
- The hook names the watcher beside itself (`~/dev/.../tools/term-watch.sh`), so the text would change with the
  checkout path (a longer path counted more: to-do #979). The tool swaps the checkout's `tools/` path for a fixed
  `/opt/roundhouse/tools` before counting, so the numbers are the same wherever the repo is cloned.
- The watcher line comes from `tools/ear-core.mjs` (`formatRows`), the report shape from `tools/report-result.mjs`,
  the brief shape and the skill from `claude/skills/coordinator/SKILL.md`.
- With `--transcripts <dir>` it reads every `*.jsonl` under the folder (worker transcripts are the ones under
  `subagents/`) and prints only sums: the usage fields of each API call, and the lengths of the texts Roundhouse added
  (recognised by fixed phrases of the hook, the TERMINAL MSG header, the coordinator skill's name, and Bash calls to
  `tools/bridge.mjs`). It keeps a running size of the Roundhouse text in the context (reset at each compaction) and adds
  it at every API call: that is "re-read". No message text is printed or written.

`tests/token-overhead.test.mjs` fails when the main session's fixed overhead grows past 14,913 tokens (home) or
13,569 (generic), or what every worker carries grows past 1,928: the measured sizes plus 10%. Growing past one is a
decision: raise the budget in the test and update the table here together.

## Rerun

```
node tools/token-overhead.mjs                               # fixed + per event
node tools/token-overhead.mjs --transcripts ~/.claude/projects   # + aggregates from your transcripts
ANTHROPIC_API_KEY=... node tools/token-overhead.mjs --api   # exact counts from the token-counting API
```

`--api` uses the token-counting endpoint (`TOKEN_MODEL` picks the model) and never prints the key.
