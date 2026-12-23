// app/tools/build-ipad.sh with or without the widget (to-do #2112): since story #325 every device build failed at signing,
// because Apple's App ID lacks the App Group. The real script runs here with a fake xcodegen, xcodebuild, xcrun and Apple.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const APP = "com.joshcough.nightroll.chat.dev", WIDGET = APP + ".widgets", GROUP = "group." + APP;

/** Apple's answer: each App ID with its capabilities. */
const apple = ids => ({
  data: Object.entries(ids).map(([identifier, caps]) => ({ type: "bundleIds", attributes: { identifier },
    relationships: { bundleIdCapabilities: { data: caps.map(c => ({ type: "bundleIdCapabilities", id: `${identifier}_${c}` })) } } })),
  included: Object.entries(ids).flatMap(([identifier, caps]) => caps.map(c =>
    ({ type: "bundleIdCapabilities", id: `${identifier}_${c}`, attributes: { capabilityType: c } }))),
});
const profile = (id, group, expires = "2099-01-01T00:00:00Z") => `\x30\x82junk<?xml version="1.0"?><plist><dict>
<key>Entitlements</key><dict><key>application-identifier</key><string>TEAM000000.${id}</string>
<key>com.apple.security.application-groups</key><array><string>${group}</string></array></dict>
<key>ExpirationDate</key><date>${expires}</date></dict></plist>\x00junk`;

/** Run the script. answer: Apple's JSON, a status number, or undefined for no key; profiles: files on "this Mac". */
function run({ args = [], env = {}, answer, profiles = [], xcodebuild = "echo '** BUILD SUCCEEDED **'" } = {}) {
  const d = mkdtempSync(join(tmpdir(), "build-ipad-"));
  try {
    const at = (...p) => { const f = join(d, ...p); mkdirSync(dirname(f), { recursive: true }); return f; };
    const exe = (f, body) => writeFileSync(f, `#!/bin/bash\n${body}\n`, { mode: 0o755 });
    for (const f of ["build-ipad.sh", "widget-signing.mjs"]) copyFileSync(join(root, "app/tools", f), at("app/tools", f));
    for (const f of ["bridgechat-sync.sh", "secrets.sh"]) exe(at("app/tools", f), "exit 0");
    writeFileSync(at("app/App/Signing.local.xcconfig"), "DEVELOPMENT_TEAM = TEAM000000\n");
    const log = join(d, "log");
    for (const c of ["xcodegen", "xcrun"]) exe(at("bin", c), `echo "${c} $*" >> "${log}"; echo installed`);
    exe(at("bin/xcodebuild"), `echo "xcodebuild $*" >> "${log}"; ${xcodebuild}`);
    let node = "";
    if (answer !== undefined) {
      writeFileSync(at("home/.appstoreconnect/upload.env"), "ASC_KEY_ID=KEY1\nASC_ISSUER_ID=issuer-1\n");
      writeFileSync(at("home/.appstoreconnect/private_keys/AuthKey_KEY1.p8"),
        generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }));
      const mock = at("apple.mjs");
      writeFileSync(mock, `import { appendFileSync } from "node:fs";
        globalThis.fetch = async (url, o = {}) => {
          appendFileSync(${JSON.stringify(log)}, "apple " + (o.method ?? "GET") + " " + decodeURIComponent(url) + "\\n");
          if (!/^Bearer [\\w-]+\\.[\\w-]+\\.[\\w-]{86}$/.test(o.headers.authorization)) return new Response("", { status: 401 });
          const all = ${JSON.stringify(answer)};
          const a = all?.profiles && /\\/v1\\/profiles/.test(url) ? all.profiles : all?.profiles ? all.bundleIds : all;
          return typeof a === "number" ? new Response("", { status: a }) : Response.json(a);
        };`);
      node = `--import=${pathToFileURL(mock).href}`;
    }
    profiles.forEach((p, i) =>
      writeFileSync(at("home/Library/Developer/Xcode/UserData/Provisioning Profiles", `${i}.mobileprovision`), p, "latin1"));
    const r = spawnSync("bash", [join(d, "app/tools/build-ipad.sh"), ...args], { encoding: "utf8", env: {
      ...process.env, HOME: join(d, "home"), PATH: `${join(d, "bin")}:${process.env.PATH}`, NODE_OPTIONS: node,
      DEVICE: "DEV-1", ROUNDHOUSE_WIDGET: "", ROUNDHOUSE_TEAM_ID: "", ROUNDHOUSE_IPHONE_ID: "", ROUNDHOUSE_IPAD_ID: "", ...env } });
    return { ...r, log: existsSync(log) ? readFileSync(log, "utf8") : "" };
  } finally { rmSync(d, { recursive: true, force: true }); }
}
const spec = r => r.log.match(/^xcodegen generate --spec (\S+)$/m)?.[1];
const widgetLines = r => r.stdout.split("\n").filter(l => /^Widget /.test(l));

