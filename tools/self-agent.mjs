// tools/self-agent.mjs: which Claude agent runs this command (to-do #439), for `--agent-step --self <n>`: the bridge ticks
// that agent's row first and falls back to the worktree (a worker with no worktree had no row to tick). Claude Code gives
// a subagent's Bash no agent id of its own, so it is read from the transcripts: the session's subagents write
// <config>/projects/<project>/<session>/subagents/agent-<id>.jsonl, and the tool call running now is already in its
// file with no result yet. The one agent with such a pending Bash call that runs this tick is this one; none, or two
// (two workers ticking the same step at once), is "" and the worktree decides. An env id, if Claude Code ever sets one,
// wins. Reads only; plain text, no AI.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {configDir} from "./bridge-target.mjs";

const ID_RE = /^[\w.:-]{1,64}$/;
const SESSION_RE = /^[\w-]{8,64}$/;
export const SELF_FRESH_MS = 10 * 60 * 1000; // a transcript written in the last 10 minutes
const TAIL_BYTES = 256 * 1024;

const tickRx = n => new RegExp("--agent-step\\s+(?:--self|\\.)\\s+#?" + n + "(?!\\d)");
// a transcript's tail: the Bash commands it called that have no result yet
export function pendingBash(text) {
  const done = new Set(), calls = [];
  for (const line of String(text || "").split("\n")) {
    if (!line.includes("tool_")) continue;
    let o; try { o = JSON.parse(line); } catch { continue; } // the tail's first line may be cut
    const content = o && o.message && Array.isArray(o.message.content) ? o.message.content : [];
    for (const c of content) {
      if (c && c.type === "tool_result" && c.tool_use_id) done.add(c.tool_use_id);
      if (c && c.type === "tool_use" && c.name === "Bash" && c.input && typeof c.input.command === "string") calls.push({id: c.id, command: c.input.command});
    }
  }
  return calls.filter(c => !done.has(c.id)).map(c => c.command);
}
function tailOf(file, size) {
  const fd = fs.openSync(file, "r");
  try {
    const len = Math.min(size, TAIL_BYTES), buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    return buf.toString("utf8");
  } finally { fs.closeSync(fd); }
}
export function selfAgentId(n, {env = process.env, home = env.HOME || os.homedir(), now = Date.now()} = {}) {
  for (const k of ["CLAUDE_CODE_AGENT_ID", "CLAUDE_AGENT_ID"]) if (ID_RE.test(String(env[k] || ""))) return String(env[k]);
  const session = String(env.CLAUDE_CODE_SESSION_ID || "");
  if (!SESSION_RE.test(session) || !(Number.isInteger(+n) && +n >= 1)) return "";
  const projects = path.join(configDir({env, home}), "projects");
  let dirs; try { dirs = fs.readdirSync(projects); } catch { return ""; }
  const rx = tickRx(+n), hits = new Set();
  for (const d of dirs) {
    const sub = path.join(projects, d, session, "subagents");
    let files; try { files = fs.readdirSync(sub); } catch { continue; }
    for (const f of files) {
      const m = /^agent-([\w.:-]{1,64})\.jsonl$/.exec(f);
      if (!m) continue;
      const file = path.join(sub, f);
      try {
        const st = fs.statSync(file);
        if (!st.isFile() || now - st.mtimeMs > SELF_FRESH_MS) continue;
        if (pendingBash(tailOf(file, st.size)).some(c => rx.test(c.split(/<<-?\s*['"]?\w/)[0]))) hits.add(m[1]); // a heredoc's text is data
      } catch { continue; }
    }
  }
  return hits.size === 1 ? [...hits][0] : "";
}
