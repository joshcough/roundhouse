#!/usr/bin/env node
// tools/watch-plan.mjs: the Plan usage watcher (bridge/watchers.mjs, id "plan"; docs/plans/2026-12-21-usage-watcher.md).
// One pass: start Claude Code in stream-json mode, send ONE get_usage control request (the figures behind /usage), keep
// its windows in <state>/plan-usage.json (bridge/plan-usage.mjs recordUsage) and end the process. No message is sent, so
// no model turn runs and no tokens are spent; a pass that sees a turn or a cost fails. Skipped while every figure is
// under 5 minutes old, unless half the week or more is used and only the status line says so: it cannot show a reset. When Claude Code gives no figures the note says why, and the next pass asks again.
//   node tools/watch-plan.mjs [--once]      (the bridge runs it; CLAUDE_BIN, PLAN_CLAUDE=off: a bridge
//   without Claude whose owner has not switched this watcher on: never start Claude)
// Prints percents only: no account, session or dollar data, and nothing of what Claude Code wrote. Exit 0 with one
// WATCHER-RESULT line (tools/watcher-pass.mjs), no rows; 1 when a model turn ran.
import {spawn} from "node:child_process";
import os from "node:os";
import {fromGetUsage, liveWindows, readUsage, recordUsage} from "../bridge/plan-usage.mjs";
import {claudeChildEnv} from "../bridge/claude-profile.mjs";
import {onText} from "../bridge/whole-text.mjs";
import {sortWindows, windowLabel} from "../views/plan-usage.mjs";
import {watcherMain} from "./watcher-pass.mjs";

export const FRESH_MS = 5 * 60000, ASK_TIMEOUT_MS = 45000, END_GRACE_MS = 3000;
export const REQUEST = {type: "control_request", request_id: "plan-usage", request: {subtype: "get_usage", skip_behaviors: true}};
// no MCP servers, no settings (so no hooks), no saved session
export const CLAUDE_ARGS = ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--setting-sources", "", "--no-session-persistence"];

// Claude's environment: this pass's own, less the bridge's address and token; NR_BRIDGE_CHILD: our hooks skip it. The caller
// (planPass) has already set CLAUDE_CONFIG_DIR to the bridge's profile (to-do #2228).
const claudeEnv = env => ({...Object.fromEntries(Object.entries(env).filter(([k]) => !/^(BRIDGE_|WATCHER_)/.test(k))), CLAUDECODE: "", NR_BRIDGE_CHILD: "1"});

// What shows that a model turn ran: an assistant message, a result with turns or a cost, a session cost in the answer.
export const turnSeen = j => j.type === "assistant" || j.type === "stream_event" || (j.type === "result" && (j.num_turns > 0 || j.total_cost_usd > 0))
  || (j.type === "control_response" && !!(j.response && j.response.response && j.response.response.session && j.response.response.session.total_cost_usd > 0));

/** Ask once → {answer} | {why} (plain words), with seen: {<message type>: count}; rejects when a model turn ran. */
export function askUsage({bin = "claude", cwd, env = process.env, timeoutMs = ASK_TIMEOUT_MS, graceMs = END_GRACE_MS} = {}) {
  return new Promise((resolve, reject) => {
    const seen = {};
    let got = null, turn = false, buf = "", grace = null;
    const child = spawn(bin, CLAUDE_ARGS, {cwd, env: claudeEnv(env), stdio: ["pipe", "pipe", "ignore"]});
    const stop = () => { try { child.kill("SIGKILL"); } catch { /* gone */ } };
    const timer = setTimeout(() => { got = got || {why: `Claude Code did not answer in ${Math.round(timeoutMs / 1000)} s`}; stop(); }, timeoutMs);
    const settle = r => { clearTimeout(timer); clearTimeout(grace); if (turn) reject(new Error("Claude Code ran a model turn, which this check must never do")); else resolve({...r, seen}); };
    const take = l => {
      let j; try { j = JSON.parse(l); } catch { return; }
      if (!j || typeof j !== "object") return;
      seen[j.type] = (seen[j.type] || 0) + 1;
      if (turnSeen(j)) { turn = true; stop(); return; }
      const r = j.type === "control_response" && j.response;
      if (got || !r || r.request_id !== REQUEST.request_id) return;
      got = r.subtype === "success" ? {answer: r.response} : {why: "this version of Claude Code does not answer the usage question"};
      child.stdin.end(); // answered: Claude Code ends when its input does
      grace = setTimeout(stop, graceMs);
    };
    onText(child.stdout, s => { buf += s; const ls = buf.split("\n"); buf = ls.pop(); ls.forEach(take); });
    child.stdin.on("error", () => { /* it ended first: "close" says so */ });
    child.on("error", err => settle({why: err.code === "ENOENT" ? "Claude Code was not found on this Mac" : "Claude Code could not be started"}));
    child.on("close", () => { if (buf) take(buf); settle(got || {why: "Claude Code stopped before it answered"}); });
    child.stdin.write(JSON.stringify(REQUEST) + "\n");
  });
}

const words = reading => sortWindows(Object.entries(reading.windows).map(([key, w]) => ({key, ...w}))).map(w => `${windowLabel(w.key, w.period)} ${Math.round(w.used)}%`).join(", ");
// "not available for": the board then says "Can't read", never a green "On" (WatchersSettings.purs blind)
const cannot = why => ({rows: [], note: `Plan usage not available for now: ${why}`});

export async function planPass({dir, env = process.env}, {now = Date.now, ask = askUsage, home = os.homedir()} = {}) {
  const t = now(), had = {windows: liveWindows(readUsage(dir), t)}, ws = Object.values(had.windows);
  const week = had.windows.seven_day, unsure = !!week && week.from === "statusline" && week.used >= 50; // a reset partway shows only in a live answer
  if (ws.length && !unsure && ws.every(w => t - w.at < FRESH_MS)) return {rows: [], note: `${words(had)} (read moments ago, not asked again)`};
  if (env.PLAN_CLAUDE === "off") return cannot("this bridge runs without Claude, and Plan usage is not switched on in Settings > Watchers");
  // the bridge's own profile, never the Mac's default by guess (to-do #2228): a refusal throws, so the pass fails with its
  // words and the board shows them as this watcher's error (bridge/claude-profile.mjs)
  const r = await ask({bin: env.CLAUDE_BIN || "claude", cwd: dir, env: claudeChildEnv(env, {stateDir: dir, home})});
  if (r.why) return cannot(r.why);
  const read = fromGetUsage(r.answer, now());
  if (!read) return cannot("Claude Code gave no usage figures for this login");
  recordUsage(dir, read, now());
  return {rows: [], note: words(read)};
}

watcherMain(import.meta, "plan", ctx => planPass(ctx));
