// bridge/shot-lines.mjs: story #512: a screenshot sent with the board's camera button says where it is from, in a line of
// its own right over the picture's: "(shot from: Work, Now; 390 by 844)". It is stored and shown to the AI as it is, and
// is never his words: whatever reads those drops it first. The same pattern in board/src/Component/ShotHelpers.purs and
// swift ShotText (tests/fixtures/parity/shots.json).
const FROM_RE = /\n?\(shot from: [^)\n]*\)(?=\n\(screenshot: [^)\n]*\))/g;
export const withoutShotFrom = text => String(text || "").replace(FROM_RE, "");
