# Architecture

<!-- A diagram and the full write-up: to-do #157 -->

```
  you (board in a browser, or the app)          your Mac
  ─────────────────────────────────────         ──────────────────────────────────────────────
  http://127.0.0.1:<port>/board/  ───────────▶  bridge (bridge/server.mjs, node, no dependencies)
  iPhone / iPad app ── Tailscale ────────────▶    chat, To do, Work rows, MRs, approval cards
                                                   ▲            │
                                     hook events   │            │  messages (long poll)
                                                   │            ▼
                                  tools/bridge-hook.mjs    tools/term-watch.sh
                                                   ▲            │
                                                   └── Claude Code session (the coordinator)
                                                              └── background workers
```

| Part | What it does | Where |
|---|---|---|
| Bridge | Local HTTP server on `127.0.0.1`: the chat, the To do list, the Work rows (agents), the MRs panel, permission cards. Never starts Claude by itself (`--no-claude`). | `bridge/` |
| Board | The web UI (PureScript, Halogen). The built files are committed in `bridge/board/`, so a user needs no PureScript tools. | `board/` (source), `bridge/board/` (built) |
| Launcher and CLI | Runs the bridge with the chat-only profile; `--say`, `--done`, `--status` are how Claude answers. | `tools/bridge.mjs` |
| Launch agent | Starts the bridge at login and restarts it if it stops. | `tools/bridge-agent.mjs` |
| Hook | Tells the bridge what the session and its workers are doing; gives the session a short brief at start. | `tools/bridge-hook.mjs`, `docs/ai-brief-generic.md` |
| Watcher | Long-polls the bridge and wakes the Claude Code session when you send a message. | `tools/term-watch.sh` |
| Coordinator skill | How the one main session runs workers, keeps the To do list and asks questions with a default. | `claude/skills/coordinator/` |
| Native app | The board in a native shell, plus push, Allow / Deny, dictation, Siri. | `app/`, `swift/` |
| Installer | One command, shows and asks before every change, exact uninstall. | `install.sh`, `tools/install-agent-console.*` |

## Decisions

- **Local only.** The bridge binds `127.0.0.1`. A phone reaches it through Tailscale, never the open internet.
- **A board key.** The board gets a per-start random key, only in a page the bridge served to a loopback address.
  Requests from other web pages (an `Origin`, a cross-site fetch, an unknown `Host`) are refused.
- **Approvals never come from a web page.** By default a permission prompt stays at the terminal. The board can approve
  only with a Mac confirmation dialog (`--mac-confirm`); the phone only through a separate tailnet listener, from a
  listed device, behind Face ID.
- **Phone approvals through a relay** (off by default; [phone-approvals.md](phone-approvals.md)): for a Mac without
  Tailscale. The bridge makes only outbound HTTPS requests to an ntfy relay. Prompts are end-to-end encrypted, and
  answers are signed in the phone's Secure Enclave behind Face ID.
- **No runtime dependencies** in the bridge: plain Node ES modules.
