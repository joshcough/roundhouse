// tools/reply-guard.mjs — the reply guard's reading of a turn (story #356: every reply meant for the user reaches the
// chat). The Stop hook (tools/bridge-hook.mjs, replyGuard) reads the session's transcript (JSONL, Claude Code's
// transcript_path) and asks: since the turn's last input (a chat message the watcher printed, GRANT, REPORT, a worker's
// hand-back, a task notice, or a prompt typed at the terminal), did the session send anything to the chat (--say, --done,
// --ask, --agent-done, an AskUserQuestion card)? If not and the turn ends with text, that text is the reply the user never
// saw. Pure functions only: the hook does the reading, the bridge calls and the state.
import fs from "node:fs";

const TAIL_BYTES = 8 * 1024 * 1024; // a turn longer than this is not read whole: the guard then does nothing

// The transcript's last TAIL_BYTES as parsed entries (bad lines skipped).
export function readTail(file, max = TAIL_BYTES) {
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const size = fs.fstatSync(fd).size, n = Math.min(size, max), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    let lines = buf.toString("utf8").split("\n");
    if (n < size) lines = lines.slice(1); // the first line was cut in half
    const entries = [];
    for (const l of lines) { if (!l.trim()) continue; try { entries.push(JSON.parse(l)); } catch {} }
    return {entries};
  } catch { return null; } finally { if (fd !== undefined) try { fs.closeSync(fd); } catch {} }
}

const blocks = m => { const c = m && m.message && m.message.content; return typeof c === "string" ? [{type: "text", text: c}] : Array.isArray(c) ? c.filter(b => b && typeof b === "object") : []; };
const textOf = bs => bs.filter(b => b.type === "text" && typeof b.text === "string").map(b => b.text).join("\n\n");
const resultText = b => typeof b.content === "string" ? b.content : Array.isArray(b.content) ? b.content.filter(x => x && x.type === "text").map(x => String(x.text || "")).join("\n") : "";
const main = e => e && !e.isSidechain && (e.type === "user" || e.type === "assistant");
const hookText = e => e.isMeta || e.hookText || e.isCompactSummary || /^(Stop hook feedback|<system-reminder>)/.test(textOf(blocks(e)).trimStart());
// A turn's input: a user entry with words of its own (not only tool results, not a hook's feedback or a meta line).
const isInput = e => main(e) && e.type === "user" && !hookText(e) && blocks(e).some(b => b.type === "text" && String(b.text).trim());

