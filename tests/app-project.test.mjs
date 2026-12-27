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

// iOS kills the app (TCC SIGABRT) at the first use of a privacy-gated API whose usage string is missing. msg #462: the
// phone relay's approve key (Secure Enclave, .biometryCurrentSet) signed the pairing and Face ID had no
// NSFaceIDUsageDescription, so scanning the board's QR code crashed the iPad app. The keys live in the ChatApp template
// (every app target), and the Swift sources that need each key are found here, so a new use cannot ship without it.
import { readdirSync, statSync } from "node:fs";
function swiftFiles(rel) {
  const dir = new URL("../" + rel + "/", import.meta.url);
  return readdirSync(dir).flatMap(n => statSync(new URL(n, dir)).isDirectory() ? swiftFiles(rel + "/" + n) : n.endsWith(".swift") ? [rel + "/" + n] : []);
}
const privacy = [
  { key: "NSFaceIDUsageDescription", uses: /\.biometry(CurrentSet|Any)\b|\bLAContext\b|\.userPresence\b/ },
  { key: "NSCameraUsageDescription", uses: /\bAVCaptureDevice\b|\bUIImagePickerController\b/ },
  { key: "NSMicrophoneUsageDescription", uses: /\bAVAudioEngine\b|\brequestRecordPermission\b|\bAVAudioApplication\b/ },
  { key: "NSSpeechRecognitionUsageDescription", uses: /\bSFSpeechRecognizer\b/ },
];
test("every privacy-gated API the app's Swift uses has its usage string in the ChatApp template", () => {
  const yml = read("app/App/project.yml");
  const tmpl = block(yml, "targetTemplates");
  const sources = [...swiftFiles("swift/Sources"), ...swiftFiles("app/App/Sources")].map(f => [f, read(f)]);
  for (const { key, uses } of privacy) {
    const users = sources.filter(([, s]) => uses.test(s)).map(([f]) => f);
    if (!users.length) continue;
    assert.ok(tmpl.some(l => new RegExp(`^ {8}${key}: \\S`).test(l)), `${key} missing from targetTemplates ChatApp info (used by ${users.join(", ")})`);
  }
  // the dev target (the iPad install) and the TestFlight one both use the template, so both get the keys
  const targets = block(yml, "targets");
  for (const t of ["RoundhouseChat", "RoundhouseChatProd"]) {
    const i = targets.indexOf(`  ${t}:`);
    assert.ok(i >= 0 && targets[i + 1] === "    templates: [ChatApp]", `${t} does not use the ChatApp template`);
  }
});

// The keychain groups (nr#117): the app's own first, because everything it saved before is there and an item that names no group
// goes to the first; then the place the team's apps share, under the name BridgeChat's Accounts reads from Info.plist.
test("every build of the app has its own keychain group first and the shared one second", () => {
  const groups = /keychain-access-groups:.*\n\s+- \$\(AppIdentifierPrefix\)\$\(PRODUCT_BUNDLE_IDENTIFIER\)\n\s+- \$\(AppIdentifierPrefix\)shared\.accounts\n/g;
  assert.equal([...read("app/App/project.yml").matchAll(groups)].length, 2, "the dev app and the TestFlight one");
  assert.equal([...read("app/App/project-nowidget.yml").matchAll(groups)].length, 1, "the build without the widget");
  assert.ok(block(read("app/App/project.yml"), "targetTemplates").some(l => /^ {8}AccountsGroup: \$\(AppIdentifierPrefix\)shared\.accounts\b/.test(l)));
  const own = "<string>$(AppIdentifierPrefix)$(PRODUCT_BUNDLE_IDENTIFIER)</string>", shared = "<string>$(AppIdentifierPrefix)shared.accounts</string>";
  for (const f of ["DirectInstall", "Prod"]) {
    const x = read(`app/App/${f}.entitlements`);
    assert.ok(x.includes(own) && x.indexOf(own) < x.indexOf(shared), `${f}.entitlements`);
  }
});

