# Plan usage: how much of the plan is left, read automatically (story #364)

Story: joshcough/roundhouse#364. The user's words: "can we look hard into a way to get the current percentage left on
my max account? if we had that, we could add more agents, or take them away, based on some simple math" and "max plan
is for home. work works differently, they give me a token allotment, but its always good to know what percentage of
that i've used up, too."

Today (story #191, `bridge/pace.mjs`) the plan pace works from a reading the user TYPES from Claude's usage page. This
story replaces the typing with a reading Claude Code already hands us.

## Every source, checked on this Mac (Claude Code 2.1.353, 2026-12-20)

| # | Source | What it gives | Cost | Reliable? | Verdict |
|---|---|---|---|---|---|
| 1 | **Status line JSON** (`statusLine.command` in settings; Claude Code pipes JSON to it on stdin) | `rate_limits.five_hour` and `rate_limits.seven_day`: `used_percentage` (0-100) and `resets_at` (Unix seconds), for Pro, Max and Ultra. Behind a Claude apps gateway with a spend limit: `rate_limits.spend_limit` with `used_percentage`, `resets_at`, and (gateway 2.1.284+) `used_usd`, `limit_usd`, `period` (daily, weekly, monthly). | Free: no extra request; it is the numbers from the session's own last API response | Documented and supported (code.claude.com/docs/en/statusline, "Rate limit usage"; changelog: "Added `rate_limits` field to statusline scripts"). Each window may be absent; present only after the session's first API response; a window is dropped once its reset passes. | **Pick (primary)** |
| 2 | **`rate_limit_event` in `claude -p --output-format stream-json`** | `rate_limit_info.unifiedWindows.<window>.{utilization (0-1), resetsAt (Unix s)}`, plus `status`, `rateLimitType`, `overageStatus`. Recorded sample below. | Free on turns the bridge runs anyway (chat helper, compaction). A dedicated probe would cost one tiny turn. | Shape is internal (not in the public docs), but the bridge has read it since the session-usage work. The old reader kept it in memory only and is lost on restart. | **Pick (second feed)**: same file, no extra calls |
| 3 | `/usage` and `/status` in the terminal | The same bars, for a person | n/a | Interactive only: no `--print` form, no file it writes | Not usable by a program |
| 4 | Response headers `anthropic-ratelimit-unified-*` | Where Claude Code gets 1 and 2 from | Needs our own API call with his OAuth token | We never handle his token | Rejected |
| 5 | The OAuth usage endpoint behind `/usage` (`/api/oauth/usage`, `GET /api/organizations/{uuid}/usage`) | Exact figures | One call with his OAuth token from the keychain | Undocumented; means reading and sending his login token | Rejected (brief: never send his tokens anywhere, never scrape claude.ai) |
| 6 | Local files in the profile folder (`~/.claude-home`) | Searched for `rate_limits`, `utilization`, `five_hour`: no file keeps them; transcripts hold token counts only | n/a | Nothing there | No source |
| 7 | Transcript token counting (`ccusage` style; our own `bridge/tokens.mjs`) | Tokens and list-price dollars per hour on this Mac | Free | Counts, not the plan's share; misses other computers; Anthropic does not publish the plan's size | Fallback only: already used by the pace to move a reading forward between readings |
| 8 | Admin API (`/v1/organizations/usage_report/messages`, Claude Code Analytics API) | Org-wide usage | Needs an org admin key | The user is not the work org's admin | Not available to him |

Recorded sample (source 2), this Mac, home profile, one Haiku turn with hooks off, 2026-12-20 15:06 UTC:

```json
{"type":"rate_limit_event","rate_limit_info":{"status":"allowed","resetsAt":1798351200,"rateLimitType":"seven_day",
 "overageStatus":"rejected","overageDisabledReason":"out_of_credits","isUsingOverage":false,
 "unifiedWindows":{"seven_day":{"utilization":0.01,"resetsAt":1798351200,"status":"allowed"}},
 "usageScopes":{"others":{"<scope>":{"utilization":0.01,"resets_at":1798351200,"at_limit":false}}}}}
```

Note what it shows: only `seven_day` was sent (the 5-hour window was absent), utilization is a 0-1 fraction, and
times are Unix seconds. The bridge's old reader multiplied correctly but kept nothing across restarts, and nothing on
the board showed it (`GET /v1/status` `quota` was `null` on the running home bridge).

## Work account (AC5)

The work profile is a different account on the same Mac and belongs to another Claude: nothing here read it. What the
documents say a work account can expose:

- A **Claude apps gateway with spend limits** (Enterprise Admin Console): the status line's `rate_limits.spend_limit`
  gives the share used, its reset, and when the gateway is new enough the dollars and the period. This is the "token
  allotment" case if his employer set one through the gateway.
- An **Enterprise or Team seat** signed in with claude.ai: the same `five_hour` / `seven_day` windows as Max when the
  seat has them.
- **An API key with no limits** (pay as you go): no `rate_limits` at all. Then there is no share to show; the token
  report (counts and dollars) is all there is, and the typed reading of story #191 stays as the way to enter an
  allotment by hand.

So the reader takes every window the account sends, by name, and the board shows whichever ones arrive. The work bridge
runs the same code; once its status line is set (one line in the work profile's settings, his call), Settings > Tokens
there shows what the work account exposes. Unproven until then: we cannot see the work account from here.

## The pick

1. `tools/statusline-usage.mjs`: a status line command. It reads the JSON on stdin, writes only the `rate_limits`
   numbers (no session, path or account data) to `<bridge state>/plan-usage.json`, and prints one short line
   (`plan: week 41% · 5h 12%`). Turning it on is one settings line per profile (not done by this change: settings are
   his), with `refreshInterval` unneeded (the numbers only change on an API response).
2. The bridge's own `rate_limit_event` feeds the same file.
3. "On a schedule": the bridge re-reads the file at most every 30 seconds when the board or the queue asks; a reading
   older than its window's reset is dropped; one older than 6 hours is shown as old.
4. The pace uses the automatic reading when one is there and fresher than a typed one; the typed reading stays as the
   fallback (other computers, or a work account that sends nothing).
5. The worker rule stays opt-in: `- pace by plan: on` under `## Limits` in coordinator.md (or the existing switch in
   Settings > Tokens). Off, the fixed `workers:` cap applies, as today.

The math (simple, per window, then the smallest wins): share left divided by time left, against an even share per
unit of the window (100% / 7 days for the week, 100% / 5 h for the 5-hour window, the period for a spend limit), times
the base cap, rounded, at least 1, at most the base; 0 when the window is used up (until its reset).

## Build plan

Done-test (proof per criterion):

| AC | Proof |
|---|---|
| AC1 | this note |
| AC2 | `tests/plan-usage.test.mjs`: the status line tool, spawned with a recorded status line JSON and a temp state folder, writes `plan-usage.json`; the bridge's reader turns the recorded `rate_limit_event` into the same reading; `GET /v1/status` and `GET /v1/tokens` carry `plan`; screenshots of the Agents line and Settings > Tokens |
| AC3 | `tests/queue-ready.test.mjs` / `tests/pace.test.mjs`: `- pace by plan: on` under `## Limits` turns pacing on; off (default) the fixed cap; with an automatic reading the limit follows share left vs time left, smallest window wins, 0 when a window is used up |
| AC4 | every test reads recorded samples (`tests/fixtures/plan-usage/`); a test checks the tool writes only window numbers (no session, path, account or model data) and that no module fetches anything |
| AC5 | a recorded gateway `spend_limit` sample shows "Spend limit: 63% used ($314 of $500 a month)"; the note above says what each work account kind exposes |

Pieces:

1. `bridge/plan-usage.mjs` (pure, plus read/write of `<state>/plan-usage.json`, 0600, atomic):
   `fromStatusLine(json, now)`, `fromRateLimitEvent(info, now)` (any `unifiedWindows` key, utilization x 100),
   `mergeUsage(cur, next)` (a window in `next` replaces its old value; others kept until their reset),
   `planUsageView(reading, now)` -> `{windows: [{key, label, used, left, resetsAt, usedUsd?, limitUsd?, period?}], at, old, line}`
   (a window past its reset is dropped; `old` when the reading is over 6 h old), and `windowMs(key, period)`.
2. `tools/statusline-usage.mjs`: the status line command. Reads stdin (capped), takes only `rate_limits`, merges into
   the file of this profile's bridge (`tools/bridge-target.mjs`, need state), prints one short line. Never fails the
   status line: on any error it prints nothing and exits 0. `--print-only` for a test of the line.
3. Bridge: `recordQuota` also merges the event into the file. `GET /v1/status` gains `plan` (the view, read at most every
   30 s), `quota` keeps its shape for older clients (from the same reading). `GET /v1/tokens` gains `plan`.
4. Pace (`bridge/pace.mjs`): `pacePlan` takes `auto` (the reading). When pacing is on and the automatic seven-day window
   is there and newer than the typed reading, it is the reading (`source: "auto"`); the limit is the smallest of each
   window's `round(base x (left% / time left) / (100% / window length))`, clamped to 1..base, 0 when a window is used
   up. Typed reading and its math stay as they are for accounts that send nothing.
5. Opt-in (`bridge/queue.mjs`): `queuePaceOf(text)`: `- pace by plan: on` under `## Limits`. `queueLimitNow` treats
   pacing as on when either the coordinator line or the board switch says so. The template gains the line commented
   out-of-the-box as `- pace by plan: off`. QUEUE READY already takes its slot count from `queueLimitNow`.
6. Board: `Bridge.Types.Status` decodes `plan`; the Agents panel shows one line under its tabs ("Plan: 59% left this
   week, resets Sun 2:00 PM · 5-hour: 88% left"), amber under 20% left, red at 0; Settings > Tokens opens with a
   "Plan usage" card: each window, its reset, when it was read, and, with no reading, the one settings line that turns
   it on. The typed-reading form is shown only when there is no automatic weekly reading.
7. Docs: README token section and docs/setup.md get the settings line; `changelog.d/plan-usage.md`.

Defaults chosen: readings older than 6 h show as old (still used: the plan only moves when Claude is used); status line
output is the short line only (a user with his own status line keeps his and can call the tool from it); no paid probe
turn is ever made.

## Changes after the plan review (Fable, approve with changes)

- **Merge**: every session's status line re-sends its own last response, so an idle session can run late with an older,
  lower figure. Within one window (the same reset, to the minute) the higher figure wins; a later reset is a new window;
  an earlier one is ignored. The status line's figure wins over the bridge's at equal figures.
- **No drift up**: the week goes through the existing pace math (`bridge/pace.mjs`) as the reading, so the token report
  still moves it forward between readings. The 5-hour window and a spend limit, read over 30 minutes ago, are paced as
  of their reading, so the limit never rises while nothing new is read.
- **Which windows pace**: only `seven_day`, `five_hour` and `spend_limit` (with a known period; a month counts as 31
  days). A model's own weekly window (`seven_day_opus`) is shown, never paced. Only those names are stored; any other
  key (and `usageScopes`) is dropped.
- **Who turns it on**: a `- pace by plan: on|off` line in coordinator.md wins when present, and the board's switch then
  shows locked ("set in coordinator.md"); with no line the switch decides (off by default). The template has no such line, so a new install keeps the fixed cap (the session-overhead budget has no room for it).
- **Feeds**: the status line runs for interactive sessions; headless `claude -p` workers probably do not feed the file
  (the docs are silent), which the token-report projection covers. The bridge's own `claude -p` turns run on the login
  the bridge was set up with for this profile (its keychain item), so they are the same account.
- **Temp files**: one temp name opened exclusively (a cancelled status line run left a per-run name behind); a temp file
  over a minute old is cleared and that one write skipped.
