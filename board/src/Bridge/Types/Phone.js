// The pairing QR code's rows, drawn here from the code's text (thin bridge: the route serves only the text). The encoder
// is the shared views/qr.mjs. The path is the one spago's output has (output/<Module>/foreign.js is where this file is
// copied to and bundled from), not this file's own place in src/.
import {qrMatrix} from "../../../views/qr.mjs";
// The relay usage's words (thin bridge M5): views/words.mjs, the same file the bridge's relay-budget notice is made with.
import {usagePeak, usageWarningText, pctText as pct, groupedText} from "../../../views/words.mjs";

export const qrRows = text => { try { return qrMatrix(text); } catch (_) { return []; } };

// A Usage (Phone.purs) as views/words.mjs reads it: durableObjects null when not sent (hasDurable false).
const usageOf = (u, hasDurable, durable) => ({level: u.level, today: u.today, limit: u.limit, durableObjects: hasDurable ? durable : null});
export const usagePeakImpl = u => hasDurable => durable => usagePeak(usageOf(u, hasDurable, durable));
export const usageWarningImpl = u => hasDurable => durable => usageWarningText(usageOf(u, hasDurable, durable)) || "";
export const pctText = pct;
export const grouped = groupedText;
