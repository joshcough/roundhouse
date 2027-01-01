# Set up Roundhouse

From a Mac with nothing installed to talking to Claude from the board. Every command here was checked against the code;
the install, the second run, the checks and the uninstall were run end to end in a throwaway home folder.

- [1. What you need](#1-what-you-need)
- [2. Install](#2-install)
- [3. What the installer changes](#3-what-the-installer-changes)
- [4. First run](#4-first-run)
- [5. The web board](#5-the-web-board)
- [6. Approvals and the Mac confirm dialog](#6-approvals-and-the-mac-confirm-dialog)
- [7. Phones and iPads](#7-phones-and-ipads)
- [8. Two Claude profiles on one Mac](#8-two-claude-profiles-on-one-mac)
- [9. Updating](#9-updating)
- [10. Uninstalling](#10-uninstalling)
- [11. Troubleshooting](#11-troubleshooting)

In the commands below, `<port>` is the bridge's port, `<label>` its launch agent label and `<state>` its state folder.
The installer prints all three (on a Mac with no other bridge: `8788`, `com.roundhouse.bridge` and `~/.roundhouse-bridge`).

![The board: Chat, Work, To do and MRs side by side](images/board.png)

## 1. What you need

- A Mac on a recent macOS. The bridge and the board run on Intel or Apple Silicon.
- [Homebrew](https://brew.sh), then `brew install node` (Node 18 or newer; `node --version` to check).
- `git` and `curl`. Both come with macOS (`xcode-select --install` if git is missing).
- [Claude Code](https://docs.claude.com/en/docs/claude-code/setup), installed and logged in: `claude` starts.
- Optional:
  - `gh` (the GitHub CLI), only for GitHub issues and CI failures as To do rows.
  - The native app (iPhone, iPad, Apple Silicon Mac): Xcode 27.2 or newer with the iOS platform, `brew install xcodegen`
    and an Apple developer account. See [app.md](app.md).
  - [Tailscale](https://tailscale.com) on the Mac and on your phone or iPad, to reach the bridge away from the Mac.

The installer checks macOS, Node, git, curl and `claude` first, says how to get any that is missing, and changes
nothing until they are all there.

## 2. Install

### The one-line way

```sh
sh -c "$(curl -fsSL https://raw.githubusercontent.com/joshcough/roundhouse/main/install.sh)" -- --dry-run
sh -c "$(curl -fsSL https://raw.githubusercontent.com/joshcough/roundhouse/main/install.sh)"
```

The first line shows every step and changes nothing. The second does it, showing each change and asking `[y/N]` before
making it. With no clone yet, it fetches the installer into a temporary folder and asks before it clones the repo into
`~/src/roundhouse` (`ROUNDHOUSE_DIR=/some/where/roundhouse` puts it elsewhere; the folder must end in `/roundhouse`).
### The manual way

```sh
git clone https://github.com/joshcough/roundhouse.git ~/src/roundhouse
~/src/roundhouse/install.sh --dry-run   # shows every step; changes nothing
~/src/roundhouse/install.sh             # shows each change and asks before making it
```

Run from a clone, `install.sh` uses that clone. Options (all optional):

| Option | What it sets | Default |
|---|---|---|
| `--code DIR` | The folder your code lives in. Only Claude sessions started under it talk to the bridge. | the folder that holds the clone |
| `--port N` | The bridge's port. An app on the same Mac looks at 8788 by itself | 8788, else the next free one up to 8799 |
| `--label L` | The launch agent's label | `com.roundhouse.bridge` (another one if that is taken) |
| `--state DIR` | The bridge's state folder (chat, To do, keys) | `~/.roundhouse-bridge`, or `~/.roundhouse-bridge-<port>` |
| `--config-dir DIR` | The Claude Code config folder to install into | `$CLAUDE_CONFIG_DIR`, else `~/.claude` |
| `--src DIR` | The folder that holds `roundhouse/` | the folder your clone is in |
| `--yes` | Answer yes to every change (each is still shown) | ask |
| `--dry-run` | Show everything, change nothing | |
| `--check-chat` | Send the test chat message again on a later run | |

Most people want `--code`: `~/src/roundhouse/install.sh --code ~/code`.

It is safe to run again. Its choices are kept in `<config-dir>/agent-console-install.json`, so a second run uses the
same port, label and state folder, finds that everything is in place, and ends with "Nothing to change".

### Doing each step by hand

[install.md](install.md) has every step the installer runs, as separate commands (`tools/bridge-agent.mjs`,
`tools/hook-install.mjs`, `claude/tools/install.sh`), and the optional extras.

## 3. What the installer changes

Nothing outside this list. Each item is shown, as a command or a diff, before it is made.

1. **The repo.** Clones it if it is not there; on later runs, `git pull --ff-only` when it is behind and has no local
   changes.
2. **A launch agent**, so the bridge starts at login and comes back if it stops:
   - `~/Library/LaunchAgents/<label>.plist`, log `~/Library/Logs/<label>.log`.
   - It runs `tools/bridge.mjs --no-claude --web none --host 127.0.0.1`: this Mac only, no Claude started by the
     bridge, requests from other web pages refused (the board still works).
   - The state folder (the chat, the To do list, the board key) is made on first start.
3. **The coordinator skill** in `<config-dir>/skills/coordinator/`, the stories skill beside it ([stories.md](stories.md)), and `<config-dir>/coordinator.md` if you have
   none (it is never overwritten; an update only appends `##` headings new in the template and names them). Skills of your own are left alone; a skill you edited by hand is not overwritten.
4. **The hook's profile**, `<state>/hook.json`: which code folders count and where the bridge's command line is.
   Optional fields for a Mac with several apps: `apps` (the first folder under a root → the app its cards belong to;
   `"*"` is the rest, and a key written `"/regex/"` is matched against the folder's name) and `watch` (the command that
   starts the watcher, when it is not the `tools/term-watch.sh` beside the hook).
   Optional, off without it: `uiBrief`, the check that UI work is reviewed. With
   `"uiBrief": {"styleGuide": "design/style-guide.md"}` a worker's brief that looks like UI work is refused unless it
   contains that text (the guide's path, or the end of it) and a reviewer line (`reviewer`, default `"UI review:"`).
   The refusal names the lines to add. `match` lists what makes a brief UI work (plain text in any case, or
   `"/regex/"`; the default knows the words UI and UX and common front-end file types), a brief holding the `skip`
   text (default `"No UI change:"`) is let through, a brief with a line starting `tiny` (default `"Tiny UI:"`, for a tiny change the owner reviews himself) needs only the style-guide line and its merge needs no `--merge-signoff`, and `exemptTypes` (default `["Explore", "Plan"]`) are agent types
   never checked. See `tools/ui-brief.mjs`.
   `maxRunning` (default 8; `0` turns it off): how many agents may run at once on this machine, workers and their
   helpers, foreground or background, counted from the rows the bridge shows as running. A spawn past it is refused
   with how many run, and asked to wait for one to finish or do the step itself. See `tools/token-gate.mjs`.
5. **Claude Code settings**, `<config-dir>/settings.json`:
   - hook entries for `tools/bridge-hook.mjs` on 11 events (session start and end, tool use, permission prompts,
     workers starting and stopping), added beside any hooks you have;
   - an `env` block: `BRIDGE_URL`, `BRIDGE_PORT`, `NR_HOOK_STATE`, `TERM_SEEN`, so the hook, the watcher and the command
     line find this bridge;
   - beside it `<config-dir>/bridge.json` with the bridge's address and state folder, for a command typed in a Terminal
     (not when the port is 8787; one that is there is left alone).
   - Other keys stay as they are. A key that already had another value is named in the diff. The file is backed up
     first, to `settings.json.bak-<time>.agent-console`.
6. **Checks.** `bridge-agent.mjs --status`, the doctor (read only), and one test message through the chat, answered
   with the command line. Both stay in the chat.

At the end it prints the board's address, the undo command and what to do next.

### The helper's checkouts

With `--claude read` the bridge's read-only helper answers a plain question from an app itself. `<state>/routes.json`
says where it may look, and which checkouts count when the board shows a worker's unsaved files:

```json
{"root": "~/code", "repos": {"tuner": "tuner-app", "chat": "main-app"}}
```

`root` is the folder your checkouts are in (`BRIDGE_ROUTE_ROOT` wins over it). `repos` names, per app, the folder under
it whose recent commits the helper is given and where it reads. With no file the helper reads the bridge's `--repo`
only, and no unsaved files are counted. The file is read at start.

## 4. First run

1. **Start (or restart) Claude Code in your code folder.** A session that was already open does not have the new hook.

   ```sh
   cd ~/code && claude
   ```

2. **The watcher.** The hook gives the session a short brief at start, which asks it to start the watcher. If it does
   not, ask it to (the hook's own words, from `tools/watch-usage.mjs`):

   > <!-- watch -->Start the watcher with the Bash tool, run_in_background: true, alone in its own response: `zsh ~/src/roundhouse/tools/term-watch.sh` (no --stream, never the Monitor tool: each 30-min Monitor expiry is a paid wake). Idle it costs nothing: it exits only when something needs you, or with WATCH RENEW. Each time it exits, start it again as the FIRST tool call of the turn that handles what it printed.<!-- /watch -->

   When you send a message, the watcher prints `TERMINAL MSG #<n> [chat]: <your text>`, which wakes Claude, and keeps
   running; Claude answers with `node ~/src/roundhouse/tools/bridge.mjs --done <n> "answer"`.
3. **Open the board**: `http://127.0.0.1:<port>/board/`. Open Chat, send "hello". The answer comes within a minute.
4. **Fill in `<config-dir>/coordinator.md`**: under `## Repos`, your repos with their test and push commands; under
   `## Dispatch`, what kind of work goes where. The coordinator skill reads it.
5. **Ask for a small job** ("add a line to the README of `<repo>` and open a PR"). A worker row shows on Work while it
   runs and turns done at the end.

## 5. The web board

Open `http://127.0.0.1:<port>/board/` in a browser on the Mac. Type `127.0.0.1`, not `localhost`.

**Nothing to pair.** The bridge writes a random key into the page it serves to a browser on this Mac; the page sends it
back with every call. Requests from any other page are refused. The key is kept in `<state>/board-key` and reused after
a restart, so an open board reconnects by itself. To make a new one (and drop every open board), start the bridge once
with `BRIDGE_ROTATE_BOARD_KEY=1`. If you started the bridge with `--token`, the board asks for the token once per
browser.

What is on it (press `?` for every key):

| | |
|---|---|
| ![Chat](images/chat.png) | **Chat.** Your conversation with the coordinator. Cards for questions and approvals sit above the message box. `c` shows or hides it, `m` writes a message. |
| ![Work, running](images/agents.png) | **Work.** One row per background worker: what it is doing, its model, when it started. |
| ![Work, finished](images/agents-finished.png) | **Work, Finished.** A finished row opens to its PR, branch, commits, brief and report. "This is wrong" marks a row that does not match what really happened: the bridge closes it and files a To do row about it. |
| ![To do](images/todo.png) | **To do.** Needs you, Claude's work, Later. A row sits in the tab of whoever has the next move: a step of yours on one of Claude's rows ("Your step 1 of 2", with its answers one tap away) puts it under Needs you until you answer, and "Back to Claude" returns one that is not yours. A row of Claude's that nobody is on (no worker, no wait, no date) gets an orange "Idle 5 d" chip at the top of Claude's work; after a week one "Still want these?" row asks you to pick Do it now, Not before or Drop for each. A row can wait on another row, a PR or a worker, and ticks itself when that finishes. Questions from Claude show here with their default and expiry. |
| ![Claude's work, with an idle row](images/todo-idle.png) | **To do, Claude's work.** Idle rows first, then the ones ready to start, then the ones that wait. |
| ![Catch up](images/catch-up.png) | **Catch up.** Rows Claude finished that you should see: money, your data, anything sent to others, anything that cannot be undone, failures, or one of your own to-dos it ticked. Routine work goes straight to Done. |
| ![To do as a graph](images/todo-graph.png) | **To do, Graph.** What waits on what. `g` switches the lane under the cursor between list and graph. |
| ![MRs](images/changes-list.png) | **MRs.** Your open pull requests, stacked by base branch, with CI, approvals, comments and conflicts; then the ones you are asked to review, the ones you watch, and recently merged. |
| ![MRs as a graph](images/changes-graph.png) | **MRs, Graph.** The stacks as a tree, with the To do rows that wait on them. |
| ![A watcher's card](images/watcher.png) | **A watcher's card.** Tap a row in Work's Watchers group: what it checks, when it runs next, and its last passes. |
| ![A question card](images/question-card.png) | **A question card.** Claude asks with options; pick one, or "Other..." to type your own. |
| ![An approval card](images/approval-card.png) | **An approval card.** A permission prompt from Claude or a worker. Shown with Allow / Deny only when approvals are on (next section). |

The `?` sheet lists the keys and where the MRs rows come from. Lanes can be moved, resized and hidden; "Reset layout"
at its foot puts them back. The chip at the foot of the page ("Turn on notifications"; on a phone it is only in Settings > General) turns on browser notifications.

![The keys sheet](images/keys-and-sources.png)

The board only comes in a dark theme.

The message box shows formatting as you type: `**bold**`, `*italic*`, `` `code` ``, bullets and numbers. Three backticks
and Return open a code block; Return on an empty last line, or an arrow key, leaves it, and Command-Return sends from
inside one. Paste code or terminal output and "Make it a code block" is one tap. Undo gives the plain characters back,
and what is sent is always the plain Markdown. **Settings, General, Message box** turns it off for this device; it starts on
everywhere. In a code block an iPad's or iPhone's keyboard corrects nothing, and its curly quotes and long dash are the
plain characters.

To show Claude what is on your screen, press Screenshot (a camera) at the right end of the tab row, or beside Close in Settings,
Search, Changes, a wide graph, a watcher's run and Keys. The board draws the picture itself, in any browser, and asks
nothing. You see the picture first, can add a note, and nothing is sent before Send. If one row is open the message is
about that row; × takes that off. A pairing code or a token on the screen is covered in the picture, and what could not be
drawn is said under it. If the picture is not what you see, "Use the browser's picture" (on this Mac's own address or
https, not on a phone) takes the real one; the browser asks first, and if it gives none the board's picture stays. In the iPhone and iPad app the app takes the picture.
A screenshot you took with the device's own buttons goes to Claude from its share sheet: choose Roundhouse, and it waits
in Chat until you press Send.

### To-dos by product

A product is one thing you make; it can have more than one repo. Name yours in `<state>/todo-products.json` (it stays on
this Mac: the names go only to your own board and command line). The bridge reads it again when it changes:

```json
{"products": [
  {"name": "Tide Pool", "repos": ["acme/tide-pool", "acme/tide-pool-ipad"]},
  {"name": "Sky Lark", "repos": ["acme/sky-lark"]}
]}
```

A new to-do is then put under its product as it is made, by the first of these that answers. A repo counts in any
spelling: `tide-pool` is `acme/tide-pool`, unless two products have a repo of that name.

| How the row is made | What it knows | Its group |
|---|---|---|
| `--todo-add` | its story, change and worktree; with `--from-agent` that worker's too | `--group` always wins (`--group none`: no group). Else the story's repo, the change's, the worktree's, then the group of the worker's own to-do |
| A worker's report (its result, a handoff, "Left from ...") | the worker | the group of the worker's to-do, else as above |
| The follow-up of an answered question | the question | the question's group |
| A question about a to-do (`--ask --todo`) | that to-do | that to-do's group |
| A question in a note, or a question card | nothing | none |
| A red check (CI, the merge queue, auto-fix), a review comment | the repo, the branch or change | the group of the to-do whose worker made the change, else the repo's product |
| An issue or a plan line | the repo | the repo's product |
| A run of a repeating to-do | that to-do | its group |
| A watcher that fails, a Work row marked wrong | nothing | none |

The group is set only when the row is made. One you put it in, or took it out of, is never changed. A row with no
product is still made, and `--todo-add` prints one line that says to give `--group`. With no list, only the rows made
from another row get a group (that row's).

On the board, the **Project** menu shows each product once, whatever repo a row names, and an opened to-do's **Project**
menu puts it under another one.

### Code host

Each bridge has one code host, GitHub or GitLab: **Settings, General, Code host**. Its watchers, their settings and its
add-ons offer only what works with that host, and use that host's own command with its own login (`gh` for GitHub,
`glab` for GitLab; the bridge keeps no token). It is saved in `<state>/code-host.json` (`{"host": "gitlab"}`). With no
file a bridge is a GitHub one, unless its Changes watcher was already set to GitLab: then it is a GitLab one. Changing
the host turns on, by itself, the watchers of the new host that need no more setup (Pull and merge requests always;
CI failures on GitLab, which watches your own projects with no list; Issues and plans when the new host has repos
listed for it), starts their first pass at once, moves the Changes
watcher's watched repos with the host (each host keeps its own list), and takes the old host's open requests off the
Changes panel. A watcher that works with the other host only is not run and not shown, and comes back as you left it
when you change the host back; the Code host part names what is not running. `GET /v1/code-host` reads it,
`POST /v1/code-host {"host": "gitlab"}` changes it (the Mac's own board, or a program on the Mac).

On a GitLab bridge the Code host part also says who `glab` is signed in as and on which host, or why not: glab was not
found (the bridge looks on its own PATH and in Homebrew's `/opt/homebrew/bin` and `/usr/local/bin`, since a launch
agent's PATH may lack them), not signed in to that host (with glab's own first line, never a token), or signed in to
several hosts with none chosen. The host is the **GitLab host** field there (the Changes watcher's `"gitlabHost"`;
Save and check saves it and asks at once, `POST /v1/code-host {"gitlabHost": "gitlab.example.com"}`, and says what it
found: "Saved. Signed in to <host> as <user>." or the reason); empty, it is glab's own default host when glab is signed
in there, else the one host `glab auth status` lists as signed in. While that works, the card shows the host in words
with **Use a different host**, which opens the field. The GitLab watchers (Merge requests, its review comments, CI
failures) ask the same host, found by the same rule in each pass (`bridge/glab.mjs` `glabHost`), so a pass that runs
before the bridge's own check has answered still asks the right host; a failure on the Watchers line is glab's own
words and the host asked. The bridge never reads your shell profile: if glab works in a terminal only because the profile sets
`GITLAB_TOKEN`, `GLAB_CONFIG_DIR` or `XDG_CONFIG_HOME`, sign in once with `glab auth login --hostname <host>` so glab
keeps the sign-in itself.

Which watchers work with which host:

| Watcher | GitHub | GitLab |
|---|---|---|
| CI failures | yes (`gh`: Actions runs, any branch) | yes (`glab`: pipelines on the default branch of your projects) |
| Pull and merge requests (Changes) | yes (`gh`) | yes (`glab`) |
| Issues and plans | yes (`gh`) | yes (`glab`); plan files and Jira on both |
| Stories | yes (`gh`) | GitHub-only (issues, labels and blocked-by links); the board has no Plan lane on a GitLab bridge |
| Actions minutes | yes (`gh`) | GitHub-only (GitHub's billing) |
| Decisions files | yes (`gh`: one PR per repo per day, into the merge queue) | GitHub-only |
| Relay usage, Disk space, Worktree cleanup, Process cleanup, Work check, Plan usage | yes | yes |

The board's changes lane is named for the host too: "PRs" on a GitHub bridge, "MRs" on a GitLab one (the
coordinator's own words from `--changes-names` are kept unless they are the other host's word).

### Watchers

Watchers run on the Mac, inside the bridge, on a schedule, with no AI. Each turns something that happens elsewhere
into To do rows. You turn them on or off in the board: **Settings, Watchers** (the gear at the top right). Only the
watchers that work with the bridge's code host are listed (see "Code host" above). CI failures,
Issues and plans and Changes are off until you turn them on (Changes turns itself on once if an older Changes poll ran); Disk space, Worktree cleanup, Process cleanup, Work check, Decisions files and Plan usage are on from the start (Plan usage not on a bridge without Claude); Actions minutes and Relay usage
turn on by themselves once what they watch is set up (GitHub owners ticked under CI failures; the phone relay on).

**Your own watchers.** Settings, Watchers, Add a watcher: any command or script of yours, how often to run it and when to
stop a slow run. It runs as you with no shell, and its last line can add To do rows the same way the built-in ones do.
See [docs/own-watchers.md](own-watchers.md), with an example that moves Jira issues that are no longer blocked.

- **CI failures (GitHub Actions).** Tick the GitHub owners whose repos to watch. A red workflow on any branch becomes
  one For Claude row ("CI failed: owner/repo tests on my-branch (PR #12)") with the failed jobs, the first error lines
  of the log and the run's link. A repeat updates that row; when the workflow on that branch is green again, or the
  branch is deleted, the row ticks itself. "Default branch only" watches the default branch alone. Runs no runner
  ever ran, cancelled runs and billing blocks are not failures (billing gets one For You row, "GitHub Actions minutes
  are used up"). The first time a repo is read, older failures are not filed, except a red default branch.
- **CI failures (GitLab pipelines)**, on a GitLab bridge (`tools/gitlab-ci-watch.mjs`). Nothing to pick: it watches the
  default branch of each GitLab project you can push to (the 100 most active; `glab`, its own login, and the Changes
  watcher's `"gitlabHost"` for a self-managed GitLab). A failed pipeline becomes one For Claude row ("CI failed:
  group/project pipeline on main") with the failed jobs, the first error lines of the first one's log and the
  pipeline's link; it updates in place and ticks itself when the default branch is green again. Jobs allowed to fail,
  canceled and skipped pipelines, and jobs no runner ran (no matching runner, a runner fault, used-up CI minutes) are
  not failures. More projects or projects to leave out: `"repos"` and `"exclude"` in the `"ci"` part of
  `<state>/watchers.json` (`group/sub/project`). GitLab's rate limit (HTTP 429) is a wait, not a failure: the watcher
  stops until the time GitLab names in Retry-After (else 5, 10, 20 ... at most 60 minutes) and says "GitLab is
  limiting us until <time>"; the time is kept in `<state>/gitlab-limit.json` for every GitLab caller.
- **Issues and plans.** Open issues assigned to you (on the bridge's code host: its `"github"` or its `"gitlab"` list), `- [ ]` lines of plan files and Jira lists. Its
  sources are the `"issues"` part of `<state>/watchers.json`, for example
  `{"issues": {"on": true, "github": ["owner/repo"], "plans": [{"name": "app", "path": "~/dev/app"}]}}`; the header of
  `tools/todo-sources-poll.mjs` lists every key, Jira's included. Jira's "Assigned to me" list is your unfinished tickets minus
  cancelled-type statuses (Cancelled, Canceled, Won't Do/Fix, Declined, Rejected, Duplicate), dropped by name after the search because JQL
  fails on a status name a site lacks; `"jira": {"mineJql": "..."}` replaces the query (used as written, no name filter).
- **Changes (pull and merge requests).** Fills the board's Changes panel: your open pull requests in any repo, yours
  merged or closed in the last 14 days ("Recent"), the open ones where your review is requested, and every open one in
  the repos listed under `"watch"`. GitHub (`gh`, its own login) or GitLab (`glab`, its own login; `"gitlabHost"` in its part of watchers.json for a
  self-managed one): the bridge's code host decides which. Every 5 minutes it runs one round of `claude/templates/changes-poll.example.mjs`
  (`node tools/watch-changes.mjs --once`) and writes with `--change-sync-file`, like the poll a coordinator used to keep
  running: the panel's filters (ignored repos, maximum age) apply, a change that dropped off a list is looked up once to
  learn merged or closed, and a lookup is kept (`<state>/watch-changes-cache.json`) until the change moves again. The
  watched repos are `{"changes": {"watch": ["owner/repo", "group/sub/repo"]}}` in `<state>/watchers.json`. For a forge
  other than GitHub or GitLab, copy the template, edit it, and name your copy on a `poll:` line under `## Changes` in
  coordinator.md (the coordinator keeps it running); a poll of yours steps aside while this watcher is on.
  **Review comments** (story #178): after each round it reads the comments on your own open changes
  (`tools/review-comments.mjs`). A new comment by someone else becomes a to-do with the **Review** tag (To do's
  **Reviews** chip): who said what, on which change, and a link straight to the comment. It closes by itself when you
  reply (in its thread, or for a comment on the conversation, anywhere on the conversation after it), when its thread is
  resolved, or when the change merges or closes; ticking it marks it handled and the same comment never comes back. Your
  own comments, bots and comments from before the first pass make none. The PRs/MRs chip in the lane bar shows a red
  count of the open ones, and each change shows "2 comments to answer", which opens them in To do. GitHub: one
  `gh api graphql` query a pass, only for the changes that moved or still have an open comment; GitLab: one
  `glab api .../discussions` read (every page) for each of those. What it read is kept in
  `<state>/review-comments-cache.json`.

- **Actions minutes (GitHub Actions).** Once an hour, for each owner (the CI watcher's owners, or its own list), this
  month's Actions minutes from GitHub's billing API. At the threshold (80% by default) or when the minutes are used up,
  one For You row per owner ("GitHub Actions minutes at 85% (owner)"); it ticks itself when back under (the 1st of the
  month, or the spending limit raised). Runs GitHub refused to start for billing, as the CI watcher sees them, count as
  used up, so this is the one row about it: while it is on, the CI watcher's own "minutes are used up" row is not filed.
  Reading billing may need more than `gh`'s default login (`gh auth refresh -s user` for your own account; an org's
  needs an owner or billing manager). When GitHub says no, the Settings part says "not available for <owner>: ..."
  once, the owner is not asked again for a day, and it is never a failed pass.
  **Pause CI while the minutes are used up** (off unless you tick it): a job GitHub refuses to start for billing is a
  red run and a failure email, though nothing failed. With this on, the watcher sets the Actions variable `CI_PAUSED`
  to `true` on each private repo of an owner whose minutes are used up (public repos' minutes are free), and back to
  `false` when they are not (the 1st of the month; a block of an earlier month does not count). It is the one thing
  this watcher writes to GitHub, with the `repo` scope `gh` already has. Give each workflow job
  `if: vars.CI_PAUSED != 'true'` (a job that has an `if` already: `vars.CI_PAUSED != 'true' && (...)`): a job skipped
  that way takes no runner and no minutes, shows grey rather than red and sends no email, and a PR whose checks are
  all skipped merges on its local tests as before.
- **Relay usage.** Every 15 minutes, the phone relay's request count for today (the number the usage bars show:
  Cloudflare's own with an Analytics token, else the relay's) against the free plan's 100,000 a day. At the threshold
  (80% by default) one For You row; it ticks itself when the day resets at 00:00 UTC. It makes no request of its own.
- **Disk space.** Every 15 minutes, the free space on the disk that holds the bridge's state folder. Below both
  thresholds (10% of the disk and 20 GB by default; a big disk is not nagged at 10%, a small one not at 20 GB), one For
  You row with the biggest folders Roundhouse keeps (the state folder and its parts, the bridge's logs, this repo's
  worktrees and build folders) as hints; it ticks itself when there is room again. It deletes nothing.
  Before that, the main session gets one line (`LOW DISK: ...`) when free space falls under 60 GB, and the next one only
  after 65 GB were free again. The line and the watcher's note also count half-deleted simulators (`Deleting-` folders in
  the user's temporary folder, `getconf DARWIN_USER_TEMP_DIR`), which hold gigabytes each; `tools/sim-silent.sh delete <udid>` leaves none.
- **Process cleanup.** Every 2 minutes, the tests, builds, servers and simulators that `light.sh`, `warm-wait.mjs` and
  `sim-silent.sh` started. What belongs to a finished job is stopped 5 minutes after it finished, by process number and
  start time, with everything it started; one chat line only when other jobs were waiting behind it. A test of a job
  still at work is never stopped: with no output and no CPU for 15 minutes the main session gets one line (`QUIET TEST: ...`).
  What was started another way, by the main session itself, or by a job that is not known is left alone.
  `{"processes": {"dryRun": true}}` only reports.
- **Worktree cleanup.** Once an hour, every linked git worktree (never a repo's main checkout) of the repos the live
  merger knows (`<state>/live-repos.json`), plus the `"repos"` listed and every repo with worktrees right under one of
  the `"roots"` (`{"worktrees": {"roots": ["~/dev"], "repos": ["/abs/repo"]}}` in `<state>/watchers.json`). With no
  roots set, the folders those repos live in are the roots, so every repo with worktrees beside them is watched. Repos at or under a path in `"skip": [...]` (repos shared with another profile's Claude, say) are never watched, listed or removed. After a
  `git fetch --all --prune`, a branch counts as merged when its tip is in the remote's default branch or its remote
  branch is gone; else the forge is asked, when one answers: `gh pr list --head <branch>` (GitHub), else `glab mr list
  --source-branch <branch>` (GitLab), and a merged or closed request at this very tip counts (squash merges and closed
  requests), an open one never. No host name is assumed: gh is asked first, glab when gh does not know the remote.
  A detached worktree (an install checkout) counts only in the repo's own `<repo>-wt` folder, at a commit already on a
  remote. A merged worktree is removed only when all of these hold: `git status --porcelain` is empty (untracked files
  count) apart from worker scratch, untracked `*.log`, `*.log.state.json` (warm-wait) and `.branch-*.diff`, which are
  deleted one by one just before the remove; ignored files (build folders) never count and go with the folder;
  `git log HEAD --not --remotes` is empty, or the forge reports a merged request whose head is exactly this tip (a
  squash merge whose branch was deleted); no process works in it (`lsof`); it is not a running agent's worktree; no
  hook or launch agent runs from it; no commit or checkout in it for 2 hours. Then `git worktree remove` (never
  forced), `git worktree prune`, and `git branch -d` (never `-D`: git keeps a branch it does not see as merged). Each
  pass says what it removed and what it skipped and why: the note ("removed 2 (a, b); skipped 5; 3 repos"), the whole
  list in `<state>/watch-worktrees-state.json`, and `node tools/watch-worktrees.mjs --once --dry-run [--root <dir>]`
  prints it. One For You row only when a merged worktree has been kept for over 7 days (a dirty one, say), listing
  them; it ticks itself when none is left. **Dry run** (Settings) decides and reports and removes nothing.
- **Work check** (story #170, to-do #1054). Every 10 minutes, each row in Work's Now tab: a process that is gone (seen
  on two passes), a wait loop (`until grep -q ... <file>`) on a job that already ended or a file nothing writes any
  more, a job past its own deadline (`timeout 600 ...`, `--timeout`, a counted poll loop), a job (not a wait) with no
  output and no work for 3 hours, an agent that has not moved since the last check and has no live job or helper. The
  main session gets one `WORK CHECK` line per row per reason, naming the action (stop it, retry it, answer it); the row
  says "Claude was told: ..." in grey. A healthy wait (a CI or GitHub run wait, warm-wait, an `until` loop,
  `--wait-agent`) is never flagged: it reads "Waiting on <thing> · 12m". There is no Needs a look section: a row that
  needs your own move (an OK card, a permission prompt) is drawn first under Working. Wakes are counted per week, real
  (the row then ended) and false (it went on by itself), in `<state>/work-check.json` and on the watcher's card.
  `node tools/watch-work.mjs --once` prints what a pass finds.
- **Decisions files** (story #247). Every Catch up row (a decision Claude made that you should know about) is also
  written into `docs/decisions.md` of the repo it concerns, so it is kept even if you never read the column: a dated
  entry with its title, why it is worth knowing, the why, what happened and a link back (the to-do's number, and its
  PR, issue or link on GitHub). A row that names no repo goes to this project's own file (the GitHub origin of the
  bridge's checkout). The bridge marks each new Catch up row (`decision` on the row in todos.json); once an hour this
  watcher takes the marked rows of earlier days and opens at most one PR per repo per day (branch `decisions-<day>`,
  made through GitHub's API, no checkout; the commit is by your GitHub noreply address), and puts it into the merge
  queue, which merges it on green checks (a repo whose merges are by hand gets the PR and is never queued). Every entry
  passes the repo-public word check first (`tools/public-words.mjs`: the words this repo's own test bans, email
  addresses, home folders, private host names, and your own words, one per line, in `<state>/private-words.txt`, for
  company and work-host names that cannot be listed in a public repo). Before the check the owner's name (a line `@owner <first name>` in that file, never written in the repo) becomes "the owner" and a second machine's name becomes "a second Mac"; product names are allowed in the decisions file of that product's own repos (`PRODUCT_ALLOW` in `tools/public-words.mjs`, keyed by repo). One it still refuses is held back and the row says
  why. Each Catch up row shows one line: "Decision will be logged in o/r (docs/decisions.md, next daily PR)", "Decision logged in
  o/r (docs/decisions.md, PR #12)" (a link) or "Decision not logged in o/r: held back, <why>". Rows ticked before the bridge
  started recording are added once by `node tools/decisions-backfill.mjs` (`--dry-run` first lists them, by repo, and
  what would be held back); the outcome per row is in `<state>/decisions-state.json`.
- **Plan usage.** Every 10 minutes, how much of the Claude plan is used, for the chip at the top of the board. It starts
  `claude`, sends one `get_usage` control request (the figures behind `/usage`) and ends it: no message, so no model turn
  and no tokens. It skips the pass when every figure is under 5 minutes old. Only percents, dollars and reset times are
  kept (`<state>/plan-usage.json`). It files no rows; when Claude Code gives no figures, the watcher's line says why. On a
  bridge started without Claude (`--no-claude`) it is off, whatever `watchers.json` said before, until you switch it on
  in Settings, Watchers on the Mac's own board (a script cannot). It then asks for these figures only; everything else
  that needs Claude stays blocked.

Actions minutes, Relay usage, Disk space and Worktree cleanup file their rows through the bridge: a pass prints one `WATCHER-RESULT {"rows": [...], "note": "..."}` line,
and the bridge adds a new row, updates the one it filed, and ticks a row the pass no longer names (a row you ticked
stays ticked while it is still true). Turning one off ticks what it filed. The note (how much is free, "not available
for ...") shows under the watcher in Settings and on its Watchers line.

What you need: the code host's command, signed in (`gh auth login`, or `glab auth login` on a GitLab bridge, in a
terminal). The Watchers part and the Code host part show "Signed in to GitHub as <you>" (or GitLab), or what to run. No token is stored by the bridge, shown or sent anywhere: `gh` keeps it.

How they run: the bridge starts one pass at a time as a low-priority child process (`node tools/ci-watch.mjs --once`),
every 5 minutes by default ("Every" changes it), and records how it went: the Work view's Watchers line shows each
one, when it last ran, and "failing" with the error in red when a pass failed. Run now starts a pass at once. Three
failed passes in a row put one For You row on your list ("The CI failures watcher is failing: ..."), which ticks itself
on the next good pass. A pass that hangs is stopped after 10 minutes.

GitHub's limit is 5,000 calls an hour per login, shared with everything else you run. The CI watcher lists each owner's
repos once a pass and reads a repo's runs only when it was pushed in the last day, has a red row, or was last read an
hour ago, so a quiet account costs tens of calls an hour. If GitHub says the limit is reached, the watcher stops and
says "GitHub rate limit; next try at <time>". With CI failures on, you can turn off GitHub's own Actions emails
(GitHub: Settings, Notifications).

Privacy: everything stays on the Mac. Watchers only read GitHub and GitLab; they never write to them. A row holds up to 12 lines of a
failed log; common secret shapes (GitHub tokens, `sk-...` keys, AWS key ids, Slack tokens, bearer headers) are masked,
and "Put the failed log's first lines in the row" can be turned off.

Settings live in `<state>/watchers.json` (the board writes it; a watcher's default "on" is left out of the file, so it
keeps following the setup until you choose); each watcher's last pass, its note and the rows it filed are in
`<state>/watchers-state.json`. The minutes watcher keeps the owners GitHub would not answer for in
`<state>/watch-minutes-state.json`. From an older setup, `<state>/ci-watch.json` and `<state>/todo-sources.json` are read
once, the first time the bridge starts, and folded in (turned on, as they were running); the old launch agents
(`com.nrchat.ci-watch*`, `com.nrchat.todo-sources*`) then step aside on their own and can be unloaded:
`launchctl bootout gui/$(id -u)/<label>`. The same once for the Changes poll: when `watchers.json` has no `"changes"`
part, the bridge looks for the poll that fills it (a launch agent `com.roundhouse.changes*` or `com.nrchat.changes*` that
names this bridge, else the `poll:` line in this profile's coordinator.md), and when that is the ready-made one
(`github-changes-poll.mjs`, or the template run as it is) it takes over its forge, `watch:` repos, recent days and review
list, turned on. A poll of this version then skips its rounds by itself; an older copy keeps running until you stop it:
`launchctl bootout gui/$(id -u)/<label>` and `rm ~/Library/LaunchAgents/<label>.plist`, and delete the `poll:` line
under `## Changes` in coordinator.md so the coordinator does not start it again.

Jobs outside the bridge (a merger, a nightly test run) can show on the same line by reporting each pass:
`node tools/bridge.mjs --service-beat <id> --label "<words>" --every <seconds> [--error "<text>"]`.

### The nightly run

Workers run only the tests they wrote, once, and then compile. The whole suite of every repo runs once a night on this
Mac and finds what a change broke elsewhere (`tools/nightly-suites.mjs`; `--help` says all it does).

```sh
cp docs/examples/nightly-suites.json <bridge state>/nightly-suites.json   # then name your repos and their commands in it
node tools/nightly-suites.mjs --dry-run                                   # what a night would run; starts nothing
tools/install-nightly-suites.sh                                           # the launch agent, and the switch
```

- The config: `start` and `end` (the hours), `quiet` (run only on power and after so many untouched minutes, and stop
  when somebody touches the Mac; `until` is the last day of that rule), `root` (where the worktrees go), `locks` (test
  lock folders `<lock>/pid` to free when a suite that held one is stopped) and `repos`: `name`, `path`, `command` (the
  whole suite, from the repo's CLAUDE.md), and if needed `branch` (default main), `dir`, `prepare` (`npm ci`), `env`
  (`{root}` is the folder of its worktrees, `{run}` a number of this run), `beside` (repos it needs next to it;
  `"watch": false`: a change there is no reason to run), `timeoutMinutes` (default 60), `lane` (see `tools/light.sh`) and `parts` (below).
- One repo after another, each at origin's branch in a worktree of its own that is removed afterwards. One with nothing
  new since its last green run is skipped. Simulators must start through `tools/sim-silent.sh` in the repo's own test script, and that script
  must print `created simulator <name> (<udid>)` for each one it makes: only those are deleted.
- The order: the suite whose last turn is the most nights ago goes first, and of those the shortest. A suite that is cut
  short had no turn, unless it went first that night. So a suite that gets none tonight is among the first tomorrow, and
  a long one cannot keep the others waiting for more than two nights.
- A suite too long for one night runs in parts. `parts` is a command, run in its worktree, that prints one part a line:
  `<name> <minutes, a guess> <file or folder/> ...`. `command` then runs the parts named in `$NIGHTLY_PARTS`, as many as
  fit in 80% of its time: first the red ones and those whose files changed since their last result, for at most half of
  it, then whichever waited longest. A part's result is a line `nightly-part <name> green|red <minutes> [<its log>]` in
  the output, or, for a part named like an XCTest class, what the test log says of that class. The time limit is not red
  as long as one part got through. One red part makes the suite red. It is green when every part's last result is green
  and none of its files changed since; the row and the watcher's line say how old the oldest result is.
- The full test logs (every `test-results/*.log` in the worktree) are copied to `nightly-suites-logs/<suite>@<when>.d`
  before the worktree goes, also when the suite was stopped. Kept: 10 runs of each suite, 14 days, 1 GB in all.
- A red repo is one For Claude row with the failing tests, the logs, and what landed since it was green. It is updated while the repo stays
  red and ticks itself when it is green. No chat note. Settings > Watchers > Nightly tests has the switch and says how
  the last night went; off means nothing runs. The results: `<bridge state>/nightly-suites-state.json` and
  `nightly-suites-logs/`.
- What three nights of six hours look like with 16 suites, worked out from a first night (four suites took 4 to 13
  minutes; the long one, about 350 minutes in all, has 240 a night; the others are guesses from their number of tests):

  | Night | Suites that get their turn | The long suite |
  | --- | --- | --- |
  | 1 (as it was, listed order) | 5, and a sixth cut short | cut off at 240 minutes, two thirds done, log lost |
  | 2 | the 10 that never ran | waits |
  | 3 | the sixth, then all of the first night's | 240 minutes: about half of its screen tests |
  | 4 | the 10 of night 2, then the short ones | waits |

  So every suite runs at least every second night, and the long one is through all its parts in two or three
  turns, so four to six nights; sooner when suites with nothing new are skipped.
- It replaces the nightly Swift run (`tools/swift-nightly.sh`), which its installer removes.
- A retired outside job's line goes with `POST /v1/watchers/<id>` `{"delete": true}` from a program on this Mac.

## 6. Approvals and the Mac confirm dialog

By default the bridge cannot approve anything. Claude Code's permission prompts stay in the terminal, and the board says
"Waiting in the app" at most. This is on purpose: the board's key can be read by any program running as you on the Mac,
Claude included, so the board alone must never approve.

To answer prompts from the board on this Mac, turn on the Mac confirm dialog. Then an Allow on the board does nothing by
itself: the bridge shows a macOS dialog ("Claude bridge: allow this?") with the command, and only your click on Allow in
that dialog approves it. The dialog closes as a no after 60 seconds, and at most 6 can open in a minute. Deny needs no
dialog.

`tools/bridge-agent.mjs` has no option for it: add `BRIDGE_MAC_CONFIRM=1` to the launch agent's environment, then
reload the agent (a kickstart does not re-read the file):

```sh
plutil -insert EnvironmentVariables.BRIDGE_MAC_CONFIRM -string 1 ~/Library/LaunchAgents/<label>.plist
launchctl bootout gui/$(id -u)/<label>
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist
curl -s http://127.0.0.1:<port>/v1/doctor     # shows "approvals":"on","macConfirm":true
```

The bridge's log (`~/Library/Logs/<label>.log`) also says `decisions: the web board, an Allow only after the Mac's own
confirmation dialog`. (The doctor's `decisions:` line only knows about the phone listener and still says `off`.)

Re-running the installer or `bridge-agent.mjs --install` writes a fresh plist without this line; add it again after.
To turn it off, `plutil -remove EnvironmentVariables.BRIDGE_MAC_CONFIRM <plist>` and reload the same way.

## 7. Phones and iPads

![The board at phone width](images/phone.png)

### With a TestFlight invite (no Xcode, no Tailscale)

If the project's owner has invited you to the TestFlight build (the app is listed there as **Roundhouse AI**):

1. Install Roundhouse on your Mac (section 2) and check the board opens (section 4).
2. On the iPhone or iPad, install Apple's **TestFlight** app, open the invite (the email, or the public link you were
   sent) and install Roundhouse.
3. On the Mac's board, press the gear (Settings) and on the **Advanced** tab tick **Approve Claude's requests from your iPhone or iPad**
   and **Use chat, to-dos and notes away from home**, then press **Restart bridge**.
4. Pair: on the **Connection** tab, under **Devices**, press **Pair a device**. In the app, open Settings (the gear), **Add profile** → **Relay
   (scan QR)**, then **Pair (scan QR)**; scan the Mac's code and type the 8-character code the device shows into the
   Mac's dialog.
5. If the board still does not load, check **Use the relay for the board** is on in the app's Device relay sheet.

The relay ([phone-approvals.md](phone-approvals.md)) is end-to-end encrypted and needs no account. Push notifications
need an Apple Push key for the app's bundle id, which only its owner holds ([apns.md](apns.md)), so on your own bridge
the TestFlight app gets no pushes: open it to see what is waiting.

### Building the app yourself, over Tailscale

The bridge listens on `127.0.0.1` only, so a phone cannot reach it directly. The way in is the native app over
Tailscale:

1. **The app.** Build it from `app/` ([app.md](app.md)): your Apple team id, your own bundle ids, then
   `DEVICE=<udid> app/tools/build-ipad.sh` with the device plugged in. The app is the board plus what a web page cannot
   do: push notifications, an Allow / Deny sheet behind Face ID, dictation, Siri.
2. **Tailscale.** Put the Mac and the device on the same tailnet, then on the Mac:

   ```sh
   tailscale serve --bg --set-path /claude <port>
   ```

   The app expects `https://<the Mac's tailscale name>/claude`.
3. **Let the bridge accept that name.** Add `BRIDGE_HOSTS=<the Mac's tailscale name>` to the launch agent's
   environment and reload it, as in section 6. `node ~/src/roundhouse/tools/bridge-doctor.mjs --url http://127.0.0.1:<port> --state <state>` then shows whether
   `tailscale serve` points at the bridge.
4. **Approvals from the phone** (optional) need the bridge's tailnet decision listener, in the same environment:
   `BRIDGE_DECIDE_ADDR=<the Mac's tailnet ip>:<a free port>`, `BRIDGE_APPROVER=<your tailnet login>` and
   `BRIDGE_APPROVER_IPS=<the device's tailnet ip>`. Decisions are taken only from the listed devices.
5. **Push** needs an Apple Push key for the app's bundle id on the Mac: [apns.md](apns.md).

On a Mac you do not own, only do this if your own devices are meant to reach it.

## 8. Two Claude profiles on one Mac

If you run two Claude Code profiles (each with its own `CLAUDE_CONFIG_DIR`), give each its own
bridge. Run the installer once per profile, with that profile's config folder:

```sh
~/src/roundhouse/install.sh --config-dir ~/.claude                 # the first profile
CLAUDE_CONFIG_DIR=~/.claude-two ~/src/roundhouse/install.sh       # the second
```

The second run sees the first bridge's port and label and picks the next free ones (for example 8789,
`com.roundhouse.bridge.8789` and `~/.roundhouse-bridge-8789`). Each profile's `settings.json` gets its own `env` block,
so its hook, watcher and command line find its own bridge. Start each Claude with its own `CLAUDE_CONFIG_DIR`. To remove
one, pass the same `--config-dir` to the uninstaller.

Each bridge also keeps its profile in `claude-profile.json` in its state folder (the installer writes it), and every
Claude it starts (chat answers, compacts, part writers, the Plan usage watcher, the keeper) uses that profile's login. A
bridge on a Mac with two profiles and none set starts no Claude at all and says why, rather than use the default
profile's login. To set it by hand: `node tools/claude-profile.mjs --state <state folder> --set <config folder>` (no
restart needed; without `--set` it shows what the bridge uses).

### Heavy jobs: `claude/tools/light.sh`

Workers run tests and builds through `claude/tools/light.sh <cmd...>`: at most `LIGHT_MAX` (2) at once, at nice 15.
Each bridge has its own slots, in `<state folder>/light` (from the profile's `NR_HOOK_STATE`), so one profile's jobs
never wait on the other's. Jobs are served in the order they came. A waiting job says who holds each slot and how many
stand before it, again every 2 minutes, and waits as long as it takes: run it in the background. A caller that is cut
off after 10 minutes sets `LIGHT_WAIT_SECS=540`: the job then gives up with exit 75 and "not run", and the same command
from the same folder within 12 hours keeps its place. The place is kept too when a waiting job is killed, or the Mac or
the bridge restarts: whoever asks again with the same command from the same folder gets the old number.

Every job, waiting or running, writes a small record in `light/jobs` (its command, folder, process, start time and the
agent that asked). `GET /v1/processes` serves them, and the Work tab lists them under Processes,
one line a job in plain words. Reply on a line reaches Claude as `[re process <id> "words"]` with a line of facts.

A second lane keeps small jobs (unit tests, browser walks) from waiting behind app builds and simulators: write a file
`limits` in that `light` folder with `max=3` and `small=4` on two lines. Waiting jobs read it again, so it works at
once. A job is big when its command, the script it runs, or a shell script called from there (two levels down) names
`xcodebuild`, `simctl`, `sim-silent` or `gradle` outside a comment; `LIGHT_LANE=big` or `small` says otherwise. Without
the file there is one lane, as before.

`claude/tools/light.sh --status` (with the profile's `NR_HOOK_STATE`, or `LIGHT_DIR=<that light folder>`) lists each slot:
the job, the minutes held, the CPU it used just now and how long ago its output last grew, when that can be known; then
the line, in order, with why each job waits. A job with no output for 10 minutes and almost no CPU is marked "looks frozen"; nothing is stopped.
For simulator tests set `LIGHT_SILENT_SECS=600`: a job that prints nothing for 10 minutes is ended (exit 124, only its own
process group) and its slot is free again. It is off by default. A script that sends its output to a log of its own
looks silent, so let it print as well.

To make one profile give way to the other (its work comes second), add `"LIGHT_YIELD": "1"` to that profile's
`settings.json` `env`. The first job in line then waits, and says for which of the two, while

- more than 85% of the CPU cores are in use over three seconds (`LIGHT_LOAD_MAX`, or `cpu=85` in the `limits` file; not on
  a Mac: while the load average is above the number of cores);
- it is a big job on a Mac, another job of its lane runs, and memory is short: macOS says memory pressure is critical
  (`sysctl kern.memorystatus_vm_pressure_level` is 4), or more than 30% of the memory is in the compressor
  (`compressor_mb=20000` sets another limit, 0 turns it off). Free swap is no longer looked at, because macOS adds swap as
  it goes. An old `swap_free_mb` line does no harm: 0 turns the pressure check off, any other number is ignored.

A job that has waited 5 minutes runs anyway when no other job of its lane runs, so on a Mac that stays busy or short of
memory the big jobs go one at a time. `LIGHT_YIELD_SECS` makes those 5 minutes shorter, never longer: the first job in line
holds up everyone behind it.

**Off the charger** a new heavy job waits while the battery is below 40%, and every other job while it is below 15%: app
builds and whole suites can empty a laptop within the hour, and then all work stops. On the charger everything runs; only
when the battery does not fill all the same (a weak charger) and is below 15%, heavy jobs wait. Heavy is a big job, and
one whose command names a whole suite or a package build (`npm test`, `npm run build`, `swift test`, `swift build`,
`cargo test`, `cargo build`, `test-clean-home.sh`); `LIGHT_LANE=small` or `big` says otherwise. What runs goes on. A
waiting job says why, keeps its place while smaller jobs pass it, and goes on by itself within half a minute of the
charger, in the old order. Two lines in the `limits` file set the numbers, read again while jobs wait:
`battery=40` (heavy jobs, off the charger; 0 turns the whole check off) and `battery_small=15` (all other jobs, and heavy
ones on a weak charger; 0 turns only that off). It holds for every bridge, with or without `LIGHT_YIELD`. A Mac without a battery,
Linux, or a `pmset` that does not answer never holds anything back. The nightly run starts only on power when its config
has `quiet`, and stops when the power goes; a nightly run without `quiet`, one started with `--now`, and the nightly Swift
tests wait here like any other job.

Never run a server or anything that runs until stopped (`make run`, `npm start`, `docker compose up`) through
`light.sh`: it would hold a slot all day. A command that looks like one gets a warning and runs without a slot. The
script's header lists every setting.

## 9. Updating

Run the installer again:

```sh
~/src/roundhouse/install.sh
```

It pulls the repo (fast-forward only; a clone with local changes is left for you), restarts the bridge so it serves the
new code, and updates the coordinator skill if it changed (a skill you edited by hand is shown as a diff, not
overwritten). `coordinator.md` keeps every line you wrote; a `##` heading new in the template is appended to it and
named. See [install.md](install.md), "The skill and coordinator.md".

By hand, the same is:

```sh
git -C ~/src/roundhouse pull --ff-only
launchctl kickstart -k gui/$(id -u)/<label>
```

An open board never reloads by itself: its header's notice line says "A new version is available" with Reload. Reload keeps what
you typed, the tab and your place in the chat. Restart Claude Code to load a changed hook or skill. The native app is
rebuilt with its build script after a pull.

### The live branch

Optional: run work before GitHub has merged it. `live` is a branch that exists only in your local clone of a repo (it is
never pushed): `origin/main` plus every PR branch whose head passed the repo's tests on this Mac. The bridge and the
apps on your devices can run `live`, so a finished change reaches you as soon as its local tests pass; GitHub's checks
and the merge happen afterwards. If GitHub then fails it, the PR leaves `live` and a to-do says so.

```sh
tools/live.sh <repo> --try <branch> <sha> [--worktree <path>] [--step <n>]      # the fast tier passed: in live now, no suite after
tools/live.sh <repo> --passed <branch> <sha> [--worktree <path>] [--step <n>]   # this head passed the local tests
tools/live.sh <repo> --build      # recreate live: origin/main + recorded branches whose PR is open at that sha
tools/live.sh <repo> --list       # what is recorded, each "trying" or "passed"
tools/live.sh <repo> --drop <branch>
tools/update-live.sh <checkout> <repo>   # point a bridge checkout at <repo>'s live (or back to origin/main if none)
node tools/live-merge.mjs [<repo>...] [--recorded] [--every 120]   # background loop: merge green PRs, drop red ones, rebuild live
```

- In a repo that has `tools/test-clean-home.sh` (Roundhouse), `--passed` refuses a commit that script has not run the
  whole suite on (no shard or name filter, no uncommitted change to a tracked file): a whole-suite pass stamps
  `.git/live/tested/<sha>`, so "passed locally" is always the suite CI runs, on that exact commit. Repos without the
  script are taken at their word.
- A repo without that script can name its own local tests: `.roundhouse.json` `"checks": [{"name": "unit", "command": "swift test"}]`, read from the committed file at the head. `--try` runs each command in the head's checkout (through `claude/tools/light.sh`, one heavy job at a time), records the head passed (no suite follows) only when they all pass, and stamps it so the same head is not run twice. This is how a repo whose GitHub checks cannot run (no paid macOS runners) still merges, through live-merge's no-checks path, on tests that ran on this Mac.
- One test suite at a time per repo (to-do #562): every `tools/test-clean-home.sh` run takes a lock in the repo's git
  common dir, shared by all its worktrees (`tools/suite-lock.mjs`). A run not limited to named files (the whole suite,
  a shard, a name filter) takes `.git/live/suite.lock`, the same lock as the full suite of `--try --suite` below; a run limited
  to named test files (the fast tier) takes `.git/live/suite-files.lock`, its own limit of one, so `--try` never queues
  behind a whole suite. A second run prints `waiting for the other test suite (pid N)` and waits, up to 60 minutes
  (`RH_SUITE_LOCK_WAIT_MS`), then fails with exit 75 and runs nothing; a lock whose holder died is taken over.
  While a run waits it keeps a wait record, `~/.roundhouse-locks/waits/<pid>.json` (who it waits for, since when), so
  the board shows its job as "Waiting for test slot · held by <who>" instead of Stuck. The bridge reads the machine's
  test slot the same way: a folder `test.lock` in the bridge's state folder, made with `mkdir` by a repo's test script,
  holding `pid` (the holder's) and `repo` (a word for what it tests).
- `--try` (to-do #545) is the fast way in: no simulator and not the whole suite. It runs the fast tier
  (`tools/live-fast.mjs`) in the worktree at that head, unless the head already has its stamp: the board build and its
  stamp check when `board/` changed, `swift build` for a changed Swift package (an `xcodebuild` compile, no simulator,
  for `app/App`, in a throwaway copy of the head's `app/` re-vendored from its own `swift/`, so a branch that changes
  `swift/` and `app/` together compiles; the worktree is not touched), and in one `tools/test-clean-home.sh` run the tests for the changed files (a changed test, tests named
  after or naming a changed file) plus always the contract and parity tests (`cli-contract`, `served-contract`,
  `relay-parity`, `docs-check`, `scrub`). A pass stamps `.git/live/fast/<sha>` and records the branch as passed:
  `--build` merges it, so you can install and try it at once, and live-merge lands it once GitHub's checks pass. What a
  change broke elsewhere is found by [the nightly run](#the-nightly-run), on main, not by each branch (to-do #2770).
  `--try --suite` is the old way: the branch is "trying" and the whole suite runs in the
  background (`tools/live-suite.mjs`, under `nice -n 15`, one suite at a time per repo: `.git/live/suite.lock`; the
  output in `.git/live/suite-logs/`). It passes: the branch becomes "passed", as `--passed` would make it. It fails:
  the branch is dropped, `live` rebuilt without it, and a for-claude to-do names the failing tests. When the Mac went to
  sleep during the failed run (`pmset -g log`), the suite runs once more first, once per commit. live-merge merges
  only passed branches, drops a trying one whose GitHub checks fail like a passed one, and starts the suite again for a
  trying branch whose runner died (a reboot). A head the whole suite already passed is recorded passed at once.
- Records sit in the repo's `.git/live/passed.json`. `--build` merges them oldest first and skips, with the reason, any
  whose PR has a newer head than the one that passed, has no PR, or conflicts with what is already in `live`. A merged
  or closed PR drops out (main has it, or it is gone). `--build` never pushes and never merges a PR, and never touches
  a checkout: only the `live` ref moves (HEAD, index and files of every worktree, a person's main checkout included,
  stay as they were). To build or install from `live`, use a detached worktree: `git -C <repo> worktree add --detach
  <path> live`.
- One `--build`, `--passed` or `--drop` runs at a time per repo (`.git/live/lock`): a second waits for the first, up to
  10 minutes (`LIVE_LOCK_WAIT_MS`), then fails saying so (it never skips a branch); a lock whose process died is taken over.
- Every repo that records a pass is written to `<bridge state>/live-repos.json`; `live-merge.mjs --recorded` covers
  all of them (read again each pass), so one launch agent lands PRs in every repo, not only Roundhouse.
- `tools/live-merge.mjs` checks each recorded PR at most every 2 minutes with `gh`. All checks green: it squash-merges
  the PR pinned to the sha that passed (`gh pr merge --squash --match-head-commit`), ticks the worker's "GitHub's
  tests and merge" step (`--agent-step <worktree> <step>` from the record) and removes the worker's worktree when it
  is clean and still at that sha. Then it rebuilds `live`. When an update changed the files it runs from, it exits 0
  after the pass; its launch agent needs `KeepAlive`, which starts it again on the new code.
- The merge queue leaves a branch alone while `live` has it as trying, or after `live` dropped it (its full suite
  failed, its checks went red, or `--drop`), until it is recorded again and passes; `--merge-queue-list` says why. In a
  repo that uses `live`, a PR whose branch live never had (a `--merge-signoff` queues one) waits the same way for a pass
  at its head. After 24 hours held it adds one for-claude to-do, so nothing waits for good.
- A check failed: the first time at a commit, live-merge reruns that run's failed jobs once (when the run has ended) and
  the PR stays in `live` with no to-do until the rerun ends, so one flaky test or a runner's network trouble takes
  nothing out. Red again at that commit, a rerun GitHub refuses, or a failed check outside GitHub Actions: it adds one
  for-claude to-do "PR #n failed on GitHub: <check>; fix or drop from live" and drops the PR. It goes on watching a
  dropped PR (30 days): checks green at the same commit put it back in `live` and tick the to-do. `--drop` by hand ends
  that. What it knows is in `.git/live/reds.json`, one entry per commit, so a commit is rerun once, ever. The merge
  queue follows the same rule (`tools/rerun-once.mjs`).
- A check that never ran to an end because of GitHub's runners (cancelled, "not acquired by Runner", timed out without
  hitting the job's time limit) is no failure: the PR stays in `live` and live-merge reruns it (`gh run rerun <run>
  --failed`, 3 times for one head, 5 minutes apart at least). After 3 reruns it adds one for-claude to-do, keeps the PR
  in `live` and reruns it every 30 minutes until a runner takes the job (macOS capacity can last hours). Only a real
  failure (or a job that ran past its time limit) drops it.
- Green, but GitHub says the PR is not mergeable (each merge to main makes the PRs still waiting conflict on the
  built files, and on the changelog when they add a line to it instead of an entry file): live-merge catches up one such PR a pass, the lowest number first, the way
  `tools/live-regen.mjs --catch-up` does (merge origin/main in, regenerate, the whole suite under `nice -n 15`, push a
  merge commit, record the new head), and starts no other catch-up while that one's checks run on GitHub. A conflict in
  a real source file, or a suite that fails on the merge: one for-claude to-do, and that head is not tried again. The
  to-do names each failing test file, its first failing test and error line; the whole output is kept in
  `~/Library/Logs/roundhouse-catch-up/`. Run live-merge's launch agent with `ProcessType` Standard and `Nice` 15, never
  `ProcessType` Background: that throttles the suite until its timing tests fail, so a catch-up there refuses to run it.
  Anything else (no network, a generator, a refused push) is tried again 30 minutes later.
- A branch `--build` skips for a conflict catches up by itself (to-do #563). Each squash-merge to main makes a branch
  still in `live` that carried the merged branch's commits (one stacked on it) conflict; it used to drop out of `live`
  until someone merged main into it by hand. Now `live.sh --build` (and live-merge's rebuild after a merge) starts
  `tools/live-catchup.mjs` in the background for every branch it skipped that way (output in
  `.git/live/catchup-logs/runner.log`). In a throwaway worktree it merges `origin/main` into the branch (a merge commit
  on its head, never a rebase) and settles only what is mechanical: the changelog (both sides), the generated files
  (rebuilt: the board build and its stamp, the vendored copies) and add-only conflicts, where both sides only added
  lines at the same place and kept every base line (two entries at the end of one list: both kept, a line both added
  once). It runs the fast tier on the merge, pushes it (a fast-forward, never `--force`) and re-lands it with `--try`
  (the record keeps the worker's worktree and step), then rebuilds `live`. A real code
  conflict, a conflict with another branch in `live` (the branch already has main), or a fast tier that fails pushes
  nothing and adds one for-claude to-do whose detail names the branch, the files and the PR. Limits: a head is tried
  once (never in a loop); a try that failed for no reason of the code is tried again after 30 minutes, at most 3 times;
  at most 6 new heads caught up an hour per repo (those retries do not count); one run at a time (`.git/live/catchup.lock`; state in
  `.git/live/catchup.json`). `LIVE_AUTO_CATCHUP=0` turns it off. The worker's own worktree is left behind origin.
- No check will ever run (none reported 15 minutes after the pass, or every failed check is a job GitHub never started,
  as when Actions is blocked by billing): it merges on the local tests only when the base branch has no required checks
  (rulesets and branch protection both read; a private repo whose plan has neither counts as none), and says so in a
  PR comment. Required checks, or rules it cannot read: one for-claude to-do, and the PR stays in `live`.
- The coordinator's brief ends each job that opens a PR with two steps: "Record it in live and deploy" (the worker runs
  `--try` (the fast tier) or, after a whole-suite run, `--passed`, then `--build`, installs or updates the bridge from `live`, reports done and stops) and "GitHub's
  tests and merge (done by live-merge, not by you)" (ticked by `live-merge.mjs`). Workers never wait on GitHub.
- To run a bridge from `live`, update it with `tools/update-live.sh <bridge checkout> <repo>` after `--build`, then
  restart it (`launchctl kickstart -k gui/$(id -u)/<label>`). It refuses (exit 3) the source repo itself or any
  worktree of it, a checkout with uncommitted changes, and one on a branch other than main or live: it never switches
  a checkout a person works in.
- The risk you take: something in `live` can still fail on GitHub. It then leaves `live` at the next rebuild; anything
  already installed from it stays until the next install.

#### Generated files and the changelog

PRs that wait together all touch the same few files: the changelog and the built files (`bridge/board/board.js` and
`SOURCE`, the vendored copies under `app/vendor/`).

- The changelog: a change adds its lines as a new file, `changelog.d/<branch>.md` (`app/changelog.d/<branch>.md` for
  the app's changelog), one or more `- ` lines and no heading, never a line under "Unreleased" in `CHANGELOG.md`.
  GitHub ignores `merge=union`, so two PRs that both added a line there conflicted on GitHub as soon as one merged; two
  PRs never write the same entry file. `node tools/changelog.mjs` prints what is unreleased, `--check` (run by the
  suite) refuses a malformed entry file, and at a release `--release "<version>" [--dir app]` moves Unreleased and the
  entry files under the new version heading and deletes the files.
- The built files (`bridge/board/`, made by `cd board && npm run build`; `app/vendor/Board`, `BridgeChat` and `tests`,
  made by `app/tools/bridgechat-sync.sh`) are made on main only. A branch changes the sources (`board/`, `swift/`,
  `tests/fixtures`, `tests/contract`) and leaves the built files as main has them: build the board locally to try a
  change, but do not commit the output. `node tools/built-files.mjs --guard` fails (in the suite and in CI's
  `built-files` job on every PR) when a branch changes one, and `node tools/built-files.mjs --restore` puts main's copy
  back. Both compare with the newest `tools/regen-main.sh` commit the branch holds when that is newer than its merge
  base with `origin/main`, so a checkout whose `origin/main` is behind the branch's main does not count main's rebuild
  as the branch's change. After each merge, CI's `board` job runs `tools/regen-main.sh` on main: it commits the rebuilt board and the
  re-vendored copies as `github-actions[bot]` (a noreply address), pushes without force, does nothing when nothing
  changed and never runs for its own commit. Until it lands (a few minutes), a checkout that pulls main serves the
  previous board.
- `live.sh --build` rebuilds them on top of everything it merged (one more commit in `live`, cached in
  `.git/live/built.json`), so the bridge and the apps built from `live` run every branch's board and Swift code. Each
  `generated` entry in `.live-regen.json` with a `fresh` command (exit 0 when its files are current: `stamp.mjs --check`,
  `bridgechat-sync.sh --fresh`) is checked and rebuilt when stale. A rebuild that fails is said loudly: a `LIVE BUILT
  FILES ARE STALE` log line and one for-claude to-do naming the error; `live` then carries main's built files.
- The app's scripts (`unittest.sh`, `uitest.sh`, `build-ipad.sh`, `build-mac.sh`) and CI's `ios-app` job run
  `bridgechat-sync.sh --ensure` first: it re-vendors from HEAD (no fetch, no Swift tests) when the copy differs from
  the checkout's sources, so a branch's Swift change is built into the app. Do not commit what it writes on a branch.
- PR branches made before this rule: `node tools/built-files.mjs <repo> --drop-built <branch>...` merges `origin/main`
  in, takes main's copy of every built file and pushes the merge (never forced); a real conflict pushes nothing.

Locally none of these block a branch. `.live-regen.json` at the repo root names them: `union` files (append-only,
`CHANGELOG.md`, for branches that still add a line there; `.gitattributes` says `merge=union` for git too) keep both
sides' lines, and each `generated` entry's files are never merged as text: one side is taken, then its `run` command
rebuilds them from the merged sources (the board build, then `bridgechat-sync.sh --ref {commit} --no-test`, where
`{commit}` is the merge so far). Only a conflict in any other file is a real one.

- `live.sh --build` settles such a merge in a throwaway worktree (removed afterwards; the build reuses the board's
  installed packages and compile cache from the repo's own checkout) and commits the result into `live`; the log line says what it settled.
  The settled tree is cached in `.git/live/regen.json`, so a rebuild of `live` does not build again. A real conflict
  is still skipped with its files named, and so is a rebuild that fails.
- `node tools/live-regen.mjs <repo> --catch-up <branch>... [--no-push]` does the same for GitHub, when a PR stopped
  merging because the one before it landed: it merges `origin/main` into the PR branch (a merge commit on top of its
  head, never a rebase or a force-push), regenerates, runs the `test` command (`tools/test-clean-home.sh`) on that
  commit, pushes it, and records the new head as passed when the branch was in `live`. GitHub's checks then run on it.
  A real conflict or a failing suite pushes nothing. The worker's own worktree is left behind origin; pull before
  more work there.
- The vendored Swift tests are not run by these merges (`--no-test`); CI's Swift jobs run them on the PR.

## 10. Uninstalling

```sh
~/src/roundhouse/tools/uninstall-agent-console.sh --dry-run   # what it would remove
~/src/roundhouse/tools/uninstall-agent-console.sh             # asks before each step
```

It removes exactly what the installer recorded in `<config-dir>/agent-console-install.json`, nothing else:

- the launch agent (stopped) and its log;
- its entries in `settings.json` (a value it replaced comes back; a settings file it created is deleted);
- the coordinator and stories skills and `coordinator.md` it created, unless you edited them;
- the state folder it created (the chat and the To do list; `--keep-state` keeps it);
- the clone it made, unless it holds changes or commits that are not pushed.

Options: `--yes`, `--dry-run`, `--keep-state`, `--config-dir DIR` (for a second profile).

## 11. Troubleshooting

Start with the doctor. It only reads, and every line ends `ok` or says what to change:

```sh
node ~/src/roundhouse/tools/bridge-doctor.mjs --url http://127.0.0.1:<port> --state <state>
```

**The bridge is down** (the board cannot connect, `curl` fails):

```sh
node ~/src/roundhouse/tools/bridge-agent.mjs --status --port <port> --label <label>   # exit 0 and "up" when it answers
curl -s -o /dev/null -w "%{http_code}\n" http://127.0.0.1:<port>/health                # 200
tail -n 40 ~/Library/Logs/<label>.log                                                  # why it stopped
launchctl print gui/$(id -u)/<label> | head                                            # is the agent loaded?
launchctl kickstart -k gui/$(id -u)/<label>                                            # restart it
```

If the agent is not loaded at all, run the installer again; it re-installs it.

**The board says "Claude not running" / "AI offline"**: no watcher is listening.
- Ask the session to start the watcher again, without `--app` (with `--app chat` the board shows offline):
  <!-- watch -->Start the watcher with the Bash tool, run_in_background: true, alone in its own response: `zsh ~/src/roundhouse/tools/term-watch.sh` (no --stream, never the Monitor tool: each 30-min Monitor expiry is a paid wake). Idle it costs nothing: it exits only when something needs you, or with WATCH RENEW. Each time it exits, start it again as the FIRST tool call of the turn that handles what it printed.<!-- /watch -->
- `bridge.mjs --status` (no text) and `curl -s 127.0.0.1:<port>/health` say whether a watcher is alive and since when.
- `WATCH REFUSED` means another session is registered as the one that answers. If that session is gone,
  `term-watch.sh --takeover`.
- A session busy for more than 90 seconds can show as offline for a while; your messages wait and arrive when the
  watcher is back.
- No session reacts at all: was Claude started in a folder under `--code`, after the install? Sessions outside the code
  folder are left alone.

**Permission prompts stay in the terminal / approval cards never show**: approvals are off, which is the default. The
doctor says `decisions: off`. Answer in the terminal, add allow rules for commands you trust to Claude Code's settings,
or turn on the Mac confirm dialog (section 6). For the phone, see section 7.

**Ports**:
- The installer refuses because something already listens on the port: a bridge started by hand in a terminal, or a
  second install. Find it with `lsof -nP -iTCP:<port> -sTCP:LISTEN`, stop it, or pass `--port` with a free one.
- No free port in 8788 to 8799: pass `--port N` (1024 to 65535).
- After changing the port by hand, the `env` block in `settings.json` and `bridge.json`
  beside it must name the same port. Running the installer
  with `--port` keeps the two in step.

**The board looks old**: the bridge serves the board from its clone. Update (section 9), then use the Reload bar.

**`localhost` does not work**: use `127.0.0.1`. The bridge refuses host names it does not know.

More in [install.md](install.md) ("When something is wrong") and [architecture.md](architecture.md).
