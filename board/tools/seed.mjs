// board/tools/seed.mjs: fills a THROWAWAY bridge with agents, to-dos (with waits), changes and a short conversation,
// through the bridge's own CLI (main() via tests/helpers/run-bridge.mjs --agent-start ... --port N), as the plan's proofs ask.
//   node board/tools/seed.mjs <port>
// Never point it at the live bridge: it refuses 8787.
import {spawnSync} from "node:child_process";
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {fileURLToPath} from "node:url";
import {jiraIssue} from "../../tools/todo-sources-poll.mjs";

// a small grey-on-blue PNG of w x h (no image tools needed), for the seeded pictures
export function pngOf(w, h) {
  const crcT = Array.from({length: 256}, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = b => { let c = 0xFFFFFFFF; for (const x of b) c = crcT[(c ^ x) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3, band = ((x >> 4) + (y >> 4)) & 1; raw[o] = band ? 0x5B : 0x16; raw[o + 1] = band ? 0x78 : 0x1C; raw[o + 2] = band ? 0xE8 : 0x30; } }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

// Story #322: a made-up repo "shop-api" in `dir` (main, and a worktree on rate-limit with committed and uncommitted work,
// a long line, a too-big file, a .env and a new file), so Changes on w1 and on !41 has something real to read. Answers
// {repo, wt}; dev.mjs names the repo in the throwaway bridge's watchers.json (the repos the diff route may read).
export function seedDiffRepo(dir) {
  const env = {...process.env, GIT_AUTHOR_NAME: "Dev", GIT_AUTHOR_EMAIL: "dev@example.com", GIT_COMMITTER_NAME: "Dev", GIT_COMMITTER_EMAIL: "dev@example.com", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1"};
  const git = (cwd, ...a) => { const r = spawnSync("git", a, {cwd, env, encoding: "utf8"}); if (r.status !== 0) throw new Error("git " + a.join(" ") + ": " + r.stderr); };
  const repo = path.join(dir, "shop-api"), wt = path.join(dir, "shop-api-wt", "rate-limit");
  mkdirSync(path.join(repo, "src"), {recursive: true});
  const limit = ["export const LIMIT = 100;", "", "export function allow(count: number): boolean {", "  if (count > LIMIT) return false;", "  return true;", "}", ""].join("\n");
  writeFileSync(path.join(repo, "src", "limit.ts"), limit);
  writeFileSync(path.join(repo, "README.md"), "# shop-api\n\nThe shop's API.\n");
  git(repo, "init", "-q", "-b", "main"); git(repo, "add", "-A"); git(repo, "commit", "-q", "-m", "base");
  git(repo, "worktree", "add", "-q", "-b", "rate-limit", wt);
  writeFileSync(path.join(wt, "src", "limit.ts"), ["export const LIMIT = 60; // per minute, per key", "", "export function allow(count: number, burst = 0): boolean {", "  if (count > LIMIT + burst) return false;", "  return true;", "}", "", "export const HELP = \"Too many requests: wait a minute and try again. The limit is per key, so a second key gets its own sixty requests, and a burst allowance can be set per route when a client needs it.\";", ""].join("\n"));
  writeFileSync(path.join(wt, "src", "limit.test.ts"), ["import {allow} from \"./limit\";", "", "test(\"over the limit\", () => {", "  expect(allow(61)).toBe(false);", "});", ""].join("\n"));
  writeFileSync(path.join(wt, "src", "fixtures.json"), JSON.stringify(Array.from({length: 2100}, (_, i) => ({key: "k" + i, count: i})), null, 1));
  writeFileSync(path.join(wt, ".env"), "SHOP_API_TOKEN=made-up-not-real\n");
  git(wt, "add", "-A"); git(wt, "commit", "-q", "-m", "rate limit");
  writeFileSync(path.join(wt, "README.md"), "# shop-api\n\nThe shop's API, now rate limited (60 a minute per key).\n");
  writeFileSync(path.join(wt, "NOTES.md"), "Try a sliding window next.\n");
  return {repo, wt};
}

const SERVER = fileURLToPath(new URL("../../tests/helpers/run-bridge.mjs", import.meta.url)); // bridge/server.mjs main() with the neutral test profile
export function seed(port, diffWt = "") {
  if (+port === 8787) throw new Error("seed.mjs never writes to the live bridge (8787)");
  // run out of any git checkout (cwd: tmpdir), so --todo-add fills in no worktree of its own
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
  run("--agent-start", "w1", "--label", "Piano store build", "--model", "opus", "--brief", "Build and sign the Piano app for the store.", "--repo", "shop-api", "--branch", "rate-limit", "--worktree", diffWt || "/Users/me/work/wt/shop-api-rate-limit", "--from-msg", "2001"); // #2001 (story #322: dev.mjs gives a real worktree, so Changes reads it): its links (the change fills by its agent field)
  run("--agent-status", "w1", "signing the build");
  run("--agent-msg", "w1", "--from", "main", "Sign with the store profile, then upload.");
  run("--agent-msg", "w1", "--from", "agent", "Signed. Uploading build 41 now.");
  run("--agent-start", "w2", "--label", "Retro sync build", "--model", "sonnet", "--brief", "Sync Retro saves through iCloud.");
  run("--agent-done", "w2", "--state", "stopped", "--report", "Stopped: the iCloud container is missing.");
  run("--agent-start", "w3", "--label", "Docs sweep", "--model", "sonnet", "--brief", "Sweep the docs.");
  run("--agent-done", "w3", "--report", "Swept **README** and the architecture page:\n- fixed 3 dead links\n- `docs/HELP.md` rebuilt\n\nSee [the diff](https://example.org/diff).");
  const pics = mkdtempSync(path.join(tmpdir(), "nr-board-seed-"));
  try {
    const shot = path.join(pics, "shot.png"); writeFileSync(shot, pngOf(160, 96));
    run("--agent-image", "w3", shot);
    run("--say", "**Build 41** is signed:\n- uploaded to TestFlight\n- `NR Store Test` installed\n\nScreenshot below; [release notes](https://example.org/notes). <b>not bold</b>", "--image", shot, "--app", "chat");
  } finally { rmSync(pics, {recursive: true, force: true}); }
  run("--agent-update", "w3", "--repo", "docs", "--branch", "docs-sweep", "--commits", "1a2b3c4d,5e6f7a8b");
  run("--agent-queued", "w4", "--label", "Tuner icons", "--model", "sonnet");
  run("--agent-start", "w5", "--label", "Metronome sound pass", "--model", "sonnet", "--brief", "Swap the metronome clicks for the new samples."); // story #151: a paused agent (Stop works on it too)
  run("--agent-paused", "w5");
  run("--change-upsert", "shop-api!41", "--title", "Rate limiter", "--state", "open", "--url", "https://git.example/shop-api/-/merge_requests/41", "--repo", "shop-api", "--ref", "!41", "--source", "rate-limit", "--target", "main", "--pipeline", "running", "--approvals", "1/2", "--comments", "2/5", "--agent", "w1");
  run("--change-upsert", "shop-api!42", "--title", "Rate limiter: config", "--state", "draft", "--repo", "shop-api", "--ref", "!42", "--source", "rate-limit-config", "--target", "rate-limit", "--parent", "shop-api!41", "--pipeline", "failed", "--conflicts", "yes");
  run("--change-upsert", "shop-api!43", "--title", "Rate limiter: docs", "--state", "open", "--repo", "shop-api", "--ref", "!43", "--source", "rate-limit-docs", "--target", "rate-limit-config", "--parent", "shop-api!42", "--pipeline", "passed"); // #2026: a third in the stack (the MR graph)
  run("--change-upsert", "lib-core#7", "--title", "Parse dates in the user's zone", "--state", "open", "--repo", "lib-core", "--ref", "#7", "--source", "fix/zones", "--target", "main", "--url", "https://git.example/lib-core/pull/7", "--pipeline", "passed", "--author", "dana", "--role", "review"); // #1997: asked to review
  run("--change-upsert", "infra#5", "--title", "Bump the runner image", "--state", "open", "--repo", "infra", "--ref", "#5", "--source", "chore/runner", "--target", "main", "--author", "lee", "--role", "watch"); // in a watched repo
  run("--change-upsert", "shop-api!39", "--title", "Old cleanup", "--state", "merged", "--repo", "shop-api", "--ref", "!39");
  run("--change-upsert", "shop-api!38", "--title", "Try a second cache", "--state", "closed", "--repo", "shop-api", "--ref", "!38"); // story #246: a closed one beside the merged one (both hidden by default)
  run("--change-upsert", "old-tool!3", "--title", "Kept despite the filters", "--state", "open", "--repo", "old-tool", "--ref", "!3", "--keep", "yes"); // #1998: a pinned, filtered row
  run("--change-upsert", "old-tool!2", "--title", "Swept by the filter", "--state", "open", "--repo", "old-tool", "--ref", "!2");
  run("--change-filters", "--ignore-add", "old-tool"); // sweeps !2: hidden {repo: 1}
  run("--todo-add", "Create the Piano app record in App Store Connect", "--kind", "for-you", "--from-msg", "1890", "--why", "the store build cannot upload until the app has a record.", "--step", "Open https://appstoreconnect.apple.com/apps", "--step", "Tap + then New App; bundle id `com.roundhouse.piano`", "--step", "Copy the new app's Apple ID", "--step-input", "Apple ID (the number)", "--step", "!Tell Claude the record exists", "--done-when", "the Piano record shows under Apps."); // to-do #283: the detail as parts; #295: an input step and a tell step
  run("--todo-add", "Upload the Piano build", "--kind", "for-claude", "--waits-on", "1,agent:w1", "--from-agent", "w1", "--repo", "piano-app", "--branch", "store-build", "--worktree", "/Users/me/work/wt/piano-store", "--commit", "4f2a9c1", "--detail", "Why: build 41 is signed and waits for the record.\nSteps: run tools/testflight.sh from the worktree once #1 is ticked.");
  run("--todo-add", "Install the Piano build on your iPad", "--kind", "for-claude", "--waits-on", "2", "--detail", "Steps: nr-install piano once TestFlight has build 41.");
  run("--todo-add", "Test the Piano build on your iPad", "--kind", "for-you", "--waits-on", "3", "--detail", "Steps: open Piano, play the first lesson, check the sound.");
  run("--todo-add", "Ship the rate limiter once it merges", "--kind", "for-claude", "--waits-on", "change:shop-api!41", "--repo", "shop-api", "--branch", "rate-limit", "--files", "src/limit.ts,src/limit.test.ts", "--detail", "Why: the limiter is reviewed but not merged.\nSteps: once !41 merges, tag a release and deploy.");
  run("--todo-add", "Which icon for the store listing?", "--kind", "open");
  run("--todo-add", "Read the sync report", "--kind", "open", "--order", "2", "--from-msg", "1902");
  run("--todo-add", "Turn on iCloud for Retro", "--kind", "for-you", "--detail", "Steps: Settings › your name › iCloud › Apps using iCloud › Retro: on.");
  run("--todo-add", "Pick the change for the first rework run", "--kind", "for-you", "--no-detail"); // an old-style bare row: the detail view says nothing was saved
  run("--todo-done", "8");
  run("--todo-add", "Publish the rate limiter docs", "--kind", "for-claude", "--closes-on", "change:shop-api!43:merged", "--detail", "Why: the docs MR is the last of the rate limiter stack.\nSteps: none; it ticks itself when !43 merges."); // #2026: closes on a change (the MR graph)
  // docs/plans/2026-12-10-jira.md: a Jira snapshot (board/test/fixtures/jira.json's lists) so the dev board offers the Jira lane
  const jiraDir = mkdtempSync(path.join(tmpdir(), "nr-board-jira-"));
  try {
    const fx = JSON.parse(readFileSync(fileURLToPath(new URL("../test/fixtures/jira.json", import.meta.url)), "utf8"));
    const file = path.join(jiraDir, "jira.json");
    writeFileSync(file, JSON.stringify({host: fx.host, lists: fx.lists}));
    run("--jira-sync-file", file);
  } finally { rmSync(jiraDir, {recursive: true, force: true}); }
  // story #149: a made-up stories snapshot (as the Stories watcher sends it) so the dev board's Plan lane has every state:
  // ranked ready, doing (an agent on it), blocked (by an open story; a to-do on it), not ranked, closed with an open
  // criterion, done, dropped, not trusted, one not in the format, text that was cut, and a repo that could not be read
  run("--agent-update", "w1", "--story", "acme/app#14");
  run("--todo-story", "5", "acme/app#16");
  const storiesDir = mkdtempSync(path.join(tmpdir(), "nr-board-stories-"));
  try {
    const file = path.join(storiesDir, "stories.json");
    writeFileSync(file, JSON.stringify(seedStories()));
    run("--stories-sync-file", file);
  } finally { rmSync(storiesDir, {recursive: true, force: true}); }
  run("--say", "A long word that must wrap on a phone: Supercalifragilisticexpialidocious_and_more https://example.com/a/very/long/path/that/never/breaks/at/all/ever and `const aVeryLongIdentifierName = someFunctionCall(withArguments, andMoreArguments)`", "--app", "chat");
  run("--say", "Morning. Two builds are running; the Piano one needs your App Store record first. https://example.org/notes", "--app", "chat");
  run("--status", "signing the Piano build", "--app", "chat");
  // a question card, as the AskUserQuestion hook posts it (a program on this Mac: no browser headers)
  const q = spawnSync(process.execPath, ["-e", `fetch("http://127.0.0.1:${+port}/v1/asks", {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(${JSON.stringify({id: "seed-question-1", kind: "question", app: "chat", questions: [{question: "Which icon for the Piano store listing?", header: "Icon", options: [{label: "Moon", description: "the night-blue one"}, {label: "Keys", description: "the white keys"}]}]})})}).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))`], {encoding: "utf8"});
  if (q.status !== 0) throw new Error("question card: " + q.stderr);
  // docs/plans/2026-12-11-question-expiry.md: a note question that expires with a default (row 12), and one Claude closed itself (row 13)
  run("--say", "The Piano build is uploaded.\nQUESTION: Submit it for review tonight? Options: tonight | tomorrow morning (recommended) [default: tomorrow morning; expires: 2h]\nQUESTION: Add the dark icon too?", "--app", "chat");
  run("--question-close", "13", "--decided", "kept one icon; the dark one can follow");
}
// Story #178 / to-do #989: new comments by others on his own changes (a GitLab MR and a GitHub PR with review rows).
// Separate from seed(): the fixtures and the terminal board's test count the plain seed's rows. Run it after seed().
export function seedReviews(port) {
  if (+port === 8787) throw new Error("seed.mjs never writes to the live bridge (8787)");
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr); return r.stdout; };
  run("--change-upsert", "lib-core#9", "--title", "Cache the zone table", "--state", "open", "--repo", "lib-core", "--ref", "#9", "--source", "perf/zones", "--target", "main", "--url", "https://github.com/acme/lib-core/pull/9", "--pipeline", "passed", "--comments", "1/1", "--role", "mine");
  const dir = mkdtempSync(path.join(tmpdir(), "seed-review-")), file = path.join(dir, "rows.json");
  try {
    const at = Date.now();
    writeFileSync(file, JSON.stringify({source: "review", repos: ["shop-api", "lib-core"], rows: [
      {ext: "review:gitlab:shop-api!41:n1", title: "dana on shop-api!41: Should the limit be per user?", repo: "shop-api", url: "https://git.example/shop-api/-/merge_requests/41#note_1", detail: "Should the limit be per user?\n\nIn shop-api!41: Rate limiter", change: "shop-api!41", at: at - 3600000},
      {ext: "review:gitlab:shop-api!41:n2", title: "lee on shop-api!41: Please add a test for the burst case", repo: "shop-api", url: "https://git.example/shop-api/-/merge_requests/41#note_2", detail: "Please add a test for the burst case\n\nIn shop-api!41: Rate limiter", change: "shop-api!41", at: at - 1800000},
      {ext: "review:github:lib-core#9:c1", title: "kim on lib-core#9: Is the table invalidated on a zone change?", repo: "lib-core", url: "https://github.com/acme/lib-core/pull/9#issuecomment-1", detail: "Is the table invalidated on a zone change?\n\nIn lib-core#9: Cache the zone table", change: "lib-core#9", at: at - 600000}]}));
    run("--todo-sync-file", file);
  } finally { rmSync(dir, {recursive: true, force: true}); }
}
// To-do #1272 ("Some of these to-dos are nasty"): rows in the live shape that made a closed row tall: a 190-character
// title, many waits, a story, closes-on, a long why and steps, a worker. Separate from seed() (its rows are counted).
// Run it after seed() (its waits name seed()'s rows and agent w1). Returns the new rows' numbers.
export function seedLongTodos(port) {
  if (+port === 8787) throw new Error("seed.mjs never writes to the live bridge (8787)");
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
  const idOf = out => +((out.match(/#(\d+)/) || [])[1] || 0);
  const long = "Left from Changelog fragments for piano-app: Defaults I picked: - A fragment counts only when it is added or modified (--diff-filter=d), so the release fold's deletions don't count. - A";
  const ids = [];
  ids.push(idOf(run("--todo-add", long, "--kind", "for-claude", "--waits-on", "1,2,3,4,agent:w1", "--priority", "high", "--story", "acme/app#12", "--why", "The release fold deletes fragments, and the guard counted those deletions as new fragments, so every release PR failed the check for no reason at all.", "--step", "Count only added or modified fragments (--diff-filter=d)", "--step", "Prove it on the last release PR", "--done-when", "a release PR passes the guard with no fragment of its own.")));
  ids.push(idOf(run("--todo-add", "Left from Audit settings: device vs profile: --agent-step --self 1268 was refused, because the number there is the step, not the row. Steps 1 and 2 were then ticked with --self 1 and --self 2", "--kind", "for-claude", "--from-agent", "w1", "--repo", "shop-api", "--branch", "rate-limit", "--worktree", "/Users/me/work/wt/shop-api-rate-limit-with-a-very-long-folder-name", "--closes-on", "change:shop-api!41:merged", "--detail", "Why: " + "the step number and the row number look alike in the CLI, and a worker used the wrong one. ".repeat(6))));
  ids.push(idOf(run("--todo-add", "Supercalifragilisticexpialidocious_a_title_with_one_very_long_unbroken_word_that_never_wraps_anywhere_at_all_in_any_lane_width_even_a_wide_one", "--kind", "for-you", "--waits-on", "2,3", "--detail", "One long unbroken word: the clamp must still stop at 2 lines.")));
  // to-do #2190: a 400-character title, kept whole by the bridge; closed it is 2 lines and "…", opened it is all there
  ids.push(idOf(run("--todo-add", "Play a retro-player#5 track from the very start, then check that the loop point lands on the beat at every tempo the player offers, that the fade at the end of the loop does not click on the iPad's speaker or on headphones, that the next track starts after the right gap, and that the track name, artist and time shown on the screen still match what is playing after a skip back. End.", "--kind", "for-you", "--detail", "A 400-character title: the closed row shows 2 lines, the opened row all of it.")));
  ids.push(idOf(run("--todo-add", "Short title, many waits", "--kind", "for-claude", "--waits-on", "1,2,3,4,5,6,7", "--detail", "Seven waits: the chips overflow into +N.")));
  return ids;
}
// The made-up stories (acme/...): every state the Plan lane draws.
export function seedStories() {
  const url = ref => "https://github.com/" + ref.replace("#", "/issues/");
  const ac = (...xs) => xs.map(([text, done, dropped], i) => ({id: "AC" + (i + 1), text, done: !!done, dropped: !!dropped}));
  const story = (ref, title, more) => ({ref, title, url: url(ref), open: true, trusted: true, rank: null, createdAt: "2026-12-01T10:00:00Z", why: "", criteria: [], notes: "", other: [], flags: [], format: false, blockedBy: [], blocks: [], prs: [], ...more});
  const stories = [
    story("acme/app#12", "Sign in with a passkey", {rank: 1, why: "People forget passwords and the reset mail lands in spam. A passkey signs in with the face or the finger the phone already knows.", criteria: ac(["The sign-in screen offers Use a passkey first", true], ["A new account can add a passkey in Settings", true], ["Sign-in with a passkey works offline after the first time"], ["The old password still works until the user removes it"], ["Screenshots at phone and tablet width"]), notes: "Plan: docs/plans/passkeys.md. Out of scope: shared family accounts.", blocks: [{ref: "acme/app#16", open: true, title: "Remember the last screen after a restart"}]}),
    story("acme/app#14", "Export a song as a sheet-music PDF", {rank: 2, why: "Teachers ask for paper copies; today the only way out is a screenshot.", criteria: ac(["Share › PDF writes one page per 16 bars", true], ["Titles and tempo print in the header"], ["A song of 200 bars exports in under 5 seconds"]), prs: [{number: 88, url: "https://github.com/acme/app/pull/88", state: "open", branch: "pdf-export"}]}),
    story("acme/app#16", "Remember the last screen after a restart", {rank: 3, why: "After an update the app opens on Home, and the user has to find the song again.", criteria: ac(["The app reopens on the screen it was closed on"], ["A song that was deleted meanwhile opens Home with a note"]), blockedBy: [{ref: "acme/app#12", open: true, title: "Sign in with a passkey"}, {ref: "acme/tools#40", open: true}]}),
    story("acme/tools#7", "Nightly backups of the song library", {rank: 4, why: "One lost laptop would lose every song; there is no copy anywhere else.", criteria: ac(["A backup runs every night at 02:00", false], ["Restoring a backup is one command", false], ["A failed backup adds a to-do", false], ["Old backups are kept for 30 days", false, true])}),
    story("acme/tools#9", "A setup checklist for a new Mac", {rank: 5, trusted: true, flags: ["no-criteria"], format: true, why: "Setting up a second Mac took a whole afternoon of guessing."}),
    story("acme/app#21", "Dark icon for the home screen", {why: "Asked for in three reviews.", criteria: ac(["The dark icon follows the system setting"], ["Both icons pass the store's checks"]), createdAt: "2026-12-05T09:00:00Z"}),
    story("acme/app#23", "Please add a cat mode", {trusted: false, createdAt: "2026-12-09T09:00:00Z"}),
    story("acme/app#9", "Tap tempo in the metronome", {open: false, reason: "completed", closedAt: "2026-12-14T16:00:00Z", why: "Typing a tempo while holding an instrument is awkward.", criteria: ac(["Four taps set the tempo", true], ["The tempo shows while tapping", false])}),
    story("acme/app#5", "Count-in before recording", {open: false, reason: "completed", closedAt: "2026-12-12T11:00:00Z", why: "Recordings start before the player is ready.", criteria: ac(["One bar of clicks before recording starts", true], ["The count-in can be turned off", true]), cut: true, notes: "The long notes of this story were cut to fit…", prs: [{number: 71, url: "https://github.com/acme/app/pull/71", state: "merged", branch: "count-in"}]}),
    story("acme/tools#3", "Sync songs through a shared folder", {open: false, reason: "not_planned", closedAt: "2026-12-10T08:00:00Z", why: "Replaced by the backup story.", criteria: ac(["Songs sync within a minute"])}),
  ];
  return {repos: [{repo: "acme/app"}, {repo: "acme/tools"}, {repo: "acme/site", error: "gh: Could not resolve to a Repository with the name 'acme/site'"}], order: {ref: "acme/tools#1", url: url("acme/tools#1")}, stories, errors: []};
}
if (process.argv[1] === fileURLToPath(import.meta.url)) { seed(process.argv[2] || (() => { throw new Error("usage: node board/tools/seed.mjs <port>"); })()); console.log("seeded the bridge on port " + process.argv[2]); }

// Story #253: one row of his and one of Claude's parked in Later, each keeping whose it is (dev.mjs only: the fixtures
// and the terminal board's test count the plain seed's rows). Run it after seed().
// Story #363 (the dev board only, not the fixtures): two Jira lists whose rows carry blocks and parent links, built by
// the poll's own code from the hand-written Jira answer (tests/fixtures/jira-graph/search.json), before the fixture's
// lists, and live work on two of the tickets, for the Jira tab's graph.
export function seedJiraGraph(port) {
  if (+port === 8787 || +port === 8788) throw new Error("seed.mjs never writes to a live bridge");
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
  const fx = JSON.parse(readFileSync(fileURLToPath(new URL("../test/fixtures/jira.json", import.meta.url)), "utf8"));
  const rest = JSON.parse(readFileSync(fileURLToPath(new URL("../../tests/fixtures/jira-graph/search.json", import.meta.url)), "utf8"));
  const rows = rest.issues.map(x => jiraIssue({host: fx.host}, x));
  const dir = mkdtempSync(path.join(tmpdir(), "nr-board-jira-"));
  try {
    const file = path.join(dir, "jira.json");
    writeFileSync(file, JSON.stringify({host: fx.host, lists: [{name: "Rate limiting", jql: "project = ABC AND statusCategory != Done", rows: rows.slice(0, 3)}, {name: "Epics and bugs", jql: "project = ABC AND type in (Epic, Bug)", rows: rows.slice(3)}, ...fx.lists.filter(l => l.name !== "Assigned to me")]}));
    run("--jira-sync-file", file);
  } finally { rmSync(dir, {recursive: true, force: true}); }
  run("--agent-start", "w9", "--label", "ABC-13 bucket store", "--model", "opus", "--brief", "Build the Redis bucket store (ABC-13).");
  run("--todo-add", "Write the ABC-12 rollout note", "--kind", "for-claude", "--detail", "Why: ABC-12 ships next week.");
  // story #359: Work cards by Jira key. A worker whose brief says "Ticket: ABC-12" and a worker on a to-do whose title
  // starts with ABC-12 share one card headed ABC-12 (a link to Jira); w9 above ("ABC-13 bucket store") is card ABC-13.
  run("--agent-start", "w10", "--label", "Rate limit tests", "--model", "sonnet", "--brief", "Goal: tests for the limiter.\nTicket: ABC-12\nSteps: 1. write them");
  const out = run("--todo-add", "ABC-12 Ship the limiter behind a flag", "--kind", "for-claude", "--detail", "Why: ABC-12 needs a kill switch.");
  run("--agent-start", "w11", "--label", "Limiter flag", "--model", "opus", "--brief", "Put the limiter behind a flag.");
  run("--todo-start", String(+((out.match(/#(\d+)/) || [])[1] || 0)), "--agent", "w11");
}

export function seedLater(port) {
  if (+port === 8787 || +port === 8788) throw new Error("seed.mjs never writes to a live bridge");
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
  const later = out => run("--todo-later", String(+((out.match(/#(\d+)/) || [])[1] || 0)));
  later(run("--todo-add", "Check the EU trader status", "--kind", "for-you", "--detail", "Why: the store listing asks for it.\nSteps: answer the trader question in App Store Connect."));
  later(run("--todo-add", "Tidy the old bridge logs", "--kind", "for-claude", "--detail", "Why: the state dir keeps a year of logs.\nSteps: keep the last 30 days."));
}

// Story #358: to-do groups. Two rows on one story, three in a hand-made group (one of them in Later), for the panel's groups.
export function seedGroups(port) {
  if (+port === 8787 || +port === 8788) throw new Error("seed.mjs never writes to a live bridge");
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
  const id = out => String(+((out.match(/#(\d+)/) || [])[1] || 0));
  run("--todo-add", "Write the release notes", "--kind", "for-you", "--why", "the release needs them.", "--step", "Draft them", "--group", "Release prep");
  run("--todo-add", "Check the App Store screenshots", "--kind", "for-you", "--why", "the store page shows them.", "--step", "Look at each one", "--group", "Release prep");
  run("--todo-later", id(run("--todo-add", "Plan the launch post", "--kind", "for-you", "--why", "after the release.", "--step", "Outline it", "--group", "Release prep")));
  run("--todo-add", "Fix the board's group header", "--kind", "for-claude", "--why", "story work.", "--step", "Fix it", "--story", "acme/app#16");
  run("--todo-add", "Add tests for the group header", "--kind", "for-claude", "--why", "story work.", "--step", "Write them", "--story", "acme/app#16");
}

// Story #282 (msg #1482): a worker on a to-do with a 200-character title, for the Work card's one-line header check
// (shots.mjs --tickets). Run it after seed(); returns the to-do's number.
export function seedTicketTitle(port) {
  if (+port === 8787) throw new Error("seed.mjs never writes to the live bridge (8787)");
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
  run("--agent-start", "w6", "--label", "Tick fix", "--model", "sonnet", "--brief", "Fix the tick.");
  const out = run("--todo-add", "Left from Changelog fragments for piano-app: Defaults I picked: a fragment counts only when it is added or modified, so the release fold's deletions do not count, and the guard names the file it saw first", "--kind", "for-claude", "--from-agent", "w6", "--why", "the long title must stay on one line.", "--step", "Fix the tick");
  const id = +((out.match(/#(\d+)/) || [])[1] || 0);
  run("--todo-start", String(id), "--agent", "w6"); // w6 is on it: its ticket card is this to-do
  return id;
}

// Story #460: a job in parts (5 PRs on one to-do): 2 merged, 1 running, 1 not started, 1 parked, for the Working card's
// checklist. Run it after seed(); returns the to-do's number. The bridge's settle ticks parts 1 and 2 from their merges.
export function seedJobParts(port) {
  if (+port === 8787 || +port === 8788) throw new Error("seed.mjs never writes to a live bridge");
  const run = (...a) => { const r = spawnSync(process.execPath, [SERVER, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
  run("--change-upsert", "acme/app#101", "--title", "Move the to-do words to the board", "--state", "merged", "--repo", "acme/app", "--ref", "#101", "--url", "https://github.com/acme/app/pull/101");
  run("--change-upsert", "acme/app#102", "--title", "Move the thread order to the board", "--state", "merged", "--repo", "acme/app", "--ref", "#102", "--url", "https://github.com/acme/app/pull/102");
  run("--change-upsert", "acme/app#103", "--title", "Move the plan words to the board", "--state", "open", "--repo", "acme/app", "--ref", "#103", "--url", "https://github.com/acme/app/pull/103", "--pipeline", "running");
  run("--agent-start", "jp1", "--label", "Move the to-do words", "--model", "opus", "--brief", "Part 1.");
  run("--agent-done", "jp1", "--report", "Moved the to-do words to the board.");
  run("--agent-start", "jp2", "--label", "Move the thread order", "--model", "opus", "--brief", "Part 2.");
  run("--agent-done", "jp2", "--report", "Moved the thread order to the board.");
  const out = run("--todo-add", "Thin bridge: the board makes its own words", "--kind", "for-claude", "--why", "the bridge should store and serve facts; the board words them.",
    "--part", "Move the to-do words to the board", "--part", "Move the thread order to the board", "--part", "Move the plan words to the board", "--part", "Move the change tree to the board", "--part", "Drop the served words the apps no longer read");
  const id = String(+((out.match(/#(\d+)/) || [])[1] || 0));
  run("--todo-part", id, "1", "--agent", "jp1", "--change", "acme/app#101");
  run("--todo-part", id, "2", "--agent", "jp2", "--change", "acme/app#102");
  run("--todo-part", id, "5", "--park");
  run("--agent-start", "jp3", "--label", "Move the plan words", "--model", "opus", "--brief", "Part 3.");
  run("--agent-status", "jp3", "running the board specs");
  run("--todo-start", id, "--agent", "jp3"); // jp3 takes the next open part (3)
  run("--todo-part", id, "3", "--change", "acme/app#103");
  return +id;
}
