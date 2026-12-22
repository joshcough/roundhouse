# Changelog — Roundhouse

Every user-visible change adds its lines in the same push as a new file,
changelog.d/<branch>.md ("- " lines, no heading), never under "Unreleased"
here: GitHub cannot merge two PRs that both add a line here. Plain words,
what the person sees in the apps that use the bridge. When a version ships,
`node tools/changelog.mjs --release "<version>"` turns Unreleased and the
entry files into the version heading and a fresh "Unreleased" starts.

## Unreleased

## 1.1 (2026-12-23)

Everything since the first TestFlight build (app 1.0, 2026-12-04). The bridge, the board and the app go together:
update all three, then restart the bridge (launch agent `com.roundhouse.bridge`) and its watchers.

### Phone and iPad app

- The app is the board now, on every device: Chat, Work, To do, PRs, Plan and Jira, with the app's own dictation, camera,
  push and Siri around it. It is called Roundhouse.
- Works away from home: pair by QR code through your own end-to-end encrypted relay. A profile on **Automatic** uses the
  Mac's address at home and the relay elsewhere, and goes back to direct by itself when the Mac's address changes. The
  header says **Direct**, **VPN**, **Relay** or **Offline**.
- One profile per Mac, switched with no restart. Several iPhones and iPads can pair with one bridge; each gets every prompt.
- Allow or Deny right on the notification (Allow asks for Face ID). A "Your turn" push when one of your to-dos becomes
  ready; the app icon counts what waits on you.
- iPhone: a Live Activity and Home and Lock Screen widgets with running workers, waiting cards and your to-dos.
- Hands-free: talk with Claude without touching the phone. It listens, sends after a pause and reads the answer aloud.
- Dictation shows your words as you speak and stays on the device by default; "then your Mac" adds the Mac's Whisper
  pass when the Dictation add-on is installed.
- Attach any file, not only pictures. Big photos are made smaller first and every attachment shows how far it got.
- **Try the demo**: a first run with no Mac offers a demo with made-up rows, besides "Connect to your Mac".

### Chat

- Nothing you send is lost: a message waits while the bridge is away and goes once, in order. Ticks show sent, delivered
  and read. Long messages (up to 50,000 characters) reach Claude whole.
- Claude's questions are cards with option buttons; a tap or a reply answers, and the card says how it ended.
- React to notes, star messages (Chat | Starred), and Reply to any row (a to-do, an agent, a PR, a story).
- Each message shows where you sent it from (iPhone, iPad, Web, Mac), and the chat keeps your place.
- Each device keeps the chat history (up to 20,000 messages, readable offline); long chats open at once.
- Search everything with `/` or the magnifier: chat, to-dos, work, PRs and stories.
- 🔊 reads a note aloud; Settings > General > Save transcript saves the chat as Markdown.

### Board

- Lanes side by side: hide, move and resize them, and hide tabs you never use. One Project menu narrows every lane to a
  repo.
- Settings in tabs: General, Connection, Notifications, Watchers, Add-ons, Tokens and Advanced. Text size (Small to Huge)
  and layout hold on every bridge.
- All warnings sit in one line in the header. The board reconnects by itself after a bridge restart and offers an update
  when a new version is out.
- A Claude menu with Compact (with an optional note), Clear and Restart, when Claude runs in tmux (`bin/roundhouse-claude`).
- A plan usage chip in the top bar (week and 5-hour use; amber when ahead of time, red from 90%). Settings > Tokens shows
  where the tokens went, with switches that cut Roundhouse's own share.

### Work

- Agents is now **Work**: agents and their helpers, background jobs, services and watchers, grouped under the to-do or
  story they work on.
- A worker shows its steps ("Step 2 of 4") and when it last did something; waiting, quiet and stuck are said in plain
  words. Stop, Pause, Resume and Reply on each row; dead rows end themselves.
- A row shows where the work is: PR, branch, worktree, commits, and the changed files with their diffs.
- Finished has search and folded cards; Just finished keeps the last ones on Now for 10 minutes.

### To-dos and stories

- Tabs **Needs you**, **Claude's work** and **Later**: a row sits with whoever has the next move. Steps are checkboxes,
  with a Why and a Done when.
- A to-do can wait on another to-do, an agent, a PR or a time, close itself when its PR merges, come back on a schedule,
  have a priority, and be grouped or split into parts. One idle for a week is asked about once.
- Rows come in by themselves: CI failures, issues, plan lines, Jira tickets and new review comments on your PRs. Catch up
  lists what finished without you.
- The Plan lane shows your stories (GitHub Issues) in work order, with criteria, blockers and a graph; drag to reorder.
  Jira has its own lane and graph.

### PRs and merges

- The PRs (or MRs) lane: your own, review requests and watched repos, as a tree, with checks, comments and **Fix it**;
  filters for old changes and ignored repos; Auto-fix per repo (off by default).
- Merge queue: a worker opens the PR and hands it over; the bridge merges it once the checks pass, and reruns a flaky or
  runnerless GitHub job before giving up.
- The `live` branch: main plus the PRs that passed on this Mac, so your devices run finished work before GitHub merges it.

### Watchers and jobs

- Watchers run inside the bridge (Settings > Watchers): Changes, CI failures, Stories, Issues and plans, Worktree
  cleanup, Plan usage, Work check, Merge queue and more. Each shows its state, next run, Run now and its last passes.
- One code host per bridge, GitHub or GitLab (Settings > General > Code host). GitHub rate limits are waited out.

### Setup and install

- `install.sh` (with `--dry-run`, asking before each change) and `tools/uninstall-agent-console.sh`; the launch agent keeps
  the bridge up; `node tools/bridge-doctor.mjs` checks a Mac. See docs/setup.md.
- Add-ons: Dictation and Write part install from Settings > Add-ons, with their size and a progress bar.
- Safer on a network: the token can be asked only of other machines (`BRIDGE_TOKEN_SCOPE=remote`), and other web pages open
  on the Mac cannot read the chat or post to it.
- Everything is named Roundhouse: state in `~/.roundhouse-bridge`, launch agents `com.roundhouse.*` (the installer moves
  the old ones).
- An Android app (`android/`, docs/android.md); not in Google Play yet.

### Bridge internals

- The listening watcher restarts itself when it dies, and every reply meant for you reaches the chat.
- Worker briefs are checked at the spawn (step ticks, UI review with a fresh reviewer, at most 8 agents at once), and the
  hook never grants a permission for you; a refused worker call gets a Retry card.
- Fewer tokens: waits keep the cache warm, the watcher no longer wakes Claude every 30 minutes; README "What it costs in
  tokens" has the measured numbers.
