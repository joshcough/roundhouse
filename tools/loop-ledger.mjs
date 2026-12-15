#!/usr/bin/env node
// tools/loop-ledger.mjs: the record a build or review loop keeps on disk (to-do #535; docs/dev-skills.md). Plain Node, no
// AI. The skills (claude/skills/build-loop, claude/skills/review-loop) call it; nobody edits the JSON by hand. One file per
// branch and loop kind, outside the working tree: <git common dir>/roundhouse/loops/<branch>.<kind>.json, with the check
// logs beside it. Because the record holds the commits it judged, resuming, the gate and the proof are mechanical.
//
//   init    --kind build|review [--base <ref>] [--from <sha>] [--task <file>] [--max-rounds n]
//   status                              the ledger as JSON (what a resumed worker reads first)
//   record  <what> --json '<object>'    one event; refused (exit 1, the reason on stderr) when it breaks a rule:
//           criterion {text, judged_by: "diff"|"check:<name>"|"by-hand", story_ac?: "owner/repo#n AC2"}   build only, before freeze
//           freeze                       criteria are fixed from here on
//           round                        a new commit is ready to be judged (one commit per round, clean tree)
//           verdict {id: "C1", status: "met"|"not-met"|"regressed", evidence}
//           finding {title, file, line, scenario, severity, confidence, axis, category, found_by, story_ac?}
//           triage {id: "F1", class: "blocking"|"note"|"question"|"dismissed", confidence, refutable, kind,
//                   severity?, mitigated_by?, refuted?, reason}
//           response {id, action: "fixed"|"disputed"|"deferred"|"blocked", commit?, note, fails_before?}
//           ruling {id, outcome: "resolved"|"reopened"|"dispute-accepted"|"dispute-rejected", reason}
//           checker-start / checker-end  snapshot the tree around a read-only checker task; a change is refused
//           final                        the checker's last pass covered HEAD
//   check   <name>|--all [--baseline]   run checks through tools/light.sh, log to a file, record the exit code
//   gate    [--kind k]                  exit 0 only when every ledger of this branch covers HEAD with nothing open
//   report  [--kind k]                  {"proof", "not_done", "status", "question", "default"} for the worker's report
//   story-ticks [--pr <url>] [--dry-run]  after the gate passes: ticks each met criterion that has a story_ac on its story
//                                       (tools/stories.mjs tick, the ledger's evidence as proof); lists the rest
// Common: --repo <path> (default: the current folder), --kind (default: the only ledger of the branch).
//
// Rules enforced here rather than in a prompt: a finding needs file:line and a failure scenario; a downgrade (lower
// severity, or a lighter class than the severity calls for) needs mitigated_by; data-loss, security and money findings
// are never downgraded (only refuted); low confidence, refutable or preference findings cannot block; the frozen criteria
// cannot change; a check run belongs to the HEAD it ran on, so a later commit makes it stale; a finding that a story's
// criterion is not met blocks or is refuted (docs/stories.md); a story criterion is ticked only from a passed gate.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {execFileSync, spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {readRepoConfig} from "./repo-config.mjs";
import {parseRef, refText, normalId} from "./stories-format.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const KINDS = ["build", "review"];
export const SEVERITY = {minor: 1, major: 2, critical: 3};
export const CONFIDENCE = ["low", "medium", "high"];
export const PROTECTED = ["data-loss", "security", "money"];
const CATEGORIES = [...PROTECTED, "correctness", "other"];
const AXES = ["intent", "standards", "other"];
const CLASS_WEIGHT = {dismissed: 0, question: 1, note: 1, blocking: 2};
const REOPEN_LIMIT = 2;
const DEFAULT_ROUNDS = {build: 8, review: 4};

export class Refused extends Error {}
const refuse = msg => { throw new Refused(msg); };

// ---- git ----
const git = (repo, ...args) => execFileSync("git", ["-C", repo, ...args], {encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]}).trim();
const tryGit = (repo, ...args) => { try { return git(repo, ...args); } catch { return ""; } };
export const headOf = repo => git(repo, "rev-parse", "HEAD");
const branchOf = repo => tryGit(repo, "symbolic-ref", "--quiet", "--short", "HEAD") || "detached-" + headOf(repo).slice(0, 12);
const treeState = repo => tryGit(repo, "status", "--porcelain", "--untracked-files=all");
const trackedDirty = repo => tryGit(repo, "status", "--porcelain", "--untracked-files=no");
const isAncestor = (repo, a, b) => spawnSync("git", ["-C", repo, "merge-base", "--is-ancestor", a, b]).status === 0;

