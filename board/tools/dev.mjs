// board/tools/dev.mjs: a THROWAWAY bridge for working on the board: its own port and a temporary state dir, the browser
// lock on, Claude off, seeded by seed.mjs. Open the address it prints in a browser on this Mac. Never port 8787 or 8788 (the live bridges).
//   node board/tools/dev.mjs [port]
import {spawn} from "node:child_process";
import {mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {seed, seedReviews, seedLongTodos, seedLater, seedGroups, seedDiffRepo, seedJiraGraph, seedJobParts} from "./seed.mjs";

const port = +(process.argv[2] || 24555);
if (port === 8787 || port === 8788) { console.error(`dev.mjs never runs on a live bridge's port (8787 work, 8788 home; got ${port})`); process.exit(1); }
const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "nr-board-dev-")));
// story #322: a made-up repo with a worker's worktree, named as a repo this bridge may read, so Changes on w1 and !41 shows a real diff
const diffRepo = seedDiffRepo(dir);
mkdirSync(path.join(dir, "jobs", "state"), {recursive: true});
writeFileSync(path.join(dir, "jobs", "state", "watchers.json"), JSON.stringify({worktrees: {repos: [diffRepo.repo]}}));
const RUN = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url));
const child = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--port", String(port), "--jobs-dir", path.join(dir, "jobs")], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: ["ignore", "pipe", "inherit"]});
let out = "";
child.stdout.on("data", d => { out += d; process.stdout.write(d); if (/jobs:/.test(out) && !out.includes("SEEDED")) { out += "SEEDED"; seed(port, diffRepo.wt); seedReviews(port); seedLongTodos(port); seedLater(port); seedGroups(port); seedJiraGraph(port); seedJobParts(port); console.log(`\nboard: http://127.0.0.1:${port}/board/  (state ${dir}; Ctrl-C stops it)`); } });
// Ctrl-C, a kill, or the bridge ending: the bridge stopped first, then the temporary state dir removed (nothing left)
const removeDir = () => { try { rmSync(dir, {recursive: true, force: true}); } catch {} };
process.on("exit", () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); removeDir(); });
child.on("exit", code => process.exit(code ?? 0));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => { child.kill(); setTimeout(() => process.exit(0), 3000).unref(); });
