// Stands in for osascript's Finder selection in tests (bridge/files.mjs dropPaths, BRIDGE_FINDER_CMD): prints
// FAKE_FINDER_SELECTION's paths, one a line, or fails as a refused Automation permission does when FAKE_FINDER_REFUSED is set.
if (process.env.FAKE_FINDER_REFUSED) { process.stderr.write("execution error: Not authorized to send Apple events to Finder. (-1743)\n"); process.exit(1); }
for (const p of JSON.parse(process.env.FAKE_FINDER_SELECTION || "[]")) process.stdout.write(p + "\n");
