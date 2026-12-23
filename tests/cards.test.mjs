// Story #392: one push when a Work card finishes (bridge/cards.mjs), none per agent or helper, again after a restart.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, writeFileSync, chmodSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {cardChanges, cardPushes, cardOf} from "../bridge/cards.mjs";
import {resolveSettings, readSettingsFile} from "../bridge/settings.mjs";
import {cardAlert} from "../bridge/apns.mjs";

const todos = [{id: 41, title: "Fix the tick", story: "o/r#9"}, {id: 42, title: "Lonely to-do"}];
const stories = [{ref: "o/r#9", title: "Metronome"}];
const row = (id, o = {}) => ({id, state: "running", label: id, ...o});
const step = (seen, rows, td = todos) => cardChanges(seen, rows, td, new Map());

test("a card with two agents and a helper pushes once, when the last one ends", () => {
  let r = step(null, [row("w1", {todos: [41]}), row("h1", {parent: "w1"}), row("w2", {story: "o/r#9"})]);
  assert.equal(r.fire.length, 0);
  r = step(r.seen, [row("w1", {todos: [41]}), row("h1", {parent: "w1", state: "done"}), row("w2", {story: "o/r#9", state: "done"})]);
  assert.equal(r.fire.length, 0, "a helper and an agent ending: the card still works");
  r = step(r.seen, [row("w1", {todos: [41], state: "done"}), row("h1", {parent: "w1", state: "done"}), row("w2", {story: "o/r#9", state: "done"})]);
  assert.deepEqual(r.fire.map(f => [f.card.key, f.outcome]), [["story:o/r#9", "done"]]);
  assert.deepEqual(cardPushes(r.fire, todos, stories, true), [{key: "story:o/r#9", title: "Metronome", outcome: "done"}]);
  assert.equal(step(r.seen, [row("w1", {todos: [41], state: "done"})]).fire.length, 0, "nothing again for a card that stays finished");
});

test("a helper alone never makes a card push; failed and needs-you say so", () => {
  let r = step(null, [row("a", {todos: [42]}), row("h", {parent: "a"})]);
  r = step(r.seen, [row("a", {todos: [42]}), row("h", {parent: "a", state: "done"})]);
  assert.equal(r.fire.length, 0);
  r = step(r.seen, [row("a", {todos: [42], state: "failed"}), row("h", {parent: "a", state: "done"})]);
  assert.deepEqual(r.fire.map(f => f.outcome), ["failed"]);
  let q = step(null, [row("b", {todos: [42]})]);
  q = step(q.seen, [row("b", {todos: [42], state: "done", report: JSON.stringify({status: "needs-decision", question: "which?"})})]);
  assert.deepEqual(q.fire.map(f => f.outcome), ["needs-you"]);
  assert.equal(cardAlert({title: "T", outcome: "needs-you"}).title, "Needs you");
});

test("a card that restarts and finishes again pushes again; a start-up look fires nothing", () => {
  let r = step(null, [row("a", {todos: [42], state: "done"})]);
  assert.equal(r.fire.length, 0, "seeded at start");
  r = step(r.seen, [row("a", {todos: [42]})]);
  r = step(r.seen, [row("a", {todos: [42], state: "done"})]);
  assert.equal(r.fire.length, 1);
  r = step(r.seen, [row("a", {todos: [42], state: "done"}), row("a2", {todos: [42]})]);
  r = step(r.seen, [row("a", {todos: [42], state: "done"}), row("a2", {todos: [42], state: "done"})]);
  assert.equal(r.fire.length, 1);
});

test("a row on no ticket is its own card; a to-do ticked meanwhile keeps its card", () => {
  const placed = new Map();
  let r = cardChanges(null, [row("x", {todos: [42]})], todos, placed);
  r = cardChanges(r.seen, [row("x", {state: "done"})], [], placed); // the to-do is gone, the row's todos field too
  assert.equal(r.fire.length, 1);
  assert.equal(r.fire[0].card.key, "todo:42");
  assert.equal(cardOf([row("y")], [], row("y")), null);
});

test("the switch: off sends none; on by default; one switch per setting file", () => {
  const fire = [{card: {key: "todo:42", kind: "todo", num: 42, agents: []}, outcome: "done"}];
  assert.deepEqual(cardPushes(fire, todos, stories, false), []);
  assert.equal(cardPushes(fire, todos, stories, true).length, 1);
  assert.equal(resolveSettings({}).pushWorkDone.value, true);
  const dir = mkdtempSync(path.join(tmpdir(), "nr-cards-")), f = path.join(dir, "settings.json");
  writeFileSync(f, JSON.stringify({pushWorkDone: false})); chmodSync(f, 0o600);
  assert.equal(resolveSettings({file: readSettingsFile(f).values}).pushWorkDone.value, false);
});

