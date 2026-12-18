// tools/ui-brief.mjs — the UI brief check (to-do #839). A worker's brief that looks like UI work must name the style
// guide and ask for a separate reviewer, or the spawn is refused (tools/bridge-hook.mjs, PreToolUse). A rule kept only
// in a skill was skipped: a settings screen was built with no style guide and nobody used it before the user did.
//
// Off unless <state>/hook.json has a `uiBrief` object with a `styleGuide` (any profile):
//   "uiBrief": {
//     "styleGuide": "design/style-guide.md",   // text every UI brief must contain: the guide's path, or its tail, so
//                                               // "~/code/design/style-guide.md" and the absolute path both count
//     "reviewer": "UI review:",                 // text of the reviewer line (default "UI review:")
//     "match": ["board/", ".purs", "/\\bSettings\\b/"],  // what makes a brief UI work: plain text (any case) or "/regex/"
//                                               // (default: DEFAULT_MATCH below)
//     "rewalk": "confirmation pass",            // text a UI brief must hold: the final fixes are re-walked once before sign-off
//                                               // (default "confirmation pass"; to-do #1082)
//     "headless": "headless Chromium only, never the Chrome extension",  // text every UI brief, the reviewer's own too, must hold:
//                                               // the reviewer drives headless Chromium on this Mac, never the Chrome extension, which
//                                               // controls the owner's own Chrome, signed in as him (default as shown; to-do #1149)
//     "skip": "No UI change:",                  // a brief holding this line start is let through (default "No UI change:")
//     "tiny": "Tiny UI:",                       // a line starting this (e.g. "Tiny UI: one CSS rule; Josh reviews on his screen") needs only
//                                               // the style-guide line: no reviewer, confirmation-pass or headless line, and no --merge-signoff
//                                               // at merge (default "Tiny UI:"; msg #1499, to-do #1447)
//     "exemptTypes": ["Explore", "Plan"]        // agent types never checked: they cannot edit (default these two)
//   }
// A uiBrief that cannot be read as this (no styleGuide, a wrong type) is off, never a refusal of every spawn.
export const DEFAULT_MATCH = ["/\\bUI\\b/", "/\\bUX\\b/", "SwiftUI", ".purs", ".css", ".tsx", ".jsx", ".vue", ".svelte", "views/", "components/"];
export const DEFAULT_REVIEWER = "UI review:", DEFAULT_REWALK = "confirmation pass", DEFAULT_HEADLESS = "headless Chromium only, never the Chrome extension", DEFAULT_SKIP = "No UI change:", DEFAULT_TINY = "Tiny UI:", DEFAULT_EXEMPT = ["Explore", "Plan"];

