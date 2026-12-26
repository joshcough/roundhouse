// bridge/cli.mjs — the CLI's one command table and its one parser (convention audit A2,
// docs/plans/2026-12-12-convention-audit.md). Every command main() knows is declared here: its positional arguments
// (name, type, required) and its flags (name, type, required, repeatable). cliParse validates a command line against
// it, so a mistyped command, an unknown flag, a flag with no value or a missing required argument is refused (exit 2,
// with the usage line) before anything is sent, and never starts a server. Text is always a named positional: it may
// come before or after the flags. A value that starts with "--" is given as --flag=value; "--" ends the flags (every
// word after it is a positional, so a note may start with "--").
//
// The server starts only on its own form: `--serve [server flags]`, or (the launch agents' form, kept) a line of
// server flags and no command at all.

const V = (more = {}) => ({type: "value", ...more});
const B = {type: "bool"};
const INT = /^#?\d+$/;

// Flags every command takes: where the bridge is, and the shim's helper switch (a shim's tools/bridge.mjs puts
// --no-claude on every line it runs).
export const GLOBAL_FLAGS = {"--port": V({arg: "port", int: true}), "--host": V({arg: "host"}), "--token": V({arg: "token"}), "--claude": V({arg: "read|full|off"}), "--no-claude": B};

const AGENT_LINKS = {"--story": V({arg: "owner/repo#n|none"}), "--repo": V({arg: "name"}), "--branch": V({arg: "name"}), "--worktree": V({arg: "abs path"}), "--change": V({arg: "changes id"}), "--commits": V({arg: "sha[,sha]"}), "--commit": V({arg: "sha[,sha]"}), "--from-msg": V({arg: "n"})};
const AGENT_ROW = {"--label": V({arg: "short"}), "--model": V({arg: "m"}), "--app": V({arg: "id"}), ...AGENT_LINKS};
const NOTE = {"--from": V({arg: "who"}), "--image": V({arg: "path", repeat: true}), "--reply-to": V({arg: "n|note:n"}), "--closes": V({arg: "to-do[,to-do]"}), "--again": B}; // --again (to-do #3267): send it though it repeats a note of the last 10 minutes
const ID = (name = "id", need = "%c needs the agent's id: %c <id> ...") => ({name, required: true, need});
const CHANGE_ID = {name: "id", required: true, need: "%c needs the change's id: %c 'repo!41'"};
const ROW = {name: "row", type: "int", required: true, need: "%c needs a row number: %c 12"};
const TODO_ID = {name: "to-do", type: "int", required: true, need: "%c needs the to-do's number: %c 3"};
const TODO_FROM = {"--from-msg": V({arg: "n"}), "--from-agent": V({arg: "agents row id"}), "--repo": V({arg: "name"}), "--branch": V({arg: "name"}), "--worktree": V({arg: "abs path"}), "--change": V({arg: "changes id"}), "--url": V({arg: "https link"}), "--commit": V({arg: "sha[,sha]"}), "--files": V({arg: "path[,path]"})};

const AGENT_MSG_NEED = "--agent-msg needs --from main|agent and the text: --agent-msg <id> --from main \"text\"";
const PROGRESS_NEED = "--agent-progress needs whole numbers: --agent-progress <id> <done> <total> \"<last item>\"";
const INSTALL_NEED = "it needs the app, the device and the version: --install-ask \"Notes\" --device \"Kitchen iPad\" --version 1.4";
const BEAT_NEED = "--service-beat needs the watcher's id and --label: --service-beat ci-watch --label \"CI failures\" [--every 300] [--error \"gh: HTTP 502\"]";
const NAMES_NEED = "--changes-names needs --one and --many: --changes-names --one <word> --many <words>";

// The server's own flags (parseOpts), for --serve and the no-command form.
export const SERVE_FLAGS = {
  "--repo": V({arg: "dir"}), "--jobs-dir": V({arg: "dir"}), "--keep-hours": V({arg: "h"}), "--state-dir": V({arg: "dir"}), "--web": V({arg: "open|none"}),
  "--board-page": V({arg: "on|off"}), "--model": V({arg: "m"}), "--compact-at": V({arg: "n"}), "--upstream": V({arg: "name=url", repeat: true}),
  "--awake": V({arg: "on|off"}), "--mac-confirm": B, "--mac-notify": V({arg: "on|off"}),
  "--compact-when-done": B, // the main Claude compacts when all work is finished (bridge/compact.mjs; only inside tmux)
  "--finished-in-chat": V({arg: "on|off"}), // the bridge's Finished notes in Chat too (to-do #3267; default off: the Work tab only)
  "--rotate-board-key": B, // a new board key at this start (bridge/board.mjs boardKeyAt; #141)
};

