#!/usr/bin/env node
// tools/light.sh: a job's number in line is the time it first asked, whatever happens to it (story #569, AC5).
//   node --test tests/light-place.test.mjs
// No load: every job writes one letter into a file; the lock folder is a temp folder, the Mac's memory is a file here.
import test from "node:test";
import assert from "node:assert/strict";
import {spawn, spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";

const LIGHT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "tools/light.sh");
const ls = d => { try { return fs.readdirSync(d); } catch { return []; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function world() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "light-place-")), order = path.join(dir, "order"), mem = path.join(dir, "mem"), kids = [];
  const base = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(LIGHT_|NR_HOOK_STATE|ROUNDHOUSE_)/.test(k)));
  const env = {...base, LIGHT_DIR: dir, LIGHT_BATTERY_CMD: "true", LIGHT_POLL_SECS: "1", LIGHT_MAX: "1", LIGHT_LANE: "big", LIGHT_YIELD: "1", LIGHT_LOAD_CMD: "echo 0", LIGHT_LOAD_MAX: "99", LIGHT_MEM_CMD: `cat ${mem}`};
  fs.writeFileSync(mem, "1 0");
  const w = {dir, env, mem,
    ask: (name, more = {}) => { const c = spawn("bash", [LIGHT, "sh", "-c", `echo ${name} >> ${order}`], {env: {...env, ...more}}); const j = {c, name, err: "", ended: new Promise(r => c.on("exit", code => r(code)))}; c.stderr.on("data", d => j.err += d); kids.push(c); return j; },
    line: () => ls(path.join(dir, "queue")).filter(f => /^\d+-big-\d+$/.test(f)).sort(),
    places: () => ls(path.join(dir, "queue")).filter(f => f.startsWith("place.")).map(f => f.split(".").pop()).sort(),
    order: () => { try { return fs.readFileSync(order, "utf8").trim().split("\n").join(""); } catch { return ""; } },
    hold: (i, pid) => { const s = path.join(dir, "slot." + i); fs.mkdirSync(s); fs.writeFileSync(path.join(s, "pid"), pid + "\n"); },
    free: i => fs.rmSync(path.join(dir, "slot." + i), {recursive: true, force: true}),
    until: async (what, f) => { for (let t = 0; t < 300; t++) { if (f()) return; await sleep(100); } assert.fail("never: " + what); },
    end: () => { for (const c of kids) { try { c.kill("SIGKILL"); } catch { /* gone */ } } fs.rmSync(dir, {recursive: true, force: true}); }};
  // asked one after the other: each is in line before the next asks
  w.queue = async names => { const js = []; for (const n of names) { const had = w.line().length; js.push(w.ask(n)); await w.until(n + " is in line", () => w.line().length === had + 1); } return js; };
  return w;
}
const numbers = w => w.line().map(f => f.split("-")[0]);

test("low memory, several times over: the waiting jobs give way and keep their numbers; they run in the order they came", async () => {
  const w = world();
  try {
    w.hold(1, process.pid); const js = await w.queue(["a", "b", "c"]), was = w.line();
    // memory short and free again, with one place free each time: the first gives way, again and again
    fs.writeFileSync(w.mem, "4 0");
    fs.writeFileSync(path.join(w.dir, "limits"), "max=1\n");
    for (let i = 0; i < 3; i++) { await sleep(1200); assert.deepEqual(w.line(), was, "same tickets, same order, look " + i); }
    w.free(1); w.hold(2, process.pid); // another job of the lane still runs above the limit: memory holds the first one back
    await sleep(2500); assert.deepEqual(w.line(), was); assert.equal(w.order(), "");
    const late = await w.queue(["d"]);
    fs.writeFileSync(w.mem, "1 0"); w.free(2);
    await Promise.all([...js, ...late].map(j => j.ended));
    assert.equal(w.order(), "abcd");
  } finally { w.end(); }
});

test("giving way at the front (memory short beside a running job) is said, and five looks later the number is the same", async () => {
  const w = world();
  try {
    w.hold(1, process.pid); fs.writeFileSync(w.mem, "4 0"); w.env.LIGHT_MAX = "2";
    const [a] = await w.queue(["a"]), was = w.line();
    await w.until("it gives way to memory", () => /short of memory/.test(a.err));
    const [b] = await w.queue(["b"]); await sleep(5000);
    assert.equal(w.line()[0], was[0]); assert.equal(w.line().length, 2);
    fs.writeFileSync(w.mem, "1 0"); await Promise.all([a.ended, b.ended]); assert.equal(w.order(), "ab");
  } finally { w.end(); }
});

