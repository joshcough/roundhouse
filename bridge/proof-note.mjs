// bridge/proof-note.mjs — proof on done-notes (to-do #997): a note that says work is done, fixed, merged or live must say
// how that was proved ("Proved by: ...") or that it was not ("Not proved: ..."). The CLI (--say, --done) checks before
// sending and exits 2 with the reason; nothing is sent. The trigger is narrow on purpose, so an ordinary reply never trips it:
//   - exempt: a note under PROOF_MIN_WORDS words, and one that asks something (a "?" anywhere, so every QUESTION: line)
//   - only a claim counts: "Done:", "X is done", "Fixed: ...", "PR #3 is merged", "merged (PR #3)", "is live", "live now",
//     "is finished". The same word in a plan, a condition or a denial ("not merged", "once it's live", "tell me when it's
//     done", "Done when", "a fixed timer") is no claim
//   - an automated count ("Nightly PR run: merged 3, failed 0") is no claim: "merged" followed by a number
// tests/proof-note.test.mjs runs it over a corpus of real coordinator notes (names and hosts removed).
export const PROOF_MIN_WORDS = 15;
const PROOF = /\bproved by\b|\bnot proved\b/i;
const WORD = /\b(done|fixed|merged|finished|complete|live)\b/gi;
// just before the word, in its own clause: what makes it a claim
const SUBJECT = /(?:^|\b(?:is|are|was|were|now|been|got|all|both|it's|that's|finally|already|and|two|three|four|five|more|one|PRs?(?: #\d+)?))\s*$/i;
// earlier in the same clause: what makes it a plan, a condition or a denial
const NOT_YET = /\b(?:not|never|no|nothing|until|till|once|when|whenever|if|unless|before|yet|will|would|could|should|can|may|might|must|to(?!-)|be|get|gets|tell|say|says|whether|what's|isn't|aren't|wasn't|won't|hasn't|haven't|didn't|doesn't)\b|n't\b/i;
const AFTER_OK = {
  done: /^(?!\s+(?:when\b|\w+ing\b))/i, // not "Done when", "done deciding"
  fixed: /^(?:\s*[(:;,.]|\s+(?:and|in|on|for|it|both|all|today|by)\b|\s*$)/i,
  merged: /^(?!\s+\d)(?:\s*[(:;,.]|\s+(?:and|in|into|on|by|with|today|before)\b|\s*$)/i,
  finished: /^/,
  complete: /^/,
  live: /^/,
};
const LIVE_AFTER = /^\s+(?:now|on (?:both|the|your|this|all))\b/i;
const words = text => String(text || "").split(/\s+/).filter(w => /\w/.test(w)).length;

// The first claim of finished work in the text (a few words around it), or "".
export function proofClaim(text) {
  const t = String(text || "");
  for (const m of t.matchAll(WORD)) {
    const w = m[1].toLowerCase(), at = m.index, after = t.slice(at + m[0].length, at + m[0].length + 30);
    const clause = t.slice(0, at).split(/[.!;?\n]|:\s|—|\s-\s/).pop(); // its own sentence or clause, up to the word
    const start = !clause.trim(); // the word opens the clause: "Done: ...", "Fixed: ...", "Merged (PR #3)"
    if (NOT_YET.test(clause)) continue;
    let claim;
    if (w === "live") claim = (start && /^\s*[:.,!]/.test(after)) || /\b(?:is|are|now|went|it's|that's|both|more)\s*$/i.test(clause) || LIVE_AFTER.test(after); // never "live output", "a live comment"
    else if (w === "finished" || w === "complete") claim = /\b(?:is|are|now|all|finally|been)\s*$/i.test(clause);
    else claim = (start || SUBJECT.test(clause)) && AFTER_OK[w].test(after);
    if (w === "merged" && /^\s+\d/.test(after)) claim = false; // a count: "merged 3, failed 0"
    if (claim) return (clause.trim().split(/\s+/).slice(-4).join(" ") + " " + m[0]).trim();
  }
  return "";
}
// The refusal for a note, or "" when it may go. Pure.
export function proofRefusal(text) {
  const t = String(text || "");
  if (!t.trim() || words(t) < PROOF_MIN_WORDS || t.includes("?") || PROOF.test(t)) return "";
  const claim = proofClaim(t);
  if (!claim) return "";
  return `note refused: it says work is finished ("${claim.slice(0, 60)}") but not how you know. Add "Proved by: <the test, run or screen you checked>", or "Not proved: <why not yet>", and send it again. Only notes that claim done, fixed, merged or live work need it.`;
}
