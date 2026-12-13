import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, existsSync} from "node:fs";
import {reportResult, reportProblem, reportTemplate, REPORT_FIELDS, isChangeId} from "../tools/report-result.mjs";
import {agentsAuto} from "../bridge/agents.mjs";
import {agentOk} from "../bridge/todos.mjs";
import {doneLine} from "../bridge/notify.mjs";

const good = {status: "done", proof: "12 pass", summary: "Added the schema.", commits: ["abc1234 roundhouse"], branch: "roundhouse:report-schema", change: "o/roundhouse#12", not_done: "", handoff: []};

test("valid report: every field kept, no invalid flag", () => {
  const r = reportResult("Done.\n" + JSON.stringify(good));
  assert.equal(r.status, "done"); assert.equal(r.change, "o/roundhouse#12"); assert.equal(r.summary, "Added the schema.");
  assert.equal(r.invalid, undefined); assert.equal(reportProblem(JSON.stringify(good)), "");
});
test("change given as a sentence: moved to summary, never a change, report flagged", () => {
  const r = reportResult(JSON.stringify({status: "done", change: "Added the schema for reports."}));
  assert.equal(r.change, undefined); assert.equal(r.summary, "Added the schema for reports."); assert.match(r.invalid, /change must be a change id/);
  assert.equal(isChangeId("#12"), true); assert.equal(isChangeId("https://github.com/o/r/pull/12"), true); assert.equal(isChangeId("fixed the bug in #12"), false);
});
test("missing status and text-only reports are problems", () => {
  assert.equal(reportResult('{"proof":"x"}'), null); assert.match(reportProblem('{"proof":"x"}'), /no status/);
  assert.match(reportProblem("All done, tests pass."), /text only/);
  assert.match(reportProblem('{"status":"great"}'), /status is not/);
});
test("the row says 'Report invalid: why' and the to-do does not close (agentOk false)", () => {
  const box = {agents: [], young: [], last: 0};
  for (const [id, text, why] of [["ag1", "All done, tests pass.", /text only/], ["ag2", JSON.stringify({status: "done", change: "a sentence here"}), /change id/]]) {
    agentsAuto(box, {event: "start", agentId: id, label: "x y z"});
    agentsAuto(box, {event: "handback", agentId: id, phase: "post", text, result: reportResult(text)});
    const a = [...box.agents, ...box.young].find(x => x.id === id);
    assert.match(a.act.text, /^Report invalid: /); assert.match(a.invalid, why);
    a.state = "done"; assert.equal(agentOk(a), false);
  }
});
test("the banner line uses the same parser: summary, never a raw sentence in change", () => {
  assert.equal(doneLine(JSON.stringify(good), "Worker"), "Worker finished: Added the schema.");
  assert.doesNotMatch(doneLine("{\"status\":\"done\",\"proof\":\"p\"", "W"), /[{}]/);
});
test("the brief templates are generated from the schema (no drift)", () => {
  const t = reportTemplate();
  for (const f of REPORT_FIELDS) assert.ok(t.includes(JSON.stringify(f.name)));
  const files = [new URL("../docs/one-ai-brief.md", import.meta.url).pathname,
    (process.env.CLAUDE_SKILLS_DIR || new URL("../../claude-skills", import.meta.url).pathname) + "/skills/coordinator/SKILL.md"];
  let checked = 0;
  for (const f of files) {
    if (!existsSync(f)) { if (f.endsWith("one-ai-brief.md")) assert.fail(f + " missing"); continue; }
    assert.ok(readFileSync(f, "utf8").includes(t), f + " has a report template that differs from tools/report-result.mjs --result-template");
    checked++;
  }
  assert.ok(checked >= 1);
});
