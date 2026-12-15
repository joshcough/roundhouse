// The App Store build (app/tools/testflight.sh --store): no built-in bridge address, and check-release.sh --store refuses a
// bundle that carries a private host or address. docs/app-store/checklist.md, step 1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const tools = join(root, "app", "tools");
const sh = (script, args, env = {}) =>
  spawnSync("bash", [join(tools, script), ...args], { encoding: "utf8", env: { ...process.env, ...env } });
const read = (p) => readFileSync(join(root, p), "utf8");

function scratch() {
  const d = mkdtempSync(join(tmpdir(), "store-build-"));
  return { d, done: () => rmSync(d, { recursive: true, force: true }) };
}

test("secrets.sh --store writes a nil bridge address, and --check-store passes it", () => {
  const { d, done } = scratch();
  try {
    const f = join(d, "Secrets.swift");
    assert.equal(sh("secrets.sh", ["--store", f]).status, 0);
    assert.match(readFileSync(f, "utf8"), /static let bridgeURL: String\? = nil/);
    const r = sh("secrets.sh", ["--check-store", f]);
    assert.equal(r.status, 0, r.stderr);
  } finally { done(); }
});

test("secrets.sh --check-store fails on an owner's file with an address, and on no file", () => {
  const { d, done } = scratch();
  try {
    const f = join(d, "Secrets.swift");
    writeFileSync(f, 'enum Secrets {\n    static let bridgeURL: String? = "https://box.tail99.ts.net/claude"\n}\n');
    assert.equal(sh("secrets.sh", ["--check-store", f]).status, 1);
    // a nil line plus a second declaration is not a store file either
    writeFileSync(f, 'enum Secrets {\n    static let bridgeURL: String? = nil\n    static let bridgeURLOld = "https://x"\n}\n');
    assert.equal(sh("secrets.sh", ["--check-store", f]).status, 1);
    assert.equal(sh("secrets.sh", ["--check-store", join(d, "none.swift")]).status, 1);
  } finally { done(); }
});

test("secrets.sh --dev never overwrites the owner's file", () => {
  const { d, done } = scratch();
  try {
    const f = join(d, "Secrets.swift");
    writeFileSync(f, "owner\n");
    assert.equal(sh("secrets.sh", ["--dev", f]).status, 0);
    assert.equal(readFileSync(f, "utf8"), "owner\n");
  } finally { done(); }
});

test("check-release.sh --hosts fails on a Tailscale name, private addresses and this Mac's own names", () => {
  const { d, done } = scratch();
  try {
    const app = join(d, "X.app");
    mkdirSync(join(app, "Board"), { recursive: true });
    writeFileSync(join(app, "X"), Buffer.from("\0https://box.tail99.ts.net/claude\0v100.101.2.3\0 10.0.0.5 172.20.1.1 192.168.4.4\0"));
    writeFileSync(join(app, "Board", "board.js"), "const home = 'Secret-Box';");
    const r = sh("check-release.sh", ["--hosts", app], { STORE_PRIVATE_NAMES: "secret-box" });
    assert.equal(r.status, 1, r.stdout);
    for (const h of ["box.tail99.ts.net", "100.101.2.3", "10.0.0.5", "172.20.1.1", "192.168.4.4", "secret-box"])
      assert.ok(r.stdout.includes(h), `not caught: ${h}\n${r.stdout}`);
  } finally { done(); }
});

test("check-release.sh --hosts passes loopback, public addresses and the placeholder examples", () => {
  const { d, done } = scratch();
  try {
    const app = join(d, "X.app");
    mkdirSync(app);
    writeFileSync(join(app, "X"), "http://127.0.0.1:47613 https://your-mac.tailnet.ts.net:8787 http://192.168.1.20:8788 mac.tail1234.ts.net 8.8.8.8 100.200.1.1 1.10.0.0.5");
    const r = sh("check-release.sh", ["--hosts", app], { STORE_PRIVATE_NAMES: "" });
    assert.equal(r.status, 0, r.stdout);
  } finally { done(); }
});

test("check-release.sh --hosts fails on the build Mac's home folder (an unstripped binary's source paths)", () => {
  const { d, done } = scratch();
  try {
    const app = join(d, "X.app");
    mkdirSync(app);
    writeFileSync(join(app, "X"), Buffer.from("\0/Users/somebody/dev/roundhouse/app/App/Sources/App.swift\0"));
    const bad = sh("check-release.sh", ["--hosts", app], { STORE_PRIVATE_NAMES: "", STORE_HOME_DIR: "/Users/somebody" });
    assert.equal(bad.status, 1, bad.stdout);
    assert.match(bad.stdout, /home folder \(\/Users\/somebody\/\) is in the app: X/);
    const ok = sh("check-release.sh", ["--hosts", app], { STORE_PRIVATE_NAMES: "", STORE_HOME_DIR: "/Users/other" });
    assert.equal(ok.status, 0, ok.stdout);
  } finally { done(); }
});

test("the store target strips a plain Release build, so the home folder scan passes on a local build", () => {
  const prod = read("app/App/project.yml").split(/^  RoundhouseChatProd:$/m)[1].split(/^  RoundhouseChatTests:$/m)[0];
  assert.match(prod, /configs:\n        Release:\n(?: +#.*\n)*          DEPLOYMENT_POSTPROCESSING: YES\n/);
});

test("the bundled board itself carries no private host", () => {
  const r = sh("check-release.sh", ["--hosts", join(root, "bridge", "board")], { STORE_PRIVATE_NAMES: "" });
  assert.equal(r.status, 0, r.stdout);
});

test("testflight.sh --store writes the store secrets, checks with --store, and puts the owner's file back", () => {
  const s = read("app/tools/testflight.sh");
  assert.match(s, /if \[ "\$\{1:-\}" = "--store" \]; then STORE="--store"; shift; fi/);
  assert.match(s, /tools\/secrets\.sh --store/);
  assert.match(s, /trap .*Secrets\.swift\.owner.*EXIT/);
  assert.match(s, /tools\/check-release\.sh \$STORE\n/);
  assert.match(s, /check-release\.sh \$STORE --app "\$APP"/);
  // the owner's TestFlight flow keeps his address
  assert.match(s, /tools\/secrets\.sh --dev/);
  const c = read("app/tools/check-release.sh");
  assert.match(c, /secrets\.sh" --check-store/);
  assert.match(c, /if \[ \$STORE = 1 \]; then scan_hosts "\$APPDIR"/);
});