// ---- where ----
export function ledgerDir(repo) {
  return path.join(git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir"), "roundhouse", "loops");
}
const slug = s => s.replace(/[^\w.-]+/g, "_");
export const ledgerPath = (repo, kind, branch = branchOf(repo)) => path.join(ledgerDir(repo), `${slug(branch)}.${kind}.json`);

export function load(repo, kind) {
  const branch = branchOf(repo);
  const kinds = kind ? [kind] : KINDS.filter(k => fs.existsSync(ledgerPath(repo, k, branch)));
  if (!kinds.length) refuse(`no ledger for branch ${branch}: run init first`);
  if (kinds.length > 1) refuse(`branch ${branch} has a build and a review ledger: pass --kind`);
  const file = ledgerPath(repo, kinds[0], branch);
  if (!fs.existsSync(file)) refuse(`no ${kinds[0]} ledger for branch ${branch}: run init --kind ${kinds[0]} first`);
  return {file, led: JSON.parse(fs.readFileSync(file, "utf8"))};
}
function save(file, led) {
  fs.mkdirSync(path.dirname(file), {recursive: true});
  const tmp = file + ".tmp-" + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(led, null, 2) + "\n");
  fs.renameSync(tmp, file);
}
const now = () => new Date().toISOString();

// ---- init ----
export function init(repo, {kind, base, from, task, maxRounds, coordinator} = {}) {
  if (!KINDS.includes(kind)) refuse("--kind is build or review");
  const branch = branchOf(repo), file = ledgerPath(repo, kind, branch);
  if (fs.existsSync(file)) return {file, led: JSON.parse(fs.readFileSync(file, "utf8")), resumed: true};
  const cfg = readRepoConfig(repo, coordinator ? {coordinator} : undefined);
  const baseRef = base || cfg.base;
  let baseSha = from;
  if (!baseSha) {
    const ref = tryGit(repo, "rev-parse", "--verify", "--quiet", baseRef) ? baseRef : tryGit(repo, "rev-parse", "--verify", "--quiet", "origin/" + baseRef) ? "origin/" + baseRef : null;
    if (!ref) refuse(`base ${baseRef} is not a branch here; pass --base or --from`);
    baseSha = git(repo, "merge-base", ref, "HEAD");
  } else baseSha = git(repo, "rev-parse", "--verify", from + "^{commit}");
  if (task && !fs.existsSync(task)) refuse(`task file ${task} does not exist`);
  // the ledger keeps its own copy of the task, so the quote cannot change under the loop
  let taskCopy = null;
  if (task) { taskCopy = file.replace(/\.json$/, ".task.md"); fs.mkdirSync(path.dirname(file), {recursive: true}); fs.copyFileSync(task, taskCopy); }
  const led = {
    version: 1, kind, branch, repo: path.resolve(repo), base: baseRef, base_sha: baseSha, start_head: headOf(repo),
    task: taskCopy, created: now(),
    max_rounds: maxRounds || cfg.max_rounds || DEFAULT_ROUNDS[kind],
    config: {source: cfg.source, notes: cfg.notes, criteria: cfg.criteria, extra_finders: cfg.extra_finders},
    checks: cfg.checks, frozen: kind === "review", criteria: [], findings: [], rounds: [], runs: [], baseline: {},
    checker: null, final_head: null, events: [],
  };
  save(file, led);
  return {file, led, resumed: false};
}

