// bridge/macconfirm.mjs: approvals from the web board with a native Mac confirmation (--mac-confirm / BRIDGE_MAC_CONFIRM=1,
// off by default). For a Mac with no tailnet decision listener: permission and blocked cards become decidable, the
// board shows Allow / Deny, and an Allow from the board counts only after the BRIDGE ITSELF shows a macOS dialog and the user
// clicks Allow in it. The board's key is readable by any process on this Mac (Claude included), so the board alone must
// never approve: the dialog is the gate. Its words are built here from the stored card, never from the request, and
// reach AppleScript only as `on run argv` arguments (never spliced into the script), so no text can inject code.

import {spawn} from "node:child_process";
import {cardText} from "./cardtext.mjs";
import {onText} from "./whole-text.mjs";

export const CONFIRM_TIMEOUT_S = 60;
export const CONFIRM_TITLE = "Claude bridge: allow this?";
export const CONFIRMS_PER_MIN = 6; // dialogs a minute at most (one at a time besides): a page or a local process cannot pester him

// The on/off reading: --mac-confirm, else BRIDGE_MAC_CONFIRM 1/on/true/yes. Anything else (unset, a typo) is off.
export function macConfirmSetting(hasFlag, envValue) {
  if (hasFlag) return true;
  return ["1", "on", "true", "yes"].includes(String(envValue == null ? "" : envValue).trim().toLowerCase());
}

// Printable, one paragraph per field, bounded: control characters (but newlines) become spaces.
const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u2028\u2029]/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, n);

// The dialog's words, from the stored card only.
export function confirmText(a) {
  // one line each (a newline in a command or a label must not fake a paragraph of the bridge's), and a long command shows
  // its head and its tail with the cut counted, never a clean-looking head alone (security review)
  const flat = (v, n) => clean(String(v == null ? "" : v).replace(/\s+/g, " "), n), full = String(a.summary == null ? "" : a.summary).replace(/\s+/g, " ").trim();
  const tool = flat(a.tool, 80) || "a tool", {what: w, command, reason} = cardText(a, 300), why = flat(reason, 200);
  const words = flat(w, 300), cmd = flat(command, 400);
  const label = flat(a.worker, 80).replace(/["\u201c\u201d]/g, "'");
  const where = [a.repo ? "repo " + clean(a.repo, 120) : "", a.agent_type ? "agent " + clean(a.agent_type, 80) : ""].filter(Boolean).join(", ");
  return [
    (a.kind === "blocked" && a.waits ? "Auto mode refused worker \"" + (label || flat(a.agent_type, 80) || "a worker") + "\". Let it retry this once?" : a.kind === "blocked" ? "Auto mode blocked this. Allow it once?" : tool === "ExitPlanMode" ? "Claude asks you to approve its plan." : "Claude asks to use " + tool + "."),
    words,
    cmd ? tool + ": " + cmd : tool,
    why ? "Blocked because: " + why : "",
    where,
    "Allow only if you just clicked Allow on the board yourself.",
  ].filter(Boolean).join("\n\n");
}

// osascript's answer: Allow only for exit 0, "button returned:Allow" and no give-up. Everything else (Deny, the cancel
// error -128, the 60 s give-up, a crash, no GUI) is a deny.
export function dialogAllowed(code, stdout) {
  const out = String(stdout || "");
  return code === 0 && /button returned:Allow(?:,|\s*$)/.test(out) && !/gave up:true/.test(out);
}

// The script takes its text and title as arguments: nothing from the card is ever part of the AppleScript source.
export const DIALOG_SCRIPT = [
  "on run argv",
  "activate",
  `display dialog (item 1 of argv) with title (item 2 of argv) buttons {"Deny", "Allow"} default button "Deny" cancel button "Deny" giving up after ${CONFIRM_TIMEOUT_S} with icon caution`,
  "end run",
];

// Shows the dialog and answers true only for his Allow. `runner` (BRIDGE_MAC_CONFIRM_RUNNER, tests only) is a .mjs run
// with node and the same two arguments, printing what osascript would.
export function runConfirm(text, {runner = "", title = CONFIRM_TITLE, timeoutMs = (CONFIRM_TIMEOUT_S + 15) * 1000} = {}) {
  return new Promise(resolve => {
    const args = runner && /\.m?js$/.test(runner) ? [process.execPath, [runner, text, title]] : ["osascript", [...DIALOG_SCRIPT.flatMap(l => ["-e", l]), text, title]];
    let out = "", done = false;
    const finish = v => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    let child;
    try { child = spawn(args[0], args[1], {stdio: ["ignore", "pipe", "ignore"]}); } catch { return resolve(false); }
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(false); }, timeoutMs);
    onText(child.stdout, s => { out += s; });
    child.on("error", () => finish(false));
    child.on("close", code => finish(dialogAllowed(code, out)));
  });
}

