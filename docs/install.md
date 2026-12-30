# Install Roundhouse on a Mac

One guide for setting up the whole thing on a new Mac: the bridge, the web board, the Claude Code session that answers,
the skills, and the optional extras (the native app, the To do poller, your phone). Everything lives in one repo,
`roundhouse`.

Paths below are examples. `$SRC` is the folder you clone into (for example `$HOME/src`), `<port>` is the bridge's port
(8788 for a new install, unless you pick another) and `<state>` is the bridge's state folder (`$HOME/.roundhouse-bridge` unless you pick
another). Use the same three values everywhere.

## The one command

With the prerequisites in place (step 1), clone the repo and run its installer. It does steps 2 to 4 and the
checks of step 6 for you. Plain git over HTTPS; no GitHub CLI needed:

```sh
git clone https://github.com/joshcough/roundhouse.git ~/src/roundhouse
~/src/roundhouse/install.sh --dry-run   # shows every step; changes nothing
~/src/roundhouse/install.sh             # shows each change and asks before making it
```

`install.sh` runs `tools/install-agent-console.sh` from the clone it sits in. Run on its own (no clone yet), it fetches
the installer into a temporary folder and lets it ask before it clones into `$ROUNDHOUSE_DIR` (default
`~/src/roundhouse`); `$ROUNDHOUSE_REPO_URL` clones from somewhere else (a fork, a mirror).

- **What it does**: checks the prerequisites (and says how to get any that is missing); clones or updates the repo in
  `--src` (the folder that holds `roundhouse/`; default the folder your clone is in); picks a free port (8788, where an app on the same Mac looks by itself, else the next free one up to 8799, never one
  another bridge or launch agent uses; an earlier install keeps its port), a launch agent label and a state folder; installs the bridge's launch agent; installs
  the coordinator and stories skills, and the dev skills `build-loop` and `review-loop` with their two agents
  ([dev-skills.md](dev-skills.md)), into your Claude config folder; writes the hook's `hook.json`; adds the hook entries and the
  `env` block to that folder's `settings.json`; then checks the bridge (`--status`, the doctor, a test message through
  the chat) and prints the board's address and what to do next.
- **Options**: `--src DIR`, `--code DIR` (the folder your code lives in; default the `--src` folder), `--config-dir DIR`
  (default `$CLAUDE_CONFIG_DIR`, else `~/.claude`), `--port N`, `--label L`, `--state DIR`, `--yes` (answer yes to
  every change; each is still shown), `--dry-run`, `--check-chat` (send the test message again on a later run),
  `--from BASE` (`git clone BASE/roundhouse` instead of GitHub), `--no-dev-skills` (leave the dev skills and their
  agents out of this profile, for a machine that runs its own build and review skills).
- **Safe to run again**: it finds what is done and changes only what is not. Its choices are kept in
  `<config-dir>/agent-console-install.json`, so a second run uses the same port, label and state folder.
- **settings.json**: other hooks and keys stay as they are. The change is shown as a diff first, a key that already has
  another value is named, and the file is backed up (`settings.json.bak-<time>.agent-console`) before it is written.
- **Undo**: `tools/uninstall-agent-console.sh` (same `--yes`, `--dry-run`, `--config-dir`) removes exactly what the
  installer recorded: the launch agent and its log, our settings entries (a value it replaced comes back), the skill
  files it created unless you edited them, the state folder it created (the chat and To do list; `--keep-state` keeps
  it), and the clones it made unless they hold changes or commits that are not pushed.

The rest of this guide is the reference: what each step does by hand, and the optional extras the installer leaves to you.

## What you get

- **The bridge**: a small Node server on your Mac, listening on `127.0.0.1:<port>` only. It holds the chat, the To do
  list and the list of running agents. It never starts Claude by itself (`--no-claude`), unless you install it with
  `--answer-apps`: then the read-only helper (`--claude read`) answers what is asked in an app on this Mac.
- **The web board**: `http://127.0.0.1:<port>/board/` in a browser on that Mac. Chat, Work (the agents), To do.
- **One Claude Code session** that you start. A watcher script tells it when you send a message; it answers into the
  chat and sends bigger jobs to background workers.
