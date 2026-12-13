// bridge/cardtext.mjs: the ONE place that words an approval / blocked card for people: the plain-words description first,
// then the raw command cut short, then the reason. The push text (apns.mjs), the Mac dialog (macconfirm.mjs), the Mac
// banner (notify.mjs) and the web board (board ChatPanel, which reads the same `what` field) all lead with `words`;
// tests/card-text.test.mjs holds every surface to that (2026-12-12: "just the command is hard to read").

const one = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim();

// What Claude is trying to do, in plain words: the call's own description, else a short phrase from the tool.
// (Not for surfaces: use cardText. The server also stores this as the ask's `what` when the caller sent none.)
export function cardWords(a) {
  const w = one(a.what); if (w) return w.slice(0, 300);
  const d = a.kind === "blocked" ? "" : one(a.detail); if (d) return d.slice(0, 200);
  const file = one(a.summary).slice(0, 100), t = String(a.tool || "");
  if (t === "Bash") return "Run a shell command";
  if (t === "ExitPlanMode") return "Approve Claude's plan";
  if (/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(t)) return file ? "Edit " + file : "Edit a file";
  if (t === "Read") return file ? "Read " + file : "Read a file";
  if (/^(WebFetch|WebSearch)$/.test(t)) return file ? "Look up " + file : "Look something up online";
  return t ? "Use " + t : "Do something";
}

// The raw command on one line, cut to `max` characters showing head and tail with the cut counted.
export function cardCommand(a, max = 300) {
  const full = one(a.summary);
  if (full.length <= max) return full;
  const tail = 100, head = max - tail - 10;
  return full.slice(0, head) + ` … [${full.length - head - tail} characters not shown] … ` + full.slice(-tail);
}

export const cardReason = a => (a.kind === "blocked" ? one(a.reason) : "");

// {what, command, reason}: in the order every surface shows them. Surfaces (push, Mac dialog, banner) take THIS, never the
// raw ask fields, so none can show the command without the plain words.
export const cardText = (a, max) => ({what: cardWords(a), command: cardCommand(a, max), reason: cardReason(a)});

// The card's head and its two buttons, decided here once for every client (docs/plans/2026-12-12-convention-audit.md B1,
// B3; to-do #126). `retry` (a.waits): a worker's refusal card, whose Allow lets the worker try again. Served on every ask
// as head, allow, deny and reasonLabel; the board and the app draw them as they come.
export function cardHead(a) {
  const worker = one(a.worker).replace(/"/g, "'").slice(0, 80), tool = one(a.tool) || "a tool";
  if (a.waits) return "Worker \"" + (worker || "a worker") + "\" was refused";
  if (a.kind === "blocked") return worker ? "Auto mode blocked worker \"" + worker + "\"" : "Auto mode blocked this";
  if (worker) return "Worker \"" + worker + "\" asks to use " + tool;
  if (a.tool === "ExitPlanMode") return "Claude asks you to approve its plan";
  return "Claude asks to use " + tool;
}
export const cardButtons = a => ({allow: a.waits ? "Retry" : "Allow once", deny: a.waits || a.kind === "blocked" ? "Leave it" : "Deny", reasonLabel: a.waits || a.kind === "blocked" ? "Blocked because:" : "Why it asks:"});
