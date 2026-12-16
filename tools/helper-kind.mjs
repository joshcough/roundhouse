// tools/helper-kind.mjs — what a spawned agent is, from its description, type and brief (story #194). ONE classifier:
// the token report (bridge/tokens.mjs) books a helper's tokens by it, and the spawn gate (tools/token-gate.mjs) applies
// the token switches by it, so the report and the switches always mean the same thing by "reviewer" or "plan review".
//   helperKind({description, agentType, prompt}) -> {role, review, job, round}
//     role:   "reviewer" | "planner" | "worker"
//     review: "code" | "plan" | "ui" | null      (reviewers only)
//     job:    "build" | "fix" | "test" | "docs" | "research" | "other"   (workers and planners)
//     round:  the review round the description names (2 for "round 2", "re-review", "second review"), else 1
// Words only: a guess, and the report says so (its method lists the role as estimated).

const REVIEW = /\b(review(?:er|ing)?|re-?review|checker|audit|sign[- ]?off|verify the (?:plan|change|pr))\b/i;
const UI = /\b(UI|UX|screen|visual|walk(?:s|through)?|first[- ]time user|layout)\b/i;
const PLAN = /\bplan(?:s|ning)?\b/i;
const JOBS = [
  ["fix", /\b(fix|bug|crash|repair|broken|regression)\b/i],
  ["test", /\b(tests?|suite|ci)\b/i],
  ["docs", /\b(docs?|readme|changelog|write[- ]?up)\b/i],
  ["research", /\b(find|explore|investigate|research|look (?:at|into|for)|survey|why)\b/i],
  ["build", /\b(build|add|implement|make|port|create|wire|refactor|move|rename|update|change)\b/i],
];

export function helperKind({description = "", agentType = "", prompt = ""} = {}) {
  const d = String(description || ""), t = String(agentType || ""), p = String(prompt || "").slice(0, 400);
  const uiBrief = /^\s*UI review:/i.test(p); // a review's brief STARTS with it; a UI builder's brief only contains the line
  if (/builder/i.test(t)) return {role: "worker", review: null, job: (JOBS.find(([, re]) => re.test(d)) || ["build"])[0], round: 1};
  const isReview = uiBrief || REVIEW.test(d) || /review|verif|check|judge|triage/i.test(t);
  if (isReview) {
    const review = uiBrief || UI.test(d) ? "ui" : PLAN.test(d) ? "plan" : "code";
    return {role: "reviewer", review, job: null, round: roundOf(d)};
  }
  const job = t === "Explore" ? "research" : (JOBS.find(([, re]) => re.test(d)) || ["other"])[0];
  if (t === "Plan" || /^\s*(write|make|draft)?\s*(the |a )?plan\b/i.test(d) || /\bplan (?:for|of|the)\b/i.test(d)) return {role: "planner", review: null, job: "other", round: 1};
  return {role: "worker", review: null, job, round: 1};
}

// "round 2", "round two", "re-review", "second review", "review again" -> 2 or the number named; else 1
export function roundOf(d) {
  const s = String(d || "");
  const m = /\bround\s*(\d+)\b/i.exec(s);
  if (m) return Math.max(1, Math.min(9, +m[1]));
  if (/\bround\s*(two|three)\b/i.exec(s)) return /three/i.test(s) ? 3 : 2;
  if (/\bre-?review|\bsecond (review|look|round)|\breview again\b|\bthird (review|look|round)/i.test(s)) return /third/i.test(s) ? 3 : 2;
  return 1;
}

export const isFableModel = m => /fable/i.test(String(m || ""));
