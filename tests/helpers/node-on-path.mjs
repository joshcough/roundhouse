// Preloaded by `npm test` and CI (--import). Tests spawn `node` by name and write fakes that start `#!/usr/bin/env node`; on a
// machine where node is not on the PATH a test sees (node from nvm/volta/a launch agent, a scrubbed env, a throwaway HOME), those
// spawns fail. Put the directory of the node running the tests first on PATH, so the suite needs no per-user install. The child
// processes of `node --test` inherit this env and execArgv, so the preload runs in each test file too.
import path from "node:path";
const dir = path.dirname(process.execPath);
const parts = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
if (parts[0] !== dir) process.env.PATH = [dir, ...parts.filter(p => p !== dir)].join(path.delimiter);

// A hard limit, so a run can never hang silently (a test file once sat at 0% CPU for 54 minutes, waiting on a socket):
// each test file's process exits 124 after 5 minutes, the whole run after 20 (it takes under 2). The timer is unref'd:
// it never keeps a finished process alive. TEST_HARD_LIMIT_S overrides the per-file limit.
const inFile = !!process.env.NODE_TEST_CONTEXT;
const limitS = inFile ? Number(process.env.TEST_HARD_LIMIT_S) || 300 : 20 * 60;
setTimeout(() => {
  console.error(`\nHARD TIMEOUT: ${inFile ? "test file " + path.relative(process.cwd(), process.argv[1] || "?") : "the whole test run"} still running after ${limitS}s; exiting 124 (tests/helpers/node-on-path.mjs)`);
  process.exit(124);
}, limitS * 1000).unref();
