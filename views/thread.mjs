// views/thread.mjs: the chat thread's order and the Ask row's words, made by the board itself (thin bridge M9,
// docs/plans/2026-12-22-thin-m9-thread.md). The board runs these by FFI (board/src/Bridge/Types/Thread.js); the
// bridge uses the same file for what it still serves: GET /v1/board/thread's window and pages (bridge/board.mjs
// boardThread), the transcript's order (bridge/transcript.mjs) and the Starred list's words (server.mjs starTarget).

// The conversation's order: time, then kind ("msg" before "note"), then id. Rows are {t, kind, id}.
export const threadOrder = (a, b) => a.t - b.t || (a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : a.id - b.id);

// His ❓ on a Work row (story #170, to-do #958) is drawn as his own message quoting that row. work: the row's kind as the
// bridge stored it; anything but "job" reads as an agent.
export const askWork = work => work === "job" ? "job" : "agent";
export const askWords = work => "What is going on with this " + askWork(work) + "?";
// The served text (an older board draws it as it is): the words with the ❓ in front.
export const ASK_MARK = "\u2753";
export const askText = work => ASK_MARK + " " + askWords(work);