// ---- record ----
const need = (o, k, msg) => { if (o[k] === undefined || o[k] === null || o[k] === "") refuse(msg || `"${k}" is required`); return o[k]; };
// "owner/repo#12 AC2" → the same, normalised; absent → null; any other shape is refused.
export function storyAc(v) {
  if (v === undefined || v === null || v === "") return null;
  const m = /^\s*(\S+)\s+(\S+)\s*$/.exec(String(v)), ref = m && parseRef(m[1]), id = m && normalId(m[2]);
  if (!ref || !/^[^#]+#/.test(m[1]) || !id) refuse(`"story_ac" is the story and one criterion: "owner/repo#12 AC2" (got ${JSON.stringify(String(v).slice(0, 80))})`);
  return refText(ref) + " " + id;
}
const oneOf = (v, list, what) => { if (!list.includes(v)) refuse(`${what} must be one of ${list.join(", ")} (got ${JSON.stringify(v)})`); return v; };
const byId = (list, id, what) => list.find(x => x.id === id) || refuse(`no ${what} ${JSON.stringify(id)}`);
// The class a severity calls for when nothing mitigates it.
export const classFor = severity => SEVERITY[severity] >= SEVERITY.major ? "blocking" : "note";

export function applyRecord(led, what, o, {head, repo} = {}) {
  o = o || {};
  switch (what) {
    case "criterion": {
      if (led.kind !== "build") refuse("criteria belong to a build ledger");
      if (led.frozen) refuse("the criteria are frozen; only the user changes one now (return needs-decision)");
      const text = String(need(o, "text")).trim();
      const judged = String(need(o, "judged_by", '"judged_by" is required: diff, check:<name> or by-hand'));
      if (!/^(diff|by-hand|check:[\w.-]+)$/.test(judged)) refuse('"judged_by" is diff, check:<name> or by-hand');
      if (judged.startsWith("check:") && !led.checks.some(c => c.name === judged.slice(6))) refuse(`no check named ${judged.slice(6)} in this repo's config`);
      const ac = storyAc(o.story_ac);
      if (ac && led.criteria.some(c => c.story_ac === ac)) refuse(`${ac} is already a criterion of this ledger`);
      const id = "C" + (led.criteria.length + 1);
      led.criteria.push({id, text, judged_by: judged, status: "open", evidence: null, reopened: 0, history: [], ...(ac ? {story_ac: ac} : {})});
      return id;
    }
    case "freeze": {
      if (led.kind !== "build") refuse("only a build ledger freezes criteria");
      if (!led.criteria.length) refuse("no criteria to freeze");
      led.frozen = true; led.frozen_at = now();
      return "frozen";
    }
    case "round": {
      if (led.kind === "build" && !led.frozen) refuse("freeze the criteria before the first round");
      if (repo && trackedDirty(repo)) refuse("the tree has uncommitted changes: one commit per round");
      const last = led.rounds.length ? led.rounds.at(-1).head : led.start_head;
      if (head === last) refuse("HEAD has not moved since the last round: commit the round first");
      if (repo && !isAncestor(repo, last, head)) refuse(`HEAD ${head.slice(0, 8)} does not build on ${last.slice(0, 8)}: no rewriting a judged commit`);
      if (led.rounds.length >= led.max_rounds) refuse(`round cap reached (${led.max_rounds})`);
      led.rounds.push({n: led.rounds.length + 1, head, from: last, at: now()});
      led.final_head = null;
      return "round " + led.rounds.length;
    }
    case "verdict": {
      const c = byId(led.criteria, o.id, "criterion");
      const status = oneOf(o.status, ["met", "not-met", "regressed"], "status");
      if (status === "met") {
        const evidence = need(o, "evidence", "a met verdict needs evidence (a diff hunk, a passing check, an artifact path)");
        if (c.judged_by.startsWith("check:")) {
          const run = latestRun(led, c.judged_by.slice(6), head);
          if (!run || run.exit !== 0) refuse(`${c.id} is judged by ${c.judged_by}: it needs a passing run of that check at HEAD ${head.slice(0, 8)}`);
        }
        if (c.judged_by === "by-hand" && !(typeof evidence === "string" && fs.existsSync(evidence))) refuse(`${c.id} is judged by hand: evidence must be an artifact file that exists (no artifact = not proved)`);
      }
      if (c.status === "met" && status !== "met") c.reopened++;
      c.status = status; c.evidence = o.evidence || null; c.history.push({status, head, at: now()});
      return c.id + " " + status;
    }
    case "finding": {
      const file = String(need(o, "file", "a finding needs file and line"));
      const line = Number(o.line);
      if (!Number.isInteger(line) || line < 1) refuse("a finding needs file and line (a line number from 1)");
      const scenario = String(need(o, "scenario", "a finding needs a failure scenario: what input or state makes it go wrong, and what happens")).trim();
      if (scenario.length < 15) refuse("the failure scenario is too short to check: say what happens and when");
      const severity = oneOf(o.severity, Object.keys(SEVERITY), "severity");
      const confidence = oneOf(o.confidence, CONFIDENCE, "confidence");
      const ac = storyAc(o.story_ac);
      const id = "F" + (led.findings.length + 1);
      led.findings.push({...(ac ? {story_ac: ac} : {}),
        id, title: String(o.title || scenario.slice(0, 80)), file, line, scenario, severity, confidence,
        axis: oneOf(o.axis || "other", AXES, "axis"), category: oneOf(o.category || "other", CATEGORIES, "category"),
        found_by: String(need(o, "found_by", '"found_by" is required (which finder)')), found_at: head,
        status: "candidate", class: null, reopened: 0, disputes: 0, history: [],
      });
      return id;
    }
    case "triage": {
      const f = byId(led.findings, o.id, "finding");
      const cls = oneOf(o.class, Object.keys(CLASS_WEIGHT), "class");
      const confidence = oneOf(o.confidence, CONFIDENCE, "confidence");
      if (typeof o.refutable !== "boolean") refuse('"refutable" is required (true or false): could the author refute this with context the checker lacks?');
      const kind = oneOf(o.kind, ["flaw", "preference"], "kind");
      const severity = o.severity === undefined ? f.severity : oneOf(o.severity, Object.keys(SEVERITY), "severity");
      if (f.story_ac) {
        // the story's criterion is the user's done-test: unmet, it blocks; the only way out is refuting it from the code
        if (cls !== "blocking" && cls !== "dismissed") refuse(`${f.id} says story criterion ${f.story_ac} is not met: it blocks, or it is refuted and dismissed`);
        if (cls === "dismissed") need(o, "refuted", `dismissing ${f.id} needs "refuted": where the diff meets ${f.story_ac} (file:line)`);
      } else if (cls === "dismissed") {
        if (kind !== "preference") need(o, "refuted", "dismissing a flaw needs \"refuted\": why it is not real, from the code");
      } else {
        if (kind === "preference") refuse("a preference is not a finding: class must be dismissed");
        if (cls === "blocking" && (confidence !== "high" || o.refutable)) refuse("only a high-confidence finding the author could not refute may block; make it a question");
        if (confidence === "low" && cls !== "question") refuse("a low-confidence finding is an open question");
        const lighter = SEVERITY[severity] < SEVERITY[f.severity] || CLASS_WEIGHT[cls] < CLASS_WEIGHT[classFor(f.severity)];
        if (lighter && PROTECTED.includes(f.category)) refuse(`a ${f.category} finding is never downgraded; it blocks, or it is refuted and dismissed`);
        if (lighter && !String(o.mitigated_by || "").trim()) refuse("a downgrade needs \"mitigated_by\": what already contains it");
      }
      Object.assign(f, {class: cls, confidence, refutable: o.refutable, kind, severity, mitigated_by: o.mitigated_by || null,
        refuted: o.refuted || null, reason: o.reason || null, status: cls === "dismissed" ? "dismissed" : "open"});
      f.history.push({triage: cls, head, at: now()});
      return f.id + " " + cls;
    }
    case "response": {
      const f = byId(led.findings, o.id, "finding");
      if (f.status === "candidate") refuse(`${f.id} is not triaged yet`);
      const action = oneOf(o.action, ["fixed", "disputed", "deferred", "blocked"], "action");
      if (action === "fixed") need(o, "commit", "a fix names its commit");
      if (action !== "fixed") need(o, "note", `"${action}" needs a note saying why`);
      if (action === "deferred" && f.class === "blocking") refuse(`${f.id} blocks: it cannot be deferred (dispute it, or return needs-decision)`);
      f.response = {action, commit: o.commit || null, note: o.note || null, fails_before: o.fails_before || null, head};
      f.status = action === "fixed" ? "fixed" : action;
      f.history.push({response: action, head, at: now()});
      return f.id + " " + action;
    }
    case "ruling": {
      const f = byId(led.findings, o.id, "finding");
      const outcome = oneOf(o.outcome, ["resolved", "reopened", "dispute-accepted", "dispute-rejected"], "outcome");
      if (outcome === "resolved" && f.status !== "fixed") refuse(`${f.id} is not marked fixed`);
      if (outcome.startsWith("dispute") && f.status !== "disputed") refuse(`${f.id} is not disputed`);
      if (outcome === "resolved" && f.class === "blocking" && f.response && !f.response.fails_before && !String(o.reason || "").trim())
        refuse(`${f.id} blocks: resolving it needs fails_before on the fix (its test failing on the old head) or a reason why no test can show it`);
      if (outcome === "reopened") { f.reopened++; f.status = "open"; }
      else if (outcome === "dispute-rejected") { f.disputes++; f.status = "open"; }
      else f.status = outcome === "resolved" ? "resolved" : "dismissed";
      f.history.push({ruling: outcome, reason: o.reason || null, head, at: now()});
      return f.id + " " + outcome;
    }
    case "checker-start": {
      led.checker = {head, tree: repo ? treeState(repo) : "", task: o.task || null, at: now()};
      return "checker started";
    }
    case "checker-end": {
      if (!led.checker) refuse("no checker-start to compare with");
      const was = led.checker; led.checker = null;
      const changed = head !== was.head || (repo ? treeState(repo) : "") !== was.tree;
      if (changed) { led.events.push({violation: "checker changed the tree", task: was.task, at: now()}); refuse("the checker changed the repo (HEAD or files moved during a read-only task): its result is void"); }
      return "checker ended clean";
    }
    case "final": {
      const open = openItems(led);
      if (open.untriaged.length) refuse(`untriaged findings: ${open.untriaged.join(", ")}`);
      led.final_head = head; led.final_at = now();
      return "final pass at " + head.slice(0, 8);
    }
    default: refuse(`unknown record "${what}"`);
  }
}

export function record(repo, what, obj, {kind} = {}) {
  const {file, led} = load(repo, kind);
  let result;
  try { result = applyRecord(led, what, obj, {head: headOf(repo), repo}); }
  catch (e) { if (what === "checker-end" && e instanceof Refused) save(file, led); throw e; } // keep the violation, close the checker
  led.events.push({what, result, at: now()});
  save(file, led);
  return result;
}

// ---- checks ----
const latestRun = (led, name, head) => [...led.runs].reverse().find(r => r.name === name && r.head === head);
const LIGHT = path.join(HERE, "light.sh");

export function runCheck(repo, name, {kind, baseline = false, light = LIGHT} = {}) {
  const {file, led} = load(repo, kind);
  const check = led.checks.find(c => c.name === name) || refuse(`no check named ${name}`);
  const logs = path.join(path.dirname(file), slug(led.branch) + ".logs");
  fs.mkdirSync(logs, {recursive: true});
  let dir = repo, cleanup = null, head = headOf(repo);
  if (baseline) {
    head = led.base_sha;
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "rh-baseline-"));
    fs.rmdirSync(dir);
    git(repo, "worktree", "add", "--detach", dir, led.base_sha);
    cleanup = () => { tryGit(repo, "worktree", "remove", "--force", dir); };
  }
  const log = path.join(logs, `${baseline ? "baseline" : "r" + led.rounds.length}-${slug(name)}-${head.slice(0, 8)}.log`);
  const fd = fs.openSync(log, "w");
  const t0 = Date.now();
  let r;
  try { r = spawnSync("bash", [light, "bash", "-c", check.command], {cwd: dir, stdio: ["ignore", fd, fd], env: process.env}); }
  finally { fs.closeSync(fd); if (cleanup) cleanup(); }
  const run = {name, head, exit: r.status === null ? 128 : r.status, log, secs: Math.round((Date.now() - t0) / 1000), at: now(), baseline};
  if (baseline) led.baseline[name] = run; else led.runs.push(run);
  led.events.push({what: "check", result: `${name} exit ${run.exit}`, at: now()});
  save(file, led);
  return run;
}

