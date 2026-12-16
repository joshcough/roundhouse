// tests/tokens-switches.test.mjs — the token switches (story #194): per bridge, stored by that bridge
// (<state>/token-switches.json), read on every use, so a change applies to the next job with no restart. The spawn
// switches are applied by the real hook (tools/bridge-hook.mjs + tools/token-gate.mjs), the wake switches by the bridge.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {TOKEN_SWITCHES, tokenSwitchValues, tokenSwitchChange, tokenSwitchView, writeTokenSwitches} from "../bridge/token-switches.mjs";
import {tokenGate, roundFor, noteReview, noteEdit, readRounds} from "../tools/token-gate.mjs";
import {ITEMS, PARTS} from "../bridge/tokens.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {sandbox, run, hookEnv} from "./helpers/hook-runner.mjs";
import {addonsBridge, until} from "./helpers/addons-bridge.mjs";

test("AC3: every part that can be turned off has a switch beside it saying what turning it off loses", t => {
  const keys = TOKEN_SWITCHES.map(s => s.key);
  for (const want of ["fableReviewers", "uiReview", "reviewRounds", "workCheck", "extraHelpers", "planReview", "wakeReady", "wakeIdle"]) assert.ok(keys.includes(want), want);
  const parts = new Set(PARTS.map(p => p.id));
  for (const s of TOKEN_SWITCHES) {
    assert.ok(parts.has(s.part), s.key + " sits beside a part");
    assert.ok(s.label.length > 5 && s.loses.length > 30 && /[.]$/.test(s.loses), s.key + " says what turning it off loses");
  }
  // every item the report says a switch cuts names a real switch on the same part
  for (const [id, it] of Object.entries(ITEMS)) if (it.switch) { const s = TOKEN_SWITCHES.find(x => x.key === it.switch); assert.ok(s, id); assert.equal(s.part, it.part, id); }
  const dir = tempDir(t, "rh-sw-");
  const v = tokenSwitchView(dir, {watcherOn: true});
  assert.ok(v.every(s => s.on === true), "all on by default: today's behaviour");
  assert.equal(v.find(s => s.key === "workCheck").watcher, "work", "the work check is its watcher's switch");
  assert.deepEqual(v.find(s => s.key === "reviewRounds").choices.map(c => c.value), [0, 1, 2, 3]);
});

test("switch store: only known switches with the right value; the work check goes through its watcher", t => {
  const dir = tempDir(t, "rh-sw-");
  assert.deepEqual(tokenSwitchValues(dir).reviewRounds, 0);
  assert.equal(tokenSwitchChange(dir, {nope: true}).status, 400);
  assert.equal(tokenSwitchChange(dir, {uiReview: "off"}).status, 400);
  assert.equal(tokenSwitchChange(dir, {reviewRounds: 5}).status, 400);
  assert.equal(tokenSwitchChange(dir, {workCheck: false}).status, 409);
  const r = tokenSwitchChange(dir, {uiReview: false, reviewRounds: 2, planReview: true});
  assert.deepEqual([r.values, r.changed], [{uiReview: false, reviewRounds: 2}, ["uiReview", "reviewRounds"]], "a default is not written");
  writeTokenSwitches(dir, r.values);
  assert.equal(tokenSwitchValues(dir).uiReview, false);
  fs.writeFileSync(path.join(dir, "token-switches.json"), "{not json");
  assert.equal(tokenSwitchValues(dir).uiReview, true, "a broken file: the defaults, never a refusal of everything");
});

test("the spawn gate: each switch refuses only its own spawns, and says what to do instead", t => {
  const on = tokenSwitchValues(tempDir(t, "rh-sw-"));
  const off = k => ({...on, [k]: false});
  const plan = {description: "Plan review of the sync plan", model: "fable", prompt: "x"};
  const ui = {description: "Walk the export screen", model: "opus", prompt: "UI review: walk it"};
  const code = {description: "Code review of the export", model: "fable", prompt: "x"};
  const help = {description: "Find where exports are saved", subagent_type: "Explore", prompt: "x"};
  for (const x of [plan, ui, code, help]) assert.ok(tokenGate({switches: on, input: x, parent: "w1"}).allow, "all on: " + x.description);
  assert.match(tokenGate({switches: off("planReview"), input: plan}).deny, /plan reviews are off.*say in your report/);
  assert.ok(tokenGate({switches: off("planReview"), input: code}).allow);
  assert.match(tokenGate({switches: off("uiReview"), input: ui}).deny, /UI reviews are off/);
  assert.ok(tokenGate({switches: off("uiReview"), input: {description: "Build the screen", prompt: "Style guide\nUI review: spawn one"}}).allow, "a UI builder is not a UI review");
  assert.match(tokenGate({switches: off("fableReviewers"), input: code}).deny, /model "opus"/);
  assert.match(tokenGate({switches: off("fableReviewers"), input: {...code, model: undefined}}).deny, /no model/, "an inherited model may be Fable");
  assert.match(tokenGate({switches: off("fableReviewers"), input: {...code, model: "opus", subagent_type: "fork"}}).deny, /fork/);
  assert.ok(tokenGate({switches: off("fableReviewers"), input: {...code, model: "opus"}}).allow);
  assert.ok(tokenGate({switches: off("fableReviewers"), input: {description: "Build it", model: "fable"}}).allow, "a Fable builder is not a reviewer");
  assert.match(tokenGate({switches: off("extraHelpers"), input: help, parent: "w1"}).deny, /Do this part yourself/);
  assert.ok(tokenGate({switches: off("extraHelpers"), input: help, parent: ""}).allow, "the main session still starts workers");
  assert.ok(tokenGate({switches: off("extraHelpers"), input: code, parent: "w1"}).allow, "a worker's reviewers still run");
});

