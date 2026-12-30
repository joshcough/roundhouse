# Roundhouse

One Claude Code session runs your other agents; you watch and answer from a board on your Mac, iPhone, iPad or Android phone.

![The board: Chat, Work, To do and MRs side by side (made-up data)](docs/images/board.png)

Roundhouse is a small local server (the bridge), a web board, and apps (iPhone, iPad, Mac, Android), for people who already use
[Claude Code](https://docs.claude.com/en/docs/claude-code/overview) on a Mac. You talk to one Claude Code session from
the board's chat; it hands bigger jobs to background workers, and you see each worker, the To do list, open pull
requests and permission prompts in one place.

## Install

macOS, Node 18 or newer, git, and Claude Code (logged in).

```sh
git clone https://github.com/joshcough/roundhouse.git ~/src/roundhouse
~/src/roundhouse/install.sh --dry-run   # shows every step; changes nothing
~/src/roundhouse/install.sh             # shows each change and asks before making it
```

The installer sets up the bridge as a launch agent, installs the coordinator skill and the hook into your Claude Code
config, and checks the result. `tools/uninstall-agent-console.sh` removes exactly what it added. Then open
`http://127.0.0.1:<port>/board/` (the installer prints the port) and start `claude` in your code folder. The hook tells
the session to start its watcher (how it hears the board's chat). By hand, the words it is given:
<!-- watch -->Start the watcher with the Bash tool, run_in_background: true, alone in its own response: `zsh ~/src/roundhouse/tools/term-watch.sh` (no --stream, never the Monitor tool: each 30-min Monitor expiry is a paid wake). Idle it costs nothing: it exits only when something needs you, or with WATCH RENEW. Each time it exits, start it again as the FIRST tool call of the turn that handles what it printed.<!-- /watch -->

### If Claude is installing this for you

Claude's Bash tool has no terminal, so it cannot answer the installer's questions. Claude, do this:

1. Run `install.sh --dry-run` and show your user what it will change.
2. Ask them where their code lives and pass `--code <that folder>`. The default is the folder that holds the clone,
   which is wrong if they cloned it to, say, `~/Downloads`.
3. After they OK it, run it again with `--yes`. It edits the hooks in `~/.claude/settings.json` and adds a launch
   agent, so Claude Code will ask them to approve that command (or they can run the same line in Terminal).
4. Tell them to exit this Claude, `cd` to their code folder and start `claude` again.
5. The paths in these docs assume `~/src/roundhouse`; use the paths the installer printed.
6. Permission prompts stay in the terminal until approvals are turned on ([docs/setup.md §6](docs/setup.md#6-approvals-and-the-mac-confirm-dialog)).
7. Next, fill in `coordinator.md` with them (its template:
   [claude/templates/coordinator.generic.md](claude/templates/coordinator.generic.md)).

### Let Roundhouse answer my apps

An app on this Mac (Night Roll, for example) can ask Claude through Roundhouse. That is off until your user wants it,
because it uses their Claude plan. Claude, do this: run the installer once more with `--answer-apps` (a first install can
have it at once): `install.sh --answer-apps --dry-run`, show your user what changes, and after they OK it the same with
`--yes` instead of `--dry-run`. Its port and everything else stay as they are. Then the app's "Use this Mac" connects. Claude
only reads there; it never changes a file for an app. If `claude --version` fails, Claude Code is not installed: do that first.

**New here? Start with [docs/setup.md](docs/setup.md)**: from nothing to talking to Claude from the board, with what the
installer changes, approvals, phones, two profiles, updating, uninstalling and troubleshooting.

**How it fits together: [docs/architecture.md](docs/architecture.md)**, with diagrams of the parts, a message's life
from your phone to the session and back, a worker's lifecycle, and how the live branch and the merge loops land PRs.

The reference for each step by hand and the optional extras (the native app, GitHub To do rows, phone access over
Tailscale, push) is [docs/install.md](docs/install.md). Every CLI command and flag: [docs/cli.md](docs/cli.md).

## Screenshots

A real afternoon, December 24, 2026: nine agents at once, run from a phone. This is the board's Work
panel at web, iPad and phone size.

![Nine agents at work, the web board](docs/images/nine-agents-web.png)

| iPad size | Phone size |
|---|---|
| <img src="docs/images/nine-agents-ipad.png" width="480" alt="Nine agents at work, iPad size"> | <img src="docs/images/nine-agents-phone.png" width="240" alt="Nine agents at work, phone size"> |

The rest have made-up data. More, with what each panel does, in [docs/setup.md](docs/setup.md#5-the-web-board).

| Chat with an approval and a question card | Work: agents, their steps, watchers | Work: a finished worker's report |
|---|---|---|
| ![Chat](docs/images/chat.png) | ![Work](docs/images/agents.png) | ![Finished](docs/images/agents-finished.png) |
| **To do: Needs you** | **To do: Claude's work, with an idle row** | **To do: Catch up** |
| ![To do](docs/images/todo.png) | ![Claude's work](docs/images/todo-idle.png) | ![Catch up](docs/images/catch-up.png) |
| **To do as a graph** | **MRs: stacked pull requests** | **MRs as a graph** |
| ![To do graph](docs/images/todo-graph.png) | ![MRs](docs/images/changes-list.png) | ![MRs graph](docs/images/changes-graph.png) |

Settings (the gear) has tabs: General with Text size, Connection, Watchers, Add-ons and Advanced. A watcher's row opens
its card: what it checks, when it runs next and its last passes.

| Settings, General | Settings, Add-ons | A watcher's card |
|---|---|---|
| ![Settings, General](docs/images/settings.png) | ![Settings, Add-ons](docs/images/settings-add-ons.png) | ![A watcher's card](docs/images/watcher.png) |

The app on an iPhone and an iPad, in its demo mode (Settings, Connection, **Try the demo**: no Mac needed):

| iPhone: Chat | iPhone: Work | iPhone: To do | iPad: the whole board |
|---|---|---|---|
| <img src="docs/images/app-iphone-chat.png" width="190" alt="iPhone, Chat"> | <img src="docs/images/app-iphone-work.png" width="190" alt="iPhone, Work"> | <img src="docs/images/app-iphone-todo.png" width="190" alt="iPhone, To do"> | <img src="docs/images/app-ipad-board.png" width="300" alt="iPad, the whole board"> |

## What it does

- **One coordinator.** One Claude Code session takes your messages and sends work to background workers. Work shows
  each one with its steps ("Now · 4 agents · 1 needs you"); Jobs, Services and Watchers are filters beside it.
- **To do by whose move it is.** Needs you, Claude's work and Later. Rows can wait on a pull request, a worker or
  another row and tick themselves when that finishes. A row of Claude's that nobody is on gets an orange Idle chip.
- **Questions with a default.** When Claude needs you, it asks on the board with options and a default it takes if you
  do not answer in time.
- **Checked builds and reviews.** Workers can run `build-loop` and `review-loop`: a builder agent writes, a separate
  read-only checker agent judges from the diff and the logs, and a ledger on disk gates the push
  ([docs/dev-skills.md](docs/dev-skills.md)).
- **Stories.** Outcomes with acceptance criteria, blocked-by links and one planned order, kept in GitHub Issues by one
  command line and a skill, so a pull request that says `Closes #12` closes its story ([docs/stories.md](docs/stories.md)).
- **Approvals where you are.** Permission prompts can be answered from the board (with a Mac confirmation) or from the
  phone app (behind Face ID).
- **Watchers.** Small scheduled checks on the Mac, with no AI, that turn CI failures, issues, pull requests, a full
  disk or merged worktrees into To do rows ([docs/setup.md](docs/setup.md#watchers)).
- **New versions when you want them**: right away, with a button, or only when you say so
  ([docs/installs.md](docs/installs.md)).
- **Add-ons.** Optional features in their own folders, installed from Settings: dictation on the Mac is the first
  ([docs/add-ons.md](docs/add-ons.md)).
- **Compact.** With tmux, a Compact button in the header (or a Settings switch for when all work is finished) tells
  the main Claude to run `/compact` ([docs/compact.md](docs/compact.md)).
- **Updates and limits.** The apps show an **Install update** chip when the Mac has a newer build, and the bridge caps
  how many agents run at once across the machine.
- **It keeps its place.** The header's chip says how the board is connected (Direct, the relay, or Demo in the app) and
  opens Settings on Connection. A board opened again shows the rows it had at once and downloads only what changed.

## What it costs in tokens

Roundhouse runs more Claude calls than plain terminal Claude Code: a coordinator session that relays, workers that
wait and pick up again, bridge commands. These numbers are one person's home use on one Mac, at list prices, from the
built-in report (`node tools/token-report.mjs`), checked by an independent re-count and a separate reviewer. Your own
use will differ.

**Measured: the 24 hours after the first token cuts** (#209, #211; live 2026-12-16 11:55 UTC, measured to 2026-12-17
11:55 UTC), against the week before them:

| | Before: 5 full days | Before: week average | After: 24 hours |
|---|---:|---:|---:|
| Total cost a day | $388 | $437 | $517 |
| Overhead, by the report's rules (best estimate) | $96, 25% | $122, 28% | $105, 20% |
| Overhead range (low to high) | 14% to 34% | 13% to 37% | 16% to 26% |
| Overhead counting the warm-wait check-ins (see below; corrected by #1350) | about 25% | about 28% | **$115, 22%** |

The week average includes the day just before the cuts ($1,067, an outlier) and holds only 6.4 days of data; the five
full days before that day are the fairer line. One day after is not a trend: it was a busy day (88 agents started by
the coordinator and 69 started by other agents, against 70 and 21 a day before), and four more changes (#214 to #217)
landed in its first hour.

**What the cuts did.** They moved cost more than they cut it:

| Source | Before (week, a day) | After (a day) | What changed |
|---|---:|---:|---|
| Cache rebuilds in workers and reviewers after going idle 5+ minutes | $43 (9.8% of cost) | $4 (0.8%) | Workers no longer sit idle past their 5-minute cache |
| Warm-wait check-ins (a call every few minutes instead of one long wait) | about $0 | $17 (3.4%), 397 calls, about 4¢ each | New; the report now counts them as overhead (#1350). The first count, $48, also held the calls that start the command, which are the job's own work |
| Cache rebuilds after a slow command or wait | $31 | $25 | |
| The coordinator session, all of it | $63 (941 calls, 6.7¢ each) | $67 (1,019 calls, 6.6¢ each) | Not cut: each call re-reads about 220k tokens of context |
| Bridge-only calls in workers and reviewers (step ticks, waiting on a helper, merge queue), check-ins listed separately above | $10 (177 calls) | $20.48 (437 calls) | Up: more agents, and waiting on a helper is a bridge command |
| Helpers a worker started | $14 | $12 | |

**Correction (#1350):** an earlier version of this section said the check-ins cost $48 a day and overhead was about
29%. That overcounted: it took every call that ran warm-wait, including the calls that start the command, which do the
job itself. Check-ins alone cost $17.39 that day (397 calls), and overhead counting them was $114.94 a day, 22% of cost
(the report counts them as overhead since #1350). A wait that costs no call at all (as #209 did for the
watcher) is cheaper only for waits over about 72 minutes: a check-in costs about 4.8¢, a cache rebuild on return about
88¢, and that day every warm-wait run ended within 15 minutes. So waits stay warm, with full 4-minute steps (half the
check-ins came early), and switch to the zero-call wait past 72 minutes
([docs/token-overhead.md](docs/token-overhead.md), "Waits: check-ins or one long wait").

**An 8-hour workday** (overhead against the work itself, reviews included). Method: overhead = the owner's chat
allowance plus workers x 8 hours x the overhead per worker-hour measured on that day; the work is priced the same way.

| 8 hours | Overhead | Work | Overhead share |
|---|---:|---:|---:|
| Home, light (1 worker) | about $34 | about $96 | 26% |
| Home, typical (2 workers) | about $58 | about $191 | 23% |
| Home, pushed hard (3 workers) | about $81 | about $287 | 22% |
| A work setup (Opus reviews, Sonnet implementation), light | about $28 | about $52 | 35% |
| A work setup, typical | about $46 | about $104 | 31% |
| A work setup, pushed hard | about $64 | about $156 | 29% |

The 3-worker case is extrapolated: three workers for 8 straight hours never happened, and it assumes overhead grows
in line with the number of workers. The work-setup rows re-price the same measured tokens by who ran them.

The fixed text Roundhouse adds did not change and is small: about 14,900 tokens in the coordinator's context (brief
and skill), and 44 to 49 tokens for a watcher line, a reply or a step tick
([docs/token-overhead.md](docs/token-overhead.md)). The cost is the number of calls, each re-reading a large context,
not the text.

By model, the day after: Opus 5.5 $349 (67% of cost), Fable 5.2 $143 (28%), Sonnet 5.5 $25 (5%). Reviews are work you would do anyway, so they
are baseline, not overhead: reviewers cost $131 a day (25%), almost all of it Fable, with 55 UI reviews that day. Each
kind of review has its switch (below).

How each piece is counted: the low end counts the coordinator less its real answering, and the bridge-only calls; the
best estimate adds the answering (plain Claude Code would do that work in its own session, without the coordinator's
context), the rebuilds after going idle and half the helpers; the high end counts every rebuild and helper in full.
Each call is counted once, in one row. Watchers are scripts and use no model: what they cost is the main-session turn
each one wakes. Per wake, the day after:

| Watcher wake | A day | Per wake | Switch that cuts it |
|---|---:|---:|---|
| Watcher exits (most deliver a line; the rest are its wait running out) | 127 | 10.2¢ | none |
| Ready to-dos (TODO READY, QUEUE READY) | 39 | 24.3¢ | Wake Claude when a to-do is ready |
| Messages from another bridge (PEER MSG) | 1 | 40¢ | none |
| Idle and stalled work (TODO IDLE, STALLED) | 0 | 18¢ the week before | Wake Claude about idle or stalled work |
| Work check (WORK CHECK) | 0 | 13¢ the week before | Work check every 10 minutes |

A wake's cost is mostly re-reading the main session's context, so it grows with the context.

| Review | Which model runs it | Switch that cuts it |
|---|---|---|
| Code review, first round | Fable, or Opus with **Fable for reviewers** off | none |
| UI reviews | Fable, or Opus with **Fable for reviewers** off | UI review |
| Plan reviews | Fable, or Opus with **Fable for reviewers** off | Plan review |
| Extra review rounds | Fable, or Opus with **Fable for reviewers** off | Review rounds per job |

**Settings > Tokens** on the board (and `node tools/token-report.mjs` in a terminal) shows where this profile's tokens
went over the last 7 days, by part and item, with the switches beside them. It reads only this profile's own Claude Code
transcripts on this Mac (counts, never their text; no account, key or other profile). It books every API call, in full,
to the one reason it happened: a call that exists only because of the bridge (a wake, a relay turn, a watcher re-arm, a
bridge-only call in a worker) counts in full, however short its text. The board shows the best estimate; the terminal
report and the JSON also give the low and high ends.

How it is proved: the token count of every API call is exact, from the usage Claude Code records in its transcripts,
priced per model from `bridge/token-prices.json`. Two independent re-counts of the transcripts (each call counted once
by its message id) match the report's totals to the cent in every window above. Which calls count as overhead is a
judgement, which is why the range is given and the polls are shown apart. How the 24-hour window was measured (the
report takes whole days, so two runs are subtracted) is in [docs/token-overhead.md](docs/token-overhead.md).
`tests/tokens-report.test.mjs` checks the report's arithmetic on made-up transcripts; those are test data only, never
quoted as a measurement.

The switches are per bridge, saved in its state folder, and apply to the next job with no restart.

### How much of the plan is left

Claude Code knows how much of a Pro or Max plan's 5-hour and weekly limits is used (and, behind a Claude apps gateway,
a work account's spend limit). Roundhouse keeps a copy each time Claude answers, at no cost: add this to the profile's
`settings.json` (the board's Settings > Tokens shows the line with this Mac's path):

```json
"statusLine": {"type": "command", "command": "node ~/roundhouse/tools/statusline-usage.mjs"}
```

The Work tab then says what is left and when it resets; Settings > Tokens lists every window. Nothing is fetched and no
login is read: the status line hands over the numbers from Claude's own last answer, and the bridge keeps only those
(`<state>/plan-usage.json`). Already have a status line? Pipe the same input to `statusline-usage.mjs --quiet` from it.
An account with a monthly allotment may send its status line nothing: there the **Plan usage** watcher (Settings >
Watchers, on by default) asks Claude Code for the figures behind `/usage` every 10 minutes, dollars included, with no
model turn and no tokens. On a bridge started without Claude (`--no-claude`) it is off until you switch it on there.
To size the worker count from it, add `- pace by plan: on` under `## Limits` in coordinator.md: the number of workers
at once then follows the share left against the time left to each reset (never above `workers:`, none when a limit is
used up). Without that line the fixed `workers:` count applies. Sources and reliability:
[docs/plans/2026-12-21-plan-usage.md](docs/plans/2026-12-21-plan-usage.md).

## Trust model

- The bridge listens on `127.0.0.1` only and refuses requests from other web pages. It never starts Claude by itself.
- Any program running as you on that Mac can read the chat and post to it. A chat message is an instruction to an agent
  that can run commands: whoever can post to the bridge can steer Claude. Fine for a one-person Mac; think before
  using it on a shared one.
- Phone access opens the bridge to your tailnet. Approvals from the phone are taken only from devices you list.

More in [docs/architecture.md](docs/architecture.md#11-decisions).

## Layout

| Folder | What |
|---|---|
| `bridge/` | The server (Node, no dependencies), its add-ons (`bridge/addons/`) and the built board |
| `board/` | The board's source (PureScript) |
| `relay/` | The optional relay for phones away from the Mac (a Cloudflare Worker) |
| `tools/` | Launcher and CLI, launch agent, hook, watcher, doctor, installer |
| `claude/` | The coordinator skill, the stories skill, the dev skills (build-loop, review-loop) and their agents, Claude Code hooks |
| `app/`, `swift/` | The native app (iPhone, iPad, Apple Silicon Mac) |
| `android/` | The Android app: the board in a Capacitor shell ([docs/android.md](docs/android.md)) |
| `tests/` | The node tests |
| `docs/` | Setup, install, CLI, architecture, add-ons, the app |
| `changelog.d/` | One file of changelog lines per branch |

## Development

```sh
nice -n 15 tools/test-clean-home.sh              # the whole suite (one at a time per repo; it waits its turn)
npm test                                         # the node tests alone (tests/docs-check.test.mjs checks the docs against the code)
node tools/docs-check.mjs --write                # regenerate docs/cli.md after a CLI flag change
cd board && npm ci && npx spago test && npm run build   # the board
cd swift && swift test                           # the Swift package
node board/tools/readme-shots.mjs                # retake the board pictures in docs/images from made-up rows
```

- Built files (`bridge/board/`, `app/vendor/`) are made on main only: a branch changes the sources, and CI rebuilds
  them after the merge. `node tools/built-files.mjs --restore` puts them back after a local build.
- A change adds its changelog lines as `changelog.d/<branch>.md` (`app/changelog.d/` for the app), never under
  "Unreleased" in `CHANGELOG.md`.

More in [docs/setup.md](docs/setup.md#generated-files-and-the-changelog).

## Acknowledgements

The review method in the review loop (finding kept apart from triage, intent and standards reviewed separately, a
self-audit on every finding, evidence for every claim) is adapted from
[oh-my-claudecode](https://github.com/Yeachan-Heo/oh-my-claudecode) (MIT); see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).

## Licence

Apache-2.0, see [LICENSE](LICENSE). The licence covers the code, not the name Roundhouse or the app icon.