- **Optional**: Roundhouse as a native app (Mac, iPhone, iPad), GitHub issues and CI failures as To do rows, phone
  access through Tailscale, push notifications.

## 1. Prerequisites

- A Mac on a recent macOS (checked on macOS 27.2). The native app needs Apple Silicon (`uname -m` prints `arm64`); the
  bridge and the board do not.
- Homebrew, then `brew install node` (Node 18 or newer). `gh` is only needed for the optional GitHub To do rows.
- Claude Code installed and logged in (`claude` starts).
- `zsh` and `curl` (both come with macOS).
- Optional, native app only: Xcode 27.2 or newer with the iOS platform installed, and `brew install xcodegen`.
- Optional, phone or iPad away from home: Tailscale on the Mac and the device.
- Optional, the board's Compact button: `brew install tmux`, then start Claude with `bin/roundhouse-claude` (or
  `bin/agent-console`), which runs it inside tmux. Without tmux there is no button and everything else works
  ([compact.md](compact.md)).

## 2. Clone the repo

```sh
mkdir -p "$SRC"
git clone https://github.com/joshcough/roundhouse.git "$SRC/roundhouse"
```

- `bridge/`, `board/`, `tools/`: the server, the web board, the launcher and command line (`tools/bridge.mjs`), the
  launch agent installer (`tools/bridge-agent.mjs`), the watcher, the hook, the doctor.
- `claude/`: the coordinator skill, its config template and the git guard hooks for Claude Code.
- `app/` and `swift/`: the native app for Mac, iPhone and iPad (optional).

The bridge runs from this checkout. After a `git pull`, restart it (step 3) so it serves the new code.

## 3. The bridge

Install it as a launch agent, so it starts at login and comes back if it stops:

```sh
node "$SRC/roundhouse/tools/bridge-agent.mjs" --print --port 8788     # shows the plist it would write; changes nothing
node "$SRC/roundhouse/tools/bridge-agent.mjs" --install --port 8788
node "$SRC/roundhouse/tools/bridge-agent.mjs" --status --port 8788    # exits 0 and says "up" when the bridge answers
```

Options (the same on all three commands): `--port <port>` (8787 without it, which no app looks at by itself), `--label <name>` (default
`com.roundhouse.bridge`), `--repo <folder>` (the folder your code lives in; default `~/work`, else your home folder),
`--state-dir <state>` (default `~/.roundhouse-bridge`). There is also `--token <secret>`, for a Mac other people log
in to. Put the same value in `BRIDGE_TOKEN` in your settings.json `env` block (the install script does both for
you with `--token`): the hook, the watcher and the command line send it as a bearer token.

To reach the bridge from a phone or iPad on your home Wi-Fi, start it with `--host 0.0.0.0`, set `BRIDGE_TOKEN`
in the launch agent's environment and add `BRIDGE_TOKEN_SCOPE=remote` there too: the token is then asked only of
other machines, so nothing on the Mac needs a copy (a web page open on the Mac is still refused). In the app, use
`http://<the Mac's LAN address>:<port>` and the token. Another machine's `GET /health` answers only `{ok: true}`.

Unless the port is 8787 and the state folder is the usual one, also add the `env` block from "Two Claude profiles"
below to your Claude Code settings, and write the same two into `<config folder>/bridge.json`
(`{"url": "http://127.0.0.1:8788", "state": "<state>"}`) for commands in a Terminal (the install script does both): the hook, watcher and command line otherwise look for 8787 and `~/.roundhouse-bridge`.

What it sets up:

- Launch agent `~/Library/LaunchAgents/<label>.plist`, log `~/Library/Logs/<label>.log`. It runs
  `tools/bridge.mjs --no-claude --web none --host 127.0.0.1`: no Claude helper, requests from other web pages
  refused (the board still works), this Mac only.
- `--install` refuses while something else listens on the port. Stop that first, or pick another `--port`.
- Remove it with `--uninstall`.

Check it:

```sh
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:<port>/health   # prints 200
```

Restart it (after a `git pull`, or when something looks stuck):

```sh
launchctl kickstart -k gui/$(id -u)/<label>
```

