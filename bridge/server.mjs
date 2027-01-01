#!/usr/bin/env node
// bridge/server.mjs — a model-agnostic chat bridge: ONE server in front of
// whatever models you have, for a browser-based chat client that may lose
// its connection mid-reply (a backgrounded mobile tab). It speaks the OpenAI
// chat-completions protocol and runs each turn as a JOB that survives the
// client dropping away: the answer is kept until the client fetches it.
//
// App-specific behaviour (system prompts, an optional extra static-file
// route, the default state-directory name) comes in through a `profile`
// object passed to every call here — never hardcoded in this file. See
// "profile shape" at the bottom of this comment. A consuming app keeps its
// own profile module and a thin CLI shim that calls `main(process.argv,
// profile)`.
//
// Every CLI command and its arguments are declared in bridge/cli.mjs (one command table, one parser; `--help` lists
// them). A line the table does not accept exits 2 and starts nothing; the server starts only from its own flags.
//
//   node bridge/server.mjs --repo /path/to/repo                  # auto: LM Studio :1234 + Ollama :11434 if up, Claude Code if installed
//   node bridge/server.mjs --repo DIR --upstream lmstudio=http://localhost:1234 --upstream ollama=http://localhost:11434
//   node bridge/server.mjs --repo DIR --claude full       # let Claude Code use every tool it has here (edit, run, push)
//   node bridge/server.mjs --repo DIR --no-claude         # models from the upstreams only
//   node bridge/server.mjs --repo DIR --token s3cret      # require "Authorization: Bearer s3cret"
//   node bridge/server.mjs --repo DIR --host 0.0.0.0      # listen beyond this machine (put TLS in front: Tailscale Serve, Caddy…)
//
// Flags (env in brackets): --port N [BRIDGE_PORT; the client commands ask tools/bridge-target.mjs] · --host H
// [BRIDGE_HOST, 127.0.0.1] · --token T [BRIDGE_TOKEN; BRIDGE_TOKEN_SCOPE=remote asks it only of other machines,
// not of a process on this Mac; /health tells another machine only {ok}] · --upstream name=url
// (repeatable) [BRIDGE_UPSTREAMS, comma-separated name=url] · --no-claude ·
// --claude read|full|off [BRIDGE_CLAUDE, read; off/no/none/0/false and any
// value it does not understand mean off, with a banner line] · --model M [BRIDGE_MODEL, opus:
// what "claude-code" runs; "claude-code-opus/-sonnet/-haiku/-fable" are
// listed too, so a client's model menu switches per chat without touching
// this machine] · --repo DIR (REQUIRED — cwd for Claude Code; the library
// has no default of its own, but a caller's profile may supply one via
// profile.repo) · --jobs-dir DIR [BRIDGE_JOBS, inside
// ~/<profile.stateDirName>/ by default] · --keep-hours H [24] ·
// --state-dir DIR [beside the default jobs dir; inside a custom one] ·
// --compact-at N [BRIDGE_COMPACT_AT, 90000; 0 disables — see "warm
// auto-Compact" below] · --web open|none [BRIDGE_WEB, else profile.web,
// else open; any other value is none]: the browser lock. `none` refuses
// every request a web page can make (an Origin header, a Sec-Fetch-Site
// other than none, any OPTIONS preflight, a Host that is not localhost, an
// IP address or a name in BRIDGE_HOSTS (comma-separated)), sends no CORS
// header and turns off the profile.shapes mount. The apps' URLSession, the
// hook's and the CLI's fetch and the watcher's curl send none of those
// headers. `open` (the default) is the bridge as it always was.
// The web board (bridge/board.mjs) is served at /board/ to a browser on this
// Mac and calls back with its key (x-board-key). The app's board (the same
// board bundled in the iPad app, its requests sent by native code;
// docs/plans/2026-12-11-native-shell.md step 2) sends `x-nr-board: app`
// instead: a marker, not a credential, taken only with x-nr-app, the token
// when set, an allowed Host, no Origin and no Sec-Fetch-* header, and only
// on APP_BOARD_ROUTES (the board's list minus GET /v1/board/notices) and the
// board's id routes. It gets the board's narrowed bodies and caps, the thread
// and "This is wrong", never a decision (the decision listener refuses it
// outright) and never notices; GET /v1/status says `appBoard` to a caller
// whose Host that gate would pass.
// --awake on|off [BRIDGE_AWAKE, else profile.awake, else on (a Mac) at home or
// when the app works through the relay, else off when <state-dir>/hook.json
// says profile "generic"]: keeps the Mac awake while work runs, a card is
// open, or a device is paired to the relay's board (bridge/awake.mjs).
// POST /v1/shot takes a PNG/JPEG and answers {path} under
// <state-dir>/shots; Claude Code gets that directory via --add-dir.
// POST /v1/file?name=<his name> (story #277) takes any file's bytes (at most
// 10 MB) and keeps them under <state-dir>/files by a name of its own; it
// answers {path, name, size, line}: line is the "(file: ...)" the message
// carries. POST /v1/board/paths (the keyed board only): files dropped from
// Finder → their paths (Finder's selection, else Spotlight); no upload.
// GET /v1/shots/<file name> serves one back (#1542: a sent message's
// thumbnail on a device that has no copy of its own).
// POST /v1/chat/completions may carry an optional x-nr-ctx-parts header
// (JSON {part: chars}, e.g. {"notes":1200,"facts":900}) describing this
// turn's pushed context block; recorded as-is in that turn's row of the
// session's ring — the bridge does not interpret its shape. Every
// chat-completion response (stream or not) carries x-nr-session-epoch:
// "<session-id>:<lastCompact.at||0>" — it changes the instant a compact
// (manual or automatic) lands on that chat's session, so a client can tell
// a resend of its context is warranted.
//
// Models: "claude-code" when the `claude` CLI is installed (and not
// --no-claude), plus every model each upstream lists, refreshed on every
// /v1/models call — load a model in LM Studio, tap Test, it is there. A
// model id that two upstreams share is exposed as "<upstream>/<id>".
//
// Claude Code runs as `claude -p` in --repo with --claude read (Read, Glob,
// Grep, WebFetch, WebSearch only) or full (whatever tools and permissions
// Claude Code has on this machine — it can edit, run tests, commit and
// push; profile.sys binds it to the repo's own conventions). A client's own
// app tools (passed as the request's `tools`) reach Claude as a one-line
// JSON convention and come back as OpenAI tool_calls; upstream servers get
// the `tools` as-is.
//
// A tool call while it is written: the reply's `tool_calls` chunk comes only once the call is whole, as always. Before it
// the stream carries its arguments as they grow, one chunk a piece: choices[0].delta.tool_call_piece {index, id, name,
// arguments: "<the next piece>"}. A preview only, in the model's own spacing: the call may still be cut off (the reply
// then ends as an error and there is no `tool_calls`). While it is being written GET /v1/jobs/:id has the same as
// `growing`: [{index, id, name, arguments: "<all so far>"}]. A client that knows neither sees what it always saw.
//
// `effort` ("low", "medium", "high") in the request: how hard Claude thinks (`claude --effort`). Left out: Claude Code's
// own setting. Never passed on to an upstream server.
//
// Jobs: keyed by the request's `x-nr-job` header (or generated). A job runs
// to the end whether or not anyone listens, keeps every chunk, replays them
// to a second POST with the same id, answers GET /v1/jobs/:id (status
// running/done/error, text, result) and DELETE (kill). Finished jobs are
// written to --jobs-dir and kept until fetched + --keep-hours (7 days at
// most), so a restart does not lose an answer.
//
// Sessions: each chat key (the request's x-nr-song header, or one parsed
// out of its own context) is ONE Claude Code session, kept across turns —
// the bridge maps the key to a session id (sessions.json under the state
// dir), starts it with --session-id and continues it with --resume,
// sending only the newest message (Claude remembers the rest itself). A
// session Claude Code no longer has is started over once, silently. In
// full mode that Claude has the ListAgents/SendMessage tools, so it can
// carry a note to the caller's other Claude Code sessions on this machine;
// those answer through the INBOX: `--say "text"` (or POST /v1/inbox {text,
// from}) delivers a note the chat session sees at the top of its next turn.
//
// Images (#1442): `--say "caption" --image a.png [--image b.jpg]` (and `--done n
// "text" --image a.png`) uploads each picture (POST /v1/images, raw PNG/JPEG
// bytes → {id, w, h}), then the note carries images: [{id, w, h}]. The bridge
// keeps them in <state-dir>/images, scaled to 2048 px on the long edge (macOS
// sips; elsewhere kept as sent) and a PNG packed well (png-pack.mjs), and serves GET /v1/images/<id> behind the token
// like every other route. A note may be images alone (no caption).
//
// Replies (#1448): POST /v1/terminal, /v1/inbox and /v1/terminal/done take
// replyTo {kind: "msg"|"note"|"todo", id, snippet?}, {kind: "agent", agent, snippet?}, {kind: "change", change}, {kind: "process", process, snippet?} or {kind: "story"|"ticket", ref, snippet?} (replyRef): the row, note, to-do or agent it answers or asks about, quoted
// as a strip in the chat. `--say`/`--done n "text" --reply-to 12` quotes his
// row #12; `--reply-to note:3190` quotes a note. A missing snippet is filled
// from the stored text. The watcher prints "(reply to #n: …)". `--done n` without --reply-to
// quotes row n itself (#1779), as do the helper's quick answers.
//
// Status line: `--status "text"` (or POST /v1/status {text}) sets a
// current one-liner and keeps the last 10 with timestamps; `--status-clear`
// clears the current line (history stays). `--status` with no text prints
// whether the AI's watcher is alive and since when (GET /health, to-do #277).
//
// Agents (#1503): the main session reports its subagents for the apps' Agents
// panel — `--agent-start <id> --label "x" --model m (--brief-file p | --brief
// "t")`, `--agent-msg <id> --from main|agent "t"`, `--agent-status <id> "t"`,
// `--agent-done <id> --state done|failed|stopped (--report-file p | --report
// "t")`, `--agent-label <id> "t"`, `--agent-link <row id> <claude agent id>`
// → POST /v1/agents; the apps read GET /v1/agents[?since=rev] (finished rows
// are kept for good, #1644; older pages: ?finished=1&before=ms). Automatic rows
// (#1610): tools/bridge-hook.mjs posts Claude Code's subagent events to POST
// /v1/agents/auto (300 a minute, 429 past it; 64 KB). Both POSTs pass
// localCallerError (review R1): this Mac's 127.0.0.1 (not the ts.net proxy,
// not the decision listener), no Origin / Sec-Fetch-Site other than none (403:
// a web page), Host 127.0.0.1|localhost:<port> (403), application/json (415).
// A 60-second agentsSweep marks quiet rows and lists young ones. Store, states
// and bounds: bridge/agents.mjs.
// What a row shows (#1702): every served row carries `show` {group, kind, tone,
// line, step}, decided in bridge/agents.mjs agentShow, so both clients say the
// same words. `--agent-queued <id> [--label "x"] [--model m]` = held back, not
// started; `--agent-ship <id> pending|installed|none ["iPad + iPhone"]` = whether
// a finished builder's work is on his device. `--agent-progress <id> <done>
// <total> ["last item"] [--unit songs]` = a batch job's count after each item
// (#1786: a thin bar on the row, and a sign of life, so a long run never reads
// "May be stuck"); POST /v1/agents {id, event:"progress", done, total, item,
// unit} is the same. `--agent-image <row id> <png>` = a picture it made, as a
// thumbnail on its row (#1653; stored like --image). An open card with an agent_id is
// joined onto that agent's row (`ask`); a stop counts the files changed in the
// agent's folders since it started (`unsaved`, a background `git status`). The
// panel's Seen is POST /v1/agents/<id>/action {action: "seen"} on the decision
// listener: the bridge sets seenAt itself and queues nothing.
// Pause/resume (#1586): the panel's button POSTs /v1/agents/<id>/action
// {action: "pause"|"resume"|"stop"} to the decision listener — the approver's device
// only, exactly like a card decision (approverError); 10 a minute (429 past
// it); 404 for an unknown id, 409 when the state does not fit (pause needs
// running, resume paused). It grants nothing: the agent row shows `pending`
// and the bridge queues a kind:"agent" terminal row that the watcher prints as
// `AGENT ACTION #<n> pause <id>` (or resume, stop). The main session decides and
// answers with `--agent-paused <id>` / `--agent-resumed <id>` / `--agent-done
// <id> --state stopped`; any state it sets clears `pending`. The same request
// again while pending queues nothing. Stop (story #151) also comes from the
// board: POST /v1/agents/<id>/wrong {stop: true} on an agent row, his own tap
// only (the keyed board or a paired app: actor rule "agent-stop"); Resume (to-do
// #925) the same way, {resume: true} on a paused one (actor rule "agent-resume"); an
// unanswered request lapses after 10 minutes and the row says so (`request`).
//
// Apps: notes, terminal messages and status lines are per app. `--say` and
// `--status` take `--app <id>` (default "chat"; "guitar", "tuner", any
// string); POST bodies carry `app` (terminal also takes ?app= / x-nr-app);
// GET /v1/inbox, /v1/terminal and /v1/status take ?app=<id> and return only
// that app's rows. No app, or a legacy untagged row, means "chat" (so does the retired app id, tools/apps.mjs).
//
// The Front Desk is app "front-desk": ONE shared session (not a per-app chat) that
// watches GET /v1/terminal?app=front-desk like a Worker does. POST /v1/terminal
// {app:"front-desk", src, label, text} answers {live}: false (nobody has polled that
// queue for 90 s) stores the row as a one-off the watcher never sees; the app then
// asks /v1/chat/completions with x-nr-desk: <row id>, and the bridge itself writes
// the answer into the thread as a note. GET /v1/desk?since=<t ms> is the thread's
// live window (front-desk rows + notes by time; read-only, never marks it live).
// A POST with fwd "front-desk" to a Worker also writes the hand-off note; app "all"
// fans out to guitar, tuner, chat (Roundhouse, the chat-only app) and piano. Rows trimmed from terminal.json and
// inbox.json go to archive/<file>-YYYY-MM.jsonl.
//
// One AI (#644 Phase 1): every POST /v1/terminal from an app (not a forward, not
// "all", not the front-desk) gets an INSTANT canned note in that row's own app
// (from "terminal", auto:true) and the same text as `ack` in the response —
// "Got it (#n)." when the AI's watcher polled that app in the last 90 s
// (`live`), else an offline line, and the bridge starts a read-only quick answer
// itself (session `<app>-quick`; the row stays in the queue with quick:true).
// Busy (alive, watcher not polling: a long command; see aiNotListening) routes like live with the ack "Claude is busy and will see #n shortly."; deaf (alive, not listening) routes like offline with its own ack; /v1/status and /v1/ai-session carry aiState live|busy|deaf|offline (aiLive true for live and busy). The AI-level live comes only from the ear (polls with ear=1, #1753).
// While the AI is live a plain question is judged by the same read-only helper
// (#681): it answers (note + done + an "ANSWERED #n" FYI row for the watcher) or
// says NEEDS_AI / errors / passes 60 s and the row goes to the AI as usual.
// An add-on may give the helper more verdicts (docs/add-ons.md "Chats": routeVerdict): the helper is offered the word
// only for the rows the add-on names, and on exactly that word the add-on takes the row (it may answer it, or hand it
// to a chat of the app) and says what the watcher's FYI row reads.
// The first time the watcher's GET returns the row the bridge adds "Claude has
// #n now." GET /v1/terminal?app=a,b,c&wait=25 watches several apps with one
// cursor and long-polls (wait capped at 25 s). POST /v1/ai-session {session,
// takeover?} registers the one AI (409 while another session polled within
// 90 s). POST /v1/terminal/done {id, text?} answers row id in ITS app; POST
// /v1/status {text, msg} takes the app from row msg. EVERY claude child is
// read-only (--tools Read,Glob,Grep,WebFetch,WebSearch) and gets
// NR_BRIDGE_CHILD=1; only the interactive terminal session writes code.

// Reactions (#1814/#1817): POST /v1/inbox/react {note, emoji} is his tapback on a note (❤️ 👍 👎 ‼️ ❓; "" removes
// it): stored as note.reaction and queued as a kind:"reaction" row (react: {note, emoji, off?}) the watcher prints as
// REACTION; never owed, acked with --read. POST /v1/terminal/react {id, emoji} (--react n ❤️) is the AI's tapback on
// his row: row.reaction, the row done and read, no note; the app reads it from the inbox poll's ticks.
//
// Push (#1093): a new card also goes out as an Apple Push alert to the registered devices of its app
// (every device when the POST names no app); POST /v1/apns/register {app, bundleId, token, env, muted?, icon?, profile?, label?, road?, forget?, la?} (icon: false = not the app's live Mac, no number in its pushes; la: story #325, the Live Activity and widget; x-nr-app required, body ≤4 KB, the 20 newest devices kept). See bridge/apns.mjs, docs/apns.md.
// POST /v1/app-key {name} (x-nr-app, x-nr-device; JSON): pair an app so its taps count as his (bridge/actor.mjs). Proof:
// his Allow in the bridge's Mac dialog (--mac-confirm) or the approver's device on the decision listener; → {key, device},
// which the app sends as x-nr-app-key from then on. x-nr-device-kind (iPad, iPhone or Mac; every request of an app since
// to-do #3047) is kept with the key, and names the device in the watcher line and on the board. GET /v1/app-key → {paired, pairing}: is this device's key good here.
//
// A blocked call the user already allowed and auto mode refused again is never carded a second time in that session: a
// note instead, {decidable: false, refusedAgain: true} (refusedAgain, to-do #704).
// Permission cards (#644 Phase 3): POST /v1/asks {id, kind: permission|blocked,
// session, tool, summary, detail, repo, agent_type, app, hash, expiresAt} opens a
// card (same id again = no second card); GET /v1/asks/:id?wait=N (<=25) long-polls
// it ({status: open|allowed|denied|expired|gone, decision}); GET /v1/asks lists the
// open ones, and GET /v1/status carries them as `asks`. A card is "gone" when its
// asker stopped: a permission card's hook hung up or stopped polling (90 s), or
// POST /v1/asks-gone {session, agent_id?, reason?} (the hook's SubagentStop: that
// agent's `permission` cards only; SessionEnd: the session's, none when reason is
// "clear"; review R6).
// A sweep every 15 s expires cards past their deadline. POST /v1/asks/:id
// {decision, app?} decides, and is taken ONLY on the decision listener
// (BRIDGE_DECIDE_ADDR, the Mac's tailnet address, e.g. 100.64.0.7:8788; never
// 127.0.0.1 or the ts.net proxy, where anything on this Mac can forge the
// headers): the socket's peer must be one of BRIDGE_APPROVER_IPS, none of this
// machine's own addresses (BRIDGE_SELF_IPS adds to the interface list), and
// `tailscale whois` on it must answer BRIDGE_APPROVER; else 403. Unset, every
// decision is 403. The first decision wins, a late one is 409 {status} (a gone
// card: "already finished") and creates nothing; an unknown id is 404 {status:
// "gone"} — the apps drop the card on either; anything but exactly "allow" is a deny. Allowing a `blocked` card
// stores a ten-minute one-time grant IN MEMORY (never a file) for that session,
// tool and input hash and queues a kind:"grant" terminal row so the watcher wakes
// the AI; GET /v1/grants?session=&agent=&tool=&hash=[&peek=1] consumes it (agent "" = the main thread). A blocked card
// must carry the call's `input`: the bridge hashes it and words the summary itself, so the grant is exactly what the
// card shows. A worker's refusal card ({wait: true, agent_id}, refusal cards) is waited on by its hook: Allow ("Retry")
// stores the grant for that worker alone and writes no GRANT row (the hook tells the worker to retry); it closes as
// "gone" like a permission card when its hook hangs up or its worker stops. asks.jsonl is a log only.
//
// Question cards (work-ready plan A2): POST /v1/asks {id, kind: "question", questions: [{question, header,
// multiSelect, options: [{label, description}]}] (up to 4 questions of up to 6 options), session, app, expiresAt}. A
// question grants nothing, so it is decidable on every bridge and answered on the main listener by any client that
// passes the token and the browser lock: POST /v1/asks/:id {answers: {<question>: "label" | ["a", "b"]}}; first answer
// wins, a late one is 409. Old app builds draw anything in `asks` as an Allow card, so questions travel ONLY in
// `cards` (GET /v1/status, GET /v1/asks), never in `asks`. The hook long-polls the card as it does a permission card
// and reads `answers`; an answer that comes after the hook stopped waiting (it waits 30 min, the card lives 2 h)
// becomes a terminal row of kind "answer" that the watcher prints as ANSWER #n (question <id>).
//
// Endpoints: GET /v1/models · POST /v1/chat/completions (stream or not) ·
// GET /v1/jobs (probe: {ok, running}) · GET|DELETE /v1/jobs/:id ·
// GET /v1/inbox?since=ID · GET /v1/inbox?sent=MS (how many notes Claude sent since: {sent, elsewhere}) · POST /v1/inbox · POST /v1/inbox/react · POST /v1/terminal/react · GET|POST /v1/status ·
// POST /v1/deploy · GET|POST /v1/app-state · GET|POST /v1/terminal ·
// POST /v1/backup {key, doc, notes?, at} · GET /v1/backups?key=… ·
// GET /v1/backups/<dir>/<file> · POST /v1/transcribe (dictation: one JSON line
// {words, apple, app, seconds}, "\n", m4a|wav → {text, engine, ms, clip?}) ·
// GET /v1/transcribe/words · POST /v1/transcribe/<id>/sent (docs/transcribe.md) · GET /v1/parts, GET|POST|DELETE /v1/parts/<id>,
// POST /v1/parts/<id>/kept (Write part, optional: docs/parts.md) · GET /v1/addons, POST /v1/addons/<id>,
// POST /v1/addons/<id>/install|update|uninstall|check, DELETE /v1/addons/<id>/job (add-ons: docs/add-ons.md) · PUT /v1/takes/<app>/<id>/<name> (raw body,
// streamed to disk under takes/; 409 over a different-size file) ·
// GET /v1/takes/<app> · GET|DELETE /v1/sessions/:key (usage
// {turns, tokens, cost, lastCompact}; DELETE drops the session id so the
// next turn starts fresh; ?turns=1 adds `ring`, the last 50 turns'
// {t, gapS, in, out, cacheRead, cacheCreate, ctxTokens, apiCalls, parts}) ·
// POST /v1/sessions/:key/compact {model?, instructions?} (runs `/compact`
// non-interactively on that chat's Claude Code session, with a note on what
// to keep when instructions is given, docs/compact.md; {preTokens, postTokens, cost,
// turnsBefore, turnsAfter}) · GET /health · optionally, whatever
// profile.shapes mounts (a read-only static-file route for an
// app-specific tool; omit profile.shapes to disable it entirely).
//
// Deploy safeguards: three legs a host app can build around a risky
// install/deploy. (1) POST /v1/backup is an off-device copy of one item's
// own draft under ~/<profile.stateDirName>/backups/<key with / -> __>/<ISO
// time>.json — mkdir -p, same auth as every other route, body capped
// ~20MB (413 past it), a write skipped when the doc is byte-identical to
// that key's newest backup, newest 300 kept per key and nothing younger
// than 7 days ever pruned past that. (2) whatever version-saving a host
// app does on its own before an install is its own concern, nothing to do
// with this file. (3) POST /v1/deploy takes {hold: true|false} — a hold
// blocks --deploy-wait (below) until released or 60 minutes pass (then it
// reports released on its own); GET /v1/status carries deployHold: true
// while held. `--deploy-wait` polls GET /v1/status every 2s and exits 0
// once deployInMs has run out AND no hold is active (also exits 0
// immediately if the bridge can't be reached, or after 60 minutes of
// waiting) — a build script can run this right before an install, so a
// human decides when that happens. The countdown names its app
// (--deploy-in N --app guitar; the POST's {app}): only that app's GET
// /v1/status?app= carries deployInMs/deployHold, so a guitar install
// never counts down in another app. --deploy-wait takes the same --app.
//
// Session usage + compaction: each chat's session accumulates usage from
// every turn's stream-json "result" event: input_tokens/output_tokens/
// cache_read_input_tokens/cache_creation_input_tokens and total_cost_usd —
// the real field names, found by running `claude -p --session-id <uuid> …`
// against a throwaway session and reading its stream. GET /v1/sessions/:key
// sums them into {turns, tokens, cost}. total_cost_usd is a RUNNING total
// for the whole resumed session, not per-turn: summing it every turn
// over-counts a long session's cost figure, so the session row keeps
// lastCumCost (the last total_cost_usd seen) and costUsd only grows by the
// delta since then; a total lower than lastCumCost (session restarted, a
// fresh underlying counter) is treated as a fresh total, not a negative
// add. Compaction: `claude -p --resume <id> … "/compact"` runs
// non-interactively and emits a `{"type":"system","subtype":
// "compact_boundary","compact_metadata":{pre_tokens,post_tokens,…}}` line
// with the exact before/after context size. Plan-quota %: every turn (and
// /compact) also emits a top-level `{"type":"rate_limit_event",
// "rate_limit_info":{unifiedWindows:{five_hour,seven_day}}}` line — free,
// no extra call — merged into <state>/plan-usage.json (story #364) and surfaced
// on GET /v1/status as `quota` and `plan` (this account's own bridge-wide usage, not
// per-session).
//
// GET /v1/usage (#2006, bridge/usage.mjs): tokens per model, newest recorded
// day and last 7 days, from the improve miner's ~/.claude/improve/history.jsonl
// (BRIDGE_USAGE_FILE overrides). Counts only, read-only; no file =
// {available: false}. The apps' Settings line; no share of any plan.
//
// Warm auto-Compact: a turn's ring row already has `ctxTokens` (the last
// assistant stream event's usage, i.e. what's actually sitting in context
// right now). The instant a turn's JOB ENDS SUCCESSFULLY (never on error)
// with ctxTokens over --compact-at (default 90000; 0 disables), the bridge
// fires the existing runCompact for that chat's session in the BACKGROUND
// — the reply the client is waiting on has already gone out, and the
// prompt cache is still warm, so this is the cheapest possible moment to
// compact. Recorded exactly like the manual POST /v1/sessions/:key/compact
// (sessionUpdate turns:1, the running tokensIn/Out/cache counters reset,
// lastCompact {at, preTokens, postTokens, cost}) except the cost uses the
// same delta-against-lastCumCost logic as a normal turn rather than adding
// /compact's own total_cost_usd raw — that figure is a running total too.
// A per-chat `compacting` map holds the in-flight promise: a second
// trigger for the same chat while one is running is a no-op (two compacts
// never overlap), and a turn's `runClaude` checks the same map before
// spawning Claude Code and waits for the in-flight compact to finish first
// rather than racing it on the same --resume session id. One line to the
// bridge's own log per completed or failed auto-compact. A client learns
// of it exactly as it learns of a manual Compact: x-nr-session-epoch
// changes.
//
// profile shape (a consuming app owns one instance of this and passes it
// to every call here):
//   {
//     label: "my-app bridge",            // startup banner / log prefix
//     repo: "/default/repo/path",        // optional fallback for --repo
//     stateDirName: ".my-app-bridge",    // under $HOME; jobs/sessions/inbox/backups/shots live here by default
//     sys: {common, read, full, link, route, <add-on id>}, // system-prompt fragments (read/full should already carry any app-specific convention baked in); route (optional) is appended to every read-only helper judge/answer; an add-on's id: its own text (ctx.sys)
//     shapes: {route, dirEnv, defaultDir} // optional: mounts one extra read-only static-file tree under `route`
//   }
// No dependencies. Node 18+.

import http from "node:http";
import {productsReader, todoProduct} from "./todo-product.mjs";
import {spawn, spawnSync, execFile} from "node:child_process";
import path from "node:path";
import {fileURLToPath} from "node:url";
import fs from "node:fs";
import os from "node:os";
import crypto from "node:crypto";
import zlib from "node:zlib";
import {promisify} from "node:util";
import {onText, wholeText} from "./whole-text.mjs";
import {createApns, askBlurb} from "./apns.mjs";
import {activityNow, workingRows, ACTIVITY_TICK_MS} from "./activity.mjs";
import {cardWords, cardHead, cardButtons} from "./cardtext.mjs";
import {stripReceipt} from "./receipt.mjs";
import {runFeedback} from "./feedback.mjs";
import {cliParse, cliHelp, cliWords, CliError} from "./cli.mjs";
import {todoRefRefusal, todoReplyArg, rowText} from "./todorefs.mjs";
import {worktreeCleanup, worktreeProtected, worktreeSweep, worktreeSweepText} from "./worktrees.mjs";
import {createAwake, awakeSetting, awakeRowCounts} from "./awake.mjs";
import {boardKeyAt, rotateBoardKeySetting, keyEquals, BOARD_FILES, boardFileHeaders, staticError, isForeignNavigation, OPEN_PAGE, isDocumentLoad, fillKey, boardRouteOk, keyedHeaderError, boardAppOf, BOARD_BODY_MAX, boardMessage, rateGate, boardThread, originOf, originWith, saidOf, APP_NAME_HEADER, APP_VERSION_HEADER, DEVICE_NAME_HEADER, deviceKindOf, DEVICE_KIND_HEADER, isIpHost, boardLocalRedirect, tickText, boardTodoAction, boardAnswer, boardReact, buildReader, BOARD_SHOT_MAX, BOARD_SHOTS_PER_MIN, boardShotType, BOARD_TICKS_PER_MIN, BOARD_ANSWERS_PER_MIN, BOARD_REACTS_PER_MIN, INBOX_REACTS_PER_MIN, APP_BOARD_HEADER, appBoardHeaderError, appBoardRouteOk, appNativeRelayRouteOk, appBoardAppOf, servedQuote} from "./board.mjs";
import {confirmText, runConfirm, boardDecision, CONFIRMS_PER_MIN, runCodeEntry} from "./macconfirm.mjs";
import {relayUrl, createPhoneRelay, adminCheck, answerSigText, promptHash, PHONE_TTL_MS, rpcCheck, rpcReplies, rpcAssembler, RPC_RESPONSE_MAX, RPC_MAX_CHUNKS, rpcAnswerMax, PROTOCOL, changeWatch, watchBook, lanUrls, bridgeId} from "./phonerelay.mjs";
import {createAddons, ADDONS_BODY_MAX, LOCAL_ADDONS_DIR} from "./addons.mjs";
import {createAddonJobs, ADDON_ACTIONS} from "./addon-jobs.mjs";
import {tokenSwitchValues, tokenSwitchChange, tokenSwitchView, writeTokenSwitches, TOKEN_SWITCHES_BODY_MAX} from "./token-switches.mjs";
import {projectsDirOf} from "./tokens.mjs";
import {claudeChildEnv, claudeProfile, claudeProfileText, sharedLoginUnsafe} from "./claude-profile.mjs";
import {resetTime, readPace, writePace, paceChange, paceRestart, pacePlan, pacedLimit, PACE_BODY_MAX} from "./pace.mjs";
import {readPacing, writePacing, pacingChange, pacingLimit, finishOver, countChanged, workersLine, PACING_BODY_MAX} from "./pacing.mjs";
import {restartWords, dayClock} from "../views/plan-usage.mjs";
import {fromRateLimitEvent, recordUsage, readUsage, writeUsage, usageView, quotaCompat, markRestart, undoRestart} from "./plan-usage.mjs";
import {SETTINGS_FILE, SETTINGS_BODY_MAX, RESTART_EXIT, PRECEDENCE, readSettingsFile, writeSettingsFile, flagValues, resolveSettings, settingsChange, settingsView, supervisor} from "./settings.mjs";
import {actorOf, allows, APP_KEY_HEADER, PAIR_DENY_MS, appKeysLoad, appKeysSave, appKeyMatches, appKeyIssue, appKeyStands, appKeyProof, hostIsHere, validDevice, pairText, notApprovedText} from "./actor.mjs";
import {cardChanges, cardPushes} from "./cards.mjs";
import {notifySetting, notifyChanges, agentNotice, cardNotice, runNotify, noticeUrl, notifierChoice, NOTIFY_CLICK_WARNING, NOTICES_MAX, MAC_NOTIFIES_PER_MIN} from "./notify.mjs";
import {proofRefusal} from "./proof-note.mjs";
import {finishedRepeat, finishedRepeatWarning, REPEAT_WINDOW_MS, repeatOfNote, sentSince, againText} from "./note-repeat.mjs";
import {parseEvery} from "./recur.mjs";
import {jobPartReadyText} from "./todo-job-parts.mjs";
import {todosLoad, todosSave, todosAdd, todosPlaceWith, forYouRefusal, todosAct, parseStory, watcherRowsApply, todosView, todosText, todosSettle, todosGraph, todosNeedAgents, todosNeedChanges, todosRow, TODO_LOCAL_ACTIONS, todosWaitedChanges, todosReadable, TODO_NO_DETAIL_MSG, parseWaits, todoSplitDetail, todoRunOn, TODO_RUNON_MIN, TODO_PARTS_HINT, todosClosingChanges, closeText, todosSync, todosQuestionCards, todosNoteQuestions, todosQuestionsAnswered, todosLoneQuestion, todoIsCardQuestion, questionPick, replyAsks, todosQuestionsExpire, todosSweepResults, QUESTION_EXPIRES_MIN_MS, todosSeen, todoIsExternal, TODO_PRIORITIES, todosStart, todoStarted, todoFacts, todosForYouCount, waitsLine, parseNotBefore, notBeforeText, todosNoteImages, questionRefusal, questionNote, questionReopenable, todoTurn, todosLanesPass, todosIdleSettle, todosLongSettle, todoIdleLine, todosIdleRows, TODO_IDLE_SAY_MS, TODO_IDLE_HOLD_MS, todoReady, todosLaterBody, todosOrderBody, todosReorder, parseGroup, todoRepeatText} from "./todos.mjs";
import {parseAttention, CATCH_UP_REASONS, catchUpDigest} from "./catchup.mjs";
import {decisionsMark, DECISIONS_STATE_FILE, BACKFILL_FILE} from "./decisions.mjs";
import {privateWordsLoad, ownerNamesLoad} from "../tools/public-words.mjs";
import {WARM_BUDGET_S} from "../tools/warm-wait.mjs";
import {resultHashes, handoffWho, cleanResult} from "../tools/report-result.mjs";
import {DEFAULT_APP, DEFAULT_APPS, currentApp} from "../tools/apps.mjs";
import {processesView, processFacts, lastLine, lightDir, psTable, PS_ARGS, PS_ENV} from "./processes.mjs";
import {stopOne} from "../tools/watch-processes.mjs";
import {redactSecrets} from "./redact.mjs";
import {lockWaits, readWaits, readSlot, testSlotDirs} from "./lockwaits.mjs";
import {migrateState, TOKEN_SERVICE, LEGACY_TOKEN_SERVICE, sayOnce} from "../tools/legacy.mjs";
import {resolveOrExit, resolveBridge, configDir, LEGACY_PORT} from "../tools/bridge-target.mjs";
import {jiraLoad, jiraSave, jiraSync, jiraView, jiraText, JIRA_BODY_MAX, JIRA_KEY} from "./jira.mjs";
import {storiesLoad, storiesSave, storiesSync, storiesView, storiesText, storiesTalkLoad, storiesTalkSave, storiesComments, storyMessageText, storiesReplyAdd, storyRef, storiesReplies, storiesPosted, storiesMoveParse, storiesMoveAdd, storiesMoves, storiesMoved, STORIES_BODY_MAX} from "./stories-store.mjs";
import {workCheckApply, workCheckLine, workCheckEnd} from "./workcheck.mjs";
import {glabSignin, glabRun, pathWithBrew, gitlabHostOf, GLAB_DIRS} from "./glab.mjs";
import {originsLoad, originsSave, originsChange, answersLeftOut, ORIGINS_BODY_MAX} from "./origins.mjs";
import {tabsLoad, tabsSave, tabsChange, TABS_BODY_MAX} from "./tabs.mjs";
import {installsLoad, installsSave, holdRead, holdEnd, installAsk, installDone, installTell, installGo, installsDue, installsChange, installsView, installLine, askText as installAskText, installsText, INSTALLS_BODY_MAX, WAIT_EXIT} from "./installs.mjs"; // to-do #3300
import {dismissedLoad, dismissedAdd, dismissedChange, DISMISSED_BODY_MAX} from "./dismissed.mjs";
import {chatReadLoad, chatReadChange, chatReadSave, chatUnread, readLine, iconSaid, iconLine, toldTrace, CHAT_READ_BODY_MAX} from "./chatread.mjs";
import {starsLoad, starChange, starSet, starKeys, starsView, STARS_BODY_MAX} from "./stars.mjs";
import {createArchive, threadPage, CACHE_ALL_FILES} from "./history.mjs"; // story #213: older chat pages from the archive
import {transcriptRows, transcriptPage, cursorParse, tzParse} from "./transcript.mjs"; // story #152: Save transcript
import {packPng} from "./png-pack.mjs"; // to-do #3784: a PNG packed well, dot for dot the same
import {pictureRows, picturesPage, shotNames, SHOT_NAME} from "./pictures.mjs"; // story #592: every picture of the conversation
import {parseQuery as searchQuery, searchAll, chatRows as searchChatRows} from "./search.mjs"; // story #326: search everything
import {agentsArchivePath} from "./agents.mjs"; // story #326: finished workers are searched too
import {CODE_HOSTS, codeHostLoad, codeHostSave, codeHostCheck, codeHostView, codeHostLabel, CODE_HOST_BODY_MAX} from "./codehost.mjs";
import {changesMigrateFind, codeHostPreview, watcherReady, watchersHostSwitch, codeHostStopped, watcherOnHost, offHostText, watchersLoad, watchersSave, watcherBeat, watcherBeatText, WATCHERS_BODY_MAX, watchersViewAll, watchersConfigLoad, watchersConfigPatch, watcherSettingsView, watcherScheduler, WATCHER_TABLE, WATCHERS_CONFIG_BODY_MAX, WATCHER_HISTORY_FILE, watcherHistoryAdd, watcherHistoryLoad, watcherSummaryCheck, WATCHER_ID, watchersOwnChange} from "./watchers.mjs";
import {ownAdd, ownPatch, ownDelete, isOwnId} from "./own-watchers.mjs";
import {aiText, replyWho, withErrorCode, shownText, APP_TAG_RE, noticesOf, noticeClock} from "./served.mjs";
import {askText} from "../views/thread.mjs"; // thin bridge M9: the Ask row's words (the Starred list)
const stampNotices = noticeClock(); // /v1/status `notices` (to-do #309): when each was first served
import {changesLoad, changesSave, changesUpsertMany, changesRemove, changesNames, changesPrune, changesView, changesText, changesFilters, changesFiltersPatch, changesFiltersDryRun, changeFilterMatch, changesSweep, changesHiddenSet, changesHiddenCount, changesRestore, changesSweptExpire, changeRef, CHANGE_FILTER_DEFAULTS, CHANGE_AGENT_PIN_MS} from "./changes.mjs";
import {AUTOFIX_FILE, autofixLoad, autofixSave, autofixSet, autofixCovers, autofixPass, autofixServed, autofixOverlay} from "./autofix.mjs"; // story #327
import {runTermBoard} from "./termboard.mjs";
import {queueWorkers, queueLimitOf, queuePaceOf, queuePauseOf, queueReadyRows, queueHoldsWork, queueReadyStories, workQueue, workOrderServed, queueSig, queueText, queueStill, queueStep, QUEUE_LIMIT_DEFAULT, QUEUE_REMIND_MS, QUEUE_GRACE_MS, QUEUE_IDLE_MS, QUEUE_REPEAT_MS, QUEUE_IDS_MAX, QUEUE_TOP} from "./queue.mjs";
import {inputHash, grantShown} from "../tools/call-hash.mjs";
import {usageRead} from "./usage.mjs";
import {compactBlockers, autoCompactDue, compactNote, compactText, COMPACT_NOTE_MAX, sendCompact, sendClear, sendRestart, sendKeys, restartFacts, findTmux, validTarget} from "./compact.mjs";
import {boardLocalRouteOk, TERMINAL_TEXT_MAX} from "./board.mjs";
import {FILE_MAX, FILES_PER_MIN, FILE_TYPE, FILE_LINE_RE, keepFile, pathsAsk, dropPaths} from "./files.mjs"; // story #277
import {CF_FILE, cfCredentials, cfUsage} from "./cfusage.mjs";
import {peerConfig, peerWrite, peerDrain, peerLabel, hourLimit, PEER_TEXT_MAX, PEER_PER_HOUR, PEER_POLL_MS} from "./peer.mjs";
import {withoutShotFrom} from "./shot-lines.mjs"; // story #512
import {repeatsOf, tapRow} from "./repeat.mjs"; // to-do #2448: a chat message of his that repeats one from the last day; #2476: never a board tap
import {USER_REF, cap} from "./user-name.mjs";
import {blockingStdio} from "./stdio.mjs";
import {createDeltas} from "./delta.mjs";
import {reportsLoad, reportsSave, reportHandled, reportTriage, reportChange, queueEntryOf, reportVerify, queueSettled, notDoneRow, reportNote, noteRefusal, reportWakeText, commitsOffRemote, selfUpdateLoad, selfUpdateSave, repoOfRemote, SELF_UPDATE_GRACE_MS, redTail, handbackFixes, handbackGateText, HANDBACK_GATE_MAX} from "./reports.mjs";
import {queueLoad as mergeQueueLoad, prRef, withQueue as mergeQueueWith, queueAdd as mergeQueueAdd, queueSignoff as mergeQueueSignoff, repoMergeRule, briefHasUiReview, queuedText as mergeQueuedText, listText as mergeQueueListText, entryText as mergeEntryText} from "./mergequeue.mjs";
import {agentYoungMsSet, agentYoungMs, agentsYoungDue, agentsLoad, agentsSave, agentsApply, agentsSelf, agentsAuto, agentsView, agentsRequest, agentsSweep, agentsFinishedPage, agentsArchiveRead, agentsAsk, agentsSeen, agentsStopCheck, agentsStopClose, agentsShown, agentsDirty, agentsDirtyStart, agentsDirtyStop, agentsDirtyRepos, agentsDirtyNeeds, agentsFind, agentsDupHint, agentsSettleChanges, agentsWorktreeCleanup, agentsChangeOwners, agentsReconcile, agentsUnarchive, agentsUnarchiveWanted, agentsSendBack, psParse, procTrees, jobBusy, agentsReconcileNeeds, agentsJobsCleanup, agentTranscriptEnd, agentTranscriptFile, claudeDirs, agentsWrongDetail, agentsWrongClose, agentsPromptNotes, agentsStalls, stallLine, worktreeCommitAt, worktreeCommit, AGENT_STALL_PROMPT_MS, AGENT_STALL_SILENT_MS, agentsLabelOf, cleanText, agentChangeFor, agentReportLinks, resultChange, AGENT_PROMPT_NOTE_MS, PROMPT_WHY, REFUSED_WHY, AGENT_SHIP_STATES, AGENT_FINISHED_STATES, finishTime, jobWaits} from "./agents.mjs";
import {agentOutput, OUTPUT_FAIL} from "./agent-output.mjs"; // story #306: Show output on an agent row
import {diffList, diffFile, diffRepos, whereForAgent, whereForChange, DIFF_PER_MIN} from "./diff.mjs"; // story #322: Changes on a Work or MRs row
import {CHANGE_ID} from "./changes.mjs";

function flag(argv, name, dflt) { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : dflt; }
function has(argv, name) { return argv.includes(name); }

// The --agent-* commands' POST /v1/agents body (exported for the tests):
//   --agent-start <id> --label "<short>" --model <m> [--app <id>] (--brief-file <path> | --brief "<text>")
//                                                 an unknown id while this Claude session (CLAUDE_CODE_SESSION_ID) has an
//                                                 unlinked automatic row from the last 60 s warns on stderr (#2009, agentsDupHint)
//   --agent-msg <id> --from main|agent "<text>"
//   --agent-status <id> "<step>"
//   --agent-done <id> [--state done|failed|stopped] (--report-file <path> | --report "<text>") [--closes <to-do>[,<to-do>]]
//   --agent-paused <id> / --agent-resumed <id>    the main session paused / resumed it (answers an AGENT ACTION row, #1586)
//   --agent-label <id> "<text>"                   a hand-set label (never overwritten by an automatic event, #1610)
//   --agent-link <row id> <claude agent id>       a hand-made row takes that agent's automatic events (review R10)
//   --agent-queued <id> [--label "<short>"] [--model <m>]   held back, not started yet ("Waiting its turn" under Queued, #1702)
//   --agent-ship <id> pending|installed|none ["<where>"]    a finished builder's work is not on his device yet / is ("iPad + iPhone")
//   --agent-progress <id> <done> <total> ["<last item>"] [--unit songs]   a batch job's count after each item (#1786; total 0 = unknown)
//   --agent-steps <id> "<step>" ["<step>"...]     a worker's ordered steps (to-do #301; "none" clears them). Without it a
//                                                 brief's numbered list is the steps (the hook at the spawn, --agent-start)
//   --agent-step <id> <n> [--undo]                ticks step n (--undo unticks it). For both, the id may be a worktree path
//                                                 ("/abs/path" or "."): the live row working there.
//   --agent-step --self <n> [--undo]              a worker's own row (to-do #737), and --agent-steps --self "<step>"...: the
//                                                 CLI sends {self: true, session} and the bridge finds the one agent whose
//                                                 hook noted this very call (agents.mjs agentsSelf). When it cannot be
//                                                 sure it refuses and changes nothing; it never falls back to the folder
//                                                 A note lives only while its Bash runs, and a request that
//                                                 could be several agents' changes nothing and names no other
//                                                 row (to-do #1104: a worker's own reviewers were matched to
//                                                 other workers' ended calls). Several ticking the same number
//                                                 at once are each answered (their hooks ticked their own rows), and a
//                                                 worker whose row was closed can still tick it (to-do #869)
//   --agent-image <row id> <png|jpg> [<more>...]  pictures it made, as thumbnails on its row (#1653): each is uploaded like
//                                                 --image (POST /v1/images), then POST /v1/agents {id, event:"image", image}
//   --agent-update <id> [--label "<short>"] [--model <m>] [--app <id>] [links]   change a row that exists (404 for a typo)
//   --agent-link-change <id> <change id>|none     its MR / PR: a Changes row id (refused when no such change)
//   links (#2001), on --agent-start, --agent-queued and --agent-update, each checked (agents.mjs agentLinks), never run:
//     [--repo <name>] [--branch <name>] [--worktree <abs path>] [--change <changes id>] [--commits <sha>[,<sha>]]
//     [--from-msg <n>]   (commits are added to the row's; "none" clears a field)
const AGENT_LINK_FLAGS = [["--story", "story"], ["--repo", "repo"], ["--branch", "branch"], ["--worktree", "worktree"], ["--change", "change"], ["--commits", "commits"], ["--commit", "commits"], ["--from-msg", "fromMsg"]];
// Each builder below reads the line through the one command table (bridge/cli.mjs cliParse): the positionals by name,
// flags by name, in any order; an unknown flag or a missing argument throws before anything is built.
const parsedFor = (argv, cmd) => { const P = cliParse(argv); if (P.cmd !== cmd) throw new CliError("expected " + cmd + ", got " + P.cmd); return P; };
export function agentArgs(argv, cmd) {
  const P = parsedFor(argv, cmd), id = String(P.list[0]).trim(), flag = (n, d) => P.get(n, d), has = n => P.has(n);
  if (cmd === "--agent-steps" || cmd === "--agent-step") {
    const real = p => { try { return fs.realpathSync.native(p); } catch { return p; } };
    const okId = v => /^[\w.:-]{1,64}$/.test(String(v || "")), env = process.env;
    const session = okId(env.CLAUDE_CODE_SESSION_ID) ? {session: env.CLAUDE_CODE_SESSION_ID} : {}; // which session calls: the bridge matches it to the call the worker's hook noted
    const me = [env.CLAUDE_CODE_AGENT_ID, env.CLAUDE_AGENT_ID].find(okId); // Claude Code sets no agent id for a subagent's Bash today; one that is set wins
    const who = has("--self") ? {self: true, ...session, ...(me ? {agentId: me} : {})} // the caller's own row: never its folder (to-do #737)
      : id.startsWith("/") || id === "." || id.startsWith("./") ? {worktree: real(path.resolve(id)), ...session} : {id}; // a worktree: the live row working there (realpath: to-do #400; the bridge also compares realpaths)
    const n = +String(P.list[1]).replace("#", "");
    if (cmd === "--agent-step") return {...who, event: "step", n, ...(has("--undo") ? {undo: true} : {})};
    const steps = P.list.slice(1).map(w => String(w).trim()).filter(Boolean);
    return {...who, event: "steps", steps: steps.length === 1 && steps[0] === "none" ? [] : steps};
  }
  const text = () => String(P.list[1] == null ? "" : P.list[1]).trim();
  const fileOr = (fileFlag, textFlag) => {
    const f = flag(fileFlag, "");
    if (f) { try { return fs.readFileSync(f, "utf8"); } catch (err) { throw new Error("cannot read " + f + ": " + err.message); } }
    return has(textFlag) ? flag(textFlag, "") : undefined;
  };
  const links = () => {
    const out = {};
    for (const [f, k] of AGENT_LINK_FLAGS) if (has(f)) {
      const v = flag(f, "");
      if (v == null || !String(v).trim()) throw new Error(f + " needs a value");
      out[k] = String(v).trim() === "none" ? null : k === "commits" && out.commits ? out.commits + "," + String(v).trim() : String(v).trim();
    }
    return out;
  };
  if (cmd === "--agent-start") {
    const brief = fileOr("--brief-file", "--brief");
    return {id, event: "start", label: flag("--label", id), model: flag("--model", ""), ...(has("--app") ? {app: flag("--app", "")} : {}), ...(brief != null ? {brief} : {}), ...links()};
  }
  if (cmd === "--agent-update") {
    const body = {id, event: "update", ...(has("--label") ? {label: flag("--label", id)} : {}), ...(has("--model") ? {model: flag("--model", "")} : {}), ...(has("--app") ? {app: flag("--app", "")} : {}), ...links()};
    if (Object.keys(body).length === 2) throw new Error("--agent-update needs something to change: --agent-update <id> --branch <b> --commits <sha> --change <id>");
    return body;
  }
  if (cmd === "--agent-link-change") {
    const c = text();
    if (!c) throw new Error("--agent-link-change needs the change id: --agent-link-change <row id> <change id> (none clears it)");
    return {id, event: "link-change", change: c === "none" ? null : c};
  }
  if (cmd === "--agent-msg") {
    const from = flag("--from", ""), t = text();
    if (!["main", "agent"].includes(from) || !t) throw new Error("--agent-msg needs --from main|agent and the text: --agent-msg <id> --from main \"text\"");
    return {id, event: "msg", from, text: t};
  }
  if (cmd === "--agent-status") return {id, event: "status", text: text()};
  if (cmd === "--agent-queued") return {id, event: "upsert", state: "queued", ...(has("--label") ? {label: flag("--label", id)} : {}), ...(has("--model") ? {model: flag("--model", "")} : {}), ...(has("--app") ? {app: flag("--app", "")} : {}), ...links()};
  const words = P.list.slice(1).map(w => String(w).trim());
  if (cmd === "--agent-ship") {
    if (!AGENT_SHIP_STATES.includes(words[0])) throw new Error("--agent-ship needs pending, installed or none: --agent-ship <id> installed \"iPad + iPhone\"");
    return {id, event: "upsert", ship: words[0], ...(words[1] ? {shipText: words[1]} : {})};
  }
  if (cmd === "--agent-progress") {
    const n = v => /^\d+$/.test(v || "") ? +v : NaN;
    if (Number.isNaN(n(words[0])) || (words[1] != null && Number.isNaN(n(words[1])))) throw new Error("--agent-progress needs whole numbers: --agent-progress <id> <done> <total> \"<last item>\"");
    return {id, event: "progress", done: n(words[0]), total: words[1] != null ? n(words[1]) : 0, ...(words[2] ? {item: words[2]} : {}), ...(has("--unit") ? {unit: flag("--unit", "")} : {})};
  }
  if (cmd === "--agent-image") return {id, event: "image", paths: P.list.slice(1)};
  if (cmd === "--agent-paused") return {id, event: "upsert", state: "paused"};
  if (cmd === "--agent-resumed") return {id, event: "upsert", state: "running"};
  if (cmd === "--agent-label") { const t = text(); if (!t) throw new Error("--agent-label needs the text: --agent-label <id> \"label\""); return {id, event: "upsert", label: t}; }
  if (cmd === "--agent-link") { const aka = text(); if (!/^[\w.:-]{1,64}$/.test(aka)) throw new Error("--agent-link needs the Claude agent id: --agent-link <row id> <agent id>"); return {id, event: "link", aka}; }
  const report = fileOr("--report-file", "--report"), state = flag("--state", "done");
  if (!["done", "failed", "stopped"].includes(state)) throw new Error("--state takes done, failed or stopped");
  return {id, event: "done", state, ...(report != null ? {report} : {})};
}
// --agent-done's warning (msgs #761-#762): a row marked done whose steps were not all ticked. The served row's
// steps carry missed: true (agents.mjs shown). "" when none.
export function agentStepsWarning(agent) {
  const steps = agent && Array.isArray(agent.steps) ? agent.steps : [], missed = steps.filter(s => s && s.missed).length;
  return missed ? `warning: ${missed} of ${steps.length} step${steps.length === 1 ? "" : "s"} ${missed === 1 ? "was" : "were"} not reported (never ticked with --agent-step); the board shows ${missed === 1 ? "it" : "them"} as not reported.` : "";
}
// --agent-start's warning (#2009): the hook already made a row for the worker this session just spawned.
export function agentDupWarning(id, dup) {
  return `warning: this session started agent ${dup.id}${dup.label ? ` ("${String(dup.label).slice(0, 80)}")` : ""} ${dup.ago || 0}s ago and the hook already shows it as a row; ` +
    `"${id}" is now a second row. Merge them with --agent-link ${id} ${dup.id}, or use ${dup.id} as the id next time.`;
}
// The --jira-* commands (docs/plans/2026-12-10-jira.md): the Jira lane's snapshot, written by tools/todo-sources-poll.mjs.
//   --jira-sync-file <path>   {host, lists: [{name, jql, group?, rows, total?} | {name, jql, error}]} → POST /v1/jira
//   --jira-clear              forget the snapshot (the lane goes away) → POST /v1/jira {clear: true}
export function jiraArgs(argv, cmd) {
  const P = parsedFor(argv, cmd);
  if (cmd === "--jira-clear") return {method: "POST", path: "/v1/jira", body: {clear: true}};
  const arg = P.pos.path;
  let raw; try { raw = fs.readFileSync(arg, "utf8"); } catch (err) { throw new Error("cannot read " + arg + ": " + err.message); }
  let j; try { j = JSON.parse(raw); } catch (err) { throw new Error(arg + " is not JSON: " + err.message); }
  if (!j || typeof j !== "object" || Array.isArray(j) || !Array.isArray(j.lists)) throw new Error(arg + " must hold {host, lists}");
  return {method: "POST", path: "/v1/jira", body: {host: j.host, lists: j.lists}};
}
// --service-beat (Watchers, bridge/watchers.mjs; to-do #480): a scheduled job's end of a pass → POST /v1/watchers
//   --service-beat <id> --label "<words>" [--every <seconds>] [--error "<text>"]   (no --error: the pass went fine)
//                  [--checked "<words>"] [--found "<words>"] [--actions-json '[{"did","text","todo"?,"url"?}]']
//   the last three (to-do #710): what the pass looked at, found and did, for the watcher's card on the board
export function watcherArgs(argv, cmd) {
  const P = parsedFor(argv, cmd);
  let actions;
  if (P.has("--actions-json")) { try { actions = JSON.parse(P.get("--actions-json", "[]")); } catch { throw new Error("--actions-json is a JSON list of {did, text, todo?, url?}"); } if (!Array.isArray(actions)) throw new Error("--actions-json is a JSON list of {did, text, todo?, url?}"); }
  return {method: "POST", path: "/v1/watchers", body: {id: String(P.pos.id).trim(), label: P.get("--label", ""), ...(P.has("--every") ? {everySec: +P.get("--every")} : {}), ...(P.has("--error") ? {error: P.get("--error", "")} : {}),
    ...(P.has("--checked") ? {checked: P.get("--checked", "")} : {}), ...(P.has("--found") ? {found: P.get("--found", "")} : {}), ...(actions ? {actions} : {})}};
}
// The --todo-* commands (#1856): the To-do panel's list of things only the person can do, and investigation results.
//   --todo-add "<title>" [--why "<line>"] [--step "<step>"]... [--done-when "<line>"] [--kind for-you|result|for-claude|open]
//              [--app <id>] [--note <n>]          the detail as parts (to-do #283): a short Why, numbered steps, Done when;
//              [--detail "<text>" | --detail-file <path>]  or free text instead (markdown: lists, `code`, links). A --detail
//                                                over 300 characters on one line with "Steps:" or "1) … 2)" in it is cut
//                                                into the parts at its labels, or refused with a hint naming these flags
//              [--waits-on <list>]               it waits on those (#1953): "52,#53,agent:<id>,change:<id>" (a to-do number, an agent
//                                                or a change: that wait ends when the change is merged, #1977)
//              [--order <n>]                     a soft step number (1 to 9999): ready rows with one come first, ascending
//              [--priority high|normal|low]      default normal; lists sort by priority, then step, then age
//              [--reply <msg n> | --reply-app <app>] --reply-text "Queued ({row})."   the note that names the new row
//                                                (to-do #835): sent after the bridge made the row, {row} filled in with
//                                                its "#<n>"; --reply answers message n as --done would, --reply-app is a
//                                                note as --say --app would. Never type a row's number before the add.
//              [--image <path>]...               pictures on the row (to-do #212), uploaded like --say --image; a row
//                                                with --note <n> or --from-msg <n> also gets that note's or message's
//                                                pictures, by the bridge, each once: no need to pass them again
//              where it came from (#1999, #2000), all optional and each checked (todos.mjs todoFrom):
//              [--from-msg <n>] [--from-agent <agents row id>] [--repo <name>] [--branch <name>] [--worktree <abs path>]
//              [--change <changes id>] [--url <https link>] [--commit <sha>[,<sha>]] [--files <path>[,<path>]]
//              Run inside a linked git worktree (an agent's), its repo, branch and worktree are filled in when not given;
//              --worktree <path> fills the repo and branch from that path. A for-you or for-claude row needs --why/--step (or
//              --detail): why it exists and the exact steps; --no-detail adds it without one on purpose and prints a warning.
//   --step "!<step>"                                a leading "!" marks a tell step (to-do #295): his tick of it sends Claude
//                                                 a message, "[re to-do #n step k/m "<step>"] ticked" (the last step always does)
//   --step "<step>" --step-input "<label>"         an input step (msg #460): a one-line field for a value (an account name;
//                                                 never a password or a key: such labels and values are refused); entering
//                                                 the value ticks it, and the value always goes to Claude
//   --todo-pass <id> "<what he must do or answer>" [--step-options "Yes|No" | --step-input "<label>"]  lanes: puts a step of his
//              before the row's first unticked step, so the row sits in his lane until his tick, value or pick sends it back.
//              At add: --step-you "<text>" [--step-options "Yes|No"] and --step-claude "<text>" say whose step each is.
//   --todo-step <id> <n> [--value "<text>"] [--undo] [--force]  tick (or un-tick) step n of a row with steps; ticking the last unticked
//                                                 one closes the row (a started row needs --force), un-ticking one of a done
//                                                 row opens it again. Claude ticks the steps it did itself; no message is sent
//   --todo-done <id> [--force] / --todo-undo <id> / --todo-delete <id>   a started row (a worker is on it) is refused
//                                                 without --force: it ticks itself when the work lands (todos.mjs `work`).
//                                                 On a source's row (issue, plan, ci), --force dismisses it instead (to-do #255)
//   --todo-later <id> / --todo-now <id>          park a for-you or for-claude row in Later (it keeps whose it is; Claude
//                                                 never starts it there) / bring it back to its owner's column (story #253)
//   --todo-dismiss <id>                           hide a source's row until its source reports something new (a later CI
//                                                 run, the issue updated); --todo-undo brings it back
//   --todo-image <id> <png|jpg> [<more>...]       add pictures to a row (to-do #212; at most 10 on one; this Mac only)
//   --todo-start <id> --agent <agent id>|none     link a worker by hand (a spawned worker's brief line "To-do: #<id>" does
//                                                 it by itself); none clears it. This Mac only.
//   A second --todo-add of the same row (kind, title, --from-msg / --from-agent) within 10 minutes prints "already #<id>"
//   and makes no twin. Every CLI request but --deploy-in/--deploy-wait (asked once) is retried for up to 10 s while the bridge is down (BRIDGE_CLI_RETRY_MS).
//   --ask "<question>" --option a --option b --recommend a --title "<short job title>" [--no-recommendation "<why>"] [--default a] [--expires 2h]
//         [--context "<text>"] [--image <path>]... [--app <id>] [--todo <row>]   a question to him as fields (POST
//         /v1/questions, to-do #242): the bridge checks each field, writes the note and makes its To do row; --todo: the
//         row it is about waits on the answer (so it is not counted idle meanwhile)
//   --question-close <id> --decided "<text>"      the asking Claude closes its own note question without him: Done,
//                                                 "decided by Claude" (never his answer; this Mac only). On a row that timed
//                                                 out with no default it records the pick ("Claude went with: <text>").
//   --attention money|data|others|irreversible|against-pref|failure   on --todo-add, --todo-done and --question-close:
//                                                 why the row is worth the user's look once Claude closes it (Catch up,
//                                                 bridge/catchup.mjs); without it Claude's own ticks are routine (born seen)
//   --todo-block <id> --waits-on <list>           add waits to a row (this Mac only)
//   --todo-unblock <id> [--waits-on <list>]       drop those waits, or all of them
//   --todo-order <id> <n>                         set its step number (0 clears it; this Mac only)
//   --not-before <ISO time | 48h> (on --todo-add; to-do #211)  the row must not start before then: it waits (not in
//                                                 --todo-list --ready, the queue or its reminder) and turns ready by itself
//                                                 on the bridge's settle loop once the time passes
//   --todo-not-before <id> <ISO time | 48h>|none  set or clear a row's start time (this Mac only)
//   --every <schedule> (on --todo-add; story #324)  the row repeats: 30m (15m at least), 24h, 2d, 1w, daily 07:00,
//                                                 mon 09:00, mon,wed,fri 09:00, weekdays 09:00, weekends 10:00 (the
//                                                 bridge's local time). At each due time it turns ready once (TODO READY);
//                                                 a tick records the run under Done and re-arms it. Never runs anything
//   --todo-every <id> <schedule>|none             set, change or clear a row's schedule (this Mac only)
//   --todo-pause <id> / --todo-resume <id>        stop a recurring row coming back / start it again from now
//   --story <owner/repo#n> (on --todo-add, and on --agent-start / --agent-queued / --agent-update for a hand-made row)
//                                                 the story the row works on (docs/stories.md): the shape only is
//                                                 checked, the bridge never calls the forge. GET /v1/stories names the
//                                                 open to-dos and live agents on each story
//   --todo-story <id> <owner/repo#n>|none         set or clear a row's story (this Mac only)
//   --todo-title <id> <title>                     rename a row (roundhouse#485; this Mac only)
//   --todo-group <id> <name>|none                 set or clear a row's hand-made group (story #358): the To-do panel
//                                                 draws a group's rows under one header (a story's rows group by
//                                                 themselves); --group <name> on --todo-add too
//                                                 (a new row with no --group takes its product's: bridge/todo-product.mjs)
//   --todo-priority <id> high|normal|low [--force] set its priority; one the user set on the board or an app is refused
//                                                 unless --force (his choice wins)
//   --closes-on <list> (on --todo-add and --todo-block; #2012)  what finishes the row: change:<id>:merged,
//                                                 change:<id>:closed (closed unmerged), change:<id>:ended (merged
//                                                 or closed), agent:<id>:done. Any one holding
//                                                 ticks it on the bridge's settle loop (doneBy auto). No check:<command>, on purpose.
//   --todo-closes-on <id> <list>|none             set (replace) or clear a row's closes-on (this Mac only)
//   --todo-part <id> "<title>" | <id> <n> [--agent <id>|none] [--change <id>|none] [--park|--unpark] [--done|--undo]
//                                                 story #460: add a part of a job, or set one's worker, PR, parked or
//                                                 done (this Mac only; --todo-add --part "<title>" makes them at add)
//   --todo-list --idle                            only the idle ones (Claude's move; no worker, no wait, no date)
//   --todo-list [--all] [--ready] [--short] [--kind <kind>] (--short: one line a row) open ones, ready ones first (--all: done ones too; --ready: blocked ones
//                                                 left out; --kind: one kind). A blocked row ends " · waits on #52, agent "…"".
//   --todo-sync-file <path>                       {source: issue|plan|ci|review, repos, rows} (tools/todo-sources-poll.mjs, tools/ci-watch.mjs, tools/review-comments.mjs): the
//              rows of that source, upserted by ext; a row of a listed repo left out is done (todos.mjs todosSync)
// The --step and --step-input words of a --todo-add line in the order typed (to-do #295, msg #460): [{text, input?}], an
// input naming the value the step before it asks for. Throws on an input with no step before it, or two on one step.
export function stepWords(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (w === "--") break;
    const m = /^--(step|step-you|step-claude|step-input|step-options)(?:=([\s\S]*))?$/.exec(w);
    if (!m) continue;
    const v = String(m[2] != null ? m[2] : words[++i] == null ? "" : words[i]).trim();
    if (m[1] === "step") { out.push({text: v}); continue; }
    if (m[1] === "step-you" || m[1] === "step-claude") { out.push({text: v, who: m[1] === "step-you" ? "user" : "claude"}); continue; } // lanes: whose step it is
    if (m[1] === "step-options") {
      if (!out.length || out[out.length - 1].who !== "user") throw new Error("--step-options names the choices of the --step-you before it: --step-you \"Do you use the note model here?\" --step-options \"Yes|No\"");
      if (out[out.length - 1].options != null) throw new Error("one --step-options per --step-you");
      out[out.length - 1].options = v.split("|").map(x => x.trim()).filter(Boolean);
      continue;
    }
    if (!out.length) throw new Error("--step-input names the value the --step before it asks for: --step \"Create the account\" --step-input \"Account username\"");
    if (out[out.length - 1].input != null) throw new Error("one --step-input per --step");
    out[out.length - 1].input = v;
  }
  return out;
}
// todoArgs answers {method, path, body?} for the request (exported for the tests).
export function todoArgs(argv, cmd, place = todoGitPlace, cwd = process.cwd()) {
  const P = parsedFor(argv, cmd), flag = (n, d) => P.get(n, d), has = n => P.has(n), arg = P.list[0];
  const waitsOn = () => { const l = String(flag("--waits-on", "")).split(",").map(x => x.trim()).filter(Boolean); if (!l.length) throw new Error("--waits-on takes a list: --waits-on 52,agent:<id>"); return l; };
  const closesOn = () => { const l = String(flag("--closes-on", "")).split(",").map(x => x.trim()).filter(Boolean); if (!l.length) throw new Error("--closes-on takes a list: --closes-on change:<id>:merged,agent:<id>:done"); return l; };
  if (cmd === "--todo-list") return {method: "GET", path: "/v1/todos"};
  if (cmd === "--todo-sync-file") {
    let raw; try { raw = fs.readFileSync(arg, "utf8"); } catch (err) { throw new Error("cannot read " + arg + ": " + err.message); }
    let j; try { j = JSON.parse(raw); } catch (err) { throw new Error(arg + " is not JSON: " + err.message); }
    if (!j || typeof j !== "object" || Array.isArray(j) || !Array.isArray(j.rows) || !Array.isArray(j.repos)) throw new Error(arg + " must hold {source: \"issue\"|\"plan\"|\"ci\", repos: [...], rows: [...]}");
    return {method: "POST", path: "/v1/todos/sync", body: {source: j.source, repos: j.repos, rows: j.rows}};
  }
  if (cmd === "--todo-add") {
    const file = flag("--detail-file", "");
    let detail; if (file) { try { detail = fs.readFileSync(file, "utf8"); } catch (err) { throw new Error("cannot read " + file + ": " + err.message); } } else if (has("--detail")) detail = flag("--detail", "");
    const body = {title: String(arg).trim(), ...(detail != null ? {detail} : {})};
    if (has("--why") || has("--step") || has("--step-you") || has("--step-claude") || has("--done-when")) { // to-do #283: the detail as parts
      if (detail != null) throw new Error("--todo-add: give --detail or --why/--step/--done-when, not both");
      for (const [f, k] of [["--why", "why"], ["--done-when", "doneWhen"]]) if (has(f)) body[k] = String(flag(f, "")).trim();
      const steps = stepWords(cliWords(argv)).filter(x => x.text); // to-do #295: --step-input belongs to the --step before it
      if (steps.length) body.steps = steps.map(x => x.input != null || x.who || x.options ? {text: x.text, ...(x.input != null ? {input: x.input} : {}), ...(x.who ? {who: x.who} : {}), ...(x.options ? {options: x.options} : {})} : x.text);
    } else if (detail != null && todoRunOn(detail) && detail.trim().length > TODO_RUNON_MIN) { // a run-on detail: cut it, or refuse
      const parts = todoSplitDetail(detail);
      if (!parts) throw new Error("--todo-add: this detail is one long line with steps in it; " + TODO_PARTS_HINT);
      delete body.detail;
      const {stepMeta, ...q} = parts; // to-do #295: a "!" step stays marked as it was typed
      if (stepMeta) q.steps = q.steps.map((x, i) => stepMeta[i].tell ? "!" + x : x);
      Object.assign(body, q);
    }
    if (has("--kind")) body.kind = flag("--kind", "");
    if (has("--app")) body.app = flag("--app", "");
    if (has("--note")) { const n = String(flag("--note", "")).replace(/^#/, ""); if (!/^\d+$/.test(n)) throw new Error("--note takes a note number: --note 3190"); body.note = +n; }
    if (has("--waits-on")) body.blockedBy = waitsOn();
    if (has("--closes-on")) body.closesOn = closesOn();
    if (has("--order")) { const n = String(flag("--order", "")).replace(/^#/, ""); if (!/^\d+$/.test(n) || +n < 1) throw new Error("--order takes a step number: --order 2"); body.order = +n; }
    if (has("--priority")) body.priority = priorityArg(flag("--priority", ""), "--priority");
    if (has("--attention")) body.attention = attentionArg(flag("--attention", ""));
    if (has("--not-before")) body.notBefore = notBeforeArg(flag("--not-before", ""), "--not-before");
    if (has("--every")) { // story #324
      if (has("--not-before")) throw new Error("--todo-add: --every sets the first time itself; give --every or --not-before, not both");
      if (has("--closes-on")) throw new Error("--todo-add: a recurring row is finished by its tick or its worker, never by --closes-on");
      body.every = everyArg(flag("--every", ""), "--every");
    }
    if (has("--story")) body.story = storyArg(flag("--story", ""), "--story");
    if (has("--group")) body.group = groupArg(flag("--group", ""), "--group");
    if (has("--part")) body.parts = P.all("--part").map(x => String(x).trim()).filter(Boolean); // story #460: a job in parts, one per PR
    const kind = String(body.kind || "for-you");
    if (!String(detail || "").trim() && !body.why && !body.steps && !body.doneWhen && ["for-you", "for-me", "for-claude", "for-ai"].includes(kind)) {
      if (!has("--no-detail")) throw new Error("--todo-add: a " + kind + " to-do needs a detail: " + TODO_NO_DETAIL_MSG);
      body.noDetail = true;
    }
    const from = {};
    for (const [f, k] of [["--from-msg", "msg"], ["--from-agent", "agent"], ["--repo", "repo"], ["--branch", "branch"], ["--worktree", "worktree"], ["--change", "change"], ["--url", "url"], ["--commit", "commits"], ["--files", "files"]]) if (has(f)) {
      const v = flag(f, "");
      if (v == null || !String(v).trim()) throw new Error(f + " needs a value");
      from[k] = String(v).trim();
    }
    if (from.worktree != null && (!/^\/[A-Za-z0-9._\/-]{1,299}$/.test(from.worktree) || from.worktree.split("/").includes("..") || /\.\.|\/\//.test(from.worktree))) throw new Error("--worktree takes an absolute path of letters, digits, . _ - and / (no \"..\"): it is git's folder"); // checked before git runs in it (should-fix 15)
    const at = from.worktree ? place(from.worktree, false) : place(cwd, true); // the creating agent's worktree: facts from git, never guessed
    if (at) for (const k of ["repo", "branch", "worktree"]) if (from[k] == null && at[k]) from[k] = at[k];
    if (Object.keys(from).length) body.from = from;
    const uploads = P.all("--image"); // to-do #212: uploaded first (POST /v1/images), then body.images names them
    const reply = todoReplyArg({reply: has("--reply") ? flag("--reply", "") : null, app: has("--reply-app") ? flag("--reply-app", "") : null, text: has("--reply-text") ? flag("--reply-text", "") : null}); // to-do #835: the note that names the new row, sent by main() once the row exists
    if (reply) { const no = questionRefusal(reply.text); if (no) throw new Error(no); }
    return {method: "POST", path: "/v1/todos", body, ...(uploads.length ? {uploads} : {}), ...(reply ? {reply} : {})};
  }
  const id = String(arg || "").replace(/^#/, "");
  if (!/^\d+$/.test(id)) throw new Error(cmd + " needs the to-do's number: " + cmd + " 3");
  if (cmd === "--question-close") { // docs/plans/2026-12-11-question-expiry.md: the asking Claude withdraws its own question
    const d = has("--decided") ? String(flag("--decided", "") || "").trim() : "";
    if (!d || d.startsWith("--")) throw new Error("--question-close needs what Claude decided: --question-close " + id + " --decided \"went with blue\"");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action: "decide", decided: d, ...(has("--attention") ? {attention: attentionArg(flag("--attention", ""))} : {})}};
  }
  const action = cmd.slice("--todo-".length);
  if (action === "image") return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action}, uploads: P.list.slice(1)}; // to-do #212
  if (action === "now") return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action: "back"}}; // story #253: out of Later
  if (action === "pass") { // lanes: hand the row to the user with the step he must do or answer
    const text = String(P.list[1] == null ? "" : P.list[1]).trim();
    if (!text || text.startsWith("--")) throw new Error("--todo-pass needs what he must do or answer: --todo-pass " + id + " \"Do you use the note model on this Mac?\" [--step-options \"Yes|No\" | --step-input \"<label>\"]");
    if (has("--step-options") && has("--step-input")) throw new Error("--todo-pass: --step-options or --step-input, not both");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, to: "user", step: text, ...(has("--step-options") ? {options: String(flag("--step-options", "")).split("|").map(x => x.trim()).filter(Boolean)} : {}), ...(has("--step-input") ? {input: String(flag("--step-input", ""))} : {})}};
  }
  if (action === "step") { // to-do #295: tick (or --undo un-tick) one step; the last one closes the row
    const n = String(P.list[1] == null ? "" : P.list[1]).replace(/^#/, "");
    if (!/^\d+$/.test(n) || +n < 1) throw new Error("--todo-step needs the step's number: --todo-step " + id + " 2 [--undo]");
    if (has("--undo") && has("--value")) throw new Error("--todo-step: --undo or --value, not both");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, step: +n, done: !has("--undo"), ...(has("--value") ? {value: String(flag("--value", ""))} : {}), ...(has("--force") ? {force: true} : {})}};
  }
  if (action === "order") {
    const n = String(P.list[1] == null ? "" : P.list[1]).replace(/^#/, "");
    if (!/^\d+$/.test(n)) throw new Error("--todo-order needs the step number: --todo-order " + id + " 2 (0 clears it)");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, order: +n}};
  }
  if (action === "priority") {
    const p = priorityArg(P.list[1], "--todo-priority " + id);
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, priority: p, ...(has("--force") ? {force: true} : {})}};
  }
  if (action === "closes-on") {
    const v = String(P.list[1] == null ? "" : P.list[1]).trim();
    if (!v || v.startsWith("--")) throw new Error("--todo-closes-on needs the list or none: --todo-closes-on " + id + " change:<id>:merged,agent:<id>:done");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action: "closes", closesOn: v.toLowerCase() === "none" ? "none" : v.split(",").map(x => x.trim()).filter(Boolean)}};
  }
  if (action === "story") return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, story: storyArg(P.list[1], "--todo-story " + id) || "none"}}; // docs/stories.md
  if (action === "every") { // story #324
    const v = String(P.list[1] == null ? "" : P.list[1]).trim();
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, every: v.toLowerCase() === "none" ? "none" : everyArg(v, "--todo-every " + id)}};
  }
  if (action === "group") return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, group: groupArg(P.list[1], "--todo-group " + id) || "none"}}; // story #358
  if (action === "title") { // roundhouse#485: rename a row; the bridge checks it again (todos.mjs parseTodoTitle)
    const v = P.list.slice(1).join(" ").replace(/\s+/g, " ").trim();
    if (!v || v.startsWith("--")) throw new Error("--todo-title needs the new title: --todo-title " + id + " \"Release format: both changes\"");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, title: v}};
  }
  if (action === "not-before") { // to-do #211: the server parses it again with its own clock
    const v = notBeforeArg(P.list[1], "--todo-not-before " + id);
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action: "notbefore", notBefore: v === "" ? "none" : v}};
  }
  if (action === "part") { // story #460: --todo-part <row> "<title>" adds a part; --todo-part <row> <n> [--agent <id>|none] [--change <id>|none] [--park|--unpark] [--done|--undo]
    const v = String(P.list[1] == null ? "" : P.list[1]).trim();
    if (!v || v.startsWith("--")) throw new Error("--todo-part needs a title or a part number: --todo-part " + id + " \"<what the part does>\" | --todo-part " + id + " 2 --agent <id> --change <id> --park");
    if (!/^#?\d+$/.test(v)) return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, title: v}};
    if (has("--park") && has("--unpark")) throw new Error("--todo-part: --park or --unpark, not both");
    if (has("--done") && has("--undo")) throw new Error("--todo-part: --done or --undo, not both");
    const body = {action, n: +v.replace("#", "")};
    if (has("--agent")) body.agent = String(flag("--agent", "")).trim();
    if (has("--change")) body.change = String(flag("--change", "")).trim();
    if (has("--title")) body.title = String(flag("--title", "")).trim();
    if (has("--park") || has("--unpark")) body.park = has("--park");
    if (has("--done") || has("--undo")) body.done = has("--done");
    if (Object.keys(body).length < 3) throw new Error("--todo-part " + id + " " + v + " needs what to change: --agent <id>|none, --change <id>|none, --title, --park, --unpark, --done or --undo");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body};
  }
  if (action === "start") { // item 1: a worker started by hand (the brief's "To-do: #n" line does it for a spawned one)
    const ag = String(flag("--agent", "") || "").trim();
    if (!ag || ag.startsWith("--")) throw new Error("--todo-start needs the agent: --todo-start " + id + " --agent <agent id> (or --agent none to clear)");
    return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, agent: ag}};
  }
  if (action === "done" && (has("--force") || has("--attention"))) return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, ...(has("--force") ? {force: true} : {}), ...(has("--attention") ? {attention: attentionArg(flag("--attention", ""))} : {})}}; // --force: a started row (the bridge refuses a CLI tick without it); --attention: Catch up's why
  if (action === "block" && !has("--waits-on") && !has("--closes-on")) throw new Error("--todo-block needs --waits-on or --closes-on: --todo-block " + id + " --waits-on 52,agent:<id>");
  return {method: "POST", path: "/v1/todos/" + id + "/action", body: {action, ...((action === "block" || action === "unblock") && has("--waits-on") ? {waitsOn: waitsOn()} : {}), ...(action === "block" && has("--closes-on") ? {closesOn: closesOn()} : {})}};
}
// --attention (bridge/catchup.mjs): why a row Claude closes is worth the user's look; anything else throws naming the flag.
function attentionArg(v) {
  try { return parseAttention(v) || (() => { throw new Error(""); })(); } catch (err) { throw new Error("--attention takes " + CATCH_UP_REASONS.join(", ")); }
}
// --group / --todo-group (story #358): the name is checked here (todos.mjs parseGroup), so a bad one never reaches the bridge.
// The line under a row the bridge found no product for (bridge/todo-product.mjs); the row is made all the same.
export const unplacedLine = (id, names) => "no product found for #" + id + ": give --group next time (" + names.join(", ") + "), and now: --todo-group " + id + " \"<name>\"";
function groupArg(v, what) {
  try { return parseGroup(String(v == null ? "" : v)); } catch (err) { throw new Error(what + ": " + err.message); }
}
// --story / --todo-story (docs/stories.md): the shape is checked here (todos.mjs parseStory), so a typo never reaches the bridge.
function storyArg(v, what) {
  try { return parseStory(String(v == null ? "" : v).trim()); } catch (err) { throw new Error(what + " takes a story's reference (owner/repo#12)" + (what === "--story" ? "" : " or none")); }
}
// --stories-sync-file <path> [--json] (docs/stories.md): the Stories watcher's snapshot (tools/stories-poll.mjs) → POST
// /v1/stories. --json prints the bridge's whole answer (the watcher reads the answers it has to post from it).
export function storiesArgs(argv, cmd) {
  const P = parsedFor(argv, cmd), arg = P.pos.path;
  let raw; try { raw = fs.readFileSync(arg, "utf8"); } catch (err) { throw new Error("cannot read " + arg + ": " + err.message); }
  let j; try { j = JSON.parse(raw); } catch (err) { throw new Error(arg + " is not JSON: " + err.message); }
  if (!j || typeof j !== "object" || Array.isArray(j) || !(Array.isArray(j.stories) || Array.isArray(j.posted) || Array.isArray(j.moved))) throw new Error(arg + " must hold {repos, order, stories}, {posted} or {moved}");
  return {method: "POST", path: "/v1/stories", body: j};
}
// --not-before / --todo-not-before (to-do #211): checked here (todos.mjs parseNotBefore) so a typo never reaches the bridge;
// sent as typed ("48h" counts from the bridge's clock). none: "".
function notBeforeArg(v, what) {
  const s = String(v == null ? "" : v).trim();
  if (s.toLowerCase() === "none") return "";
  if (!s || s.startsWith("--")) throw new Error(what + " takes an ISO time (2026-12-14T21:00) or a span from now (48h, 30m, 2d), or none");
  try { parseNotBefore(s, Date.now()); } catch (err) { throw new Error(what + ": " + err.message); }
  return s;
}
// --every / --todo-every (story #324): checked here (recur.mjs parseEvery) so a typo never reaches the bridge; sent as typed.
function everyArg(v, what) {
  const s = String(v == null ? "" : v).trim();
  if (!s || s.startsWith("--")) throw new Error(what + " takes a schedule: 24h, daily 07:00, mon 09:00, weekdays 09:00" + (what === "--every" ? "" : ", or none"));
  try { parseEvery(s); } catch (err) { throw new Error(what + ": " + err.message); }
  return s;
}
// high | normal | low (any case) for --priority and --todo-priority; anything else throws naming the flag.
function priorityArg(v, what) {
  const s = String(v == null ? "" : v).trim().toLowerCase();
  if (!TODO_PRIORITIES.includes(s)) throw new Error(what + " takes high, normal or low");
  return s;
}
// --closes <row>[,<row>] on --say, --done and --agent-done: the note reports that work finished, so the same call ticks
// those to-dos (the coordinator forgot to tick its own rows when the work ended later, out of sight). null when absent;
// a bad value throws before anything is sent.
export function closesArg(argv) {
  const P = cliParse(argv);
  if (!P.has("--closes")) return null;
  const v = String(P.get("--closes", ""));
  const ids = v.split(",").map(x => x.trim().replace(/^#/, "")).filter(Boolean);
  if (!ids.length || ids.some(x => !/^\d+$/.test(x) || +x < 1)) throw new Error("--closes takes to-do numbers: --closes 12 or --closes 12,14");
  return [...new Set(ids.map(Number))];
}
// After a --say / --done / --agent-done without --closes: the open for-claude rows Claude could tick by hand (not ones
// that close themselves by closes-on, nor issue/plan/ci rows its source closes), newest first, at most max. "" when none.
export const TODO_REMIND_MAX = 8;
export function todoReminder(rows, max = TODO_REMIND_MAX) {
  const open = (rows || []).filter(t => t && !t.done && (t.idle || (t.kind === "for-claude" && todoTurn(t) === "claude" && !(t.closesOn && t.closesOn.length) && !t.work && !todoIsExternal(t)))).sort((a, b) => (a.idle ? 0 : 1) - (b.idle ? 0 : 1) || b.id - a.id); // a worked row (t.work) ends by itself; idle rows first (bridge/todos.mjs todoIdle)
  if (!open.length) return "";
  return "Open for-claude to-dos — tick any this finished: --todo-done <id>\n" + open.slice(0, max).map(t => "  #" + t.id + " " + t.title + (t.idle ? " · " + String(t.idle.text || "Idle").replace(/^Idle/, "IDLE") + ": start it, pass it, date it or drop it" : "")).join("\n") +
    (open.length > max ? "\n  … " + (open.length - max) + " more: --todo-list --kind for-claude" : "");
}
// Where a to-do was made (#2000): {repo, branch, worktree} of the git checkout at `dir`, or null. linkedOnly: only a linked
// worktree counts (an agent's own; the main checkout's branch says nothing about the to-do). Runs git with an argument list
// (no shell); a detached HEAD has no branch; values that fail todoFrom's shapes are left out, never sent.
export function todoGitPlace(dir, linkedOnly) {
  let r; try { r = spawnSync("git", ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-dir", "--git-common-dir", "--abbrev-ref", "HEAD"], {cwd: dir, encoding: "utf8", timeout: 2000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"]}); } catch (err) { return null; }
  if (!r || r.status !== 0) return null;
  const [top, gitDir, common, head] = String(r.stdout).split("\n").map(x => x.trim());
  if (!top || !common) return null;
  if (linkedOnly && path.resolve(gitDir) === path.resolve(common)) return null;
  const repo = path.basename(path.basename(common) === ".git" ? path.dirname(common) : common.replace(/\.git$/, ""));
  const out = {};
  if (/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(repo)) out.repo = repo;
  if (head && head !== "HEAD" && /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,199}$/.test(head) && !head.includes("..")) out.branch = head;
  if (/^\/[A-Za-z0-9._\/-]{1,299}$/.test(top) && !top.includes("..")) out.worktree = top;
  return Object.keys(out).length ? out : null;
}
// The --change-* commands (#1977, bridge/changes.mjs): the Changes panel's rows (merge requests / pull requests), written
// only by the coordinator or the poll script it starts. The bridge never talks to a forge: these carry what they saw.
//   --change-upsert <id> [--title "<t>"] [--state draft|open|merged|closed] [--url <u>] [--repo <r>] [--ref <r>]
//                  [--source <branch>] [--target <branch>] [--parent <id>|none] [--base <branch>]
//                  [--pipeline running|passed|failed|canceled|none] [--conflicts yes|no] [--approvals 1/2]
//                  [--comments <open>/<total>] [--comments-file <json: [{author, text, at?, where?, resolved?}]>]
//                  [--agent <id>|none] [--author <a>] [--updated <ISO time or ms>] [--role mine|review|watch]
//                  (role, #1997: his own, one he is asked to review, one in a repo he watches; none given on a new row = mine)
//   --change-sync-file <path>      a JSON array of rows (the route's keys): one request for a whole poll
//   --change-remove <id>
//   --change-list [--all] [--json] open ones as an indented tree (--all: merged and closed too; --json: the served rows)
//   --changes-names --one <word> --many <words> [--review <words>]   the words on screen (default Change / Changes; review:
//                                  the header over the rows to review, default "To review")
//   --change-filters [--json]      the filters (#1998) and what they hide now (--json: {ignoreRepos, maxAgeDays, held}, the
//                                  poll's pre-filter: held = the ids the bridge stores)
//   --change-filters [--ignore-add <repo>]… [--ignore-remove <repo>]… [--max-age-days <n>] | --reset
//   --change-upsert <id> … --keep yes|no   the coordinator's pin: kept despite the filters
//   --change-autofix [<repo> on|off] [--json]   auto-fix (story #327): the repos it is on for, or switch one (owner/name)
// changeArgs answers {method, path, body?} for the request (exported for the tests). Quote ids in the shell ('shop-api!41').
export function changeArgs(argv, cmd) {
  const P = parsedFor(argv, cmd), flag = (n, d) => P.get(n, d), has = n => P.has(n), arg = P.list[0];
  const readJson = (f, what) => {
    let raw; try { raw = fs.readFileSync(f, "utf8"); } catch (err) { throw new Error("cannot read " + f + ": " + err.message); }
    let j; try { j = JSON.parse(raw); } catch (err) { throw new Error(f + " is not JSON: " + err.message); }
    if (!Array.isArray(j)) throw new Error(f + " must hold a JSON array of " + what);
    return j;
  };
  if (cmd === "--change-list") return {method: "GET", path: "/v1/changes"};
  if (cmd === "--change-filters") { // #1998: no patch flag reads them (GET /v1/changes carries them); a patch goes to the one filters route
    const all = f => P.all(f);
    const body = {};
    if (has("--reset")) body.reset = true;
    if (all("--ignore-add").length) body.ignoreAdd = all("--ignore-add");
    if (all("--ignore-remove").length) body.ignoreRemove = all("--ignore-remove");
    if (has("--max-age-days")) { const v = flag("--max-age-days", ""); if (!/^\d+$/.test(v)) throw new Error("--max-age-days takes a whole number of days (0 = off)"); body.maxAgeDays = +v; }
    if (body.reset && Object.keys(body).length > 1) throw new Error("--reset goes alone");
    return Object.keys(body).length ? {method: "POST", path: "/v1/changes/filters", body} : {method: "GET", path: "/v1/changes"};
  }
  if (cmd === "--change-autofix") { // story #327: no repo lists them (GET /v1/changes carries them); <repo> on|off switches one
    if (!arg) return {method: "GET", path: "/v1/changes"};
    const v = String(P.list[1] || "").toLowerCase();
    if (v !== "on" && v !== "off") throw new Error("--change-autofix takes a repo and on or off: --change-autofix owner/repo on");
    return {method: "POST", path: "/v1/changes/autofix", body: {repo: arg, on: v === "on"}};
  }
  if (cmd === "--changes-names") {
    if (!has("--one") || !has("--many")) throw new Error("--changes-names needs --one and --many: --changes-names --one <word> --many <words>");
    return {method: "POST", path: "/v1/changes", body: {names: {one: flag("--one", ""), many: flag("--many", ""), ...(has("--review") ? {review: flag("--review", "")} : {})}}};
  }
  if (cmd === "--change-sync-file") { // a JSON array of rows, or {changes: [rows], skipped?: {repo, age}} (the poll's pre-filter counts, #1998)
    let raw; try { raw = fs.readFileSync(arg, "utf8"); } catch (err) { throw new Error("cannot read " + arg + ": " + err.message); }
    let j; try { j = JSON.parse(raw); } catch (err) { throw new Error(arg + " is not JSON: " + err.message); }
    if (Array.isArray(j)) return {method: "POST", path: "/v1/changes", body: {changes: j}};
    if (!j || !Array.isArray(j.changes)) throw new Error(arg + " must hold a JSON array of change rows, or {changes: [rows], skipped}");
    return {method: "POST", path: "/v1/changes", body: {changes: j.changes, ...(j.skipped && typeof j.skipped === "object" ? {skipped: j.skipped} : {})}};
  }
  if (!String(arg).trim()) throw new Error(cmd + " needs the change's id: " + cmd + " 'repo!41'");
  const id = String(arg).trim();
  if (cmd === "--change-remove") return {method: "POST", path: "/v1/changes/" + encodeURIComponent(id) + "/action", body: {action: "remove"}};
  const body = {id};
  for (const k of ["title", "state", "url", "repo", "ref", "source", "target", "base", "pipeline", "author", "updated", "role"]) if (has("--" + k)) body[k] = flag("--" + k, "");
  for (const k of ["parent", "agent"]) if (has("--" + k)) { const v = flag("--" + k, ""); body[k] = v === "none" || v === "" ? null : v; }
  if (has("--conflicts")) { const v = flag("--conflicts", ""); if (!["yes", "no"].includes(v)) throw new Error("--conflicts takes yes or no"); body.conflicts = v === "yes"; }
  if (has("--keep")) { const v = flag("--keep", ""); if (!["yes", "no"].includes(v)) throw new Error("--keep takes yes or no"); body.keep = v === "yes"; }
  if (has("--approvals")) { const m = /^(\d+)(?:\/(\d+))?$/.exec(flag("--approvals", "")); if (!m) throw new Error("--approvals takes have/need: --approvals 1/2"); body.approvals = {have: +m[1], ...(m[2] != null ? {need: +m[2]} : {})}; }
  let latest;
  if (has("--comments-file")) latest = readJson(flag("--comments-file", ""), "comments");
  if (has("--comments")) {
    const m = /^(\d+)\/(\d+)$/.exec(flag("--comments", ""));
    if (!m) throw new Error("--comments takes open/total: --comments 3/7");
    body.comments = {open: +m[1], total: +m[2], ...(latest ? {latest} : {})};
  } else if (latest) body.comments = {open: latest.filter(c => c && !c.resolved).length, total: latest.length, latest};
  return {method: "POST", path: "/v1/changes", body};
}
// --change-filters --json (the poll's read each round): the effective filters and the ids the bridge stores. A bridge that
// serves no filters (no rows, none set) answers the defaults. bridgeRuns: the bridge runs the Changes watcher itself (to-do
// #510), so a poll started by hand or by an old launch agent skips its round.
export function filtersForPoll(j) {
  const f = j && j.filters ? j.filters : CHANGE_FILTER_DEFAULTS;
  return {ignoreRepos: [...(f.ignoreRepos || [])], maxAgeDays: f.maxAgeDays == null ? CHANGE_FILTER_DEFAULTS.maxAgeDays : f.maxAgeDays, held: ((j && j.changes) || []).map(c => c.id), ...(j && j.polledBy === "bridge" ? {bridgeRuns: true} : {})};
}
// --change-autofix (story #327): the repos auto-fix is on for, and his own open changes with a fix queued, running or given up.
export function autofixText(j) {
  const a = (j && j.autofix) || {repos: []}, rows = ((j && j.changes) || []).filter(c => c.autofix);
  const head = a.repos && a.repos.length ? "auto-fix is on for " + a.repos.join(", ") + " (at most " + (a.max || 3) + " fix rows a change)" : "auto-fix is off for every repo";
  return [head, ...rows.map(c => "  " + c.id + ": " + (c.autofix.state === "gave-up" ? "gave up" : c.autofix.state) + ", try " + c.autofix.n + " of " + c.autofix.max + " (#" + c.autofix.todo + ")")].join("\n");
}
export function filtersText(j) {
  const f = filtersForPoll(j), h = (j && j.hidden) || {}, kept = ((j && j.changes) || []).filter(c => c.pin);
  const lines = ["ignored repos: " + (f.ignoreRepos.length ? f.ignoreRepos.join(", ") : "none"), "hide if not updated in: " + (f.maxAgeDays ? f.maxAgeDays + " days" : "off (no age limit)")];
  if (h.repo || h.age) lines.push("hidden now: " + [h.repo ? h.repo + " ignored" : "", h.age ? h.age + " old" : ""].filter(Boolean).join(", "));
  for (const c of kept) lines.push("kept: " + c.id + " (" + c.pin + ", " + (c.filtered === "age" ? "old" : "ignored repo") + ")");
  return lines.join("\n");
}
function replyFlag(v) { const m = String(v || "").trim().match(/^(note|n|msg|row|#)?[:#]?(\d+)$/i); return m ? {kind: m[1] && /^n/i.test(m[1]) ? "note" : "msg", id: +m[2]} : null; } // --reply-to 12 = his row #12; note:3190 = a note

function parseUpstream(s, countSoFar) { const m = s.match(/^([\w-]+)=(.+)$/); return m ? {name: m[1], url: m[2].replace(/\/+$/, "")} : {name: "server" + (countSoFar + 1), url: s.replace(/\/+$/, "")}; }

// `--status` with no text: one line about the AI's ear from /health's watcher field (watcherInfo in the server)
function watcherLine(w) {
  if (!w || typeof w !== "object") return "watcher: unknown (this bridge does not report it; update it)";
  const at = t => new Date(t).toLocaleTimeString("en-US", {hour: "numeric", minute: "2-digit"});
  const ago = t => Math.max(0, Math.round((Date.now() - t) / 1000)) + " s ago";
  if (w.alive) return `watcher: alive since ${w.since ? at(w.since) : "?"} (last poll ${w.lastPoll ? ago(w.lastPoll) : "?"})`;
  return `watcher: NOT alive${w.downSince ? " since " + at(w.downSince) : ""}${w.lastPoll ? " (last poll " + ago(w.lastPoll) + ")" : " (no poll since the bridge started)"}` +
    (w.earOff ? "; ear.off is set (the person is at the terminal)" : !w.aiRegistered ? "; no AI session registered" : w.notListening ? "; the board says Claude isn't listening" : "");
}

// routesLoad(file): <state>/routes.json → {root: an absolute folder or "", repos: {app: folder name under root}}. A
// missing file, one that is not JSON, a root that is not a path, a folder name with a slash or dots: left out, never a throw.
export function routesLoad(file, home = os.homedir()) {
  let j; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch (err) { return {root: "", repos: {}}; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return {root: "", repos: {}};
  const raw = typeof j.root === "string" ? j.root.trim() : "";
  const root = raw.startsWith("~/") ? path.join(home, raw.slice(2)) : path.isAbsolute(raw) ? path.resolve(raw) : "";
  const repos = {};
  if (j.repos && typeof j.repos === "object" && !Array.isArray(j.repos)) for (const [app, dir] of Object.entries(j.repos)) if (/^[\w-]{1,40}$/.test(app) && typeof dir === "string" && /^[\w][\w.-]{0,80}$/.test(dir) && !dir.includes("..")) repos[app] = dir;
  return {root, repos};
}

// ---------------------------------------------------------------- CLI entry
// --board [--once]: the terminal board (bridge/termboard.mjs), read-only GETs, never the server.
// main(argv, profile): the whole CLI — the quick client commands (--say,
// --status[-clear], --deploy-in, --deploy-wait; --feedback files a GitHub issue, bridge/feedback.mjs) that just talk to an
// already-running bridge and exit, or else parses the server flags and
// calls startBridge.
// The CLI's requests (instructions-to-code plan, item 4): a bridge that is restarting refuses connections for a few
// seconds, and every caller used to retry by hand. A refused connection (the request never arrived) is retried for any
// method; a connection that broke mid-request only for a GET or a request marked `retry: "safe"` (an idempotent add: the
// bridge answers a repeat with the first row). Up to retryMs (BRIDGE_CLI_RETRY_MS, default 10 s), backing off from
// 250 ms to 2 s; one line on stderr when it starts waiting. Anything else (an HTTP error) is answered at once.
export const CLI_RETRY_MS = 10000;
const RETRY_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN"]), BROKEN_CODES = new Set(["ECONNRESET", "EPIPE", "UND_ERR_SOCKET", "UND_ERR_CLOSED"]);
export async function cliFetch(url, opts = {}, {retryMs = process.env.BRIDGE_CLI_RETRY_MS != null && process.env.BRIDGE_CLI_RETRY_MS !== "" ? +process.env.BRIDGE_CLI_RETRY_MS : CLI_RETRY_MS, fetchImpl = globalThis.fetch, log = m => console.error(m)} = {}) {
  const {retry, ...init} = opts || {};
  const safe = retry === "safe" || String(init.method || "GET").toUpperCase() === "GET";
  const until = Date.now() + Math.max(0, retryMs || 0);
  let wait = 250, told = false;
  for (;;) {
    try { return await fetchImpl(url, init); } catch (err) {
      const code = (err && err.cause && err.cause.code) || (err && err.code) || "";
      const again = RETRY_CODES.has(code) || (safe && BROKEN_CODES.has(code));
      if (!again || Date.now() + wait > until) throw err;
      if (!told) { log("the bridge is not answering (" + code + "); retrying for up to " + Math.round(retryMs / 1000) + " s"); told = true; }
      await new Promise(r => setTimeout(r, wait));
      wait = Math.min(wait * 2, 2000);
    }
  }
}
export function main(argv, profile) {
  // One parse against the command table (bridge/cli.mjs): an unknown command or flag, a flag with no value or a missing
  // argument exits 2 with the usage line, before any request and without ever starting a server.
  let P; try { P = cliParse(argv); } catch (err) { if (!(err instanceof CliError)) throw err; console.error(err.message); process.exit(2); }
  const cmd = P.cmd, is = c => cmd === c, flag = (n, d) => P.get(n, d), has = n => P.has(n);
  if (!P.spec.serve) blockingStdio(); // to-do #671: a command's output is written whole before any process.exit below (bridge/stdio.mjs)
  if (is("--help")) { console.log(cliHelp()); process.exit(0); }
  const fetch = cliFetch; // every request below: retried while the bridge restarts, except the install path's two (once)
  // --deploy-in and --deploy-wait sit in a build script's install step (`--deploy-in 20 && --deploy-wait || true`): a bridge
  // that is down means nobody can see or hold the countdown, so they ask once and the install goes ahead at once instead
  // of after up to 10 s of retries (to-do #48).
  const fetchOnce = (url, init) => cliFetch(url, init, {retryMs: 0});
  if (is("--worktree-sweep")) { // every worktree of a repo: dry run unless --apply (to-do #133); no bridge needed
    try { const r = worktreeSweep(path.resolve(P.pos.repo), {apply: has("--apply")}); console.log(worktreeSweepText(r)); process.exit(0); }
    catch (err) { console.error("--worktree-sweep: " + String(err.stderr || err.message).trim().split("\n")[0]); process.exit(1); }
  }
  if (is("--feedback") || is("--feedback-flush")) { // file feedback on the Roundhouse as a GitHub issue (to-do #96): no bridge needed
    // The state folder of the bridge this profile talks to (--state-dir, NR_HOOK_STATE, bridge.json), never the default
    // ~/.roundhouse-bridge: creating that folder turned another bridge's peer mailbox off (#1446, #1497).
    const T = resolveOrExit({state: flag("--state-dir", null), need: ["state"]}, {who: "bridge"});
    process.exit(runFeedback({argv: P.canon, stateDir: T.stateDir}));
  }
  // Which bridge: tools/bridge-target.mjs (audit A1), never a port of our own. --port/--host win, then this profile's
  // environment, then its bridge.json; a profile that names no bridge is refused (exit 2) before anything is sent.
  const TARGET = resolveOrExit({port: has("--port") ? flag("--port") : null, host: flag("--host", null), token: flag("--token", null)}, {who: "bridge"});
  const PORT = TARGET.port, TOKEN = TARGET.token;
  const base = () => TARGET.url;
  const authHeaders = () => { const h = {"content-type": "application/json"}; if (TOKEN) h.authorization = "Bearer " + TOKEN; return h; };

  const imagePaths = P.all("--image"); // --image <path>, repeatable: pictures for --say / --done
  const uploadImages = async (paths = imagePaths) => { // each picture → POST /v1/images; answers the ids, in order
    const ids = [];
    for (const p of paths) {
      let buf; try { buf = fs.readFileSync(p); } catch (err) { throw new Error("cannot read " + p + ": " + err.message); }
      const r = await fetch(base() + "/v1/images", {method: "POST", headers: {...authHeaders(), "content-type": "application/octet-stream"}, body: buf});
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(p + ": " + (j.error && j.error.message || "HTTP " + r.status));
      ids.push(j.id);
    }
    return ids;
  };
  const replyTo = has("--reply-to") ? replyFlag(flag("--reply-to", "")) : null; // --reply-to 12 (his row) or note:3190: the note quotes it (#1448)
  if (has("--reply-to") && !replyTo) { console.error("--reply-to takes a row number (12) or a note (note:3190)"); process.exit(2); }
  // --closes (closesArg) on --say, --done and --agent-done: checked before the note goes; afterNote ticks those rows once it
  // is delivered, or, with no --closes, prints the open for-claude rows as a reminder (todoReminder). A reminder that
  // cannot be fetched is left out quietly; a tick that fails exits 1 so the AI sees it.
  const again = has("--again") ? {again: true} : {}; // to-do #3267: a note the bridge would refuse as a repeat goes out anyway
  const noteCmd = ["--say", "--done", "--agent-done"].includes(cmd);
  let closes = null;
  if (noteCmd) { try { closes = closesArg(argv); } catch (err) { console.error(err.message); process.exit(2); } }
  if (cmd === "--say" || cmd === "--done") { const no = questionRefusal(P.pos.text) || proofRefusal(P.pos.text); if (no) { console.error(no); process.exit(2); } } // to-do #242: the bridge would refuse it too (400); to-do #997: a done-note names its proof (bridge/proof-note.mjs, the CLI only); nothing is sent
  const afterNote = async () => {
    if (!closes) {
      try { const r = await fetch(base() + "/v1/todos", {headers: authHeaders()}); if (r.ok) { const t = todoReminder(((await r.json()) || {}).todos); if (t) console.log(t); } } catch { /* the reminder is a nicety */ }
      return 0;
    }
    let code = 0;
    for (const id of closes) {
      try {
        const r = await fetch(base() + "/v1/todos/" + id + "/action", {method: "POST", headers: authHeaders(), body: JSON.stringify({action: "done", force: true})}); // the note says it finished: a started row too
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status);
        console.log("to-do #" + id + ": done");
      } catch (err) { console.error("could not tick to-do #" + id + ": " + err.message); code = 1; }
    }
    return code;
  };
  // Issue #484: a note about a worker the bridge sent a Finished note for in the last 2 minutes (bridge/note-repeat.mjs)
  // prints a warning, never a refusal; the note still goes. Quiet when the bridge cannot answer. One GET (the notes) unless
  // the bridge sent a Finished note lately; in order, so the requests are always the same.
  const repeatCheck = async (text, agent = "") => {
    try {
      const get = async p => { const r = await fetchOnce(base() + p, {headers: authHeaders()}); return r.ok ? r.json() : null; };
      const ib = await get("/v1/inbox?since=0" + (has("--app") ? "&app=" + encodeURIComponent(flag("--app", "")) : ""));
      const notes = ((ib && ib.notes) || []).filter(n => n && n.from === "bridge" && !n.routine && /^Finished: /.test(String(n.text || "")) && Date.now() - (+n.t || 0) <= REPEAT_WINDOW_MS);
      if (!notes.length) return;
      const ag = await get("/v1/agents"), td = closes ? await get("/v1/todos") : null;
      const w = finishedRepeatWarning(finishedRepeat({text, agent, closes: closes || [], notes, agents: ag && ag.agents, todos: td && td.todos}));
      if (w) console.error(w);
    } catch { /* a nicety */ }
  };
  const agentCmd = cmd.startsWith("--agent-") ? cmd : null;
  if (is("--board")) { // the terminal board (web board plan batch 3): read-only, GETs only, no board key; see termboard.mjs
    runTermBoard(P.canon).then(code => process.exit(code), err => { console.error("board: " + err.message); process.exit(1); });
    return;
  }
  // the poll asks `--change-filters --json --change-list`, so a bridge from before the filters answers its --change-list (a
  // JSON array the poll reads as "no filters"); the table takes --change-list as a flag of --change-filters (should-fix 3)
  const changeCmd = cmd.startsWith("--change-") || is("--changes-names") ? cmd : null;
  if (changeCmd) { // the Changes panel (#1977): see changeArgs
    let r; try { r = changeArgs(argv, changeCmd); } catch (err) { console.error(err.message); process.exit(2); }
    fetch(base() + r.path, {method: r.method, headers: authHeaders(), ...(r.body ? {body: JSON.stringify(r.body)} : {})})
      .then(async res => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error && j.error.message || "HTTP " + res.status);
        if (changeCmd === "--change-filters") console.log(has("--json") ? JSON.stringify(filtersForPoll(j)) : filtersText(j));
        else if (changeCmd === "--change-autofix") console.log(has("--json") ? JSON.stringify(j.autofix || {max: 3, repos: []}) : autofixText(j));
        else if (changeCmd === "--change-list") console.log(has("--json") ? JSON.stringify(has("--all") ? j.changes || [] : (j.changes || []).filter(c => c.state === "draft" || c.state === "open"), null, 1) : changesText(j.changes || [], {all: has("--all")}));
        else if (changeCmd === "--change-remove") console.log("change " + decodeURIComponent(r.path.split("/")[3]) + ": removed");
        else if (changeCmd === "--changes-names") console.log("names: " + (j.names ? j.names.one + " / " + j.names.many + (j.names.review ? " / " + j.names.review : "") : "Change / Changes"));
        else if (changeCmd === "--change-upsert" && j.skipped && !(j.changes || []).length) console.log("change " + r.body.id + ": not stored (filtered: " + Object.keys(j.skipped)[0] + ")");
        else console.log((j.changes || []).length === 1 && changeCmd === "--change-upsert" ? "change " + j.changes[0].id + ": " + j.changes[0].state + (j.written ? "" : " (no change)") : (j.written || 0) + " of " + (r.body.changes || []).length + " changes written" + (j.skipped ? ", " + Object.values(j.skipped).reduce((a, b) => a + b, 0) + " not stored (filtered)" : ""));
        process.exit(0);
      })
      .catch(err => { console.error("could not reach the bridge's changes: " + err.message); process.exit(1); });
    return;
  }
  const jiraCmd = cmd.startsWith("--jira-") ? cmd : null;
  if (jiraCmd) { // the web board's Jira lane (docs/plans/2026-12-10-jira.md): see jiraArgs
    let r; try { r = jiraArgs(argv, jiraCmd); } catch (err) { console.error(err.message); process.exit(2); }
    fetch(base() + r.path, {method: r.method, headers: authHeaders(), body: JSON.stringify(r.body)})
      .then(async res => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error && j.error.message || "HTTP " + res.status);
        console.log(jiraCmd === "--jira-clear" ? "jira: cleared" : jiraText(j));
        process.exit(0);
      })
      .catch(err => { console.error("could not reach the bridge's Jira lane: " + err.message); process.exit(1); });
    return;
  }
  if (is("--stories-sync-file")) { // the stories list (bridge/stories-store.mjs): see storiesArgs
    let r; try { r = storiesArgs(argv, cmd); } catch (err) { console.error(err.message); process.exit(2); }
    fetch(base() + r.path, {method: r.method, headers: authHeaders(), body: JSON.stringify(r.body)})
      .then(async res => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error && j.error.message || "HTTP " + res.status);
        console.log(has("--json") ? JSON.stringify(j) : storiesText(j));
        process.exit(0);
      })
      .catch(err => { console.error("could not reach the bridge's stories: " + err.message); process.exit(1); });
    return;
  }
  if (is("--merge-queue") || is("--merge-queue-list") || is("--merge-signoff")) { // the merge queue (to-do #1042, bridge/mergequeue.mjs)
    const body = is("--merge-queue") ? {pr: P.pos.pr, ...(has("--worktree") ? {worktree: flag("--worktree", "")} : {}), ...(has("--branch") ? {branch: flag("--branch", "")} : {}), ...(has("--agent") ? {agent: flag("--agent", "")} : {}), ...(has("--ui-review") ? {ui: true} : {})}
      : is("--merge-signoff") ? {pr: P.pos.pr, ok: !has("--not-signed"), ...(has("--rewalked") ? {rewalked: flag("--rewalked", "")} : {}), ...(has("--leftovers") ? {leftovers: flag("--leftovers", "")} : {})} : null;
    fetch(base() + (is("--merge-signoff") ? "/v1/merge-queue/signoff" : "/v1/merge-queue"), {method: body ? "POST" : "GET", headers: authHeaders(), ...(body ? {body: JSON.stringify(body)} : {})})
      .then(async res => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) { console.error(j.error && j.error.message || "HTTP " + res.status); process.exit(res.status === 409 ? 3 : 1); }
        if (has("--json")) console.log(JSON.stringify(j, null, 1));
        else if (is("--merge-queue")) console.log(j.text || "merge queued");
        else if (is("--merge-signoff")) console.log("merge queue: " + mergeEntryText(j.entry));
        else console.log(mergeQueueListText(j));
        process.exit(0);
      })
      .catch(err => { console.error("could not reach the bridge's merge queue: " + err.message); process.exit(1); });
    return;
  }
  if (is("--wait-agent")) { // a warm wait (to-do #1042): returns within --max seconds (at most 240), so the waiting worker's 5-minute cache stays warm.
    // --until-done (to-do #1350): the zero-call wait, returns only when the agent is done; run it in the background.
    const untilDone = has("--until-done");
    const id = String(P.pos.id).trim(), maxS = Math.max(5, Math.min(240, +flag("--max", 240) || 240)), end = untilDone ? Infinity : Date.now() + maxS * 1000;
    const look = async () => { const r = await fetch(base() + "/v1/agents/one?id=" + encodeURIComponent(id), {headers: authHeaders()}); const j = await r.json().catch(() => ({})); if (r.status === 404) return null; if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); return j.agent; };
    (async () => {
      let a = null;
      for (;;) {
        a = await look();
        if (a && ["done", "failed", "stopped"].includes(a.state)) { console.log(`agent ${id}: ${a.state}${a.label ? " (" + a.label + ")" : ""}. Read its result now.${a.report ? " Report: " + a.report.split("\n")[0] : ""}`); return 0; }
        if (Date.now() + 5000 > end) break;
        await new Promise(r => setTimeout(r, 5000));
      }
      if (!a) { console.log(`agent ${id}: not on the board (yet). If you just started it, call again: --wait-agent ${id} --max ${maxS}`); return 0; }
      const long = a.startedAt && Date.now() - a.startedAt >= WARM_BUDGET_S * 1000; // past it, a check-in every 4 minutes costs more than one cache rebuild (tools/warm-wait.mjs)
      console.log(`agent ${id}: still ${a.state}${a.steps ? `, step ${a.stepsDone} of ${a.steps} done` : ""}${a.status ? " · " + a.status : ""}. ` + (long
        ? `It has run past ${WARM_BUDGET_S / 60} minutes: switch to the zero-call wait. Run --wait-agent ${id} --until-done with run_in_background: true, then end your turn; it wakes you when the agent is done.`
        : `Call again now, with Bash timeout: 270000: --wait-agent ${id}${maxS === 240 ? "" : " --max " + maxS} (each call keeps your cache warm)`));
      return 0;
    })().then(c => process.exit(c), err => { console.error("could not reach the bridge's agents: " + err.message); process.exit(1); });
    return;
  }
  if (is("--service-beat")) { // Watchers (bridge/watchers.mjs): see watcherArgs. A job's beat must never break the job: exit 1 on a failure, quietly
    let r; try { r = watcherArgs(argv, cmd); } catch (err) { console.error(err.message); process.exit(2); }
    fetch(base() + r.path, {method: r.method, headers: authHeaders(), body: JSON.stringify(r.body)})
      .then(async res => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error && j.error.message || "HTTP " + res.status);
        console.log(watcherBeatText(j));
        process.exit(0);
      })
      .catch(err => { console.error("could not reach the bridge's watchers: " + err.message); process.exit(1); });
    return;
  }
  const todoCmd = cmd.startsWith("--todo-") || is("--question-close") ? cmd : null;
  if (todoCmd) { // the To-do panel (#1856): see todoArgs
    let r; try { r = todoArgs(argv, todoCmd); } catch (err) { console.error(err.message); process.exit(2); }
    uploadImages(r.uploads || []).then(ids => { if (r.uploads) r.body.images = ids; }) // to-do #212: pictures first, into the notes' store
      .then(() => fetch(base() + r.path, {method: r.method, headers: authHeaders(), ...(r.body ? {body: JSON.stringify(r.body)} : {}), ...(todoCmd === "--todo-add" || /^--todo-(done|undo|start|dismiss|step|later|now)$/.test(todoCmd) ? {retry: "safe"} : {})})) // an add answers a repeat with the first row; a tick twice is one tick
      .then(async res => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(j.error && j.error.message || "HTTP " + res.status);
        const waitsText = t => t ? waitsLine(t.repeat ? (t.waits || []).filter(x => x.notBefore == null) : t.waits) + (t.repeat ? " · repeats " + todoRepeatText(t.repeat) : "") : ""; // story #324
        const closesText = t => t && !t.done && t.closesOn && t.closesOn.length ? " · closes when " + t.closesOn.map(closeText).join(" or ") : "";
        // to-do #835: the reply that names the row goes only now, with the number the bridge assigned (a repeat of the
        // same add answers the first row, so a retry sends the same number). A reply that fails leaves the row and exits 1.
        const sendReply = async () => {
          if (!r.reply) return 0;
          const text = rowText(r.reply.text, j.todo.id), byMsg = r.reply.msg != null;
          try {
            const rr = await fetch(base() + (byMsg ? "/v1/terminal/done" : "/v1/inbox"), {method: "POST", headers: authHeaders(), body: JSON.stringify(byMsg ? {id: r.reply.msg, text, from: "terminal"} : {text, from: "terminal", app: r.reply.app})});
            const k = await rr.json().catch(() => ({}));
            if (!rr.ok) throw new Error(k.error && k.error.message || "HTTP " + rr.status);
            console.log(k.repeat ? againText(byMsg ? k.note : k.id, byMsg ? k.id : 0) : byMsg ? "#" + k.id + " done" + (k.note ? ", note #" + k.note + " delivered to " + k.app : "") : "note #" + k.id + " delivered to the bridge");
            return 0;
          } catch (err) {
            console.error("to-do #" + j.todo.id + " is added, but its reply was not sent: " + err.message + "\nsend it: " + (byMsg ? "--done " + r.reply.msg : "--say --app " + r.reply.app) + " " + JSON.stringify(text));
            return 1;
          }
        };
        if (todoCmd === "--todo-sync-file") console.log(r.body.source + " sync: " + ["added", "updated", "done", "reopened"].map(k => ((j[k] || []).length) + " " + k).join(", "));
        else if (todoCmd === "--todo-list") console.log(todosText(j.todos || [], {all: has("--all"), ready: has("--ready"), idle: has("--idle"), short: has("--short"), kind: has("--kind") ? flag("--kind", "") : ""}));
        else if (todoCmd === "--todo-add" && j.dup) { console.log("already #" + j.todo.id + ": " + j.todo.title + " (the same row was added " + "a moment ago; no twin made)"); process.exit(await sendReply()); }
        else if (todoCmd === "--todo-image") console.log("to-do #" + r.path.split("/")[3] + ": " + ((j.todo && j.todo.images) || []).length + " picture" + (((j.todo && j.todo.images) || []).length === 1 ? "" : "s") + " on the row");
        else if (todoCmd === "--todo-part") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.parts ? j.todo.parts.map(p => p.n + ". " + (p.done ? "done" : p.parked ? "parked" : p.agent ? (p.label || p.agent) + " on it" : "to do") + (p.change ? " (" + p.change + ")" : "") + ": " + p.title).join("; ") : "no parts"));
        else if (todoCmd === "--todo-start") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.work ? "started (agent " + j.todo.work.label + ")" : "not started"));
        else if (todoCmd === "--todo-add") { console.log("to-do #" + j.todo.id + " added: " + j.todo.title + waitsText(j.todo) + closesText(j.todo) + (j.todo.links && j.todo.links.length ? " · linked to change " + j.todo.links.map(l => l.change).join(", ") : "") + (j.todo.images && j.todo.images.length ? " · " + j.todo.images.length + " picture" + (j.todo.images.length > 1 ? "s" : "") : "") + (j.todo.done ? " · already done" + (j.todo.doneNote ? " (" + j.todo.doneNote + ")" : "") : "")); if (r.body.noDetail) console.error("warning: #" + j.todo.id + " has no detail; whoever opens it later sees only the title. Next time " + TODO_NO_DETAIL_MSG.replace(/ \(or.*$/, "") + "."); if (Array.isArray(j.unplaced)) console.error(unplacedLine(j.todo.id, j.unplaced)); process.exit(await sendReply()); }
        else if (todoCmd === "--todo-priority") console.log("to-do #" + r.path.split("/")[3] + ": " + ((j.todo && j.todo.priority) || "normal") + " priority");
        else if (todoCmd === "--todo-not-before") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.notBefore ? "not before " + notBeforeText(j.todo.notBefore) : "no start time" + (j.todo && j.todo.waits && j.todo.waits.length ? "" : " (ready)")));
        else if (todoCmd === "--todo-step" && !(j.todo && j.todo.repeat && (j.run || j.notDue))) { const t = j.todo || {}, st = t.stepState || [], k = r.body.step; console.log("to-do #" + r.path.split("/")[3] + " step " + k + "/" + st.length + ": " + (st[k - 1] && st[k - 1].done ? "ticked" : "not ticked") + " · " + st.filter(x => x.done).length + " of " + st.length + " ticked" + (t.done ? " · the to-do is done" : "")); }
        else if (todoCmd === "--todo-pass") { const t = j.todo || {}, y = t.yourStep; console.log("to-do #" + r.path.split("/")[3] + ": " + (t.turn === "you" ? "his move" + (y ? " (his step " + y.n + " of " + y.of + ": " + y.text + ")" : "") : "still " + (t.turn || "open"))); }
        else if (["--todo-every", "--todo-pause", "--todo-resume"].includes(todoCmd) || ((todoCmd === "--todo-done" || todoCmd === "--todo-step") && j.todo && j.todo.repeat && (j.run || j.notDue))) console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.repeat ? (j.run ? "run " + j.run.n + " recorded under Done (#" + j.run.id + ") · " : j.notDue ? "not due, nothing recorded · " : "") + "repeats " + todoRepeatText(j.todo.repeat) : "no longer repeats" + waitsText(j.todo))); // story #324
        else if (todoCmd === "--todo-group") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.group ? "in group \"" + j.todo.group + "\"" : "in no group"));
        else if (todoCmd === "--todo-title") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo ? j.todo.title : "renamed"));
        else if (todoCmd === "--todo-story") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.story ? "story " + j.todo.story : "no story"));
        else if (todoCmd === "--todo-order") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.order ? "step " + j.todo.order : "no step"));
        else if (todoCmd === "--todo-block" || todoCmd === "--todo-unblock") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.done ? "done" + (j.todo.doneNote ? " (" + j.todo.doneNote + ")" : "") : (waitsText(j.todo).slice(3) || "ready") + closesText(j.todo)));
        else if (todoCmd === "--todo-closes-on") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.done ? "done" + (j.todo.doneNote ? " (" + j.todo.doneNote + ")" : "") : (closesText(j.todo).slice(3) || "closes on nothing")));
        else if (todoCmd === "--question-close") console.log("to-do #" + r.path.split("/")[3] + ": " + (j.todo && j.todo.outcome || "closed") + (j.todo && j.todo.doneNote ? " (" + j.todo.doneNote + ")" : ""));
        else if (j.todo && j.todo.dismissedAt && (todoCmd === "--todo-done" || todoCmd === "--todo-dismiss")) console.log("to-do #" + r.path.split("/")[3] + ": dismissed, not done (it comes from its " + j.todo.source + "; hidden until the " + j.todo.source + " reports something new; --todo-undo " + r.path.split("/")[3] + " brings it back)");
        else if ((todoCmd === "--todo-later" || todoCmd === "--todo-now") && j.todo) console.log("to-do #" + j.todo.id + ": " + (j.todo.later ? "in Later (" + j.todo.later.tag.toLowerCase() + "; Claude does not start it there; --todo-now " + j.todo.id + " brings it back)" : "back in " + (j.todo.tab === "forClaude" ? "For Claude" : j.todo.tab === "open" ? "Later" : "For you")));
        else console.log("to-do #" + r.path.split("/")[3] + ": " + (todoCmd === "--todo-delete" ? "deleted" : j.todo && j.todo.done ? "done" : "open"));
        process.exit(0);
      })
      .catch(err => { console.error("could not reach the bridge's to-dos: " + err.message); process.exit(1); });
    return;
  }
  if (agentCmd) { // the Agents panel (#1503): the main session reports its subagents — see agentArgs
    let body; try { body = agentArgs(argv, agentCmd); } catch (err) { console.error(err.message); process.exit(2); }
    if (body.event === "image") { // each picture → POST /v1/images (the notes' store), then onto the row
      (async () => {
        for (const p of body.paths) {
          let buf; try { buf = fs.readFileSync(p); } catch (err) { throw new Error("cannot read " + p + ": " + err.message); }
          const up = await fetch(base() + "/v1/images", {method: "POST", headers: {...authHeaders(), "content-type": "application/octet-stream"}, body: buf});
          const u = await up.json().catch(() => ({}));
          if (!up.ok) throw new Error(p + ": " + (u.error && u.error.message || "HTTP " + up.status));
          const r = await fetch(base() + "/v1/agents", {method: "POST", headers: authHeaders(), body: JSON.stringify({id: body.id, event: "image", image: u.id})});
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status);
          console.log("agent " + j.agent.id + ": picture " + u.id + " (" + (j.agent.images || []).length + " on the row)");
        }
        process.exit(0);
      })().catch(err => { console.error("could not add the picture to agent " + body.id + ": " + err.message); process.exit(1); });
      return;
    }
    const session = String(process.env.CLAUDE_CODE_SESSION_ID || "");
    if (body.event === "start" && /^[\w.:-]{1,64}$/.test(session)) body.session = session; // only for the duplicate warning (#2009)
    (agentCmd === "--agent-done" ? repeatCheck(body.report || "", body.id || "") : Promise.resolve()).then(() => fetch(base() + "/v1/agents", {method: "POST", headers: authHeaders(), body: JSON.stringify(body)}))
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); if (j.dup) console.error(agentDupWarning(body.id, j.dup)); if (body.event === "done" && agentStepsWarning(j.agent)) console.error(agentStepsWarning(j.agent)); if (!j.agent && j.note) { console.log(j.note); process.exit(0); } console.log((body.self ? "your row (" + j.agent.label + "): " : "agent " + j.agent.id + ": ") + j.agent.state + (body.event === "msg" ? ", " + j.agent.messages.length + " messages" : body.event === "progress" ? ", " + body.done + (body.total ? " of " + body.total : "") : body.event === "step" || body.event === "steps" ? ", " + (j.agent.steps || []).filter(x => x.done).length + " of " + (j.agent.steps || []).length + " steps done" : "") + (body.self && j.note ? " (" + j.note + ")" : "")); process.exit(agentCmd === "--agent-done" ? await afterNote() : 0); })
      .catch(err => { console.error("could not report agent " + (body.id || body.worktree || "(--self)") + ": " + err.message); process.exit(1); });
    return;
  }
  if (is("--say")) { // a note for the chat client (and the chat session): post it to the running bridge and exit
    const text = String(P.pos.text || "").trim();
    repeatCheck(text).then(() => uploadImages()).then(images => fetch(base() + "/v1/inbox", {method: "POST", headers: authHeaders(), body: JSON.stringify({text, from: flag("--from", "terminal"), ...(has("--app") ? {app: flag("--app", "")} : {}), ...(images.length ? {images} : {}), ...(replyTo ? {replyTo} : {}), ...again})}))
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log(j.repeat ? againText(j.id) : "note #" + j.id + " delivered to the bridge" + (j.images ? " with " + j.images.length + " image" + (j.images.length > 1 ? "s" : "") : "")); process.exit(await afterNote()); })
      .catch(err => { console.error(/^note refused: /.test(err.message) ? err.message : "could not reach the bridge on port " + PORT + ": " + err.message); process.exit(1); }); // a refusal (todoRefRefusal, to-do #835) is the bridge's answer, not an outage
    return;
  }
  if (is("--ask")) { // to-do #242 (msg #384): checked here with the bridge's own rule, then POST /v1/questions
    const q = {text: String(P.pos.text || "").trim(), options: P.all("--option"), ...(has("--recommend") ? {recommended: flag("--recommend", "")} : {}), ...(has("--no-recommendation") ? {noRecommendation: flag("--no-recommendation", "")} : {}),
      ...(has("--default") ? {default: flag("--default", "")} : {}), ...(has("--expires") ? {expires: flag("--expires", "")} : {}), ...(has("--context") ? {context: flag("--context", "")} : {}),
      ...(has("--your-step") ? {yourStep: P.all("--your-step")} : {}), ...(has("--no-work") ? {noWork: P.all("--no-work")} : {}), ...(has("--title") ? {title: flag("--title", "")} : {})};
    const askRow = has("--todo") ? String(flag("--todo", "")).replace(/^#/, "") : "";
    if (has("--todo") && !(/^\d+$/.test(askRow) && +askRow > 0)) { console.error("--ask --todo takes a to-do number: --todo 450; nothing was sent"); process.exit(2); }
    try { questionNote(q); } catch (err) { console.error("--ask refused: " + err.message.replace(/^(yourStep|noWork|recommended|noRecommendation|options|default|expires|context|text|title)\b/, m => ({title: "--title", yourStep: "--your-step", noWork: "--no-work", recommended: "--recommend", noRecommendation: "--no-recommendation", options: "--option", default: "--default", expires: "--expires", context: "--context", text: "the question"})[m] || m) + "; nothing was sent"); process.exit(2); }
    if (!q.title || !String(q.title).trim()) { console.error("--ask refused: add --title \"<short job title>\": it names the follow-up row his answer makes (a title from his words reads as his answer echoed back, to-do #2469); nothing was sent"); process.exit(2); }
    uploadImages().then(images => fetch(base() + "/v1/questions", {method: "POST", headers: authHeaders(), body: JSON.stringify({...q, from: flag("--from", "terminal"), ...(has("--app") ? {app: flag("--app", "")} : {}), ...(images.length ? {images} : {}), ...(askRow ? {todo: +askRow} : {})})}))
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log("note #" + (j.note && j.note.id) + " delivered" + (j.todo ? "; to-do #" + j.todo.id + " [question] " + j.todo.title : "") + (j.waits ? "; to-do #" + j.waits + " now waits on the answer" : "")); process.exit(0); })
      .catch(err => { console.error("--ask not sent: " + err.message); process.exit(1); });
    return;
  }
  if (is("--peer-send")) { // a message to the other bridge's AI (README "Peer mailbox"):  --peer-send "text" [--to work] [--re n]
    const text = String(P.pos.text).trim(), re = +flag("--re", 0) || 0;
    fetch(base() + "/v1/peer/send", {method: "POST", headers: authHeaders(), body: JSON.stringify({text, ...(flag("--to", "") ? {to: flag("--to", "")} : {}), ...(re ? {re} : {})})})
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log("sent to " + j.to + (j.re ? " (reply to #" + j.re + ")" : "")); process.exit(0); })
      .catch(err => { console.error("peer message not sent: " + err.message); process.exit(1); });
    return;
  }
  if (is("--forward")) { // hand a message to another app's session: a terminal message tagged for --app, marked as forwarded from --from-app
    const text = String(P.pos.text).trim(), app = flag("--app", "");
    fetch(base() + "/v1/terminal", {method: "POST", headers: authHeaders(), body: JSON.stringify({text, app, fwd: flag("--from-app", DEFAULT_APP)})})
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log(j.ids ? "forwarded to " + j.apps.join(", ") + " (#" + j.ids.join(", #") + ")" : "message #" + j.id + " forwarded to " + app); process.exit(0); })
      .catch(err => { console.error("could not reach the bridge on port " + PORT + ": " + err.message); process.exit(1); });
    return;
  }
  const row = () => +String(P.pos.row).replace(/^#/, "");
  if (is("--done")) { // the AI answers terminal row n: the note lands in row n's OWN app, and the row is marked done:  --done 12 "text"
    const id = row(), text = String(P.pos.text || "").trim();
    if (!(id > 0)) { console.error("--done needs a row number: --done 12 \"text\""); process.exit(2); }
    repeatCheck(text).then(() => uploadImages()).then(images => fetch(base() + "/v1/terminal/done", {method: "POST", headers: authHeaders(), body: JSON.stringify({id, text, from: flag("--from", "terminal"), ...(images.length ? {images} : {}), ...(replyTo ? {replyTo} : {}), ...again})}))
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log((j.repeat ? againText(j.note, j.id) : "#" + j.id + " done") + (j.note && !j.repeat ? ", note #" + j.note + " delivered to " + j.app : "") + (j.story ? "; the Stories watcher posts the answer on " + j.story : "")); process.exit(await afterNote()); })
      .catch(err => { console.error(/^note refused: /.test(err.message) ? err.message + " Row #" + id + " is still open." : "could not finish #" + id + ": " + err.message); process.exit(1); });
    return;
  }
  if (is("--react")) { // the AI answers terminal row n with a tapback, no words (#1817): the row is done and his bubble shows it:  --react 12 ❤️  (👍 👎 ‼️ ❓; "" takes it off)
    const id = row(), emoji = String(P.pos.emoji || "").trim();
    if (!(id > 0)) { console.error("--react needs a row number and a reaction: --react 12 ❤️"); process.exit(2); }
    fetch(base() + "/v1/terminal/react", {method: "POST", headers: authHeaders(), body: JSON.stringify({id, emoji})})
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log("#" + j.id + (j.reaction ? " reacted " + j.reaction : " reaction removed")); process.exit(0); })
      .catch(err => { console.error("could not react to #" + id + ": " + err.message); process.exit(1); });
    return;
  }
  if (is("--read")) { // the AI saw terminal row n and it needs no answer: marks it read, sends no note (#1753):  --read 12. His own chat message needs --no-reply too (#1554): the bridge refuses it otherwise
    const id = row();
    if (!(id > 0)) { console.error("--read needs a row number: --read 12"); process.exit(2); }
    fetch(base() + "/v1/terminal/read", {method: "POST", headers: authHeaders(), body: JSON.stringify({id, ...(has("--no-reply") ? {noReply: true} : {})})})
      .then(async r => { const j = await r.json().catch(() => ({})); if (r.status === 409) { console.error("--read refused: " + (j.error && j.error.message || "HTTP 409")); process.exit(3); } if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log("#" + j.id + " read" + (j.noReply ? ", no reply (the chat's typing dots end)" : "")); process.exit(0); })
      .catch(err => { console.error("could not mark #" + id + " read: " + err.message); process.exit(1); });
    return;
  }
  if (is("--status") && !String(P.pos.text || "").trim() && !flag("--msg", "")) { // no text (to-do #277): read the bridge's state, the watcher's liveness first; clearing is --status-clear
    fetch(base() + "/health", {headers: authHeaders(), signal: AbortSignal.timeout(5000)})
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log(watcherLine(j.watcher)); process.exit(0); })
      .catch(err => { console.error("could not reach the bridge on port " + PORT + ": " + err.message); process.exit(1); });
    return;
  }
  if (is("--status") || is("--status-clear")) { // "what's running" — post it to the running bridge and exit, mirroring --say
    const text = is("--status-clear") ? "" : String(P.pos.text || "").trim();
    fetch(base() + "/v1/status", {method: "POST", headers: authHeaders(), body: JSON.stringify({text, ...(has("--app") ? {app: flag("--app", "")} : {}), ...(flag("--msg", "") ? {msg: +flag("--msg", "")} : {})})}) // --msg n: the app comes from terminal row n
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log(text ? "status set" : "status cleared"); process.exit(0); })
      .catch(err => { console.error("could not reach the bridge on port " + PORT + ": " + err.message); process.exit(1); });
    return;
  }
  if (is("--plan-reset")) { // "I reset it now": the week's plan counts from 0 from now to its end (--undo: take it back)
    fetch(base() + "/v1/pacing", {method: "POST", headers: authHeaders(), body: JSON.stringify({reset: !has("--undo")})})
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log(j.restartedAt ? restartWords({restartedAt: j.restartedAt, endsAt: j.endsAt, usedNow: j.usedNow || 0, now: Date.now()}) : "the reset is taken back"); process.exit(0); })
      .catch(err => { console.error("plan reset: " + err.message); process.exit(1); });
    return;
  }
  if (is("--plan-finish")) { // the week's use must be done by then, before the reset (--clear: the week's end counts again)
    const at = resetTime(P.pos.time);
    if (!has("--clear") && !Number.isFinite(at)) { console.error('--plan-finish needs a time before the week ends, or --clear: --plan-finish 2026-12-27T09:00'); process.exit(2); }
    fetch(base() + "/v1/pacing", {method: "POST", headers: authHeaders(), body: JSON.stringify({finishBy: has("--clear") ? null : at})})
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log((j.finishBy ? "finish by " + dayClock({ms: j.finishBy, now: Date.now()}) : "the week's end counts again" + (j.weekEnd ? ": " + dayClock({ms: j.weekEnd, now: Date.now()}) : "")) + (j.usedNow != null && j.evenNow != null ? `: ${Math.round(j.usedNow)}% used, ${Math.round(j.evenNow)}% would be even` : "")); process.exit(0); })
      .catch(err => { console.error("plan finish: " + err.message); process.exit(1); });
    return;
  }
  if (is("--install-ask") || is("--install-done") || is("--install-go") || is("--installs")) { // when a new version goes on a device (to-do #3300, bridge/installs.mjs)
    const what = is("--install-ask") ? "ask" : is("--install-done") ? "done" : is("--install-go") ? "go" : "", when = t => new Date(t).toLocaleString("en-US", {weekday: "short", hour: "numeric", minute: "2-digit"});
    const body = {app: P.pos.app || "", ...(has("--device") ? {device: flag("--device", "")} : {}), ...(has("--version") ? {version: flag("--version", "")} : {})};
    fetch(base() + "/v1/installs" + (what ? "/" + what : ""), {method: what ? "POST" : "GET", headers: authHeaders(), signal: AbortSignal.timeout(20000), ...(what ? {body: JSON.stringify(body)} : {})})
      .then(async r => {
        const j = await r.json().catch(() => ({}));
        if (r.status === 400) { console.error(j.error && j.error.message || "HTTP 400"); process.exit(2); }
        if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status);
        if (what === "ask") { console.log(installAskText(j, when)); process.exit(j.go ? 0 : WAIT_EXIT); }
        if (what === "done") { console.log("noted: " + j.app + " " + j.version + " is on " + j.device); process.exit(0); }
        if (what === "go") { console.log(j.told.length ? "may go on now: " + j.told.map(x => `${x.app} ${x.version} on ${x.device}`).join("; ") + ". Run each one's install script." : "nothing waits by that name. Run the install script first (it asks, and is put on the list), then this again."); process.exit(j.told.length ? 0 : 1); }
        console.log(has("--json") ? JSON.stringify(j, null, 1) : installsText(j, when)); process.exit(0);
      })
      .catch(err => { // a bridge that is down (or older) never stops an install
        if (what === "ask") { console.log("go: the bridge did not answer (" + err.message + ")"); process.exit(0); }
        console.error("could not reach the bridge's installs: " + err.message); process.exit(what === "done" ? 0 : 1);
      });
    return;
  }
  if (is("--deploy-in")) { // an install's heads-up: post it to the running bridge and exit, mirroring --status (--app names the app being installed)
    const inSec = +String(P.pos.seconds == null ? "15" : P.pos.seconds).replace(/^#/, "");
    fetchOnce(base() + "/v1/deploy", {method: "POST", headers: authHeaders(), body: JSON.stringify({inSec, ...(has("--app") ? {app: flag("--app", "")} : {})})})
      .then(async r => { const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error && j.error.message || "HTTP " + r.status); console.log("deploy warning: " + j.inSec + "s"); process.exit(0); })
      .catch(err => { console.error("could not reach the bridge on port " + PORT + ": " + err.message); process.exit(1); });
    return;
  }
  if (is("--deploy-wait")) { // blocks a build script's own relaunch step until the countdown has run out AND nobody has held it — polls, never pushes (--app: the same app as its --deploy-in)
    const giveUpAt = Date.now() + 60 * 60 * 1000, statusUrl = base() + "/v1/status" + (has("--app") ? "?app=" + encodeURIComponent(flag("--app", "")) : "");
    (async () => {
      for (;;) {
        let j;
        try { const r = await fetchOnce(statusUrl, {headers: authHeaders()}); j = await r.json(); }
        catch (err) { console.log("deploy-wait: bridge unreachable — going ahead"); process.exit(0); }
        const waiting = (j && j.deployInMs > 0) || !!(j && j.deployHold);
        if (!waiting) { console.log("deploy-wait: clear to install"); process.exit(0); }
        if (Date.now() > giveUpAt) { console.log("deploy-wait: gave up after 60 min (" + (j.deployHold ? "still held" : "still counting down") + ")"); process.exit(0); }
        await new Promise(r => setTimeout(r, 2000));
      }
    })();
    return;
  }
  // only the server's own form gets here (--serve, or server flags and no command): cliParse refused anything else, so a
  // mistyped command or one this build does not know never starts a second server on the real port
  if (!P.spec.serve) { console.error(cmd + ": no handler in this build; no server was started"); process.exit(2); }
  const opts = parseOpts(P.canon, profile);
  startBridge(opts, profile);
}

// parseOpts(argv, profile): the server's own flags/env (not the quick
// client commands above). `--repo` has no default of its own here — only
// what profile.repo supplies, or the flag/env, is used; missing both is a
// hard error.
function parseOpts(argv, profile) {
  const PORT = +(flag(argv, "--port", process.env.BRIDGE_PORT || LEGACY_PORT)); // the server itself: the launch agent names its port; LEGACY_PORT keeps the default profile's old start line working
  const HOST = flag(argv, "--host", process.env.BRIDGE_HOST || "127.0.0.1");
  const TOKEN = flag(argv, "--token", process.env.BRIDGE_TOKEN || "");
  const repoFlag = flag(argv, "--repo", profile.repo);
  if (!repoFlag) { console.error("bridge: --repo is required (pass --repo, or have the profile set one)"); process.exit(2); }
  const REPO = path.resolve(repoFlag);
  const stateDirName = profile.stateDirName || ".roundhouse-bridge";
  const DEFAULT_JOBS_DIR = path.join(os.homedir(), stateDirName, "jobs");
  const JOBS_DIR = flag(argv, "--jobs-dir", process.env.BRIDGE_JOBS || DEFAULT_JOBS_DIR);
  const KEEP_MS = Math.min(7 * 24, Math.max(1, +flag(argv, "--keep-hours", 24))) * 3600 * 1000;
  // sessions.json/inbox.json/status.json/terminal.json live beside the
  // default jobs/ dir; a custom --jobs-dir (a test's temp dir) keeps its
  // state INSIDE it, so two bridges never share state by accident.
  const STATE_DIR = flag(argv, "--state-dir", path.resolve(JOBS_DIR) === DEFAULT_JOBS_DIR ? path.dirname(JOBS_DIR) : path.join(JOBS_DIR, "state"));
  try { migrateState(STATE_DIR, {say: m => console.log("bridge: " + m)}); } catch (err) { if (err.code !== "STATE_IN_USE") throw err; console.error("bridge: " + err.message); process.exit(1); } // a state folder kept under its old name (tools/legacy.mjs) moves to the new one, once
  const webRaw = String(flag(argv, "--web", process.env.BRIDGE_WEB || profile.web || "open")).trim().toLowerCase();
  const WEB = webRaw === "open" ? "open" : "none"; // anything but exactly open locks: a typo must never leave the door open
  const WEB_NOTE = webRaw === "open" || webRaw === "none" ? "" : webRaw;
  const HOSTS = String(process.env.BRIDGE_HOSTS || "").split(",").map(x => x.trim().toLowerCase()).filter(Boolean);
  // The web board (bridge/board.mjs): on unless --board-page off / BRIDGE_BOARD=off / profile.board "off"; any value it
  // does not understand also means off (the lock's rule: a typo never opens anything).
  const boardRaw = String(flag(argv, "--board-page", process.env.BRIDGE_BOARD || profile.board || "on")).trim().toLowerCase();
  const BOARD = boardRaw === "on" ? "on" : "off", BOARD_NOTE = boardRaw === "on" || boardRaw === "off" ? "" : boardRaw;
  // The helper: read (the default when nothing is set), full, or off. off/no/none/0/false mean off, and so does any value
  // it does not understand (with a banner line, never an error at start: under launchd KeepAlive that is a crash loop).
  const claudeFlag = argv.indexOf("--claude") >= 0 && argv[argv.indexOf("--claude") + 1] !== undefined;
  const claudeRaw = has(argv, "--no-claude") ? "off" : String(flag(argv, "--claude", process.env.BRIDGE_CLAUDE || "read")).trim().toLowerCase();
  const CLAUDE_MODE = claudeRaw === "full" ? "full" : claudeRaw === "read" ? "read" : "off";
  const CLAUDE_NOTE = ["full", "read", "off", "no", "none", "0", "false"].includes(claudeRaw) ? "" : (claudeFlag ? "--claude " : "BRIDGE_CLAUDE=") + claudeRaw.slice(0, 40);
  const CLAUDE_BIN = process.env.CLAUDE_BIN || "claude";
  const CLAUDE_DEFAULT_MODEL = flag(argv, "--model", process.env.BRIDGE_MODEL || "opus");
  const compactAtRaw = +flag(argv, "--compact-at", process.env.BRIDGE_COMPACT_AT || 90000);
  const COMPACT_AT = Number.isFinite(compactAtRaw) && compactAtRaw >= 0 ? compactAtRaw : 90000;
  const upstreams = [];
  for (let i = 0; i < argv.length; i++) if (argv[i] === "--upstream" && argv[i + 1]) upstreams.push(parseUpstream(argv[++i], upstreams.length));
  for (const u of (process.env.BRIDGE_UPSTREAMS || "").split(",").map(s => s.trim()).filter(Boolean)) upstreams.push(parseUpstream(u, upstreams.length));
  // Keep the Mac awake while work runs (bridge/awake.mjs): --awake on|off, else BRIDGE_AWAKE, else profile.awake, else
  // off on a second Mac (hook.json says profile "generic") and on at home. A value it does not know: off.
  const awakeRaw = [flag(argv, "--awake", ""), process.env.BRIDGE_AWAKE, profile.awake].map(awakeSetting).find(v => v != null);
  let hookProfile = "home"; try { hookProfile = JSON.parse(fs.readFileSync(path.join(STATE_DIR, "hook.json"), "utf8")).profile || "home"; } catch (err) { if (err.code !== "ENOENT") hookProfile = "unreadable"; }
  // Board approvals with a Mac confirmation (bridge/macconfirm.mjs): --mac-confirm or BRIDGE_MAC_CONFIRM=1; off by default.
  // It and the phone relay's three settings below are resolved by bridge/settings.mjs: a flag, else <state>/settings.json
  // (what the board's or the app's Bridge settings saved), else the launch agent's env, else off.
  const SETTINGS = resolveSettings({flags: flagValues(argv), file: readSettingsFile(path.join(STATE_DIR, SETTINGS_FILE)).values, env: process.env});
  const MAC_CONFIRM = SETTINGS.macConfirm.value;
  const AGENT_SHOW_AFTER = SETTINGS.agentShowAfter.value; // seconds a new automatic agent row stays unlisted (to-do #517)
  // A native Mac notification when an agent finishes and no board tab will show it (bridge/notify.mjs): --mac-notify
  // on|off, else BRIDGE_MAC_NOTIFY, else profile.macNotify, else on (on a Mac). A value it does not know: the default.
  const notifyRaw = [flag(argv, "--mac-notify", ""), process.env.BRIDGE_MAC_NOTIFY, profile.macNotify].map(notifySetting).find(v => v != null);
  const MAC_NOTIFY = notifyRaw ? notifyRaw === "on" : process.platform === "darwin";
  // The board key is kept across restarts (bridge/board.mjs boardKeyAt); --rotate-board-key or BRIDGE_ROTATE_BOARD_KEY=1 makes a new one.
  const ROTATE_BOARD_KEY = rotateBoardKeySetting(has(argv, "--rotate-board-key"), process.env.BRIDGE_ROTATE_BOARD_KEY);
  // Phone approvals through an internet relay (bridge/phonerelay.mjs, docs/phone-approvals.md): --phone-relay on or
  // BRIDGE_PHONE_RELAY=on; off by default, and while off nothing about it runs. The relay: --phone-relay-url, else
  // BRIDGE_PHONE_RELAY_URL, else https://ntfy.sh.
  const PHONE_RELAY = SETTINGS.phoneRelay.value;
  const PHONE_RELAY_URL = SETTINGS.phoneRelayUrl.value;
  // The app's board over that relay (rpc; docs/phone-approvals.md): --phone-relay-board on or BRIDGE_PHONE_RELAY_BOARD=on,
  // and only with --phone-relay on. Off by default.
  const PHONE_RELAY_BOARD = SETTINGS.phoneRelayBoard.value;
  // ...and on, whatever the profile, when the app works through the relay (to-do #402): a Mac that sleeps while he is
  // out cannot answer from any network. An explicit off (flag, env, profile) still wins.
  const AWAKE = awakeRaw === "on" ? "on" : awakeRaw ? "off" : (hookProfile === "home" || (PHONE_RELAY && PHONE_RELAY_BOARD)) && process.platform === "darwin" ? "on" : "off";
  return {SETTING_FLAGS: flagValues(argv), PHONE_RELAY, PHONE_RELAY_URL, PHONE_RELAY_BOARD, PORT, HOST, TOKEN, REPO, JOBS_DIR, KEEP_MS, STATE_DIR, CLAUDE_MODE, CLAUDE_BIN, CLAUDE_DEFAULT_MODEL, COMPACT_AT, upstreams, WEB, WEB_NOTE, HOSTS, CLAUDE_NOTE, BOARD, BOARD_NOTE, AWAKE, MAC_CONFIRM, AGENT_SHOW_AFTER, MAC_NOTIFY, ROTATE_BOARD_KEY};
}

// startBridge(opts, profile): builds and starts the HTTP server. Returns
// the node:http Server (listening, or about to be — callers that need to
// know when it's up can watch its own "listening" event, or just read the
// console banner the way the CLI's callers always have).
export function startBridge(opts, profile) {
const {PORT, HOST, TOKEN, REPO, JOBS_DIR, KEEP_MS, STATE_DIR, CLAUDE_MODE, CLAUDE_BIN, CLAUDE_DEFAULT_MODEL, COMPACT_AT, upstreams} = opts;
const CLAUDE_NOTE = opts.CLAUDE_NOTE || "";
const TOKEN_SCOPE = String(opts.TOKEN_SCOPE || process.env.BRIDGE_TOKEN_SCOPE || "").trim().toLowerCase() === "remote" ? "remote" : "all"; // to-do #587; a typo never drops the token
const WEB = opts.WEB === "none" ? "none" : "open", WEB_NOTE = opts.WEB_NOTE || "", HOSTS = opts.HOSTS || []; // a caller that builds its own opts keeps today's open bridge
// The web board: the key is kept in <state-dir>/board-key (0600) and reused at every start, so an open board reconnects
// by itself (review S1 as revised by 2026-12-12 msg 262); --rotate-board-key makes a new one (open boards then show
// the Reload bar). profile.boardApp names the conversation (default chat, Roundhouse's); a bad one turns the board off.
const BOARD_APP_OF = boardAppOf(profile.boardApp);
const BOARD_ON = (opts.BOARD == null || opts.BOARD === "on") && !BOARD_APP_OF.error, BOARD_APP = BOARD_APP_OF.app || "chat";
const BOARD_NOTE = BOARD_APP_OF.error || (opts.BOARD_NOTE ? "did not understand --board-page/BRIDGE_BOARD " + String(opts.BOARD_NOTE).slice(0, 40) : "");
const BOARD_KEY_AT = BOARD_ON ? boardKeyAt(path.join(STATE_DIR, "board-key"), {rotate: !!opts.ROTATE_BOARD_KEY}) : {key: "", how: "", note: ""};
const BOARD_KEY = BOARD_KEY_AT.key, BOARD_DIR = new URL("./board/", import.meta.url).pathname, boardBuild = buildReader(path.join(new URL("./board/", import.meta.url).pathname, "SOURCE"), fs), boardSendOk = rateGate(), boardTickOk = rateGate(BOARD_TICKS_PER_MIN), boardAnswerOk = rateGate(BOARD_ANSWERS_PER_MIN), boardReactOk = rateGate(BOARD_REACTS_PER_MIN), boardShotOk = rateGate(BOARD_SHOTS_PER_MIN), boardFileOk = rateGate(FILES_PER_MIN), inboxReactOk = rateGate(INBOX_REACTS_PER_MIN);
// Board approvals (bridge/macconfirm.mjs): permission and blocked cards are decidable with no tailnet listener, and the
// board's Allow counts only after the bridge's own Mac dialog. Needs the board on. One dialog at a time.
agentYoungMsSet((opts.AGENT_SHOW_AFTER ?? 10) * 1000); // "Show new agents and jobs after" (to-do #517): live, bridgeSettingsSave sets it again
let MAC_CONFIRM = !!opts.MAC_CONFIRM && BOARD_ON; // let: the board's or the app's Bridge settings change it live (bridgeSettingsSave)
const CONFIRM_RUNNER = process.env.BRIDGE_MAC_CONFIRM_RUNNER || "", confirmOk = rateGate(CONFIRMS_PER_MIN);
let confirmOpen = null; // the ask id whose dialog is on screen
const SESSIONS_FILE = path.join(STATE_DIR, "sessions.json");
const INBOX_FILE = path.join(STATE_DIR, "inbox.json");
const STATUS_FILE = path.join(STATE_DIR, "status.json");
const AGENTS_FILE = path.join(STATE_DIR, "agents.json");
// Agent notices (bridge/notify.mjs, docs/plans/2026-12-11-agent-notify.md): one per finished top-level agent or new card.
// A board tab that can show notifications, or an app (x-nr-app), long-polls GET /v1/board/notices; while one does (or did in the last
// BOARD_NOTIFY_GRACE_MS) the notice goes to it, otherwise to the Mac's own notification (MAC_NOTIFY). Never both.
const MAC_NOTIFY = !!opts.MAC_NOTIFY, NOTIFY_RUNNER = process.env.BRIDGE_MAC_NOTIFY_RUNNER || "", macNotifyOk = rateGate(MAC_NOTIFIES_PER_MIN);
const BOARD_NOTIFY_GRACE_MS = +process.env.BRIDGE_BOARD_NOTIFY_GRACE_MS || 35000; // tests may shorten it
const NOTICE_ACK_MS = +process.env.BRIDGE_NOTICE_ACK_MS || 10000; // a board notice not fetched by then goes to the Mac (a frozen or closed tab)
const notices = [], noticeWaiters = new Set(), noticeBoot = crypto.randomBytes(6).toString("hex"); // boot: a tab's cursor from an older start is reset
let noticeLast = 0, noticeAcked = 0, boardNoticeAt = 0, boardTabAt = 0, notifySeen = null; // boardTabAt: a board tab (not an app) polled
// The one-time job cleanup at start (to-do #187, agentsJobsCleanup): jobs whose agent ended, or that ended once before and
// were listed again, stop claiming to run. Before the notify seed, so a restart never announces them.
try { const b0 = agentsLoad(AGENTS_FILE); if (b0.last || b0.agents.length || b0.young.length) { const ended = agentsJobsCleanup(b0, {archive: agentsArchiveRead(AGENTS_FILE)}); if (ended.length) { agentsSave(AGENTS_FILE, b0); for (const e of ended) console.log(`job cleanup: ended ${e.id} "${e.label}" (${e.why})`); } } } catch (err) { console.error("job cleanup: " + err.message); }
try { const b0 = agentsLoad(AGENTS_FILE); notifySeen = notifyChanges(null, [...(b0.agents || []), ...(b0.young || []).filter(a => a.state === "failed")]).seen; } catch (err) {} // seeded at start: a restart never replays
// A taker: a board tab (its key) or an app (x-nr-app: Roundhouse / the iPad post their own notification and ack it the
// same way, docs/plans/2026-12-11-app-parity.md), so the bridge never shows a second one on the Mac.
const boardNotifies = () => noticeWaiters.size > 0 || Date.now() - boardNoticeAt < BOARD_NOTIFY_GRACE_MS;
function notice(n) {
  if (boardNotifies()) {
    const no = ++noticeLast;
    notices.push({n: no, at: Date.now(), ...n});
    while (notices.length > NOTICES_MAX) notices.shift();
    for (const w of [...noticeWaiters]) w();
    console.log(`notice #${no} [${n.kind}] to the board: ${n.body.slice(0, 80)}`);
    setTimeout(() => { if (noticeAcked < no) { console.log(`notice #${no}: the board did not take it`); macNotice(n); } }, NOTICE_ACK_MS).unref(); // a tab that froze or closed: the Mac shows it
  } else macNotice(n);
}
function macNotice(n) {
  if (MAC_NOTIFY && macNotifyOk()) {
    runNotify(n.body, n.title, {runner: NOTIFY_RUNNER, url: noticeUrl("http://" + (HOST === "0.0.0.0" || HOST === "localhost" ? "127.0.0.1" : HOST) + ":" + PORT, n), log: s => console.error(s)});
    console.log(`notice [${n.kind}] to the Mac: ${n.body.slice(0, 80)}`);
  } else console.log(`notice [${n.kind}] not shown (${MAC_NOTIFY ? "more than " + MAC_NOTIFIES_PER_MIN + " a minute" : "no board tab, --mac-notify off"}): ${n.body.slice(0, 80)}`);
}
// Every save of agents.json goes through here: it notices the rows that just finished. A young row only for a failed
// spawn (a helper done inside its first minute is never listed: no noise).
function saveAgents(box) {
  agentsSave(AGENTS_FILE, box);
  try { const r = notifyChanges(notifySeen, [...(box.agents || []), ...(box.young || []).filter(a => a.state === "failed")]); notifySeen = r.seen; for (const a of r.fire) notice(agentNotice(a)); } catch (err) { console.error("notify: " + err.message); }
  cardPush(box);
  queueSoon(); // a worker that just left the Work column may free a slot (QUEUE READY)
  youngSoon(box);
}
// Story #392: one push when a Work card finishes (its last agent ended; bridge/cards.mjs holds the grouping rule). Seeded at
// start, so a restart never replays; the switch is the setting "Push when work finishes" (on by default).
let cardSeen = null; const cardPlaced = new Map();
function cardPush(box) {
  try {
    const todos = (todosLoad(TODOS_FILE).todos || []);
    const r = cardChanges(cardSeen, box.agents || [], todos, cardPlaced, (jiraLoad(JIRA_FILE) || {}).host); cardSeen = r.seen;
    if (!r.fire.length) return;
    const on = resolveSettings({flags: SETTING_FLAGS, file: readSettingsFile(SETTINGS_PATH).values, env: process.env}).pushWorkDone.value;
    const stories = (storiesLoad(STORIES_FILE) || {}).stories || [];
    for (const f of r.fire) console.log(`card ${f.card.key} ${f.outcome}: ${on ? "pushed" : "not pushed (Push when work finishes is off)"}`);
    if (apns.configured()) for (const p of cardPushes(r.fire, todos, stories, on)) apns.notifyCard(p, NOTE_PUSH_APPS).catch(err => console.error("APNs: " + err.message));
  } catch (err) { console.error("card push: " + err.message); }
}
// A young row is listed when its young time is up (to-do #517), not at the next minute's sweep: one timer, set for the
// earliest row due, sweeps and saves then (the save sets the next one).
let youngTimer = null, youngAt = 0;
function youngSoon(box) {
  const due = agentsYoungDue(box);
  if (due === null || (youngTimer && youngAt <= due)) return;
  if (youngTimer) clearTimeout(youngTimer);
  youngAt = due;
  youngTimer = setTimeout(() => {
    youngTimer = null;
    try { const b = agentsLoad(AGENTS_FILE); if (agentsSweep(b)) saveAgents(b); else youngSoon(b); } catch (err) { console.error("agents young: " + err.message); }
  }, Math.max(0, due - Date.now()) + 50);
  youngTimer.unref();
}
let queueTimer = null; // QUEUE READY (bridge/queue.mjs): one check shortly after agents.json changes, after the request's own to-do settle
function queueSoon() { if (queueTimer) return; queueTimer = setTimeout(() => { queueTimer = null; queueReadyCheck(null); }, envMs("BRIDGE_QUEUE_SOON_MS", 1500)); queueTimer.unref(); }
const APP_KEYS_FILE = path.join(STATE_DIR, "app-keys.json"); // the paired apps' keys (bridge/actor.mjs): hashes only
const TODOS_FILE = path.join(STATE_DIR, "todos.json"); // the To-do panel (#1856): bridge/todos.mjs
// to-do #766: the boards' "only what changed" logs (bridge/delta.mjs): keys, hashes and numbers, no rows. Saved at most
// every 30 s and when the bridge stops, so a board's cursor still answers after a restart.
const DELTAS_FILE = path.join(STATE_DIR, "board-deltas.json");
const boardDeltas = createDeltas({saved: (() => { try { return JSON.parse(fs.readFileSync(DELTAS_FILE, "utf8")); } catch { return null; } })()});
const boardDeltasSave = () => { if (!boardDeltas.dirty()) return; try { const tmp = DELTAS_FILE + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(boardDeltas.dump()), {mode: 0o600}); fs.renameSync(tmp, DELTAS_FILE); } catch { /* the next save tries again; a board whose cursor is lost loads whole */ } };
setInterval(boardDeltasSave, 30000).unref();
process.on("exit", boardDeltasSave);
const CHANGES_FILE = path.join(STATE_DIR, "changes.json"); // the Changes panel (#1977): bridge/changes.mjs. Absent until the first write
const WATCHERS_HISTORY = path.join(STATE_DIR, WATCHER_HISTORY_FILE); // to-do #710: each watcher's last passes (GET /v1/watchers/<id>)
const WATCHERS_FILE = path.join(STATE_DIR, "watchers-state.json"); // Watchers (bridge/watchers.mjs): each scheduled job's last pass. Absent until the first beat
const STORIES_FILE = path.join(STATE_DIR, "stories.json"); // the stories list: bridge/stories-store.mjs. Absent until the Stories watcher's first pass
const JIRA_FILE = path.join(STATE_DIR, "jira.json"); // the web board's Jira lane: bridge/jira.mjs. Absent until the poll's first Jira round
try { cardPush(agentsLoad(AGENTS_FILE)); } catch (err) {} // seeds the finished-card watch: a restart never replays
const STORIES_TALK_FILE = path.join(STATE_DIR, "stories-talk.json"); // the story comments already shown in chat, and Claude's answers still to post
const CHANGES_BODY_MAX = 1024 * 1024; // 100 rows with their comments
// The `changes` hint on GET /v1/todos: kept in memory so a to-do poll reads no extra file. Served while rows exist, or while
// the filters hide some and a poll reported within 7 days (#1998 review R4 and should-fix 4: the panel must not vanish with
// the way to see why; a bridge whose poll stopped goes back to today's screens). The bridge is the only writer; read once
// here, updated on every write, prune and sweep.
const changesHint = {last: 0, rows: 0, hidden: 0, checkedAt: 0, swept: 0};
const changesHintSet = b => { changesHint.last = b.last; changesHint.rows = b.changes.length; changesHint.hidden = changesHiddenCount(b); changesHint.checkedAt = b.checkedAt || 0; changesHint.swept = (b.swept || []).length; };
{ const b = changesLoad(CHANGES_FILE); if (b) changesHintSet(b); }
const CHANGES_HIDDEN_HINT_MS = 7 * 24 * 3600 * 1000;
const changesHintOn = () => changesHint.rows > 0 || (changesHint.hidden > 0 && Date.now() - changesHint.checkedAt < CHANGES_HIDDEN_HINT_MS);
const changeFiltersOk = rateGate(30); // POST /v1/changes/filters: 30 a minute (review R1)
const diffOk = rateGate(DIFF_PER_MIN); // GET /v1/diff (story #322): git runs per read
const changeFiltersDryOk = rateGate(60); // POST /v1/changes/filters/dry-run: 60 a minute (to-do #195)
const agentActs = [], AGENT_ACT_MAX = +process.env.BRIDGE_AGENT_ACT_MAX || 10, AGENT_ACT_WINDOW_MS = 60 * 1000; // pause/resume/stop requests in the last minute (BRIDGE_AGENT_ACT_MAX: tests only) // the Agents panel (#1503): bridge/agents.mjs
// One pause/resume/stop request may go on (the decision listener's and the board's Stop share the limit): false past AGENT_ACT_MAX a minute.
function agentActOk(now) {
  while (agentActs.length && now - agentActs[0] > AGENT_ACT_WINDOW_MS) agentActs.shift();
  if (agentActs.length >= AGENT_ACT_MAX) return false;
  agentActs.push(now);
  return true;
}
// A fresh request (agentsRequest) goes to the main session: saved, then one kind:"agent" row in the agent's own app queue
// (F4: the one AI's watcher reads every Worker app, an --app watcher only its own), printed as AGENT ACTION #n stop <id>.
function agentActQueue(box, a) {
  saveAgents(box);
  const owner = a.app && WORKERS.includes(appIdOf(a.app)) ? appIdOf(a.app) : DEFAULT_APP;
  const row = terminalAdd(`${a.pending} ${a.id}`, null, owner, null, {kind: "agent"});
  terminalNotify();
  console.log(`agent action #${row.id}: ${a.pending} ${a.id}`);
}
const agentAutos = [], AGENT_AUTO_MAX = +process.env.BRIDGE_AGENT_AUTO_MAX || 300; // automatic agent events in the last minute, one global bucket (review R3; BRIDGE_AGENT_AUTO_MAX: tests only)
let appState = null; // {composing, mic, t} — POST /v1/app-state from the client
const SHOTS_DIR = path.join(STATE_DIR, "shots"); // screenshots from a client's upload (POST /v1/shot): Claude reads them by path
const SHOT_MAX = 25 * 1024 * 1024;
const FILES_DIR = path.join(STATE_DIR, "files"); // story #277: his files from a phone or tablet (POST /v1/file): Claude reads them by path, as data
const IMAGES_DIR = path.join(STATE_DIR, "images"); // pictures the AI sends (POST /v1/images), served by GET /v1/images/<id>
const IMAGE_SIDE = 2048; // long edge after the upload's downscale
const IMAGE_ID = /^img_[a-z0-9]{6,40}$/;
// ?thumb=1 on GET /v1/shots/<name> and /v1/images/<id> (to-do #321): a JPEG at most THUMB_SIDE on the long edge, made
// once by sips (macOS) into <state>/thumbs (not shots/, which Claude reads) and kept while the picture is unchanged. The
// app asks for it through the phone relay, where every 1.8 KB is one relay message. A picture already small, a thumbnail
// no smaller, or no sips (not macOS): the picture itself. BRIDGE_THUMB_MIN: tests only.
const THUMBS_DIR = path.join(STATE_DIR, "thumbs"), THUMB_SIDE = 1024, THUMB_QUALITY = 50, THUMB_MIN = +process.env.BRIDGE_THUMB_MIN || 96 * 1024;
const execFileAsync = promisify(execFile);
// ?thumb=2 (story #592): a small one for the board's Pictures grid, at most TILE_SIDE.
const TILE_SIDE = 400, TILE_QUALITY = 60, TILE_MIN = 24 * 1024;
async function thumbOf(f, tile = false) {
  const side = tile ? TILE_SIDE : THUMB_SIDE;
  let st; try { st = fs.statSync(f); } catch { return f; }
  if (st.size <= (tile ? TILE_MIN : THUMB_MIN)) return f;
  const t = path.join(THUMBS_DIR, path.basename(f).replace(/\.(png|jpg)$/, "") + ".t" + side + ".jpg");
  try { if (fs.statSync(t).mtimeMs >= st.mtimeMs) return fs.statSync(t).size < st.size ? t : f; } catch { /* not made yet */ }
  const tmp = t + "." + process.pid + "." + crypto.randomBytes(4).toString("hex") + ".tmp.jpg";
  try {
    fs.mkdirSync(THUMBS_DIR, {recursive: true});
    await execFileAsync("sips", ["-Z", String(side), "-s", "format", "jpeg", "-s", "formatOptions", String(tile ? TILE_QUALITY : THUMB_QUALITY), f, "--out", tmp], {timeout: 20000});
    const b = fs.readFileSync(tmp);
    if (b[0] !== 0xFF || b[1] !== 0xD8) throw new Error("not a JPEG");
    fs.renameSync(tmp, t);
    return b.length < st.size ? t : f;
  } catch { try { fs.rmSync(tmp, {force: true}); } catch { /* gone */ } return f; }
}
async function sendPicture(req, res, url, f) { // one stored picture, or its thumbnail (?thumb=1, or 2 for a small one)
  const th = url.searchParams.get("thumb"), g = th === "1" || th === "2" ? await thumbOf(f, th === "2") : f;
  cors(res);
  res.writeHead(200, {"content-type": g.endsWith(".png") ? "image/png" : "image/jpeg", "content-length": fs.statSync(g).size, "cache-control": req.board ? "no-store" : "private, max-age=31536000, immutable", ...(req.board ? {"x-content-type-options": "nosniff"} : {})}); // the board's keyed answers are never cached
  return fs.createReadStream(g).pipe(res);
}
// off-device backups: one folder per key (/ -> __), newest 300 kept +
// anything younger than 7 days past that — see POST /v1/backup
const BACKUPS_DIR = path.join(STATE_DIR, "backups");
const BACKUP_MAX = 20 * 1024 * 1024;
// performance takes (an app's recorded run: audio + JSON sidecar), PUT one file at a time: takes/<app>/<id>/<name>. Never pruned.
const TAKES_DIR = path.join(STATE_DIR, "takes");
const TAKE_MAX = 300 * 1024 * 1024;
const TAKE_NAMES = ["audio.m4a", "take.json", "usage.json"];
const TAKE_REPLACEABLE = ["usage.json"]; // the app's daily control-use counts (#602): each upload replaces the last
const TAKE_SEG = /^[\w.-]{1,80}$/;
const TURN_MS = 20 * 60 * 1000;
const READ_TOOLS = ["Read", "Glob", "Grep", "WebFetch", "WebSearch"]; // every claude child the bridge starts gets exactly these (#644): the one AI in the terminal is the only writer
// A long-lived login token the user stored with tools/keeper-token.sh (#1855: his login could expire while he is away):
// login keychain item roundhouse-claude-oauth (else the old name, used as it is), read through /usr/bin/security (the item trusts it, so no prompt), cached
// 10 min, never logged. BRIDGE_KEYCHAIN_TOKEN=off skips it (tests). Absent → the children use the normal login.
let keychainTok = {at: 0, v: ""};
function keychainToken() {
  if (process.env.BRIDGE_KEYCHAIN_TOKEN === "off" || process.platform !== "darwin") return "";
  if (Date.now() - keychainTok.at > 10 * 60000) {
    let v = "";
    const read = service => { try { const r = spawnSync("/usr/bin/security", ["find-generic-password", "-s", service, "-w"], {timeout: 3000, stdio: ["ignore", "pipe", "ignore"]}); return r.status === 0 ? String(r.stdout).trim() : ""; } catch (err) { return ""; } };
    v = read(TOKEN_SERVICE);
    if (!v) { v = read(LEGACY_TOKEN_SERVICE); if (v) sayOnce(STATE_DIR, "keychain", `bridge: using the keychain item ${LEGACY_TOKEN_SERVICE} (the old name); run sh tools/keeper-token.sh to store the token as ${TOKEN_SERVICE}`); }
    keychainTok = {at: Date.now(), v};
  }
  return keychainTok.v;
}
// Every Claude child's env (to-do #2228, bridge/claude-profile.mjs): this bridge's profile as CLAUDE_CONFIG_DIR; throws
// ClaudeProfileError when none is set and the Mac has more than one profile (never the default profile's login by guess).
const childEnv = () => { const tok = sharedLoginUnsafe() ? "" : keychainToken(); return claudeChildEnv({...process.env, CLAUDECODE: "", NR_BRIDGE_CHILD: "1", ...(tok ? {CLAUDE_CODE_OAUTH_TOKEN: tok} : {})}, {env: process.env, stateDir: STATE_DIR}); }; // the hooks (Phase 2) skip a session that carries NR_BRIDGE_CHILD
// A lean chat's Claude runs without this Mac's coding setup: --safe-mode drops CLAUDE.md, plugins, hooks and MCP servers
// (never --bare, which would also drop the login); auto-memory (MEMORY.md) is switched off by setting and env; and a NEW
// one starts at the newest inbox note (no Worker backlog; later notes still reach it). Which chats are lean is an
// add-on's to say (docs/add-ons.md "Chats": chatKind(key) → {lean, sys}; its sys then replaces profile.sys.read); with
// no such add-on none is. Front Desk, quick answers and route judges keep the full setup.
const LEAN_CHAT_ARGS = ["--safe-mode", "--settings", '{"autoMemoryEnabled":false}'];
const leanChatEnv = () => ({...childEnv(), CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1"});
const MODEL_CLAUDE = "claude-code";
const CLAUDE_MODELS = ["opus", "sonnet", "haiku", "fable"];
const AUTO_UPSTREAMS = [{name: "lmstudio", url: "http://localhost:1234"}, {name: "ollama", url: "http://localhost:11434"}];

let claudeOk = false;
if (CLAUDE_MODE !== "off") {
  let env = process.env; try { env = childEnv(); } catch { env = process.env; } // --version uses no login; a refused profile is told per turn
  try { claudeOk = spawnSync(CLAUDE_BIN, ["--version"], {timeout: 8000, stdio: "pipe", env}).status === 0; } catch (err) { claudeOk = false; }
}

// ---------------------------------------------------------------- prompts
function toolInstructions(tools) {
  if (!tools || !tools.length) return "";
  const list = tools.map(t => { const f = t.function || {}; return `- ${f.name}: ${f.description || ""}\n  schema: ${JSON.stringify(f.parameters || {})}`; }).join("\n");
  return `\n\nAPP TOOLS. The app can run these for you (it, not you, has the open item and the user's device):\n${list}\nTo call one, make your ENTIRE reply exactly one line of JSON and nothing else:\n{"tool_call":{"name":"<name>","arguments":{...}}}\nThe app runs it and sends the result back as a message beginning "TOOL RESULT"; then answer the user in words. Call at most one tool per reply. Follow each tool's own rule about when it may be used.`;
}
function flatten(messages) { // OpenAI messages → one prompt; the system message travels separately
  let system = "";
  const lines = [];
  for (const m of messages || []) {
    const c = typeof m.content === "string" ? m.content : Array.isArray(m.content) ? m.content.map(p => p.text || "").join("") : "";
    if (m.role === "system") { system += (system ? "\n\n" : "") + c; continue; }
    if (m.role === "tool") { lines.push(`TOOL RESULT (${m.tool_call_id || "call"}):\n${c}`); continue; }
    if (m.role === "assistant") {
      for (const tc of m.tool_calls || []) lines.push(`ASSISTANT (tool call): ${JSON.stringify({tool_call: {name: tc.function && tc.function.name, arguments: safeJSON(tc.function && tc.function.arguments)}})}`);
      if (c) lines.push(`ASSISTANT: ${c}`);
      continue;
    }
    lines.push(`USER: ${c}`);
  }
  return {system, prompt: lines.join("\n\n") + "\n\nASSISTANT:"};
}
function flattenTail(messages) { // a resumed session: only what came after the LAST assistant message of ANY kind (stopping at the last assistant WITHOUT tool_calls would mean a mid-tool-round turn — whose last assistant message HAS tool_calls — falls back to an earlier turn's boundary and re-sends the whole context user message every round)
  const list = messages || [];
  let from = 0;
  for (let i = list.length - 1; i >= 0; i--) if (list[i].role === "assistant") { from = i + 1; break; }
  return flatten(list.filter((m, i) => m.role === "system" || i >= from));
}
function safeJSON(s) { try { return JSON.parse(s || "{}"); } catch (err) { return {}; } }
// A tool call the model never finished is not handed to the app, whose user would get half of it as if it were all: the
// reply ends as an error with these words, which every client shows as a plain line (no new format, so older apps too).
// The apps' package has the same words (swift BridgeEvent.cutOffWords, declinedWords; tests/tool-call-cut.test.mjs).
const CUT_OFF_WORDS = "The reply was cut off before it was complete, so nothing was done with it. Ask again.";
const DECLINED_WORDS = "The model declined to answer that.";
const EFFORTS = ["low", "medium", "high"]; // what a request's `effort` may say
const STOP_WHOLE = new Set(["end_turn", "stop_sequence", "tool_use"]); // the stop reasons of a message the model finished
// `mend`: the model is known to have finished, so a missing or extra bracket is its own slip. Without that a missing bracket
// may be a cut (between two items of a list, say), and closing it would pass the first half off as the whole.
function parseToolCall(text, mend) { // the whole reply is one JSON line → a tool call; anything else is prose
  const t = (text || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  if (!t.startsWith("{") || !t.includes("tool_call")) return null;
  for (const cand of [t, firstJSONObject(t), ...(mend ? [closeJSON(t)] : [])]) {
    try { const j = JSON.parse(cand); if (j && j.tool_call && j.tool_call.name) return {name: String(j.tool_call.name), arguments: j.tool_call.arguments || {}}; } catch (err) { /* prose */ }
  }
  return null;
}
// a call, or the start of one ('{"tool_c'), whole or not
function looksLikeToolCall(text) {
  const t = (text || "").trim().replace(/^```(?:json)?\s*/, "").replace(/\s+/g, ""), head = '{"tool_call"';
  return !!t && (t.startsWith(head) || head.startsWith(t));
}
// Reads the text of a call that is still being written. Each look at the text so far (it only grows) answers
// {name, piece}, the arguments written since the last look, or null. Only the usual shape is read, name before arguments;
// a call written otherwise has no pieces and arrives whole at the end, as every call did before.
const CALL_HEAD = /^\s*(?:```(?:json)?\s*)?\{\s*"tool_call"\s*:\s*\{\s*"name"\s*:\s*("(?:[^"\\]|\\.)+")\s*,\s*"arguments"\s*:\s*(?=\{)/;
function callReader() {
  let name = "", at = -1, depth = 0, inStr = false, esc = false, over = false;
  return text => {
    if (over) return null;
    if (at < 0) {
      const m = text.match(CALL_HEAD); if (!m) return null;
      try { name = JSON.parse(m[1]); } catch (err) { over = true; return null; }
      at = m[0].length;
    }
    const from = at;
    for (; at < text.length && !over; at++) {
      const ch = text[at];
      if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true;
      else if (ch === "{" || ch === "[") depth++;
      else if ((ch === "}" || ch === "]") && --depth === 0) over = true;
    }
    return at > from ? {name, piece: text.slice(from, at)} : null;
  };
}
// a long tool call (a large write) can come back one "}" short and fall
// through as prose — the client showed raw JSON and ran nothing. Close
// whatever brackets are still open (outside strings), in order.
// a model can write the call right and then trail junk after it (the user,
// 2026-10-05: "</parameter></invoke>" after a write_notes call) — the first
// balanced object is the call; whatever follows it is ignored
function firstJSONObject(t) {
  let depth = 0, inStr = false, esc = false;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (inStr) { if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return t.slice(0, i + 1);
  }
  return null;
}
// One "}" too MANY breaks it the same way (2026-10-11: a write_notes with a
// replace came back "…}}}]}}}" — a "}" where the "]" was open). A closer that
// doesn't match the bracket open there is dropped; the JSON.parse after it
// still decides whether what's left is a call.
function closeJSON(t) {
  const open = []; let inStr = false, esc = false, out = "";
  for (const ch of t) {
    if (inStr) { out += ch; if (esc) esc = false; else if (ch === "\\") esc = true; else if (ch === '"') inStr = false; continue; }
    if (ch === '"') inStr = true;
    else if (ch === "{" || ch === "[") open.push(ch === "{" ? "}" : "]");
    else if (ch === "}" || ch === "]") { if (open[open.length - 1] !== ch) continue; open.pop(); }
    out += ch;
  }
  return inStr ? t : out + open.reverse().join("");
}

// ---------------------------------------------------------------- models
async function fetchJSON(url, opts, ms) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), ms || 4000);
  try { const r = await fetch(url, {...opts, signal: ctl.signal}); if (!r.ok) throw new Error("HTTP " + r.status); return await r.json(); }
  finally { clearTimeout(t); }
}
async function listModels() { // {models: [{id, owned_by}], route: Map id → {upstream, id}}
  const models = [], route = new Map();
  if (claudeOk) {
    models.push({id: MODEL_CLAUDE, object: "model", owned_by: "claude-code (read-only, " + CLAUDE_DEFAULT_MODEL + ")"}); route.set(MODEL_CLAUDE, {claude: true, model: CLAUDE_DEFAULT_MODEL});
    for (const m of CLAUDE_MODELS) { const id = MODEL_CLAUDE + "-" + m; models.push({id, object: "model", owned_by: "claude-code (read-only, " + m + ")"}); route.set(id, {claude: true, model: m}); }
  }
  const list = upstreams.length ? upstreams : AUTO_UPSTREAMS;
  await Promise.all(list.map(async u => {
    let ids = [];
    try { ids = ((await fetchJSON(u.url + "/v1/models", {}, 3000)).data || []).map(m => m.id).filter(Boolean); } catch (err) { return; } // not running: not listed
    for (const id of ids) {
      const exposed = route.has(id) ? u.name + "/" + id : id;
      models.push({id: exposed, object: "model", owned_by: u.name});
      route.set(exposed, {upstream: u, id});
    }
  }));
  return {models, route};
}

// ---------------------------------------------------------------- jobs
// A job collects OpenAI chunk deltas; listeners get them live or replayed.
const jobs = new Map();
fs.mkdirSync(JOBS_DIR, {recursive: true});
function jobFile(id) { return path.join(JOBS_DIR, id.replace(/[^\w.-]/g, "_") + ".json"); }
// A running job is on disk from the start: a restart used to forget it,
// and the client then read "no such job" — the same words as a question
// that never arrived. Now the restart marks it, and the client can say
// which happened.
const RESTART_MSG = "the bridge restarted while this reply was cooking — ask again";
function jobWrite(job) { try { fs.writeFileSync(jobFile(job.id), JSON.stringify({id: job.id, model: job.model, status: job.status, text: job.text, notes: (job.notes || []).slice(-5), error: job.error, result: job.result, started: job.started, ended: job.ended, fetched: job.fetched || 0})); } catch (e) { /* disk is best-effort */ } }
function jobStale(j) { if (j && j.status === "running") { j.status = "error"; j.error = RESTART_MSG; j.ended = Date.now(); return true; } return false; }
try { for (const f of fs.readdirSync(JOBS_DIR)) { const p = path.join(JOBS_DIR, f); try { const j = JSON.parse(fs.readFileSync(p, "utf8")); if (jobStale(j)) fs.writeFileSync(p, JSON.stringify(j)); } catch (err) { /* skip */ } } } catch (err) { /* no dir */ }
function newJob(id, model) {
  const job = {id, model, status: "running", chunks: [], text: "", toolCalls: [], notes: [], error: null, result: null, started: Date.now(), ended: 0, fetched: 0, child: null, killed: false, subs: new Set()};
  jobs.set(id, job);
  jobWrite(job);
  return job;
}
function jobPush(job, delta, finish) { // one OpenAI delta; aggregate text and tool calls as we go
  const chunk = {delta, finish: finish || null};
  job.chunks.push(chunk);
  if (typeof delta.content === "string") job.text += delta.content;
  if (Array.isArray(delta.tool_calls)) for (const t of delta.tool_calls) {
    const i = t.index || 0; const slot = job.toolCalls[i] || (job.toolCalls[i] = {id: "", name: "", args: ""});
    if (t.id) slot.id = t.id; if (t.function && t.function.name) slot.name += t.function.name; if (t.function && typeof t.function.arguments === "string") slot.args += t.function.arguments;
  }
  if (typeof delta.reasoning_content === "string") job.notes.push(delta.reasoning_content.trim());
  for (const s of job.subs) { try { s({type: "chunk", chunk}); } catch (err) { /* gone */ } }
}
// The next piece of a call still being written: a chunk of its own beside the closing `tool_calls`, and in the job for the
// clients that read it over the relay.
function jobPiece(job, index, id, name, piece) {
  const list = job.growing || (job.growing = []);
  let g = list.find(x => x.index === index); if (!g) list.push(g = {index, id: "", name: "", arguments: ""});
  if (id) g.id = id; if (name) g.name = name; g.arguments += piece;
  if (piece) jobPush(job, {tool_call_piece: {index, id: g.id, name: g.name, arguments: piece}});
}
function jobEnd(job, err) {
  if (job.status !== "running") return;
  job.ended = Date.now();
  if (err) { job.status = "error"; job.error = String(err.message || err); }
  else {
    job.status = "done";
    const calls = job.toolCalls.filter(t => t && t.name).map((t, i) => ({id: t.id || "call_" + job.id + "_" + i, type: "function", function: {name: t.name, arguments: t.args || "{}"}}));
    job.result = calls.length ? {tool_calls: calls} : {content: job.text};
  }
  if (job.route && !job.killed) routeEnd(job);
  if (job.desk && !job.killed) { // a Front Desk one-off: the bridge writes the answer into the thread, so it lands even if the app went to the background
    const text = job.status === "error" ? "\u26a0 one-off failed: " + job.error : String(job.text || "").trim();
    if (text && job.quick) { // an offline quick answer (#644): into the row's OWN app as a terminal note, so old and new builds both show it in the Worker tab
      const note = inboxAdd(job.status === "error" ? "Quick answer failed: " + job.error : (job.alone ? "" : "Quick answer, read-only (Claude isn't running on the Mac): ") + text, "terminal", job.app, {auto: true, quick: true, replyTo: rowReply({id: job.desk})});
      terminalMark(job.desk, {answered: note.id});
    } else if (text) { const note = inboxAdd(text, "one-off", FRONT_DESK); terminalMark(job.desk, {answered: note.id}); }
  }
  for (const s of job.subs) { try { s({type: "end"}); } catch (e) { /* gone */ } }
  job.subs.clear();
  jobWrite(job);
  job.child = null;
}
function loadJob(id) { // finished jobs outlive a restart
  if (jobs.has(id)) return jobs.get(id);
  try { const j = JSON.parse(fs.readFileSync(jobFile(id), "utf8")); if (jobStale(j)) fs.writeFileSync(jobFile(id), JSON.stringify(j)); j.chunks = []; j.subs = new Set(); j.toolCalls = []; jobs.set(id, j); return j; } catch (err) { return null; }
}
function markFetched(job) { if (job.status !== "running" && !job.fetched) { job.fetched = Date.now(); try { const f = jobFile(job.id); const j = JSON.parse(fs.readFileSync(f, "utf8")); j.fetched = job.fetched; fs.writeFileSync(f, JSON.stringify(j)); } catch (err) { /* fine */ } } }
function sweep() { // fetched + keep, or 7 days unfetched
  const now = Date.now();
  for (const [id, j] of jobs) if (j.status !== "running" && ((j.fetched && now - j.fetched > KEEP_MS) || now - j.ended > 7 * 86400e3)) { jobs.delete(id); try { fs.unlinkSync(jobFile(id)); } catch (err) { /* gone */ } }
  try { for (const f of fs.readdirSync(JOBS_DIR)) { const p = path.join(JOBS_DIR, f); try { const j = JSON.parse(fs.readFileSync(p, "utf8")); if (j.status === "running") continue; if ((j.fetched && now - j.fetched > KEEP_MS) || now - (j.ended || 0) > 7 * 86400e3) fs.unlinkSync(p); } catch (err) { /* skip */ } } } catch (err) { /* no dir */ }
}
setInterval(sweep, 10 * 60 * 1000).unref();
const jobView = j => ({id: j.id, model: j.model, status: j.status, text: j.text, notes: (j.notes || []).slice(-3), error: j.error, result: j.result, started: j.started, ended: j.ended, ...(j.status === "running" && j.growing ? {growing: j.growing} : {})});

// ---------------------------------------------------------------- sessions + inbox
function readJSON(file, dflt) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (err) { return dflt; } }
function writeJSON(file, v) { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, JSON.stringify(v, null, 1)); }
function sanitizeSongKey(raw) { return String(raw || "").replace(/[^\w./:@ -]/g, "_").trim().slice(0, 160); } // the one rule for what a session key looks like — shared by the chat path (x-nr-song) and the /v1/sessions/:key path, so the same chat always lands on the same row
function songKeyOf(req, body) { // the request's x-nr-song, else a "song:" line of its own context block, else one shared session
  const h = sanitizeSongKey(req.headers["x-nr-song"]);
  if (h) return h;
  for (const m of body.messages || []) { const c = typeof m.content === "string" ? m.content : ""; const mm = c.match(/^song: (.+?)(?: \(album| —|$)/m); if (mm) return mm[1].trim(); }
  return "default";
}
// Usage: tokensIn/tokensOut/cacheRead/cacheCreate/costUsd accumulate across
// every turn (runClaude reads them from the stream's "result" event); GET
// /v1/sessions/:key sums them for a client's per-tab line. lastCompact
// holds the most recent compaction's exact before/after (compact_boundary's
// own numbers, not our running sum).
function sessionFor(key) {
  const all = readJSON(SESSIONS_FILE, {});
  // a row with no id has nothing to --resume: every turn failed at once
  // (a Compact wrote its usage into a row a concurrent write had dropped).
  // Start a fresh session, keep the rest.
  if (!all[key] || !all[key].id) {
    all[key] = {tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheCreate: 0, costUsd: 0, lastCompact: null, lastCumCost: null, ring: [], ...(all[key] || {}),
                id: crypto.randomUUID(), turns: 0, noteSeen: (all[key] && all[key].noteSeen) || 0, started: Date.now()};
    writeJSON(SESSIONS_FILE, all);
  }
  return all[key];
}
function sessionUpdate(key, patch) { const all = readJSON(SESSIONS_FILE, {}); all[key] = {...(all[key] || {}), ...patch, last: Date.now()}; writeJSON(SESSIONS_FILE, all); return all[key]; }
function peekSession(key) { const all = readJSON(SESSIONS_FILE, {}); return all[key] || null; } // read-only: never creates a row (unlike sessionFor) — for the epoch header, which must not start a session just by being asked about one
// One in-flight compact per chat at a time. Keyed by songKey → a promise
// that resolves (never rejects) once that compact is done, success or
// failure. startAutoCompact() is a no-op while one is already running for
// the key (two compacts never overlap); runClaude checks this map before
// spawning Claude Code and waits for it rather than racing the same
// --resume session id.
const compacting = new Map();
function startAutoCompact(key, model, ctxTokens) {
  if (compacting.has(key)) return; // already compacting this chat — defensive; normally only one turn at a time triggers it
  const before = sessionFor(key);
  if (!before || !before.id) return; // nothing to compact
  const p = (async () => {
    try {
      const r = await runCompact(before.id, model, key);
      const totalCost = typeof r.cost === "number" ? r.cost : null;
      // the delta logic, not /compact's own raw total_cost_usd (also a running total)
      const costDelta = totalCost == null ? 0 : (before.lastCumCost == null || totalCost < before.lastCumCost) ? totalCost : totalCost - before.lastCumCost;
      sessionUpdate(key, {
        id: before.id, turns: 1, tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheCreate: 0,
        costUsd: (before.costUsd || 0) + costDelta,
        lastCumCost: totalCost != null ? totalCost : (before.lastCumCost != null ? before.lastCumCost : null),
        lastCompact: {at: Date.now(), preTokens: r.preTokens, postTokens: r.postTokens, cost: costDelta},
      });
      console.log(`auto-compact ${key}: ctxTokens ${ctxTokens} > ${COMPACT_AT} → ${r.preTokens} -> ${r.postTokens} tokens (+$${costDelta.toFixed(4)})`);
    } catch (err) {
      console.log(`auto-compact ${key} failed: ${String((err && err.message) || err).slice(0, 200)}`);
    } finally {
      compacting.delete(key);
    }
  })();
  compacting.set(key, p);
}
// opts.ring adds the per-session ring of the last 50 turns ({t, gapS, in,
// out, cacheRead, cacheCreate, ctxTokens, apiCalls, parts} — see
// runClaude) for GET /v1/sessions/:key?turns=1; left off by default so the
// plain usage shape (turns/tokens/cost/lastCompact) is unchanged for
// existing callers.
function sessionUsageView(s, viewOpts) { // {turns, tokens, cost} — s may be undefined (never asked anything yet)
  const ring = viewOpts && viewOpts.ring;
  if (!s) return ring ? {turns: 0, tokens: 0, cost: 0, lastCompact: null, ring: []} : {turns: 0, tokens: 0, cost: 0, lastCompact: null};
  const tokens = (s.tokensIn || 0) + (s.tokensOut || 0) + (s.cacheRead || 0) + (s.cacheCreate || 0);
  const view = {turns: s.turns || 0, tokens, cost: Math.round((s.costUsd || 0) * 10000) / 10000, lastCompact: s.lastCompact || null};
  if (ring) view.ring = s.ring || [];
  return view;
}
// Plan-quota %: every turn's stream-json ALREADY carries a top-level
// rate_limit_event — no extra "/usage" call needed — {rate_limit_info:
// {unifiedWindows:{five_hour:{utilization,resetsAt},
// seven_day:{utilization,resetsAt}}}}. Bridge-wide (one Claude Code
// account), not per-chat: kept as the last one seen, surfaced on GET
// /v1/status. deployInMs: a build is about to relaunch the client app
// (--deploy-in N, from a build script just before it installs): GET
// /v1/status carries the milliseconds left so the client can count down
// instead of vanishing mid-edit.
let deployUntil = 0;
// which app the install is for ("guitar", "chat"): the apps share
// this bridge, and a guitar install must not count down in another app. Set by
// the countdown's own POST ({app}); null (a POST without one) = every app.
let deployApp = null;
// When a new version goes on a device (to-do #3300, bridge/installs.mjs). installsRun: one read, change and save of the
// list (synchronous, so no two requests cross), then the line to the main session for what nothing holds back any more:
// after every change, and twice a minute, since a pause ends by itself.
function installsRun(fn = () => null) {
  const st = installsLoad(STATE_DIR), was = JSON.stringify(st), now = Date.now(), r = fn(st, holdRead(STATE_DIR, now), now);
  if (r && r.endHold) holdEnd(STATE_DIR);
  const due = installsDue(st, holdRead(STATE_DIR, now), now);
  if (JSON.stringify(st) !== was) installsSave(STATE_DIR, st);
  if (due.length) { terminalAdd(installLine(due, "due"), null, DEFAULT_APP, null, {kind: "installs"}); console.log(`installs: ${due.length} may go on now`); }
  return r;
}
const installsNow = () => { const now = Date.now(); return installsView(installsLoad(STATE_DIR), holdRead(STATE_DIR, now), now); };
// a hold blocks --deploy-wait regardless of deployUntil, until released or
// 60 minutes pass (then GET /v1/status reports it released on its own).
let deployHold = false;
let deployHoldAt = 0;
// Story #364 (bridge/plan-usage.mjs): the event's windows go into <state>/plan-usage.json, the file the status line
// (tools/statusline-usage.mjs) writes too; GET /v1/status answers `quota` (the old shape) and `plan` from it, so they
// survive a restart. Read at most every 30 s.
let planUsageMemo = {at: 0, v: null};
function planUsageNow() {
  const now = Date.now();
  if (planUsageMemo.v && now - planUsageMemo.at < 30000) return planUsageMemo.v;
  planUsageMemo = {at: now, v: readUsage(STATE_DIR)};
  return planUsageMemo.v;
}
function recordQuota(info) {
  const now = Date.now(), next = fromRateLimitEvent(info, now);
  if (!next) return;
  try { planUsageMemo = {at: now, v: recordUsage(STATE_DIR, next, now)}; } catch (err) { console.error("plan-usage.json: " + err.message); }
}
const PLAN_COMMAND = (() => { const p = fileURLToPath(new URL("../tools/statusline-usage.mjs", import.meta.url)); return /\s/.test(p) ? `node "${p}"` : "node " + p.replace(os.homedir(), "~"); })(); // the status line setting Settings > Tokens shows
// GET /v1/status `plan`: the windows, and the pace's limit when pacing is on (the Agents panel's line)
function planStatus() {
  const now = Date.now(), v = usageView(planUsageNow(), now);
  if (!v.windows.length) return null;
  const q = paceMemo.v && !(paceMemo.v.finishBy <= now) ? paceMemo.v : queueLimitNow(); // the queue's last answer when there is one: a status poll never starts a token count
  return {...v, ...(q.paced ? {limit: q.limit, base: q.base} : {}), pacing: pacingView(q)};
}
const WORK_ASK_AGAIN_MS = 15 * 60 * 1000; // story #170: a ❓ on a Work row shows "sent" this long; another one before then sends nothing
const REACTIONS = ["\u2764\uFE0F", "\u{1F44D}", "\u{1F44E}", "\u203C\uFE0F", "\u2753"]; // ❤️ 👍 👎 ‼️ ❓ (#1814): the tapbacks a note can carry, one at a time
const reactionOf = e => { const s = String(e || "").trim(), bare = x => x.replace(/\uFE0F/g, ""); return s ? REACTIONS.find(r => bare(r) === bare(s)) ?? null : ""; }; // "" = none; null = not one of them (a typed ❤ without its variation selector still counts)
function inboxAll() { const j = readJSON(INBOX_FILE, {last: 0, notes: []}); return j && Array.isArray(j.notes) ? j : {last: 0, notes: []}; }
// Notes by id (to-do #212: a to-do made from a note copies its pictures): the inbox's last 200 first, then the monthly
// archive (archiveRows "inbox") for the rest, read only when an id is not in the inbox. Answers a Map id → note.
function notesById(ids) {
  const want = new Set(ids.filter(n => n > 0)), out = new Map();
  for (const n of inboxAll().notes) if (n && want.has(n.id)) { out.set(n.id, n); want.delete(n.id); }
  if (!want.size) return out;
  const dir = path.join(STATE_DIR, "archive");
  let files = []; try { files = fs.readdirSync(dir).filter(f => /^inbox-\d{4}-\d{2}\.jsonl$/.test(f)).sort().reverse(); } catch { return out; }
  for (const f of files) {
    let raw = ""; try { raw = fs.readFileSync(path.join(dir, f), "utf8"); } catch { continue; }
    for (const line of raw.split("\n")) {
      if (!line) continue;
      let n; try { n = JSON.parse(line); } catch { continue; }
      if (n && want.has(n.id)) { out.set(n.id, n); want.delete(n.id); }
    }
    if (!want.size) break;
  }
  return out;
}
// A note's pictures that are still in the store (an image file gone is left out, never an error).
const notePictures = n => (n && Array.isArray(n.images) ? n.images : []).filter(im => im && imageFile(im.id));
// His messages by id (to-do #3877: a to-do made from one shows its pictures): the live ones first, then the archive.
function messagesById(ids) {
  const want = new Set(ids.filter(n => n > 0)), out = new Map();
  const take = rows => { for (const m of rows) if (m && want.has(m.id)) { out.set(m.id, m); want.delete(m.id); } };
  take(terminalAll().msgs);
  if (want.size) for (const month of threadArchive.months()) { take(threadArchive.rows("terminal", month)); if (!want.size) break; }
  return out;
}
// The pictures a message of his carries that are still kept, by their file names (GET /v1/shots/<name>).
const messagePictures = m => (m ? shotNames(m.text, m.shot) : []).flatMap(id => { const d = pictureLook(id); return d ? [{id, w: d.w, h: d.h}] : []; });
// What a stored picture shows, the same for two copies of one file: a hash of the bytes that were sent. The store's ids end
// in it (imageStore); a picture of his is read. One stored before to-do #3877 is known by its own id only.
const sentHash = buf => crypto.createHash("sha256").update(buf).digest("hex").slice(0, 16);
const contentId = im => {
  if (SHOT_NAME.test(im.id)) { try { return sentHash(fs.readFileSync(path.join(SHOTS_DIR, im.id))); } catch { return im.id; } }
  const m = /^img_[a-z0-9]{8}[0-9a-f]{10}([0-9a-f]{16})$/.exec(im.id);
  return m ? m[1] : im.id;
};
function eachPictureOnce(list) { const seen = new Set(); return list.filter(im => { const c = contentId(im); return !seen.has(c) && !!seen.add(c); }); }
// Pictures to add to a row: one it has already goes by the name it has there, so the row sees that it is the same.
function namedAsOn(rowId, list) {
  const row = todosLoad(TODOS_FILE).todos.find(t => t.id === rowId), had = new Map(((row && row.images) || []).map(im => [contentId(im), im.id]));
  return list.map(im => ({...im, id: had.get(contentId(im)) || im.id}));
}
// which app a note / terminal message / status line is for: "chat" (also what legacy untagged rows and requests mean), "guitar", "tuner", any string.
// A retired id in an old state file or from an old client reads as the app that replaced it (tools/apps.mjs).
const appIdOf = v => currentApp(String(v == null || v === "" ? DEFAULT_APP : v).replace(/[^\w.-]/g, "_").slice(0, 40) || DEFAULT_APP);
// The commit this bridge process loaded (one git call at start, from the checkout the server file lives in) and when it started.
const STARTED_AT = new Date().toISOString();
const [RUN_COMMIT, RUN_BRANCH] = (() => { try { const r = spawnSync("git", ["-C", path.dirname(new URL(import.meta.url).pathname), "rev-parse", "HEAD", "--abbrev-ref", "HEAD"], {encoding: "utf8", timeout: 3000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"]}); const l = String(r.stdout || "").trim().split("\n"); return r.status === 0 && /^[0-9a-f]{40}$/.test(l[0]) ? [l[0], l[1] || ""] : ["", ""]; } catch (err) { return ["", ""]; } })();
// The app a CLI call means when it names none (--say, --status, --deploy-*; the CLI sends no app unless --app is given): the
// profile's own (profile.defaultApp, else profile.boardApp), so a chat-only bridge never files a note under an app no client
// reads (audit A3). A profile with neither keeps the default app. The apps always name theirs.
const CLI_APP = profile.defaultApp || profile.boardApp ? appIdOf(profile.defaultApp || profile.boardApp) : DEFAULT_APP;
const appOrCliDefault = v => v == null || v === "" ? CLI_APP : v;
const forApp = (row, app) => appIdOf(row.app) === app;
// rows trimmed off the live files (the last 200 stay) are appended to archive/<file>-YYYY-MM.jsonl, never dropped
const threadArchive = createArchive(path.join(STATE_DIR, "archive"), fs, {cap: CACHE_ALL_FILES}); // story #213: read by GET /v1/board/thread?before=; story #326 (review 6): search scans every month, so every month stays parsed
// story #326: the finished workers' archive for search, parsed again only when the file changed (its size or mtime)
let searchAgentsAt = "", searchAgentsRows = [];
function searchAgentsArchive() {
  let at = ""; try { const st = fs.statSync(agentsArchivePath(AGENTS_FILE)); at = st.size + ":" + st.mtimeMs; } catch { /* none yet */ }
  if (at !== searchAgentsAt) { searchAgentsRows = at ? agentsArchiveRead(AGENTS_FILE).reverse() : []; searchAgentsAt = at; } // newest last in the file: a row archived twice is found once, the newest copy first
  return searchAgentsRows;
}
function archiveRows(name, rows) { if (!rows.length) return; try { const dir = path.join(STATE_DIR, "archive"); fs.mkdirSync(dir, {recursive: true}); fs.appendFileSync(path.join(dir, name + "-" + new Date().toISOString().slice(0, 7) + ".jsonl"), rows.map(r => JSON.stringify(r)).join("\n") + "\n"); } catch (err) { console.error("archive " + name + ": " + err.message); } }
// imageDims(buf): {w, h} from a PNG's IHDR or a JPEG's SOF marker; null when neither.
function imageDims(buf) {
  if (buf.length > 24 && buf[0] === 0x89 && buf[1] === 0x50) return {w: buf.readUInt32BE(16), h: buf.readUInt32BE(20)};
  if (buf[0] !== 0xFF || buf[1] !== 0xD8) return null;
  for (let i = 2; i + 9 < buf.length;) {
    if (buf[i] !== 0xFF) { i++; continue; }
    const m = buf[i + 1];
    if (m === 0xD8 || m === 0x01 || (m >= 0xD0 && m <= 0xD7) || m === 0xFF) { i += m === 0xFF ? 1 : 2; continue; }
    if (m >= 0xC0 && m <= 0xCF && m !== 0xC4 && m !== 0xC8 && m !== 0xCC) return {w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5)};
    i += 2 + buf.readUInt16BE(i + 2);
  }
  return null;
}
function imageFile(id) { // the stored file for an image id, or null
  if (!IMAGE_ID.test(String(id || ""))) return null;
  for (const ext of [".png", ".jpg"]) { const f = path.join(IMAGES_DIR, id + ext); if (fs.existsSync(f)) return f; }
  return null;
}
// A stored picture's size (his or the AI's, by its name or id), or null when its file is gone (story #592). A picture never
// changes, so its size is read once, from the head of the file.
const pictureSizes = new Map();
function pictureLook(id) {
  const f = SHOT_NAME.test(id) ? path.join(SHOTS_DIR, id) : imageFile(id);
  if (!f || !fs.existsSync(f)) return null;
  if (!pictureSizes.has(id)) {
    let d = null, fd = null;
    try { fd = fs.openSync(f, "r"); const b = Buffer.alloc(256 * 1024); d = imageDims(b.subarray(0, fs.readSync(fd, b, 0, b.length, 0))); } catch { /* size not known */ } finally { if (fd !== null) fs.closeSync(fd); }
    pictureSizes.set(id, d || {w: 0, h: 0});
  }
  return pictureSizes.get(id);
}
function imageRefs(ids) { // a note's `images` from the ids a POST named: [{id, w, h}] for each stored one; throws on an unknown id
  if (ids === undefined || ids === null) return [];
  if (!Array.isArray(ids) || ids.length > 10) throw new Error("images is a list of at most 10 ids");
  return ids.map(id => {
    const f = imageFile(id);
    if (!f) throw new Error("no image " + String(id).slice(0, 60) + " (upload it with POST /v1/images first)");
    const d = imageDims(fs.readFileSync(f)) || {w: 0, h: 0};
    return {id, w: d.w, h: d.h};
  });
}
function imageStore(buf, sent = buf) { // PNG/JPEG bytes (`sent`: as they came, before packing; the id ends in their hash) → <images>/<id>.<ext>, scaled to IMAGE_SIDE on the long edge where sips exists (macOS); answers {id, w, h, bytes}
  const png = buf[0] === 0x89 && buf[1] === 0x50, jpg = buf[0] === 0xFF && buf[1] === 0xD8;
  if (!png && !jpg) throw new Error("not a PNG or JPEG");
  fs.mkdirSync(IMAGES_DIR, {recursive: true});
  const id = "img_" + Date.now().toString(36) + crypto.randomBytes(5).toString("hex") + sentHash(sent);
  const file = path.join(IMAGES_DIR, id + (png ? ".png" : ".jpg"));
  fs.writeFileSync(file, buf);
  let d = imageDims(buf);
  if (d && Math.max(d.w, d.h) > IMAGE_SIDE) {
    try { spawnSync("sips", ["-Z", String(IMAGE_SIDE), file], {stdio: "ignore", timeout: 30000}); } catch (err) { /* no sips: kept as sent */ }
    d = imageDims(fs.readFileSync(file)) || d;
  }
  return {id, w: d ? d.w : 0, h: d ? d.h : 0, bytes: fs.statSync(file).size};
}
// the keeper (tools/keeper.mjs) rewrites <state>/keeper.json every pass (120 s): a file younger than 10 min means one runs here
const NO_KEEPER_NOTE = "No auto-restart on this Mac: start Claude in the terminal";
function keeperSeen() { try { return Date.now() - fs.statSync(path.join(STATE_DIR, "keeper.json")).mtimeMs < 10 * 60000; } catch { return false; } }
function inboxAdd(text, from, app, extra) { const box = inboxAll(); const note = {id: ++box.last, t: Date.now(), app: appIdOf(app), from: String(from || "terminal").slice(0, 40), text: String(text).slice(0, 4000), ...(extra || {})}; box.notes.push(note); archiveRows("inbox", box.notes.slice(0, -200)); box.notes = box.notes.slice(-200); writeJSON(INBOX_FILE, box); notePush(note); return note; }
// To-do #3267: the earlier note a note from Claude would repeat (bridge/note-repeat.mjs), stamped saidAt so the reply guard
// counts the refused one as said; null: it goes out. `again` (CLI --again) sends it whatever it repeats.
function noteAgain(b, app) {
  if (b.again === true) return null;
  const box = inboxAll(), old = repeatOfNote({text: b.text.slice(0, 4000), app: appIdOf(app), from: b.from || "terminal", images: b.images.map(im => im.id), replyTo: b.replyTo}, box.notes, {appOf: appIdOf});
  if (!old) return null;
  old.saidAt = Date.now(); writeJSON(INBOX_FILE, box);
  console.log(`inbox: not sent twice, note #${old.id} [${appIdOf(old.app)}] already says it: ${b.text.slice(0, 80)}`);
  return old;
}
// Reply-to (#1448): a message or note may quote an earlier one. replyTo {kind: "note"|"msg", id, snippet}: "note" = an inbox note (the AI's),
// "msg" = a terminal row (the person's). {kind: "agent", agent: "<row id>"} (#1842, reply everywhere): a message about a Work
// row; a row in the store gets its own label and work kind (agent | job | service), the watcher prints
// "[re agent|job|service <id> "<label>"] text". {kind: "change", change: "<id>"}: an MRs row, stored with its ref and title
// ("[re change <id> "<title>"] text"; not in the store: no quote). {kind: "process", process: "<id>", snippet} (story #569):
// a row of Work's Processes list, "[re process <id> "<words>"] text" and a line of facts. {kind: "story", ref: "owner/repo#n"} and {kind: "ticket",
// ref: "ABC-12"} (to-do #2148): a Work card for a story or a Jira ticket; the title is the store's, else the client's, else
// the ref ("[re story owner/repo#n] text", "[re ticket ABC-12 "<title>"] text"). {kind: "todo", id} (#1856, #2013):
// a To-do row (Reply on it); the id must name a stored row and the snippet is always its stored title (a client's is ignored),
// else the quote is dropped; the watcher prints "TERMINAL MSG #n [app]: [re to-do #<id> "<title>"] text". A missing
// msg/note snippet is filled from the stored row/note.
function replySnippet(text) { const t = withoutShotFrom(text).replace(/<context>[\s\S]*?<\/context>/g, "").trim().replace(APP_TAG_RE, "").replace(/\(screenshot: [^)]*\)/g, "").replace(FILE_LINE_RE, "").replace(/\s+/g, " ").trim().replace(/^\(screenshot only\)$/, "\u{1F4F7} picture").replace(/^\(file only\)$/, "a file"); return t.length > 160 ? t.slice(0, 159).trimEnd() + "\u2026" : t; } // ~2 lines of the chat's quote strip (#1779)
const rowTitle = t => { const s = String(t || "").replace(/\s+/g, " ").trim(); return s.length > 160 ? s.slice(0, 159).trimEnd() + "\u2026" : s; }; // a Work or MR row's own title, on one line
// Every stored quote carries `who`, the words its strip names (served.mjs replyWho; to-do #179): clients draw it.
const REPLY_REFUSED = {error: {code: "bad-reply", message: "the message quotes something the bridge does not have or take, so it was not sent"}}; // to-do #195: never a silent drop to a plain message
function replyRef(r) {
  const x = replyRefOf(r);
  if (!x) return x;
  let names = null;
  if (x.kind === "change") try { names = changesLoad(CHANGES_FILE).names || null; } catch (err) { /* none: "Change" */ }
  return {...x, who: replyWho(x, names)};
}
// Issue #435: a Work card's own Reply quotes its to-do, story or Jira ticket and `about` {agent: <row id>, why}: the row
// the card's header names as Stuck, Waiting, Needs you or Failed. Kept only for a row in the store and one of those
// words; its id, work kind and label are the store's. The watcher prints "  about: stuck job <id> "<label>"".
const REPLY_ABOUT_WHY = ["stuck", "waiting", "needs-you", "failed"];
function replyAbout(r) {
  const x = r && r.about;
  if (!x || typeof x !== "object" || !REPLY_ABOUT_WHY.includes(x.why)) return null;
  const id = String(x.agent || "").trim().slice(0, 120);
  if (!id) return null;
  let a = null; try { a = agentsFind(agentsLoad(AGENTS_FILE), id); } catch (err) { /* no store: no about */ }
  if (!a) return null;
  return {why: x.why, agent: String(a.id).slice(0, 120), work: a.task ? (a.task.service ? "service" : "job") : "agent", snippet: rowTitle(a.label || a.id)};
}
function replyRefOf(r) {
  const x = replyRefOne(r), about = x && ["todo", "agent", "story", "ticket"].includes(x.kind) ? replyAbout(r) : null;
  return about ? {...x, about} : x;
}
function replyRefOne(r) {
  if (!r || typeof r !== "object") return undefined;
  if (r.kind === "agent") { // a Work row he asks about (#1842; Reply on any row, "reply everywhere"): its id for the AI, its label as the quote
    const agent = String(r.agent || "").replace(/\s+/g, " ").trim().slice(0, 120), snippet = replySnippet(r.snippet).slice(0, 200);
    if (!agent) return snippet ? {kind: "note", id: 0, snippet} : undefined;
    let a = null; try { a = agentsFind(agentsLoad(AGENTS_FILE), agent); } catch (err) { /* no store: the client's words */ }
    if (!a) return /^[\w.:@-]+$/.test(agent) && snippet ? {kind: "agent", id: 0, agent, snippet} : snippet ? {kind: "note", id: 0, snippet} : undefined; // a row not (or no longer) in the hot list: the client's quote, as before (an id of plain characters only: the watcher prints it bare)
    const work = a.task ? (a.task.type === "workflow" ? "job" : a.task.service ? "service" : "job") : "agent"; // the Work lane's kinds: a workflow counts as a job
    return {kind: "agent", id: 0, agent: String(a.id).slice(0, 120), work, snippet: rowTitle(a.label || a.id)}; // the label is the store's, never the client's
  }
  if (r.kind === "process") { // a row of Work's Processes list (story #569): its id for the AI, the board's words for it as the quote. It may have ended while he wrote: the reply still goes (withProcessFacts says so)
    const id = String(r.process || "").trim();
    return /^[\w.-]{1,100}$/.test(id) ? {kind: "process", id: 0, process: id, snippet: rowTitle(replySnippet(r.snippet)) || "a process"} : undefined;
  }
  if (r.kind === "change") { // an MRs-panel row (Reply on it): its id for the AI; ref and title from the store, else no quote
    const id = typeof r.change === "string" ? r.change.trim() : "";
    if (!id || id.length > 80) return undefined;
    let c = null; try { const box = changesLoad(CHANGES_FILE); c = box && box.changes.find(x => x.id === id); } catch (err) { /* none */ }
    return c ? {kind: "change", id: 0, change: c.id, ref: String(changeRef(c)).slice(0, 40), snippet: rowTitle(c.title || c.id)} : undefined;
  }
  if (r.kind === "story" || r.kind === "ticket") { // a Work card for a story or a Jira ticket (to-do #2148)
    const key = String(r.ref || "").trim().toUpperCase(), ref = r.kind === "story" ? storyRef(r.ref) : JIRA_KEY.test(key) ? key : null;
    if (!ref) return undefined;
    let row = null;
    if (r.kind === "story") { const box = storiesLoad(STORIES_FILE); row = box && box.stories.find(s => s.ref.toLowerCase() === ref.toLowerCase()); }
    else { const box = jiraLoad(JIRA_FILE); row = box && (box.lists || []).flatMap(l => l.rows || []).find(x => x.key === ref); }
    return {kind: r.kind, id: 0, ref: r.kind === "story" && row ? row.ref : ref, snippet: rowTitle(row && (row.title || row.summary)) || replySnippet(r.snippet) || ref};
  }
  if (r.kind === "todo") { // a To-do row replied to (#1856, #2013): its number for the AI, its title as the quote
    // The id must be a whole number naming a row in the store, and the title is always the store's: a client's snippet is
    // never used, so the watcher's "[re to-do #n "title"]" says what the list holds. Anything else is dropped (the message
    // still goes, as a plain one).
    const id = typeof r.id === "number" || (typeof r.id === "string" && /^\d+$/.test(r.id)) ? +r.id : NaN;
    if (!Number.isInteger(id) || id <= 0) return undefined;
    const t = todosLoad(TODOS_FILE).todos.find(x => x.id === id);
    return t ? {kind: "todo", id, snippet: replySnippet(t.title).slice(0, 200)} : undefined;
  }
  const kind = r.kind === "msg" || r.kind === "row" ? "msg" : "note", id = Math.floor(+r.id);
  if (!(id > 0)) { const sn = replySnippet(r.snippet).slice(0, 200); return sn ? {kind, id: 0, snippet: sn} : undefined; } // a message saved before ids were kept: the quote alone
  // the stored row's words, stripped here (its <context> and [App] tag off: replySnippet), never the client's when the row is
  // held (to-do #195: one strip, served); a row no longer held keeps the client's quote
  const src = kind === "msg" ? terminalAll().msgs.find(m => m.id === id) : inboxAll().notes.find(n => n.id === id);
  const snippet = src ? replySnippet(src.text) || (src.images ? "\u{1F5BC} picture" : "") : replySnippet(r.snippet);
  return {kind, id, snippet: snippet.slice(0, 200)};
}
// Every answer to his row quotes that row (#1779): `--done n` and the helper's quick answers carry replyTo {kind: "msg", id: n}
// unless the caller named another. Old clients ignore the field and show the note as before.
const rowReply = row => replyRef({kind: "msg", id: row.id});
// A message he sends replying on a To-do row carries that row's facts (kind, priority, status, waits, worker) as of now, so the
// watcher's `[re to-do #n ...]` line answers "what is this row?" without a --todo-list call (plan item 10). Messages only:
// notes keep the plain replyTo.
function withTodoFacts(r) {
  if (!r || r.kind !== "todo") return r;
  let f = null; try { f = todoFacts(todosRow(todosLoad(TODOS_FILE), r.id)); } catch (err) { /* no store: the plain reply */ }
  return f ? {...r, facts: f} : r;
}
// The same for a reply on a row of the Processes list: what it is, whose, how long, its last line (bridge/processes.mjs).
const processesNow = procs => processesView(lightDir(STATE_DIR), {procs, box: agentsLoad(AGENTS_FILE), waits: jobWaits, lastOf: f => lastLine(f, redactSecrets)});
async function withProcessFacts(r) {
  const x = replyRef(r); if (!x || x.kind !== "process") return null;
  try { const procs = await psFull(); return procs ? processFacts(processesNow(procs), x.process) : null; } catch { return null; }
}
// His tick of a step (to-do #295) tells Claude when the step is a tell step or it closed the row: a message like his reply
// on the row, with the step in its quote; the watcher prints "[re to-do #n step k/m "<step>"] ticked" and the facts line.
// Claude's own ticks (--todo-step) and every un-tick send nothing.
function todoStepTold(box, t, s) {
  if (!t || !s || !s.done || !(s.tell || s.closed)) return;
  const replyTo = withTodoFacts({kind: "todo", id: t.id, snippet: replySnippet(t.title).slice(0, 200), step: {n: s.n, of: s.of, text: replySnippet(s.text).slice(0, 200)}});
  const m = terminalAdd("ticked" + (s.value ? ": " + JSON.stringify(s.value) : "") + (s.closed ? " (the last step: the to-do is done)" : ""), null, DEFAULT_APP, null, {replyTo});
  console.log(`terminal #${m.id} [${m.app}] (to-do #${t.id} step ${s.n}/${s.of} ticked${s.closed ? ", closed" : ""})`);
  terminalNotify();
}
// "Back to Claude" on a row (lanes: action pass, to claude): one line to the main session, as a reply on the row.
function todoPassedBack(box, t, p) {
  if (!t || !p) return;
  const replyTo = withTodoFacts({kind: "todo", id: t.id, snippet: replySnippet(t.title).slice(0, 200), step: {n: p.n, of: p.of, text: replySnippet(p.text).slice(0, 200)}});
  const m = terminalAdd("sent back to Claude" + (p.note ? ": " + JSON.stringify(p.note) : " (no reason given)"), null, DEFAULT_APP, null, {replyTo});
  console.log(`terminal #${m.id} [${m.app}] (to-do #${t.id} step ${p.n}/${p.of} sent back to Claude)`);
  terminalNotify();
}
// Apps whose notes also go out as Apple Push (Roundhouse: the chat IS the app, so a reply should reach a closed app). The canned acks
// (auto) stay quiet; a quick answer (auto + quick) is a real reply and pushes.
const NOTE_PUSH_APPS = ["chat"];
const QUIET_APPS = ["chat"]; // apps whose messages get ticks only while any watcher is live or the AI is busy: no canned "busy" note, no helper answer (#1439)
function notePush(n) { if (!NOTE_PUSH_APPS.includes(n.app) || (n.auto && !n.quick)) return; apns.notifyNote(n).catch(err => console.error("APNs: " + err.message)); }
// one current status line (null when idle) plus the last 10 it ever said,
// each with a timestamp. Clearing only blanks `now` — `recent` is history
// and never shrinks from a clear.
// a terminal-style tab (a queue a terminal session watches via GET
// ?since=), answered through the inbox (--say)
const TERMINAL_FILE = path.join(STATE_DIR, "terminal.json");
const terminalPolledAt = new Map(); // app id → when its watcher last GETed /v1/terminal (every few seconds): recent = someone is there to read it
// The one registered AI session {id, at, terminal, pid}. Kept in ai-session.json so a bridge restart does not forget it
// (before #1753 a restart left no AI registered until the next SessionStart, and every hook check said "not the AI").
const AI_SESSION_FILE = path.join(STATE_DIR, "ai-session.json");
let aiSeenAt = 0, aiSession = (() => { const j = readJSON(AI_SESSION_FILE, null); return j && typeof j.id === "string" && j.id ? {id: j.id, at: +j.at || Date.now(), terminal: String(j.terminal || ""), pid: +j.pid > 0 ? +j.pid : 0, ...(validTarget(j.tmux) ? {tmux: {socket: j.tmux.socket, pane: j.tmux.pane}} : {}), ...(+j.compactAt > 0 ? {compactAt: +j.compactAt} : {})} : null; })(); // aiSeenAt: the ear's last poll (ear=1)
const aiSessionSave = () => { try { writeJSON(AI_SESSION_FILE, aiSession); } catch (err) { console.error("ai-session.json: " + err.message); } };
// The truth about the AI (#1753), served as aiState. Evidence: watcher polls (aiSeenAt / terminalPolledAt), the main
// thread's hooks (POST /v1/ai-session/heartbeat: Pre/PostToolUse, UserPromptSubmit, Stop; a subagent's hooks prove the
// process is alive but say nothing about the main thread) and the pid the hook registered (Claude Code's own process).
//   live     a watcher polled in the last 90 s
//   busy     no poll; process alive; the main thread's last hook was not Stop and came in the last 15 min, or was a Stop
//            in the last 90 s (the watcher is about to be restarted)
//   deaf     no poll; process alive (or unknown but heard from in the last 15 min); otherwise: it is not listening
//   offline  no registered session, its pid is dead, or nothing heard for 15 min with no pid to check
// aiLive (old app builds) is true for live and busy only; deaf routes like offline (the quick answer runs) with its own ack.
let aiHook = null; // {at, event, session, pid}: the main thread's last hook
const BUSY_MS = +process.env.BRIDGE_BUSY_MS || 15 * 60000; // BRIDGE_BUSY_MS, BRIDGE_STOP_GRACE_MS: tests and drills only
const STOP_GRACE_MS = +process.env.BRIDGE_STOP_GRACE_MS || 90000;
const BRIDGE_STARTED_AT = Date.now();
const pidAlive = pid => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
function aiNotListening() { // the state when no watcher is polling: "busy" | "deaf" | "offline"
  if (!aiSession) return "offline";
  const hook = aiHook && aiHook.session === aiSession.id ? aiHook : null;
  const pid = (hook && hook.pid) || aiSession.pid, alive = pid ? pidAlive(pid) : null;
  if (alive === false) return "offline";
  if (!hook) return alive && Date.now() - BRIDGE_STARTED_AT < BUSY_MS ? "deaf" : "offline"; // registered and alive but no hook since the bridge started: deaf for 15 min, then offline (a pid reused after a reboot is not a session)
  const age = Date.now() - hook.at;
  if (hook.event === "Stop" || hook.event === "StopFailure" ? age < STOP_GRACE_MS : age < BUSY_MS) return "busy"; // StopFailure (story #362): a turn that ended on an API error has ended too
  return alive || age < BUSY_MS ? "deaf" : "offline";
}
const envMs = (k, d) => +process.env[k] > 0 ? +process.env[k] : d; // BRIDGE_OWED_*, BRIDGE_ALARM_*, BRIDGE_EAR_SWEEP_MS, BRIDGE_WATCH_ALIVE_MS, BRIDGE_NOT_LISTENING_MS: tests and drills only
const EAR_LIVE_MS = +process.env.BRIDGE_EAR_LIVE_MS || 90000; // BRIDGE_EAR_LIVE_MS: tests and drills only
const earParked = () => [...terminalWaiters].some(w => w.ear);
const earFresh = () => earParked() || (!!aiSeenAt && Date.now() - aiSeenAt < EAR_LIVE_MS);
const aiStateOf = app => earFresh() || (app != null && terminalReachable(app)) ? "live" : aiNotListening(); // app null = the AI itself (its ear only)
const aiListening = state => state === "live" || state === "busy";
// Watcher liveness (to-do #277), stricter than earFresh: a watcher is alive while its long-poll is parked or it polled in the
// last 30 s (a poll is stamped at its start and at its 25 s timeout). earSince: when the current alive stretch began.
// notListening: an AI is registered and running (not offline), ear.off is absent, and no watcher has been alive for 60 s:
// the board's "Claude isn't listening" notice, /health's watcher field and `--status` with no text all read watcherInfo.
const WATCH_ALIVE_MS = envMs("BRIDGE_WATCH_ALIVE_MS", 30000), NOT_LISTENING_MS = envMs("BRIDGE_NOT_LISTENING_MS", 60000);
let earSince = 0;
const watcherAlive = (now = Date.now()) => earParked() || (!!aiSeenAt && now - aiSeenAt < WATCH_ALIVE_MS);
const earOffOn = () => { try { fs.statSync(path.join(STATE_DIR, "ear.off")); return true; } catch { return false; } };
// The ear guard (story #362, docs/plans/2026-12-20-watcher-restart.md): the session's `bridge-hook.mjs --ear-guard` wakes
// it when its watcher has been dead 2 min and says so here (POST /v1/ai-session/rewake). earRewake {at, deadSince, attempt,
// max, gaveUp, session}: the last wake (or the guard giving up) while the ear is down; when the ear comes back it becomes
// earRestarted {at, downSince, wokeAt, attempt}, served for RESTARTED_SHOW_MS so the board can say it restarted by itself.
const RESTARTED_SHOW_MS = envMs("BRIDGE_RESTARTED_SHOW_MS", 15 * 60000), REWAKE_CLAIM_MS = 10 * 60000; // a watcher back within 10 min of a wake counts as restarted by it
let earRewake = null, earRestarted = null, earDeliveredAt = 0; // earDeliveredAt: the ear last handed rows over (they start a turn): the guard does not wake a turn that just began
function earBack(now) { // the ear just came alive again (stampPoll)
  if (!earRewake) return;
  if (!aiSession || earRewake.session !== aiSession.id || earRewake.gaveUp || now - earRewake.at > REWAKE_CLAIM_MS) { earRewake = null; return; } // started by hand after the guard gave up, or long after its wake: not "automatically"
  earRestarted = {at: now, downSince: earRewake.deadSince || earRewake.at, wokeAt: earRewake.at, attempt: earRewake.attempt};
  console.log(`ear guard: the watcher is back (${clock(now)}) after the wake at ${clock(earRewake.at)} (try ${earRewake.attempt})`);
  earRewake = null;
}
function rewakeText(r) {
  if (r.gaveUp) return ` Roundhouse woke Claude ${r.attempt} time${r.attempt === 1 ? "" : "s"} and it did not restart: start it again at the Mac.`;
  return ` Roundhouse woke Claude at ${clock(r.at)} to restart it (try ${r.attempt} of ${r.max}).`;
}
function watcherInfo(now = Date.now()) {
  const alive = watcherAlive(now), earOff = earOffOn();
  const downSince = alive ? null : aiSeenAt || Math.max(BRIDGE_STARTED_AT, aiSession ? aiSession.at : 0);
  const notListening = !alive && !earOff && !!aiSession && aiStateOf() !== "offline" && now - downSince > NOT_LISTENING_MS;
  const rewake = !alive && earRewake && aiSession && earRewake.session === aiSession.id ? {at: earRewake.at, attempt: earRewake.attempt, max: earRewake.max, gaveUp: !!earRewake.gaveUp} : null;
  const notice = notListening ? `Claude isn't listening: no watcher has run since ${clock(downSince)}. Your messages are saved and wait until it starts again.${rewake ? rewakeText(rewake) : ""}` : null; // the board's notice, in the bridge's words
  const restarted = alive && earRestarted && now - earRestarted.at < RESTARTED_SHOW_MS ? {...earRestarted} : null;
  const restartedNotice = restarted ? `Claude's watcher stopped at ${clock(restarted.downSince)} and was restarted automatically at ${clock(restarted.at)}.` : null;
  return {alive, since: alive ? earSince || aiSeenAt || null : null, lastPoll: aiSeenAt || null, downSince, earOff, aiRegistered: !!aiSession, notListening, notice, rewake, restarted, restartedNotice};
}
const terminalWaiters = new Set(); // long-polls parked on GET /v1/terminal?wait=N: {apps, since, res, timer}
const terminalReachable = app => [...terminalPolledAt].some(([id, t]) => (app == null || id === appIdOf(app)) && Date.now() - t < 90000); // no app = any watcher
function terminalAll() { const j = readJSON(TERMINAL_FILE, {last: 0, msgs: []}); return j && Array.isArray(j.msgs) ? j : {last: 0, msgs: []}; }
// src/label: which app a Front Desk message came from and one line of its context; oneoff: the Front Desk was not being read, so the app asks for a one-off answer instead
// A row's text, whole up to TERMINAL_TEXT_MAX (it was cut at 8000 in silence: to-do #1782). POST /v1/terminal refuses a
// longer message first, so only a bridge-written row can reach the cut here, and then the cut says so.
function rowText(text) {
  const s = String(text || "");
  return s.length <= TERMINAL_TEXT_MAX ? s : s.slice(0, TERMINAL_TEXT_MAX) + ` [cut: ${s.length - TERMINAL_TEXT_MAX} more characters not kept]`;
}
// A question asked on a story from a board ("[re story owner/repo#12] ..."): Claude's answer is also posted under the story, as for a comment (story #414). Any other text: nothing.
function askedStory(t) { const m = /^\[re story ([^\]\s]+)\]/.exec(String(t || "")); const ref = m ? storyRef(m[1]) : null; return ref ? {ref} : undefined; }
function terminalAdd(text, shot, app, fwd, extra) { const box = terminalAll(); const e = extra || {}; const nowT = Date.now(); const m = {id: ++box.last, t: nowT, receivedAt: nowT, app: appIdOf(app), ...(fwd ? {fwd: appIdOf(fwd)} : {}), ...(e.src ? {src: String(e.src).slice(0, 40)} : {}), ...(e.label ? {label: String(e.label).slice(0, 80)} : {}), ...(e.oneoff ? {oneoff: true} : {}), ...(e.tap ? {tap: true} : {}), ...(e.acked ? {acked: true} : {}), ...(e.quick ? {quick: true} : {}), ...(e.hold ? {hold: e.hold} : {}), ...(e.kind ? {kind: String(e.kind).slice(0, 20)} : {}), ...(e.ask ? {ask: String(e.ask).slice(0, 64)} : {}), ...(e.device ? {device: String(e.device).replace(/[^\w.-]/g, "").slice(0, 64)} : {}), ...(e.via ? {via: String(e.via).replace(/[^\x20-\x7e]/g, "").slice(0, 40)} : {}), ...(e.origin ? {origin: e.origin} : {}), ...(e.story ? {story: e.story} : {}), ...(e.replyTo ? {replyTo: e.replyTo} : {}), ...(() => { if (e.kind || tapRow(e)) return {}; const rp = repeatsOf(text, box.msgs, nowT); return rp.length ? {repeatOf: rp} : {}; })(),...(e.react ? {react: e.react} : {}), ...(e.peer ? {peer: e.peer} : {}), ...(Array.isArray(e.queue) ? {queue: e.queue.slice(0, QUEUE_IDS_MAX).map(Number)} : {}), ...(e.workers ? {workers: e.workers} : {}), ...(e.slots ? {slots: {free: +e.slots.free || 0, limit: +e.slots.limit || 0, ...(e.slots.paced ? {paced: true} : {})}} : {}), ...(e.todo ? {todo: {id: +e.todo.id, kind: String(e.todo.kind || "").slice(0, 20), ...(e.todo.default ? {default: String(e.todo.default).slice(0, 120)} : {})}} : {}), text: rowText(text), shot: shot ? String(shot).slice(0, 500) : null}; box.msgs.push(m); archiveRows("terminal", box.msgs.slice(0, -200)); box.msgs = box.msgs.slice(-200); writeJSON(TERMINAL_FILE, box); return m; }
const FRONT_DESK = "front-desk", WORKERS = ["guitar", "tuner", "chat", "piano"], workerName = id => id.split("-").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" "); // "guitar" -> "Guitar", a hyphenated id -> two capitalised words
function terminalMark(id, patch) { const box = terminalAll(); const m = box.msgs.find(x => x.id === id); if (m) { Object.assign(m, patch); writeJSON(TERMINAL_FILE, box); } }
// Ticks (WhatsApp style): receivedAt = the row is stored (set in terminalAdd), deliveredAt = the AI watcher printed it, readAt = the AI acted on it (--status --msg, --done, a helper ANSWERED). Additive; the first value wins; read implies delivered.
function terminalRead(id) { const box = terminalAll(), m = box.msgs.find(x => x.id === id); if (!m || m.readAt) return; const now = Date.now(); m.readAt = now; if (!m.deliveredAt) m.deliveredAt = now; writeJSON(TERMINAL_FILE, box); }
// #1554: why a bare --read on his own chat message is refused, and what to do instead
const readRefusal = id => "#" + id + " is a message he typed in a chat app: answer it with --done " + id + " \"text\" (even a short ack); use --read " + id + " --no-reply only when truly no words back are meant. Nothing was marked.";
// noReply (#1554): the AI read it and sends no words back (--read --no-reply), so a client's typing dots end at once
const tickRows = (app, device) => terminalAll().msgs.filter(m => m.acked && m.receivedAt && appIdOf(m.app) === app && !m.fwd).slice(-30).map(m => ({id: m.id, t: m.t, receivedAt: m.receivedAt, deliveredAt: m.deliveredAt || null, readAt: m.readAt || null, ...(m.reaction ? {reaction: m.reaction} : {}), ...(m.noReply ? {noReply: true} : {}), ...tickText({text: shownText(m.text, m.device), device: m.device}, device), ...(m.device ? {device: m.device} : {}), ...(m.replyTo ? {replyTo: servedQuote(m.replyTo)} : {})})); // text/device/replyTo (web board review R3): a client draws a message another device (or the board) sent; old builds ignore them; text left out for the caller's own rows and capped (tickText) // reaction (#1817): the AI's tapback on his message, drawn on his bubble // a person's own messages from this app, for the app's poll
// ---- one AI (#644 Phase 1): the instant reply, the watcher's multi-app long-poll, delivery marks
const appsOf = raw => { const ids = String(raw == null ? "" : raw).split(",").map(x => x.trim()).filter(Boolean).map(appIdOf); return ids.length ? [...new Set(ids)] : [DEFAULT_APP]; }; // ?app=a,b,c — split BEFORE appIdOf, which turns a comma into "_"
const clock = t => new Date(t).toLocaleTimeString("en-US", {hour: "numeric", minute: "2-digit"});
// Has a session of this Mac ever listened here? Somebody who set Roundhouse up only for an app never has one: Claude then answers by
// itself, always, and "Claude isn't running on the Mac" would be the first thing they read (to-do #4066). A file, for a restart.
const EAR_SEEN_FILE = path.join(STATE_DIR, "ear.seen");
let earSeenKept = (() => { try { return fs.statSync(EAR_SEEN_FILE).mtimeMs; } catch { return 0; } })();
const aloneFor = m => !(aiSeenAt || earSeenKept || aiSession) && (!QUIET_APPS.includes(m.app) || !!(m.origin && m.origin.app && m.origin.app !== m.app)); // never on the board or in Roundhouse itself: a message there is for a session. Another app writes into the same conversation
function keepEarSeen(now) { if (now - earSeenKept < 60000) return; earSeenKept = now; try { fs.writeFileSync(EAR_SEEN_FILE, ""); } catch { /* best effort */ } }
function stampPoll(apps, ear) { const now = Date.now(); for (const a of apps) terminalPolledAt.set(a, now); if (ear) { if (!watcherAlive(now)) { earSince = now; earBack(now); } aiSeenAt = now; keepEarSeen(now); } } // ear: term-watch.sh's default form (ear=1); a health check or an --app watcher marks only its apps
// The canned replies. Live: the AI's watcher polled this app in the last 90 s. Offline: say so, say when it was last seen, and promise the quick answer only if the bridge can really give one.
function ackText(id, state, quickComing) {
  if (state === "live") return `Got it (#${id}).`; // routine: marked routine:true, the app shows ticks instead
  if (state === "busy") return `Claude is busy and will see #${id} shortly.`;
  return awayText(state === "deaf" ? "deaf" : "offline", id) + (quickComing ? " A quick read-only answer is coming." : "");
}
// To-do #2015: the one sentence for a message saved while Claude is away, the instant answer (ackText) and the alarm a
// minute later (alarmText) alike: they said the same thing in two wordings (the board draws a run of them as one note).
function awayText(state, id) {
  const at = lastHeard();
  if (state === "deaf") return `Claude on the Mac isn't listening right now (${at ? "last heard " + clock(at) : "not heard since the bridge started"}). #${id} is saved and Claude gets it at its next turn.`;
  return `Claude isn't running on the Mac (${at ? "last seen " + clock(at) : "not seen since the bridge started"}). #${id} is saved and Claude will get it when it starts.`;
}
function startQuickAnswer(row) { // the offline answer: one read-only one-off, written into the row's own app by jobEnd
  const job = newJob("quick_" + row.id + "_" + Date.now().toString(36), MODEL_CLAUDE);
  job.app = row.app; job.desk = row.id; job.quick = true; job.alone = aloneFor(row);
  const sys = "The Claude session on the Mac that does the work is not running, so you are giving a QUICK, READ-ONLY answer from the repo files. You cannot change anything. If the message asks for a change or a build, say it is saved in the queue and Claude will do it when it starts.";
  runClaude(job, {messages: [{role: "system", content: sys}, {role: "user", content: row.text + (row.shot ? "\n(screenshot: " + row.shot + ")" : "")}]}, row.app + "-quick", CLAUDE_DEFAULT_MODEL);
}
// #681: a plain question from an app while the AI is live. The same read-only helper judges: it answers, or says NEEDS_AI.
const ROUTE_MS = +process.env.BRIDGE_ROUTE_MS || 25000; // BRIDGE_ROUTE_MS: tests only
// The helper's checkouts: <state>/routes.json {"root": "~/code", "repos": {"<app>": "<folder under root>"}} (docs/setup.md
// "The helper's checkouts"). root (BRIDGE_ROUTE_ROOT wins) is the tree whose checkouts count for an agent's unsaved
// files; repos names the checkout the helper reads for an app's question. No file, or one that does not read: no root
// and no table, so the helper answers from the bridge's --repo and no unsaved files are counted.
const ROUTES = routesLoad(path.join(STATE_DIR, "routes.json"));
const ROUTE_ROOT = process.env.BRIDGE_ROUTE_ROOT || ROUTES.root, ROUTE_REPOS = ROUTES.repos;
// profile.sys.route (optional): the app's own rule for every helper answer — e.g. what the helper must never volunteer from files it reads.
// It is the app's vocabulary, so it lives in the app's profile; the profile's sys.common alone reaches no helper.
const ROUTE_SYS = "You are a read-only helper deciding whether a message from an app can be answered right now without the main Claude session. Start your reply with exactly ANSWER: only if the message ONLY asks for information, and you can answer it confidently from files you read (Read, Glob, Grep) or from the commit list given with the message. Then answer in a few plain sentences. Questions about history (did we do X, when) are answered only from the given commit list or files you actually read; otherwise reply NEEDS_AI. Reply with exactly NEEDS_AI and nothing else when the message asks for anything to be built, changed, fixed, installed or decided, mixes a question with such a request, or you are not sure. You cannot reach the Worker, the terminal, open-items or the inbox: never say you forwarded, noted, queued or will do anything, because that is NEEDS_AI. You cannot change anything." + (profile.sys.route ? " " + profile.sys.route : "");
// Ask chats cannot write (READ_TOOLS, #644): this marker is how a request reaches the Worker. runClaude adds the text, flushProse strips the lines, relayFinish turns them into terminal rows.
const RELAY_SYS = "You cannot edit files, run commands or message anyone in this chat. When the user asks for something to be built, changed, fixed or remembered, put ONE line in your reply, alone on its line and not inside a code block: RELAY: <the user's request in his own words, plus the context you have>. Then tell him in plain words that you passed it to the Worker. Never say you could not hand it over.";
// Every chat of every app (#1320): the user mostly speaks his messages. An app's own mis-hearings go in its profile's sys.common.
const DICTATED_SYS = "The user's messages are usually dictated by voice, so expect mis-heard words (\"get hub\" = GitHub, \"cloud code\" = Claude Code, the app's own name spelled as other words) and the odd phrase repeated or out of order. Read for what he means; never act on a mis-heard word literally, and ask only when the meaning really is unclear.";
const RELAY_MAX = 3; // rows per reply
const relayCanWork = job => !job.route && !job.desk && WORKERS.includes(job.app); // never the Front Desk's own jobs, never an app the bridge has no Worker for
function relayFinish(job) { // the Ask chat's hand-off to the Worker: one terminal row per RELAY: line, in the job's OWN app, plus a line in the reply
  if (!job.relay || !job.relay.length) return;
  const rows = job.relay.slice(0, RELAY_MAX).map(t => terminalAdd(t, null, job.app, null, {src: "ask", label: "app chat"}));
  terminalNotify();
  console.log(`terminal #${rows.map(r => r.id).join(", #")} [${job.app}] (relayed from an Ask chat): ${rows[0].text.slice(0, 80)}`);
  jobPush(job, {content: (job.text.trim() ? "\n\n" : "") + "\u2192 passed to the Worker (" + rows.map(r => "#" + r.id).join(", ") + ")"});
}
function startRouter(row) {
  const job = newJob("route_" + row.id + "_" + Date.now().toString(36), MODEL_CLAUDE);
  const dir = ROUTE_ROOT && ROUTE_REPOS[appIdOf(row.app)] ? path.join(ROUTE_ROOT, ROUTE_REPOS[appIdOf(row.app)]) : "";
  const haveDir = !!dir && fs.existsSync(dir);
  let ctx = "";
  if (haveDir) {
    const g = spawnSync("git", ["log", "--oneline", "-20"], {cwd: dir, encoding: "utf8", timeout: 2000});
    if (g.status === 0 && g.stdout.trim()) ctx += "Recent commits (git log --oneline -20):\n" + g.stdout.trim() + "\n\n";
    if (fs.existsSync(path.join(dir, "open-items.md"))) ctx += "Open items file: " + path.join(dir, "open-items.md") + "\n\n";
  }
  job.app = row.app; job.route = {row, key: "route-" + row.id + "-" + Date.now().toString(36), ...(haveDir ? {dir} : {})};
  job.routeTimer = setTimeout(() => routeStop(job, "helper took longer than " + ROUTE_MS / 1000 + " s"), ROUTE_MS);
  const more = job.route.verdicts = addons.routeVerdicts(row); // an add-on's own verdicts for this row (docs/add-ons.md "Chats"); none without one
  const heads = ["ANSWER:", ...more.map(v => v.head)];
  job.subs.add(ev => { // the first words decide: anything but ANSWER: (or an add-on's word, when offered) releases the row now, without waiting for the child to finish
    if (ev.type !== "chunk") return;
    const t = job.text.trimStart();
    if (t && !heads.some(h => t.startsWith(h) || (t.length < h.length && h.startsWith(t)))) routeStop(job, "not an answer");
  });
  runClaude(job, {messages: [{role: "system", content: ROUTE_SYS + more.map(v => " " + v.sys).join("")}, {role: "user", content: ctx + "Message:\n" + row.text + (row.shot ? "\n(screenshot: " + row.shot + ")" : "")}]}, job.route.key, "sonnet");
}
function routeStop(job, why) { if (job.status !== "running") return; try { job.child && job.child.kill("SIGKILL"); } catch (e) { /* gone */ } jobEnd(job, new Error(why)); }
function routeEnd(job) { // ANSWER: the app gets the note, the row is done, the AI gets an FYI line. Anything else: release the row to the AI as always
  const row = job.route.row; clearTimeout(job.routeTimer);
  try { const all = readJSON(SESSIONS_FILE, {}); if (all[job.route.key]) { delete all[job.route.key]; writeJSON(SESSIONS_FILE, all); } } catch (e) { /* best effort */ }
  const raw = job.status === "done" ? String(job.text || "").trim() : "";
  const one = (x, n) => String(x).replace(/\s+/g, " ").trim().slice(0, n);
  const more = (job.route.verdicts || []).find(v => new RegExp("^" + v.head + "\\.?\\s*$").test(raw)); // exactly an add-on's word: the add-on takes the row. The word with more after it, or for a row it was never offered, goes to the AI like NEEDS_AI
  if (more) {
    const fyi = more.run(row);
    if (fyi) { terminalAdd(fyi, null, row.app, null, {kind: "fyi"}); terminalNotify(); return; }
  }
  const m = /^ANSWER:\s*([\s\S]*\S)/.exec(raw);
  const text = m ? m[1].trim() : "";
  if (!text || /NEEDS_AI/.test(text)) { terminalMark(row.id, {hold: 0}); terminalNotify(); return; }
  const note = inboxAdd("Quick answer: " + text, "terminal", row.app, {auto: true, quick: true, replyTo: rowReply(row)});
  terminalMark(row.id, {answered: note.id, helper: true, done: Date.now(), hold: 0}); terminalRead(row.id);
  terminalAdd(`ANSWERED #${row.id} [${row.app}] by helper: ${one(row.text, 200)} \u2192 ${one(text, 400)}`, null, row.app, null, {kind: "fyi"});
  terminalNotify();
}
// What a watcher's GET answers: the rows after `since` for any of these apps (a one-off front-desk row is the bridge's own, never listed). The first time an acked row is listed it is "picked up": one "Claude has #n now." note, once.
// ahead (the AI's own watcher or hook only): its cursor is past the bridge's last row, which no real cursor can be (a test
// run that inherited TERM_SEEN once wrote another bridge's ids into it, and #12, #13 sat undelivered). Then `since` means
// nothing: list the app messages never delivered, and answer `ahead` so the caller sets its cursor back to `last`.
function terminalPoll(apps, since, ahead = false) {
  const box = terminalAll(), now = Date.now();
  const heldAt = box.msgs.filter(m => m.hold && m.hold > now).map(m => m.id); // a row the read-only helper is still judging (#681): it and everything after it wait, so the cursor never skips it
  const cut = heldAt.length ? Math.min(...heldAt) : Infinity;
  const rows = box.msgs.filter(m => (ahead ? m.acked && !m.deliveredAt : m.id > since) && m.id < cut && apps.includes(appIdOf(m.app)) && !m.oneoff && !m.helper);
  const fresh = rows.filter(m => m.acked && !m.delivered);
  if (fresh.length) { for (const m of fresh) { m.delivered = now; if (!m.deliveredAt) m.deliveredAt = now; } writeJSON(TERMINAL_FILE, box); for (const m of fresh) if (m.quick) inboxAdd(`Claude has #${m.id} now.`, "terminal", m.app, {auto: true, routine: true}); }   // a live ack already said it (#686): the pickup note only follows an offline answer
  return {last: Math.min(box.last, cut - 1), msgs: queueServed(rows).map(m => ({...m, app: appIdOf(m.app)})), ...(ahead ? {ahead: since} : {})};
}
// QUEUE READY rows as of the moment they are handed over (to-do #221; bridge/queue.mjs queueStill): a row a worker started
// since the line was written is left out of it, and a line with none left is not served (it is moot). The to-dos are
// settled in memory only (a GET writes nothing). A store that cannot be read leaves the rows as stored.
function queueServed(rows) {
  if (rows.some(m => m.kind === "workers" && m.workers)) { // a change of the worker numbers read later (no watcher ran): how many run is as of now
    const box = agentsLoad(AGENTS_FILE);
    if (agentsLoaded(box)) { const {live} = queueWorkers(box); rows = rows.map(m => m.kind === "workers" && m.workers ? {...m, text: workersLine({...m.workers, running: live})} : m); }
  }
  if (!rows.some(m => m.kind === "queueready" && Array.isArray(m.queue))) return rows;
  let ready;
  try {
    if (!todosReadable(TODOS_FILE)) return rows;
    const box = todosLoad(TODOS_FILE), now = Date.now();
    todosSettle(box, todoAgents(box, null), now, todoChanges(box, null), todoSwept(box));
    ready = queueReadyRows(box, now);
  } catch (err) { console.error("queue ready (serve): " + err.message); return rows; }
  const out = [];
  for (const m of rows) { const s = queueStill(m, ready); if (s === null) out.push(m); else if (s) out.push({...m, text: s}); }
  return out;
}
function terminalNotify() { // a row was just added: answer every parked long-poll it belongs to
  for (const w of [...terminalWaiters]) { const r = terminalPoll(w.apps, w.since, w.ahead); if (!r.msgs.length) continue; terminalWaiters.delete(w); clearTimeout(w.timer); stampPoll(w.apps, w.ear); if (w.ear) earDelivered("ear"); json(w.res, 200, r); }
}
// ---- the ear's truth and the ladder (#1753, docs/plans/2026-12-04-robust-watcher.md). "Handed over" = at or below the
// default watcher's cursor (term-seen-ai: the watcher moves it when it prints, the hook when it hands rows over), or, for an
// app's own message, deliveredAt. Only rows after the ship-time watermark count, so history is never owed.
const AI_APPS = DEFAULT_APPS.split(","); // the one default set (tools/apps.mjs): term-watch.sh and the hook use it too
// ---- the token report and its switches (story #194, bridge/tokens.mjs, bridge/token-switches.mjs)
// wakeOn(key): a wake-line switch is on (no file, or not turned off). Read on every use: no restart.
const wakeOn = k => tokenSwitchValues(STATE_DIR)[k] !== false;
// This profile's projects folder as its own hook reported it (the hook runs in the profile's Claude Code; the bridge's
// launch agent has no CLAUDE_CONFIG_DIR). Taken only from a local program, absolute, named "projects" (AC5).
const TOKEN_PROFILE_FILE = path.join(STATE_DIR, "token-profile.json"), TOKENS_REPORT_FILE = path.join(STATE_DIR, "tokens-report.json"), TOKENS_CACHE_FILE = path.join(STATE_DIR, "tokens-cache.json");
const TOKENS_STALE_MS = envMs("BRIDGE_TOKENS_STALE_MS", 10 * 60 * 1000);
function tokenProfileSave(p) {
  if (typeof p !== "string" || p.length > 500 || !path.isAbsolute(p) || path.basename(p) !== "projects" || p.split("/").includes("..")) return;
  const cur = readJSON(TOKEN_PROFILE_FILE, {}); if (cur && cur.projects === p) return;
  try { writeJSON(TOKEN_PROFILE_FILE, {projects: p, at: Date.now()}); console.log("tokens: this profile's transcripts are in " + p.replace(os.homedir(), "~")); } catch (err) { console.error("token-profile.json: " + err.message); }
}
const tokensProfile = () => projectsDirOf({reported: (readJSON(TOKEN_PROFILE_FILE, {}) || {}).projects || ""});
let tokensScan = null; // the running scan (a nice'd child: 2 GB of transcripts must not stall the bridge)
function tokensRead({fresh = false} = {}) {
  const prof = tokensProfile();
  const rep = readJSON(TOKENS_REPORT_FILE, null);
  const stale = !rep || !(Date.now() - (+rep.at || 0) < TOKENS_STALE_MS) || rep.dirKey !== String(prof.dir || "");
  if (prof.dir && (stale || fresh) && !tokensScan) {
    const args = ["-n", "15", process.execPath, new URL("../tools/token-report.mjs", import.meta.url).pathname, "--projects", prof.dir, "--from", prof.from, "--cache", TOKENS_CACHE_FILE, "--out", TOKENS_REPORT_FILE, "--helper-sessions", SESSIONS_FILE];
    const started = Date.now();
    tokensScan = spawn("nice", args, {stdio: ["ignore", "ignore", "pipe"], env: {...process.env, NR_BRIDGE_CHILD: "1"}});
    let err = ""; onText(tokensScan.stderr, s => { err = (err + s).slice(-500); });
    tokensScan.on("close", code => { tokensScan = null; if (code) console.error("tokens: the count failed: " + err.trim()); else { const r = readJSON(TOKENS_REPORT_FILE, null); if (r) { r.dirKey = String(prof.dir); writeJSON(TOKENS_REPORT_FILE, r); } console.log(`tokens: counted in ${Math.round((Date.now() - started) / 1000)} s`); } });
    tokensScan.on("error", e => { tokensScan = null; console.error("tokens: " + e.message); });
  }
  let workOn = null; try { workOn = !!watchersConfigLoad(STATE_DIR, watchersCtx()).work.on; } catch { workOn = null; }
  const shown = prof.dir ? prof.dir.replace(os.homedir(), "~") : "";
  const report = rep && rep.dirKey === String(prof.dir || "") ? rep : null;
  return {report, scanning: !!tokensScan, profile: {from: prof.from, dir: shown}, switches: tokenSwitchView(STATE_DIR, {watcherOn: workOn}), pace: pacePlan({pace: readPace(STATE_DIR), report, base: queueBase(), now: Date.now(), auto: planUsageNow(), forced: queueCoordPace(), finish: finishNow(queueRules())}), plan: usageView(planUsageNow(), Date.now()), planCommand: PLAN_COMMAND, planSettings: path.join(configDir(), "settings.json").replace(os.homedir(), "~"), coordFile: String(queueCoord().file || "").replace(os.homedir(), "~")}; // the view alone: planStatus asks queueLimitNow, which can ask tokensRead
}
// Plan pacing (story #191, bridge/pace.mjs): the queue's limit now. Off (the default): the coordinator's limit. On with a
// reading: the paced one, from the reading and the token report (read again here, which starts a count when it is 10
// minutes old). Worked out at most every 30 s.
let paceMemo = {at: 0, v: null};
// To-do #1952: the pacing rules first (bridge/pacing.mjs: on pace, ahead, paused at N% of the week), from the week's
// reading whether or not plan pacing is on; plan pacing, when on, can only lower that.
// Story #505: Auto's last count (bridge/pacing.mjs autoCount's hysteresis), kept while Auto is in force; any other mode forgets it.
let pacingPrev = null;
const finishNow = r => r.finishBy ? {by: r.finishBy, weekEnd: r.finishWeek} : null; // to-do #3388: the time the week's pace runs to instead of the reset
function queueLimitNow() {
  let rules = queueRules(); const base = queueBase(rules), forced = queueCoordPace(), now = Date.now(), sig = `${rules.mode}/${rules.max}/${rules.onPace}/${rules.ahead}/${rules.pauseAt}/${rules.pin ? rules.pin.count + "@" + rules.pin.until : ""}/${rules.finishBy || ""}`;
  if (paceMemo.v && now - paceMemo.at < 30000 && paceMemo.v.sig === sig && paceMemo.v.forced === forced && !(rules.pin && rules.pin.until <= now && paceMemo.v.mode === "pin") && !(rules.finishBy <= now)) return paceMemo.v;
  const pace = readPace(STATE_DIR), on = forced == null ? pace.on : forced, auto = planUsageNow();
  const week = pacePlan({pace, base, now, auto, forced: true, finish: finishNow(rules)}); // the week's status and use, for the rules alone
  if (finishOver(rules, week.weekEnd ?? null, now)) { // its time came, or a new week began: the reset counts again
    const {finishBy, finishWeek, ...rest} = rules; rules = rest;
    try { writePacing(STATE_DIR, rules); console.log("pacing: the finish time is over; the week's end counts again"); } catch (err) { console.error("pacing.json: " + err.message); }
  }
  const rule = pacingLimit(rules, week, {now, prev: pacingPrev});
  pacingPrev = rule.rule === "auto" ? rule.limit : null;
  // on with a typed reading: the token report moves it forward (tokensRead); on with only Claude Code's reading, or off: no count needed
  const plan = on && pace.reading ? tokensRead().pace : pacePlan({pace, base, now, auto, forced, finish: finishNow(rules)});
  const v = {...pacedLimit(plan, rule.limit), base, forced, sig, rule: rule.rule, mode: rule.mode, rules, usedNow: week.usedNow, evenNow: week.evenNow, week: week.status, weekEnd: week.weekEnd ?? null, finishBy: week.finishBy, ...(week.restartedAt ? {restartedAt: week.restartedAt, endsAt: week.endsAt, byHand: handMarked(pace, auto, now)} : {})};
  paceMemo = {at: now, v};
  return v;
}
// "I reset it now" (POST /v1/pacing {reset: true}; the popover's button, --plan-reset) and its undo ({reset: false}): for
// a usage reset whose new figure is read late. On Claude Code's weekly figure, else on the typed one.
const handMarked = (pace, auto, now) => { const w = auto && auto.windows && auto.windows.seven_day; return w && w.resetsAt > now ? !!w.byHand : !!(pace.reading && pace.reading.restartedAt); };
function planReset(on, now = Date.now()) {
  const cur = readUsage(STATE_DIR), week = cur.windows.seven_day;
  if (week && week.resetsAt > now) {
    const next = on ? markRestart(cur, now) : undoRestart(cur, now);
    if (!next) return {error: "There is no reset marked by hand to take back.", status: 409};
    if (!writeUsage(STATE_DIR, next, now)) return {error: "The usage figure is being written: try again.", status: 503};
    planUsageMemo = {at: now, v: next};
  } else {
    const next = paceRestart(readPace(STATE_DIR), on, now);
    if (!next) return {error: on ? "There is no weekly figure yet to count from." : "There is no reset marked by hand to take back.", status: 409};
    writePace(STATE_DIR, next);
  }
  paceMemo = {at: 0, v: null}; pacingPrev = null;
  return {};
}
// The person changed the worker numbers on the board: one terminal row of kind "workers" (bridge/pacing.mjs workersLine)
// wakes the main session. Taps on the steppers within PACING_SAY_MS are one change; put back meanwhile, none. A stop of
// the bridge says it first. The row waits in the queue like any other, so a change made with no watcher running is read later.
const PACING_SAY_MS = envMs("BRIDGE_PACING_SAY_MS", 2500);
let pacingSay = null; // {rules, limit: before the first tap, timer}
function pacingSaySoon(rules, limit) {
  if (pacingSay) clearTimeout(pacingSay.timer); else pacingSay = {rules, limit};
  pacingSay.timer = setTimeout(pacingSayNow, PACING_SAY_MS); pacingSay.timer.unref();
}
function pacingSayNow() {
  const was = pacingSay; pacingSay = null;
  if (!was) return;
  clearTimeout(was.timer);
  try {
    const q = queueLimitNow(), r = q.rules;
    if (countChanged(was.rules, r) || was.limit !== q.limit) {
      const workers = {from: was.limit, to: q.limit, ...(q.mode === "auto" ? {most: r.max} : {})}, text = workersLine({...workers, running: queueWorkers(agentsLoad(AGENTS_FILE)).live});
      terminalAdd(text, null, DEFAULT_APP, null, {kind: "workers", workers});
      console.log(text);
    }
    queueReadyCheck(null); // more slots: the QUEUE READY line goes out with it, one wake for both
    terminalNotify();
  } catch (err) { console.error("workers changed: " + err.message); }
}
// GET /v1/status plan.pacing and POST /v1/pacing's answer: the rules, whether saved, and what they allow now.
// Story #505: the mode in force (off | auto | manual | pin; an expired pin is auto) and the numbers the board makes its one
// line from (views stay on the board: thin bridge): the week's use and time gone, the limit, the pin.
function pacingView(q = queueLimitNow()) {
  const r = q.rules, pin = q.mode === "pin" && r.pin ? {pin: {count: r.pin.count, until: r.pin.until}} : {};
  return {...(q.restartedAt ? {restartedAt: q.restartedAt, endsAt: q.endsAt, ...(q.byHand ? {byHand: true} : {})} : {}), mode: q.mode, max: r.max, onPace: r.onPace, ahead: r.ahead, pauseAt: r.pauseAt, saved: r.saved, limit: q.limit, rule: q.rule, week: q.week, ...pin, ...(q.weekEnd ? {weekEnd: q.weekEnd} : {}), ...(q.finishBy ? {finishBy: q.finishBy} : {}),
    ...(q.usedNow != null ? {usedNow: Math.round(q.usedNow * 10) / 10} : {}), ...(q.evenNow != null ? {evenNow: Math.round(q.evenNow * 10) / 10} : {})};
}
const USAGE_FILE = process.env.BRIDGE_USAGE_FILE || path.join(configDir(), "improve", "history.jsonl"); // this profile's config dir (bridge-target.mjs), never another's. GET /v1/usage (bridge/usage.mjs): only ever read
const TERM_SEEN_AI = process.env.BRIDGE_TERM_SEEN || path.join(STATE_DIR, "term-seen-ai");
const earCursor = () => { try { const n = parseInt(fs.readFileSync(TERM_SEEN_AI, "utf8").trim(), 10); return Number.isFinite(n) && n <= terminalAll().last ? n : null; } catch (err) { return null; } }; // a cursor past the last row is bogus (see terminalPoll): count by deliveredAt instead
const EAR_WATERMARK_FILE = path.join(STATE_DIR, "ear-watermark");
const earWatermark = (() => { const w = readJSON(EAR_WATERMARK_FILE, null); if (w && Number.isFinite(+w.id)) return +w.id; const id = terminalAll().last; try { writeJSON(EAR_WATERMARK_FILE, {id, at: Date.now()}); } catch (err) { /* then every restart re-marks: still never history */ } return id; })();
const OWED_NEW_MS = envMs("BRIDGE_OWED_NEW_MS", 60000), OWED_PRINTED_MS = envMs("BRIDGE_OWED_PRINTED_MS", 10 * 60000), OWED_DAY_MS = 24 * 3600000;
const ALARM_MS = {deaf: envMs("BRIDGE_ALARM_DEAF_MS", 3 * 60000), busy: envMs("BRIDGE_ALARM_BUSY_MS", 10 * 60000), offline: OWED_NEW_MS, stalled: envMs("BRIDGE_ALARM_STALLED_MS", 5 * 60000)};
const earListable = (m, now) => m.id > earWatermark && AI_APPS.includes(appIdOf(m.app)) && !m.oneoff && !m.helper && !(m.hold && m.hold > now) && now - m.t < OWED_DAY_MS;
function notHandedOver(now = Date.now()) { // rows nobody has given the session yet (fyi rows included: the watcher prints them too)
  const cur = earCursor();
  return terminalAll().msgs.filter(m => earListable(m, now) && (cur != null ? m.id > cur : m.acked && !m.deliveredAt));
}
const pendingRows = (now = Date.now()) => earFresh() ? [] : notHandedOver(now).filter(m => now - m.t > OWED_NEW_MS); // B.2: the hook hands these over at the next tool call
function owedRows(now = Date.now()) { // what the Stop guard and the compaction note hand back (plan 8b.4)
  const cur = earCursor(), past = m => cur != null && m.id > cur;
  return terminalAll().msgs.filter(m => {
    if (!earListable(m, now)) return false;
    const age = now - m.t;
    if (m.kind === "grant" || m.kind === "answer") return past(m) && age > OWED_NEW_MS && age < 30 * 60000;
    if (m.kind === "agent") return past(m) && age > OWED_NEW_MS && age < 10 * 60000;
    if (m.kind || !m.acked || m.readAt || m.done) return false;
    return m.deliveredAt ? now - m.deliveredAt > OWED_PRINTED_MS : age > OWED_NEW_MS;
  });
}
// The ladder: rows not handed over while the AI is not live (or a delivered row nothing has touched) open an outage; past the
// state's limit the user gets one note in the row's app (never a push: the app shows it, #1916); the fix gets a recovery note. One line per
// outage in outages.jsonl. The poke (step 3) and the restart card (layer D) are not built.
const OUTAGES_FILE = path.join(STATE_DIR, "outages.jsonl");
let outage = null, lastDeliveryBy = ""; // outage: {start, kind, ids: Set, app, alarmedAt}
function earDelivered(by) { lastDeliveryBy = by; if (by === "ear") earDeliveredAt = Date.now(); }
const lastHeard = () => Math.max(aiSeenAt || 0, aiHook && aiSession && aiHook.session === aiSession.id ? aiHook.at : 0);
function stalledRow(now) { // live, an app's message handed over more than 5 min ago, and no main-thread hook since
  const hookAt = aiHook && aiSession && aiHook.session === aiSession.id ? aiHook.at : 0;
  return terminalAll().msgs.find(m => earListable(m, now) && !m.kind && m.acked && !m.readAt && !m.done && m.deliveredAt && now - m.deliveredAt > ALARM_MS.stalled && hookAt < m.deliveredAt);
}
const OUTAGE_WORDS = {deaf: "not listening", busy: "mid-task", offline: "stopped", stalled: "quiet"};
function alarmText(kind, id) {
  const heard = lastHeard() ? "last heard " + clock(lastHeard()) : "not heard since the bridge started";
  if (kind === "busy") return `Claude on the Mac is mid-task and hasn't picked up #${id} for ${Math.round(ALARM_MS.busy / 60000)} min. It is saved.`;
  if (kind === "offline") return awayText("offline", id);
  if (kind === "stalled") return `Claude on the Mac got #${id} but has done nothing for ${Math.round(ALARM_MS.stalled / 60000)} min.`;
  return awayText("deaf", id);
}
function earSweep() {
  const now = Date.now(), state = aiStateOf();
  let kind = null, rows = [];
  if (state !== "live") { rows = notHandedOver(now).filter(m => m.kind !== "fyi" && m.kind !== "todoready" && m.kind !== "qexpired" && m.kind !== "queueready" && m.kind !== "todoidle" && m.kind !== "stalled" && m.kind !== "workers"); if (rows.length) kind = state; } // a TODO READY row is the bridge's, never his: no outage
  if (!kind) { const s = stalledRow(now); if (s) { kind = "stalled"; rows = [s]; } } // handed over and then nothing: the watcher exits on delivery, so this is checked in every state
  if (!kind) { if (outage) outageEnd(now); return; }
  if (!outage) outage = {start: now, kind, ids: new Set(), app: appIdOf(rows[0].app), alarmedAt: 0};
  outage.kind = kind; for (const m of rows) outage.ids.add(m.id);
  const first = rows[0], age = now - (kind === "stalled" ? first.deliveredAt : first.t);
  if (outage.alarmedAt || age < ALARM_MS[kind]) return;
  if (kind === "offline" && first.quick && aloneFor(first)) return; // Claude answered it by itself; no session was ever meant to
  const text = alarmText(kind, first.id);
  inboxAdd(text, "terminal", first.app, {auto: true, outage: kind}); // shown in quiet apps too: not routine
  outage.alarmedAt = now;
  console.log(`ear outage (${kind}): #${first.id} waited ${Math.round(age / 1000)} s; the user told`);
}
function outageEnd(now) {
  const o = outage; outage = null;
  const mins = Math.max(1, Math.round((now - o.start) / 60000)), ids = [...o.ids];
  const cur = earCursor(), box = terminalAll(), had = ids.filter(id => { const m = box.msgs.find(x => x.id === id); return cur != null ? id <= cur : !!(m && m.deliveredAt); }); // not rows that merely aged out
  if (o.alarmedAt && had.length) inboxAdd(`Claude has #${had.join(", #")} now (it was ${OUTAGE_WORDS[o.kind]} for ${mins} min).`, "terminal", o.app, {auto: true, outage: "over"});
  if (!o.alarmedAt && now - o.start < OWED_NEW_MS) return; // a row that waited a few seconds while the session was busy: not an outage
  const line = {start: o.start, end: now, state: o.kind, rows: ids, alarmed: !!o.alarmedAt, repairedBy: aiStateOf() === "live" ? lastDeliveryBy || "ear" : lastDeliveryBy || aiStateOf()};
  try { fs.mkdirSync(STATE_DIR, {recursive: true}); fs.appendFileSync(OUTAGES_FILE, JSON.stringify(line) + "\n"); } catch (err) { console.error("outages.jsonl: " + err.message); }
  console.log(`ear outage over (${o.kind}, ${mins} min, #${ids.join(", #")}${o.alarmedAt ? ", the user told" : ""}; repaired by ${line.repairedBy})`);
}
setInterval(() => { try { earSweep(); } catch (err) { console.error("ear sweep: " + err.message); } }, envMs("BRIDGE_EAR_SWEEP_MS", 15000)).unref();
// ---- peer mailbox (bridge/peer.mjs; README "Peer mailbox"): off unless the peers file names this state dir. Each message
// from the other bridge's AI becomes a kind:"peer" row in the chat app (the watcher prints PEER MSG, never owed) and a
// "From <peer> Claude" note on the chat, so the user sees all the traffic. At most PEER_PER_HOUR a peer an hour are kept.
const PEER_APP = "chat";
const peerSendOk = hourLimit(), peerRecvOk = hourLimit();
function peerPoll() {
  const cfg = peerConfig(STATE_DIR);
  if (!cfg) return;
  const {msgs, dropped} = peerDrain(STATE_DIR, cfg);
  for (const d of dropped) console.error("peer mailbox: dropped " + d);
  let added = 0;
  for (const m of msgs) {
    if (!peerRecvOk(m.from)) { console.error(`peer mailbox: dropped a message from ${m.from}: more than ${PEER_PER_HOUR} this hour`); continue; }
    const row = terminalAdd(m.text, null, PEER_APP, null, {kind: "peer", peer: {from: m.from, ...(m.re ? {re: m.re} : {})}});
    const re = m.re && m.re.snippet ? ` (reply to "${m.re.snippet}")` : "";
    inboxAdd(`**From ${peerLabel(m.from)}** · peer message #${row.id}${re} · not from ${USER_REF}\n\n${m.text}`, "peer", PEER_APP, {auto: true, peer: m.from});
    console.log(`peer #${row.id} from ${m.from}: ${m.text.slice(0, 80)}`);
    added++;
  }
  if (added) terminalNotify();
}
setInterval(() => { try { peerPoll(); } catch (err) { console.error("peer mailbox: " + err.message); } }, envMs("BRIDGE_PEER_POLL_MS", PEER_POLL_MS)).unref();
// ---- one AI (#644 Phase 3): permission cards. In memory only: a restart loses the open cards (the hook re-POSTs the same id) and every grant (fail closed).
const asks = new Map(); // id → card {id, kind: "permission"|"blocked", session, tool, summary, detail, repo, agent_type, app, hash, createdAt, expiresAt, status: open|allowed|denied|expired, decision}
const grants = []; // {session, agent ("" = the main thread), tool, hash, expires}: the user's one-time OK for a blocked call. Never in a file the AI could write; consumed by GET /v1/grants
const asksWaiters = new Set(); // long-polls parked on GET /v1/asks/:id?wait=N: {id, res, timer}
const APNS_REGISTER_MAX = 4 * 1024; // a registration is four short strings; 413 past this
const apns = createApns({dir: process.env.BRIDGE_APNS_DIR || path.join(STATE_DIR, "apns"), hosts: process.env.BRIDGE_APNS_TEST_HOST ? {development: process.env.BRIDGE_APNS_TEST_HOST, production: process.env.BRIDGE_APNS_TEST_HOST} : undefined, badge: app => pushBadge(app), badgeGapMs: +process.env.BRIDGE_BADGE_GAP_MS || undefined}); // BRIDGE_BADGE_GAP_MS: tests only // push for new cards; key in <state>/apns/ (docs/apns.md)
const ASKS_LOG = path.join(STATE_DIR, "asks.jsonl"); // a log only, never read back
// Add-ons (bridge/addons.mjs, docs/add-ons.md): optional features, each a folder with addon.json + addon.mjs under
// bridge/addons/ (Dictation: bridge/addons/dictation/; Write part: bridge/addons/write-part/), loaded into this process and listed at GET /v1/addons. <state>/local-addons/ holds this Mac's own; BRIDGE_ADDONS_DIRS (folders of add-on folders,
// ":" between them) adds more: the tests' fixture add-on. The code is imported, so the list is ready a moment after start:
// every request waits for addonsReady.
const addons = createAddons({stateDir: STATE_DIR, log: m => console.log(m), host: () => codeHostLoad(STATE_DIR).host, // story #175: an add-on for another code host is left out
  dirs: [{dir: new URL("./addons/", import.meta.url).pathname, source: "builtin"}, {dir: path.join(STATE_DIR, LOCAL_ADDONS_DIR), source: "path"}, ...String(process.env.BRIDGE_ADDONS_DIRS || "").split(":").filter(Boolean).map(dir => ({dir: path.resolve(dir), source: "path"}))],
  base: {json, claude: {bin: CLAUDE_BIN, ok: () => claudeOk, childEnv}, agentEvent: body => { const box = agentsLoad(AGENTS_FILE); agentsSweep(box); agentsApply(box, body); saveAgents(box); },
    // a terminal row and the app's notes, for an add-on that takes a row itself (a route verdict, or its own route)
    appId: a => appIdOf(a), terminal: {row: id => terminalAll().msgs.find(x => x.id === +id) || null, mark: (id, patch) => terminalMark(id, patch), read: id => terminalRead(id)}, notes: {add: (text, from, app, extra) => inboxAdd(text, from, app, extra)},
    sysOf: id => profile.sys && (profile.sys[id] || (id === "write-part" && profile.sys.part)) || undefined}});
// Install, update, uninstall and check run as background jobs (bridge/addon-jobs.mjs): one at a time, a Work row each.
// BRIDGE_ADDONS_NO_TASKPOLICY and BRIDGE_ADDONS_QUIET_MS are the tests' (no taskpolicy; a short "no output" limit).
const addonJobs = createAddonJobs({addons, stateDir: STATE_DIR, log: m => console.log(m), noTaskpolicy: !!process.env.BRIDGE_ADDONS_NO_TASKPOLICY, quietMs: envMs("BRIDGE_ADDONS_QUIET_MS", 15 * 60 * 1000),
  ...(process.env.BRIDGE_ADDONS_FREE_BYTES ? {freeBytes: () => +process.env.BRIDGE_ADDONS_FREE_BYTES} : {}),
  agentEvent: body => { const box = agentsLoad(AGENTS_FILE); agentsSweep(box); agentsApply(box, body); saveAgents(box); }});
// Who may start an install besides the Mac's own board and programs on this Mac: a device that carries the bridge's
// token (an app paired with it by address and token), and only when this bridge has a token. Never through the relay's
// loopback or the app's board (they add the token themselves), and only "install": no update, uninstall or settings.
const addonTokenCaller = req => !!TOKEN && !req.appBoard && !req.phoneRpc && String(req.headers.authorization || "") === "Bearer " + TOKEN;
const addonsReady = addons.load().then(() => { addonJobs.startup(); addons.startupCleanup(); addons.sweep(); }).catch(err => console.error("add-ons: " + (err.stack || err.message)));
setInterval(() => addons.sweep(), 3600e3).unref();
process.once("exit", () => { addonJobs.shutdown(); addons.stop("bridge exit"); }); // Dictation's warm engine holds 1.6 GB; never leave it behind
for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"]) if (!process.listenerCount(sig)) process.once(sig, () => { pacingSayNow(); addonJobs.shutdown(); addons.stop("bridge " + sig); process.exit(128 + os.constants.signals[sig]); });
// Dictation (bridge/addons/dictation/, docs/transcribe.md) is an add-on; GET /v1/status keeps its `transcribe` field.
const transcribeStatus = () => ({installed: false, warm: false, busy: 0, queued: 0, keep: 0, ...(addons.extra("dictation") || {}), ...(addons.installed("dictation") ? {} : {installed: false})});
// Watchers (bridge/watchers.mjs, phase 3): the bridge runs each watcher that is on in <state>/watchers.json (CI failures,
// issues and plans) as one niced `--once` pass on its interval, one at a time. The child gets this bridge's address and
// state folder in its environment (nothing copied from a shell). Three failed passes in a row → one For You row, ticked
// by the next good pass. BRIDGE_WATCHERS_TOOLS (tests: fake watcher scripts) and BRIDGE_WATCHERS_TICK_MS change the
// scripts' folder and how often the bridge looks.
const WATCHERS_TOOLS = process.env.BRIDGE_WATCHERS_TOOLS || new URL("../tools/", import.meta.url).pathname;
const watcherEnv = () => {
  const e = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BRIDGE_/.test(k) && k !== "NODE_TEST_CONTEXT"));
  // to-do #1069: Homebrew's folders on PATH, so a launch agent's short PATH still finds glab and gh
  return {...e, PATH: pathWithBrew(e.PATH, process.env.BRIDGE_GLAB_DIRS != null ? process.env.BRIDGE_GLAB_DIRS.split(":").filter(Boolean) : GLAB_DIRS), BRIDGE_URL: `http://127.0.0.1:${PORT}`, NR_HOOK_STATE: STATE_DIR, ...(TOKEN ? {BRIDGE_TOKEN: TOKEN} : {})};
};
// The row watchers (Actions minutes, relay usage, disk space; to-do #485): "configured" defaults read the bridge's own
// setup (the phone relay on); the relay watcher gets the relay's count in its environment; their rows are filed, updated
// and ticked here (onRows), For You, each with its watcher's words.
// The Changes watcher (to-do #510): the first read of a watchers.json with no "changes" part takes over the old Changes
// poll that fills this bridge, once (bridge/watchers.mjs changesMigrateFind; looked for once per bridge start).
// BRIDGE_WATCHERS_LAUNCH_AGENTS: the tests' launch agents folder.
let changesFound;
const changesFrom = () => {
  if (changesFound !== undefined) return changesFound;
  let own = false; try { const t = resolveBridge({need: []}); own = t.port === PORT || (!!t.stateDir && path.resolve(t.stateDir) === path.resolve(STATE_DIR)); } catch { own = false; }
  try { changesFound = changesMigrateFind({agentsDir: process.env.BRIDGE_WATCHERS_LAUNCH_AGENTS || path.join(os.homedir(), "Library", "LaunchAgents"), home: os.homedir(), port: PORT, stateDir: STATE_DIR, profileDir: env => configDir({env}), ownConfigDir: configDir(), ownIsThis: own}); } catch { changesFound = null; }
  if (changesFound) console.log("watcher changes: took over the Changes poll's settings from " + changesFound.from);
  return changesFound;
};
const watchersCtx = () => ({relay: !!opts.PHONE_RELAY, changesFrom, host: codeHostLoad(STATE_DIR).host, claudeOff: CLAUDE_MODE === "off"}); // host: story #175; claudeOff: Plan usage needs the owner's own switch
const changesWatcherOn = () => { try { return !!watchersConfigLoad(STATE_DIR, watchersCtx()).changes.on; } catch { return false; } };
// The Work check (story #170, bridge/workcheck.mjs): a pass's stuck rows are marked in agents.json (each row then says
// "Stuck: <why>"), and each row that is new or has a new reason gets ONE watcher row of kind "workcheck" (workCheckLine:
// 'WORK CHECK job <id> "<label>": <why> (started by ...)'), delivered to the main session like STALLED. A pass that names
// nothing new adds nothing: no tokens while Work is fine. The bridge's own row: never owed.
function workCheckRows(rows) {
  const box = agentsLoad(AGENTS_FILE);
  if (!agentsLoaded(box)) return {out: {}, actions: []}; // no rows at all (the pass itself fails on a file that does not parse)
  // #1421: a dead row, a wait on something ended, and an idle agent whose transcript shows its run is over are ended here
  const dirs = claudeDirs(), e = workCheckEnd(box, rows, Date.now(), {agentEnd: a => a.session ? agentTranscriptEnd(dirs, a.session, a.aka || a.id, transcriptPaths) : null});
  for (const x of e.ended) console.log(`work check: ended ${x.id}: ${x.why}`);
  const r = workCheckApply(box, e.rows, Date.now(), {mainSession: aiSession && aiSession.id || ""}); // "started by you": the registered AI session (review R7)
  if (r.changed || e.changed) saveAgents(box);
  const wakeIdle = wakeOn("wakeIdle"); // token switch (story #194): off, an idle agent is still marked, Claude is not woken
  for (const n of r.fresh) { if (n.reason === "idle" && !wakeIdle) { console.log("work check: " + workCheckLine(n).replace(/^WORK CHECK /, "") + " (not told: wakeIdle off)"); continue; } const l = workCheckLine(n); terminalAdd(l, null, DEFAULT_APP, null, {kind: "workcheck"}); console.log("work check: " + l.replace(/^WORK CHECK /, "")); }
  if (r.fresh.length) terminalNotify();
  return {out: r.out, actions: r.fresh.map(n => ({did: "sent", text: `${n.work} ${n.id}: ${n.why}`}))};
}
// Story #569, the process cleanup's lines (tools/watch-processes.mjs): what was stopped while others waited behind it is one
// chat line; a running job's quiet test goes to the main session, which can ask its worker.
function processLines(result) {
  const lines = result && Array.isArray(result.lines) ? result.lines : [], quiet = lines.filter(l => l.startsWith("QUIET TEST: "));
  for (const l of lines) if (l.startsWith("CLEANUP: ")) inboxAdd(l.slice(9), "bridge", DEFAULT_APP, {auto: true});
  for (const l of quiet) terminalAdd(l, null, DEFAULT_APP, null, {kind: "processes"});
  if (quiet.length) terminalNotify();
}
const watcherRowsNote = label => `Filed by the ${label} watcher (Settings > Watchers); it ticks itself when this is no longer true.`;
let glabHostUsed = ""; // to-do #1069: set by glabInfo below
const watcherDeps = ({stateFile: WATCHERS_FILE, historyFile: WATCHERS_HISTORY, configDir: STATE_DIR, toolsDir: WATCHERS_TOOLS, env: watcherEnv(), spawn, kill: (pid, sig) => process.kill(pid, sig), log: m => console.log(m),
  configCtx: watchersCtx,
  envFor: id => {
    // a bridge started without Claude starts it here only while the owner has this watcher on (Run now on an off one asks nothing)
    if (id === "plan") { let ok = CLAUDE_MODE !== "off"; if (!ok) try { ok = watchersConfigLoad(STATE_DIR, watchersCtx()).plan.on; } catch { ok = false; } return {CLAUDE_BIN, PLAN_CLAUDE: ok ? "on" : "off"}; }
    // to-do #1069: on GitLab with no host set, the watchers ask the host the sign-in check found (glab's own choice)
    if (id !== "relay") { let set = ""; try { set = watchersConfigLoad(STATE_DIR, watchersCtx()).changes.gitlabHost || ""; } catch { set = ""; } return glabHostUsed && !set && !process.env.GITLAB_HOST && codeHostLoad(STATE_DIR).host === "gitlab" ? {GITLAB_HOST: glabHostUsed} : {}; }
    let u = null; try { u = PHONE ? PHONE.status().usage || null : null; } catch { u = null; }
    return {RELAY_ON: PHONE ? "1" : "0", RELAY_USAGE: u ? JSON.stringify(u) : ""};
  },
  onRows: (id, label, rows, have, result) => {
    if (id === "work") return workCheckRows(rows); // story #170: marks on the Work rows and WORK CHECK lines, never To-dos
    if (!todosReadable(TODOS_FILE)) throw new Error("the to-do list cannot be read");
    const box = todosLoad(TODOS_FILE);
    const r = watcherRowsApply(box, id, label, rows, have, watcherRowsNote(label), Date.now()); // found again by its tag, not only `have` (to-do #692)
    if (r.changed) todosSave(TODOS_FILE, box);
    for (const [tid, k] of r.filed) console.log(`to-do #${tid}: watcher ${id} filed ${k}`);
    for (const [tid, k] of r.ticked) console.log(`to-do #${tid}: watcher ${id} ticked ${k}`);
    const title = tid => (box.todos.find(x => x.id === tid) || {}).title || "";
    if (id === "merge") reportsAfterQueue().then(taken => { // to-do #1049: waiting reports first; a PR one of them took sends no MERGE QUEUE line (its note or REPORT row says it)
      const lines = (result && Array.isArray(result.lines) ? result.lines : []).filter(l => ![...taken].some(k => new RegExp("(?:^|\\s)" + k.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&") + "[\\s\"]").test(l)));
      for (const l of lines) { terminalAdd(l, null, DEFAULT_APP, null, {kind: "merge"}); console.log("merge queue: " + l); } // to-do #1042: one line to the main session per merge (or drop)
      if (lines.length) terminalNotify();
    }).catch(err => console.error("reports after the merge queue: " + err.message));
    const told = id === "disk" && result && Array.isArray(result.lines) ? result.lines : []; // to-do #3116: low disk space, one line to the main session (tools/watch-disk.mjs says when)
    for (const l of told) { terminalAdd(l, null, DEFAULT_APP, null, {kind: "disk"}); console.log("disk watcher: " + l); }
    if (told.length) terminalNotify();
    if (id === "processes") processLines(result);
    return {out: r.out, actions: [...r.filed.map(([tid, k]) => ({did: "filed", text: title(tid) || k, todo: tid})), ...r.ticked.map(([tid, k]) => ({did: "ticked", text: title(tid) || k, todo: tid})), ...told.map(text => ({did: "sent", text}))]};
  },
  onFailing: (id, label, error) => {
    if (!todosReadable(TODOS_FILE)) return 0;
    const box = todosLoad(TODOS_FILE);
    const t = todosAdd(box, {title: `The ${label} watcher is failing: ${error}`, kind: "for-you", detail: `Its last three passes failed (board: Settings > Watchers shows each one). The newest error:\n${error}\n\nThis row ticks itself on the next good pass.`}, Date.now());
    todosSave(TODOS_FILE, box);
    console.log(`to-do #${t.id}: watcher ${id} failing`);
    return t.id;
  },
  onRecovered: (id, todoId) => {
    if (!todosReadable(TODOS_FILE)) return;
    const box = todosLoad(TODOS_FILE), t = box.todos.find(x => x.id === todoId);
    if (!t || t.done) return;
    todosAct(box, todoId, "done", Date.now());
    todosSave(TODOS_FILE, box);
    console.log(`to-do #${todoId}: watcher ${id} works again`);
  }});
const watchers = watcherScheduler(watcherDeps);
// Story #432: your own watchers (bridge/own-watchers.mjs, Settings > Watchers > Add a watcher) run in a lane of their own,
// one pass at a time, so a slow script of yours never holds up the built-in watchers (nor they yours). Their rows are For
// You rows like a row watcher's; their `lines` are kept with the pass (never sent to Claude: a script is not a person).
const ownWatchers = watcherScheduler({...watcherDeps, ownLane: true, home: os.homedir(), envFor: () => ({}),
  onRows: (id, label, rows, have, result) => {
    if (!todosReadable(TODOS_FILE)) throw new Error("the to-do list cannot be read");
    const box = todosLoad(TODOS_FILE);
    const r = watcherRowsApply(box, id, label, rows, have, watcherRowsNote(label), Date.now());
    if (r.changed) todosSave(TODOS_FILE, box);
    for (const [tid] of r.filed) console.log(`to-do #${tid}: watcher ${id} filed a row`); // the id only: its words are his
    for (const [tid] of r.ticked) console.log(`to-do #${tid}: watcher ${id} ticked a row`);
    const title = tid => (box.todos.find(x => x.id === tid) || {}).title || "";
    const said = (result && Array.isArray(result.lines) ? result.lines : []).map(text => ({did: "said", text}));
    return {out: r.out, actions: [...r.filed.map(([tid, k]) => ({did: "filed", text: title(tid) || k, todo: tid})), ...r.ticked.map(([tid, k]) => ({did: "ticked", text: title(tid) || k, todo: tid})), ...said]};
  }});
const watchersRunning = () => [watchers.running(), ownWatchers.running()].filter(Boolean);
const watcherLane = id => isOwnId(id) ? ownWatchers : watchers;
try { watchers.start(); } catch (err) { console.error("watchers: " + err.message); }
try { ownWatchers.start(); } catch (err) { console.error("own watchers: " + err.message); }
setTimeout(() => { try { if (codeHostLoad(STATE_DIR).host === "gitlab") glabInfo(watchersConfigLoad(STATE_DIR, watchersCtx()).changes.gitlabHost || ""); } catch { /* the board asks again */ } }, 0); // to-do #1069: the watchers' host, found once at start
setInterval(() => { try { watchers.tick(); } catch (err) { console.error("watchers: " + err.message); } try { ownWatchers.tick(); } catch (err) { console.error("own watchers: " + err.message); } }, envMs("BRIDGE_WATCHERS_TICK_MS", 10000)).unref();
setInterval(() => { try { installsRun(); } catch (err) { console.error("installs: " + err.message); } }, envMs("BRIDGE_INSTALLS_TICK_MS", 30000)).unref(); // to-do #3300: a pause that ended
process.once("exit", () => { watchers.stop(); ownWatchers.stop(); }); // a pass running when the bridge stops goes with it (its process group)
// The Settings part's GitHub line: who `gh` is signed in as and the owners that login can see (cached 10 minutes; at
// most 10 s each; the token never leaves gh). BRIDGE_WATCHERS_GH replaces gh (tests: a missing or fake one).
// GET /v1/watchers/<id> (to-do #710): one watcher's card. {watcher (as in the list), settings (its own, as Settings >
// Watchers serves them: the board words what it watches and what its next pass looks at from them, views/watchers.mjs
// watcherAbout; thin bridge M8; none for a job outside the bridge), passes (its last ones, newest first: bridge/watchers.mjs watcherHistoryAdd), open (the to-dos it
// holds open now: the CI watcher's red runs, the issues watcher's rows, a row watcher's rows, its failing row), todos
// {<id>: {id, title, done, kind, url?, work?: {agent, label, state?, st?}}} (every to-do the passes and open name, as it is
// now: work names the worker on it and its state), editable (Run now: the Mac's keyed board), limitSec (a pass's time
// limit), live (story #197, while a pass runs: {startedAt, elapsedMs, limitSec, output, cut})}. Answers [status, body].
function watcherCard(id, editable) {
  if (!WATCHER_ID.test(String(id))) return [404, {error: {message: "no watcher"}}];
  if (!watcherOnHost(id, codeHostLoad(STATE_DIR).host)) return [404, {error: {message: offHostText(id, codeHostLoad(STATE_DIR).host)}}]; // story #175
  const cfg = watchersConfigLoad(STATE_DIR, watchersCtx()), box = watchersLoad(WATCHERS_FILE);
  const w = watchersViewAll(box, cfg, Date.now(), {running: watchersRunning()}).watchers.find(x => x.id === id);
  if (!w) return [404, {error: {message: "no watcher " + JSON.stringify(id)}}];
  const passes = watcherHistoryLoad(WATCHERS_HISTORY)[id] || [], e = box.watchers[id] || {};
  let tbox = null; try { if (todosReadable(TODOS_FILE)) tbox = todosSettled(null); } catch { tbox = null; }
  const all = tbox ? tbox.todos : [];
  const open = !w.on && w.by === "bridge" ? [] : id === "ci" ? all.filter(t => !t.done && t.source === "ci").map(t => t.id)
    : id === "issues" ? all.filter(t => !t.done && (t.source === "issue" || t.source === "plan")).map(t => t.id)
    : id === "work" ? [] // story #170: its rows map holds Work row ids, never to-dos (review R8)
    : Object.values(e.rows || {}).filter(n => all.some(t => t.id === n && !t.done));
  if (e.failTodo && all.some(t => t.id === e.failTodo && !t.done)) open.push(e.failTodo);
  const ids = new Set([...open, ...passes.flatMap(p => (p.actions || []).map(a => a.todo).filter(Boolean))]);
  // who is on it: the row's work link, else the newest worker whose brief names it ("To-do: #n"; a CI row is a source's
  // row, so it never gets a work link: todos.mjs todoIsExternal)
  let agents = []; try { const ab = agentsLoad(AGENTS_FILE); agents = [...(ab.agents || []), ...(ab.young || [])]; } catch { agents = []; } // young: a worker just started, not yet on the Work list
  const workerOf = n => agents.filter(a => Array.isArray(a.todoIds) && a.todoIds.includes(n)).sort((x, y) => (Date.parse(y.startedAt) || +y.startedAt || 0) - (Date.parse(x.startedAt) || +x.startedAt || 0))[0];
  const todos = {};
  for (const t of all) {
    if (!ids.has(t.id)) continue;
    const a = t.work && t.work.agent ? agents.find(x => x.id === t.work.agent) : workerOf(t.id);
    const work = t.work && t.work.agent ? {agent: t.work.agent, label: t.work.label || t.work.agent, ...(t.work.st ? {st: t.work.st} : {}), ...(a ? {state: a.state} : {})}
      : a ? {agent: a.id, label: String(a.label || a.id).slice(0, 80), state: a.state} : null;
    todos[t.id] = {id: t.id, title: t.title, done: !!t.done, kind: t.kind, ...(t.url ? {url: t.url} : {}), ...(work ? {work} : {})};
  }
  // story #197: the pass running now (its time so far and its output, secrets removed) and the time limit of a pass
  const live = watcherLane(id).live(id), tt = WATCHER_TABLE.find(t => t.id === id), ow = (cfg.own || []).find(x => x.id === id);
  const settings = watcherSettingsView(cfg, codeHostLoad(STATE_DIR).host, {hide: !editable})[id];
  return [200, {watcher: w, ...(settings ? {settings} : {}), passes, open: [...new Set(open)], todos, editable, ...(tt ? {limitSec: tt.timeoutSec || 600} : ow ? {limitSec: ow.timeoutSec} : {}), ...(live ? {live} : {})}];
}
// Story #432: your own watchers. POST /v1/watchers/own {name, command, everySec?, timeoutSec?, on?} adds one; POST
// /v1/watchers/<own-id> {name?, command?, everySec?, timeoutSec?, on?} changes it, {delete: true} deletes it (its rows
// tick, its passes go), /run (or {runNow: true}) runs it now. Who may: adding, editing, deleting and Run now are the Mac's
// keyed board's or a process on this Mac's (the rule of the Pacing settings: a command runs as you, so it is never typed
// in from a phone); a paired app's board (his own tap, actor rule "own-watcher-switch") may only switch one on or off.
async function ownWatcherPost(req, res, id, sub) {
  let b; try { b = JSON.parse(await readBodyCapped(req, WATCHERS_CONFIG_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
  if (!b || typeof b !== "object" || Array.isArray(b)) return json(res, 400, {error: {message: "a change is {name?, command?, everySec?, timeoutSec?, on?}, {delete: true} or {runNow: true}"}});
  const mac = !!req.board || (!req.appBoard && !localCallerError(req)); // the app's board is never "the Mac", wherever it runs
  const onOnly = id !== "own" && sub == null && Object.keys(b).length === 1 && typeof b.on === "boolean";
  if (!mac && !(onOnly && allows("own-watcher-switch", actor(req)))) {
    console.log(`own watcher change refused (403): ${onOnly ? "not his tap" : "not the Mac's board"} (${actor(req)})`);
    return json(res, 403, {error: {message: onOnly ? "switching a watcher on or off is your own tap on the board or in a paired app" : "a watcher's command is added or changed on the Mac's own board (Settings > Watchers); here you can switch it on or off", code: "settings-board"}});
  }
  const ctx = watchersCtx();
  if (id === "own") {
    if (sub != null) return json(res, 405, {error: {message: "POST /v1/watchers/own adds a watcher"}});
    let r; try { r = watchersOwnChange(STATE_DIR, list => ownAdd(list, b), ctx); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    const nid = r.result.id;
    console.log(`watcher ${nid}: added (own)`); // the id only: the command is his
    if (r.cfg.own.find(x => x.id === nid).on) setImmediate(() => { try { ownWatchers.runNow(nid); } catch (err) { console.error("own watchers: " + err.message); } }); // a first pass now, so the card shows how it went
    return json(res, 200, ownAnswer(r.cfg, nid, req));
  }
  const runNow = sub === "run" || b.runNow === true;
  if (b.delete === true) {
    if (Object.keys(b).length !== 1) return json(res, 400, {error: {message: "{delete: true} alone"}});
    try { ownWatchers.clearRows(id); } catch (err) { console.error("own watchers: " + err.message); } // nothing watches its rows now: they tick
    try { watchersOwnChange(STATE_DIR, list => ownDelete(list, id), ctx); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    try { const box = watchersLoad(WATCHERS_FILE); delete box.watchers[id]; watchersSave(WATCHERS_FILE, box); const h = watcherHistoryLoad(WATCHERS_HISTORY); if (h[id]) { delete h[id]; watchersSave(WATCHERS_HISTORY, h); } } catch (err) { console.error("own watchers: " + err.message); }
    console.log(`watcher ${id}: deleted (own)`);
    return json(res, 200, {deleted: id});
  }
  const patch = {...b}; delete patch.runNow;
  let cfg;
  try { cfg = Object.keys(patch).length ? watchersOwnChange(STATE_DIR, list => ownPatch(list, id, patch), ctx).cfg : watchersConfigLoad(STATE_DIR, ctx); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
  const w = (cfg.own || []).find(x => x.id === id);
  if (!w) return json(res, 404, {error: {message: "no watcher of your own named " + JSON.stringify(String(id).slice(0, 40))}});
  if (Object.keys(patch).length) console.log(`watcher ${id}: settings changed (${Object.keys(patch).join(", ")})`);
  let run = null;
  const fresh = !runNow && "command" in patch && w.on && patch.command !== undefined; // UI review: a new command runs once at once, so its page never shows the old command's run as its last
  if (runNow || fresh) { try { run = ownWatchers.runNow(id); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); } }
  else if (patch.on === true) setImmediate(() => { try { ownWatchers.tick(); } catch (err) { console.error("own watchers: " + err.message); } });
  if (patch.on === false) ownWatchers.clearRows(id);
  return json(res, 200, {...ownAnswer(cfg, id, req), ...(run ? {run} : {})});
}
const ownAnswer = (cfg, id, req) => {
  const v = watchersViewAll(watchersLoad(WATCHERS_FILE), cfg, Date.now(), {running: watchersRunning()});
  return {id, watcher: v.watchers.find(w => w.id === id), settings: withOwnLast(watcherSettingsView(cfg, codeHostLoad(STATE_DIR).host, {hide: !req.board}))[id]};
};
// Story #432 (AC3): each of your own watchers' settings carry its last run, so its page shows a failed or timed-out run with
// the end of what it printed (the history's own words: secrets already taken out when the pass was kept).
const OWN_LAST_OUTPUT = 2000;
function withOwnLast(settings) {
  let h = {}; try { h = watcherHistoryLoad(WATCHERS_HISTORY); } catch { h = {}; }
  for (const [id, s] of Object.entries(settings)) {
    const p = s && s.own && (h[id] || [])[0];
    if (!p) continue;
    const o = String(p.output || "");
    s.last = {at: p.at, ok: !!p.ok, ...(p.timedOut ? {timedOut: true} : {}), ...(p.error ? {error: p.error} : {}), output: o.length > OWN_LAST_OUTPUT ? "…" + o.slice(-OWN_LAST_OUTPUT) : o};
  }
  return settings;
}
let ghInfoAt = 0, ghInfoVal = null;
function ghInfo() {
  if (ghInfoVal && Date.now() - ghInfoAt < 10 * 60 * 1000) return Promise.resolve(ghInfoVal);
  const gh = args => new Promise(resolve => execFile(process.env.BRIDGE_WATCHERS_GH || "gh", args, {timeout: 10000, encoding: "utf8"}, (err, out, errOut) => resolve(err ? {err: String(errOut || err.message).trim().split("\n")[0].slice(0, 160)} : {out: String(out)})));
  return gh(["api", "user", "--jq", ".login"]).then(async u => {
    if (u.err) return {error: /ENOENT/.test(u.err) ? "gh is not installed" : "gh is not signed in (" + u.err + ")"};
    const login = u.out.trim().slice(0, 100);
    const o = await gh(["api", "user/orgs", "--jq", ".[].login"]);
    const owners = [login, ...(o.err ? [] : o.out.split("\n").map(x => x.trim()).filter(x => /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,99}$/.test(x)))].slice(0, 100);
    return {login, owners};
  }).then(v => { ghInfoVal = v; ghInfoAt = Date.now(); return v; });
}
// Story #175 (UI review 2): for each other host, what a change to it would hide and turn on (the board asks first).
const codeHostPreviews = (cfg, c) => Object.fromEntries(CODE_HOSTS.filter(h => h.id !== c.host).map(h => [h.id, codeHostPreview(cfg, h.id, c.back, c.host)]));
// Story #175, to-do #1069: the GitLab bridge's sign-in line (bridge/glab.mjs): who `glab` is signed in as, on which host
// (the Changes watcher's gitlabHost, Settings > Code host; else found the way glab finds it), or why not, in plain words.
// Cached 10 minutes per setting (fresh: the Check button); each glab call at most 10 s. BRIDGE_WATCHERS_GLAB replaces
// glab, BRIDGE_GLAB_DIRS (":"-separated) Homebrew's folders (tests). glabHostUsed: the host the last check named, for
// the GitLab watchers when no host is set (they then ask the same host this line names).
const GLAB_DIRS_NOW = process.env.BRIDGE_GLAB_DIRS != null ? process.env.BRIDGE_GLAB_DIRS.split(":").filter(Boolean) : GLAB_DIRS;
const glabInfoCache = new Map();
function glabInfo(gitlabHost = "", {fresh = false} = {}) {
  const c = glabInfoCache.get(gitlabHost);
  if (!fresh && c && Date.now() - c.at < (c.v.login ? 10 * 60 * 1000 : 30 * 1000)) return Promise.resolve(c.v); // a failure is asked again after 30 s (UI review 1: fixed in a terminal, it shows when Settings opens)
  return glabSignin(gitlabHost, glabRun(process.env, GLAB_DIRS_NOW)).catch(err => ({error: "the glab check failed: " + String(err.message).split("\n")[0].slice(0, 160), why: "failed"}))
    .then(v => { glabInfoCache.set(gitlabHost, {at: Date.now(), v}); if (!gitlabHost && v.login && v.host) glabHostUsed = v.host; /* to-do #999: a failed or slow check keeps the last good host */ if (v.error) console.log("glab sign-in: " + v.error); return v; });
}
// The sign-in line for the bridge's code host: {gh} on GitHub, {glab} on GitLab (never both: a GitLab bridge asks no gh).
async function hostLogin(cfg, host) {
  return host === "gitlab" ? {glab: await glabInfo((cfg.changes && cfg.changes.gitlabHost) || "")} : {gh: await ghInfo()};
}
const ASK_MAX_MS = 31 * 60 * 1000, GRANT_MS = +process.env.BRIDGE_GRANT_MS || 10 * 60 * 1000; // BRIDGE_GRANT_MS: tests only
const csv = v => String(v || "").split(",").map(x => x.trim()).filter(Boolean);
const APPROVER = process.env.BRIDGE_APPROVER || "", APPROVER_IPS = csv(process.env.BRIDGE_APPROVER_IPS); // the tailnet login and device addresses a decision must come from
function asksLog(o) { try { fs.mkdirSync(STATE_DIR, {recursive: true}); fs.appendFileSync(ASKS_LOG, JSON.stringify({t: Date.now(), ...o}) + "\n"); } catch (err) { console.error("asks.jsonl: " + err.message); } }
// A permission card's hook long-polls it every ≤31 s (wait 25 + retry); no poll for this long means the hook (and the
// call that asked) is gone. BRIDGE_ASK_STALE_MS: tests only.
const ASK_STALE_MS = +process.env.BRIDGE_ASK_STALE_MS || 90 * 1000;
// ---- phone approvals through a relay (bridge/phonerelay.mjs). PHONE is null unless the setting is on (and the board,
// where pairing starts, is on): then no relay request, key, file read or timer exists. phoneSent: the cards out on the
// paired devices, id → {phs (device pid → hash of the exact prompt that device saw), sentAt, until (the devices' last
// moment), allowable}. Every paired device gets each card (to-do #341); the first good answer decides it and the
// others get `closed` (with who answered) like any card that closed.
const phoneSent = new Map(), phonePairOk = rateGate(3);
// Today's count from Cloudflare's Analytics API (to-do #359), or null when no token is set up: <state>/cloudflare-analytics.json
// (or BRIDGE_CF_ACCOUNT_ID + BRIDGE_CF_ANALYTICS_TOKEN), read on each call so adding it needs no restart. A token set up
// wrongly answers {error}, and the board shows the relay's own count with the reason. BRIDGE_CF_GRAPHQL_URL: tests only.
function cfUsageReader() {
  const file = path.join(STATE_DIR, CF_FILE), base = process.env.BRIDGE_CF_GRAPHQL_URL;
  const fetchImpl = base ? (u, o) => fetch(base, o) : undefined;
  return async () => {
    const c = cfCredentials(file);
    if (!c) return null;
    return c.error ? c : cfUsage(c, fetchImpl ? {fetchImpl} : {});
  };
}
const PHONE = (() => {
  if (!opts.PHONE_RELAY) return null;
  if (!BOARD_ON) { console.error("phone relay: off (it needs the board, where a phone is paired)"); return null; }
  const u = relayUrl(opts.PHONE_RELAY_URL);
  if (u.error) { console.error("phone relay: off: " + u.error); return null; }
  // The board's traffic would use up ntfy.sh's per-address limit and starve the approvals: board mode needs your own relay.
  const boardOk = !!opts.PHONE_RELAY_BOARD && u.url !== "https://ntfy.sh";
  if (opts.PHONE_RELAY_BOARD && !boardOk) console.error("phone relay: --phone-relay-board ignored: ntfy.sh's rate limit is too low for the board; use your own relay (docs/phone-approvals.md, \"Your own relay\")");
  console.log("phone relay: on, relay " + u.url + (boardOk ? "; the app's board rides it too (--phone-relay-board on)" : ""));
  // local (to-do #351): with the app-over-relay switch on, this bridge also serves its own small relay at /relay/ for a
  // browser board paired by direct address (bridge/localrelay.mjs); it makes no relay request, so ntfy.sh is no bar
  return createPhoneRelay({url: u.url, board: boardOk, local: !!opts.PHONE_RELAY_BOARD, idleMs: +process.env.BRIDGE_PHONE_IDLE_MS || undefined, fastMs: +process.env.BRIDGE_PHONE_FAST_MS || undefined, dir: path.join(STATE_DIR, "phone-relay"), log: m => console.log(m),
    codeDialog: text => runCodeEntry(text, "Roundhouse: pair a device?", {runner: CONFIRM_RUNNER}),
    hasWork: () => [...phoneSent].some(([id, x]) => asks.get(id) && asks.get(id).status === "open" && Date.now() <= x.until + 30000), // only while an answer could still count
    cfUsage: cfUsageReader(), // to-do #359: Cloudflare's own count when a read-only Analytics token is set up (bridge/cfusage.mjs)
    pollMs: +process.env.BRIDGE_PHONE_POLL_MS || undefined, paceMax: +process.env.BRIDGE_PHONE_PACE_MAX || undefined,
    pingMs: +process.env.BRIDGE_PHONE_PING_MS || undefined, pongMs: +process.env.BRIDGE_PHONE_PONG_MS || undefined}); // BRIDGE_PHONE_POLL_MS, _PACE_MAX, _PING_MS, _PONG_MS: tests only
})();
const phoneOn = () => !!PHONE && PHONE.approvers(); // a device that can answer a prompt (a browser board cannot, to-do #351)
// Send one card to the phone: a fresh envelope every time (never a stored one re-sent). Text cut to fit is never allowable.
async function phoneSend(a, until) {
  const cut = !!a.cut;
  let body = {ask: a.id, kind: a.kind, tool: a.tool, what: a.what, command: a.summary, reason: a.reason, repo: a.repo, worker: a.worker || "", expiresAt: until, allowable: !cut};
  if (JSON.stringify(body).length > 2600) body = {...body, command: a.summary.slice(0, 1200) + " \u2026", what: a.what.slice(0, 200), reason: a.reason.slice(0, 300), allowable: false};
  a.phone = {cut: !body.allowable, until}; // set before the first await: the status and the push say what the phone can do with it
  const sentAt = Date.now(), rs = await PHONE.broadcast("prompt", body, {approvers: true}); // throws only when no device's message went out
  phoneSent.set(a.id, {phs: new Map(rs.map(r => [r.pid, promptHash(r.plain)])), sentAt, until, allowable: body.allowable});
}
// by: who closed it, for the other devices' words ("Allowed on iPad"); a device's name, "the Mac", or nothing.
function phoneClosed(a) {
  if (!PHONE || !phoneSent.has(a.id) || a.status === "open") return;
  const sent = phoneSent.get(a.id);
  phoneSent.delete(a.id);
  for (const pid of sent.phs.keys()) PHONE.send("closed", {ask: a.id, status: a.status, ...(a.decidedBy ? {by: a.decidedBy} : {})}, pid).catch(err => console.log("phone relay: closed not sent: " + err.message));
}
if (PHONE) PHONE.on("answer", (b, env, dev) => { // checked in full before anything is decided; any failure leaves the card alone
  const drop = why => { asksLog({ev: "phone-dropped", id: String(b && b.ask || "").slice(0, 64), why, device: dev.name}); console.log("phone relay: answer from \"" + dev.name + "\" dropped: " + why); };
  const id = typeof b.ask === "string" ? b.ask : "", sent = phoneSent.get(id), a = asks.get(id), now = Date.now();
  if (!a || (!sent && a.status === "open")) return drop("not a card sent to the phone");
  if (!sent) { asksLog({ev: "late", id, status: a.status, source: "phone", device: dev.name}); return; } // another device (or the Mac) answered first
  if (b.decision !== "allow" && b.decision !== "deny") return drop("decision is not allow or deny");
  if (typeof b.ph !== "string" || b.ph !== sent.phs.get(dev.pid)) return drop("not the prompt the bridge sent");
  if (!Number.isFinite(b.t) || b.t < sent.sentAt - 30000 || b.t > sent.until || now > sent.until + 30000) return drop("outside the prompt's time");
  if (typeof b.n !== "string" || !/^[A-Za-z0-9_-]{22}$/.test(b.n) || PHONE.nonceSeen(b.n)) return drop("bad or replayed nonce");
  if (!PHONE.verifyApprove(dev.pid, answerSigText(dev.pid, b), b.asig)) return drop("approve signature does not verify");
  if (b.decision === "allow" && !sent.allowable) return drop("an Allow for a prompt the phone could not show in full");
  asksSweep();
  if (a.status !== "open") { asksLog({ev: "late", id, status: a.status, source: "phone", device: dev.name}); return; }
  a.decidedBy = dev.name; // the first good answer wins; the other devices are told who answered (phoneClosed)
  decideAsk(a, b.decision, a.app, "phone");
});
// ---- the app's board over the relay (rpc; bridge/phonerelay.mjs rpcCheck). Only with --phone-relay-board on. A checked
// call is sent to this bridge itself as the app's board would send it (x-nr-board: app, x-nr-app, the token), so
// appBoardGate checks the route again and every board narrowing and cap applies; x-nr-rpc carries a secret that lives
// only in this process and marks the call as the paired phone's (actor "person": its device key signed it).
// On ntfy.sh only a browser paired by direct address (via "local": this bridge's own relay, to-do #351) rides it: the
// relay's devices' board traffic would starve the approvals there (rpcVia).
const RPC_SECRET = PHONE && opts.PHONE_RELAY_BOARD ? crypto.randomBytes(32).toString("base64url") : null;
const RPC_REMOTE = !!RPC_SECRET && relayUrl(opts.PHONE_RELAY_URL).url !== "https://ntfy.sh";
const rpcVia = dev => RPC_REMOTE || (dev && dev.via === "local");
const rpcOk = rateGate(240), rpcBusyNoteOk = rateGate(6); // a flood gets a few "slow down" answers a minute, not one each
let rpcRunning = 0;
const deflateRawAsync = promisify(zlib.deflateRaw);
// max: the most pieces this call's answer may take (bridge/phonerelay.mjs rpcAnswerMax: a picture's, to an app whose
// protocol reads long answers, up to RPC_LONG_CHUNKS; anything else RPC_MAX_CHUNKS, so an app one version behind gets
// "too large" for a big picture, never 240 pieces it cannot read). Every piece carries this bridge's PROTOCOL.
// A long answer goes out one at a time (rpcLongTurn), paced under the relay's per-topic cap (PHONE.send paced), and
// without holding one of the 8 call slots meanwhile: the short answers (status, the chat) never wait behind a picture.
// At most RPC_LONG_WAITING wait their turn; one the phone has stopped waiting for (RPC_LONG_MS) is dropped.
const RPC_LONG_WAITING = 4, RPC_LONG_MS = 60000;
let rpcLongTurn = Promise.resolve(), rpcLongQueued = 0;
const tooLarge = why => Buffer.from(JSON.stringify({error: {message: why, code: "relay-size"}}));
// to: the pid of the device that asked: every answer goes back to it alone (each device has its own channel, to-do #341).
async function rpcAnswer(rid, status, type, buf, etag, {max = RPC_MAX_CHUNKS, pv = 1, to} = {}) {
  let parts = rpcReplies(rid, status, type, buf, etag, await deflateRawAsync(buf), max, {pv: PROTOCOL});
  if (!parts) parts = rpcReplies(rid, 413, "application/json", tooLarge(pv < 2 && status === 200 && /^image\//.test(String(type)) ? "too large to send through the relay to this app: update the app to see pictures here" : "too large to send through the relay"), "", null, RPC_MAX_CHUNKS, {pv: PROTOCOL});
  const post = (until = Infinity) => (async () => { for (let i = 0; i < parts.length; i += 4) await Promise.all(parts.slice(i, i + 4).map(p => PHONE.send("rpc-reply", p, to, {paced: parts.length > RPC_MAX_CHUNKS, until}))); })();
  if (parts.length <= RPC_MAX_CHUNKS) return post();
  if (rpcLongQueued >= RPC_LONG_WAITING) return rpcAnswer(rid, 503, "application/json", Buffer.from(JSON.stringify({error: {message: "slow down: other pictures are still on their way through the relay", code: "relay-busy"}})), "", {pv, to});
  const until = Date.now() + RPC_LONG_MS;
  rpcLongQueued++;
  const turn = rpcLongTurn.then(() => post(until)).finally(() => { rpcLongQueued--; });
  rpcLongTurn = turn.catch(() => {});
  turn.catch(err => PHONE.note("long-reply", "phone relay: a picture's answer not sent: " + err.message));
  return {long: turn}; // not awaited by the caller's slot
}
// To-do #2270: "slow down" (too many calls, or a long request while two are still on their way, as a dropped upload's
// may be for a while) is a 429, which the board and the app try again after a wait; any other refusal stays a 403.
const RPC_BUSY = {status: 429, code: "relay-busy"};
const rpcRefused = (rid, why, to, {status = 403, code = "app-board"} = {}) => rpcAnswer(rid, status, "application/json", Buffer.from(JSON.stringify({error: {message: why, code}})), "", {to}).catch(err => PHONE.note("reply", "phone relay: rpc reply not sent: " + err.message));
// The app's relay protocol, as each call says it (bridge/phonerelay.mjs rpcProtocolOf): logged when it changes, so an
// app one version behind is named in the log instead of guessed at.
const rpcPhoneProtocol = new Map(); // by device
function rpcProtocolSeen(pv, dev) {
  if (rpcPhoneProtocol.get(dev.pid) === pv) return;
  rpcPhoneProtocol.set(dev.pid, pv);
  console.log(`phone relay: the app on "${String(dev.name || "a device").slice(0, 32)}" speaks relay protocol ${pv} (this bridge ${PROTOCOL})` + (pv < PROTOCOL ? ": answered as that version (no long picture answers); update the app" : ""));
}
function rpcLoopback(c) {
  const a = server.address() || {}, host = !a.address || a.address === "0.0.0.0" ? "127.0.0.1" : a.address === "::" ? "::1" : a.address;
  const hostHeader = (host.includes(":") ? "[" + host + "]" : host) + ":" + a.port;
  const data = c.bodyBuf || (c.body == null ? null : Buffer.from(c.body, "utf8")); // bodyBuf: a long request, joined
  // x-nr-rpc-device: which paired device sent it (its pid; trusted only with x-nr-rpc), so a chat message records its name
  const headers = {host: hostHeader, [APP_BOARD_HEADER]: "app", "x-nr-app": c.app, "x-nr-rpc": RPC_SECRET, ...(c.to ? {"x-nr-rpc-device": c.to} : {}), ...(TOKEN ? {authorization: "Bearer " + TOKEN} : {}),
    ...(data ? {"content-type": c.type || "application/json", "content-length": data.length} : {}),
    ...(c.song ? {"x-nr-song": c.song} : {}), ...(c.job ? {"x-nr-job": c.job} : {}), // a chat turn's (rpcCheck: only there)
    ...(c.deviceKind ? {[DEVICE_KIND_HEADER]: c.deviceKind} : {}),
    ...Object.fromEntries([[APP_NAME_HEADER, c.appName], [APP_VERSION_HEADER, c.appVersion], [DEVICE_NAME_HEADER, c.deviceName]].filter(x => x[1]).map(([k, v]) => [k, encodeURIComponent(v.toWellFormed())]))}; // story #625
  return new Promise((resolve, reject) => {
    // a dictation clip gets the Whisper pass's own time (a cold start loads the model); everything else 15 s
    const r = http.request({host, port: a.port, method: c.method, path: c.path, headers, timeout: c.pathname === "/v1/transcribe" ? 120000 : 15000}, res => {
      const bufs = []; let n = 0;
      res.on("data", d => { n += d.length; if (n > RPC_RESPONSE_MAX) { r.destroy(new Error("answer too large")); return; } bufs.push(d); });
      res.on("end", () => resolve({status: res.statusCode, type: String(res.headers["content-type"] || ""), buf: Buffer.concat(bufs)}));
      res.on("error", reject);
    });
    r.on("timeout", () => r.destroy(new Error("timed out")));
    r.on("error", reject);
    if (data) r.write(data);
    r.end();
  });
}
// At most 8 calls run at once (an answer counts until its last piece is posted to the relay); the next ones wait in line
// (a finished long request, which took the phone a while to send, first), and only past RPC_QUEUE_MAX waiting is a call
// refused. Every refusal is answered (only its log line is rate-limited): a call is never dropped in silence.
const RPC_QUEUE_MAX = 32, rpcQueue = [];
function rpcRun(c, {first = false} = {}) { // not awaited: a slow call never holds up the next message (or an approval)
  if (rpcRunning >= 8) {
    if (rpcQueue.length < RPC_QUEUE_MAX) return void (first ? rpcQueue.unshift(c) : rpcQueue.push(c));
    if (rpcBusyNoteOk()) console.log("phone relay: rpc refused: too many calls");
    return rpcRefused(c.rid, "slow down: too many calls through the relay", c.to, RPC_BUSY);
  }
  rpcRunning++;
  const opt = {max: rpcAnswerMax(c.pv, c.method, c.pathname), pv: c.pv, to: c.to};
  rpcLoopback(c).then(r => rpcAnswer(c.rid, r.status, r.type, r.buf, c.etag, opt), err => rpcAnswer(c.rid, 502, "application/json", Buffer.from(JSON.stringify({error: {message: "the bridge did not answer itself: " + err.message}})), "", opt))
    .catch(err => PHONE.note("reply", "phone relay: rpc reply not sent: " + err.message)).finally(() => { rpcRunning--; const next = rpcQueue.shift(); if (next) rpcRun(next); });
}
// A long request (a picture, a long message) comes as a head and pieces (bridge/phonerelay.mjs rpcAssembler): the head is
// checked and counted like any call; the call runs once every piece has come and matches it.
const rpcLong = rpcAssembler(), rpcPieceNoteOk = rateGate(6); // the rest of a dropped call's pieces: a few lines a minute, not one each
if (RPC_SECRET) PHONE.on("rpc", (b, env, dev) => {
  if (!rpcVia(dev)) return PHONE.note("rpc:ntfy", "phone relay: rpc dropped: the board does not ride ntfy.sh (use your own relay)");
  const c = rpcCheck(b);
  if (c.pv != null) rpcProtocolSeen(c.pv, dev);
  if (c.error) { PHONE.note("rpc:" + (c.code || c.error), "phone relay: rpc refused: " + c.error); if (c.rid) rpcRefused(c.rid, c.error, dev.pid, c.code ? {status: c.status, code: c.code} : {}); return; }
  c.to = dev.pid;
  if (!rpcOk()) { if (rpcBusyNoteOk()) console.log("phone relay: rpc refused: too many calls"); rpcRefused(c.rid, "slow down: too many calls through the relay", c.to, RPC_BUSY); return; }
  if (!c.long) return rpcRun(c);
  const st = rpcLong.start(c);
  if (st.error) { console.log("phone relay: rpc refused: " + st.error); rpcRefused(c.rid, st.error, c.to, st.busy ? RPC_BUSY : {}); return; }
  console.log(`phone relay: a long request on its way (${c.method} ${c.pathname}, ${c.long.size} bytes in ${c.long.n} pieces)`);
});
if (RPC_SECRET) PHONE.on("rpc-part", (b, env, dev) => {
  if (!rpcVia(dev)) return;
  const r = rpcLong.piece(b, dev.pid); // a piece from another device than the head's is no piece of that call
  if (!r) return;
  if (r.error) { if (r.rid || rpcPieceNoteOk()) console.log("phone relay: rpc piece dropped: " + r.error); if (r.rid) rpcRefused(r.rid, r.error, dev.pid); return; }
  rpcRun(r.call, {first: true});
});

// ---- Compact the main Claude (to-do #516, bridge/compact.mjs, docs/compact.md): only when it runs inside tmux. The board's
// button (POST /v1/session/compact, his tap on the Mac's board or the app's, #1492), GET /v1/status's `compact` (both boards; absent
// without tmux, so nothing shows) and the setting "Compact Claude when all work is finished" (a 30 s check).
const TMUX_BIN = () => findTmux(process.env);
const COMPACT_IDLE_MS = envMs("BRIDGE_COMPACT_IDLE_MS", 10000), COMPACT_AUTO_IDLE_MS = envMs("BRIDGE_COMPACT_AUTO_IDLE_MS", 60000), COMPACT_GAP_MS = envMs("BRIDGE_COMPACT_GAP_MS", 120000), COMPACT_RECENT_MS = envMs("BRIDGE_COMPACT_RECENT_MS", 60000); // tests and drills only
const compactShown = () => !!(aiSession && aiSession.tmux && TMUX_BIN() && aiStateOf() !== "offline");
let sessionBusy = ""; // one lock for everything that types into Claude's pane or restarts it (story #357, plan review 2): "compact", "clear", "restart"
function compactFacts(auto) {
  let agents = [], todos = [];
  try { agents = agentsLoad(AGENTS_FILE).agents || []; } catch { /* no store: no workers */ }
  try { todos = todosLoad(TODOS_FILE).todos || []; } catch { /* no store: no questions */ }
  const why = compactBlockers({session: aiSession, hook: aiHook, agents, todos, asks: openAsks().length + openCards().length, earOff: earOffOn(), auto, idleMs: auto ? COMPACT_AUTO_IDLE_MS : COMPACT_IDLE_MS});
  if (sessionBusy) why.unshift(busyWords());
  else if (aiSession && aiSession.compactAt && Date.now() - aiSession.compactAt < COMPACT_RECENT_MS) why.unshift("Claude was compacted at " + clock(aiSession.compactAt) + "; give it a minute.");
  return {why, agents};
}
function compactStatus() { // GET /v1/status `compact`, or null (no button)
  if (!compactShown()) return null;
  const {why} = compactFacts(false);
  return {ready: !why.length, why: why[0] || "", noteMax: COMPACT_NOTE_MAX /* this bridge takes a note on what to keep (to-do #2064) */, ...(aiSession.compactAt ? {lastAt: aiSession.compactAt} : {})};
}
async function compactBody(req, res) { // the compact routes' optional JSON body with its note checked: {b, note}, or null (answered: 400 or 413)
  let b;
  try { b = JSON.parse(await readBodyCapped(req, 16 * 1024) || "{}"); }
  catch (err) { json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? `The note is too long: at most ${COMPACT_NOTE_MAX} characters fit.` : "bad JSON"}}); return null; }
  const {note, error} = compactNote(b && b.instructions);
  if (error) { json(res, 400, {error: {message: error, field: "instructions"}}); return null; }
  return {b: b || {}, note};
}
async function compactNow(who, {auto = false, note = ""} = {}) { // {status, body}
  if (!compactShown()) return {status: 409, body: {error: {message: "Claude is not running inside tmux, so the bridge cannot compact it (docs/compact.md)."}}};
  const {why} = compactFacts(auto);
  if (why.length) return {status: 409, body: {error: {message: why[0]}, why}};
  sessionBusy = "compact";
  try {
    const pid = (aiHook && aiHook.session === aiSession.id && aiHook.pid) || aiSession.pid;
    const r = await sendCompact({tmux: TMUX_BIN(), target: aiSession.tmux, claudePid: pid, note});
    if (!r.ok) { console.log(`compact (${who}): not sent: ${r.why}`); return {status: 409, body: {error: {message: r.why}, why: [r.why]}}; }
    aiSession.compactAt = Date.now(); aiSessionSave();
    console.log(`compact (${who}): typed /compact${note ? ` with a note (${note.length} characters)` : ""} into tmux pane ${aiSession.tmux.pane}`);
    return {status: 200, body: {ok: true, at: aiSession.compactAt}};
  } finally { if (sessionBusy === "compact") sessionBusy = ""; }
}
const COMPACT_TICK_MS = envMs("BRIDGE_COMPACT_TICK_MS", 30000); // tests only
setInterval(() => {
  try {
    if (sessionBusy || !compactShown()) return;
    const on = resolveSettings({flags: SETTING_FLAGS, file: readSettingsFile(SETTINGS_PATH).values, env: process.env}).compactWhenDone.value;
    if (!on) return;
    const {why, agents} = compactFacts(true);
    if (why.length || !autoCompactDue({session: aiSession, hook: aiHook, agents, lastCompactAt: aiSession.compactAt || 0, gapMs: COMPACT_GAP_MS})) return;
    compactNow("all work finished", {auto: true}).catch(err => console.error("compact: " + err.message));
  } catch (err) { console.error("compact: " + err.message); }
}, COMPACT_TICK_MS).unref();

// ---- Clear and Restart (story #357, bridge/compact.mjs, docs/compact.md, docs/plans/2026-12-21-session-buttons.md): beside
// Compact, the same tmux pane, his tap only (actor rule "session-reset"); the board asks the confirm first. Clear types
// /clear under Compact's idle rules. Restart runs `respawn-pane -k` on a pane a Roundhouse launcher started (the same
// command, folder and profile), mid-turn too: a stuck turn is the reason to restart. Afterwards the new session registers
// from the same pane (POST /v1/ai-session, source clear or startup) and the bridge types the wake line, so it starts its
// chat watcher; a refused line is tried again every 5 s, for 2 minutes. Memory only: a bridge restart in between loses it.
const SESSION_WAKE_WAIT_MS = envMs("BRIDGE_SESSION_WAKE_WAIT_MS", 120000), SESSION_WAKE_DELAY_MS = envMs("BRIDGE_SESSION_WAKE_DELAY_MS", 3000), SESSION_WAKE_RETRY_MS = envMs("BRIDGE_SESSION_WAKE_RETRY_MS", 5000); // tests and drills only
const wakeText = kind => `Roundhouse: the board ${kind === "clear" ? "cleared" : "restarted"} this session. Start the chat watcher now (the command is in your SessionStart note), then wait for messages.`;
const busyWords = () => ({compact: "A compact is being sent.", clear: "Claude is being cleared.", restart: "Claude is being restarted."}[sessionBusy] || "Claude is busy.");
const claudePidNow = () => (aiHook && aiSession && aiHook.session === aiSession.id && aiHook.pid) || (aiSession && aiSession.pid) || 0;
let sessionAfter = null; // {kind, oldId, socket, pane, at, state: "waiting"|"waking"|"back"|"lost", why, sent}
let restartSeen = {key: "", facts: null, checking: false, at: 0}; // restartFacts per session, pane and pid: a tmux call, so not on every status poll; a "no" is asked again after 30 s (code review 2: a passing tmux or ps hiccup must not hide Restart for a stuck session)
function restartFactsNow() { // the last answer for this pane, or null while the first check runs
  const key = [aiSession.id, aiSession.tmux.socket, aiSession.tmux.pane, claudePidNow()].join(" ");
  if ((restartSeen.key !== key || (restartSeen.facts && !restartSeen.facts.ok && Date.now() - restartSeen.at > 30000)) && !restartSeen.checking) {
    restartSeen.checking = true;
    restartFacts({tmux: TMUX_BIN(), target: aiSession.tmux, claudePid: claudePidNow()})
      .then(f => { restartSeen = {key, facts: f, checking: false, at: Date.now()}; }, err => { restartSeen = {key, facts: {ok: false, why: String(err.message || err)}, checking: false, at: Date.now()}; });
  }
  return restartSeen.key === key ? restartSeen.facts : null;
}
const notCompactRecent = w => !w.startsWith("Claude was compacted at "); // Compact's own minute does not hold Clear back
function sessionStatus() { // GET /v1/status `session` (the Mac's board and the app's, to-do #1834), or null (no buttons: only beside Compact)
  if (!compactShown()) return null;
  const clearWhy = compactFacts(false).why.filter(notCompactRecent);
  const rf = sessionBusy ? null : restartFactsNow();
  const restartWhy = sessionBusy ? busyWords() : !rf ? "Still checking that Claude can be restarted." : rf.ok ? "" : rf.why;
  let workers = 0; try { workers = (agentsLoad(AGENTS_FILE).agents || []).filter(a => !a.task && ["running", "waiting", "queued"].includes(a.state)).length; } catch { /* no store */ }
  const midTurn = !(aiHook && aiHook.session === aiSession.id && aiHook.event === "Stop");
  const after = sessionAfter && sessionAfter.sent /* not while it still looks at the terminal: it may refuse (to-do #2095) */ && Date.now() - sessionAfter.at < 5 * 60 * 1000 ? {kind: sessionAfter.kind, at: sessionAfter.at, state: sessionAfter.state, ...(sessionAfter.why ? {why: sessionAfter.why} : {})} : null;
  return {clear: {ready: !clearWhy.length, why: clearWhy[0] || ""}, restart: {ready: !restartWhy, why: restartWhy, midTurn, workers, cards: openAsks().length + openCards().length}, ...(after ? {after} : {})};
}
function wakeLost(a) {
  if (sessionAfter !== a || !["waiting", "waking"].includes(a.state)) return;
  a.state = "lost"; a.why = `Claude did not come back after ${a.kind === "clear" ? "Clear" : "Restart"}${a.why ? " (" + a.why + ")" : ""}; look at its terminal.`;
  if (sessionBusy === a.kind) sessionBusy = "";
  console.log(`${a.kind}: ${a.why}`);
}
async function sessionReset(kind, who) { // {status, body}: Clear or Restart, his tap (the board already asked the confirm)
  if (!compactShown()) return {status: 409, body: {error: {message: "Claude is not running inside tmux, so the bridge cannot " + kind + " it (docs/compact.md)."}}};
  if (sessionBusy) return {status: 409, body: {error: {message: busyWords()}, why: [busyWords()]}};
  if (kind === "clear") { const why = compactFacts(false).why.filter(notCompactRecent); if (why.length) return {status: 409, body: {error: {message: why[0]}, why}}; }
  sessionBusy = kind;
  const old = {id: aiSession.id, socket: aiSession.tmux.socket, pane: aiSession.tmux.pane}, o = {tmux: TMUX_BIN(), target: aiSession.tmux, claudePid: claudePidNow()};
  const before = sessionAfter, a = sessionAfter = {kind, oldId: old.id, socket: old.socket, pane: old.pane, at: Date.now(), state: "waiting", why: "", sent: false}; // waiting before the send: a fast registration is not missed (code review 3)
  let r; try { r = kind === "clear" ? await sendClear(o) : await sendRestart(o); } catch (err) { r = {ok: false, why: String((err && err.message) || err)}; }
  if (!r.ok) { if (sessionAfter === a) sessionAfter = before; sessionBusy = ""; console.log(`${kind} (${who}): not sent: ${r.why}`); return {status: 409, body: {error: {message: r.why}, why: [r.why]}}; }
  a.sent = true;
  aiSession.compactAt = a.at; aiSessionSave(); // the auto-compact setting leaves the fresh session alone (plan review 2)
  setTimeout(() => wakeLost(a), SESSION_WAKE_WAIT_MS).unref();
  console.log(kind === "clear" ? `clear (${who}): typed /clear into tmux pane ${old.pane}` : `restart (${who}): respawned tmux pane ${old.pane}`);
  return {status: 200, body: {ok: true, at: a.at}};
}
function sessionRegistered(id, tmux, source) { // POST /v1/ai-session: is this the session Clear or Restart is waiting for?
  const a = sessionAfter;
  if (!a || !["waiting", "lost"].includes(a.state) || id === a.oldId || !tmux || tmux.pane !== a.pane || tmux.socket !== a.socket) return;
  if (String(source || "") !== (a.kind === "clear" ? "clear" : "startup")) return; // a compact or resume in the window is not it (plan review 4)
  a.state = "waking"; a.wakeAt = Date.now(); // a late return gets its own 2 minutes of tries
  if (a.kind === "restart") { // the old process is gone, maybe without its SessionEnd: its open cards can never be used
    const gone = [...asks.values()].filter(x => x.status === "open" && x.session === a.oldId).filter(x => askGone(x, "its session was restarted")).length;
    if (gone) console.log(`restart: closed ${gone} card(s) of the old session`);
  }
  const wake = async () => {
    if (sessionAfter !== a || a.state !== "waking") return;
    if (Date.now() - a.wakeAt > SESSION_WAKE_WAIT_MS || !aiSession || aiSession.id !== id) return wakeLost(a);
    if (earOffOn()) { a.state = "back"; if (sessionBusy === a.kind) sessionBusy = ""; console.log(`${a.kind}: back as ${id}; ear.off is set, so no wake line`); return; }
    let r; try { r = await sendKeys({text: wakeText(a.kind), tmux: TMUX_BIN(), target: aiSession.tmux, claudePid: claudePidNow()}); } catch (err) { r = {ok: false, why: String((err && err.message) || err)}; }
    if (sessionAfter !== a) return;
    if (r.ok) { a.state = "back"; a.why = ""; if (sessionBusy === a.kind) sessionBusy = ""; console.log(`${a.kind}: back as ${id}; typed the wake line`); return; }
    a.why = r.why; setTimeout(wake, SESSION_WAKE_RETRY_MS).unref(); // he typed, copy mode: try again (plan review 5)
  };
  setTimeout(wake, SESSION_WAKE_DELAY_MS).unref();
}

// ---- bridge settings and restart (bridge/settings.mjs, to-do #290). GET /v1/bridge/settings: the keyed board and the
// app's board (the paired phone's rpc included). Saving and restarting: the Mac's keyed board, or the paired phone with
// an "admin" envelope its approve key signed (Face ID, as an Allow; bridge/phonerelay.mjs adminCheck), never an rpc.
// A live setting (macConfirm, agentShowAfter) applies at once; the rest are read at start (the answer says restartNeeded).
const SETTINGS_PATH = path.join(STATE_DIR, SETTINGS_FILE), SETTING_FLAGS = opts.SETTING_FLAGS || {};
const SETTINGS_RUNNING = {phoneRelay: !!opts.PHONE_RELAY, phoneRelayBoard: !!opts.PHONE_RELAY_BOARD, phoneRelayUrl: String(opts.PHONE_RELAY_URL || ""), macConfirm: !!opts.MAC_CONFIRM, get agentShowAfter() { return agentYoungMs() / 1000; }}; // live: what it is now (to-do #517)
const SUPERVISOR = supervisor();
for (const n of readSettingsFile(SETTINGS_PATH).notes) console.error("settings: " + n);
const settingsSaveOk = rateGate(20), restartOk = rateGate(3);
let restarting = 0;
function bridgeSettingsRead() {
  const file = readSettingsFile(SETTINGS_PATH).values, resolved = resolveSettings({flags: SETTING_FLAGS, file, env: process.env});
  const running = {...SETTINGS_RUNNING, macConfirm: MAC_CONFIRM, compactWhenDone: resolved.compactWhenDone.value};
  const settings = settingsView(resolved, running).filter(x => x.key !== "compactWhenDone" || compactShown()); // no tmux: no setting (docs/compact.md)
  // devices (to-do #341): the paired iPhones and iPads, for the app's Settings (it marks itself by its pid and forgets
  // one with Face ID: admin op "forget"); the Mac's board reads the same list from GET /v1/status's phone
  return {settings, restartNeeded: settings.some(x => x.pending), precedence: PRECEDENCE, file: SETTINGS_PATH, ...(PHONE ? {devices: PHONE.devices()} : {}), ...(PHONE && PHONE.status().usage ? {usage: PHONE.status().usage} : {}), // usage: the app's usage bars (to-do #359)
    restart: {supervised: !!SUPERVISOR, by: SUPERVISOR, ...(restarting ? {at: restarting} : {})},
    readOnly: [
      ["Address", HOST + ":" + PORT], ["State folder", STATE_DIR], ["Board page", BOARD_ON ? "on" : "off"], ["Web pages", WEB],
      ["Claude helper", CLAUDE_MODE], ["Model", CLAUDE_DEFAULT_MODEL], ["Keep the Mac awake", opts.AWAKE === "on" ? "on" : "off"],
      ["Mac notifications", MAC_NOTIFY ? "on" : "off"], ["Tailnet decisions", DECIDE_ADDR ? DECIDE_ADDR[1] + ":" + DECIDE_ADDR[2] : "off"],
      ["Token", TOKEN ? "set" : "none"], ["Devices", PHONE ? (PHONE.paired() ? PHONE.devices().length + " paired" : "not paired") : "relay off"],
      ["Running since", STARTED_AT], ["Code", (RUN_BRANCH ? RUN_BRANCH + " " : "") + String(RUN_COMMIT || "").slice(0, 12)],
    ].map(([label, value]) => ({label, value: String(value)}))};
}
// {status, body}: the saved settings, or why not. who: "board" | "phone" (the log line says which).
function bridgeSettingsSave(change, who) {
  if (!settingsSaveOk()) return {status: 429, body: {error: {message: "slow down: at most 20 settings changes a minute"}}};
  const cur = readSettingsFile(SETTINGS_PATH).values, r = settingsChange(cur, change, SETTING_FLAGS);
  if (r.error) return {status: r.status, body: {error: {message: r.error, code: "settings"}}};
  if (r.changed.length) {
    try { writeSettingsFile(SETTINGS_PATH, r.values); } catch (err) { return {status: 500, body: {error: {message: "could not save " + SETTINGS_PATH + ": " + err.message}}}; }
    console.log(`settings: ${r.changed.map(k => k + " " + JSON.stringify(cur[k] ?? null) + " -> " + JSON.stringify(r.values[k] ?? null)).join(", ")} (from the ${who})`);
    asksLog({ev: "settings", who, changed: r.changed});
  }
  const now = resolveSettings({flags: SETTING_FLAGS, file: r.values, env: process.env});
  if (r.changed.includes("macConfirm") || now.macConfirm.value !== MAC_CONFIRM) { // live
    const was = MAC_CONFIRM;
    MAC_CONFIRM = !!now.macConfirm.value && BOARD_ON;
    if (was !== MAC_CONFIRM) console.log("decisions: Mac-confirmed board approvals " + (MAC_CONFIRM ? "on" : "off") + " (settings)");
  }
  if (now.agentShowAfter.value * 1000 !== agentYoungMs()) { // live (to-do #517)
    agentYoungMsSet(now.agentShowAfter.value * 1000);
    console.log(`agents: new rows shown after ${now.agentShowAfter.value} s (settings)`);
    try { const b = agentsLoad(AGENTS_FILE); if (agentsSweep(b)) saveAgents(b); else youngSoon(b); } catch (err) { console.error("agents young: " + err.message); }
  }
  return {status: 200, body: {...bridgeSettingsRead(), changed: r.changed}};
}
// Restart: the answer goes out first, then the bridge exits with RESTART_EXIT for its launch agent (KeepAlive) to start
// it again. Without a supervisor nothing would start it, so it is refused.
function bridgeRestart(who) {
  if (!SUPERVISOR) return {status: 409, body: {error: {message: "nothing would start the bridge again: it is not run by its launch agent (restart it yourself)", code: "unsupervised"}}};
  if (!restartOk()) return {status: 429, body: {error: {message: "slow down: at most 3 restarts a minute"}}};
  restarting = restarting || Date.now();
  console.log(`bridge: restarting (from the ${who}); ${SUPERVISOR} starts it again`);
  asksLog({ev: "restart", who});
  return {status: 200, body: {restarting: true, by: SUPERVISOR}, after: () => setTimeout(() => {
    try { addonJobs.shutdown(); addons.stop("bridge restart"); } catch { /* going anyway */ }
    try { server.close(); } catch { /* going anyway */ }
    process.exit(RESTART_EXIT);
  }, +process.env.BRIDGE_RESTART_DELAY_MS || 400)};
}
// forget (to-do #341): a paired device forgets one device (itself or another), with Face ID like a setting. The answer
// goes first, so a device forgetting itself still hears it.
function phoneForgetFrom(args, who) {
  const id = String(args && args.id || "");
  const d = PHONE.devices().find(x => x.id === id);
  if (!d) return {status: 404, body: {error: {message: "no such device is paired", code: "no-device"}}};
  return {status: 200, body: {forgotten: d.name, devices: PHONE.devices().filter(x => x.id !== id)}, after: () => phoneForgetNow(id, who)};
}
function phoneForgetNow(id, who) {
  const names = PHONE.forget(id);
  if (!names.length) return;
  for (const [aid, x] of phoneSent) { x.phs.delete(id); if (!x.phs.size) phoneSent.delete(aid); }
  pushWatches.forget(id);
  asksLog({ev: "device-forgotten", who, device: names.join(", ")});
  console.log(`phone relay: forgot ${names.map(n => '"' + n + '"').join(", ")} (from the ${who}); ${PHONE.devices().length} paired`);
}
if (RPC_SECRET) PHONE.on("admin", async (b, env, dev) => { // signed by the approve key (Face ID); the answer rides rpc-reply under its rid
  if (!rpcVia(dev)) return;
  const c = adminCheck(b, {pid: dev.pid, verify: (text, sig) => PHONE.verifyApprove(dev.pid, text, sig), nonceSeen: n => PHONE.nonceSeen(n)});
  if (c.error) { console.log("phone relay: admin refused: " + c.error); if (c.rid) rpcAnswer(c.rid, 403, "application/json", Buffer.from(JSON.stringify({error: {message: c.error, code: "admin"}})), "", {to: dev.pid}).catch(() => {}); return; }
  const who = "phone"; // the board and the log keep their words; which device is logged here
  console.log(`phone relay: admin ${c.op} from "${dev.name}"`);
  const r = c.op === "settings" ? bridgeSettingsSave(c.args, who) : c.op === "forget" ? phoneForgetFrom(c.args, who) : bridgeRestart(who);
  try { await rpcAnswer(c.rid, r.status, "application/json", Buffer.from(JSON.stringify(r.body)), "", {to: dev.pid}); } catch (err) { console.log("phone relay: admin reply not sent: " + err.message); }
  if (r.after) r.after(); // a restart or a forget: only once the phone has its answer (and a relay setting changes only at the restart)
});
// The phone's board watches instead of polling (bridge/phonerelay.mjs changeWatch): while it does, this bridge reads the
// board's paths itself every 2 s and sends one `changed` when any moved. BRIDGE_PHONE_PUSH_MS: tests only.
// Each device watches on its own (to-do #341), and each app on it (watchBook): one changeWatch per device pid and app,
// sending to that device alone. Two apps on one pairing both hear a `changed`; each asks again only for what it holds.
const pushWatches = watchBook((pid, app) => changeWatch({checkMs: +process.env.BRIDGE_PHONE_PUSH_MS || undefined, minMs: process.env.BRIDGE_PHONE_PUSH_MS ? 0 : undefined, log: m => console.log(m),
  read: p => rpcLoopback({method: "GET", path: p, app, body: null}).then(r => r.status === 200 ? r.buf : null),
  send: b => PHONE.send("changed", b, pid)}));
// Just started: whatever the phones hold may be old and nothing is watched yet. One `changed` ["*"] to each says so (a
// phone drops its copies and watches again).
if (RPC_SECRET) setTimeout(() => { for (const d of PHONE.devices()) if (rpcVia(d)) PHONE.send("changed", {paths: ["*"]}, d.id).catch(err => console.log("phone relay: changed not sent: " + err.message)); }, 1000).unref();
if (RPC_SECRET) PHONE.on("watch", (b, env, dev) => {
  if (!rpcVia(dev)) return;
  const app = appBoardAppOf(b && b.app || "chat"); // an app that names none is the plain chat, as everywhere
  if (app.error) return void console.log("phone relay: watch refused: " + app.error);
  return pushWatches.watch(dev.pid, app.app);
});

// The Agents panel's "Waiting for your OK" (#1702): the row of the agent that asked carries its open card (a permission
// card before a blocked one, then the newest), and loses it when the last one closes. Called wherever a card opens or closes.
function askJoin(agentId) {
  if (!agentId) return;
  try {
    const open = [...asks.values()].filter(a => a.status === "open" && a.agent_id === agentId && a.kind !== "question").sort((p, q) => (p.kind === "permission" ? 0 : 1) - (q.kind === "permission" ? 0 : 1) || q.createdAt - p.createdAt)[0]; // a question is not "Waiting for your OK"
    const box = agentsLoad(AGENTS_FILE);
    if (agentsAsk(box, agentId, open || null)) saveAgents(box);
    const label = agentsLabelOf(box, agentId); // a worker card names its worker (display only, never acted on)
    if (label) for (const a of asks.values()) if (a.status === "open" && a.agent_id === agentId) a.worker = label;
  } catch (err) { console.error("ask join: " + err.message); }
}
// Unsaved files (#1702): `git status` in an agent's folders, in the background after the answer is sent. Its start (the
// session's folder) and the first file it edits in another checkout record what was already changed there; when it
// finishes, the files changed since are counted onto the row (`unsaved`). bridge/agents.mjs agentsDirty has the limits.
const dirtRepo = new Map(); // folder → its checkout's top folder (so a known checkout costs no git run)
const DIRTY_GIT_MS = +process.env.BRIDGE_DIRTY_GIT_MS > 0 ? +process.env.BRIDGE_DIRTY_GIT_MS : 3000; // each git run's cap (BRIDGE_DIRTY_GIT_MS: tests only, so a loaded runner's slow git is not read as "no checkout")
function agentDirt(ev) {
  const id = String(ev && ev.agentId || "");
  if (!id) return;
  const withBox = fn => { try { const box = agentsLoad(AGENTS_FILE); if (fn(box)) saveAgents(box); } catch (err) { console.error("agent unsaved files: " + err.message); } };
  const first = (dir, file) => {
    const known = dirtRepo.get(dir);
    if (known && !agentsDirtyNeeds(agentsLoad(AGENTS_FILE), id, known)) return;
    if (!ROUTE_ROOT) return;
    agentsDirty(dir, ROUTE_ROOT, DIRTY_GIT_MS).then(info => {
      if (!info) return;
      if (dirtRepo.size > 500) dirtRepo.clear();
      dirtRepo.set(dir, info.repo);
      let skip = ""; if (file) { try { skip = path.relative(info.repo, path.join(fs.realpathSync(dir), path.basename(file))); } catch (err) { /* gone */ } }
      withBox(box => agentsDirtyStart(box, id, info, skip));
    });
  };
  if (ev.event === "start" && typeof ev.cwd === "string" && ev.cwd) first(path.resolve(ev.cwd), "");
  if (ev.event === "activity" && typeof ev.file === "string" && ev.file) first(path.dirname(path.resolve(ev.file)), ev.file);
  if (["stop", "handback", "launched"].includes(ev.event)) {
    const repos = agentsDirtyRepos(agentsLoad(AGENTS_FILE), id);
    if (repos.length && ROUTE_ROOT) Promise.all(repos.map(r => agentsDirty(r, ROUTE_ROOT, DIRTY_GIT_MS))).then(infos => withBox(box => { const a = agentsDirtyStop(box, id, infos), b = agentsLinkSettle(box); return a || b; }));
  }
}
// A worker started with "To-do: #41" in its brief (instructions-to-code plan, item 1): those rows are started (todos.mjs
// todosStart), never ticked. One log line per row.
function todosStartFor(a, now = Date.now()) {
  try {
    const box = todosLoad(TODOS_FILE);
    if (!todosReadable(TODOS_FILE)) return [];
    const ids = todosStart(box, a.todoIds, a, now);
    if (!ids.length) return ids;
    todosSave(TODOS_FILE, box);
    for (const id of ids) console.log(`to-do #${id}: started (agent ${a.id})`);
    return ids;
  } catch (err) { console.error("to-do start: " + err.message); return []; }
}
// A worker's delivered report (instructions-to-code plan, item 2), applied once (resultNew): the row's links from its
// result block (commits, branch, change), a result row when it says done, one for-claude row per handoff (any status), whoever it is for: the coordinator does it, or puts it on the user's list in
// plain words (to-do #2625: a worker's handoff never lands there by itself). The
// to-do ticks and reopenings follow from the settle (todos.mjs workCheck). The coordinator still reads the report, checks
// it and sends the note. Answers whether the agents box changed (always: resultNew goes).
const REPORT_HANDOFF_ROWS_MAX = 5;
// A for-you row must stand on its own (todos.mjs forYouRefusal). BRIDGE_OLD_FOR_YOU=1: tests and the seeds only, which
// need rows as they were stored before the rule.
const forYouRule = () => process.env.BRIDGE_OLD_FOR_YOU !== "1";
const FENCE = "`".repeat(3);
function reportApply(box, a, now = Date.now()) {
  delete a.resultNew;
  const res = a.result;
  if (!res) { console.log(`agent ${a.id}: report had no result block (nothing closes on it)`); return true; }
  if (agentReportLinks(a, res, (changesCached() || {}).changes || null)) a.rev = ++box.last;
  try {
    if (!todosReadable(TODOS_FILE)) return true;
    const tbox = todosLoad(TODOS_FILE);
    const findAgent = id => agentsFind(box, id);
    const label = String(a.label || a.id).replace(/\s+/g, " ").trim().slice(0, 200);
    const made = [];
    const add = body => { const o = {posted: true, inherit: true}; const t = todosAdd(tbox, body, now, findAgent, () => null, o); if (!o.dup) made.push(t); return t; };
    const commits = resultHashes(res);
    if (res.status === "done") {
      const detail = "Proved by: " + (res.proof || "(the report gave no proof)") + (res.not_done ? "\nNot done: " + res.not_done : "") + (res.summary ? "\nSummary: " + res.summary : "") + (res.change ? "\nChange: " + res.change : "");
      try { add({title: label, kind: "result", detail, from: {agent: a.id, ...(commits.length ? {commits: commits.slice(0, 10)} : {})}}); } catch (err) { console.error(`agent ${a.id}: result row: ${err.message}`); }
    }
    for (const h of (res.handoff || []).slice(0, REPORT_HANDOFF_ROWS_MAX)) {
      const who = handoffWho(h.who);
      // a message to pass on is a block to copy that says who to send it to; none, no block
      const draft = String(h.draft || "").trim() ? FENCE + "draft" + (who === "person" ? " to=" + h.who.replace(/[`\s]+/g, "_") : "") + "\n" + h.draft.split(FENCE).join("` ` `") + "\n" + FENCE : "";
      const todo = who === "ai" ? "" : (who === "user" ? "The worker left this for the user." : "The worker left this for " + h.who + ".") + " Do it yourself if you can. If only the user can, put it on his list in plain words (--kind for-you with a why, the steps and a done-when), then tick this.";
      const title = who === "person" ? "Tell " + h.who + ": " + h.what : h.what;
      const detail = [todo, h.link || "", draft, "Proof: " + (res.proof || "none given"), "(from worker " + label + "'s report)"].filter(Boolean);
      const row = {title, kind: "for-claude", detail: detail.join("\n"), from: {agent: a.id}};
      try { add(row); } catch (err) { // words the door refuses ("Ask <the user> to ..."): the handoff still arrives, under a plain title
        try { add({...row, title: "A handoff from " + label, detail: [title, ...detail].join("\n")}); } catch (err2) { console.error(`agent ${a.id}: handoff row: ${err2.message}`); }
      }
    }
    if (made.length) {
      todosSave(TODOS_FILE, tbox);
      for (const t of made) console.log(`to-do #${t.id} [${t.kind}]: from agent ${a.id}'s report`);
      if (made.some(t => t.kind === "for-you")) badgeChanged();
    }
  } catch (err) { console.error("report rows: " + err.message); }
  return true;
}
// ---- the bridge handles a clean worker report itself (to-do #1049, bridge/reports.mjs): no model reads it, checks the
// merge, closes rows, files not_done or writes the note; the coordinator is woken (one REPORT row) only when judgment is
// needed. reportHandle runs after reportApply, for a top-level worker's delivered hand-back.
const BRIDGE_CODE_DIR = path.dirname(new URL(import.meta.url).pathname);
// The bridge's own repo ("owner/repo"): a merge there is followed by a self-update. BRIDGE_SELF_REPO: tests.
const SELF_REPO = process.env.BRIDGE_SELF_REPO != null ? String(process.env.BRIDGE_SELF_REPO).trim() : (() => { try { const r = spawnSync("git", ["-C", BRIDGE_CODE_DIR, "remote", "get-url", "origin"], {encoding: "utf8", timeout: 3000, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"]}); return repoOfRemote(r.stdout); } catch { return ""; } })();
// The checkout whose HEAD the self-update compares with: the bridge's own (RUN_COMMIT). BRIDGE_SELF_GIT_DIR: tests only (a
// throwaway repo, so the check never depends on this checkout's history: CI clones one commit deep).
const SELF_GIT_DIR = process.env.BRIDGE_SELF_GIT_DIR || BRIDGE_CODE_DIR;
const SELF_RUN = !process.env.BRIDGE_SELF_GIT_DIR ? RUN_COMMIT : (() => { const r = spawnSync("git", ["-C", SELF_GIT_DIR, "rev-parse", "HEAD"], {encoding: "utf8", timeout: 3000, stdio: ["ignore", "pipe", "ignore"]}); const h = String(r.stdout || "").trim(); return /^[0-9a-f]{40}$/.test(h) ? h : ""; })();
// The self-update command: BRIDGE_SELF_UPDATE (a path or a shell line; "off" turns it off), else profile.selfUpdate, else
// ~/bin/update-bridges.sh when it is there (it pulls, rebuilds live and restarts the bridges), else none.
const SELF_UPDATE_CMD = (() => {
  const v = process.env.BRIDGE_SELF_UPDATE != null ? process.env.BRIDGE_SELF_UPDATE : profile.selfUpdate;
  if (v != null) return /^(?:off|none|no|false|0)?$/i.test(String(v).trim()) ? "" : String(v).trim();
  const d = path.join(os.homedir(), "bin", "update-bridges.sh");
  try { fs.accessSync(d, fs.constants.X_OK); return d; } catch { return ""; }
})();
// gh, async (the merge queue's MERGE_QUEUE_GH replaces it in tests): {ok, out, err}
const reportGh = args => new Promise(resolve => {
  const g = process.env.MERGE_QUEUE_GH || "gh", cmd = /\.m?js$/.test(g) ? [process.execPath, g] : [g];
  execFile(cmd[0], [...cmd.slice(1), ...args], {encoding: "utf8", maxBuffer: 16 * 1024 * 1024, timeout: 60000}, (err, out, errOut) => resolve({ok: !err, out: out || "", err: ((errOut || "") + (err && !errOut ? err.message : "")).trim()}));
});
const reportGit = args => new Promise(resolve => execFile("git", args, {encoding: "utf8", timeout: 20000}, (err, out) => resolve({ok: !err, out: out || ""})));
const uiReviewer = () => { try { const h = JSON.parse(fs.readFileSync(path.join(STATE_DIR, "hook.json"), "utf8")); if (h && h.uiBrief && typeof h.uiBrief.reviewer === "string" && h.uiBrief.reviewer.trim()) return h.uiBrief.reviewer.trim(); } catch { /* the default */ } return "UI review:"; };
const reportsWith = fn => { const box = reportsLoad(STATE_DIR); const r = fn(box); reportsSave(STATE_DIR, box); return r; };
const reportSet = (id, patch) => reportsWith(box => { box.agents[id] = {...(box.agents[id] || {}), ...patch, at: Date.now()}; return box.agents[id]; });
const reportOwner = app => app && WORKERS.includes(appIdOf(app)) ? appIdOf(app) : DEFAULT_APP;
function reportWake(snap, why, tail = "") {
  const text = reportWakeText(snap.id, snap.label, why, tail);
  terminalAdd(text, null, reportOwner(snap.app), null, {kind: "report"});
  terminalNotify();
  reportSet(snap.id, {state: "woken", why: why.join("; ").slice(0, 600)});
  console.log("report: " + text);
}
const handbackDenies = new Map(); // agent id -> hand-backs the gate sent back (to-do #1354), at most HANDBACK_GATE_MAX
async function reportPr(ref) {
  const v = await reportGh(["pr", "view", String(ref.number), "-R", ref.repo, "--json", "number,url,state,headRefName,commits,mergeCommit"]);
  if (!v.ok) return null;
  try { const j = JSON.parse(v.out); return j && typeof j === "object" ? {...j, repo: ref.repo, url: j.url || ref.url} : null; } catch { return null; }
}
// The report's own snapshot: what finishing needs once its PR merges, even after its row is archived.
const reportSnap = a => ({id: a.id, aka: a.aka || "", label: String(a.label || a.id).replace(/\s+/g, " ").trim().slice(0, 80), app: a.app || "", brief: a.brief || "", result: a.result || null, invalid: a.invalid || "", worktree: a.worktree || ""});
async function reportHandle(a) {
  if (!reportHandled(a)) return;
  const snap = reportSnap(a);
  if (reportsLoad(STATE_DIR).agents[snap.id]) return; // handled once
  reportSet(snap.id, {state: "checking", label: snap.label, ...(snap.app ? {app: snap.app} : {})});
  try {
    const entries = mergeQueueLoad(STATE_DIR).entries;
    const ch = reportChange(snap, entries);
    if (ch && ch.why) return reportWake(snap, [ch.why]);
    const entry = ch ? queueEntryOf(entries, ch.ref) : null;
    const why = reportTriage(snap, {reviewer: uiReviewer(), entry});
    if (why.length) return reportWake(snap, why);
    if (!ch) { // no PR: the commits it names must be on a remote of the repo each was made in (issue #354), else nothing to check
      const off = await commitsOffRemote(snap.result, snap.worktree, {git: reportGit, isDir: d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } }, home: os.homedir(), repoDirs: ROUTE_ROOT ? Object.values(ROUTE_REPOS || {}).map(d => path.join(ROUTE_ROOT, d)) : [], roots: ROUTE_ROOT ? [ROUTE_ROOT] : []});
      if (off) return reportWake(snap, [off]);
      return reportFinish(snap, {});
    }
    const pr = await reportPr(ch.ref);
    const v = reportVerify(snap.result, pr, entry);
    if (v.state === "wake") return reportWake(snap, [v.why], redTail(entry));
    if (v.state === "wait") { reportSet(snap.id, {state: "wait", key: ch.ref.key, snap}); console.log(`report: agent ${snap.id} waits for the merge queue (${ch.ref.key})`); return; }
    return reportFinish(snap, {ref: ch.ref, pr, sha: v.sha});
  } catch (err) { console.error(`report: agent ${snap.id}: ${err.message}`); reportWake(snap, ["the bridge could not check it: " + String(err.message).slice(0, 160)]); }
}
// After the merge queue's pass: each waiting report whose PR settled is finished or wakes the coordinator. Answers the
// PR keys it took (their MERGE QUEUE lines are not sent: the note or the REPORT row says it).
async function reportsAfterQueue() {
  const waits = Object.entries(reportsLoad(STATE_DIR).agents).filter(([, r]) => r && r.state === "wait" && r.snap && r.key);
  if (!waits.length) return new Set();
  const entries = mergeQueueLoad(STATE_DIR).entries, taken = new Set();
  for (const [, r] of waits) {
    const e = entries.find(x => x.key === r.key) || null;
    const s = queueSettled(e);
    if (!s) continue;
    taken.add(r.key);
    reportSet(r.snap.id, {state: "checking"});
    if (s.state === "wake") { reportWake(r.snap, [s.why], redTail(e)); continue; }
    const ref = prRef(r.key), pr = await reportPr(ref);
    const v = reportVerify(r.snap.result, pr, e);
    if (v.state !== "merged") { reportWake(r.snap, [v.why || "its PR is not merged after the merge queue said so"]); continue; }
    await reportFinish(r.snap, {ref, pr, sha: v.sha});
  }
  return taken;
}
// A clean, verified report: the not_done row, the note (checked by the proof rule), the to-do settle, then the
// self-update after a merge to the bridge's own repo: started detached, after everything above is written.
async function reportFinish(snap, {ref = null, pr = null, sha = ""}) {
  let todo = null;
  const nd = notDoneRow(snap);
  if (nd) {
    try { const tbox = todosLoad(TODOS_FILE); if (todosReadable(TODOS_FILE)) { const o = {posted: true, inherit: true}; const abox = agentsLoad(AGENTS_FILE), find = id => agentsFind(abox, id); if (!find(snap.id)) delete nd.from; const t = todosAdd(tbox, nd, Date.now(), find, () => null, o); todosSave(TODOS_FILE, tbox); todo = t.id; console.log(`to-do #${t.id} [for-claude]: not_done of agent ${snap.id}`); } }
    catch (err) { return reportWake(snap, ["its not_done could not be filed: " + err.message]); }
  }
  const self = !!(ref && SELF_REPO && ref.repo.toLowerCase() === SELF_REPO.toLowerCase() && sha && SELF_UPDATE_CMD);
  const text = reportNote(snap, {todo});
  const no = noteRefusal(text);
  if (no) return reportWake(snap, ["the bridge's note for it was refused: " + no.slice(0, 160)]);
  if (ref) { // the Changes row, if tracked, says merged at once: its started to-do rows close in the settle below
    try { const cb = changesLoad(CHANGES_FILE); const c = cb && resultChange(ref.url, cb.changes); if (c && c.state !== "merged") { changesUpsertMany(cb, [{id: c.id, state: "merged"}]); changesSave(CHANGES_FILE, cb); changesHintSet(cb); } } catch (err) { console.error("report: change state: " + err.message); }
  }
  // To-do #3267: the worker's row under Work > Finished holds the result, so the note is marked as what it is (about) and
  // routine: every client folds a routine note (no bubble, badge or push), older ones too. The setting shows it in Chat again.
  const inChat = resolveSettings({flags: SETTING_FLAGS, file: readSettingsFile(SETTINGS_PATH).values, env: process.env}).finishedInChat.value;
  const note = inboxAdd(text, "bridge", reportOwner(snap.app), {about: "finished", ...(inChat ? {} : {auto: true, routine: true})});
  reportSet(snap.id, {state: "done", note: note.id, ...(todo ? {todo} : {}), ...(ref ? {key: ref.key} : {}), snap: undefined});
  console.log(`report: agent ${snap.id} handled by the bridge (note #${note.id}${todo ? ", to-do #" + todo : ""})`);
  try { todosSettled(null); } catch (err) { console.error("to-do settle: " + err.message); }
  if (self) selfUpdateStart({sha, repo: ref.repo, key: ref.key, agent: snap.id});
}
// The detached self-update: its own process group (setsid), so launchctl kickstart -k, which ends this bridge's whole
// group, does not end it; output to <state>/self-update.log. The pending record is written first: the next bridge reads it.
function selfUpdateStart(p) {
  if (SELF_RUN && SELF_RUN.startsWith(p.sha)) { console.log(`self-update: already runs ${p.sha.slice(0, 12)}`); return; }
  selfUpdateSave(STATE_DIR, {...selfUpdateLoad(STATE_DIR), pending: {...p, at: Date.now(), from: SELF_RUN}});
  try {
    const log = fs.openSync(path.join(STATE_DIR, "self-update.log"), "a");
    const child = spawn("/bin/sh", ["-c", SELF_UPDATE_CMD], {detached: true, stdio: ["ignore", log, log], env: {...process.env, ROUNDHOUSE_BRIDGE_PID: String(process.pid), ROUNDHOUSE_SELF_UPDATE_SHA: p.sha}});
    child.on("error", err => console.error("self-update: " + err.message));
    child.unref(); fs.closeSync(log);
    console.log(`self-update: started for ${p.key} (${p.sha.slice(0, 12)}): ${SELF_UPDATE_CMD}`);
  } catch (err) { console.error("self-update: " + err.message); }
  selfUpdateTimer();
}
// At start (and SELF_UPDATE_GRACE_MS after a start): does this bridge run the pending merge commit? Yes: logged, cleared.
// No restart onto it within the grace: one REPORT row with the log's tail.
let selfUpdateTimerOn = null;
function selfUpdateTimer() {
  const p = selfUpdateLoad(STATE_DIR).pending;
  if (!p || selfUpdateTimerOn) return;
  selfUpdateTimerOn = setTimeout(() => { selfUpdateTimerOn = null; selfUpdateCheck(true); }, Math.max(1000, SELF_UPDATE_GRACE_MS - (Date.now() - (+p.at || 0)))); selfUpdateTimerOn.unref();
}
function selfUpdateCheck(late = false) {
  const j = selfUpdateLoad(STATE_DIR), p = j.pending;
  if (!p || !p.sha) return;
  const r = SELF_RUN ? spawnSync("git", ["-C", SELF_GIT_DIR, "merge-base", "--is-ancestor", p.sha, SELF_RUN], {timeout: 5000, stdio: "ignore"}) : {status: 1};
  if (r.status === 0) {
    delete j.pending; j.last = {ok: true, sha: p.sha, runs: SELF_RUN, key: p.key, at: Date.now()}; selfUpdateSave(STATE_DIR, j);
    console.log(`self-update: runs ${SELF_RUN.slice(0, 12)} (has ${p.key}, ${p.sha.slice(0, 12)})`);
    return;
  }
  if (!late && Date.now() - (+p.at || 0) < SELF_UPDATE_GRACE_MS) { console.log(`self-update: runs ${String(SELF_RUN).slice(0, 12)}, not yet ${p.sha.slice(0, 12)}: checked again later`); selfUpdateTimer(); return; }
  let tail = ""; try { tail = fs.readFileSync(path.join(STATE_DIR, "self-update.log"), "utf8").split("\n").filter(Boolean).slice(-3).join(" | ").slice(-300); } catch { /* none */ }
  delete j.pending; j.last = {ok: false, sha: p.sha, runs: SELF_RUN, key: p.key, at: Date.now()}; selfUpdateSave(STATE_DIR, j);
  const why = `the bridge still runs ${String(SELF_RUN).slice(0, 12) || "unknown code"}, not ${p.key} (${p.sha.slice(0, 12)}), ${Math.round(SELF_UPDATE_GRACE_MS / 60000)} minutes after its self-update${tail ? "; log: " + tail : ""}`;
  terminalAdd(reportWakeText(p.agent || "?", "bridge self-update", [why]), null, DEFAULT_APP, null, {kind: "report"});
  terminalNotify();
  console.log("self-update: " + why);
}
// An agent row's change (#2001): each row with none takes its one candidate from changes.json (agentsSettleChanges: the
// change that names the agent, else the one whose source is its branch), and a Changes row that names no agent takes the
// agent whose row names it (agentsChangeOwners). Reads changes.json only while it has rows; `cbox` is the changes box a
// caller already holds. Answers whether the agents box changed (the caller saves it); a changes write is saved here.
function agentsLinkSettle(box, cbox = null) {
  if (!cbox && !changesHint.rows) return false;
  const read = cbox || changesCached(); // cached by the file's identity (should-fix 13); cloned before a write
  if (!read || !read.changes.length) return false;
  const changed = agentsSettleChanges(box, read.changes);
  const owners = agentsChangeOwners(box, read.changes);
  if (owners.length) {
    const cb = cbox || structuredClone(read);
    try { changesUpsertMany(cb, owners, Date.now(), id => agentsFind(box, id)); changesSave(CHANGES_FILE, cb); changesHintSet(cb); for (const o of owners) console.log(`change ${o.id}: agent ${o.agent}`); }
    catch (err) { console.error("agent links: " + err.message); }
  }
  return changed;
}
// An agent row's change cleared by hand (should-fix 12): the Changes row that names that agent (its id or its Claude
// agent id) names no agent any more, so neither side links them again and the agent pin goes with it.
function changeAgentClear(changeId, agentIds) {
  try {
    const cb = changesLoad(CHANGES_FILE);
    const c = cb && cb.changes.find(x => x.id === changeId);
    if (!c || !c.agent || !agentIds.filter(Boolean).includes(c.agent)) return false;
    changesUpsertMany(cb, [{id: changeId, agent: null}]);
    changesSave(CHANGES_FILE, cb); changesHintSet(cb);
    console.log(`change ${changeId}: agent cleared`);
    return true;
  } catch (err) { console.error("agent links: " + err.message); return false; }
}
function askGone(a, why) { // the asker stopped: the card closes as "gone" (a deny in effect: nothing is granted)
  if (a.status !== "open") return false;
  a.status = "gone"; a.decision = null; a.expiresAt = Math.min(a.expiresAt, Date.now());
  askJoin(a.agent_id);
  asksLog({ev: "gone", id: a.id, kind: a.kind, tool: a.tool, why});
  console.log(`ask ${a.id} gone (${why})`);
  asksNotify(a);
  return true;
}
function asksSweep() {
  const now = Date.now();
  let expired = false;
  for (const a of asks.values()) {
    if (a.status === "open" && now >= a.expiresAt) { a.status = "expired"; a.decision = null; asksLog({ev: "expired", id: a.id, kind: a.kind, tool: a.tool}); askJoin(a.agent_id); expired = true; phoneClosed(a); }
    if (a.status === "open" && (a.kind === "permission" || a.waits) && now - (a.polledAt || a.createdAt) > ASK_STALE_MS && ![...asksWaiters].some(w => w.id === a.id)) askGone(a, "its hook stopped waiting");
    if (a.status !== "open" && now - a.expiresAt > 3600000) asks.delete(a.id);
  }
  for (let i = grants.length - 1; i >= 0; i--) if (grants[i].expires <= now) grants.splice(i, 1);
  if (expired) { badgeChanged(); questionRowsNow(); }
}
const askCard = a => ({id: a.id, kind: a.kind, ...(a.waits ? {retry: true} : {}), ...(a.kind === "question" ? {} : {head: cardHead(a), ...cardButtons(a)}), tool: a.tool, summary: a.summary, detail: a.detail, what: a.what, reason: a.reason, blurb: askBlurb(a), repo: a.repo, agent_type: a.agent_type, app: a.app, createdAt: a.createdAt, expiresAt: a.expiresAt, ...(a.worker ? {worker: a.worker} : {}), ...(a.phone ? {phone: a.phone} : {}) /* to-do #4150: cut: the phone did not get the whole text, so it can only deny; until: its time to answer, epoch ms */, ...(a.questions ? {questions: a.questions, waitUntil: a.waitUntil} : {})});
const openAsks = () => { asksSweep(); return [...asks.values()].filter(a => a.status === "open" && a.kind !== "question").map(askCard); }; // what every app build draws as Allow/Deny
const openCards = () => { asksSweep(); return [...asks.values()].filter(a => a.status === "open" && a.kind === "question").map(askCard); }; // the new kinds: only new builds read this field
// The ready for-you to-dos (the Lock Screen's number), cached by the file's identity (should-fix 3): the apps poll the
// status every few seconds.
let badgeTodosCache = null; // {key: "ino:mtime:size", n}
function badgeTodos() {
  let st; try { st = fs.statSync(TODOS_FILE); } catch (err) { return 0; }
  const key = st.ino + ":" + st.mtimeMs + ":" + st.size;
  if (badgeTodosCache && badgeTodosCache.key === key) return badgeTodosCache.n;
  const n = todosForYouCount(todosLoad(TODOS_FILE)); // the page's counts.forYou: issue, plan and ci rows are his backlog, not "waiting on you now"
  badgeTodosCache = {key, n};
  return n;
}
// The app icon's badge (to-do #2424): his unread chat notes in that app, the board's own count (bridge/chatread.mjs). Every
// push carries it (each device its app's number) and GET /v1/status answers it, so the apps set the same number on each
// poll. A count only; no side effects.
function pushBadge(app = BOARD_APP) {
  const a = appIdOf(app), notes = inboxAll().notes, only = a === BOARD_APP ? originsLoad(STATE_DIR).only : [];
  const out = only.length ? answersLeftOut(notes, terminalAll().msgs, only) : null; // story #625: an answer the main chat leaves to its own app
  return chatUnread(out ? notes.filter(n => !out(n)) : notes, a, chatReadLoad(STATE_DIR, a), appIdOf);
}
// To-do #3415: the trace of the icon's number on his own devices (not the web board): what a device is told when that
// changes, and what the app found on its icon as it came up.
const iconTold = toldTrace();
function iconTrace(req, url, app, unread) {
  if (actor(req) !== "person") return;
  const by = messageOrigin(req);
  if (!by || (by.road !== "app" && by.road !== "relay")) return;
  const said = iconSaid(url.searchParams), at = Date.now(), who = by.label;
  if (said) console.log(iconLine({at, app, who, ...said, unread}));
  const line = iconTold(`${by.road} ${by.label} ${by.name || ""} ${app}`, {at, app, who, unread});
  if (line) console.log(line);
}
// The Lock Screen's numbers (story #325, bridge/activity.mjs): workers running, cards waiting, ready for-you to-dos and
// the names line. GET /v1/status carries them as `activity`; every ACTIVITY_TICK_MS they go to the devices that asked for
// a Live Activity or the widget (apns.notifyActivity: quiet when nothing changed). The worker rows are read again only
// when agents.json changed (its identity, as badgeTodos).
let activityRowsCache = null; // {key, rows}
function activityRows() {
  let st; try { st = fs.statSync(AGENTS_FILE); } catch (err) { return []; }
  const key = st.ino + ":" + st.mtimeMs + ":" + st.size;
  if (activityRowsCache && activityRowsCache.key === key) return activityRowsCache.rows;
  let rows = []; try { rows = workingRows(agentsLoad(AGENTS_FILE).agents); } catch (err) { rows = []; }
  activityRowsCache = {key, rows};
  return rows;
}
const activityState = (now = Date.now()) => activityNow({workers: activityRows(), asks: asks.values(), forYou: badgeTodos(), now});
{
  let busy = false; // a slow push round is never overlapped by the next tick (it would send the same push twice)
  const t = setInterval(() => {
    if (busy || !apns.configured() || !apns.wantsActivity()) return;
    busy = true;
    apns.notifyActivity(activityState()).catch(err => console.error("APNs: " + err.message)).finally(() => { busy = false; });
  },+process.env.BRIDGE_ACTIVITY_TICK_MS || ACTIVITY_TICK_MS); // BRIDGE_ACTIVITY_TICK_MS: tests only
  t.unref();
  queueMicrotask(() => server.once("close", () => clearInterval(t)));
}
// A badge-only push (should-fix 1) after the count changed without an alert push: he read the chat (POST /v1/board/seen).
// A note that pushes no alert sends none either (#1916: no push for the bridge's own words); the next push or the app's
// status poll carries it. (Cards and to-dos still call it: no longer on the badge, an unchanged number is skipped.) apns coalesces it (one per device per 30 s) and skips an unchanged number.
// Asked at the end of the turn, once: several cards closed together (a session ended, one sweep) are one push with the
// count after the last of them, not a push with the count after the first and the right number 30 s later.
let badgeQueued = false;
const badgeChanged = () => {
  if (badgeQueued) return;
  badgeQueued = true;
  setImmediate(() => { badgeQueued = false; apns.notifyBadge().catch(err => console.error("APNs: " + err.message)); });
};
// Keep the Mac awake (bridge/awake.mjs, #2006): reasons = live Agents rows (running/waiting, not gone quiet, a sign of life in the last 6 h) + open cards
// of any kind, checked every 15 s. Only parseOpts turns it on: a caller that builds its own opts keeps today's bridge.
const awake = createAwake({on: opts.AWAKE === "on", bin: process.env.BRIDGE_AWAKE_BIN || undefined, log: s => console.log(s)}); // BRIDGE_AWAKE_BIN, BRIDGE_AWAKE_TICK_MS: tests only
const awakeReasons = () => {
  asksSweep();
  let n = [...asks.values()].filter(a => a.status === "open").length;
  try { const b = agentsLoad(AGENTS_FILE); const now = Date.now(); for (const a of [...b.agents, ...b.young]) if (awakeRowCounts(a, now)) n++; } catch (err) { /* no rows */ }
  // to-do #402: a device paired to use the app through the relay must find the bridge awake, from anywhere and any time
  if (PHONE && opts.PHONE_RELAY_BOARD && PHONE.devices().length) n++;
  return n;
};
if (opts.AWAKE === "on") { const t = setInterval(() => awake.update(awakeReasons()), +process.env.BRIDGE_AWAKE_TICK_MS || 15000); t.unref(); setImmediate(() => awake.update(awakeReasons())); process.once("exit", () => awake.stop()); queueMicrotask(() => server.once("close", () => { clearInterval(t); awake.stop(); })); }
// Refused again after the user's Allow (to-do #704, msgs #825-#828). An Allow on a blocked card usually gets the retry
// through (msgs #815-#816), but a hook's allow cannot override the classifier: Claude Code 2.1.347 refused a ~/.zshrc edit
// again right after his Allow, three cards in a row. So once a call (this session, this asker, this input) was allowed and
// is refused again, it never gets another card in this session: the main session's refusal becomes one plain note (at most
// one per call every 10 minutes), and a worker's hook ({wait: true}) is told refusedAgain, flags its row and sends the
// worker note itself. → the reply for POST /v1/asks, or null for a call that never had an Allow (its card as before).
const grantedCalls = new Set(), refusedAgainNoted = new Map(); // session|agent|hash
const grantedKey = (session, agent, hash) => String(session || "") + "|" + String(agent || "") + "|" + String(hash || "");
function refusedAgain(b, input) {
  const tool = String(b.tool == null ? "" : b.tool).slice(0, 80), key = grantedKey(String(b.session || "").slice(0, 80), String(b.agent_id || "").slice(0, 80), inputHash(input));
  if (!grantedCalls.has(key)) return null;
  const id = String(b.id), reason = String(b.reason != null ? b.reason : b.detail || "").slice(0, 200).replace(/\s+/g, " ").trim(), now = Date.now();
  asksLog({ev: "refused-again", id, kind: "blocked", tool, agent: b.agent_id ? 1 : 0, reason});
  if (b.wait === true && b.agent_id) return {id, decidable: false, refusedAgain: true};
  if (now - (refusedAgainNoted.get(key) || 0) >= 10 * 60 * 1000) {
    refusedAgainNoted.set(key, now); if (refusedAgainNoted.size > 500) refusedAgainNoted.clear();
    const shown = grantShown(tool, input), app = appIdOf(b.app);
    inboxAdd(`Claude's safety check refused this again after your Allow${reason ? " (" + reason + ")" : ""}; it can't be allowed from here. Do it yourself if you want it: ${shown.length <= 3000 ? shown : shown.slice(0, 3000) + " \u2026"}`, "bridge", b.app && WORKERS.includes(app) ? app : BOARD_APP, {auto: true});
  }
  return {id, decidable: false, refusedAgain: true};
}
// Record a decision on an open permission / blocked card: the tailnet approver's (source unset) or the board's ("board"
// for a Deny, "board+mac-confirm" for anything the Mac dialog decided). Only these two gated paths call it.
function decideAsk(a, decision, tapped, source) {
  const id = a.id;
  a.status = decision === "allow" ? "allowed" : "denied"; a.decision = decision;
  if (!a.decidedBy) a.decidedBy = source === "phone" ? "a paired device" : source ? "the Mac" : "the app"; // the paired devices' "closed" says who (phoneClosed)
  askJoin(a.agent_id);
  let grantRow;
  if (decision === "allow" && a.kind === "blocked" && a.hash) grantedCalls.add(grantedKey(a.session, a.agent_id, a.hash)); // refused again after this Allow: a note, never another card (refusedAgain)
  if (decision === "allow" && a.kind === "blocked" && a.waits) { // a worker's refusal card: its waiting hook tells the worker to retry; the grant is that worker's (GET /v1/grants ?agent=)
    if (a.hash) grants.push({session: a.session, agent: a.agent_id, tool: a.tool, hash: a.hash, expires: Date.now() + GRANT_MS});
  } else if (decision === "allow" && a.kind === "blocked") { // the asker's own grant: a worker's card (an older hook entry, no wait) is never the main thread's
    if (a.hash) grants.push({session: a.session, agent: a.agent_id || "", tool: a.tool, hash: a.hash, expires: Date.now() + GRANT_MS});
    grantRow = terminalAdd(`${cap(USER_REF)} allowed this ${source === "phone" ? "on a paired device" : source ? "on the Mac (board + Mac confirmation)" : "on the iPad"}: ${a.summary.slice(0, 300)}. Retry it exactly as before.`, null, tapped, null, {kind: "grant", ask: id}).id; // the watcher prints it as GRANT #n (ask <id>) and wakes the AI; only the approver-gated paths write kind grant
    terminalNotify();
  }
  const verb = a.waits ? (decision === "allow" ? "let worker \"" + String(a.worker || a.agent_type || "a worker").slice(0, 80) + "\" retry" : "left worker \"" + String(a.worker || a.agent_type || "a worker").slice(0, 80) + "\" refused") : decision === "allow" ? "allowed" : a.kind === "blocked" ? "left blocked" : "denied";
  inboxAdd(`${cap(USER_REF)} ${verb}: ${a.tool} ${a.summary.slice(0, 120)}`, "terminal", tapped, {auto: true});
  asksLog({ev: "decision", id, decision, kind: a.kind, tool: a.tool, app: tapped, ...(source ? {source} : {}), ...(grantRow ? {row: grantRow} : {})});
  console.log(`ask ${id} ${decision}${source ? " (" + source + ")" : ""}`);
  asksNotify(a);
}
// The board's Allow / Deny on a permission or blocked card (--mac-confirm only). Deny is recorded at once. Allow shows the
// bridge's own Mac dialog, built from the stored card; only his Allow there allows. His Deny or the 60 s give-up denies.
// One dialog at a time (a second Allow meanwhile is 409) and CONFIRMS_PER_MIN a minute (429).
async function boardDecide(req, res, a) {
  let raw; try { raw = await readBodyCapped(req, 4 * 1024); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "upload broke off"}}); }
  const r = boardDecision(req.headers["content-type"], raw);
  if (r.error) return json(res, r.error[0], {error: {message: r.error[1]}});
  asksSweep();
  const late = () => { asksLog({ev: "late", id: a.id, status: a.status, source: "board"}); return json(res, 409, {error: {message: a.status === "gone" ? "already finished: the Claude that asked has stopped" : "already " + a.status}, status: a.status}); };
  if (a.status !== "open") return late();
  if (r.decision === "deny") { decideAsk(a, "deny", a.app, "board"); return json(res, 200, askReply(a)); }
  if (confirmOpen) { refusedLog(`board allow refused (409): a Mac confirmation is already open (${confirmOpen})`); return json(res, 409, {error: {code: "already-open", message: "a Mac confirmation is already open: answer it first"}}); }
  if (!confirmOk()) { refusedLog(`board allow refused (429): more than ${CONFIRMS_PER_MIN} confirmations a minute`); return json(res, 429, {error: {message: `slow down: at most ${CONFIRMS_PER_MIN} Mac confirmations a minute`}}); }
  confirmOpen = a.id;
  asksLog({ev: "confirm", id: a.id, kind: a.kind, tool: a.tool});
  let allowed = false;
  try { allowed = await runConfirm(confirmText(a), {runner: CONFIRM_RUNNER}); } finally { confirmOpen = null; }
  asksSweep();
  if (a.status !== "open") return late(); // decided, expired or gone while the dialog was up
  decideAsk(a, allowed ? "allow" : "deny", a.app, "board+mac-confirm");
  return json(res, 200, askReply(a));
}
const askReply = a => ({id: a.id, status: a.status, decision: a.decision || null, ...(a.answers ? {answers: a.answers} : {})});
// what the waiting hook gets: once the answer went out as an ANSWER row, the poll carries the row's number instead of the
// answers, so the session never gets the same answer twice (a deny reason and a row; code review of batch 2)
const hookReply = a => a.kind === "question" && a.lateRow ? {id: a.id, status: a.status, decision: null, row: a.lateRow} : askReply(a);
// ---- question cards (work-ready plan A2)
const QUESTION_LIFE_MS = 2 * 3600000, QUESTION_MAX_MS = 4 * 3600000;
const QUESTION_GRACE_MS = +process.env.BRIDGE_QUESTION_GRACE_MS || 35000; // longer than the hook's gap between two polls (BRIDGE_QUESTION_GRACE_MS: tests only)
const QUESTION_WAIT_MS = 30 * 60000; // how long the hook waits for a tap (its own deadline); a card says this, not its 2 h life
const QUESTION_OPEN_MAX = 20, ASK_BODY_MAX = 64 * 1024; // a runaway asker cannot fill every app with cards or the bridge's memory
function cleanQuestions(v) { // the hook's AskUserQuestion input, cut to safe sizes; null when it is not one
  if (!Array.isArray(v) || !v.length) return null;
  const str = (x, n) => String(x == null ? "" : x).replace(/\s+/g, " ").trim().slice(0, n);
  const qs = v.slice(0, 4).map(q => ({question: str(q && q.question, 500), header: str(q && q.header, 40), multiSelect: !!(q && q.multiSelect),
    options: (Array.isArray(q && q.options) ? q.options : []).slice(0, 6).map(o => ({label: str(o && o.label, 120), description: str(o && o.description, 300)})).filter(o => o.label)}));
  return qs.every(q => q.question && q.options.length) ? qs : null;
}
// {byIndex: ["label" | ["a", "b"] | null, …]} (one entry per question, in order) or the older {answers: {<question>: …}} →
// {question: "text"}; null when none. byIndex wins: two questions with the same words can each be answered (code review of
// batch 2). The second of two same-worded questions is keyed "<question> (2)" in what the hook prints.
function cleanAnswers(a, b) {
  const byIndex = b && Array.isArray(b.byIndex) ? b.byIndex : null, src = b && b.answers;
  if (!byIndex && (!src || typeof src !== "object" || Array.isArray(src))) return null;
  const out = {};
  a.questions.forEach((q, i) => {
    let v = byIndex ? byIndex[i] : Object.prototype.hasOwnProperty.call(src, q.question) ? src[q.question] : undefined;
    if (Array.isArray(v)) v = v.map(x => String(x == null ? "" : x).trim()).filter(Boolean).join(", ");
    v = String(v == null ? "" : v).replace(/\s+/g, " ").trim().slice(0, 1000);
    let key = q.question;
    for (let n = 2; Object.prototype.hasOwnProperty.call(out, key); n++) key = `${q.question} (${n})`;
    if (v) out[key] = v;
  });
  return Object.keys(out).length ? out : null;
}
const answerText = a => Object.entries(a.answers || {}).map(([q, v]) => `${q} \u2192 ${v}`).join("; ");
function questionLate(a) { // nobody is waiting for this answer any more: an ANSWER row wakes the session through the watcher
  if (a.delivered || a.lateRow) return;
  const row = terminalAdd(answerText(a), null, a.app, null, {kind: "answer", ask: a.id}); // only this path writes kind answer (POST /v1/terminal never takes a kind)
  a.lateRow = row.id;
  asksLog({ev: "late-answer", id: a.id, row: row.id});
  console.log(`ask ${a.id} answered after its hook left: terminal #${row.id}`);
  terminalNotify();
}
// A question card answered (his tap on it, or story #361: his chat reply on its row). `app` gets the "Answered:" note
// (none for a chat answer: his own message already shows it); the asking hook takes the answer on its next poll, else an
// ANSWER row wakes its session.
function cardAnswered(a, answers, app, {note = true} = {}) {
  a.status = "answered"; a.answers = answers;
  if (note) inboxAdd(`Answered: ${answerText(a).slice(0, 400)}`, "terminal", app, {auto: true, routine: true});
  asksLog({ev: "answer", id: a.id, kind: a.kind, app, answers: answerText(a).slice(0, 300), ...(note ? {} : {via: "chat"})});
  console.log(`ask ${a.id} answered`);
  const waiting = [...asksWaiters].some(w => w.id === a.id);
  asksNotify(a);
  if (waiting) a.delivered = Date.now();
  else if (!a.hookLeft && Date.now() - a.polledAt < QUESTION_GRACE_MS) setTimeout(() => questionLate(a), QUESTION_GRACE_MS).unref(); // between two polls: its next poll takes it, else a row
  else questionLate(a);
}
function asksNotify(a) { phoneClosed(a); for (const w of [...asksWaiters]) if (w.id === a.id) { asksWaiters.delete(w); clearTimeout(w.timer); json(w.res, 200, askReply(a)); } if (a.status !== "open") { badgeChanged(); if (a.kind === "question") questionRowsNow(); } } // every caller just closed the card (decided, answered, gone); a question card's To do row is ticked with it
// ---- questions in the To do list (docs/plans/2026-12-11-todo-questions.md)
// The card rows follow the open question cards: a row for each, ticked when its card closes (answered, expired, gone, or
// lost to a restart), with how it ended. `box` is a loaded todos.json the caller saves; answers whether a row was added or ticked.
const questionSkipLogged = new Set();
function questionCardRows(box) {
  const now = Date.now(), open = [...asks.values()].filter(a => a.kind === "question" && a.status === "open" && now < a.expiresAt);
  const r = todosQuestionCards(box, open.map(a => ({id: a.id, app: a.app, questions: a.questions, expiresAt: a.expiresAt})), now, id => { const a = asks.get(id); return !a ? "" : {status: a.status === "open" ? "expired" : a.status, answers: a.answers}; }); // "": lost to a restart
  const fresh = r.skipped.filter(id => !questionSkipLogged.has(id)); // once per card, not on every poll
  for (const id of fresh) questionSkipLogged.add(id);
  if (questionSkipLogged.size > 200) questionSkipLogged.clear();
  if (fresh.length) console.log(`to-do: no room for question card${fresh.length === 1 ? "" : "s"} ${fresh.join(", ")}`);
  for (const id of r.added) console.log(`to-do #${id} [question] card`);
  for (const id of r.done) { const t = box.todos.find(x => x.id === id); console.log(`to-do #${id} [question] ${t ? t.outcome : "closed"}`); }
  for (const id of r.reopened) console.log(`to-do #${id} [question] open again: its card is back`);
  return r.added.length + r.done.length + r.removed.length + r.reopened.length > 0;
}
function questionRowsNow() {
  if (!todosReadable(TODOS_FILE)) return; // a todos.json that does not parse is never overwritten
  try { const box = todosLoad(TODOS_FILE); if (questionCardRows(box)) todosSave(TODOS_FILE, box); } catch (err) { console.error("question rows: " + err.message); }
}
// A note Claude sent (--say, --done): a row per QUESTION: line.
const QUESTION_MIN_MS = +process.env.BRIDGE_QUESTION_MIN_MS > 0 ? +process.env.BRIDGE_QUESTION_MIN_MS : QUESTION_EXPIRES_MIN_MS; // the shortest `expires:` (BRIDGE_QUESTION_MIN_MS: tests and drills only)
// QUESTION EXPIRED (docs/plans/2026-12-11-question-expiry.md): a note question that timed out tells the asking Claude what
// it went with, through the watcher (tools/term-watch.sh, tools/ear-core.mjs). The bridge's own row: never owed, never an
// outage. Filed under the row's app when a watcher reads that app, else the default one.
function questionExpiredRows(list) {
  for (const q of list || []) {
    terminalAdd(q.title, null, AI_APPS.includes(appIdOf(q.app)) && appIdOf(q.app) !== FRONT_DESK ? q.app : DEFAULT_APP, null, {kind: "qexpired", todo: {id: q.id, kind: "question", ...(q.default ? {default: q.default} : {})}});
    console.log(`to-do #${q.id} [question] timed out${q.default ? ": went with " + q.default.slice(0, 80) : ""}`);
  }
  if (list && list.length) terminalNotify();
}
function noteQuestionRows(note, about = 0) { // about: the to-do an --ask --todo is about
  if (!note || !/^QUESTION:/m.test(note.text || "") || !todosReadable(TODOS_FILE)) return;
  try {
    const box = todosLoad(TODOS_FILE), r = todosNoteQuestions(box, note, Date.now(), {minMs: QUESTION_MIN_MS, about: about ? box.todos.find(t => t.id === about) : null});
    if (r.added.length + r.updated.length + r.removed.length) { todosSave(TODOS_FILE, box); console.log(`to-do: note #${note.id} questions: ${r.added.length} added, ${r.updated.length} asked again, ${r.removed.length} superseded`); }
  } catch (err) { console.error("question rows: " + err.message); }
}
// His own message (an app's or the board's send) replying to a note or to a question row: a row is answered only when the
// message picks one of its options (to-do #683); any other reply just links to the row.
// To-do #1052: each answered question's follow-up row comes back as {todo, for: "claude"|"you", title}, so the message
// that carries his pick names it to Claude (the watcher prints it) before anything else reads the row.
// Story #361: `answers` is the board's explicit choice on a reply to an open question (true: his words answer it, an
// option or not; false: only a comment; absent: the option rule). A reply on a card's row answers the card itself (one
// question cards only), as his tap on it would (with no `answers`, an older client: only an option's words, as on a note
// row). A plain message (no reply) answers only the one open question of its app (rows with no app count too), and only
// with one of its options; the message then quotes that row. Answers {re, followUps, answered: [{todo,
// answer}]}: `re` is the reply the message carries (the row it answered, for a plain message).
// To-do #2487: a reply that asks back (replyAsks) answers nothing, even marked as an answer: no close, no follow-up row;
// `stillOpen: [{todo, card?}]` names the question rows it left open, so the watcher says so.
function questionReplied(replyTo, text = "", answers, app = "") {
  const none = {re: replyTo, followUps: [], answered: []};
  if (replyTo && (!(replyTo.id > 0) || (replyTo.kind !== "note" && replyTo.kind !== "todo"))) return none;
  if (answers === false || !todosReadable(TODOS_FILE)) return none;
  try {
    const box = todosLoad(TODOS_FILE), now = Date.now();
    let ref = replyTo, row = replyTo && replyTo.kind === "todo" ? box.todos.find(t => t.id === replyTo.id) : null, pick = "";
    if (!replyTo) { // a plain message: the lone open question, and only an option's words
      const lone = todosLoneQuestion(box, text, {app, now});
      if (!lone) return none;
      row = lone.row; pick = lone.pick;
      ref = replyRef({kind: "todo", id: row.id});
      if (!ref) return none;
    }
    if (row && todoIsCardQuestion(row)) { // a card's row: the card is answered (its row closes with it)
      const a = asks.get(row.ask);
      if (row.done || !a || a.kind !== "question" || a.status !== "open" || Date.now() >= a.expiresAt || a.questions.length !== 1) return none;
      const asksBack = replyAsks(text), q = a.questions[0], label = pick || questionPick(row, text) || (answers === true && !asksBack ? withoutShotFrom(text).replace(/^\((?:screenshot|file): [^\n]*\)$/gm, "").replace(/\s+/g, " ").trim().slice(0, 1000) : "");
      if (!label) return asksBack ? {...none, stillOpen: [{todo: row.id, card: true}]} : none; // to-do #2487: he asked back; the card waits
      cardAnswered(a, {[q.question]: label}, a.app, {note: false});
      console.log(`to-do #${row.id} [question] card ${a.id} answered in the chat`);
      return {re: ref, followUps: [], answered: [{todo: row.id, answer: label.slice(0, 200), card: true}]};
    }
    const ids = todosQuestionsAnswered(box, ref.kind === "note" ? {note: ref.id} : {todo: ref.id}, now, text, {answers});
    if (!ids.length) { // to-do #2487: a reply that asks back leaves its question open; the watcher says so
      const open = replyAsks(text) ? box.todos.filter(t => !t.done && t.source === "question" && !t.ask && (ref.kind === "note" ? t.note === ref.id : t.id === ref.id)) : [];
      return open.length ? {...none, stillOpen: open.slice(0, 5).map(t => ({todo: t.id}))} : none;
    }
    todosSave(TODOS_FILE, box);
    const qs = ids.map(id => box.todos.find(t => t.id === id)).filter(Boolean);
    const fus = qs.map(q => q.followUp && box.todos.find(t => t.id === q.followUp)).filter(Boolean)
      .map(f => ({todo: f.id, for: f.kind === "for-you" ? "you" : "claude", title: f.title}));
    console.log(`to-do #${ids.join(", #")} [question] answered in the chat` + (fus.length ? `; follow-up #${fus.map(f => f.todo).join(", #")}` : ""));
    return {re: ref, followUps: fus, answered: qs.map(q => ({todo: q.id, answer: String(q.picked || "").slice(0, 200)}))};
  } catch (err) { console.error("question rows: " + err.message); return none; }
}
// One sweep at startup: a result row an older bridge left open is ticked (results are records, born done), and the question
// rows settle (a card lost to the restart, a note question past its expiry). Never on a todos.json that does not parse.
function todosStartupSweep() {
  if (!todosReadable(TODOS_FILE)) return;
  try {
    const box = todosLoad(TODOS_FILE), ids = todosSweepResults(box, Date.now());
    const notes = notesById(box.todos.filter(t => t.note > 0 && !(t.images && t.images.length)).map(t => t.note)); // to-do #212: rows from before it get their note's pictures
    const msgs = messagesById(box.todos.filter(t => !t.done && t.from && t.from.msg > 0 && !(t.images && t.images.length)).map(t => t.from.msg)); // to-do #3877: and the open ones their message's
    const pics = todosNoteImages(box, id => notes.has(id) ? {images: notePictures(notes.get(id))} : null, id => msgs.has(id) ? {images: messagePictures(msgs.get(id))} : null);
    // lanes: a stored Claude row's step that asks the user becomes his step (the dry run is printed first)
    for (const x of todosLanesPass(box, Date.now(), {dry: true})) console.log(`to-do lanes (dry run): #${x.id} step ${x.step} "${String(x.text).slice(0, 80)}" would become the user's step${x.options ? " (" + x.options.join(" / ") + ")" : ""}`);
    const laned = todosLanesPass(box, Date.now());
    if (ids.length || pics.length || laned.length) todosSave(TODOS_FILE, box);
    for (const x of laned) console.log(`to-do lanes: #${x.id} step ${x.step} is now the user's step: the row is in his lane`);
    if (ids.length) console.log(`to-do #${ids.join(", #")} [result] ticked at startup: results are records`);
    if (pics.length) console.log(`to-do #${pics.join(", #")}: their notes' pictures added`);
    todosSettled(null); // question rows: closed cards and timed-out notes leave the list
  } catch (err) { console.error("to-do startup sweep: " + err.message); }
}
// Catch up's once-a-day note (to-do #150, bridge/catchup.mjs catchUpDigest): the first sweep of each local day posts
// "Yesterday: N routine decisions, M worth a look" to the board's chat (auto: words to read, nothing wakes the AI), in
// place of a Catch up list that grows with every routine tick. todos.json's digestDay keeps it to one a day across restarts.
function catchUpDigestNote() {
  if (!fs.existsSync(TODOS_FILE) || !todosReadable(TODOS_FILE)) return; // no to-dos yet: nothing to sum, no file made
  try {
    const box = todosLoad(TODOS_FILE), d = catchUpDigest(box, Date.now());
    if (!d) return;
    todosSave(TODOS_FILE, box);
    if (d.text) { inboxAdd(d.text, "bridge", BOARD_APP, {auto: true}); console.log("catch up digest " + d.day + ": " + d.routine + " routine, " + d.worth + " worth a look"); }
  } catch (err) { console.error("catch up digest: " + err.message); }
}
// The decisions files (story #247, bridge/decisions.mjs): each new Catch up row is marked for its repo's docs/decisions.md
// (held back at once when the repo-public word check refuses it), and the decisions watcher's outcome per row
// (decisions-state.json) is copied in, so the row can show where its entry went. A decisions-backfill.json request
// (tools/decisions-backfill.mjs) marks the older rows too, once.
function decisionsSweep() {
  if (!fs.existsSync(TODOS_FILE) || !todosReadable(TODOS_FILE)) return;
  try {
    const box = todosLoad(TODOS_FILE), bf = path.join(STATE_DIR, BACKFILL_FILE), asked = fs.existsSync(bf);
    let results = {};
    try { const j = JSON.parse(fs.readFileSync(path.join(STATE_DIR, DECISIONS_STATE_FILE), "utf8")); if (j && j.rows && typeof j.rows === "object") results = j.rows; } catch { /* none yet */ }
    const before = box.todos.filter(t => t.decision).length, backfill = asked && !box.decisionsBackfilled;
    if (decisionsMark(box, {now: Date.now(), words: privateWordsLoad(STATE_DIR), owners: ownerNamesLoad(STATE_DIR), results, backfill})) todosSave(TODOS_FILE, box);
    if (asked) { fs.rmSync(bf, {force: true}); console.log(backfill ? `decisions backfill: ${box.todos.filter(t => t.decision).length - before} older Catch up rows marked for their decisions files` : "decisions backfill: already done once, request dropped"); }
  } catch (err) { console.error("decisions sweep: " + err.message); }
}
setInterval(asksSweep, 15000).unref(); // expiry and staleness happen on time even when nobody polls the status
// A worker still waiting on the terminal's permission prompt after AGENT_PROMPT_NOTE_MS: one chat note per prompt
// (agentsPromptNotes marks them; the caller saves the box first), in its app's thread (else the board's). Words to read,
// never a terminal row, ask or grant (auto: kept out of the AI's input and pushes): nothing here wakes or drives the AI
// (review R2, R4).
const PROMPT_NOTE_MS = envMs("BRIDGE_PROMPT_NOTE_MS", AGENT_PROMPT_NOTE_MS);
function promptNotes(due) {
  for (const n of due) inboxAdd(`Worker "${String(n.label).slice(0, 80)}" is waiting on a permission prompt at the terminal: ${n.what}${PROMPT_WHY[n.why] ? " (" + PROMPT_WHY[n.why] + ")" : ""} (it clears at the worker's next step)`, "bridge", n.app && WORKERS.includes(appIdOf(n.app)) ? appIdOf(n.app) : BOARD_APP, {auto: true});
}
// A worker's refusal that stands (no Retry card, or it went unanswered): one chat note, words only, as promptNotes.
// At most one a minute per worker: any local process can send the event, and its text is the sender's (security review).
const refusedNoted = new Map();
function refusedNote(a) {
  const f = a.refused, why = REFUSED_WHY[f.why], now = Date.now();
  if (now - (refusedNoted.get(a.id) || 0) < 60000) return;
  refusedNoted.set(a.id, now); if (refusedNoted.size > 500) refusedNoted.clear();
  inboxAdd(`Worker "${String(a.label || a.id).slice(0, 80)}" was refused by auto mode: ${f.what}${f.reason ? " (auto mode said: " + f.reason + ")" : ""}${why ? "; " + why : ""}. It goes on without it.`, "bridge", a.app && WORKERS.includes(appIdOf(a.app)) ? appIdOf(a.app) : BOARD_APP, {auto: true});
}
// A worker's worktree goes once its linked change merged or closed (to-do #133): checked every sweep, git runs only for a
// row that has such a change and no final answer yet. Never forced; a worktree with unpushed work or a live process in it
// stays, and the row says so (worktreeNote).
function worktreeTick() {
  try {
    const c = changesHint.rows ? changesCached() : null;
    if (!c || !c.changes.length) return;
    const box = agentsLoad(AGENTS_FILE);
    if (!agentsLoaded(box)) return;
    let prot = null;
    const done = agentsWorktreeCleanup(box, c.changes, (wt, ch) => worktreeCleanup(wt, prot || (prot = worktreeProtected()), ch));
    if (!done.length) return;
    saveAgents(box);
    for (const d of done) console.log(`worktree: agent ${d.id} ${d.state}${d.note ? " (" + d.note + ")" : ""}`);
  } catch (err) { console.error("worktree cleanup: " + err.message); }
}
// Stalled rows (to-do #176, bridge/agents.mjs agentStallOf): the sweep decides from facts, never from a worker's words.
// A row that just turned stalled gets ONE watcher row of kind "stalled", its text made by stallLine from structured fields
// ('STALLED agent <id> "<label>": <reason> since HH:MM'), delivered to the coordinator like QUEUE READY. The bridge's own
// row: never owed, never an outage. The worktree's last commit counts as a sign of life (its reflog's mtime: no git run).
const STALL_PROMPT_MS = envMs("BRIDGE_STALL_PROMPT_MS", AGENT_STALL_PROMPT_MS);
const STALL_SILENT_MS = envMs("BRIDGE_STALL_SILENT_MS", AGENT_STALL_SILENT_MS);
function stallRows(fresh) {
  const wake = wakeOn("wakeIdle"); // token switch (story #194): off, the row is still marked on the board, Claude is not woken
  for (const n of fresh) { if (wake) terminalAdd(stallLine(n), null, DEFAULT_APP, null, {kind: "stalled"}); console.log("stalled: " + stallLine(n) + (wake ? "" : " (not told: wakeIdle off)")); }
  if (fresh.length && wake) terminalNotify();
}
setInterval(() => {
  let rows = null, abox = null;
  try {
    const box = agentsLoad(AGENTS_FILE), now = Date.now(), due = agentsPromptNotes(box, now, PROMPT_NOTE_MS), swept = agentsSweep(box, now);
    const st = agentsLoaded(box) ? agentsStalls(box, now, {promptMs: STALL_PROMPT_MS, silentMs: STALL_SILENT_MS, facts: {commitAt: worktreeCommitAt, commit: worktreeCommit}}) : {changed: false, fresh: []};
    if (swept || due.length || st.changed) saveAgents(box);
    promptNotes(due); stallRows(st.fresh.filter(n => n.reason !== "silent")); // after the save: a line is never sent twice. A silent agent is the Work check's to wake Claude about (to-do #1054: only one with no live child, counted per week); its row still shows it, grey

    if (agentsLoaded(box)) { rows = [...box.agents, ...box.young]; abox = box; }
  } catch (err) { console.error("agents sweep: " + err.message); } // not loaded: rows stays null and todoAgentRows decides (null for a broken file)
  try { changesPruned(); const tbox = todosSettled(rows); if (abox) queueReadyCheck(abox, tbox); } catch (err) { console.error("to-do settle: " + err.message); }
  worktreeTick();
  decisionsSweep();
  catchUpDigestNote(); // rows turn ready on time with no app open (#1953); old merged changes go (#1977); rows that grew old go (#1998)
}, envMs("BRIDGE_AGENTS_SWEEP_MS", 60000)).unref(); // quiet rows and young rows change with time alone (#1610); the env is for tests only
// The Work reconcile (docs/plans/2026-12-11-work-reconcile.md): once a minute, each live automatic row against the machine.
// A job's .output file held open by no process (lsof, argv only, no shell) = its process is gone; a session whose Claude
// Code pid is gone = its rows are over. Facts are gathered first (async), then agents.json is loaded, changed and saved in
// one synchronous step. lsof missing or failing = unknown, which ends nothing.
const LSOF = process.env.BRIDGE_LSOF || (fs.existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "lsof");
const PS = process.env.BRIDGE_PS || (fs.existsSync("/bin/ps") ? "/bin/ps" : "ps");
const TOOL_ENV = {PATH: "/usr/sbin:/usr/bin:/bin"};
const niced = child => { try { if (child.pid) os.setPriority(child.pid, 15); } catch (e) {} return child; }; // the look at the machine never competes with the work it looks at
// Answers Map out → [pid of each process holding it open] ([] = held by nobody), or null (unknown).
function lsofHeld(outs, ms = 5000) {
  return new Promise(resolve => {
    if (!outs.length) return resolve(new Map());
    niced(execFile(LSOF, ["-F", "pn", "--", ...outs], {timeout: ms, maxBuffer: 1 << 20, env: TOOL_ENV}, (err, stdout) => {
      if (err && !(err.code === 1 && !err.killed && !err.signal)) return resolve(null); // exit 1 = some file held by nobody (normal)
      const names = new Map();
      let pid = 0;
      for (const l of String(stdout || "").split("\n")) {
        if (l[0] === "p") pid = +l.slice(1) || 0;
        else if (l[0] === "n") { const n = l.slice(1); if (!names.has(n)) names.set(n, new Set()); if (pid) names.get(n).add(pid); }
      }
      const m = new Map();
      for (const o of outs) { let real = o; try { real = fs.realpathSync(o); } catch (e) {} m.set(o, {held: names.has(o) || names.has(real), pids: [...new Set([...(names.get(o) || []), ...(names.get(real) || [])])]}); }
      resolve(m);
    }));
  });
}
// Busy jobs (to-do #750): one ps for every job a pass (pid, parent, CPU time), and one lsof over the jobs' own processes
// for the files they write. Answers Map out → true | false | null (bridge/agents.mjs jobBusy), against the pass before.
const busySamples = new Map(); // out → {at, cpu, sizes}
const psAll = () => new Promise(resolve => niced(execFile(PS, ["-axo", "pid=,ppid=,time=,command="], {timeout: 5000, maxBuffer: 16 << 20, env: TOOL_ENV}, (err, stdout) => resolve(err ? null : psParse(stdout)))));
const psFull = () => new Promise(resolve => niced(execFile(PS, PS_ARGS, {timeout: 5000, maxBuffer: 32 << 20, env: {...TOOL_ENV, ...PS_ENV}}, (err, stdout) => resolve(err ? null : psTable(stdout))))); // with start times (bridge/processes.mjs)
// The regular files those processes have open for writing: Map pid → [path]. Unknown (lsof failed) = none.
const lsofWrites = pids => new Promise(resolve => {
  if (!pids.length) return resolve(new Map());
  niced(execFile(LSOF, ["-a", "-p", pids.slice(0, 400).join(","), "-F", "patn"], {timeout: 5000, maxBuffer: 4 << 20, env: TOOL_ENV}, (err, stdout) => {
    const m = new Map();
    let pid = 0, write = false, reg = false;
    for (const l of String(stdout || "").split("\n")) {
      if (l[0] === "p") { pid = +l.slice(1) || 0; write = reg = false; }
      else if (l[0] === "f") write = reg = false;
      else if (l[0] === "a") write = l[1] === "w" || l[1] === "u";
      else if (l[0] === "t") reg = l.slice(1) === "REG";
      else if (l[0] === "n" && pid && write && reg) { if (!m.has(pid)) m.set(pid, []); if (m.get(pid).length < 50) m.get(pid).push(l.slice(1)); }
    }
    resolve(m);
  }));
});
// lastTrees: the pass's process facts for the lock waits (bridge/lockwaits.mjs), null when ps gave nothing.
let lastTrees = null;
async function jobsBusy(held, sessionPids) {
  lastTrees = null;
  const out = new Map(), roots = new Map(), skip = new Set([process.pid, ...sessionPids]); // a session or the bridge holding the file is not the job
  for (const [o, h] of held || []) { const pids = h.pids.filter(p => !skip.has(p)); if (pids.length) roots.set(o, pids); }
  for (const o of busySamples.keys()) if (!roots.has(o)) busySamples.delete(o);
  if (!roots.size) return out;
  const procs = await psAll();
  if (!procs) return out;
  const trees = procTrees(procs, roots), at = Date.now();
  lastTrees = {trees, procs};
  const idle = [...trees].filter(([o, cpu]) => jobBusy(busySamples.get(o), {at, cpu}) !== true); // the second lsof only for jobs whose CPU does not already say busy
  const writes = await lsofWrites([...new Set(idle.flatMap(([, t]) => [...t.keys()]))]);
  for (const [o, cpu] of trees) {
    let real = o; try { real = fs.realpathSync(o); } catch (e) {}
    const sizes = new Map();
    for (const pid of cpu.keys()) for (const file of writes.get(pid) || []) if (file !== o && file !== real && !sizes.has(file) && sizes.size < 200) { try { sizes.set(file, fs.statSync(file).size); } catch (e) {} }
    const cur = {at, cpu, sizes};
    out.set(o, jobBusy(busySamples.get(o), cur));
    busySamples.set(o, cur);
  }
  return out;
}
// Ends one job's processes (SIGTERM): those holding its output file open, and their descendants; never the bridge or a
// Claude Code session. Answers how many were signalled (0: already gone), or null when lsof gave no answer (to-do #1730:
// on a loaded Mac its 5 s cap ran out, Stop signalled nothing and still said stopped; it now gets 20 s, and unknown is
// never reported as stopped).
async function jobStop(out, sessionPids) {
  if (!out) return 0;
  const held = await lsofHeld([out], 20000), skip = new Set([process.pid, ...sessionPids]);
  if (!held) return null;
  const roots = held.has(out) ? held.get(out).pids.filter(p => !skip.has(p)) : [];
  if (!roots.length) return 0;
  const procs = await psAll();
  const pids = procs ? [...procTrees(procs, new Map([[out, roots]])).get(out).keys()].filter(p => !skip.has(p)) : roots;
  let n = 0;
  for (const pid of pids) { try { process.kill(pid, "SIGTERM"); n++; } catch (e) { /* gone */ } }
  return n;
}
let reconciling = false;
const transcriptPaths = new Map(); // agent → its transcript file, found once
async function workReconcile() {
  if (reconciling) return;
  reconciling = true;
  try {
    const needs = agentsReconcileNeeds(agentsLoad(AGENTS_FILE));
    const held = await lsofHeld([...new Set([...needs.outs, ...needs.awaits, ...needs.lost])]);
    const alive = new Map(Object.entries(needs.pids).map(([s, pid]) => [s, pidAlive(pid)]));
    const dirs = claudeDirs(), ends = new Map();
    for (const x of needs.agents || []) { const e = agentTranscriptEnd(dirs, x.session, x.agentId, transcriptPaths); if (e) ends.set(x.id, e); } // an agent's own end (API error, finished)
    const busy = await jobsBusy(held && new Map([...held].filter(([o]) => needs.outs.includes(o))), Object.values(needs.pids)).catch(() => new Map());
    // who waits on which lock (to-do #832): known only when ps answered; a wait loop's watched file: empty, and held by nobody
    let locks = null;
    try { if (lastTrees) locks = lockWaits({...lastTrees, waits: readWaits(), slots: testSlotDirs().map(d => readSlot(d)), busy: o => busy.has(o) ? busy.get(o) : null}); } catch (err) { console.error("lock waits: " + err.message); }
    const awaited = o => { if (!held || !held.has(o)) return null; try { return {empty: fs.statSync(o).size === 0, held: held.get(o).held}; } catch { return null; } };
    // Loaded only now, after the last await: from here to the save nothing else can write. Loaded before the ps and lsof
    // of jobsBusy (seconds on a busy Mac), the pass saved a box that old, and every tick or event stored meanwhile was
    // lost without a word (to-do #819: "2 of 3 steps done", then the step was unticked again).
    const box = agentsLoad(AGENTS_FILE);
    const r = agentsReconcile(box, {held: o => held && held.has(o) ? held.get(o).held : null, busy: o => busy.has(o) ? busy.get(o) : null, ...(locks ? {lock: o => locks.get(o) || null} : {}), awaited, sessionAlive: s => alive.has(s) ? alive.get(s) : null, agentEnd: a => ends.get(a.id) || null}, Date.now());
    if (r.changed) saveAgents(box);
    for (const e of r.ended) console.log(`work reconcile: ${e.id} ended (${e.why})`);
  } catch (err) { console.error("work reconcile: " + err.message); } finally { reconciling = false; }
}
setInterval(workReconcile, envMs("BRIDGE_RECONCILE_MS", 30000)).unref(); // two passes in a row end a row: gone from Now 30 to 60 s after its process
// Loads todos.json, settles its waits (agents.json read only when some open row waits on an agent; `rows` reuses rows the
// caller already holds) and saves when that changed. Synchronous from load to save: nothing else can write in between.
// Answers the box. A caller that changes the box further settles it again before its own save (todosSettle below).
function todosSettled(rows, changeRows, sweptRows) {
  const box = todosLoad(TODOS_FILE);
  const s = todosSettle(box, todoAgents(box, rows), Date.now(), todoChanges(box, changeRows), changeRows ? sweptRows || null : todoSwept(box));
  let q = false; // the question cards' rows (a restart's lost cards leave the list here); never on a todos.json that does not parse
  let expired = []; // note questions past their expiry (docs/plans/2026-12-11-question-expiry.md)
  if (todosReadable(TODOS_FILE)) { try { q = questionCardRows(box); expired = todosQuestionsExpire(box, Date.now()); } catch (err) { console.error("question rows: " + err.message); } }
  for (const id of s.flagged || []) { const t = box.todos.find(x => x.id === id); if (t && t.ended) console.log(`to-do #${id}: change ${t.ended.change} ${t.ended.state}; still needed?`); } // issue #52
  let idle = {changed: false, say: []}; // the idle rule (bridge/todos.mjs todoIdle): the TODO IDLE line and the "Still want these?" row
  if (todosReadable(TODOS_FILE)) { try { idle = todoIdleSettled(box); } catch (err) { console.error("to-do idle: " + err.message); } }
  if (s.changed || q || expired.length || idle.changed) { todosSave(TODOS_FILE, box); todosClosedRows(box, s.closed); todosReadyRows(box, s.ready); questionExpiredRows(expired); }
  if (idle.changed) badgeChanged();
  if (!changeRows) autofixRefresh(null, box); // story #327: a worker started on a fix row moves the chip (one writer rule: a caller with change rows refreshes itself)
  return box;
}
// TODO IDLE (the plan's Idle rule): open rows that are Claude's move with no worker, no wait and no date, past their
// time. One terminal row of kind "todoidle" a day at most ("TODO IDLE: #450 Install the note model (5 d, low); ...
// Start it, pass it, date it or drop it."), the bridge's own: never owed, never an outage. The clock ({liveAt, saidAt})
// lives in todo-idle.json beside todos.json, so a to-do file with nothing to change is never rewritten.
const TODO_IDLE_FILE = path.join(path.dirname(TODOS_FILE), "todo-idle.json");
const TODO_IDLE_SAY = envMs("BRIDGE_TODO_IDLE_SAY_MS", TODO_IDLE_SAY_MS), TODO_IDLE_HOLD = envMs("BRIDGE_TODO_IDLE_HOLD_MS", TODO_IDLE_HOLD_MS);
function todoIdleSettled(box) {
  let clock = {}; try { const j = JSON.parse(fs.readFileSync(TODO_IDLE_FILE, "utf8")); if (j && typeof j === "object") clock = {liveAt: +j.liveAt || 0, saidAt: +j.saidAt || 0, ...(+j.longAt > 0 ? {longAt: +j.longAt} : {})}; } catch { /* none yet */ }
  const now = Date.now(), r = todosIdleSettle(box, clock, now, {sayMs: TODO_IDLE_SAY, holdMs: TODO_IDLE_HOLD});
  const long = todosLongSettle(box, clock, now); // to-do #3582: 150 open rows, said once
  if (r.clock || long.clock) { const tmp = TODO_IDLE_FILE + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(clock)); fs.renameSync(tmp, TODO_IDLE_FILE); }
  if (r.say.length && wakeOn("wakeIdle")) { // token switch (story #194)
    terminalAdd(todoIdleLine(r.say, now), null, DEFAULT_APP, null, {kind: "todoidle", todos: r.say.slice(0, 30).map(x => x.t.id)});
    terminalNotify();
    console.log("to-do idle: " + r.say.slice(0, 5).map(x => "#" + x.t.id).join(", ") + (r.say.length > 5 ? " and " + (r.say.length - 5) + " more" : ""));
  }
  if (long.say) { terminalAdd(long.say, null, DEFAULT_APP, null, {kind: "todoidle"}); terminalNotify(); console.log("to-do: " + long.say); }
  return r;
}
// QUEUE READY (bridge/queue.mjs, to-do #75): when a worker leaves the Work column (or, once an hour, when nothing runs)
// and ready for-claude rows wait, one terminal row of kind "queueready" wakes the main session through the watcher
// ("QUEUE READY: #12 Title (high); ..."). The bridge's own row: never owed, never an outage. Not while an earlier one is
// still unread by the watcher (a session that is away gets one line, not one an hour). `abox`: the agents.json the
// caller holds (else read here); queueWorkers counts it, young rows included (#417); `tbox`: a settled todos.json the caller holds (else settled here).
const queueState = {prev: null, idleSince: null, readySince: null, lastAt: 0, dropAt: null};
const QUEUE_REMIND = envMs("BRIDGE_QUEUE_REMIND_MS", QUEUE_REMIND_MS);
const QUEUE_GRACE = envMs("BRIDGE_QUEUE_GRACE_MS", QUEUE_GRACE_MS); // a drop is said this much later (to-do #221)
const QUEUE_IDLE = envMs("BRIDGE_QUEUE_IDLE_MS", QUEUE_IDLE_MS), QUEUE_REPEAT = envMs("BRIDGE_QUEUE_REPEAT_MS", QUEUE_REPEAT_MS);
// When the registered AI's main thread ended its last turn (its last hook was Stop), else null (working, or unknown).
const queueIdleSince = () => aiSession && aiHook && aiHook.session === aiSession.id && aiHook.event === "Stop" ? aiHook.at : null;
// The stored stories snapshot joined with the to-dos and agents (storiesView rows: state, on), [] with none.
function queueStoryRows(todos, agents) {
  try {
    const sb = storiesLoad(STORIES_FILE);
    if (!sb || sb.bad) return [];
    return storiesView(sb, null, {todos, agents}).stories;
  } catch (err) { console.error("queue ready (stories): " + err.message); return []; }
}
// The work order now (bridge/queue.mjs workQueue, story #399): THE one list QUEUE READY, the Stop hook (GET /v1/queue-ready)
// and the Plan tab (GET /v1/stories `work`) read. rows: agents.json rows (young ones too); box: a settled todos.json.
function workNow(rows, box, now = Date.now()) {
  return workQueue({agents: rows, box, stories: queueStoryRows(box.todos, rows), owners: ownerNamesLoad(STATE_DIR), now}); // his name in a criterion: "the owner" (private-words.txt "@owner" lines)
}
// The work available now, for the Stop hook (GET /v1/queue-ready): the same lists the QUEUE READY line names.
function queueNow() {
  const {rows, live} = queueWorkers(agentsLoad(AGENTS_FILE)); // the QUEUE READY line's own count
  const box = todosReadable(TODOS_FILE) ? todosSettled(null) : {todos: []}, w = workNow(rows, box), ready = w.todos, stories = w.stories;
  const {limit, paced} = queueLimitNow();
  const slots = {free: Math.max(0, limit - live), limit, ...(paced ? {paced: true} : {})};
  const any = limit > 0 && ready.length + stories.length > 0; // a limit of 0 (paused by the pacing rules, or the plan used up): no work to start, the Stop hook refuses nothing
  return {live, limit, ...(limit > 0 ? {} : {paused: true}), free: slots.free, todos: ready.slice(0, QUEUE_IDS_MAX).map(t => ({id: t.id, title: t.title})), stories: stories.slice(0, QUEUE_IDS_MAX), sig: queueSig(ready, stories), text: any ? queueText(ready, {...slots, free: Math.max(1, slots.free)}, stories) : ""};
}
// GET /v1/stories: the stories view with the work order (story #399, `work`: workOrderServed of workNow), whose own mark
// joins `last`, so a board asking ?since= gets the whole answer again when either changed.
function storiesWithWork(since) {
  const {rows} = queueWorkers(agentsLoad(AGENTS_FILE)), box = todosReadable(TODOS_FILE) ? todosSettled(null) : {todos: []};
  const v = storiesView(storiesLoad(STORIES_FILE), null, {todos: box.todos, agents: rows});
  if (!v.configured) return v; // no stories yet: the Plan tab shows how to set them up, not a work order
  let work = null;
  try { work = workOrderServed(workQueue({agents: rows, box, stories: v.stories, owners: ownerNamesLoad(STATE_DIR), now: Date.now()})); } catch (err) { console.error("work order: " + err.message); }
  if (!work) return since != null && since !== "" && v.last === String(since) ? {last: v.last, unchanged: true, checkedAt: v.checkedAt} : v;
  const last = (v.last || "") + "~" + workMark(JSON.stringify(work));
  if (since != null && since !== "" && last === String(since)) return {last, unchanged: true, ...(v.checkedAt != null ? {checkedAt: v.checkedAt} : {})};
  return {...v, last, work};
}
function workMark(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h.toString(36); }
function queueReadyCheck(abox, tbox) {
  try {
    if (!abox) { abox = agentsLoad(AGENTS_FILE); if (!agentsLoaded(abox)) return; } // not loaded: no count, no drop
    const {rows, live, ids} = queueWorkers(abox);
    if (!todosReadable(TODOS_FILE)) return;
    const now = Date.now(), box = tbox || todosSettled(null), w = workNow(rows, box, now), ready = w.todos, stories = w.stories;
    const {limit, paced} = queueLimitNow(); // plan pacing on: the paced limit (story #191); 0 (plan used up): no line
    const n = ready.length + stories.length;
    const why = queueStep(queueState, {running: live, live: ids, limit, ready: limit > 0 ? n : 0, now, remindMs: QUEUE_REMIND, graceMs: QUEUE_GRACE, idleSince: queueIdleSince(), idleMs: QUEUE_IDLE, repeatMs: QUEUE_REPEAT, sig: queueSig(ready, stories)});
    if (!why || !wakeOn("wakeReady")) return; // token switch wakeReady off (story #194): no QUEUE READY line
    const cur = earCursor();
    if (terminalAll().msgs.some(m => m.kind === "queueready" && (cur == null ? !m.deliveredAt : m.id > cur) && now - m.t < OWED_DAY_MS && queueStill(m, ready) !== "")) return; // the last one is still unread (a moot one, every row it named started since, does not count)
    const slots = {free: Math.max(0, limit - live), limit, ...(paced ? {paced: true} : {})};
    terminalAdd(queueText(ready, slots, stories), null, DEFAULT_APP, null, {kind: "queueready", queue: ready.map(t => t.id), stories: stories.slice(0, Math.max(QUEUE_TOP, Math.min(slots.free, QUEUE_IDS_MAX))), slots});
    terminalNotify();
    console.log(`queue ready (${why}): ${[...ready.slice(0, 3).map(t => "#" + t.id), ...stories.slice(0, 3).map(s => s.ref)].join(", ")}`);
  } catch (err) { console.error("queue ready: " + err.message); }
}
// The idle wake (#1421) needs a look while nothing else happens: every BRIDGE_QUEUE_TICK_MS (2 min), and only while the
// main thread has been idle QUEUE_IDLE (a working session or an unknown one costs one comparison).
const queueTick = setInterval(() => { const t = queueIdleSince(); if (t != null && Date.now() - t >= QUEUE_IDLE) queueReadyCheck(null); }, envMs("BRIDGE_QUEUE_TICK_MS", 120000));
queueTick.unref();
// The coordinator config's `## Limits` `- workers: N`: BRIDGE_COORDINATOR_FILE, else coordinator.md in the Claude config
// dir that holds the registered AI session's transcript (the home bridge reads ~/.claude-home's, the work one ~/.claude's),
// else QUEUE_LIMIT_DEFAULT. The dir is found once per session.
let queueDir = {session: "", dir: ""};
// Story #364: the same read gives `- pace by plan: on|off` (queueCoordPace: true/false, null when the file has no such line).
// To-do #1952: the pacing rules (bridge/pacing.mjs, the usage popover's Pacing) set the count; unsaved, the coordinator's.
function queueRules() { const c = queueCoord(); return readPacing(STATE_DIR, c.workers, c.pause); }
function queueBase(r = queueRules()) { return r.mode === "manual" ? r.onPace : r.mode === "pin" && r.pin ? Math.max(r.max, r.pin.count) : r.max; } // the count before plan pacing (story #191) may lower it
function queueCoordPace() { return queueCoord().pace; }
let queueCoordMemo = {at: 0, file: "", v: null};
function queueCoord() {
  let file = process.env.BRIDGE_COORDINATOR_FILE || "";
  if (!file && aiSession && aiSession.id && /^[\w-]{1,80}$/.test(aiSession.id)) {
    if (queueDir.session !== aiSession.id) {
      queueDir = {session: aiSession.id, dir: ""};
      for (const d of claudeDirs()) {
        let projects = []; try { projects = fs.readdirSync(path.join(d, "projects")); } catch { continue; }
        if (projects.some(p => fs.existsSync(path.join(d, "projects", p, aiSession.id + ".jsonl")))) { queueDir.dir = d; break; }
      }
    }
    if (queueDir.dir) file = path.join(queueDir.dir, "coordinator.md");
  }
  const none = {workers: QUEUE_LIMIT_DEFAULT, pace: null, pause: null};
  if (!file) return none;
  const now = Date.now();
  if (queueCoordMemo.v && queueCoordMemo.file === file && now - queueCoordMemo.at < 5000) return queueCoordMemo.v;
  let text = ""; try { text = fs.readFileSync(file, "utf8"); } catch { return none; }
  const v = {workers: queueLimitOf(text) || QUEUE_LIMIT_DEFAULT, pace: queuePaceOf(text), pause: queuePauseOf(text), file};
  queueCoordMemo = {at: now, file, v};
  return v;
}
// The swept changes' tombstones (#2012): a change a to-do closes on still counts for 24 h after the filters swept it. Read
// only when some open row closes on a change.
const todoSwept = box => { if (!todosClosingChanges(box).size) return null; const c = changesCached(); return c && c.swept || null; };
// Rows the settle ticked by their closes-on (#2012): one log line each; a for-you one lowers the badge. The tick itself
// pushes nothing (rows it unblocks push as usual, through todosReadyRows).
function todosClosedRows(box, ids) {
  let mine = false;
  for (const id of ids || []) {
    const t = box.todos.find(x => x.id === id);
    if (!t) continue;
    console.log(`to-do #${t.id} [${t.kind}] done: ${t.doneNote || "closed"}`);
    if (t.kind === "for-you") mine = true;
  }
  if (mine) badgeChanged();
}
const todoAgents = (box, rows) => !todosNeedAgents(box) ? null : rows || todoAgentRows();
// changes.json's rows for a settle, only when some open to-do waits on a change; `rows` reuses rows the caller holds. A file
// that is there but does not parse is "not loaded" (null): change waits stay as they are rather than all turning "gone".
// Read through changesCached (should-fix 19): the apps poll the to-dos every 3 s. With no change rows a to-do that only
// names a branch has nothing to link, so nothing is read for it.
const todoChanges = (box, rows) => {
  if (!todosNeedChanges(box)) return null;
  if (rows) return rows;
  const c = changesCached();
  if (!c) return null;
  if (!c.changes.length && !todosWaitedChanges({todos: box.todos.filter(t => !t.done)}).size && !(c.swept && todosClosingChanges(box).size)) return null;
  return c.changes;
};
// changes.json by the file's identity (should-fix 13, 19): read again only when the file changed. Answers the loaded box,
// READ ONLY (a caller that changes it clones it first), an empty box when there is no file, or null when it does not parse.
let changesCache = null;
function changesCached() {
  let st; try { st = fs.statSync(CHANGES_FILE); } catch (err) { return {last: 0, changes: []}; }
  const key = st.ino + ":" + st.mtimeMs + ":" + st.size;
  if (changesCache && changesCache.key === key) return changesCache.box;
  const box = changesLoad(CHANGES_FILE);
  changesCache = {key, box};
  return box;
}
// Auto-fix (story #327, bridge/autofix.mjs). autofixRun: one pass after a Changes round, a ci or review sync and a switch
// change; synchronous from load to save; a failure is logged and never fails its caller. autofixRefresh: the served
// overlay moves without changes.json moving (a worker starts on a fix row), so when it differs from the last one announced,
// changes.json's `last` goes up (the boards refetch on the hint). One writer rule (plan review F5): a route holding its own
// changes box passes it, and nothing saves that box after; todosSettled refreshes only when it holds no change rows.
const AUTOFIX_PATH = path.join(STATE_DIR, AUTOFIX_FILE);
let autofixBadSaid = false, autofixSig = null;
function autofixState() {
  const st = autofixLoad(AUTOFIX_PATH);
  if (!st && !autofixBadSaid) { autofixBadSaid = true; console.error("auto-fix: autofix.json does not parse; auto-fix does nothing until it is fixed or deleted"); }
  if (st) autofixBadSaid = false;
  return st;
}
function autofixRun(cbox) {
  try {
    const st = autofixState();
    if (!st || (!Object.keys(st.repos).length && !Object.keys(st.changes).length)) return;
    const box = cbox || changesLoad(CHANGES_FILE);
    if (!box || !todosReadable(TODOS_FILE)) return;
    const tbox = todosLoad(TODOS_FILE), cfg = watchersConfigLoad(STATE_DIR, watchersCtx());
    if (autofixSig === null) autofixRefresh(box, tbox); // review 4: the first look after a start is taken BEFORE the pass, so what it files moves the chip
    const r = autofixPass(st, {changes: box.changes, tbox, covers: autofixCovers(cfg && cfg.ci, codeHostLoad(STATE_DIR).host)});
    if (r.todosChanged) { todosSave(TODOS_FILE, tbox); todosReadyRows(tbox, r.filed); }
    if (r.changed) autofixSave(AUTOFIX_PATH, st);
    const said = [["filed", r.filed], ["gave up", r.gaveUp], ["ticked", r.ticked], ["parked", r.parked]].filter(([, ids]) => ids.length).map(([w, ids]) => w + " " + ids.map(i => "#" + i).join(" "));
    if (r.adopted) said.push(r.adopted + " adopted"); // ids and counts only, never forge text
    if (said.length) console.log("auto-fix: " + said.join(", "));
    autofixRefresh(box, tbox);
  } catch (err) { console.error("auto-fix: " + err.message); }
}
function autofixRefresh(cbox, tbox) {
  try {
    const st = autofixLoad(AUTOFIX_PATH);
    if (!st || (!Object.keys(st.repos).length && !Object.keys(st.changes).length && autofixSig === null)) return; // never on: nothing read further
    const seen = cbox || changesCached(); // read only; loaded again below to bump
    if (!seen || !seen.changes.length) return;
    const s = autofixServed(st, seen.changes, (tbox || todosLoad(TODOS_FILE)).todos);
    const sig = JSON.stringify([s.top, [...s.rows]]);
    if (autofixSig === null) { autofixSig = sig; return; } // first look since the start: the boards load whole anyway
    if (sig === autofixSig) return;
    const box = cbox || changesLoad(CHANGES_FILE);
    if (!box) return;
    box.last++; changesSave(CHANGES_FILE, box); changesHintSet(box);
    autofixSig = sig; // set only after the save that carries the bump
  } catch (err) { console.error("auto-fix: " + err.message); }
}
// The overlay on an answer of changesView's shape. todos.json is read only when some change has auto-fix state (review 3).
const autofixView = view => {
  if (!view || !Array.isArray(view.changes)) return view; // an `unchanged` answer
  try { const st = autofixLoad(AUTOFIX_PATH); return st ? autofixOverlay(view, st, Object.keys(st.changes).length ? todosLoad(TODOS_FILE).todos : []) : view; } catch (err) { return view; }
};
const autofixOk = rateGate(30); // POST /v1/changes/autofix: 30 a minute
// Whether an agent still pins its change against the filters (should-fix 4): its row is live, or finished less than
// CHANGE_AGENT_PIN_MS ago. Gone from agents.json: no pin. agents.json missing or broken: null (every agent pins).
function changeAgentHolds(now = Date.now()) {
  const rows = todoAgentRows();
  if (!rows) return null;
  // a finished agent whose report the bridge has read (result block or none) holds nothing: its work is in (item 2; the
  // coordinator used to clear it by hand with --change-upsert <id> --agent none)
  return id => { const a = rows.find(x => x.id === id) || rows.find(x => x.aka === id); return !!a && (!AGENT_FINISHED_STATES.includes(a.state) || (!a.result && !a.noResult && now - finishTime(a) <= CHANGE_AGENT_PIN_MS)); };
}
// A swept change a to-do waits on again comes back (should-fix 2; changes.mjs changesRestore). Answers how many came back.
function changesRestoreFor(ids) {
  const want = [...new Set((ids || []).filter(Boolean))];
  if (!want.length) return 0;
  const box = changesLoad(CHANGES_FILE);
  if (!box || !box.swept) return 0;
  const n = changesRestore(box, want);
  if (!n) return 0;
  changesSave(CHANGES_FILE, box); changesHintSet(box);
  console.log(`changes: ${n} brought back (a to-do waits on ${n === 1 ? "it" : "them"} again)`); // a count only
  return n;
}
const waitChangeIds = list => { try { return parseWaits(list).filter(w => w.change != null).map(w => w.change); } catch (err) { return []; } };
// The timer's prune (#1977): merged and closed rows past 30 days or past 100 go; then the filters' sweep (#1998: a row grows
// old with no poll running), skipped while the to-dos cannot be read (review R2); then the swept rows' tombstones past
// 24 h (a filtered row's text never stays in the file longer). The hint follows.
function changesPruned() {
  if (!changesHint.rows && !changesHint.swept) return; // swept: tombstones outlive the last row, and go after 24 h
  const box = changesLoad(CHANGES_FILE);
  if (!box) return;
  const n = changesPrune(box), gone = changesSwept(box), expired = changesSweptExpire(box);
  if (!n && !gone && !expired) return;
  changesSave(CHANGES_FILE, box); changesHintSet(box);
  if (n) console.log(`changes: ${n} old merged or closed pruned`);
}
// The change ids open to-dos wait on, or null when todos.json is there but does not parse (then nothing is swept).
const changesWaited = () => todosReadable(TODOS_FILE) ? todosWaitedChanges(todosLoad(TODOS_FILE)) : null;
const changesAnyFiltered = (box, now = Date.now()) => { const f = changesFilters(box); return box.changes.some(c => changeFilterMatch(c, f, now)); };
// The sweep with its one log line (a count only, never an id or a name). waited: the caller's, else read here, only when
// some row matches. Answers how many went.
function changesSwept(box, waited) {
  if (!changesAnyFiltered(box)) return 0;
  const g = changesSweep(box, waited === undefined ? changesWaited() : waited, Date.now(), changeAgentHolds()), n = g.repo + g.age;
  if (n) console.log(`changes: ${n} removed by filters`);
  return n;
}
const todoFindChange = id => { const c = changesCached(); return c ? c.changes.find(x => x.id === id) || null : null; };
// agents.json's agents and young rows for a settle, cached by the file's identity (the apps poll the to-dos every 3 s; the
// file changes far less often). An agents.json that is there but did not parse (agentsLoad's empty box, last 0) is "not
// loaded": null, so the settle leaves every agent wait alone instead of ending them all.
let todoAgentsCache = null;
const agentsLoaded = a => !!(a.last || a.agents.length || a.young.length); // false for agentsLoad's empty box (no file, or one that did not parse)
function todoAgentRows() {
  let st; try { st = fs.statSync(AGENTS_FILE); } catch (err) { return null; }
  const key = st.ino + ":" + st.mtimeMs + ":" + st.size;
  if (todoAgentsCache && todoAgentsCache.key === key) return todoAgentsCache.rows;
  const a = agentsLoad(AGENTS_FILE);
  if (!agentsLoaded(a)) return null;
  todoAgentsCache = {key, rows: [...a.agents, ...a.young]};
  return todoAgentsCache.rows;
}
// TODO READY (build 2): a for-claude row whose last wait just ended wakes the main session through the watcher
// (tools/term-watch.sh prints "TODO READY #<id> [for-claude] <title>"). The bridge's own row: never owed, never an outage.
// "Your turn" (O3): a for-you row whose last wait just ended pushes once to the note-push apps' devices (pushedAt on the
// row, so never twice). `byHand`: the rows a person's own tap in this request made ready — the row they unblocked, or the
// rows that waited on the one they ticked or deleted (no push: they are looking at it).
function todosReadyRows(box, ids, byHand = []) {
  let added = 0;
  const turn = [];
  for (const id of ids || []) {
    const t = box.todos.find(x => x.id === id);
    if (t && !t.done && todoTurn(t) === "you" && !t.pushedAt && !(byHand || []).includes(id)) turn.push(t);
    if (!t || t.done || todoTurn(t) !== "claude") continue; // lanes: a row whose open step is his is not Claude's to start
    if (!wakeOn("wakeReady")) { console.log(`to-do #${t.id} [${t.kind}] ready (not told: wakeReady off)`); continue; } // token switch (story #194)
    terminalAdd(jobPartReadyText(t), null, DEFAULT_APP, null, {kind: "todoready", todo: {id: t.id, kind: t.kind}}); // story #460: names the next part
    console.log(`to-do #${t.id} [${t.kind}] ready`);
    added++;
  }
  if (added) terminalNotify();
  if (turn.length) todosTurnPush(box, turn);
}
function todosTurnPush(box, rows) {
  if (!apns.configured()) return; // push off: nothing marked, nothing sent
  const at = Date.now();
  for (const t of rows) t.pushedAt = at;
  todosSave(TODOS_FILE, box);
  for (const t of rows) {
    console.log(`to-do #${t.id} [for-you] ready: Your turn pushed`);
    apns.notifyTodo({id: t.id, title: t.title}, NOTE_PUSH_APPS).catch(err => console.error("APNs: " + err.message));
  }
}
// Who may send a to-do action: done / undo / delete / foryou anyone who reaches the bridge; block and order only this Mac;
// unblock (the apps' "Move to ready") also a tailnet caller, but only on a bridge with a decision listener (it is reached
// over the tailnet, not only from this Mac), and never from a web page. [status, message], or null.
function todoActionError(req, action) {
  if (!TODO_LOCAL_ACTIONS.includes(action)) return null;
  const local = localCallerError(req);
  if (!local || action !== "unblock" || !DECIDE_ADDR || fromThisMac(req)) return local;
  return decideBrowserError(req);
}
// Who may change the Changes filters (#1998 review R1): exactly who may send a to-do unblock — a process on this Mac that
// is not a web page, or, only on a bridge with a decision listener, an app over the tailnet (no Origin, JSON). Never the
// web board (its key opens only BOARD_ROUTES). Not the approver gate: that refuses the Mac itself, work's only client.
const changeFiltersCallerError = req => req.board ? [403, "the board may not change the filters"] : todoActionError(req, "unblock");
let todoAgentBox = null; // one agents.json read per request for findAgent
// A new to-do's product (bridge/todo-product.mjs), from <state>/todo-products.json and what the row knows.
const todoProducts = productsReader(STATE_DIR, {parseGroup, log: m => console.error(m)});
todosPlaceWith((box, t, opts) => {
  let abox = null; // agents.json, read only when the row names a worker
  const findAgent = id => agentsFind(abox || (abox = agentsLoad(AGENTS_FILE)), id);
  return todoProduct(t, {box, products: todoProducts(), findAgent, findChange: todoFindChange, changes: (changesCached() || {changes: []}).changes}, opts);
});
const todoFindAgent = id => agentsFind(todoAgentBox || (todoAgentBox = agentsLoad(AGENTS_FILE)), id);
const normIp = v => { let x = String(v).trim().replace(/^\[|\]$/g, "").replace(/^::ffff:/i, ""); if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(x)) x = x.slice(0, x.lastIndexOf(":")); return x; };
// Who may decide. Headers prove nothing: the AI runs on this Mac, which reaches 127.0.0.1 directly (any header it
// likes) and the ts.net proxy with a GENUINE Tailscale-User-Login (the Mac is one of the user's devices). So decisions are
// taken only on the decision listener bound to the tailnet address, where the peer address is the one WireGuard
// authenticated: a local process connecting there arrives as the Mac itself and is refused; 127.0.0.1 is not bound.
// `tailscale whois` then ties the device to the approver's login (BRIDGE_WHOIS names the CLI; a .mjs path is a fake
// for tests; empty skips the lookup). BRIDGE_TESTS_PEER_HEADER (tests only) reads the peer from a header instead.
const DECIDE_ADDR = /^(.+):(\d+)$/.exec(process.env.BRIDGE_DECIDE_ADDR || ""), WHOIS = process.env.BRIDGE_WHOIS == null ? "tailscale" : process.env.BRIDGE_WHOIS, PEER_HEADER = String(process.env.BRIDGE_TESTS_PEER_HEADER || "").toLowerCase();
// Can a card be decided here at all? "on": a decision address or --mac-confirm; "off": the hook files a worker's refusal with no card
// ("no-path"). A bridge started before BRIDGE_MAC_CONFIRM reached its launchd plist's loaded job is off until bootout+bootstrap (tools/launchd-sync.sh).
const approvalsSetting = () => (DECIDE_ADDR || MAC_CONFIRM || phoneOn()) ? "on" : "off";
// With approvals off: is a worker's refusal still showing that has no card because of it? The board draws its red banner from this.
const approvalsOffRefusal = () => { if (approvalsSetting() === "on") return false; try { return (agentsLoad(AGENTS_FILE).agents || []).some(a => a.refused && a.refused.why === "no-path" && !AGENT_FINISHED_STATES.includes(a.state)); } catch (err) { return false; } };
function peerOf(req) { return normIp((PEER_HEADER && req.headers[PEER_HEADER]) || (req.socket && req.socket.remoteAddress) || ""); }
const WHOIS_MS = +process.env.BRIDGE_WHOIS_MS > 0 ? +process.env.BRIDGE_WHOIS_MS : 5000; // the lookup's cap (BRIDGE_WHOIS_MS: tests only, whose fake is a node start that a loaded runner can slow past 5 s)
function whoisLogin(ip) {
  if (!WHOIS) return APPROVER;
  try {
    const r = /\.m?js$/.test(WHOIS) ? spawnSync(process.execPath, [WHOIS, "whois", "--json", ip], {encoding: "utf8", timeout: WHOIS_MS}) : spawnSync(WHOIS, ["whois", "--json", ip], {encoding: "utf8", timeout: WHOIS_MS});
    if (r.status !== 0) return "";
    const j = JSON.parse(r.stdout);
    return String((j && j.UserProfile && j.UserProfile.LoginName) || "");
  } catch (err) { return ""; }
}
// A request from a process on this Mac: 127.0.0.1 itself, not the tailnet decision listener and not the ts.net proxy
// (which also connects from 127.0.0.1 but names the tailnet caller in Tailscale-User-Login / X-Forwarded-For).
function fromThisMac(req) {
  if (req.decideListener) return false;
  if (!["127.0.0.1", "::1"].includes(peerOf(req))) return false;
  const h = req.headers;
  return !h["tailscale-user-login"] && !h["x-forwarded-for"] && !h["forwarded"];
}
// The agent routes' gate (review R1): a process on this Mac, and not a web page open in a browser on it. A page can POST
// to 127.0.0.1 (fromThisMac passes) and cors() answers any preflight, so: no Origin and no Sec-Fetch-Site other than
// `none` (browsers send them; node's fetch sends neither), a Host naming this listener (DNS rebinding), and a JSON body
// (a "simple" cross-site request cannot set it). [status, message], or null for a request that may go on.
function localCallerError(req) {
  if (!fromThisMac(req)) return [403, "agent reports are taken only from this Mac (127.0.0.1)"];
  const site = req.headers["sec-fetch-site"];
  if (req.headers.origin != null || (site != null && site !== "none")) return [403, "agent reports are taken only from local programs, never from a web page"];
  const host = String(req.headers.host || "").toLowerCase();
  if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`].includes(host)) return [403, "agent reports must name this bridge as 127.0.0.1:" + PORT];
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return [415, "agent reports must be sent as application/json"];
  return null;
}
function approverError(req) {
  if (!req.decideListener) return "decisions are taken only on the tailnet decision listener";
  if (!APPROVER || !APPROVER_IPS.length) return "this bridge is not set up to take decisions (BRIDGE_APPROVER and BRIDGE_APPROVER_IPS)";
  const ip = peerOf(req);
  const self = new Set(["127.0.0.1", "::1", ...csv(process.env.BRIDGE_SELF_IPS).map(normIp), ...Object.values(os.networkInterfaces()).flat().filter(Boolean).map(i => normIp(i.address))]);
  if (!ip || self.has(ip)) return "a decision cannot come from the Mac itself";
  if (!APPROVER_IPS.includes(ip)) return "a decision must come from the approved device";
  if (whoisLogin(ip).toLowerCase() !== APPROVER.toLowerCase()) return "a decision needs the approver's tailnet login (whois " + ip + ")";
  return null;
}
// status.json: the default app's line at the top level (legacy shape, written before the rename by the retired app id, tools/apps.mjs), every other app's under .apps[id]
function statusFile() { const j = readJSON(STATUS_FILE, {now: null, recent: []}); return j && typeof j === "object" && Array.isArray(j.recent) ? j : {now: null, recent: []}; }
function statusAll(app) { const j = statusFile(), id = appIdOf(app); if (id === DEFAULT_APP) return !j.recent.length && !j.now && j.apps && j.apps[id] && Array.isArray(j.apps[id].recent) ? j.apps[id] : j; const b = j.apps && j.apps[id]; return b && Array.isArray(b.recent) ? b : {now: null, recent: []}; }
function statusSet(text, app) {
  const file = statusFile(), id = appIdOf(app);
  let box = file;
  if (id !== DEFAULT_APP) { file.apps = file.apps || {}; box = file.apps[id] = statusAll(id); }
  const trimmed = String(text || "").trim();
  if (trimmed) { const entry = {text: trimmed.slice(0, 4000), t: Date.now()}; box.now = entry; box.recent.push(entry); box.recent = box.recent.slice(-10); }
  else box.now = null;
  writeJSON(STATUS_FILE, file);
  return {now: box.now, recent: box.recent};
}
function notesPreface(sess, app) { // what the terminal said since this session's last turn, to this chat's app only
  const fresh = inboxAll().notes.filter(n => n.id > (sess.noteSeen || 0) && forApp(n, appIdOf(app)) && !n.auto); // canned acks and quick answers are the bridge's own words, never a model's input
  if (!fresh.length) return "";
  const when = t => new Date(t).toTimeString().slice(0, 5);
  return "NOTES FROM THE TERMINAL (delivered by the bridge since your last turn; the user sees them in the app too):\n" + fresh.map(n => `- [${when(n.t)} ${n.from}] ${n.text}`).join("\n") + "\n\n";
}
// ---------------------------------------------------------------- backups
// off-device copies: one folder per key, "/" -> "__" so it never nests
// (same key rule as sessions, then the slash swap).
function backupKeyDir(key) { return (sanitizeSongKey(key) || "unknown").replace(/\//g, "__"); }
function listBackupFiles(dir) { try { return fs.readdirSync(dir).filter(f => f.endsWith(".json")).sort(); } catch (err) { return []; } } // ISO-ish names sort chronologically
function pruneBackups(dir) { // newest 300 kept; nothing younger than 7 days is ever dropped past that
  const files = listBackupFiles(dir);
  if (files.length <= 300) return;
  const cutoff = Date.now() - 7 * 24 * 3600 * 1000;
  for (const f of files.slice(0, files.length - 300)) {
    let at = null;
    try { at = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).at; } catch (err) { continue; } // unreadable: leave it rather than guess
    if (typeof at === "number" && at < cutoff) { try { fs.unlinkSync(path.join(dir, f)); } catch (err) { /* already gone */ } }
  }
}
async function readBodyCapped(req, max) { // like wholeText, but throws (err.code 413) past `max` bytes — /v1/shot's own pattern, generalized
  const chunks = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > max) { const e = new Error("too large"); e.code = 413; throw e; } chunks.push(c); }
  return Buffer.concat(chunks).toString("utf8");
}

// ---------------------------------------------------------------- runners
function runClaude(job, body, songKey, model, ctxPartsHeader, retry = true) {
  const compactInFlight = compacting.get(songKey); // a turn arriving mid-compact waits for it rather than racing the same --resume session id
  if (compactInFlight) { compactInFlight.then(() => runClaude(job, body, songKey, model, ctxPartsHeader, retry)); return; }
  const sess = sessionFor(songKey);
  const resumed = sess.turns > 0;
  const {system, prompt: tail} = resumed ? flattenTail(body.messages) : flatten(body.messages);
  const lean = !job.route && !job.desk && !job.quick ? addons.chatKind(songKey) : null;
  const noteLast = inboxAll().last;
  // a new lean chat starts at the newest note: the Worker's backlog is not about it (it once cost 13,500 tokens a chat)
  const prompt = (job.route ? "" : notesPreface(lean && !resumed ? {...sess, noteSeen: Math.max(sess.noteSeen || 0, noteLast)} : sess, job.app)) + tail; // a route judge sees no inbox history
  // the request's optional x-nr-ctx-parts header (JSON part→chars) — stored
  // as-is in this turn's ring row, no parsing of its shape beyond valid
  // JSON (a bad/missing header just means no parts).
  let ctxParts = null;
  if (ctxPartsHeader) { try { ctxParts = JSON.parse(String(ctxPartsHeader)); } catch (err) { ctxParts = null; } }
  const sys = (job.route ? profile.sys.common : profile.sys.common + "\n" + (lean && lean.sys || profile.sys.read) + "\n" + profile.sys.link + "\n" + DICTATED_SYS) + (relayCanWork(job) ? "\n\n" + RELAY_SYS : "") + (system ? "\n\nTHE APP'S OWN INSTRUCTIONS:\n" + system : "") + toolInstructions(body.tools);
  const args = ["-p", "--output-format", "stream-json", "--include-partial-messages", "--verbose", resumed ? "--resume" : "--session-id", sess.id, "--model", model || CLAUDE_DEFAULT_MODEL, ...(body.effort ? ["--effort", body.effort] : []), "--append-system-prompt", sys];
  args.push("--tools", ...(job.route ? ["Read", "Glob", "Grep"] : READ_TOOLS)); // always read-only, whatever --claude says (#644): the terminal session is the one writer
  args.push("--add-dir", SHOTS_DIR, "--add-dir", FILES_DIR, ...(job.route && job.route.dir ? [job.route.dir] : [])); // an uploaded screenshot sits outside the repo; Read needs the directory allowed
  // a lean base: no MCP servers (browser/Gmail/Drive tool definitions) and
  // no skills list — the chat client uses neither.
  args.push("--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--disable-slash-commands");
  if (lean) args.push(...LEAN_CHAT_ARGS);
  let env; try { env = lean ? leanChatEnv() : childEnv(); } catch (e) { console.error("claude: " + e.message); return jobEnd(job, e); } // to-do #2228: no profile, no Claude
  const child = spawn(CLAUDE_BIN, args, {cwd: job.route && job.route.dir || REPO, stdio: ["pipe", "pipe", "pipe"], env});
  job.child = child;
  let buf = "", err = "", sawText = false, held = "", holding = true, pend = "", turnUsage = null, lastAssistantUsage = null, apiCalls = 0;
  // How the message being streamed ended: its stop reason, null while open. A message replaced before it ended (a dropped
  // stream, tried again), or ended by anything but the model's own finish, leaves what is held back broken for good.
  let stop = null, open = false, broken = "";
  const brokeOff = why => { if ((held + pend).includes("{")) broken = broken || why; };
  const readCall = callReader(), grow = t => { const g = broken ? null : readCall(t); if (g) jobPiece(job, 0, "call_" + job.id, g.name, g.piece); };
  const text = t => { // hold the first characters back: a one-line tool call must not stream as prose
    if (!holding) { pend += t; return flushProse(); }
    held += t; const lead = held.trimStart();
    if (lead.length && !lead.startsWith("{") && !lead.startsWith("`")) { holding = false; pend = held; held = ""; flushProse(); }
    else grow(held);
  };
  // a sentence before the JSON line (2026-10-05) streamed the call as
  // chat text and ran nothing — the current line stays back while it could
  // still be a trailing tool call
  const flushProse = () => {
    const call = pend.search(/(^|\n)[ \t]*\{\s*"tool_call"/); // a tool-call line already seen stays back to the end, junk after it included
    if (call >= 0) { const at = pend[call] === "\n" ? call + 1 : call; if (at) jobPush(job, {content: pend.slice(0, at)}); pend = pend.slice(at); return grow(pend); }
    const cur = pend.slice(pend.lastIndexOf("\n") + 1), lead = cur.trimStart();
    const keep = !lead.length || lead.startsWith("{") || lead.startsWith("`") || (relayOn && !fence && (lead.startsWith("RELAY:") || "RELAY:".startsWith(lead))) ? cur : ""; // a line that may become RELAY: stays back too
    const out = relayStrip(pend.slice(0, pend.length - keep.length), false);
    if (out) jobPush(job, {content: out});
    pend = keep;
  };
  // RELAY: lines leave the reply and wait in job.relay; a ``` fence switches the marker off
  const relayOn = relayCanWork(job); let fence = false;
  const relayStrip = (s, final) => {
    if (!relayOn || !s) return s;
    const parts = s.split("\n"), last = parts.pop(), keepLines = [];
    for (const l of final ? [...parts, last] : parts) {
      if (l.trimStart().startsWith("```")) fence = !fence;
      const m = !fence && l.match(/^\s*RELAY:\s*(.*)$/);
      if (m) { if (m[1].trim()) (job.relay || (job.relay = [])).push(m[1].trim()); } else keepLines.push(l);
    }
    return keepLines.map(l => l + "\n").join("").replace(/\n$/, final ? "" : "\n") + (final ? "" : last);
  };
  const timer = setTimeout(() => { if (job.status === "running") { child.kill("SIGKILL"); jobEnd(job, new Error("claude took longer than " + TURN_MS / 60000 + " min")); } }, TURN_MS);
  onText(child.stdout, s => {
    buf += s; const lines = buf.split("\n"); buf = lines.pop();
    for (const line of lines) {
      if (!line.trim()) continue;
      let j; try { j = JSON.parse(line); } catch (e) { continue; }
      if (j.type === "stream_event" && j.event) {
        const ev = j.event;
        if (ev.type === "message_start") { if (open) brokeOff("cut"); open = true; stop = null; }
        else if (ev.type === "message_delta" && ev.delta && ev.delta.stop_reason) { stop = String(ev.delta.stop_reason); open = false; if (!STOP_WHOLE.has(stop)) brokeOff(stop); }
        if (ev.type === "content_block_delta" && ev.delta && ev.delta.type === "text_delta") { sawText = true; text(ev.delta.text); }
        else if (ev.type === "content_block_start" && ev.content_block && ev.content_block.type === "tool_use") jobPush(job, {reasoning_content: "using " + ev.content_block.name + "… "});
      } else if (j.type === "assistant" && j.message) {
        apiCalls++; // ring row's apiCalls = count of assistant message events this turn
        if (j.message.usage) lastAssistantUsage = j.message.usage; // ring row's ctxTokens reads the LAST one (input + cache_read + cache_creation — not output, which isn't "context")
        if (Array.isArray(j.message.content)) for (const c of j.message.content) if (c.type === "tool_use") jobPush(job, {reasoning_content: "using " + c.name + (c.input && (c.input.file_path || c.input.pattern || c.input.command || c.input.url) ? " " + String(c.input.file_path || c.input.pattern || c.input.command || c.input.url).slice(0, 80) : "") + "… "});
      } else if (j.type === "result") {
        if (j.is_error && !sawText) err = [err.trim(), j.result || j.error || "claude reported an error"].filter(Boolean).join(" · "); // keep stderr: "No conversation found" arrives there first and the lost-session retry reads it (#1195)
        if (!sawText && typeof j.result === "string" && j.result) { sawText = true; text(j.result); stop = j.stop_reason ? String(j.stop_reason) : null; if (stop && !STOP_WHOLE.has(stop)) brokeOff(stop); } // nothing streamed: the result says how it ended
        // the real field names, read off a live turn — input_tokens/output_tokens/cache_read_input_tokens/cache_creation_input_tokens, total_cost_usd
        if (j.usage) turnUsage = {in: j.usage.input_tokens || 0, out: j.usage.output_tokens || 0, cacheRead: j.usage.cache_read_input_tokens || 0, cacheCreate: j.usage.cache_creation_input_tokens || 0, cost: j.total_cost_usd || 0};
      } else if (j.type === "rate_limit_event") recordQuota(j.rate_limit_info); // plan-quota %: free, rides every turn already
    }
  });
  onText(child.stderr, s => { err += s; });
  child.on("error", e => { clearTimeout(timer); jobEnd(job, e); });
  child.on("close", code => {
    clearTimeout(timer);
    if (job.killed) return jobEnd(job, new Error("stopped"));
    // a first turn stopped before Claude answered leaves the session file behind with turns still 0,
    // so every later --session-id is "already in use": start the chat over under a new id, once
    if (!sawText && code !== 0 && retry && (resumed ? /session|conversation|resume/i.test(err) : /already in use/i.test(err))) { // Claude Code lost the session (cleaned up, another machine): start this chat over, once
      sessionUpdate(songKey, {id: crypto.randomUUID(), turns: 0, noteSeen: 0, started: Date.now(), lost: err.trim().slice(0, 200)});
      job.notes.push("session restarted");
      return runClaude(job, body, songKey, model, ctxPartsHeader, false);
    }
    if (!sawText && code !== 0) return jobEnd(job, new Error((err || "claude exited " + code).trim().slice(0, 500)));
    // total_cost_usd is a RUNNING total for the whole resumed Claude Code
    // session, not a per-turn figure — summing it every turn over-counted
    // (a 20-turn session's "cost" was effectively cost × turns). Add only
    // the delta since the last turn we saw (lastCumCost); a total that goes
    // DOWN (a restarted/lost session, a fresh underlying counter) is
    // treated as a fresh total, never a negative delta.
    const totalCost = turnUsage ? turnUsage.cost : null;
    const costDelta = totalCost == null ? 0 : (sess.lastCumCost == null || totalCost < sess.lastCumCost) ? totalCost : totalCost - sess.lastCumCost;
    // one ring row for this turn — gapS since the session's previous turn
    // (sess.last, null on the session's first turn), ctxTokens from the
    // LAST assistant stream event's usage (not the closing "result" event,
    // which is this turn's own in/out/cache only).
    const now = Date.now();
    const gapS = sess.last ? Math.round((now - sess.last) / 1000) : null;
    const ctxTokens = lastAssistantUsage ? (lastAssistantUsage.input_tokens || 0) + (lastAssistantUsage.cache_read_input_tokens || 0) + (lastAssistantUsage.cache_creation_input_tokens || 0) : null;
    const ring = (sess.ring || []).concat([{t: now, gapS, in: turnUsage ? turnUsage.in : 0, out: turnUsage ? turnUsage.out : 0, cacheRead: turnUsage ? turnUsage.cacheRead : 0, cacheCreate: turnUsage ? turnUsage.cacheCreate : 0, ctxTokens, apiCalls, parts: ctxParts}]).slice(-50);
    if (!job.route) sessionUpdate(songKey, {
      turns: sess.turns + 1, noteSeen: noteLast,
      tokensIn: (sess.tokensIn || 0) + (turnUsage ? turnUsage.in : 0),
      tokensOut: (sess.tokensOut || 0) + (turnUsage ? turnUsage.out : 0),
      cacheRead: (sess.cacheRead || 0) + (turnUsage ? turnUsage.cacheRead : 0),
      cacheCreate: (sess.cacheCreate || 0) + (turnUsage ? turnUsage.cacheCreate : 0),
      costUsd: (sess.costUsd || 0) + costDelta,
      lastCumCost: totalCost != null ? totalCost : (sess.lastCumCost != null ? sess.lastCumCost : null),
      ring,
    });
    const full = held || (holding ? "" : null);
    const last = holding ? held : pend, finished = !broken && STOP_WHOLE.has(stop);
    const call = parseToolCall(last, finished);
    if (broken ? call || looksLikeToolCall(last) : !call && !finished && looksLikeToolCall(last)) {
      return jobEnd(job, new Error(broken === "refusal" ? DECLINED_WORDS : CUT_OFF_WORDS));
    }
    if (call) jobPush(job, {tool_calls: [{index: 0, id: "call_" + job.id, type: "function", function: {name: call.name, arguments: JSON.stringify(call.arguments)}}]}, "tool_calls");
    else {
      if (holding && held) jobPush(job, {content: held});
      if (!holding && pend) { const rest = relayStrip(pend, true); if (rest) jobPush(job, {content: rest}); }
      relayFinish(job);
      // a turn that ended without words (a hung command, a cut-off) used to
      // land as an empty reply — say what happened and where it stopped
      if (!job.text.trim()) { const last = job.notes.filter(n => n && n !== "session restarted").pop(); jobPush(job, {content: "⚠ Claude finished without answering" + (last ? " — last step: " + last.replace(/…\s*$/, "") : "") + ". Ask again, or say \"continue\"."}); }
      jobPush(job, {}, "stop");
    }
    void full;
    jobEnd(job, null); // the reply is out — anything from here on must not delay it
    // warm auto-Compact. Only on a successful job (never reached from the
    // error returns above), and only while the cache this turn just
    // warmed is still hot — fire-and-forget, in the background.
    if (!job.route && COMPACT_AT > 0 && ctxTokens != null && ctxTokens > COMPACT_AT) startAutoCompact(songKey, model, ctxTokens);
  });
  child.stdin.on("error", () => {}); // a child that exits at once (bad session) closes the pipe: EPIPE here crashed the whole bridge
  child.stdin.end(prompt);
}
// Compact: `claude -p --resume <id> … "/compact"` runs the real slash
// command non-interactively and its stream emits a
// `{"type":"system","subtype":"compact_boundary","compact_metadata":{pre_tokens,
// post_tokens,…}}` line with the EXACT before/after context size, plus a
// closing "result" line with total_cost_usd for this compaction turn. Not
// a chat job (nothing to stream to a client; the caller awaits this
// directly).
function runCompact(sessionId, model, key, note = "") { // note: from compactNote(); one argument with /compact, never a shell's
  return new Promise((resolve, reject) => {
    const lean = !!addons.chatKind(key || ""); // a lean chat compacts as it runs: no CLAUDE.md/memory re-attached after the compact
    const args = ["-p", "--resume", sessionId, "--output-format", "stream-json", "--include-partial-messages", "--verbose", "--tools", READ_TOOLS.join(","), "--model", model || CLAUDE_DEFAULT_MODEL, ...(lean ? LEAN_CHAT_ARGS : []), compactText(note)]; // --tools is variadic: it eats every bare word after it, "/compact" included (checked on the CLI 2026-10-20: `--tools a,b Bash` lists Bash as a tool) — a flag must sit between it and the positional
    const env = lean ? leanChatEnv() : childEnv(); // throws on a refused profile (to-do #2228): the promise rejects with its words
    const child = spawn(CLAUDE_BIN, args, {cwd: REPO, stdio: ["pipe", "pipe", "pipe"], env});
    let buf = "", err = "", pre = null, post = null, cost = 0, sawResult = false;
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("compact took longer than 3 min")); }, 3 * 60 * 1000);
    onText(child.stdout, s => {
      buf += s; const lines = buf.split("\n"); buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let j; try { j = JSON.parse(line); } catch (e) { continue; }
        if (j.type === "system" && j.subtype === "compact_boundary" && j.compact_metadata) { pre = j.compact_metadata.pre_tokens; post = j.compact_metadata.post_tokens; }
        else if (j.type === "rate_limit_event") recordQuota(j.rate_limit_info);
        else if (j.type === "result") { sawResult = true; cost = j.total_cost_usd || 0; if (j.is_error) err = j.result || j.error || "compact failed"; }
      }
    });
    onText(child.stderr, s => { err += s; });
    child.on("error", e => { clearTimeout(timer); reject(e); });
    child.on("close", code => {
      clearTimeout(timer);
      if (!sawResult || pre == null) return reject(new Error((err || "claude exited " + code).trim().slice(0, 500) || "no compaction happened"));
      resolve({preTokens: pre, postTokens: post, cost});
    });
    child.stdin.on("error", () => {});
    child.stdin.end();
  });
}
async function runUpstream(job, body, target) { // forward to an OpenAI server, streaming; the job keeps the chunks
  const ctl = new AbortController();
  job.child = {kill() { ctl.abort(); }};
  const timer = setTimeout(() => { if (job.status === "running") { ctl.abort(); jobEnd(job, new Error("the model server took longer than " + TURN_MS / 60000 + " min")); } }, TURN_MS);
  const {effort, ...ask} = body; // Claude's own field: a model server may refuse one it does not know
  try {
    const r = await fetch(target.upstream.url + "/v1/chat/completions", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({...ask, model: target.id, stream: true}), signal: ctl.signal});
    if (!r.ok) { let msg = "HTTP " + r.status; try { const j = await r.json(); if (j.error) msg += " — " + (j.error.message || j.error); } catch (err) { /* no body */ } throw new Error(msg); }
    const reader = r.body.getReader(), dec = new TextDecoder(); let buf = "";
    // a tool call is held back until the server says how the reply ended: a client runs what it has at the end, whole or
    // not. What is there so far goes out as pieces, which no client runs.
    let calls = [], over = false;
    for (;;) {
      const {done, value} = await reader.read(); if (done) break;
      buf += dec.decode(value, {stream: true}); const lines = buf.split("\n"); buf = lines.pop();
      for (const l of lines) {
        const t = l.trim(); if (!t.startsWith("data:")) continue; const d = t.slice(5).trim(); if (d === "[DONE]") { over = true; continue; }
        let j; try { j = JSON.parse(d); } catch (err) { continue; }
        if (j.error) throw new Error(j.error.message || String(j.error));
        const c = j.choices && j.choices[0]; if (!c) continue;
        const {tool_calls: part, ...delta} = c.delta || {}, finish = c.finish_reason || null;
        if (Array.isArray(part) && part.length) { calls.push(part); for (const p of part) { const f = p.function || {}; jobPiece(job, p.index || 0, p.id, f.name, typeof f.arguments === "string" ? f.arguments : ""); } }
        if (finish) over = true;
        if (calls.length && (finish === "length" || finish === "content_filter")) {
          ctl.abort(); clearTimeout(timer);
          if (Object.keys(delta).length) jobPush(job, delta);
          return jobEnd(job, new Error(finish === "length" ? CUT_OFF_WORDS : DECLINED_WORDS));
        }
        if (finish) { for (const p of calls) jobPush(job, {tool_calls: p}); calls = []; }
        if (finish || Object.keys(delta).length) jobPush(job, delta, finish);
      }
    }
    clearTimeout(timer);
    if (calls.length && !over && !job.killed) return jobEnd(job, new Error(CUT_OFF_WORDS)); // the stream just stopped
    for (const p of calls) jobPush(job, {tool_calls: p}); // [DONE] with no finish_reason: the server says it is whole
    jobEnd(job, job.killed ? new Error("stopped") : null);
  } catch (err) { clearTimeout(timer); jobEnd(job, job.killed ? new Error("stopped") : err); }
}

// ---------------------------------------------------------------- http
function cors(res) {
  if (WEB === "none") return; // the browser lock: no page may read an answer
  if (res.boardKeyed) return; // the board's own requests: same-origin, never readable by another page (review S3)
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("access-control-allow-headers", "*");
  res.setHeader("access-control-expose-headers", "x-nr-job, x-nr-session-epoch");
}
function json(res, code, obj, extraHeaders) { cors(res); if (extraHeaders) for (const k in extraHeaders) res.setHeader(k, extraHeaders[k]); res.writeHead(code, {"content-type": "application/json"}); res.end(JSON.stringify(withErrorCode(code, obj))); } // every error carries a code (served.mjs; to-do #195)
function epochHeader(songKey) { // changes the instant a compact (manual or auto) lands on this chat's session, so a client can tell its sent context is stale
  const sess = peekSession(songKey);
  return sess ? {"x-nr-session-epoch": sess.id + ":" + ((sess.lastCompact && sess.lastCompact.at) || 0)} : null;
}
// a page polling every second would fill the log: the first refusal of each kind is logged, then one count a minute
const refusedSeen = new Map();
function refusedLog(text) {
  const key = text.replace(/\?.*?:/, ":"), now = Date.now(), r = refusedSeen.get(key);
  if (!r) { refusedSeen.set(key, {at: now, more: 0}); if (refusedSeen.size > 200) refusedSeen.delete(refusedSeen.keys().next().value); return console.log(text); }
  if (now - r.at < 60000) { r.more++; return; }
  console.log(text + (r.more ? ` (and ${r.more} more like it in the last minute)` : "")); r.at = now; r.more = 0;
}
// BRIDGE_TOKEN_SCOPE=remote (to-do #587): the token is asked only of other machines (a phone on the home Wi-Fi with
// --host 0.0.0.0); a process on this Mac that is not a web page passes without it, so the hook, CLI, watcher and the Mac
// board need no copy. Anything else (unset, a typo) is "all": every caller needs it, as always (a Mac other people log in to).
// keyed: the web board's request, whose key boardGate has already checked (a browser on this Mac, the board's own page):
// it carries Origin and Sec-Fetch-Site like any page, so the page rule alone would refuse it.
function authorized(req, keyed = !!req.board) {
  if (!TOKEN) return true;
  if (TOKEN_SCOPE === "remote" && fromThisMac(req) && (keyed || !pageError(req))) return true;
  const h = String(req.headers.authorization || ""); return h === "Bearer " + TOKEN;
}

// The browser lock (--web none): [status, message] for a request a web page could have made, or null. A page cannot
// leave out Origin on a cross-site POST or Sec-Fetch-Site on any fetch, and cannot send its own Host: a page that
// re-points its own name at 127.0.0.1 (DNS rebinding) arrives with that name, so only localhost, an IP address or a
// name listed in BRIDGE_HOSTS passes.
// Split in two (the web board plan, rule 1) without changing what it refuses: pageError (OPTIONS, Origin, Sec-Fetch-Site)
// and hostError (the Host rule), which also guards the board in both modes.
function pageError(req) {
  if (req.method === "OPTIONS") return [403, "this bridge takes no requests from web pages (--web none)"];
  const site = req.headers["sec-fetch-site"];
  if (req.headers.origin != null || (site != null && site !== "none")) return [403, "this bridge takes no requests from web pages (--web none)"];
  return null;
}
function hostError(req) {
  const host = String(req.headers.host || "").trim().toLowerCase(), name = host.startsWith("[") ? host.slice(0, host.indexOf("]") + 1) : host.replace(/:\d+$/, "");
  if (!(name === "localhost" || /^\d{1,3}(\.\d{1,3}){3}$/.test(name) || /^\[[0-9a-f:.]+\]$/.test(name) || HOSTS.includes(name))) return [403, "this bridge answers only to localhost, an IP address or a name in BRIDGE_HOSTS (got Host: " + (host || "none").slice(0, 80) + ")"];
  return null;
}
const webPageError = req => pageError(req) || hostError(req);

// The web board (bridge/board.mjs, rules 2 to 4 of the plan). Runs before the lock and the token check. Answers the
// request itself (true) for a board file or a refused keyed request; a keyed request that passes is marked req.board and
// goes on (past the lock's page half only: the token, when set, is still checked, review R1). A request without
// x-board-key that is not a board file is left exactly as it was before the board.
function boardGate(req, res) {
  let url; try { url = new URL(req.url, "http://x"); } catch { return false; }
  const h = req.headers, refuse = (code, message, extra) => { res.boardKeyed = true; refusedLog(`board request refused (${code}): ${req.method} ${String(req.url).slice(0, 80)}: ${message}`); json(res, code, {error: {message, ...(extra || {})}}); return true; };
  if (h["x-board-key"] != null) {
    const hw = hostError(req); if (hw) return refuse(403, hw[1]);
    if (!isIpHost(h.host)) return refuse(403, "the board works only at its IP address (http://127.0.0.1:" + PORT + "/board/), never by a name such as localhost");
    if (!keyEquals(String(h["x-board-key"]), BOARD_KEY)) return refuse(403, "this board's key is old: reload the page", {code: "board-key"});
    if (!fromThisMac(req)) return refuse(403, "the board works only in a browser on the Mac that runs the bridge");
    const hd = keyedHeaderError(h); if (hd) return refuse(403, hd);
    if (!boardRouteOk(req.method, url.pathname) && !boardLocalRouteOk(req.method, url.pathname)) return refuse(403, "the board may not do this");
    if (!authorized(req, true)) return refuse(401, "this bridge wants its token", {code: "token"});
    req.board = true; res.boardKeyed = true;
    res.setHeader("cache-control", "no-store"); res.setHeader("cross-origin-resource-policy", "same-origin");
    return false;
  }
  if (req.method !== "GET" || !(url.pathname === "/board" || url.pathname.startsWith("/board/"))) return false;
  const text = (code, body, headers) => { res.writeHead(code, headers || {"content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-content-type-options": "nosniff"}); res.end(body); return true; };
  const hw = hostError(req); if (hw) { refusedLog(`board page refused (403): ${hw[1]}`); return text(403, hw[1]); }
  if (url.pathname === "/board") { res.writeHead(301, {location: "/board/", "cache-control": "no-store"}); res.end(); return true; }
  const entry = BOARD_FILES[url.pathname];
  if (!entry) return text(404, "not found");
  const isDoc = entry[0] === "index.html";
  const to = isDoc ? boardLocalRedirect(h, url.pathname, HOST) : null; // localhost may be ::1, where another account could bind: the page lives at its IP
  if (to) { res.writeHead(302, {location: to, "cache-control": "no-store"}); res.end(); return true; }
  if (isDoc && isForeignNavigation(h)) return text(403, OPEN_PAGE, boardFileHeaders("text/html; charset=utf-8", true));
  const se = staticError(h); if (se) { refusedLog(`board page refused (${se[0]}): ${url.pathname}: ${se[1]}`); return text(se[0], se[1]); }
  let body;
  try { body = fs.readFileSync(path.join(BOARD_DIR, entry[0])); } catch { return text(404, "the board's built files are missing (bridge/board/)"); }
  if (isDoc) body = fillKey(body.toString("utf8"), fromThisMac(req) && isDocumentLoad(h) && isIpHost(h.host) ? BOARD_KEY : ""); // rule 3: the key only to a browser on this Mac, only in the page itself
  return text(200, body, boardFileHeaders(entry[1], isDoc, isDoc ? url.searchParams.get("link") : null)); // ?link: a browser profile's other bridge (to-do #351)
}

// The app's board (docs/plans/2026-12-11-native-shell.md, step 2): the bundled board inside the iPad app, whose requests
// native code sends with `x-nr-board: app` (bridge/board.mjs). Entered whenever the header is present at all (an empty
// or repeated value is refused here), before boardGate and whatever BOARD_ON. Answers the request (true) for a refusal;
// a pass is marked req.appBoard (never req.board) and goes on: under --web none the lock's page half still runs on it,
// and the token check after it, as for any app.
function appBoardGate(req, res) {
  const h = req.headers, refuse = (code, message, extra) => { refusedLog(`app board request refused (${code}): ${req.method} ${String(req.url).slice(0, 80)}: ${message}`); json(res, code, {error: {message, ...(extra || {})}}); return true; };
  let url; try { url = new URL(req.url, "http://x"); } catch { return refuse(400, "a request address that does not parse"); }
  if (!BOARD_ON) return refuse(403, "the board is off on this bridge", {code: "board-off"});
  const hd = appBoardHeaderError(h); if (hd) return refuse(403, hd);
  const hw = hostError(req); if (hw) return refuse(403, hw[1]);
  // the paired phone's call through the relay (rpc above): only with this process's own secret. Checked before the route:
  // such a call may also be one of the app's own native calls (APP_NATIVE_RELAY_ROUTES, to-do #305), which the board's
  // page never reaches.
  const rpcCall = h["x-nr-rpc"] != null;
  if (rpcCall && (!RPC_SECRET || !keyEquals(String(h["x-nr-rpc"]), RPC_SECRET))) return refuse(403, "x-nr-rpc is this bridge's own");
  if (!appBoardRouteOk(req.method, url.pathname) && !(rpcCall && appNativeRelayRouteOk(req.method, url.pathname))) return refuse(403, "the app's board may not do this");
  const app = appBoardAppOf(h["x-nr-app"]); if (app.error) return refuse(403, app.error);
  if (!authorized(req)) return refuse(401, "this bridge wants its token", {code: "token"});
  if (rpcCall) { req.phoneRpc = true; const dv = PHONE && PHONE.device(String(h["x-nr-rpc-device"] || "")); if (dv) req.phoneDevice = dv; } // which paired device (to-do #341)
  req.appBoard = true; req.appBoardApp = app.app; res.boardKeyed = true; // boardKeyed: cors() adds nothing
  res.setHeader("cache-control", "no-store");
  return false;
}
// The board's narrowing applies to the keyed board and the app's board alike, at the sites the plan lists; the app is
// the server's choice for the keyed board (profile.boardApp) and x-nr-app's for the app's board.
const boardish = req => !!(req.board || req.appBoard);
// story #212: the message a star names, as the thread shows it (bridge/board.mjs boardThread: his acked rows that are not
// a hand-off, and the notes), in app `app` only; null when it is not there. → {t, from, text}
function starTarget(kind, id, app) {
  if (kind === "msg") {
    const m = terminalAll().msgs.find(x => x && x.id === id && !x.fwd && appIdOf(x.app) === app && (x.acked || (x.kind === "reaction" && x.react && x.react.agent)));
    if (!m) return null;
    return {t: m.t, from: "you", text: m.acked ? shownText(m.text, m.device) : askText(m.react.work) + " (" + String(m.text || m.react.agent) + ")"}; // a ❓ on a Work row is drawn as his message too (views/thread.mjs)
  }
  const n = inboxAll().notes.find(x => x && x.id === id && appIdOf(x.app) === app);
  return n ? {t: n.t, from: String(n.from || "terminal"), text: String(n.text || "")} : null;
}
const boardAppFor = req => req.appBoard ? req.appBoardApp : BOARD_APP;
// Who is acting (bridge/actor.mjs): "person" only for the keyed board or a paired app's own key, "claude" for a local
// program with neither, else "unknown". Every "his own tap" site asks allows(rule, actor(req)); x-nr-app alone is never him.
let appKeysBox = null, appKeysAt = null;
const appKeys = () => { // read again only when the file changed (a pairing writes it; so may a test seeding a paired app)
  let at = ""; try { const st = fs.statSync(APP_KEYS_FILE); at = st.ino + ":" + st.mtimeMs; } catch { /* none yet */ }
  if (!appKeysBox || at !== appKeysAt) { appKeysBox = appKeysLoad(APP_KEYS_FILE); appKeysAt = at; }
  return appKeysBox;
};
const phoneThere = pid => !!(PHONE && PHONE.device(pid));
function appKeyOk(req) {
  const key = req.headers[APP_KEY_HEADER];
  const device = String(req.headers["x-nr-device"] || "");
  return typeof key === "string" && appKeyMatches(appKeys(), device, key) && appKeyStands(appKeys(), device, phoneThere);
}
function actor(req) {
  if (!req.actorIs) req.actorIs = actorOf({board: !!req.board, appKey: !req.board && (!!req.phoneRpc || appKeyOk(req)), local: fromThisMac(req)}); // phoneRpc: the paired phone's device key signed the call
  return req.actorIs;
}
// To-do #340: where a chat message of his came from (bridge/board.mjs originOf). An app's own name is the one its key was
// paired under (app-keys.json, by its x-nr-device); a relay call names its paired device. The kind of device is what the
// app says with the message, else what it said when it paired (to-do #3047).
function messageOrigin(req) {
  const dev = String(req.headers["x-nr-device"] || ""), keyed = dev && appKeys().devices ? appKeys().devices[dev] : null;
  return originOf({board: !!req.board, shell: req.boardShell || "", relay: req.phoneDevice || (req.phoneRpc ? {} : null), app: !!req.appBoard || !!dev, thisMac: fromThisMac(req), name: keyed ? keyed.name : "", sent: req.headers[DEVICE_KIND_HEADER], kept: keyed ? keyed.kind : ""});
}
// Story #625: the same, with the app and the device as they name themselves: for a stored message only, never for a log line.
function storedOrigin(req) {
  return originWith(messageOrigin(req), {...saidOf(req.headers), appId: String(req.headers["x-nr-app"] || ""), kind: req.headers[DEVICE_KIND_HEADER], macName: req.board && fromThisMac(req) ? macName() : "", names: originsLoad(STATE_DIR).names});
}
// This Mac's name, as its owner sees it in System Settings (BRIDGE_MAC_NAME sets another, for tests and pictures).
let macNameRead = null;
function macName() {
  if (process.env.BRIDGE_MAC_NAME) return process.env.BRIDGE_MAC_NAME;
  if (macNameRead == null) {
    macNameRead = os.hostname();
    if (process.platform === "darwin") { const r = spawnSync("/usr/sbin/scutil", ["--get", "ComputerName"], {encoding: "utf8", timeout: 2000}); if (r.status === 0 && r.stdout.trim()) macNameRead = r.stdout.trim(); }
  }
  return macNameRead;
}
// To-do #3047: an app from before x-nr-device-kind says nothing of the kind, but its push registration has the Live
// Activity on (la.on) only on an iPhone (app/App/Sources/LiveActivityHost.swift offersActivity): a paired one is then
// kept as an iPhone. Off or absent says nothing: an iPad, a Mac, or an iPhone with the switch off.
function pairedPhone(req, b) {
  if (!b || !b.la || b.la.on !== true || !appKeyOk(req)) return;
  const box = appKeys(), rec = box.devices[String(req.headers["x-nr-device"])];
  if (rec.kind) return;
  rec.kind = "iPhone";
  try { appKeysSave(APP_KEYS_FILE, box); } catch (err) { console.log("app key: the kind of device was not kept: " + err.message); }
}
// To-do #3653: a tap from a device that is not approved is told so in its owner's words; `message` is for a program.
const fromDevice = req => !!req && (!!req.appBoard || req.headers["x-nr-device"] != null);
const deviceWord = req => deviceKindOf(req.headers[DEVICE_KIND_HEADER]) || "device";
const personRefused = (res, message) => json(res, 403, {error: {message: fromDevice(res.req) ? notApprovedText(deviceWord(res.req)) : message, code: "person-proof"}});
const canApprove = () => !!(MAC_CONFIRM || DECIDE_ADDR);
// The device a status notice is about: the app's own board, not approved here, on a bridge that can approve it.
const unapprovedAt = new Map(); // device → since when its board has been told so
function unapproved(req) {
  const device = String(req.headers["x-nr-device"] || "");
  if (!req.appBoard || !canApprove() || actor(req) === "person") { unapprovedAt.delete(device); return null; }
  if (!unapprovedAt.has(device)) { if (unapprovedAt.size > 50) unapprovedAt.clear(); unapprovedAt.set(device, Date.now()); }
  return {device: deviceWord(req), since: unapprovedAt.get(device)};
}
// GET /v1/app-key/proof?nonce= (bridge/actor.mjs keyProof): answered before the token is asked for, because the app does
// not know yet whether it may tell this address anything.
function keyProofRoute(req, res, url) {
  const why = hostError(req); if (why) return json(res, why[0], {error: {message: why[1]}});
  const device = String(req.headers["x-nr-device"] || ""), host = String(req.headers.host || "");
  const proof = hostIsHere(host, req.socket.localAddress) && appKeyStands(appKeys(), device, phoneThere) ? appKeyProof(appKeys(), device, host, url.searchParams.get("nonce")) : "";
  return proof ? json(res, 200, {proof}) : json(res, 404, {error: {message: "no proof for this device at this address", code: "no-proof"}});
}
// Pairing an app (POST /v1/app-key {name}, x-nr-app and x-nr-device required): a person proves it once, then the app sends
// x-nr-app-key with every request. The proof: the approver's device on the tailnet decision listener, or his Allow in the
// bridge's own Mac dialog (--mac-confirm; one dialog at a time with the card decisions, CONFIRMS_PER_MIN a minute, and a
// refused device is not asked about again for PAIR_DENY_MS). GET /v1/app-key says whether this device's key is good.
const pairDenied = new Map(); // device → until; `asked: true` (the person pressed Ask for approval) asks all the same
// To-do #3653: an app that is paired through the relay asks for its key for the direct road, {device, name}, with no window
// on the Mac. The call is signed by that phone's own device key and its taps count as the person's already (actor()), so
// the key gives it nothing new; it names the pairing (`phone`), so forgetting the phone ends it. A paired browser has no
// direct road and gets none, and no phone takes over a device id that another paired phone holds.
async function relayKey(req, res) {
  const phone = req.phoneDevice;
  if (!phone || phone.kind === "browser") return json(res, 403, {error: {message: "only a paired app gets a key this way", code: "pair-off"}});
  let b; try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch { return json(res, 400, {error: {message: "bad JSON"}}); }
  const device = String(b && b.device || "");
  if (!validDevice(device)) return json(res, 400, {error: {message: "device must be 1 to 64 of letters, digits, . : _ -"}});
  const box = appKeys(), had = Object.prototype.hasOwnProperty.call(box.devices, device) ? box.devices[device] : null;
  if (had && had.phone && had.phone !== phone.pid && phoneThere(had.phone)) return json(res, 409, {error: {message: "another paired phone has this device id", code: "pair-taken"}});
  const key = appKeyIssue(box, {device, app: String(req.headers["x-nr-app"] || ""), name: b.name || phone.name, kind: deviceKindOf(req.headers[DEVICE_KIND_HEADER]), phone: phone.pid}, Date.now());
  appKeysSave(APP_KEYS_FILE, box); pairDenied.delete(device);
  console.log(`app key: paired ${req.headers["x-nr-app"]} on device ${device} (its signed call through the relay)`);
  return json(res, 200, {key, device, bridge: bridgeId(STATE_DIR)});
}
async function pairRoute(req, res) {
  const device = String(req.headers["x-nr-device"] || ""), app = String(req.headers["x-nr-app"] || "").trim();
  if (req.method === "GET") return json(res, 200, {paired: appKeyOk(req), pairing: DECIDE_ADDR ? (MAC_CONFIRM ? "tailnet+mac-confirm" : "tailnet") : MAC_CONFIRM ? "mac-confirm" : "off"});
  if (req.method !== "POST") return json(res, 405, {error: {message: "GET or POST"}});
  if (req.phoneRpc) return relayKey(req, res);
  if (req.board || req.appBoard) return json(res, 403, {error: {message: "the board pairs nothing: it is already his"}});
  if (!app) return json(res, 400, {error: {message: "x-nr-app header is required"}});
  if (!validDevice(device)) return json(res, 400, {error: {message: "x-nr-device must be 1 to 64 of letters, digits, . : _ -"}});
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
  let b; try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
  const who = {device, app, name: b && b.name, kind: deviceKindOf(req.headers[DEVICE_KIND_HEADER])};
  const issue = how => { const box = appKeys(); const key = appKeyIssue(box, who, Date.now()); appKeysSave(APP_KEYS_FILE, box); pairDenied.delete(device); console.log(`app key: paired ${app} on device ${device} (${how})`); return json(res, 200, {key, device}); };
  if (req.decideListener) { const why = approverError(req); if (why) { console.log(`app key refused (403): ${why}`); return json(res, 403, {error: {message: why}}); } return issue("approver's device"); }
  if (!MAC_CONFIRM) return json(res, 403, {error: {message: DECIDE_ADDR ? "pair on the decision listener (decideUrl) from the approver's device" : "this bridge pairs no apps: it has neither a decision listener nor --mac-confirm", code: "pair-off"}});
  if ((pairDenied.get(device) || 0) > Date.now() && !(b && b.asked === true)) return json(res, 429, {error: {message: "this device's pairing was refused a moment ago: try again later"}});
  if (confirmOpen) return json(res, 409, {error: {code: "already-open", message: "a Mac confirmation is already open: answer it first"}});
  if (!confirmOk()) { refusedLog(`app key refused (429): more than ${CONFIRMS_PER_MIN} confirmations a minute`); return json(res, 429, {error: {message: `slow down: at most ${CONFIRMS_PER_MIN} Mac confirmations a minute`}}); }
  confirmOpen = "pair:" + device;
  let allowed = false;
  try { allowed = await runConfirm(pairText(who), {runner: CONFIRM_RUNNER, title: "Roundhouse: may this app act for you?"}); } finally { confirmOpen = null; }
  if (allowed) return issue("Mac confirmation");
  pairDenied.set(device, Date.now() + PAIR_DENY_MS);
  console.log(`app key refused (403): ${app} on device ${device}: not allowed in the Mac dialog`);
  return json(res, 403, {error: {message: "not allowed on the Mac", code: "pair-refused"}});
}

const server = http.createServer(async (req, res) => {
  // this bridge's own relay for a browser paired by direct address (bridge/localrelay.mjs, to-do #351): before every
  // gate, because it is a relay: it trusts no caller and carries only sealed, signed messages on its allowed topics
  if (/^\/relay(\/|$)/.test(String(req.url))) {
    if (!PHONE || !PHONE.local) { req.resume(); res.writeHead(404, {"content-type": "application/json", "access-control-allow-origin": "*"}); return res.end(JSON.stringify({error: {message: "this bridge has no relay of its own (turn on device approvals and the app over the relay)", code: "relay-off"}})); }
    let u; try { u = new URL(req.url, "http://x"); } catch { res.writeHead(400); return res.end(); }
    return void PHONE.local.handle(req, res, u).catch(err => { console.log("local relay: " + err.message); try { res.writeHead(500); res.end(); } catch { /* answered */ } });
  }
  if (req.method === "GET" && /^\/v1\/app-key\/proof(\?|$)/.test(String(req.url))) return keyProofRoute(req, res, new URL(req.url, "http://x"));
  if (req.headers[APP_BOARD_HEADER] != null && appBoardGate(req, res)) return;
  if (BOARD_ON && boardGate(req, res)) return;
  if (WEB === "none" && !req.board) { const why = webPageError(req); if (why) { refusedLog(`web request refused (${why[0]}): ${req.method} ${String(req.url).slice(0, 80)}: ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); } }
  const url = new URL(req.url, "http://x");
  if (req.method === "OPTIONS") { cors(res); res.writeHead(204); return res.end(); }
  if (url.pathname === "/health" && !fromThisMac(req)) return json(res, 200, {ok: true}); // another machine (the LAN, a proxy) learns only that it is up, never the commit, branch or watcher (to-do #587)
  if (url.pathname === "/health") return json(res, 200, {ok: true, commit: RUN_COMMIT, branch: RUN_BRANCH, startedAt: STARTED_AT, watcher: watcherInfo()}); // watcher (to-do #277): is the AI's ear alive, and since when // what code is running (audit D1): update-bridges compares commit with the checkout's HEAD
  // an optional extra static-file mount for an app-specific tool, entirely
  // configured via profile.shapes — omit it to disable this route.
  if (profile.shapes && WEB === "open" && req.method === "GET" && (url.pathname === profile.shapes.route || url.pathname.startsWith(profile.shapes.route + "/"))) {
    if (url.pathname === profile.shapes.route) { res.writeHead(301, {location: profile.shapes.route.slice(1) + "/"}); return res.end(); }
    const root = path.resolve(process.env[profile.shapes.dirEnv] || profile.shapes.defaultDir);
    let rel = decodeURIComponent(url.pathname.slice(profile.shapes.route.length + 1)) || "index.html";
    const file = path.resolve(root, rel);
    if (!file.startsWith(root + path.sep) && file !== root) { res.writeHead(403); return res.end(); }
    const types = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8", ".json": "application/json", ".css": "text/css", ".txt": "text/plain; charset=utf-8"};
    fs.readFile(file, (err, buf) => {
      if (err) { res.writeHead(404, {"content-type": "text/plain"}); return res.end("not found"); }
      res.writeHead(200, {"content-type": types[path.extname(file)] || "application/octet-stream", "cache-control": "no-cache"});
      res.end(buf);
    });
    return;
  }
  if (!authorized(req)) return json(res, 401, {error: {message: "this bridge wants its token"}});
  if (req.method === "GET" && url.pathname === "/v1/models") { const {models} = await listModels(); return json(res, 200, {object: "list", data: models}); }
  await addonsReady;
  if (req.method === "GET" && url.pathname === "/v1/jobs") return json(res, 200, {ok: true, running: [...jobs.values()].filter(j => j.status === "running").length, inbox: true, terminal: true, terminalLive: terminalReachable(), desk: true, sessions: true, transcribe: addons.installed("dictation"), parts: addons.installed("write-part"), addons: addons.states()});
  if (await addons.handle(req, res, url, {json, waitMax: req.phoneRpc ? 10 : 30})) return; // an add-on's own routes (bridge/addons.mjs): /v1/transcribe, /v1/parts; waitMax is lower through the relay (its loopback gives up at 15 s)
  if (url.pathname === "/v1/addons") { // Settings > Add-ons: the list, for the boards and any caller the bridge lets in
    if (req.method !== "GET") return json(res, 405, {error: {message: "GET /v1/addons"}});
    const mac = !!req.board || !localCallerError(req);
    return json(res, 200, addons.view({editable: mac, local: mac, install: addonTokenCaller(req)}));
  }
  if (url.pathname.startsWith("/v1/addons/")) {
    // POST /v1/addons/<id> {on?, <setting>: value} · POST /v1/addons/<id>/install|update|uninstall|check → {job} ·
    // DELETE /v1/addons/<id>/job or POST /v1/addons/<id>/cancel (cancel the running job). The Mac's board or a program on this Mac; install alone also from a device
    // that carries the bridge's token (addonTokenCaller).
    const [id, sub, more] = url.pathname.slice("/v1/addons/".length).split("/");
    const kind = more != null ? null : req.method === "POST" && sub == null ? "change" : req.method === "POST" && ADDON_ACTIONS.includes(sub) ? sub : (req.method === "DELETE" && sub === "job") || (req.method === "POST" && sub === "cancel") ? "cancel" : null;
    if (!kind) return json(res, 405, {error: {message: "POST /v1/addons/<id>, POST /v1/addons/<id>/install|update|uninstall|check|cancel or DELETE /v1/addons/<id>/job"}});
    if (addons.get(id) && !Object.prototype.hasOwnProperty.call(addons.states(), id)) return json(res, 404, {error: {message: "no add-on " + JSON.stringify(String(id).slice(0, 40)) + " for this bridge's code host"}}); // story #175
    if (!req.board && !(kind === "install" && addonTokenCaller(req))) {
      const why = localCallerError(req);
      if (why) { console.log(`add-on ${kind} refused (${why[0]}): ${why[1]}`); return json(res, 403, {error: {message: kind === "install" ? "an install is started from the board on this Mac, or from a device that has this bridge's token" : "add-ons are changed from the board on this Mac"}}); }
    }
    let body = {};
    if (req.method === "POST") { try { body = JSON.parse(await readBodyCapped(req, ADDONS_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); } }
    const mac = !!req.board || !localCallerError(req);
    const one = () => addons.view({editable: mac, local: mac, install: true}).addons.find(a => a.id === id);
    try {
      if (kind === "change") { addons.patch(id, body); return json(res, 200, {addon: one()}); }
      if (kind === "cancel") { addonJobs.cancel(id); return json(res, 200, {ok: true}); }
      const job = addonJobs.start(id, kind, {data: !!(body && body.data === true)});
      return json(res, 200, {job, addon: one()});
    } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
  }
  const sm = url.pathname.match(/^\/v1\/sessions\/([^/]+)(\/compact)?$/); // session controls: usage + Clear-really-resets + Compact
  if (sm) {
    const key = sanitizeSongKey(decodeURIComponent(sm[1])) || "default"; // the exact rule songKeyOf applies to x-nr-song, so the same chat always lands on the same row
    if (!sm[2] && req.method === "GET") { const all = readJSON(SESSIONS_FILE, {}); return json(res, 200, sessionUsageView(all[key], {ring: url.searchParams.get("turns") === "1"})); }
    if (!sm[2] && req.method === "DELETE") { // Clear chat really resets: drop the session id so the next turn starts a new Claude Code session
      const all = readJSON(SESSIONS_FILE, {});
      if (all[key]) { delete all[key]; writeJSON(SESSIONS_FILE, all); }
      return json(res, 200, {ok: true});
    }
    if (sm[2] && req.method === "POST") {
      if (!claudeOk) return json(res, 503, {error: {message: "no Claude Code here to compact"}});
      const all = readJSON(SESSIONS_FILE, {});
      const sess = all[key];
      if (!sess) return json(res, 404, {error: {message: "no session yet for this chat — nothing to compact"}});
      const c = await compactBody(req, res); if (!c) return;
      const before = sessionUsageView(sess);
      try {
        const r = await runCompact(sess.id, c.b.model, key, c.note);
        sessionUpdate(key, {id: sess.id /* the compacted session — never lost to a concurrent rewrite */, turns: 1, tokensIn: 0, tokensOut: 0, cacheRead: 0, cacheCreate: 0, costUsd: (sess.costUsd || 0) + r.cost, lastCompact: {at: Date.now(), preTokens: r.preTokens, postTokens: r.postTokens, cost: r.cost}});
        return json(res, 200, {ok: true, turnsBefore: before.turns, turnsAfter: 1, tokensBefore: r.preTokens != null ? r.preTokens : before.tokens, tokensAfter: r.postTokens, cost: r.cost});
      } catch (err) { return json(res, 500, {error: {message: String((err && err.message) || err).slice(0, 500)}}); }
    }
  }
  if (url.pathname === "/v1/questions" && req.method === "POST") { // to-do #242 (msg #384): a structured question (CLI --ask); the bridge writes the note
    let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    let text; try { text = questionNote(b); } catch (err) { return json(res, err.code || 400, {error: {message: err.message, field: String(err.message).split(":")[0]}}); }
    let images; try { images = imageRefs(b.images); } catch (err) { return json(res, 400, {error: {message: "images: " + err.message, field: "images"}}); }
    const askRow = b.todo == null ? 0 : Math.floor(+b.todo); // --ask --todo <row>: the row it is about waits on the answer (the idle rule sees the wait)
    if (b.todo != null) {
      const x = askRow > 0 && todosReadable(TODOS_FILE) ? todosLoad(TODOS_FILE).todos.find(t => t.id === askRow) : null;
      if (!x || x.done || x.source === "question") return json(res, 400, {error: {message: "todo: " + (!x ? "no to-do #" + b.todo : x.done ? "#" + askRow + " is already done" : "#" + askRow + " is itself a question"), field: "todo"}});
    }
    const note = inboxAdd(text, b.from, appOrCliDefault(b.app), images.length ? {images} : undefined);
    console.log(`inbox #${note.id} [${note.app}] from ${note.from}: question ${String(b.text).slice(0, 80)}`);
    noteQuestionRows(note, askRow);
    let todo = null, waits = 0;
    try {
      const box = todosLoad(TODOS_FILE);
      todo = box.todos.find(t => t.source === "question" && t.note === note.id) || null;
      if (todo && askRow) {
        const r = todosAct(box, askRow, "block", Date.now(), {waitsOn: [String(todo.id)]}, todoFindAgent, todoFindChange, false);
        if (r.changed) { todosSave(TODOS_FILE, box); waits = askRow; console.log(`to-do #${askRow}: waits on question #${todo.id}`); }
      }
    } catch (err) { console.error("question link: " + err.message); /* the note stands; its row is the to-dos' business */ }
    return json(res, 200, {note, todo, ...(waits ? {waits} : {})});
  }
  if (url.pathname === "/v1/inbox") { // notes from the terminal: the client polls with ?since=<last id it showed>
    if (req.method === "GET" && url.searchParams.has("sent")) { // to-do #3267: what Claude sent since that time (ms), for the Stop hook's reply guard; a count, no texts
      const at = +url.searchParams.get("sent");
      if (!(at > 0)) return json(res, 400, {error: {message: "sent takes a time in ms"}});
      return json(res, 200, sentSince(inboxAll().notes, at, appIdOf(url.searchParams.get("app")), appIdOf));
    }
    if (req.method === "GET") { const since = +(url.searchParams.get("since") || 0) || 0; const app = appIdOf(url.searchParams.get("app")); const box = inboxAll(), ticks = tickRows(app, req.headers["x-nr-device"]); return json(res, 200, {last: box.last, notes: box.notes.filter(n => n.id > since && forApp(n, app)), ...(ticks.length ? {ticks} : {})}); }
    if (req.method === "POST") {
      let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
      let images; try { images = imageRefs(b && b.images); } catch (err) { return json(res, 400, {error: {message: err.message}}); }
      if (!b || (!String(b.text || "").trim() && !images.length)) return json(res, 400, {error: {message: "a note needs text"}});
      const replyTo = replyRef(b.replyTo);
      if (b.replyTo != null && !replyTo) return json(res, 400, REPLY_REFUSED);
      const qNo = questionRefusal(b.text); // to-do #242: a question with options names Claude's pick, for every client
      if (qNo) return json(res, 400, {error: {message: qNo}});
      const rNo = todoRefRefusal(b.text, {todoNext: todosLoad(TODOS_FILE).next, answers: replyTo && replyTo.kind === "msg" ? [replyTo.id] : []}); // to-do #835: no to-do number the bridge never assigned
      if (rNo) { console.log(`inbox refused (400): ${rNo.slice(0, 90)}`); return json(res, 400, {error: {message: rNo}}); }
      const text = stripReceipt(String(b.text || "").trim()), old = noteAgain({...b, text, images, replyTo}, appOrCliDefault(b.app));
      const note = old || inboxAdd(text, b.from, appOrCliDefault(b.app), images.length || replyTo ? {...(images.length ? {images} : {}), ...(replyTo ? {replyTo} : {})} : undefined);
      if (b.app || CLI_APP !== DEFAULT_APP) { const app = appIdOf(appOrCliDefault(b.app)); for (const m of terminalAll().msgs) if (m.acked && m.deliveredAt && !m.readAt && !m.done && appIdOf(m.app) === app) terminalRead(m.id); } // --say --app: a reply in that app means the AI read what it had picked up
      if (old) return json(res, 200, {...note, repeat: true}); // the earlier note, so a caller from before this reads a delivered one
      console.log(`inbox #${note.id} [${note.app}] from ${note.from}: ${note.text.slice(0, 80)}`);
      noteQuestionRows(note);
      return json(res, 200, note);
    }
  }
  if (url.pathname === "/v1/inbox/react" && req.method === "POST") { // {note, emoji} (#1814): his tapback on a note; emoji "" takes it off. Stored on the note, and a kind:"reaction" row wakes the AI (printed as REACTION, acked with --read, never owed)
    let b;
    if (boardish(req)) { // the web board (#2002): {note, emoji} only, JSON only; the note must be in the board's own thread (Roundhouse's rule: a note of its app)
      let raw; try { raw = await readBodyCapped(req, 4 * 1024); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "upload broke off"}}); }
      const r = boardReact(req.headers["content-type"], raw);
      if (r.error) { refusedLog(`board reaction refused (${r.error[0]}): ${r.error[1]}`); return json(res, r.error[0], {error: {message: r.error[1]}}); }
      b = r;
    } else { try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); } }
    const emoji = reactionOf(b && b.emoji);
    if (emoji == null) return json(res, 400, {error: {message: "reactions are " + REACTIONS.join(" ")}});
    const box = inboxAll(), note = box.notes.find(n => n.id === +(b && b.note));
    if (!note) return json(res, 404, {error: {message: "no note #" + (b && b.note) + " (older than the last 200?)"}});
    if (boardish(req)) {
      if (!forApp(note, boardAppFor(req))) { refusedLog(`board reaction refused (403): note #${note.id} is not in the board's thread`); return json(res, 403, {error: {message: "the board reacts only to notes in its own conversation"}}); }
    }
    const was = note.reaction || "";
    if (was === emoji) return json(res, 200, {ok: true, note: note.id, reaction: emoji || null, row: null}); // a repeat (a retry) queues nothing and spends no cap
    if (boardish(req)) { if (!boardReactOk()) { refusedLog(`board reaction refused (429): more than ${BOARD_REACTS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_REACTS_PER_MIN} reactions a minute from the board`}}); } }
    else if (!inboxReactOk()) { refusedLog(`reaction refused (429): more than ${INBOX_REACTS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${INBOX_REACTS_PER_MIN} reactions a minute`}}); }
    if (emoji) note.reaction = emoji; else delete note.reaction;
    writeJSON(INBOX_FILE, box);
    const row = terminalAdd(replySnippet(note.text).slice(0, 80), null, note.app, null, {kind: "reaction", react: {note: note.id, emoji: emoji || was, ...(emoji ? {} : {off: true})}});
    terminalNotify();
    console.log(`reaction #${row.id} [${appIdOf(note.app)}] ${emoji ? emoji : "un-reacted " + was} on note #${note.id}`);
    return json(res, 200, {ok: true, note: note.id, reaction: emoji || null, row: row.id});
  }
  if (url.pathname === "/v1/peer/send" && req.method === "POST") { // {text, to?, re?} (--peer-send): one message into the other bridge's peer-inbox folder. This Mac only
    const why = localCallerError(req);
    if (why) return json(res, 403, {error: {message: why}});
    const cfg = peerConfig(STATE_DIR);
    if (!cfg) return json(res, 409, {error: {message: "the peer mailbox is off: no peers file naming this bridge's state dir (README \"Peer mailbox\")"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 32 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const text = String(b.text || "").trim();
    if (!text) return json(res, 400, {error: {message: "a peer message needs text"}});
    if (text.length > PEER_TEXT_MAX) return json(res, 413, {error: {message: `too long: at most ${PEER_TEXT_MAX} characters`}});
    let re = null, to = b.to ? String(b.to) : "";
    if (b.re) {
      const row = terminalAll().msgs.find(m => m.id === +b.re && m.kind === "peer" && m.peer);
      if (!row) return json(res, 404, {error: {message: `#${b.re} is not a peer message`}});
      if (to && to !== row.peer.from) return json(res, 400, {error: {message: `#${b.re} came from ${row.peer.from}, not ${to}`}});
      to = row.peer.from; const sn = replySnippet(row.text); re = {id: row.id, snippet: sn.length > 80 ? sn.slice(0, 79).trimEnd() + "\u2026" : sn};
    }
    if (!to) { if (cfg.others.length !== 1) return json(res, 400, {error: {message: "say which peer: --to " + cfg.others.join("|")}}); to = cfg.others[0]; }
    if (!cfg.others.includes(to)) return json(res, 404, {error: {message: `no peer named ${to} (peers: ${cfg.others.join(", ")})`}});
    if (!peerSendOk("send")) return json(res, 429, {error: {message: `slow down: at most ${PEER_PER_HOUR} peer messages an hour`}});
    try { peerWrite(cfg, to, {text, re}); } catch (err) { return json(res, 500, {error: {message: "could not write to " + to + "'s mailbox: " + err.message}}); }
    if (re) terminalRead(re.id);
    const note = inboxAdd(`**To ${peerLabel(to)}**${re ? ` · reply to peer message #${re.id}` : ""}\n\n${text}`, "peer", PEER_APP, {auto: true, peer: to});
    console.log(`peer message to ${to}: ${text.slice(0, 80)}`);
    return json(res, 200, {ok: true, to, note: note.id, ...(re ? {re: re.id} : {})});
  }
  const changeAct = /^\/v1\/changes\/([^/]+)\/action$/.exec(url.pathname);
  if (changeAct && req.method === "POST") { // --change-remove (#1977): {action: "remove"}, this Mac only
    const why = localCallerError(req);
    if (why) { console.log(`change action refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    let b; try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    if (!b || b.action !== "remove") return json(res, 400, {error: {message: "action is remove"}});
    let id; try { id = decodeURIComponent(changeAct[1]); } catch (err) { return json(res, 400, {error: {message: "bad id"}}); }
    const box = changesLoad(CHANGES_FILE);
    if (!box) return json(res, 500, {error: {message: "changes.json does not parse; fix or delete it"}});
    try { changesRemove(box, id); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    changesSave(CHANGES_FILE, box); changesHintSet(box);
    console.log(`change ${id}: removed`);
    todosSettled(null, box.changes, box.swept); autofixRefresh(box); // a to-do waiting on it is marked gone in the same request
    return json(res, 200, {last: box.last});
  }
  if (url.pathname === "/v1/changes/filters/dry-run" && req.method === "POST") { // {patches: [patch]} (to-do #195): what each patch would take out, by the bridge's own rule and pins; nothing is changed
    const why = changeFiltersCallerError(req);
    if (why) return json(res, why[0], {error: {message: why[1]}});
    if (!changeFiltersDryOk()) return json(res, 429, {error: {message: "slow down: at most 60 dry runs a minute"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 16 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large (16 KB at most)" : "bad JSON"}}); }
    const box = changesLoad(CHANGES_FILE);
    if (!box) return json(res, 500, {error: {message: "changes.json does not parse; fix or delete it"}});
    if (!todosReadable(TODOS_FILE)) return json(res, 500, {error: {message: "todos.json does not parse, so a dry run cannot see which changes a to-do waits on"}});
    let leave; try { leave = changesFiltersDryRun(box, b && b.patches, todosWaitedChanges(todosLoad(TODOS_FILE)), Date.now(), changeAgentHolds()); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    return json(res, 200, {last: box.last, leave});
  }
  if (url.pathname === "/v1/changes/autofix" && req.method === "POST") { // story #327: {repo, on}, from this Mac (the CLI) or its keyed board; answers what GET /v1/changes answers
    if (!req.board && localCallerError(req)) return json(res, 403, {error: {message: "auto-fix is switched from the board on this Mac, or by Claude there"}});
    if (!autofixOk()) return json(res, 429, {error: {message: "slow down: at most 30 auto-fix changes a minute"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const st = autofixLoad(AUTOFIX_PATH), box = changesLoad(CHANGES_FILE);
    if (!st) return json(res, 500, {error: {message: "autofix.json does not parse; fix or delete it"}});
    if (!box) return json(res, 500, {error: {message: "changes.json does not parse; fix or delete it"}});
    let changed; try { changed = autofixSet(st, b && b.repo, b && b.on); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    if (changed) {
      autofixSave(AUTOFIX_PATH, st);
      console.log(`auto-fix: ${Object.keys(st.repos).length} repo${Object.keys(st.repos).length === 1 ? "" : "s"} on (from the ${req.board ? "board" : "Mac"})`); // a count, never a name
      autofixRun(box); // the baseline now: what is red or commented already is not fixed
      box.last++; changesSave(CHANGES_FILE, box); changesHintSet(box); // every board refetches and sees the switch
    }
    return json(res, 200, autofixView(changesView(box, null, {waited: changesWaited(), agentHolds: changeAgentHolds()})));
  }
  if (url.pathname === "/v1/changes/filters" && req.method === "POST") { // the filters (#1998): a patch from his apps or this Mac; answers what GET /v1/changes answers
    const why = changeFiltersCallerError(req); // the to-do unblock gate (review R1); a keyed board request never gets here (not in BOARD_ROUTES, QF8)
    if (why) { console.log(`change filters refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    if (!changeFiltersOk()) { console.log("change filters refused (429): more than 30 a minute"); return json(res, 429, {error: {message: "slow down: at most 30 filter changes a minute"}}); }
    let b; try { b = JSON.parse(await readBodyCapped(req, 8 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large (8 KB at most)" : "bad JSON"}}); }
    // from here to the save there is no await (review R3): a poll that read the old filters and writes later is skipped by the bridge
    const box = changesLoad(CHANGES_FILE);
    if (!box) return json(res, 500, {error: {message: "changes.json does not parse; fix or delete it"}});
    if (!todosReadable(TODOS_FILE)) return json(res, 500, {error: {message: "todos.json does not parse, so the filters were not changed (a to-do may wait on a change)"}}); // review R2
    let changed; try { changed = changesFiltersPatch(box, b, {allowReset: fromThisMac(req)}); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    const waited = todosWaitedChanges(todosLoad(TODOS_FILE)), gone = changesSwept(box, waited);
    if (changed || gone) { changesSave(CHANGES_FILE, box); changesHintSet(box); }
    if (changed) { const f = changesFilters(box); console.log(`change filters: ${f.ignoreRepos.length} repo${f.ignoreRepos.length === 1 ? "" : "s"} ignored, ${f.maxAgeDays ? "older than " + f.maxAgeDays + " days" : "no age limit"}`); } // counts; never a repo name
    return json(res, 200, autofixView(changesView(box, null, {waited, agentHolds: changeAgentHolds()})));
  }
  if (url.pathname === "/v1/changes") { // the Changes panel (#1977): GET ?since=last from the apps; POST (one row, {changes: [rows]} or {names}) only from this Mac
    if (req.method === "GET") {
      const box = changesLoad(CHANGES_FILE), whole = since => ({...autofixView(changesView(box || {last: changesHint.last, changes: []}, since, {...(box && changesAnyFiltered(box) ? {waited: changesWaited(), agentHolds: changeAgentHolds()} : {})})), ...(changesWatcherOn() ? {polledBy: "bridge"} : {})});
      if (url.searchParams.has("cur")) return json(res, 200, boardDeltas.answer("changes", "", url.searchParams.get("cur"), () => whole(null))); // to-do #766 (bridge/delta.mjs)
      return json(res, 200, whole(url.searchParams.get("since")));
    } // the to-dos are read only when some row matches a filter; polledBy: the bridge runs the Changes watcher (a poll of its own steps aside)
    if (req.method === "POST") {
      const why = localCallerError(req);
      if (why) { console.log(`change refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
      let b; try { b = JSON.parse(await readBodyCapped(req, CHANGES_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large (1 MB at most)" : "bad JSON"}}); }
      if (!b || typeof b !== "object" || Array.isArray(b)) return json(res, 400, {error: {message: "a change row, {changes: [rows]} or {names}"}});
      const box = changesLoad(CHANGES_FILE);
      if (!box) return json(res, 500, {error: {message: "changes.json does not parse; fix or delete it"}});
      const before = new Map(box.changes.map(c => [c.id, c.state]));
      let out = [], skipped = {};
      try {
        if (b.names !== undefined) changesNames(box, b.names);
        else { // a filtered new row is skipped before it is validated (#1998, review R3)
          todoAgentBox = null; out = changesUpsertMany(box, Array.isArray(b.changes) ? b.changes : [b], Date.now(), todoFindAgent); todoAgentBox = null; // one agents.json read per request
          skipped = out.skipped || {};
          if (Array.isArray(b.changes)) { // a whole poll round: hidden is what the poll left out plus what this request skipped (the sweep adds its own)
            const polled = b.skipped && typeof b.skipped === "object" ? b.skipped : {}, n = v => { const x = Math.floor(+v); return x > 0 && x <= 99999 ? x : 0; };
            changesHiddenSet(box, {repo: n(polled.repo) + (skipped.repo || 0), age: n(polled.age) + (skipped.age || 0)});
          }
        }
      } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
      changesPrune(box);
      box.checkedAt = Date.now();
      // one order for every write (review R3): upsert, prune, settle the to-dos with the rows in hand (a merge ends a wait),
      // read the waits from the settled box, sweep, then save once: a merge that ends a wait removes a filtered row here
      const tbox = todosSettled(null, box.changes, box.swept), waited = todosReadable(TODOS_FILE) ? todosWaitedChanges(tbox) : null;
      changesSwept(box, waited);
      changesSave(CHANGES_FILE, box); changesHintSet(box);
      if (Array.isArray(b.changes)) autofixRun(box); // story #327: a whole round; it may bump and save the box itself (one writer rule)
      for (const o of out) if (o.changed && box.changes.some(c => c.id === o.row.id)) console.log(`change ${o.row.id}: ${before.has(o.row.id) ? before.get(o.row.id) + " → " : ""}${o.row.state}`); // the id and the state only: never forge text
      if (out.some(o => o.changed)) { try { const ab = agentsLoad(AGENTS_FILE); if (agentsLinkSettle(ab, box)) saveAgents(ab); } catch (err) { console.error("agent links: " + err.message); } } // an agent's MR shows on its row (#2001)
      const v = autofixView(changesView(box, null, {waited, agentHolds: changeAgentHolds()})), byId = new Map(v.changes.map(c => [c.id, c]));
      const nSkipped = (skipped.repo || 0) + (skipped.age || 0);
      if (Array.isArray(b.changes)) { // to-do #710: a whole round, on the Changes watcher's pass when it is the one running
        const moved = out.filter(o => o.changed && byId.has(o.row.id)).map(o => byId.get(o.row.id));
        watchers.report("changes", {found: `${b.changes.length} listed, ${moved.length} new or changed`, actions: moved.map(c => ({did: before.has(c.id) ? (before.get(c.id) === c.state ? "updated" : String(c.state || "updated")) : "new", text: c.id, url: c.url}))}); // the id, not the title: forge text stays in changes.json
      }
      return json(res, 200, {last: box.last, changes: out.map(o => byId.get(o.row.id)).filter(Boolean), written: out.filter(o => o.changed).length, ...(nSkipped ? {skipped} : {}), ...(box.names ? {names: box.names} : {})});
    }
  }
  if (url.pathname === "/v1/code-host") { // story #175 (bridge/codehost.mjs): GET from both boards; POST from the Mac's board or a process on this Mac
    const view = (extra = {}) => { const c = codeHostLoad(STATE_DIR), cfg = watchersConfigLoad(STATE_DIR, watchersCtx()); return {...codeHostView(c, !!req.board), stopped: codeHostStopped(cfg, c.host), preview: codeHostPreviews(cfg, c), ...(cfg.bad ? {watchersBad: "watchers.json does not parse; no watcher was turned on"} : {}), ...extra}; };
    if (req.method === "GET") return json(res, 200, view());
    if (req.method !== "POST") return json(res, 405, {error: {message: "GET or POST /v1/code-host"}});
    if (!req.board) { const why = localCallerError(req); if (why) { console.log(`code host change refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: req.appBoard ? "the code host is changed from the board on this Mac" : why[1]}}); } }
    let b; try { b = JSON.parse(await readBodyCapped(req, CODE_HOST_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    if (b && typeof b === "object" && "gitlabHost" in b && !("host" in b)) { // to-do #1069: Settings > Code host's GitLab host field and Check
      if (codeHostLoad(STATE_DIR).host !== "gitlab") return json(res, 409, {error: {message: "the GitLab host is set while the code host is GitLab"}});
      const gh = gitlabHostOf(b.gitlabHost);
      try { watchersConfigPatch(STATE_DIR, "changes", {gitlabHost: gh}, watchersCtx()); } catch (err) { return json(res, err.code === 409 ? 409 : 400, {error: {message: /gitlabHost/.test(err.message) ? "Not saved: " + JSON.stringify(String(b.gitlabHost).slice(0, 80)) + " is not a host name. Type one like gitlab.example.com, or leave it empty." : err.message}}); }
      return json(res, 200, view({glab: await glabInfo(gh || "", {fresh: true})}));
    }
    let host; try { host = codeHostCheck(b && b.host); } catch (err) { return json(res, 400, {error: {message: err.message}}); }
    const was = codeHostLoad(STATE_DIR), turnedOn = [], restored = [];
    if (was.host === host && was.from === "file") return json(res, 200, view({turnedOn, restored}));
    const before = watchersConfigLoad(STATE_DIR, watchersCtx());
    try { codeHostSave(STATE_DIR, host, was.back); } catch (err) { return json(res, 500, {error: {message: err.message}}); }
    if (was.host !== host && !before.bad) { // a watchers.json that does not parse is never rewritten as a side effect (plan review 6)
      try { watchersHostSwitch(STATE_DIR, was.host, host); } catch (err) { console.error("code host: changes watch: " + err.message); } // the watched repos move with the host (review 1)
      // the old host's open and draft rows leave the Changes panel: the new host's CLI cannot look them up (review 2)
      try { const cb = changesLoad(CHANGES_FILE); if (cb) { const gh = c => c.url ? /^https:\/\/github\.com\//.test(String(c.url)) : /#\d+$/.test(c.id); const n = cb.changes.length; for (const c of cb.changes.filter(c => (c.state === "open" || c.state === "draft") && (host === "gitlab" ? gh(c) : !gh(c)))) changesRemove(cb, c.id); if (cb.changes.length !== n) { changesSave(CHANGES_FILE, cb); changesHintSet(cb); console.log(`code host: ${n - cb.changes.length} open changes of ${codeHostLabel(was.host)} left the Changes panel`); } } } catch (err) { console.error("code host: changes: " + err.message); }
      // the new host's watchers that can run with no more setup are turned on (AC4), and start now (review 4). Back to a
      // host this bridge left: what that change turned on goes back as it was, and nothing else is turned on (UI review 1)
      let cfg = watchersConfigLoad(STATE_DIR, watchersCtx());
      const back = {...(was.back || {})}, restore = back[host];
      delete back[host];
      if (restore) {
        for (const [id, on] of Object.entries(restore)) {
          if (!WATCHER_TABLE.some(t => t.id === id) || !watcherOnHost(id, host) || cfg[id].on === on) continue;
          try { cfg = watchersConfigPatch(STATE_DIR, id, {on}, watchersCtx()); if (!on) watchers.clearRows(id); restored.push(id); } catch (err) { console.error(`code host: ${id}: ${err.message}`); }
        }
      } else {
        for (const t of WATCHER_TABLE) {
          if (cfg[t.id].on || !watcherReady(t.id, cfg, host)) continue;
          try { cfg = watchersConfigPatch(STATE_DIR, t.id, {on: true}, watchersCtx()); turnedOn.push(t.id); } catch (err) { console.error(`code host: ${t.id}: ${err.message}`); }
        }
        if (turnedOn.length) back[was.host] = Object.fromEntries(turnedOn.map(id => [id, false]));
      }
      try { codeHostSave(STATE_DIR, host, back); } catch (err) { console.error("code host: " + err.message); }
      for (const t of WATCHER_TABLE) if (before[t.id] && before[t.id].on && !watcherOnHost(t.id, host)) watchers.clearRows(t.id); // nothing watches its rows now
      for (const id of turnedOn) { try { watchers.runNow(id); } catch (err) { console.error(`code host: ${id}: ${err.message}`); } }
    }
    if (was.host !== host) console.log(`code host: ${codeHostLabel(was.host)} → ${codeHostLabel(host)}${turnedOn.length ? "; turned on: " + turnedOn.join(", ") : ""}${restored.length ? "; put back as they were: " + restored.join(", ") : ""}`);
    return json(res, 200, view({turnedOn, restored}));
  }
  if (url.pathname === "/v1/board/tabs" && req.method === "POST") { // to-do #1007: hide or show a lane's tab on every board of this bridge {hidden: [slug, ...]}: his own tap only
    if (!allows("tabs", actor(req))) { console.log(`tabs refused (403): not his tap (${actor(req)})`); return personRefused(res, "hiding a tab is the user's own tap on the board or in a paired app, never the CLI"); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, TABS_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    let hidden; try { hidden = tabsChange(b, {plan: watcherOnHost("stories", codeHostLoad(STATE_DIR).host)}); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    try { tabsSave(STATE_DIR, hidden); } catch (err) { return json(res, 500, {error: {message: err.message}}); }
    console.log(`tabs: hidden ${hidden.length ? hidden.join(", ") : "none"}`);
    return json(res, 200, {hiddenTabs: hidden});
  }
  if (url.pathname === "/v1/board/origins" && req.method === "POST") { // story #625: a device's name, or an app's messages only in that app, on every board of this bridge: his own tap only
    if (!allows("origins", actor(req))) { console.log(`origins refused (403): not his tap (${actor(req)})`); return personRefused(res, "naming a device is the user's own tap on the board or in a paired app, never the CLI"); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, ORIGINS_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    let o; try { o = originsChange(b, originsLoad(STATE_DIR)); originsSave(STATE_DIR, o); } catch (err) { return json(res, Number.isInteger(err.code) ? err.code : 500, {error: {message: err.message}}); }
    console.log(`origins: ${Object.keys(o.names).length} device names, ${o.only.length} apps only in their app`); // never the names
    return json(res, 200, {origins: o});
  }
  if (url.pathname === "/v1/board/dismissed" && req.method === "POST") { // to-do #1039: Dismiss on a Just finished row, on every board of this bridge {id}: his own tap only
    if (!allows("dismiss-finished", actor(req))) { console.log(`dismiss refused (403): not his tap (${actor(req)})`); return personRefused(res, "dismissing a finished row is the user's own tap on the board or in a paired app, never the CLI"); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, DISMISSED_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    let list; try { list = dismissedAdd(STATE_DIR, dismissedChange(b)); } catch (err) { return json(res, err.code || 500, {error: {message: err.message}}); }
    return json(res, 200, {dismissedFinished: list});
  }
  if (url.pathname === "/v1/board/seen" && req.method === "POST") { // to-do #2424: the board saw the chat up to {t} (its newest note's time): the icon's badge drops; his own board or paired app only
    if (!allows("chat-seen", actor(req))) { console.log(`chat seen refused (403): not his board (${actor(req)})`); return personRefused(res, "marking the chat read is the user's own board or paired app, never the CLI"); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, CHAT_READ_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    let t; try { t = chatReadChange(b); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    const app = boardAppFor(req), was = chatReadLoad(STATE_DIR, app);
    let mark; try { mark = chatReadSave(STATE_DIR, app, t); } catch (err) { return json(res, 500, {error: {message: err.message}}); }
    if (mark !== was) {
      const by = messageOrigin(req);
      console.log(readLine({at: Date.now(), app, who: by && by.label, notes: inboxAll().notes, was, mark, appOf: appIdOf})); // to-do #3415: the trace
      badgeChanged();
    }
    return json(res, 200, {seen: mark, badge: pushBadge(app)});
  }
  if (url.pathname === "/v1/board/star" && req.method === "POST") { // story #212: star or unstar one message of the board's thread {kind: msg|note, id, on}: his own tap only; kept in <state>/board-stars.json
    if (!allows("star", actor(req))) { console.log(`star refused (403): not his tap (${actor(req)})`); return personRefused(res, "starring a message is the user's own tap on the board or in a paired app, never the CLI"); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, STARS_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    let ch; try { ch = starChange(b); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    const app = boardAppFor(req), msg = starTarget(ch.kind, ch.id, app);
    if (ch.on && !msg) return json(res, 404, {error: {message: `${ch.kind === "msg" ? "message" : "note"} #${ch.id} is not in this conversation`}});
    try { starSet(STATE_DIR, ch, msg ? {...msg, app} : null); } catch (err) { return json(res, 500, {error: {message: err.message}}); }
    console.log(`star: ${ch.on ? "on" : "off"} ${ch.kind} #${ch.id} [${app}]`);
    return json(res, 200, {ok: true, kind: ch.kind, id: ch.id, on: ch.on});
  }
  if (url.pathname === "/v1/board/stars" && req.method === "GET") { // story #212: the Starred list for the board's thread, newest message first; its own page only (like the thread)
    if (!boardish(req)) return json(res, 403, {error: {message: "the starred list is read only by the board's own page"}});
    const app = boardAppFor(req);
    return json(res, 200, {app, stars: starsView(starsLoad(STATE_DIR), app, (kind, id) => starTarget(kind, id, app))});
  }
  if (url.pathname === "/v1/board/search" && req.method === "GET") { // story #326 (bridge/search.mjs): one box over the chat (the caller's own thread only), to-dos, workers and MRs. Reads only
    if (!boardish(req)) return json(res, 403, {error: {message: "search is the board's own"}});
    const p = searchQuery(url.searchParams.get("q")); if (p.error) return json(res, p.error[0], {error: {message: p.error[1]}});
    const t0 = Date.now(), app = boardAppFor(req);
    const abox = agentsLoad(AGENTS_FILE), tbox = todosLoad(TODOS_FILE), cbox = changesLoad(CHANGES_FILE);
    const r = searchAll({chat: searchChatRows(threadArchive, terminalAll(), inboxAll(), app), todos: tbox.todos || [], agents: [...abox.agents, ...searchAgentsArchive()], changes: (cbox && cbox.changes) || []}, p.words);
    console.log(`search [${app}]: ${p.q.length} characters, ${r.groups.map(g => g.kind + " " + g.total).join(", ") || "no hits"} (${Date.now() - t0} ms)`); // never the words
    return json(res, 200, {app, q: p.q, ...r});
  }
  if (url.pathname === "/v1/board/pictures" && req.method === "GET") { // story #592 (bridge/pictures.mjs): the messages with pictures of the board's own thread, archive too, newest first; ?before=<t>&limit=. Reads only
    if (!boardish(req)) return json(res, 403, {error: {message: "the pictures are listed only for the board's own page"}});
    const app = boardAppFor(req);
    return json(res, 200, {app, ...picturesPage(pictureRows(threadArchive, terminalAll(), inboxAll(), app), {before: url.searchParams.get("before"), limit: url.searchParams.get("limit"), look: pictureLook})});
  }
  if (url.pathname === "/v1/board/transcript" && req.method === "GET") { // story #152: Save transcript (bridge/transcript.mjs): the board's conversation as Markdown, only the rows after ?after=<cursor>; his own tap only (actor rule "transcript"). Reads only
    if (!allows("transcript", actor(req))) { console.log(`transcript refused (403): not his tap (${actor(req)})`); return personRefused(res, "the transcript is saved by the user's own tap on the board or in a paired app, never the CLI"); }
    let after, tz; try { after = cursorParse(url.searchParams.get("after")); tz = tzParse(url.searchParams.get("tz")); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    const app = boardAppFor(req), r = transcriptPage(transcriptRows(threadArchive, terminalAll(), inboxAll(), app), after, {tz, markdown: url.searchParams.get("rows") !== "1"}); // ?rows=1: the rows, the board makes the file (views/transcript.mjs); without it the Markdown too, for an older board
    console.log(`transcript [${app}]: ${r.count} row${r.count === 1 ? "" : "s"}${after ? " after " + url.searchParams.get("after") : ""}${r.more ? " (more)" : ""}`);
    return json(res, 200, {app, ...r});
  }
  if (url.pathname === "/v1/processes" && req.method === "GET") { // story #569: what our scripts started, whose job it is, and what waits (bridge/processes.mjs): plain records, the board words them
    const procs = await psFull(); if (!procs) return json(res, 503, {error: {message: "the list of processes cannot be read right now"}});
    let cleans = false; try { const c = watchersConfigLoad(STATE_DIR, watchersCtx()).processes; cleans = c.on && !c.dryRun; } catch { /* broken settings: no watcher runs */ }
    return json(res, 200, {...processesNow(procs), cleans}); // cleans: the watcher is on and stops what is left over
  }
  const procStop = /^\/v1\/processes\/([\w.-]{1,100})\/stop$/.exec(url.pathname);
  if (procStop && req.method === "POST") { // the list's Stop: his own tap only (actor rule "agent-stop", as an agent row's Stop). Only a recorded process, by pid and start time
    if (!allows("agent-stop", actor(req))) { console.log(`process stop refused (403): not his tap (${actor(req)})`); return personRefused(res, "a process is stopped by the user's own tap on the board or in a paired app, never the CLI"); }
    if (!agentActOk(Date.now())) return json(res, 429, {error: {message: "too many stop requests; wait a minute"}});
    const procs = await psFull(), id = procStop[1]; if (!procs) return json(res, 503, {error: {message: "the list of processes cannot be read right now"}});
    const p = processesView(lightDir(STATE_DIR), {procs, box: agentsLoad(AGENTS_FILE), waits: jobWaits}).processes.find(x => x.id === id);
    if (!p) return json(res, 404, {error: {message: "it is not running any more"}});
    if (!p.known) return json(res, 409, {error: {message: "it was started with no record, so it cannot be stopped from here"}});
    const stopped = await stopOne(lightDir(STATE_DIR), id);
    console.log(`process ${id} (${p.pid || p.udid}) ${stopped ? "stopped" : "was already gone"} from the ${req.appBoard ? "app's " : ""}board`);
    return json(res, 200, {id, stopped});
  }
  if (url.pathname === "/v1/watchers") { // Watchers (bridge/watchers.mjs): GET from the boards; POST (a beat) only from a process on this Mac
    if (req.method === "GET") {
      const cfg = watchersConfigLoad(STATE_DIR, watchersCtx());
      const v = watchersViewAll(watchersLoad(WATCHERS_FILE), cfg, Date.now(), {running: watchersRunning()});
      // to-do #974: the code host rides on the plain list too (the boards poll it): the lanes' names follow it, and the
      // Plan lane shows only where the Stories watcher works (lanes: what the host can fill)
      const hostNow = codeHostLoad(STATE_DIR).host;
      // to-do #1007: the tabs he hid ride along (hiddenTabs), so every board on this bridge leaves them out
      if (url.searchParams.get("settings") !== "1") return json(res, 200, {...v, installs: installsNow(), host: {id: hostNow, label: codeHostLabel(hostNow), plan: watcherOnHost("stories", hostNow), hiddenTabs: tabsLoad(STATE_DIR), origins: originsLoad(STATE_DIR), dismissedFinished: dismissedLoad(STATE_DIR)}});
      // Settings > Watchers: each watcher's settings (no secrets) and the gh line; changed from the Mac's board only
      const ch = codeHostLoad(STATE_DIR);
      // story #175: the code host rides on this page (both boards read it; only the Mac's board may change it: POST /v1/code-host)
      // story #432: your own watchers' commands in full on the Mac's board only; ownSwitch: this caller may switch one on or off
      return json(res, 200, {...v, installs: installsNow(), settings: withOwnLast(watcherSettingsView(cfg, ch.host, {hide: !req.board})), ownSwitch: !!req.board || !localCallerError(req) || allows("own-watcher-switch", actor(req)), host: {id: ch.host, label: codeHostLabel(ch.host), plan: watcherOnHost("stories", ch.host), hiddenTabs: tabsLoad(STATE_DIR), origins: originsLoad(STATE_DIR), dismissedFinished: dismissedLoad(STATE_DIR)}, codeHost: {...codeHostView(ch, !!req.board), stopped: codeHostStopped(cfg, ch.host), preview: codeHostPreviews(cfg, ch)}, ...(await hostLogin(cfg, ch.host)), editable: !!req.board, ...(cfg.bad ? {bad: "watchers.json does not parse; every watcher is off until it is fixed or changed here"} : {})});
    }
    if (req.method !== "POST") return json(res, 405, {error: {message: "GET or POST"}});
    const why = localCallerError(req);
    if (why) { console.log(`watcher beat refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    let b; try { b = JSON.parse(await readBodyCapped(req, WATCHERS_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const box = watchersLoad(WATCHERS_FILE);
    let w; try { w = watcherBeat(box, b, Date.now()); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    try { watchersSave(WATCHERS_FILE, box); } catch (err) { return json(res, 500, {error: {message: err.message}}); }
    if (w.error) console.log(`watcher ${w.id}: error`); // the id only: the error text is on the board
    try { watcherHistoryAdd(WATCHERS_HISTORY, w.id, {at: w.at, error: w.error, ...watcherSummaryCheck(b)}, new Set([...Object.keys(box.watchers), ...WATCHER_TABLE.map(t => t.id), ...(watchersConfigLoad(STATE_DIR, watchersCtx()).own || []).map(x => x.id)])); } catch (err) { console.error("watcher history: " + err.message); }
    return json(res, 200, w);
  }
  if (url.pathname.startsWith("/v1/watchers/")) { // POST /v1/watchers/<id> {on?, everySec?, owners?, ..., runNow?} and /v1/watchers/<id>/run: the Mac's board or a process on this Mac
    const [id, sub] = url.pathname.slice("/v1/watchers/".length).split("/");
    if (req.method === "GET" && sub == null) return json(res, ...watcherCard(id, !!req.board)); // to-do #710: a watcher's card (both boards)
    if (req.method !== "POST" || (sub != null && sub !== "run")) return json(res, 405, {error: {message: "POST /v1/watchers/<id> or /v1/watchers/<id>/run"}});
    if (id === "own" || isOwnId(id)) return ownWatcherPost(req, res, id, sub);
    if (!req.board) { const why = localCallerError(req); if (why) { console.log(`watcher change refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: req.appBoard ? "watchers are changed from the board on this Mac" : why[1]}}); } }
    if (!WATCHER_TABLE.some(t => t.id === id) && sub == null) { // a job outside the bridge that was retired (to-do #2770): {delete: true} drops its line, which would read "late" for ever; its next beat would bring it back
      const box = watchersLoad(WATCHERS_FILE);
      if (Object.hasOwn(box.watchers, id) && box.watchers[id].by !== "bridge") {
        let b; try { b = JSON.parse(await readBodyCapped(req, WATCHERS_CONFIG_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
        if (!b || b.delete !== true || Object.keys(b).length !== 1) return json(res, 400, {error: {message: "a job outside the bridge takes {delete: true} only: its line goes"}});
        const now = watchersLoad(WATCHERS_FILE); delete now.watchers[id]; watchersSave(WATCHERS_FILE, now);
        console.log(`watcher ${id}: its line removed (outside job)`);
        return json(res, 200, {deleted: id});
      }
    }
    if (!WATCHER_TABLE.some(t => t.id === id)) return json(res, 404, {error: {message: "no watcher " + JSON.stringify(String(id).slice(0, 40)) + " (" + WATCHER_TABLE.map(t => t.id).join(", ") + ")"}});
    { const h = codeHostLoad(STATE_DIR).host; if (!watcherOnHost(id, h)) return json(res, 409, {error: {message: offHostText(id, h) + " (Settings > General)"}}); } // story #175
    let b; try { b = JSON.parse(await readBodyCapped(req, WATCHERS_CONFIG_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    if (!b || typeof b !== "object" || Array.isArray(b)) return json(res, 400, {error: {message: "a change is {on?, everySec?, ...} or {runNow: true}"}});
    const runNow = sub === "run" || b.runNow === true;
    const patch = {...b}; delete patch.runNow;
    let cfg;
    try { cfg = Object.keys(patch).length ? watchersConfigPatch(STATE_DIR, id, patch, {...watchersCtx(), byOwner: !!req.board}) : watchersConfigLoad(STATE_DIR, watchersCtx()); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    if (Object.keys(patch).length) console.log(`watcher ${id}: settings changed (${Object.keys(patch).join(", ")})`);
    let run = null;
    const firstAsk = patch.on === true && cfg[id].claudeOff; // just switched on without Claude: ask now, and drop the line that said it could not
    if (firstAsk) watchers.clearRows(id);
    if (runNow || firstAsk) { try { run = watchers.runNow(id); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); } }
    else if (patch.on === true) setImmediate(() => { try { watchers.tick(); } catch (err) { console.error("watchers: " + err.message); } });
    if (patch.on === false) watchers.clearRows(id); // nothing watches its rows now: they tick
    const v = watchersViewAll(watchersLoad(WATCHERS_FILE), cfg, Date.now(), {running: watchersRunning()});
    return json(res, 200, {watcher: v.watchers.find(w => w.id === id), settings: watcherSettingsView(cfg, codeHostLoad(STATE_DIR).host)[id], ...(run ? {run} : {})});
  }
  if (url.pathname === "/v1/stories") { // the stories list (docs/stories.md): GET ?since=last from the boards; POST only from this Mac (the Stories watcher)
    const joined = box => storiesView(box, null, {todos: todosLoad(TODOS_FILE).todos, agents: agentsLoad(AGENTS_FILE).agents});
    if (req.method === "GET") return json(res, 200, storiesWithWork(url.searchParams.get("since")));
    if (req.method === "POST") {
      const why = localCallerError(req);
      if (why) { console.log(`stories sync refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
      let b; try { b = JSON.parse(await readBodyCapped(req, STORIES_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large (2 MB at most)" : "bad JSON"}}); }
      if (!b || typeof b !== "object" || Array.isArray(b)) return json(res, 400, {error: {message: "a stories sync is {repos, order, stories, errors}, {posted} or {moved}"}});
      const now = Date.now(), talk = storiesTalkLoad(STORIES_TALK_FILE, now);
      const gone = storiesPosted(talk, b.posted); // the answers the watcher has posted under their stories
      if (gone) console.log(`stories: ${gone} answer${gone === 1 ? "" : "s"} posted`);
      const wrote = storiesMoved(talk, b.moved); // story #399: his moves the watcher has written to the order issue
      if (wrote) console.log(`stories: ${wrote} move${wrote === 1 ? "" : "s"} written to the order`);
      let changed = false, fresh = [];
      const old = storiesLoad(STORIES_FILE);
      const box = old && !old.bad ? old : {last: Math.floor(now / 1000), repos: [], stories: [], errors: []}; // a new box starts its last from the clock, so it never repeats one a board holds
      if (b.stories !== undefined || b.repos !== undefined) {
        try { changed = storiesSync(box, b, now, talk); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
        storiesSave(STORIES_FILE, box);
        if (changed) console.log(`stories: ${box.stories.length} in ${box.repos.length} repo${box.repos.length === 1 ? "" : "s"}${box.repos.some(r => r.error) ? ", " + box.repos.filter(r => r.error).length + " not updated" : ""}`); // counts only: never a story's text
        // to-do 876: each new comment by a trusted author is one chat message, tagged with its story
        fresh = storiesComments(talk, b.comments);
        for (const c of fresh) {
          const m = terminalAdd(storyMessageText(c), null, DEFAULT_APP, null, {src: "story comment", label: (c.login ? c.login + " on " : "") + c.ref, story: {ref: c.ref, comment: c.id, ...(c.url ? {url: c.url} : {})}});
          console.log(`terminal #${m.id} [${m.app}] (a comment on story ${c.ref})`);
        }
        if (fresh.length) terminalNotify();
        const said = `${box.stories.length} ${box.stories.length === 1 ? "story" : "stories"}${fresh.length ? ", " + fresh.length + " new comment" + (fresh.length === 1 ? "" : "s") : ""}`;
        watchers.report("stories", {found: said, actions: fresh.map(c => ({did: "asked", text: "a comment on " + c.ref, ...(c.url ? {url: c.url} : {})}))});
      }
      storiesTalkSave(STORIES_TALK_FILE, talk);
      return json(res, 200, {...joined(box), changed, comments: fresh.length, replies: storiesReplies(talk, now), moves: storiesMoves(talk, now)});
    }
  }
  if (url.pathname === "/v1/stories/order" && req.method === "POST") { // story #399: his drag on the Plan's Up next {ref, before | after: ref} or {ref, top: true}: his own tap only
    if (!allows("story-order", actor(req))) { console.log(`story order refused (403): not his tap (${actor(req)})`); return personRefused(res, "reordering the plan is the user's own drag on the board; Claude ranks with stories.mjs rank"); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 4096) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const now = Date.now(), box = storiesLoad(STORIES_FILE), talk = storiesTalkLoad(STORIES_TALK_FILE, now);
    let m; try { m = storiesMoveAdd(box, talk, storiesMoveParse(b), now); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    try { storiesSave(STORIES_FILE, box); storiesTalkSave(STORIES_TALK_FILE, talk); } catch (err) { return json(res, 500, {error: {message: err.message}}); }
    console.log(`stories: ${m.ref} moved ${m.place.top ? "to the top" : (m.place.before ? "before " + m.place.before : "after " + m.place.after)} (waits for the Stories watcher to write it)`);
    return json(res, 200, {...storiesWithWork(null), moved: m.ref}); // to-do #2480: GET /v1/stories' whole answer, `work` too, so the Plan's Up next redraws in the new order at once
  }
  if (url.pathname === "/v1/jira") { // the Jira lane (docs/plans/2026-12-10-jira.md): GET ?since=last from the board; POST only from this Mac (the poll)
    if (req.method === "GET") return json(res, 200, jiraView(jiraLoad(JIRA_FILE), url.searchParams.get("since")));
    if (req.method === "POST") {
      const why = localCallerError(req);
      if (why) { console.log(`jira sync refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
      let b; try { b = JSON.parse(await readBodyCapped(req, JIRA_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large (4 MB at most)" : "bad JSON"}}); }
      const old = jiraLoad(JIRA_FILE);
      if (b && b.clear === true) { const tomb = {cleared: true, last: ((old && old.last) || 0) + 1, lists: []}; try { jiraSave(JIRA_FILE, tomb); } catch (err) { return json(res, 500, {error: {message: err.message}}); } console.log("jira: cleared"); return json(res, 200, jiraView(tomb)); }
      // a new box (no file, a tombstone, or a file that does not parse) starts its last from the clock, so it never repeats one a board holds
      const box = old && !old.bad && !old.cleared ? old : {last: Math.max((old && old.last) || 0, Math.floor(Date.now() / 1000)), lists: []};
      let changed; try { changed = jiraSync(box, b, Date.now()); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
      jiraSave(JIRA_FILE, box);
      if (changed) console.log(`jira: ${box.lists.length} list${box.lists.length === 1 ? "" : "s"}, ${box.lists.reduce((n, l) => n + l.rows.length, 0)} tickets${box.lists.some(l => l.error) ? ", " + box.lists.filter(l => l.error).length + " not updated" : ""}`); // counts only: never Jira text
      return json(res, 200, {...jiraView(box), changed});
    }
  }
  if (url.pathname === "/v1/todos/sync" && req.method === "POST") { // the to-do sources (issue and plan rows): only from a process on this Mac (--todo-sync-file), as POST /v1/todos
    const why = localCallerError(req);
    if (why) { console.log(`to-do sync refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    let b; try { b = JSON.parse(await readBodyCapped(req, 1024 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const box = todosLoad(TODOS_FILE);
    todoAgentBox = null;
    let r; try { r = todosSync(box, b, Date.now()); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    const n = r.added.length + r.updated.length + r.done.length + r.reopened.length;
    if (n) {
      const settled = todosSettle(box, todoAgents(box, null), Date.now(), todoChanges(box, null), todoSwept(box));
      todosSave(TODOS_FILE, box);
      todosClosedRows(box, settled.closed);
      todosReadyRows(box, settled.ready, []);
      console.log(`to-do sync (${b.source}): ${r.added.length} added, ${r.updated.length} updated, ${r.done.length} done, ${r.reopened.length} reopened`);
      // to-do #710: what this sync did, on the pass of the watcher that sent it (the CI or the issues watcher)
      const title = tid => (box.todos.find(x => x.id === tid) || {}).title || "#" + tid;
      watchers.report(b.source === "ci" ? "ci" : b.source === "review" ? "changes" : "issues", {actions: [["filed", r.added], ["reopened", r.reopened], ["updated", r.updated], ["ticked", r.done]].flatMap(([did, ids]) => ids.map(tid => ({did, text: title(tid), todo: tid})))});
      if (b.source === "ci" || b.source === "review") autofixRun(); // story #327: a new red row or comment row
    }
    return json(res, 200, {last: box.last, ...r});
  }
  if (url.pathname === "/v1/todos/graph" && req.method === "GET") { // the apps' Graph button (#1980): what waits on what, settled first like GET /v1/todos; read only
    const box = todosSettled(null);
    return json(res, 200, todosGraph(box, todoAgents(box, null), Date.now(), url.searchParams.get("days")));
  }
  if (url.pathname === "/v1/todos/seen" && req.method === "POST") { // Catch up's Mark all seen {ids}: his own tap only (the board or an app), never the CLI
    if (!allows("rows-seen", actor(req))) { console.log(`to-do seen refused (403): not his tap (${actor(req)})`); return personRefused(res, "marking to-dos seen is the user's own tap in a paired app or the board, never the CLI"); }
    let raw; try { raw = await readBodyCapped(req, 4 * 1024); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "upload broke off"}}); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(raw || "{}"); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    if (boardish(req) && !boardTickOk()) { refusedLog(`board to-do refused (429): more than ${BOARD_TICKS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_TICKS_PER_MIN} ticks a minute from the board`}}); }
    const box = todosLoad(TODOS_FILE);
    let ids; try { ids = todosSeen(box, b && b.ids); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    if (ids.length) { todosSave(TODOS_FILE, box); console.log(`to-dos seen: ${ids.map(n => "#" + n).join(" ")}`); }
    return json(res, 200, {last: box.last, seen: ids});
  }
  if (url.pathname === "/v1/todos/later" && req.method === "POST") { // story #358: a group's "Move all to Later" / "Bring all back" {ids, later: true|false}; the same rule as each row's own Later
    if (req.appBoard && !allows("tick-by-him", actor(req))) return json(res, 403, {error: {message: "the app's board may not move a whole group until this app is paired with the bridge", code: "person-proof"}}); // to-do #1825: "app's board may not" makes the board send each row's own later / back instead (Board.purs routeClosed)
    let raw; try { raw = await readBodyCapped(req, 8 * 1024); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "upload broke off"}}); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(raw || "{}"); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    let ids, park; try { ({ids, park} = todosLaterBody(b)); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    if (boardish(req) && !boardTickOk()) { refusedLog(`board to-do refused (429): more than ${BOARD_TICKS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_TICKS_PER_MIN} ticks a minute from the board`}}); }
    const box = todosLoad(TODOS_FILE);
    todoAgentBox = null;
    const now = Date.now(), moved = [], backToClaude = [];
    for (const id of ids) {
      let r; try { r = todosAct(box, id, park ? "later" : "back", now, {}, todoFindAgent, todoFindChange, allows("tick-by-him", actor(req))); } catch (err) { if (err && err.code) continue; throw err; } // done, a question, a review row, not there (4xx): skipped, as its own button would refuse it
      if (!r.changed) continue;
      moved.push(r.todo.id);
      if (r.back === "claude") backToClaude.push(r.todo);
    }
    const settled = todosSettle(box, todoAgents(box, null), now, todoChanges(box, null), todoSwept(box));
    if (moved.length || settled.changed) {
      todosSave(TODOS_FILE, box);
      if (moved.length) console.log(`to-dos ${park ? "to Later" : "back"}: ${moved.map(n => "#" + n).join(" ")}`);
      todosClosedRows(box, settled.closed);
      const back = backToClaude.filter(t => todoReady(box, t, null, now)).map(t => t.id);
      const ready = [...new Set([...(settled.ready || []), ...back])];
      if (ready.length) todosReadyRows(box, ready); // one wake-up for every row that came back to Claude ready, not one each
    }
    if (moved.length) badgeChanged();
    return json(res, 200, {last: box.last, moved});
  }
  if (url.pathname === "/v1/todos/order" && req.method === "POST") { // to-do #2496: his drag of a to-do on the Plan's Up next or Later {ids, id?, priority?}: his own tap only
    if (!allows("todo-order", actor(req))) { console.log(`to-do order refused (403): not his tap (${actor(req)})`); return personRefused(res, "reordering to-dos is the user's own drag on the board; Claude sets a step with --todo-order"); }
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 8 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    let o; try { o = todosOrderBody(b); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    const box = todosLoad(TODOS_FILE), changed = todosReorder(box, o);
    if (changed.length) { todosSave(TODOS_FILE, box); console.log(`to-dos reordered: ${o.ids.map(n => "#" + n).join(" ")}${o.priority ? ` (#${o.id} now ${o.priority} priority, his)` : ""}`); }
    return json(res, 200, {...storiesWithWork(null), moved: o.id, changed}); // GET /v1/stories' whole answer: the Plan's Up next redraws in the new order at once
  }
  const todoAct = /^\/v1\/todos\/(\d+)\/action$/.exec(url.pathname);
  if (todoAct && req.method === "POST") { // the To-do panel's tick, un-tick and swipe-delete (#1856), from the apps or --todo-done: {action: done|undo|delete}
    let b;
    if (boardish(req)) { // the web board (batch 2): {action: done|undo} only, JSON only; delete / block / unblock / order are 403 and change nothing
      let raw; try { raw = await readBodyCapped(req, 4 * 1024); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "upload broke off"}}); }
      const r = boardTodoAction(req.headers["content-type"], raw);
      if (r.error) { refusedLog(`board to-do refused (${r.error[0]}): #${todoAct[1]}: ${r.error[1]}`); return json(res, r.error[0], {error: {message: r.error[1]}}); }
      if (!boardTickOk()) { refusedLog(`board to-do refused (429): more than ${BOARD_TICKS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_TICKS_PER_MIN} ticks a minute from the board`}}); }
      b = {action: r.action, ...(r.priority ? {priority: r.priority} : {}), ...(r.action === "pass" ? {to: r.to, ...(r.text ? {text: r.text} : {})} : {}), ...(r.action === "step" ? {step: r.step, done: r.done, ...(r.value != null ? {value: r.value} : {})} : {}), ...(r.action === "stale" ? {row: r.row, do: r.do, ...(r.notBefore ? {notBefore: r.notBefore} : {})} : {}), ...(r.action === "group" ? {group: r.group} : {})};
    } else { try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); } }
    { // block / order: only this Mac (the coordinator); unblock: this Mac, or the apps on a tailnet bridge (todoActionError)
      const why = todoActionError(req, b && b.action);
      if (why) { console.log(`to-do ${b.action} refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    }
    if (b && b.action === "pass" && b.to !== "claude") { // lanes: only this Mac (the coordinator's --todo-pass) hands a row to him
      const why = localCallerError(req);
      if (why) { console.log(`to-do pass refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    }
    if (b && b.action === "stale" && !allows("tick-by-him", actor(req))) return personRefused(res, "#" + todoAct[1] + ": only the user's own tap answers \"Still want these?\"");
    if (b && b.action === "block") changesRestoreFor(waitChangeIds(b.waitsOn)); // a swept change it waits on again comes back (should-fix 2)
    if (b && b.action === "image") { try { b = {...b, images: namedAsOn(+todoAct[1], imageRefs(b.images))}; } catch (err) { return json(res, 400, {error: {message: err.message}}); } } // --todo-image (to-do #212): stored pictures' {id, w, h}
    const box = todosLoad(TODOS_FILE);
    todoAgentBox = null;
    const actId = +todoAct[1], before = box.todos.find(x => x.id === actId), wasMine = !!before && !before.done && todoTurn(before) === "you";
    // His own tap (actor(req): the board's key or a paired app's key; never a header alone): a row that waited on the one he just ticked
    // or deleted is in front of him already, so no "Your turn" for it (should-fix 2), like the row he unblocks by hand.
    const who = actor(req);
    const tapped = allows("tap-no-turn", who) && !!b && (b.action === "done" || b.action === "delete");
    const waitedOnIt = tapped ? box.todos.filter(x => (x.blockedBy || []).some(w => w.todo === actId)).map(x => x.id) : [];
    if (before && before.source === "question" && b && ["done", "undo", "delete"].includes(b.action) && !allows("question-tick", who) && !(b.action === "undo" && allows("question-decide", who) && questionReopenable(before))) { // a question row is his: only his own tap (an app or the board) ticks it, never the CLI; the CLI may reopen one that his pick or tick did not close (to-do #683)
      console.log(`to-do #${actId} ${b.action} refused (403): a question row is ticked only by his own tap`);
      return personRefused(res, "#" + actId + " is a question to the user: only their own tap in a paired app or the board ticks it");
    }
    if (b && b.action === "seen" && !allows("row-seen", who)) { // Catch up: only he says he has seen it
      console.log(`to-do #${actId} seen refused (403): only his own tap marks a row seen`);
      return personRefused(res, "#" + actId + ": only the user's own tap in a paired app or the board marks a row seen, never the CLI");
    }
    if (b && b.action === "decide" && !allows("question-decide", who)) { // the asking Claude's withdrawal (--question-close), never his tap: a tap must not make a "Claude decided" chip
      console.log(`to-do #${actId} decide refused (403): only the CLI closes a question as decided by Claude`);
      return json(res, 403, {error: {message: "#" + actId + ": only the asking Claude's --question-close decides a question"}});
    }
    let r; try { r = todosAct(box, todoAct[1], b && b.action, Date.now(), b, todoFindAgent, todoFindChange, allows("tick-by-him", who)); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    if (b.action === "undo" && r.changed && r.todo) changesRestoreFor((r.todo.blockedBy || []).filter(w => w.change != null).map(w => w.change)); // un-ticked: its swept change comes back, not "gone" (should-fix 2)
    const settled = todosSettle(box, todoAgents(box, null), Date.now(), todoChanges(box, null), todoSwept(box));
    if (r.changed || settled.changed) { todosSave(TODOS_FILE, box); if (r.changed) console.log(`to-do #${todoAct[1]}: ${b.action}`); todosClosedRows(box, settled.closed); todosReadyRows(box, settled.ready, b.action === "unblock" ? [actId] : waitedOnIt); }
    if (r.changed && wasMine && (b.action === "done" || b.action === "delete" || (b.action === "step" && r.step && (r.step.closed || r.step.ran)) || b.action === "pause" || b.action === "drop")) badgeChanged(); // story #324: a run ticked, a recurring row paused or dropped // one less waiting on him (should-fix 1)
    if (r.changed && r.step && allows("tick-by-him", who)) todoStepTold(box, r.todo, r.step);
    if (r.changed && r.passed && r.passed.to === "claude") todoPassedBack(box, r.todo, r.passed); // "Back to Claude": his reason reaches Claude
    if (r.changed && r.stale) { // his answer on a "Still want these?" row: only his own tap decides what stays
      console.log(`to-do #${actId}: #${r.stale.row} ${r.stale.did === "now" ? "do it now" : r.stale.did === "drop" ? "dropped" : "dated"}`);
      if (r.stale.did === "now") todosReadyRows(box, [r.stale.row]);
      badgeChanged();
    }
    if (r.changed && (r.parked || r.back)) { // story #253: parked in Later or brought back: his count may move; a row back in Claude's lane wakes Claude
      badgeChanged();
      if (r.back === "claude" && todoReady(box, r.todo, null, Date.now())) todosReadyRows(box, [r.todo.id]);
    }
    if (r.changed && r.turned) { // lanes: the move changed hands
      badgeChanged();
      console.log(`to-do #${actId}: now ${r.turned === "you" ? "the user's" : "Claude's"} move`);
      const served = todosRow(box, actId);
      if (r.turned === "you" && served && !served.blocked && !r.todo.pushedAt && !allows("tap-no-turn", who)) todosTurnPush(box, [r.todo]);
    }
    const run = r.run ? box.todos.find(x => x.id === r.run) : null; // story #324: the run a recurring row's tick recorded
    return json(res, 200, {last: box.last, todo: r.todo && todosRow(box, r.todo.id), ...(run ? {run: {id: run.id, n: run.run}} : {}), ...(r.notDue ? {notDue: true} : {})});
  }
  if (url.pathname === "/v1/todos") { // the To-do panel (#1856): GET ?since=last from the apps; POST {title, detail? or why?/steps?/doneWhen?, kind?, app?, note?, from?, noDetail?} only from a process on this Mac (--todo-add)
    if (req.method === "GET") {
      const whole = since => { const v = todosView(todosSettled(null), since, {changes: changesHint.rows ? changesCached() : null}); if (changesHintOn()) v.changes = changesHint.last; const p = todoProducts(); if (p.length && !v.unchanged) v.products = p; return v; }; // products: the board merges the names of one product (Component/Projects.purs)
      if (url.searchParams.has("cur")) { const box = todosSettled(null); return json(res, 200, boardDeltas.answer("todos", "", url.searchParams.get("cur"), () => whole(null), box.last + "|" + changesHint.last + "|" + changesHintOn() + "|" + Math.floor(Date.now() / 20000))); } // to-do #766: only what changed (bridge/delta.mjs); made again when the list moved, and every 20 s for what the clock moves
      return json(res, 200, whole(url.searchParams.get("since")));
    } // the Changes hint (#1977): only while rows exist, or the filters hide some (#1998)
    if (req.method === "POST") {
      const why = localCallerError(req);
      if (why) { console.log(`to-do refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
      let b; try { b = JSON.parse(await readBodyCapped(req, 64 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
      if (b && b.blockedBy != null) changesRestoreFor(waitChangeIds(b.blockedBy)); // should-fix 2
      if (b && typeof b === "object" && !Array.isArray(b)) { // to-do #212: its pictures are the note's (--note), his message's (--from-msg) and its own (--image), each once
        let own; try { own = imageRefs(b.images); } catch (err) { return json(res, 400, {error: {message: err.message}}); }
        const n = b.note > 0 ? notesById([Math.floor(+b.note)]).get(Math.floor(+b.note)) : null;
        const mid = Math.floor(+String((b.from && b.from.msg) || 0).replace(/^#/, "")) || 0, m = mid > 0 ? messagesById([mid]).get(mid) : null;
        b = {...b, images: eachPictureOnce([...notePictures(n), ...messagePictures(m), ...own])};
      }
      const box = todosLoad(TODOS_FILE);
      todoAgentBox = null;
      const vague = forYouRule() ? forYouRefusal(b) : ""; // to-do #2625
      if (vague) { console.log("to-do refused (400): " + vague.slice(0, 160)); return json(res, 400, {error: {message: vague}}); }
      const o = {posted: true, changes: (changesCached() || {changes: []}).changes}; // issue #52: the changes its words name get linked
      let t; try { t = todosAdd(box, b, Date.now(), todoFindAgent, todoFindChange, o); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
      if (o.dup) { console.log(`to-do #${t.id}: added again (a repeat; the first one answers)`); return json(res, 200, {last: box.last, todo: todosRow(box, t.id), dup: t.id}); } // item 4: no twin
      const settled = todosSettle(box, todoAgents(box, null), Date.now(), todoChanges(box, null), todoSwept(box));
      todosSave(TODOS_FILE, box);
      todosClosedRows(box, settled.closed);
      todosReadyRows(box, settled.ready, [t.id]);
      console.log(`to-do #${t.id} [${t.kind}]: ${t.title.slice(0, 80)}${t.blockedBy ? " (waits on " + t.blockedBy.length + ")" : ""}`);
      const names = b.group == null && !t.group ? todoProducts().map(p => p.name) : []; // unplaced: the CLI says to give --group
      return json(res, 200, {last: box.last, todo: todosRow(box, t.id), ...(names.length ? {unplaced: names} : {})});
    }
  }
  const agentOut = /^\/v1\/agents\/([\w.:-]{1,64})\/output$/.exec(url.pathname);
  if (agentOut && req.method === "GET") { // story #306: Show output on an agent's Work row. Read now, only when asked (bridge/agent-output.mjs), from this Mac's own transcripts; never stored, never a tool's result
    const id = agentOut[1], box = agentsLoad(AGENTS_FILE);
    let a = [...box.agents, ...(box.young || [])].find(x => x.id === id || x.aka === id);
    if (!a) { try { a = (agentsArchiveRead(AGENTS_FILE) || []).filter(x => x && (x.id === id || x.aka === id)).pop(); } catch { a = null; } }
    if (!a) return json(res, 404, {error: {message: OUTPUT_FAIL + " It is no longer listed."}});
    const out = !a.task && a.session ? agentOutput(agentTranscriptFile(claudeDirs(), a.session, a.aka || a.id)) : null;
    if (!out) return json(res, 404, {error: {message: OUTPUT_FAIL}});
    return json(res, 200, {id: a.id, items: out.items, at: out.at, readAt: Date.now()});
  }
  if (url.pathname === "/v1/diff" && req.method === "GET") { // story #322: Changes on a Work row or an MRs row (bridge/diff.mjs). Read from git now, only when he taps; never stored, nothing fetched
    if (!diffOk()) return json(res, 429, {error: {message: `slow down: at most ${DIFF_PER_MIN} reads a minute`}});
    const q = url.searchParams, aid = q.get("agent") || "", cid = q.get("change") || "", file = q.get("file");
    if (!aid === !cid || (aid && !/^[\w.:-]{1,64}$/.test(aid)) || (cid && !CHANGE_ID.test(cid)) || (file != null && (file === "" || file.length > 1000))) return json(res, 400, {error: {message: "name one Work row (agent=) or one change (change=)"}});
    try {
      const repos = diffRepos(STATE_DIR);
      let target, where;
      if (aid) {
        const box = agentsLoad(AGENTS_FILE);
        let a = [...box.agents, ...(box.young || [])].find(x => x.id === aid || x.aka === aid);
        if (!a) { try { a = (agentsArchiveRead(AGENTS_FILE) || []).filter(x => x && (x.id === aid || x.aka === aid)).pop(); } catch { a = null; } }
        if (!a) return json(res, 422, {error: {message: "This Work row is no longer listed."}}); // 422, not 404: a 404 is an older bridge without the route
        let chTarget = null; try { const cb = changesLoad(CHANGES_FILE); const c = cb && agentChangeFor(a, cb.changes); chTarget = c ? c.target : null; } catch { /* none */ } // its linked change (never a guess): the base to compare with
        target = {kind: "agent", id: a.id, label: cleanText(a.label, 120, true) || a.id};
        where = await whereForAgent(a, repos, {changeTarget: chTarget});
      } else {
        let c = null; try { const cb = changesLoad(CHANGES_FILE); c = cb && cb.changes.find(x => x.id === cid); } catch { c = null; }
        if (!c) return json(res, 422, {error: {message: "This change is no longer listed."}});
        target = {kind: "change", id: c.id, label: cleanText(c.title, 120, true) || c.id, ref: c.ref || "", repo: c.repo || ""};
        where = await whereForChange(c, repos);
      }
      return json(res, 200, file == null ? await diffList(target, where) : {target, ...(await diffFile(target, where, file))});
    } catch (err) {
      const code = [403, 413, 422].includes(err.code) ? err.code : 500;
      return json(res, code, {error: {message: String(err.message || "could not read the changes").slice(0, 300), ...(err.errCode ? {code: err.errCode} : {})}});
    }
  }
  const agentReact = /^\/v1\/agents\/([\w.:-]{1,64})\/react$/.exec(url.pathname);
  if (agentReact && req.method === "POST") { // story #170: ❓ on any Work row (agent or job, Now or Finished), from the board's own page or the app's board. Stored on the row (asked.at: the row shows it was sent) and a kind:"reaction" row wakes the AI (REACTION ... on job <id>, acked with --read, never owed). A second ❓ within WORK_ASK_AGAIN_MS sends nothing
    if (!boardish(req)) return json(res, 403, {error: {message: "only the board's own page asks about a Work row"}});
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "the board sends application/json"}});
    let j; try { j = JSON.parse(await readBodyCapped(req, 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    if (reactionOf(j && j.emoji) !== "\u2753") return json(res, 400, {error: {message: "a Work row takes \u2753 only"}});
    const box = agentsLoad(AGENTS_FILE), now = Date.now(), a = [...box.agents, ...(box.young || [])].find(x => x.id === agentReact[1]);
    if (!a) { // an older Finished row, paged from the archive (review R10): the line goes, nothing is stored
      const old = agentsArchiveRead(AGENTS_FILE).reverse().find(x => x.id === agentReact[1]);
      if (!old) return json(res, 404, {error: {message: "no such row"}});
      if (!boardReactOk()) { refusedLog(`board reaction refused (429): more than ${BOARD_REACTS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_REACTS_PER_MIN} reactions a minute from the board`}}); }
      const work = old.task ? "job" : "agent", row = terminalAdd(cleanText(old.label, 80, true).replace(/["\u201c\u201d]/g, "'") || old.id, null, boardAppFor(req), null, {kind: "reaction", react: {agent: old.id, work, emoji: "\u2753"}});
      terminalNotify();
      console.log(`reaction #${row.id} [${appIdOf(row.app)}] \u2753 on ${work} ${old.id} (archived)`);
      return json(res, 200, {ok: true, row: row.id});
    }
    if (a.asked && now - (+a.asked.at || 0) < WORK_ASK_AGAIN_MS) return json(res, 200, {ok: true, agent: agentsShown(box, a, now), row: null, again: true}); // a repeat (a retry, a double tap): nothing new
    if (!boardReactOk()) { refusedLog(`board reaction refused (429): more than ${BOARD_REACTS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_REACTS_PER_MIN} reactions a minute from the board`}}); }
    a.asked = {at: now}; a.rev = ++box.last;
    saveAgents(box);
    const work = a.task ? "job" : "agent", row = terminalAdd(agentsLabelOf(box, a.id) || a.id, null, boardAppFor(req), null, {kind: "reaction", react: {agent: a.id, work, emoji: "\u2753"}});
    terminalNotify();
    console.log(`reaction #${row.id} [${appIdOf(row.app)}] \u2753 on ${work} ${a.id}`);
    return json(res, 200, {ok: true, agent: agentsShown(box, a, now), row: row.id});
  }
  const agentWrong = /^\/v1\/agents\/([\w.:-]{1,64})\/wrong$/.exec(url.pathname);
  if (agentWrong && req.method === "POST") { // "This is wrong" (docs/plans/2026-12-11-work-reconcile.md): the board only. Closes the row ("closed by you") and files a for-claude to-do with its non-sensitive fields; nothing in the body is read
    const his = allows("agent-stop", actor(req)) && allows("agent-resume", actor(req)); // a paired app may send an agent row's Stop (story #151) or Resume (to-do #925) too; everything else here is the board's
    if (!boardish(req) && !his) return json(res, 403, {error: {message: "only the board's own page reports a wrong row"}});
    if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "the board sends application/json"}});
    let wb = ""; try { wb = await readBodyCapped(req, 1024); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "upload broke off"}}); }
    const id = agentWrong[1], now = Date.now();
    const box = agentsLoad(AGENTS_FILE);
    agentsSweep(box, now);
    let stop = false, resume = false; try { const j = JSON.parse(String(wb || "{}")); stop = !!(j && j.stop === true); resume = !stop && !!(j && j.resume === true); } catch { /* the body is otherwise not read */ }
    const row = box.agents.find(x => x.id === id);
    if (resume && !row) return json(res, 404, {error: {message: "no such agent"}}); // never "This is wrong" by accident
    if ((stop || resume) && row && !row.task) { // Stop (story #151) or Resume (to-do #925) on an agent row: asks the main session exactly as the decision listener's Pause and Resume do (an AGENT ACTION row it decides on); his own tap only (bridge/actor.mjs agent-stop / agent-resume: the keyed board or a paired app, never the CLI or a page without the key)
      const act = stop ? "stop" : "resume";
      if (!his) { console.log(`agent ${act} refused (403): not his tap (${actor(req)})`); return personRefused(res, (stop ? "stopping" : "resuming") + " an agent is the user's own tap on the board or in a paired app, never the CLI"); }
      if (!agentActOk(now)) return json(res, 429, {error: {message: "too many pause/resume/stop requests; wait a minute"}});
      let r; try { r = agentsRequest(box, id, act, now); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
      if (r.fresh) agentActQueue(box, r.agent);
      return json(res, 200, {last: box.last, agent: agentsShown(box, r.agent, now), queued: r.fresh});
    }
    if (!boardish(req)) return json(res, 403, {error: {message: "only the board's own page reports a wrong row"}});
    if (resume) return json(res, 409, {error: {message: "a background job cannot be resumed"}}); // a job row: never "This is wrong" by accident
    if (stop) { // Stop (to-do #832): {stop: true}, only for a job the bridge itself flags orphaned or stuck (to-do #958; agentsStopCheck: 409 for any other row; no to-do is filed). The board asked "Stop it?" first. Ends the processes that hold its output file, and theirs
      let a; try { a = agentsStopCheck(box, id, now); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
      const n = await jobStop(a.task.out, Object.values(box.sessions || {}).map(x => +x.pid || 0));
      if (n === null) { console.log(`work row ${a.id}: Stop could not see its processes (lsof gave no answer); nothing signalled`); return json(res, 503, {error: {message: "could not see the job's processes just now; nothing was stopped. Try Stop again."}}); }
      const box2 = agentsLoad(AGENTS_FILE), a2 = box2.agents.find(x => x.id === a.id); // loaded again after the awaits: nothing stored meanwhile is lost
      if (!a2) return json(res, 404, {error: {message: "no such row"}});
      if (agentsStopClose(box2, a2, Date.now())) saveAgents(box2);
      console.log(`work row ${a2.id} stopped from the ${req.appBoard ? "app's " : ""}board (${n} process${n === 1 ? "" : "es"} signalled)`);
      return json(res, 200, {last: box2.last, agent: agentsShown(box2, a2, Date.now()), stopped: true});
    }
    const a = box.agents.find(x => x.id === id);
    if (!a) return json(res, 404, {error: {message: "no such row"}});
    const tbox = todosLoad(TODOS_FILE);
    const open = a.wrongTodo ? tbox.todos.find(t => t.id === a.wrongTodo && !t.done) : null;
    if (open) return json(res, 200, {last: box.last, agent: agentsShown(box, a, now), todo: todosRow(tbox, open.id), again: true}); // a second tap: nothing new
    if (!boardTickOk()) { refusedLog(`board wrong-row refused (429): more than ${BOARD_TICKS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_TICKS_PER_MIN} a minute from the board`}}); }
    todoAgentBox = null;
    let t; try { t = todosAdd(tbox, {title: "Work row looked wrong: " + (a.label || a.id), detail: agentsWrongDetail(a, now), kind: "for-claude"}, now); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    todosSave(TODOS_FILE, tbox);
    todosReadyRows(tbox, [t.id]); // a for-claude row: Claude's watcher hears of it now (review F5)
    a.wrongTodo = t.id;
    const closed = agentsWrongClose(box, a, now);
    if (!closed) a.rev = ++box.last;
    saveAgents(box);
    console.log(`work row ${a.id} reported wrong from the ${req.appBoard ? "app's " : ""}board${closed ? " (closed)" : ""}: to-do #${t.id}`);
    return json(res, 200, {last: box.last, agent: agentsShown(box, a, now), todo: todosRow(tbox, t.id)});
  }
  const agentAct = /^\/v1\/agents\/([^/]+)\/action$/.exec(url.pathname);
  if (agentAct && req.method === "POST") { // the panel's Pause/Resume (#1586) and Stop (story #151): {action: "pause"|"resume"|"stop"}. Only the approver's device, exactly like a card decision (approverError). It grants nothing: it queues an AGENT ACTION row; the main session decides and sets the state
    const why = approverError(req);
    if (why) { console.log(`agent action refused: ${why}`); return json(res, 403, {error: {message: why}}); }
    const now = Date.now();
    if (!agentActOk(now)) return json(res, 429, {error: {message: "too many pause/resume/stop requests; wait a minute"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    let id; try { id = decodeURIComponent(agentAct[1]); } catch (err) { return json(res, 400, {error: {message: "bad agent id"}}); }
    const box = agentsLoad(AGENTS_FILE);
    agentsSweep(box, now);
    if (b && b.action === "seen") { // Seen (#1702): the bridge marks the row itself; no AGENT ACTION row, the main session is not asked
      let r; try { r = agentsSeen(box, id, now); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
      saveAgents(box);
      console.log(`agent seen: ${r.agent.id}`);
      return json(res, 200, {last: box.last, agent: agentsShown(box, r.agent, now), queued: false});
    }
    let r; try { r = agentsRequest(box, id, b && b.action, now); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
    if (r.fresh) agentActQueue(box, r.agent);
    return json(res, 200, {last: box.last, agent: agentsShown(box, r.agent, now), queued: r.fresh});
  }
  if (url.pathname === "/v1/agents/auto" && req.method === "POST") { // the hook's automatic agent events (#1610): writes agents.json and, for a worker stuck on a terminal permission prompt, one chat note; never an ask, grant or terminal row (review R2, R4)
    const why = localCallerError(req);
    if (why) { console.log(`agent event refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    const now = Date.now();
    while (agentAutos.length && now - agentAutos[0] > 60000) agentAutos.shift();
    if (agentAutos.length >= AGENT_AUTO_MAX) return json(res, 429, {error: {message: "too many agent events; wait a minute"}});
    agentAutos.push(now);
    if (fs.existsSync(path.join(STATE_DIR, "auto-agents.off"))) return json(res, 200, {changed: false, off: true}); // the off file is a true switch (code review F6)
    let b; try { b = JSON.parse(await readBodyCapped(req, 64 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const box = agentsLoad(AGENTS_FILE);
    const swept = agentsSweep(box, now);
    if (agentsUnarchiveWanted(box, b)) { const old = agentsArchiveRead(AGENTS_FILE).reverse().find(x => x.id === b.agentId); if (old && agentsUnarchive(box, old)) console.log(`agent ${b.agentId} works again: its archived row is back`); } // to-do #990: an archived agent woken for real keeps its own row
    let r; try { r = agentsAuto(box, b, now); } catch (err) { if (swept) saveAgents(box); return json(res, err.code || 400, {error: {message: err.message}}); }
    const linked = r.changed && b && b.event === "stop" && (b.branch || b.worktree) ? agentsLinkSettle(box) : false; // a place the hook saw (#2001)
    const reported = !!(r.reported && r.agent && r.agent.resultNew) && reportApply(box, r.agent, now); // its result block (item 2)
    const due = agentsPromptNotes(box, now, PROMPT_NOTE_MS);
    if (r.changed || swept || linked || reported || due.length) saveAgents(box);
    if (r.agent && r.agent.todoIds && (b.event === "start" || b.event === "launched")) todosStartFor(r.agent, now); // the brief's "To-do: #n" (item 1)
    if (r.reported) { try { todosSettled(null); } catch (err) { console.error("to-do settle: " + err.message); } } // started rows end on the report
    if (reported && b.event === "handback" && r.agent) reportHandle(r.agent).catch(err => console.error("report: " + err.message)); // to-do #1049: a clean report is handled here, with no model
    promptNotes(due); // after the save: a note is never sent twice
    if (r.changed && r.agent && b.event === "refused" && r.agent.refused) refusedNote(r.agent); // one note per refusal (the hook sends one per denial)
    json(res, 200, {last: box.last, changed: !!r.changed});
    return agentDirt(b);
  }
  if (url.pathname === "/v1/agents/send-back" && req.method === "POST") { // issue #434: the hook asks before the main session's SendMessage; a finished worker's row takes the message's steps and runs again, or {deny} when it has none
    const why = localCallerError(req);
    if (why) return json(res, why[0], {error: {message: why[1]}});
    if (fs.existsSync(path.join(STATE_DIR, "auto-agents.off"))) return json(res, 200, {});
    let b; try { b = JSON.parse(await readBodyCapped(req, 64 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const id = String((b && b.agentId) || "");
    if (!id) return json(res, 400, {error: {message: "agentId is required"}});
    try {
      const now = Date.now(), box = agentsLoad(AGENTS_FILE);
      if (![...box.agents, ...(box.young || [])].some(x => x.id === id || x.aka === id)) { const old = agentsArchiveRead(AGENTS_FILE).reverse().find(x => x.id === id); if (old) agentsUnarchive(box, old); } // an archived worker sent back keeps its own row (to-do #990)
      const r = agentsSendBack(box, {agentId: id, text: String(b.text || "")}, now);
      if (r.deny) { console.log(`send-back to ${id} refused: no steps list`); return json(res, 200, {deny: r.deny}); }
      if (!r.changed) return json(res, 200, {});
      saveAgents(box);
      console.log(`agent ${r.agent.id} sent back: ${r.agent.steps ? r.agent.steps.length : 0} new steps`);
      return json(res, 200, {ok: true, last: box.last});
    } catch (err) { return json(res, 200, {error: String(err.message).slice(0, 200)}); } // never in the way of a message
  }
  if (url.pathname === "/v1/handback-check" && req.method === "POST") { // to-do #1354: the hook asks before a worker's hand-back; {deny} when the worker can fix what would wake the coordinator
    const why = localCallerError(req);
    if (why) return json(res, why[0], {error: {message: why[1]}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 64 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const id = String((b && b.agentId) || "");
    if (!id) return json(res, 400, {error: {message: "agentId is required"}});
    try {
      const box = agentsLoad(AGENTS_FILE), a = [...box.agents, ...box.young].find(x => x.id === id || x.aka === id);
      if (!a || (handbackDenies.get(a.id) || 0) >= HANDBACK_GATE_MAX) return json(res, 200, {});
      const result = b.result && typeof b.result === "object" ? cleanResult(b.result) : null;
      const ch = result ? reportChange({...a, result}, mergeQueueLoad(STATE_DIR).entries) : null;
      const entry = ch && ch.ref ? queueEntryOf(mergeQueueLoad(STATE_DIR).entries, ch.ref) : null;
      const fixes = handbackFixes(a, result, String(b.problem || ""), {reviewer: uiReviewer(), entry});
      if (!fixes.length) return json(res, 200, {});
      handbackDenies.set(a.id, (handbackDenies.get(a.id) || 0) + 1);
      if (handbackDenies.size > 500) handbackDenies.delete(handbackDenies.keys().next().value);
      console.log(`report: agent ${a.id} hand-back sent back to it to fix (${handbackDenies.get(a.id)} of ${HANDBACK_GATE_MAX}): ${fixes.map(f => f.split(":")[0]).join("; ")}`);
      return json(res, 200, {deny: handbackGateText(fixes)});
    } catch (err) { return json(res, 200, {error: String(err.message).slice(0, 200)}); } // never in the way of a hand-back
  }
  const installsAct = /^\/v1\/installs(?:\/(ask|done|go))?$/.exec(url.pathname);
  if (installsAct) { // to-do #3300 (bridge/installs.mjs): GET the choice and what waits (the boards read it on GET /v1/watchers); POST: his own tap, {when} | {app, device, when} | {pauseUntil} | {install: [ids]}; /ask, /done and /go are a program's on this Mac
    if (req.method === "GET" && !installsAct[1]) return json(res, 200, installsNow());
    if (req.method !== "POST") return json(res, 405, {error: {message: "GET or POST"}});
    if (installsAct[1]) { const why = localCallerError(req); if (why) return json(res, why[0], {error: {message: why[1]}}); }
    else if (!allows("installs", actor(req))) { console.log(`installs refused (403): not his tap (${actor(req)})`); return personRefused(res, "when new versions go on is the user's own tap on the board or in a paired app, never the CLI (what they said in the chat: --install-go)"); }
    else if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "send application/json"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, INSTALLS_BODY_MAX) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    try {
      if (installsAct[1] === "ask") { const r = installsRun((st, hold, now) => installAsk(st, b, hold, now)); console.log(`install ask: ${b.app} on ${b.device}: ${r.go ? "go" : "wait"} (${r.why})`); return json(res, 200, r); }
      if (installsAct[1] === "done") { installsRun((st, hold, now) => installDone(st, b, now)); return json(res, 200, {app: b.app, device: b.device, version: b.version}); }
      if (installsAct[1] === "go") return json(res, 200, {told: installsRun((st, hold, now) => installGo(st, b, now))});
      if (b && "install" in b) { const rows = installsRun((st, hold, now) => installTell(st, b.install, now)); terminalAdd(installLine(rows, "tap"), null, boardAppFor(req), null, {kind: "installs"}); console.log(`installs: ${rows.length} asked for on the board`); }
      else installsRun((st, hold, now) => installsChange(st, b, now));
      return json(res, 200, {installs: installsNow()});
    } catch (err) { return json(res, err.code || 500, {error: {message: err.message}}); }
  }
  if (url.pathname === "/v1/merge-queue" || url.pathname === "/v1/merge-queue/signoff") { // the merge queue (to-do #1042, bridge/mergequeue.mjs): GET the entries; POST only from a process on this Mac
    if (req.method === "GET" && url.pathname === "/v1/merge-queue") return json(res, 200, mergeQueueLoad(STATE_DIR));
    if (req.method !== "POST") return json(res, 405, {error: {message: "GET or POST"}});
    const why = localCallerError(req);
    if (why) { console.log(`merge queue refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    let b; try { b = JSON.parse(await readBodyCapped(req, 16 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    try {
      if (url.pathname === "/v1/merge-queue/signoff") {
        const e = mergeQueueWith(STATE_DIR, "merge-queue signoff", box => mergeQueueSignoff(box, b));
        console.log("merge queue: " + mergeEntryText(e));
        return json(res, 200, {entry: e});
      }
      let on = false; try { on = !!watchersConfigLoad(STATE_DIR, watchersCtx()).merge.on; } catch { on = false; }
      if (!on) return json(res, 409, {error: {message: "the merge queue is off (board: Settings > Watchers > Merge queue): nothing merges on green here. Report the PR as open, \"merge by hand\", and stop."}});
      // a UI job: its worker's row (by id, else by worktree) has a brief with the UI reviewer line (tools/ui-brief.mjs)
      let reviewer = "UI review:"; try { const h = JSON.parse(fs.readFileSync(path.join(STATE_DIR, "hook.json"), "utf8")); if (h && h.uiBrief && typeof h.uiBrief.reviewer === "string" && h.uiBrief.reviewer.trim()) reviewer = h.uiBrief.reviewer.trim(); } catch { /* the default */ }
      const uiOf = (agent, worktree) => { const box = agentsLoad(AGENTS_FILE); const rows = [...box.agents, ...box.young]; const a = (agent && rows.find(x => x.id === agent || x.aka === agent)) || (worktree && rows.find(x => x.worktree === worktree)); return !!a && briefHasUiReview(a.brief, reviewer); };
      const r = mergeQueueWith(STATE_DIR, "merge-queue add", box => mergeQueueAdd(box, b, {rule: repoMergeRule, uiOf}));
      console.log("merge queue: " + mergeEntryText(r.entry));
      return json(res, 200, {entry: r.entry, again: r.again, text: mergeQueuedText(r.entry, r.again)});
    } catch (err) { return json(res, err.code || 500, {error: {message: err.message}}); }
  }
  if (url.pathname === "/v1/agents/one" && req.method === "GET") { // --wait-agent (to-do #1042): one row's state, live or archived
    const id = String(url.searchParams.get("id") || "").trim();
    if (!id) return json(res, 400, {error: {message: "id is required"}});
    const box = agentsLoad(AGENTS_FILE);
    let a = [...box.agents, ...box.young].find(x => x.id === id || x.aka === id);
    if (!a) { try { a = (agentsArchiveRead(AGENTS_FILE) || []).filter(x => x && (x.id === id || x.aka === id)).pop(); } catch { a = null; } }
    if (!a) return json(res, 404, {error: {message: "no agent " + id.slice(0, 80)}});
    const steps = Array.isArray(a.steps) ? a.steps : [];
    return json(res, 200, {agent: {id: a.id, label: a.label || "", state: a.state || "running", status: a.status || "", steps: steps.length, stepsDone: steps.filter(x => x && x.at).length, report: String(a.report || "").slice(0, 300), startedAt: +a.startedAt || 0}});
  }
  if (url.pathname === "/v1/agents") { // the Agents panel (#1503): GET ?since=rev from the apps; POST {id, event, ...} only from a process on this Mac (the CLI's --agent-*)
    if (req.method === "GET") {
      const box = agentsLoad(AGENTS_FILE); if (agentsSweep(box)) saveAgents(box); // lapsed requests, quiet rows, young rows, old finished rows to the archive: see agentsSweep
      if (url.searchParams.get("finished") === "1") return json(res, 200, agentsFinishedPage(box, agentsArchiveRead(AGENTS_FILE), url.searchParams.get("before"), url.searchParams.get("limit"))); // the Finished tab's older pages (#1644)
      if (url.searchParams.has("cur")) return json(res, 200, boardDeltas.answer("agents", "", url.searchParams.get("cur"), () => agentsView(box, 0))); // to-do #766 (bridge/delta.mjs)
      return json(res, 200, agentsView(box, url.searchParams.get("since")));
    }
    if (req.method === "POST") {
      const why = localCallerError(req);
      if (why) { console.log(`agent report refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
      let b; try { b = JSON.parse(await readBodyCapped(req, 64 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
      if (b && b.event === "image") { try { b = {...b, image: imageRefs([b.image])[0]}; } catch (err) { return json(res, 400, {error: {message: err.message}}); } } // a stored picture's {id, w, h} (#1653)
      if (b && b.event === "link-change" && b.change != null && b.change !== "" && b.change !== "none") { // a typo must not link a change that is not there (#2001)
        const cb = changesLoad(CHANGES_FILE), cid = String(b.change).trim();
        if (!cb || !cb.changes.some(c => c.id === cid)) return json(res, 404, {error: {message: "no change " + cid.slice(0, 80) + " in the Changes list (--change-upsert it first, or check the id)"}});
      }
      const box = agentsLoad(AGENTS_FILE);
      agentsSweep(box);
      const bid = b && b.id != null ? String(b.id).trim() : "", prev = bid ? [...box.agents, ...box.young].find(x => x.id === bid) : null, prevChange = prev && prev.change;
      let selfNote = "";
      const dup = b && b.event === "start" ? agentsDupHint(box, bid, b.session) : null; // a second row for a worker the hook already listed (#2009); the session id is read, never stored
      if (b && b.self === true && !b.id) { // --self (to-do #737): the caller's own row, or a refusal; never a guess
        let me; try { me = agentsSelf(box, b); } catch (err) { console.log("agent --self refused: " + err.message.slice(0, 160)); return json(res, err.code || 400, {error: {message: err.message}}); }
        if (me.note && !me.id) { saveAgents(box); return json(res, 200, {last: box.last, note: me.note}); }
        const {self, session, agentId, worktree, ...rest} = b; b = {...rest, id: me.id};
        selfNote = me.note || ""; // its row is closed (to-do #869): the tick is kept and the CLI says so
      }
      let a; try { a = agentsApply(box, b); } catch (err) { return json(res, err.code || 400, {error: {message: err.message}}); }
      if (prevChange && !a.change && a.changeOff) changeAgentClear(prevChange, [a.id, a.aka]); // cleared by hand: the Changes row stops naming it (should-fix 12)
      if (["start", "upsert", "update", "link", "link-change"].includes(b && b.event == null ? "upsert" : String(b && b.event))) agentsLinkSettle(box); // only events that can move a link read changes.json (should-fix 13)
      saveAgents(box);
      return json(res, 200, {last: box.last, agent: agentsView({last: box.last, agents: [a]}).agents[0], ...(dup ? {dup} : {}), ...(selfNote ? {note: selfNote} : {})});
    }
  }
  if (url.pathname === "/v1/terminal-prefs") { // a terminal tab's model pickers: which model the terminal session gives its advisors and builders
    const PREFS = path.join(STATE_DIR, "terminal-prefs.json"), ok = ["opus", "sonnet", "haiku", "fable"];
    const cur = readJSON(PREFS, {advisor: "opus", builder: "sonnet"});
    if (req.method === "GET") return json(res, 200, cur);
    if (req.method === "POST") {
      let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
      for (const k of ["advisor", "builder"]) if (b && ok.includes(b[k])) cur[k] = b[k];
      writeJSON(PREFS, cur);
      return json(res, 200, cur);
    }
  }
  if (url.pathname === "/v1/terminal/done" && req.method === "POST") { // {id, text?}: the AI answers row id — the note goes to THAT row's app (#413 by code) and the row is marked done
    let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    const row = terminalAll().msgs.find(x => x.id === +(b && b.id));
    if (!row) return json(res, 404, {error: {message: "no terminal row #" + (b && b.id) + " (older than the last 200?)"}});
    const text = stripReceipt(String(b.text || "").trim());
    if (row.helper) return json(res, 409, {error: {message: "#" + row.id + " was already answered by the helper; nothing to do"}});
    const qNo = questionRefusal(text); // to-do #242: refused before the row is marked done
    if (qNo) return json(res, 400, {error: {message: qNo}});
    const rNo = todoRefRefusal(text, {todoNext: todosLoad(TODOS_FILE).next, answers: [row.id, ...(replyRef(b.replyTo) && replyRef(b.replyTo).kind === "msg" ? [replyRef(b.replyTo).id] : [])]}); // to-do #835: refused before the row is marked done
    if (rNo) { console.log(`terminal #${row.id} done refused (400): ${rNo.slice(0, 90)}`); return json(res, 400, {error: {message: rNo}}); }
    let images; try { images = imageRefs(b.images); } catch (err) { return json(res, 400, {error: {message: err.message}}); }
    if (b.replyTo != null && !replyRef(b.replyTo)) return json(res, 400, REPLY_REFUSED);
    const replyTo = replyRef(b.replyTo) || rowReply(row);
    const old = text ? noteAgain({...b, text, images, replyTo}, row.app) : null; // to-do #3267: the row is still answered, by the earlier note
    const note = old || (text || images.length ? inboxAdd(text, b.from || "terminal", row.app, images.length || replyTo ? {...(images.length ? {images} : {}), ...(replyTo ? {replyTo} : {})} : undefined) : null);
    terminalMark(row.id, {done: Date.now(), ...(note ? {answered: note.id} : {})}); terminalRead(row.id);
    if (!old) noteQuestionRows(note);
    // to-do 876: the row was a comment on a story, so the answer is also posted under that story. The bridge never
    // calls the forge: the answer waits in stories-talk.json and the Stories watcher (asked to run now) posts it.
    let story = "";
    if (row.story && row.story.ref && text) {
      try {
        const talk = storiesTalkLoad(STORIES_TALK_FILE);
        const e = storiesReplyAdd(talk, {msg: row.id, ref: row.story.ref, text});
        if (e) { storiesTalkSave(STORIES_TALK_FILE, talk); story = e.ref; setImmediate(() => { try { if (watchersConfigLoad(STATE_DIR, watchersCtx()).stories.on) watchers.runNow("stories"); } catch (err) { console.error("watchers: " + err.message); } }); }
      } catch (err) { console.error("stories: the answer to #" + row.id + " was not kept for its story: " + err.message); }
    }
    console.log(`terminal #${row.id} [${appIdOf(row.app)}] done${note ? ", note #" + note.id : ""}${story ? ", to post on " + story : ""}`);
    return json(res, 200, {id: row.id, app: appIdOf(row.app), ...(note ? {note: note.id} : {}), ...(old ? {repeat: true} : {}), ...(story ? {story} : {})});
  }
  if (url.pathname === "/v1/app-key") return pairRoute(req, res);
  if (url.pathname === "/v1/apns/register" && req.method === "POST") { // {app, bundleId, token, env, muted?, profile?, label?, road?, forget?}: an app hands over its APNs device token (BridgeChat does this)
    if (!String(req.headers["x-nr-app"] || "").trim()) return json(res, 400, {error: {message: "x-nr-app header is required"}}); // only the apps' BridgeClient registers; it always sends it
    let raw; try { raw = await readBodyCapped(req, APNS_REGISTER_MAX); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "registration too big" : "upload broke off"}}); }
    let b; try { b = JSON.parse(raw); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    pairedPhone(req, b);
    try { return json(res, 200, apns.register(b, {relay: !!req.phoneRpc})); } catch (err) { return json(res, 400, {error: {message: err.message}}); } // through the relay: its cards' buttons open the app (to-do #337)
  }
  if (url.pathname === "/v1/session/compact") { // Compact on the board (to-do #516): the Mac's keyed board or the app's (#1492), his own tap; acts only when idle
    if (req.method !== "POST") return json(res, 405, {error: {message: "POST to compact"}});
    if (!allows("compact", actor(req))) { console.log(`compact refused (403): not his tap (${actor(req)})`); return personRefused(res, "Compact is the user's own tap on the board or in a paired app"); }
    const c = await compactBody(req, res); if (!c) return; // {instructions?}: what Claude should keep
    const r = await compactNow(req.appBoard ? "app board" : "board", {note: c.note});
    return json(res, r.status, r.body);
  }
  if (url.pathname === "/v1/session/clear" || url.pathname === "/v1/session/restart") { // story #357: Clear and Restart beside Compact, his own tap after the board's confirm
    const kind = url.pathname.endsWith("/clear") ? "clear" : "restart";
    if (req.method !== "POST") return json(res, 405, {error: {message: "POST to " + kind}});
    if (!allows("session-reset", actor(req))) { console.log(`${kind} refused (403): not his tap (${actor(req)})`); return personRefused(res, (kind === "clear" ? "Clear" : "Restart") + " is the user's own tap on the board or in a paired app"); }
    const r = await sessionReset(kind, req.appBoard ? "app board" : "board");
    return json(res, r.status, r.body);
  }
  if (url.pathname === "/v1/bridge/settings" || url.pathname === "/v1/bridge/restart") { // bridge settings (to-do #290)
    if (url.pathname === "/v1/bridge/settings" && req.method === "GET") {
      if (!req.board && !req.appBoard) return json(res, 403, {error: {message: "the bridge's settings are read by the board"}});
      return json(res, 200, bridgeSettingsRead());
    }
    if (req.method !== "POST") return json(res, 405, {error: {message: "GET or POST"}});
    if (!req.board) return json(res, 403, {error: {message: "bridge settings and restart are changed from the board on this Mac, or from the app with Face ID", code: "settings-board"}});
    if (url.pathname === "/v1/bridge/restart") { const r = bridgeRestart("board"); json(res, r.status, r.body); if (r.after) res.on("finish", r.after); return; }
    let b; try { b = JSON.parse(await readBodyCapped(req, SETTINGS_BODY_MAX)); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const r = bridgeSettingsSave(b, "board");
    return json(res, r.status, r.body);
  }
  if (url.pathname === "/v1/phone" || url.pathname.startsWith("/v1/phone/")) { // phone pairing (bridge/phonerelay.mjs): the Mac's keyed board only
    if (!PHONE) return json(res, 404, {error: {code: "phone-off", message: "device approvals are off (--phone-relay on turns them on)"}});
    if (!req.board) return json(res, 403, {error: {message: "device pairing is done from the board on this Mac"}});
    if (url.pathname === "/v1/phone" && req.method === "GET") return json(res, 200, PHONE.status());
    if (url.pathname === "/v1/phone/pair" && req.method === "POST") {
      if (!phonePairOk()) return json(res, 429, {error: {message: "slow down: at most 3 pairing codes a minute"}});
      const p = PHONE.startPairing();
      if (process.env.BRIDGE_PHONE_TEST_PAYLOAD_FILE) fs.writeFileSync(process.env.BRIDGE_PHONE_TEST_PAYLOAD_FILE, p.payload, {mode: 0o600}); // tests only: the phone's camera
      return json(res, 200, {text: p.payload, expiresAt: p.expiresAt}); // text: the pairing code; the board draws the QR from it (views/qr.mjs, thin bridge), and a browser board can paste it (to-do #351)
    }
    if (url.pathname === "/v1/phone/forget" && req.method === "POST") { // {id}: that device (to-do #341); no id: the one device, when only one is paired
      let b; try { b = JSON.parse(await readBodyCapped(req, 4096) || "{}"); } catch { return json(res, 400, {error: {message: "bad JSON"}}); }
      const list = PHONE.devices(), id = b && typeof b.id === "string" && b.id ? b.id : list.length === 1 ? list[0].id : "";
      if (!id) return json(res, list.length ? 400 : 404, {error: {message: list.length ? "which device? send its id" : "no device is paired", code: list.length ? "which-device" : "no-device"}});
      if (!list.some(d => d.id === id)) return json(res, 404, {error: {message: "no such device is paired", code: "no-device"}});
      phoneForgetNow(id, "board");
      return json(res, 200, PHONE.status());
    }
    return json(res, 404, {error: {message: "no such device route"}});
  }
  if (url.pathname === "/v1/asks" || url.pathname.startsWith("/v1/asks/")) { // permission cards: the hook POSTs one, long-polls it; the approver's device decides
    const id = url.pathname.slice("/v1/asks/".length);
    if (url.pathname === "/v1/asks" && req.method === "GET") return json(res, 200, {asks: openAsks(), cards: openCards()});
    if (url.pathname === "/v1/asks" && req.method === "POST") {
      let b; try { b = JSON.parse(await readBodyCapped(req, ASK_BODY_MAX)); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "card too large (64 KB at most)" : "bad JSON"}}); }
      const aid = String(b && b.id || "");
      if (!/^[\w-]{8,64}$/.test(aid)) return json(res, 400, {error: {message: "an ask needs an id of 8-64 letters, digits, - or _"}});
      if (!b || !["permission", "blocked", "question"].includes(b.kind)) return json(res, 400, {error: {message: "kind must be permission, blocked or question"}});
      if (b.kind === "question") { // grants nothing, so every bridge takes it (no decision path needed)
        const questions = cleanQuestions(b.questions);
        if (!questions) return json(res, 400, {error: {message: "a question card needs questions: [{question, options: [{label}]}]"}});
        asksSweep();
        const had = asks.get(aid);
        if (had) return json(res, 200, {...askReply(had), decidable: true});
        if ([...asks.values()].filter(x => x.status === "open" && x.kind === "question").length >= QUESTION_OPEN_MAX) { asksLog({ev: "too-many", id: aid, kind: "question"}); return json(res, 429, {error: {message: `${QUESTION_OPEN_MAX} question cards are open already; answer or let some expire`}}); } // the hook steps aside: the question shows at the terminal
        const now = Date.now(), str = (v, n) => String(v == null ? "" : v).slice(0, n);
        const a = {id: aid, kind: "question", questions, session: str(b.session, 80), agent_id: str(b.agent_id, 80), tool: "AskUserQuestion", summary: questions[0].question, detail: "", what: questions[0].question.slice(0, 300), reason: "", repo: str(b.repo, 120), agent_type: str(b.agent_type, 80), app: appIdOf(b.app), hash: "", createdAt: now, polledAt: now,
          expiresAt: Math.min(now + QUESTION_MAX_MS, Math.max(now + 100, +b.expiresAt || now + QUESTION_LIFE_MS)), status: "open", decision: null};
        a.waitUntil = Math.min(a.expiresAt, Math.max(now, +b.waitUntil || now + QUESTION_WAIT_MS)); // the hook's own deadline (an older hook sends none: its 30 min)
        asks.set(aid, a);
        notice({...cardNotice(a), pushed: !!b.app && !!apns.configured()}); // pushed: APNs sends this card to the app's devices too
        apns.notifyAsk(a, !!b.app).catch(err => console.error("APNs: " + err.message));
        asksLog({ev: "ask", id: aid, kind: a.kind, tool: a.tool, summary: a.summary.slice(0, 200), questions: questions.length, repo: a.repo});
        console.log(`ask ${aid} [question] ${a.summary.slice(0, 80)}`);
        questionRowsNow(); // its To do row
        return json(res, 200, {...askReply(a), decidable: true});
      }
      if (b.kind === "blocked" && b.input && typeof b.input === "object" && !Array.isArray(b.input)) { const again = refusedAgain(b, b.input); if (again) return json(res, 200, again); } // allowed once, refused again: no second card
      // A card nobody can decide is never posted (work-ready plan A1): with no decision path every decision is 403, so the
      // hook would wait out its 10 minutes and deny. It answers decidable:false and the hook leaves the prompt to the Mac.
      const phoneOnly = !DECIDE_ADDR && !MAC_CONFIRM && phoneOn();
      if (!DECIDE_ADDR && !MAC_CONFIRM && !phoneOn()) { asksLog({ev: "undecidable", id: aid, kind: b.kind, tool: String(b.tool == null ? "" : b.tool).slice(0, 80), agent: b.agent_id ? 1 : 0}); return json(res, 200, {id: aid, decidable: false}); }
      asksSweep();
      const had = asks.get(aid);
      if (had) return json(res, 200, {...askReply(had), decidable: true}); // the same hook re-POSTing (a restart, a retry): not a second card
      const now = Date.now(), str = (v, n) => String(v == null ? "" : v).slice(0, n);
      // A blocked card's Allow stores a grant, so what it grants is the bridge's own reading of the call: the hash and the
      // summary come from `input` (the tool call's input), never from the asker's hash and words, which could differ
      // (refusal cards' trust argument). A summary past 1000 characters says so.
      const input = b.input && typeof b.input === "object" && !Array.isArray(b.input) ? b.input : null;
      if (b.kind === "blocked" && !input) return json(res, 400, {error: {message: "a blocked card needs the call's input"}});
      const full = input ? grantShown(str(b.tool, 80), input) : "", summary = !input ? str(b.summary, 1000) : full.length <= 1000 ? full : full.slice(0, 1000) + ` \u2026 (${full.length - 1000} more characters not shown)`;
      const cut = input ? full.length > 1000 : String(b.summary == null ? "" : b.summary).length > 1000; // the phone never allows a cut text
      const a = {id: aid, kind: b.kind, session: str(b.session, 80), agent_id: str(b.agent_id, 80), tool: str(b.tool, 80), summary, detail: str(b.detail, 1000), what: "", reason: str(b.reason != null ? b.reason : b.kind === "blocked" ? b.detail : "", 1000), repo: str(b.repo, 120), agent_type: str(b.agent_type, 80), app: appIdOf(b.app), hash: input ? inputHash(input) : str(b.hash, 80), createdAt: now, polledAt: now,
        expiresAt: Math.min(now + ASK_MAX_MS, Math.max(now + 100, +b.expiresAt || now + 600000)), status: "open", decision: null};
      a.what = str(b.what, 300).replace(/\s+/g, " ").trim() || str(input && input.description, 300).replace(/\s+/g, " ").trim() || cardWords({...a, what: ""}); // a stored ask never lacks its plain words (bridge/cardtext.mjs)
      if (b.kind === "blocked" && b.wait === true && a.agent_id) a.waits = true; // a worker's refusal card: its hook waits, so the grant is that worker's alone and no GRANT row goes to the main session
      if (cut) a.cut = true;
      if (phoneOn()) { // the phone gets it too (bridge/phonerelay.mjs); answerable there for PHONE_TTL_MS at most
        const until = Math.min(a.expiresAt, now + PHONE_TTL_MS);
        if (phoneOnly) { // the only way to decide it: it must reach the relay now, else the prompt stays at the Mac's terminal
          a.expiresAt = until;
          try { await phoneSend(a, until); } catch (err) { asksLog({ev: "undecidable", id: aid, kind: b.kind, why: "relay: " + String(err.message).slice(0, 80)}); console.log("phone relay: card not sent (" + err.message + "): the prompt stays at the Mac"); PHONE.broadcast("closed", {ask: aid, status: "gone"}).catch(() => {}); return json(res, 200, {id: aid, decidable: false}); }
        } else phoneSend(a, until).catch(err => console.log("phone relay: card not sent: " + err.message));
      }
      asks.set(aid, a);
      askJoin(a.agent_id);
      notice({...cardNotice(a), pushed: !!b.app && !!apns.configured()}); // pushed: APNs sends this card to the app's devices too
      apns.notifyAsk(a, !!b.app).catch(err => console.error("APNs: " + err.message)); // fire and forget; a push failure never blocks the card
      asksLog({ev: "ask", id: aid, kind: a.kind, tool: a.tool, summary: a.summary.slice(0, 200), detail: a.detail.slice(0, 200), repo: a.repo, agent_type: a.agent_type});
      console.log(`ask ${aid} [${a.kind}] ${a.tool}: ${a.summary.slice(0, 80)}`);
      return json(res, 200, {...askReply(a), decidable: true});
    }
    if (id && !id.includes("/") && req.method === "GET") { // long-poll one card: answers at once when decided or expired, else after ?wait=N (≤25 s) with status "open"
      asksSweep();
      const a = asks.get(id);
      if (!a) return json(res, 404, {error: {message: "no such ask (the bridge may have restarted)"}});
      const wait = Math.min(25, Math.max(0, +(url.searchParams.get("wait") || 0) || 0));
      if (wait) a.polledAt = Date.now(); // only the hook long-polls (an app's plain GET is not the asker being alive)
      const hookPoll = a.kind === "question" && url.searchParams.has("wait");
      if (hookPoll) { a.polledAt = Date.now(); a.hookLeft = false; if (a.status === "answered" && !a.lateRow) a.delivered = a.delivered || Date.now(); } // the hook is back (a hang-up is not leaving for good); it has the answer: no ANSWER row
      if (a.status !== "open" || !wait) return json(res, 200, hookPoll ? hookReply(a) : askReply(a));
      const w = {id, res, timer: null};
      w.timer = setTimeout(() => { asksWaiters.delete(w); a.polledAt = Date.now(); asksSweep(); if (a.kind === "question" && a.status === "answered" && !a.lateRow) a.delivered = a.delivered || Date.now(); json(res, 200, hookReply(a)); }, Math.min(wait * 1000, Math.max(0, a.expiresAt - Date.now()) + 50));
      asksWaiters.add(w);
      res.on("close", () => {
        clearTimeout(w.timer); asksWaiters.delete(w);
        if (!res.writableFinished && (a.kind === "permission" || a.waits)) askGone(a, "its hook hung up"); // the waiting hook died mid-poll (the call was cancelled, the session ended)
        if (!res.writableFinished && a.kind === "question") a.hookLeft = true; // the card stays open: a later answer becomes an ANSWER row
      });
      return;
    }
    if (req.board && req.method === "POST" && MAC_CONFIRM && asks.has(id) && ["permission", "blocked"].includes(asks.get(id).kind)) return boardDecide(req, res, asks.get(id)); // --mac-confirm: the board decides, an Allow only through the bridge's own Mac dialog
    if (boardish(req) && req.method === "POST" && !(asks.has(id) && asks.get(id).kind === "question")) { // the web board answers question cards only: a permission or plan card (or an unknown id) is 403 and decides nothing
      refusedLog(`board answer refused (403): ${String(id).slice(0, 64)}: not a question card`);
      return json(res, 403, {error: {message: "the board answers only question cards: permission and plan cards are decided in the app"}});
    }
    if (id && !id.includes("/") && req.method === "POST" && asks.has(id) && asks.get(id).kind === "question") { // {answers}: a question grants nothing, so any client that got this far may answer it. First answer wins
      asksSweep();
      const a = asks.get(id);
      if (!a) return json(res, 404, {error: {message: "no such ask (already finished, or the bridge restarted)"}, status: "gone"}); // the sweep above just dropped it (closed for over an hour)
      let b;
      if (boardish(req)) { // the web board (batch 2): Roundhouse's shape ({answers, byIndex}) and nothing else; the app is the board's
        let raw; try { raw = await readBodyCapped(req, 16 * 1024); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "upload broke off"}}); }
        const r = boardAnswer(req.headers["content-type"], raw);
        if (r.error) return json(res, r.error[0], {error: {message: r.error[1]}});
        if (!boardAnswerOk()) { refusedLog(`board answer refused (429): more than ${BOARD_ANSWERS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_ANSWERS_PER_MIN} answers a minute from the board`}}); }
        b = r; // no app: the Answered note goes to the card's own thread (below)
      } else { try { b = JSON.parse(await readBodyCapped(req, 16 * 1024)); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); } }
      if (a.status !== "open") { asksLog({ev: "late", id, status: a.status}); return json(res, 409, {error: {message: a.status === "gone" ? "already finished: the Claude that asked has stopped" : "already " + a.status}, status: a.status}); }
      if (b && b.decision !== undefined && b.answers === undefined) return json(res, 400, {error: {message: "a question is answered with {answers}, not a decision"}});
      const answers = cleanAnswers(a, b);
      if (!answers) return json(res, 400, {error: {message: "answers must name at least one of the card's questions: {answers: {<question>: <label>}}"}});
      // The board shows every app's cards, so its answer's note goes to the card's own app (where the asking session and
      // its app read it), never the board's conversation. Safe: the note is bridge-written display text (auto, routine),
      // never a row an AI acts on, and a.app came from the hook that made the card. Other clients keep their app.
      cardAnswered(a, answers, appIdOf(req.board ? a.app : (b && b.app || a.app)));
      return json(res, 200, askReply(a));
    }
    if (id && !id.includes("/") && req.method === "POST") { // {decision: "allow"|"deny", app?}: only the approver's device. First decision wins, a late one gets 409 and creates nothing
      const why = approverError(req);
      if (why) { asksLog({ev: "refused", id, why}); return json(res, 403, {error: {message: why}}); }
      asksSweep();
      const a = asks.get(id);
      if (!a) return json(res, 404, {error: {message: "no such ask (already finished, or the bridge restarted)"}, status: "gone"});
      let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
      if (a.status !== "open") { asksLog({ev: "late", id, status: a.status}); return json(res, 409, {error: {message: a.status === "gone" ? "already finished: the Claude that asked has stopped" : "already " + a.status}, status: a.status}); }
      const decision = b && b.decision === "allow" ? "allow" : "deny"; // anything but exactly "allow" is a deny
      decideAsk(a, decision, appIdOf(b && b.app || a.app));
      return json(res, 200, askReply(a));
    }
  }
  if (url.pathname === "/v1/asks-gone" && req.method === "POST") { // {session, agent_id?}: the hook saw that asker stop (SubagentStop: its agent's cards; SessionEnd: the whole session's). Only closes cards, never grants
    const why = localCallerError(req); // the hook from this Mac only, never a web page (code review F7)
    if (why) { console.log(`asks-gone refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
    let b; try { b = JSON.parse(await readBodyCapped(req, 4 * 1024)); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const session = String(b && b.session || ""), agent = String(b && b.agent_id || "");
    if (!session) return json(res, 400, {error: {message: "session required"}});
    if (!agent && ["clear", "resume"].includes(String(b.reason || ""))) return json(res, 200, {closed: []}); // SessionEnd from /clear or /resume: whether its agents live on is unknown, so nothing closes (review R6)
    asksSweep();
    // a stopped subagent (SubagentStop fires at every turn end): only its `permission` cards close — their hook is gone and
    // nobody can use the answer. A `blocked` card lives out its 30 minutes so the user's Allow still makes a grant (R6, Q13).
    const closed = [...asks.values()].filter(a => a.status === "open" && a.session === session && (!agent || (a.agent_id === agent && (a.kind === "permission" || a.waits)))) // a worker's refusal card too: its waiting hook is gone with it
      .filter(a => askGone(a, agent ? "its agent finished" : "its session ended")).map(a => a.id);
    return json(res, 200, {closed});
  }
  if (url.pathname === "/v1/grants" && req.method === "GET") { // ?session=&tool=&hash=[&peek=1]: is there a live one-time OK for exactly this call? Consumes it unless peek
    asksSweep();
    const q = k => url.searchParams.get(k) || "";
    const i = grants.findIndex(g => g.session === q("session") && (g.agent || "") === q("agent") && g.tool === q("tool") && g.hash === q("hash") && q("hash")); // the asker too: a worker's grant is never the main thread's, nor another worker's
    if (i >= 0 && !q("peek")) grants.splice(i, 1);
    return json(res, 200, {granted: i >= 0});
  }
  if (url.pathname === "/v1/ai-session/heartbeat" && req.method === "POST") { // the AI session's hooks fired: it is alive even while its watcher is not polling
    let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    const id = String(b && b.session || "");
    if (!aiSession || aiSession.id !== id) return json(res, 200, {ok: false});
    const pid = +b.pid > 0 ? +b.pid : (aiHook && aiHook.session === id ? aiHook.pid : 0);
    if (b.agent && aiHook && aiHook.session === id) aiHook.pid = pid || aiHook.pid; // a subagent's hook: the process lives, but the main thread's last hook stays what it was
    else if (!b.agent) aiHook = {at: Date.now(), event: String(b.event || "").slice(0, 40), session: id, pid};
    if (!b.agent && compactShown()) restartFactsNow(); // story #357: cached per pane and pid; a new pid asks tmux once
    return json(res, 200, {ok: true, aiState: aiStateOf(), aiText: aiText(aiStateOf()), pending: pendingRows().length, earParked: earParked()}); // earParked: the ear reminder's proof of a live watcher; pending: rows the ear has not handed over for 60 s (B.2)
  }
  if (url.pathname === "/v1/ai-session/rewake" && req.method === "POST") { // the ear guard (story #362): {session, deadSince, attempt, max, gaveUp}: it woke the session to restart its watcher, or gave up
    const why = localCallerError(req);
    if (why) return json(res, why[0], {error: {message: why[1]}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const id = String(b && b.session || "");
    if (!aiSession || aiSession.id !== id) return json(res, 200, {ok: false});
    const n = (v, d, hi) => Number.isFinite(+v) && +v >= 0 ? Math.min(hi, Math.floor(+v)) : d, now = Date.now();
    earRewake = {at: now, session: id, deadSince: n(b.deadSince, 0, now) || null, attempt: n(b.attempt, 1, 99) || 1, max: n(b.max, 5, 99) || 5, gaveUp: !!b.gaveUp};
    console.log(`ear guard: ${earRewake.gaveUp ? "gave up after " + earRewake.attempt + " wakes" : "woke the session to restart its watcher (try " + earRewake.attempt + " of " + earRewake.max + ")"}${earRewake.deadSince ? "; dead since " + clock(earRewake.deadSince) : ""}`);
    return json(res, 200, {ok: true});
  }
  if (url.pathname === "/v1/queue-ready" && req.method === "GET") { // the Stop guard's work check (#1421): {live, limit, free, todos, stories, sig, text}
    const why = localCallerError(req);
    if (why) return json(res, why[0], {error: {message: why[1]}});
    return json(res, 200, queueNow());
  }
  if (url.pathname === "/v1/ai-session/owed" && req.method === "GET") { // the Stop guard and the compaction note (#1753): owed rows, each shown once (?show=12,13 stamps the ones the hook printed)
    const why = localCallerError(req);
    if (why) return json(res, why[0], {error: {message: why[1]}});
    const rows = owedRows().filter(m => !m.owedShown);
    const show = String(url.searchParams.get("show") || "").split(",").map(Number).filter(n => n > 0); // the ids the hook printed: only those count as shown
    if (show.length) { const box = terminalAll(), now = Date.now(); for (const m of box.msgs) if (show.includes(m.id) && rows.some(r => r.id === m.id)) m.owedShown = now; writeJSON(TERMINAL_FILE, box); }
    return json(res, 200, {msgs: rows.map(m => ({...m, app: appIdOf(m.app)}))});
  }
  if (url.pathname === "/v1/terminal/react" && req.method === "POST") { // {id, emoji} (#1817): --react n ❤️, the AI answers row n with a tapback instead of words: stored on the row (the app reads it with the ticks), row done, no note; emoji "" takes it off
    let b; try { b = JSON.parse(await readBodyCapped(req, 4 * 1024) || "{}"); } catch (err) { return json(res, err.code === 413 ? 413 : 400, {error: {message: err.code === 413 ? "too large" : "bad JSON"}}); }
    const emoji = reactionOf(b && b.emoji);
    if (emoji == null) return json(res, 400, {error: {message: "reactions are " + REACTIONS.join(" ")}});
    const row = terminalAll().msgs.find(x => x.id === +(b && b.id));
    if (!row) return json(res, 404, {error: {message: "no terminal row #" + (b && b.id) + " (older than the last 200?)"}});
    // #1826: only his own messages have a bubble (the ticks carry acked rows); a tapback on a REACTION/AGENT/GRANT row was stored and never seen
    if (row.kind || !row.acked || row.fwd) return json(res, 409, {error: {message: "#" + row.id + " is " + (row.kind ? "a " + row.kind + " row" : "not a message he typed") + ", which has no bubble to react on: react to his message"}});
    if (emoji) terminalMark(row.id, {reaction: emoji, done: row.done || Date.now()}); else { const box = terminalAll(), m = box.msgs.find(x => x.id === row.id); delete m.reaction; writeJSON(TERMINAL_FILE, box); }
    terminalRead(row.id);
    console.log(`terminal #${row.id} [${appIdOf(row.app)}] reacted ${emoji || "(removed)"}`);
    return json(res, 200, {ok: true, id: row.id, reaction: emoji || null});
  }
  if (url.pathname === "/v1/terminal/read" && req.method === "POST") { // {id}: --read n, the AI saw row n and it needs no answer (no note); it is no longer owed
    const notLocal = localCallerError(req);
    if (notLocal) return json(res, notLocal[0], {error: {message: notLocal[1]}});
    let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    const row = terminalAll().msgs.find(x => x.id === +(b && b.id));
    if (!row) return json(res, 404, {error: {message: "no terminal row #" + (b && b.id) + " (older than the last 200?)"}});
    // #1554 (Roundhouse #293): a bare --read on his own chat message left the chat's typing dots running and no words
    // back (the answer went to the terminal). His message wants --done, even a short ack; --read --no-reply only when no
    // words are meant, and then the row says so (noReply) so the dots end at once. Rows not from a person (REACTION, peer,
    // bridge reports, hand-offs) and rows already answered keep the plain --read.
    const person = !row.kind && row.acked && !row.fwd && !row.done && !row.reaction;
    if (person && !(b && b.noReply)) return json(res, 409, {error: {message: readRefusal(row.id)}});
    if (person) terminalMark(row.id, {noReply: Date.now()});
    terminalRead(row.id);
    return json(res, 200, {id: row.id, app: appIdOf(row.app), ...(person ? {noReply: true} : {})});
  }
  if (url.pathname === "/v1/ai-session") { // the one AI registers itself; a second session is refused (409) while the first polled in the last 90 s, unless it says takeover or comes from the same terminal (a /clear: same tab, new id)
    if (req.method === "GET") return json(res, 200, {session: aiSession && aiSession.id, registeredAt: aiSession && aiSession.at, aiLive: aiListening(aiStateOf()), aiState: aiStateOf(), aiText: aiText(aiStateOf()), aiSeenAt: aiSeenAt || null, earAt: aiSeenAt || null, earParked: earParked(), watcher: watcherInfo(), owed: owedRows().filter(m => !m.owedShown).length, earDeliveredAt: earDeliveredAt || null, hook: aiHook && aiSession && aiHook.session === aiSession.id ? {event: aiHook.event, at: aiHook.at} : null}); // hook: the main thread's last hook (the ear guard wakes only an idle session: Stop or StopFailure)
    if (req.method === "POST") {
      let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
      const id = String(b && b.session || "").replace(/[^\w.:-]/g, "").slice(0, 80), term = String(b && b.terminal || "").slice(0, 120);
      const st = aiStateOf(), live = aiSession && (aiListening(st) || (st === "deaf" && Date.now() - lastHeard() < BUSY_MS)), sameTerm = !!(term && aiSession && aiSession.terminal === term);
      const refuse = () => json(res, 409, {error: {message: "another AI session is live (started " + clock(aiSession.at) + ", last polled " + clock(aiSeenAt) + ")"}, registeredAt: aiSession.at, aiSeenAt});
      if (!id) { // {terminal} alone: the watcher checking it belongs to the registered session's terminal before it polls (it registers nothing)
        if (!term) return json(res, 400, {error: {message: "a registration needs a session id"}});
        if (live && !sameTerm) return refuse();
        return json(res, 200, {ok: true, session: aiSession && aiSession.id, registeredAt: aiSession && aiSession.at});
      }
      if (live && aiSession.id !== id && !(b && b.takeover) && !sameTerm) return refuse();
      const same = !!(aiSession && aiSession.id === id); // the same session re-registering without tmux or pid (term-watch --takeover) keeps the ones it had
      const tmux = b && validTarget(b.tmux) ? {socket: b.tmux.socket, pane: b.tmux.pane} : same && aiSession.tmux ? aiSession.tmux : null; // inside tmux (bridge/compact.mjs): where Compact types
      const compactAt = b && b.source === "compact" ? Date.now() : aiSession && aiSession.compactAt; // a compaction (his, auto or ours) restarts "work since the last compact"
      aiSession = {id, at: aiSession && aiSession.id === id ? aiSession.at : Date.now(), terminal: term || (aiSession && aiSession.id === id ? aiSession.terminal : ""), pid: +(b && b.pid) > 0 ? +b.pid : same && aiSession.pid > 0 ? aiSession.pid : 0, ...(tmux ? {tmux} : {}), ...(compactAt ? {compactAt} : {})};
      aiSessionSave();
      if (earRewake && earRewake.session !== id) earRewake = null; // a new session: an old wake is not its restart
      sessionRegistered(id, tmux, b && b.source); // story #357: the session Clear or Restart waits for gets its wake line
      if (compactShown()) restartFactsNow(); // story #357: ask tmux now, so Restart is not "still checking" when the menu opens
      if (b && typeof b.projects === "string" && !localCallerError(req)) tokenProfileSave(b.projects); // story #194: only a program on this Mac names the profile's transcripts
      console.log(`ai-session ${id} registered${b && b.takeover ? " (takeover)" : sameTerm ? " (same terminal)" : ""}`);
      return json(res, 200, {ok: true, session: id, registeredAt: aiSession.at});
    }
  }
  if (url.pathname === "/v1/terminal") { // POST from a client's own Terminal-style tab; GET ?since=ID&app=a,b,c[&wait=N] from the terminal session's watcher
    if (req.method === "GET") {
      const apps = appsOf(url.searchParams.get("app")), since = +(url.searchParams.get("since") || 0) || 0, wait = Math.min(25, Math.max(0, +(url.searchParams.get("wait") || 0) || 0));
      const ear = url.searchParams.get("ear") === "1", byHook = url.searchParams.get("by") === "hook"; // ear=1: the AI's own watcher; by=hook: the session's hook handing rows over (B.2), which is not a listening ear
      if (!byHook) stampPoll(apps, ear);
      const ahead = (ear || byHook) && since > terminalAll().last; // never the since=999999999 probe a watcher's first start sends
      if (ahead) console.log(`terminal: the ${byHook ? "hook" : "watcher"}'s cursor ${since} is past the last row ${terminalAll().last}: listing undelivered messages, cursor reset`);
      const r = terminalPoll(apps, since, ahead);
      if (byHook && r.msgs.length) { earDelivered("hook"); console.log(`terminal #${r.msgs.map(m => m.id).join(", #")} handed over by the hook (no ear)`); }
      if (ear && r.msgs.length) earDelivered("ear");
      if (r.msgs.length || !wait || byHook) return json(res, 200, r);
      const w = {apps, since, res, timer: null, ear, ahead}; // long-poll: parked until a row arrives or the wait runs out
      w.timer = setTimeout(() => { terminalWaiters.delete(w); stampPoll(apps, ear); json(res, 200, terminalPoll(apps, since, ahead)); }, wait * 1000);
      terminalWaiters.add(w);
      res.on("close", () => { clearTimeout(w.timer); terminalWaiters.delete(w); });
      return;
    }
    if (req.method === "POST") {
      let b;
      if (boardish(req)) { // the web board's one write (plan D3 "Sending a message"): only text and replyTo are read; the app is the board's, the device "board"
        if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return json(res, 415, {error: {message: "the board sends application/json"}});
        let raw; try { raw = await readBodyCapped(req, BOARD_BODY_MAX); } catch (err) { return json(res, 413, {error: {message: "a board message is at most 64 KB"}}); }
        const r = boardMessage(req.headers["content-type"], raw);
        if (r.error) return json(res, r.error[0], {error: {message: r.error[1]}});
        if (!boardSendOk()) { refusedLog("board send refused (429): more than 30 a minute"); return json(res, 429, {error: {message: "slow down: at most 30 messages a minute from the board"}}); }
        b = {text: r.text, replyTo: r.replyTo, app: boardAppFor(req), ...(r.tap ? {tap: true} : {}), ...(r.answers !== undefined ? {answers: r.answers} : {})}; if (r.shell) req.boardShell = r.shell;
      } else { try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); } }
      if (!b || (!String(b.text || "").trim() && !b.shot)) return json(res, 400, {error: {message: "a message needs text"}});
      if (String(b.text || "").length > TERMINAL_TEXT_MAX) return json(res, 413, {error: {message: `a message is at most ${TERMINAL_TEXT_MAX} characters (this one is ${String(b.text).length}): send it in parts`}}); // to-do #1782: refused out loud, never cut
      if (b.replyTo != null && !replyRef(b.replyTo)) return json(res, 400, REPLY_REFUSED);
      const procFacts = b.replyTo != null ? await withProcessFacts(b.replyTo) : null; // before the message is stored: it goes out whole
      const to = boardish(req) ? boardAppFor(req) : appIdOf(b.app || url.searchParams.get("app") || req.headers["x-nr-app"]), fromDesk = b.fwd != null && appIdOf(b.fwd) === FRONT_DESK;
      if (to === "all") { // a broadcast: one row per Worker (never the Front Desk itself, never a row for "all" that nothing would read)
        const rows = WORKERS.map(w => terminalAdd(b.text, b.shot, w, b.fwd));
        if (fromDesk) inboxAdd("\u2192 handed to every Worker: " + String(b.text || "").slice(0, 120), FRONT_DESK, FRONT_DESK);
        console.log(`terminal #${rows.map(r => r.id).join(", #")} [all]${b.fwd ? " (forwarded from " + appIdOf(b.fwd) + ")" : ""}: ${String(b.text || "").slice(0, 80)}`);
        terminalNotify();
        return json(res, 200, {ids: rows.map(r => r.id), app: "all", apps: WORKERS});
      }
      const fromApp = to !== FRONT_DESK && !b.fwd; // a person's message from an app (not a hand-off, not the web's Front Desk): it gets the instant canned reply
      const quiet = fromApp && QUIET_APPS.includes(to); // Roundhouse (#1439): the message is for the AI itself, so any live watcher counts, the ack is ticks only and no helper answers
      const state = quiet ? (terminalReachable(null) ? "live" : aiStateOf()) : to === FRONT_DESK || fromApp ? aiStateOf(to) : undefined, live = state === undefined ? undefined : aiListening(state); // busy routes like live, deaf like offline // decided here, once, so a message is answered exactly once
      const quick = fromApp && live === false && claudeOk; // nobody is watching: the bridge answers read-only itself
      const route = fromApp && live === true && claudeOk && !quiet; // the AI is live: the read-only helper first judges question vs work (#681)
      const notCounted = fromApp && fromDevice(req) && b.replyTo != null && b.answers !== false && !allows("reply-answers", actor(req)); // to-do #3653: the words arrive, but the question they answer stays open: the board says so
      const qa = fromApp && allows("reply-answers", actor(req)) ? questionReplied(replyRef(b.replyTo), String(b.text || ""), typeof b.answers === "boolean" ? b.answers : undefined, to) : {re: replyRef(b.replyTo), followUps: [], answered: []}; // his own reply to a note's question (or to its To do row) answers that row when it picks an option (to-do #683) or the board says it answers (story #361); a plain message answers the lone open question with an option's words; its follow-up rows (to-do #1052) and the rows it answered ride on the message
      const re = qa.re && procFacts ? {...qa.re, facts: procFacts} : qa.re, followUps = qa.followUps, extra = {...(followUps.length ? {followUps} : {}), ...(qa.answered.length ? {answered: qa.answered} : {}), ...(qa.stillOpen && qa.stillOpen.length ? {stillOpen: qa.stillOpen} : {})};
      const m = terminalAdd(b.text, b.shot, to, b.fwd, {src: b.src, label: b.label, tap: fromApp && b.tap === true, oneoff: to === FRONT_DESK && live === false, acked: fromApp, quick, hold: route ? Date.now() + ROUTE_MS + 5000 : 0, device: req.board ? "board" : fromApp ? req.headers["x-nr-device"] || b.device : undefined, via: req.phoneDevice ? req.phoneDevice.name : undefined, origin: fromApp ? storedOrigin(req) : undefined, story: askedStory(b.text), replyTo: withTodoFacts(re && Object.keys(extra).length ? {...re, ...extra} : re)}); // device (#1189): the sending device's own id, so a hand-off to a song chat runs on that device alone
      if (fromApp && /^restart claude$/i.test(String(b.text || "").trim())) { try { writeJSON(path.join(STATE_DIR, "keeper.restart"), {id: m.id, app: m.app, at: Date.now()}); } catch (err) { console.error("keeper.restart: " + err.message); } } // the keeper (tools/keeper.mjs) replaces a claude that stopped listening on its next pass; never while the AI is live; the row still queues as usual
      let ack;
      if (fromApp) { const alone = quick && aloneFor(m); ack = ackText(m.id, alone ? "live" : state, quick); inboxAdd(ack, "terminal", m.app, {auto: true, ...(alone || state === "live" || (quiet && state === "busy") ? {routine: true} : {})}); } // BEFORE anything slow, in the row's own app, from "terminal": every build already shows it in the Worker tab
      if (fromApp && /^restart claude$/i.test(String(b.text || "").trim()) && !keeperSeen()) inboxAdd(NO_KEEPER_NOTE, "bridge", m.app, {auto: true}); // work-ready plan B4: no keeper here to read keeper.restart
      if (quick) startQuickAnswer(m);
      if (route) startRouter(m);
      if (fromDesk && to !== FRONT_DESK) inboxAdd("\u2192 handed to the " + workerName(to) + " Worker: " + m.text.slice(0, 120), FRONT_DESK, FRONT_DESK);
      console.log(`terminal #${m.id} [${m.app}]${req.board ? " (board)" : req.appBoard ? " (app board)" + (m.via ? " (via " + m.via + ")" : "") : ""}${m.fwd ? " (forwarded from " + m.fwd + ")" : ""}${m.src ? " (from " + m.src + (m.label ? " \u00b7 " + m.label : "") + ")" : ""}${m.oneoff ? " (one-off)" : ""}${fromApp ? live ? " (" + state + ")" : " (" + (state || "offline") + (quick ? ", quick answer" : "") + ")" : ""}: ${m.text.slice(0, 80)}`);
      terminalNotify();
      return json(res, 200, {...m, now: statusAll(m.app).now, ...(live === undefined ? {} : {live, aiState: state, aiText: aiText(state)}), ...(ack ? {ack} : {}), ...(notCounted ? {notCounted: notApprovedText(deviceWord(req))} : {})});
    }
  }
  if (url.pathname === "/v1/board/notices") { // a board tab that shows notifications (board/static/notify.js), or an app (x-nr-app: BridgeChat AgentNotices), long-polls here: ?since=N&wait=S (S <= 25)
    if (!allows("notices", actor(req))) return personRefused(res, "notices are read only by the board's own page or a paired app");
    boardNoticeAt = Date.now();
    if (req.board) boardTabAt = Date.now();
    // Never twice on this Mac: while a board tab takes notices, the Mac app (an app request from this Mac) is told none
    // (its cursor still moves). An iPad's app shows its own when he turned them on there.
    const quiet = !req.board && fromThisMac(req) && (Date.now() - boardTabAt < BOARD_NOTIFY_GRACE_MS);
    const since = url.searchParams.get("boot") === noticeBoot ? Math.floor(+url.searchParams.get("since")) : -1; // a cursor from another start: the head only
    const ack = Math.floor(+url.searchParams.get("ack")); // the highest notice the tab showed (or another tab of it did): never just its cursor
    if (url.searchParams.get("boot") === noticeBoot && Number.isFinite(ack) && ack > noticeAcked) noticeAcked = Math.min(ack, noticeLast);
    const after = () => quiet ? [] : notices.filter(x => x.n > since);
    // no since (a fresh tab), or one from before a restart: the tab starts at last and is shown nothing old
    if (!Number.isFinite(since) || since < 0 || since > noticeLast || after().length) return json(res, 200, {last: noticeLast, boot: noticeBoot, notices: Number.isFinite(since) && since >= 0 && since <= noticeLast ? after() : []});
    const waitMs = Math.max(0, Math.min(25, +url.searchParams.get("wait") || 0)) * 1000;
    if (!waitMs) return json(res, 200, {last: noticeLast, boot: noticeBoot, notices: []});
    let done = false, timer;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); noticeWaiters.delete(finish); boardNoticeAt = Date.now(); if (!res.writableEnded && !res.destroyed) json(res, 200, {last: noticeLast, boot: noticeBoot, notices: after()}); };
    noticeWaiters.add(finish);
    timer = setTimeout(finish, waitMs);
    res.on("close", () => { if (!done) { done = true; clearTimeout(timer); noticeWaiters.delete(finish); if (!noticeWaiters.size) boardNoticeAt = 0; } }); // the tab (or app) hung up: no taker until one polls again (another still held keeps it)
    return;
  }
  if (url.pathname === "/v1/board/thread") { // the web board's view of its conversation (bridge/board.mjs boardThread); its own page only, in both modes. Reads two files, writes nothing
    if (!boardish(req)) return json(res, 403, {error: {message: "the conversation is read only by the board's own page"}});
    const before = +(url.searchParams.get("before") || 0) || 0;
    const topts = {before, limit: url.searchParams.get("limit"), stars: starKeys(starsLoad(STATE_DIR), boardAppFor(req))};
    // story #213: a page older than `before` reads on into the archive (bridge/history.mjs); the newest window says
    // `more` whenever the archive has rows, so a new device can page back past the live 200
    const r = before ? threadPage(threadArchive, terminalAll(), inboxAll(), boardAppFor(req), topts) : boardThread(terminalAll(), inboxAll(), boardAppFor(req), topts);
    if (!before && !r.more && threadArchive.has()) r.more = true;
    const build = boardBuild(); // #2019: the board build served now; the page compares it with its own (a reload bar)
    if (!before && url.searchParams.has("cur")) { // to-do #766 (bridge/delta.mjs): an unchanged answer still names the build (the reload bar)
      const a = boardDeltas.answer("thread", boardAppFor(req), url.searchParams.get("cur"), () => ({app: boardAppFor(req), ...r, build}));
      return json(res, 200, a.unchanged ? {...a, rev: r.rev, build} : a);
    }
    if (!before && url.searchParams.get("since") === r.rev) return json(res, 200, {unchanged: true, rev: r.rev, build});
    return json(res, 200, {app: boardAppFor(req), ...r, build});
  }
  if (url.pathname === "/v1/desk" && req.method === "GET") { // the Front Desk thread's live window: its queue rows and its notes, by time. Read-only: never marks the Front Desk live. since is a timestamp (t >= since); clients de-duplicate by kind + id
    const since = +(url.searchParams.get("since") || 0) || 0;
    const rows = [
      ...terminalAll().msgs.filter(m => appIdOf(m.app) === FRONT_DESK).map(m => ({kind: "msg", id: m.id, t: m.t, app: FRONT_DESK, src: m.src, label: m.label, fwd: m.fwd, text: m.text, oneoff: m.oneoff, answered: m.answered})),
      ...inboxAll().notes.filter(n => appIdOf(n.app) === FRONT_DESK).map(n => ({kind: "note", id: n.id, t: n.t, app: FRONT_DESK, from: n.from, text: n.text, ...(n.images ? {images: n.images} : {})})),
    ].filter(r => r.t >= since).sort((a, b) => a.t - b.t || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id - b.id));
    return json(res, 200, {last: rows.length ? rows[rows.length - 1].t : since, rows});
  }
  if (url.pathname === "/v1/app-state") { // the client says the user is typing/dictating; a build waits rather than relaunch under them. In memory; stale after 2 min
    if (req.method === "GET") { const fresh = appState && Date.now() - appState.t < 120000; return json(res, 200, fresh ? appState : {composing: false}); }
    if (req.method === "POST") {
      let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
      appState = {composing: !!(b && b.composing), mic: !!(b && b.mic), t: Date.now()};
      return json(res, 200, appState);
    }
  }
  if (url.pathname === "/v1/pacing") { // to-do #1952: the usage popover's Pacing (bridge/pacing.mjs): GET the rules, POST any of {mode, max, onPace, ahead, pauseAt, pin} (story #505) and finishBy (ms or null, to-do #3388), or {reset: true|false} alone (planReset)
    if (req.method === "GET") return json(res, 200, pacingView());
    if (req.method !== "POST") return json(res, 405, {error: {message: "GET /v1/pacing, or POST any of {mode, max, onPace, ahead, pauseAt, pin, finishBy}"}});
    // to-do #2489: the Mac's board, a paired device (his phone or iPad, through the app or a paired browser), or a program
    // on this Mac; the app's board unpaired, a guest, a proxied call or a web page never
    const who = actor(req);
    if (!allows("pacing", who) || (req.appBoard && who !== "person")) { console.log(`pacing refused (403): not his tap (${who}${req.appBoard ? ", app board" : ""})`); return personRefused(res, "Pacing is changed on the Mac's board or a paired device"); }
    if (who === "claude" && localCallerError(req)) return json(res, 403, {error: {message: "pacing is changed from the board", code: "settings-board"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, PACING_BODY_MAX)); } catch { return json(res, 400, {error: {message: "bad JSON"}}); }
    if (b && typeof b === "object" && "reset" in b) {
      const r = typeof b.reset !== "boolean" || Object.keys(b).length > 1 ? {error: "reset is true or false, alone.", status: 400} : planReset(b.reset);
      if (r.error) return json(res, r.status, {error: {message: r.error, code: "pacing"}});
      console.log(`plan usage: ${b.reset ? "reset marked by hand" : "the reset marked by hand taken back"} (from the ${req.board ? "board" : req.appBoard ? "app board" : who === "person" ? "paired app" : "Mac"})`);
      queueSoon();
      return json(res, 200, pacingView());
    }
    const before = queueLimitNow(), wasLimit = before.limit, was = queueRules(), r = pacingChange(was, b, Date.now(), before.weekEnd); // the limit first: it drops a finish time that is over
    if (r.error) return json(res, r.status, {error: {message: r.error, code: "pacing"}});
    writePacing(STATE_DIR, r.pacing); paceMemo = {at: 0, v: null};
    if (countChanged(was, r.pacing) || was.finishBy !== r.pacing.finishBy) pacingPrev = null; // his new number counts at once: no holding on to the last count
    console.log(`pacing: ${r.pacing.mode}${r.pacing.mode === "pin" ? ` ${r.pacing.pin.count} until ${new Date(r.pacing.pin.until).toISOString()}` : ""}, max ${r.pacing.max}, ${r.pacing.onPace} on pace, ${r.pacing.ahead} ahead, pause at ${r.pacing.pauseAt}%${r.pacing.finishBy ? `, finish by ${new Date(r.pacing.finishBy).toISOString()}` : ""} (from the ${req.board ? "board" : req.appBoard ? "app board" : who === "person" ? "paired app" : "Mac"})`);
    if (who === "person") pacingSaySoon(was, wasLimit); else queueSoon(); // a higher count may free a slot: QUEUE READY
    return json(res, 200, pacingView());
  }
  if (url.pathname === "/v1/tokens/pace") { // Settings > Tokens > Plan pace (story #191): {on} or a reading {used, reset}; nothing else is taken
    if (req.method !== "POST") return json(res, 405, {error: {message: "POST /v1/tokens/pace {on} or {used, reset}"}});
    if (!req.board && localCallerError(req)) return json(res, 403, {error: {message: "plan pacing is changed from the board on this Mac", code: "settings-board"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, PACE_BODY_MAX)); } catch { return json(res, 400, {error: {message: "bad JSON"}}); }
    if (b && typeof b === "object" && "on" in b && queueCoordPace() != null) return json(res, 409, {error: {message: "Pacing is set in coordinator.md (`- pace by plan:` under ## Limits): change it there.", code: "pace-coordinator"}});
    const r = paceChange(readPace(STATE_DIR), b, Date.now());
    if (r.error) return json(res, r.status, {error: {message: r.error, code: "pace"}});
    writePace(STATE_DIR, r.pace); paceMemo = {at: 0, v: null};
    console.log(`plan pacing: ${r.pace.on ? "on" : "off"}${"used" in b ? `, reading ${r.pace.reading.used}% used` : ""} (from the ${req.board ? "board" : "Mac"})`);
    return json(res, 200, tokensRead());
  }
  if (url.pathname === "/v1/tokens" || url.pathname === "/v1/tokens/switches") { // Settings > Tokens (story #194)
    if (req.method === "GET" && url.pathname === "/v1/tokens") {
      if (!req.board && !req.appBoard) return json(res, 403, {error: {message: "the token report is read by the board"}});
      return json(res, 200, tokensRead({fresh: url.searchParams.get("fresh") === "1"}));
    }
    if (req.method !== "POST" || url.pathname !== "/v1/tokens/switches") return json(res, 405, {error: {message: "GET /v1/tokens, or POST /v1/tokens/switches"}});
    if (!req.board && localCallerError(req)) return json(res, 403, {error: {message: "token switches are changed from the board on this Mac", code: "settings-board"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, TOKEN_SWITCHES_BODY_MAX)); } catch { return json(res, 400, {error: {message: "bad JSON"}}); }
    const r = tokenSwitchChange(STATE_DIR, b);
    if (r.error) return json(res, r.status, {error: {message: r.error, code: "token-switch"}});
    if (r.changed.length) { writeTokenSwitches(STATE_DIR, r.values); console.log(`token switches: ${r.changed.map(k => k + " " + JSON.stringify(b[k])).join(", ")} (from the ${req.board ? "board" : "Mac"})`); }
    return json(res, 200, tokensRead());
  }
  if (url.pathname === "/v1/usage") { // the apps' Settings usage line (#2006, plan item 11): token counts per model from the improve miner's history; read-only
    if (req.method !== "GET") return json(res, 405, {error: {message: "GET only"}});
    return json(res, 200, usageRead(USAGE_FILE));
  }
  if (url.pathname === "/v1/doctor" && req.method === "GET") { // tools/bridge-doctor.mjs (work-ready plan B5): how this bridge was started; nothing secret
    return json(res, 200, {host: HOST, port: PORT, claude: CLAUDE_MODE, web: WEB, decisions: DECIDE_ADDR ? "tailnet" : "off", approvals: approvalsSetting(), ...(MAC_CONFIRM ? {macConfirm: true} : {}), token: !!TOKEN, ...(TOKEN && TOKEN_SCOPE === "remote" ? {tokenScope: "remote"} : {}), push: !!apns.configured(), board: BOARD_ON, ...(MAC_NOTIFY && notifierChoice() === "osascript" ? {notifyClick: NOTIFY_CLICK_WARNING} : {}), ...(PEER_HEADER ? {testsPeerHeader: true} : {})});
  }
  if (url.pathname === "/v1/status") { // "what Claude Code is doing" — GET for a client's poll, POST from --status or a session announcing a step
    if (req.method === "GET") {
      const app = boardish(req) ? boardAppFor(req) : appIdOf(appOrCliDefault(url.searchParams.get("app"))), box = statusAll(app); // the board's app is the server's choice (review S8)
      if (deployHold && Date.now() - deployHoldAt > 60 * 60 * 1000) { deployHold = false; deployHoldAt = 0; } // a hold nobody released: report it over on its own after 60 min
      const deployInMs = Math.max(0, deployUntil - Date.now()), deployMine = !deployApp || deployApp === app; // another app's install: not this one's countdown
      const watcher = watcherInfo(), offRefusal = approvalsOffRefusal(), phoneSt = PHONE ? PHONE.status() : null, badge = pushBadge(app);
      iconTrace(req, url, app, badge);
      return json(res, 200, {now: box.now, recent: box.recent, terminal: true, terminalLive: terminalReachable(app), desk: true, deskLive: terminalReachable(FRONT_DESK), aiLive: aiListening(aiStateOf()), aiState: aiStateOf(), aiText: aiText(aiStateOf()), aiSeenAt: aiSeenAt || Math.round(earSeenKept) || null, watcher, notices: stampNotices(noticesOf({aiState: aiStateOf(), watcher, approvalsOffRefusal: offRefusal, usage: phoneSt && phoneSt.usage, unapproved: unapproved(req)})), ...(req.appBoard ? {approved: actor(req) === "person"} : {}), asks: openAsks(), cards: openCards(), badge, push: !!apns.configured(), activity: activityState(), decisions: DECIDE_ADDR ? "tailnet" : "off", approvals: approvalsSetting(), ...(offRefusal ? {approvalsOffRefusal: true} : {}), ...(MAC_CONFIRM && !req.appBoard ? {macConfirm: true} : {}), ...(phoneSt && req.board ? {phone: phoneSt} : {}), ...(boardish(req) && compactStatus() ? {compact: compactStatus(), session: sessionStatus()} : {}), appBoard: BOARD_ON && !hostError(req), ...(DECIDE_ADDR ? {decideUrl: `http://${DECIDE_ADDR[1]}:${DECIDE_ADDR[2]}`} : {}), sessions: true, quota: quotaCompat(planUsageNow(), Date.now()), plan: planStatus(), transcribe: transcribeStatus(), awake: awake.status(), ...(deployMine && deployInMs ? {deployInMs} : {}), ...(deployMine && deployHold ? {deployHold: true} : {}),
        // `bridge` (to-do #3434): this bridge's own id, so two apps that each scanned its code know it is one Mac
        // to-do #1318: the paired phone, through the relay only (never a LAN or browser caller), asks where this bridge
        // listens on the LAN and its token (bridge/phonerelay.mjs lanUrls), so the app goes direct on the same Wi-Fi
        ...(req.phoneRpc && url.searchParams.get("lan") === "1" ? {bridge: bridgeId(STATE_DIR), lan: {urls: lanUrls({host: HOST, port: PORT, ifaces: os.networkInterfaces()}), token: TOKEN || ""}} : {})});
    } // terminal/sessions/quota: gates a client's Terminal UI, Compact button, usage line, and plan-quota chip
    if (req.method === "POST") {
      let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
      let app = appOrCliDefault(b && b.app);
      if (b && b.msg != null) { const row = terminalAll().msgs.find(x => x.id === +b.msg); if (!row) return json(res, 404, {error: {message: "no terminal row #" + b.msg + " (older than the last 200?)"}}); app = row.app; terminalRead(row.id); } // --msg n: the app comes from row n, so a status can't be tagged to the wrong one
      const box = statusSet(b && b.text, app);
      console.log(box.now ? `status [${appIdOf(app)}]: ${box.now.text.slice(0, 80)}` : "status cleared");
      return json(res, 200, {now: box.now, recent: box.recent});
    }
  }
  if (req.method === "POST" && url.pathname === "/v1/deploy") { // {inSec, hold?, app?}: an install relaunches the client app in inSec seconds (0 cancels); hold:true/false pauses/releases "Not now" — independent of inSec, so a {hold:true} alone doesn't need to also know the countdown; app names the one app it is for (absent: leaves it as it was)
    let b; try { b = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    if (b && typeof b.hold === "boolean") { deployHold = b.hold; deployHoldAt = b.hold ? Date.now() : 0; }
    const sec = Math.max(0, Math.min(120, +(b && b.inSec) || 0));
    deployUntil = sec ? Date.now() + sec * 1000 : 0;
    if (!sec && !deployHold) deployApp = null; // cancelled and not held: nothing is pending for anyone
    else if (b && typeof b.app === "string" && b.app) deployApp = appIdOf(b.app);
    else if (CLI_APP !== DEFAULT_APP && b && b.inSec != null) deployApp = CLI_APP; // the CLI named no app: the profile's own
    console.log((sec ? `deploy: ${deployApp || "every app"} relaunches in ${sec}s` : "deploy: cancelled") + (deployHold ? " (held — \"Not now\")" : ""));
    return json(res, 200, {inSec: sec, hold: deployHold});
  }
  if (req.method === "POST" && url.pathname === "/v1/backup") { // {key, doc, notes?, at}: an off-device copy of one item's own draft (deploy safeguards)
    let raw;
    try { raw = await readBodyCapped(req, BACKUP_MAX); }
    catch (err) { if (err.code === 413) return json(res, 413, {error: {message: "backup too big"}}); return json(res, 400, {error: {message: "upload broke off"}}); }
    let b; try { b = JSON.parse(raw); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    if (!b || !b.key || b.doc === undefined) return json(res, 400, {error: {message: "a backup needs key + doc"}});
    const dir = path.join(BACKUPS_DIR, backupKeyDir(b.key));
    fs.mkdirSync(dir, {recursive: true});
    const files = listBackupFiles(dir);
    const docStr = JSON.stringify(b.doc);
    if (files.length) {
      try { if (JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, files[files.length - 1]), "utf8")).doc) === docStr) return json(res, 200, {ok: true, skipped: true}); } // byte-identical to the newest backup: nothing to keep
      catch (err) { /* the newest backup is unreadable: write a fresh one rather than guess */ }
    }
    const at = typeof b.at === "number" ? b.at : Date.now();
    const file = new Date(at).toISOString().replace(/[:.]/g, "-") + ".json";
    fs.writeFileSync(path.join(dir, file), JSON.stringify({key: b.key, at, doc: b.doc, notes: b.notes || null}));
    pruneBackups(dir);
    return json(res, 200, {ok: true, file});
  }
  if (req.method === "GET" && url.pathname === "/v1/backups") { // ?key=… → [{file, at, bytes}], newest last
    const key = url.searchParams.get("key");
    if (!key) return json(res, 400, {error: {message: "backups need ?key="}});
    const dir = path.join(BACKUPS_DIR, backupKeyDir(key));
    const list = listBackupFiles(dir).map(f => {
      let at = null; try { at = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8")).at; } catch (err) { /* list it anyway */ }
      let bytes = 0; try { bytes = fs.statSync(path.join(dir, f)).size; } catch (err) { /* gone mid-list */ }
      return {file: f, at, bytes};
    });
    return json(res, 200, {backups: list});
  }
  const bfm = url.pathname.match(/^\/v1\/backups\/([^/]+)\/([^/]+)$/);
  if (req.method === "GET" && bfm) { // one backup's stored {key, at, doc, notes}
    const root = path.resolve(BACKUPS_DIR);
    const file = path.resolve(root, decodeURIComponent(bfm[1]), decodeURIComponent(bfm[2]));
    if (!file.startsWith(root + path.sep)) return json(res, 403, {error: {message: "bad path"}});
    let raw; try { raw = fs.readFileSync(file, "utf8"); } catch (err) { return json(res, 404, {error: {message: "no such backup"}}); }
    cors(res); res.writeHead(200, {"content-type": "application/json"}); return res.end(raw);
  }
  const tkPut = url.pathname.match(/^\/v1\/takes\/([^/]+)\/([^/]+)\/([^/]+)$/);
  if (req.method === "PUT" && tkPut) { // raw bytes → takes/<app>/<id>/<name>; streamed to <name>.part, renamed when complete
    let app, id, name;
    try { [app, id, name] = tkPut.slice(1).map(decodeURIComponent); } catch (err) { return json(res, 400, {error: {message: "bad path"}}); }
    if (![app, id].every(seg => TAKE_SEG.test(seg) && seg !== "." && seg !== "..") || !TAKE_NAMES.includes(name)) return json(res, 400, {error: {message: "bad app, id or name"}});
    const dir = path.join(TAKES_DIR, app, id), dest = path.join(dir, name), part = dest + ".part";
    fs.mkdirSync(dir, {recursive: true});
    const out = fs.createWriteStream(part);
    let n = 0, werr = null;
    out.on("error", err => { werr = err; });
    const drop = () => new Promise(done => { // unlink once the stream has closed (it may still be opening the file); answer only after, so no .part outlives the reply
      const rm = () => { try { fs.unlinkSync(part); } catch (err) { /* never created */ } done(); };
      if (out.closed) rm(); else { out.once("close", rm); out.destroy(); }
    });
    try {
      for await (const c of req) {
        n += c.length;
        if (n > TAKE_MAX) { await drop(); return json(res, 413, {error: {message: "take too big"}}); }
        if (werr) throw werr;
        if (!out.write(c)) await new Promise(r => out.once("drain", r));
      }
      await new Promise(r => out.end(r));
      if (werr) throw werr;
    } catch (err) { await drop(); return json(res, 400, {error: {message: "upload broke off"}}); }
    let have = -1; try { have = fs.statSync(dest).size; } catch (err) { /* a new file */ }
    if (have === n) { await drop(); return json(res, 200, {path: dest, skipped: true}); }
    if (have >= 0 && !TAKE_REPLACEABLE.includes(name)) { await drop(); return json(res, 409, {error: {message: "a different " + name + " is already stored"}}); }
    fs.renameSync(part, dest);
    console.log(`take ${app}/${id}/${name} (${n} bytes)`);
    return json(res, 200, {path: dest});
  }
  const tkList = url.pathname.match(/^\/v1\/takes\/([^/]+)$/);
  if (req.method === "GET" && tkList) { // diagnostics: what is stored for this app
    let app; try { app = decodeURIComponent(tkList[1]); } catch (err) { return json(res, 400, {error: {message: "bad path"}}); }
    if (!TAKE_SEG.test(app) || app === "." || app === "..") return json(res, 400, {error: {message: "bad app"}});
    const root = path.join(TAKES_DIR, app), takes = [];
    let ids = []; try { ids = fs.readdirSync(root).sort(); } catch (err) { /* none yet */ }
    for (const id of ids) {
      const files = [];
      try { for (const f of fs.readdirSync(path.join(root, id)).sort()) { try { files.push({name: f, bytes: fs.statSync(path.join(root, id, f)).size}); } catch (err) { /* gone mid-list */ } } } catch (err) { continue; }
      if (!files.length) continue; // a PUT that broke off or was too big left only its empty folder
      takes.push({id, files});
    }
    return json(res, 200, {takes});
  }
  if (req.method === "POST" && url.pathname === "/v1/images") { // raw PNG/JPEG bytes from the AI's --image → {id, w, h, bytes}; a note names the id
    const chunks = []; let n = 0;
    try { for await (const c of req) { n += c.length; if (n > SHOT_MAX) return json(res, 413, {error: {message: "image too big"}}); chunks.push(c); } }
    catch (err) { return json(res, 400, {error: {message: "upload broke off"}}); }
    try { const sent = Buffer.concat(chunks), r = imageStore(await packPng(sent), sent); console.log(`image ${r.id} ${r.w}x${r.h} (${r.bytes} bytes)`); return json(res, 200, r); }
    catch (err) { return json(res, 400, {error: {message: err.message}}); }
  }
  const imgm = req.method === "GET" && url.pathname.match(/^\/v1\/images\/([^/]+)$/);
  if (imgm) { // one stored picture; ids never change content, so a client may cache it for good
    const f = imageFile(decodeURIComponent(imgm[1]));
    if (!f) return json(res, 404, {error: {message: "no such image"}});
    return sendPicture(req, res, url, f);
  }
  const shotm = req.method === "GET" && url.pathname.match(/^\/v1\/shots\/([^/]+)$/);
  if (shotm) { // a screenshot a client sent (#1542), by its file name; names only, never paths
    let name = ""; try { name = decodeURIComponent(shotm[1]); } catch (err) { /* bad escape */ }
    const f = /^[\w-][\w.-]*\.(png|jpg)$/.test(name) ? path.join(SHOTS_DIR, name) : null;
    if (!f || !fs.existsSync(f)) return json(res, 404, {error: {message: "no such screenshot"}});
    return sendPicture(req, res, url, f);
  }
  if (req.method === "POST" && url.pathname === "/v1/file") { // story #277: any file's raw bytes → kept under <state>/files by a name of our own; {path, name, size, line}
    const name = url.searchParams.get("name") || "";
    if (boardish(req) && String(req.headers["content-type"] || "").trim().toLowerCase() !== FILE_TYPE) return json(res, 415, {error: {message: "the board sends a file as " + FILE_TYPE}});
    if (boardish(req) && boardFileOk.full()) return json(res, 429, {error: {message: `slow down: at most ${FILES_PER_MIN} files a minute`}});
    const chunks = []; let n = 0;
    // past the cap the rest is read and dropped (up to 4x the cap, then the connection is cut), so the sender hears the 413
    // instead of a reset mid-upload
    try { for await (const c of req) { n += c.length; if (n > 4 * FILE_MAX) break; if (n <= FILE_MAX) chunks.push(c); } }
    catch (err) { return json(res, 400, {error: {message: "upload broke off"}}); }
    if (n > FILE_MAX) return json(res, 413, {error: {message: "too big: a file is at most 10 MB"}});
    if (!n) return json(res, 400, {error: {message: "an empty file"}});
    if (boardish(req) && !boardFileOk()) return json(res, 429, {error: {message: `slow down: at most ${FILES_PER_MIN} files a minute`}});
    const r = keepFile(FILES_DIR, Buffer.concat(chunks), name);
    if (!r) return json(res, 503, {error: {message: "too many files at once: try again"}});
    console.log(`file ${r.path} (${r.size} bytes)`);
    return json(res, 200, r);
  }
  if (req.method === "POST" && url.pathname === "/v1/board/paths") { // story #277: files dropped from Finder → their absolute paths (the keyed board on this Mac only)
    if (!req.board) return json(res, 403, {error: {message: "only the board on the bridge's own Mac can ask for a dropped file's path", code: "not-local"}});
    let b; try { b = JSON.parse(await readBodyCapped(req, 64 * 1024)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    const ask = pathsAsk(b);
    if (ask.error) return json(res, 400, {error: {message: ask.error}});
    const r = await dropPaths(ask.files);
    if (r.finderError) console.log(`board paths: Finder's selection not read (${r.finderError.slice(0, 120)})`);
    return json(res, 200, {paths: r.paths, folders: r.folders, source: r.source, ...(r.finderError ? {finder: "refused"} : {})});
  }
  if (req.method === "POST" && url.pathname === "/v1/shot") { // raw PNG/JPEG bytes → a file Claude can Read; answers its path
    const max = boardish(req) ? BOARD_SHOT_MAX : SHOT_MAX; // the web board (docs/plans/2026-12-11-board-send-pictures.md): image/png or image/jpeg only, 10 MB, BOARD_SHOTS_PER_MIN a minute
    const tooMany = () => { refusedLog(`board picture refused (429): more than ${BOARD_SHOTS_PER_MIN} a minute`); return json(res, 429, {error: {message: `slow down: at most ${BOARD_SHOTS_PER_MIN} pictures a minute from the board`}}); };
    if (boardish(req)) { const why = boardShotType(req.headers["content-type"]); if (why) return json(res, why[0], {error: {message: why[1]}}); if (boardShotOk.full()) return tooMany(); } // 429 before a byte is read
    const chunks = []; let n = 0;
    try { for await (const c of req) { n += c.length; if (n > max) return json(res, 413, {error: {message: "screenshot too big"}}); chunks.push(c); } }
    catch (err) { return json(res, 400, {error: {message: "upload broke off"}}); }
    const buf = await packPng(Buffer.concat(chunks), {looseOnly: true}), png = buf[0] === 0x89 && buf[1] === 0x50, jpg = buf[0] === 0xFF && buf[1] === 0xD8;
    if (!png && !jpg) return json(res, 400, {error: {message: "not a PNG or JPEG"}});
    if (boardish(req) && !boardShotOk()) return tooMany(); // counted only now: a refused upload is not
    fs.mkdirSync(SHOTS_DIR, {recursive: true});
    const stem = new Date().toISOString().replace(/[:.]/g, "-"), ext = png ? ".png" : ".jpg";
    let file = null; // two uploads in one millisecond (several pictures at once) each keep their own file: -1, -2 … after the first
    for (let i = 0; i < 100 && !file; i++) { const f = path.join(SHOTS_DIR, stem + (i ? "-" + i : "") + ext); try { fs.writeFileSync(f, buf, {flag: "wx"}); file = f; } catch (err) { if (err.code !== "EEXIST") throw err; } }
    if (!file) return json(res, 503, {error: {message: "too many pictures at once: try again"}});
    console.log(`screenshot ${file} (${buf.length} bytes)`);
    return json(res, 200, {path: file});
  }
  const jm = url.pathname.match(/^\/v1\/jobs\/([\w.-]+)$/);
  if (jm) {
    const job = loadJob(jm[1]);
    if (!job) return json(res, 404, {error: {message: "no such job (older than the keep window, or never started here)"}});
    if (req.method === "GET") { const v = jobView(job); markFetched(job); return json(res, 200, v); }
    if (req.method === "DELETE") { if (job.status === "running" && job.child) { job.killed = true; try { job.child.kill("SIGKILL"); } catch (err) { /* gone */ } } return json(res, 200, {ok: true}); }
  }
  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    let body;
    try { body = JSON.parse(await wholeText(req)); } catch (err) { return json(res, 400, {error: {message: "bad JSON"}}); }
    if (body && body.effort != null && !EFFORTS.includes(body.effort)) return json(res, 400, {error: {message: "effort is low, medium or high"}});
    const id = String(req.headers["x-nr-job"] || "").replace(/[^\w.-]/g, "").slice(0, 64) || "job_" + crypto.randomUUID();
    const songKey = songKeyOf(req, body);
    let job = loadJob(id);
    if (!job) {
      const {route} = await listModels();
      // a request that names Claude while the helper is off is refused, not quietly sent to the first local model
      if (CLAUDE_MODE === "off" && /^claude-code(-|$)/.test(String(body.model || "")) && !route.get(body.model)) return json(res, 503, {error: {message: "Claude on your Mac is not switched on for apps yet. On the Mac, open Claude Code and say: Let Roundhouse answer my apps."}});
      const target = route.get(body.model) || route.get(MODEL_CLAUDE) || [...route.values()][0];
      if (!target) return json(res, 503, {error: {message: "no model reachable: start LM Studio / Ollama, or install Claude Code"}});
      job = newJob(id, body.model || (target.claude ? MODEL_CLAUDE : target.id));
      job.app = appIdOf(req.headers["x-nr-app"]);
      const deskRow = +req.headers["x-nr-desk"]; if (deskRow > 0) job.desk = deskRow; // the Front Desk queue row this one-off answers
      if (target.claude) runClaude(job, body, songKey, target.model, req.headers["x-nr-ctx-parts"]); else runUpstream(job, body, target);
    }
    // the paired phone's chat turn through the relay (to-do #349): its id at once, never the held-open answer (the relay
    // call would time out first); the app reads GET /v1/jobs/<id> through the relay until the job ends
    if (req.phoneRpc) return json(res, 202, {job: id, status: job.status});
    const cid = "chatcmpl-" + id;
    const finalMessage = () => job.result && job.result.tool_calls ? {role: "assistant", content: null, tool_calls: job.result.tool_calls} : {role: "assistant", content: job.text};
    if (!body.stream) {
      // computed when the response actually goes out (not when the
      // request came in) — a non-stream reply already waits for the job to
      // finish, and runClaude waits out any in-flight compact before it
      // even starts, so this reflects a compact this very turn triggered
      // or waited on, not just an earlier one.
      const done = () => { markFetched(job); json(res, 200, {id: cid, object: "chat.completion", created: Math.floor(Date.now() / 1000), model: job.model, choices: [{index: 0, message: finalMessage(), finish_reason: job.result && job.result.tool_calls ? "tool_calls" : "stop"}]}, epochHeader(songKey)); };
      if (job.status === "done") return done();
      if (job.status === "error") return json(res, 500, {error: {message: job.error}}, epochHeader(songKey));
      const sub = ev => { if (ev.type !== "end") return; if (job.status === "error") json(res, 500, {error: {message: job.error}}, epochHeader(songKey)); else done(); };
      job.subs.add(sub); req.on("close", () => job.subs.delete(sub));
      return;
    }
    cors(res);
    res.setHeader("x-nr-job", id);
    // a stream's headers go out before the turn (and any compact) finishes
    // — the best a streamed reply can carry is the epoch as of stream
    // START; a client sees a just-landed compact on its NEXT turn either way.
    const epoch = epochHeader(songKey);
    if (epoch) for (const k in epoch) res.setHeader(k, epoch[k]);
    res.writeHead(200, {"content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive"});
    const send = obj => { if (!res.writableEnded) res.write("data: " + JSON.stringify(obj) + "\n\n"); };
    const chunk = c => send({id: cid, object: "chat.completion.chunk", created: Math.floor(Date.now() / 1000), model: job.model, choices: [{index: 0, delta: c.delta, finish_reason: c.finish}]});
    const end = () => { if (res.writableEnded) return; if (job.status === "error") send({error: {message: job.error}}); markFetched(job); res.write("data: [DONE]\n\n"); res.end(); };
    if (job.chunks.length) for (const c of job.chunks) chunk(c); // attaching late (or a restart-loaded job): replay
    else if (job.status !== "running") { if (job.result && job.result.tool_calls) chunk({delta: {tool_calls: job.result.tool_calls.map((t, i) => ({index: i, ...t}))}, finish: "tool_calls"}); else chunk({delta: {content: job.text}, finish: "stop"}); }
    if (job.status !== "running") return end();
    const sub = ev => { if (ev.type === "chunk") chunk(ev.chunk); else end(); };
    job.subs.add(sub);
    req.on("close", () => job.subs.delete(sub)); // the client went away: the job goes on, fetched later
    return;
  }
  json(res, 404, {error: {message: "not found"}});
});

// The decision listener (#644): only POST /v1/asks/:id (and the Agents panel's POST /v1/agents/:id/action, #1586), only on the tailnet address (see approverError). Bound late and
// retried, because tailscaled's interface may come up after launchd starts the bridge at login.
// approverError proves the device, not the app (review 2026-12-03, F2): a web page on his iPad could post a text/plain
// "simple" request with no preflight. Browsers always send Origin on a cross-site POST (and Sec-Fetch-Site); the native
// apps' URLSession sends neither and always sets application/json (BridgeClient.request), which a browser cannot send
// without a preflight this listener answers 404. [status, message], or null for a request that may go on.
function decideBrowserError(req) {
  const site = req.headers["sec-fetch-site"];
  if (req.headers.origin != null || (site != null && site !== "none")) return [403, "decisions are taken only from the apps, never from a web page"];
  if (!/^application\/json\s*(;|$)/i.test(String(req.headers["content-type"] || "").trim())) return [415, "a decision must be sent as application/json"];
  return null;
}
let decideServer = null;
if (DECIDE_ADDR) {
  const [, dHost, dPort] = DECIDE_ADDR;
  decideServer = http.createServer((req, res) => {
    if (req.headers[APP_BOARD_HEADER] != null) { console.log(`decision refused (403): the board's requests are never decisions (${APP_BOARD_HEADER})`); return json(res, 403, {error: {message: "the board's requests are never decisions"}}); }
    if (req.method === "POST" && (/^\/v1\/asks\/[\w-]+$/.test(req.url) || /^\/v1\/agents\/[\w.:-]+\/action$/.test(req.url) || req.url === "/v1/app-key")) {
      const why = decideBrowserError(req);
      if (why) { console.log(`decision refused (${why[0]}): ${why[1]}`); return json(res, why[0], {error: {message: why[1]}}); }
      req.decideListener = true; return server.emit("request", req, res);
    }
    json(res, 404, {error: {message: "the decision listener takes only POST /v1/asks/:id, POST /v1/agents/:id/action and POST /v1/app-key"}});
  });
  const bindDecide = () => decideServer.listen(+dPort, dHost, () => console.log(`decisions: http://${dHost}:${dPort} (approver ${APPROVER || "UNSET"} from ${APPROVER_IPS.join(", ") || "NO DEVICE"}${WHOIS ? ", whois via " + WHOIS : ", no whois"})`));
  decideServer.on("error", err => { console.error(`decision listener ${dHost}:${dPort}: ${err.message}; retrying in 15 s`); setTimeout(bindDecide, 15000).unref(); });
  bindDecide();
} else if (!MAC_CONFIRM) console.log("decisions: OFF (set BRIDGE_DECIDE_ADDR=<tailnet ip>:<port>); every POST /v1/asks/:id is 403");
if (MAC_CONFIRM) console.log("decisions: the web board, an Allow only after the Mac's own confirmation dialog (--mac-confirm)" + (CONFIRM_RUNNER ? "; dialog runner " + CONFIRM_RUNNER + " (tests only)" : ""));
else if (opts.MAC_CONFIRM) console.log("decisions: --mac-confirm ignored: the web board is off");

if (PEER_HEADER) console.error(`WARNING: BRIDGE_TESTS_PEER_HEADER=${PEER_HEADER}: every caller's address (decisions, "this Mac", the board) comes from a header any client can send. Tests only: unset it.`);
server.listen(PORT, HOST, async () => {
  await addonsReady;
  // which checkout this bridge serves from: tools/built-files.mjs refuses to rewrite built files there (to-do #1510)
  try { writeJSON(path.join(STATE_DIR, "serving.json"), {checkout: fs.realpathSync(new URL("..", import.meta.url).pathname), pid: process.pid, at: new Date().toISOString()}); } catch (err) { console.error("serving.json: " + err.message); }
  todosStartupSweep();
  try { selfUpdateCheck(); } catch (err) { console.error("self-update check: " + err.message); } // to-do #1049: does this bridge run the merge it updated itself for?
  const {models} = await listModels();
  console.log(`${profile.label || "roundhouse"}: http://${HOST}:${PORT}` + (TOKEN ? (TOKEN_SCOPE === "remote" ? " (token required from other machines)" : " (token required)") : "") +
    `\n  web pages:   ${WEB === "open" ? "allowed (any origin)" : "refused" + (WEB_NOTE ? " (did not understand --web/BRIDGE_WEB " + WEB_NOTE.slice(0, 40) + ")" : "")}` +
    (PEER_HEADER ? `\n  WARNING:     BRIDGE_TESTS_PEER_HEADER is set (${PEER_HEADER}): callers can claim any address. Tests only.` : "") +
    `\n  board:       ${BOARD_ON ? `http://${HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST}:${PORT}/board/ (this Mac only; chat app ${BOARD_APP}; key ${BOARD_KEY_AT.how}${BOARD_KEY_AT.note ? ": " + BOARD_KEY_AT.note : ""})` : "off" + (BOARD_NOTE ? " (" + BOARD_NOTE + ")" : "")}` +
    `\n  claude code: ${claudeOk ? "yes (read-only, repo " + REPO + ")" : CLAUDE_MODE === "off" ? "off" + (CLAUDE_NOTE ? " (did not understand " + CLAUDE_NOTE + ")" : "") : "not installed"}` +
    `\n  profile:     ${claudeProfileText(claudeProfile({env: process.env, stateDir: STATE_DIR}))}` +
    `\n  upstreams:   ${(upstreams.length ? upstreams : AUTO_UPSTREAMS).map(u => u.name + "=" + u.url).join(", ")}${upstreams.length ? "" : " (auto: listed only while running)"}` +
    `\n  models now:  ${models.map(m => m.id).join(", ") || "(none reachable)"}` +
    `\n  jobs:        ${JOBS_DIR}, kept ${KEEP_MS / 3600000}h after fetch` +
    `\n  takes:       ${TAKES_DIR} (PUT /v1/takes/<app>/<id>/<name>, never pruned)` +
    addons.list().map(e => { try { const b = e.inst && typeof e.inst.banner === "function" && e.inst.banner(); return b ? `\n  ${(b[0] + ":").padEnd(12)} ${b[1]}` : ""; } catch { return ""; } }).join("") +
    `\n  sessions:    ${SESSIONS_FILE} (one Claude Code session per chat) · inbox: ${INBOX_FILE} (--say "text")`);
});
return server;
} // startBridge

// To-do #2010: run directly (`node bridge/server.mjs --say "text" --port N`), this file used to load as a library and
// exit 0 having sent nothing. Now a client command (--say, --done, --status...) runs as through any shim, with a
// neutral profile (no app's prompts; the bridge it talks to is --port/--host, else this profile's environment or
// bridge.json, else refused with exit 2). The server form (no command, or --serve) is refused, exit 2, naming the
// shim that starts one: a bridge started from here would have no profile of its own.
export const DIRECT_PROFILE = Object.freeze({label: "bridge CLI", stateDirName: ".roundhouse-bridge", sys: {}});
const runDirect = (() => { try { return !!process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)); } catch { return false; } })();
if (runDirect) {
  let spec = null;
  try { spec = cliParse(process.argv).spec; } catch { /* main prints the parse error with the usage line, exit 2 */ }
  if (spec && spec.serve) {
    console.error("bridge/server.mjs is the bridge's library: it starts no server by itself. Start one with node tools/bridge.mjs (the chat-only profile) or bin/roundhouse-claude; client commands (--say, --done, --status...) work here as there. Nothing was started.");
    process.exit(2);
  }
  main(process.argv, DIRECT_PROFILE);
}
