# Dictation on the Mac — `POST /v1/transcribe`

An app records the dictation it already taps, uploads the clip when the user stops, and gets Whisper's text back.
This replaces Apple's on-device text. The engine is whisper.cpp's `whisper-server` with `ggml-large-v3-turbo` and
Silero voice detection, running on the Mac that runs the bridge. Code: `bridge/addons/dictation/` (an add-on: docs/add-ons.md).

**Privacy:** the voice goes only to your own Mac, over the same tailnet/token gate as every other bridge route.
Nothing is sent anywhere else. Clips are not kept unless you turn that on (see below).

## Which devices use it (#723)

Every app's Speak button follows one rule, in the shared code (`DictationRefiner`, Roundhouse's `swift/` BridgeChat):

- **iPhone or iPad:** the clip goes to the Mac only when he picked "then your Mac" and the bridge has this add-on (and the
  host does not set `dictationUsesMac` to false; the default is true). Settings > Dictation is one choice, "Where your
  voice goes when you tap Speak": "This iPad only" (nothing leaves the device, the default where the device recognises
  speech itself) or "This iPad, then your Mac". A device that cannot recognise speech by itself is offered "Apple's
  servers" and "Apple's servers, then your Mac" instead. The Mac's option shows only once the live bridge said it has the
  add-on (`GET /v1/jobs` `transcribe`, asked each time Settings opens), and each bridge profile keeps its own choice
  (story #240).
- **On a Mac** (native, Catalyst, or an iPad app "Designed for iPad"): never. Nothing is recorded or uploaded, and the
  setting is hidden. Dictation on the Mac goes through Superwhisper or Apple's own.
- **Mac asleep, unreachable, slow or failing:** Apple's text stays, silently. There is no dialog and no line.

Tests: `DictationRefineTests` (iPad, on a Mac, unreachable, hung) and `BoardNativeTests`.

## Install (optional)

On the Mac's board: **Settings > Add-ons > Dictation > Install**. The button says the download size first (about
1.6 GB), then shows progress. By hand, the same script:

```
bridge/transcribe/install.sh          # lists what it will download, with sizes, then asks y/N
bridge/transcribe/install.sh --yes    # no question
bridge/transcribe/install.sh --q5     # the ~0.55 GB ggml-large-v3-turbo-q5_0.bin instead of the 1.62 GB model
bridge/transcribe/install.sh --check  # what is there
```

The bridge can run the same install as a background job with progress (`POST /v1/addons/dictation/install`,
docs/add-ons.md "Installing"); `--update` and `--remove` are the job's other two flags.

It installs the Homebrew formula `whisper.cpp` (which also pulls in `ggml`, `libomp`, `llama.cpp` and `openssl`).
It then downloads into `~/.roundhouse-bridge/transcribe/` (folder mode 0700):

| File | Size | sha256 |
|---|---|---|
| `ggml-large-v3-turbo.bin` (huggingface.co/ggerganov/whisper.cpp) | 1,624,555,275 B | `1fc70f77…e2bc69` |
| `ggml-silero-v5.1.2.bin` (huggingface.co/ggml-org/whisper-vad) | 885,098 B | `29940d98…a2cf` |

The `--q5` model's sha256 is not pinned. It is read from the Hugging Face file listing and checked against that.
The script also creates an empty `words.txt` if it is missing. The bridge finds the engine on the next request (no restart).
Without the install, `/v1/jobs` says
`transcribe: false`, the route answers 503, and apps keep Apple's text.

`installed()` is true when the binary, the model and the VAD model all exist. With no `BRIDGE_TRANSCRIBE_*` env set,
the real engine is the default:
- the binary is `whisper-server` on PATH, else `/opt/homebrew/bin` or `/usr/local/bin`;
- the model is `<dir>/ggml-large-v3-turbo.bin`, or the q5 file if only that one is there;
- the VAD model is `<dir>/ggml-silero-v5.1.2.bin`.

## Your own words

`<dir>/words.txt` holds the names and words you say that dictation gets wrong. It is one list for both roads: the app's
live words on the iPhone or iPad, and Whisper on the Mac. It is private: it stays on your Mac and in your own app, and the
public code ships no person's names. The installer makes an empty one; without it, or with an empty one, everything works.

```
# a comment
Acme Notes                       a word or name to expect (at most 60; the first ones count most)
Acme Notes /{ k m i n oU t s/    how it is said, in X-SAMPA, sounds apart (only the app's older engine uses it)
ack me notes => Acme Notes       a fix-up: what dictation writes, and what is meant (whole words, any case)
```