// name → {pos: [{name, type?, required?, rest?}], flags, text?: the positional that may be left out when --image is given}
export const COMMANDS = {
  // notes and answers (main)
  "--say": {pos: [{name: "text", required: true, orFlag: "--image", need: "--say needs the text of the note (or --image <path>)"}], flags: {...NOTE, "--app": V({arg: "id"})}},
  "--done": {pos: [ROW, {name: "text", required: true, orFlag: "--image", need: "--done needs the text of the answer (or --image <path>); to mark a row seen with no answer: --read <row>"}], flags: NOTE},
  // to-do #242 (msg #384): a question to him as fields; the bridge writes the note and its To do row (POST /v1/questions)
  "--ask": {pos: [{name: "text", required: true, need: "--ask needs the question: --ask \"Which fix?\" --option a --option b --recommend a --title \"Login fix\" [--default a] [--expires 2h] [--context \"why\"]"}], flags: {"--option": V({arg: "answer", repeat: true}), "--recommend": V({arg: "answer"}), "--no-recommendation": V({arg: "reason"}), "--default": V({arg: "answer"}), "--expires": V({arg: "30m|2h|1d|never"}), "--context": V({arg: "text"}), "--your-step": V({arg: "answer whose next step is the user's", repeat: true}), "--no-work": V({arg: "answer that leaves nothing to do", repeat: true}), "--title": V({arg: "short job title", required: true, need: "--ask refused: add --title \"<short job title>\": it names the follow-up row his answer makes (to-do #2469); nothing was sent"}), "--image": V({arg: "path", repeat: true}), "--app": V({arg: "id"}), "--from": V({arg: "who"}), "--todo": V({arg: "row"})}},
  "--react": {pos: [ROW, {name: "emoji"}], flags: {}},
  "--read": {pos: [ROW], flags: {"--no-reply": B}}, // #1554: the bridge refuses a bare --read on his own chat message
  "--forward": {pos: [{name: "text", required: true, need: "--forward needs --app <id> and the text: --forward --app tuner \"text\""}], flags: {"--app": V({arg: "id", required: true, need: "--forward needs --app <id> and the text: --forward --app tuner \"text\""}), "--from-app": V({arg: "id"})}},
  "--peer-send": {pos: [{name: "text", required: true, need: "--peer-send needs the text: --peer-send \"text\" [--to <peer>] [--re <n>]"}], flags: {"--to": V({arg: "peer"}), "--re": V({arg: "n", int: true})}},
  "--status": {pos: [{name: "text"}], flags: {"--app": V({arg: "id"}), "--msg": V({arg: "n", int: true})}},
  "--status-clear": {pos: [], flags: {"--app": V({arg: "id"}), "--msg": V({arg: "n", int: true})}},
  "--plan-reset": {pos: [], flags: {"--undo": B}}, // the plan's usage was reset partway through the week: count from now to its end
  "--plan-finish": {pos: [{name: "time"}], flags: {"--clear": B}}, // the week's use must be done by that time (local, 2026-12-27T09:00), before the reset; --clear: the week's end counts again
  "--deploy-in": {pos: [{name: "seconds", type: "int"}], flags: {"--app": V({arg: "id"})}},
  "--deploy-wait": {pos: [], flags: {"--app": V({arg: "id"})}},
  // when a new version goes on a device (to-do #3300; bridge/installs.mjs, docs/installs.md): an install script asks, then says it is done
  "--install-ask": {pos: [{name: "app", required: true, need: INSTALL_NEED}], flags: {"--device": V({arg: "name", required: true, need: INSTALL_NEED}), "--version": V({arg: "version", required: true, need: INSTALL_NEED})}},
  "--install-done": {pos: [{name: "app", required: true, need: INSTALL_NEED}], flags: {"--device": V({arg: "name", required: true, need: INSTALL_NEED}), "--version": V({arg: "version", required: true, need: INSTALL_NEED})}},
  "--install-go": {pos: [{name: "app"}], flags: {"--device": V({arg: "name"})}},
  "--installs": {pos: [], flags: {"--json": B}},
  // the Agents panel (agentArgs)
  "--agent-start": {pos: [ID()], flags: {...AGENT_ROW, "--brief": V({arg: "text"}), "--brief-file": V({arg: "path"})}},
  "--agent-msg": {pos: [ID(), {name: "text", required: true, need: AGENT_MSG_NEED}], flags: {"--from": V({arg: "main|agent", required: true, need: AGENT_MSG_NEED})}},
  "--agent-status": {pos: [ID(), {name: "step"}], flags: {}},
  "--agent-done": {pos: [ID()], flags: {"--state": V({arg: "done|failed|stopped"}), "--report": V({arg: "text"}), "--report-file": V({arg: "path"}), "--closes": V({arg: "to-do[,to-do]"})}},
  "--agent-paused": {pos: [ID()], flags: {}},
  "--agent-resumed": {pos: [ID()], flags: {}},
  "--agent-label": {pos: [ID(), {name: "text", required: true, need: "--agent-label needs the text: --agent-label <id> \"label\""}], flags: {}},
  "--agent-link": {pos: [ID("row id"), {name: "claude agent id", required: true, need: "--agent-link needs the Claude agent id: --agent-link <row id> <agent id>"}], flags: {}},
  "--agent-queued": {pos: [ID()], flags: AGENT_ROW},
  "--agent-ship": {pos: [ID(), {name: "pending|installed|none", required: true, need: "--agent-ship needs pending, installed or none: --agent-ship <id> installed \"iPad + iPhone\""}, {name: "where"}], flags: {}},
  "--agent-progress": {pos: [ID(), {name: "done", type: "int", required: true, need: PROGRESS_NEED}, {name: "total", type: "int", need: PROGRESS_NEED}, {name: "last item"}], flags: {"--unit": V({arg: "word"})}},
  "--agent-steps": {selfId: true, pos: [ID("id|worktree"), {name: "step", required: true, rest: true, need: "--agent-steps needs the steps: --agent-steps <id> \"Write the parser\" \"Add tests\" (none clears them)"}], flags: {"--self": B}},
  "--agent-step": {selfId: true, pos: [ID("id|worktree"), {name: "n", type: "int", required: true, need: "--agent-step needs the step's number: --agent-step <id> 2 [--undo] (or --agent-step --self 2 in a worker's own Bash)"}], flags: {"--undo": B, "--self": B}},
  "--agent-image": {pos: [ID("row id"), {name: "png|jpg", required: true, rest: true, need: "--agent-image needs a picture: --agent-image <row id> shot.png"}], flags: {}},
  "--agent-update": {pos: [ID()], flags: AGENT_ROW},
  "--agent-link-change": {pos: [ID("row id"), {name: "change id|none", required: true, need: "--agent-link-change needs the change id: --agent-link-change <row id> <change id> (none clears it)"}], flags: {}},
  // the To-do panel (todoArgs)
  "--todo-add": {pos: [{name: "title", required: true, need: "--todo-add needs the title: --todo-add \"Sign in to Xcode\" [--why \"...\" --step \"...\" --step \"...\" --done-when \"...\"] [--kind for-you|result|for-claude|open]"}], flags: {"--why": V({arg: "one line"}), "--step": V({arg: "step (a leading ! tells Claude when ticked)", repeat: true}), "--step-input": V({arg: "label of the value the step before asks for", repeat: true}), "--step-you": V({arg: "a step the user does or answers", repeat: true}), "--step-claude": V({arg: "a step Claude does", repeat: true}), "--step-options": V({arg: "Yes|No: the choices of the --step-you before it", repeat: true}), "--done-when": V({arg: "one line"}), "--detail": V({arg: "text"}), "--detail-file": V({arg: "path"}), "--no-detail": B, "--kind": V({arg: "for-you|result|for-claude|open"}), "--app": V({arg: "id"}), "--note": V({arg: "n"}), "--waits-on": V({arg: "list"}), "--closes-on": V({arg: "list"}), "--order": V({arg: "n"}), "--priority": V({arg: "high|normal|low"}), "--not-before": V({arg: "ISO time|48h"}), "--every": V({arg: "24h|daily 07:00|mon 09:00|weekdays 09:00"}), "--attention": V({arg: "money|data|others|irreversible|against-pref|failure"}), "--image": V({arg: "path", repeat: true}), "--reply": V({arg: "msg n"}), "--reply-app": V({arg: "app id"}), "--reply-text": V({arg: "the note, with {row} where the new row's number goes"}), "--story": V({arg: "owner/repo#n"}), "--group": V({arg: "name"}), "--part": V({arg: "a part of the job (one PR)", repeat: true}), ...TODO_FROM}},
  "--todo-story": {pos: [TODO_ID, {name: "owner/repo#n|none", required: true, need: "--todo-story needs the story or none: --todo-story <to-do> owner/repo#12"}], flags: {}}, // docs/stories.md: the story this row works on
  "--todo-group": {pos: [TODO_ID, {name: "name|none", required: true, need: "--todo-group needs the group's name or none: --todo-group <to-do> \"Release prep\""}], flags: {}}, // story #358: the hand-made group the To-do panel draws it under
  "--todo-image": {pos: [TODO_ID, {name: "png|jpg", required: true, rest: true, need: "--todo-image needs a picture: --todo-image <to-do> shot.png"}], flags: {}},
  "--todo-done": {pos: [TODO_ID], flags: {"--force": B, "--attention": V({arg: "money|data|others|irreversible|against-pref|failure"})}},
  "--todo-undo": {pos: [TODO_ID], flags: {}},
  "--todo-title": {pos: [TODO_ID, {name: "title", required: true, rest: true, need: "--todo-title needs the new title: --todo-title <to-do> \"Release format: both changes\""}], flags: {}}, // roundhouse#485: rename a row (this Mac only)
  "--todo-step": {pos: [TODO_ID, {name: "step", type: "int", required: true, need: "--todo-step needs the step's number: --todo-step <to-do> 2 [--undo]"}], flags: {"--value": V({arg: "text"}), "--undo": B, "--force": B}}, // to-do #295
  "--todo-pass": {pos: [TODO_ID, {name: "what he must do or answer", required: true, need: "--todo-pass needs the step: --todo-pass <to-do> \"Do you use the note model on this Mac?\" [--step-options \"Yes|No\"]"}], flags: {"--step-options": V({arg: "Yes|No"}), "--step-input": V({arg: "label"})}}, // lanes: the row moves to his lane
  "--todo-later": {pos: [TODO_ID], flags: {}}, // story #253: park it in Later, keeping whose it is
  "--todo-now": {pos: [TODO_ID], flags: {}}, // story #253: bring it back from Later to its owner's column
  "--todo-dismiss": {pos: [TODO_ID], flags: {}},
  "--todo-delete": {pos: [TODO_ID], flags: {}},
  "--todo-part": {pos: [TODO_ID, {name: "title|n", required: true, need: "--todo-part needs a title or a part number: --todo-part <to-do> \"<title>\" | --todo-part <to-do> 2 --agent <id> --change <id> --park"}], flags: {"--agent": V({arg: "agent id|none"}), "--change": V({arg: "change id|none"}), "--title": V({arg: "text"}), "--park": B, "--unpark": B, "--done": B, "--undo": B}}, // story #460
  "--todo-start": {pos: [TODO_ID], flags: {"--agent": V({arg: "agent id|none", required: true, need: "--todo-start needs the agent: --todo-start <to-do> --agent <agent id> (or --agent none to clear)"})}},
  "--todo-block": {pos: [TODO_ID], flags: {"--waits-on": V({arg: "list"}), "--closes-on": V({arg: "list"})}},
  "--todo-unblock": {pos: [TODO_ID], flags: {"--waits-on": V({arg: "list"})}},
  "--todo-order": {pos: [TODO_ID, {name: "n", type: "int", required: true, need: "--todo-order needs the step number: --todo-order <to-do> 2 (0 clears it)"}], flags: {}},
  "--todo-priority": {pos: [TODO_ID, {name: "high|normal|low", required: true, need: "--todo-priority <to-do> takes high, normal or low"}], flags: {"--force": B}},
  "--todo-closes-on": {pos: [TODO_ID, {name: "list|none", required: true, need: "--todo-closes-on needs the list or none: --todo-closes-on <to-do> change:<id>:merged,agent:<id>:done"}], flags: {}},
  "--todo-every": {pos: [TODO_ID, {name: "schedule|none", required: true, need: "--todo-every needs the schedule or none: --todo-every <to-do> \"daily 07:00\" (or 24h, mon 09:00, weekdays 09:00, none)"}], flags: {}}, // story #324
  "--todo-pause": {pos: [TODO_ID], flags: {}}, // story #324: a recurring row stops coming back
  "--todo-resume": {pos: [TODO_ID], flags: {}}, // story #324: and starts again, from now
  "--todo-not-before": {pos: [TODO_ID, {name: "time|none", required: true, need: "--todo-not-before needs the time or none: --todo-not-before <to-do> 2026-12-14T21:00 (or 48h, or none)"}], flags: {}},
  "--todo-list": {pos: [], flags: {"--all": B, "--ready": B, "--idle": B, "--short": B, "--kind": V({arg: "kind"})}},
  "--todo-sync-file": {pos: [{name: "path", required: true, need: "--todo-sync-file needs a file: --todo-sync-file rows.json"}], flags: {}},
  "--question-close": {pos: [TODO_ID], flags: {"--decided": V({arg: "text", required: true, need: "--question-close needs what Claude decided: --question-close <to-do> --decided \"went with blue\""}), "--attention": V({arg: "money|data|others|irreversible|against-pref|failure"})}},
  // the Changes panel (changeArgs)
  "--change-upsert": {pos: [CHANGE_ID], flags: Object.fromEntries([...["--title", "--state", "--url", "--repo", "--ref", "--source", "--target", "--parent", "--base", "--pipeline", "--conflicts", "--approvals", "--comments", "--comments-file", "--agent", "--author", "--updated", "--role", "--keep"].map(f => [f, V()])])},
  "--change-sync-file": {pos: [{name: "path", required: true, need: "--change-sync-file needs a file: --change-sync-file rows.json"}], flags: {}},
  "--change-remove": {pos: [CHANGE_ID], flags: {}},
  "--change-list": {pos: [], flags: {"--all": B, "--json": B}},
  "--changes-names": {pos: [], flags: {"--one": V({arg: "word", required: true, need: NAMES_NEED}), "--many": V({arg: "words", required: true, need: NAMES_NEED}), "--review": V({arg: "words"})}},
  // --change-list on --change-filters: the poll asks `--change-filters --json --change-list` so that a bridge from before
  // the filters answers its --change-list (should-fix 3); here it changes nothing
  "--change-filters": {pos: [], flags: {"--json": B, "--change-list": B, "--ignore-add": V({arg: "repo", repeat: true}), "--ignore-remove": V({arg: "repo", repeat: true}), "--max-age-days": V({arg: "n"}), "--reset": B}},
  // auto-fix (story #327, bridge/autofix.mjs): no args lists the repos that are on; <repo> on|off switches one
  "--change-autofix": {pos: [{name: "repo"}, {name: "on|off"}], flags: {"--json": B}},
  // the Jira lane (jiraArgs)
  "--jira-sync-file": {pos: [{name: "path", required: true, need: "--jira-sync-file needs a file: --jira-sync-file lists.json"}], flags: {}},
  "--jira-clear": {pos: [], flags: {}},
  // the stories list (bridge/stories-store.mjs): the Stories watcher's snapshot (tools/stories-poll.mjs)
  "--stories-sync-file": {pos: [{name: "path", required: true, need: "--stories-sync-file needs a file: --stories-sync-file stories.json"}], flags: {"--json": B}},
  // Watchers (bridge/watchers.mjs, to-do #480): a job that runs on a schedule reports the end of each pass
  // the merge queue and the warm waits (to-do #1042; bridge/mergequeue.mjs, docs/one-ai-brief.md "Warm waits")
  "--merge-queue": {pos: [{name: "pr", required: true, need: "--merge-queue needs the PR: --merge-queue <PR URL> --worktree <abs path> [--branch b] [--agent <id>] [--ui-review]"}], flags: {"--worktree": V({arg: "abs path"}), "--branch": V({arg: "name"}), "--agent": V({arg: "agent id"}), "--ui-review": B, "--json": B}},
  "--merge-queue-list": {pos: [], flags: {"--json": B}},
  "--merge-signoff": {pos: [{name: "pr", required: true, need: "--merge-signoff needs the PR: --merge-signoff <PR URL> [--rewalked \"<what the reviewer re-walked>\"] [--not-signed --leftovers \"<what is left>\"]"}], flags: {"--not-signed": B, "--leftovers": V({arg: "text"}), "--rewalked": V({arg: "text"})}},
  "--wait-agent": {pos: [ID()], flags: {"--max": V({arg: "seconds, at most 240", int: true}), "--until-done": B}},
  "--service-beat": {pos: [{name: "id", required: true, need: BEAT_NEED}], flags: {"--label": V({arg: "words", required: true, need: BEAT_NEED}), "--every": V({arg: "seconds", int: true}), "--error": V({arg: "text"}), "--checked": V({arg: "words"}), "--found": V({arg: "words"}), "--actions-json": V({arg: "json"})}},
  // no bridge request of their own: the terminal board (termboard.mjs) and feedback as a GitHub issue (feedback.mjs)
  "--board": {pos: [], flags: {"--once": B}},
  "--feedback": {pos: [{name: "text", required: true}], flags: {"--area": V({arg: "area"}), "--title": V({arg: "title"}), "--state-dir": V({arg: "dir"})}},
  "--feedback-flush": {pos: [], flags: {"--state-dir": V({arg: "dir"})}},
  "--worktree-sweep": {pos: [{name: "repo", required: true, need: "--worktree-sweep needs the repo folder: --worktree-sweep /path/to/repo [--apply]"}], flags: {"--apply": B}},
  "--help": {pos: [], flags: {}},
  // the server
  "--serve": {pos: [], flags: SERVE_FLAGS, serve: true},
};
const ALIASES = {"serve": "--serve", "-h": "--help"};

