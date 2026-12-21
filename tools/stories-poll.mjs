#!/usr/bin/env node
// tools/stories-poll.mjs: the Stories watcher's pass (docs/stories.md, "The bridge's list"). Plain Node, no packages, no
// AI. It reads the stories with `gh` and its stored login, through the same code as the CLI (tools/stories.mjs,
// tools/stories-format.mjs), and hands the bridge one snapshot; the bridge itself never talks to the forge.
//
//   node tools/stories-poll.mjs --once [--watchers <state>/watchers.json | --config <file>] [--state-dir <dir>]
//        [--bridge "<bridge command>"] [--gh "<command>"]
//
// The bridge runs it (the "stories" watcher, bridge/watchers.mjs: `--once --watchers <state>/watchers.json` on its
// interval) once Stories is on; its repos and its order repo are the "stories" part of watchers.json.
// One pass:
//   1. Every story of every repo (label `story`: the open ones, and those closed in the last doneDays), and the order
//      issue. A repo that cannot be read is sent as {repo, error}: the bridge keeps what it had for it.
//   2. Each story's text through the format module, with the caps of a snapshot; its rank, blockers, pull requests.
//      A story whose author is not trusted is sent with its title only.
//   3. Questions (to-do 876): the comments of the last 7 days on a trusted story or the order issue, written by a
//      trusted author (owner, member or collaborator), that are not Claude's own answers or this tool's own notes.
//      The bridge turns each new one into one chat message.
//   4. One file (mode 600, deleted after), sent with `<bridge> --stories-sync-file <file> --json`.
//   5. The answer names Claude's answers that wait to be posted: each is posted under its story as a comment that
//      starts "(Claude)", and the bridge is told. A posted answer is noted in stories-poll-state.json first, so one
//      whose report was lost is never posted twice.
//   6. It also names his drags on the Plan's Up next (story #399, `moves`): each is written to the order issue as
//      `stories.mjs rank` writes it (rankStory), and the bridge is told ({moved}); a refused one is told too.
// Exit 0 with a WATCHER-SUMMARY line; 1 when a repo or the bridge failed (the reason is the last stderr line).
// --bridge defaults to this checkout's tools/bridge.mjs; --gh replaces `gh` (the tests' fake forge). Nothing runs
// through a shell; what the forge sends back is data.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import * as F from "./stories-format.mjs";
import {GhError, makeGh, hub, readConfig, world, blockers, ordered, rankStory} from "./stories.mjs";
import {readJson, writeJson} from "./watcher-pass.mjs";
import {readLimit, waitLine} from "./github-limit.mjs";

export const COMMENT_DAYS = 7, COMMENTS_MAX = 100, STORIES_MAX = 300;
const STATE_FILE = "stories-poll-state.json";
const words = s => [...String(s).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);

// One story as the snapshot carries it.
function snap(s, rank, by) {
  const c = F.capStory(s.title, s.parsed);
  const base = {ref: s.ref, title: c.title, url: s.url, open: s.open, reason: s.open ? "" : s.reason === "COMPLETED" ? "completed" : "not_planned", trusted: s.trusted, rank: s.open && rank ? rank : null, createdAt: s.createdAt || "", closedAt: s.closedAt || ""};
  if (!s.trusted) return base;
  const dep = b => ({ref: b.ref, open: !!b.open, ...(b.title ? {title: b.title} : {})});
  const prs = [...s.prs, ...(s.parts || []).filter(p => !s.prs.some(x => x.url === p.url)).map(p => ({...p, part: true}))];
  return {...base, why: c.why, criteria: c.criteria, notes: c.notes, other: c.other, flags: c.flags, format: c.format, ...(s.waitsOnOwner ? {waitsOnOwner: true} : {}), ...(c.cut ? {cut: true} : {}),
    blockedBy: by.slice(0, F.CAPS.blockers).map(dep), blocks: s.blocking.slice(0, F.CAPS.blockers).map(dep), prs: prs.slice(0, 10)};
}

