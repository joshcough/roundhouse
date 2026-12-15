// tests/helpers/git-repo.mjs: a throwaway git repo for the loop tests (to-do #535). main has one commit; the caller works
// on a branch. Identity and config come from -c flags, so the test needs no ~/.gitconfig (tools/test-clean-home.sh).
import fs from "node:fs";
import path from "node:path";
import {execFileSync} from "node:child_process";
import {tempDir} from "./temp.mjs";

const ID = ["-c", "user.name=Loop Test", "-c", "user.email=loop@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=/dev/null"];

export function gitRepo(t, files = {}) {
  const dir = fs.realpathSync(tempDir(t, "rh-loop-repo-"));
  const git = (...a) => execFileSync("git", ["-C", dir, ...ID, ...a], {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}).trim();
  const write = (f, text) => { fs.mkdirSync(path.dirname(path.join(dir, f)), {recursive: true}); fs.writeFileSync(path.join(dir, f), text); };
  const commit = (msg, more = {}) => { for (const [f, s] of Object.entries(more)) write(f, s); git("add", "-A"); git("commit", "-q", "-m", msg); return git("rev-parse", "HEAD"); };
  git("init", "-q", "-b", "main");
  commit("base", {"README.md": "test repo\n", ...files});
  git("checkout", "-q", "-b", "feature");
  return {dir, git, write, commit, head: () => git("rev-parse", "HEAD")};
}
