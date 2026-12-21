# Send-back steps (issue #434, to-do #2047)

A finished worker the coordinator resumes with SendMessage (a send-back) kept its first run's steps and its "done"
state: the card read "waiting on GitHub's tests" while it fixed, and the Stop hook saw no worker running.

1. Hook (tools/bridge-hook.mjs preToolUse): the main session's SendMessage asks the bridge, POST /v1/agents/send-back
   {agentId: to, text}. The bridge answers {deny} or {}; the hook refuses with the bridge's words. Bridge down or an
   unknown row: let through (never in the way of a message).
2. Bridge (bridge/agents.mjs agentsSendBack): a row that is not finished: {} and nothing changes. A finished row: the
   message's numbered list (briefSteps) or a refusal naming the "Steps:" list. With one: the old steps go to
   `pastRuns` (last 5, {endedAt, steps}), the new ones replace them unticked, the brief is the message, the state is
   running (autoState, so hb, stopBy, ciAt are cleared too), and `sentBack: {at, why}` (the message's first line).
   The PostToolUse message event that follows does not untick the same list again (resumeBrief skips an equal list).
3. Board: step marks ✓ done, an animated "in progress" ring on the first unticked step of a running row (static with
   prefers-reduced-motion), ○ waiting, – not reported. "Sent back <time>: <why>" under the status line; the opened
   card lists the earlier run's steps under "Before it was sent back".
4. Coordinator skill section 3: one line that a send-back carries a numbered Steps list and the hook refuses one without.

Tests: tests/agent-sendback.test.mjs (bridge function + route + hook), board spec for the marks and the line.
