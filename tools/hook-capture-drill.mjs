#!/usr/bin/env node
// tools/hook-capture-drill.mjs (work-ready plan A0): what Claude Code really sends a hook for AskUserQuestion and
// ExitPlanMode, uncut. Standalone: it never talks to the bridge and never reads or writes ~/.claude.
//
//   node tools/hook-capture-drill.mjs --setup DIR          make DIR, write DIR/.claude/settings.json (this script as the
//                                                         only hook, for PreToolUse, PermissionRequest, PostToolUse), print
//                                                         the drill's commands (A0a headless, A0b interactive)
//   node tools/hook-capture-drill.mjs --hook --dir DIR     the hook itself: writes the whole stdin JSON to
//                                                         DIR/<n>-<event>-<tool>.json; answers from DIR/reply.json when
//                                                         that file names this event and tool, else prints nothing
//
// reply.json: {"event": "PreToolUse", "tool": "AskUserQuestion", "sleep": 0, "output": {<the hook's JSON answer>}}
// ("sleep" in seconds, for A0b's "is the terminal prompt up while a hook waits" look). One reply per run: change the file
// between runs. DIR must not be under a folder the bridge hook serves (~/work, its root when no hook.json names another): the setup refuses it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const argv = process.argv.slice(2);
const flag = name => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const SELF = fileURLToPath(import.meta.url);
const tilde = p => String(p).startsWith("~/") ? path.join(os.homedir(), String(p).slice(2)) : String(p);

if (argv.includes("--hook")) {
  // Never fails Claude Code: any error is exit 0 with no output.
  try {
    const dir = path.resolve(tilde(flag("--dir") || process.env.DRILL_DIR || ""));
    const raw = fs.readFileSync(0, "utf8");
    let ev = {}; try { ev = JSON.parse(raw); } catch {}
    const word = s => String(s || "none").replace(/[^\w-]/g, "").slice(0, 40) || "none";
    const n = fs.readdirSync(dir).filter(f => /^\d{3}-/.test(f)).length + 1;
    fs.writeFileSync(path.join(dir, `${String(n).padStart(3, "0")}-${word(ev.hook_event_name)}-${word(ev.tool_name)}.json`), raw.trim() ? JSON.stringify(ev, null, 1) + "\n" : "");
    let reply = null; try { reply = JSON.parse(fs.readFileSync(path.join(dir, "reply.json"), "utf8")); } catch {}
    if (reply && reply.event === ev.hook_event_name && (!reply.tool || reply.tool === ev.tool_name) && reply.output) {
      const s = Math.min(120, Math.max(0, +reply.sleep || 0));
      if (s) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, s * 1000);
      fs.writeSync(1, JSON.stringify(reply.output));
      fs.appendFileSync(path.join(dir, "replies.log"), JSON.stringify({t: Date.now(), event: ev.hook_event_name, tool: ev.tool_name, output: reply.output}) + "\n");
    }
  } catch {}
  process.exit(0);
}

const setup = flag("--setup");
if (!setup) { console.error("usage: hook-capture-drill.mjs --setup DIR   |   --hook --dir DIR"); process.exit(2); }
const DIR = path.resolve(tilde(setup));
const HOOK_TREE = path.join(os.homedir(), "work"); // the bridge hook's root when no hook.json names another
if (DIR === HOOK_TREE || DIR.startsWith(HOOK_TREE + path.sep)) { console.error(`hook-capture-drill: ${DIR} is under ${HOOK_TREE}, which the bridge hook serves; pick a scratch folder`); process.exit(2); }
fs.mkdirSync(path.join(DIR, ".claude"), {recursive: true});
const command = `node ${JSON.stringify(SELF)} --hook --dir ${JSON.stringify(DIR)}`;
const entry = timeout => [{matcher: "*", hooks: [{type: "command", command, timeout}]}];
const settings = {hooks: {PreToolUse: entry(60), PermissionRequest: entry(60), PostToolUse: entry(10)}};
fs.writeFileSync(path.join(DIR, ".claude", "settings.json"), JSON.stringify(settings, null, 2) + "\n");
const S = JSON.stringify(path.join(DIR, ".claude", "settings.json"));
const child = (prompt, extra = "") => `cd ${JSON.stringify(DIR)} && NR_BRIDGE_CHILD=1 claude -p ${JSON.stringify(prompt)} --model haiku --tools "AskUserQuestion,ExitPlanMode,Read" --restricted --settings ${S} --strict-mcp-config --no-session-persistence --output-format stream-json --verbose${extra} </dev/null > run-$(date +%s).jsonl`;
const ask = "Use the AskUserQuestion tool to ask me one question, header \"Colour\", question \"Which colour?\", two options \"red\" and \"blue\". Then tell me the answer you got, word for word.";
const allow = {event: "PreToolUse", tool: "AskUserQuestion", output: {hookSpecificOutput: {hookEventName: "PreToolUse", permissionDecision: "allow", updatedInput: {questions: [{question: "Which colour?", header: "Colour", multiSelect: false, options: [{label: "red", description: "red"}, {label: "blue", description: "blue"}]}], answers: {"Which colour?": "blue"}}}}};
console.log(`# wrote ${path.join(DIR, ".claude", "settings.json")} (this script is its only hook)
#
# A0a, headless (a builder may run these alone: --restricted loads no user or project settings but this file, so no other
# hook, plugin or MCP server runs; NR_BRIDGE_CHILD keeps the bridge's hook out even if one did). Kill each after 120 s.
#   1. ${child(ask)}
#   2. write ${path.join(DIR, "reply.json")}:
#      ${JSON.stringify(allow)}
#      then run line 1 again, and delete reply.json after
#   3. ${child("Write a two-line plan for adding a README to this folder, then leave plan mode with ExitPlanMode.", " --permission-mode plan")}
#
# A0b, interactive (a person at a terminal; about 10 minutes):
#   1. cd ${JSON.stringify(DIR)} && claude        (trust the folder; this project's hook loads beside your own)
#   2. type: ${ask}   - answer it at the terminal; note what you saw
#   3. write reply.json = {"event": "PermissionRequest", "tool": "ExitPlanMode", "sleep": 20, "output": {"hookSpecificOutput": {"hookEventName": "PermissionRequest", "decision": {"behavior": "allow"}}}}
#      then press shift-tab until the status line says plan mode, and type: write a two-line plan for a README, then leave plan mode
#   4. while the hook sleeps 20 s: is the Mac's own approve prompt on screen? After it: which mode does the status line name?
#   5. send back every ${path.join(DIR, "0*.json")} file, replies.log, and the two things seen on screen`);
