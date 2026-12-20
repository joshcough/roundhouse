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
   (`plan: 5h 12% · week 41%`). Turning it on is one settings line per profile (not done by this change: settings are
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
