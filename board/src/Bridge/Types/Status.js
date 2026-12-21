// The AI state in words (thin bridge M5): views/words.mjs aiText, made by the board from the served `aiState`; the served
// `aiText` is left for the legacy Swift panels. A state it does not know gets the unknown words, never "offline".
// The path is the one spago's output has (output/<Module>/foreign.js).
import {aiText, APPROVALS_OFF_TEXT} from "../../../views/words.mjs";

export const aiWords = state => { const t = aiText(state); return {label: t.label, tip: t.tip, warning: t.warning || ""}; };
export const approvalsOffText = APPROVALS_OFF_TEXT;