const flagUsage = (name, f) => { const s = f.type === "bool" ? name : name + " <" + (f.arg || "value") + ">"; return f.required ? s : "[" + s + "]" + (f.repeat ? "..." : ""); };
const posUsage = p => { const s = "<" + p.name + ">" + (p.rest ? "..." : ""); return p.required ? s : "[" + s + "]"; };
export function cliUsage(cmd) {
  const c = COMMANDS[cmd];
  return [cmd, ...c.pos.map(posUsage), ...Object.entries(c.flags).map(([n, f]) => flagUsage(n, f))].join(" ");
}
export function cliHelp() {
  return "usage: one command per line; " + Object.keys(GLOBAL_FLAGS).join(" ") + " go with any of them.\n" +
    Object.keys(COMMANDS).map(c => "  " + cliUsage(c)).join("\n") +
    "\n  (no command: the server, with the --serve flags; the launch agents' form)";
}

// The nearest command name, for "did you mean" (edit distance at most 2).
function nearest(word, names = Object.keys(COMMANDS)) {
  const d = (a, b) => { const m = Array.from({length: a.length + 1}, (_, i) => [i, ...Array(b.length).fill(0)]); for (let j = 1; j <= b.length; j++) m[0][j] = j; for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); return m[a.length][b.length]; };
  let best = null, bd = 3; for (const c of names) { const x = d(word, c); if (x < bd) { bd = x; best = c; } }
  return best;
}

