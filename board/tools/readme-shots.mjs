// board/tools/readme-shots.mjs: retakes the board pictures in docs/images (README.md, docs/setup.md) from a THROWAWAY
// bridge filled with made-up rows, in the headless browser of shots.mjs. Nothing here reads a real bridge or its state.
//   node board/tools/readme-shots.mjs [out dir = docs/images] [port = 24680]
// Look at every picture before committing it. The app's own pictures (docs/images/app-*.png) come from the demo inside
// the app, on simulators: StoreShotsUITests, as docs/app-store/checklist.md step 1.4 runs it.
import {spawn, spawnSync} from "node:child_process";
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {launch} from "./shots.mjs";

const here = p => fileURLToPath(new URL(p, import.meta.url));
const RUN = here("../../tests/helpers/run-bridge.mjs");
const out = path.resolve(process.argv[2] || here("../../docs/images"));
const port = +(process.argv[3] || 24680);
if (port === 8787 || port === 8788) { console.error("never a live bridge's port"); process.exit(1); }
const base = `http://127.0.0.1:${port}`;
const sleep = ms => new Promise(r => setTimeout(r, ms));
const dir = mkdtempSync(path.join(tmpdir(), "rh-readme-shots-"));
const jobs = path.join(dir, "jobs");
const MIN = 60 * 1000, DAY = 24 * 60 * MIN;

// ---- the throwaway bridge (Claude off, approvals shown as on the Mac's own board)
let bridge = null;
async function start() {
  bridge = spawn(process.execPath, [RUN, "--no-claude", "--web", "none", "--mac-confirm", "--port", String(port), "--jobs-dir", jobs], {env: {...process.env, BRIDGE_UPSTREAMS: "none=http://127.0.0.1:9"}, stdio: "ignore"});
  for (let i = 0; i < 100; i++) { try { if ((await fetch(base + "/v1/status")).ok) return; } catch {} await sleep(200); }
  throw new Error("the throwaway bridge did not start");
}
async function stop() {
  if (!bridge) return;
  const b = bridge; bridge = null;
  const gone = new Promise(r => b.once("exit", r));
  b.kill(); await Promise.race([gone, sleep(3000)]);
  if (b.exitCode === null && b.signalCode === null) b.kill("SIGKILL");
}
process.on("exit", () => { if (bridge) bridge.kill("SIGKILL"); try { rmSync(dir, {recursive: true, force: true}); } catch {} });
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => process.exit(1));

const run = (...a) => { const r = spawnSync(process.execPath, [RUN, ...a, "--port", String(port)], {encoding: "utf8", cwd: tmpdir()}); if (r.status !== 0) throw new Error(a.join(" ") + ": " + r.stderr + r.stdout); return r.stdout; };
const post = (p, body) => fetch(base + p, {method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body)});

