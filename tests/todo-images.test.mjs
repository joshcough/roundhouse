// tests/todo-images.test.mjs — pictures on To do rows (to-do #212): a row made from a note (a QUESTION: line, or --todo-add
// --note <n>) carries that note's pictures, copied by the bridge when it is made; --todo-add --image and --todo-image add
// more through the notes' image store; rows stored before this get their note's pictures at startup; the row serves them.
// The store's functions first (bridge/todos.mjs), then a real bridge driven by the real CLI.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdirSync, writeFileSync} from "node:fs";
import path from "node:path";
import {todosAdd, todosAct, todosView, todosText, todosNoteQuestions, todosNoteImages, todoImages, TODO_IMAGES_MAX} from "../bridge/todos.mjs";
import {testPort} from "./helpers/port.mjs";
import {BRIDGE_START_MS} from "./helpers/bridge-proc.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
const box = () => ({last: 0, next: 0, todos: []});
const pic = (id, w = 640, h = 480) => ({id, w, h});

test("todoImages: checked refs, repeats dropped, at most TODO_IMAGES_MAX; a bad list is a 400", () => {
  assert.deepEqual(todoImages(null), []);
  assert.deepEqual(todoImages([pic("img_aaaaaa"), pic("img_aaaaaa"), {id: "img_bbbbbb", w: -3, h: "x"}]), [pic("img_aaaaaa"), {id: "img_bbbbbb", w: 0, h: 0}]);
  assert.equal(todoImages(Array.from({length: 15}, (_, i) => pic("img_" + String(i).padStart(6, "0")))).length, TODO_IMAGES_MAX);
  for (const bad of ["img_aaaaaa", [{id: "../etc/passwd"}], [null]]) assert.throws(() => todoImages(bad), e => e.code === 400);
});