// ---- state ----
export function openItems(led) {
  const f = led.findings;
  return {
    untriaged: f.filter(x => x.status === "candidate").map(x => x.id),
    blocking: f.filter(x => x.class === "blocking" && !["resolved", "dismissed"].includes(x.status)).map(x => x.id),
    notes: f.filter(x => x.class === "note" && !["resolved", "dismissed"].includes(x.status)).map(x => x.id),
    questions: f.filter(x => x.class === "question" && !["resolved", "dismissed"].includes(x.status)).map(x => x.id),
    unmet: led.criteria.filter(c => c.status !== "met" && c.judged_by !== "by-hand").map(c => c.id),
    byHand: led.criteria.filter(c => c.judged_by === "by-hand" && c.status !== "met").map(c => c.id),
    escalate: [
      ...f.filter(x => x.reopened >= REOPEN_LIMIT).map(x => `${x.id} reopened ${x.reopened} times`),
      ...f.filter(x => x.disputes >= REOPEN_LIMIT).map(x => `${x.id} dispute rejected ${x.disputes} times`),
      ...f.filter(x => x.status === "blocked").map(x => `${x.id} blocked: ${x.response && x.response.note}`),
      ...led.criteria.filter(c => c.reopened >= REOPEN_LIMIT).map(c => `${c.id} reopened ${c.reopened} times`),
    ],
  };
}

