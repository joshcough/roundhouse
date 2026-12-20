// tests/long-message.test.mjs — to-do #1782: his chat message #1763 reached the session cut at exactly 8000 characters
// (bridge/server.mjs terminalAdd sliced every row's text to 8000). A 20000-character message (the composer's own limit)
// must be stored whole, served whole to the watcher's poll, and printed whole by the real watcher; a message past the
// bridge's limit is refused out loud, never cut in silence.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {existsSync, readFileSync, writeFileSync} from "node:fs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {profileFree} from "./helpers/profile-free.mjs";
import {spawnWatcher, killWatcher} from "./helpers/watcher.mjs";
import {TERMINAL_TEXT_MAX} from "../bridge/board.mjs";

// 20000 characters over many lines, with a marker at the very end so a cut anywhere shows
function longText(n) {
  const para = "Josh writes a long message about the Roundhouse chat, the watchers, the Jira graph and the coordinator file. ";
  let s = "";
  for (let i = 1; s.length < n; i++) s += (i % 7 === 0 ? "\n\n" : "") + `[${i}] ` + para;
  const end = " END-OF-MESSAGE-1782";
  return s.slice(0, n - end.length).replace(/\s+$/, "x") + end;
}

async function bridge(t) {
  const dir = tempDir(t, "nr-long-msg-");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}});
  const B = "http://127.0.0.1:" + port, H = {"content-type": "application/json"};
  return {dir, B,
    post: (p, o) => fetch(B + p, {method: "POST", headers: H, body: JSON.stringify(o)}).then(async r => ({status: r.status, json: await r.json()})),
    get: p => fetch(B + p).then(r => r.json())};
}

test("a 20000-character chat message is stored and served whole (was cut at 8000)", async t => {
  const b = await bridge(t);
  const text = longText(20000);
  assert.equal(text.length, 20000);
  const r = await b.post("/v1/terminal", {text, app: "chat"});
  assert.equal(r.status, 200, JSON.stringify(r.json).slice(0, 300));
  assert.equal(r.json.text.length, 20000, "the row the bridge wrote");
  const got = (await b.get("/v1/terminal?since=0&app=chat")).msgs.find(m => m.id === r.json.id);
  assert.ok(got, "served");
  assert.equal(got.text.length, 20000);
  assert.equal(got.text, text, "every character, the end included");
});

test("a message past the bridge's limit is refused out loud (413), not cut in silence", async t => {
  const b = await bridge(t);
  const r = await b.post("/v1/terminal", {text: "y".repeat(TERMINAL_TEXT_MAX + 1), app: "chat"});
  assert.equal(r.status, 413);
  assert.match(r.json.error.message, new RegExp(`at most ${TERMINAL_TEXT_MAX} characters`));
  assert.equal((await b.get("/v1/terminal?since=0&app=chat")).msgs.length, 0, "no row was written");
  const ok = await b.post("/v1/terminal", {text: "z".repeat(TERMINAL_TEXT_MAX), app: "chat"});
  assert.equal(ok.status, 200); assert.equal(ok.json.text.length, TERMINAL_TEXT_MAX, "exactly the limit is kept whole");
});

const haveWatcher = ["zsh", "python3"].every(x => spawnSync("sh", ["-c", "command -v " + x]).status === 0) && existsSync("/usr/bin/curl");
test("the real watcher prints a 20000-character message whole", {skip: (!haveWatcher || process.platform === "win32") && "needs zsh, python3 and curl"}, async t => {
  const b = await bridge(t);
  const text = longText(20000);
  const seen = path.join(b.dir, "seen");
  writeFileSync(seen, "0\n"); // a first start would skip rows already there; this watcher has seen none
  const r = await b.post("/v1/terminal", {text, app: "chat"});
  assert.equal(r.status, 200);
  const w =await new Promise(resolve => {
    const env = {...profileFree(), HOME: b.dir, BRIDGE_URL: b.B, TERM_SEEN: seen, CLAUDE_CODE_SESSION_ID: "", TMUX_PANE: "", ITERM_SESSION_ID: "", TERM_SESSION_ID: ""};
    const c = spawnWatcher([], {env, stdio: ["ignore", "pipe", "pipe"]});
    let o = ""; c.stdout.on("data", d => { o += d; }); c.stderr.on("data", d => { o += d; });
    const timer = setTimeout(() => killWatcher(c), 30000);
    c.on("exit", code => { clearTimeout(timer); resolve({code, o}); });
  });
  assert.equal(w.code, 0, w.o.slice(0, 2000));
  const start = w.o.indexOf(`TERMINAL MSG #${r.json.id} `);
  assert.ok(start >= 0, w.o.slice(0, 500));
  const row = w.o.slice(start).split(/\n(?=[^ ])/)[0]; // the row: its header line and every indented continuation line
  const body = row.slice(row.indexOf(": ") + 2).split("\n  ").join("\n"); // continuation lines are indented two spaces
  assert.match(row, /END-OF-MESSAGE-1782$/, "the end of the message is printed");
  assert.equal(body, text, "every character printed");
  assert.equal(readFileSync(seen, "utf8").trim(), String(r.json.id));
});