// The board's decision body: {decision: "allow" | "deny"} and nothing else is read; any other value is refused (400),
// never read as a deny, so a malformed page never decides by accident.
export function boardDecision(contentType, raw) {
  if (!/^application\/json\s*(;|$)/i.test(String(contentType || "").trim())) return {error: [415, "the board sends application/json"]};
  let b; try { b = JSON.parse(raw); } catch { return {error: [400, "bad JSON"]}; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return {error: [400, "bad JSON"]};
  if (b.decision !== "allow" && b.decision !== "deny") return {error: [400, "a decision is {decision: \"allow\"} or {decision: \"deny\"}"]};
  return {decision: b.decision};
}

// The phone-relay pairing dialog (bridge/phonerelay.mjs): a text field where he types the code his phone shows. The text
// and title reach AppleScript only as arguments. Answers the typed text for his Pair, else null (Cancel, the give-up,
// a crash, no GUI). `runner`: the tests' stand-in, as runConfirm's.
export const CODE_TIMEOUT_S = 120;
// The bridge runs as a launch agent, so osascript is a background-only process and AppleScript's plain `activate` is
// refused by macOS's cooperative activation: the dialog opened behind the front app with no key window, no cursor in the
// field, and typing went elsewhere (to-do #302). Making osascript an accessory app and activating it ignoring other apps
// brings the dialog to the front with the field focused; tried from a launchd job on macOS 26 (front app became osascript).
export const CODE_SCRIPT = [
  'use framework "AppKit"',
  "use scripting additions",
  "on run argv",
  "set nsApp to current application's NSApplication's sharedApplication()",
  "nsApp's setActivationPolicy:1", // NSApplicationActivationPolicyAccessory: may own a key window, no Dock icon
  "nsApp's activateIgnoringOtherApps:true",
  `display dialog (item 1 of argv) with title (item 2 of argv) default answer "" buttons {"Cancel", "Pair"} default button "Pair" cancel button "Cancel" giving up after ${CODE_TIMEOUT_S} with icon caution`,
  "end run",
];
export function codeEntered(code, stdout) {
  const m = /^button returned:Pair, text returned:([^\n]*), gave up:false\s*$/.exec(String(stdout || ""));
  return code === 0 && m ? m[1] : null;
}
export function runCodeEntry(text, title, {runner = "", timeoutMs = (CODE_TIMEOUT_S + 15) * 1000} = {}) {
  return new Promise(resolve => {
    const args = runner && /\.m?js$/.test(runner) ? [process.execPath, [runner, text, title]] : ["osascript", [...CODE_SCRIPT.flatMap(l => ["-e", l]), text, title]];
    let out = "", done = false, child;
    const finish = v => { if (!done) { done = true; clearTimeout(timer); resolve(v); } };
    try { child = spawn(args[0], args[1], {stdio: ["ignore", "pipe", "ignore"]}); } catch { return resolve(null); }
    const timer = setTimeout(() => { try { child.kill("SIGKILL"); } catch {} finish(null); }, timeoutMs);
    onText(child.stdout, s => { out += s; });
    child.on("error", () => finish(null));
    child.on("close", code => finish(codeEntered(code, out)));
  });
}
