// bridge/note-repeat.mjs — one note per finished worker (issue #484). The bridge sends its own "Finished: <label>." note for a
// clean report (bridge/reports.mjs reportNote); a coordinator note right after it about the same worker made two notes
// for one finish. The CLI (--say, --done, --agent-done) asks this before sending and prints a warning, never a refusal:
// the coordinator may still add the one line the bridge's note missed. Pure: the notes, agents and to-dos are passed in
// (GET /v1/inbox, /v1/agents, /v1/todos), so the bridge itself stays thin.
import {reportLabel} from "./reports.mjs";

export const REPEAT_WINDOW_MS = 2 * 60 * 1000;
const s = v => String(v == null ? "" : v);
const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The words a note names an agent's change by: its PR/MR URL, "PR #12", "pull/12", "repo#12", and its branch.
export function changeMarks(a) {
  const res = (a && a.result) || {}, out = [];
  const ch = s(res.change).trim();
  const num = (/(?:#|!|\/pull\/|\/merge_requests\/)(\d+)\b/.exec(ch) || [])[1];
  if (/^https?:\/\//i.test(ch)) out.push(new RegExp(esc(ch.replace(/[?#].*$/, "").replace(/\/+$/, "")), "i"));
  if (num) {
    const repo = (/([\w.-]+)(?:#|!)\d+\b/.exec(ch) || /[\w.-]+\/([\w.-]+)\/(?:-\/)?(?:pull|merge_requests)\//.exec(ch) || [])[1];
    out.push(new RegExp(`(?:\\bpull/|\\bmerge_requests/|\\bPR\\s*#?|\\bMR\\s*!?)${num}\\b`, "i"));
    if (repo) out.push(new RegExp(`\\b${esc(repo)}[#!]${num}\\b`, "i"));
  }
  const br = s(res.branch).trim().replace(/^[^:\s]*:/, "");
  if (br.length >= 3 && !/^(main|master|live)$/.test(br)) out.push(new RegExp(`(^|[^\\w/.-])${esc(br)}($|[^\\w/-])`));
  return out;
}

// The bridge's Finished note this note would repeat, or null. text: the note; agent: --agent-done's id; closes: --closes
// rows; notes: inbox notes; agents: agent rows; todos: to-do rows. Answers {note, agent} (agent: the row it names).
export function finishedRepeat({text = "", agent = "", closes = [], notes = [], agents = [], todos = [], now = Date.now()} = {}) {
  const recent = (notes || []).filter(n => n && n.from === "bridge" && /^Finished: /.test(s(n.text)) && now - (+n.t || 0) <= REPEAT_WINDOW_MS && +n.t <= now + 5000);
  if (!recent.length) return null;
  const rows = new Map((todos || []).filter(t => t && t.id != null).map(t => [+t.id, t]));
  const closed = (closes || []).map(Number).filter(n => n > 0);
  for (const n of recent.sort((x, y) => (+y.t || 0) - (+x.t || 0))) {
    for (const a of (agents || []).filter(x => x && x.id && s(n.text).startsWith(`Finished: ${reportLabel(x)}.`))) {
      const ids = [s(a.id), s(a.aka)].filter(Boolean);
      const byAgent = agent && ids.includes(s(agent).trim());
      const byRow = closed.some(id => {
        const t = rows.get(id);
        return (Array.isArray(a.todos) && a.todos.map(Number).includes(id)) || (t && ((t.work && ids.includes(s(t.work.agent))) || (t.from && ids.includes(s(t.from.agent)))));
      });
      const byChange = changeMarks(a).some(re => re.test(s(text)));
      if (byAgent || byRow || byChange) return {note: n, agent: a};
    }
  }
  return null;
}

export function finishedRepeatWarning(hit, now = Date.now()) {
  if (!hit) return "";
  const ago = Math.max(0, Math.round((now - (+hit.note.t || now)) / 1000));
  return `warning: the bridge already sent a Finished note for ${reportLabel(hit.agent)}; send only what it missed (note #${hit.note.id}, ${ago}s ago).`;
}
