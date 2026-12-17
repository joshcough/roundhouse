// Stands in for mdfind in tests (bridge/files.mjs dropPaths, BRIDGE_MDFIND_CMD): `-name <name>` prints the
// FAKE_MDFIND paths whose last segment contains that name, as Spotlight's substring match does.
const i = process.argv.indexOf("-name"), name = i >= 0 ? process.argv[i + 1] : "";
for (const p of JSON.parse(process.env.FAKE_MDFIND || "[]")) if (name && p.split("/").pop().includes(name)) process.stdout.write(p + "\n");
