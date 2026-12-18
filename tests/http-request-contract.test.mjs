// Contract: no test makes a raw http.request / http.get (or https) call except through
// tests/helpers/http-request.mjs, which always passes agent:false (see that file for why). A direct call is
// tolerated only when `agent: false` is on the same line.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const self = fileURLToPath(import.meta.url);
const root = path.dirname(self);
const HELPER = path.join(root, "helpers", "http-request.mjs");

const walk = dir => fs.readdirSync(dir, {withFileTypes: true}).flatMap(e => {
  const p = path.join(dir, e.name);
  if (e.isDirectory()) return e.name === "node_modules" || e.name === "fixtures" ? [] : walk(p);
  return /\.(mjs|js|cjs)$/.test(e.name) ? [p] : [];
});

// http.request( / https.get( / nodeHttp.request( ..., or a named import of request/get from node:http(s).
const DIRECT_CALL = /\b(?:https?|nodeHttps?)\s*\.\s*(?:request|get)\s*\(/;
const NAMED_IMPORT = /import\s*\{[^}]*\b(?:request|get)\b[^}]*\}\s*from\s*["'](?:node:)?https?["']/;

test("no test calls http.request or http.get without agent:false; use tests/helpers/http-request.mjs", () => {
  const bad = [];
  for (const f of walk(root)) {
    if (f === HELPER || f === self) continue;
    const src = fs.readFileSync(f, "utf8");
    if (NAMED_IMPORT.test(src) || src.split("\n").some(l => DIRECT_CALL.test(l) && !/agent:\s*false/.test(l))) bad.push(path.relative(root, f));
  }
  assert.deepEqual(bad, [], "raw http request calls (use helpers/http-request.mjs): " + bad.join(", "));
});

test("the helper always passes agent:false", () => {
  const src = fs.readFileSync(HELPER, "utf8");
  assert.match(src, /request = \(opts, cb\) => nodeHttp\.request\(\{\.\.\.opts, agent: false\}/);
  assert.match(src, /get = \(opts, cb\) => nodeHttp\.get\(\{\.\.\.opts, agent: false\}/);
});
