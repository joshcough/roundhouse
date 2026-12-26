// tests/cli-contract.test.mjs — the CLI's contract (convention audit A2): every command in the one command table
// (bridge/cli.mjs COMMANDS) is run through the real CLI as a child process, with the whole process.argv as the shipped
// shims pass it (tests/helpers/run-bridge.mjs), against a fake bridge that records each request. The test compares the
// requests (method, path and exact body), not the exit code alone. Flags come before and after the text on purpose:
// the parser finds the text by name, never by position. Then the refusals: a mistyped command, an unknown flag and a
// missing text exit 2 with a usage line, send nothing and start no server.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import {spawn} from "node:child_process";
import {writeFileSync} from "node:fs";
import path from "node:path";
import {COMMANDS, cliParse} from "../bridge/cli.mjs";
import {stopFirst, tempDir} from "./helpers/temp.mjs";

const RUN = new URL("./helpers/run-bridge.mjs", import.meta.url).pathname;
// Commands that make no request of their own to check here: --help prints; --serve is the server; --board reads the
// board (tests/termboard.test.mjs); --feedback and --feedback-flush file a GitHub issue (tests/feedback.test.mjs); --worktree-sweep reads local git only (tests/worktrees.test.mjs).
const NO_REQUEST = new Set(["--help", "--serve", "--board", "--feedback", "--feedback-flush", "--worktree-sweep"]);

// One answer for every route, with each field some printer reads, so every command finishes with exit 0.
const ANSWER = {id: 1, note: 9, app: "chat", to: "work", inSec: 20, deployInMs: 0, todo: {id: 3, title: "T"}, todos: [], agent: {id: "w1", state: "running", messages: [], images: []}, changes: [], lists: [],
  go: true, told: [{app: "Notes", device: "Phone", version: "1.4"}], when: "now", pause: null, except: [], ready: []}; // --install-*: exit 0 is "go"

function fakeBridge() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on("data", c => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      const json = /json/.test(req.headers["content-type"] || "");
      seen.push([req.method, req.url, !raw.length ? null : json ? JSON.parse(raw.toString("utf8")) : raw.length + " bytes"]);
      res.writeHead(200, {"content-type": "application/json"});
      res.end(JSON.stringify(req.url === "/v1/images" ? {id: "img_abc123"} : ANSWER));
    });
  });
  return new Promise(r => server.listen(0, "127.0.0.1", () => r({server, seen, port: server.address().port})));
}

function cli(port, args, cwd) {
  return new Promise(resolve => {
    const env = {...process.env, BRIDGE_CLI_RETRY_MS: "0", BRIDGE_TOKEN: "", CLAUDE_CODE_SESSION_ID: ""};
    const c = spawn(process.execPath, [RUN, ...args, "--port", String(port)], {cwd, env, stdio: ["ignore", "pipe", "pipe"]});
    let out = "", err = "";
    c.stdout.on("data", d => out += d); c.stderr.on("data", d => err += d);
    const kill = setTimeout(() => c.kill("SIGKILL"), 15000);
    c.on("close", code => { clearTimeout(kill); resolve({code, out, err}); });
  });
}

