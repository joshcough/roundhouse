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

- About 13k tokens when the main session starts (and after each compaction), mostly the coordinator skill.
- About 90 tokens per chat message, and about 1.5k per worker brief.
- In real use that is about 7% of what the main session reads and 1.5% of what a worker reads, mostly from the cache.
  Estimates, ±15%. Details and how to measure your own: [docs/token-overhead.md](docs/token-overhead.md).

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
