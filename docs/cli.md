# The CLI: every command and flag

<!-- Generated from bridge/cli.mjs COMMANDS by `node tools/docs-check.mjs --write`; do not edit by hand. -->

`node tools/bridge.mjs <command> [flags]`, one command per line. Text is a named positional: it may come before or after
the flags. A value that starts with `--` goes as `--flag=value`; `--` ends the flags. `--help` prints this list.

Flags every command takes: `--port`, `--host`, `--token`, `--claude`, `--no-claude`.

## Notes and answers

- `--say <text> [--from <who>] [--image <path>]... [--reply-to <n|note:n>] [--closes <to-do[,to-do]>] [--again] [--app <id>]`
- `--done <row> <text> [--from <who>] [--image <path>]... [--reply-to <n|note:n>] [--closes <to-do[,to-do]>] [--again]`
- `--ask <text> [--option <answer>]... [--recommend <answer>] [--no-recommendation <reason>] [--default <answer>] [--expires <30m|2h|1d|never>] [--context <text>] [--your-step <answer whose next step is the user's>]... [--no-work <answer that leaves nothing to do>]... --title <short job title> [--image <path>]... [--app <id>] [--from <who>] [--todo <row>]`
- `--react <row> [<emoji>]`
- `--read <row> [--no-reply]`
- `--forward <text> --app <id> [--from-app <id>]`
- `--peer-send <text> [--to <peer>] [--re <n>]`
- `--status [<text>] [--app <id>] [--msg <n>]`
- `--status-clear [--app <id>] [--msg <n>]`
- `--deploy-in [<seconds>] [--app <id>]`
- `--deploy-wait [--app <id>]`
- `--install-ask <app> --device <name> --version <version>`
- `--install-done <app> --device <name> --version <version>`
- `--install-go [<app>] [--device <name>]`
- `--installs [--json]`

## The Agents panel

- `--agent-start <id> [--label <short>] [--model <m>] [--app <id>] [--story <owner/repo#n|none>] [--repo <name>] [--branch <name>] [--worktree <abs path>] [--change <changes id>] [--commits <sha[,sha]>] [--commit <sha[,sha]>] [--from-msg <n>] [--brief <text>] [--brief-file <path>]`
- `--agent-msg <id> <text> --from <main|agent>`
- `--agent-status <id> [<step>]`
- `--agent-done <id> [--state <done|failed|stopped>] [--report <text>] [--report-file <path>] [--closes <to-do[,to-do]>]`
- `--agent-paused <id>`
- `--agent-resumed <id>`
- `--agent-label <id> <text>`
- `--agent-link <row id> <claude agent id>`
- `--agent-queued <id> [--label <short>] [--model <m>] [--app <id>] [--story <owner/repo#n|none>] [--repo <name>] [--branch <name>] [--worktree <abs path>] [--change <changes id>] [--commits <sha[,sha]>] [--commit <sha[,sha]>] [--from-msg <n>]`
- `--agent-ship <id> <pending|installed|none> [<where>]`
- `--agent-progress <id> <done> [<total>] [<last item>] [--unit <word>]`
- `--agent-steps <id|worktree> <step>... [--self]`
- `--agent-step <id|worktree> <n> [--undo] [--self]`
- `--agent-image <row id> <png|jpg>...`
- `--agent-update <id> [--label <short>] [--model <m>] [--app <id>] [--story <owner/repo#n|none>] [--repo <name>] [--branch <name>] [--worktree <abs path>] [--change <changes id>] [--commits <sha[,sha]>] [--commit <sha[,sha]>] [--from-msg <n>]`
- `--agent-link-change <row id> <change id|none>`

## The To-do panel