// ---- the made-up rows
function seedWork() {
  run("--agent-start", "a1", "--label", "Rate limiter for shop-api", "--model", "opus", "--brief", "Add a per-key rate limiter to shop-api, with tests, and open a PR.", "--repo", "shop-api", "--branch", "rate-limit", "--worktree", "/Users/me/src/wt/shop-api-rate-limit");
  run("--agent-steps", "a1", "Write the limiter", "Cover it with tests", "Open the PR");
  run("--agent-step", "a1", "1");
  run("--agent-status", "a1", "running the test suite");
  run("--agent-start", "a2", "--label", "Docs link sweep", "--model", "sonnet", "--brief", "Find and fix dead links in docs-site; open a PR.", "--repo", "docs-site", "--branch", "fix-links");
  run("--agent-update", "a2", "--commits", "1a2b3c4d,5e6f7a8b");
  run("--agent-done", "a2", "--report", "Swept the guides and the API pages:\n- fixed 3 dead links\n- 1 link points at a page only you can restore (it is in your To do list)\n\nPR #18 is open and CI passed.");
  run("--agent-queued", "a3", "--label", "Flaky checkout test", "--model", "sonnet");
  run("--service-beat", "nightly-backup", "--label", "Nightly backup", "--every", "300", "--checked", "2 folders", "--found", "nothing new");
  run("--service-beat", "link-check", "--label", "Link check", "--every", "120", "--checked", "212 links", "--found", "1 dead link");
}
function seedChanges() {
  const u = (repo, n) => ["--url", `https://git.example/${repo}/pull/${n}`];
  run("--change-upsert", "shop-api#41", "--title", "Rate limiter", "--state", "open", ...u("shop-api", 41), "--repo", "shop-api", "--ref", "#41", "--source", "rate-limit", "--target", "main", "--pipeline", "running", "--approvals", "1/2", "--comments", "2/5", "--agent", "a1");
  run("--change-upsert", "shop-api#42", "--title", "Rate limiter: config", "--state", "draft", "--repo", "shop-api", "--ref", "#42", "--source", "rate-limit-config", "--target", "rate-limit", "--parent", "shop-api#41", "--pipeline", "failed", "--conflicts", "yes");
  run("--change-upsert", "shop-api#43", "--title", "Rate limiter: docs", "--state", "open", "--repo", "shop-api", "--ref", "#43", "--source", "rate-limit-docs", "--target", "rate-limit-config", "--parent", "shop-api#42", "--pipeline", "passed");
  run("--change-upsert", "docs-site#18", "--title", "Fix dead links", "--state", "open", ...u("docs-site", 18), "--repo", "docs-site", "--ref", "#18", "--source", "fix-links", "--target", "main", "--pipeline", "passed", "--approvals", "0/1", "--agent", "a2");
  run("--change-upsert", "lib-core#7", "--title", "Parse dates in the user's zone", "--state", "open", ...u("lib-core", 7), "--repo", "lib-core", "--ref", "#7", "--source", "fix/zones", "--target", "main", "--pipeline", "passed", "--author", "dana", "--role", "review");
  run("--change-upsert", "infra#5", "--title", "Bump the runner image", "--state", "open", "--repo", "infra", "--ref", "#5", "--source", "chore/runner", "--target", "main", "--author", "lee", "--role", "watch");
  run("--change-upsert", "shop-api#39", "--title", "Cache the pricing page", "--state", "merged", "--repo", "shop-api", "--ref", "#39");
}
function seedTodos() {
  run("--todo-add", "Renew the signing certificate", "--kind", "for-you", "--why", "the client package cannot be published with the old one.", "--step", "Open the developer account", "--step", "Renew the certificate and download it", "--step", "!Tell Claude it is renewed", "--done-when", "the new certificate is in the keychain."); // 1
  run("--todo-add", "Publish the shop-api client package", "--kind", "for-claude", "--waits-on", "1", "--detail", "Steps: publish with the next tag once #1 is ticked."); // 2
  run("--todo-add", "Ship the rate limiter once it merges", "--kind", "for-claude", "--waits-on", "change:shop-api#41", "--repo", "shop-api", "--branch", "rate-limit", "--detail", "Steps: once #41 merges, tag a release and deploy."); // 3
  run("--todo-add", "Move the nightly job to the new runner", "--kind", "for-claude", "--detail", "Steps: copy the schedule, run it once by hand, then remove the old one."); // 4: aged below, so it reads Idle
  run("--todo-add", "Tidy the pricing page", "--kind", "for-claude", "--step-you", "Keep the old FAQ link on the page?", "--step-options", "Yes|No", "--step-claude", "Update the page and open a PR"); // 5: Claude's row, your step first
  run("--todo-add", "Try the new test runner", "--kind", "open"); // 6
  run("--todo-add", "Publish the rate limiter docs", "--kind", "for-claude", "--closes-on", "change:shop-api#43:merged", "--detail", "Steps: none; it ticks itself when #43 merges."); // 7
  run("--todo-add", "Delete the old preview environments", "--kind", "for-claude", "--detail", "Steps: remove every preview older than 30 days."); // 8
  run("--todo-add", "Email the beta testers about the outage", "--kind", "for-claude", "--detail", "Steps: send the short note from the template."); // 9
  run("--todo-add", "Rotate the staging API key", "--kind", "for-you", "--detail", "Steps: make a new key, update the secret, revoke the old one."); // 10
  run("--todo-done", "8", "--attention", "irreversible");
  run("--todo-done", "9", "--attention", "others");
  run("--todo-done", "10");
}
async function seedChat() {
  run("--say", "Morning. The rate limiter worker is running its tests, and the docs sweep is done: 3 dead links fixed, PR #18 is open.", "--app", "chat");
  run("--say", "PR #41 has one approval.\nQUESTION: Merge it once CI is green? Options: yes | wait for a second review (recommended) [default: wait for a second review; expires: 2h]", "--app", "chat");
  run("--status", "watching the rate limiter's tests", "--app", "chat");
  const q = await post("/v1/asks", {id: "readme-question-1", kind: "question", app: "chat", questions: [{question: "Which limit for the free plan?", header: "Limit", options: [{label: "60 / minute", description: "the same as the paid plan's trial"}, {label: "30 / minute", description: "stricter, fewer support tickets"}]}]});
  if (!q.ok) throw new Error("question card: " + q.status);
  const p = await post("/v1/asks", {id: "readme-permission-1", kind: "permission", session: "readme-session", tool: "Bash", summary: "npm publish --tag next", detail: "Publish the shop-api client package to the registry", repo: "shop-api", agent_type: "", app: "chat", hash: "a".repeat(64)});
  if (!p.ok) throw new Error("approval card: " + p.status + " " + await p.text());
}
// One of Claude's rows with no worker, no wait and no date, five days old: the board calls it idle.
function age() {
  const f = path.join(jobs, "state", "todos.json"), box = JSON.parse(readFileSync(f, "utf8"));
  const t = box.todos.find(x => x.id === 4); t.created -= 5 * DAY; if (t.turnAt) t.turnAt -= 5 * DAY; if (t.from && t.from.at) t.from.at -= 5 * DAY;
  writeFileSync(f, JSON.stringify(box));
}
// The session's side, played by this script: its watcher polls (so the header says Claude is there) and its hook
// waits on the approval card (so the card stays open).
let playing = true;
async function play() {
  await post("/v1/ai-session", {terminal: "readme-shots"}).catch(() => {});
  const loop = async url => { while (playing) { try { await fetch(base + url, {signal: AbortSignal.timeout(8000)}); } catch {} await sleep(200); } };
  loop("/v1/terminal?since=999999999&app=chat&wait=5&ear=1");
  loop("/v1/asks/readme-permission-1?wait=5");
}

