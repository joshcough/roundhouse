// tests/todo-product.test.mjs — a new to-do finds its product by itself (bridge/todo-product.mjs, to-do #2622): the table
// of how each row is made and what that gives, the list's reading, and the whole way on a real bridge with its own port
// and a temporary state folder: --todo-add, --ask --todo, a list that is there or missing, and the CLI's one line under a
// row it cannot place. Every name here is made up.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {spawn} from "node:child_process";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";
import {productsClean, productsReader, productOfRepo, productOfPath, todoProduct, PRODUCTS_FILE} from "../bridge/todo-product.mjs";
import {todosAdd, todosAct, todosSync, todosNoteQuestions, todosQuestionsAnswered, questionNote, todosPlaceWith, watcherRowsApply, parseGroup} from "../bridge/todos.mjs";

const LIST = {products: [
  {name: "Tide Pool", repos: ["acme/tide-pool", "acme/tide-pool-ipad"]},
  {name: "Sky Lark", repos: ["Lark-Org/sky-lark"]},
  {name: "Two Rooks", repos: ["acme/rook", "other/rook"]},
]};
const products = productsClean(LIST, parseGroup);

test("a repo's product in any spelling; a bare name only when one product has it; another owner's repo is not ours", () => {
  for (const r of ["acme/tide-pool", "Acme/Tide-Pool", "tide-pool", "acme/tide-pool.git", "acme/tide-pool-ipad", "tide-pool-ipad"]) assert.equal(productOfRepo(products, r), "Tide Pool", r);
  assert.equal(productOfRepo(products, "rook"), "Two Rooks", "two repos of that name, one product");
  for (const r of ["", null, "tide", "someone/tide-pool", "stories"]) assert.equal(productOfRepo(products, r), "", String(r));
  const twins = productsClean({products: [{name: "A", repos: ["a/app"]}, {name: "B", repos: ["b/app"]}]}, parseGroup);
  assert.equal(productOfRepo(twins, "app"), "", "two products: never a guess");
  assert.equal(productOfRepo(twins, "b/app"), "B");
});

test("a worktree's product: its <repo>-wt folder first, else the nearest folder named as a repo", () => {
  assert.equal(productOfPath(products, "/Users/x/dev/tide-pool-wt/sky-lark"), "Tide Pool", "a branch named as another product's repo");
  assert.equal(productOfPath(products, "/Users/x/dev/sky-lark"), "Sky Lark");
  assert.equal(productOfPath(products, "/Users/x/dev/notes"), "");
  assert.equal(productOfPath(products, undefined), "");
});

test("the list: bad entries are left out; a missing or broken file is no list; an edit is read without a restart", t => {
  assert.deepEqual(productsClean({products: [null, {name: ""}, {name: "x".repeat(41), repos: []}, {name: " Tide  Pool ", repos: ["a/b", "a/b", 3, "no spaces please"]}, {name: "tide pool", repos: ["c/d"]}]}, parseGroup), [{name: "Tide Pool", repos: ["a/b"]}]);
  for (const x of [null, [], {}, {products: {}}, "x"]) assert.deepEqual(productsClean(x, parseGroup), []);
  const dir = tempDir(t, "nr-products-"), said = [], read = productsReader(dir, {parseGroup, log: m => said.push(m)});
  assert.deepEqual(read(), []);
  fs.writeFileSync(path.join(dir, PRODUCTS_FILE), "{oops");
  assert.deepEqual(read(), []); read();
  assert.equal(said.length, 1, "said once, not at every row");
  fs.writeFileSync(path.join(dir, PRODUCTS_FILE), JSON.stringify(LIST));
  assert.deepEqual(read(), products);
});

