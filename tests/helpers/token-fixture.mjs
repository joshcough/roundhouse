// tests/helpers/token-fixture.mjs — a made-up Claude Code projects folder for the token report (story #194): one
// coordinator session and its workers, reviewers and helpers over two days, written in the transcript shapes Claude
// Code writes (session .jsonl, subagents/agent-<id>.jsonl + .meta.json, task notifications, hook attachments). All
// text is invented filler; the usage numbers follow the context as it grows (cache read = the context so far, cache
// write = what is new), so the report's split works as it does on real transcripts.
//   node tests/helpers/token-fixture.mjs <dir> [--days 2026-12-14,2026-12-15]   writes <dir>/projects/...
//   import {writeTokenFixture} from "./token-fixture.mjs"
import fs from "node:fs";
import path from "node:path";

export const CHAT_HELPER = "cccccccc-0000-4000-8000-000000000000";
const OPUS = "claude-opus-5-5", FABLE = "claude-fable-5-2", SONNET = "claude-sonnet-5-5";
const CPT = 3; // characters a token in the made-up text
const filler = (n, word = "lorem") => { let s = ""; let i = 0; while (s.length < n) s += `${word} ipsum ${i++} dolor sit amet, `; return s.slice(0, n); };

// One transcript file: lines in order; every assistant call gets usage from the context it reads.
function transcript(file, {model, sessionId, startMs, agentId}) {
  const lines = [];
  let t = startMs, ctx = 0, prevOut = 0, pendingChars = 0, n = 0, firstCall = true;
  const stamp = () => new Date(t).toISOString();
  const base = () => ({sessionId, timestamp: stamp(), uuid: `${sessionId}-${n++}`, ...(agentId ? {agentId, isSidechain: true} : {isSidechain: false})});
  const api = {
    attach(type, text) { lines.push({...base(), type: "attachment", attachment: {type, content: [text]}, rendered: [{content: text}]}); pendingChars += text.length; t += 500; },
    user(content, extra = {}) { lines.push({...base(), type: "user", ...extra, message: {role: "user", content}}); pendingChars += typeof content === "string" ? content.length : JSON.stringify(content).length; t += 1000; },
    notify(inner) { api.user(`<task-notification>\n${inner}\n</task-notification>`, {origin: {kind: "task-notification", producer: "session-task"}}); },
    // one model call; blocks: [{type: "text", text} | {type: "tool_use", id, name, input}]; out: output tokens
    call(blocks, out = 300, m = model) {
      const growth = firstCall ? Math.round(pendingChars / CPT) + 9000 : Math.round(pendingChars / CPT) + 40; // the first call also reads the system prompt and tools
      const read = firstCall ? 0 : ctx + prevOut; // what was cached is read again
      ctx = read + growth; firstCall = false; pendingChars = 0;
      lines.push({...base(), type: "assistant", message: {id: `msg_${agentId || sessionId.slice(0, 8)}_${n}`, model: m, role: "assistant", content: blocks,
        usage: {input_tokens: 6, cache_creation_input_tokens: growth - 6, cache_read_input_tokens: read, output_tokens: out}}});
      prevOut = out; t += 20000;
    },
    // a tool call and its result
    tool(name, input, result, out = 200) {
      const id = `toolu_${sessionId.slice(0, 4)}${n}`;
      api.call([{type: "tool_use", id, name, input}], out);
      api.user([{type: "tool_result", tool_use_id: id, content: result}]);
    },
    // a compaction: the context starts again from a summary
    compact() { ctx = 0; firstCall = true; api.user("This session is being continued from a previous conversation that ran out of context. The summary below covers the earlier portion.\n" + filler(6000, "summary")); },
    at(ms) { t = Math.max(t, ms); },
    write() { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, lines.map(l => JSON.stringify(l)).join("\n") + "\n"); },
  };
  return api;
}

const CLI = "node /opt/roundhouse/tools/bridge.mjs";
const BRIEF = "# The chat AI\n\nInjected at session start by Roundhouse's bridge hook. " + filler(7900, "brief");
const SKILL_LIST = "- coordinator: The coordinator loop for the main session... \n- review-loop: A checked review...\n" + filler(2400, "listing");
const COORD_SKILL = "Base directory for this skill: /opt/roundhouse/claude/skills/coordinator\n\n# Coordinator\n" + filler(25900, "coordinator");
const OWN_SKILL = "Base directory for this skill: /opt/me/skills/deploy-notes\n\n# Deploy notes\n" + filler(6000, "deploy");
const event = (desc, text) => `<task-id>w1</task-id>\n<summary>Monitor event: "${desc}"</summary>\n<event>${text}</event>`;

