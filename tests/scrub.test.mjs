// The tree names no person or product it should not: this greps every tracked text file for the words below and fails on
// any hit that tests/scrub-allowlist.json does not explain. Each allowlist entry says where (files: exact paths, "dir/"
// prefixes, or "*"), what text (pattern: a regex matched against the line; every match is removed before the line is
// searched again) and why (reason). An entry nothing uses is itself a failure, so the list cannot rot.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const FORBIDDEN = [
  ["a person's name", /josh/i],          // also catches joshcough
  ["a product name", /night roll/i],
  ["a product name", /fretworks/i],
  ["a product id", /NightRoll/],         // case-sensitive: the Swift identifiers and the app target
  ["a product id", /night-roll/i],       // folder, repo and app-id spellings
  ["a product id", /nightroll/i],        // launchd labels, keychain items, log files
  ["a private repo name", /claude-bridge/i],          // the repo Roundhouse was imported from: only functional spellings
  ["a private machine setup", /\bwork[- ]?mac/i],    // "work Mac", "Work-Mac", "work-MacBook"
  ["a private machine setup", /\bwork claudes?\b/i], // a second Claude named after that machine
];
const SELF = ["tests/scrub.test.mjs", "tests/scrub-allowlist.json"]; // they spell the words out to search for them
// Built files (bridge/board/, the vendored copies under app/vendor/) are made on main only, from sources this test
// reads: a branch cannot change them (tools/built-files.mjs --guard), so a word a branch removes from a source would
// still stand in main's copy until the merge rebuilds it. They are skipped here; their sources are not.
const BUILT = ["bridge/board/", "app/vendor/Board/", "app/vendor/BridgeChat/", "app/vendor/tests/"];
const allow = JSON.parse(readFileSync(join(root, "tests", "scrub-allowlist.json"), "utf8"));

const covers = (entry, file) => entry.files.some(f => f === "*" || f === file || (f.endsWith("/") && file.startsWith(f)));

test("every allowlist entry has a reason, files and a valid pattern", () => {
  for (const e of allow) {
    assert.ok(typeof e.reason === "string" && e.reason.length >= 10, `an entry has no reason: ${JSON.stringify(e)}`);
    assert.ok(Array.isArray(e.files) && e.files.length > 0, `an entry has no files: ${e.reason}`);
    assert.doesNotThrow(() => new RegExp(e.pattern), `bad pattern: ${e.pattern}`);
  }
});

test("the tree names no person or product outside tests/scrub-allowlist.json", () => {
  const ls = spawnSync("git", ["-C", root, "ls-files", "-z"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  assert.equal(ls.status, 0, ls.stderr);
  const used = new Set(), bad = [];
  for (const file of ls.stdout.split("\0").filter(f => f && !SELF.includes(f) && !BUILT.some(b => f.startsWith(b)))) {
    let text;
    try { text = readFileSync(join(root, file)); } catch { continue; }       // a deleted-but-tracked path, or a submodule
    if (text.includes(0)) continue;                                           // binary
    const lines = text.toString("utf8").split("\n");
    const entries = allow.filter(e => covers(e, file));
    lines.forEach((line, i) => {
      let rest = line;
      for (const e of entries) {
        const re = new RegExp(e.pattern, "g");
        const next = rest.replace(re, "");
        if (next !== rest) used.add(e);
        rest = next;
      }
      for (const [what, re] of FORBIDDEN) if (re.test(rest)) bad.push(`${file}:${i + 1}: ${what} (${re}): ${line.trim().slice(0, 120)}`);
    });
  }
  assert.deepEqual(bad.slice(0, Number(process.env.SCRUB_SHOW) || 40), [], `${bad.length} hit(s) outside the allowlist`);
  const stale = allow.filter(e => !used.has(e)).map(e => `${e.files.join(",")} /${e.pattern}/`);
  assert.deepEqual(stale, [], "allowlist entries nothing matches any more: delete them");
});

// Commit identities: every commit this branch adds (SCRUB_BASE..HEAD; CI's emails job sets SCRUB_BASE to the PR's base or
// the push's "before") is authored and committed by the public address or a GitHub noreply one, never another address.
// Without SCRUB_BASE it checks origin/main..HEAD when origin/main exists, else it skips (a shallow checkout).
const OK_EMAIL = [/^joshcough@gmail\.com$/, /^noreply@github\.com$/, /@users\.noreply\.github\.com$/];
const badEmails = text => [...new Set(text.split("\n").map(l => l.trim()).filter(Boolean))].filter(e => !OK_EMAIL.some(re => re.test(e)));

test("the email rule: the public address and GitHub noreply pass, any other address fails", () => {
  assert.deepEqual(badEmails("joshcough@gmail.com\nnoreply@github.com\n123+x@users.noreply.github.com\n"), []);
  assert.deepEqual(badEmails("joshcough@gmail.com\nsomeone@example.com\nsomeone@example.com"), ["someone@example.com"]);
});

test("every commit on this branch is authored and committed by an allowed address", t => {
  const git = (...a) => spawnSync("git", ["-C", root, ...a], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const set = process.env.SCRUB_BASE, base = set || "origin/main";
  if (git("rev-parse", "--verify", "--quiet", base + "^{commit}").status !== 0) {
    assert.ok(!set, `SCRUB_BASE=${set} is not a commit here (fetch the full history)`);
    t.skip("no origin/main here (a shallow checkout): CI's emails job checks the range");
    return;
  }
  const log = git("log", "--format=%ae%n%ce", base + "..HEAD");
  assert.equal(log.status, 0, log.stderr);
  assert.deepEqual(badEmails(log.stdout), [], "commits by an address other than the public one or a GitHub noreply");
});

test("the built-file folders skipped above are the ones tools/built-files.mjs names", async () => {
  const {BUILT: theirs} = await import("../tools/built-files.mjs");
  assert.deepEqual(BUILT, theirs);
});
