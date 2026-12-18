// tests/mac-confirm.test.mjs — board approvals with a Mac confirmation (--mac-confirm, bridge/macconfirm.mjs). The dialog
// is always the fake runner (tests/helpers/fake-confirm.mjs): no test ever pops a real dialog.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {spawn} from "node:child_process";
import {readFileSync, existsSync, writeFileSync} from "node:fs";
import path from "node:path";
import {macConfirmSetting, confirmText, dialogAllowed, boardDecision, DIALOG_SCRIPT} from "../bridge/macconfirm.mjs";
import {testPort} from "./helpers/port.mjs";
import {bridgeUp} from "./helpers/bridge-proc.mjs";
import {waitFor} from "./helpers/wait.mjs";
import {inputHash} from "../tools/call-hash.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FAKE = new URL("./helpers/fake-confirm.mjs", import.meta.url).pathname;
const local = {"content-type": "application/json"};

function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" ? body : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => resolve({status: res.statusCode, text, json: (() => { try { return JSON.parse(text); } catch { return null; } })()}));
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t, args, env) {
  const dir = tempDir(t, "nr-macconfirm-");
  const port = testPort();
  const child = spawn(process.execPath, [RUN, "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", ...(args || [])],
    {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", BRIDGE_MAC_CONFIRM: "", BRIDGE_MAC_CONFIRM_RUNNER: FAKE, FAKE_CONFIRM_LOG: path.join(dir, "dialogs.jsonl"), NR_TEST_PROFILE: "{}", ...(env || {})}, stdio: ["ignore", "pipe", "pipe"]});
  stopFirst(t, child);
  let out = ""; child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { out += d; });
  await bridgeUp(child, () => out);
  const b = {port, dir, out: () => out, origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async (method, p, body, extra) => {
    if (!b.key) b.key = (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1];
    return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: b.origin, "content-type": "application/json"} : {}), ...(extra || {})}, body);
  };
  b.ask = (id, kind = "permission", extra = {}) => b.req("POST", "/v1/asks", local, {id, kind, session: "s1", tool: "Bash", summary: "rm -rf build", hash: "h1", app: "chat", ...extra});
  b.card = async id => (await b.req("GET", "/v1/asks/" + id)).json;
  b.log = () => { try { return readFileSync(path.join(dir, "jobs", "state", "asks.jsonl"), "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)); } catch { return []; } };
  b.dialogs = () => { const f = path.join(dir, "dialogs.jsonl"); return existsSync(f) ? readFileSync(f, "utf8").trim().split("\n").filter(Boolean).map(l => JSON.parse(l)) : []; };
  return b;
}

test("macconfirm.mjs: the dialog leads with the plain words, then the command cut to ~300 characters, then the block reason", () => {
  const cmd = "glab api -X PUT projects/1/merge_requests/68 -f state_event=close | node -e " + "x".repeat(600);
  const t = confirmText({kind: "blocked", tool: "Bash", what: "Close merge request !68 on GitLab", summary: cmd, reason: "writes to a shared remote"});
  const parts = t.split("\n\n");
  assert.equal(parts[0], "Auto mode blocked this. Allow it once?");
  assert.equal(parts[1], "Close merge request !68 on GitLab");
  assert.match(parts[2], /^Bash: glab api -X PUT/); assert.match(parts[2], /characters not shown/); assert.ok(parts[2].length < 360, "command cut to about 300");
  assert.equal(parts[3], "Blocked because: writes to a shared remote");
  assert.match(confirmText({kind: "blocked", tool: "Bash", summary: "ls"}).split("\n\n")[1], /^Run a shell command$/, "no description: a phrase from the tool");
  assert.match(confirmText({kind: "permission", tool: "WebFetch", summary: "https://x.y"}).split("\n\n")[1], /^Look up https:\/\/x\.y$/);
});

test("macconfirm.mjs: the setting, the dialog's words from the card, osascript's answer, the board's body, the script never holds card text", () => {
  assert.equal(macConfirmSetting(true, ""), true);
  for (const v of ["1", "on", "TRUE", " yes "]) assert.equal(macConfirmSetting(false, v), true, v);
  for (const v of [undefined, "", "0", "off", "no", "maybe"]) assert.equal(macConfirmSetting(false, v), false, String(v));
  const text = confirmText({kind: "permission", tool: "Bash", summary: "rm -rf build\u0007\"; do shell script \"evil", repo: "roundhouse", agent_type: "builder"});
  assert.match(text, /^Claude asks to use Bash\./); assert.match(text, /Bash: rm -rf build /); assert.match(text, /repo roundhouse, agent builder/);
  assert.match(text, /Allow only if you just clicked Allow on the board yourself\./); assert.ok(!/\u0007/.test(text), "control characters go");
  assert.match(confirmText({kind: "blocked", tool: "Bash", summary: "x", reason: "too risky"}), /^Auto mode blocked this[\s\S]*Blocked because: too risky/);
  assert.match(confirmText({kind: "permission", tool: "ExitPlanMode", summary: "the plan"}), /approve its plan/);
  assert.ok(confirmText({kind: "permission", tool: "Bash", summary: "x".repeat(5000)}).length < 700, "bounded");
  assert.equal(dialogAllowed(0, "button returned:Allow, gave up:false\n"), true);
  assert.equal(dialogAllowed(0, "button returned:Allow\n"), true);
  for (const [c, o] of [[0, "button returned:Deny, gave up:false"], [0, "button returned:, gave up:true"], [0, "button returned:Allow, gave up:true"], [1, "button returned:Allow, gave up:false"], [1, ""], [0, ""], [null, "button returned:Allow"], [0, "button returned:Allowed"]]) assert.equal(dialogAllowed(c, o), false, c + " " + o);
  assert.ok(DIALOG_SCRIPT.join("\n").includes("item 1 of argv") && DIALOG_SCRIPT.join("\n").includes('default button "Deny"') && DIALOG_SCRIPT.join("\n").includes("giving up after 60"));
  assert.deepEqual(boardDecision("application/json", '{"decision":"allow","app":"x"}'), {decision: "allow"});
  assert.deepEqual(boardDecision("application/json", '{"decision":"deny"}'), {decision: "deny"});
  assert.equal(boardDecision("text/plain", '{"decision":"allow"}').error[0], 415);
  for (const bad of ['{"decision":"Allow"}', '{"answers":{}}', "[]", "nope", '{"decision":true}']) assert.equal(boardDecision("application/json", bad).error[0], 400, bad);
});

test("off by default: a loopback bridge posts no permission card, the board's Allow is 403, no dialog, status has no macConfirm", async t => {
  const b = await bridge(t);
  const r = await b.ask("perm-off-0001");
  assert.deepEqual(r.json, {id: "perm-off-0001", decidable: false});
  assert.equal((await b.keyed("POST", "/v1/asks/perm-off-0001", {decision: "allow"})).status, 403);
  assert.equal((await b.req("GET", "/v1/status?app=chat")).json.macConfirm, undefined);
  assert.deepEqual(b.dialogs(), []);
});

test("--mac-confirm: cards are decidable; the board's Allow pops the bridge's dialog (built from the stored card) and only his Allow allows; logged as board+mac-confirm", async t => {
  const b = await bridge(t, ["--mac-confirm"]);
  assert.match(b.out(), /decisions: the web board/);
  const r = await b.ask("perm-allow-001", "permission", {repo: "roundhouse"});
  assert.equal(r.json.decidable, true, r.text);
  const st = (await b.keyed("GET", "/v1/status")).json;
  assert.equal(st.macConfirm, true); assert.deepEqual(st.asks.map(a => a.id), ["perm-allow-001"]);
  const al = await b.keyed("POST", "/v1/asks/perm-allow-001", {decision: "allow", summary: "ls", tool: "Read"});
  assert.equal(al.status, 200, al.text); assert.equal(al.json.status, "allowed");
  const d = b.dialogs(); assert.equal(d.length, 1);
  assert.match(d[0].text, /Bash: rm -rf build/); assert.match(d[0].text, /repo roundhouse/); assert.ok(!/Read|: ls/.test(d[0].text), "the request's words never reach the dialog");
  assert.equal((await b.card("perm-allow-001")).decision, "allow");
  const dec = b.log().filter(l => l.ev === "decision");
  assert.deepEqual(dec.map(l => [l.id, l.decision, l.source]), [["perm-allow-001", "allow", "board+mac-confirm"]]);
  assert.equal((await b.keyed("POST", "/v1/asks/perm-allow-001", {decision: "deny"})).status, 409, "first decision wins");
});

test("--mac-confirm: a blocked card allowed through the dialog stores the one-time grant and a GRANT row", async t => {
  const b = await bridge(t, ["--mac-confirm"]);
  await b.ask("blocked-allow-1", "blocked", {hash: "hh", input: {command: "rm -rf build"}}); // the bridge hashes the input itself: "hh" is ignored
  const hh = inputHash({command: "rm -rf build"});
  assert.equal((await b.keyed("POST", "/v1/asks/blocked-allow-1", {decision: "allow"})).status, 200);
  const rows = JSON.parse(readFileSync(path.join(b.dir, "jobs", "state", "terminal.json"), "utf8")).msgs.filter(m => m.kind === "grant");
  assert.equal(rows.length, 1); assert.match(rows[0].text, /on the Mac \(board \+ Mac confirmation\)/);
  assert.equal((await b.req("GET", "/v1/grants?session=s1&tool=Bash&hash=hh")).json.granted, false, "never the asker's own hash");
  assert.equal((await b.req("GET", "/v1/grants?session=s1&tool=Bash&hash=" + hh)).json.granted, true);
  assert.equal((await b.req("GET", "/v1/grants?session=s1&tool=Bash&hash=" + hh)).json.granted, false, "one time");
});

test("--mac-confirm: his Deny, the give-up and a failed dialog all deny; the board's Deny needs no dialog; a bad body decides nothing", async t => {
  for (const [env, why] of [[{FAKE_CONFIRM_OUT: "button returned:Deny, gave up:false"}, "Deny"], [{FAKE_CONFIRM_OUT: "button returned:, gave up:true"}, "give-up"], [{FAKE_CONFIRM_OUT: "", FAKE_CONFIRM_CODE: "1"}, "cancel error"]]) {
    const b = await bridge(t, ["--mac-confirm"], env);
    await b.ask("perm-deny-0001");
    const r = await b.keyed("POST", "/v1/asks/perm-deny-0001", {decision: "allow"});
    assert.equal(r.json.status, "denied", why); assert.equal(b.dialogs().length, 1, why);
    assert.deepEqual(b.log().filter(l => l.ev === "decision").map(l => [l.decision, l.source]), [["deny", "board+mac-confirm"]], why);
  }
  const b = await bridge(t, ["--mac-confirm"]);
  await b.ask("perm-deny-0002");
  for (const bad of [{decision: "Allow"}, {answers: {x: "y"}}, {}]) assert.equal((await b.keyed("POST", "/v1/asks/perm-deny-0002", bad)).status, 400, JSON.stringify(bad));
  assert.equal((await b.keyed("POST", "/v1/asks/perm-deny-0002", JSON.stringify({decision: "allow"}), {"content-type": "text/plain"})).status, 415);
  assert.equal((await b.card("perm-deny-0002")).status, "open");
  const r = await b.keyed("POST", "/v1/asks/perm-deny-0002", {decision: "deny"});
  assert.equal(r.json.status, "denied"); assert.deepEqual(b.dialogs(), [], "no dialog for a deny");
  assert.deepEqual(b.log().filter(l => l.ev === "decision").map(l => l.source), ["board"]);
});

test("--mac-confirm: one dialog at a time (a second Allow meanwhile is 409); a card decided while the dialog is up stays as decided", async t => {
  // The dialog stays up until the test opens its gate (to-do #896: an 800 ms dialog and a 300 ms sleep raced a loaded Mac).
  const gate = path.join(tempDir(t, "nr-macconfirm-gate-"), "close");
  const b = await bridge(t, ["--mac-confirm"], {FAKE_CONFIRM_GATE: gate});
  await b.ask("perm-one-00001"); await b.ask("perm-one-00002");
  const first = b.keyed("POST", "/v1/asks/perm-one-00001", {decision: "allow"});
  assert.ok(await waitFor(() => b.dialogs().length === 1), "the first Allow's dialog is up");
  const second = await b.keyed("POST", "/v1/asks/perm-one-00002", {decision: "allow"});
  assert.equal(second.status, 409); assert.match(second.text, /already open/);
  // the same card denied from the board while its dialog is up: the dialog's Allow comes late and changes nothing
  assert.equal((await b.keyed("POST", "/v1/asks/perm-one-00001", {decision: "deny"})).json.status, "denied");
  writeFileSync(gate, ""); // now his Allow
  const f = await first; assert.equal(f.status, 409, f.text);
  assert.equal((await b.card("perm-one-00001")).decision, "deny");
  assert.equal((await b.card("perm-one-00002")).status, "open", "the refused Allow decided nothing");
  assert.equal(b.dialogs().length, 1);
  assert.equal((await b.keyed("POST", "/v1/asks/perm-one-00002", {decision: "allow"})).json.status, "allowed", "free again once the dialog closed");
});

test("--mac-confirm: at most 6 dialogs a minute; a non-board caller (no key) still cannot decide; question cards unchanged", async t => {
  const b = await bridge(t, ["--mac-confirm"], {FAKE_CONFIRM_OUT: "button returned:Deny, gave up:false"});
  for (let i = 0; i < 7; i++) await b.ask("perm-rate-000" + i);
  for (let i = 0; i < 6; i++) assert.equal((await b.keyed("POST", "/v1/asks/perm-rate-000" + i, {decision: "allow"})).status, 200, String(i));
  const r = await b.keyed("POST", "/v1/asks/perm-rate-0006", {decision: "allow"}); assert.equal(r.status, 429, r.text);
  await b.ask("perm-nokey-001");
  const nokey = await b.req("POST", "/v1/asks/perm-nokey-001", local, {decision: "allow"});
  assert.equal(nokey.status, 403, nokey.text); assert.equal((await b.card("perm-nokey-001")).status, "open");
  await b.req("POST", "/v1/asks", local, {id: "question-mc-01", kind: "question", questions: [{question: "Which?", options: [{label: "A"}, {label: "B"}]}], app: "chat"});
  assert.equal((await b.keyed("POST", "/v1/asks/question-mc-01", {decision: "allow"})).status, 400, "a question is answered, not allowed");
  assert.equal((await b.keyed("POST", "/v1/asks/question-mc-01", {byIndex: ["A"]})).json.status, "answered");
});

test("--mac-confirm with the board off does nothing (no decisions, a banner line)", async t => {
  const b = await bridge(t, ["--mac-confirm", "--board-page", "off"]);
  assert.match(b.out(), /--mac-confirm ignored/);
  assert.equal((await b.ask("perm-boardoff-1")).json.decidable, false);
});