// ---------------------------------------------------------------- the table
const agents = {
  w1: {id: "w1", label: "On the tide", worktree: "/x/tide-pool-wt/fix", repo: "tide-pool", todoIds: [1]},
  w2: {id: "w2", label: "On a story", story: "Lark-Org/sky-lark#4", worktree: "/x/tide-pool-wt/other"},
  w3: {id: "w3", label: "On a change", change: "sky-lark#30", worktree: "/x/tide-pool-wt/third"},
  w4: {id: "w4", label: "Started by w1", parent: "w1"},
  w5: {id: "w5", label: "Nowhere", todoIds: [2]},
  w6: {id: "w6", label: "Only its to-do", todoIds: [1]},
};
const changes = [
  {id: "sky-lark#30", repo: "sky-lark", source: "lark-fix"},
  {id: "acme/tide-pool#7", repo: "acme/tide-pool", source: "shared-screen", agent: "w1"},
  {id: "acme/tide-pool#8", repo: "acme/tide-pool", source: "alone"},
];
// #1 is w1's own to-do, put under "Shop front" by hand; #2 is w5's, with no group
function store(t) {
  const box = {last: 0, next: 0, todos: []};
  todosAdd(box, {title: "The tide job", detail: "d", group: "Shop front"}, 1);
  todosAdd(box, {title: "A plain job", detail: "d"}, 1);
  const findAgent = id => agents[id] || null, findChange = id => changes.find(c => c.id === id) || null;
  todosPlaceWith((b, row, o) => todoProduct(row, {box: b, products, findAgent, findChange, changes}, o));
  t.after(() => todosPlaceWith(null));
  return {box, add: (body, opts = {}) => todosAdd(box, {detail: "d", ...body}, 2, findAgent, findChange, {changes, ...opts}).group};
}

test("--todo-add: the story, then the change, then the worktree, then the worker's own to-do; --group wins; what knows nothing gets none", t => {
  const {box, add} = store(t);
  const wt = {worktree: "/x/tide-pool-wt/fix", repo: "tide-pool"};
  assert.equal(add({title: "a", story: "Lark-Org/sky-lark#4", from: {change: "acme/tide-pool#8", ...wt}}), "Sky Lark", "its story first");
  assert.equal(add({title: "b", story: "acme/stories#4", from: {change: "sky-lark#30", ...wt}}), "Sky Lark", "a story in a repo of no product: its change");
  assert.equal(add({title: "c", from: wt}), "Tide Pool", "its worktree");
  assert.equal(add({title: "c2", from: {worktree: "/x/tide-pool-wt/fix"}}), "Tide Pool", "the folder alone");
  assert.equal(add({title: "d", from: {agent: "w2"}}), "Sky Lark", "the worker's story before the worker's folder");
  assert.equal(add({title: "e", from: {agent: "w3"}}), "Sky Lark", "the worker's change before its folder");
  assert.equal(add({title: "f", from: {agent: "w1"}}), "Tide Pool", "the worker's folder before its own to-do");
  assert.equal(add({title: "f2", from: {agent: "w6"}}), "Shop front", "nothing but the worker's to-do");
  assert.equal(add({title: "g", from: {agent: "w4"}}), "Tide Pool", "a helper: the worker that started it");
  assert.equal(add({title: "Merge acme/tide-pool#8 on Friday"}), "Tide Pool", "a change its title names");
  assert.equal(add({title: "acme/tide-pool#8 after sky-lark#30"}), undefined, "changes of two products: never a guess");
  assert.equal(add({title: "h", group: "Taxes", from: wt}), "Taxes", "--group wins");
  assert.equal(add({title: "i", group: "none", from: wt}), undefined, "--group none: none is wanted");
  const n = box.todos.length;
  assert.equal(add({title: "Buy milk"}), undefined);
  assert.equal(box.todos.length, n + 1, "the row is made all the same");
});

