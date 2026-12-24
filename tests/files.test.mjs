// tests/files.test.mjs — story #277: any file for Claude from the chat (bridge/files.mjs). The iPhone and iPad upload it
// (POST /v1/file: kept under <state>/files by the bridge's own name; the "(file: …)" line); the Mac's board asks for a
// dropped file's path instead (POST /v1/board/paths: Finder's selection, else Spotlight; the keyed board only).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import * as httpx from "./helpers/http-request.mjs";
import {readFileSync, writeFileSync, mkdirSync, utimesSync, readdirSync, statSync} from "node:fs";
import path from "node:path";
import {keptExt, shownName, sizeText, fileLine, FILE_LINE_RE, keepFile, pathsAsk, fromSelection, fromSpotlight, dropPaths, FILE_MAX, FILES_PER_MIN} from "../bridge/files.mjs";
import {boardRouteOk, appBoardRouteOk, boardLocalRouteOk, APP_BOARD_MAC_ONLY, MESSAGE_SHOTS_MAX, BOARD_SHOTS_PER_MIN, BOARD_TEXT_MAX} from "../bridge/board.mjs";
import {startBridgeProc} from "./helpers/bridge-proc.mjs";
import {tempDir} from "./helpers/temp.mjs";
import {formatRows} from "../tools/ear-core.mjs";

const RUN = new URL("./helpers/run-bridge-profile.mjs", import.meta.url).pathname;
const FINDER = new URL("./helpers/fake-finder.mjs", import.meta.url).pathname, MDFIND = new URL("./helpers/fake-mdfind.mjs", import.meta.url).pathname;

test("one message takes 20 pictures or files: the board, the app and the bridge hold one number, and the caps a minute and the text take them", () => {
  const src = p => readFileSync(new URL("../" + p, import.meta.url), "utf8");
  const num = (p, re) => { const m = src(p).match(re); assert.ok(m, p + " has " + re); return +m[1]; };
  assert.equal(MESSAGE_SHOTS_MAX, 20);
  assert.equal(num("board/src/Component/ShotHelpers.purs", /^maxShots = (\d+)$/m), MESSAGE_SHOTS_MAX, "the board's maxShots");
  assert.equal(num("swift/Sources/BridgeChat/Texts.swift", /enum ShotText \{[^}]*?static let max = (\d+)/), MESSAGE_SHOTS_MAX, "the app's ShotText.max");
  const shell = src("app/App/Sources/BoardShell.swift");
  assert.match(shell, /maxSelectionCount: ShotText\.max,/, "the app's photo picker"); assert.match(shell, /urls\.prefix\(ShotText\.max \+ 1\)/, "the app's file picker");
  for (const [cap, name] of [[BOARD_SHOTS_PER_MIN, "pictures"], [FILES_PER_MIN, "files"]]) assert.ok(cap >= 2 * MESSAGE_SHOTS_MAX, "two full messages of " + name + " a minute");
  const line = "\n(screenshot: /Users/" + "n".repeat(64) + "/.roundhouse-bridge/jobs/state/shots/2026-01-01T00-00-00-000Z-19.jpg)";
  assert.ok(MESSAGE_SHOTS_MAX * line.length < BOARD_TEXT_MAX / 2, "twenty lines leave room for the words");
});

