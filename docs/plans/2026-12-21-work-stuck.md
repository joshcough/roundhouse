# Work card "Stuck" from the agent, not from a quiet server (issue #435; to-dos #2054, #2059, #2061)

A worker ran `make run` in the background. It never exits and prints nothing once up. The hook did not tag it a
service (SERVICE_CMD has no `make run`), so after 20 minutes the job read "Quiet for 22m", and the board's
`cardState` (board/src/Component/AgentsHelpers.purs) said the whole to-do card was **Stuck** because ANY row had
show.kind "stalled". The agent was green and made 2 commits meanwhile. The header said "Stuck" with no cause, and the
card had no Reply of its own.

Branched from origin/sendback-steps (PR #436): both touch tools/bridge-hook.mjs, bridge/agents.mjs and the agent card.

## a) Stuck comes from the agent (board, cardState; bridge facts)

- The card is Stuck only when (1) an agent row (not a job) is stalled (its own silent stall: no hook event, step,
  progress or commit for 20 m, `agentStallOf`, which already reads the worktree's commit time), or (2) a job is stalled
  and the agent that started it is NOT active (its show.tone is not green: it is itself waiting or quiet). A job whose
  starter is green stays "Quiet for 22m" on its own row (useful, Stop still there) but never colours the card.
- A service (worker "service") and a Monitor never make anything Stuck (already true at the row; now also at the card).
- Bridge: `activityQuiet` also reads the agent's newest commit (below), so a commit counts as activity.

## c) Newest commit on the card (bridge fact, board text)

- The sweep reads each live agent row's worktree reflog (no git process: the last 16 KB of `logs/HEAD`, as
  `worktreeCommitAt` already stats it) and stores `commit: {at, sha (7), subject}` from the newest "commit…" line;
  a change bumps the row's rev. `shown()` serves it as data.
- The agent row's status line ends "· last commit 4m ago: <subject>" (board formats the age, as for every time).

## b) Card header names the cause, links to it, and has its own Reply (board; one served-quote field)

- `cardCause :: Card -> Maybe {word, tone, row}` replaces `cardState`'s bare word: Needs you > Stuck > Failed >
  Waiting, each naming its row: "Stuck: job Start isolated stack… · quiet 22m", "Waiting: agent Build X · on main CI".
  The row part is a link button (Jump "agent:<id>": scrolls to and focuses the row).
- Each ticket card's head gets a labelled "Reply" button (the same composer as a row's Reply). Its quote is the card's
  to-do (`{kind: "todo", id}`; a story or no-ticket card: its lead agent `{kind: "agent"}`) plus
  `about: {agent: <cause row id>, why: "stuck"|"waiting"|"needs-you"|"failed"}`. The bridge keeps `about` only when the
  row is in the store and the word is one of those; the watcher prints `  about: stuck job <id> "<label>"` under the
  TERMINAL MSG line, so Claude gets the to-do, its facts line, and what is stuck.

## d) Service detection (PLAN ONLY until the Fable review; Josh #1994)

Goal: a job meant to run until stopped (a dev server, `make run`, `docker compose up`) is a Service, never Stuck.

### Signals considered

1. **Name rules (today):** SERVICE_CMD / SERVICE_DESC in tools/bridge-hook.mjs, the label fallback in agents.mjs.
   Cheap, decided at launch, no false "stuck" window. Misses anything not in the list (`make run`, `just dev`,
   `./bin/start`). Widening: `make (run|qa|serve|dev|start)`, `docker compose up` / `docker-compose up` without `-d`
   / `--detach`, `just (run|dev|serve)`. False positive: a `make run` that is a one-shot script (rare; it then ends,
   and an ended service is just finished).
2. **Listening TCP port in the job's process tree:** `lsof -a -iTCP -sTCP:LISTEN -p <pids>`. Catches servers whatever
   they are called. False positives: a test run that starts a server for its tests (a Playwright / supertest suite,
   `npm test` booting a dev server, xcodebuild's test host), which ends by itself; if retagged it can never be Stuck
   while it hangs. False negatives: a queue worker, a file watcher, `tail -f`, a scheduler: long-lived, no port.
   Docker: the containers' ports belong to the docker VM, not the CLI's tree, so `compose up` shows no port.
3. **Never exits / ran long:** not a signal by itself: a hung test also never exits; that is exactly the stuck case.
4. **A worker mark:** the worker says so (a proposed CLI flag to mark a task, or a "(service)" word in the Bash description).
   Exact, but convention: a worker who forgets is today's bug (Code over convention, #1416).
5. **Docker containers it started:** `docker ps --filter label=com.docker.compose.project=<dir name>` for a
   `compose up` job. Proves the stack is up; needs docker on PATH and a daemon call per pass.

### Where the check runs

- **A watcher every 60 s** (spec as asked: a new "Servers" watcher script, a once-only pass, group "computer", rows protocol): shows
  in Settings > Watchers with its last pass. But a watcher is a separate process that must re-find each job's
  processes (lsof on the output file, ps), which the bridge's reconcile already does every pass (`jobsBusy`:
  `lsofHeld` → roots, `psAll` → `procTrees`), and it must write the tag back through a new route.
- **In the bridge's reconcile** (bridge/server.mjs `jobsBusy` already holds each live job's process tree): one more
  `lsof -a -iTCP -sTCP:LISTEN -p <pids>` over jobs not yet tagged, only for jobs past e.g. 2 minutes (a test's brief
  port is gone by then more often than not). No new process, no new route; not visible in Settings > Watchers.

### Proposal to review

- Widen SERVICE_CMD (certain): make run|qa|serve|dev|start, docker compose / docker-compose up without -d.
- Port test as a *soft* signal: a job still running after 2 min whose tree has held a LISTEN socket on two passes in
  a row is shown as "Service (listening on :8080)" and is never Stuck; it becomes a Job again if the port closes.
- Run it inside the reconcile, not as a 60 s watcher; record the last check on the job row (data) instead of a
  Watchers row. (Deviation from the brief, pending the review's verdict.)

Tests: tests/work-stuck.test.mjs (bridge: commit fact, activityQuiet, about quote, watcher line), the hook's
SERVICE_CMD cases, board spec for cardCause, the header link and the card Reply; for d) a fake server child (node
listening on an ephemeral port) found, a plain sleep child not.

### Fable review verdict (2026-12-21) and what is built

- **Port test: no.** 80 of this repo's 222 test files start a server; a hung `npm test` with a fake server listening
  would become a Service and could never be Stuck, the one case Stuck exists for. It also misses compose (ports are in
  the docker VM), queue workers, `tail -f`. After a-c an untagged server under a green agent only greys its own row.
- **Watcher: no** (and not the reconcile either): nothing recurring is added, so no watcher is needed. If a periodic
  judgement is ever wanted it belongs in the existing Work check watcher, not a new "Servers" one.
- Built instead: SERVICE_CMD widened (`make|just run|serve|dev|start` with a `(?![-\w])` guard, `docker compose up` /
  `docker-compose up` without `-d`/`--detach`/`--abort-on-container-exit`/`--exit-code-from`; `make qa` left out:
  nobody can say it never exits) and tightened (a command that runs a test runner is never a Service by the port,
  poll or serve words).
- Hole closed in a: a live service child no longer keeps its agent from a silent stall (liveChildOf / lifeOf skip
  services), so a hung worker with its server up is still Stuck.
- A job the Work check marked (dead, past its deadline) still makes the card Stuck even under a green agent.
