# Token overhead: what Roundhouse adds to a Claude Code session

Roundhouse runs inside ordinary Claude Code sessions. This page counts the tokens it adds on top of plain Claude Code:
text it puts into the context (the session-start brief, the coordinator skill, hook notes, watcher lines, CLI receipts)
and text it makes the model write (CLI commands). The user's own words and the replies themselves are not counted: a
plain session reads and writes those too.

Rerun it any time: `node tools/token-overhead.mjs` (add `--json`, `--api`, or `--transcripts <dir>`; see the end).

## What it costs (the week to 2026-12-16)

These numbers are from the week before the token cuts that went live on 2026-12-16 at about 19:55 PST (UTC+8) (#209,
#211): 2026-12-10 to the cut, one person's heavy week of home use on one Mac, at list prices, from the built-in report
(`node tools/token-report.mjs --now 2026-12-16T19:55:00+08:00`). They are the cost before the cuts; the after-measure is
a separate job. That week cost $437 a day in all; **Roundhouse overhead was about $122 a day, 28% of total Claude cost
(range $56 to $160, 13% to 37%)**. Its sources:

| Source | A day | Share of total cost | Which model runs it | Switch that cuts it |
|---|---:|---:|---|---|
| The coordinator session, all of it (answering you $17, relaying and watcher wakes $46) | $63 | 14% | the main session's model | none |
| Cache rebuilds in workers and reviewers after a pause of 5 minutes or more (after going idle $43, after a slow command or wait $31) | $73 | 17% (10% after going idle) | that worker's or reviewer's model | none |
| Bridge-only calls in workers and reviewers (1,241 step ticks and receipts that week) | $10 | 2.3% | that worker's or reviewer's model | none |
| Helpers a worker started | $14 | 3.1% (half counted in the best estimate) | the model picked for each job | Workers may start helpers |

Low ($56): the coordinator less its real answering, and the bridge-only calls. Best ($122): the whole coordinator, the
bridge-only calls, the rebuilds after going idle, half the helpers. High ($160): every row in full. An independent audit
of the same week found $58 / $120 / $165 (and $432 a day in all): the report is within 5% of each. Its bridge-only and
helper rows are lower than the audit's ($11 and $18) because the report books each call once: a helper's rebuilds and
tick calls are in those rows, not in the helpers' row.

Watchers are scripts and use no model; a watcher wake is one main-session turn and cost 11.9-18.0 cents that week.
Reviews count as work you would do anyway. The README's "What it costs in tokens" has the per-wake and review tables
with their switches. Token counts are exact (transcript usage); which calls count as overhead is a judgement, hence the
range.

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
| Hook hand-over (watcher was down), wrapper around one message | 774 | 287 | rare |
| Stop refused because no watcher is alive | 599 | 222 | rare |
| Refusal of a worker brief with steps but no tick line (names the line to add) | 366 | 136 | rare |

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
