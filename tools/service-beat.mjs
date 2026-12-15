// tools/service-beat.mjs: one call for a scheduled job to say "a pass ended" to the bridge's Watchers (bridge/watchers.mjs,
// to-do #480), as `<bridge CLI> --service-beat <id> --label <words> --every <seconds> [--error <text>]`. Used at the end of
// a pass by tools/ci-watch.mjs, tools/todo-sources-poll.mjs and tools/live-merge.mjs (tools/swift-nightly.sh calls the CLI
// itself). A beat never breaks the job: it runs with no shell, waits at most 15 s, and answers false instead of throwing.
import {spawnSync} from "node:child_process";

export const BEAT_TIMEOUT_MS = 15000;

// The CLI words for one beat (the tests compare them).
// checked, found, actions (to-do #710): what the pass looked at, found and did, for the watcher's card on the board.
export function beatArgs({id, label, everySec, error, checked, found, actions}) {
  const one = s => String(s).replace(/\s+/g, " ").trim().slice(0, 200);
  return ["--service-beat", id, "--label", label, ...(everySec ? ["--every", String(Math.round(everySec))] : []), ...(error ? ["--error=" + one(error)] : []),
    ...(checked ? ["--checked=" + one(checked)] : []), ...(found ? ["--found=" + one(found)] : []), ...(Array.isArray(actions) && actions.length ? ["--actions-json=" + JSON.stringify(actions.slice(0, 40))] : [])];
}

// bridge: the CLI as an argv prefix (["node", "/path/tools/bridge.mjs"], or a test's fake). Answers true when it took it.
export function serviceBeat(bridge, fields) {
  try {
    const r = spawnSync(bridge[0], [...bridge.slice(1), ...beatArgs(fields)], {encoding: "utf8", timeout: BEAT_TIMEOUT_MS});
    return r.status === 0;
  } catch { return false; }
}
