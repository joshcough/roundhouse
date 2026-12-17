#!/usr/bin/env node
// tools/decisions-pr.mjs: the decisions job's pass (bridge/watchers.mjs id "decisions", every hour; story #247,
// bridge/decisions.mjs has the rules). Plain Node, no AI, the user's own gh. It reads todos.json (never writes it): every
// Catch up row the bridge marked pending, of a day before today, goes as a dated entry into docs/decisions.md of the repo
// it concerns, at most one PR per repo per day (branch decisions-<today>, made through GitHub's API: no checkout), and
// that PR goes into the merge queue (bridge/mergequeue.mjs) unless the repo merges by hand. Each entry is checked again
// with the repo-public word check (tools/public-words.mjs, plus <state>/private-words.txt); a refused one is held back
// with its why. The outcome per row goes to <state>/decisions-state.json; the bridge copies it into the rows.
//   node tools/decisions-pr.mjs [--once]
// Rows with no repo go to this project's own repo: DECISIONS_HOME_REPO (owner/repo), else the GitHub origin of the
// checkout this file is in. The commit's author: DECISIONS_AUTHOR ("Name <email>"), else the gh user's GitHub noreply
// address (never a private one). DECISIONS_GH replaces gh (the tests).
import fs from "node:fs";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {watcherMain, readJson, writeJson} from "./watcher-pass.mjs";
import {decisionsPass, DECISIONS_STATE_FILE} from "../bridge/decisions.mjs";
import {privateWordsLoad, ownerNamesLoad} from "./public-words.mjs";
import {withQueue, queueAdd} from "../bridge/mergequeue.mjs";
import {todosLoad} from "../bridge/todos.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

export function ghRunner(env = process.env) {
  const g = env.DECISIONS_GH || "gh";
  const cmd = /\.m?js$/.test(g) ? [process.execPath, g] : [g];
  return (args, input) => { const r = spawnSync(cmd[0], [...cmd.slice(1), ...args], {encoding: "utf8", input: input == null ? undefined : input, maxBuffer: 16 * 1024 * 1024, timeout: 60000}); return {ok: r.status === 0, out: r.stdout || "", err: ((r.stderr || "") + (r.error ? r.error.message : "")).trim()}; };
}

// owner/repo of a GitHub remote URL, or "".
export const repoOfRemote = u => (/github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(String(u || "").trim()) || [])[1] || "";
export function homeRepo(env = process.env) {
  if (env.DECISIONS_HOME_REPO) return env.DECISIONS_HOME_REPO;
  const r = spawnSync("git", ["-C", ROOT, "remote", "get-url", "origin"], {encoding: "utf8"});
  return r.status === 0 ? repoOfRemote(r.stdout) : "";
}
export function authorOf(gh, env = process.env) {
  const m = /^\s*(.+?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(env.DECISIONS_AUTHOR || "");
  if (m) return {name: m[1], email: m[2]};
  const r = gh(["api", "user"]);
  let u = null; try { u = JSON.parse(r.out); } catch { u = null; }
  if (!r.ok || !u || !u.login || !u.id) return null; // GitHub's own default (the gh user's settings) then
  return {name: String(u.name || u.login), email: `${u.id}+${u.login}@users.noreply.github.com`};
}

export function decisionsRun(dir, {env = process.env, gh = ghRunner(env), now = Date.now()} = {}) {
  const box = todosLoad(path.join(dir, "todos.json"));
  const sf = path.join(dir, DECISIONS_STATE_FILE), state = readJson(sf);
  const pending = box.todos.some(t => t && t.done && t.catchUp && t.decision && t.decision.state === "pending");
  const r = decisionsPass({box, state, gh, now, words: privateWordsLoad(dir), owners: ownerNamesLoad(dir), homeRepo: pending ? homeRepo(env) : "", author: pending ? authorOf(gh, env) : null,
    queue: (url, branch) => withQueue(dir, "decisions pass", q => queueAdd(q, {pr: url, branch, agent: "decisions"}, {now, rule: () => ""}), now)});
  if (fs.existsSync(sf) || r.opened.length || r.held.length) writeJson(sf, state);
  if (r.errors.length) throw new Error(r.errors.join("; ").slice(0, 400));
  const note = [r.opened.length ? r.opened.map(o => `${o.repo}: ${o.n} ${o.n === 1 ? "entry" : "entries"} in ${o.url}${o.manual ? " (merges by hand: " + o.manual + ")" : ""}`).join("; ") : "",
    r.held.length ? `${r.held.length} held back` : "", r.waiting ? `${r.waiting} waiting for their daily PR` : ""].filter(Boolean).join(", ") || "nothing to record";
  return {rows: [], note: note.slice(0, 200), summary: {checked: box.todos.filter(t => t && t.catchUp).length, found: note.slice(0, 200)}};
}

watcherMain(import.meta, "decisions", ({dir}) => decisionsRun(dir));
