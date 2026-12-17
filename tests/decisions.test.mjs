// tests/decisions.test.mjs — the decisions files (story #247, bridge/decisions.mjs): every Catch up row also becomes a
// dated entry, with its why and a link back, in docs/decisions.md of the repo it concerns (none: this project's own);
// one PR per repo per day through the merge queue; the repo-public word check holds back what it refuses; a one-time
// backfill; each Catch up row is served where its entry went. Fake repos only: a fake gh over an in-memory table, never
// a real push.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {entryProblem, decisionRepo, decisionEntry, decisionsFileText, decisionsMark, decisionServed, decisionsPass, dayKey, DECISIONS_PATH, DECISIONS_STATE_FILE, BACKFILL_FILE} from "../bridge/decisions.mjs";
import {publicWordsProblem, privateWord, privateWordsLoad, ownerNamesLoad, ownerRewrite, allowedKinds, FORBIDDEN, PRIVATE_WORDS_FILE} from "../tools/public-words.mjs";
import {todosView} from "../bridge/todos.mjs";
import {queueLoad} from "../bridge/mergequeue.mjs";
import {decisionsRun, repoOfRemote, authorOf} from "../tools/decisions-pr.mjs";
import {backfillPlan, main as backfillMain} from "../tools/decisions-backfill.mjs";
import {WATCHER_TABLE} from "../bridge/watchers.mjs";
import {tempDir} from "./helpers/temp.mjs";

const DAY = 24 * 3600 * 1000;
const T = new Date(2026, 11, 17, 12, 0, 0).getTime(); // local noon, so day keys are stable in any zone
const row = o => ({id: 1, title: "Picked the cheaper plan", kind: "for-you", done: true, doneAt: T - DAY, doneBy: "claude", catchUp: "yours", created: T - 2 * DAY, rev: 1, ...o});

// A fake GitHub: repos[name] = {base, refs: {branch: sha}, files: {branch: {path: text}}, prs: [{url, head}], claude?, rc?}
function fakeGh(repos) {
  const calls = [];
  let n = 40;
  const ok = out => ({ok: true, out: typeof out === "string" ? out : JSON.stringify(out), err: ""});
  const no = err => ({ok: false, out: "", err});
  const gh = (args, input) => {
    calls.push(args.join(" "));
    if (args[0] === "api" && args[1] === "user") return ok({login: "someone", id: 99, name: "Some One"});
    if (args[0] === "api") {
      const method = args[1] === "-X" ? args[2] : "GET", route = args[1] === "-X" ? args[3] : args[1];
      const m = /^repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(route.split("?")[0]);
      const r = m && repos[m[1]];
      if (!r) return no("HTTP 404: Not Found");
      const rest = m[2] || "", ref = (/[?&]ref=([^&]+)/.exec(route) || [])[1];
      if (!rest) return ok({default_branch: r.base});
      if (rest.startsWith("git/ref/heads/")) { const b = rest.slice(14); return r.refs[b] ? ok({object: {sha: r.refs[b]}}) : no("HTTP 404"); }
      if (rest === "git/refs" && method === "POST") {
        const b = args.find(a => a.startsWith("ref=")).slice(15), sha = args.find(a => a.startsWith("sha=")).slice(4);
        if (r.refs[b]) return no("HTTP 422: Reference already exists");
        r.refs[b] = sha; r.files[b] = {...(r.files[r.base] || {})}; return ok({});
      }
      if (rest.startsWith("contents/")) {
        const p = rest.slice(9);
        if (method === "PUT") { const body = JSON.parse(input); r.files[body.branch][p] = Buffer.from(body.content, "base64").toString("utf8"); r.commits = [...(r.commits || []), body]; return ok({}); }
        const text = (r.files[ref] || {})[p];
        return text == null ? no("HTTP 404: Not Found") : ok({content: Buffer.from(text).toString("base64"), sha: "f".repeat(40)});
      }
      return no("unknown route " + route);
    }
    if (args[0] === "pr" && args[1] === "list") { const repo = args[args.indexOf("-R") + 1], head = args[args.indexOf("--head") + 1]; return ok(repos[repo].prs.filter(p => p.head === head).map(p => ({url: p.url}))); }
    if (args[0] === "pr" && args[1] === "create") { const repo = args[args.indexOf("-R") + 1], head = args[args.indexOf("--head") + 1]; const url = `https://github.com/${repo}/pull/${++n}`; repos[repo].prs.push({url, head, title: args[args.indexOf("--title") + 1]}); return ok(url + "\n"); }
    return no("unknown " + args.join(" "));
  };
  return {gh, calls};
}
const fakeRepo = ({files = {}, ...o} = {}) => ({base: "main", refs: {main: "a".repeat(40)}, files: {main: {...files}}, prs: [], ...o});

