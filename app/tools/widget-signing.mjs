#!/usr/bin/env node
// Can this Mac sign the app with its widget? Used by tools/build-ipad.sh (to-do #2112). Read-only: it never changes
// anything at Apple.
//   node tools/widget-signing.mjs <app id> <widget extension id> <app group>
// Prints "yes <why>" or "no <why>" and exits 0. With ASC_KEY_ID, ASC_ISSUER_ID and ASC_KEY_FILE it asks App Store Connect
// whether both App IDs have App Groups; without them, or when Apple cannot be asked, it looks at the provisioning profiles
// on this Mac. In doubt the answer is no: a build without the widget always signs.
import { sign } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const b64 = v => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");

function token({ keyId, issuer, key }) {
  const now = Math.floor(Date.now() / 1000);
  const body = `${b64({ alg: "ES256", kid: keyId, typ: "JWT" })}.${b64({ iss: issuer, iat: now, exp: now + 300, aud: "appstoreconnect-v1" })}`;
  return `${body}.${sign("sha256", Buffer.from(body), { key, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
}

/** GET /v1/bundleIds for these ids, with their capabilities. Throws with a plain reason (never the key or the token). */
async function askApple(ids, auth) {
  const q = new URLSearchParams({ "filter[identifier]": ids.join(","), include: "bundleIdCapabilities", limit: "200" });
  const res = await fetch(`https://api.appstoreconnect.apple.com/v1/bundleIds?${q}`, {
    headers: { authorization: `Bearer ${token(auth)}` }, signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Apple answered ${res.status}`);
  return res.json();
}

/** The ids that lack an App ID or its App Groups capability. The filter also matches longer ids, so compare exactly. */
export function missingAppGroups(answer, ids) {
  const groups = new Set((answer.included ?? [])
    .filter(c => c.type === "bundleIdCapabilities" && c.attributes?.capabilityType === "APP_GROUPS").map(c => c.id));
  return ids.filter(id => !(answer.data ?? []).some(b => b.attributes?.identifier === id
    && (b.relationships?.bundleIdCapabilities?.data ?? []).some(c => groups.has(c.id))));
}

/** Does this .mobileprovision (a signed file with a plain XML plist inside) cover the App ID and the group today? */
export function profileCovers(text, id, group, now = Date.now()) {
  const value = (key, tag) => text.match(new RegExp(`<key>${key}</key>\\s*<${tag}>([\\s\\S]*?)</${tag}>`))?.[1];
  const appId = value("application-identifier", "string") ?? "";
  return appId.slice(appId.indexOf(".") + 1) === id   // <team id>.<app id>
    && Date.parse(value("ExpirationDate", "date") ?? "") > now
    && (value("com\\.apple\\.security\\.application-groups", "array") ?? "").includes(`<string>${group}</string>`);
}

function localProfiles(home) {
  const dirs = ["Library/Developer/Xcode/UserData/Provisioning Profiles", "Library/MobileDevice/Provisioning Profiles"];
  return dirs.flatMap(d => {
    let names = [];
    try { names = readdirSync(join(home, d)); } catch { /* no such folder */ }
    return names.filter(n => n.endsWith(".mobileprovision")).map(n => readFileSync(join(home, d, n), "latin1"));
  });
}

async function decide(ids, group, env) {
  let noAnswer = "there is no App Store Connect key on this Mac";
  if (env.ASC_KEY_ID && env.ASC_ISSUER_ID && env.ASC_KEY_FILE) {
    try {
      const key = readFileSync(env.ASC_KEY_FILE, "utf8");
      const missing = missingAppGroups(await askApple(ids, { keyId: env.ASC_KEY_ID, issuer: env.ASC_ISSUER_ID, key }), ids);
      return missing.length ? `no Apple does not have App Groups switched on for ${missing.join(" and ")}`
        : "yes Apple has App Groups switched on for the app and the widget";
    } catch (e) {
      noAnswer = `Apple could not be asked (${typeof e.code === "string" ? e.code : e.message})`;
    }
  }
  const profiles = localProfiles(env.HOME || homedir());
  const covered = ids.every(id => profiles.some(p => profileCovers(p, id, group)));
  return covered ? "yes the provisioning profiles on this Mac carry the App Group"
    : `no ${noAnswer} and no provisioning profiles here carry the App Group`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [app, widget, group] = process.argv.slice(2);
  if (!group) { console.error("usage: widget-signing.mjs <app id> <widget extension id> <app group>"); process.exit(2); }
  console.log(await decide([app, widget], group, process.env));
}
