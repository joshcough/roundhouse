// tools/brief-steps.mjs: a worker's steps, read from its brief (to-do #301; #439). Plain text, no AI. Read by the hook
// (tools/bridge-hook.mjs, on the Agent spawn) and by the bridge (an --agent-start brief); the worker ticks each with
// --agent-step as it finishes it. In the brief's first 8 KB, the first of these that is there:
//   1. its first numbered list ("1. ...", "2. ...", or "1) ..."): lines between two numbered lines (wrapped text,
//      sub-bullets) are skipped; the list ends at the first number out of order. Fewer than 2 is no list.
//   2. its first line that says "step" or "steps" and then lists them in the line after a colon (to-do #737: such a brief ran
//      with no steps): "Tick steps: `...`: 1 piano on both, 2 guitar on both, 3 confirm" or "Steps: 1. Build 2. Test";
//      2 or more, numbered from 1 in order.
//   3. its first bullet list of to-dos ("- #414 Fix the tick", "* #415 ..."), one step per bullet; 2 or more.
//   4. its "To-dos: #375, #439" line (briefTodos): one step per to-do, "To-do #375" (1 or more).
// Else null.
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {dirname, join, resolve} from "node:path";

export const STEPS_MAX = 20;      // steps kept per row
export const STEP_TEXT_MAX = 120; // characters per step

