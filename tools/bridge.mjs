#!/usr/bin/env node
// Roundhouse's bridge with the chat-only profile: the server and its CLI (bridge/server.mjs), as the launch agent runs it
// (tools/bridge-agent.mjs) and as Claude Code answers through it. Every bridge flag and CLI command works:
//   node tools/bridge.mjs --repo ~/code --no-claude           the server (127.0.0.1:8787)
//   node tools/bridge.mjs --repo DIR --claude read            the server with the read-only Claude helper in DIR
// The helper is OFF unless --claude is given, so it never reads code you did not point it at.
//   node tools/bridge.mjs --say "text" --app chat             a note to the board (what the Claude Code session replies with)
// The bridge library is this checkout (..); CLAUDE_BRIDGE_DIR overrides it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LIB = process.env.CLAUDE_BRIDGE_DIR || path.resolve(HERE, "..");
const SERVER = path.join(LIB, "bridge/server.mjs");
if (!fs.existsSync(SERVER)) {
  console.error(`bridge/server.mjs not found under ${LIB} (CLAUDE_BRIDGE_DIR must point at a Roundhouse checkout)`);
  process.exit(1);
}
const { main } = await import(pathToFileURL(SERVER).href);

// No helper by default: --no-claude goes in unless the command line asks for --claude (or BRIDGE_CLAUDE is set). Placed
// right after the script path, since some client commands (--forward) read the LAST argument as their text.
const argv = [...process.argv];
if (!argv.includes("--claude") && !argv.includes("--no-claude") && !process.env.BRIDGE_CLAUDE) argv.splice(2, 0, "--no-claude");

const COMMON = "You are answering inside Roundhouse, a chat-only app, through a bridge; the user is often away from this Mac. Reply in plain prose, short; no markdown headers unless asked.";

main(argv, {
  label: "nr-chat bridge",
  // The app a CLI note names when it gives no --app (--say, --status, --deploy-*): this bridge's only client is Roundhouse
  // (chat). Without it a forgotten --app files the note under another app, where nothing reads it (audit A3). An older bridge ignores it.
  defaultApp: "chat",
  repo: os.homedir(),
  // The same state directory as the home Mac's bridge, so the home layout's tools/term-watch.sh finds its cursors here too.
  stateDirName: ".roundhouse-bridge",
  // The browser lock (--web none): Roundhouse is a native app with no web client, so no web page open on
  // this Mac may read the chat or post to the session. --web open (or BRIDGE_WEB=open) on the command line overrides it;
  // an older bridge ignores the field.
  web: "none",
  sys: {
    common: COMMON,
    read: "You are Claude Code with READ-ONLY tools in the working directory: read and search only.",
    full: "You are Claude Code with the tools and permissions this machine gives Claude Code.",
    link: "",
  },
});
