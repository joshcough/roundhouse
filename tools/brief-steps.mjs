// tools/brief-steps.mjs: a worker's steps, read from its brief (to-do #301). The brief's first numbered list ("1. ...",
// "2. ...", or "1) ...") in its first 8 KB becomes the Agents row's ordered steps, which the worker ticks with
// --agent-step as it finishes each one. Plain text, no AI. Read by the hook (tools/bridge-hook.mjs, on the Agent spawn)
// and by the bridge (an --agent-start brief). Lines between two numbered lines (wrapped text, sub-bullets) are skipped;
// the list ends at the first number out of order. Fewer than 2 steps is no list: null.
export const STEPS_MAX = 20;      // steps kept per row
export const STEP_TEXT_MAX = 120; // characters per step

const ITEM = /^\s{0,3}(\d{1,2})[.)]\s+(\S.*)$/;
const oneLine = s => s.replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim();
const clip = s => s.length <= STEP_TEXT_MAX ? s : s.slice(0, STEP_TEXT_MAX - 3).replace(/\s+\S*$/, "") + "...";

export function briefSteps(prompt) {
  if (typeof prompt !== "string" || !/\d[.)]\s/.test(prompt)) return null;
  let steps = [];
  for (const line of prompt.slice(0, 8192).split("\n")) {
    const m = ITEM.exec(line);
    if (!m) continue;
    const n = +m[1], text = clip(oneLine(m[2]));
    if (n === steps.length + 1 && text) { steps.push(text); if (steps.length >= STEPS_MAX) break; continue; }
    if (steps.length >= 2) break;            // the first real list wins
    steps = n === 1 && text ? [text] : [];   // a lone "1." before it was not a list
  }
  return steps.length >= 2 ? steps : null;
}
