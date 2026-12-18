// tests/live-registry-guard.test.mjs — a test never writes the real bridge state's live-repos.json (to-do #1606).
import test from "node:test";
import assert from "node:assert/strict";
import {mkdirSync, writeFileSync, readFileSync, existsSync, realpathSync} from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {registryFile, registerRepo} from "../tools/live.mjs";
import {tempDir} from "./helpers/temp.mjs";

const BASE = realpathSync(tempDir(test, "rh-live-guard-"));

test("under node --test, a bridge state named in the env is not used for the registry", () => {
  const state = path.join(BASE, "state"); mkdirSync(state);
  assert.ok(process.env.NODE_TEST_CONTEXT, "this runs under node --test");
  assert.equal(registryFile({NODE_TEST_CONTEXT: "child", NR_HOOK_STATE: state, BRIDGE_STATE_DIR: state, BRIDGE_PORT: "8788"}), null);
});

test("registerRepo from a throwaway repo writes nothing in the bridge state; an explicit LIVE_REPOS_FILE still works", () => {
  const state = path.join(BASE, "state2"); mkdirSync(state);
  const repo = path.join(BASE, "repo"); mkdirSync(repo);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  Object.assign(process.env, {NR_HOOK_STATE: state, BRIDGE_STATE_DIR: state});
  try {
    assert.equal(registerRepo(repo), false);
    assert.equal(existsSync(path.join(state, "live-repos.json")), false);
    const f = path.join(BASE, "own.json");
    assert.equal(registerRepo(repo, {file: f}), true);
    assert.ok(JSON.parse(readFileSync(f, "utf8")).repos[realpathSync(repo)]);
  } finally { delete process.env.NR_HOOK_STATE; delete process.env.BRIDGE_STATE_DIR; }
});