(The text after the words above is an explanation, not part of the format.) Write a fix-up only when the left side can never
be what you mean: "washer" alone is a real word.

- `GET /v1/transcribe/words` answers `{own, words, said: [{word, sounds}], fixUps: [{heard, meant}]}`, with the bridge's
  usual token and `x-nr-app`, also through the phone relay and before the engine is installed. `own: false` means there is
  no file.
- The app asks when it comes to the front and keeps the last answer for when the Mac is away. A new list counts from the
  next Speak. An emptied file empties it; a bridge without a file changes nothing.
- The Mac reads the file at every clip, so an edit there counts at once.
- Fix-ups run on the live words and on Whisper's text. Whisper's prompt gets the words only.
- The number is capped because a long hint list once made the live words about 30 seconds late (#1875, the older engine,
  which still gets none). On the live engine, measured on a one-minute recording at a microphone's
  pace on a Mac, a word shows a median 0.14 s after it is said with 24 or 44 hints and 0.13 s with 100 (worst 0.29, 0.24
  and 0.25 s).

**Nothing said is taken away.** The live engine sometimes shows a word and leaves it out of its next guess. When the words
on both sides stand and nothing else is said there, two or more words, or any part of one of your own, are put back
(`DictationText.keepingMiddle`). The Mac's text gets the same check against what the device heard. What an engine changes, a
word said twice and an "um" stay corrected.

## Wire contract

```
POST /v1/transcribe
x-nr-app: <app id>                       (required, 400 without it)
content-type: application/x-nr-dictation (415 otherwise)
authorization: Bearer <token>            (when the bridge has one)

<one UTF-8 JSON line>\n<audio bytes>
```

- JSON line: `{"words": [string], "apple": string, "app": string, "seconds": number}`
  - `words` are the host's vocabulary.
  - `apple` is Apple's on-device text. It is kept in the clip log only.
  - `seconds` is the clip length, and it scales the timeout.
- Audio: AAC in an `.m4a` container (16 kHz mono, about 32 kbps) normally. Plain WAV is also accepted.
  - The type is detected by magic bytes (`ftyp` / `RIFF…WAVE`). Anything else is 400.
  - m4a is turned into WAV by `/usr/bin/afconvert -f WAVE -d LEI16@16000 -c 1`. WAV passes through.
- Body cap: 25 MB (413 past it).
- 200 `{text, engine: "whisper-large-v3-turbo", ms, clip?}`
  - `text` is `""` when Whisper heard only silence. That covers an empty result, or a known silence phrase like
    "Thank you.", "Thanks for watching!", "you", "Bye." or "[BLANK_AUDIO]". In that case the app keeps Apple's text.
  - `ms` is the bridge's time: convert plus inference.
  - `clip` appears only when clips are kept.
- 400 for a bad or missing JSON line, or bytes that are not audio. 503 `{error, install: true}` when not installed.
  503 `{error: {message: "busy"}}` when more than 4 clips are already waiting.
  502 when the engine failed or could not convert the audio. 504 when the engine timed out.
  - The timeout is 20 s + 0.5 × `seconds`, at most 300 s.
  - A timed-out engine is stopped and starts fresh on the next clip.

```
POST /v1/transcribe/<clip>/sent   {"final": string, "engine": "mac" | "ipad"}
```

This tells the bridge which text was actually sent, and only then is the clip kept. It answers 200 `{ok, kept}`.
404 for an unknown clip or when keep is off, 400 for a bad body. No route ever serves a clip back (GET is 404/405).

## How it runs

- **Prompt.** The words the app sent come first (your own lead its list), then the words of `<dir>/words.txt`. See
  "Your own words".
  - The list is deduped ignoring case and joined with ", ".
  - The bridge cuts it to 600 characters, keeping whole words from the front. Whisper itself would keep the end of
    an over-long prompt and drop the host's words.
  - Sent with `carry_initial_prompt=true` (also the server flag `--carry-initial-prompt`), so the vocabulary holds
    past the first 30 s window.
  - Other request fields: `vad=true`, `response_format=json`, `temperature=0`, `language=en`.
