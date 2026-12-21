# Plan usage watcher: a fresh figure without a model turn

Builds the follow-up named in docs/plans/2026-12-21-month-usage.md. Goal: an account with a monthly allotment sees its
spend ("$1,349 of $1,500") on the board, at most about ten minutes old, without spending tokens.

## The watcher

`{id: "plan", label: "Plan usage", group: "roundhouse", script: "watch-plan.mjs", everySec: 600}` in `WATCHER_TABLE`, on
by default, with its own page in Settings > Watchers (on/off, every, check now). (`tools/watch-usage.mjs` was taken: it
is the "how to run the watcher" text.) One pass:

1. Every window in `plan-usage.json` read under 5 minutes ago: skip, start nothing.
2. Start `claude -p --input-format stream-json --output-format stream-json --verbose --strict-mcp-config --mcp-config
   '{"mcpServers":{}}' --setting-sources "" --no-session-persistence`: no MCP servers, no hooks, no saved session.
3. Write one line, the only thing ever sent, and end the process once it is answered (45 s at most).
4. `fromGetUsage` (bridge/plan-usage.mjs) → `recordUsage`, `from: "watcher"`.

No answer, an error, or no window: the pass still ends well, its note says why ("Plan usage not available for now: ..."),
and Settings shows "Can't read". An assistant message, a result with a turn, or a cost above 0 fails the pass out loud.

## Request and answer (Claude Code 2.1.353; marked experimental there)

```json
{"type": "control_request", "request_id": "plan-usage", "request": {"subtype": "get_usage", "skip_behaviors": true}}
```

`skip_behaviors` skips a scan of local transcripts. Fields read, all others ignored and never kept or printed:

```
{type: "control_response", response: {subtype: "success" | "error", request_id, response: {
  session: {total_cost_usd},                      // must be 0
  rate_limits: null | {
    five_hour | seven_day | seven_day_opus | seven_day_sonnet: null | {utilization 0-100, utilization_precise?, resets_at ISO},
    spend: {percent, enabled, used: {amount_minor, currency, exponent}, limit: {same}},
    extra_usage: {is_enabled, utilization, used_credits, monthly_limit, currency, decimal_places, spend_limit_reached}
  }}}}
```

- Dollars are `amount_minor / 10^exponent`, kept only for USD. `extra_usage` is the fallback when `spend` is absent.
- `spend` has no reset. It is taken as the first of next month 00:00 UTC, which is the `resetsAt` the same account's
  `rate_limit_event` carries.
- **Spend is the plan only on an account with no 5-hour or weekly window.** Elsewhere it is an optional top-up: showing
  it would add a month nobody plans by, and a used-up top-up would pace the workers to 0.
- Two live readings of the month (bridge or watcher): the newer wins. The bridge's event has no dollars, so the last
  dollars stay only while the whole percent is the same.

## Board

Breakdown row: "This month", "90% used", then "$1,349 of $1,500 · resets Jan 1". The chip stays "Month 90% · resets Jan 1".

## Not proved here

The answer of an account with a monthly allotment: untried, only its `rate_limit_event` has been seen.