export class CliError extends Error {}
const needText = (need, cmd) => need ? need.replaceAll("%c", cmd) : "";
const fail = (msg, cmd) => { throw new CliError(msg + (cmd ? "\nusage: " + cliUsage(cmd) : "")); };

// The words after `node <script>`: the shims pass the whole process.argv (server.mjs "profile shape"); a test or a
// caller that already cut them off passes the words alone.
export function cliWords(argv) {
  const a = [...(argv || [])].map(String);
  const whole = a.length >= 2 && ((a[0] === process.argv[0] && a[1] === process.argv[1]) || (!a[0].startsWith("-") && /\.[cm]?js$/.test(a[1])));
  return whole ? a.slice(2) : a;
}

// cliParse(argv) → {cmd, spec, pos: {name: value}, list: [positionals], has(flag), get(flag, dflt), all(flag), canon}
// (canon: the line again as [cmd, positionals..., flags...], for the readers that take an argv: parseOpts, termboard,
// feedback). Throws CliError naming what is wrong, with the command's usage line.
export function cliParse(argv) {
  const words = cliWords(argv);
  const cmds = words.map((w, i) => [w, i]).filter(([w]) => COMMANDS[ALIASES[w] || w]);
  let cmd, at = -1;
  if (cmds.length) [cmd, at] = [ALIASES[cmds[0][0]] || cmds[0][0], cmds[0][1]];
  const serveImplicit = !cmd;
  if (serveImplicit) {
    const first = words.find(w => w.startsWith("-") && w !== "--" && !(w.split("=")[0] in SERVE_FLAGS) && !(w.split("=")[0] in GLOBAL_FLAGS));
    if (first) { const n = nearest(first.split("=")[0]); fail("unknown command " + first.slice(0, 60) + (n ? " (did you mean " + n + "?)" : "") + ": no server was started; --help lists the commands"); }
    cmd = "--serve";
  }
  const spec = COMMANDS[cmd], flags = {...GLOBAL_FLAGS, ...spec.flags};
  const list = [], got = new Map();
  for (let k = 0, rest = false; k < words.length; k++) {
    const w = words[k];
    if (k === at) continue;
    if (rest || !w.startsWith("-") || w === "-" || /^-\d/.test(w)) { list.push(w); continue; }
    if (w === "--") { rest = true; continue; }
    const eq = w.indexOf("="), name = eq > 0 ? w.slice(0, eq) : w, f = flags[name];
    if (!f) {
      if (COMMANDS[name]) fail("one command per line: " + cmd + " and " + name, cmd);
      const n = nearest(name, Object.keys(flags));
      fail("unknown flag " + name.slice(0, 60) + " for " + cmd + (n ? " (did you mean " + n + "?)" : "") + (spec.serve ? "" : "; nothing was sent"), cmd);
    }
    let v;
    if (f.type === "bool") { if (eq > 0) fail(name + " takes no value", cmd); v = true; }
    else if (eq > 0) v = w.slice(eq + 1);
    else {
      v = words[k + 1];
      if (v === undefined || k + 1 === at) fail(name + " needs a value", cmd);
      if (v.startsWith("--") && v !== "--") fail(name + " needs a value, not " + v.slice(0, 40) + " (a value that starts with -- goes as " + name + "=<value>)", cmd);
      k++;
    }
    if (f.int && !/^\d+$/.test(v)) fail(name + " takes a whole number, not " + String(v).slice(0, 40), cmd);
    if (got.has(name) && !f.repeat) fail(name + " given twice", cmd);
    got.set(name, [...(got.get(name) || []), v]);
  }
  if (spec.selfId && got.has("--self")) list.unshift("."); // --agent-step --self <n>: stands in for the id (the bridge finds the caller's own row: to-do #737)
  for (const [n, f] of Object.entries(flags)) if (f.required && !got.has(n)) fail(needText(f.need, cmd) || cmd + " needs " + n, cmd);
  const pos = {};
  spec.pos.forEach((p, k) => {
    const v = p.rest ? list.slice(k) : list[k];
    const missing = p.rest ? !v.length : v == null || (p.required && !String(v).trim());
    if (missing && p.required && !(p.orFlag && got.has(p.orFlag))) fail(needText(p.need, cmd) || cmd + " needs <" + p.name + ">" + (p.orFlag ? " (or " + p.orFlag + ")" : ""), cmd);
    if (!missing && p.type === "int" && !INT.test(String(v).trim())) fail(needText(p.need, cmd) || cmd + ": <" + p.name + "> is a number, not " + String(v).slice(0, 40), cmd);
    if (v != null && !(p.rest && !v.length)) pos[p.name] = v;
  });
  const takes = spec.pos.some(p => p.rest) ? Infinity : spec.pos.length;
  if (list.length > takes) fail((serveImplicit ? "unknown command " : cmd + " takes " + (takes ? "only " + spec.pos.map(posUsage).join(" ") + "; unexpected " : "no words; unexpected ")) + JSON.stringify(list[takes]).slice(0, 60) + (serveImplicit ? ": no server was started; --help lists the commands" : ""), serveImplicit ? null : cmd);
  const has = n => got.has(n), get = (n, d) => got.has(n) ? got.get(n)[0] : d, all = n => got.get(n) || [];
  const canon = [...(spec.serve ? [] : [cmd]), ...list, ...[...got].flatMap(([n, vs]) => vs.flatMap(v => v === true ? [n] : [n, v]))];
  return {cmd, spec, pos, list, has, get, all, canon, implicitServe: serveImplicit};
}
