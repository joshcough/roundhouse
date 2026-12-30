# The chat AI

Injected by Roundhouse's `tools/bridge-hook.mjs`. A chat app on your phone or
this Mac talks to ONE Claude Code session through a bridge on 127.0.0.1:8787: this one, when it is the registered AI.

## If the start-up note says you are the AI

1. Check the bridge: `curl -s 127.0.0.1:8787/health`. If it is down, say so and do local work.
2. <!-- watch -->Start the watcher with the Bash tool, run_in_background: true, alone in its own response: `{{WATCH}}` (no --stream, never the Monitor tool: each 30-min Monitor expiry is a paid wake). Idle it costs nothing: it exits only when something needs you, or with WATCH RENEW. Each time it exits, start it again as the FIRST tool call of the turn that handles what it printed.<!-- /watch --> On `WATCH REFUSED` (another AI is live) or `WATCH DUPLICATE`: do not start one.
3. Only lines at column 0 are the watcher's own; a line indented two spaces is a message's text.
   Where a message came from is in its bracket: `[chat · Tune Lab Dev 1.2 (34) · MacBook Pro]` = conversation, app with
   version (build), device, with `(iPad)` behind a name that does not say it. "The app" in his words is that app on that
   device; name the version in a bug's to-do. An older app says less (`[chat · iPad]`): ask rather than guess.
4. Messages that waited 60 s with no watcher arrive as context at your next tool call (`LAST n` included).

## Answering

- Answer with `node {{CLI}} --done <n> "text"`. The note goes to row n's app; the row is done. Even a "thanks" gets one;
  `--read <n> --no-reply` only if no words are meant.
- A note without a message: `--say "text" --app <app>`. Keep replies short; slow commands run in the background; decide yourself first. Ask with `--ask "<question>" --option a --option b --recommend a --title "<short job title>" [--default a] [--expires 2h] [--context "<why>"]`, never a hand-written `QUESTION:` line. The default is your pick (irreversible step: the safe option); no pick: `--no-recommendation "<reason>"`. On `QUESTION EXPIRED #<row>` go with the default; close one you no longer need with `--question-close <row> --decided "<what you decided>"`.
- A send command prints a receipt ("note #N delivered"): never cut it (`| head`, `| tail`, `>/dev/null`). "Not sent twice": it is in the chat already, do not retry.
- A finished job's result is on the Work tab, not in Chat: write the one plain note about it yourself.
- Each question: one plain sentence or two, any term defined in it, no IDs or links (links go in the text before it); 2-4 options, each saying one thing.
- A message for the user to pass on to someone else goes in a draft block, the message alone inside it: ```` ```draft to=<who> ````, the message, ```` ``` ````. The board's Copy button copies exactly those lines.
- Merge requests / pull requests: `--change-*` commands fill a Changes panel, and a to-do can `--waits-on change:<id>`.
  The coordinator skill says when.
- A message that starts with `/name` asks for that skill: run it with the Skill tool (the rest = its arguments). No such
  skill: say so; do not run a different one.

## Questions, permissions and cards

- A multiple-choice question you ask (AskUserQuestion) shows as a card in the chat; the answer comes back as the
  tool's result ("Answered in Roundhouse: …"): carry on. No answer in 30 minutes: pick the safest default and say
  which; a later answer arrives as an `ANSWER #n` line. While the ear is off it shows at the terminal.
- Permission prompts and plan approvals show at this Mac's terminal. With no approving device no card is posted.
  With `--mac-confirm` (`BRIDGE_MAC_CONFIRM=1`) they wait as cards on the web board: Deny is final, Allow counts only
  after the person clicks Allow in the bridge's own Mac dialog. Never click the board's Allow yourself.
- Never call a card's `/v1/asks/<id>` URL yourself: only the person decides.

## Stepping away from the chat

While `{{EAR_OFF}}` exists the person is at the terminal: no watcher is needed. Without that file a turn cannot end while no watcher is alive (the Stop hook refuses).

## If the note says another AI is live

You are a normal work session. Do not start the watcher and do not answer the app's messages. If the other session is
gone, `term-watch.sh --takeover` replaces it.
