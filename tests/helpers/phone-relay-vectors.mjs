// Writes tests/fixtures/phone-relay-vectors.json's bridge half (fixed keys, a sealed prompt, the QR matrices' hashes).
// The "cryptokit" half is made by the Swift package's PhoneRelayTests (run with PHONE_RELAY_WRITE_VECTORS=1) and kept.
// Run: node tests/helpers/phone-relay-vectors.mjs
import fs from "node:fs";
import crypto from "node:crypto";
import * as R from "../../bridge/phonerelay.mjs";
import {qrMatrix} from "../../bridge/qr.mjs";

const file = new URL("../fixtures/phone-relay-vectors.json", import.meta.url).pathname;
let old = {}; try { old = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* first run */ }
const bytes = (n, seed) => Buffer.from(Array.from({length: n}, (_, i) => (seed + i * 7) & 0xff));
const secret = bytes(32, 1), shared = bytes(32, 100), ck = R.channelKeys(shared, secret);
const env = {v: 1, type: "prompt", id: "AAAAAAAAAAAAAAAAAAAAAA", t: 1765600000000, body: {ask: "card-0001", kind: "permission", tool: "Bash", what: "Delete the build folder", command: "rm -rf build", reason: "", repo: "demo", worker: "", expiresAt: 1765600300000, allowable: true}};
const prompt = R.seal(ck.key, "to-phone", env, {nonce: bytes(12, 9)});
// the phone's keys for the code: any valid points will do; these are fixed software keys
const devKey = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}).publicKey, apprKey = crypto.generateKeyPairSync("ec", {namedCurve: "P-256"}).publicKey;
const x963 = k => { const j = k.export({format: "jwk"}); return R.b64u(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")])); };
const phone = old.phone || {x: R.b64u(bytes(32, 50)), device: x963(devKey), approve: x963(apprKey)};
phone.code = R.pairCode(phone.x, phone.device, phone.approve);
const qr = {};
for (const t of ["hello", "rhpair1:" + "A".repeat(43) + ":https://ntfy.sh", "rhpair1:" + "b".repeat(43) + ":https://relay.example.com/some/longer/path-for-testing-version-seven-plus", "x".repeat(200)])
  qr[t.slice(0, 12) + ":" + t.length] = crypto.createHash("sha256").update(qrMatrix(t).join("\n")).digest("hex").slice(0, 16);
const out = {note: "Shared by tests/phone-relay.test.mjs and swift/Tests/BridgeChatTests/PhoneRelayTests.swift. Regenerate: node tests/helpers/phone-relay-vectors.mjs",
  secret: R.b64u(secret), shared: R.b64u(shared), pairTopic: R.pairKeys(secret).topic, pairKey: R.b64u(R.pairKeys(secret).key),
  channelKey: R.b64u(ck.key), toPhone: ck.toPhone, toBridge: ck.toBridge, pid: ck.pid,
  prompt: {body: prompt.body, ph: R.promptHash(prompt.plain), ask: env.body.ask},
  phone, qr, ...(old.cryptokit ? {cryptokit: old.cryptokit} : {})};
fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log("wrote " + file);