function mainDay(s, day, {compact}) {
  s.attach("hook_additional_context", "<system-reminder>\nSessionStart hook additional context: " + BRIEF + "\n</system-reminder>");
  s.attach("skill_listing", SKILL_LIST);
  s.user("Start the coordinator.", {promptSource: "typed", turnOrigin: "human"});
  s.tool("Skill", {skill: "coordinator"}, COORD_SKILL, 150);
  s.tool("Monitor", {command: "zsh /opt/roundhouse/tools/term-watch.sh --stream", description: "bridge watcher (term-watch.sh --stream)"}, "Monitor started.", 120);
  s.call([{type: "text", text: "Watching."}], 40);
  let row = day * 100;
  const ask = (i, spawn) => {
    row++;
    s.notify(event("bridge watcher", `TERMINAL MSG #${row} [chat]: ${filler(160, "please")}\nDICTATED: read for meaning, not the letter.\nLAST ${row}`));
    s.tool("Read", {file_path: "/opt/project/src/app.js"}, filler(5000, "code"), 120);
    if (spawn) s.tool("Agent", {description: spawn, prompt: "Worktree: /opt/wt/x Branch: x\n" + filler(5200, "brief"), subagent_type: "general-purpose"}, "Async agent launched successfully.", 1900);
    s.tool("Bash", {command: `${CLI} --done ${row} "${filler(200, "answer")}"`, description: "Reply on the board"}, `ok: #${row} answered (receipt ${row})`, 260);
    s.call([{type: "text", text: "Done."}], 30);
  };
  const wake = (line, extra) => {
    s.notify(event("bridge watcher", line));
    if (extra) s.tool("Bash", {command: `${CLI} --read ${row}`, description: "Mark the line read"}, "ok: read", 80);
    s.call([{type: "text", text: "Noted."}], 60);
  };
  const report = (name) => {
    s.notify(`<task-id>a1</task-id>\n<status>completed</status>\n<summary>Agent "${name}" finished</summary>\n<result>{"status":"done","proof":"${filler(1400, "proof")}"}</result>`);
    s.tool("Bash", {command: `${CLI} --say "${filler(220, "note")}"`, description: "Tell the user it landed"}, "ok: note #" + row, 300);
    s.call([{type: "text", text: "Reported."}], 40);
  };
  const waiting = (name) => { s.notify(`<task-id>a2</task-id>\n<summary>Agent "${name}" is waiting on its own background work</summary>`); s.call([{type: "text", text: "Waiting."}], 30); };
  for (let i = 0; i < 12; i++) {
    ask(i, i === 1 ? "Build the export button" : i === 4 ? "Fix the crash on an empty list" : i === 7 ? "Plan the sync rewrite" : "");
    if (i === 3) { wake(`TODO READY #${400 + day} [claude] Start the follow-up`, true); wake(`QUEUE READY: 2 rows can start`, true); }
    if (i === 5) { wake(`STALLED agent a9 "Build the export button": no sign of life for 12 min`, false); wake(`TODO IDLE: 3 of Claude's rows have nobody on them`, true); }
    if (i === 6) { wake(`WORK CHECK job b7 "Wait for CI": the job it waits on has ended`, false); waiting("Build the export button"); waiting("Fix the crash on an empty list"); }
    if (i === 8) { report("Build the export button"); report("Fix the crash on an empty list"); }
    if (i === 9) { wake(`[Monitor expired after 30 minutes]`, false); s.tool("Monitor", {command: "zsh /opt/roundhouse/tools/term-watch.sh --stream", description: "bridge watcher (term-watch.sh --stream)"}, "Monitor started.", 120); wake(`WORK CHECK agent a3 "Plan the sync rewrite": not moved for 9 min`, false); }
    if (i === 10) { s.tool("Skill", {skill: "deploy-notes"}, OWN_SKILL, 120); }
    if (i === 11) { // the classic watcher: it exits, then its lines come back as a tool result; and the hook handing a row over
      s.notify(`<task-id>w2</task-id>\n<status>completed</status>\n<summary>Background command "Start the bridge message watcher" completed (exit code 0)</summary>`);
      s.tool("TaskOutput", {task_id: "w2"}, `TERMINAL MSG #${++row} [chat]: ${filler(120, "classic")}\nLAST ${row}\n\n[exited with code 0]`, 100);
      s.tool("Bash", {command: `${CLI} --done ${row} "ok"`, description: "Reply on the board"}, `ok: #${row} answered`, 120);
      s.attach("hook_additional_context", `The bridge's watcher was down; the hook hands over:\nTERMINAL MSG #${++row} [chat]: ${filler(100, "handed")}\nLAST ${row}`);
      s.call([{type: "text", text: "Answered."}], 80);
    }
    if (compact && i === 6) s.compact();
  }
}

function helper(dir, sessionId, id, meta, startMs, body) {
  const file = path.join(dir, sessionId, "subagents", `agent-${id}.jsonl`);
  const s = transcript(file, {model: meta.modelId, sessionId, startMs, agentId: id});
  s.user(meta.brief);
  body(s);
  s.write();
  fs.writeFileSync(file.replace(/\.jsonl$/, ".meta.json"), JSON.stringify({agentType: meta.agentType || "general-purpose", description: meta.description, model: meta.model, spawnDepth: meta.parent ? 2 : 1, ...(meta.parent ? {parentAgentId: meta.parent} : {}), finished: true, toolUseId: "toolu_" + id}));
}

