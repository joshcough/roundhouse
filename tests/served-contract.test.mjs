// The served-rows contract (docs/plans/2026-12-12-convention-audit.md B1, B2, E2; to-do #126): the bridge serves what a
// row shows and which taps it accepts; tests/contract/served.json is made from the bridge's own code
// (tools/served-contract.mjs), and the board (board/test/Test/ServedContractSpec.purs) and the app
// (swift/Tests/BridgeChatTests/ServedContractTests.swift) decode it and must draw its `expect`. Here: the file is what the
// code makes today, the seed covers every value, and every served action is one the bridge accepts (every other hand
// action is refused or changes nothing).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {servedContract, todoSeed, agentSeed, NOW, FILE, FILTER_TABLE} from "../tools/served-contract.mjs";
import {changesFiltersDryRun} from "../bridge/changes.mjs";
import {todosAct, todosForYouCount, TODO_SOURCE_TAGS, TODO_HAND_ACTIONS, TODO_TABS, TODO_STATUS_TONES} from "../bridge/todos.mjs";
import {AI_STATES} from "../bridge/served.mjs";
import {queueLiveWorkers} from "../bridge/queue.mjs";
import {agentsSeen, agentsRequest, agentsStopCheck, AGENT_SHOW_KINDS, AGENT_ACTIONS} from "../bridge/agents.mjs";

const clone = x => JSON.parse(JSON.stringify(x));

test("tests/contract/served.json is what the bridge's code serves today (node tools/served-contract.mjs --write)", () => {
  assert.equal(fs.readFileSync(FILE, "utf8"), JSON.stringify(servedContract(), null, 1) + "\n");
});

test("the seed covers every to-do source, every agent show kind and both card kinds with and without retry", () => {
  const c = servedContract();
  const sources = new Set(todoSeed().todos.map(t => t.source || "quick"));
  for (const s of Object.keys(TODO_SOURCE_TAGS)) assert.ok(sources.has(s), "no " + s + " row");
  assert.ok(c.todos.expect.rows.some(r => r.tag === "Jira"));
  assert.ok(c.todos.served.todos.some(t => t.note && t.images && t.images.length), "a row with its note's pictures (to-do #212)");
  const rec = c.todos.served.todos.find(t => t.recommended);
  assert.ok(rec && rec.options.includes(rec.recommended) && c.todos.expect.rows.find(r => r.id === rec.id).recommended === rec.recommended, "a question row with Claude's pick, one of its options (to-do #242)");
  assert.ok(c.todos.served.todos.some(t => t.noRecommendation && !t.recommended), "a question row with no pick and why (msg #383)");
  const kinds = new Set(c.agents.expect.rows.map(r => r.kind));
  for (const k of AGENT_SHOW_KINDS) assert.ok(kinds.has(k), "no " + k + " agent row");
  for (const k of kinds) assert.ok(AGENT_SHOW_KINDS.includes(k), k + " is not in AGENT_SHOW_KINDS");
  assert.ok(c.asks.expect.some(a => a.retry) && c.asks.served.some(a => a.kind === "blocked" && !a.retry) && c.asks.served.some(a => a.kind === "permission"));
});

test("every served to-do action is accepted; every other hand action is refused or changes nothing", () => {
  const c = servedContract();
  for (const r of c.todos.expect.rows) for (const act of TODO_HAND_ACTIONS) {
    const box = clone(todoSeed());
    let out = null, err = null;
    try { out = todosAct(box, r.id, act, NOW, {}, () => null, () => null, true); } catch (e) { err = e; }
    if (r.actions.includes(act)) assert.ok(!err && out.changed, `#${r.id} ${act} is served but ${err ? "refused: " + err.message : "changes nothing"}`);
    else assert.ok(err || !out.changed, `#${r.id} ${act} is accepted but not served`);
  }
  // a CI row: Quick's tick is refused, its delete is not (the live mismatch: the app drew a tick box the bridge refused)
  assert.deepEqual(c.todos.expect.rows.find(r => r.id === 8), {id: 8, tag: "CI", actions: ["delete", "dismiss", "later"], ord: 8, tab: "forClaude", blocked: false});
  // a source row he dismissed (to-do #255): Undo brings it back; no tick, no second dismiss; its chip says Dismissed
  const d = c.todos.expect.rows.find(r => r.id === 24), ds = c.todos.served.todos.find(r => r.id === 24);
  assert.deepEqual([d.actions, d.tab, ds.status], [["undo", "delete"], "done", {text: "Dismissed", tone: "ok"}]);
  assert.ok(!("dismissSig" in ds) && ds.dismissedBy === "user", "the signature is never served");
});