test("contract: each command in the table sends exactly its request, text before or after the flags", async t => {
  const dir = tempDir(t, "nr-cli-contract-"); // not a git checkout: --todo-add fills no repo/branch
  const fake = await fakeBridge();
  stopFirst(t, async () => { fake.server.close(); });
  const file = (name, body) => { const p = path.join(dir, name); writeFileSync(p, body); return p; };
  const png = file("shot.png", Buffer.from("89504e470d0a1a0a", "hex"));
  const todoSync = file("todos.json", JSON.stringify({source: "issue", repos: ["r"], rows: []}));
  const changeSync = file("changes.json", JSON.stringify([{id: "r!1", state: "open"}]));
  const storiesSync = file("stories.json", JSON.stringify({repos: [{repo: "o/r"}], order: null, stories: [], errors: []}));
  const jiraSync = file("jira.json", JSON.stringify({host: "h", lists: [{name: "A", jql: "x", rows: []}]}));
  const REMIND = ["GET", "/v1/todos", null]; // --say / --done / --agent-done without --closes print the open for-claude rows
  const tick = id => ["POST", "/v1/todos/" + id + "/action", {action: "done", force: true}];
  const NOTES = (app = "") => ["GET", "/v1/inbox?since=0" + (app ? "&app=" + app : ""), null]; // issue #484: a recent Finished note from the bridge? (bridge/note-repeat.mjs)
  const CASES = [
    ["--say", ["--say", "hello", "--app", "chat"], [NOTES("chat"), ["POST", "/v1/inbox", {text: "hello", from: "terminal", app: "chat"}], REMIND]],
    ["--say", ["--say", "--app", "chat", "--closes", "4", "hello", "--reply-to", "12"], [NOTES("chat"), ["POST", "/v1/inbox", {text: "hello", from: "terminal", app: "chat", replyTo: {kind: "msg", id: 12}}], tick(4)]],
    ["--done", ["--done", "12", "--closes", "41", "tests pass"], [NOTES(), ["POST", "/v1/terminal/done", {id: 12, text: "tests pass", from: "terminal"}], tick(41)]], // the audit's failure 1: the text came after --closes
    ["--done", ["--done", "12", "answered", "--from", "x"], [NOTES(), ["POST", "/v1/terminal/done", {id: 12, text: "answered", from: "x"}], REMIND]],
    ["--react", ["--react", "12", "👍"], [["POST", "/v1/terminal/react", {id: 12, emoji: "👍"}]]],
    ["--read", ["--read", "12"], [["POST", "/v1/terminal/read", {id: 12}]]],
    ["--read", ["--read", "12", "--no-reply"], [["POST", "/v1/terminal/read", {id: 12, noReply: true}]]], // #1554
    ["--forward", ["--forward", "hi there", "--app", "tuner", "--from-app", "chat"], [["POST", "/v1/terminal", {text: "hi there", app: "tuner", fwd: "chat"}]]],
    ["--ask", ["--ask", "--option", "a", "Which?", "--option", "b", "--recommend", "b", "--expires", "2h", "--context", "why", "--title", "Pick a or b", "--image", png, "--app", "chat"], [["POST", "/v1/images", "8 bytes"], ["POST", "/v1/questions", {text: "Which?", options: ["a", "b"], recommended: "b", expires: "2h", context: "why", title: "Pick a or b", from: "terminal", app: "chat", images: ["img_abc123"]}]]],
    ["--peer-send", ["--peer-send", "--to", "work", "hello peer", "--re", "3"], [["POST", "/v1/peer/send", {text: "hello peer", to: "work", re: 3}]]],
    ["--status", ["--status", "--app", "chat", "building"], [["POST", "/v1/status", {text: "building", app: "chat"}]]],
    ["--status", ["--status"], [["GET", "/health", null]]], // no text: reads the watcher's liveness (to-do #277), never clears
    ["--status-clear", ["--status-clear", "--msg", "5"], [["POST", "/v1/status", {text: "", msg: 5}]]],
    ["--plan-reset", ["--plan-reset"], [["POST", "/v1/pacing", {reset: true}]]],
    ["--plan-reset", ["--plan-reset", "--undo"], [["POST", "/v1/pacing", {reset: false}]]],
    ["--plan-finish", ["--plan-finish", "2026-01-11T09:00"], [["POST", "/v1/pacing", {finishBy: new Date(2026, 0, 11, 9).getTime()}]]], // to-do #3388
    ["--plan-finish", ["--plan-finish", "--clear"], [["POST", "/v1/pacing", {finishBy: null}]]],
    ["--deploy-in", ["--deploy-in", "20", "--app", "chat"], [["POST", "/v1/deploy", {inSec: 20, app: "chat"}]]],
    ["--deploy-wait", ["--deploy-wait", "--app", "chat"], [["GET", "/v1/status?app=chat", null]]],
    ["--install-ask", ["--install-ask", "--device", "Phone", "Notes", "--version", "1.4"], [["POST", "/v1/installs/ask", {app: "Notes", device: "Phone", version: "1.4"}]]], // to-do #3300
    ["--install-done", ["--install-done", "Notes", "--device", "Phone", "--version", "1.4"], [["POST", "/v1/installs/done", {app: "Notes", device: "Phone", version: "1.4"}]]],
    ["--install-go", ["--install-go", "--device", "Phone", "Notes"], [["POST", "/v1/installs/go", {app: "Notes", device: "Phone"}]]],
    ["--installs", ["--installs"], [["GET", "/v1/installs", null]]],
    ["--agent-start", ["--agent-start", "w1", "--label", "Fix it", "--model", "opus", "--brief", "the brief", "--branch", "b1"], [["POST", "/v1/agents", {id: "w1", event: "start", label: "Fix it", model: "opus", brief: "the brief", branch: "b1"}]]],
    ["--agent-msg", ["--agent-msg", "w1", "--from", "main", "how far?"], [["POST", "/v1/agents", {id: "w1", event: "msg", from: "main", text: "how far?"}]]],
    ["--agent-status", ["--agent-status", "w1", "running tests"], [["POST", "/v1/agents", {id: "w1", event: "status", text: "running tests"}]]],
    ["--agent-done", ["--agent-done", "w1", "--state", "failed", "--report", "it broke"], [NOTES(), ["POST", "/v1/agents", {id: "w1", event: "done", state: "failed", report: "it broke"}], REMIND]],
    ["--agent-paused", ["--agent-paused", "w1"], [["POST", "/v1/agents", {id: "w1", event: "upsert", state: "paused"}]]],
    ["--agent-resumed", ["--agent-resumed", "w1"], [["POST", "/v1/agents", {id: "w1", event: "upsert", state: "running"}]]],
    ["--agent-label", ["--agent-label", "w1", "New label"], [["POST", "/v1/agents", {id: "w1", event: "upsert", label: "New label"}]]],
    ["--agent-link", ["--agent-link", "w1", "agent-abc"], [["POST", "/v1/agents", {id: "w1", event: "link", aka: "agent-abc"}]]],
    ["--agent-queued", ["--agent-queued", "w1", "--label", "Later"], [["POST", "/v1/agents", {id: "w1", event: "upsert", state: "queued", label: "Later"}]]],
    ["--agent-ship", ["--agent-ship", "w1", "installed", "iPad + iPhone"], [["POST", "/v1/agents", {id: "w1", event: "upsert", ship: "installed", shipText: "iPad + iPhone"}]]],
    ["--agent-progress", ["--agent-progress", "w1", "--unit", "songs", "3", "10", "last one"], [["POST", "/v1/agents", {id: "w1", event: "progress", done: 3, total: 10, item: "last one", unit: "songs"}]]],
    ["--agent-steps", ["--agent-steps", "w1", "Parse", "Tick"], [["POST", "/v1/agents", {id: "w1", event: "steps", steps: ["Parse", "Tick"]}]]],
    ["--agent-step", ["--agent-step", "--undo", "/abs/wt", "2"], [["POST", "/v1/agents", {worktree: "/abs/wt", event: "step", n: 2, undo: true}]]],
    ["--agent-image", ["--agent-image", "w1", png], [["POST", "/v1/images", "8 bytes"], ["POST", "/v1/agents", {id: "w1", event: "image", image: "img_abc123"}]]],
    ["--agent-update", ["--agent-update", "w1", "--branch", "b2", "--commits", "abc1234"], [["POST", "/v1/agents", {id: "w1", event: "update", branch: "b2", commits: "abc1234"}]]],
    ["--agent-link-change", ["--agent-link-change", "w1", "r!4"], [["POST", "/v1/agents", {id: "w1", event: "link-change", change: "r!4"}]]],
    ["--todo-add", ["--todo-add", "--kind", "for-claude", "Run the e2e tests", "--detail", "why and how", "--priority", "high"], [["POST", "/v1/todos", {title: "Run the e2e tests", detail: "why and how", kind: "for-claude", priority: "high"}]]],
    ["--todo-add", ["--todo-add", "Ship it", "--why", "w", "--step", "a", "--step", "b", "--done-when", "d"], [["POST", "/v1/todos", {title: "Ship it", why: "w", steps: ["a", "b"], doneWhen: "d"}]]], // to-do #283
    ["--todo-add", ["--todo-add", "Pick one", "--kind", "open", "--note", "636", "--image", png], [["POST", "/v1/images", "8 bytes"], ["POST", "/v1/todos", {title: "Pick one", kind: "open", note: 636, images: ["img_abc123"]}]]], // to-do #212
    ["--todo-image", ["--todo-image", "3", png, png], [["POST", "/v1/images", "8 bytes"], ["POST", "/v1/images", "8 bytes"], ["POST", "/v1/todos/3/action", {action: "image", images: ["img_abc123", "img_abc123"]}]]],
    ["--todo-done", ["--todo-done", "3", "--force"], [["POST", "/v1/todos/3/action", {action: "done", force: true}]]],
    ["--todo-undo", ["--todo-undo", "#3"], [["POST", "/v1/todos/3/action", {action: "undo"}]]],
    ["--todo-step", ["--todo-step", "3", "2", "--value", "sam"], [["POST", "/v1/todos/3/action", {action: "step", step: 2, done: true, value: "sam"}]]], // to-do #295
    ["--todo-pass", ["--todo-pass", "3", "Do you use the note model here?", "--step-options", "Yes|No"], [["POST", "/v1/todos/3/action", {action: "pass", to: "user", step: "Do you use the note model here?", options: ["Yes", "No"]}]]], // lanes
    ["--todo-later", ["--todo-later", "3"], [["POST", "/v1/todos/3/action", {action: "later"}]]], // story #253
    ["--todo-now", ["--todo-now", "#3"], [["POST", "/v1/todos/3/action", {action: "back"}]]],
    ["--todo-dismiss", ["--todo-dismiss", "3"], [["POST", "/v1/todos/3/action", {action: "dismiss"}]]],
    ["--todo-delete", ["--todo-delete", "3"], [["POST", "/v1/todos/3/action", {action: "delete"}]]],
    ["--todo-start", ["--todo-start", "3", "--agent", "w1"], [["POST", "/v1/todos/3/action", {action: "start", agent: "w1"}]]],
    ["--todo-part", ["--todo-part", "3", "2", "--change", "o/r#4", "--park"], [["POST", "/v1/todos/3/action", {action: "part", n: 2, change: "o/r#4", park: true}]]], // story #460
    ["--todo-block", ["--todo-block", "3", "--waits-on", "2,agent:w1"], [["POST", "/v1/todos/3/action", {action: "block", waitsOn: ["2", "agent:w1"]}]]],
    ["--todo-unblock", ["--todo-unblock", "3"], [["POST", "/v1/todos/3/action", {action: "unblock"}]]],
    ["--todo-order", ["--todo-order", "3", "2"], [["POST", "/v1/todos/3/action", {action: "order", order: 2}]]],
    ["--todo-priority", ["--todo-priority", "3", "low"], [["POST", "/v1/todos/3/action", {action: "priority", priority: "low"}]]],
    ["--todo-closes-on", ["--todo-closes-on", "3", "none"], [["POST", "/v1/todos/3/action", {action: "closes", closesOn: "none"}]]],
    ["--todo-not-before", ["--todo-not-before", "3", "48h"], [["POST", "/v1/todos/3/action", {action: "notbefore", notBefore: "48h"}]]],
    ["--todo-every", ["--todo-every", "3", "daily 07:00"], [["POST", "/v1/todos/3/action", {action: "every", every: "daily 07:00"}]]], // story #324
    ["--todo-pause", ["--todo-pause", "3"], [["POST", "/v1/todos/3/action", {action: "pause"}]]],
    ["--todo-resume", ["--todo-resume", "#3"], [["POST", "/v1/todos/3/action", {action: "resume"}]]],
    ["--todo-list", ["--todo-list", "--ready"], [["GET", "/v1/todos", null]]],
    ["--todo-sync-file", ["--todo-sync-file", todoSync], [["POST", "/v1/todos/sync", {source: "issue", repos: ["r"], rows: []}]]],
    ["--question-close", ["--question-close", "3", "--decided", "went with blue"], [["POST", "/v1/todos/3/action", {action: "decide", decided: "went with blue"}]]],
    ["--change-upsert", ["--change-upsert", "r!1", "--state", "open", "--title", "T", "--conflicts", "no"], [["POST", "/v1/changes", {id: "r!1", title: "T", state: "open", conflicts: false}]]],
    ["--change-sync-file", ["--change-sync-file", changeSync], [["POST", "/v1/changes", {changes: [{id: "r!1", state: "open"}]}]]],
    ["--change-remove", ["--change-remove", "r!1"], [["POST", "/v1/changes/r!1/action", {action: "remove"}]]],
    ["--change-list", ["--change-list", "--json"], [["GET", "/v1/changes", null]]],
    ["--changes-names", ["--changes-names", "--one", "PR", "--many", "PRs"], [["POST", "/v1/changes", {names: {one: "PR", many: "PRs"}}]]],
    ["--change-filters", ["--change-filters", "--json", "--change-list"], [["GET", "/v1/changes", null]]], // the poll's read (should-fix 3)
    ["--change-filters", ["--change-filters", "--ignore-add", "a", "--ignore-add", "b", "--max-age-days", "30"], [["POST", "/v1/changes/filters", {ignoreAdd: ["a", "b"], maxAgeDays: 30}]]],
    ["--change-autofix", ["--change-autofix", "Acme/app", "on"], [["POST", "/v1/changes/autofix", {repo: "Acme/app", on: true}]]], // story #327
    ["--change-autofix", ["--change-autofix", "--json"], [["GET", "/v1/changes", null]]],
    ["--todo-story", ["--todo-story", "3", "o/r#12"], [["POST", "/v1/todos/3/action", {action: "story", story: "o/r#12"}]]],
    ["--todo-title", ["--todo-title", "3", "Release format: both changes"], [["POST", "/v1/todos/3/action", {action: "title", title: "Release format: both changes"}]]], // roundhouse#485
    ["--todo-group", ["--todo-group", "3", "Release prep"], [["POST", "/v1/todos/3/action", {action: "group", group: "Release prep"}]]],
    ["--stories-sync-file", ["--stories-sync-file", storiesSync, "--json"], [["POST", "/v1/stories", {repos: [{repo: "o/r"}], order: null, stories: [], errors: []}]]],
    ["--jira-sync-file", ["--jira-sync-file", jiraSync], [["POST", "/v1/jira", {host: "h", lists: [{name: "A", jql: "x", rows: []}]}]]],
    ["--jira-clear", ["--jira-clear"], [["POST", "/v1/jira", {clear: true}]]],
    ["--merge-queue", ["--merge-queue", "https://github.com/o/r/pull/7", "--worktree", "/wt/x", "--agent", "w1", "--ui-review"], [["POST", "/v1/merge-queue", {pr: "https://github.com/o/r/pull/7", worktree: "/wt/x", agent: "w1", ui: true}]]],
    ["--merge-queue-list", ["--merge-queue-list"], [["GET", "/v1/merge-queue", null]]],
    ["--merge-signoff", ["--merge-signoff", "o/r#7", "--not-signed", "--leftovers", "focus ring"], [["POST", "/v1/merge-queue/signoff", {pr: "o/r#7", ok: false, leftovers: "focus ring"}]]],
    ["--wait-agent", ["--wait-agent", "w1", "--max", "5"], [["GET", "/v1/agents/one?id=w1", null]]],
    ["--service-beat", ["--service-beat", "--label", "CI failures", "ci-watch", "--every", "300"], [["POST", "/v1/watchers", {id: "ci-watch", label: "CI failures", everySec: 300}]]],
    ["--service-beat", ["--service-beat", "live-merge", "--label", "Live merger", "--error=--repo: HTTP 502"], [["POST", "/v1/watchers", {id: "live-merge", label: "Live merger", error: "--repo: HTTP 502"}]]],
  ];
  const covered = new Set(CASES.map(c => c[0]));
  assert.deepEqual(Object.keys(COMMANDS).filter(c => !covered.has(c) && !NO_REQUEST.has(c)), [], "every command in the table has a contract case");
  for (const [cmd, args, want] of CASES) {
    fake.seen.length = 0;
    const r = await cli(fake.port, ["--no-claude", ...args], dir); // the chat shim puts --no-claude on every line
    assert.equal(r.code, 0, cmd + " " + JSON.stringify(args) + ": " + r.err);
    assert.deepEqual(fake.seen, want, cmd + " " + JSON.stringify(args));
  }
});

