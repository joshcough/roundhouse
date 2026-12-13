// Static checks on the native app's build files (no xcodegen or Xcode on CI's Linux runners).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");

// The top-level YAML block `name:` as its indented lines (a tiny reader: project.yml is plain block YAML).
function block(yaml, name) {
  const lines = yaml.split("\n");
  const start = lines.findIndex(l => l === `${name}:`);
  assert.ok(start >= 0, `no top-level ${name}: block`);
  const out = [];
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l)) break; // the next top-level key (comments too start at column 0)
    out.push(l);
  }
  return out;
}

// Under configFiles: xcodegen ignored it and the target fell back to the newest iOS, so the Mac build failed (to-do #230).
test("project.yml sets options.deploymentTarget.iOS", () => {
  const options = block(read("app/App/project.yml"), "options");
  const i = options.findIndex(l => l === "  deploymentTarget:");
  assert.ok(i >= 0, "options: has no deploymentTarget:");
  assert.match(options[i + 1] ?? "", /^ {4}iOS: "?\d+(\.\d+)?"?$/);
  assert.ok(!block(read("app/App/project.yml"), "configFiles").some(l => /deploymentTarget/.test(l)), "deploymentTarget under configFiles: is ignored");
});

// A kept link would point an install over an older wrapper (under the old app name) at the old bundle.
test("build-mac.sh always relinks WrappedBundle", () => {
  const sh = read("app/tools/build-mac.sh");
  assert.match(sh, /^ln -sfn Wrapper\/RoundhouseChat\.app "\$APP\/WrappedBundle"$/m);
  assert.doesNotMatch(sh, /\[ -L "\$APP\/WrappedBundle" \] \|\|/);
});
