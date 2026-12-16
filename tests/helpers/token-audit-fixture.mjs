// tests/helpers/token-audit-fixture.mjs — a made-up week of transcripts shaped like the overhead audit of 2026-12-16
// (to-do #1041): every day has the audit's measured cost per day for each kind of call, so the token report can be
// checked against the audit's figures. Every call costs exactly $1.00 at Opus 5.5 list prices (bridge/token-prices.json),
// so a count of calls is a count of dollars:
//   coordinator  61 calls: 14 answering (his turns, real work), 10 relaying in his turns (bridge commands, a watcher
//                re-arm), 20 reading worker reports, 7 ready-to-do wakes, 10 watcher restarts
//   workers      237 calls of work; 11 calls that only tick a step; 42 cache rebuilds after going idle and 33 after a
//                slow command (each a 200,000-token cache write after a 6-minute pause)
//   helpers      18 calls of a helper a worker started
//   reviewers    30 calls of a code review
// 432 a day in all, as the audit measured. All text is invented filler; no transcript of a real person is used.
//   import {writeAuditFixture, AUDIT} from "./token-audit-fixture.mjs"
import fs from "node:fs";
import path from "node:path";

// The audit's figures, US dollars a day (the audit's own table and estimates).
export const AUDIT = {total: 432, coordinator: 61, answeringAtMost: 14, bridgeOnly: 11, rebuilds: 75, rebuildsIdle: 42, rebuildsSlow: 29, extraHelpers: 18, low: 58, best: 120, high: 165, lowShare: 0.13, bestShare: 0.28, highShare: 0.38};

const MODEL = "claude-opus-5-5"; // $4 input, $0.20 cache read, $20 output, cache write 1.25x (5 min) or 2x (1 h)
const WORK = {input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 100000, output_tokens: 49000}; // $0.02 + $0.98
const REBUILD = {input_tokens: 0, cache_creation_input_tokens: 200000, cache_read_input_tokens: 0, output_tokens: 0}; // 200,000 x $5 = $1.00
const CLI = "node /opt/roundhouse/tools/bridge.mjs";
const filler = (n, word) => { let s = ""; let i = 0; while (s.length < n) s += `${word} ipsum ${i++} dolor, `; return s.slice(0, n); };

function file(p, {sessionId, agentId, t0}) {
  const lines = []; let t = t0, n = 0;
  const base = () => ({sessionId, timestamp: new Date(t).toISOString(), uuid: `${sessionId}-${agentId || "m"}-${n++}`, ...(agentId ? {agentId, isSidechain: true} : {isSidechain: false})});
  const api = {
    user(content, extra = {}) { lines.push({...base(), type: "user", ...extra, message: {role: "user", content}}); t += 1000; },
    notify(inner) { api.user(`<task-notification>\n${inner}\n</task-notification>`); },
    event(line) { api.notify(`<task-id>w1</task-id>\n<summary>Monitor event: "bridge watcher"</summary>\n<event>${line}</event>`); },
    // one call; tool: [name, input] or null (text only). A tool call's result follows it.
    call(tool, usage = WORK) {
      const id = `toolu_${agentId || "m"}${n}`;
      const content = tool ? [{type: "tool_use", id, name: tool[0], input: tool[1]}] : [{type: "text", text: "Done."}];
      lines.push({...base(), type: "assistant", message: {id: `msg_${sessionId.slice(0, 8)}_${agentId || "m"}_${n}`, model: MODEL, role: "assistant", content, usage}});
      t += 20000;
      if (tool) api.user([{type: "tool_result", tool_use_id: id, content: "ok"}]);
    },
    pause(ms) { t += ms; },
    write() { fs.mkdirSync(path.dirname(p), {recursive: true}); fs.writeFileSync(p, lines.map(l => JSON.stringify(l)).join("\n") + "\n"); },
  };
  return api;
}
const times = (n, f) => { for (let i = 0; i < n; i++) f(i); };
const work = i => [["Read", {file_path: `/opt/project/src/f${i}.js`}], ["Edit", {file_path: `/opt/project/src/f${i}.js`, old_string: "a", new_string: "b"}], ["Bash", {command: "npm test", description: "Run the tests"}]][i % 3];

