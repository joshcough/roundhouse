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

/** GET one App Store Connect path. Throws with a plain reason (never the key or the token). */
async function get(path, params, auth) {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}?${new URLSearchParams(params)}`, {
    headers: { authorization: `Bearer ${token(auth)}` }, signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw new Error(`Apple answered ${res.status}`);
  return res.json();
}

/** GET /v1/bundleIds for these ids, with their capabilities. */
const askApple = (ids, auth) =>
  get("/v1/bundleIds", { "filter[identifier]": ids.join(","), include: "bundleIdCapabilities", limit: "200" }, auth);

/** The active development profiles at Apple, with their App IDs. Their entitlements show which groups an App ID has. */
const askProfiles = auth => get("/v1/profiles", { "filter[profileType]": "IOS_APP_DEVELOPMENT", "filter[profileState]": "ACTIVE",
  include: "bundleId", limit: "200" }, auth);

/** The ids whose App ID has App Groups switched on but not this group (to-do #2193): the box is ticked, the group was never
 *  assigned (Configure, select it, Assign). The public API does not show the assignment; an active development profile for
 *  the id does, since Apple writes the App ID's groups into it. Without such a profile nothing is known: no id is named. */
export function groupNotAssigned(answer, ids, group) {
  const idOf = new Map((answer.included ?? []).filter(b => b.type === "bundleIds").map(b => [b.id, b.attributes?.identifier]));
  return ids.filter(id => (answer.data ?? []).some(p => {
    if (idOf.get(p.relationships?.bundleId?.data?.id) !== id || !p.attributes?.profileContent) return false;
    const text = Buffer.from(p.attributes.profileContent, "base64").toString("latin1");
    const groups = text.match(/<key>com\.apple\.security\.application-groups<\/key>\s*<array>([\s\S]*?)<\/array>/)?.[1];
    return groups !== undefined && !groups.includes(`<string>${group}</string>`);
  }));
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
      const auth = { keyId: env.ASC_KEY_ID, issuer: env.ASC_ISSUER_ID, key };
      const missing = missingAppGroups(await askApple(ids, auth), ids);
      if (missing.length) return `no Apple does not have App Groups switched on for ${missing.join(" and ")}`;
      let unassigned = [];
      try { unassigned = groupNotAssigned(await askProfiles(auth), ids, group); } catch { /* the capability answer stands */ }
      return unassigned.length
        ? `no App Groups is switched on but ${group} is not assigned to ${unassigned.join(" and ")} (App Groups, Configure, select it, Assign)`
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