test("counts.forYou is the badge's to-do part; ord follows the served order", () => {
  const c = servedContract();
  assert.equal(c.todos.served.counts.forYou, todosForYouCount(todoSeed()));
  assert.deepEqual(c.todos.served.todos.map(t => t.ord), c.todos.served.todos.map((_, i) => i));
});

test("every served agent action is accepted; every other tap is refused", () => {
  const c = servedContract();
  for (const r of c.agents.expect.rows) for (const act of ["seen", ...AGENT_ACTIONS]) {
    const box = clone(agentSeed());
    let err = null;
    try { if (act === "seen") agentsSeen(box, r.id, NOW); else if (act === "stop" && box.agents.find(x => x.id === r.id && x.task)) agentsStopCheck(box, r.id, NOW); else agentsRequest(box, r.id, act, NOW); } catch (e) { err = e; } // a job's Stop is the orphan rule; an agent's asks the main session (story #151)
    if (r.actions.includes(act)) assert.ok(!err, `${r.id} ${act} is served but refused: ${err && err.message}`);
    else assert.ok(err, `${r.id} ${act} is accepted but not served`);
  }
  const {finishedToday, now, ...fin} = c.agents.served.counts;
  assert.deepEqual(fin, {finished: c.agents.expect.rows.filter(r => r.group === "finished" && !r.system).length + 7, finishedAll: c.agents.expect.rows.filter(r => r.group === "finished").length + 7});
  // the Work tab's headline and pills (counts.now): the shape every client reads, and Needs a look as the rows say it
  assert.deepEqual(Object.keys(now), ["agents", "queued", "needsYou", "jobsOwn", "jobsUnder", "services", "servicesDown"]);
  assert.equal(now.needsYou, c.agents.expect.rows.filter(r => r.group === "look" && !r.system).length);
  assert.equal(now.agents, queueLiveWorkers(agentSeed().agents), "the headline counts what the worker limit counts");
  assert.equal(typeof finishedToday, "number");
});