function helper(proj, sid, id, meta, t0, body) {
  const p = path.join(proj, sid, "subagents", `agent-${id}.jsonl`);
  const s = file(p, {sessionId: sid, agentId: id, t0});
  s.user("Worktree: /opt/wt/x\n" + filler(2000, "brief"));
  body(s);
  s.write();
  fs.writeFileSync(p.replace(/\.jsonl$/, ".meta.json"), JSON.stringify({agentType: meta.agentType || "general-purpose", description: meta.description, model: "opus", spawnDepth: meta.parent ? 2 : 1, ...(meta.parent ? {parentAgentId: meta.parent} : {}), finished: true}));
}

// writeAuditFixture(dir, {days}) -> the projects folder written (dir/projects); days: local dates, one week by default
export function writeAuditFixture(dir, {days = ["2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13", "2026-12-14", "2026-12-15"]} = {}) {
  const projects = path.join(dir, "projects"), proj = path.join(projects, "-opt-project");
  days.forEach((d, k) => {
    const [y, m, dd] = d.split("-").map(Number), t0 = new Date(y, m - 1, dd, 8, 0, 0).getTime();
    const sid = `${String(k + 1).padStart(8, "0")}-0000-4000-8000-00000000a0d1`;
    const s = file(path.join(proj, sid + ".jsonl"), {sessionId: sid, t0});
    // his messages: 14 calls that do the work he asked for, 10 that only relay (8 bridge commands, 2 watcher re-arms)
    times(14, i => { if (i % 2 === 0) s.event(`TERMINAL MSG #${k * 100 + i} [chat]: ${filler(120, "please")}\nLAST ${k * 100 + i}`); s.call(work(i)); });
    times(8, i => s.call(["Bash", {command: `${CLI} --done ${k * 100 + i} "${filler(80, "answer")}"`, description: "Reply on the board"}]));
    times(2, () => s.call(["Monitor", {command: "zsh /opt/roundhouse/tools/term-watch.sh --stream", description: "bridge watcher"}]));
    // 20 calls reading worker reports
    times(4, i => { s.notify(`<task-id>a${i}</task-id>\n<status>completed</status>\n<summary>Agent "Build part ${i}" finished</summary>\n<result>{"status":"done"}</result>`); times(5, j => s.call(j === 4 ? null : ["Bash", {command: `${CLI} --say "landed"`, description: "Tell him"}])); });
    // 7 calls woken by ready to-dos, 10 by the watcher's wait running out
    times(7, i => { s.event(`TODO READY #${k * 100 + 50 + i} [claude] start the next one`); s.call(null); });
    times(10, () => { s.event("[Monitor expired after 30 minutes]"); s.call(["Monitor", {command: "zsh /opt/roundhouse/tools/term-watch.sh --stream", description: "bridge watcher"}]); });
    s.write();

    const B = id => `${id}${k}`;
    helper(proj, sid, B("aw1"), {description: "Build the export button"}, t0 + 3600000, w => {
      // 237 calls of work, among them the 42 turns that end before a pause and the 33 slow commands before one
      times(42, () => { w.call(null); w.pause(6 * 60000); w.user("Your reviewer finished: carry on."); w.call(work(0), REBUILD); });
      times(33, () => { w.call(["Bash", {command: "npm run build", description: "Build"}]); w.pause(6 * 60000); w.call(work(0), REBUILD); });
      times(237 - 75, i => w.call(work(i)));
      times(11, i => w.call(["Bash", {command: `${CLI} --agent-step --self ${1 + (i % 4)}`, description: "Tick the step"}]));
    });
    helper(proj, sid, B("ax1"), {description: "Find where exports are saved", agentType: "Explore", parent: B("aw1")}, t0 + 2 * 3600000, h => times(18, i => h.call(work(i))));
    helper(proj, sid, B("ar1"), {description: "Code review of the export button", parent: B("aw1")}, t0 + 3 * 3600000, r => times(30, i => r.call(work(i))));
  });
  return projects;
}