const work = (calls, reads = 4000) => s => {
  for (let i = 0; i < calls; i++) {
    if (i % 3 === 0) s.tool("Read", {file_path: `/opt/project/src/f${i}.js`}, filler(reads, "code"), 250);
    else if (i % 3 === 1) s.tool("Edit", {file_path: `/opt/project/src/f${i}.js`, old_string: "a", new_string: "b"}, "The file was updated.", 700);
    else s.tool("Bash", {command: "npm test", description: "Run the test suite"}, filler(1500, "ok"), 200);
    if (i % 8 === 4) s.tool("Bash", {command: `${CLI} --agent-step --self ${1 + (i >> 3)}`, description: "Tick the step"}, "your row: running, 1 of 4 steps done", 60);
  }
  s.call([{type: "text", text: '{"status":"done"}'}], 600);
};

// writeTokenFixture(dir, {days}) -> the projects folder written (dir/projects)
export function writeTokenFixture(dir, {days = ["2026-12-14", "2026-12-15"]} = {}) {
  const projects = path.join(dir, "projects"), proj = path.join(projects, "-opt-project");
  days.forEach((d, k) => {
    const [y, m, dd] = d.split("-").map(Number), t0 = new Date(y, m - 1, dd, 9, 0, 0).getTime();
    const sid = `${String(k + 1).padStart(8, "0")}-0000-4000-8000-000000000000`;
    const main = transcript(path.join(proj, sid + ".jsonl"), {model: OPUS, sessionId: sid, startMs: t0});
    mainDay(main, k + 1, {compact: k === 1});
    main.write();
    if (k === 1) { // a forked session: its first lines repeat the main session's calls (counted once)
      const lines = fs.readFileSync(path.join(proj, sid + ".jsonl"), "utf8").split("\n").slice(0, 12).join("\n");
      fs.writeFileSync(path.join(proj, "99999999-0000-4000-8000-000000000000.jsonl"), lines + "\n");
      // the bridge's own chat helper (its id is in the bridge's sessions.json)
      const ch = transcript(path.join(proj, CHAT_HELPER + ".jsonl"), {model: SONNET, sessionId: CHAT_HELPER, startMs: t0 + 7200000});
      ch.user("A song chat: " + filler(3000, "song")); ch.call([{type: "text", text: "ok"}], 400); ch.user(filler(500, "more")); ch.call([{type: "text", text: "ok"}], 300); ch.write();
    }
    const at = h => t0 + h * 3600 * 1000;
    const B = id => `${id}${k}`;
    // the worker edits after its first review (2.2 h), so the review at 2.5 h is a second round; the triage started with
    // the first review is the same round
    helper(proj, sid, B("aw1"), {description: "Build the export button", model: "opus", modelId: OPUS, brief: "Worktree: /opt/wt/x\n" + filler(5200, "brief")}, at(1), s => { work(30)(s); s.at(at(2.2)); s.tool("Edit", {file_path: "/opt/project/src/fix.js", old_string: "a", new_string: "b"}, "The file was updated.", 400); s.call([{type: "text", text: "done"}], 100); });
    helper(proj, sid, B("ar1"), {description: "Code review of the export button", model: "fable", modelId: FABLE, parent: B("aw1"), brief: filler(3000, "review")}, at(2), work(12, 6000));
    helper(proj, sid, B("at1"), {description: "Triage the review findings", agentType: "rh-verifier", model: "fable", modelId: FABLE, parent: B("aw1"), brief: filler(2000, "triage")}, at(2.05), work(4, 3000));
    helper(proj, sid, B("ar2"), {description: "Code review of the export fix", model: "fable", modelId: FABLE, parent: B("aw1"), brief: filler(3000, "review")}, at(2.5), work(8, 6000));
    helper(proj, sid, B("au1"), {description: "UI review: walk the export screen", model: "fable", modelId: FABLE, parent: B("aw1"), brief: "UI review: " + filler(3000, "review")}, at(3), work(10, 3000));
    helper(proj, sid, B("ax1"), {description: "Find where exports are saved", agentType: "Explore", model: "sonnet", modelId: SONNET, parent: B("aw1"), brief: filler(800, "find")}, at(1.5), work(6));
    helper(proj, sid, B("af1"), {description: "Fix the crash on an empty list", model: "sonnet", modelId: SONNET, brief: filler(4000, "brief")}, at(4), work(20));
    helper(proj, sid, B("ap1"), {description: "Plan the sync rewrite", agentType: "Plan", model: "fable", modelId: FABLE, brief: filler(4000, "brief")}, at(5), work(10));
    helper(proj, sid, B("ap2"), {description: "Plan review of the sync plan", model: "fable", modelId: FABLE, brief: filler(3000, "review")}, at(6), work(6));
  });
  return projects;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  if (!dir) { console.error("usage: node tests/helpers/token-fixture.mjs <dir> [--days d1,d2]"); process.exit(2); }
  const i = process.argv.indexOf("--days");
  console.log(writeTokenFixture(path.resolve(dir), i > 0 ? {days: process.argv[i + 1].split(",")} : {}));
}
