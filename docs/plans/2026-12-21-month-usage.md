# Plan usage on an account with a monthly allotment

An Enterprise login can have a monthly allotment and no weekly window. There the status line JSON has no
`rate_limits`, and a `claude -p` `rate_limit_event` has no `unifiedWindows`: the one figure is top-level in
`rate_limit_info`: `{rateLimitType: "overage", utilization (0-1), resetsAt (Unix s, the first of next month 00:00 UTC)}`.
Follows docs/plans/2026-12-21-plan-usage.md.

## Change

- `bridge/plan-usage.mjs` `fromRateLimitEvent`: with no `unifiedWindows`, a top-level `utilization` + `resetsAt` becomes
  one window, `spend_limit`, `period: "monthly"`, `from: "bridge"`. `unifiedWindows` win whenever they are sent.
- **Types taken: `overage` only.** It is the type seen on such an account, and its figure matched the monthly spend on
  that account's usage page. Claude Code's other types (`five_hour`, `seven_day`, `seven_day_opus`, `seven_day_sonnet`,
  `seven_day_overage_included`) are the 5-hour and weekly windows, not a month. Any other type is ignored. A reset more
  than 32 days off is not taken as a month.
- Only the percent and the reset are kept. No dollars (the event has none), never `usageScopes`.
- Two bridge readings of the month: the newer wins even when lower, so a raised allotment shows at once.
- Chip: "Month 40% · resets Jan 1" (a phone: "40%"). Popover row: "This month", "40% used", "resets Jan 1". The date is
  the UTC day when the reset is midnight UTC, as Claude's own page says it. The chip's amber now also covers a month.
- Pace: `usageLimit` already handles a monthly `spend_limit` (31 days); only its label changes. Only with pacing on.

## How fresh it is

The figure moves only when the bridge itself runs Claude (`runClaude`, `runCompact` in bridge/server.mjs). See the
follow-up below for a free refresh.

## Follow-up: a free refresh (not built)

`claude -p --input-format stream-json --output-format stream-json --verbose` answers a `control_request`
`{subtype: "get_usage", skip_behaviors: true}` with the data behind `/usage`, with no user message and so no model
turn. Tried once on a Max login (Claude Code 2.1.353): the answer had `rate_limits.spend` with `percent`, `used` and
`limit` amounts. Claude Code marks the shape experimental, and it is untried on an account with a monthly allotment.
