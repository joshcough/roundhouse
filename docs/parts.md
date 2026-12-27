# Write part — writers on the Mac (optional)

An app asks for takes of ONE part (a track, over some bars) and picks who writes them: the **note model** (the stock
Anticipatory Music Transformer, "music-medium-800k", run on the Mac — free) or **Claude** (Sonnet, Opus or Fable, a
one-shot child with no tools — uses the Claude plan). "Both" is two jobs, one per writer, so each has its own status,
error and cancel. The app validates every take the same way and lands it as an audition. Optional: a bridge without
the note model answers `installed: false` and the Claude writers still work; a bridge without Claude Code still runs
the note model.

Code: the Write part add-on (docs/add-ons.md), `bridge/addons/write-part/`: `addon.mjs` (routes, children, sweep), `note_model.py` (the note-model runner),
`install.sh` (the engine; `bridge/parts/install.sh` still runs it). Tests: `tests/parts.test.mjs` with `tests/helpers/fake-parts.mjs` (the runner)
and `tests/helpers/fake-claude-parts.mjs` (the CLI) — `npm test` needs no Python, no model and no Claude.

## Install (once, on the Mac)

On the Mac's board: **Settings > Add-ons > Write part > Install**. The button says the download size first (about
3 GB), then shows progress; Cancel stops it and a second Install goes on from where it stopped. The music app can
start the same install from its own Write part screen when it has the bridge's token (docs/add-ons.md, "Who may start
an install"). By hand, the same script:

```sh
bridge/parts/install.sh --link DIR # point at an existing setup (DIR/venv, DIR/anticipation, DIR/weights/...):
                                   # writes ~/.roundhouse-bridge/parts/engine.json, selftest
bridge/parts/install.sh            # or build venv + clone + weights under ~/.roundhouse-bridge/parts/ (~3 GB, network)
bridge/parts/install.sh --check    # python / torch / transformers, MPS, clone + weights; exit 1 with the fix
```

The bridge can run the same install as a background job with progress (`POST /v1/addons/write-part/install`,
docs/add-ons.md "Installing"); `--update` and `--remove` are the job's other two flags.

`engine.json` is `{py, repo, weights}`; the bridge reads it on each use (no restart needed to be seen, though the
banner line is written at startup). `BRIDGE_STATE_DIR` moves the state dir for install.sh. Tested versions:
python 3.13.1, torch 2.15.0, transformers 4.57.6, MPS.

## Routes (all need `x-nr-app`; 400 without)

| route | does |
|---|---|
| `GET /v1/parts` | `{installed, claude, writers: ["amt","claude-sonnet","claude-opus","claude-fable"], can: ["drums","loudness","settings","decides","feedback","vary"], running: [{id, writer, name, pct}]}` |
| `POST /v1/parts/<id>` | body = the request (below), ≤ 256 KB. Starts ONE job for ONE writer → `200 {id, status: "running"}`. An id is used once (409). |
| `GET /v1/parts/<id>[?wait=N]` | the job view (below) with the finished takes inline; `wait` ≤ 30 s long-polls the next change |
| `DELETE /v1/parts/<id>` | cancel: SIGTERM the process group, SIGKILL after 5 s → `{ok, status}` |
| `POST /v1/parts/<id>/kept` | `{take: n \| 0}` (0 = none kept) → writes `kept: true/false` on each take in `job.json`; only on a `done` job (else 409) |

`<id>` = `yyyymmdd-hhmmss-xxxx` (lower-case). Also: `GET /v1/jobs` carries `parts: <installed>`.

