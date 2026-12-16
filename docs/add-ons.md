# Add-ons

An add-on is an optional bridge feature that lives in its own folder: its code, its routes, its settings and (when it
needs one) its download. The bridge finds add-ons at start, loads each into its own process, and lists them at
`GET /v1/addons`. A broken add-on never stops the bridge: it is listed with state `error` and the reason.

The code is `bridge/addons.mjs` (the loader) and `bridge/addon-jobs.mjs` (installs); the tests are
`tests/addons.test.mjs`, `tests/addons-bridge.test.mjs` and `tests/addons-install.test.mjs`, with the fixture add-on
`tests/fixtures/addons/echo/` and its installer `tests/helpers/fake-addon-install.mjs`.

## The folder

Two files: `addon.json` (the manifest) and `addon.mjs` (the code).

### `addon.json`

```json
{"id": "echo", "name": "Echo", "about": "Answers what it was sent.", "version": "1.0.0", "api": 1,
 "routes": ["/v1/echo"],
 "dataDir": "addons/echo",
 "download": {"bytes": 1000, "words": "one small file"},
 "installVersion": "1",
 "install": ["install.sh", "--json"], "update": ["install.sh", "--json", "--update"],
 "uninstall": ["install.sh", "--json", "--remove"], "check": ["install.sh", "--check"],
 "settings": [{"key": "loud", "label": "Answer in capitals", "help": "…", "type": "bool"}]}
```

| Field | Meaning |
|---|---|
| `id` | Lower-case letters, digits and dashes, 2 to 31 characters, a letter first. |
| `name`, `about`, `version` | What the board shows. |
| `api` | The add-on API it was written for. This page is API 1. A higher number than the bridge knows is state `error` ("needs a newer Roundhouse"). |
| `routes` | The path prefixes it answers, each `/v1/<name>`: the prefix itself and everything under it. A prefix the bridge itself answers, or that another add-on owns, is refused. |
| `dataDir` | Its folder under the bridge's state folder. Default `addons/<id>`. `dataDirEnv` may name a `BRIDGE_*` variable that moves it. |
| `download` | `{bytes, words}`: how much an install downloads, and what, in a few words. An install is refused while the Mac has less free disk than `bytes`. |
| `install`, `update`, `uninstall`, `check` | Each a script in the add-on's own folder (a plain file name, no path) and its flags. Never a shell string. |
| `installVersion` | Change it when a new install is needed (a model revision or a package pin moved): an add-on installed at another value shows state `update`. |
| `hosts` | Optional: the code hosts it works with, `["github"]`, `["gitlab"]` or both (docs/setup.md "Code host"). On a bridge whose code host it does not name it is not listed, cannot be changed, and its routes answer 503. Left out: every host. |
| `settings` | A list of `{key, label, help, type, default, choices, env}`. `type` is `bool`, `seconds` or `choice` (one of `choices`). `env` names a `BRIDGE_*` variable: when the bridge's launch agent sets it, it wins and the board shows the setting locked. |

### `addon.mjs`

```js
export default function create(ctx) { return {handle, status}; }
```

`ctx` is what the bridge hands the add-on:

| Field | Meaning |
|---|---|
| `api`, `id` | The bridge's add-on API number, and this add-on's id. |
| `dir`, `dataDir` | Its code folder, and its data folder (not created for it). |
| `settings()` | Its settings now, `{key: value}`. Call it when a value is needed: a change on the board applies at once. |
| `log(text)` | One line in the bridge's log, with the id in front. |
| `json(res, code, body)` | Answer a request as JSON, with the bridge's own headers. |
| `claude` | `{bin, ok(), childEnv()}`: the Claude Code program, whether it works, and the environment a child of the bridge must run with. |
| `agentEvent(body)` | Add or change a row on the board's Work view, as a hook's agent event does. |
| `heavy` | `{busy(), claim(label)}`: one slot for heavy work on the Mac, shared by every add-on. `claim` answers a function that releases it, or null while something else holds it. |
| `sys` | The host profile's text for this add-on (`profile.sys.<id>`), if any. |
| `appId(app)` | The bridge's own spelling of an app id. |
| `terminal` | `{row(id), mark(id, patch), read(id)}`: one row of the terminal (a message from an app), for an add-on that takes a row itself. |
| `notes` | `{add(text, from, app, extra)}`: a note to an app's chat. → the note. |