test("contract: a mistyped command, an unknown flag, a flag with no value and a missing text are refused; nothing sent, no server", async t => {
  const fake = await fakeBridge();
  t.after(() => fake.server.close());
  const REFUSED = [
    [["--peer-snd", "hello"], /unknown command --peer-snd \(did you mean --peer-send\?\): no server was started/],
    [["--say", "hello", "--close", "41"], /unknown flag --close for --say \(did you mean --closes\?\); nothing was sent\nusage: --say <text>/],
    [["--say", "--app", "chat"], /--say needs the text of the note[^\n]*\nusage: --say/],
    [["--peer-send", "--to", "work"], /--peer-send needs the text/],
    [["--ask", "--option", "a", "--title", "T"], /--ask needs the question/],
    [["--ask", "Which?", "--option", "a", "--option", "b", "--title", "T"], /--ask refused: --recommend: required[^\n]*; nothing was sent/],
    [["--ask", "Which?", "--option", "a", "--option", "b", "--recommend", "c", "--title", "T"], /--ask refused: --recommend: must be one of the options/],
    [["--ask", "Which?", "--option", "a", "--option", "b", "--recommend", "a"], /--ask refused: add --title "<short job title>"[^\n]*; nothing was sent/], // to-do #2469: no title, no question
    [["--ask", "Which?", "--option", "a", "--option", "b", "--recommend", "a", "--title", " "], /--ask refused: add --title/],
    [["--done", "12", "--closes", "41"], /--done needs the text of the answer/],
    [["--todo-add", "T", "--detail", "--kind", "for-claude"], /--detail needs a value, not --kind \(a value that starts with -- goes as --detail=<value>\)/],
    [["--say", "one", "two"], /--say takes only <text>; unexpected "two"/],
    [["--say", "hi", "--done", "3"], /one command per line: --say and --done/],
    [["say", "hello"], /unknown command "say": no server was started/],
  ];
  for (const [args, msg] of REFUSED) {
    fake.seen.length = 0;
    const r = await cli(fake.port, args);
    assert.equal(r.code, 2, JSON.stringify(args) + ": " + r.err + r.out);
    assert.match(r.err, msg, JSON.stringify(args));
    assert.deepEqual(fake.seen, [], JSON.stringify(args) + " sent nothing");
    assert.doesNotMatch(r.out + r.err, /listening|bridge on http/i, JSON.stringify(args) + " started no server");
  }
});

