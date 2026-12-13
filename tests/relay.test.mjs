// tests/relay.test.mjs — the Ask chat's RELAY: marker. Ask chats are read-only (#644); a line
// "RELAY: <request>" in the reply becomes a terminal row for the job's own app, the line is
// stripped from what the user sees, and "→ passed to the Worker (#n)" is appended.
import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync, rmSync, writeFileSync, chmodSync, readFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";

// a bridge whose claude prints the contents of <dir>/reply as its answer (streamed text_delta + result)
async function relayBridge(t) {
  const dir = mkdtempSync(path.join(tmpdir(), "nr-bridge-relay-")), bin = path.join(dir, "fake-claude");
  writeFileSync(bin, `#!/usr/bin/env node
if (process.argv[2] === "--version") process.exit(0);
const fs = require("fs"); const text = fs.readFileSync(${JSON.stringify(path.join(dir, "reply"))}, "utf8");
fs.writeFileSync(${JSON.stringify(path.join(dir, "args"))}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume(); process.stdin.on("end", () => {
  const parts = text.match(/[\\s\\S]{1,7}/g) || [];
  for (const p of parts) console.log(JSON.stringify({type: "stream_event", event: {type: "content_block_delta", delta: {type: "text_delta", text: p}}}));
  console.log(JSON.stringify({type: "result", subtype: "success", result: text, is_error: false, total_cost_usd: 0.01}));
});
`);
  chmodSync(bin, 0o755);
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs")], env: {CLAUDE_BIN: bin, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  t.after(() => rmSync(dir, {recursive: true, force: true, maxRetries: 10})); // after the bridge's own kill (registered first)
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  let n = 0;
  const ask = async (reply, {app = "chat", stream = false} = {}) => {
    writeFileSync(path.join(dir, "reply"), reply);
    const r = await fetch(B + "/v1/chat/completions", {method: "POST", headers: {...H, "x-nr-song": "song-" + (++n), "x-nr-app": app}, body: JSON.stringify({model: "claude-code", stream, messages: [{role: "user", content: "hi"}]})});
    if (!stream) return (await r.json()).choices[0].message.content;
    return (await r.text()).split("\n").filter(l => l.startsWith("data: ") && !l.includes("[DONE]")).map(l => JSON.parse(l.slice(6)).choices?.[0]?.delta?.content || "").join("");
  };
  const rows = app => fetch(B + "/v1/terminal?since=0&app=" + app).then(r => r.json()).then(j => j.msgs);
  const args = () => JSON.parse(readFileSync(path.join(dir, "args"), "utf8"));
  return {ask, rows, args};
}

for (const stream of [false, true]) {
  const mode = stream ? "streamed" : "non-streamed";
  test(`relay (${mode}): one RELAY line -> one row for the job's own app, line stripped, suffix added`, async t => {
    const b = await relayBridge(t);
    const shown = await b.ask("Good idea.\nRELAY: add a swing slider, bars 5-8 of the bridge\nI passed it to the Worker.", {app: "guitar", stream});
    const g = await b.rows("guitar");
    assert.equal(g.length, 1);
    assert.deepEqual([g[0].text, g[0].app, g[0].src], ["add a swing slider, bars 5-8 of the bridge", "guitar", "ask"]);
    assert.equal(shown, `Good idea.\nI passed it to the Worker.\n\n→ passed to the Worker (#${g[0].id})`);
    assert.deepEqual(await b.rows("chat"), [], "no row for any other app");
  });

  test(`relay (${mode}): no RELAY -> no row, reply unchanged`, async t => {
    const b = await relayBridge(t);
    const shown = await b.ask("Just an answer.\nRelaying is not a marker.\n", {stream});
    assert.equal(shown, "Just an answer.\nRelaying is not a marker.\n");
    assert.deepEqual(await b.rows("chat"), []);
  });

  test(`relay (${mode}): RELAY inside a code fence -> no row, text kept`, async t => {
    const b = await relayBridge(t);
    const reply = "Write it like this:\n```\nRELAY: example only\n```\nDone.";
    assert.equal(await b.ask(reply, {stream}), reply);
    assert.deepEqual(await b.rows("chat"), []);
  });

  test(`relay (${mode}): four RELAY lines -> three rows`, async t => {
    const b = await relayBridge(t);
    const shown = await b.ask("Passing these.\nRELAY: one\nRELAY: two\nRELAY: three\nRELAY: four\n", {stream});
    const r = await b.rows("chat");
    assert.deepEqual(r.map(m => m.text), ["one", "two", "three"]);
    assert.doesNotMatch(shown, /RELAY/);
    assert.match(shown, new RegExp(`passed to the Worker \\(#${r[0].id}, #${r[1].id}, #${r[2].id}\\)$`));
  });
}

test("every chat's system prompt says his messages are dictated (#1320)", async t => {
  const b = await relayBridge(t);
  await b.ask("ok");
  const a = b.args(), sys = a[a.indexOf("--append-system-prompt") + 1];
  assert.match(sys, /usually dictated by voice/);
  assert.match(sys, /"get hub" = GitHub/);
});