- `--todo-add <title> [--why <one line>] [--step <step (a leading ! tells Claude when ticked)>]... [--step-input <label of the value the step before asks for>]... [--step-you <a step the user does or answers>]... [--step-claude <a step Claude does>]... [--step-options <Yes|No: the choices of the --step-you before it>]... [--done-when <one line>] [--detail <text>] [--detail-file <path>] [--no-detail] [--kind <for-you|result|for-claude|open>] [--app <id>] [--note <n>] [--waits-on <list>] [--closes-on <list>] [--order <n>] [--priority <high|normal|low>] [--not-before <ISO time|48h>] [--every <24h|daily 07:00|mon 09:00|weekdays 09:00>] [--attention <money|data|others|irreversible|against-pref|failure>] [--image <path>]... [--reply <msg n>] [--reply-app <app id>] [--reply-text <the note, with {row} where the new row's number goes>] [--story <owner/repo#n>] [--group <name>] [--part <a part of the job (one PR)>]... [--from-msg <n>] [--from-agent <agents row id>] [--repo <name>] [--branch <name>] [--worktree <abs path>] [--change <changes id>] [--url <https link>] [--commit <sha[,sha]>] [--files <path[,path]>]`
- `--todo-story <to-do> <owner/repo#n|none>`
- `--todo-group <to-do> <name|none>`
- `--todo-image <to-do> <png|jpg>...`
- `--todo-done <to-do> [--force] [--attention <money|data|others|irreversible|against-pref|failure>]`
- `--todo-undo <to-do>`
- `--todo-title <to-do> <title>...`
- `--todo-step <to-do> <step> [--value <text>] [--undo] [--force]`
- `--todo-pass <to-do> <what he must do or answer> [--step-options <Yes|No>] [--step-input <label>]`
- `--todo-later <to-do>`
- `--todo-now <to-do>`
- `--todo-dismiss <to-do>`
- `--todo-delete <to-do>`
- `--todo-part <to-do> <title|n> [--agent <agent id|none>] [--change <change id|none>] [--title <text>] [--park] [--unpark] [--done] [--undo]`
- `--todo-start <to-do> --agent <agent id|none>`
- `--todo-block <to-do> [--waits-on <list>] [--closes-on <list>]`
- `--todo-unblock <to-do> [--waits-on <list>]`
- `--todo-order <to-do> <n>`
- `--todo-priority <to-do> <high|normal|low> [--force]`
- `--todo-closes-on <to-do> <list|none>`
- `--todo-every <to-do> <schedule|none>`
- `--todo-pause <to-do>`
- `--todo-resume <to-do>`
- `--todo-not-before <to-do> <time|none>`
- `--todo-list [--all] [--ready] [--idle] [--short] [--kind <kind>]`
- `--todo-sync-file <path>`
- `--question-close <to-do> --decided <text> [--attention <money|data|others|irreversible|against-pref|failure>]`

## The Changes panel

- `--change-upsert <id> [--title <value>] [--state <value>] [--url <value>] [--repo <value>] [--ref <value>] [--source <value>] [--target <value>] [--parent <value>] [--base <value>] [--pipeline <value>] [--conflicts <value>] [--approvals <value>] [--comments <value>] [--comments-file <value>] [--agent <value>] [--author <value>] [--updated <value>] [--role <value>] [--keep <value>]`
- `--change-sync-file <path>`
- `--change-remove <id>`
- `--change-list [--all] [--json]`
- `--changes-names --one <word> --many <words> [--review <words>]`
- `--change-filters [--json] [--change-list] [--ignore-add <repo>]... [--ignore-remove <repo>]... [--max-age-days <n>] [--reset]`
- `--change-autofix [<repo>] [<on|off>] [--json]`

## The Jira lane

- `--jira-sync-file <path>`
- `--jira-clear`

## Watchers

- `--service-beat <id> --label <words> [--every <seconds>] [--error <text>] [--checked <words>] [--found <words>] [--actions-json <json>]`

## Other

- `--plan-reset [--undo]`
- `--plan-finish [<time>] [--clear]`
- `--stories-sync-file <path> [--json]`
- `--merge-queue <pr> [--worktree <abs path>] [--branch <name>] [--agent <agent id>] [--ui-review] [--json]`
- `--merge-queue-list [--json]`
- `--merge-signoff <pr> [--not-signed] [--leftovers <text>] [--rewalked <text>]`
- `--wait-agent <id> [--max <seconds, at most 240>] [--until-done]`
- `--board [--once]`
- `--feedback <text> [--area <area>] [--title <title>] [--state-dir <dir>]`
- `--feedback-flush [--state-dir <dir>]`
- `--worktree-sweep <repo> [--apply]`
- `--help`
- `--serve [--repo <dir>] [--jobs-dir <dir>] [--keep-hours <h>] [--state-dir <dir>] [--web <open|none>] [--board-page <on|off>] [--model <m>] [--compact-at <n>] [--upstream <name=url>]... [--awake <on|off>] [--mac-confirm] [--mac-notify <on|off>] [--compact-when-done] [--finished-in-chat <on|off>] [--rotate-board-key]`

With no command at all, the line is the server's (`--serve`), as the launch agents run it.
