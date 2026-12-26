// tools/ear-core.mjs — the watcher's row format and cursor, for the hooks that hand rows to the session (#1753).
// formatRows is the ONE formatter: tools/term-watch.sh pipes the bridge's answer to `node ear-core.mjs --format <cursor
// file>` and the hooks call formatRows, so the two printers cannot drift. A row with a kind this file does not know
// prints as "BRIDGE ROW #n (kind k, not from the user)", never as TERMINAL MSG (that is the user's own words). Header lines (TERMINAL MSG / GRANT / ANSWERED / AGENT ACTION / REACTION / TODO READY / QUEUE READY / STALLED, and REPEAT / DEVICE right under a TERMINAL MSG) are
// the only lines at column 0; every continuation line of a row's text is indented two spaces (review 2026-12-03, F1).
// ANSWER is a question card answered after its hook stopped waiting (work-ready plan A2); SLASH follows the rows when a
// message the person typed starts with /name (A4): the name is checked against SLASH_NAME, never the text echoed.
import fs from "node:fs";
import path from "node:path";
import {PEER_NO_AUTHORITY} from "../bridge/peer.mjs";
import {repeatLine, deviceLine, tapRow} from "../bridge/repeat.mjs";
import {onText} from "../bridge/whole-text.mjs";
import {DEFAULT_APP, DEFAULT_APPS, currentApp} from "./apps.mjs";

export const AI_APPS = process.env.BRIDGE_AI_APPS || DEFAULT_APPS; // the hook's own set of apps (BRIDGE_AI_APPS overrides): one cursor, term-seen-ai
// Words the person's own dictation gets wrong (app names, project names) are a setting, empty by default:
// BRIDGE_DICTATION_HINTS='"cooper netties" = Kubernetes; "blue moan" = Blue Moon' (one line, at most 400 characters).
export const dictatedLine = (env = process.env) => {
  const hints = String(env.BRIDGE_DICTATION_HINTS || "").replace(/\s+/g, " ").trim().slice(0, 400).replace(/[;.\s]+$/, "");
  return 'DICTATED: read for meaning, not the letter: "get hub" = GitHub;' + (hints ? " " + hints + ";" : "") + " a phrase may repeat.";
};
export const DICTATED = dictatedLine({});

// Python's str.splitlines() boundaries: \n \r \r\n \v \f \x1c \x1d \x1e \x85
const LINES = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
function flat(s) {
  const parts = String(s == null ? "" : s).split(LINES);
  if (parts.length > 1 && parts[parts.length - 1] === "") parts.pop(); // splitlines drops one trailing empty line
  return parts.join("\n  ");
}
// every kind the bridge writes into the terminal queue; none of them is the user's words (a row of his has no kind).
// tests/ear.test.mjs walks bridge/server.mjs and fails on a terminalAdd kind missing here.
export const ROW_KINDS = {grant: {user: false}, answer: {user: false}, fyi: {user: false}, agent: {user: false}, todoready: {user: false}, queueready: {user: false}, workers: {user: false}, todoidle: {user: false}, stalled: {user: false}, workcheck: {user: false}, qexpired: {user: false}, peer: {user: false}, reaction: {user: false}, merge: {user: false}, report: {user: false}, disk: {user: false}, processes: {user: false}, installs: {user: false}};
// The rows that END the classic watcher (term-watch.sh without --stream): every row, except the bridge's pure FYIs that
// need nothing (ANSWERED by the helper, MERGE QUEUE). #1421: notices held for WATCH RENEW (QUEUE READY, WORK CHECK) were
// read hours late or filtered out, and the coordinator sat idle beside ready work and dead rows. Since the Stop hook
// refuses a turn's end with no watcher running, a watcher that exits on a notice is restarted (the 2026-12-15 reason to
// hold them is gone). A held FYI is printed with the next row that wakes, or at WATCH RENEW. --stream prints every row
// at once and never exits on any.
export const HOLD_KINDS = new Set(["fyi", "merge"]);
export const WAKE_KINDS = new Set(Object.keys(ROW_KINDS).filter(k => !HOLD_KINDS.has(k)));
export const wakes = m => !m.kind || !HOLD_KINDS.has(m.kind); // an unknown kind wakes too
const isGrant = m => m.kind === "grant" && !!m.ask;
const isAnswer = m => m.kind === "answer" && !!m.ask;
// a skill or command name right at the start of a message the person typed in an app (acked, no kind, not forwarded)
export const SLASH_NAME = /^[ \t]*\/([A-Za-z0-9][A-Za-z0-9_.:-]{0,79})(?=[ \t\r\n]|$)/;
const slashOf = m => !m.kind && m.acked && !m.fwd ? (SLASH_NAME.exec(String(m.text == null ? "" : m.text)) || [])[1] : undefined;

