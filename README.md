# Roundhouse

One Claude Code session runs your other agents; you watch and answer from a board on your Mac, iPhone or iPad.

![The board: Chat, Work, To do and MRs side by side (made-up data)](docs/images/board.png)

Roundhouse is a small local server (the bridge), a web board, and a native app, for people who already use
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
<!-- watch -->Start the watcher ONCE with the Monitor tool: `Monitor({command: "zsh ~/src/roundhouse/tools/term-watch.sh --stream", description: "bridge watcher (term-watch.sh --stream)", timeout_ms: 3600000})`. Each line it prints wakes you; it never exits on a message, so start it again only when the Monitor ends. No Monitor tool: run `zsh ~/src/roundhouse/tools/term-watch.sh` in the background, alone in its own response, and start it again each time it exits.<!-- /watch -->

**New here? Start with [docs/setup.md](docs/setup.md)**: from nothing to talking to Claude from the board, with what the
installer changes, approvals, phones, two profiles, updating, uninstalling and troubleshooting.

The reference for each step by hand and the optional extras (the native app, GitHub To do rows, phone access over
Tailscale, push) is [docs/install.md](docs/install.md). Every CLI command and flag: [docs/cli.md](docs/cli.md).

## Screenshots

All with made-up data. More, with what each panel does, in [docs/setup.md](docs/setup.md#5-the-web-board).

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
- **Add-ons.** Optional features in their own folders, installed from Settings: dictation on the Mac is the first
  ([docs/add-ons.md](docs/add-ons.md)).
- **It keeps its place.** The header's chip says how the board is connected (Direct, the relay, or Demo in the app) and
  opens Settings on Connection. A board opened again shows the rows it had at once and downloads only what changed.

## What it costs in tokens

Every part of Roundhouse that costs tokens is counted, and the costly ones can be turned off. **Settings > Tokens** on
the board shows where this Mac's Claude tokens went over the last 7 days, per day and per week, split into the main
session, workers, reviewers, watchers, hooks and briefs, and skills. The headline is what Roundhouse **adds** beyond
plain terminal Claude Code; the work you would do anyway (your asks, coding agents, every review) is shown apart.
It reads only this profile's own Claude Code transcripts on this Mac (counts, never their text; no account, key or
other profile). `node tools/token-report.mjs` prints the same in a terminal.

Measured on one Mac on 2026-12-16 with `node tools/token-report.mjs`: one person's heavy week of home use (7 days, all
with use), at list prices. Shares are of that week's whole Claude cost; your own week will differ, and Settings >
Tokens shows it.

| Added by Roundhouse | Share of total cost | Per wake | Which model runs it | Switch that cuts it |
|---|---:|---:|---|---|
| Helpers a worker started | 4.0% | | the model picked for each job | Workers may start helpers |
| Relaying worker reports and waits | 3.1% | | the main session's model | none |
| Watcher restarts (its wait ran out) | 2.0% | 10.5¢ | watcher: a script, no model; the wake: the main session's model | none |
| Ready to-dos (TODO READY, QUEUE READY) | 1.2% | 13.1¢ | watcher: no model; the wake: the main session's model | Wake Claude when a to-do is ready |
| Worker briefs (written and re-read) | 0.7% | | the main session's model writes, the worker's model reads | none |
| Step ticks and receipts in workers and reviewers | 0.5% | | that worker's or reviewer's model | none |
| Watcher lines read | 0.3% | | the main session's model | none |
| Replies, notes and other bridge commands | 0.3% | | the main session's model | none |
| Coordinator skill | 0.3% | | the main session's model | none |
| Plan writers | 0.1% | | the model picked for each job | none (part of a workflow you choose) |
| Start-up brief and hook notes | 0.1% | | the main session's model | none |
| Idle and stalled work (TODO IDLE, STALLED) | 0.1% | 15.2¢ | watcher: no model; the wake: the main session's model | Wake Claude about idle or stalled work |
| Messages from another bridge (PEER MSG) | 0.1% | 13.9¢ | watcher: no model; the wake: the main session's model | none |
| Work check (WORK CHECK) | <0.1% | 9.5¢ | watcher: no model; the wake: the main session's model | Work check every 10 minutes |
| **All overhead** | **13%** | | | |
| Work you would do anyway (your asks, coding workers, every review) | 87% | | | |

Reviews are work you would do anyway, so they count as baseline, but each kind still has its switch:

| Review | Share of total cost | Which model runs it | Switch that cuts it |
|---|---:|---|---|
| Code review, first round | 7.0% | Fable, or Opus with **Fable for reviewers** off | none |
| UI reviews | 4.6% | Fable, or Opus with **Fable for reviewers** off | UI review |
| Plan reviews | 2.6% | Fable, or Opus with **Fable for reviewers** off | Plan review |
| Extra review rounds | 0% (none that week) | Fable, or Opus with **Fable for reviewers** off | Review rounds per job |

A wake is one turn of the main session started by a watcher line; its cost is mostly re-reading the session's context,
so it grows with the context. That week 78% of the reviewers' cost was Fable.

How it is proved: the token counts are exact, from the usage Claude Code records in its transcripts, priced per model
from `bridge/token-prices.json`. Which item each count is booked to is an estimate (see below).
`tests/tokens-report.test.mjs` checks the report's arithmetic (the parts add up to the total, the overhead items add
up to the overhead) on a made-up projects folder; that folder is used only by the tests, never for these numbers.

How it is measured: the tokens of every API call come from the usage Claude Code records in the transcripts (exact),
priced per model from `bridge/token-prices.json`. Which wake a main-session call belongs to (the line or message
before it), how a call's new tokens split between the text that arrived in it, and whether an agent is a worker,
reviewer or plan writer are estimates, and the view says so. A wake costs one or more calls that re-read the main
session's whole context: about context size x the cache-read price, so with a 200k-token context on Opus about $0.04
a call; your own numbers are in Settings > Tokens. The fixed text sizes (the brief, the skill, a watcher line) are in
[docs/token-overhead.md](docs/token-overhead.md).

The switches are per bridge, saved in its state folder, and apply to the next job with no restart.

## Trust model

- The bridge listens on `127.0.0.1` only and refuses requests from other web pages. It never starts Claude by itself.
- Any program running as you on that Mac can read the chat and post to it. A chat message is an instruction to an agent
  that can run commands: whoever can post to the bridge can steer Claude. Fine for a one-person Mac; think before
  using it on a shared one.
- Phone access opens the bridge to your tailnet. Approvals from the phone are taken only from devices you list.

More in [docs/architecture.md](docs/architecture.md).

## Layout

| Folder | What |
|---|---|
| `bridge/` | The server (Node, no dependencies), its add-ons (`bridge/addons/`) and the built board |
| `board/` | The board's source (PureScript) |
| `relay/` | The optional relay for phones away from the Mac (a Cloudflare Worker) |
| `tools/` | Launcher and CLI, launch agent, hook, watcher, doctor, installer |
| `claude/` | The coordinator skill, the stories skill, the dev skills (build-loop, review-loop) and their agents, Claude Code hooks |
| `app/`, `swift/` | The native app (iPhone, iPad, Apple Silicon Mac) |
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