// What one pass read → the body of POST /v1/stories. now: the clock (ms).
export function snapshot(H, cfg, now = Date.now()) {
  const warns = [];
  const w = world(H, cfg, m => warns.push(m), {feed: true});
  const failed = new Map(w.errors.filter(e => !e.startsWith("the order (")).map(e => { const i = e.indexOf(": "); return [e.slice(0, i), e.slice(i + 2)]; }));
  const repos = cfg.repos.map(r => failed.has(r) ? {repo: r, error: failed.get(r)} : {repo: r, ...(w.repos.get(r) && w.repos.get(r).private ? {private: true} : {})});
  const orderError = w.errors.find(e => e.startsWith("the order ("));
  const order = orderError ? {error: orderError.slice(orderError.indexOf(": ") + 2)} : w.order ? {ref: w.order.issue.ref, url: w.order.issue.url} : null;
  const old = now - cfg.doneDays * 86400000;
  const open = ordered(H, w).map(r => snap(r.s, r.rank, r.by));
  const closed = [...w.stories.values()].filter(s => s.isStory && !s.open && s.closedAt && Date.parse(s.closedAt) >= old)
    .sort((a, b) => String(b.closedAt).localeCompare(String(a.closedAt))).map(s => snap(s, 0, s.trusted ? blockers(H, s, w) : []));
  const all = [...open, ...closed];
  // questions: trusted authors' comments on trusted stories and on the order issue
  const since = now - COMMENT_DAYS * 86400000, comments = [];
  const asked = [...[...w.stories.values()].filter(s => s.isStory && s.trusted), ...(w.order ? [w.order.issue] : [])];
  for (const s of asked) for (const c of s.comments || []) {
    if (!c.id || !F.trusted(c.association) || !F.isQuestion(c.body) || !(Date.parse(c.createdAt) >= since)) continue;
    comments.push({id: c.id, ref: s.ref, title: s.title, url: c.url, body: F.cap(c.body.trim(), F.COMMENT_MAX).text, at: c.createdAt, login: c.login});
  }
  comments.sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return {repos, order, stories: all.slice(0, STORIES_MAX), ...(all.length > STORIES_MAX ? {more: true} : {}), errors: warns.slice(0, 20), comments: comments.slice(-COMMENTS_MAX),
    failed: [...w.errors]};
}

function send(bridge, body) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "stories-poll-"));
  const file = path.join(dir, "stories.json");
  try {
    fs.writeFileSync(file, JSON.stringify(body), {mode: 0o600});
    const r = spawnSync(bridge[0], [...bridge.slice(1), "--stories-sync-file", file, "--json"], {encoding: "utf8", timeout: 120000, maxBuffer: 32 * 1024 * 1024});
    if (r.status !== 0) throw new Error(String(r.stderr || r.error || "exit " + r.status).trim().split("\n").pop());
    try { return JSON.parse(r.stdout); } catch { throw new Error("the bridge's answer is not JSON"); }
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
}

