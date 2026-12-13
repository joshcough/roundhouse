// tests/helpers/hook-runner.mjs — runs tools/bridge-hook.mjs as Claude Code would (JSON on stdin, JSON on stdout)
// against a temp ROOT/STATE, with a bridge URL of the test's choosing. Fixtures under tests/fixtures/hooks are
// SYNTHETIC until Phase 0 capture (built from the documented hook input shapes).
import {spawn} from "node:child_process";
import {readFileSync, mkdtempSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";

export const HOOK = new URL("../../tools/bridge-hook.mjs", import.meta.url).pathname;
export const STATUS_HOOK = new URL("../../tools/status-hook.mjs", import.meta.url).pathname;
export function sandbox() {
  const root = mkdtempSync(path.join(tmpdir(), "nr-hook-root-")), state = mkdtempSync(path.join(tmpdir(), "nr-hook-state-"));
  mkdirSync(path.join(root, "night-roll-guitar"), {recursive: true});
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
// run(script, stdin (object or raw string), env) → {code, out, err}
export function run(input, env = {}, script = HOOK) {
  return new Promise(resolve => {
    const base = liveFree();
    const child = spawn(process.execPath, [script], {env: {...base, ...env}, stdio: ["pipe", "pipe", "pipe"]});
    let out = "", err = "";
    child.stdout.on("data", d => { out += d; }); child.stderr.on("data", d => { err += d; });
    child.on("close", code => resolve({code, out, err, json: out ? JSON.parse(out) : null}));
    child.stdin.end(typeof input === "string" ? input : JSON.stringify(input));
  });
}
export const hookEnv = (sb, extra = {}) => ({NR_HOOK_ROOT: sb.root, NR_HOOK_STATE: sb.state, BRIDGE_URL: "http://127.0.0.1:9", NR_HOOK_CLI: "/nonexistent", ...extra});
