// tests/helpers/git-repo.mjs: a throwaway git repo for the loop tests (to-do #535). main has one commit; the caller works
// on a branch. Identity and config come from -c flags, so the test needs no ~/.gitconfig (tools/test-clean-home.sh).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {execFileSync} from "node:child_process";

const ID = ["-c", "user.name=Loop Test", "-c", "user.email=loop@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];

export function gitRepo(t, files = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rh-loop-repo-")));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const git = (...a) => execFileSync("git", ["-C", dir, ...ID, ...a], {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}).trim();
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), {recursive: true}); fs.writeFileSync(path.join(dir, f), text); };
  const commit = (msg, more = {}) => { for (const [f, s] of Object.entries(more)) write(f, s); git("add", "-A"); git("commit", "-q", "-m", msg); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main");
  commit("base", {"README.md": "test repo\n", ...files});
  git("checkout", "-q", "-b", "feature");
  return {dir, git, write, commit, head: () => git("rev-parse", "HEAD")};
}