// Why the gate fails for one ledger at HEAD (empty: it passes).
// laterReview: a review ledger of the same branch whose final pass covers HEAD. It takes over HEAD for a build ledger
// whose own final pass is an earlier commit of this branch: the build's criteria must still be met, its checks are the
// review's.
export function gateProblems(led, head, {laterReview = false} = {}) {
  const o = openItems(led), out = [];
  const handedOver = laterReview && led.kind === "build" && !!led.final_head;
  if (!handedOver && led.final_head !== head) out.push(led.final_head ? `the final pass covered ${led.final_head.slice(0, 8)}, not HEAD ${head.slice(0, 8)}` : "no final pass yet");
  if (o.untriaged.length) out.push("untriaged: " + o.untriaged.join(", "));
  if (o.blocking.length) out.push("blocking open: " + o.blocking.join(", "));
  if (o.unmet.length) out.push("criteria not met: " + o.unmet.join(", "));
  if (o.escalate.length) out.push("needs a decision: " + o.escalate.join("; "));
  if (!handedOver) for (const c of led.checks) { const r = latestRun(led, c.name, head); if (!r) out.push(`check ${c.name} has no run at HEAD`); else if (r.exit !== 0 && !(led.baseline[c.name] && led.baseline[c.name].exit !== 0)) out.push(`check ${c.name} exit ${r.exit} at HEAD`); }
  if (led.kind === "build" && !led.frozen) out.push("criteria never frozen");
  return out;
}

