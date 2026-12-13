#!/usr/bin/env node
// tools/github-changes-poll.mjs: the Changes (MRs) panel's poll for GitHub, ready to run (#2021: "On the Work tab I see
// merged MRs; on ours I don't"). It is templates/changes-poll.example.mjs (the whole loop: lists, lookups, filters,
// batches, back-off, silent until 6 failures in a row) with this Mac's defaults filled in, so nothing needs copying:
//   - the forge: `gh` with its own stored login (`gh auth status`); this file reads, stores and prints no token
//       mine     your open pull requests in any repo           gh search prs --author @me --state open
//       recent   yours merged or closed in the last 14 days    gh search prs --author @me --closed >=<day>
//       review   open ones where your review is requested     gh search prs --review-requested @me --state open
//       watch    every open one in the repos on the `watch:` line under `## Changes` in coordinator.md
//   - the config: $CLAUDE_CONFIG_DIR/coordinator.md (a second profile, ~/.claude-home), else ~/.claude/coordinator.md
//   - the bridge: --bridge, else the config's `bridge_cli:` line; the port comes from BRIDGE_PORT / BRIDGE_URL in the
//     environment like every other bridge command (the launch agent sets them)
//   node tools/github-changes-poll.mjs [--bridge "<bridge command>"] [--recent-days <n>] [--config <file>] [--once]
//        [any other flag of the template]
// Run by the launch agent tools/install-changes-poll.sh writes (com.roundhouse.changes.home on the home Mac), or by the
// coordinator from the `poll:` line (it starts the line only when `pgrep -f` finds no copy running).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEMPLATE = path.resolve(HERE, "../templates/changes-poll.example.mjs");
const args = process.argv.slice(2);
const has = f => args.includes(f);
const home = a => a.replace(/^~(?=\/|$)/, os.homedir());

export function configPath(env = process.env) {
  return env.CLAUDE_CONFIG_DIR ? path.join(home(env.CLAUDE_CONFIG_DIR), "coordinator.md") : path.join(os.homedir(), ".claude", "coordinator.md");
}
// The config's `bridge_cli: <command>` line (anywhere in the file; the first one wins), or "".
export function bridgeFromConfig(text) {
  const m = /^\s*bridge_cli:\s*(\S.*?)\s*$/m.exec(String(text || ""));
  return m ? m[1].replace(/\s+#.*$/, "").trim() : "";
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const extra = [];
  const cfg = has("--config") ? home(args[args.lastIndexOf("--config") + 1] || "") : configPath();
  if (!has("--config")) extra.push("--config", cfg);
  if (!has("--bridge")) {
    let text = ""; try { text = fs.readFileSync(cfg, "utf8"); } catch (err) { /* no config */ }
    const b = bridgeFromConfig(text);
    if (!b) { console.error(`github-changes-poll: no bridge: pass --bridge "<bridge command>" or put a bridge_cli: line in ${cfg}`); process.exit(2); }
    extra.push("--bridge", b);
  }
  if (!has("--recent-days") && !has("--recent-list")) extra.push("--recent-days", "14");
  process.argv = [process.argv[0], TEMPLATE, ...args, ...extra];
  await import(pathToFileURL(TEMPLATE).href);
}
