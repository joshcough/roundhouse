// tests/proof-note.test.mjs — proof on done-notes (to-do #997, bridge/proof-note.mjs): --say and --done refuse a note that
// claims finished work (done, fixed, merged, live) unless it says "proved by" or "not proved". Narrow on purpose: checked
// against 300 real coordinator notes (tests/fixtures/proof-notes.json, names and hosts removed), each refusal hand-checked.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {spawn} from "node:child_process";
import {proofRefusal, proofClaim, PROOF_MIN_WORDS} from "../bridge/proof-note.mjs";
import {testPort} from "./helpers/port.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";

const pad = " The rest of this note is ordinary words about the work so the note is long enough to be checked.";

test("a claim of finished work with no proof is refused; with 'Proved by' or 'Not proved' it goes", () => {
  for (const claim of ["Done: the export screen saves every file now.", "Fixed: the duplicate rows in the list.", "The sync fix is merged (PR #12).",
    "Row buttons are live on both bridges.", "Live now on both bridges.", "Two more done: timers and the token report.", "Text size is finished and on both devices.",
    "The fix is merged and the board shows it."]) {
    const text = claim + pad;
    assert.match(proofRefusal(text), /^note refused: it says work is finished .*"Proved by: .*"Not proved: /, claim);
    assert.equal(proofRefusal(text + " Proved by: 12 new tests that fail on the old code."), "", claim + " + proved by");
    assert.equal(proofRefusal(text + " Not proved: nobody has tried it on the iPad yet."), "", claim + " + not proved");
  }
});

test("ordinary replies never trip it: plans, conditions, denials, questions, short notes, automated counts", () => {
  for (const text of [
    "I'll tell you when it's done and merged, then you can try it on the iPad tonight after dinner.",
    "Not merged yet: the review found two problems and the job is fixing them now before the next round.",
    "Once it's live on both bridges you can reload the board and the new tab shows up at the top.",
    "Done when: the board shows the tab, the tests pass, and a reviewer signs off on the screens.",
    "That row is a plain 25-minute timer the job started while its reviewer looks; it is not stuck at all.",
    "Filed as a story: live output and time while a watcher runs, the last few runs kept, and a status button.",
    "Nightly PR run: merged 3 (a#1, b#2, c#3), failed 1 (d#4 (failed)), skipped 2 because a job is still working on them.",
    "Done deciding: the app's tests go nightly only, so they fit in the free minutes from the first of the month.",
    "The fix is merged and live on both bridges now; want me to install it on the iPad as well tonight?",
    "Done, it's high priority now.",
  ]) assert.equal(proofRefusal(text), "", text);
  assert.equal(PROOF_MIN_WORDS, 15);
  assert.equal(proofRefusal("Fixed: the duplicate rows, and the board is live again now."), "", "under 15 words");
  assert.equal(proofClaim("a fixed timer and a live comment and the merged count"), "", "the words alone are no claim");
});

test("the corpus: 300 real coordinator notes; the hand-checked claims are refused and nothing else", () => {
  const {notes} = JSON.parse(fs.readFileSync(new URL("./fixtures/proof-notes.json", import.meta.url), "utf8"));
  assert.equal(notes.length, 300);
  const got = notes.map(n => !!proofRefusal(n.text)), want = notes.map(n => n.claim);
  const wrong = notes.map((n, i) => got[i] !== want[i] ? `${i} (${want[i] ? "missed" : "refused"}): ${n.text.slice(0, 100)}` : "").filter(Boolean);
  assert.deepEqual(wrong, []);
  const refused = got.filter(Boolean).length;
  assert.ok(refused <= 20, `${refused} of 300 refused: the rule stays narrow`);
  assert.equal(refused, 17);
});

// ---------------------------------------------------------------- the CLI against a throwaway bridge
const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
test("CLI: --say and --done refuse an unproved done-note before sending (exit 2, nothing sent); a proved one and a plain one go", async t => {
  const jobs = tempDir(t, "rh-proof-"), dport = testPort();
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--no-claude", "--jobs-dir", jobs], ready: /decisions:/, env: {BRIDGE_DECIDE_ADDR: "127.0.0.1:" + dport, BRIDGE_WHOIS: ""}});
  const cli = (...args) => new Promise(resolve => {
    const c = spawn(process.execPath, [RUN, ...args, "--port", String(port)], {stdio: ["ignore", "pipe", "pipe"], env: {...process.env, BRIDGE_CLI_RETRY_MS: "0"}});
    let out = "", err = "";
    c.stdout.on("data", d => { out += d; }); c.stderr.on("data", d => { err += d; });
    c.on("exit", code => resolve({code, out, err}));
  });
  const notes = async () => ((await (await fetch(`http://127.0.0.1:${port}/v1/inbox?since=0&app=chat`)).json()).notes || []).map(n => n.text);
  const claim = "Fixed: the duplicate to-do rows after a restart; the watcher now finds its own row in the list.";
  const say = await cli("--say", claim, "--app", "chat");
  assert.equal(say.code, 2, say.out + say.err);
  assert.match(say.err, /note refused: it says work is finished/);
  const done = await cli("--done", "1", claim);
  assert.equal(done.code, 2);
  assert.match(done.err, /note refused: it says work is finished/);
  assert.ok(!(await notes()).includes(claim), "nothing was sent");
  const ok = await cli("--say", claim + " Proved by: a test that fails on the old code.", "--app", "chat");
  assert.equal(ok.code, 0, ok.err);
  const plain = await cli("--say", "On it: the job starts as soon as a slot frees, and I will tell you when it lands on the iPad.", "--app", "chat");
  assert.equal(plain.code, 0, plain.err);
  assert.equal((await notes()).length, 2);
});
