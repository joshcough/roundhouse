// tests/agent-resume-brief.test.mjs — issue #353: a worker the main session resumes with a new brief (SendMessage after
// plan approval, say) takes that brief's label and steps: the board must not read "Plan ... step 2 of 10" during the build.
import test from "node:test";
import assert from "node:assert/strict";
import {briefSteps} from "../tools/brief-steps.mjs";
import {agentsApply, agentsAuto, agentsView} from "../bridge/agents.mjs";

const T0 = 1_700_000_000_000;
const box = () => ({last: 0, agents: []});
const served = (b, id, now = T0) => agentsView(b, 0, now).agents.find(a => a.id === id);
const PLAN = "Goal: plan the export.\n1. Read the ticket.\n2. Read the code.\n3. Write the plan.\n";

// A planning worker that ticked 2 of its 3 steps and handed back needs-decision.
function planner(b, label = "Plan SDPC-128 export") {
  agentsAuto(b, {event: "spawn", session: "s1", toolUseId: "tu1", description: label, agentType: "general-purpose", prompt: PLAN, steps: briefSteps(PLAN)}, T0);
  agentsAuto(b, {event: "start", session: "s1", agentId: "ag1", agentType: "general-purpose"}, T0 + 1);
  agentsApply(b, {id: "ag1", event: "status", text: "x"}, T0 + 2); // a hand touch lists the young row
  agentsApply(b, {id: "ag1", event: "step", n: 1}, T0 + 3);
  agentsApply(b, {id: "ag1", event: "step", n: 2}, T0 + 4);
  agentsAuto(b, {event: "handback", agentId: "ag1", phase: "post", text: "plan ready", result: {status: "needs-decision", question: "Approve?"}}, T0 + 5);
}
const resume = (b, text, at = T0 + 10) => {
  agentsAuto(b, {event: "message", agentId: "ag1", from: "main", text}, at);
  agentsAuto(b, {event: "activity", agentId: "ag1", what: "Read x"}, at + 1);
};

test("a resume with a new numbered brief and a Label: line: the row takes both, steps start unticked", () => {
  const b = box();
  planner(b);
  assert.match(served(b, "ag1", T0 + 6).label, /^Plan SDPC-128/);
  resume(b, "The user approved the plan. Build it now.\nLabel: Build SDPC-128 export\nSteps:\n1. Write the code.\n2. Test it.\n3. Push.\n4. Open the PR.\n");
  const v = served(b, "ag1", T0 + 20);
  assert.equal(v.label, "Build SDPC-128 export");
  assert.deepEqual(v.steps, ["Write the code.", "Test it.", "Push.", "Open the PR."].map(text => ({text, done: false})));
  assert.match(v.show.line, /^Step 1 of 4/);
});

test("a resume with new steps and no Label: line: a Plan label becomes Build", () => {
  const b = box();
  planner(b);
  resume(b, "Approved. Build it:\n1. Write the code.\n2. Test it.\n");
  const v = served(b, "ag1", T0 + 20);
  assert.equal(v.label, "Build SDPC-128 export");
  assert.equal(v.steps.length, 2); assert.ok(v.steps.every(x => !x.done));
});

test("a resume with no list (an answer, a nudge) keeps the label and the ticks", () => {
  const b = box();
  planner(b);
  resume(b, "He picked the short name. Go on.");
  const v = served(b, "ag1", T0 + 20);
  assert.equal(v.label, "Plan SDPC-128 export");
  assert.deepEqual(v.steps.map(x => x.done), [true, true, false]);
});

test("a label set by hand is never replaced by a resume; the agent's own messages never change the row", () => {
  const b = box();
  planner(b);
  const row = b.agents.find(a => a.id === "ag1" || a.aka === "ag1");
  Object.assign(row, {label: "The user's name for it", handLabel: true}); // as --agent-update <id> --label leaves it
  resume(b, "Label: Build it\n1. a\n2. b\n");
  assert.equal(served(b, "ag1", T0 + 20).label, "The user's name for it");
  assert.equal(served(b, "ag1", T0 + 20).steps.length, 2, "the steps still follow the new brief");
  const c = box();
  planner(c);
  agentsAuto(c, {event: "message", agentId: "ag1", from: "agent", text: "Label: Other\n1. a\n2. b\n"}, T0 + 10);
  assert.equal(served(c, "ag1", T0 + 20).label, "Plan SDPC-128 export");
  assert.equal(served(c, "ag1", T0 + 20).steps.length, 3);
});
