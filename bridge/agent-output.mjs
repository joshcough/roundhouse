// bridge/agent-output.mjs — Show output on an agent's Work row (story #306): what the agent said and which tools it
// used lately, read from its own transcript only when he asks (GET /v1/agents/<id>/output), never stored.
//
// What is read: the last 64 KB of <config dir>/projects/<project>/<session>/subagents/agent-<id>.jsonl (agents.mjs
// agentTranscriptFile). Its first line is dropped when the read starts mid-file (a cut line), and a line that is not
// JSON is skipped. What is served: the last OUTPUT_ITEMS items, each the agent's own words (its first 200 characters)
// or a tool it called, by name, with a short summary: a file's path, a command's first line (masked by
// tools/job-label.mjs jobCommand), a search's pattern, a helper's description. Never a tool's result, a file's
// contents or a command's output; never its thinking. Every string goes through redactOutput: the masks of
// bridge/redact.mjs plus KEY=value pairs and long hex or base64 runs, a second guard after the agent's own care.
import fs from "node:fs";
import os from "node:os";
import {redactSecrets, REDACTED} from "./redact.mjs";
import {jobCommand} from "../tools/job-label.mjs";

export const OUTPUT_READ_BYTES = 64 * 1024;
export const OUTPUT_ITEMS = 8;
export const OUTPUT_TEXT_MAX = 200;
export const OUTPUT_FAIL = "Can't read this agent's output.";

// KEY=value, API_TOKEN=value, PASSWORD="value": a name that ends in (or is) a secret word, any case, then `=` (the
// `"key": "value"` form is redact.mjs's; a bare `key:` in prose is left alone)
const NAMED = /\b([A-Za-z0-9_.-]*(?:key|token|secret|passw(?:or)?d|passwd|pwd|pass|auth|credentials?|cookie)s?["']?\s*=\s*["']?)(?!\[redacted\])([^\s"'&,;}<>]{3,})/gi;
const HEX = /\b[A-Fa-f0-9]{32,}\b/g;
const B64 = /[A-Za-z0-9+/_=-]{32,}/g;
// a long run that reads like a key: upper, lower and digits together in one stretch with no path separator in it
const keyLike = m => m.split("/").some(s => s.length >= 24 && /[A-Z]/.test(s) && /[a-z]/.test(s) && /\d/.test(s));

// The text with its secrets masked (story #306's redactor).
export function redactOutput(text) {
  let s = redactSecrets(String(text == null ? "" : text));
  s = s.replace(NAMED, "$1" + REDACTED);
  s = s.replace(HEX, REDACTED);
  s = s.replace(B64, m => keyLike(m) ? REDACTED : m);
  return s;
}

const clip = (s, n) => { const t = String(s || "").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
const home = os.homedir();
const tidyPath = p => { const s = String(p || ""); return home && home.length > 1 && s.startsWith(home + "/") ? "~" + s.slice(home.length) : s; };

// A tool call's short summary, never its result: a file path, a command's first line (masked), a pattern, a helper's
// description. "" when it has none worth saying.
export function toolSummary(name, input) {
  const i = input && typeof input === "object" ? input : {};
  const s = v => typeof v === "string" ? redactOutput(v) : ""; // masked before any cut: a cut secret could be too short to be found
  switch (String(name || "")) {
    case "Read": case "Edit": case "Write": case "MultiEdit": case "NotebookEdit": case "NotebookRead":
      return clip(tidyPath(s(i.file_path) || s(i.notebook_path) || s(i.path)), 160);
    case "Bash": case "BashOutput":
      return clip(jobCommand(s(i.command)), 120);
    case "Grep": return clip(s(i.pattern) + (s(i.path) ? " in " + tidyPath(s(i.path)) : ""), 120);
    case "Glob": return clip(s(i.pattern), 120);
    case "Agent": case "Task": return clip(s(i.description), 120);
    case "WebFetch": { let u = ""; try { const x = new URL(s(i.url)); u = x.origin + x.pathname; } catch {} return clip(u, 120); }
    case "WebSearch": return clip(s(i.query), 120);
    case "Skill": return clip(s(i.skill), 80);
    default: return "";
  }
}

// The items of a transcript's tail (a string of JSON lines, `cut`: it starts mid-file). Answers {items, lines, parsed}:
// lines, the whole lines seen; parsed, how many were JSON.
export function outputItems(text, cut = false, max = OUTPUT_ITEMS) {
  let lines = String(text || "").split("\n");
  if (cut) lines = lines.slice(1);
  lines = lines.filter(l => l.trim());
  const items = [];
  let parsed = 0;
  for (const l of lines) {
    let j; try { j = JSON.parse(l); } catch { continue; }
    parsed++;
    if (!j || j.type !== "assistant" || !j.message || !Array.isArray(j.message.content)) continue;
    const at = Date.parse(j.timestamp) || 0;
    for (const c of j.message.content) {
      if (!c || typeof c !== "object") continue;
      if (c.type === "text" && typeof c.text === "string" && c.text.trim()) items.push({kind: "text", text: clip(redactOutput(c.text), OUTPUT_TEXT_MAX), at});
      else if (c.type === "tool_use" && typeof c.name === "string") items.push({kind: "tool", tool: clip(c.name, 60), text: toolSummary(c.name, c.input), at});
    }
  }
  return {items: items.slice(-max), lines: lines.length, parsed};
}

// One agent's latest output, read now: {items, at} (at: the transcript's last change), or null when it cannot be read
// (no file, an unreadable one, or nothing in its tail parses).
export function agentOutput(file) {
  if (!file) return null;
  let fd;
  try {
    fd = fs.openSync(file, "r");
    const st = fs.fstatSync(fd), n = Math.min(st.size, OUTPUT_READ_BYTES), buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, st.size - n);
    const r = outputItems(buf.toString("utf8"), st.size > n);
    if (r.lines && !r.parsed) return null; // garbage, not a transcript
    return {items: r.items, at: st.mtimeMs};
  } catch { return null; } finally { if (fd != null) try { fs.closeSync(fd); } catch {} }
}