test("cliParse: the server only on its own form; --flag=value; -- ends the flags; text anywhere", () => {
  assert.equal(cliParse(["--repo", "/r", "--port", "8788", "--no-claude", "--web", "none"]).cmd, "--serve"); // the launch agents' line
  assert.equal(cliParse(["serve", "--repo", "/r"]).cmd, "--serve");
  assert.deepEqual(cliParse(["--serve", "--repo", "/r", "--upstream", "a=http://x", "--upstream", "b=http://y"]).canon, ["--repo", "/r", "--upstream", "a=http://x", "--upstream", "b=http://y"]);
  assert.throws(() => cliParse(["--repo", "/r", "--sya", "x"]), /unknown command --sya \(did you mean --say\?\)/);
  assert.equal(cliParse(["--todo-add", "T", "--detail=--kind is a flag"]).get("--detail"), "--kind is a flag");
  assert.equal(cliParse(["--say", "--app", "chat", "--", "--done is a word here"]).pos.text, "--done is a word here");
  assert.equal(cliParse(["node", "x.mjs", "--done", "--from", "me", "7", "text"]).pos.text, "text");
  assert.throws(() => cliParse(["--say", "x", "--app", "a", "--app", "b"]), /--app given twice/);
  assert.throws(() => cliParse(["--say", "x", "--port", "eighty"]), /--port takes a whole number/);
  assert.throws(() => cliParse(["--read", "twelve"]), /needs a row number/);
});