test("Apple has no App Groups on the App IDs: builds and installs without the widget, and one line says why", () => {
  const r = run({ answer: apple({ [APP]: ["IN_APP_PURCHASE", "PUSH_NOTIFICATIONS"] }) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(spec(r), "project-nowidget.yml");
  assert.deepEqual(widgetLines(r), [`Widget left out: Apple does not have App Groups switched on for ${APP} and ${WIDGET}. To add it, see "Allow the widget" in docs/app.md.`]);
  assert.match(r.log, /^xcodebuild .*-destination id=DEV-1 /m);
  assert.match(r.log, /^xcrun devicectl device install app --device DEV-1 /m);
  assert.match(r.log, /^apple GET .*filter\[identifier\]=/m);
  assert.ok(r.log.indexOf("apple ") < r.log.indexOf("xcodebuild "), "decided before the build");
});

test("Apple has App Groups on both App IDs: builds the full app", () => {
  const r = run({ answer: apple({ [APP]: ["PUSH_NOTIFICATIONS", "APP_GROUPS"], [WIDGET]: ["APP_GROUPS"] }) });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(spec(r), "project.yml");
  assert.deepEqual(widgetLines(r), ["Widget included: Apple has App Groups switched on for the app and the widget."]);
});

test("App Groups ticked but the group never assigned (to-do #2193): an active dev profile shows it, the widget is left out", () => {
  const caps = apple({ [APP]: ["APP_GROUPS"], [WIDGET]: ["APP_GROUPS"] });
  const devProfiles = (...pairs) => ({
    data: pairs.map(([id, group], i) => ({ type: "profiles", attributes: { profileContent: Buffer.from(profile(id, group), "latin1").toString("base64") },
      relationships: { bundleId: { data: { type: "bundleIds", id: `b${i}` } } } })),
    included: pairs.map(([id], i) => ({ type: "bundleIds", id: `b${i}`, attributes: { identifier: id } })),
  });
  const none = run({ answer: { bundleIds: caps, profiles: devProfiles([APP, GROUP], [WIDGET, ""]) } });
  assert.equal(none.status, 0, none.stderr);
  assert.equal(spec(none), "project-nowidget.yml");
  assert.deepEqual(widgetLines(none), [`Widget left out: App Groups is switched on but ${GROUP} is not assigned to ${WIDGET} (App Groups, Configure, select it, Assign). To add it, see "Allow the widget" in docs/app.md.`]);
  assert.match(none.log, /^apple GET .*\/v1\/profiles\?.*filter\[profileState\]=ACTIVE/m);
  assert.equal(spec(run({ answer: { bundleIds: caps, profiles: devProfiles([APP, GROUP], [WIDGET, GROUP]) } })), "project.yml", "assigned");
  assert.equal(spec(run({ answer: { bundleIds: caps, profiles: devProfiles() } })), "project.yml", "no profiles: the capability decides");
});

test("App Groups on the app only: the widget is left out and only its id is named", () => {
  const r = run({ answer: apple({ [APP]: ["APP_GROUPS"], [WIDGET]: ["PUSH_NOTIFICATIONS"] }) });
  assert.equal(spec(r), "project-nowidget.yml");
  assert.match(widgetLines(r)[0], new RegExp(`switched on for ${WIDGET}\\. `));
});

test("no key, or Apple refuses: this Mac's profiles decide, and in doubt the widget is left out", () => {
  const both = [profile(APP, GROUP), profile(WIDGET, GROUP)];
  assert.equal(spec(run({ profiles: both })), "project.yml");
  assert.equal(spec(run({ profiles: both, answer: 503 })), "project.yml");
  assert.equal(spec(run({ profiles: [both[0]] })), "project-nowidget.yml", "no profile for the widget");
  assert.equal(spec(run({ profiles: [both[0], profile(WIDGET, GROUP, "2020-01-01T00:00:00Z")] })), "project-nowidget.yml", "expired");
  assert.equal(spec(run({ profiles: [both[0], profile(WIDGET, "group.other")] })), "project-nowidget.yml", "another group");
  assert.match(widgetLines(run())[0], /^Widget left out: there is no App Store Connect key on this Mac and no provisioning profiles/);
  assert.match(widgetLines(run({ answer: 401 }))[0], /^Widget left out: Apple could not be asked \(Apple answered 401\)/);
});

test("ROUNDHOUSE_WIDGET forces either and asks nobody; another value stops before the build", () => {
  const on = run({ env: { ROUNDHOUSE_WIDGET: "1" }, answer: apple({}) });
  assert.equal(spec(on), "project.yml");
  assert.deepEqual(widgetLines(on), ["Widget included: ROUNDHOUSE_WIDGET=1."]);
  const off = run({ env: { ROUNDHOUSE_WIDGET: "0" }, answer: apple({ [APP]: ["APP_GROUPS"], [WIDGET]: ["APP_GROUPS"] }) });
  assert.equal(spec(off), "project-nowidget.yml");
  assert.match(widgetLines(off)[0], /^Widget left out: ROUNDHOUSE_WIDGET=0\./);
  assert.doesNotMatch(on.log + off.log, /^apple /m);
  const bad = run({ env: { ROUNDHOUSE_WIDGET: "yes" } });
  assert.equal(bad.status, 1);
  assert.equal(bad.log, "");
});

test("--build-only builds for any device, needs no device id, and installs nothing", () => {
  const r = run({ args: ["--build-only"], env: { DEVICE: "" } });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.log, /^xcodebuild .*-destination generic\/platform=iOS /m);
  assert.doesNotMatch(r.log, /^xcrun /m);
  assert.match(r.stdout, /BUILD SUCCEEDED[\s\S]*nothing installed/);
  assert.doesNotMatch(run({ args: ["ipad", "--build-only"] }).log, /^xcrun /m, "in any order");
  assert.match(run({ args: ["ipad"], env: { DEVICE: "", ROUNDHOUSE_IPAD_ID: "PAD", ROUNDHOUSE_IPHONE_ID: "PHONE" } }).log, /install app --device PAD /);
  const none = run({ env: { DEVICE: "" } });
  assert.equal(none.status, 1);
  assert.match(none.stderr, /No device id/);
});

test("a failed build installs nothing; with the widget in, it says what to check", () => {
  const xcodebuild = "echo 'error: signing'; echo '** BUILD FAILED **'; exit 65";
  const on = run({ env: { ROUNDHOUSE_WIDGET: "1" }, xcodebuild });
  assert.equal(on.status, 1);
  assert.match(on.stdout, /error: signing/);
  assert.match(on.stderr, new RegExp(`${GROUP} is ticked on both App IDs.*ROUNDHOUSE_WIDGET=0`));
  const off = run({ env: { ROUNDHOUSE_WIDGET: "0" }, xcodebuild });
  assert.equal(off.status, 1);
  assert.doesNotMatch(off.stderr, /App Groups/);
  assert.doesNotMatch(on.log + off.log, /^xcrun /m);
});

test("the ids the script checks are the ones project.yml signs", () => {
  const yml = readFileSync(join(root, "app/App/project.yml"), "utf8");
  for (const id of [APP, WIDGET]) assert.match(yml, new RegExp(`PRODUCT_BUNDLE_IDENTIFIER: ${id}$`, "m"));
  assert.equal(yml.split(`- ${GROUP}\n`).length - 1, 2, "both entitlements name the group");
  assert.match(readFileSync(join(root, "app/tools/build-ipad.sh"), "utf8"), new RegExp(`^BUNDLE_ID=${APP}$`, "m"));
});