What `create` returns:

| Function | Meaning |
|---|---|
| `handle(req, res, url, {json, waitMax})` | Required. Answers a request under one of its routes; resolves `true` when it answered. The bridge has already checked its token. A throw is answered as 500. |
| `status()` | Required, cheap (called per request). `{installed, assets: [{id, label, path, present}], extra}`. |
| `startupCleanup()`, `sweep()`, `stop(why)` | Optional: once at start, once an hour, and when the bridge exits or the add-on is turned off. |
| `banner()` | Optional: `[label, text]`, one line of the bridge's startup text. |
| `chatKind(key)`, `routeVerdict(row)` | Optional: see "Chats". |

## Chats

Two optional functions let an add-on say how an app's chats run. Both are asked only of an add-on that is loaded and
on; a throw is one log line. With no such add-on every chat runs the same way and the helper has its own verdicts only.

- `chatKind(key)` → `{lean: true, sys}` or nothing. `key` is the chat's key (the request's `x-nr-song` header). A
  **lean** chat's Claude runs without the Mac's coding setup (`--safe-mode`, no auto-memory), and a new one starts at
  the newest note instead of the backlog. `sys`, when given, replaces the profile's `sys.read` in that chat. The first
  add-on that claims a key decides.
- `routeVerdict(row)` → `{head, sys, run(row)}` or nothing. The read-only helper that judges a message from an app
  (answer it, or leave it to the main Claude) is offered one more verdict for this row: `sys` is added to its
  instructions, and when it replies with exactly `head` (capitals; not `ANSWER` or `NEEDS_AI`) the bridge calls
  `run(row)`. `run` does the work (`ctx.terminal`, `ctx.notes`) and returns the line the watcher shows, or nothing to
  leave the row to the main Claude.

`tests/fixtures/addons-chat/doc-chat/` is a whole one: document chats are lean, and a message about the open document
is handed to that document's chat in the app (a note of kind `chat`, which the BridgeChat client runs there). What is
one app's own (which keys, which apps, the words of the context line and of the verdict) is its `config.json`.

## On the board

**Settings > Add-ons** (`board/src/Component/AddonsSettings.purs`), its own tab between Watchers and Advanced. One card per add-on:

```
Write part                                   ○ Not installed
Writes one part of a piece of music on your Mac, with a note model or Claude.
Not installed yet.
[ Download and install ]
Downloads about 3 GB to your Mac.
› Details
```

- The badge is the add-on's one state, a word with its colour: Not installed, Installing, On, Update ready, Off,
  Problem.