// To-do #316: the unit-test bundle linking BridgeChat (or BridgeChatTestSupport, which pulls it in) made Xcode load a second
// BridgeChat next to the host app's; the app then read a test-made BridgeClient with the other copy's layout and the test host
// crashed in DictationRefiner.begin. The bundle gets BridgeChat from the app and compiles the test support sources itself.
test("the unit-test bundle links no BridgeChat package product", () => {
  const targets = block(read("app/App/project.yml"), "targets");
  const start = targets.findIndex(l => l === "  RoundhouseChatTests:");
  assert.ok(start >= 0, "no RoundhouseChatTests target");
  const end = targets.findIndex((l, i) => i > start && /^ {2}\S/.test(l));
  const t = targets.slice(start, end < 0 ? undefined : end).join("\n");
  assert.doesNotMatch(t, /package: BridgeChat/);
  assert.match(t, /- \.\.\/vendor\/BridgeChat\/Sources\/BridgeChatTestSupport$/m);
});

// The privacy manifest (App Store Connect warns ITMS-91053 on every upload without it): each required-reason API the
// app's Swift uses is declared, so a new use cannot ship undeclared. tools/check-release.sh checks the bundle has it.
test("the privacy manifest declares every required-reason API the app's Swift uses", () => {
  const manifest = read("app/App/Sources/PrivacyInfo.xcprivacy");
  const sources = [...swiftFiles("swift/Sources"), ...swiftFiles("app/App/Sources"), ...swiftFiles("app/vendor/RoundhouseUI/Sources")].map(f => [f, read(f)]);
  const apis = [
    { cat: "NSPrivacyAccessedAPICategoryUserDefaults", uses: /\bUserDefaults\b|@AppStorage\b/ },
    { cat: "NSPrivacyAccessedAPICategorySystemBootTime", uses: /\bsystemUptime\b|\bmach_absolute_time\b/ },
    { cat: "NSPrivacyAccessedAPICategoryDiskSpace", uses: /volumeAvailableCapacity|NSFileSystemFreeSize|systemFreeSize/ },
    { cat: "NSPrivacyAccessedAPICategoryFileTimestamp", uses: /\.(creationDate|modificationDate|contentModificationDate)Key?\b|\bNSFileModificationDate\b|\bNSFileCreationDate\b/ },
  ];
  for (const { cat, uses } of apis) {
    const users = sources.filter(([, s]) => uses.test(s)).map(([f]) => f);
    if (users.length) assert.ok(manifest.includes(`<string>${cat}</string>`), `${cat} missing from PrivacyInfo.xcprivacy (used by ${users.join(", ")})`);
  }
  assert.match(read("app/tools/check-release.sh"), /PrivacyInfo\.xcprivacy/);
});

// Since story #325 the Mac build failed: automatic signing with the App Store Connect key cannot add the App Group to the
// profiles. The Mac ("Designed for iPad") hosts no iOS widgets, so build-mac.sh generates from project-nowidget.yml, which drops
// the widget extension and the App Group from RoundhouseChat. project.yml keeps both; build-ipad.sh picks one (tests/build-ipad.test.mjs).
test("build-mac.sh builds without the widget extension and the App Group", () => {
  assert.match(read("app/tools/build-mac.sh"), /^xcodegen generate --spec project-nowidget\.yml\b/m);
  const mac = read("app/App/project-nowidget.yml");
  assert.match(mac, /^include:\n {2}- project\.yml$/m);
  assert.match(mac, /^ {4}dependencies:REPLACE: \[\]$/m);
  assert.match(mac, /^ {4}entitlements:REPLACE:$/m);
  assert.doesNotMatch(mac, /application-groups/);
  assert.match(mac, /RHWidgets: false/);
  assert.match(read("app/App/project.yml"), /- target: RoundhouseWidgets\n\s+embed: true/);
});
