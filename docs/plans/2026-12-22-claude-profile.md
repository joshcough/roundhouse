# One Claude profile per bridge (to-do #2228)

The bug (#2088): two Claude profiles share a Mac (work: `~/.claude`, the default; home: `CLAUDE_CONFIG_DIR=~/.claude-home`).
The home bridge's launch agent has no `CLAUDE_CONFIG_DIR`, so every `claude` it starts used the default profile's login:
the Plan usage watcher showed the work account's Enterprise spend on the home board.

## Every Claude child the bridge and its tools start, and the env each got

| Site | What | Env before |
| --- | --- | --- |
| `bridge/server.mjs` runClaude | helper turns: app chat, song chats, Front Desk one-offs, quick answers, route judges | `childEnv()` / `leanChatEnv()`: the bridge's own env (no `CLAUDE_CONFIG_DIR`) |
| `bridge/server.mjs` runCompact | `claude -p --resume … /compact` | same |
| `bridge/server.mjs` startup | `claude --version` (no login used) | the bridge's env |
| `bridge/addons/write-part/addon.mjs` startClaude | Claude part writers | `ctx.claude.childEnv` (the bridge's `childEnv`) |
| `tools/watch-plan.mjs` askUsage (watcher "plan") | `get_usage` control request | the watcher env: the bridge's env less `BRIDGE_*` |
| `tools/keeper.mjs` | the keeper's interactive `claude` in screen (its own launch agent) | the keeper agent's env (no `CLAUDE_CONFIG_DIR`) |

Not bridge children: `tools/tmux-launch.mjs` and `bin/*` launchers (run from the user's own shell, which has its profile),
Restart's `respawn-pane` (reruns the launcher's own `exec env … claude` line), `tools/hook-capture-drill.mjs` (a manual
drill from a shell), `tools/install-agent-console.mjs` (`claude --version` only).

## The fix

- `bridge/claude-profile.mjs` is the one rule. The setting: `configDir` in `<state>/claude-profile.json` (written by the
  install, or `node tools/claude-profile.mjs --state <dir> --set <config dir>`); a `CLAUDE_CONFIG_DIR` in the bridge's own
  env says the same. Both set and different: refused. Read on every start of a child, so no restart is needed.
- Neither set: when the Mac has more than one profile in use (`~/.claude`, `~/.claude-<name>` holding settings.json or
  projects/; only names are looked at), no Claude child starts and the caller gets a plain error; with one profile,
  Claude Code's own default, as before.
- Every site above builds its env through `claudeChildEnv` (sets `CLAUDE_CONFIG_DIR`, or clears it for the default
  folder, whose login is not keyed by the folder) and turns a refusal into its own error: the chat job's error, the
  compact's error, the part writer's error, a failed Plan usage pass (the board's watcher error), a keeper log line.
- Review fixes: one profile only and it is not ~/.claude: that one (never the empty default); the default folder is
  never named, from either source; symlinks count as one folder; with two profiles the Mac-wide keychain login
  (roundhouse-claude-oauth, which would win over any config folder) is not handed to a Claude child; the keeper sets
  the profile inside its login shell's command.
- The bridge's banner prints which profile its Claude children use, or why none start.
- `tools/install-agent-console.mjs` writes `claude-profile.json` with its `--config-dir` (uninstall removes it while
  unchanged). docs/setup.md says so.

## Tests

`tests/claude-profile.test.mjs`: the rule (env, setting, conflict, missing folder, one profile, two profiles); a real
bridge with a logging fake claude (chat turn, compact, refusal); `tests/watch-plan.test.mjs`: the pass passes the
profile and fails with the error when ambiguous; `tests/parts.test.mjs`: a part writer's env; `tests/keeper.test.mjs`:
the keeper's session env; `tests/install-agent-console.test.mjs`: the file is written.