export function gate(repo, {kind} = {}) {
  const branch = branchOf(repo), head = headOf(repo);
  const kinds = kind ? [kind] : KINDS.filter(k => fs.existsSync(ledgerPath(repo, k, branch)));
  if (!kinds.length) return {ok: false, problems: [`no ledger for branch ${branch}`]};
  const problems = [], leds = Object.fromEntries(kinds.map(k => [k, load(repo, k).led]));
  const laterReview = !!(leds.review && leds.review.final_head === head && leds.build && leds.build.final_head && isAncestor(repo, leds.build.final_head, head));
  for (const k of kinds) for (const p of gateProblems(leds[k], head, {laterReview})) problems.push(`${k}: ${p}`);
  return {ok: !problems.length, head, problems};
}

const short = s => s ? s.slice(0, 8) : "none";
function checksLine(led, head) {
  const runs = led.checks.map(c => latestRun(led, c.name, head)).filter(Boolean);
  if (!runs.length) return "checks: none run at HEAD";
  return `checks at ${short(head)}: ${runs.map(r => `${r.name} exit ${r.exit}`).join(", ")} (logs: ${runs.map(r => r.log).join(", ")})`;
}
function baselineLine(led) {
  const b = Object.values(led.baseline);
  if (!b.length) return "baseline: not run";
  const bad = b.filter(r => r.exit !== 0).map(r => r.name);
  return "baseline failures: " + (bad.length ? bad.join(", ") : "none");
}

