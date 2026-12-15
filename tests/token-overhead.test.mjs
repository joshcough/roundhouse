// tests/token-overhead.test.mjs — the tokens Roundhouse adds to every session stay inside a budget (to-do #525,
// docs/token-overhead.md). The budgets are the sizes measured when the doc was written plus 10%: a change that grows the
// brief, the coordinator skill or the worker brief past them fails here, so the growth is a decision (raise the budget
// and the doc's table together), never an accident. Estimated tokens (characters / CHARS_PER_TOKEN), so no API key.
import test from "node:test";
import assert from "node:assert/strict";
import {fixedItems, eventItems, sessionSum, estTokens} from "../tools/token-overhead.mjs";

const MEASURED = {home: 16012, generic: 14806, worker: 1716}; // tokens, 2026-12-15 (docs/token-overhead.md)
// The briefs alone, cut to their new size when the home brief was shortened to arrive whole (to-do #539): 3,518 → 2,990
const BRIEF_MEASURED = {"brief-home": 2990, "brief-generic": 1784};
const BUDGET = Object.fromEntries(Object.entries(MEASURED).map(([k, v]) => [k, Math.round(v * 1.1)]));

test("the fixed overhead of a main session (brief + coordinator skill + config) stays inside its budget", async () => {
  const items = await fixedItems();
  for (const i of items) assert.ok(i.text.length > 0, i.id + " measured nothing: the tool lost track of where it lives");
  for (const i of items) i.chars = i.text.length;
  const home = estTokens("x".repeat(sessionSum(items, "brief-home"))), generic = estTokens("x".repeat(sessionSum(items, "brief-generic")));
  assert.ok(home <= BUDGET.home, `home profile: ${home} tokens, budget ${BUDGET.home}. Trim it, or raise the budget here and in docs/token-overhead.md`);
  assert.ok(generic <= BUDGET.generic, `generic profile: ${generic} tokens, budget ${BUDGET.generic}. Trim it, or raise the budget here and in docs/token-overhead.md`);
});

test("each SessionStart brief (brief + role line) stays inside its own budget", async () => {
  const items = await fixedItems();
  for (const [id, measured] of Object.entries(BRIEF_MEASURED)) {
    const tokens = estTokens(items.find(i => i.id === id).text), budget = Math.round(measured * 1.1);
    assert.ok(tokens <= budget, `${id}: ${tokens} tokens, budget ${budget}. Trim it, or raise the budget here and in docs/token-overhead.md (it must still arrive whole: tests/brief-fit.test.mjs)`);
  }
});

test("what every worker carries (the skill-list entry + the brief boilerplate) stays inside its budget", async () => {
  const [fixed, events] = [await fixedItems(), await eventItems()];
  const brief = events.find(i => i.id === "worker-brief"), listing = fixed.find(i => i.id === "skill-listing");
  assert.ok(brief.text.length > 1000, "the brief shape was not found in the coordinator skill");
  const worker = estTokens(brief.text + listing.text);
  assert.ok(worker <= BUDGET.worker, `worker: ${worker} tokens, budget ${BUDGET.worker}`);
});

test("with the watcher running, the hook adds nothing to a prompt, a tool call or a stop", async () => {
  const events = await eventItems();
  assert.equal(events.find(i => i.id === "hook-steady").text, "");
  assert.ok(events.find(i => i.id === "stop-block").text.length > 0, "the stand-in bridge did not reach the hook (the steady-state zero would prove nothing)");
});
