// tools/public-words.mjs — the repo-public word check: what may never be written into a public repo (no person, company
// or work-host names). ONE list for the tree's own test (tests/scrub.test.mjs greps every tracked file for FORBIDDEN) and
// for text the bridge writes into a repo by itself (bridge/decisions.mjs: the decisions files, story #247).
// This file spells the words out to search for them, so tests/scrub.test.mjs skips it (its SELF list).
//
// publicWordsProblem(text, extra) → "" (fine) or why not, in plain words ("names a person (...)"). Beyond FORBIDDEN it
// refuses what names a person or a machine whatever the words are: an email address (a GitHub noreply one is fine), a home
// folder (/Users/<name>, /home/<name>), and a host on a private network name (.local, .internal, .corp, .lan, .intranet,
// .home.arpa). `extra`: the user's own words (company and work-host names cannot be listed in a public repo), one per line
// in <state>/private-words.txt (privateWordsLoad): a plain word matches as a whole word, any case; /regex/ is a pattern.
import fs from "node:fs";
import path from "node:path";

export const FORBIDDEN = [
  ["a person's name", /josh/i],          // also catches joshcough
  ["a product name", /night roll/i],
  ["a product name", /fretworks/i],
  ["a product id", /NightRoll/],         // case-sensitive: the Swift identifiers and the app target
  ["a product id", /night-roll/i],       // folder, repo and app-id spellings
  ["a product id", /nightroll/i],        // launchd labels, keychain items, log files
  ["a private repo name", /claude-bridge/i],          // the repo Roundhouse was imported from: only functional spellings
  ["a private machine setup", /\bwork[- ]?mac/i],    // "work Mac", "Work-Mac", "work-MacBook"
  ["a private machine setup", /\bwork claudes?\b/i], // a second Claude named after that machine
];
// Text the bridge writes by itself also never carries these, whatever the words.
export const SHAPES = [
  ["an email address", /\b[A-Za-z0-9._%+-]+@(?![A-Za-z0-9.-]*users\.noreply\.github\.com\b)(?!noreply\.github\.com\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/],
  ["a home folder", /(?:\/Users|\/home)\/(?!Shared\b)[A-Za-z0-9._-]+/],
  ["a private host name", /\b[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:local|internal|corp|lan|intranet|home\.arpa)\b/i],
];
export const PRIVATE_WORDS_FILE = "private-words.txt";
// The owner's own name is never written here: a line "@owner <first name>" in <state>/private-words.txt names it (one or
// more lines; plain word, any case). ownerRewrite turns it into "the owner" before the check. Not a banned word itself.
export const OWNER_PREFIX = "@owner";
// Products may be named in the decisions file of a repo that belongs to them: repo "org/name" or "org/*" → the FORBIDDEN
// kinds allowed there. Small and explicit: add a line here, nowhere else.
export const PRODUCT_ALLOW = {
  "Night-Roll-App/*": ["a product name", "a product id"], // Night Roll and its apps, Fretworks included
};
export function allowedKinds(repo) {
  const r = String(repo || "").toLowerCase(), out = [];
  for (const [k, kinds] of Object.entries(PRODUCT_ALLOW)) { const key = k.toLowerCase(); if (key === r || (key.endsWith("/*") && r.startsWith(key.slice(0, -1)))) out.push(...kinds); }
  return out;
}

const escape = s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// One line of private-words.txt → a RegExp, or null (blank, a # comment, or a pattern that does not compile).
export function privateWord(line) {
  const s = String(line || "").trim();
  if (!s || s.startsWith("#") || s.toLowerCase().startsWith(OWNER_PREFIX + " ")) return null;
  const m = /^\/(.+)\/([a-z]*)$/.exec(s);
  try { return m ? new RegExp(m[1], m[2].replace(/g/g, "") || "i") : new RegExp("(?<![A-Za-z0-9])" + escape(s) + "(?![A-Za-z0-9])", "i"); } catch { return null; }
}
// <dir>/private-words.txt → [RegExp]; none or unreadable → [].
export function privateWordsLoad(dir) {
  let text = ""; try { text = fs.readFileSync(path.join(dir, PRIVATE_WORDS_FILE), "utf8"); } catch { return []; }
  return text.split("\n").map(privateWord).filter(Boolean);
}

// <dir>/private-words.txt "@owner <name>" lines → [RegExp] (whole word, any case).
export function ownerNamesLoad(dir) {
  let text = ""; try { text = fs.readFileSync(path.join(dir, PRIVATE_WORDS_FILE), "utf8"); } catch { return []; }
  return text.split("\n").map(l => l.trim()).filter(l => l.toLowerCase().startsWith(OWNER_PREFIX + " ")).map(l => l.slice(OWNER_PREFIX.length).trim())
    .filter(Boolean).map(n => new RegExp("(?<![A-Za-z0-9])" + escape(n) + "(?![A-Za-z0-9])", "gi"));
}
// Text with the owner's name made "the owner" and a second machine's name made "a second Mac" (owners: ownerNamesLoad).
export function ownerRewrite(text, owners = []) {
  let s = String(text == null ? "" : text);
  for (const re of owners) s = s.replace(new RegExp(re.source, "gi"), "the owner");
  return s.replace(/\b(?:the\s+)?work[- ]?mac\b/gi, "a second Mac");
}

// allow: FORBIDDEN kinds that may appear (PRODUCT_ALLOW, by repo: allowedKinds).
export function publicWordsProblem(text, extra = [], allow = []) {
  const s = String(text == null ? "" : text);
  for (const [what, re] of FORBIDDEN) { if (allow.includes(what)) continue; const m = re.exec(s); if (m) return `names ${what} ("${m[0]}")`; }
  for (const [what, re] of SHAPES) { const m = re.exec(s); if (m) return `names ${what}`; }
  for (const re of extra) { const m = re.exec(s); if (m) return `names a private word ("${m[0]}", ${PRIVATE_WORDS_FILE})`; }
  return "";
}