**The board.** Open `http://127.0.0.1:<port>/board/` (type `127.0.0.1`, not `localhost`). Nothing to copy: the
page gets its key from the bridge and reloads once after a restart.

## 4. The Claude Code side

### The hook

The hook (`tools/bridge-hook.mjs`) tells the bridge what your session and its workers are doing: the rows
on Work, "busy" instead of "offline", questions as cards in the chat. Install it with the generic profile:

```sh
node "$SRC/roundhouse/tools/hook-install.mjs" --profile generic --root <your code folder> \
  --cli "$SRC/roundhouse/tools/bridge.mjs" --state <state> --write
```

- It writes `<state>/hook.json` and adds its entries to `~/.claude/settings.json` beside any hooks you already have,
  after a backup (`settings.json.bak-<time>.hook-install`). Without `--write` it only prints the block.
- `--root` can be given more than once. Sessions outside the roots are left alone.
- At session start it gives Claude a short brief (`docs/ai-brief-generic.md`) that says how to run the watcher and answer.
- `--uninstall` takes out only its own entries. It, and `bridge-doctor.mjs`, read only `~/.claude/settings.json`; for a
  second profile (below) pass that profile's settings file to `--uninstall`, and expect the doctor to say "hook: not
  registered" there.

### The watcher

The watcher is how your session hears the chat. The session-start hook tells Claude to start it; if it does not, ask
it to (these are the hook's own words, from `tools/watch-usage.mjs`):

<!-- watch -->Start the watcher with the Bash tool, run_in_background: true, alone in its own response: `zsh "$SRC/roundhouse/tools/term-watch.sh"` (no --stream, never the Monitor tool: each 30-min Monitor expiry is a paid wake). Idle it costs nothing: it exits only when something needs you, or with WATCH RENEW. Each time it exits, start it again as the FIRST tool call of the turn that handles what it printed.<!-- /watch -->

When you send a message it prints `TERMINAL MSG #n [chat]: ...` and exits, which wakes Claude; Claude starts it again. A
turn cannot end while no watcher is alive: the Stop hook refuses until one runs. Claude answers with the bridge's
command line:

```sh
node "$SRC/roundhouse/tools/bridge.mjs" --done <n> "answer"   # answer message n
node "$SRC/roundhouse/tools/bridge.mjs" --say "a note" --app chat        # a note that answers no message
node "$SRC/roundhouse/tools/bridge.mjs" --status "now: ..." --app chat   # the status line
```

Run the watcher without `--app`. With `--app chat` the board shows "AI offline". (`--say` and `--status` do need
`--app chat`: without it they go to another thread.)

### Two Claude profiles on one Mac (optional)

If you run two Claude Code profiles (each with its own `CLAUDE_CONFIG_DIR`), give each its own bridge:
its own port, launch agent label, state folder and config folder.

1. Install a second bridge: `bridge-agent.mjs --install --port <port2> --label <label2> --state-dir <state2>`.
2. In that profile's `settings.json`, add an `env` block so the hook, watcher and command line find that bridge:

   ```json
   "env": {
     "BRIDGE_URL": "http://127.0.0.1:<port2>",
     "BRIDGE_PORT": "<port2>",
     "NR_HOOK_STATE": "<state2>",
     "TERM_SEEN": "<state2>/term-seen-ai"
   }
   ```

3. Install the hook into that profile: `hook-install.mjs ... --state <state2> --write "$CLAUDE_CONFIG_DIR/settings.json"`.

### The skills and the coordinator config

```sh
"$SRC/roundhouse/claude/tools/install.sh" --config generic coordinator
```

Naming `coordinator` installs only that skill. With no names it also installs `nr-fix`, `nr-full`, `nr-ship` and
`improve`, which are written for the owner's own apps and scripts.

- Copies the skill to `~/.claude/skills/` (or `$CLAUDE_CONFIG_DIR/skills/` when that is set). Skills of your own are
  left alone. A skill you edited by hand is not overwritten: it shows the difference and stops (`--force` overwrites).
- `work` copies `profiles/work.yml` to `~/.claude/priorities.yml` if that file is missing.
- `--config generic` copies `templates/coordinator.generic.md` to `~/.claude/coordinator.md` if that file is missing.
  If it is there, each `##` heading new in the template is appended with its example lines and named ("added to ...").
  Open it and fill it in: under `## Repos`, your repos with their test and push commands; under `## Dispatch`, what
  kind of work goes to which skill. Set its `bridge_cli:` line to
  `node $SRC/roundhouse/tools/bridge.mjs` (with `--port <port>` if you changed the port).
- Restart Claude Code. The coordinator skill is then in its skill list; it runs in the one session you talk to.

### The skill and coordinator.md

Two files, two owners:

- **The skill**, `~/.claude/skills/coordinator/SKILL.md`: Roundhouse's instructions for how the coordinator works, the
  same for everyone. Each update replaces it with the new version (a copy you edited by hand is shown as a diff first).
- **coordinator.md**, `~/.claude/coordinator.md`: this Mac's settings for that skill (your repos, limits, models, what
  needs your yes). Made once from `claude/templates/coordinator.generic.md` and never overwritten.
