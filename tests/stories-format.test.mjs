// tests/stories-format.test.mjs: tools/stories-format.mjs, the one module that reads and writes a story's text
// (docs/stories.md): every parsing case, the rules on a write, the byte-for-byte rewrites, proof, the order and the caps.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import * as F from "../tools/stories-format.mjs";

const SEED = JSON.parse(fs.readFileSync(new URL("./fixtures/stories-seed.json", import.meta.url), "utf8"));
const BODY = "## Why\nIt hurts today.\n\n## Acceptance criteria\n- [ ] AC1: First\n- [x] AC2: Second\n\n## Notes\nPlan: docs/x.md\n";

test("the hand-written seed stories parse as they are: a why, criteria with ids in order, no flag", () => {
  assert.equal(SEED.nodes.length, 7);
  for (const n of SEED.nodes) {
    const p = F.parseStory(n.body, "joshcough/roundhouse");
    assert.deepEqual(p.flags, [], `#${n.number}`);
    assert.equal(p.format, false);
    assert.ok(p.why.length > 20, `#${n.number} has a why`);
    assert.deepEqual(p.criteria.map(c => c.id), p.criteria.map((_, i) => "AC" + (i + 1)), `#${n.number}`);
    assert.ok(p.criteria.every(c => !c.done && !c.dropped && c.text));
    F.checkTitle(n.title);
    for (const c of p.criteria) F.checkCriterion(c.text);
  }
  assert.deepEqual(SEED.nodes.map(n => F.parseStory(n.body).criteria.length), [6, 9, 7, 7, 6, 5, 5]);
  const order = F.orderRefs(SEED.order.body, SEED.order.repo);
  assert.equal(order.length, 29);
  assert.deepEqual(order.slice(0, 3), ["joshcough/roundhouse#146", "acme/plans#1", "joshcough/roundhouse#147"]);
});

test("references: owner/repo#n, #n in a default repo, an issue URL; nothing else", () => {
  assert.deepEqual(F.parseRef("o/r#12"), {repo: "o/r", number: 12});
  assert.deepEqual(F.parseRef("#7", "o/r"), {repo: "o/r", number: 7});
  assert.equal(F.parseRef("#7"), null);
  assert.deepEqual(F.parseRef("https://github.com/o/r/issues/3"), {repo: "o/r", number: 3});
  for (const bad of ["o/r", "o/r#0", "o/r#x", "12", "https://example.com/o/r/issues/3", "o/../r#1", "o/r#1; rm", ""]) assert.equal(F.parseRef(bad, ""), null, bad);
  assert.ok(F.sameRef({repo: "O/R", number: 1}, {repo: "o/r", number: 1}));
  assert.deepEqual(F.refsIn("see o/r#1 and o/r#1, then a/b#22 (not #5 or x#1)").map(F.refText), ["o/r#1", "a/b#22"]);
});

test("trust: owner, member and collaborator only", () => {
  for (const a of ["OWNER", "MEMBER", "COLLABORATOR"]) assert.equal(F.trusted(a), true);
  for (const a of ["CONTRIBUTOR", "NONE", "FIRST_TIME_CONTRIBUTOR", "", null, undefined]) assert.equal(F.trusted(a), false);
});

test("parse: what a person might type on the website", () => {
  const p = F.parseStory("## WHY\r\nBecause.\r\n\r\n## acceptance Criteria\r\n* [ ] AC1: Star box\r\n- [X] ac2: Capital X\r\n- [ ] No id here\r\n- [x] ~~AC4: Gone~~ (dropped)\r\n");
  assert.equal(p.why, "Because.");
  assert.deepEqual(p.criteria.map(c => [c.id, c.text, c.done, c.dropped]), [["AC1", "Star box", false, false], ["AC2", "Capital X", true, false], [null, "No id here", false, false], ["AC4", "Gone", true, true]]);
  assert.deepEqual(p.flags, ["no-id"]);
  assert.equal(p.format, false, "a criterion with no id is shown and flagged, not a broken story");
  assert.equal(F.liveCriteria(p).length, 3);
});

