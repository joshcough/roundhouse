// The Catch up rule (to-do #150, msg 275: "a hundred catch-up items ... I'm never gonna end up going through those").
// A done row he did not finish himself goes to Catch up ONLY when it is worth his time; every other one is recorded (its
// doneBy / doneNote stay, the Done tab shows it) but born seen. One function decides, for the server (todos.mjs todoTick)
// and the one-off backlog script (tools/catchup-migrate.mjs) alike. Pure: reads nothing, writes nothing.
//
// Worth a look (the answer names why; "" = routine):
//   money | data | others | irreversible | against-pref | failure
//       the row's `attention`, set by the Claude that knows: --attention <why> on --todo-add (a result row too),
//       --todo-done and --question-close. A decision touching his data or money, anything sent to other people, a step
//       that cannot be undone, a default that went against a preference he stated, a failure he should know about.
//   failure   a question to him that never reached an answer: withdrawn (the asking Claude stopped), closed (a restart
//       lost the card) or superseded (pushed out by newer questions).
//   yours     one of HIS to-dos (kind for-you, not a question) ticked by someone else: Claude crossed something off his list.
// Routine (born seen): Claude's own work rows (for-claude, open) ticked by Claude or closed by their change / agent, result
//   rows, CI rows going green, issue / plan rows closed at their source, and a question that timed out on its default or
//   that Claude closed with its pick (unless flagged against-pref).
export const CATCH_UP_REASONS = ["money", "data", "others", "irreversible", "against-pref", "failure"];
export const CATCH_UP_WORDS = {money: "money", data: "your data", others: "sent to others", irreversible: "can't be undone", "against-pref": "against your preference", failure: "failed", yours: "your to-do, ticked by Claude"};

// --attention / body.attention: one of CATCH_UP_REASONS (any case, spaces trimmed), "" / null = none. Anything else throws
// {code: 400}.
export function parseAttention(v) {
  if (v == null || v === "") return "";
  const s = String(v).trim().toLowerCase();
  if (!CATCH_UP_REASONS.includes(s)) { const e = new Error("attention is " + CATCH_UP_REASONS.join(", ") + ", not " + JSON.stringify(String(v).slice(0, 40))); e.code = 400; throw e; }
  return s;
}

// He finished it himself: his hand tick (no doneBy) or his answer to a question.
export const finishedByHim = t => !!(t && t.done && (!t.doneBy || t.outcome === "answered"));

// Why done row t is worth his time, or "" (routine, or his own). Reads only the row's stored fields.
export function catchUpReason(t) {
  if (!t || !t.done || finishedByHim(t)) return "";
  if (CATCH_UP_REASONS.includes(t.attention)) return t.attention;
  if (t.source === "question") return ["withdrawn", "closed", "superseded"].includes(t.outcome) ? "failure" : "";
  if (t.kind === "for-you" && !t.source) return "yours";
  return "";
}

// The once-a-day note (in place of a growing list): "Yesterday: N routine decisions, M worth a look". Runs once per local
// day: box.digestDay holds the day it last ran (YYYY-MM-DD). Counts the rows ticked yesterday (local time) that he did not
// finish himself, split by catchUpReason. Mutates box.digestDay. Answers null when it already ran today, else
// {day, routine, worth, text} (text "" when nothing was ticked: no note on a quiet day).
const dayKey = d => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
export function catchUpDigest(box, now = Date.now()) {
  const today = new Date(now), key = dayKey(today);
  if (box.digestDay === key) return null;
  box.digestDay = key;
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1).getTime();
  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  let routine = 0, worth = 0;
  for (const t of box.todos || []) {
    if (!t || !t.done || finishedByHim(t) || !(t.doneAt >= start && t.doneAt < end)) continue;
    if (t.catchUp || catchUpReason(t)) worth++; else routine++;
  }
  const n = (k, one, many) => k + " " + (k === 1 ? one : many);
  const text = routine || worth ? "Yesterday: " + n(routine, "routine decision", "routine decisions") + " (recorded under Done), " + worth + " worth a look" + (worth ? " (Catch up)" : "") + "." : "";
  return {day: dayKey(new Date(start)), routine, worth, text};
}