// The strings a worker's JSON report takes, plus the status the ledger supports.
export function reportOf(led, head, {laterReview = false} = {}) {
  const o = openItems(led), problems = gateProblems(led, head, {laterReview}), passed = !problems.length;
  const parts = [], notDone = [];
  if (led.kind === "build") {
    const met = led.criteria.filter(c => c.status === "met").length;
    parts.push(`criteria ${met}/${led.criteria.length} met` + (o.byHand.length ? `; by hand, not proved: ${o.byHand.join(", ")}` : ""));
    const story = led.criteria.filter(c => c.story_ac);
    if (story.length) parts.push("story criteria: " + story.map(c => `${c.story_ac} (${c.id} ${c.status}${(led.story_ticks || {})[c.story_ac] ? ", ticked" : ""})`).join(", "));
    const unmetStory = story.filter(c => c.status !== "met");
    if (unmetStory.length) notDone.push("story criteria not met: " + unmetStory.map(c => c.story_ac).join(", "));
  }
  const f = led.findings, cnt = cls => f.filter(x => x.class === cls).length;
  if (led.kind === "review" || f.length) {
    parts.push(`review: ${f.length} findings (${cnt("blocking")} blocking, ${cnt("note")} notes, ${cnt("question")} questions, ${cnt("dismissed")} dismissed), ${f.filter(x => x.status === "resolved").length} resolved`);
  }
  parts.push(checksLine(led, head), baselineLine(led), `rounds ${led.rounds.length}/${led.max_rounds}`);
  parts.push(passed ? `gate passed at ${short(head)}` : `gate not passed at ${short(head)}`);
  if (o.unmet.length) notDone.push("criteria not met: " + o.unmet.join(", "));
  if (o.byHand.length) notDone.push("not proved by hand: " + o.byHand.join(", "));
  if (o.blocking.length) notDone.push("blocking findings open: " + o.blocking.join(", "));
  if (o.notes.length) notDone.push("notes left: " + o.notes.join(", "));
  if (o.questions.length) notDone.push("open questions: " + o.questions.map(id => `${id} ${f.find(x => x.id === id).title}`).join("; "));
  if (!passed) notDone.push("gate: " + problems.join("; "));
  let status = passed ? "done" : "failed", question = "", dflt = "";
  if (o.escalate.length) { status = "needs-decision"; question = "The loop cannot settle: " + o.escalate.join("; ") + ". Keep the current code or take the reviewer's side?"; dflt = "keep the current code and list it in not_done"; }
  else if (!passed && led.rounds.length >= led.max_rounds) status = led.kind === "build" && !led.criteria.some(c => c.status === "met") ? "failed" : "done";
  else if (!passed) status = "in-progress";
  return {proof: parts.join("; "), not_done: notDone.join("; "), status, question, default: dflt};
}

export function report(repo, {kind} = {}) {
  const head = headOf(repo), branch = branchOf(repo);
  const kinds = kind ? [kind] : KINDS.filter(k => fs.existsSync(ledgerPath(repo, k, branch)));
  if (!kinds.length) refuse(`no ledger for branch ${branch}`);
  const leds = Object.fromEntries(kinds.map(k => [k, load(repo, k).led]));
  const laterReview = !!(leds.review && leds.review.final_head === head && leds.build && leds.build.final_head && isAncestor(repo, leds.build.final_head, head));
  const each = kinds.map(k => reportOf(leds[k], head, {laterReview}));
  if (each.length === 1) return each[0];
  const rank = ["needs-decision", "failed", "in-progress", "done"];
  const worst = each.map(r => r.status).sort((a, b) => rank.indexOf(a) - rank.indexOf(b))[0];
  const q = each.find(r => r.question) || {};
  return {proof: each.map(r => r.proof).join(" | "), not_done: each.map(r => r.not_done).filter(Boolean).join(" | "), status: worst, question: q.question || "", default: q.default || ""};
}

