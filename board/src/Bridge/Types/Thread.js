// The thread's order and the Ask row's words are the shared views/thread.mjs (thin bridge M9: the bridge serves the
// rows and, on an Ask row, `ask`). The path is the one spago's output has (output/<Module>/foreign.js is where this
// file is copied to and bundled from), not this file's own place in src/.
import {threadOrder, askText} from "../../../views/thread.mjs";

// a, b: {t, kind, id}; < 0, 0 or > 0
export const threadOrderImpl = a => b => threadOrder(a, b);
export const askTextOf = askText;
