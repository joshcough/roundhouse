// tools/hook-entries.mjs: the Claude Code settings entries that run tools/bridge-hook.mjs, and their removal. Shared by
// tools/hook-install.mjs and tools/install-agent-console.mjs, so both write the same entries. Pure: no file is read here.
import path from "node:path";
import { fileURLToPath } from "node:url";

export const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "bridge-hook.mjs");
export const OURS = /bridge-hook\.mjs/;

// The same events, matchers and timeouts the home Mac registers (PermissionRequest waits up to 10 min for a card; so does
// PermissionDenied for a worker's refusal card, which its --retry-cards flag turns on: an entry without it keeps 10 s).
export const EVENTS = [["SessionStart", null, 5], ["PreToolUse", "*", 5], ["PermissionRequest", "*", 660], ["PermissionDenied", null, 660, " --retry-cards"], ["PostToolUse", "*", 5],
  ["UserPromptSubmit", null, 5], ["SubagentStart", null, 5], ["SubagentStop", null, 5], ["SessionEnd", null, 5], ["PostToolUseFailure", "Agent|Task", 5], ["Stop", null, 5]];

export const hookCommand = (hook = HOOK) => `node "${hook}"`;

// {hooks: {Event: [group]}} for a profile. Question cards (A2): the generic profile gets a second PreToolUse entry for
// AskUserQuestion that waits up to 30 min for the answer from the chat (timeout 31 min, so the hook's own deadline always
// comes first). Home keeps refusing questions, so it gets none.
export function hookBlock(profile, hook = HOOK) {
  const command = hookCommand(hook);
  const block = {hooks: Object.fromEntries(EVENTS.map(([ev, matcher, timeout, arg = ""]) => [ev, [{...(matcher ? {matcher} : {}), hooks: [{type: "command", command: command + arg, timeout}]}]]))};
  if (profile === "generic") block.hooks.PreToolUse.push({matcher: "AskUserQuestion", hooks: [{type: "command", command: command + " --wait", timeout: 1860}]});
  return block;
}

// A copy of settings without the hook entries whose command matches `mine` (default: any bridge-hook.mjs); a group or
// event left empty by that goes too, and "hooks" itself when it ends up empty.
export function strip(json, mine = h => OURS.test(String(h.command || ""))) {
  const out = JSON.parse(JSON.stringify(json)); let removed = 0;
  if (!out.hooks || typeof out.hooks !== "object") return {out, removed};
  for (const ev of Object.keys(out.hooks)) {
    if (!Array.isArray(out.hooks[ev])) continue;
    out.hooks[ev] = out.hooks[ev].map(g => {
      if (!g || !Array.isArray(g.hooks)) return g;
      const keep = g.hooks.filter(h => !(h && mine(h)));
      removed += g.hooks.length - keep.length;
      return keep.length === g.hooks.length ? g : keep.length ? {...g, hooks: keep} : null;
    }).filter(g => g !== null);
    if (!out.hooks[ev].length) delete out.hooks[ev];
  }
  if (!Object.keys(out.hooks).length) delete out.hooks;
  return {out, removed};
}