- **Engine.** Started on the first clip as
  `whisper-server --host 127.0.0.1 --port <free> -m <model> --vad -vm <vad> -l en --carry-initial-prompt`.
  - It runs detached in its own process group, at normal priority. Dictation is small and urgent.
    `BRIDGE_TRANSCRIBE_POLICY=utility` wraps it in `taskpolicy -c utility`.
  - It stays warm and is stopped after 10 idle minutes, and on bridge exit (SIGTERM/SIGINT/SIGHUP or a normal exit).
  - Its pid is in `<dir>/server.json`. If a bridge was killed hard, its orphan is killed at the next start, but only
    while that pid's command line still names the model.
- **Queue.** One clip at a time through the engine, first come first served, with up to 4 waiting. Stems and parts
  jobs do not block it.
- **Temp files.** Uploads land in `<dir>/tmp/` (0600) and are deleted as soon as Whisper answers, including on
  error. The folder is emptied at bridge start.

Measured once on the M1 Max (2026-12-04, a 3.2 s `say` clip, m4a): cold start 1.8 s, warm 0.47 s end to end.
The text was "Open kubernetes in Blue Moon and Push it to TestFlight". Step 0's bench (`tools/dictation-bench.sh`)
is the real measurement.

## Clips (off by default)

To keep clips for the bench, change the Dictation add-on's "Recordings kept for accuracy tests" setting
(`POST /v1/addons/dictation {"keep": 50}`, docs/add-ons.md; it applies at once), or set `BRIDGE_TRANSCRIBE_KEEP=<n>` in the
bridge's launchd plist, which wins and locks the setting. Other
people's bridges keep nothing.

- After a transcription, the clip waits in `<dir>/clips/pending/<id>.wav` + `.json`. The JSON holds Apple's text,
  Whisper's raw and final text, the words, the prompt, ms and `at`.
- `/sent` moves it to `<dir>/clips/<id>.wav` + `.json`, adding `final`, `engine` and `sentAt`. Only sent clips are
  kept.
- Pending clips older than 15 minutes are deleted.
- Kept clips: the newest n stay, and nothing older than 7 days. With keep off, pending clips are dropped and
  already-kept ones still age out.
- The sweep runs at bridge start, every hour, and after each `/sent`.
- Folders are 0700, files 0600. Clips live only under the transcribe folder. Nothing copies them into
  `~/.roundhouse-bridge/backups` (that folder is written only by `POST /v1/backup` from the request body).

## Env

| Variable | Default | |
|---|---|---|
| `BRIDGE_TRANSCRIBE_DIR` | `<state>/transcribe` | models, words.txt, clips, tmp |
| `BRIDGE_TRANSCRIBE_BIN` | whisper-server on PATH or Homebrew | `node` = `process.execPath` + `_SCRIPT` (tests' fake) |
| `BRIDGE_TRANSCRIBE_SCRIPT` | — | `tests/helpers/fake-whisper-server.mjs` in tests |
| `BRIDGE_TRANSCRIBE_MODEL` / `_VAD` | the files above | any existing file works for the fake |
| `BRIDGE_TRANSCRIBE_KEEP` | 0 (keep nothing) | how many sent clips to keep |
| `BRIDGE_TRANSCRIBE_IDLE_MS` | 600000 | warm engine idle stop |
| `BRIDGE_TRANSCRIBE_TIMEOUT_MS` | 20 s + 0.5 × seconds (≤ 300 s) | fixed engine timeout (tests) |
| `BRIDGE_TRANSCRIBE_MAX` | 25 MB | body cap |
| `BRIDGE_TRANSCRIBE_CONVERT` | `/usr/bin/afconvert` | a `.mjs` path runs under node (tests' fake converter) |
| `BRIDGE_TRANSCRIBE_POLICY` | none | `utility` / `background` → `taskpolicy -c <policy>` |

`GET /v1/status` carries `transcribe: {installed, warm, busy, queued, keep}`.

## Bench (step 0)

`tools/dictation-bench.sh [--bridge URL] [--token T] [--direct] [--voice Samantha] [--only s01,late90] [--no-long] [--json]`

- It makes about 20 vocabulary sentences, long clips of 10, 60, 180 and 600 s, and a 90 s clip with "Kubernetes"
  at about 70 s. Clips are made with `say -o` (a file only, never played) and turned into m4a with afconvert.
- Each clip is POSTed to the bridge, or to its own engine with `--direct`.
- It prints seconds, KB, end-to-end ms, WER against the script, and vocabulary hits and misses.
- `--throttle` explains how to run once over a slow link.

Tests: `node --test tests/transcribe.test.mjs` runs the fake engine and fake converter. One test runs the real
afconvert on a silent clip.
