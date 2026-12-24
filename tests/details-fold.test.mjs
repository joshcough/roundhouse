// tests/details-fold.test.mjs: to-do #2666: the proof in a chat note or a to-do is drawn folded under Details
// (views/details.mjs; the board runs it, the app's DetailsFold.swift is the same rule). tests/fixtures/parity/details-fold.json
// holds both to one set of answers. The bridge still refuses a finished claim with no proof.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {foldNote, foldTodo} from "../views/details.mjs";
import {proofRefusal} from "../bridge/proof-note.mjs";

const cases = JSON.parse(readFileSync(new URL("./fixtures/parity/details-fold.json", import.meta.url), "utf8"));

test("the shared cases: what stays in sight and what folds", () => {
  for (const c of cases.notes) assert.deepEqual(foldNote(c.text), {shown: c.shown, details: c.details}, c.text);
  for (const c of cases.todos) assert.deepEqual(foldTodo(c.text), {shown: c.shown, details: c.details}, c.text);
});
test("a note: Proved by folds wherever it stands; what follows it for the reader stays", () => {
  const n = foldNote("The list keeps its place now. Proved by: board tests 40/40. The reviewer signed off. It reaches your iPad with the next install.");
  assert.equal(n.shown, "The list keeps its place now. It reaches your iPad with the next install.");
  assert.equal(n.details, "Proved by: board tests 40/40. The reviewer signed off.");
});
test("Not proved: one that changes what the reader should expect stays as a plain sentence, the rest folds", () => {
  assert.equal(foldNote("Fixed. Not proved: on your iPad, until the next install.").shown, "Fixed. Not checked yet: on your iPad, until the next install.");
  assert.equal(foldNote("Fixed. Not proved: it still fails with an empty list.").shown, "Fixed. Not checked yet: it still fails with an empty list.");
  assert.deepEqual(foldNote("Fixed. Not proved: the whole suite, which runs later."), {shown: "Fixed.", details: "Not proved: the whole suite, which runs later."});
});
test("nothing else is touched: a sentence with \"proved by\" in it, a code block, data, a note that is all proof", () => {
  for (const t of ["The rule is proved by: a list.", "Run:\n```\nProof: x\n```\nand look.", "{\"proof\": \"Proved by: x\"}", "Proved by: tests 3/3", "", "Path: /tmp/a stays in a note"]) assert.deepEqual(foldNote(t), {shown: t, details: ""}, t);
});
test("a to-do: proof over several lines, commits, paths and the worker line fold; the message to pass on stays", () => {
  const t = foldTodo("Proof: 5 pass\nmore proof\n```draft to=Sam\nHi Sam\n```\nCommit: 1a2b3c4\nPath: /tmp/a\n(from worker X's report)");
  assert.equal(t.shown, "```draft to=Sam\nHi Sam\n```");
  assert.equal(t.details, "Proof: 5 pass\nmore proof\nCommit: 1a2b3c4\nPath: /tmp/a\n(from worker X's report)");
});
test("the bridge still refuses a finished claim with no proof", () => {
  const claim = "Done: the search now finds old notes too, on every tab, and the list keeps its place when you come back.";
  assert.match(proofRefusal(claim), /note refused/); assert.equal(proofRefusal(claim + " Proved by: search.test 4/4."), "");
});
