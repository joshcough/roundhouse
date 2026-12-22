// The token report's words are the shared views/tokens.mjs (the CLI tools/token-report.mjs uses the same file; thin
// bridge M11). The path is the one spago's output has (output/<Module>/foreign.js is where this file is copied to and
// bundled from), not this file's own place in src/.
import {itemLabel as item, partLabel as part, partHelp as help, METHOD} from "../../../views/tokens.mjs";
import {paceWords} from "../../../views/plan-usage.mjs";

export const itemLabel = item;
export const partLabel = part;
export const partHelp = help;
export const methodMeasured = METHOD.measured;
export const methodEstimated = METHOD.estimated;

// The Plan pace sentence and its facts are the shared views/plan-usage.mjs paceWords (thin bridge M10), made from the
// numbers the bridge serves on `pace`. ok false: an older bridge (no `at`) or a newer one's status this board does not
// know: its served line and facts are shown.
const STATUSES = ["off", "none", "stale", "ahead", "on track", "behind", "spent"];
export const paceWordsOf = j => {
  if (!j || typeof j !== "object" || typeof j.at !== "number" || typeof j.base !== "number" || !STATUSES.includes(j.status)) return {ok: false, line: "", facts: []};
  try { const w = paceWords(j); return {ok: typeof w.line === "string", line: String(w.line), facts: w.facts.map(String)}; } catch { return {ok: false, line: "", facts: []}; }
};