test("a restart: every waiter killed outright, asked again in another order, after a newcomer: each has its old number", async () => {
  const w = world();
  try {
    w.hold(1, process.pid); const js = await w.queue(["a", "b", "c"]), was = numbers(w);
    for (const j of js) j.c.kill("SIGKILL");
    await Promise.all(js.map(j => j.ended));
    const n = [w.ask("n")];                                                            // finds them dead: keeps their numbers for them
    await w.until("the places are kept", () => w.places().length === 3 && w.line().length === 1); assert.deepEqual(w.places(), was);
    const again = await w.queue(["c", "a", "b"]);
    assert.deepEqual(numbers(w).slice(0, 3), was, "the numbers they had"); assert.deepEqual(w.places(), [], "used up");
    w.free(1); await Promise.all([...again, ...n].map(j => j.ended));
    assert.equal(w.order(), "abcn");
  } finally { w.end(); }
});

test("giving up and asking again, many times: the number stays; two callers with the same words keep one each; an hour away is no loss", async () => {
  const w = world();
  try {
    w.hold(1, process.pid);
    const give = name => spawnSync("bash", [LIGHT, "sh", "-c", `echo ${name} >> ${path.join(w.dir, "order")}`], {env: {...w.env, LIGHT_WAIT_SECS: "0"}, encoding: "utf8"}).status;
    assert.equal(give("a"), 75); const [first] = w.places();
    for (let i = 0; i < 3; i++) { assert.equal(give("a"), 75); assert.deepEqual(w.places(), [first]); }
    const f = path.join(w.dir, "queue", fs.readdirSync(path.join(w.dir, "queue")).find(x => x.startsWith("place."))), hourAgo = new Date(Date.now() - 3600 * 1000);
    fs.utimesSync(f, hourAgo, hourAgo);
    const twins = await w.queue(["b"]); twins.push(...await w.queue(["b"])); const nums = numbers(w);
    for (const j of twins) j.c.kill("SIGTERM"); await Promise.all(twins.map(j => j.ended));
    assert.deepEqual(w.places(), [first, ...nums]);
    const js = [...await w.queue(["n"]), ...await w.queue(["b"]), ...await w.queue(["b"]), ...await w.queue(["a"])];
    assert.deepEqual(numbers(w).slice(0, 3), [first, ...nums]);
    w.free(1); await Promise.all(js.map(j => j.ended)); assert.equal(w.order(), "abbn");
  } finally { w.end(); }
});

test("a holder killed outright: the first in line goes next. A ps with no answer (no memory for it) throws nobody out of the line", async () => {
  const w = world();
  try {
    const holder = spawn("sleep", ["60"]); w.hold(1, holder.pid);
    const bin = path.join(w.dir, "bin"); fs.mkdirSync(bin); fs.writeFileSync(path.join(bin, "ps"), "#!/bin/sh\n[ -e \"" + w.dir + "/nops\" ] && exit 1\nexec /bin/ps \"$@\"\n", {mode: 0o755});
    w.env.PATH = bin + ":" + process.env.PATH;
    const js = await w.queue(["a", "b", "c"]), was = w.line();
    fs.writeFileSync(path.join(w.dir, "nops"), ""); await sleep(3500);
    assert.deepEqual(w.line(), was); assert.deepEqual(w.places(), []);
    holder.kill("SIGKILL"); await Promise.all(js.map(j => j.ended));
    assert.equal(w.order(), "abc");
  } finally { w.end(); }
});

test("beside an older light.sh: its ticket without the new lines counts, and a place it kept is taken over", async () => {
  const w = world();
  try {
    w.hold(1, process.pid);
    const cmd = ["sh", "-c", `echo a >> ${path.join(w.dir, "order")}`], key = spawnSync("bash", ["-c", "printf '%s\\0' \"$PWD\" \"$@\" | cksum | tr ' ' '.'", "x", ...cmd], {encoding: "utf8"}).stdout.trim();
    fs.mkdirSync(path.join(w.dir, "queue"), {recursive: true}); fs.writeFileSync(path.join(w.dir, "queue", "kept." + key), "1000000000000000\n");
    const old = spawn("bash", ["-c", "sleep 60; :", "light.sh"]); fs.writeFileSync(path.join(w.dir, "queue", `1000000000000001-big-${old.pid}`), "old job\nwhy\n");
    const n = w.ask("n"), a = w.ask("a");
    await w.until("all in line", () => w.line().length === 3);
    assert.equal(numbers(w)[0], "1000000000000000"); assert.equal(w.line()[1], `1000000000000001-big-${old.pid}`);
    w.free(1); await a.ended; await sleep(1500); assert.equal(w.order(), "a", "the older one is next: nobody passes it");
    old.kill("SIGKILL"); await n.ended; assert.equal(w.order(), "a\nn".replace("\n", ""));
  } finally { w.end(); }
});