- Not installed: no switch yet, only Download and install with the download's size under it.
- Installed: "Installed · 3.1 GB on your Mac", its On switch, and its settings while it is on.
- Details (a fold): where it comes from and its version, what an install fetches, each part ("Downloaded, 2.3 GB", "Not downloaded"; "Already on your Mac" before the install), Check it
  works and Remove downloads (it asks once; the add-on's own data stays). Update (only in state `update`) stays outside.
- Installing: a progress bar, the step's words and Cancel. The board asks `GET /v1/addons` again every 2 s, only while
  a job runs.
- A job that failed: its last line in the error colour, "Show log", and Install again.
- One of its settings that the launch agent's env var sets is shown locked.
- On the app's board the section is read-only, with the same live progress: "Install add-ons on the Mac's own board."

The board draws the bridge's state and offers the bridge's `actions`; it decides nothing itself.
`tests/contract/addons.json` (one served page per state, made by `tests/addons-install.test.mjs`) is decoded by the
board's spec, so the two cannot drift.

## Where things live

| What | Where |
|---|---|
| Built-in add-ons | `bridge/addons/<id>/`. Today: Dictation, `bridge/addons/dictation/` (docs/transcribe.md), and Write part, `bridge/addons/write-part/` (docs/parts.md). |
| This Mac's own add-ons | `<state>/local-addons/<id>/`: found at start like the built-in ones, never part of the checkout. |
| Which are on, and their settings | `<state>/addons.json` (mode 0600): `{"addons": {"echo": {"on": true, "settings": {"loud": true}}}}` |
| An add-on's own data, its downloads, `install.log`, `installed.json` | `<state>/<dataDir>/` |
| The running job, each add-on's last result, the measured sizes | `<state>/addons-state.json` |

`BRIDGE_ADDONS_DIRS` (folders of add-on folders, `:` between them) adds more places to look; the tests load their
fixture this way. Each add-on folder outside the checkout must be an absolute path to a real folder that belongs to the
bridge's user and that nobody else can write. A later add-on with the id of an earlier one replaces it.

Code is read once, at start: a change to an add-on's code needs a bridge restart. Turning one on or off, and its
settings, apply at once.

## States

`ready` · `not-installed` · `installing` (any job is running) · `update` (installed at an older `installVersion`) ·
`off` · `error`.

While an add-on is `off` or `error`, its routes answer
`503 {"error": {"message": "<name> is not loaded on the Mac (Settings > Add-ons)"}, "install": true}`.

## Routes

| Route | Who | Does |
|---|---|---|
| `GET /v1/addons` | any caller the bridge lets in | `{editable, addons: [{id, name, about, version, source, state, on, loaded, routes, download, assets, bytes, freeBytes, settings, actions, error}]}` |
| `POST /v1/addons/<id>` `{on, <setting>: value}` | the Mac's own board, or a program on the Mac | One change, checked against the manifest. `null` puts a setting back to its default. |

| `POST /v1/addons/<id>/install` | the Mac's own board, a program on the Mac, or a device that carries the bridge's token | Starts the install → `{job, addon}`. 409 while any add-on job runs, or when the disk is too full. |
| `POST /v1/addons/<id>/update`, `…/uninstall`, `…/check` | the Mac's own board, or a program on the Mac | Starts that job. `uninstall` with `{"data": true}` also removes the add-on's own data. |
| `DELETE /v1/addons/<id>/job` (or `POST /v1/addons/<id>/cancel`) | the Mac's own board, or a program on the Mac | Cancels the running job. |

`GET /v1/jobs` also carries `addons: {"<id>": "<state>"}`.

Each add-on in the list has `actions`: what this caller may start now (`install`, `update`, `check`, `uninstall`,
`cancel`). While a job runs it has `job: {action, status, step, pct, started}`; after one,
`last: {action, status, error, ended, log}` (`status` is `done`, `error` or `cancelled`; `log` is the last lines).
`bytes` and each asset's `bytes` are measured on disk (again after a job, and at most every 10 minutes).

### Who may start an install

An install downloads gigabytes and runs a script, so starting one is narrow:

- the Mac's own board (Settings > Add-ons) and programs on the Mac: every action;
- a device that carries the bridge's token (an app set up with this bridge's address and token): `install` only, and
  only when the bridge has a token. Its list shows `actions: ["install"]` for an add-on that is not installed. An app
  can so offer "not installed (3 GB) · Install" where the feature is used;
- never the app's board, never through the relay, never a web page without the token.

One job runs at a time on the Mac, whoever started it.

## Installing

The bridge runs the manifest's script from the add-on's folder as a background job:

- Its own process group, under `taskpolicy -c utility` (it gives way to whoever is at the Mac), with a small environment: `PATH`, `HOME`, `BRIDGE_STATE_DIR`,
  `ADDON_DATA_DIR` (the add-on's data folder), `ADDON_ID`, and the manifest's `dataDirEnv` variable. Never the token.
- Progress is one line per step on stdout: `ADDON {"step": "Downloading the note model", "pct": 0.42}`. The last such
  line is `ADDON {"done": true}` or `ADDON {"error": "…"}`. With no last line, the exit code decides.
- All output goes to `<state>/<dataDir>/install.log` (mode 0600, its last 256 KB kept).
- The job is a row on the board's Work view: "Installing Write part: downloading the note model, 42%".
- No time limit, but no output for 15 minutes ends it as an error. A bridge restart ends it as "interrupted: press
  Install again". An installer should skip what is already there, so the second run goes on from where the first stopped.
- When it ends, `status()` is asked again: no bridge restart after an install.
- After a good install or update the bridge writes `<state>/<dataDir>/installed.json` (`{installVersion, at}`); a good
  uninstall removes it.
- Cancel: SIGTERM to the group, SIGKILL 5 s later.

The two built-in installers (`bridge/addons/dictation/install.sh`, `bridge/addons/write-part/install.sh`) take `--json`
for this, plus `--update` and `--remove` (`--data` with it also deletes the add-on's own data). Without `--json` they
behave as a hand-run script, so `bridge/transcribe/install.sh` and `bridge/parts/install.sh` still work.
