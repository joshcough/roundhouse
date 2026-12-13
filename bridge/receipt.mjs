// receipt.mjs — a chat reply never starts with a receipt prefix ("#183 full: ",
// "#12 quick - ", "full: ", "quick: "). Enforced here in code, on every note the
// bridge stores, so no client or instruction can let one through.
// Stripped: "#<n> full|quick" followed by : - — –, and a bare
// "full:" / "quick:" (colon right after the word) at the very start.
// Kept as is: "#58 shipped", "#58 quick fix landed", "Full suite ran",
// "Quick question: ...", "full - x" (no #n), and a text that is only a prefix.
const RECEIPT = /^\s*(?:#\d+\s*(?:full|quick)\s*[:\-—–]\s*|(?:full|quick):\s*)/i;
export function stripReceipt(text) {
  const s = String(text == null ? "" : text);
  const out = s.replace(RECEIPT, "");
  return out.trim() ? out : s;
}