test("made from another row: its group, also one that is no product; else what it knows", t => {
  const {box, add} = store(t);
  assert.equal(add({title: "Left from w1", from: {agent: "w1"}}, {inherit: true}), "Shop front", "a worker's report: its to-do's group, not its folder's product");
  assert.equal(add({title: "Left from w2", from: {agent: "w2"}}, {inherit: true}), "Sky Lark");
  assert.equal(add({title: "Left from w5", from: {agent: "w5"}}, {inherit: true}), undefined);
  // a question about a row, and its answer's follow-up
  const qid = todosNoteQuestions(box, {id: 9, text: questionNote({text: "Blue or red?", options: ["Blue", "Red"], recommended: "Blue"})}, 3, {about: box.todos[0]}).added[0], q = box.todos.find(x => x.id === qid);
  assert.equal(q.group, "Shop front");
  q.group = "Sky Lark"; // moved since
  assert.deepEqual(todosQuestionsAnswered(box, {todo: q.id}, 5, "Blue"), [q.id]);
  const f = box.todos.find(x => x.followUpOf === q.id);
  assert.ok(f, "his pick made a follow-up"); assert.equal(f.group, "Sky Lark");
  const free = todosNoteQuestions(box, {id: 10, text: questionNote({text: "Tea?", options: ["Yes", "No"], recommended: "Yes"})}, 3).added[0];
  assert.equal(box.todos.find(x => x.id === free).group, undefined);
});

test("CI and merge queue rows: the to-do whose worker owns the change, else the repo; one he moved or cleared stays", t => {
  const {box} = store(t);
  const sync = rows => todosSync(box, {source: "ci", repos: ["acme/tide-pool"], rows: rows.map(([b, title]) => ({ext: "ci:github:acme/tide-pool:12:" + b, title, repo: "acme/tide-pool"}))}, 5);
  const at = b => box.todos.find(x => (x.ext || "").endsWith(":" + b));
  sync([["shared-screen", "CI failed 1"], ["alone", "CI failed 2"], ["main", "CI failed 3"]]);
  assert.deepEqual(["shared-screen", "alone", "main"].map(b => at(b).group), ["Shop front", "Tide Pool", "Tide Pool"]);
  todosAct(box, at("alone").id, "group", 6, {group: "none"}); todosAct(box, at("main").id, "group", 6, {group: "Taxes"});
  sync([["shared-screen", "CI failed 1 again"], ["alone", "CI failed 2 again"], ["main", "CI failed 3 again"]]);
  assert.deepEqual(["alone", "main"].map(b => [at(b).title, at(b).group]), [["CI failed 2 again", undefined], ["CI failed 3 again", "Taxes"]]);
  const r = watcherRowsApply(box, "merge", "Merge queue", [{key: "pr:acme/tide-pool:7:red", kind: "for-claude", title: "CI red 7"}, {key: "pr:acme/tide-pool:8:red", kind: "for-claude", title: "CI red 8"}], {}, "note", 7);
  assert.deepEqual([7, 8].map(n => box.todos.find(x => x.id === r.out[`pr:acme/tide-pool:${n}:red`]).group), ["Shop front", "Tide Pool"]);
});

test("a recurring row's run keeps the row's group; a finder that fails never loses a row", t => {
  const box = {last: 0, next: 0, todos: []};
  const a = todosAdd(box, {title: "Water the plants", detail: "d", every: "24h", group: "House"}, 1);
  a.notBefore = 1; todosAct(box, a.id, "done", 10);
  assert.equal(box.todos.find(x => x.runOf === a.id).group, "House");
  const err = console.error; console.error = () => {};
  t.after(() => { todosPlaceWith(null); console.error = err; });
  todosPlaceWith(() => { throw new Error("boom"); });
  assert.equal(todosAdd(box, {title: "Still here", detail: "d"}, 11).group, undefined);
});

// ---------------------------------------------------------------- a real bridge
const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname, CLI = new URL("../tools/bridge.mjs", import.meta.url).pathname;
async function bridge(t, list) {
  const dir = tempDir(t, "nr-product-"), state = path.join(dir, "jobs", "state"), port = testPort();
  fs.mkdirSync(state, {recursive: true});
  if (list) fs.writeFileSync(path.join(state, PRODUCTS_FILE), JSON.stringify(list));
  const env = {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_TESTS_PEER_HEADER: "x-test-peer", NR_TEST_PROFILE: "{}"};
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"], {env, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const call = async (method, p, body) => { const r = await fetch(`http://127.0.0.1:${port}${p}`, {method, headers: {"content-type": "application/json"}, ...(body ? {body: JSON.stringify(body)} : {})}); const text = await r.text(); assert.equal(r.status, 200, p + ": " + text); return JSON.parse(text); };
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [CLI, ...args, "--port", String(port)], {cwd: dir, env, stdio: ["ignore", "pipe", "pipe"]});
    let so = "", se = ""; c.stdout.on("data", d => { so += d; }); c.stderr.on("data", d => { se += d; }); c.on("close", code => resolve({code, so, se}));
  });
  return {call, cli, todos: async () => (await call("GET", "/v1/todos")).todos};
}

