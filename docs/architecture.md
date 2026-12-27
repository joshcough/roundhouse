# Architecture

How Roundhouse fits together: the bridge on your Mac, the board, the native and Android apps, the Claude Code side
(hook, watcher, coordinator, workers), the stores behind each panel, the live branch and the merge loops, and the relay
for phones away from home. Each part's own reference is linked from its section; this page is the map.

Contents:

1. [The parts](#1-the-parts) (component diagram)
2. [The bridge](#2-the-bridge): state folder, HTTP API, hooks, watchers
3. [The board](#3-the-board)
4. [The native app and the Android app](#4-the-native-app-and-the-android-app)
5. [A message's life](#5-a-messages-life) (phone to session and back)
6. [Coordinator and workers](#6-coordinator-and-workers) (worker lifecycle)
7. [To do, stories and changes](#7-to-do-stories-and-changes)
8. [The live branch and the merge loops](#8-the-live-branch-and-the-merge-loops) (live/merge flow)
9. [The relay and push](#9-the-relay-and-push)
10. [Install paths](#10-install-paths)
11. [Decisions](#11-decisions)

## 1. The parts

```mermaid
flowchart LR
  subgraph DEVICES["Where you are"]
    BROWSER("Board in a browser<br/>on the Mac")
    IOS("iPhone, iPad or Mac app<br/>(the board in a native shell)")
    DROID("Android app<br/>(the board in Capacitor)")
  end

  subgraph MAC["Your Mac"]
    BRIDGE["Bridge<br/>bridge/server.mjs, Node, no dependencies<br/>127.0.0.1 only"]
    STATE[("State folder<br/>~/.roundhouse-bridge")]
    WATCHERS["Built-in watchers<br/>scheduled scripts, no AI"]
    HOOK["Hook<br/>tools/bridge-hook.mjs"]
    TW["Watcher<br/>tools/term-watch.sh"]
    COORD["Coordinator<br/>the one main Claude Code session"]
    WORKERS["Workers<br/>background agents, one worktree each"]
    CLI["CLI<br/>tools/bridge.mjs"]
    LIVE["live branch + live-merge<br/>tools/live.sh, tools/live-merge.mjs"]
    AGENT["Launch agent<br/>tools/bridge-agent.mjs"]
  end

  subgraph CLOUD["Outside"]
    FORGE["GitHub or GitLab<br/>(gh / glab, your own login)"]
    RELAY["Relay<br/>ntfy.sh or your own Cloudflare Worker"]
    APNS["Apple Push"]
  end

  BROWSER -- "keyed HTTP" --> BRIDGE
  IOS -- "Tailscale address" --> BRIDGE
  IOS -. "sealed messages" .-> RELAY
  DROID -. "sealed messages" .-> RELAY
  RELAY -. "outbound only" .-> BRIDGE
  BRIDGE --- STATE
  AGENT -- "starts, restarts" --> BRIDGE
  WATCHERS -- "rows" --> BRIDGE
  WATCHERS --> FORGE
  TW -- "long poll" --> BRIDGE
  TW -- "exits: wakes" --> COORD
  COORD -- "hook events" --> HOOK
  WORKERS -- "hook events" --> HOOK
  HOOK --> BRIDGE
  COORD -- "spawns" --> WORKERS
  COORD -- "--done, --say, --todo-add" --> CLI
  WORKERS -- "--agent-step, --merge-queue" --> CLI
  CLI --> BRIDGE
  WORKERS -- "push, PR" --> FORGE
  WORKERS -- "--try, --build" --> LIVE
  LIVE -- "merge green PRs" --> FORGE
  BRIDGE -- "push" --> APNS
  APNS --> IOS
```

| Part | What it does | Where |
|---|---|---|
| Bridge | Local HTTP server: chat, To do, Work rows, the changes panel, cards, watchers, settings. Never starts Claude itself in the installed setup (`--no-claude`). | `bridge/` |
| Board | The web UI (PureScript, Halogen). Built on main into `bridge/board/`, so a user needs no PureScript tools. | `board/` (source), `bridge/board/` (built) |
| CLI and launcher | Runs the bridge; `--say`, `--done`, `--todo-add`, `--agent-*`, `--merge-queue` and the rest are how Claude talks to it. Every flag: [cli.md](cli.md). | `tools/bridge.mjs`, `bridge/cli.mjs` |
| Launch agent | Starts the bridge at login and restarts it when it stops. | `tools/bridge-agent.mjs`, `bridge/launchd/` |
| Hook | Turns Claude Code's hook events into Work rows, approval cards and the session-start brief; guards the end of a turn. | `tools/bridge-hook.mjs`, `tools/hook-entries.mjs`, `docs/ai-brief-generic.md` |
| Watcher | Long-polls the bridge and exits with a line when something needs the session; the exit wakes Claude. | `tools/term-watch.sh` |
| Coordinator skill | How the main session takes asks, spawns workers, tracks them and reports. | `claude/skills/coordinator/` |
| Dev skills | `build-loop`, `review-loop`, the stories skill, the builder and verifier agents. | `claude/skills/`, `claude/agents/` ([dev-skills.md](dev-skills.md)) |
| Native app | The board in a native shell for iPhone, iPad and Apple Silicon Mac, plus push, Allow / Deny, dictation, Siri. | `app/`, `swift/` ([app.md](app.md)) |
| Android app | The board in a Capacitor shell; reads and chats over the relay, never approves. | `android/` ([android.md](android.md)) |
| Relay | Optional: carries sealed messages between the bridge and a device away from home. | `relay/`, `bridge/phonerelay.mjs` ([phone-approvals.md](phone-approvals.md)) |
| Live branch and merge loops | Runs PRs that passed locally before GitHub merges them; merges them once GitHub agrees. | `tools/live.sh`, `tools/live-merge.mjs`, `tools/merge-queue.mjs` |
| Installer | One command, shows and asks before every change, exact uninstall. | `install.sh`, `tools/install-agent-console.mjs` |

## 2. The bridge

One Node process (`bridge/server.mjs`), plain ES modules, no runtime dependencies. It binds `127.0.0.1`; everything
that reaches it from elsewhere comes through Tailscale (`tailscale serve`) or the relay. Each panel has its own
module, and most modules are pure (their only imports are `node:fs` and `node:path`, held by tests), so a new way out
of the Mac cannot be added without a test being edited.

| Module | Holds |
|---|---|
| `bridge/queue.mjs` | The chat queue (`terminal.json`) and the notes back (`inbox.json`) |
| `bridge/agents.mjs` | Work rows: workers, helpers, jobs, services, their steps and reports |
| `bridge/todos.mjs` | To do rows: for-you, for-claude, results, open questions, their waits and ticks |
| `bridge/changes.mjs` | The changes panel (PRs or MRs), written by the Changes watcher |
| `bridge/stories-store.mjs` | The stories snapshot from GitHub Issues |
| `bridge/mergequeue.mjs` | The merge queue (`merge-queue.json`) |
| `bridge/reports.mjs` | Handles a worker's clean report without waking the coordinator |
| `bridge/watchers.mjs` | The watcher table, schedules and their rows |
| `bridge/workcheck.mjs` | The Work check: names stuck jobs every 10 minutes |
| `bridge/board.mjs` | The board's routes, its key and the app-board gate |
| `bridge/search.mjs` | Search everything: one scan over the thread, to-dos, workers and MRs, grouped, newest first |
| `bridge/pictures.mjs` | Every picture of the chat, both ways, for the board's Pictures view |
| `bridge/phonerelay.mjs`, `bridge/localrelay.mjs` | The relay link and the bridge's own small relay for a browser paired by address |
| `bridge/apns.mjs` | Apple Push |
| `bridge/peer.mjs` | The peer mailbox between two bridges on one Mac (files, never HTTP) |
| `bridge/tokens.mjs`, `bridge/token-switches.mjs` | Settings > Tokens and the switches beside it |
| `bridge/addons.mjs`, `bridge/addons/` | Optional features installed from Settings |

### The state folder

`~/.roundhouse-bridge` by default (a second profile gets its own). Plain JSON files, each written under a lock:

| File | What |
|---|---|
| `terminal.json`, `inbox.json` | Your messages to Claude, Claude's notes back |
| `agents.json` | Work rows |
| `todos.json` | To do rows |
| `changes.json`, `stories.json` | The changes panel and the stories snapshot |
| `merge-queue.json` | PRs waiting for green checks |
| `asks.jsonl` | Permission and question cards, one line per event |
| `hook.json` | The hook's profile: code folders, apps, `uiBrief`, `maxRunning` |
| `watchers.json`, `watchers-state.json`, `watchers-history.json` | Which watchers are on, their memory, their last passes |
| `settings.json`, `code-host.json`, `token-switches.json` | Bridge settings, GitHub or GitLab, the token switches |
| `board-key` | The board's key, reused across restarts |
| `phone-relay/` | Paired devices and their channel keys (only when the relay is on) |
| `peer-inbox/` | Messages from a peer bridge (only when the peers file names this bridge) |
| `live-repos.json` | Every repo that recorded a pass in its live branch, for `live-merge.mjs --recorded` |

### The HTTP API

All under `/v1/`. Writes that change what Claude does (adding a to-do, a change row, a story snapshot) are taken only
from a process on this Mac. The board's routes need its key; the app's routes need the app key or a relay channel.

| Routes | Used by | For |
|---|---|---|
| `POST /v1/terminal`, `GET /v1/terminal?since=` | apps and board; the watcher | Send a message; the watcher's long poll |
| `POST /v1/terminal/done`, `/v1/terminal/read`, `/v1/terminal/react` | CLI | Answer a message, mark it read, react |
| `GET /v1/inbox?since=` | apps and board | Claude's notes and read ticks |
| `GET /v1/status` | everyone | One call with the session's state, open cards and counts |
| `/v1/asks`, `/v1/asks/:id`, `/v1/questions`, `/v1/grants` | hook, apps | Approval and question cards; the decision |
| `/v1/agents`, `/v1/agents/auto`, `/v1/agents/:id` | CLI, hook | Work rows: hand-made rows and the hook's automatic ones |
| `/v1/todos`, `/v1/todos/graph` | CLI, apps | To do rows and what waits on what |
| `/v1/changes`, `/v1/stories`, `/v1/merge-queue` | watchers, CLI | The changes panel, stories, the merge queue |
| `GET /v1/diff` (`agent=` or `change=`, `file=`) | board, apps | A Work or MRs row's changed files and one file's diff, read from git on the tap (`bridge/diff.mjs`) |
| `/v1/watchers`, `/v1/bridge/settings`, `/v1/code-host`, `/v1/tokens` | board | Settings |
| `/v1/ai-session`, `/v1/ai-session/heartbeat` | hook | Which session is the one main session, and whether it listens |
| `/v1/phone`, `/v1/phone/pair`, `/v1/apns/register` | board, app | Pairing a device, registering for push |
| `/v1/shot`, `/v1/images`, `/v1/file` | apps | Pictures and files sent with a message |
| `/v1/addons`, `/v1/transcribe`, `/v1/parts` | board, apps | Add-ons: dictation, writers |
| `GET /v1/board/search?q=` | board, apps | Search everything: the board's own thread (archive too), to-dos, workers and MRs (`bridge/search.mjs`) |
| `GET /v1/board/pictures?before=&limit=` | board, apps | Every picture of the board's own thread, archive too, newest first: the messages that carry them, with their words (`bridge/pictures.mjs`); the pictures come from `/v1/images/<id>` and `/v1/shots/<name>` (`?thumb=1` 1024 px, `?thumb=2` 400 px) |
| `GET /board/` | browser | The board, with its key written into the page |

### The hook

`tools/bridge-hook.mjs` is registered on 11 Claude Code events (`tools/hook-entries.mjs`): SessionStart,
PreToolUse, PermissionRequest, PermissionDenied, PostToolUse, PostToolUseFailure, UserPromptSubmit, SubagentStart,
SubagentStop, SessionEnd and Stop.

- **SessionStart** registers the one main session (a second one is refused) and prints the short brief that asks it
  to start the watcher.
- **SubagentStart, PreToolUse, PostToolUse, SubagentStop** make and move the Work rows: no model writes them. The row's
  steps come from the brief's numbered list; the report comes from the worker's final handback.
- **PermissionRequest** becomes an approval card (it waits up to 10 minutes for an answer, else the prompt stays at
  the terminal). **PermissionDenied** becomes a refusal card a worker can retry.
- **Stop** guards the end of a turn: no ending with the watcher off or a message owed an answer.
- Heartbeats from these events tell the board whether the session is live, busy, deaf or offline.

### Watchers

Two kinds, both "watchers" in the docs:

- **The session's watcher**, `tools/term-watch.sh`: one background command in the main session. It parks on
  `GET /v1/terminal` and exits only with something to do, which wakes Claude. Each line names its kind:
  `TERMINAL MSG` (your message), `GRANT` (an Allow on a blocked command), `REACTION`, `REPORT` (a worker's report that
  needs the session), `TODO READY` / `QUEUE READY`, `Workers changed on the board` (you moved the worker numbers), `TODO IDLE`, `STALLED`, `WORK CHECK`, `INSTALL NOW` (you tapped Install), `MERGE QUEUE`, `PEER MSG`
  and `WATCH RENEW` (its wait ran out; start it again). Idle, it costs no tokens.
- **Built-in watchers**, scheduled inside the bridge (`bridge/watchers.mjs`), plain scripts with no AI. Each turns
  something outside into To do rows, which exist only while their reason is true: CI failures, pull or merge requests
  (the changes panel), issues and plans, stories, the merge queue, Actions minutes, relay usage, disk space, worktree
  cleanup, the Work check and decisions files. Settings > Watchers turns them on and off; a watcher's card shows its
  last passes ([setup.md](setup.md#watchers)).

## 3. The board

PureScript and Halogen, in `board/`. `npm run build` bundles it into `bridge/board/`, which CI rebuilds on main after
each merge (`tools/regen-main.sh`); branches never commit the built files.

- `board/src/Component/`: one component per panel (Chat, Work, To do, the changes panel, Plan, Settings and its tabs,
  the graphs) and their pure helpers, which hold most of the logic and most of the tests.
- `board/src/Bridge/`: the only code that talks to a bridge. `Api.purs` is the typed API, `MonadBridge.purs` the
  interface, `MockBridge.purs` the made-up bridge for tests and screenshots. `Link.js` is the relay channel for a
  browser or the Android app; `Native.js` sends every call to the native app instead when the board runs inside it.
- Chat has three views (All, Starred, Pictures). Pictures (`Component/ChatPictures.purs`) lists every picture sent either
  way from `GET /v1/board/pictures`; the days, Mine / Claude's and the search are the board's. A grid tile is fetched
  (`?thumb=2`) only as it comes near the screen (`Utils/PicGrid.js`). `board/tools/chat-pictures.mjs` walks it with 500
  made-up pictures.
- One board, three hosts: a browser on the Mac (keyed HTTP), the native app (calls go through the app's BoardRelay),
  the Android app (calls go through `Link.js`). Features go in the board; the shells add only what a page cannot do.
- An open board downloads only what changed (`?since=` and etags) and keeps its rows when reopened; it never reloads
  itself, it shows "A new version is available".

## 4. The native app and the Android app

**Native app** (`app/`, Swift package `swift/` with `BridgeChat` and `BridgeChatDictation`): iPhone, iPad and Apple
Silicon Mac. It shows the board bundled in the app (`app/vendor/Board`), which has no network of its own: every bridge
call is a message to BridgeChat's BoardRelay, which checks it and adds the token. It adds what a page cannot do: Apple
push, Allow / Deny behind Face ID, dictation, the attach menu, Siri, and the road to the bridge (a Tailscale address,
the relay, or Automatic). A demo mode needs no Mac. `BridgeChat` is also a package other apps embed to get the same
chat and approvals panel; `app/vendor/BridgeChat` is the app's own vendored copy, made on main by
`app/tools/bridgechat-sync.sh`. Details: [app.md](app.md).

**Android app** (`android/`): the board as the bridge serves it plus `android/web/shell.js`, in a Capacitor shell. It
pairs as a browser device over the relay (same wire as the iPhone app), listens for Claude's notes while it runs and
shows them as notifications, and never approves. Details: [android.md](android.md).

## 5. A message's life

From a phone to the session and back. A message from the browser board takes the same path without the relay.

```mermaid
sequenceDiagram
  actor U as You
  participant A as App (phone or iPad)
  participant R as Relay (optional)
  participant B as Bridge
  participant W as term-watch.sh
  participant C as Coordinator session
  participant K as Worker
  participant P as Apple Push
  U->>A: types or dictates a message
  alt direct (Tailscale)
    A->>B: POST /v1/terminal
  else away from home
    A->>R: sealed rpc, signed by the device key
    R->>B: the bridge reads its topic (outbound only)
  end
  B-->>A: stored: one grey tick
  B-->>W: the parked long poll returns
  W-->>C: prints "TERMINAL MSG #n [app]: ..." and exits (wakes the session)
  C->>W: starts the watcher again, first call of the turn
  C->>B: --done n "receipt" (one sentence)
  opt the ask edits, tests or pushes
    C->>K: spawn in the background, own worktree, a brief with steps
    K->>B: hook events: Work row, steps ticked
    K-->>B: final report (JSON) through the hook
    B->>B: reports.mjs: verify the change, settle the rows
    B->>A: the result note
  end
  B->>P: push for a note or a card
  P-->>A: notification
  A->>B: GET /v1/inbox?since=
  B-->>A: the note and the read ticks
```

An approval takes a side road: the hook's PermissionRequest posts a card (`POST /v1/asks`) and waits; the board can
answer only with a Mac confirmation dialog, a phone only through the tailnet decision listener or a relay answer
signed in its Secure Enclave behind Face ID. With no answer the prompt stays at the terminal.

## 6. Coordinator and workers

One Claude Code session is the coordinator: it reads every message, answers with a one-sentence receipt, and hands
anything that edits, tests, commits or pushes to a background worker in its own git worktree. Its rules are the
coordinator skill (`claude/skills/coordinator/SKILL.md`) and your `coordinator.md` (repos, test and push commands,
limits, locks, models, approvals).

```mermaid
stateDiagram-v2
  [*] --> Queued: a for-claude to-do (over the limit, or waiting on a row, PR or worker)
  Queued --> Running: a slot frees, the coordinator spawns it
  [*] --> Running: spawned at once
  Running --> Running: hook events move the row, each step ticked with --agent-step
  Running --> Stuck: Work check names it (dead, hung, idle, past its deadline)
  Stuck --> Running: the coordinator answers or restarts it
  Running --> Reported: final JSON report through the hook
  Reported --> Done: bridge verifies the change, ticks the rows, sends the note
  Reported --> NeedsYou: needs-decision, blocked, failed or no proof wakes the coordinator
  NeedsYou --> Running: resumed with your answer
  Done --> Merged: live-merge or the merge queue merges the PR, ticks the last step, removes the worktree
  Merged --> [*]
```

- **The brief** is the worker's only context: the goal in your words, the repo and its CLAUDE.md, the worktree and
  branch, the to-do rows it works on, numbered steps and the tick command, what it may do without asking, and the
  JSON report it must end with (`tools/report-result.mjs --result-template`). A brief with steps but no tick line is
  refused at spawn; a UI brief without a style guide and reviewer line is refused when `uiBrief` is on.
- **Limits** come from code, not memory: `maxRunning` in `hook.json` caps running agents (`tools/token-gate.mjs`);
  `## Locks` in `coordinator.md` names what runs one at a time; the test suite takes a lock per repo
  (`tools/suite-lock.mjs`).
- **Waiting** is cheap on purpose: a worker waits with `tools/warm-wait.mjs` check-ins, and never waits on CI (the
  merge loops do that).
- **Reports**: for a clean report the bridge does the coordinator's old work itself (`bridge/reports.mjs`): it checks
  the PR holds the report's commits and has merged (or is queued), writes the note from the proof, files `not_done` as
  a to-do, ticks the brief's rows and adds a for-claude row per handoff (what a worker leaves for a person
  never lands on the user's list by itself). Only a report that needs a decision wakes
  the coordinator (`REPORT` line).
- **The keeper** (optional, `tools/keeper.mjs` every 120 s) starts a fresh main session when none has listened for a
  while, and notices a dead Claude login.

## 7. To do, stories and changes

- **To do** (`bridge/todos.mjs`) is sorted by whose move it is: Needs you (for-you), Claude's work (for-claude), Later.
  A row can wait on another row, a PR, a worker or a date, and ticks itself when that ends (`--closes-on`,
  `--waits-on`). A row of Claude's nobody is on turns Idle. Watchers add rows that exist only while their reason holds.
  Rows you should see after the fact (money, your data, anything irreversible, failures) go to Catch up.
- **Recurring rows** (`--every 24h | "daily 07:00" | "mon 09:00"`, `bridge/recur.mjs`): the next due time is the row's
  not-before time, so at each due time the settle loop makes it ready once and wakes Claude (`TODO READY`); a run missed
  while the Mac slept fires once on wake. A tick records the run as a done row and re-arms the row from that moment.
  Pause, Resume and Delete are on the board and in the app. A schedule only makes a row ready: it never runs anything.
- **Stories** ([stories.md](stories.md)): outcomes with acceptance criteria, blocked-by links and one planned order,
  kept in GitHub Issues by `tools/stories.mjs` and the stories skill. A feature ask becomes a story; a PR that says
  `Closes #n` closes it, and the reusable workflow `.github/workflows/stories.yml` gates the PR and writes the
  finished record. The Stories watcher keeps the board's Plan lane in step.
- **Changes** (`bridge/changes.mjs`): your open PRs or MRs, stacked by base branch, with CI, approvals, comments and
  conflicts, then the ones you review or watch. The bridge only stores and serves them; the Changes watcher fills them
  with your own `gh` or `glab`.
- **Auto-fix** (`bridge/autofix.mjs`, story #327, [plan](plans/2026-12-18-autofix.md)): a per-repo switch (off by
  default; the panel's Filters, or `--change-autofix`). With it on, a pipeline of one of your own changes that turns
  failed, or a new review comment on it, makes one For Claude row with Fix it's words. A red check another loop already
  filed (the CI watcher's row, the merge queue's) is adopted instead of a second row; while the CI watcher covers the
  repo the event waits for its row. At most 3 tries a change, then one For you row says it gave up and the red rows are
  parked in Later. Review and watch changes are never armed; it files and ticks rows only, and never merges. Known
  limits: a re-run that fails twice between two Changes rounds is one event; with the CI watcher off and the live
  merger on, the merger's row and an auto-fix row can both exist for one failure.
- **Questions** come as cards with options, a recommendation, a default and an expiry (`--ask`); the default is taken
  when the time runs out.

## 8. The live branch and the merge loops

Workers never wait on GitHub. Two loops land their PRs:

- **The live branch** (optional, [setup.md](setup.md#the-live-branch)): `live` is a local-only branch, `origin/main`
  plus every PR branch whose head passed the repo's tests on this Mac. The bridge and the apps can run `live`, so a
  change reaches you as soon as its local tests pass; GitHub's checks and the merge come after.
- **The merge queue** (`--merge-queue`, `tools/merge-queue.mjs`): for repos without a live branch. A queued PR is
  squash-merged once every check is green; a check that is red, and red again after one rerun, becomes a For Claude row
  with its log tail. A branch that is trying in `live`, was dropped from it, or (in a repo that uses `live`) was never
  recorded there, waits until it has passed there; after 24 hours held, one For Claude row.

```mermaid
flowchart TB
  PUSH["Worker pushes its branch and opens the PR"] --> CHOOSE{"Repo has tools/live.sh?"}
  CHOOSE -- no --> MQ["bridge.mjs --merge-queue PR<br/>worker reports and stops"]
  MQ --> MQPASS["merge watcher, every 2 min:<br/>gh pr view, gh pr checks"]
  MQPASS -- green --> MERGE
  MQPASS -- "red: one rerun, red again" --> REDROW["For Claude row: failing check + log tail<br/>PR stays queued"]
  REDROW -. "fix pushed" .-> MQPASS
  CHOOSE -- yes --> TRY["live.sh --try branch sha<br/>fast tier: board build, swift build,<br/>tests for the changed files, contract tests"]
  TRY -- pass --> REC[("passed.json: trying")]
  TRY -- fail --> FIX["worker fixes and tries again"]
  REC --> BUILD["live.sh --build<br/>origin/main + recorded branches<br/>built files regenerated"]
  BUILD --> RUN["bridge and apps run live<br/>update-live.sh, install from a detached worktree"]
  REC --> SUITE["live-suite.mjs: whole suite in the background"]
  SUITE -- pass --> PASSED[("passed")]
  SUITE -- fail --> DROP["dropped from live,<br/>For Claude row names the tests"]
  PASSED --> LM["live-merge.mjs, every 2 min:<br/>GitHub checks on that sha"]
  LM -- green --> MERGE["gh pr merge --squash --match-head-commit"]
  LM -- "red the first time" --> ONCE["gh run rerun --failed, once per commit;<br/>stays in live"]
  ONCE --> LM
  LM -- "red again" --> DROP
  DROP -. "green at the same commit" .-> REC
  LM -- "runner never started" --> RERUN["gh run rerun, up to 3 times"]
  RERUN --> LM
  LM -- "not mergeable: main moved" --> CATCH["catch-up: merge origin/main in,<br/>regenerate, whole suite, push"]
  CATCH --> LM
  MERGE --> TICK["tick the worker's last step,<br/>remove its worktree, rebuild live"]
  DROP --> BUILD
```

- Built files (`bridge/board/`, `app/vendor/`) are made on main only: CI's `board` job runs `tools/regen-main.sh`
  after each merge, and `live.sh --build` regenerates them on top of `live` (`.live-regen.json` names them). Changelog
  lines go in `changelog.d/<branch>.md`, so two PRs never conflict on one file.
- `live-merge.mjs --recorded` covers every repo that recorded a pass (`live-repos.json`), so one launch agent lands PRs
  in all of them, not only this repo.

## 9. The relay and push

- **Tailscale** (the direct road): `tailscale serve` puts the bridge on your tailnet; approvals go to a separate
  decision listener that takes answers only from listed devices.
- **The relay** (off by default, [phone-approvals.md](phone-approvals.md)): for a Mac that cannot run Tailscale, or a
  phone away from home. The bridge and the device each talk out to a relay (`https://ntfy.sh` by default, or your own
  Cloudflare Worker in `relay/`, which keeps each topic in a Durable Object). Every message is sealed end to end
  (X25519 key exchange, AES-256-GCM) and signed by the device's key; approvals are signed in the phone's Secure Enclave
  behind Face ID and bound to the exact prompt. The relay can drop or delay messages, never read or forge them.
  With the board over the relay on, the whole app works through it: the phone sends `rpc` calls, the bridge answers
  in pieces, and a `watch` / `changed` pair keeps a quiet board free.
- **Push** (`bridge/apns.mjs`, [apns.md](apns.md)): the bridge sends Apple Push for Claude's notes, approval cards and
  ready to-dos, with a badge of open cards and ready rows. The Android app has no push: it listens while it runs.

```mermaid
sequenceDiagram
  participant H as Hook (PermissionRequest)
  participant B as Bridge
  participant R as Relay
  participant D as Paired iPhone or iPad
  H->>B: POST /v1/asks (tool, summary), then waits
  B->>R: sealed prompt to every paired device
  R-->>D: the device reads its topic
  D->>D: Face ID, sign the answer with the Secure Enclave key
  D->>R: sealed, signed Allow or Deny
  R-->>B: the bridge reads its topic
  B->>B: check the signature and the prompt it answers, first answer wins
  B-->>H: allowed or denied
  Note over B,H: no answer in 5 minutes: the prompt goes back to the Mac. Nothing is ever allowed by default.
```

## 10. Install paths

| What | How | Reference |
|---|---|---|
| Bridge, hook, skills, launch agent | `install.sh` (asks before each change; `--dry-run` shows them); `tools/uninstall-agent-console.sh` undoes it exactly | [setup.md](setup.md), [install.md](install.md) |
| Update | Run `install.sh` again, or `git pull --ff-only` and `launchctl kickstart -k` the launch agent | [setup.md](setup.md#9-updating) |
| A bridge from `live` | `tools/update-live.sh <bridge checkout> <repo>` after `live.sh --build`, then restart it | [setup.md](setup.md#the-live-branch) |
| Native app on your devices | `app/tools/build-ipad.sh`, `app/tools/build-mac.sh`; TestFlight with `app/tools/testflight.sh` | [app.md](app.md) |
| Android app | `android/tools/build.sh`; release to Google Play | [android.md](android.md) |
| Your own relay | Deploy `relay/` to Cloudflare Workers (free tier) | [phone-approvals.md](phone-approvals.md#your-own-relay-cloudflare-free) |
| Add-ons | Settings > Add-ons on the board | [add-ons.md](add-ons.md) |
| Two profiles on one Mac | A second bridge with its own state folder, port and launch agent | [setup.md](setup.md#8-two-claude-profiles-on-one-mac) |

## 11. Decisions

- **Local only.** The bridge binds `127.0.0.1`. A phone reaches it through Tailscale or the relay, never an open port.
- **A board key.** The board gets a random key, only in a page the bridge served to a loopback address.
  Requests from other web pages (an `Origin`, a cross-site fetch, an unknown `Host`) are refused.
- **Approvals never come from a web page.** By default a permission prompt stays at the terminal. The board can approve
  only with a Mac confirmation dialog (`--mac-confirm`); the phone only through a separate tailnet listener, from a
  listed device, or through the relay, signed behind Face ID.
- **Phone approvals through a relay** (off by default; [phone-approvals.md](phone-approvals.md)): the bridge makes only
  outbound HTTPS requests. Prompts are end-to-end encrypted, and answers are signed in the phone's Secure Enclave.
- **No runtime dependencies** in the bridge: plain Node ES modules. The panel stores are pure modules whose imports
  tests pin.
- **No AI in the plumbing.** Rows, steps, watchers, reports, merges: scripts and hook events. A model is woken only when
  something needs judgment.
- **Workers never wait on CI.** The merge queue and live-merge do the waiting, without a model.