- A heading missing from coordinator.md means the skill's defaults. When the template gains a new `##` heading, the
  next install or update appends it with its example lines and says so; your lines are never changed, and a heading
  you deleted from the original seven does not come back.

### One command to start it all (optional)

`bin/agent-console` checks the bridge, starts it if it is down, opens the board and runs `claude`:

```sh
export PATH="$SRC/roundhouse/bin:$PATH"           # in ~/.zshrc
mkdir -p ~/.config/agent-console
cp "$SRC/roundhouse/bin/agent-console.example" ~/.config/agent-console/profiles   # then edit port, label, folder
agent-console --dry-run                              # prints what it would do
```

With tmux installed it runs `claude` inside a tmux session (`roundhouse-<profile>`), so the board can compact it
([compact.md](compact.md)). `tmux = off` in a profile runs it directly. To keep your own alias instead, point it at
`bin/roundhouse-claude`, which takes the same arguments as `claude`:
`alias claude-home='CLAUDE_CONFIG_DIR=$HOME/.claude-home ~/src/roundhouse/bin/roundhouse-claude'`.

## 5. Optional extras

### The native app (Roundhouse on Mac, iPhone, iPad)

Needs Apple Silicon and Xcode (step 1). First, in Xcode › Settings › Accounts add your Apple ID, and run
`sudo xcode-select -s /Applications/Xcode.app`. Full notes are in [docs/app.md](app.md). Set your Apple team id first:
`ROUNDHOUSE_TEAM_ID=<id>` or `app/App/Signing.local.xcconfig` (copy `Signing.local.xcconfig.example`).

```sh
"$SRC/roundhouse/app/tools/build-mac.sh" --release
```

It builds and opens `~/Applications/NR Chat Dev.app`. In its Settings, the bridge URL is `http://127.0.0.1:<port>`.
Run it again after each `git pull`.

The app is signed for the owner's team. On another team, change all three `DEVELOPMENT_TEAM` lines and the bundle id
in `App/project.yml`; a free personal team must also delete the `SystemCapabilities` and `entitlements` blocks (see
that README; not tried).

