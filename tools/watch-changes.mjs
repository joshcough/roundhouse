#!/usr/bin/env node
// tools/watch-changes.mjs: the Changes watcher (to-do #510, docs/plans/2026-12-15-watchers.md phase 5). The bridge runs it
// (bridge/watchers.mjs WATCHER_TABLE "changes": `--once` every 5 minutes, niced, one watcher at a time); it fills the board's
// Changes panel with your pull requests (GitHub, `gh`) or merge requests (GitLab, `glab`), with the CLI's own stored login:
// this file reads, stores and prints no token. One pass is ONE round of claude/templates/changes-poll.example.mjs (lists,
// lookups, filters, batches; see its header), run with these settings and sent with `<bridge> --change-sync-file`:
//   mine     your open ones in any repo                        (always)
//   recent   yours merged or closed in the last N days          recentDays (default 14; 0 = off)
//   review   open ones where your review is requested           review (default on)
//   watch    every open one in the repos named                  watch: ["owner/repo", "group/sub/repo"]
//   forge    "github" (default) or "gitlab"; gitlabHost: a self-managed GitLab's host (glab's GITLAB_HOST)
// Settings: WATCHER_CONFIG (JSON, the bridge sets it), else the "changes" part of <state>/watchers.json (a run by hand).
// The bridge: this checkout's tools/bridge.mjs, which finds the bridge from the environment the bridge gives its watchers.
// The lookups' answers are kept in <state>/watch-changes-cache.json (mode 600), so an unchanged change is not looked up
// again on the next pass. Story #178: after a round that worked, one review pass (tools/review-comments.mjs): a new
// comment by someone else on one of his own open changes becomes a Reviews to-do, closed when he replies or the thread is
// resolved. Exit 0: the round was written; exit 1: the reason is the last stderr line (the Watchers line).
//   node tools/watch-changes.mjs --once
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {watcherConfig, watcherStateDir} from "./watcher-pass.mjs";
import {reviewPass} from "./review-comments.mjs";
import {waitLine} from "./github-limit.mjs";
import {glabHost} from "../bridge/glab.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const TEMPLATE = path.resolve(HERE, "../claude/templates/changes-poll.example.mjs");
export const CACHE_FILE = "watch-changes-cache.json";

// The template's arguments for one round with these settings (no coordinator.md: the settings are the whole config).
export function pollArgs(cfg, {node = process.execPath, bridge = path.join(HERE, "bridge.mjs"), cache = null} = {}) {
  const c = cfg || {};
  const a = ["--bridge", `${node} ${bridge}`, "--forge", c.forge === "gitlab" ? "gitlab" : "github", "--config", os.devNull, "--once"];
  const days = Number.isInteger(c.recentDays) ? c.recentDays : 14;
  a.push("--recent-days", String(days));
  if (c.review === false) a.push("--review-list", "none");
  for (const r of Array.isArray(c.watch) ? c.watch : []) a.push("--watch", r);
  if (cache) a.push("--cache", cache);
  return a;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const argv = process.argv.slice(2);
  if (argv.includes("-h") || argv.includes("--help")) {
    const lines = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1);
    console.log(lines.slice(0, lines.findIndex(l => !l.startsWith("//"))).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
    process.exit(0);
  }
  let cfg, dir;
  try { dir = watcherStateDir(); cfg = watcherConfig("changes", process.env, dir); } catch (err) { console.error("changes: " + String(err.message).split("\n")[0]); process.exit(1); }
  // the bridge's node and its CLI by absolute path; a space in either would split the template's --bridge line
  if (/\s/.test(process.execPath + HERE)) { console.error("changes: the path of node or of this checkout has a space; the poll cannot name the bridge"); process.exit(1); }
  // to-do #999: GitLab is asked at the host the sign-in check names (bridge/glab.mjs glabHost: the setting, the bridge's
  // GITLAB_HOST, else found the way glab finds it), never glab's bare default; the poll and the review pass inherit it
  if (cfg && cfg.forge === "gitlab") {
    const h = glabHost({setting: cfg.gitlabHost || ""});
    if (h.error) { console.error("changes: " + h.error); process.exit(1); }
    if (h.host) process.env.GITLAB_HOST = h.host;
  }
  // one round of the template, as a child (0: written; 1: the reason on stderr, passed through as the Watchers line)
  const r = spawnSync(process.execPath, [TEMPLATE, ...pollArgs(cfg, {cache: path.join(dir, CACHE_FILE)})], {stdio: "inherit", env: process.env});
  if (r.status !== 0) process.exit(r.status == null ? 1 : r.status);
  // story #178: then the review pass (new comments on his own open changes become Reviews to-dos), on the rows just written.
  // Only in the bridge's own watcher: a run by hand while the bridge runs it would read every comment twice.
  if (process.env.WATCHER_BY_BRIDGE !== "1") process.exit(0);
  let res;
  try { res = reviewPass({bridge: [process.execPath, path.join(HERE, "bridge.mjs")], forge: cfg && cfg.forge === "gitlab" ? "gitlab" : "github", dir}); }
  catch (err) { console.error("changes: review comments: " + String(err.message).split("\n")[0]); process.exit(1); }
  if (res.wait) console.log(waitLine(res.wait)); // GitHub limits us: a wait, not a failure (the changes are written)
  process.exit(0);
}
