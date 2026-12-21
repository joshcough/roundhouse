// tools/rerun-once.mjs: a red check is rerun once per commit before anyone acts on it (to-dos #2094, #2088: a flaky test and
// an apt source that was down each took a working change out of live). Shared by tools/live-merge.mjs and
// tools/merge-queue.mjs, which store the mark this makes under the commit, so it survives a restart and can never loop.
//   mark: {at: <ms>, runs: {"<run id>": <attempt that was red>}, refused?: "<why gh would not rerun>"}
import {isRateLimited} from "./github-limit.mjs";

export const RERUN_START_MS = 10 * 60 * 1000;    // no newer attempt this long after the call: the rerun never started
export const RERUN_END_MS = 3 * 60 * 60 * 1000;  // a rerun that never ends (or cannot be read) stops holding the change
const first = s => String(s || "").split("\n").map(l => l.trim()).filter(Boolean)[0] || "";

// The check's Actions run id, from its link; "" for a check outside Actions, which gh cannot rerun.
export const runIdOf = link => (/\/actions\/runs\/(\d{1,20})(?:[/?#]|$)/.exec(String(link || "")) || [])[1] || "";

// gh(args) -> {ok, out, err}; repoArgs: ["-R", "owner/repo"] or []; runs: the red checks' run ids ([] when one of them has
// none); mark: what save() stored for this commit, or null; save(mark) stores it. Answers one of
//   {state: "wait", why, reran?}   the change stays as it is until a later pass
//   {state: "red", why}            red for good at this commit
//   {state: "limited", err}        GitHub's rate limit: nothing decided
export function rerunOnce({gh, repoArgs = [], runs, mark = null, now, save}) {
  if (mark && mark.refused) return {state: "red", why: `its rerun was refused: ${mark.refused}`};
  if (!mark && !runs.length) return {state: "red", why: "a check outside GitHub Actions, which cannot be rerun"};
  const seen = [];
  for (const id of runs) {
    const r = gh(["run", "view", id, ...repoArgs, "--json", "status,conclusion,attempt"]);
    if (!r.ok && isRateLimited(r.err)) return {state: "limited", err: r.err};
    let j = null; try { j = r.ok ? JSON.parse(r.out) : null; } catch { /* unreadable */ }
    seen.push({id, status: j && j.status || "", conclusion: j && j.conclusion || "", attempt: j && Number.isInteger(j.attempt) ? j.attempt : 0});
  }
  const running = seen.some(x => x.status && x.status !== "completed");
  if (!mark) {
    if (running) return {state: "wait", why: "red; its run is still going, rerun once when it ends"}; // GitHub refuses a rerun before that
    const m = {at: now, runs: Object.fromEntries(seen.map(x => [x.id, x.attempt || 1]))};
    save(m); // before the call: a restart in between must not rerun it again
    for (const id of runs) {
      const r = gh(["run", "rerun", id, ...repoArgs, "--failed"]);
      if (r.ok) continue;
      const refused = first(r.err || r.out).slice(0, 200) || "gh run rerun failed";
      save({...m, refused});
      return {state: "red", why: `its rerun was refused: ${refused}`};
    }
    return {state: "wait", why: "red once; rerunning its failed jobs", reran: true};
  }
  const age = now - mark.at;
  if (!(age < RERUN_END_MS)) return {state: "red", why: "red, and its rerun did not end"};
  if (running || seen.some(x => !x.status)) return {state: "wait", why: "waiting for the rerun to end"};
  if (age < RERUN_START_MS && seen.some(x => mark.runs && mark.runs[x.id] && x.attempt <= mark.runs[x.id])) return {state: "wait", why: "waiting for the rerun to start"};
  if (seen.length && seen.every(x => x.conclusion === "success")) return {state: "wait", why: "the rerun passed; its checks are not updated yet"};
  return {state: "red", why: "red again after one rerun"};
}