On an iPhone or iPad: `DEVICE=<udid> app/tools/build-ipad.sh` (the default device ids are the owner's). It launches the
app by the owner's bundle id, so after a bundle id change open it by hand. It writes the bridge address into
`App/Sources/Secrets.swift` only when that file is missing, and `build-mac.sh` makes it without one: delete it before
the device build, or set the bridge URL in the app's Settings.

### GitHub issues, CI failures and pull requests

These are **watchers**: the bridge runs them itself, on a schedule, with your `gh` login (or `glab`'s, for GitLab pull
requests in the Changes panel; no AI, no tokens, nothing to install or keep running). Run `gh auth login` once, then turn them on in the board: Settings, Watchers. See
docs/setup.md, "Watchers".

### Your phone or iPad (Tailscale)

The bridge listens on this Mac only. To reach it from your own devices, put both on the same Tailscale network and run
`tailscale serve --bg --set-path /claude <port>` on the Mac (the app's device build expects
`https://<mac's tailscale name>/claude`). The bridge refuses a host name it does not know, so also add
`BRIDGE_HOSTS=<mac's tailscale name>` to the launch agent's environment (see "Changing the launch agent's
environment" below). `node "$SRC/roundhouse/tools/bridge-doctor.mjs"` shows whether `tailscale serve` points at
the bridge. On a Mac you do not own, only do this if your own devices are meant to reach it.

**Changing the launch agent's environment.** `bridge-agent.mjs` has no option for extra variables. Edit
`~/Library/LaunchAgents/<label>.plist` by hand (its `EnvironmentVariables`), then reload it:
`launchctl bootout gui/$(id -u)/<label>` and `launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist`.
A kickstart does not re-read the file, and `--install` writes a fresh one without your changes.

### Notifications

- **Web board**: click the chip at the board's bottom right once to allow browser notifications. You then get a notification when
  an agent finishes or fails, and when a card needs you.
- **Phone**: push needs the native app on the device and an Apple Push key on the Mac; see `docs/apns.md` (where it says `~/.roundhouse-bridge`, use `<state>`).

## 6. Check it works

1. `node "$SRC/roundhouse/tools/bridge-agent.mjs" --status --port <port>` exits 0 and says `up`.
2. `node "$SRC/roundhouse/tools/bridge-doctor.mjs" --url http://127.0.0.1:<port> --state <state>`: every line ends
   `ok` or says what to change. It only reads.
3. Start `claude` in your code folder. The hook's brief asks for the watcher; check it is running.
4. On the board, open Chat (`c`), send "hello". Within a minute the session prints it and the answer appears in the
   chat.
5. Ask for a small job ("add a line to the README of <repo> and open a PR"). A worker row shows on Work while it runs
   and turns done at the end.
6. With the poller: an issue assigned to you shows in To do within 5 minutes.

## 7. When something is wrong

- **Notices.** Every warning and error (Claude not running or not listening, approvals off, the relay's free day running
  out, a newer board, a refused Settings request) is one line in the board's header; tap it for the whole list, each with
  how long ago and its button. The bridge serves its own as `notices` in `GET /v1/status`.
- **"AI offline" or "Claude isn't listening" on the board.** No watcher is listening (`curl -s 127.0.0.1:<port>/health`
  shows `watcher.alive` and since when). Ask the session to start `term-watch.sh` again as a background Bash (no `--app`, no `--stream`).
  `WATCH REFUSED` means another session is registered: `term-watch.sh --takeover` if that one is gone. While a session
  is busy for more than 90 seconds the board may say offline; messages are kept and arrive when the watcher is back.
- **The board looks out of date.** The bridge serves the board from its checkout. `git pull` that checkout, then restart
  the bridge (`launchctl kickstart -k ...`). The board never reloads by itself: the header's notice line says "A new
  version is available" with Reload (or that the bridge restarted). Reload keeps the composer text, the reply, the tab and the chat's place.
- **Permission prompts stay at the terminal.** On a Mac with no approving device, that is expected: the doctor says
  `decisions: off`. Answer at the terminal, add allow rules for commands you trust to Claude Code's settings, or turn
  on board approvals with a Mac dialog (`BRIDGE_MAC_CONFIRM=1` in the launch agent's environment, see "Changing the launch agent's environment"; README "Board
  approvals with a Mac confirmation"). This holds for the main AI's prompts and its background workers' alike. To approve from the iPad or iPhone app (its
  Allow / Deny sheet and push), the bridge needs the tailnet decision listener: `BRIDGE_DECIDE_ADDR=<this Mac's tailnet
  ip>:<port>`, `BRIDGE_APPROVER=<your tailnet login>` and `BRIDGE_APPROVER_IPS=<the device's tailnet ip>` (README: the
  `POST /v1/asks/:id {decision}` item); `--mac-confirm` alone lets only the board on this Mac approve.
- **`--install` refuses.** Something already listens on the port: a bridge started by hand in a terminal, or a second
  install. Stop it or pick another `--port`.

## Licence

Apache-2.0 (`LICENSE`). The name Roundhouse and the app icon are not covered by the licence.
