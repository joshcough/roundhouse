// Preloaded by `npm test` and CI (--import). Tests spawn `node` by name and write fakes that start `#!/usr/bin/env node`; on a
// machine where node is not on the PATH a test sees (node from nvm/volta/a launch agent, a scrubbed env, a throwaway HOME), those
// spawns fail. Put the directory of the node running the tests first on PATH, so the suite needs no per-user install. The child
// processes of `node --test` inherit this env and execArgv, so the preload runs in each test file too.
import path from "node:path";
const dir = path.dirname(process.execPath);
const parts = (process.env.PATH || "").split(path.delimiter).filter(Boolean);
if (parts[0] !== dir) process.env.PATH = [dir, ...parts.filter(p => p !== dir)].join(path.delimiter);