function raw(port, method, p, headers, body) {
  return new Promise((resolve, reject) => {
    const data = body == null ? null : typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
    const r = httpx.request({host: "127.0.0.1", port, method, path: p, agent: false, headers: {host: "127.0.0.1:" + port, ...(headers || {}), ...(data != null ? {"content-length": Buffer.byteLength(data)} : {})}}, res => {
      let text = ""; res.setEncoding("utf8"); res.on("data", d => { text += d; }); res.on("end", () => { let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ } resolve({status: res.statusCode, text, json}); });
    });
    r.on("error", reject); if (data != null) r.write(data); r.end();
  });
}
async function bridge(t, env) {
  const dir = tempDir(t, "nr-files-");
  const {port} = await startBridgeProc(t, {script: RUN, args: ["--jobs-dir", path.join(dir, "jobs"), "--no-claude", "--web", "none"],
    env: {BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9", NR_TEST_PROFILE: "{}", BRIDGE_FINDER_CMD: FINDER, BRIDGE_MDFIND_CMD: MDFIND, ...(env || {})}});
  const b = {port, dir, state: path.join(dir, "jobs", "state"), origin: "http://127.0.0.1:" + port};
  b.req = (method, p, headers, body) => raw(port, method, p, headers, body);
  b.keyed = async (method, p, body, extra) => { b.key = b.key || (/name="board-key" content="([^"]*)"/.exec((await b.req("GET", "/board/")).text) || [])[1]; return b.req(method, p, {"x-board-key": b.key, "sec-fetch-site": "same-origin", ...(method === "POST" ? {origin: b.origin, "content-type": "application/json"} : {}), ...(extra || {})}, body); };
  return b;
}

test("files pure: the kept extension comes from the table only; the shown name is his last segment, cleaned; sizes; the line and its pattern", () => {
  assert.equal(keptExt("Report.PDF"), "pdf"); assert.equal(keptExt("a.tar.gz"), "gz"); assert.equal(keptExt("notes.md"), "md");
  for (const n of ["x.exe", "x.pdf/../../evil", "x.p$f", "Makefile", "", null, ".bashrc", "a.verylongextension"]) assert.equal(keptExt(n), "bin", String(n));
  assert.equal(shownName("../../etc/passwd"), "passwd"); assert.equal(shownName("C:\\x\\y.txt"), "y.txt");
  assert.equal(shownName("Q3 (final)\n.pdf"), "Q3 (final) .pdf"); assert.equal(shownName(""), "file"); assert.equal(shownName("/"), "file");
  assert.equal([...shownName("x".repeat(500))].length, 120);
  assert.deepEqual([0, 512, 1023, 1024, 12288, 2202009, 15728640].map(sizeText), ["0 B", "512 B", "1023 B", "1 KB", "12 KB", "2.1 MB", "15 MB"]);
  const l = fileLine("/s/files/2026-12-18T10-00-00-000Z.pdf", "A, B (1).pdf", 2202009);
  assert.equal(l, "(file: /s/files/2026-12-18T10-00-00-000Z.pdf, A, B (1).pdf, 2.1 MB)");
  const m = [...("x\n" + l).matchAll(FILE_LINE_RE)][0];
  assert.deepEqual([m[1], m[2], m[3]], ["/s/files/2026-12-18T10-00-00-000Z.pdf", "A, B (1).pdf", "2.1 MB"]);
});

test("keepFile: under its folder (0700) as 0600, by a timestamp name; his name never reaches the path; two at once keep both", t => {
  const dir = path.join(tempDir(t, "nr-keep-"), "files"), now = new Date("2026-12-18T10:00:00.000Z");
  const a = keepFile(dir, Buffer.from("one"), "../../../../tmp/evil.sh", now), b = keepFile(dir, Buffer.from("two"), "../../../../tmp/evil.sh", now);
  assert.equal(path.dirname(a.path), dir); assert.equal(path.basename(a.path), "2026-12-18T10-00-00-000Z.sh"); assert.equal(path.basename(b.path), "2026-12-18T10-00-00-000Z-1.sh");
  assert.equal(readFileSync(a.path, "utf8"), "one"); assert.equal(readFileSync(b.path, "utf8"), "two");
  assert.equal(statSync(a.path).mode & 0o777, 0o600, "never executable"); assert.equal(statSync(dir).mode & 0o777, 0o700);
  assert.equal(a.name, "evil.sh"); assert.equal(a.size, 3); assert.equal(a.line, `(file: ${a.path}, evil.sh, 3 B)`);
});

test("paths pure: the ask's names are names; Finder's selection by name and size (a folder by name); Spotlight only when exactly one matches name, size and time", t => {
  assert.ok(pathsAsk({}).error); assert.ok(pathsAsk({files: []}).error); assert.ok(pathsAsk({files: Array(21).fill({name: "a"})}).error);
  for (const name of ["a/b", "..", ".", "", "x\ny"]) assert.ok(pathsAsk({files: [{name}]}).error, name);
  assert.deepEqual(pathsAsk({files: [{name: "a.pdf", size: 3, modified: 9}]}).files, [{name: "a.pdf", size: 3, modified: 9}]);
  const d = tempDir(t, "nr-paths-"), f = path.join(d, "a.pdf"), other = path.join(d, "sub", "a.pdf"), folder = path.join(d, "Plans");
  mkdirSync(path.dirname(other)); mkdirSync(folder);
  writeFileSync(f, "12345"); writeFileSync(other, "1234567");
  const when = new Date("2026-12-01T00:00:00Z"); utimesSync(f, when, when); utimesSync(other, when, when);
  assert.deepEqual(fromSelection([f, folder, "/nope/x.txt"], [{name: "a.pdf", size: 5}, {name: "Plans", size: 96}, {name: "x.txt", size: 1}]), [f, folder, null]);
  assert.deepEqual(fromSelection([f], [{name: "a.pdf", size: 6}]), [null], "same name, other size: not it");
  assert.equal(fromSpotlight([f, other, path.join(d, "a.pdf.bak")], {name: "a.pdf", size: 5, modified: when.getTime()}), f);
  assert.equal(fromSpotlight([f], {name: "a.pdf", size: 5, modified: when.getTime() + 60000}), null, "modified at another time: an older copy");
  writeFileSync(path.join(d, "sub", "b.pdf"), "12345"); mkdirSync(path.join(d, "c")); writeFileSync(path.join(d, "c", "a.pdf"), "12345"); utimesSync(path.join(d, "c", "a.pdf"), when, when);
  assert.equal(fromSpotlight([f, path.join(d, "c", "a.pdf")], {name: "a.pdf", size: 5, modified: when.getTime()}), null, "two that look alike: say nothing rather than guess");
  // a folder (story #277 plan review): Finder's selection by name alone; Spotlight only with its modified time too
  utimesSync(folder, when, when);
  assert.equal(fromSpotlight([folder], {name: "Plans", size: 96, modified: when.getTime()}), folder);
  assert.equal(fromSpotlight([folder], {name: "Plans", size: 96, modified: when.getTime() + 60000}), null, "another folder of that name");
  assert.equal(fromSpotlight([folder], {name: "Plans", size: 96, modified: null}), null, "no time sent: a folder is never named by its name alone");
  mkdirSync(path.join(d, "c", "Plans")); utimesSync(path.join(d, "c", "Plans"), when, when);
  assert.equal(fromSpotlight([folder, path.join(d, "c", "Plans")], {name: "Plans", size: 64, modified: when.getTime()}), null, "two folders alike: say nothing");
});

test("dropPaths: Finder first; Spotlight for the rest; a refused Finder says so and Spotlight still looks", async t => {
  const d = tempDir(t, "nr-drop-"), a = path.join(d, "a.pdf"), b = path.join(d, "b notes.txt");
  writeFileSync(a, "pdf!"); writeFileSync(b, "words");
  const files = [{name: "a.pdf", size: 4, modified: statSync(a).mtimeMs}, {name: "b notes.txt", size: 5, modified: statSync(b).mtimeMs}, {name: "gone.zip", size: 1, modified: null}];
  const env = {BRIDGE_FINDER_CMD: FINDER, BRIDGE_MDFIND_CMD: MDFIND, FAKE_FINDER_SELECTION: JSON.stringify([a]), FAKE_MDFIND: JSON.stringify([b, a])};
  assert.deepEqual(await dropPaths(files, {env}), {paths: [a, b, null], folders: [false, false, false], source: "both"});
  const dir = path.join(d, "Plans"); mkdirSync(dir);
  assert.deepEqual(await dropPaths([{name: "Plans", size: 96, modified: 1}], {env: {...env, FAKE_FINDER_SELECTION: JSON.stringify([dir + "/"])}}), {paths: [dir], folders: [true], source: "finder"}, "a folder: Finder's selection (its trailing slash dropped), said to be a folder");
  const refused = await dropPaths(files.slice(0, 2), {env: {...env, FAKE_FINDER_REFUSED: "1"}});
  assert.deepEqual(refused.paths, [a, b]); assert.equal(refused.source, "spotlight"); assert.match(refused.finderError, /Not authorized/);
});

test("routes: POST /v1/file on both boards; POST /v1/board/paths on the Mac's keyed board only, never the app's board or the relay", () => {
  assert.ok(boardRouteOk("POST", "/v1/file")); assert.ok(appBoardRouteOk("POST", "/v1/file"));
  for (const r of ["GET /v1/file", "POST /v1/files", "POST /v1/file/x"]) assert.ok(!boardRouteOk(...r.split(" ")) && !appBoardRouteOk(...r.split(" ")), r);
  assert.ok(boardLocalRouteOk("POST", "/v1/board/paths")); assert.ok(!boardLocalRouteOk("GET", "/v1/board/paths"));
  assert.ok(!appBoardRouteOk("POST", "/v1/board/paths")); assert.ok(APP_BOARD_MAC_ONLY["/v1/board/paths"]);
});

test("POST /v1/file: kept under files/ byte for byte with the bridge's own name; the line; the board's type and caps; empty and too big refused; nothing kept on a refusal", async t => {
  const b = await bridge(t);
  const filesDir = path.join(b.state, "files"), count = () => { try { return readdirSync(filesDir).length; } catch { return 0; } };
  const bytes = Buffer.from("%PDF-1.4 fake\n");
  const r = await b.req("POST", "/v1/file?name=" + encodeURIComponent("../../My Plan (v2).pdf"), {"content-type": "application/octet-stream"}, bytes);
  assert.equal(r.status, 200, r.text);
  assert.equal(path.dirname(r.json.path), filesDir); assert.match(path.basename(r.json.path), /^\d{4}-\d{2}-\d{2}T[\d-]+Z(-\d+)?\.pdf$/);
  assert.deepEqual(readFileSync(r.json.path), bytes); assert.equal(r.json.name, "My Plan (v2).pdf"); assert.equal(r.json.size, bytes.length);
  assert.equal(r.json.line, `(file: ${r.json.path}, My Plan (v2).pdf, 14 B)`);
  const k = await b.keyed("POST", "/v1/file?name=notes.txt", "hello", {"content-type": "application/octet-stream"});
  assert.equal(k.status, 200, k.text); assert.match(k.json.path, /\.txt$/);
  assert.equal((await b.keyed("POST", "/v1/file?name=notes.txt", "hello", {"content-type": "text/plain"})).status, 415, "the board declares octet-stream");
  const n0 = count();
  assert.equal((await b.req("POST", "/v1/file?name=e.txt", {"content-type": "application/octet-stream"}, "")).status, 400);
  const big = await b.req("POST", "/v1/file?name=big.zip", {"content-type": "application/octet-stream"}, Buffer.alloc(FILE_MAX + 1));
  assert.equal(big.status, 413); assert.equal(big.json.error.message, "too big: a file is at most 10 MB");
  assert.equal(count(), n0, "nothing kept for a refusal");
  // the message carries the line; the watcher's line shows it, so Claude gets the path
  const sent = await b.keyed("POST", "/v1/terminal", {text: "read this\n" + r.json.line});
  assert.equal(sent.status, 200, sent.text);
  const msgs = JSON.parse((await b.req("GET", "/v1/terminal?since=0&app=chat&by=hook")).text).msgs;
  const line = formatRows(msgs.slice(-1)).join("\n");
  assert.ok(line.includes(`(file: ${r.json.path}, My Plan (v2).pdf, 14 B)`), line);
});

test("POST /v1/board/paths: the keyed board gets each dropped file's path (Finder, then Spotlight); a plain or app-board caller is refused; Finder refused is said", async t => {
  const d = tempDir(t, "nr-dropped-"), a = path.join(d, "Q3 report.pdf"), c = path.join(d, "song.m4a");
  writeFileSync(a, "pdf"); writeFileSync(c, "aac!");
  const b = await bridge(t, {FAKE_FINDER_SELECTION: JSON.stringify([a]), FAKE_MDFIND: JSON.stringify([c])});
  const ask = {files: [{name: "Q3 report.pdf", size: 3, modified: statSync(a).mtimeMs}, {name: "song.m4a", size: 4, modified: statSync(c).mtimeMs}, {name: "nowhere.txt", size: 2, modified: 1}]};
  const r = await b.keyed("POST", "/v1/board/paths", ask);
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json, {paths: [a, c, null], folders: [false, false, false], source: "both"});
  assert.equal((await b.req("POST", "/v1/board/paths", {"content-type": "application/json"}, ask)).status, 403, "a program on the Mac without the board's key");
  assert.equal((await b.keyed("POST", "/v1/board/paths", {files: [{name: "../x"}]})).status, 400);
  assert.equal((await b.req("POST", "/v1/board/paths", {"x-nr-board": "app", "x-nr-app": "chat", "content-type": "application/json"}, ask)).status, 403, "the app's board never");
  const nb = await bridge(t, {FAKE_FINDER_REFUSED: "1", FAKE_MDFIND: "[]"});
  const refused = await nb.keyed("POST", "/v1/board/paths", {files: [{name: "Q3 report.pdf", size: 3, modified: 1}]});
  assert.equal(refused.status, 200, refused.text); assert.deepEqual(refused.json, {paths: [null], folders: [false], source: "", finder: "refused"});
});
