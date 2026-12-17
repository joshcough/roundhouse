// tests/free-watcher.test.mjs — to-do #1038: the main session's watcher is the classic term-watch.sh (no --stream) run as
// a background Bash, because Claude Code caps every Monitor at 30 minutes and each expiry was a paid wake. An idle watcher
// must therefore print nothing and keep running (no output = no wake), while the bridge still counts it alive; a message
// ends it with the row (one wake, which re-arms it); a second copy still prints WATCH DUPLICATE. A real bridge on a free
// high port, the real script, the session-start brief from the real hook.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {profileFree} from "./helpers/profile-free.mjs";
import {spawnWatcher, killWatcher, exited, waitFor} from "./helpers/watcher.mjs";
import {watchStart} from "../tools/watch-usage.mjs";

const sleep = ms => new Promise(r => setTimeout(r, ms));

test("free watcher (#1038): idle it prints nothing and stays alive on the bridge; a message ends it with the row; a second copy is a DUPLICATE", {skip: process.platform === "win32"}, async t => {
  const dir = tempDir(t, "nr-free-watch-");
  const {port} = await startBridgeProc(t, {args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude"], env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", BRIDGE_WATCH_ALIVE_MS: "1500", BRIDGE_NOT_LISTENING_MS: "700"}});
  const B = "http://127.0.0.1:" + port;
  const get = p => fetch(B + p).then(r => r.json());
  const post = (p, o) => fetch(B + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(o)}).then(r => r.json());
  await post("/v1/ai-session", {session: "sess-free-1", terminal: "tab-1", pid: process.pid});
  const env = {...profileFree(), HOME: dir, BRIDGE_URL: B, TERM_SEEN: path.join(dir, "seen"), CLAUDE_CODE_SESSION_ID: "sess-free-1", TMUX_PANE: "", ITERM_SESSION_ID: "", TERM_SESSION_ID: ""};
  const w = spawnWatcher([], {env, stdio: ["ignore", "pipe", "pipe"]});
  t.after(() => killWatcher(w));
  let out = ""; w.stdout.on("data", d => { out += d; });
  assert.ok(await waitFor(async () => (await get("/health")).watcher.alive), "the bridge sees the watcher");
  // idle: well past the bridge's alive window (1.5 s), the watcher is still parked, alive, and has printed nothing
  await sleep(4000);
  assert.equal(w.exitCode, null, "still running while idle");
  assert.equal(out, "", "no output while idle, so no wake");
  const h = (await get("/health")).watcher;
  assert.equal(h.alive, true, JSON.stringify(h)); assert.equal(h.notListening, false);
  // a second copy of this session's watcher: refused, the first keeps running
  const dup = spawnWatcher([], {env, stdio: ["ignore", "pipe", "pipe"]});
  let dout = ""; dup.stdout.on("data", d => { dout += d; });
  await exited(dup);
  assert.equal(dup.exitCode, 3); assert.match(dout, /^WATCH DUPLICATE/);
  assert.equal(w.exitCode, null, "the first watcher is untouched");
  // a message: printed, then the watcher exits (the one wake, in which the session re-arms it)
  await post("/v1/terminal", {text: "hello from the iPad", app: "chat"});
  await waitFor(() => w.exitCode !== null, 30000);
  assert.equal(w.exitCode, 0, out);
  assert.match(out, /^TERMINAL MSG #\d+ \[chat(?: · [^\]]+)?\]: hello from the iPad$/m);
  // the restart the brief names is the same plain background command, with no --stream and no Monitor
  const s = watchStart("zsh ~/rh/tools/term-watch.sh");
  assert.match(s, /run_in_background: true/); assert.doesNotMatch(s, /--stream`|Monitor\(/);
});
