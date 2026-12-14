// tests/helpers/die-with-parent.mjs — a test's bridge exits when the test process that started it is gone. A test file
// killed from outside (a hung run stopped by hand, SIGKILL, a hard timeout) never runs its after hooks, so its bridges
// lived on with their port locks gone and held those ports for hours: the next run given one (any worktree's) failed
// with EADDRINUSE or talked to the stranger. Checked every second; the timer never keeps the bridge alive by itself.
const parent = process.ppid;
setInterval(() => { if (process.ppid !== parent) process.exit(0); }, 1000).unref();
