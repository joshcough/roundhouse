// To-do #3622: a `.default` web session and URLSession.shared write each request's headers, keys included, to
// Library/Caches/<app>/Cache.db. The library and the app make their sessions with PrivateWeb (swift/Sources/Accounts) only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";

const root = new URL("../", import.meta.url);
// Tests are not read: they talk to stubs, with made-up keys.
const folders = ["swift/Sources", "app/App/Sources", "app/App/Shared", "app/App/Widgets"];
const allowed = {
  "swift/Sources/Accounts/PrivateWeb.swift": "the builder: the one place a configuration is made, with everything that keeps something turned off",
};

const forbidden = [
  /\bURLSession\s*\.\s*shared\b/,
  /\bURLSession\??\s*=\s*\.\s*shared\b/,                                       // a default argument or a typed property
  /\bURLSessionConfiguration\s*(\.\s*(default|ephemeral|background|init)\b|\()/,
  /\bURLSessionConfiguration\??\s*=\s*\.\s*(default|ephemeral|background)\b/,
  /\bURLSession\s*(\.\s*init\s*)?\(\s*configuration\s*:\s*\.\s*(default|ephemeral|background)\b/,
  /\bAsyncImage\s*\(/,                                                         // loads through URLSession.shared
];
const code = s => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
const breaks = s => forbidden.some(r => r.test(code(s)));

test("web sessions are made by PrivateWeb, never with a cache on disk", () => {
  const files = folders.flatMap(f => readdirSync(new URL(f, root), { recursive: true }).filter(n => n.endsWith(".swift")).map(n => `${f}/${n}`));
  assert.ok(files.length > 100, `only ${files.length} Swift files found`);
  const bad = files.filter(f => breaks(readFileSync(new URL(f, root), "utf8")));
  assert.deepEqual(bad.filter(f => !allowed[f]), [], "use PrivateWeb.session, or URLSession(configuration: PrivateWeb.configuration())");
  assert.deepEqual(Object.keys(allowed).filter(f => !bad.includes(f)), [], "no longer needs its place on the allow-list");
});

test("the check knows the forms a session is written in", () => {
  for (const s of ["URLSession.shared.data(for: r)", "init(session: URLSession = .shared)", "let c = URLSessionConfiguration.default",
    "let c: URLSessionConfiguration = .default", "URLSession(configuration: .default)", "URLSession(\n  configuration: .ephemeral)",
    "AsyncImage(url: u)", "let u = \"http://a\"; URLSession.shared.x()"]) assert.ok(breaks(s), s);
  for (const s of ["PrivateWeb.session.data(for: r)", "URLSession(configuration: PrivateWeb.configuration())", "/// not URLSession.shared",
    "x()   // URLSession.shared", "WKWebViewConfiguration()", "config.websiteDataStore = .default()"]) assert.ok(!breaks(s), s);
});

test("the app empties the old caches before anything else at its start", () => {
  const app = readFileSync(new URL("app/App/Sources/RoundhouseChatApp.swift", root), "utf8");
  assert.match(app, /\n    init\(\) \{\n        PrivateWeb\.emptyOldCaches\(\)/);
});
