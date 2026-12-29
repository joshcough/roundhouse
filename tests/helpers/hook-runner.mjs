// tests/helpers/hook-runner.mjs — runs tools/bridge-hook.mjs as Claude Code would (JSON on stdin, JSON on stdout)
// against a temp ROOT/STATE, with a bridge URL of the test's choosing. Fixtures under tests/fixtures/hooks are
// SYNTHETIC until Phase 0 capture (built from the documented hook input shapes).
import {spawn} from "node:child_process";
import {readFileSync, mkdtempSync, mkdirSync} from "node:fs";
import {tmpdir, homedir} from "node:os";
import path from "node:path";

export const HOOK = new URL("../../tools/bridge-hook.mjs", import.meta.url).pathname;
export const STATUS_HOOK = new URL("../../tools/status-hook.mjs", import.meta.url).pathname;
export function sandbox() {
  const root = mkdtempSync(path.join(tmpdir(), "nr-hook-root-")), state = mkdtempSync(path.join(tmpdir(), "nr-hook-state-"));
  mkdirSync(path.join(root, "guitar-app"), {recursive: true});
  return {root, state};
}
export function fixture(name, sb, over = {}) {
  const raw = readFileSync(new URL("../fixtures/hooks/" + name + ".json", import.meta.url), "utf8").replaceAll("__ROOT__", sb.root);
  return {...JSON.parse(raw), ...over};
}
// process.env without the session's live bridge knobs: TERM_SEEN outranks NR_HOOK_STATE for the cursor (ear-core.mjs
// cursorFile), so a test run from a session whose settings set it once moved the REAL watcher's cursor to a fake row id
// (21 on a bridge whose last row was 13: #12 and #13 never reached the session). A test names its own.
export function liveFree() { const e = {...process.env}; for (const k of ["NR_BRIDGE_CHILD", "TERM_SEEN", "BRIDGE_TERM_SEEN", "NR_HOOK_STATE", "BRIDGE_URL", "BRIDGE_PORT", "BRIDGE_TOKEN"]) delete e[k]; return e; }
// The hook never grants a permission on the user's behalf: its only "allow" is the user's own one-time grant (W.grant in
// tools/bridge-hook.mjs), and it never rewrites a tool's input. noSelfAllow is checked on every run of the hook in every
// test, so a new allow anywhere fails the test that reaches it (tests/hook-no-allow.test.mjs has the source check).
export const GRANT_REASON = /^(?:The user allowed exactly this call on the iPad|.+ allowed exactly this call in .+) \(one time\)\.$/;
export function noSelfAllow(out) {
  const o = out && typeof out === "object" ? out.hookSpecificOutput : null;
  if (!o) return null;
  if (o.updatedInput !== undefined) return "the hook rewrote a tool's input (updatedInput): " + JSON.stringify(o);
  if (o.permissionDecision === "allow" && !GRANT_REASON.test(String(o.permissionDecisionReason || ""))) return "the hook allowed a call on its own: " + JSON.stringify(o);
  if (o.decision && o.decision.updatedInput !== undefined) return "the hook rewrote a tool's input: " + JSON.stringify(o);
  return null;
}
// A request to a healthy test bridge is never given up because the Mac is busy (NR_HOOK_NET_MS): the hook's own caps, some
// only 500 ms, lost a post in a nightly run (to-do #3626). A test of the caps themselves passes NR_HOOK_NET_MS: "".
const NET_MS = "30000";
// run(script, stdin (object or raw string), env) → {code, out, err}
export function run(input, env = {}, script = HOOK) {
  return new Promise((resolve, reject) => {
    const base = liveFree();
    const child = spawn(process.execPath, [script], {env: {...base, NR_HOOK_NET_MS: NET_MS, ...env}, stdio: ["pipe", "pipe", "pipe"]});
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { err += d; });
    child.on("close", code => {
      const json = out ? JSON.parse(out) : null, bad = script === HOOK ? noSelfAllow(json) : null;
      if (bad) reject(new Error(bad)); else resolve({code, out, err, json});
    });
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}
// the sandbox's folders and the apps they belong to (hook.json `apps`, here by the env knob so no hook.json is needed)
export const HOOK_APPS = JSON.stringify({"guitar-app": "guitar", "chat-app": "chat"});
// the watcher's command as the hook words it with no hook.json `watch`: the term-watch.sh beside the hook
export const WATCH_CMD = "zsh " + new URL("../../tools/term-watch.sh", import.meta.url).pathname.replace(homedir() + "/", "~/");
export const hookEnv = (sb, extra = {}) => ({NR_HOOK_APPS: HOOK_APPS, NR_HOOK_ROOT: sb.root, NR_HOOK_STATE: sb.state, BRIDGE_URL: "http://127.0.0.1:9", NR_HOOK_CLI: "/nonexistent", ...extra});