test("a note's QUESTION: rows carry its pictures; asked again with new pictures, the row shows those", () => {
  const b = box();
  todosNoteQuestions(b, {id: 636, app: "chat", text: "Three icons.\nQUESTION: Which icon should Roundhouse use? Options: E | D | B", images: [pic("img_sheet1")]}, 1);
  todosNoteQuestions(b, {id: 637, app: "chat", text: "QUESTION: Ship it?"}, 2);
  const [icon, ship] = b.todos;
  assert.deepEqual([icon.note, icon.images], [636, [pic("img_sheet1")]]);
  assert.equal(ship.images, undefined, "a note with no pictures gives its row none");
  todosNoteQuestions(b, {id: 640, app: "chat", text: "QUESTION: Which icon should Roundhouse use? Options: E | D | B", images: [pic("img_sheet2")]}, 3);
  assert.deepEqual([b.todos.length, icon.note, icon.images], [2, 640, [pic("img_sheet2")]]);
  const served = todosView(b).todos.find(t => t.id === icon.id);
  assert.deepEqual(served.images, [pic("img_sheet2")], "served as stored");
  assert.match(todosText(todosView(b).todos), /Which icon should Roundhouse use\? .*· note #640 · 1 picture/);
});

test("todosAdd keeps body.images; action image adds more (this Mac only), refuses past the cap and on nothing", () => {
  const b = box();
  const t = todosAdd(b, {title: "Pick a colour", kind: "open", images: [pic("img_aaaaaa")]}, 1);
  assert.deepEqual(t.images, [pic("img_aaaaaa")]);
  const r = todosAct(b, t.id, "image", 2, {images: [pic("img_aaaaaa"), pic("img_bbbbbb")]});
  assert.deepEqual([r.changed, t.images.map(x => x.id)], [true, ["img_aaaaaa", "img_bbbbbb"]]);
  assert.equal(todosAct(b, t.id, "image", 3, {images: [pic("img_bbbbbb")]}).changed, false, "the same picture again changes nothing");
  assert.throws(() => todosAct(b, t.id, "image", 4, {images: []}), e => e.code === 400);
  assert.throws(() => todosAct(b, t.id, "image", 4, {images: Array.from({length: 9}, (_, i) => pic("img_x" + String(i).padStart(5, "0")))}), /at most 10/);
  const q = todosNoteQuestions(b, {id: 9, text: "QUESTION: Which?"}, 5).added[0];
  assert.equal(todosAct(b, q, "image", 6, {images: [pic("img_cccccc")]}).changed, true, "a question row takes pictures too");
});

test("todosNoteImages: a stored row with a note and no pictures gets the note's; others are left alone", () => {
  const b = {last: 5, next: 3, todos: [
    {id: 1, title: "Which icon?", kind: "for-you", created: 1, done: false, source: "question", note: 636, rev: 1},
    {id: 2, title: "Has its own", kind: "for-you", created: 1, done: false, note: 636, images: [pic("img_mine00")], rev: 2},
    {id: 3, title: "No note", kind: "for-you", created: 1, done: false, rev: 3},
    {id: 4, title: "Note without pictures", kind: "for-you", created: 1, done: true, note: 700, rev: 4},
  ]};
  const notes = {636: {images: [pic("img_sheet1")]}, 700: {}};
  assert.deepEqual(todosNoteImages(b, id => notes[id] || null), [1]);
  assert.deepEqual(b.todos[0].images, [pic("img_sheet1")]);
  assert.deepEqual(b.todos[1].images, [pic("img_mine00")]);
  assert.equal(b.last, 6, "the clients see it moved");
  assert.deepEqual(todosNoteImages(b, id => notes[id] || null), [], "once: a second sweep changes nothing");
});

// ---------------------------------------------------------------- a real bridge, through the real CLI
// A PNG the bridge takes (its IHDR names the size; small, so it is never scaled).
function png(w, h) {
  const b = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(b, 0);
  b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20);
  return b;
}
function startBridge(t, seed = null) {
  const jobs = tempDir(t, "nr-todoimg-"), port = testPort();
  if (seed) seed(path.join(jobs, "state"));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [RUN, "--no-claude", "--port", String(port), "--jobs-dir", jobs], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_DECIDE_ADDR: ""}});
    let out = "";
    stopFirst(t, child);
    child.stdout.on("data", d => { out += d; if (/jobs:/.test(out)) resolve({port, base: "http://127.0.0.1:" + port, jobs, log: () => out}); });
    child.stderr.on("data", d => { out += d; });
    child.on("exit", code => reject(new Error("bridge exited " + code + "\n" + out)));
    setTimeout(() => reject(new Error("bridge did not start\n" + out)), BRIDGE_START_MS).unref();
  });
}
const call = async (B, method, p, body) => {
  const r = await fetch(B.base + p, {method, headers: {"content-type": "application/json"}, ...(body !== undefined ? {body: JSON.stringify(body)} : {})});
  let j = null; try { j = await r.json(); } catch { /* none */ }
  return {status: r.status, body: j};
};
const upload = async (B, buf) => (await (await fetch(B.base + "/v1/images", {method: "POST", headers: {"content-type": "application/octet-stream"}, body: buf})).json());
const rows = async B => (await call(B, "GET", "/v1/todos")).body.todos;
// The CLI as the AI runs it (a child process; spawn, not spawnSync: the bridge answers from this same process).
const cli = (B, args, cwd) => new Promise(resolve => {
  const c = spawn(process.execPath, [RUN, ...args, "--port", String(B.port)], {cwd, env: {...process.env}});
  let out = "", err = "";
  c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
  c.on("exit", code => resolve({code, out, err}));
});

test("bridge: the question row of a note sent with a picture carries it, and links the note", async t => {
  const B = await startBridge(t);
  const im = await upload(B, png(1200, 800));
  assert.match(im.id, /^img_/);
  const n = (await call(B, "POST", "/v1/inbox", {text: "Three icons.\nQUESTION: Which icon should Roundhouse use? Options: E (recommended) | D | B", app: "chat", images: [im.id]})).body;
  const q = (await rows(B)).find(r => r.source === "question");
  assert.equal(q.note, n.id, "the row links back to its note");
  assert.deepEqual(q.images, [{id: im.id, w: 1200, h: 800}], "the note's picture is on the row");
  const got = await fetch(B.base + "/v1/images/" + im.id);
  assert.equal(got.status, 200, "and the row's picture is served by the one image route");
});