const text = v => typeof v === "string" && v.trim() ? v.trim() : "";
const list = v => Array.isArray(v) && v.length && v.every(x => typeof x === "string" && x) ? v : null;
function matcher(entry) {
  const m = /^\/(.+)\/$/.exec(entry);
  if (m) { try { const re = new RegExp(m[1]); return s => re.test(s); } catch { return () => false; } }
  const low = entry.toLowerCase();
  return s => s.toLowerCase().includes(low);
}
// hook.json's uiBrief -> the rule, or null (off)
export function uiBriefRule(cfg) {
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg) || !text(cfg.styleGuide)) return null;
  return {styleGuide: text(cfg.styleGuide), reviewer: text(cfg.reviewer) || DEFAULT_REVIEWER, rewalk: text(cfg.rewalk) || DEFAULT_REWALK, headless: text(cfg.headless) || DEFAULT_HEADLESS, skip: text(cfg.skip) || DEFAULT_SKIP, tiny: text(cfg.tiny) || DEFAULT_TINY,
    match: list(cfg.match) || DEFAULT_MATCH, exemptTypes: list(cfg.exemptTypes) || DEFAULT_EXEMPT};
}
// What a spawn's brief lacks: null (not UI work, exempt, skipped, or complete), else {hit, styleGuide: bool, reviewer: bool, rewalk: bool, headless: bool}
// (true = missing). `hit` is the match entry that made it UI work, named in the refusal so a false alarm is easy to see.
// true when a line of the brief starts with the tiny line: the owner reviews it himself, so no reviewer and no sign-off
export const briefIsTiny = (prompt, tiny = DEFAULT_TINY) => typeof prompt === "string" && !!tiny && prompt.split("\n").some(l => l.trimStart().startsWith(tiny));
export function uiBriefMissing(rule, prompt, agentType = "") {
  if (!rule || typeof prompt !== "string" || rule.exemptTypes.includes(String(agentType))) return null;
  const hit = rule.match.find(e => matcher(e)(prompt));
  if (!hit || prompt.includes(rule.skip)) return null;
  const styleGuide = !prompt.includes(rule.styleGuide), tiny = briefIsTiny(prompt, rule.tiny), reviewer = !tiny && !prompt.includes(rule.reviewer);
  const rewalk = !tiny && !prompt.includes(rule.rewalk) && !prompt.trimStart().startsWith(rule.reviewer); // (the reviewer's own brief starts with the reviewer line and is let through)
  // the reviewer re-walks the last round's fixes before sign-off (to-do #1082)
  const headless = !tiny && !prompt.includes(rule.headless); // the reviewer's own brief too: it is the one that holds the browser tools (to-do #1149)
  return styleGuide || reviewer || rewalk || headless ? {hit, styleGuide, reviewer, rewalk, headless} : null;
}
// tick: the tick line (bridge-hook's TICK_LINE). The reviewer's own brief is checked too (a reviewer brief with a checklist and
// no tick line, or no "UI review:" start, was refused a second time, 19 times in a week): the refusal says so up front.
export function uiBriefRefusal(rule, miss, tick = "") {
  const add = [];
  if (miss.styleGuide) add.push(`Style guide: read ${rule.styleGuide} first (give its absolute path) and follow it; a deviation needs a reason in your report.`);
  if (miss.reviewer) add.push(`${rule.reviewer} before you report, spawn a separate reviewer (foreground, fresh context, strongest model). It gets only the running page and screenshots, never the code or the plan. It walks the screen as a first-time user and lists every confusing point. Fix them; it looks again and signs off. Put its verdict in your report. The reviewer's own brief starts "${rule.reviewer}", names the style guide${tick ? " and, when it has numbered steps, carries this line: " + tick : ""}.`);
  if (miss.rewalk) add.push(`Confirmation pass: at most 2 review rounds, then one short ${rule.rewalk} in which the same reviewer re-walks ONLY the fixes of the last round. The worker signs off (--merge-signoff <PR URL> --rewalked "<what the reviewer re-walked>") only after that pass; a fix nobody looked at again is not signed off.`);
  if (miss.headless) add.push(`Browser: ${rule.headless}. The reviewer drives headless Chromium on this Mac (Playwright or similar) and is never given the mcp__claude-in-chrome__* tools: they control the owner's own Chrome, signed in as him.`);
  return `Refused: this brief looks like UI work (it mentions ${JSON.stringify(miss.hit)}) but has no ${[miss.styleGuide && "style-guide line", miss.reviewer && "reviewer line", miss.rewalk && `"${rule.rewalk}" line`, miss.headless && `"${rule.headless}" line`].filter(Boolean).join(" and no ")}. UI work that nobody used as a first-time user has shipped confusing. Add to the brief and spawn it again:\n${add.join("\n")}\nA brief that IS the review carries them too (start it "${rule.reviewer}"). If the change is tiny (one CSS rule, a label) and the owner will look at it himself, add the style-guide line and a line starting "${rule.tiny} <why, e.g. one CSS rule; Josh reviews on his screen>" instead: no reviewer, confirmation pass or headless line, and no --merge-signoff. If nothing a person sees changes, add instead: "${rule.skip} <why>".`;
}