test("parse: a heading in a code fence, indented boxes and boxes outside the criteria are ignored; an unknown heading is kept", () => {
  const body = ["## Why", "See:", "```", "## Acceptance criteria", "- [ ] AC9: in a fence", "```", "- [ ] AC8: a box in the why", "", "## Acceptance criteria", "- [ ] AC1: Real",
    "  - [ ] AC2: nested", "\t- [ ] AC3: indented", "~~~", "- [ ] AC4: fenced", "~~~", "", "## Risks", "Some text", "", "## Blocked by", "o/r#12, o/r#15 and #3"].join("\n");
  const p = F.parseStory(body, "o/r");
  assert.deepEqual(p.criteria.map(c => c.id), ["AC1"]);
  assert.match(p.why, /## Acceptance criteria/, "the fenced heading is the why's text");
  assert.deepEqual(p.other, [{heading: "Risks", text: "Some text"}]);
  assert.deepEqual(p.blockedBy, ["o/r#12", "o/r#15", "o/r#3"]);
});

test("parse: a story with no criteria section, or none in it, is never dropped: it is flagged", () => {
  for (const body of ["", null, "just text", "## Why\nx\n", "## Why\nx\n\n## Acceptance criteria\n\nnone yet\n", "## Why\nx\n\n## Acceptance criteria\n- [x] ~~AC1: gone~~ (dropped)\n"]) {
    const p = F.parseStory(body);
    assert.ok(p.flags.includes("no-criteria"), JSON.stringify(body));
    assert.equal(p.format, true);
    assert.equal(F.gate(p, []).ok, false);
  }
  assert.deepEqual(F.parseStory("").flags, ["no-why", "no-criteria"]);
  const twice = F.parseStory("## Why\nx\n## Acceptance criteria\n- [ ] AC1: a\n- [ ] AC1: b\n");
  assert.ok(twice.flags.includes("same-id") && twice.format);
  const second = F.parseStory("## Why\none\n## Why\ntwo\n## Acceptance criteria\n- [ ] AC1: a\n");
  assert.equal(second.why, "one");
  assert.deepEqual(second.other, [{heading: "Why", text: "two"}], "a second heading of the same name is kept as text");
});

test("the rules on a write: title, why, criteria, count", () => {
  assert.equal(F.checkTitle("  The Plan lane lists stories  "), "The Plan lane lists stories");
  for (const bad of ["", "  ", "a\nb", "x".repeat(81), "ABC-12 do it", "#12 do it"]) assert.throws(() => F.checkTitle(bad), F.StoryError, JSON.stringify(bad));
  assert.throws(() => F.checkWhy(" "), /needs a why/);
  assert.throws(() => F.checkWhy("a\n## Notes\nb"), /heading/);
  assert.equal(F.checkCriterion("- [ ] AC3: It works"), "It works");
  for (const bad of ["", "a\nb", "x".repeat(201), "~~no~~"]) assert.throws(() => F.checkCriterion(bad), F.StoryError);
  F.checkCriterion("x".repeat(200));
  assert.throws(() => F.checkCount(0), /at least one/);
  assert.throws(() => F.checkCount(13), /at most 12/);
  assert.equal(F.checkCount(8), "");
  assert.match(F.checkCount(9), /consider splitting/);
});

test("buildStory writes the headings in order and numbers the criteria; what it writes parses back", () => {
  const {body, warning} = F.buildStory({why: "Who asked.", criteria: ["One", "Two"], notes: "Plan: docs/x.md", blockedBy: ["o/r#1"]});
  assert.equal(body, "## Why\nWho asked.\n\n## Acceptance criteria\n- [ ] AC1: One\n- [ ] AC2: Two\n\n## Notes\nPlan: docs/x.md\n\n## Blocked by\no/r#1\n");
  assert.equal(warning, "");
  const p = F.parseStory(body);
  assert.deepEqual([p.why, p.notes, p.blockedBy, p.flags], ["Who asked.", "Plan: docs/x.md", ["o/r#1"], []]);
  assert.throws(() => F.buildStory({why: "x", criteria: []}), /at least one/);
  assert.throws(() => F.buildStory({why: "", criteria: ["a"]}), /needs a why/);
  assert.match(F.buildStory({why: "x", criteria: Array(9).fill("c")}).warning, /splitting/);
});

test("a rewrite changes only the part it was asked to change; every other byte stays", () => {
  assert.equal(F.setWhy(BODY, "New why."), BODY.replace("It hurts today.", "New why."));
  assert.equal(F.setNotes(BODY, "Other"), BODY.replace("Plan: docs/x.md", "Other"));
  assert.equal(F.setNotes(BODY, ""), "## Why\nIt hurts today.\n\n## Acceptance criteria\n- [ ] AC1: First\n- [x] AC2: Second\n", "an emptied last section goes with its heading");
  const noNotes = "## Why\nw\n\n## Acceptance criteria\n- [ ] AC1: a\n\n## Risks\nkeep me\n";
  assert.equal(F.setNotes(noNotes, "N"), noNotes + "\n## Notes\nN\n", "a missing section is added at the end when nothing known follows");
  assert.equal(F.setBlockedBy(BODY, ["o/r#1", "o/r#2"]), BODY + "\n## Blocked by\no/r#1, o/r#2\n");
  const noWhy = "## Acceptance criteria\n- [ ] AC1: a\n";
  assert.equal(F.setWhy(noWhy, "W"), "## Why\nW\n\n" + noWhy, "a missing section goes before the known one that follows it");
  const crlf = BODY.replace(/\n/g, "\r\n");
  assert.equal(F.tickCriterion(crlf, "AC1", true).body, crlf.replace("- [ ] AC1", "- [x] AC1"), "CRLF stays CRLF");
  assert.equal(F.setBlockedBy(F.setBlockedBy(BODY, ["o/r#1"]), []), BODY, "the fallback line added and removed leaves the body as it was");
});

test("criteria: tick, untick, add (highest id plus one), edit, drop (the line stays, struck)", () => {
  assert.equal(F.tickCriterion(BODY, "ac1", true).body, BODY.replace("- [ ] AC1", "- [x] AC1"));
  assert.equal(F.tickCriterion(BODY, "AC2", false).body, BODY.replace("- [x] AC2", "- [ ] AC2"));
  assert.throws(() => F.tickCriterion(BODY, "AC9", true), /no criterion AC9/);
  assert.throws(() => F.tickCriterion(BODY, "2", true), /named by its id/);
  const added = F.addCriterion(BODY, "Third");
  assert.equal(added.id, "AC3");
  assert.equal(added.body, BODY.replace("- [x] AC2: Second\n", "- [x] AC2: Second\n- [ ] AC3: Third\n"));
  assert.equal(F.editCriterion(BODY, "AC1", "First, reworded").body, BODY.replace("AC1: First", "AC1: First, reworded"));
  const dropped = F.dropCriterion(BODY, "AC1");
  assert.equal(dropped.body, BODY.replace("- [ ] AC1: First", "- [x] ~~AC1: First~~ (dropped)"));
  assert.equal(F.addCriterion(dropped.body, "New").id, "AC3", "a dropped id is never reused");
  assert.throws(() => F.tickCriterion(dropped.body, "AC1", true), /dropped/);
  assert.throws(() => F.dropCriterion(F.dropCriterion(BODY, "AC1").body, "AC2"), /at least one/, "the last live criterion cannot be dropped");
  const atEnd = F.addCriterion("## Why\nw\n\n## Acceptance criteria\n- [ ] AC1: a", "b");
  assert.equal(atEnd.body, "## Why\nw\n\n## Acceptance criteria\n- [ ] AC1: a\n- [ ] AC2: b\n");
  const twelve = F.buildStory({why: "w", criteria: Array(12).fill("c")}).body;
  assert.throws(() => F.addCriterion(twelve, "one more"), /at most 12/);
});

test("a criterion written with no id gets one at the next write, and keeps its tick", () => {
  const body = "## Why\nw\n\n## Acceptance criteria\n- [ ] AC2: Has one\n- [x] By hand\n* [ ] Another\n";
  const r = F.tickCriterion(body, "AC2", true);
  assert.equal(r.body, "## Why\nw\n\n## Acceptance criteria\n- [x] AC2: Has one\n- [x] AC3: By hand\n* [ ] AC4: Another\n");
  assert.deepEqual(r.given, [{id: "AC3", text: "By hand"}, {id: "AC4", text: "Another"}]);
});

test("proof: a tick counts only with a trusted 'met' comment newer than the last untick", () => {
  const p = F.parseStory("## Why\nw\n## Acceptance criteria\n- [x] AC1: a\n- [x] AC2: b\n- [ ] AC3: c\n- [x] ~~AC4: d~~ (dropped)\n");
  const c = (body, at, association = "OWNER") => ({body, createdAt: `2026-12-16T00:00:${String(at).padStart(2, "0")}Z`, association});
  assert.deepEqual(F.gate(p, []), {ok: false, open: ["AC3"], unproven: ["AC1", "AC2"], format: false});
  const comments = [c("AC1 met: test a passes\nmore text", 1), c("AC2 met: by a stranger", 2, "NONE"), c("unrelated AC2 met: no", 3), c("AC2 met:", 4)];
  assert.deepEqual(F.proofs(comments), {AC1: {proof: "test a passes", at: "2026-12-16T00:00:01Z"}});
  assert.deepEqual(F.gate(p, comments).unproven, ["AC2"]);
  const later = [...comments, c("AC2 met: commit abc", 6), c("AC1 unticked: it broke", 7)];
  assert.deepEqual(Object.keys(F.proofs(later)), ["AC2"], "an untick after the proof voids it");
  assert.deepEqual(Object.keys(F.proofs([c("AC1 unticked", 9), c("AC1 met: again", 5)])), [], "by time, not by the order they came in");
  const all = F.parseStory("## Why\nw\n## Acceptance criteria\n- [x] AC1: a\n");
  assert.equal(F.gate(all, [c(F.proofLine("AC1", "shot.png\nsecond line"), 1)]).ok, true);
  assert.equal(F.proofLine("AC1", "a\nb"), "AC1 met: a b");
});

test("the order: the forms a person might type, text kept, a story listed twice", () => {
  const body = "The order.\n\n1. o/a#12\n2) o/a#7 the second\n- o/b#3\n* #9\n1. https://github.com/o/c/issues/4\n1. not a reference\nsome words o/z#1\n1. o/a#12\n";
  const p = F.parseOrder(body, "o/plans");
  assert.deepEqual(p.entries.map(e => e.ref), ["o/a#12", "o/a#7", "o/b#3", "o/plans#9", "o/c#4"]);
  assert.deepEqual(p.dups, [{ref: "o/a#12", line: 9}]);
  assert.deepEqual(F.orderRefs("", "o/p"), []);
});

test("editOrder: one line moves; --to counts open stories; duplicates and pruned lines go; the rest stays", () => {
  const body = "Top text.\n\n1. o/a#1\n1. o/a#2\n1. o/a#3\n1. o/a#4\n";
  const move = (place, extra = {}) => F.editOrder(body, "o/a", {move: "o/a#4", place, ...extra});
  assert.equal(move({top: true}).body, "Top text.\n\n1. o/a#4\n1. o/a#1\n1. o/a#2\n1. o/a#3\n");
  assert.equal(move({top: true}).rank, 1);
  assert.equal(move({before: "o/a#2"}).body, "Top text.\n\n1. o/a#1\n1. o/a#4\n1. o/a#2\n1. o/a#3\n");
  assert.equal(move({after: "#1"}).body, "Top text.\n\n1. o/a#1\n1. o/a#4\n1. o/a#2\n1. o/a#3\n");
  assert.equal(move({end: true}).body, body, "already last: not a byte changes");
  // #1 is closed: rank 2 is the place before the second OPEN story (#3)
  const to = move({to: 2}, {isOpen: r => r !== "o/a#1"});
  assert.equal(to.body, "Top text.\n\n1. o/a#1\n1. o/a#2\n1. o/a#4\n1. o/a#3\n");
  assert.equal(to.rank, 2);
  assert.equal(move({to: 99}).body, body);
  assert.throws(() => move({before: "o/a#9"}), /not in the order/);
  assert.throws(() => move({after: "o/a#4"}), /against itself/);
  assert.throws(() => move({to: 0}), /whole number/);
  const added = F.editOrder(body, "o/a", {move: "o/b#5"});
  assert.equal(added.body, body + "1. o/b#5\n");
  assert.equal(added.rank, 5);
  const messy = "1. o/a#1 keep these words\n1. o/a#2\nnote\n1. o/a#1\n1. o/a#3\n";
  const cleaned = F.editOrder(messy, "o/a", {move: "o/a#3", place: {top: true}, prune: ["o/a#2"]});
  assert.equal(cleaned.body, "1. o/a#3\n1. o/a#1 keep these words\nnote\n");
  assert.deepEqual(cleaned.removed, ["o/a#2"]);
  assert.equal(F.editOrder(messy, "o/a", {remove: "o/a#3"}).body, "1. o/a#1 keep these words\n1. o/a#2\nnote\n");
  assert.equal(F.editOrder(F.newOrderBody(), "o/a", {move: "o/a#1"}).body, F.newOrderBody() + "\n1. o/a#1\n", "the first story of a new order");
  assert.equal(F.editOrder("1. o/a#1\r\n1. o/a#2\r\n", "o/a", {move: "o/a#2", place: {top: true}}).body, "1. o/a#2\r\n1. o/a#1\r\n");
});

test("caps: a long text is cut with an ellipsis and cut: true; one line means one line", () => {
  assert.deepEqual(F.cap("abc", 3), {text: "abc", cut: false});
  assert.deepEqual(F.cap("abcd", 3), {text: "ab…", cut: true});
  assert.equal(F.oneLine("a\nb\u001b[31m c", 50), "a b [31m c");
  const p = F.parseStory("## Why\n" + "w".repeat(1200) + "\n## Acceptance criteria\n" + Array.from({length: 25}, (_, i) => `- [ ] AC${i + 1}: c`).join("\n") + "\n");
  const c = F.capStory("t".repeat(300), p);
  assert.equal(c.title.length, 200);
  assert.equal(c.why.length, 1000);
  assert.equal(c.criteria.length, 20);
  assert.equal(c.cut, true);
  assert.equal(F.capStory("t", F.parseStory(BODY)).cut, false);
});
