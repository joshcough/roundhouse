// Contract: every surface that shows an approval / blocked card puts the plain-words description BEFORE the raw command.
// (2026-12-12: the board and the Mac dialog showed only the command.) The web board's render is held by the spago
// test "an approval card leads with its plain words, then the command, then the reason" (board/test/Test/Batch2Spec.purs);
// here the source order of the board's card is checked too, so neither side can drift alone.
import {test} from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import {fileURLToPath} from "node:url";
import {testPort} from "./helpers/port.mjs";
import {confirmText} from "../bridge/macconfirm.mjs";
import {askAlert} from "../bridge/apns.mjs";
import {cardNotice} from "../bridge/notify.mjs";
import {cardText} from "../bridge/cardtext.mjs";

const WHAT = "Close merge request !68 on GitLab";
const CMD = "glab api -X PUT projects/1/merge_requests/68 -f state_event=close | node -e 'process.stdin.on(\"data\", d => console.log(d))'";
const card = {id: "ask-0001", kind: "blocked", tool: "Bash", what: WHAT, summary: CMD, reason: "writes to a shared remote", expiresAt: Date.now() + 600000};

test("card text: the shared builder gives words, then the command, then the reason", () => {
  const t = cardText(card);
  assert.equal(t.what, WHAT); assert.equal(t.command, CMD); assert.equal(t.reason, "writes to a shared remote");
  assert.match(cardText({kind: "permission", tool: "Bash", summary: "ls"}).what, /^Run a shell command$/, "no description: a phrase from the tool");
  assert.ok(cardText({...card, summary: "x".repeat(2000)}).command.length <= 340, "the command is cut");
});

test("card text: the Mac dialog shows the description before the command", () => {
  const t = confirmText(card);
  assert.ok(t.indexOf(WHAT) >= 0 && t.indexOf(WHAT) < t.indexOf("glab api"), "description first");
  assert.ok(t.indexOf("glab api") < t.indexOf("Blocked because"), "reason last");
});

test("card text: the push and the Mac banner show the description, never the command", () => {
  const p = askAlert(card);
  assert.ok(p.body.startsWith(WHAT), p.body); assert.ok(!p.body.includes("glab api"));
  const n = cardNotice(card);
  assert.ok(n.body.startsWith(WHAT), n.body); assert.ok(!n.body.includes("glab api"));
});

test("card text: the web board's card words come before its command in the source, and use the what field", () => {
  const src = fs.readFileSync(new URL("../board/src/Component/ChatPanel.purs", import.meta.url), "utf8");
  const body = src.slice(src.indexOf("cardView id t ="));
  assert.match(src, /holdBody h = cardView h\.id \(cardTextOf h\)/, "the card is drawn from one CardText");
  assert.ok(body.indexOf("t.what") >= 0 && body.indexOf("t.what") < body.indexOf("t.command"), "what before command");
  assert.match(fs.readFileSync(new URL("../board/src/Bridge/Types/Status.purs", import.meta.url), "utf8"), /what <- str o "what"/);
});

test("card text: the bridge stores a `what` on every ask, derived from the call's description or its tool when the caller sent none", async t => {
  const {spawn} = await import("node:child_process"), {mkdtempSync, rmSync} = await import("node:fs"), {tmpdir} = await import("node:os"), path = await import("node:path");
  const port = testPort(), dir = mkdtempSync(path.join(tmpdir(), "nr-cardtext-"));
  const child = spawn(process.execPath, [fileURLToPath(new URL("./helpers/run-bridge.mjs", import.meta.url)), "--port", String(port), "--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none", "--mac-confirm"], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_DECIDE_ADDR: "", NR_TEST_PROFILE: "{}"}, stdio: "ignore"});
  t.after(() => { child.kill("SIGKILL"); rmSync(dir, {recursive: true, force: true, maxRetries: 10}); });
  const post = async body => (await fetch(`http://127.0.0.1:${port}/v1/asks`, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify({session: "s1", app: "chat", ...body})})).json();
  for (let i = 0; i < 60; i++) { try { await fetch(`http://127.0.0.1:${port}/v1/asks`); break; } catch { await new Promise(r => setTimeout(r, 250)); } }
  await post({id: "ask-aaaa-0001", kind: "blocked", tool: "Bash", input: {command: "ls -la", description: "List the files"}});
  await post({id: "ask-aaaa-0002", kind: "permission", tool: "Bash", summary: "ls"});
  const st = await (await fetch(`http://127.0.0.1:${port}/v1/asks`)).json();
  const byId = Object.fromEntries(st.asks.map(a => [a.id, a]));
  assert.equal(byId["ask-aaaa-0001"].what, "List the files");
  assert.equal(byId["ask-aaaa-0002"].what, "Run a shell command");
});
