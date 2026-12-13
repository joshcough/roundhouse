// tools/call-hash.mjs: one tool call's identity, shared by the hook (tools/bridge-hook.mjs) and the bridge (bridge/server.mjs),
// so a card's grant is computed by the bridge from the very input the person is shown, never taken on the asker's word.
import crypto from "node:crypto";

export const stable = v => Array.isArray(v) ? "[" + v.map(stable).join(",") + "]" : v && typeof v === "object" ? "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}" : JSON.stringify(v);
// The grant hash. rtk's PreToolUse hook rewrites `git x` to `rtk git x` through updatedInput, so PermissionDenied (after
// the rewrite) and the retry's PreToolUse (before it) see different commands: hash without that prefix.
export const inputHash = input => { const i = input && typeof input === "object" && !Array.isArray(input) ? {...input} : {}; if (typeof i.command === "string") i.command = i.command.replace(/^\s*rtk\s+/, ""); return crypto.createHash("sha256").update(stable(i)).digest("hex"); };
// What a card shows of the call: the command, path, URL or pattern, else the input as JSON, else the tool's name.
export function summaryOf(tool, input) {
  const i = input && typeof input === "object" ? input : {};
  return String(i.command || i.file_path || i.path || i.url || i.pattern || (Object.keys(i).length ? JSON.stringify(i) : tool));
}
// What a card that GRANTS shows (the bridge's blocked cards): the summary, plus every other field the hash covers that the
// summary leaves out (a Write's content, a sandbox flag, a decoy beside the real field), each clipped with its size, so
// nothing granted is unseen (security review: the hash covers all fields, the summary one).
const QUIET = new Set(["description", "timeout"]);
export function grantShown(tool, input) {
  const i = input && typeof input === "object" ? input : {}, head = summaryOf(tool, i);
  const lead = ["command", "file_path", "path", "url", "pattern"].find(k => i[k]);
  if (!lead) return head;
  const rest = Object.keys(i).filter(k => k !== lead && !QUIET.has(k)).sort().map(k => { const v = typeof i[k] === "string" ? i[k] : JSON.stringify(i[k]); return `${k}=${String(v).replace(/\s+/g, " ").slice(0, 80)}${String(v).length > 80 ? ` (${String(v).length} chars)` : ""}`; });
  return rest.length ? head + " [also: " + rest.join("; ") + "]" : head;
}