test("the server's askCard serves the card text from cardtext.mjs, never its own", () => {
  const src = fs.readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8");
  assert.match(src, /const askCard = a => \(\{[^\n]*head: cardHead\(a\), \.\.\.cardButtons\(a\)/);
  const retry = servedContract().asks.expect.find(a => a.id === "retry");
  assert.deepEqual(retry, {id: "retry", head: "Worker \"Piano build\" was refused", allow: "Retry", deny: "Leave it", retry: true});
});

test("every to-do tab and status tone is served by the seed; blocked is the waits; status only on done rows", () => {
  const c = servedContract(), rows = c.todos.served.todos;
  for (const t of TODO_TABS) assert.ok(rows.some(r => r.tab === t), "no row on " + t);
  for (const r of rows) assert.ok(TODO_TABS.includes(r.tab), r.tab);
  const tones = new Set(rows.filter(r => r.status).map(r => r.status.tone));
  for (const t of TODO_STATUS_TONES) assert.ok(tones.has(t), "no " + t + " status");
  for (const r of rows) { assert.equal(r.blocked, !!(r.waits && r.waits.length), "#" + r.id); if (r.status) assert.ok(r.done, "#" + r.id); }
  assert.deepEqual(rows.find(r => r.id === 16).status, {text: "Claude decided", tone: "claude"}); // one wording, every client
  // the counts are the served tabs: forClaude and open count ready rows, catchUp every row on it
  assert.equal(c.todos.served.counts.forClaude, rows.filter(r => r.tab === "forClaude" && !r.blocked).length);
  assert.equal(c.todos.served.counts.open, rows.filter(r => r.tab === "open" && !r.blocked).length);
  assert.equal(c.todos.served.counts.catchUp, rows.filter(r => r.tab === "catchUp").length);
});

test("finished agent rows carry finishedAt; only a row the bridge calls quiet carries quietSince", () => {
  const c = servedContract();
  for (const a of c.agents.served.agents) {
    if (["done", "failed", "stopped"].includes(a.state)) assert.ok(a.finishedAt > 0, a.id + " has no finishedAt");
    assert.equal(a.quietSince != null, a.show.kind === "quiet", a.id);
  }
});

test("every AI state is served with its words, and every route that serves aiState serves aiText beside it", () => {
  const c = servedContract();
  assert.deepEqual(c.ai.map(x => x.served.aiState), AI_STATES);
  for (const x of c.ai) assert.ok(x.served.aiText.tip, x.served.aiState);
  assert.equal(c.ai.find(x => x.served.aiState === "deaf").expect.label, "Claude not listening");
  const src = fs.readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8");
  const served = src.split("\n").filter(l => /\baiState: (aiStateOf\(\)|state)[,}]/.test(l));
  assert.ok(served.length >= 3);
  for (const l of served) assert.match(l, /aiText: aiText\(/, l.slice(0, 120));
  // the states the bridge can answer are AI_STATES
  for (const m of src.matchAll(/return [^;\n]*\? "(\w+)" : "(\w+)"/g)) if (/deaf|busy|offline|live/.test(m[0])) for (const w of [m[1], m[2]]) assert.ok(AI_STATES.includes(w), w);
});

test("every stored quote names who it quotes; a change uses the coordinator's word", () => {
  const c = servedContract();
  assert.deepEqual(c.replies.expect, ["You", "Claude", "To-do #3", "To do", "Agent", "Job", "Service", "MR !69", "Process", "Story o/r#14", "Ticket ABC-12"]);
  const src = fs.readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8");
  assert.match(src, /return \{\.\.\.x, who: replyWho\(x, names\)\};/);
});

// ---- slice 3 (to-do #195): Fix it, the filters' dry run, wait chips

test("Fix it is served as fix {text} on his own live rows with a failed pipeline or open comments, and nowhere else", () => {
  const c = servedContract();
  assert.deepEqual(c.changes.expect.filter(r => r.fix).map(r => r.fix), ["Fix change o/r!1: pipeline failed, 3 new comments", "Fix change o/r!5: 1 new comment", "Fix change o/r!6: pipeline failed"]);
  for (const r of c.changes.served.changes) {
    const want = !!(["draft", "open"].includes(r.state) && r.role === "mine" && (r.pipeline === "failed" || (r.comments && r.comments.open > 0)));
    assert.equal(!!r.fix, want, r.id);
    if (r.fix) assert.ok(!r.fix.text.includes(r.title), "no forge text: " + r.id);
  }
});

test("the filters' dry run answers the shared match table: a matched row with no pin leaves, by the matching filter", () => {
  const c = servedContract();
  const table = JSON.parse(fs.readFileSync(FILTER_TABLE, "utf8"));
  assert.equal(c.changeFilters.length, table.cases.length);
  for (const [i, d] of c.changeFilters.entries()) {
    assert.equal(d.name, table.cases[i].name);
    assert.equal(d.served.leave, d.want ? 1 : 0, d.name);
    if (d.want) assert.equal(d.served[d.want], 1, d.name);
  }
});

test("the dry run uses the sweep's pins, changes nothing, and refuses reset and an empty list", () => {
  const box = {last: 3, changes: [
    {id: "old!1", repo: "old", state: "open"}, {id: "old!2", repo: "old", state: "open", agent: "a1"}, {id: "old!3", repo: "old", state: "open"}, {id: "new!1", repo: "new", state: "open"},
  ]};
  const before = JSON.stringify(box);
  const [one, two] = changesFiltersDryRun(box, [{ignoreAdd: ["old"]}, {ignoreAdd: ["new"]}], new Set(["old!3"]), NOW);
  assert.deepEqual(one, {leave: 1, repo: 1, age: 0, ids: ["old!1"]}, "an agent and a to-do's wait keep theirs");
  assert.deepEqual(two, {leave: 1, repo: 1, age: 0, ids: ["new!1"]}, "each patch alone");
  assert.equal(JSON.stringify(box), before);
  for (const bad of [[], null, [{reset: true}], [{nope: 1}]]) assert.throws(() => changesFiltersDryRun(box, bad), e => e.code === 400, JSON.stringify(bad));
  const src = fs.readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8");
  assert.match(src, /"\/v1\/changes\/filters\/dry-run" && req\.method === "POST"/);
});

test("every open row with waits or rows waiting on it is served its chips: one per wait, then one per row it unblocks", () => {
  const c = servedContract();
  for (const r of c.todos.served.todos) {
    if (r.done) { assert.equal(r.chips, undefined, "#" + r.id); continue; }
    const waits = r.chips ? r.chips.filter(x => x.role === "waits" || x.role === "from") : [], unblocks = r.chips ? r.chips.filter(x => x.role === "unblocks") : [];
    if (r.repeat) { // story #324: one "repeats" chip first, in place of the start-time chip
      assert.equal(r.chips[0].role, "repeats", "#" + r.id); assert.equal(r.chips[0].kind, "repeat");
      assert.equal(waits.length, (r.waits || []).filter(w => w.notBefore == null).length, "#" + r.id);
    } else assert.equal(waits.length, (r.waits || []).length, "#" + r.id);
    assert.deepEqual(unblocks.map(x => +x.id), r.blocks || [], "#" + r.id);
    for (const x of r.chips || []) { assert.ok(["todo", "agent", "change", "time", "repeat"].includes(x.kind)); assert.ok(["plain", "warn"].includes(x.tone)); assert.ok(x.text); }
  }
  assert.deepEqual(c.todos.expect.rows.find(r => r.id === 21).chips.map(x => [x.text, x.tone]), [
    ["#2 Row 2", "plain"], ["agent Piano build · failed", "warn"], ["MR !1", "plain"], ["MR !3 · closed", "warn"],
  ]);
  assert.deepEqual(c.todos.expect.rows.find(r => r.id === 22).chips, [{kind: "time", id: String(NOW + 2 * 24 * 3600e3), role: "from", text: "from Jan 17 08:00", tone: "plain"}], "a start time (to-do #211): its own words, no jump, no \"waits on\"");
});

// ---- slice 3b (to-do #195): B3 text and B4 errors

test("one time spec: the terminal board formats every case with served.mjs (served.json's times)", () => {
  const src = fs.readFileSync(new URL("../bridge/termboard.mjs", import.meta.url), "utf8");
  assert.match(src, /import \{agoText, spanText\} from "\.\/served\.mjs";/);
  assert.match(src, /const ago = agoText, span = spanText;/);
});

test("his words are served stripped: the thread and tick rows use shownText; the board's own rows keep a typed [x]", () => {
  const c = servedContract();
  assert.deepEqual(c.shown.map(x => x.served), ["play it again", "slower please", "louder", "[a]b] text", "[not closed text", "[" + "x".repeat(41) + "] too long a tag", "[x] typed on the board", "plain words", "[Piano]no space"]);
  const board = fs.readFileSync(new URL("../bridge/board.mjs", import.meta.url), "utf8"), server = fs.readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8");
  assert.match(board, /kind: "msg", id: m\.id, t: m\.t, text: shownText\(m\.text, m\.device\),/);
  assert.match(server, /\.\.\.tickText\(\{text: shownText\(m\.text, m\.device\), device: m\.device\}, device\)/);
});

test("every error answer carries a code: json() adds the status's; already-open and bad-reply are named", () => {
  const c = servedContract();
  for (const e of c.errors.served) assert.equal(e.body.error.code, c.errors.codes[e.status], String(e.status));
  assert.equal(c.errors.alreadyOpen.body.error.code, "already-open");
  const src = fs.readFileSync(new URL("../bridge/server.mjs", import.meta.url), "utf8");
  assert.match(src, /res\.end\(JSON\.stringify\(withErrorCode\(code, obj\)\)\)/);
  assert.equal((src.match(/code: "already-open"/g) || []).length, 2);
  assert.match(src, /code: "bad-reply"/);
  for (const k of c.errors.named) assert.ok(src.includes('"' + k + '"'), k);
});

test("a message's length is UTF-16 units: the limit cases straddle the bridge's own check", () => {
  const c = servedContract();
  assert.deepEqual(c.limits.cases.map(x => [x.units, x.ok]), [[20000, true], [20000, true], [20002, false]]);
  assert.ok(c.limits.cases[2].count <= c.limits.messageMax, "the refused one is under the limit in code points: a code-point count would pass it");
});

test("agents: every served sentence uses only the tokens clients fill; the quiet sentences are the ones the board turns clock-first", () => {
  const c = servedContract();
  for (const a of c.agents.served.agents) for (const m of a.show.line.matchAll(/\{([^}]*)\}/g)) assert.ok(["last-ago", "last", "state", "when", "ship", "stall", "tick"].includes(m[1]), a.id + ": " + m[0]);
  assert.deepEqual(c.agents.served.agents.filter(a => a.show.kind === "quiet").map(a => a.show.line), ["Quiet for {last}"]);
  assert.deepEqual(c.unknown.expectAgentsNoShow.map(x => x.line), ["Unknown state", "Unknown state"]);
});
