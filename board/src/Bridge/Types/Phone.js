// The pairing QR code's rows, drawn here from the code's text (thin bridge: the route serves only the text). The encoder
// is the shared views/qr.mjs. The path is the one spago's output has (output/<Module>/foreign.js is where this file is
// copied to and bundled from), not this file's own place in src/.
import {qrMatrix} from "../../../views/qr.mjs";

export const qrRows = text => { try { return qrMatrix(text); } catch (_) { return []; } };