// A Bash command that sends something to the chat: one of its commands (split at newlines, ;, && and ||) RUNS the bridge's
// CLI (bridge.mjs or its older name, by node, a $CLI-style variable or its own path) with --say, --done, --ask or
// --agent-done (or --no-reply: no reply was meant), or closes a story with a note (stories.mjs close --note echoes to the
// chat). A commit message or a grep that only names "bridge.mjs --say" runs nothing.
const RUNS_CLI = /^\s*(?:\w+=\S*\s+)*(?:(?:nice|nohup|time)(?:\s+-n\s*-?\d+)?\s+)*(?:node\s+)?["']?(?:[^\s"']*\/)?(?:(?:claude-)?bridge\.mjs|\$\{?\w*CLI\w*\}?)["']?(?=\s)/;
const CLI_SEND = /\s--(?:say|done|ask|agent-done|no-reply)(?=\s|=|$)/;
const STORY_NOTE = /^\s*(?:node\s+)?["']?[^\s"']*stories\.mjs["']?\s+close\b.*\s--note\b/;
export const sendsToChat = command => String(command || "").split(/\n|;|&&|\|\|/).some(seg => (RUNS_CLI.test(seg) && CLI_SEND.test(seg)) || STORY_NOTE.test(seg));
const sendsNoNote = command => String(command || "").split(/\n|;|&&|\|\|/).some(seg => (RUNS_CLI.test(seg) && NO_NOTE_RX.test(seg)) || STORY_NOTE.test(seg));
const MESSAGE_RX = /\b(?:TERMINAL MSG|GRANT #|REPORT #|ANSWER #)/; // a watcher line that needs an answer
// The watcher's header lines (tools/ear-core.mjs: only they start at column 0). #367: a turn whose only ones are
// housekeeping (QUEUE READY, MERGE QUEUE, WATCH RENEW, WATCH DUPLICATE) has nothing to tell the user.
const HEADER_RX = /^(TERMINAL MSG|GRANT|ANSWERED|ANSWER|SLASH|AGENT ACTION|REACTION|TODO READY|TODO IDLE|QUEUE READY|STALLED|WORK CHECK|PEER MSG|REPORT|MERGE QUEUE|BRIDGE ROW|QUESTION EXPIRED|LAST|WATCH [A-Z]+)\b/gm;
const QUIET_HEADERS = new Set(["QUEUE READY", "MERGE QUEUE", "WATCH RENEW", "WATCH DUPLICATE"]);
const WORK_TOOLS = new Set(["Agent", "Task", "Edit", "Write", "NotebookEdit"]); // a turn that used one started work: not housekeeping
const NOTICE_RX = /^\s*<task-notification>/; // the input came from a background task (the watcher), not the person
const WATCH_RX = /term-watch\.sh|nr-watch/;
const READ_TOOLS = new Set(["Read", "TaskOutput", "BashOutput"]);
const sends = b => (b.name === "Bash" && sendsToChat(b.input && b.input.command)) || b.name === "AskUserQuestion";
// #387: whatever the command looked like (--todo-add --reply-text, a `B=…bridge.mjs; node $B --say`, --ask, a second
// bridge call after --question-close), a call to the bridge's CLI that delivered a note printed the bridge's receipt for
// it: "note #N delivered" (--say, --ask, --done, --reply-text all print it, only after the bridge stored the note). That
// receipt counts as a send even when a later command in the same call failed. Only a call that names the CLI counts, so
// a `cat` of an old log does not.
const NAMES_CLI = /(?:claude-)?bridge\.mjs|\$\{?\w*CLI\w*\}?/;
const RECEIPT_RX = /\bnote #\d+ (?:delivered|already says this)\b/; // the second (to-do #3267): the bridge refused a repeat, its words are in the chat
const NO_NOTE_RX = /\s--(?:no-reply|agent-done)(?=\s|=|$)/; // sends that leave no note of their own in the inbox
// #384: a task notice that a worker stopped with its own background work still running (an interim notice, no report)
const WAITING_RX = /<summary>[^<]*\bis waiting on its own background work<\/summary>/;
const watcherStart = b => (b.name === "Bash" || b.name === "Monitor") && WATCH_RX.test(String(b.input && b.input.command || "") + " " + String(b.input && b.input.description || ""));
const readOnly = b => READ_TOOLS.has(b.name) || (b.name === "Bash" && /^\s*(cat|tail|head)\s[^;&|<>`$]*$/.test(String(b.input && b.input.command || "")));

// To-do #3267 (the same reply three times): the transcript only shows what a command printed, and `| head -1` cuts the
// receipt. So the hook asks the bridge what was sent since the turn's input (GET /v1/inbox?sent=<since>: {sent, elsewhere})
// and wasSent decides: a note to this app, or the receipt, or a send that leaves no note (--no-reply, a question card, a
// story's note), or a note to another app when the turn called the CLI at all. A command that only looks like a send and
// left nothing in the bridge did not send. bridge: null when it could not be asked: then the transcript alone (turn.sent).
export const wasSent = (turn, bridge) => !bridge ? !!turn.sent
  : bridge.sent > 0 || !!turn.delivered || !!turn.noNote || (bridge.elsewhere > 0 && !!turn.calledCli);

// The turn that began with the input `key` (a refused turn the session has left): as lastTurn, or null when it is out of reach.
export function turnOf(entries, key) {
  const i = entries.findIndex(e => isInput(e) && String(e.uuid || e.promptId || "") === key);
  if (i < 0) return null;
  let j = i + 1; while (j < entries.length && !isInput(entries[j])) j++;
  return lastTurn(entries.slice(i, j));
}

// The turn the transcript ends with: {key, input, since, sent, delivered, noNote, calledCli, text, toolsAfterHook, renewOnly}, or null when no input is in reach.
//   since: when that input came (ms), 0 when the entry has no time
//   key: the input's uuid (it stays the same across a Stop refusal: the hook's feedback is not an input)
//   sent: the turn sent something to the chat (a send whose result is an error, or was denied, did not send), or a
//     call to the CLI printed the bridge's receipt for a delivered note (#387)
//   text: the turn's final text (the assistant's words after its last tool or hook feedback)
//   toolsAfterHook: a tool ran after the last hook feedback (after a refusal: the session went on working)
//   quiet (renewOnly, its old name): a turn that stays silent. #457: any turn that owes the user no reply (owesReply:
//     no typed prompt, no unanswered TERMINAL MSG/ANSWER/GRANT/QUESTION EXPIRED). Before #457 (#367), only a
//     housekeeping turn: its input is a task notice (never a
//     prompt typed by the person) and nothing in it needs an answer (no TERMINAL MSG, GRANT, REPORT, ANSWER), and either
//     - every watcher header seen is QUEUE READY or MERGE QUEUE (maybe with WATCH RENEW/DUPLICATE) and no worker was
//       started and no file edited (QUEUE READY at the worker cap; a merge's worktree cleanup), or
//     - every header seen is WATCH RENEW/DUPLICATE, or none was and the watcher's output was looked at (it died, e.g. VPN),
//       and the turn did nothing but restart the watcher and read output, or
//     - the notice says a worker is waiting on its own background work (#384: interim, no report) and the turn started
//       no worker and edited no file
export function lastTurn(entries, extra = "") {
  let i = entries.length - 1;
  while (i >= 0 && !isInput(entries[i])) i--;
  if (i < 0) return null;
  const input = entries[i], turn = entries.slice(i + 1).filter(main);
  const tools = turn.filter(e => e.type === "assistant").flatMap(e => blocks(e).filter(b => b.type === "tool_use"));
  const resBlocks = turn.filter(e => e.type === "user").flatMap(e => blocks(e).filter(b => b.type === "tool_result"));
  const failed = new Set(resBlocks.filter(b => b.is_error).map(b => b.tool_use_id));
  const results = resBlocks.map(resultText).join("\n");
  const cliCalls = new Set(tools.filter(b => b.name === "Bash" && NAMES_CLI.test(String(b.input && b.input.command || ""))).map(b => b.id));
  const delivered = resBlocks.some(b => cliCalls.has(b.tool_use_id) && RECEIPT_RX.test(resultText(b)));
  let lastHook = -1; turn.forEach((e, j) => { if (e.type === "user" && hookText(e)) lastHook = j; });
  const toolsAfterHook = lastHook >= 0 && turn.slice(lastHook + 1).some(e => e.type === "assistant" && blocks(e).some(b => b.type === "tool_use"));
  const parts = [];
  for (let j = turn.length - 1; j >= 0; j--) {
    const e = turn[j], bs = blocks(e);
    if (e.type !== "assistant" || bs.some(b => b.type === "tool_use")) break; // a tool, its result or hook feedback ends the run
    const t = textOf(bs); if (t.trim()) parts.unshift(t);
  }
  const seen = textOf(blocks(input)) + "\n" + results + "\n" + extra;
  const heads = [...seen.matchAll(HEADER_RX)].map(m => m[1]);
  const fromTask = NOTICE_RX.test(textOf(blocks(input))) && !MESSAGE_RX.test(seen) && heads.every(h => QUIET_HEADERS.has(h));
  const queueish = heads.some(h => h === "QUEUE READY" || h === "MERGE QUEUE");
  const restartOnly = tools.every(b => watcherStart(b) || readOnly(b));
  const earWake = /EAR GUARD WAKE/.test(seen) && !MESSAGE_RX.test(seen) && restartOnly; // EAR GUARD WAKE (story #362): the ear guard woke the session only to restart its watcher
  const inText = textOf(blocks(input));
  const waiting = NOTICE_RX.test(inText) && WAITING_RX.test(inText) && !MESSAGE_RX.test(inText + "\n" + results) && !tools.some(b => WORK_TOOLS.has(b.name)); // #384
  const quiet = earWake || waiting || !owesReply(inText, seen, tools, failed) || fromTask && (queueish ? !tools.some(b => WORK_TOOLS.has(b.name))
    : heads.length ? restartOnly : restartOnly && tools.some(watcherStart) && (!!String(extra).trim() || tools.some(readOnly)));
  return {quiet, renewOnly: quiet, key: String(input.uuid || input.promptId || ""), since: Date.parse(input.timestamp) || 0, input: textOf(blocks(input)), delivered, calledCli: cliCalls.size > 0, noNote: tools.some(b => !failed.has(b.id) && (b.name === "AskUserQuestion" || (b.name === "Bash" && sendsNoNote(b.input && b.input.command)))), sent: delivered || tools.some(b => sends(b) && !failed.has(b.id)), text: parts.join("\n\n").trim(), toolsAfterHook};
}

// #457 (to-do #2201): does this turn owe the user a reply? Only when it handled a message from him that is owed one:
//   - a prompt typed at the terminal (the input is neither a task notice nor a watcher line), or
//   - a TERMINAL MSG, ANSWER, GRANT or QUESTION EXPIRED line the turn saw (its input, the watcher's output or a tool's
//     result) whose row no CLI call of the turn answered (--done n, --read n, --reply n; a call that failed answered nothing).
// Everything else (a task's end, a worker's report, REPORT, PEER MSG, TODO READY/IDLE, WATCH RENEW, QUEUE READY, MERGE
// QUEUE, REACTION...) ends quietly (#1966: no notes for invisible work). Rows the bridge still counts as unanswered are
// the stop guard's owed check (bridge-hook.mjs owedText), not this one.
const OWED_LINE_RX = /^(?:TERMINAL MSG|ANSWER|GRANT|QUESTION EXPIRED) #(\d+)/gm;
const ANSWERS_RX = /\s--(?:done|read|reply)[\s=]+#?(\d+)/g;
function owesReply(inText, seen, tools, failed) {
  const typed = !NOTICE_RX.test(inText) && !new RegExp(HEADER_RX.source, "m").test(inText.trimStart().split("\n")[0]);
  if (typed) return true;
  const answered = new Set(tools.filter(b => b.name === "Bash" && !failed.has(b.id))
    .flatMap(b => String(b.input && b.input.command || "").split(/\n|;|&&|\|\|/).filter(seg => RUNS_CLI.test(seg)))
    .flatMap(seg => [...seg.matchAll(ANSWERS_RX)].map(m => m[1])));
  return [...String(seen).matchAll(OWED_LINE_RX)].some(m => !answered.has(m[1]));
}

// The output file a task notice names (<output-file>…</output-file>), so the hook can look for WATCH RENEW in it.
export const outputFileOf = input => { const m = /<output-file>([^<\n]+)<\/output-file>/.exec(String(input || "")); return m ? m[1].trim() : ""; };