test("review rounds: reviewers started together are one round; an edit opens the next; the limit refuses only past it", t => {
  const st = tempDir(t, "rh-rounds-"), sw = {...tokenSwitchValues(st), reviewRounds: 1};
  const gate = input => tokenGate({switches: sw, input, parent: "w1", rounds: readRounds(st, "w1")});
  const find = {description: "Find issues, axis 1", subagent_type: "rh-verifier", model: "opus"};
  const triage = {description: "Triage the review findings", subagent_type: "rh-verifier", model: "opus"};
  assert.equal(roundFor({}, "code"), 1);
  let g = gate(find); assert.ok(g.allow); noteReview(st, "w1", g.review);
  g = gate({...find, description: "Find issues, axis 2"}); assert.ok(g.allow, "a second finder in the same round"); noteReview(st, "w1", g.review);
  g = gate(triage); assert.ok(g.allow, "the triage of that round"); noteReview(st, "w1", g.review);
  noteEdit(st, "w1");
  assert.match(gate(find).deny, /round 2; this bridge allows 1/, "after a fix, a second round is past the limit");
  assert.ok(tokenGate({switches: {...sw, reviewRounds: 2}, input: find, parent: "w1", rounds: readRounds(st, "w1")}).allow);
  assert.ok(tokenGate({switches: sw, input: find, parent: "w2", rounds: readRounds(st, "w2")}).allow, "another worker counts its own");
  assert.ok(tokenGate({switches: sw, input: find, parent: "", rounds: {}}).allow, "the main session is never limited");
  assert.match(tokenGate({switches: sw, input: {description: "Code review round 2"}, parent: "w3", rounds: {}}).deny, /round 2/, "a description naming round 2");
});

test("AC4: switches are per bridge and stored by that bridge; turning one off applies to the next spawn and the next wake line, no restart", async t => {
  const b = await addonsBridge(t, {env: {CLAUDE_CONFIG_DIR: ""}});
  const sb = sandbox();
  const spawnPlanReview = () => run({session_id: "s1", cwd: path.join(sb.root, "guitar-app"), hook_event_name: "PreToolUse", tool_name: "Agent", agent_id: "w1",
    tool_input: {description: "Plan review of the sync plan", prompt: "Read the plan.", model: "opus", subagent_type: "general-purpose"}, tool_use_id: "toolu_1"}, hookEnv({...sb, state: b.state}, {NR_HOOK_STATE: b.state}));
  const denied = r => { const o = r.json && r.json.hookSpecificOutput; return o && o.permissionDecision === "deny" ? o.permissionDecisionReason : ""; };
  assert.equal(denied(await spawnPlanReview()), "", "on: let through");
  assert.equal((await b.local("POST", "/v1/tokens/switches", {planReview: false})).status, 200, "a program on this Mac may (the CLI)");
  const fromPage = await b.req("POST", "/v1/tokens/switches", {"content-type": "application/json", origin: "http://example.com", "sec-fetch-site": "cross-site"}, {planReview: true});
  assert.equal(fromPage.status, 403, "a web page may not");
  let r = await b.keyed("POST", "/v1/tokens/switches", {planReview: false});
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.switches.find(s => s.key === "planReview").on, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(b.state, "token-switches.json"), "utf8")), {planReview: false}, "stored by this bridge, in its state folder");
  assert.match(denied(await spawnPlanReview()), /plan reviews are off/, "the next spawn is refused, no restart");
  r = await b.keyed("POST", "/v1/tokens/switches", {planReview: true});
  assert.equal(denied(await spawnPlanReview()), "", "and on again at once");

  // the wake lines: a to-do turning ready wakes Claude only while wakeReady is on
  const add = async body => (await b.local("POST", "/v1/todos", {detail: "why + steps", ...body})).json.todo.id;
  const ready = async () => (await b.local("GET", "/v1/terminal?since=0&app=chat")).json.msgs.filter(m => m.kind === "todoready");
  const A = await add({title: "First"}); await add({title: "Then this", kind: "for-claude", blockedBy: [String(A)]});
  assert.equal((await b.keyed("POST", "/v1/tokens/switches", {wakeReady: false})).status, 200);
  assert.equal((await b.local("POST", `/v1/todos/${A}/action`, {action: "done"})).status, 200);
  await b.local("GET", "/v1/todos");
  assert.deepEqual(await ready(), [], "off: no TODO READY line");
  assert.equal((await b.keyed("POST", "/v1/tokens/switches", {wakeReady: true})).status, 200);
  const C = await add({title: "Second"}), D = await add({title: "And this", kind: "for-claude", blockedBy: [String(C)]});
  await b.local("POST", `/v1/todos/${C}/action`, {action: "done"});
  await until(async () => (await ready()).length === 1);
  assert.deepEqual((await ready()).map(m => m.todo.id), [D], "on again: the next one wakes Claude");

  // the work check is its watcher's switch: shown here, changed there
  const v = (await b.keyed("GET", "/v1/tokens")).json;
  assert.equal(v.switches.find(s => s.key === "workCheck").watcher, "work");
  assert.equal((await b.keyed("POST", "/v1/tokens/switches", {workCheck: false})).status, 409);
  assert.equal((await b.keyed("POST", "/v1/watchers/work", {on: false})).status, 200);
  assert.equal((await b.keyed("GET", "/v1/tokens")).json.switches.find(s => s.key === "workCheck").on, false);
});
