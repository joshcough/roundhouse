// tests/helpers/bridge-proc.mjs — start a throwaway bridge for a test and wait until it is really up.
// The copies this replaces waited 8-10 s for the banner and then went on regardless: on a loaded runner (a full suite
// next to busy cores) a bridge can take longer than that to print it, and the test then sent its first request to a
// port nobody held yet (ECONNREFUSED) or, if the port had meanwhile been taken by another program's server, to that
// server ("404 no such row" from a bridge with other rows). Here the wait is on the banner itself (printed only after
// the listen succeeded) with a generous cap; a bridge that exits first fails the test with its output, and one that
// lost its port (EADDRINUSE: a program outside testPort()'s locks held it) is started again on a fresh port.
// Each bridge runs in its own process group, killed at the test's end (and at exit), so its children go with it.
import {spawn} from "node:child_process";
import {testPort} from "./port.mjs";

export const RUN_BRIDGE = new URL("./run-bridge.mjs", import.meta.url).pathname;
export const RUN_BRIDGE_PROFILE = new URL("./run-bridge-profile.mjs", import.meta.url).pathname;
const live = new Set();
const killGroup = c => { try { process.kill(-c.pid, "SIGKILL"); } catch { /* gone */ } try { c.kill("SIGKILL"); } catch { /* gone */ } };
process.on("exit", () => { for (const c of live) killGroup(c); });

// stopProc(child): SIGKILL it (its process group too, when it has one) and resolve once it has exited. A test that
// removes the bridge's folder must await this first: node runs t.after hooks in the order they were added, so a folder
// removal added before the bridge's kill ran while the bridge was still writing there (its 100-150 ms pollers make
// jobs/state again faster than rmSync's retries clear it), and failed with ENOTEMPTY (CI, to-do #500).
export function stopProc(c) {
  if (!c || c.exitCode !== null || c.signalCode !== null) return Promise.resolve();
  const gone = new Promise(r => c.once("exit", r));
  killGroup(c);
  return gone;
}

// startBridgeProc(t, {script, args(port) | args, env(port) | env, ready, ms}) → {child, port, out(), kill()}
// args/env may be functions of the port (for a flag or setting that names it). ready: what stdout must show besides
// the banner (e.g. /decisions:/). t may be null; then the caller kills it.
export async function startBridgeProc(t, {script = RUN_BRIDGE, args = [], env = {}, ready = null, ms = 60000, tries = 5} = {}) {
  for (let attempt = 1; ; attempt++) {
    const port = testPort();
    const a = typeof args === "function" ? args(port) : args, e = typeof env === "function" ? env(port) : env;
    const child = spawn(process.execPath, [script, "--port", String(port), ...a], {env: {...process.env, ...e}, stdio: ["ignore", "pipe", "pipe"], detached: true});
    live.add(child); child.once("exit", () => live.delete(child));
    const kill = () => killGroup(child);
    if (t) t.after(kill);
    let out = "";
    const up = await new Promise(resolve => {
      const check = () => { if (/jobs:/.test(out) && (!ready || ready.test(out))) done(true); };
      const timer = setTimeout(() => done(false), ms);
      const done = v => { clearTimeout(timer); child.stdout.off("data", onOut); child.off("exit", onExit); resolve(v); };
      const onOut = d => { out += d; check(); };
      const onExit = () => setImmediate(() => done(false)); // let the last output in first
      child.stdout.on("data", onOut); child.stderr.on("data", d => { out += d; });
      child.on("exit", onExit);
    });
    child.stdout.on("data", d => { out += d; });
    // The test's own requests keep it running while it uses the bridge; the bridge itself does not, so a test file whose
    // after hook never ran (an earlier hook threw) still exits, and its exit handler takes the bridge's group with it.
    // (A bridge left running held its port with the port's lock file gone: the next test given that port talked to it.)
    if (up) { child.unref(); child.stdout.unref?.(); child.stderr.unref?.(); return {child, port, out: () => out, kill}; }
    kill();
    if (/EADDRINUSE/.test(out) && attempt < tries) continue;
    throw new Error(`bridge on ${port} did not start within ${ms} ms (exit ${child.exitCode ?? child.signalCode ?? "none"}):\n${out}`);
  }
}

// For a test that spawns its bridge itself: wait until its banner is out (out() is the test's own collected output),
// with the same generous cap; a bridge that exits first, or never prints it, fails the test with its output.
export const BRIDGE_START_MS = 60000;
export async function bridgeUp(child, out, {ready = null, ms = BRIDGE_START_MS} = {}) {
  const end = Date.now() + ms;
  for (;;) {
    if (/jobs:/.test(out()) && (!ready || ready.test(out()))) return;
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`bridge exited (${child.exitCode ?? child.signalCode}) before it was up:\n${out()}`);
    if (Date.now() > end) throw new Error(`bridge was not up within ${ms} ms:\n${out()}`);
    await new Promise(r => setTimeout(r, 25));
  }
}

// For a bridge started with its output ignored: wait until GET <base>/health answers ok, with the same cap.
export async function healthUp(base, ms = BRIDGE_START_MS) {
  const end = Date.now() + ms;
  for (;;) {
    try { if ((await fetch(base + "/health")).ok) return; } catch { /* not listening yet */ }
    if (Date.now() > end) throw new Error(`no bridge answered ${base}/health within ${ms} ms`);
    await new Promise(r => setTimeout(r, 50));
  }
}
