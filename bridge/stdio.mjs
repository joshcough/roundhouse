// bridge/stdio.mjs: a short-lived command's output is written whole before it exits (to-do #671). On macOS a Node
// process's stdout and stderr to a PIPE are asynchronous: `console.log(big); process.exit(0)` leaves all but the first
// 64 KB (what the pipe holds) queued, and the exit drops it. The Changes poll's `--change-list --json --all` was cut at
// exactly 65536 bytes that way. Called once at the start of every CLI command and row-watcher pass (never the server:
// a slow reader must not stall it), it makes both streams blocking, so every write is done when it returns and any
// process.exit after it is safe. Files and terminals are synchronous already; a stream with no such handle is left as is.
export function blockingStdio(streams = [process.stdout, process.stderr]) {
  for (const s of streams) { try { if (s && s._handle && typeof s._handle.setBlocking === "function") s._handle.setBlocking(true); } catch { /* left asynchronous */ } }
}