// One pass. → {errors: [text], summary: {checked, found}}
export function pass({cfg, gh, bridge, stateDir, now = Date.now()}) {
  const H = hub(gh), errors = [];
  const stateFile = stateDir ? path.join(stateDir, STATE_FILE) : "";
  const state = stateFile ? readJson(stateFile) : {};
  let posted = Array.isArray(state.posted) ? state.posted.filter(Number.isInteger) : [];
  const {failed, ...body} = snapshot(H, cfg, now);
  // GitHub limited this pass (tools/github-limit.mjs): nothing is sent (the bridge keeps what it had) and it waits
  const held = stateDir ? readLimit(stateDir) : null;
  if (held) return {errors: [], summary: null, wait: held.until};
  errors.push(...failed);
  let answer;
  try { answer = send(bridge, {...body, posted}); } catch (err) { return {errors: [...errors, "the bridge did not take the stories: " + err.message], summary: null}; }
  const told = new Set(posted);
  posted = [];
  let answered = 0;
  for (const r of Array.isArray(answer.replies) ? answer.replies : []) {
    const ref = F.parseRef(r && r.ref);
    if (!ref || !Number.isInteger(r.id) || typeof r.text !== "string" || !r.text.trim() || told.has(r.id)) continue;
    try {
      H.rest("POST", `repos/${ref.repo}/issues/${ref.number}/comments`, {body: F.claudeComment(r.text)});
      posted.push(r.id); answered++;
      if (stateFile) writeJson(stateFile, {posted}); // before the bridge is told: a lost report never posts it twice
    } catch (err) { if (!(err instanceof GhError)) throw err; errors.push(`the answer to message ${r.id} was not posted on ${F.refText(ref)}: ${err.message}`); }
  }
  // story #399: his drags on the Plan, written to the order issue the way `stories.mjs rank` writes it; each one written
  // or refused is told back ({moved}), so the bridge stops putting it into the snapshot (a refused one: the next pass's
  // read puts the order back as the issue has it)
  const moved = [];
  let reordered = 0;
  for (const m of Array.isArray(answer.moves) ? answer.moves : []) {
    const ref = F.parseRef(m && m.ref), anchor = m && (m.before || m.after);
    if (!ref || !Number.isInteger(m.id)) continue;
    const place = m.top === true ? {top: true} : m.before ? {before: String(m.before)} : m.after ? {after: String(m.after)} : null;
    if (!place || (anchor && !F.parseRef(anchor))) { moved.push(m.id); continue; }
    try { rankStory(H, cfg, ref, place); reordered++; }
    catch (err) { if (!(err instanceof GhError || err instanceof F.StoryError)) throw err; errors.push(`the move of ${F.refText(ref)} was not written to the order: ${err.message}`); }
    moved.push(m.id);
  }
  if (moved.length) { try { send(bridge, {moved}); } catch (err) { errors.push("the bridge was not told about the moves written: " + err.message); } }
  if (posted.length) { try { send(bridge, {posted}); posted = []; } catch (err) { errors.push("the bridge was not told about the posted answers: " + err.message); } }
  if (stateFile && (posted.length || told.size)) writeJson(stateFile, {posted});
  const n = (k, one, many = one + "s") => k + " " + (k === 1 ? one : many), fresh = +answer.comments || 0;
  return {errors, summary: {checked: n(cfg.repos.length, "repo"), found: [n(body.stories.length, "story", "stories"), ...(fresh ? [n(fresh, "new comment")] : []), ...(answered ? [n(answered, "answer") + " posted"] : []), ...(reordered ? [n(reordered, "move") + " written to the order"] : [])].join(", ")}};
}

function main(argv) {
  const o = {}, valued = ["--watchers", "--config", "--state-dir", "--bridge", "--gh"];
  for (let i = 0; i < argv.length; i++) {
    if (valued.includes(argv[i])) { if (argv[i + 1] == null) { console.error("stories-poll: " + argv[i] + " needs a value"); return 2; } o[argv[i]] = argv[++i]; }
    else if (argv[i] !== "--once") { console.error("usage: stories-poll.mjs --once [--watchers <state>/watchers.json | --config <file>] [--state-dir <dir>] [--bridge \"<bridge command>\"] [--gh \"<command>\"]"); return 2; }
  }
  const stateDir = o["--state-dir"] || process.env.NR_HOOK_STATE || (o["--watchers"] ? path.dirname(path.resolve(o["--watchers"])) : "");
  let cfg;
  try { cfg = readConfig({...(o["--watchers"] ? {"--watchers": o["--watchers"]} : {}), ...(o["--config"] ? {"--config": o["--config"]} : {}), ...(stateDir ? {"--state-dir": stateDir} : {})}); }
  catch (err) { console.error("stories-poll: " + err.message); return 1; }
  if (!cfg.repos.length) { console.error("stories-poll: no story repos are set (Settings > Watchers > Stories: its repos and its order repo)"); return 1; }
  const bridge = o["--bridge"] ? words(o["--bridge"]) : [process.execPath, path.join(path.dirname(fileURLToPath(import.meta.url)), "bridge.mjs")];
  let r;
  const held = stateDir ? readLimit(stateDir) : null;
  if (held) { console.log(waitLine(held.until)); return 0; } // no call while GitHub limits us: a wait, not a failure
  try { r = pass({cfg, gh: makeGh(o["--gh"], {limitDir: stateDir || null}), bridge, stateDir}); }
  catch (err) { if (!(err instanceof GhError || err instanceof F.StoryError)) throw err; console.error("stories-poll: " + err.message); return 1; }
  if (r.wait) { console.log(waitLine(r.wait)); return 0; }
  if (r.summary) console.log("WATCHER-SUMMARY " + JSON.stringify(r.summary));
  for (const e of r.errors) console.error("stories-poll: " + e);
  return r.errors.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