// rows → the watcher's lines (no LAST line). again: mark each header "(again)" — a row the session was handed before.
export function formatRows(msgs, {again = false} = {}) {
  const out = [], tag = again ? " (again)" : "";
  for (const m of msgs) {
    const app = flat(currentApp(m.app || DEFAULT_APP));
    if (isGrant(m)) { out.push(`GRANT #${m.id} [${app}]${tag} (ask ${flat(m.ask)}): ${flat(m.text)}`); continue; }
    if (isAnswer(m)) { out.push(`ANSWER #${m.id} [${app}]${tag} (question ${flat(m.ask)}): ${flat(m.text)}`); continue; }
    if (m.kind === "fyi") { out.push(flat(m.text) + " (already answered, no --done)"); continue; }
    if (m.kind === "agent") { out.push(`AGENT ACTION #${m.id}${tag} ${flat(m.text)}`); continue; }
    if (m.kind === "todoready") { const td = m.todo || {}; out.push(`TODO READY #${flat(td.id == null ? "" : td.id)} [${flat(td.kind || "")}]${tag} ${flat(m.text)}`); continue; }
    if (m.kind === "queueready") { out.push(`QUEUE READY${tag}: ${flat(m.text)}`); continue; } // bridge/queue.mjs (to-do #75)
    if (m.kind === "workers") { const t = flat(m.text).split("\n")[0]; out.push(/^Workers changed on the board: /.test(t) ? t + tag : `BRIDGE ROW #${m.id} [${app}]${tag} (kind workers, not from the user): ${flat(m.text)}`); continue; } // bridge/pacing.mjs workersLine: one line the bridge built
    if (m.kind === "todoidle") { out.push(`TODO IDLE${tag}: ${flat(m.text)}`); continue; } // bridge/todos.mjs todoIdleLine: Claude's rows with no worker, no wait
    if (m.kind === "stalled") { const t = flat(m.text).split("\n")[0]; out.push(/^STALLED agent /.test(t) ? t + tag : `BRIDGE ROW #${m.id} [${app}]${tag} (kind stalled, not from the user): ${flat(m.text)}`); continue; } // bridge/agents.mjs stallLine (to-do #176): one line the bridge built
    if (m.kind === "workcheck") { const t = flat(m.text).split("\n")[0]; out.push(/^WORK CHECK (?:agent|job) /.test(t) ? t + tag : `BRIDGE ROW #${m.id} [${app}]${tag} (kind workcheck, not from the user): ${flat(m.text)}`); continue; } // bridge/workcheck.mjs workCheckLine (story #170): one line the bridge built
    if (m.kind === "report") { out.push(`REPORT #${m.id} [${app}]${tag} (the bridge's, not from the user): ${flat(m.text)}`); continue; } // bridge/reports.mjs (to-do #1049): a worker report that needs judgment; a clean one never makes a row
    if (m.kind === "merge") { out.push(`MERGE QUEUE${tag}: ${flat(m.text)} (no reply needed; clean up its worktree when you next pass)`); continue; } // bridge/mergequeue.mjs (to-do #1042): one line per merge the queue made or saw
    if (m.kind === "processes") { const t = flat(m.text).split("\n")[0]; out.push(/^QUIET TEST: /.test(t) ? t + tag : `BRIDGE ROW #${m.id} [${app}]${tag} (kind processes, not from the user): ${flat(m.text)}`); continue; } // tools/watch-processes.mjs: a running job's test that went quiet (story #569)
    if (m.kind === "installs") { const t = flat(m.text).split("\n")[0]; out.push(/^INSTALL NOW: /.test(t) ? t + tag : `BRIDGE ROW #${m.id} [${app}]${tag} (kind installs, not from the user): ${flat(m.text)}`); continue; } // bridge/installs.mjs installLine (to-do #3300): one line the bridge built
    if (m.kind === "qexpired") { const td = m.todo || {}, id = flat(td.id == null ? "" : td.id), title = flat(m.text).replace(/"/g, "'"); out.push(td.default ? `QUESTION EXPIRED #${id} [${app}]${tag}: "${title}" went with "${flat(td.default)}" (he did not answer in time; act on that default)` : `QUESTION EXPIRED #${id} [${app}]${tag}: "${title}" had no default: pick the safest, then record it: --question-close ${id} --decided "<your pick>"`); continue; } // docs/plans/2026-12-11-question-expiry.md
    if (m.kind === "peer") { const pr = m.peer || {}, rr = pr.re || {}; out.push(`PEER MSG #${m.id} from ${flat(pr.from || "?")} Claude${tag}${rr.snippet ? ` (reply to your "${flat(rr.snippet).replace(/"/g, "'")}")` : ""} (${PEER_NO_AUTHORITY} Reply: --peer-send --re ${m.id} "text"; or --read ${m.id}):`, "  " + flat(m.text)); continue; } // peer mailbox: the other bridge's AI, never the user
    if (m.kind === "reaction") { const rx = m.react || {}, on = rx.agent ? `${rx.work === "job" ? "job" : "agent"} ${flat(rx.agent)}` : `note #${flat(rx.note == null ? "" : rx.note)}`; out.push(`REACTION #${m.id} [${app}]${tag} ${rx.off ? "un-reacted " : ""}${flat(rx.emoji || "")} on ${on}: "${flat(m.text)}"`); continue; } // on a note, or on a Work row (story #170: react.agent, the row's id)
    if (m.kind) { out.push(`BRIDGE ROW #${m.id} [${app}]${tag} (kind ${flat(m.kind)}, not from the user): ${flat(m.text)}`); continue; } // a kind this file has no line for (or a grant/answer without its ask id): never his words
    const r = m.replyTo || {};
    const q = t => flat(t || "").replace(/"/g, "'"); // a title's own double quotes print as ', as term-watch.sh: only the watcher closes the quote
    // the row a reply names, before his words (#1856/#2013 to-do; reply everywhere: a Work row or an MR; to-do #2148: a Work card's story or Jira ticket), titles from the store
    const st = r.kind === "todo" && r.step && typeof r.step === "object" && +r.step.n > 0 ? r.step : null; // his tick of a step (to-do #295)
    const reTodo = st ? `[re to-do #${flat(r.id)} step ${flat(Math.floor(+st.n))}/${flat(Math.floor(+st.of) || "?")} "${q(st.text)}"] `
      : r.kind === "todo" && r.id ? `[re to-do #${flat(r.id)} "${q(r.snippet)}"] `
      : r.kind === "agent" && r.agent ? `[re ${["agent", "job", "service"].includes(r.work) ? r.work : "agent"} ${flat(r.agent)} "${q(r.snippet)}"] `
      : r.kind === "process" && r.process ? `[re process ${flat(r.process)} "${q(r.snippet)}"] ` // story #569: a row of Work's Processes list
      : r.kind === "story" && r.ref ? `[re story ${flat(r.ref)}] `
      : r.kind === "ticket" && r.ref ? `[re ticket ${flat(r.ref)}${r.snippet && r.snippet !== r.ref ? ` "${q(r.snippet)}"` : ""}] `
      : r.kind === "change" && r.change ? `[re change ${flat(r.change)} "${q(r.snippet)}"] ` : "";
    const rep = reTodo ? "" : r.id || r.snippet ? ` (reply to ${r.kind !== "msg" ? "note" : "his message"}${r.id ? " #" + flat(r.id) : ""}: "${flat(r.snippet || "")}")` : "";
    const fwd = m.fwd ? ` (forwarded from ${flat(m.fwd)})` : "";
    const src = m.src ? ` (from ${flat([m.src, m.label].filter(Boolean).join(" · "))})` : "";
    const tap = m.tap === true ? " (sent by a button on the board)" : ""; // to-do #3047: not his typed or dictated words
    const quick = m.quick ? " (the bridge already sent a quick offline answer)" : "";
    const shot = m.shot ? `  [screenshot: ${flat(m.shot)}]` : "";
    // the kind of device is not known ("App"): its own name beside it, so the coordinator can tell which machine it is (to-do #3047)
    const own = m.origin && m.origin.label === "App" ? String(m.origin.name || "").replace(/[\s\x00-\x1f\x7f[\]()"]+/g, " ").trim().slice(0, 40) : "";
    const from = m.origin && typeof m.origin === "object" && m.origin.label ? ` · ${String(m.origin.label).replace(/[\x00-\x1f\x7f]+/g, " ").trim().slice(0, 40)}${own ? ` (${own})` : ""}` : ""; // the sending device (to-do #1322), as the board's chat names it; none on an older row
    out.push(`TERMINAL MSG #${m.id} [${app}${from}]${tag}${fwd}${src}${tap}${quick}${rep}: ${reTodo}${flat(m.text)}${shot}`);
    // to-do #2448 (bridge/repeat.mjs): he sent this before and the answer missed; an install ask from a phone or iPad
    const rp = Array.isArray(m.repeatOf) && !tapRow(m) ? m.repeatOf.filter(i => +i > 0).map(i => Math.floor(+i)) : [];
    if (rp.length) out.push(repeatLine(rp));
    const dl = deviceLine(m);
    if (dl) out.push(dl);
    // issue #435: a Work card's Reply names the row its header calls stuck, waiting, needs you or failed
    const ab = ["todo", "agent", "story", "ticket"].includes(r.kind) && r.about && typeof r.about === "object" && r.about.agent ? r.about : null;
    if (ab) out.push(`  about: ${{stuck: "stuck", waiting: "waiting", "needs-you": "needs you", failed: "failed"}[ab.why] || "about"} ${["agent", "job", "service"].includes(ab.work) ? ab.work : "agent"} ${flat(ab.agent)} "${q(ab.snippet)}"`);
    if (r.kind === "process" && r.process && Array.isArray(r.facts) && r.facts.length) out.push(`  process ${flat(r.process)} facts (as of this message): ${r.facts.map(x => flat(x)).join("; ")}`);
    // plan item 10: the bridge's facts on a To-do reply (kind, priority, status, worker, waits), indented: data, never a header
    const f = r.kind === "todo" && r.id && r.facts && typeof r.facts === "object" ? r.facts : null;
    if (f) {
      const parts = [`kind ${flat(f.kind || "")}`, `priority ${flat(f.priority || "")}`, `status ${flat(f.status || "")}`];
      if (f.worker && f.worker.agent) parts.push(`worker ${flat(f.worker.agent)} "${q(f.worker.label || "")}"${f.worker.st ? ` (${flat(f.worker.st)})` : ""}`);
      if (Array.isArray(f.waits) && f.waits.length) parts.push(`waits on ${f.waits.map(w => flat(w)).join(", ")}`);
      out.push(`  to-do #${flat(r.id)} facts (as of this message): ${parts.join("; ")}`);
    }
    // story #361: this message answered a question (his reply, or a plain message naming the lone open question's option):
    // it is closed with his words; a card's answer already went to the Claude that asked it
    for (const an of Array.isArray(r.answered) ? r.answered.slice(0, 5) : []) {
      if (!an || !(+an.todo > 0)) continue;
      out.push(`  answered: question to-do #${flat(Math.floor(+an.todo))} closed with "${q(an.answer)}"` + (an.card ? " (a card: the answer already went to the session that asked it; do not act on it twice)" : ""));
    }
    // to-do #2487: his reply asked something back, so its question stays open (no follow-up row): answer him first
    for (const so of Array.isArray(r.stillOpen) ? r.stillOpen.slice(0, 5) : []) {
      if (!so || !(+so.todo > 0)) continue;
      out.push(`  still open: question to-do #${flat(Math.floor(+so.todo))} is not answered: his reply asks something back. Answer him; the question closes on his pick${so.card ? "" : " or your --question-close"}`);
    }
    // to-do #1052: his pick answered a question, and the bridge made (or linked) its follow-up row: name it and how it closes
    for (const fu of Array.isArray(r.followUps) ? r.followUps.slice(0, 5) : []) {
      if (!fu || !(+fu.todo > 0)) continue;
      const n = flat(Math.floor(+fu.todo));
      out.push(fu.for === "you"
        ? `  answered: follow-up to-do #${n} "${q(fu.title)}" is his step (it waits in his lane until he ticks it)`
        : `  answered: follow-up to-do #${n} "${q(fu.title)}" is yours to do (brief its worker with "To-do: #${n}": it closes when that work lands; nothing to do: --todo-done ${n})`);
    }
  }
  // again (a row handed over before, shown once more at Stop or after a compaction): the skill may already have run, and
  // "run it now" a second time would repeat its side effects, so the line asks first (code review of batch 2)
  for (const m of msgs) { const name = slashOf(m); if (name) out.push(again
    ? `SLASH: #${m.id} starts with /${name} (again). If you already ran that skill for this message, do not run it again; if you have not, run it now with the Skill tool (skill "${name}", arguments: the rest).`
    : `SLASH: #${m.id} starts with /${name}. Run that skill now with the Skill tool (skill "${name}", arguments: the rest). If no such skill exists, say so in the reply; do not run a different one.`); }
  if (msgs.some(m => !m.kind && m.tap !== true)) out.push(dictatedLine()); // only his own rows (no kind, no button's) can be dictated
  return out;
}

// The default watcher's cursor (the last row id handed to the session). null when missing or unreadable.
export const cursorFile = state => process.env.TERM_SEEN || path.join(state, "term-seen-ai");
export function readCursor(state) {
  try { const n = parseInt(fs.readFileSync(cursorFile(state), "utf8").trim(), 10); return Number.isFinite(n) && n >= 0 ? n : null; } catch { return null; }
}
// Moves the cursor forward only (never back), by write + rename so a reader never sees half a number.
export function advanceCursor(state, last) {
  const cur = readCursor(state);
  if (cur != null && last <= cur) return cur;
  return setCursor(state, last);
}
// Sets it to n, back too: only for a cursor the bridge said is past its last row (GET /v1/terminal answered `ahead`).
export function setCursor(state, last) {
  const f = cursorFile(state), tmp = f + "." + process.pid + ".tmp";
  try { fs.mkdirSync(path.dirname(f), {recursive: true}); fs.writeFileSync(tmp, String(last) + "\n"); fs.renameSync(tmp, f); } catch { try { fs.unlinkSync(tmp); } catch {} }
  return last;
}

// The watcher's whole print step (term-watch.sh runs it): the bridge's /v1/terminal answer + the cursor file's text ->
// {lines, last} or null when nothing new. Lines are the rows, SLASH, DICTATED, a CURSOR RESET note, then "LAST n".
// hold (the classic watcher): when no new row wakes (see wakes), {lines: [], last, hold: true}: nothing printed, the cursor
// file untouched; the watcher polls on from `last` and prints the held rows with the next row that wakes.
export function watchLines(d, curText, {hold = false} = {}) {
  let cur = parseInt(String(curText == null ? "" : curText).trim(), 10);
  if (!Number.isFinite(cur)) cur = -1; // a hook may have handed rows to the session while this poll was parked (#1753)
  const reset = d.ahead != null && cur >= d.ahead; // the bridge says our cursor is past its last row: bogus, go back to its last
  if (reset) cur = -1;
  const ms = (d.msgs || []).filter(m => (m.id || 0) > cur);
  if (!ms.length) return reset ? {lines: [], last: d.last, none: true} : null;
  if (hold && !reset && !ms.some(wakes)) return {lines: [], last: Math.max(d.last, ...ms.map(m => m.id || 0)), hold: true};
  const lines = formatRows(ms);
  if (reset) lines.push(`CURSOR RESET: the cursor was ${d.ahead}, past the bridge's last row ${d.last}; these messages had not been delivered`);
  lines.push(`LAST ${d.last}`);
  return {lines, last: Math.max(d.last, cur)};
}

if (process.argv[1] && import.meta.url === new URL("file://" + path.resolve(process.argv[1])).href && process.argv[2] === "--format") {
  // node ear-core.mjs --format <cursor file> [--hold]   (JSON on stdin; exit 1 and print nothing when there is nothing new;
  // with --hold, rows that do not wake print only "::HOLD::<last>": the watcher polls on from there, the file unchanged)
  let raw = "";
  onText(process.stdin, s => { raw += s; });
  process.stdin.on("end", () => {
    // exit 4: not JSON at all (a proxy's error page while a VPN reconnects): the watcher counts it as "the bridge did not
    // answer" and backs off (story #362), never as "nothing new"
    let d; try { d = JSON.parse(raw); } catch { process.exit(4); }
    let cur = ""; try { cur = fs.readFileSync(process.argv[3], "utf8"); } catch {}
    const r = watchLines(d, cur, {hold: process.argv[4] === "--hold"});
    if (!r) process.exit(1);
    if (r.hold) { process.stdout.write(`::HOLD::${r.last}\n`); return; }
    if (r.none) { try { fs.writeFileSync(process.argv[3], `${r.last}\n`); } catch {} process.exit(1); }
    process.stdout.write(r.lines.join("\n") + `\n::LAST::${r.last}\n`);
  });
}