**Through the relay** (to-do #443): every route above goes through the relay too, with the same auth as the direct
road (the token; no approval key). A start's JSON goes in pieces, up to the same 256 KB
(`bridge/phonerelay.mjs` `RPC_WRITE_PART_MAX`); `?wait=` is capped at 10 s there (the relay's loopback call gives up
at 15 s). The lists: `bridge/board.mjs` `APP_NATIVE_RELAY_ROUTES` / `APP_NATIVE_RELAY_ID_ROUTES`, their copies in
`board/src/Bridge/AppRelay.js` (a web app) and `swift/Sources/BridgeChat/NativeRelay.swift`, all held to
`tests/fixtures/parity/app-native-routes.json`.

### Request (the same for every writer)

```json
{"writer": "amt", "takes": 1, "seed": 0, "name": "triangle, bars 5 through 12", "song": "Prelude", "system": "nes",
 "span": {"start": 7.742, "end": 23.226, "bars": 8}, "barStarts": [0, 1.935, …, <window end>],
 "target": {"index": 1, "lo": 21, "hi": 96},
 "tracks": [{"name": "pulse1", "chip": "pulse", "voice": "square", "drums": false, "notes": [[0.0, 0.24, 69]]}, …],
 "text": "…only for claude-* writers…", "hint": "bass"}
```

Times are seconds from the window's start (the app reads them through the song's tempo map). `cleanRequest` keeps:
`writer` in the list; `takes` 1–3 (clamped); `seed` uint32 (0 = random); `name`/`hint` ≤ 120 chars, `song` (the song's title, for the Agents row) ≤ 80, control
characters stripped; `system` in `nes|gb|snes|other` (else `other`); 1–32 tracks; ≤ 4,000 notes in all, each
`[t, d, p]` with `0 ≤ t ≤ 100`, `0 < d ≤ 100`, `0 ≤ p ≤ 127`; `0 ≤ span.start < span.end ≤ 95`, `end − start ≤ 60`;
`target.index` a track that is not drums (a Claude writer may take a drum track, below), `lo ≤ hi`; `text` required and ≤ 60,000 chars for Claude writers, dropped
for the note model. A bad body is `400 {error: {message: "bad request: <field> (…)"}, field}`. The cleaned request
is stored as `<id>/request.json` (the user's notes, on this Mac only).

### Job (`~/.roundhouse-bridge/parts/<id>/job.json`; the GET view = this minus pid/pgid/stderr)

```json
{"id": "20261204-141502-k3fa", "app": "music", "writer": "amt", "name": "triangle, bars 5 through 12",
 "status": "running", "stage": "write", "take": 1, "takes": 1, "bar": 3, "bars": 8, "notes": 22, "pct": 0.31,
 "started": 1796393702000, "ended": null, "error": null,
 "done": [{"n": 1, "seed": 1001, "secs": 41.2, "notes": [[7.74, 0.24, 45], …], "kept": null}]}
```

`status`: `running | done | error | cancelled`. `stage`: `load | write | done`. A take appears in `done` the moment it
is written. Claude writers: `notes` holds `{bar, beat, dur_beats, pitch}` objects (nothing else — see below);
`bar/bars/notes/pct` are null; a take also carries `usage {in, out, cacheRead, cacheWrite}` (tokens).

## Limits, timeouts, error texts (exact strings; the apps show them as they come)

- One note-model job at a time: `409 {error: {message: "the note model is writing another part: <name>; about <N> s
  left"}, running: <id>}`. While another heavy job the server names runs (`createParts({busyOther})`; none by
  default): `409 "the Mac is running another heavy job — the note model waits for it"` (one torch process on the
  Mac). Claude takes run beside either.
- Claude: at most two jobs at once; a third is `409 "two Claude takes are already being written"`.
- Timeouts: note model `takes × 240 s` → `"the note model took longer than <N> min — try fewer bars"`; Claude per take
  120 s (Opus, Fable 180 s) → `"Claude <Model> took longer than <N> min"`. A group SIGKILL either way.
- `503 {install: true}`: `"note model not installed — run bridge/parts/install.sh on the Mac"` (Claude still works).
- `503`: `"Claude Code isn't available on the Mac — the note model still works"` (no CLI, or `--no-claude`).
- A Claude reply with no usable notes: one silent retry of the same prompt, then `"Claude <Model> did not answer with
  notes"`. A failed CLI run (non-zero exit, or `is_error` with any exit): its `is_error` result as it came (a
  usage-limit line passes through, no retry — never swapped for another model, the writer's label is the vote), else
  its last 6 stderr lines, else `"Claude exited <code>"` (the model's own words are never shown as an error).
- The answering models (`modelUsage` keys) must include the family asked for, else `"Claude <Model> was asked, but
  <models> answered"` and nothing is stored (a small helper model beside it is fine).
- The runner died: its last 6 stderr lines (tqdm bars are not kept), else `"the note model exited <code>"`.
- Bridge restarted mid-job: `"bridge restarted"`. Startup kills the recorded process group only while its leader's
  command line is still this job's (`ps`: the job id, or a Claude writer's own flags) — after a reboot the pgid may be
  someone else's.
- Sweep: job folders older than 7 days, hourly; a running job never.

Knobs (env, for tests and tuning): `BRIDGE_PARTS_DIR`, `BRIDGE_PARTS_PY` (`node` = the test's node), 
`BRIDGE_PARTS_SCRIPT`, `BRIDGE_PARTS_NO_TASKPOLICY`, `BRIDGE_PARTS_TAKE_MS` (per note-model take),
`BRIDGE_PARTS_CLAUDE_MS` (per Claude take, every model).

## The Agents row

Every job gets an Agents-panel row `part-<id>`, applied in process (the same events `--agent-progress` posts):
`start` with a plain-words label (`partRowLabel`): "Free note model writing a triangle part, bars 9
through 16 (Prelude)" / "Claude Sonnet writing …" — from `writer`, `name` ("<track>, bars …") and `song`; the job's
`label` and `/v1/parts` `running[].label` carry it too. The note model adds `progress` once per bar (`unit: "bars"` → "3 of 8 bars · last: <name>"), and at the
end `done` with `done | stopped | failed` (a failure first sets the row's status to the error's last line — a
traceback's own error), so no row
reads Working after a cancel, error or timeout. A failed row write never fails a job.

## The Claude writer

One child per take, never a session, never a tool:

```
claude -p --model <sonnet|opus|fable> --output-format json --tools "" --safe-mode --no-session-persistence
       --settings '{"autoMemoryEnabled":false}' --strict-mcp-config --mcp-config '{"mcpServers":{}}'
       --disable-slash-commands --json-schema '<notes schema>' --system-prompt '<WRITER_SYS>'
```

env = the bridge's `childEnv()` (`NR_BRIDGE_CHILD=1`: the hooks skip it) + `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1`; cwd =
the job's own folder; the prompt (the request's `text`) on stdin, then stdin closed (never a positional: `--tools` is
variadic). `--safe-mode` drops CLAUDE.md, hooks, skills and MCP but keeps the login; never `--bare` (no login).
`--no-session-persistence`: no transcript of the notes under `~/.claude/projects` (checked: none written). Take 2 and
3 append "Write a different take from these: <the earlier takes' notes>".

The system prompt: the library's default (`WRITER_SYS` in addon.mjs, app-neutral words: "name no key, time signature,
harmony, scale or other theory term") unless the app's bridge profile sets `sys.part`, which replaces it — an app
with stricter wording puts it there.

**Where the answer sits** (measured 2026-12-04, Claude Code on this Mac, one real Sonnet call through a test bridge):
with `--json-schema` and `--output-format json` the notes arrive in **`structured_output`**; `result` is empty. The
bridge reads `structured_output` and falls back to the first JSON object in `result`. Each note keeps exactly
`bar` (integer), `beat`, `dur_beats` (numbers) and `pitch` (`C3`, `F#4`, `Bb2`); a note with any other shape is
dropped, and anything else in the answer — a key, a chord, words — never reaches `job.json` (enforced on the Mac).

Measured: an 8-bar triangle part with the other three parts as text (~4,000 characters): **Sonnet 18–19 s per take,
71 notes**; about 3,200 output tokens and ~4,700 input tokens (mostly cache write on the first call, part cache read on
the second).

### Drums, loudness and settings

Optional, for the Claude writers only. An app reads `can` from `GET /v1/parts` first: a bridge without `can` is older and answers a
drum target with a 400. A request with none of these gets the prompt, the shape and the four fields described above, unchanged.

- **A drum track as `target`**: the writer answers with a drum's name per hit (`DRUMS` in addon.mjs: kick, snare, closed hat, ...) and no
  `dur_beats`; at most 1,200 hits. The system prompt is `DRUMS_SYS` (an app's own `sys.part` is for pitched parts).
- **`loudness: true`**: each note also has `vel`, 1 to 127. A note without one comes back without; the app then sets its own.
- **`settings: ["Busy 5 of 5: ...", ...]`** (1 to 24 lines, 300 characters each): what the person chose, in plain words. The bridge puts them
  after `text` as requirements, not suggestions (`SETTINGS_HEAD`).
- **`decides: true`**: the person leaves the how to the writer; one line says so and no setting is sent. Beside `settings` it is a 400. Where to
  write stays in `text`, and the app enforces it when the take comes back.

A take has twice the time limit then (Opus: 6 minutes), since a busy drum part is several times the answer of a bass line.

### Words about a take, and a variation

Optional, for the Claude writers only (`can` has `feedback` and `vary`); the note model gets a 400 for them. Nothing here is ever cut: over a
limit is a 400.

- **`earlier: [{"n": 2, "notes": "5|1 kick 112, 2 snare 100", "said": "too busy, leave room on beat 4"}, ...]`** (1 to 16, oldest first; `said` at most
  1,000 characters; 60,000 in all): the takes so far as text rows in the app's own format, each with what the person said about it, or without; `n` = the number the person sees.
  `notes` may be empty (left out for room). They come last in the prompt, with the rule: start from the take the words are about, do what they
  ask, keep the rest; the words win over a setting they clash with, the other settings still hold. No words at all: a different take from these.
- **`vary: {"notes": "...", "keep": ["Keep the rhythm: ..."]}`** (notes at most 20,000 characters, 1 to 4 lines of what to keep): the notes that
  are in the bars now, to be varied and not replaced by a new part.

Both double the time limit, as above.

## The note model — `bridge/addons/write-part/note_model.py`

`<py> -I note_model.py --request <id>/request.json --out <id>/ --json` under `taskpolicy -c utility`, env minimal (PATH,
HOME, TMPDIR, LANG, `HF_HUB_OFFLINE=1`, `PYTORCH_ENABLE_MPS_FALLBACK=1`, `OMP_NUM_THREADS=4`, `NR_PARTS_REPO`,
`NR_PARTS_WEIGHTS` from `engine.json`). One process per job; the takes of a job run in it (load is ~0.5 s once the
weights are cached). Stdout: `{"stage":"load"}`, `{"stage":"write","take","takes","bar","bars","notes","pct"}` per
written note, `{"take":k,"file":"take-k.json","notes":c,"secs":s}` per take, `{"done":true}`.

The recipe is a measured infill: eager attention (SDPA is
wrong for this checkpoint); the kept parts are controls only, the history holds only the part being written; the
stock instrument filter is replaced by a mask allowing only the target's instrument AND its `[lo, hi]` range. The
target's own notes inside the span are not shown (a rewrite); its notes after the span are kept as inputs, which the
sampler turns into anticipated controls. The model tells parts apart only by GM program, so each track gets one:
`nes` pulse → 80 / 81, triangle → 38, noise/dpcm → drums; `gb` pulse → 80 / 81, wave → 38, noise → drums; a sampled
voice → its GM number; else median pitch < 48 → 33, else the next unused of `[80, 81, 73, 48, 0, 24, 60, 11, 68, 19]`
(a stand-in for telling parts apart, not a claim about the song).

A runaway guard stops a take past `max(64, 24 × bars)` notes (a stuck sampler, not a part); the take reports none.

### Measured 2026-12-04 (M1 Max, MPS, `taskpolicy -c utility`, seed 1000)

| case | notes | s per take | wall |
|---|---|---|---|
| an NES triangle part, bars 5–12, earlier bars + later bars kept (the default) | 60 (range 44–68, no stacked notes) | 36.4 (41.5 via the bridge) | 40 s |
| the same without the later bars | 72 (range 44–70) | 41.6 | 45 s |
| a SNES voice, bars 5–12 | 91 (range 30–57) | 64.0 | 67 s |
| **the triangle part with no notes at all (empty history)** | **0** (both tries) | 9.5 | 18 s |
| selftest (toy, 4 bars) | 18 | 4.2 | 13 s |

Keeping the later bars gave a take in the expected ballpark with no chain of rests (largest gap 1.17 s, under a bar),
so it stays the default (`--no-future` turns it off).

**Empty history** — "write a bass" on an empty track — comes back with nothing: with no notes of the part before
the span the model continues the pad RESTs and never writes the part. The runner retries once at `top_p 1.0`
(still empty) and reports `notes: []`; the app shows "Note model: nothing usable came back". Tried and rejected
(2026-12-04): masking the REST token on the retry made the model stack 120+ notes on one instant (stopped by hand; the
runaway guard now ends that). No invented seed notes. The Claude writer has no such limit, so Both still lands a take.