test("bridge: --todo-add --image, --todo-add --note copies the note's pictures, --todo-image adds more", async t => {
  const B = await startBridge(t);
  const dir = tempDir(t, "nr-todoimg-cli-");
  const a = path.join(dir, "a.png"), b = path.join(dir, "b.png");
  writeFileSync(a, png(10, 20)); writeFileSync(b, png(30, 40));
  let r = await cli(B, ["--todo-add", "Pick a colour", "--kind", "open", "--image", a, "--image", b], dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /to-do #\d+ added: Pick a colour · 2 pictures/);
  let row = (await rows(B)).find(x => x.title === "Pick a colour");
  assert.deepEqual(row.images.map(x => [x.w, x.h]), [[10, 20], [30, 40]]);

  const im = await upload(B, png(50, 60));
  const n = (await call(B, "POST", "/v1/inbox", {text: "the sheet", app: "chat", images: [im.id]})).body;
  r = await cli(B, ["--todo-add", "Choose from the sheet", "--kind", "for-you", "--detail", "why and how", "--note", String(n.id), "--image", a], dir);
  assert.equal(r.code, 0, r.err);
  row = (await rows(B)).find(x => x.title === "Choose from the sheet");
  assert.equal(row.note, n.id);
  assert.deepEqual(row.images.map(x => [x.w, x.h]), [[50, 60], [10, 20]], "the note's picture first, then its own");

  r = await cli(B, ["--todo-image", String(row.id), b], dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, new RegExp("to-do #" + row.id + ": 3 pictures on the row"));
  assert.equal((await rows(B)).find(x => x.id === row.id).images.length, 3);

  r = await cli(B, ["--todo-image", String(row.id), path.join(dir, "missing.png")], dir);
  assert.notEqual(r.code, 0, "a file that is not there fails");
  assert.equal((await call(B, "POST", "/v1/todos/" + row.id + "/action", {action: "image", images: ["img_nosuch1"]})).status, 400, "an id the store does not hold is refused");
  assert.equal((await call(B, "POST", "/v1/todos", {title: "x", kind: "open", images: ["img_nosuch1"]})).status, 400);
});

// ---- to-do #3877: pictures come along by themselves, each once
const shot = async (B, buf) => (await (await fetch(B.base + "/v1/shot", {method: "POST", headers: {"content-type": "application/octet-stream"}, body: buf})).json()).path;
const say = async (B, text) => { const r = await call(B, "POST", "/v1/terminal", {text, app: "chat"}); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.id; };

test("bridge: the note's pictures passed again with --image are on the row once, also one added later", async t => {
  const B = await startBridge(t), dir = tempDir(t, "nr-todoimg-twice-");
  const files = [[11, 12], [13, 14], [15, 16]].map(([w, h], i) => { const f = path.join(dir, i + ".png"); writeFileSync(f, png(w, h)); return f; });
  const flags = files.flatMap(f => ["--image", f]);
  let r = await cli(B, ["--say", "three looks", "--app", "chat", ...flags], dir);
  assert.equal(r.code, 0, r.err);
  const note = (await call(B, "GET", "/v1/inbox?since=0")).body.notes.at(-1);
  assert.equal(note.images.length, 3);
  r = await cli(B, ["--todo-add", "Pick a look", "--kind", "open", "--note", String(note.id), ...flags], dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /· 3 pictures/);
  const row = (await rows(B)).find(x => x.title === "Pick a look");
  assert.deepEqual(row.images, note.images, "three, not six");
  r = await cli(B, ["--todo-image", String(row.id), files[1]], dir);
  assert.equal(r.code, 0, r.err);
  assert.equal((await rows(B)).find(x => x.id === row.id).images.length, 3, "added again: still three");
});

test("bridge: a row made with --from-msg shows his message's pictures; his file passed as --image too shows once", async t => {
  const B = await startBridge(t), dir = tempDir(t, "nr-todoimg-msg-");
  const a = await shot(B, png(21, 22)), b = await shot(B, png(23, 24));
  const id = await say(B, "look at these\n(screenshot: " + a + ")\n(screenshot: " + b + ")");
  const own = path.join(dir, "own.png"); writeFileSync(own, png(25, 26));
  const r = await cli(B, ["--todo-add", "Fix the header", "--kind", "open", "--from-msg", String(id), "--image", b, "--image", own], dir);
  assert.equal(r.code, 0, r.err);
  const row = (await rows(B)).find(x => x.title === "Fix the header");
  assert.equal(row.from.msg, id);
  assert.deepEqual(row.images.map(x => [x.w, x.h]), [[21, 22], [23, 24], [25, 26]]);
  assert.deepEqual(row.images.slice(0, 2).map(x => x.id), [path.basename(a), path.basename(b)], "his own files, by name: never a path");
  assert.equal((await fetch(B.base + "/v1/shots/" + row.images[0].id)).status, 200);
  await cli(B, ["--todo-image", String(row.id), a], dir);
  assert.equal((await rows(B)).find(x => x.id === row.id).images.length, 3, "his file added again: once");
  const none = await cli(B, ["--todo-add", "No such message", "--kind", "open", "--from-msg", "9999"], dir);
  assert.equal(none.code, 0, none.err);
  assert.equal((await rows(B)).find(x => x.title === "No such message").images, undefined);
});

test("bridge: at startup, an open row that came from a message gets its pictures, from the archive too", async t => {
  const name = "2026-01-02T03-04-05-678Z.png";
  const B = await startBridge(t, state => {
    mkdirSync(path.join(state, "archive"), {recursive: true}); mkdirSync(path.join(state, "shots"), {recursive: true});
    writeFileSync(path.join(state, "shots", name), png(90, 91));
    writeFileSync(path.join(state, "archive", "terminal-2026-01.jsonl"), JSON.stringify({id: 12, t: 1, app: "chat", acked: true, text: "see\n(screenshot: /x/shots/" + name + ")\n(screenshot: /x/shots/2026-01-02T03-04-05-679Z.png)"}) + "\n");
    writeFileSync(path.join(state, "todos.json"), JSON.stringify({last: 1, next: 5, todos: [{id: 5, title: "From him", kind: "open", created: Date.now(), done: false, from: {msg: 12, at: 1}, rev: 1}]}));
  });
  assert.deepEqual((await rows(B)).find(x => x.id === 5).images, [{id: name, w: 90, h: 91}], "the kept one; one whose file is gone is left out");
});

test("bridge: at startup, a stored row with a note link gets that note's pictures", async t => {
  let id = "";
  const B = await startBridge(t, state => {
    mkdirSync(path.join(state, "images"), {recursive: true});
    id = "img_seeded01";
    writeFileSync(path.join(state, "images", id + ".png"), png(70, 80));
    writeFileSync(path.join(state, "inbox.json"), JSON.stringify({last: 636, notes: [{id: 636, t: 1, app: "chat", from: "terminal", text: "QUESTION: Which icon?", images: [{id, w: 70, h: 80}, {id: "img_gone0001", w: 1, h: 1}]}]}));
    writeFileSync(path.join(state, "todos.json"), JSON.stringify({last: 3, next: 208, todos: [{id: 208, title: "Which icon?", kind: "for-you", created: Date.now(), done: false, source: "question", ext: "question:note:636:0", note: 636, rev: 3}]}));
  });
  const row = (await rows(B)).find(x => x.id === 208);
  assert.deepEqual(row.images, [{id, w: 70, h: 80}], "the note's picture, and only the ones still stored");
  assert.match(B.log(), /to-do #208: their notes' pictures added/);
});

// to-do #242 (msg #384): the structured question, end to end through the CLI the AI runs
test("CLI --ask: the bridge writes the note and its row: options, recommended, default, expiry, context and the picture", async t => {
  const B = await startBridge(t);
  const dir = tempDir(t, "nr-ask-");
  const pic = path.join(dir, "sheet.png");
  writeFileSync(pic, png(640, 480));
  const r = await cli(B, ["--ask", "Which icon should we ship?", "--option", "E", "--option", "D", "--option", "B", "--recommend", "D", "--default", "E", "--expires", "1d", "--title", "App icon", "--context", "Three icons.\nD reads best small.", "--image", pic, "--app", "chat"]);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^note #\d+ delivered; to-do #\d+ \[question\] Which icon should we ship\?/);
  const q = (await rows(B)).find(x => x.source === "question");
  assert.deepEqual([q.title, q.options, q.recommended, q.default, q.detail, q.images.map(i => [i.w, i.h])], ["Which icon should we ship? Options: E | D (recommended) | B", ["E", "D", "B"], "D", "E", "Three icons.\nD reads best small.", [[640, 480]]]);
  assert.ok(Math.abs(q.expiresAt - (Date.now() + 24 * 3600000)) < 60000, "expires in a day");
  const no = await cli(B, ["--ask", "Colour?", "--option", "red", "--option", "blue", "--no-recommendation", "his taste", "--title", "Colour", "--app", "chat"]);
  assert.equal(no.code, 2, "no --default and no pick: refused before sending");
  assert.match(no.err, /--ask refused: --default: required/);
  const ok = await cli(B, ["--ask", "Colour?", "--option", "red", "--option", "blue", "--no-recommendation", "his taste", "--default", "red", "--title", "Colour", "--app", "chat"]);
  assert.equal(ok.code, 0, ok.err);
  const c = (await rows(B)).find(x => x.title.startsWith("Colour?"));
  assert.deepEqual([c.recommended, c.noRecommendation, c.default], [undefined, "his taste", "red"]);
});