const ITEM = /^\s{0,3}(\d{1,2})[.)]\s+(\S.*)$/;
const TODO_BULLET = /^\s{0,3}[-*•]\s+(?:\*\*|__)?(#\d{1,9}\b.*)$/;
const oneLine = s => s.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
const clip = s => s.length <= STEP_TEXT_MAX ? s : s.slice(0, STEP_TEXT_MAX - 3).replace(/\s+\S*$/, "") + "...";

function numbered(lines) {
  let steps = [];
  for (const line of lines) {
    const m = ITEM.exec(line);
    if (!m) continue;
    const n = +m[1], text = clip(oneLine(m[2]));
    if (n === steps.length + 1 && text) { steps.push(text); if (steps.length >= STEPS_MAX) break; continue; }
    if (steps.length >= 2) break;            // the first real list wins
    steps = n === 1 && text ? [text] : [];   // a lone "1." before it was not a list
  }
  return steps.length >= 2 ? steps : null;
}

// The first run of to-do bullets: other lines between two of them (wrapped text) are skipped; a heading or a blank line
// after two or more ends it.
function todoBullets(lines) {
  let steps = [];
  for (const line of lines) {
    const m = TODO_BULLET.exec(line);
    if (m) { const text = clip(oneLine(m[1])); if (text) steps.push(text); if (steps.length >= STEPS_MAX) break; continue; }
    if (steps.length >= 2 && (!line.trim() || /^\s{0,3}(?:#|[-*•]\s|\d{1,2}[.)]\s)/.test(line))) break;
    if (steps.length === 1 && /^\s{0,3}[-*•]\s/.test(line)) steps = []; // a lone to-do bullet in a plain list
  }
  return steps.length >= 2 ? steps : null;
}

// Steps listed inside one line: item 1 follows a colon (or starts the line); item k follows ", " "; " ". " (or a plain
// space when it is written "k." / "k)"). The last item runs to the end of the line.
function inline(lines) {
  for (const line of lines) {
    if (!/\bsteps?\b/i.test(line)) continue;
    let at = -1, from = 0;
    for (const m of line.matchAll(/(?:^\s*|:\s+)\(?1[.):]?\s+(?=\S)/g)) { at = m.index; from = m.index + m[0].length; } // the last "1": a command before it may hold a colon
    if (at < 0 || !/\bsteps?\b/i.test(line.slice(0, at + 1))) continue; // the word comes before the list ("Report: 1 every step that ..." is no step list)
    const steps = [];
    for (let k = 2; k <= STEPS_MAX + 1; k++) {
      const rest = line.slice(from), m = new RegExp("(?:[,;.]\\s+\\(?" + k + "[.):]?|\\s+\\(?" + k + "[.)])\\s+(?=\\S)").exec(rest);
      const text = clip(oneLine((m ? rest.slice(0, m.index) : rest).replace(/[.;,]\s*$/, "")));
      if (text) steps.push(text);
      if (!m || !text) break;
      from += m.index + m[0].length;
    }
    if (steps.length >= 2) return steps.slice(0, STEPS_MAX);
  }
  return null;
}

export function briefSteps(prompt) {
  if (typeof prompt !== "string") return null;
  const lines = prompt.slice(0, 8192).split("\n");
  if (/\d[.)]\s/.test(prompt)) { const s = numbered(lines); if (s) return s; }
  if (/\bsteps?\b/i.test(prompt)) { const s = inline(lines); if (s) return s; }
  if (/#\d/.test(prompt)) { const s = todoBullets(lines); if (s) return s; }
  const ids = briefTodos(prompt);
  return ids ? ids.slice(0, STEPS_MAX).map(n => "To-do #" + n) : null;
}

// The to-do rows a worker is on (instructions-to-code plan, item 1): one brief line "To-do: #41" or "To-do: #41, #42"
// (also "To-dos:", "Todo:"), in the first 8 KB, holding only row numbers. Answers the numbers (at most 10), or null. A line
// with any other words ("To-do: see below") is not one, so prose never links a row.
// goal (to-do #1354): also the coordinator's own opening line "Goal: to-do #41. <the goal>" (71 of 197 briefs in a day used
// it, and each cost a separate --todo-start call). Only the "to-do #n" run right after "Goal:" counts; the hook passes it
// for the main session's spawns only (a helper's brief that quotes its worker's goal never links the row).
export const GOAL_TODO = /^\s*(?:[-*]\s*)?goal:\s*to-?dos?\s+(#\d{1,9}(?:\s*(?:,|and|&)\s*#\d{1,9})*)(?![\w#])/i;
export function briefTodos(prompt, {goal = false} = {}) {
  if (typeof prompt !== "string") return null;
  if (goal) for (const line of prompt.slice(0, 8192).split("\n")) {
    const g = GOAL_TODO.exec(line);
    if (g) { const ids = [...new Set((g[1].match(/\d{1,9}/g) || []).map(Number).filter(n => n > 0))].slice(0, 10); if (ids.length) return ids; }
  }
  if (!/to-?dos?:/i.test(prompt)) return null;
  for (const line of prompt.slice(0, 8192).split("\n")) {
    const m = /^\s*(?:[-*]\s*)?to-?dos?:\s*(.+?)\s*$/i.exec(line);
    // to-do #400: a closing "(and #371)" / "(also covers #350 and #351)" adds the #numbers in it; its words are ignored
    const paren = m ? /^(.*?)\s*\(([A-Za-z#\d\s,&]{1,120})\)\.?$/.exec(m[1]) : null;
    const head = paren ? paren[1] : m && m[1], extra = paren ? (paren[2].match(/#\d{1,9}/g) || []).join(" ") : "";
    if (!m || !/^#?\d{1,9}(?:\s*(?:,|and|&)?\s*#?\d{1,9})*\.?$/i.test(head)) continue;
    const ids = [...new Set(((head + " " + extra).match(/\d{1,9}/g) || []).map(Number).filter(n => n > 0))].slice(0, 10);
    if (ids.length) return ids;
  }
  return null;
}

// The part of its to-do a worker is on (story #460 AC8): one brief line "Part: 2" (also "Part: #2"), in the first 8 KB,
// holding only the number. Answers it (1 to 99), or null: the start then puts the worker on the first open part.
export function briefPart(prompt) {
  if (typeof prompt !== "string" || !/part:/i.test(prompt)) return null;
  for (const line of prompt.slice(0, 8192).split("\n")) {
    const m = /^\s*(?:[-*]\s*)?part:\s*#?(\d{1,2})\.?\s*$/i.exec(line);
    if (m && +m[1] > 0) return +m[1];
  }
  return null;
}

// The story a worker is on (story #282, the Work column's ticket card): one brief line "Story: owner/repo#12" (a closing
// "(read its criteria ...)" or other words after the reference are ignored) or the coordinator's "Goal: story
// owner/repo#12", in the first 8 KB. Answers "owner/repo#12", or null. Only the shape is checked (stories-store storyRef).
const STORY_LINE = /^\s*(?:[-*]\s*)?(?:story:|goal:\s*story\s)\s*([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+#\d{1,9})(?![\w#/])/i;
export function briefStory(prompt) {
  if (typeof prompt !== "string" || !/story/i.test(prompt)) return null;
  for (const line of prompt.slice(0, 8192).split("\n")) {
    const m = STORY_LINE.exec(line);
    if (!m) continue;
    const r = /^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#0*(\d{1,9})$/.exec(m[1]);
    if (r && !r[1].includes("..") && +r[2] > 0) return r[1] + "#" + +r[2];
  }
  return null;
}

// A skill's own numbered steps (to-do #535), so a brief that runs it can list them and the Agents row shows "Step k of N":
// the first numbered list under the skill's "## Steps" heading, each step cut to its first sentence.
//   node tools/brief-steps.mjs --skill build-loop [--skills-dir <dir>]   prints "1. ...", one step per line
export function skillSteps(text) {
  if (typeof text !== "string") return null;
  const sec = text.split(/^## /m).find(s => /^Steps\s*\n/.test(s));
  const steps = sec ? briefSteps(sec) : null;
  return steps && steps.map(s => { const m = /^(.+?[.:])(?:\s|$)/.exec(s); return (m ? m[1] : s).replace(/[.:]$/, ""); });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const argv = process.argv.slice(2), at = n => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
  const name = at("--skill");
  if (!name || !/^[\w-]+$/.test(name)) { console.error("usage: node tools/brief-steps.mjs --skill <name> [--skills-dir <dir>]"); process.exit(2); }
  const dir = at("--skills-dir") || join(dirname(fileURLToPath(import.meta.url)), "..", "claude", "skills");
  let steps = null;
  try { steps = skillSteps(readFileSync(join(dir, name, "SKILL.md"), "utf8")); } catch {}
  if (!steps) { console.error(`no numbered "## Steps" list in ${join(dir, name, "SKILL.md")}`); process.exit(1); }
  console.log(steps.map((s, i) => `${i + 1}. ${s}`).join("\n"));
}