// ---- story ticks (docs/stories.md, "How the working skills use a story") ----
// The one place a loop ticks a story's criterion: only after the gate passes, only a met criterion with a story_ac,
// with the ledger's evidence and the commit as proof. A criterion judged by hand and left unproved is never ticked.
export function storyTicks(repo, {pr = "", dryRun = false, storiesCli = path.join(HERE, "stories.mjs")} = {}) {
  const g = gate(repo);
  if (!g.ok) refuse("the gate has not passed: " + g.problems.join("; "));
  if (!fs.existsSync(ledgerPath(repo, "build"))) return {ticked: [], not_ticked: ["no build ledger on this branch: no story criterion was recorded"]};
  const {file, led} = load(repo, "build");
  led.story_ticks = led.story_ticks || {};
  const ticked = [], not_ticked = [];
  for (const c of led.criteria.filter(c => c.story_ac)) {
    const [ref, id] = c.story_ac.split(" ");
    if (c.status !== "met" || !c.evidence) { not_ticked.push(`${c.story_ac}: ${c.id} ${c.judged_by === "by-hand" ? "judged by hand, no artifact" : c.status}`); continue; }
    if (led.story_ticks[c.story_ac] === g.head) { ticked.push(c.story_ac + " (already)"); continue; }
    const proof = `${String(c.evidence).replace(/\s+/g, " ").slice(0, 600)} (commit ${g.head.slice(0, 12)}${pr ? ", " + pr : ""})`;
    if (dryRun) { ticked.push(`${c.story_ac} (dry run): ${proof}`); continue; }
    const r = spawnSync(process.execPath, [storiesCli, "tick", ref, id, "--proof", proof], {encoding: "utf8"});
    if (r.status !== 0) { not_ticked.push(`${c.story_ac}: tick failed: ${(r.stderr || r.stdout || "").trim().slice(0, 300)}`); continue; }
    led.story_ticks[c.story_ac] = g.head; ticked.push(c.story_ac);
  }
  if (!dryRun) save(file, led);
  return {ticked, not_ticked};
}

// ---- CLI ----
function parse(argv) {
  const o = {_: []};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--baseline" || a === "--all" || a === "--dry-run") o[a.slice(2)] = true;
    else if (a.startsWith("--")) o[a.slice(2)] = argv[++i];
    else o._.push(a);
  }
  return o;
}

export function main(argv, out = s => console.log(s), err = s => console.error(s)) {
  const o = parse(argv), [cmd, arg] = o._;
  const repo = path.resolve(o.repo || process.cwd());
  try {
    switch (cmd) {
      case "init": {
        const r = init(repo, {kind: o.kind, base: o.base, from: o.from, task: o.task, maxRounds: o["max-rounds"] ? Number(o["max-rounds"]) : undefined, coordinator: o.coordinator});
        out(JSON.stringify({file: r.file, resumed: r.resumed, base_sha: r.led.base_sha, checks: r.led.checks, notes: r.led.config.notes}, null, 2));
        return 0;
      }
      case "status": out(JSON.stringify(load(repo, o.kind).led, null, 2)); return 0;
      case "record": {
        if (!arg) refuse("record what? (criterion, freeze, round, verdict, finding, triage, response, ruling, checker-start, checker-end, final)");
        let obj = {};
        const text = o.json !== undefined ? o.json : o.file !== undefined ? fs.readFileSync(o.file, "utf8") : null;
        if (text !== null) { try { obj = JSON.parse(text); } catch (e) { refuse("--json is not valid JSON: " + e.message); } }
        out(record(repo, arg, obj, {kind: o.kind}));
        return 0;
      }
      case "check": {
        const {led} = load(repo, o.kind);
        const names = o.all || !arg ? led.checks.map(c => c.name) : [arg];
        if (!names.length) refuse("this repo has no checks (add them to .roundhouse.json)");
        let worst = 0;
        for (const n of names) { const r = runCheck(repo, n, {kind: o.kind, baseline: !!o.baseline}); out(`${n} exit ${r.exit} (${r.secs}s) log ${r.log}`); worst = worst || r.exit; }
        return worst ? 1 : 0;
      }
      case "gate": {
        const g = gate(repo, {kind: o.kind});
        if (g.ok) out(`gate passed at ${g.head}`); else err("gate failed: " + g.problems.join("; "));
        return g.ok ? 0 : 1;
      }
      case "report": out(JSON.stringify(report(repo, {kind: o.kind}), null, 2)); return 0;
      case "story-ticks": {
        const r = storyTicks(repo, {pr: o.pr || "", dryRun: !!o["dry-run"], ...(o["stories-cli"] ? {storiesCli: path.resolve(o["stories-cli"])} : {})});
        out(JSON.stringify(r, null, 2));
        return r.not_ticked.some(x => / tick failed: /.test(x)) ? 1 : 0;
      }
      default:
        out(fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n").slice(1, 32).map(l => l.replace(/^\/\/ ?/, "")).join("\n"));
        return cmd ? 2 : 0;
    }
  } catch (e) {
    err("loop-ledger: " + (e instanceof Refused ? "refused: " : "") + e.message);
    return 1;
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) process.exit(main(process.argv.slice(2)));