test("the decisions watcher is in the table: hourly, on by default, GitHub only", () => {
  const t = WATCHER_TABLE.find(x => x.id === "decisions");
  assert.ok(t && t.script === "decisions-pr.mjs" && t.defaultOn === true && t.rows === true && t.hosts.includes("github"));
  assert.ok(fs.existsSync(path.join(import.meta.dirname, "..", "tools", t.script)));
});

test("decisionRepo: its repo, where it came from, a GitHub link, a change or story; else none (this project's own)", () => {
  assert.equal(decisionRepo({repo: "o/a"}), "o/a");
  assert.equal(decisionRepo({from: {repo: "o/b"}}), "o/b");
  assert.equal(decisionRepo({from: {url: "https://github.com/o/c/pull/3"}}), "o/c");
  assert.equal(decisionRepo({from: {change: "o/d#4"}}), "o/d");
  assert.equal(decisionRepo({story: "o/e#5"}), "o/e");
  assert.equal(decisionRepo({from: {repo: "bare-name", app: "chat"}}), "");
  assert.equal(decisionRepo({}), "");
});

test("the repo-public word check: the tree's own words, email addresses, home folders, private hosts and the user's private words", t => {
  const workHost = ["wo", "rk Mac"].join(""); // spelled apart: this file is searched for the word itself
  assert.ok(FORBIDDEN.some(([, re]) => re.test(workHost)));
  assert.match(publicWordsProblem("ran it on the " + workHost), /private machine setup/);
  assert.match(publicWordsProblem("mailed pat@example.com"), /email address/);
  assert.equal(publicWordsProblem("by 99+someone@users.noreply.github.com"), "", "a GitHub noreply address is public");
  assert.match(publicWordsProblem("see /Users/pat/notes"), /home folder/);
  assert.match(publicWordsProblem("deployed to build-7.corp"), /private host/);
  assert.equal(publicWordsProblem("Picked the cheaper plan: half the cost"), "");
  const d = tempDir(t, "rh-words-");
  fs.writeFileSync(path.join(d, PRIVATE_WORDS_FILE), "# my words\nAcme\n/buildbox-\\d+/\n\n/(bad/\n");
  const words = privateWordsLoad(d);
  assert.equal(words.length, 2, "comments, blanks and a bad pattern are skipped");
  assert.match(publicWordsProblem("an Acme laptop", words), /private word \("Acme"/);
  assert.equal(publicWordsProblem("Acmetastic", words), "", "a plain word matches whole words only");
  assert.match(publicWordsProblem("on buildbox-12", words), /private word/);
  assert.equal(privateWord("  "), null);
});

test("an entry: dated, its title, the why, what happened and a link back; the file keeps days in order and never doubles one", () => {
  const e = decisionEntry(row({id: 7, detail: "Why: the dearer one bought nothing.\n\nSteps: ...", doneNote: "went with the cheaper plan", from: {change: "o/a#12"}}));
  assert.equal(e.day, dayKey(T - DAY));
  assert.match(e.text, /^### Picked the cheaper plan$/m);
  assert.match(e.text, /^- Why: the dearer one bought nothing\.$/m);
  assert.match(e.text, /^- What happened: went with the cheaper plan$/m);
  assert.match(e.text, /^- Link back: to-do #7 \(the To-do tab's Catch up\), https:\/\/github\.com\/o\/a\/pull\/12$/m);
  const later = decisionEntry(row({id: 8, title: "Later one", doneAt: T}));
  let s = decisionsFileText("", [later]);
  s = decisionsFileText(s, [e]);
  assert.match(s, /^# Decisions/);
  assert.ok(s.indexOf("## " + e.day) < s.indexOf("## " + later.day), "an earlier day goes before a later one");
  assert.equal(decisionsFileText(s, [e, later]), s, "an entry already there (by its marker) is not added again");
  const same = decisionEntry(row({id: 9, title: "Same day", doneAt: T}));
  const s2 = decisionsFileText(s, [same]);
  assert.equal(s2.match(new RegExp("^## " + later.day + "$", "gm")).length, 1, "one heading per day");
  assert.ok(s2.indexOf("Same day") > s2.indexOf("Later one"));
});

test("the bridge's mark: new Catch up rows only (older ones wait for the backfill), refused ones held at once, the watcher's outcome copied in", () => {
  const box = {last: 5, next: 9, todos: [row({id: 1, doneAt: T - 5 * DAY}), row({id: 2, doneAt: T + 1000, from: {repo: "o/a"}}), row({id: 3, doneAt: T + 2000, title: "Mailed pat@example.com"}), row({id: 4, doneAt: T + 3000, catchUp: undefined})]};
  decisionsMark(box, {now: T});
  assert.equal(box.decisionsSince, T);
  assert.equal(box.todos[0].decision, undefined, "ticked before recording started: backfill only");
  assert.deepEqual(box.todos[1].decision, {repo: "o/a", day: dayKey(T), state: "pending"});
  assert.equal(box.todos[2].decision.state, "held"); assert.match(box.todos[2].decision.why, /email/);
  assert.equal(box.todos[3].decision, undefined, "a routine row is not a decision worth recording");
  decisionsMark(box, {now: T + DAY, backfill: true});
  assert.equal(box.todos[0].decision.state, "pending"); assert.equal(box.todos[0].decision.repo, "");
  assert.equal(box.decisionsBackfilled, T + DAY);
  const last = box.last;
  assert.equal(decisionsMark(box, {now: T + DAY}), 0, "nothing new: nothing changes");
  assert.equal(box.last, last);
  decisionsMark(box, {results: {2: {state: "pr", repo: "o/a", pr: "https://github.com/o/a/pull/41"}, 1: {state: "held", repo: "o/home", why: "names a private word"}}});
  assert.deepEqual(box.todos[1].decision, {repo: "o/a", day: dayKey(T), state: "pr", pr: "https://github.com/o/a/pull/41"});
  assert.deepEqual(box.todos[0].decision, {repo: "o/home", day: dayKey(T - 5 * DAY), state: "held", why: "names a private word"});
});

test("the owner's name and a second Mac are rewritten before the check; product names are allowed only in their own repos", t => {
  const d = tempDir(t, "rh-owner-"), WM = "work" + " Mac", NR = "Night" + " Roll", FW = "Fret" + "works", NRID = "night" + "-roll", NRORG = "Night" + "-Roll-App";
  fs.writeFileSync(path.join(d, PRIVATE_WORDS_FILE), "# words\n@owner Pat\nAcme\n");
  const owners = ownerNamesLoad(d), words = privateWordsLoad(d);
  assert.equal(owners.length, 1);
  assert.equal(words.length, 1, "the @owner line is not a banned word");
  assert.equal(ownerRewrite(`Pat said pat and Patrick, on the ${WM}`, owners), "the owner said the owner and Patrick, on a second Mac");
  assert.equal(ownerRewrite(`on ${WM}`, owners), "on a second Mac");
  assert.equal(ownerRewrite(`on the ${WM}`, owners), "on a second Mac");
  // the owner's name in a row is rewritten in the entry, which then passes (Pat is not in the tree's own FORBIDDEN list)
  const t1 = row({id: 5, why: `Pat asked; it runs on the ${WM}`});
  const e = decisionEntry(t1, undefined, owners);
  assert.match(e.text, /Why: the owner asked; it runs on a second Mac/);
  assert.doesNotMatch(e.text, /Pat/);
  assert.equal(entryProblem(e, words), "");
  assert.match(entryProblem(decisionEntry(row({id: 6, why: "an Acme box"}), undefined, owners), words), /private word/, "what still fails is held");
  // product names: only where the repo is on the allow-list
  const nr = decisionEntry(row({id: 7, why: `${NR} and ${FW} share it, ${NRID}`}), undefined, owners);
  assert.match(entryProblem(nr, words), /product/);
  assert.match(entryProblem(nr, words, "other-org/x"), /product/);
  assert.equal(entryProblem(nr, words, `${NRORG}/app`), "");
  assert.deepEqual(allowedKinds(`${NRORG.toLowerCase()}/x`), ["a product name", "a product id"]);
  assert.deepEqual(allowedKinds(`${NRORG.toLowerCase()}-evil/x`), []);
  assert.deepEqual(allowedKinds(""), []);
  // allowed kinds do not open other checks
  assert.match(entryProblem(decisionEntry(row({id: 8, why: "see claude" + "-bridge"})), [], `${NRORG}/x`), /private repo/);
  // the plan and the mark use both
  const box = {todos: [row({id: 9, why: "Pat chose it", repo: "o/r"})], last: 1};
  assert.equal(backfillPlan(box, words, owners)[0].why, "");
  assert.equal(decisionsMark(box, {now: T, words, owners, backfill: true}) > 0, true);
  assert.equal(box.todos[0].decision.state, "pending");
});

test("served: a Catch up row says where its entry went, in words every client shows as they come", () => {
  assert.deepEqual(decisionServed({repo: "o/a", state: "pr", pr: "https://github.com/o/a/pull/41"}), {repo: "o/a", state: "pr", text: "Decision logged in o/a (docs/decisions.md, PR #41)", url: "https://github.com/o/a/pull/41"});
  assert.equal(decisionServed({repo: "", state: "pending"}).text, "Decision will be logged in Roundhouse (docs/decisions.md, next daily PR)");
  assert.equal(decisionServed({repo: "o/a", state: "held", why: "names an email address"}).text, "Decision not logged in o/a: held back, names an email address");
  assert.equal(decisionServed(null), null);
  const box = {last: 3, next: 3, todos: [row({id: 1, unseen: true, decision: {repo: "o/a", day: "2026-12-16", state: "pending"}}), row({id: 2, catchUp: undefined, decision: {repo: "o/a", day: "2026-12-16", state: "pending"}})]};
  const v = todosView(box);
  const a = v.todos.find(t => t.id === 1), b = v.todos.find(t => t.id === 2);
  assert.equal(a.recorded.text, "Decision will be logged in o/a (docs/decisions.md, next daily PR)");
  assert.equal(a.decision, undefined, "the stored field is not served as is");
  assert.equal(b.recorded, undefined, "only Catch up rows show it");
});

test("the pass: one PR per repo per day, into the merge queue; today's rows wait; a repo that merges by hand is not queued; refused entries held", () => {
  const repos = {"o/a": fakeRepo(), "o/home": fakeRepo({files: {[DECISIONS_PATH]: "# Decisions\n\nolder text\n"}}), "o/hand": fakeRepo({files: {"CLAUDE.md": "- Merges are by hand: the owner reviews each PR.\n"}})};
  const {gh, calls} = fakeGh(repos);
  const p = d => ({repo: "", day: dayKey(T - d * DAY), state: "pending"});
  const box = {todos: [
    row({id: 1, decision: {...p(1), repo: "o/a"}}), row({id: 2, decision: {...p(2), repo: "o/a"}}),
    row({id: 3, decision: p(1)}), row({id: 4, decision: {...p(1), repo: "o/hand"}}),
    row({id: 5, decision: {...p(0), repo: "o/a"}, doneAt: T}),
    row({id: 6, title: "Copied /Users/pat/x", decision: p(1)}),
    row({id: 7, decision: {...p(1), state: "held", why: "x"}}),
  ]};
  const state = {}, queued = [];
  const r = decisionsPass({box, state, gh, now: T, homeRepo: "o/home", author: {name: "Some One", email: "99+someone@users.noreply.github.com"}, queue: (url, branch) => queued.push([url, branch])});
  assert.deepEqual(r.errors, []);
  assert.deepEqual(r.opened.map(o => [o.repo, o.n, !!o.manual]).sort(), [["o/a", 2, false], ["o/hand", 1, true], ["o/home", 1, false]]);
  assert.deepEqual(queued.map(q => q[0]).sort(), [repos["o/a"].prs[0].url, repos["o/home"].prs[0].url].sort(), "the hand-merged repo's PR is opened, never queued");
  assert.ok(queued.every(q => q[1] === "decisions-" + dayKey(T)));
  assert.equal(r.waiting, 1, "today's row waits for tomorrow's PR");
  assert.deepEqual(r.held, [{id: 6, why: "names a home folder"}]);
  const a = repos["o/a"].files["decisions-" + dayKey(T)][DECISIONS_PATH];
  assert.ok(a.includes("#1 (") && a.includes("#2 (") && !a.includes("#5 ("));
  assert.ok(repos["o/home"].files["decisions-" + dayKey(T)][DECISIONS_PATH].startsWith("# Decisions\n\nolder text\n"), "the file's text is kept, entries added");
  assert.equal(repos["o/a"].files.main[DECISIONS_PATH], undefined, "only the PR branch is written");
  assert.deepEqual(repos["o/a"].commits[0].author, {name: "Some One", email: "99+someone@users.noreply.github.com"});
  assert.equal(state.rows["1"].state, "pr"); assert.equal(state.rows["6"].state, "held"); assert.equal(state.rows["7"], undefined);
  assert.equal(state.repos["o/a"], dayKey(T));
  // the bridge copies the outcome in; a second pass the same day opens nothing new
  decisionsMark(box, {results: state.rows});
  const n = calls.length;
  box.todos.push(row({id: 8, decision: {...p(1), repo: "o/a"}}));
  const r2 = decisionsPass({box, state, gh, now: T + 3600000, homeRepo: "o/home", queue: () => assert.fail("no second PR the same day")});
  assert.deepEqual([r2.opened, r2.waiting], [[], 2], "row 8 (its repo had its PR today) and today's row 5");
  assert.equal(calls.length, n, "no GitHub call when nothing is due");
  // the next day: row 8 and the row from "today" go into a new PR
  const r3 = decisionsPass({box, state, gh, now: T + DAY, homeRepo: "o/home", queue: () => {}});
  assert.deepEqual(r3.opened.map(o => [o.repo, o.n]), [["o/a", 2]]);
  assert.equal(repos["o/a"].prs.length, 2);
});

test("the pass picks up after a failure without doubling entries: same branch, same PR, entries by marker", () => {
  const repos = {"o/a": fakeRepo()};
  const {gh} = fakeGh(repos);
  let fail = true;
  const flaky = (args, input) => args[0] === "pr" && args[1] === "create" && fail ? (fail = false, {ok: false, out: "", err: "HTTP 502"}) : gh(args, input);
  const box = {todos: [row({id: 1, decision: {repo: "o/a", day: dayKey(T - DAY), state: "pending"}})]}, state = {};
  const r = decisionsPass({box, state, gh: flaky, now: T, queue: () => {}});
  assert.match(r.errors[0], /o\/a: open the PR: HTTP 502/);
  assert.equal(state.rows["1"], undefined, "not settled: tried again next pass");
  const r2 = decisionsPass({box, state, gh: flaky, now: T + 60000, queue: () => {}});
  assert.deepEqual(r2.errors, []);
  const text = repos["o/a"].files["decisions-" + dayKey(T)][DECISIONS_PATH];
  assert.equal(text.split("#1 (").length - 1, 1, "the entry is in the file once");
  assert.equal(repos["o/a"].prs.length, 1);
});

test("the watcher's run on a state folder: reads todos.json, writes its own state and the merge queue; the backfill asks once", t => {
  const d = tempDir(t, "rh-decisions-");
  const p = {repo: "", day: dayKey(T - DAY), state: "pending"};
  fs.writeFileSync(path.join(d, "todos.json"), JSON.stringify({last: 3, next: 4, decisionsSince: T - 10 * DAY, todos: [row({id: 1, decision: p}), row({id: 2, decision: undefined, doneAt: T - 20 * DAY}), row({id: 3, decision: undefined, doneAt: T - 20 * DAY, title: "Talked to Acme"})]}));
  fs.writeFileSync(path.join(d, PRIVATE_WORDS_FILE), "Acme\n");
  const before = fs.readFileSync(path.join(d, "todos.json"), "utf8");
  const repos = {"o/home": fakeRepo()};
  const {gh} = fakeGh(repos);
  const r = decisionsRun(d, {env: {DECISIONS_HOME_REPO: "o/home"}, gh, now: T});
  assert.match(r.note, /o\/home: 1 entry in https:\/\/github\.com\/o\/home\/pull\/\d+/);
  assert.equal(fs.readFileSync(path.join(d, "todos.json"), "utf8"), before, "the pass never writes todos.json");
  const st = JSON.parse(fs.readFileSync(path.join(d, DECISIONS_STATE_FILE), "utf8"));
  assert.equal(st.rows["1"].state, "pr");
  const q = queueLoad(d).entries;
  assert.equal(q.length, 1); assert.equal(q[0].status, "queued"); assert.equal(q[0].branch, "decisions-" + dayKey(T));
  assert.equal(repos["o/home"].commits[0].author.email, "99+someone@users.noreply.github.com", "the gh user's noreply address by default");
  // the backfill: a dry run asks nothing; the real one leaves the bridge a request; once done, refused
  const box = JSON.parse(before);
  assert.deepEqual(backfillPlan(box, [/Acme/i]).map(x => [x.id, x.repo, !!x.why]), [[2, "Roundhouse", false], [3, "Roundhouse", true]]);
  const log = console.log, err = console.error, out = []; console.log = s => out.push(s); console.error = s => out.push(s);
  try {
    assert.equal(backfillMain(["--state", d, "--dry-run"]), 0);
    assert.ok(!fs.existsSync(path.join(d, BACKFILL_FILE)));
    assert.equal(backfillMain(["--state", d]), 0);
    assert.ok(fs.existsSync(path.join(d, BACKFILL_FILE)));
    fs.writeFileSync(path.join(d, "todos.json"), JSON.stringify({...box, decisionsBackfilled: T}));
    assert.equal(backfillMain(["--state", d]), 1);
  } finally { console.log = log; console.error = err; }
  assert.ok(out.some(s => /Roundhouse: 1 to write, 1 held back/.test(s)), out.join("\n"));
  assert.ok(out.some(s => /held back: to-do #3 .*private word/.test(s)));
});

test("helpers: a remote's owner/repo; the commit author from DECISIONS_AUTHOR, else the gh user's noreply address", () => {
  assert.equal(repoOfRemote("git@github.com:o/r.git\n"), "o/r");
  assert.equal(repoOfRemote("https://github.com/o/r"), "o/r");
  assert.equal(repoOfRemote("https://gitlab.com/o/r.git"), "");
  assert.deepEqual(authorOf(() => assert.fail("no gh call"), {DECISIONS_AUTHOR: "A B <a@b.example>"}), {name: "A B", email: "a@b.example"});
  assert.deepEqual(authorOf(() => ({ok: true, out: JSON.stringify({login: "u", id: 5})}), {}), {name: "u", email: "5+u@users.noreply.github.com"});
  assert.equal(authorOf(() => ({ok: false, out: "", err: "x"}), {}), null);
});

// ---- end to end on a real bridge: its minute sweep marks rows, takes the backfill request once, copies the watcher's
// outcome in, and GET /v1/todos serves each Catch up row's line. No watcher runs here (an empty tools folder).
test("real bridge: the sweep marks new and (on request) older Catch up rows, holds refused ones, and serves where each went", async t => {
  const {startBridgeProc} = await import("./helpers/bridge-proc.mjs");
  const jobs = tempDir(t, "rh-dec-jobs-"), tools = tempDir(t, "rh-dec-tools-"), state = path.join(jobs, "state");
  fs.mkdirSync(state, {recursive: true});
  const now = Date.now();
  fs.writeFileSync(path.join(state, "todos.json"), JSON.stringify({last: 3, next: 4, todos: [
    row({id: 1, doneAt: now - 3 * DAY, created: now - 4 * DAY, unseen: true, from: {app: "chat", at: now, repo: "o/a"}}),
    row({id: 2, doneAt: now - 3 * DAY, created: now - 4 * DAY, unseen: true, title: "Asked Acme for a quote"}),
  ]}));
  fs.writeFileSync(path.join(state, PRIVATE_WORDS_FILE), "Acme\n");
  const {port} = await startBridgeProc(t, {args: ["--no-claude", "--jobs-dir", jobs], env: {BRIDGE_AGENTS_SWEEP_MS: "200", BRIDGE_WATCHERS_TOOLS: tools + "/", BRIDGE_WATCHERS_GH: path.join(tools, "no-such-gh"), BRIDGE_WHOIS: ""}});
  const base = "http://127.0.0.1:" + port, sleep = ms => new Promise(r => setTimeout(r, ms));
  const rows = async () => (await (await fetch(base + "/v1/todos")).json()).todos;
  const until = async (ok, what) => { for (let i = 0; i < 100; i++) { const r = await rows(); if (ok(r)) return r; await sleep(100); } assert.fail("timed out: " + what); };
  await until(() => JSON.parse(fs.readFileSync(path.join(state, "todos.json"), "utf8")).decisionsSince > 0, "recording starts");
  assert.ok((await rows()).every(r => !r.recorded), "rows ticked before recording started wait for the backfill");
  fs.writeFileSync(path.join(state, BACKFILL_FILE), "{}");
  let r = await until(r => r.every(x => x.recorded), "the backfill marks them");
  assert.equal(r.find(x => x.id === 1).recorded.text, "Decision will be logged in o/a (docs/decisions.md, next daily PR)");
  assert.match(r.find(x => x.id === 2).recorded.text, /^Decision not logged in Roundhouse: held back, names a private word \("Acme"/);
  assert.ok(!fs.existsSync(path.join(state, BACKFILL_FILE)), "the request is taken once");
  fs.writeFileSync(path.join(state, DECISIONS_STATE_FILE), JSON.stringify({repos: {"o/a": "x"}, rows: {1: {state: "pr", repo: "o/a", pr: "https://github.com/o/a/pull/41", at: now}}}));
  r = await until(r => r.find(x => x.id === 1).recorded.state === "pr", "the watcher's outcome is copied in");
  assert.deepEqual(r.find(x => x.id === 1).recorded, {repo: "o/a", state: "pr", text: "Decision logged in o/a (docs/decisions.md, PR #41)", url: "https://github.com/o/a/pull/41"});
});
