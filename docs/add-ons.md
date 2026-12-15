# Add-ons

An add-on is an optional bridge feature that lives in its own folder: its code, its routes, its settings and (when it
needs one) its download. The bridge finds add-ons at start, loads each into its own process, and lists them at
`GET /v1/addons`. A broken add-on never stops the bridge: it is listed with state `error` and the reason.

The code is `bridge/addons.mjs`; the tests are `tests/addons.test.mjs` and `tests/addons-bridge.test.mjs`, with the
fixture add-on `tests/fixtures/addons/echo/`.

## The folder

Two files: `addon.json` (the manifest) and `addon.mjs` (the code).

### `addon.json`

```json
{"id": "echo", "name": "Echo", "about": "Answers what it was sent.", "version": "1.0.0", "api": 1,
 "routes": ["/v1/echo"],
 "dataDir": "addons/echo",
 "download": {"bytes": 1000, "words": "one small file"},
 "settings": [{"key": "loud", "label": "Answer in capitals", "help": "…", "type": "bool"}]}
```

| Field | Meaning |
|---|---|
| `id` | Lower-case letters, digits and dashes, 2 to 31 characters, a letter first. |
| `name`, `about`, `version` | What the board shows. |
| `api` | The add-on API it was written for. This page is API 1. A higher number than the bridge knows is state `error` ("needs a newer Roundhouse"). |
| `routes` | The path prefixes it answers, each `/v1/<name>`: the prefix itself and everything under it. A prefix the bridge itself answers, or that another add-on owns, is refused. |
| `dataDir` | Its folder under the bridge's state folder. Default `addons/<id>`. `dataDirEnv` may name a `BRIDGE_*` variable that moves it. |
| `download` | `{bytes, words}`: how much an install downloads, and what, in a few words. |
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

What `create` returns:

| Function | Meaning |
|---|---|
| `handle(req, res, url, {json, waitMax})` | Required. Answers a request under one of its routes; resolves `true` when it answered. The bridge has already checked its token. A throw is answered as 500. |
| `status()` | Required, cheap (called per request). `{installed, assets: [{id, label, path, present}], extra}`. |
| `startupCleanup()`, `sweep()`, `stop(why)` | Optional: once at start, once an hour, and when the bridge exits or the add-on is turned off. |
| `banner()` | Optional: `[label, text]`, one line of the bridge's startup text. |

## Where things live

| What | Where |
|---|---|
| Built-in add-ons | `bridge/addons/<id>/`. Today: Dictation, `bridge/addons/dictation/` (docs/transcribe.md), and Write part, `bridge/addons/write-part/` (docs/parts.md). |
| Which are on, and their settings | `<state>/addons.json` (mode 0600): `{"addons": {"echo": {"on": true, "settings": {"loud": true}}}}` |
| An add-on's own data | `<state>/<dataDir>/` |

`BRIDGE_ADDONS_DIRS` (folders of add-on folders, `:` between them) adds more places to look; the tests load their
fixture this way. Each such folder must be an absolute path to a real folder that belongs to the bridge's user and that
nobody else can write. A later add-on with the id of an earlier one replaces it.

Code is read once, at start: a change to an add-on's code needs a bridge restart. Turning one on or off, and its
settings, apply at once.

## States

`ready` · `not-installed` · `off` · `error`.

While an add-on is `off` or `error`, its routes answer
`503 {"error": {"message": "<name> is not loaded on the Mac (Settings > Add-ons)"}, "install": true}`.

## Routes

| Route | Who | Does |
|---|---|---|
| `GET /v1/addons` | any caller the bridge lets in | `{editable, addons: [{id, name, about, version, source, state, on, loaded, routes, download, assets, bytes, freeBytes, settings, actions, error}]}` |
| `POST /v1/addons/<id>` `{on, <setting>: value}` | the Mac's own board, or a program on the Mac | One change, checked against the manifest. `null` puts a setting back to its default. |

`GET /v1/jobs` also carries `addons: {"<id>": "<state>"}`.