// ---- the pictures
const q = id => `document.querySelector('[data-testid="${id.split(" ")[0]}"]${id.includes(" ") ? id.slice(id.indexOf(" ")) : ""}')`; // a test id, then any CSS after it
async function pictures() {
  mkdirSync(out, {recursive: true});
  const b = await launch();
  const size = (width, height, mobile = false) => b.send("Emulation.setDeviceMetricsOverride", {width, height, deviceScaleFactor: 2, mobile});
  const open = async (width, height, lanes, hash = "") => {
    await size(width, height);
    await b.send("Page.navigate", {url: `${base}/board/`}); await sleep(800);
    await b.evalJs(`(() => { localStorage.clear(); ${lanes ? `localStorage.setItem("board.lanes", ${JSON.stringify(JSON.stringify(lanes))});` : ""} })()`);
    await b.send("Page.navigate", {url: `${base}/board/${hash}`}); await sleep(600);
    await b.send("Page.reload", {ignoreCache: true}); await sleep(3500);
  };
  const click = async id => { if (!await b.evalJs(`(() => { const e = ${q(id)}; if (!e) return false; e.click(); return true; })()`)) throw new Error("not on the page: " + id); await sleep(900); };
  const save = async (name, id) => {
    let clip;
    if (id) {
      const r = JSON.parse(await b.evalJs(`(() => { const e = ${q(id)}; if (!e) return "null"; e.scrollIntoView({block: "nearest"}); const r = e.getBoundingClientRect(); return JSON.stringify({x: r.left, y: r.top, width: r.width, height: Math.min(r.height, innerHeight - Math.max(r.top, 0))}); })()`));
      if (!r) throw new Error("not on the page: " + id);
      clip = {...r, y: Math.max(r.y, 0), scale: 1};
    }
    const shot = await b.send("Page.captureScreenshot", {format: "png", ...(clip ? {clip} : {})});
    writeFileSync(path.join(out, name), Buffer.from(shot.data, "base64"));
    console.log(name);
  };
  const four = {v: 1, order: ["chat", "agents", "todos", "mrs"], hidden: [], widths: {}, last: null};
  try {
    // the whole board, and each lane cut out of it
    await open(1440, 900, four);
    await save("board.png");
    await save("chat.png", "board.lane.chat");
    await save("question-card.png", "ai.chat.question.readme-question-1");
    await save("approval-card.png", "ai.chat.hold.readme-permission-1");
    await save("agents.png", "board.lane.agents");
    await save("todo.png", "board.lane.todos");
    await save("changes-list.png", "board.lane.mrs");
    await click("ai.todos.tab.claude"); await save("todo-idle.png", "board.lane.todos");
    await click("ai.todos.tab.catchup"); await save("catch-up.png", "board.lane.todos");
    await click("ai.agents.tab.finished"); await click("ai.agents.open.a2"); await save("agents-finished.png", "board.lane.agents");
    await click("ai.agents.tab.running"); await click("ai.agents.watcher.open.nightly-backup"); await save("watcher.png", "board.watcherCard > *");
    await open(1440, 900, {...four, graph: ["todos", "mrs"]});
    await save("todo-graph.png", "board.lane.todos");
    await save("changes-graph.png", "board.lane.mrs");
    // the keys sheet, and Settings (its tabs; Text size; Add-ons)
    await open(1440, 900, four);
    await click("board.keys"); await save("keys-and-sources.png");
    await open(1000, 330, four);
    await click("board.settingsBtn"); await save("settings.png");
    await size(1000, 760);
    // never the Watchers tab: it reads this Mac's own GitHub login and owners
    await click("board.settingsTab.addons"); await sleep(2500); await save("settings-add-ons.png");
    // a phone
    await open(390, 844, null);
    await save("phone.png");
  } finally { await b.close(); }
}

try {
  await start();
  seedWork(); seedChanges(); seedTodos();
  await stop(); age(); await start();
  await seedChat();
  await play(); await sleep(1500);
  if (process.argv.includes("--serve")) { console.log(`board: ${base}/board/ (Ctrl-C stops it)`); await new Promise(() => {}); }
  await pictures();
} finally { playing = false; await stop(); }
process.exit(0);