test("on a bridge: rows are placed as they are made, the list is served to the board, and the CLI says when it found none", async t => {
  const b = await bridge(t, LIST);
  assert.deepEqual((await b.call("GET", "/v1/todos")).products, products, "the board merges the names, so it is given the list");
  const placed = await b.cli("--todo-add", "Fix the tide", "--detail", "d", "--kind", "for-claude", "--story", "acme/tide-pool#3");
  assert.equal(placed.code, 0, placed.se); assert.doesNotMatch(placed.so + placed.se, /no product found/);
  const tide = (await b.todos()).find(x => x.title === "Fix the tide");
  assert.equal(tide.group, "Tide Pool");
  const lost = await b.cli("--todo-add", "Buy milk for the office", "--detail", "d", "--kind", "for-claude");
  assert.equal(lost.code, 0, lost.se);
  const milk = (await b.todos()).find(x => x.title === "Buy milk for the office");
  assert.ok(milk && milk.group === undefined, "still made");
  assert.deepEqual(lost.se.split("\n").filter(l => /product/.test(l)), [`no product found for #${milk.id}: give --group next time (Tide Pool, Sky Lark, Two Rooks), and now: --todo-group ${milk.id} "<name>"`]);
  const none = await b.cli("--todo-add", "Buy tea for the office", "--detail", "d", "--kind", "for-claude", "--group", "none");
  assert.equal(none.code, 0, none.se); assert.doesNotMatch(none.so + none.se, /no product found/, "none was asked for");
  const asked = await b.call("POST", "/v1/questions", {text: "Ship it today?", options: ["Yes", "No"], recommended: "Yes", todo: tide.id});
  assert.equal(asked.todo.group, "Tide Pool", "a question about a row sits with it");
});

test("on a bridge: a worker's report: its result and its handoff take the group of the to-do it worked on, not its folder's product", async t => {
  const b = await bridge(t, LIST);
  const {todo} = await b.call("POST", "/v1/todos", {title: "Paint the shop", detail: "d", kind: "for-claude", group: "Shop front"});
  const ev = body => b.call("POST", "/v1/agents/auto", body);
  await ev({event: "spawn", session: "s1", toolUseId: "tu_p1", description: "Paint job", agentType: "general-purpose", prompt: "Paint it.", todos: [todo.id], worktree: "/x/tide-pool-wt/paint"});
  await ev({event: "launched", agentId: "p1", toolUseId: "tu_p1", status: "async_launched"});
  await ev({event: "start", session: "s1", agentId: "p1", agentType: "general-purpose"});
  const result = {status: "done", proof: "seen", summary: "Painted.", not_done: "", handoff: [{who: "coordinator", what: "Paint the back too"}]};
  await ev({event: "handback", agentId: "p1", phase: "post", text: "report\n" + JSON.stringify(result), result});
  const rows = (await b.call("GET", "/v1/todos?all=1")).todos.filter(x => (x.from || {}).agent === "p1");
  assert.deepEqual(rows.map(x => [x.title, x.group]).sort(), [["Paint job", "Shop front"], ["Paint the back too", "Shop front"]]);
});

test("on a bridge with no list: rows are made as before, nothing is served and the CLI says nothing", async t => {
  const b = await bridge(t, null);
  assert.equal((await b.call("GET", "/v1/todos")).products, undefined);
  const r = await b.cli("--todo-add", "Buy milk for the office", "--detail", "d", "--kind", "for-claude", "--story", "acme/tide-pool#3");
  assert.equal(r.code, 0, r.se); assert.doesNotMatch(r.so + r.se, /product/);
  assert.equal((await b.todos()).length, 1);
});
