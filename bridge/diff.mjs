// bridge/diff.mjs — Changes on a Work row or an MRs row (story #322, docs/plans/2026-12-18-diff-review.md): the files a
// worker changed with their +/- counts, and one file's unified diff, read from git on this Mac only when he taps
// (GET /v1/diff). Nothing is written, fetched, checked out or stored; git runs through the injected runner (execFile,
// argument lists, never a shell), so the tests need no repo for most of it.
//   - list:  {target, mode, branch, base, baseSha, headSha, asOf, files: [{path, old?, added, removed, binary, status,
//            untracked?, hidden?, tooBig?}], total: {files, added, removed}, more}
//   - file:  {path, old?, added, removed, binary, status, lines: [{k: "h"|"c"|"a"|"r", o?, n?, t}], tooBig?, cut?}
// Secrets (AC4): a path secretPath names is listed as hidden (no counts) and git never runs on it; a file= for one is
// refused (403). Every served line also goes through redactSecrets. Size (AC4): DIFF_MAX_FILES files listed (`more`
// counts the rest), a file over DIFF_MAX_FILE_LINES changed lines or DIFF_MAX_FILE_BYTES of diff answers tooBig with
// its counts, a line over DIFF_MAX_LINE_CHARS is cut.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import {execFile, execFileSync} from "node:child_process";
import {redactSecrets} from "./redact.mjs";
import {reposOf} from "../tools/watch-worktrees.mjs";

export const DIFF_MAX_FILES = 300;
export const DIFF_MAX_FILE_LINES = 2000;
export const DIFF_MAX_FILE_BYTES = 200 * 1024;
export const DIFF_MAX_LINE_CHARS = 2000;
export const DIFF_UNTRACKED_READ = 256 * 1024; // an untracked file is read at most this far to count its lines
export const DIFF_GIT_TIMEOUT_MS = 10000;
export const DIFF_PER_MIN = 60;
const REF_RE = /^[A-Za-z0-9_][A-Za-z0-9._\/-]{0,199}$/;

const fail = (code, message, errCode) => Object.assign(new Error(message), {code, errCode});

// ---- secrets: by base name and folder, case-insensitive -------------------------------------------------------------
const SECRET_DIRS = new Set([".ssh", ".aws", ".gnupg", ".docker", ".kube"]);
const SECRET_NAME = [
  /^\.env$/, /^\.env\..+$/, /\.env$/,
  /\.(pem|key|p12|pfx|jks|keystore|mobileprovision|p8|der|crt|cer|asc|gpg|ppk|tfvars|tfstate|kdbx)$/,
  /^id_(rsa|dsa|ecdsa|ed25519)/, /^credentials?($|[._-])/, /^secrets?($|[._-])/, /^\.?(npmrc|netrc|pypirc|pgpass|htpasswd|git-credentials)$/,
  /^service[-_]?account.*\.json$/, /^google-services\.json$/, /^googleservice-info\.plist$/, /^authkey_.*$/,
];
const SECRET_OK = /^\.env\.(example|sample|template|dist|defaults?)$/; // the shapes a repo commits on purpose
// credentials* / secrets* named source code (a script that reads secrets, say) is code to review, not a secret; its
// lines still go through redactSecrets
const BY_WORD = /^(credentials?|secrets?)($|[._-])/;
const CODE_EXT = /\.(sh|zsh|bash|mjs|cjs|js|jsx|ts|tsx|purs|swift|kt|java|py|rb|go|rs|c|h|m|cpp|md|txt|html|css)$/;
export function secretPath(p) {
  const parts = String(p || "").toLowerCase().split("/").filter(Boolean);
  if (!parts.length) return false;
  if (parts.slice(0, -1).some(d => SECRET_DIRS.has(d))) return true;
  const base = parts[parts.length - 1];
  if (SECRET_OK.test(base)) return false;
  if (BY_WORD.test(base) && CODE_EXT.test(base)) return false;
  return SECRET_NAME.some(rx => rx.test(base));
}
// The relay carries RPC_MAX_CHUNKS pieces of RPC_CHUNK base64 characters after deflate (bridge/phonerelay.mjs: 96 x 2400
// = 172,800 bytes); an answer is held under this so the phone never fails where the Mac shows it.
export const RELAY_FIT = 150000;
export const deflatedSize = v => zlib.deflateRawSync(Buffer.from(JSON.stringify(v))).length;

// ---- parsing ------------------------------------------------------------------------------------------------------
// `git diff --numstat -z -M`: "A\tR\tpath\0", or for a rename "A\tR\t\0old\0new\0"; "-\t-\t" is a binary file.
export function parseNumstat(z) {
  const parts = String(z || "").split("\0"), out = [];
  for (let i = 0; i < parts.length; i++) {
    const head = parts[i];
    if (!head) continue;
    const m = /^(-|\d+)\t(-|\d+)\t(.*)$/s.exec(head);
    if (!m) continue;
    const binary = m[1] === "-" && m[2] === "-";
    const row = {path: m[3], added: binary ? 0 : +m[1], removed: binary ? 0 : +m[2], binary};
    if (m[3] === "") { row.old = parts[++i] || ""; row.path = parts[++i] || ""; }
    if (row.path) out.push(row);
  }
  return out;
}

// `git diff --name-status -z -M`: "S\0path\0", or "R100\0old\0new\0". Answers {path: status word}.
export function parseNameStatus(z) {
  const parts = String(z || "").split("\0"), out = {};
  for (let i = 0; i < parts.length; i++) {
    const s = parts[i];
    if (!s) continue;
    const c = s[0];
    if (c === "R" || c === "C") { i++; const p = parts[++i]; if (p) out[p] = c === "R" ? "renamed" : "added"; }
    else { const p = parts[++i]; if (p) out[p] = c === "A" ? "added" : c === "D" ? "deleted" : "changed"; }
  }
  return out;
}

const cutLine = t => t.length > DIFF_MAX_LINE_CHARS ? t.slice(0, DIFF_MAX_LINE_CHARS) + "…" : t;
// A unified diff's text as rows: h (hunk header), c (context), a (added), r (removed), with old (o) and new (n) numbers.
// The file headers (diff --git, index, ---, +++) and "\ No newline" lines are left out.
export function parseDiff(text) {
  const lines = String(text || "").split("\n"), out = [];
  let o = 0, n = 0, inHunk = false;
  for (const raw of lines) {
    const hm = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(raw);
    if (hm) { o = +hm[1]; n = +hm[2]; inHunk = true; out.push({k: "h", t: cutLine(raw)}); continue; }
    if (!inHunk) continue;
    if (raw.startsWith("diff --git ")) { inHunk = false; continue; }
    const c = raw[0], t = cutLine(raw.slice(1));
    if (c === "+") out.push({k: "a", n: n++, t});
    else if (c === "-") out.push({k: "r", o: o++, t});
    else if (c === " ") out.push({k: "c", o: o++, n: n++, t});
    // "\ No newline at end of file" and the empty last line: nothing
  }
  return out;
}

// Does a remote URL name the forge repo "owner/name" (GitHub) or "group/sub/name" (GitLab)?
export function repoMatches(url, repo) {
  const u = String(url || "").trim().replace(/\/+$/, "").replace(/\.git$/, "").toLowerCase(), r = String(repo || "").trim().replace(/^\/+|\/+$/g, "").toLowerCase();
  if (!u || !r) return false;
  return u.endsWith("/" + r) || u.endsWith(":" + r);
}

// ---- git ------------------------------------------------------------------------------------------------------------
// The real runner: execFile, never a shell; no prompt, no optional locks, no external diff or textconv. {ok, code, out}.
export function gitRunner({timeout = DIFF_GIT_TIMEOUT_MS, maxBuffer = 4 * 1024 * 1024} = {}) {
  return (args, cwd) => new Promise(resolve => {
    execFile("git", ["--literal-pathspecs", "-c", "core.quotepath=off", ...args], {cwd, timeout, maxBuffer, encoding: "utf8", env: {...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0", GIT_EXTERNAL_DIFF: "", GIT_PAGER: "cat"}},
      (err, stdout) => resolve({ok: !err, code: err ? (typeof err.code === "number" ? err.code : -1) : 0, out: String(stdout || ""), big: !!(err && /maxBuffer/i.test(String(err.message)))}));
  });
}
const DIFF_OPTS = ["--no-ext-diff", "--no-textconv", "--no-color"];

// Where to diff: {dir, mode: "worktree"|"branch", ref?, base: branch name}. The base commit: merge-base of the head and
// origin/<base> (else <base>). Answers {baseSha, headSha, asOf} or throws a plain line.
async function baseOf(git, where) {
  const head = where.mode === "worktree" ? "HEAD" : where.ref;
  const cands = [where.base && "origin/" + where.base, where.base, "origin/HEAD", "origin/main", "main", "origin/master", "master"].filter(Boolean);
  for (const b of [...new Set(cands)]) {
    if (!REF_RE.test(b)) continue;
    const r = await git(["merge-base", head, b], where.dir);
    if (r.ok && /^[0-9a-f]{7,64}$/.test(r.out.trim())) {
      const h = await git(["log", "-1", "--format=%H %ct", head, "--"], where.dir);
      const [headSha = "", ct = "0"] = h.out.trim().split(" ");
      return {baseSha: r.out.trim(), headSha, asOf: (+ct || 0) * 1000, baseName: b.replace(/^origin\//, "")};
    }
  }
  throw fail(422, "No common commit with the base branch, so there is nothing to compare against.");
}

function lineCount(buf) { let n = 0; for (const b of buf) if (b === 10) n++; return buf.length && buf[buf.length - 1] !== 10 ? n + 1 : n; }
// An untracked file: lstat (never through a link), read at most DIFF_UNTRACKED_READ. {added, binary, tooBig}
function untrackedFacts(dir, p, fsx = fs) {
  try {
    const st = fsx.lstatSync(path.join(dir, p));
    if (!st.isFile()) return {added: 0, binary: true, size: st.size};
    const fd = fsx.openSync(path.join(dir, p), "r"), len = Math.min(st.size, DIFF_UNTRACKED_READ), buf = Buffer.alloc(len);
    try { fsx.readSync(fd, buf, 0, len, 0); } finally { fsx.closeSync(fd); }
    if (buf.subarray(0, 8000).includes(0)) return {added: 0, binary: true, size: st.size};
    return {added: lineCount(buf), binary: false, size: st.size, partial: st.size > len};
  } catch { return {added: 0, binary: true, size: 0}; }
}

// Every changed file with its counts, secrets hidden, sorted by path; untracked work too in a worktree.
async function allFiles(git, where, base, fsx) {
  const range = where.mode === "worktree" ? [base.baseSha] : [base.baseSha, where.ref];
  const ns = await git(["diff", ...DIFF_OPTS, "--numstat", "-z", "-M", ...range, "--"], where.dir);
  if (!ns.ok) throw ns.big || ns.code === -1 ? fail(413, "Too many changes to list here.", "too-big") : fail(500, "git could not list the changes.");
  const st = await git(["diff", ...DIFF_OPTS, "--name-status", "-z", "-M", ...range, "--"], where.dir);
  const status = st.ok ? parseNameStatus(st.out) : {};
  const files = parseNumstat(ns.out).map(f => ({...f, status: status[f.path] || (f.old ? "renamed" : "changed")}));
  if (where.mode === "worktree") {
    const un = await git(["ls-files", "--others", "--exclude-standard", "-z"], where.dir);
    const have = new Set(files.map(f => f.path));
    if (un.ok) for (const p of un.out.split("\0").filter(Boolean)) {
      if (have.has(p) || p.endsWith("/")) continue; // a nested repo shows as "dir/": not a file to read
      files.push({path: p, added: 0, removed: 0, binary: false, status: "added", untracked: true, unread: true}); // read below, only if served
    }
  }
  const out = files.map(f => {
    if (secretPath(f.path) || (f.old && secretPath(f.old))) return {path: f.path, ...(f.old ? {old: f.old} : {}), status: f.status, ...(f.untracked ? {untracked: true} : {}), hidden: true};
    const big = f.added + f.removed > DIFF_MAX_FILE_LINES;
    return {...f, ...(big ? {tooBig: true} : {})};
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  // untracked files are read (lstat, never through a link, at most DIFF_UNTRACKED_READ each) only among the served ones:
  // a worker's un-ignored build folder is never read whole on one tap
  for (const f of out.slice(0, DIFF_MAX_FILES)) if (f.unread) {
    const facts = untrackedFacts(where.dir, f.path, fsx);
    f.added = facts.added; f.binary = facts.binary;
    if (facts.partial || facts.size > DIFF_MAX_FILE_BYTES || facts.added > DIFF_MAX_FILE_LINES) f.tooBig = true;
    delete f.unread;
  }
  return out;
}

// GET /v1/diff (no file): the list. where: {dir, mode, ref?, base?}; target: {kind, id, label} echoed.
export async function diffList(target, where, {git = gitRunner(), fsx = fs} = {}) {
  const base = await baseOf(git, where);
  const files = await allFiles(git, where, base, fsx);
  let shown = files.slice(0, DIFF_MAX_FILES).map(({unread, ...f}) => f);
  const partial = files.some(f => f.unread);
  const sum = (k) => files.reduce((s, f) => s + (f.hidden || f.unread ? 0 : f[k] || 0), 0);
  const answer = () => ({target, mode: where.mode, branch: where.branch || where.ref || "", base: base.baseName, baseSha: base.baseSha, headSha: base.headSha, asOf: base.asOf,
    files: shown, total: {files: files.length, added: sum("added"), removed: sum("removed")}, more: files.length - shown.length, ...(partial ? {partial: true} : {})});
  while (shown.length && deflatedSize(answer()) > RELAY_FIT) shown = shown.slice(0, Math.floor(shown.length * 0.8)); // the relay's room (long paths)
  return answer();
}

// GET /v1/diff?file=: one file's rows. The path must be one the list names (so nothing outside the change is read).
export async function diffFile(target, where, file, {git = gitRunner(), fsx = fs} = {}) {
  const base = await baseOf(git, where);
  const files = await allFiles(git, where, base, fsx);
  const f = files.find(x => x.path === file);
  if (!f) throw fail(422, "That file is not in this change.");
  if (f.hidden) throw fail(403, "This file may hold secrets, so it is never shown.", "secret");
  if (f.unread) { const x = untrackedFacts(where.dir, f.path, fsx); f.added = x.added; f.binary = x.binary; if (x.partial || x.size > DIFF_MAX_FILE_BYTES || x.added > DIFF_MAX_FILE_LINES) f.tooBig = true; }
  const head = {path: f.path, ...(f.old ? {old: f.old} : {}), added: f.added, removed: f.removed, binary: f.binary, status: f.status, ...(f.untracked ? {untracked: true} : {})};
  if (f.binary) return {...head, lines: []};
  if (f.tooBig) return {...head, tooBig: true, lines: []};
  const paths = f.old ? [f.old, f.path] : [f.path];
  const r = f.untracked
    ? await git(["diff", ...DIFF_OPTS, "--no-index", "-U3", "--", "/dev/null", f.path], where.dir)
    : await git(["diff", ...DIFF_OPTS, "-M", "-U3", ...(where.mode === "worktree" ? [base.baseSha] : [base.baseSha, where.ref]), "--", ...paths], where.dir);
  if (r.big || r.code === -1 || r.out.length > DIFF_MAX_FILE_BYTES) return {...head, tooBig: true, lines: []}; // over the cap, a full buffer or a timeout
  if (!r.ok && !(f.untracked && r.code === 1)) throw fail(500, "git could not show this file's changes.");
  const ans = {...head, lines: parseDiff(r.out).map(l => ({...l, t: redactSecrets(l.t)}))};
  return deflatedSize(ans) > RELAY_FIT ? {...head, tooBig: true, lines: []} : ans; // text that does not compress: too big for the phone, so for every client
}

// ---- which folder ---------------------------------------------------------------------------------------------------
// The main checkouts this bridge may read: the worktrees watcher's repos (tools/watch-worktrees.mjs reposOf: the live
// merger's registry, watchers.json "worktrees" repos and roots) plus every git folder right under a hook.json root (the
// code folders). Real paths, each once.
const reposMemo = new Map(); // stateDir -> {at, repos}: the sync git calls run at most once a minute, not on every tap
export function diffRepos(stateDir, opts = {}) {
  const now = Date.now(), m = reposMemo.get(stateDir);
  if (m && now - m.at < 60000 && !opts.fresh) return m.repos;
  const repos = diffReposNow(stateDir, opts);
  reposMemo.set(stateDir, {at: now, repos});
  return repos;
}
function diffReposNow(stateDir, {home = os.homedir(), env = process.env, fsx = fs} = {}) {
  const readJson = f => { try { return JSON.parse(fsx.readFileSync(f, "utf8")) || {}; } catch { return {}; } };
  const cfg = readJson(path.join(stateDir, "watchers.json")).worktrees || {};
  const git = (args, cwd) => { try { return {ok: true, out: execFileSync("git", args, {cwd, encoding: "utf8", timeout: DIFF_GIT_TIMEOUT_MS, stdio: ["ignore", "pipe", "ignore"], env: {...process.env, GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0"}})}; } catch { return {ok: false, out: ""}; } };
  const out = new Set();
  const add = p => { try { out.add(fsx.realpathSync(p)); } catch { /* gone */ } };
  try { for (const r of reposOf({repos: cfg.repos || [], roots: cfg.roots || [], skip: cfg.skip || []}, stateDir, {home, env, git})) add(r); } catch { /* none */ }
  // hook.json's roots when it names them; else the folders the repos found so far live in (never the hook's ~/work default)
  const named = readJson(path.join(stateDir, "hook.json")).roots;
  const roots = Array.isArray(named) && named.length ? named : [...new Set([...out].map(r => path.dirname(r)))];
  for (const root of roots) {
    const r = String(root).replace(/^~(?=\/|$)/, home);
    let names = []; try { names = fsx.readdirSync(r); } catch { continue; }
    for (const n of names) { try { if (fsx.statSync(path.join(r, n, ".git")).isDirectory()) add(path.join(r, n)); } catch { /* not a repo */ } }
  }
  return [...out];
}

export const refOk = s => REF_RE.test(String(s || "")) && !String(s).includes("..");

// The folder and mode for a Work row: its worktree when it is still a folder git knows and belongs to an allowed repo
// (else its branch in that repo). repos: the main checkouts this bridge may read. Throws a plain line.
export async function whereForAgent(a, repos, {git = gitRunner(), fsx = fs, changeTarget = null} = {}) {
  const base = refOk(changeTarget) ? changeTarget : "";
  let known = null; // the repo the worktree folder belongs to, when it is one the bridge reads
  if (a.worktree) {
    let real = null; try { real = fsx.realpathSync(a.worktree); } catch { real = null; }
    if (real && fsx.statSync(real).isDirectory()) {
      const main = await mainOf(git, real, fsx);
      if (main && !repos.includes(main)) throw fail(422, "This worktree is not in a repo the bridge watches.");
      if (main) {
        // a folder re-made for another branch (or the main checkout) is not this row's work: then its branch is read
        const head = await git(["rev-parse", "--abbrev-ref", "HEAD"], real);
        if (!a.branch || (head.ok && head.out.trim() === a.branch)) return {dir: real, mode: "worktree", branch: a.branch || "", base};
        known = main;
      }
    }
  }
  if (a.branch && refOk(a.branch)) {
    const dir = known || await repoFor(a.repo, repos, {git, fsx});
    for (const ref of ["refs/heads/" + a.branch, "refs/remotes/origin/" + a.branch]) {
      const r = await git(["rev-parse", "--verify", "--quiet", ref], dir);
      if (r.ok) return {dir, mode: "branch", ref: ref.replace(/^refs\/(heads|remotes)\//, ""), branch: a.branch, base};
    }
    throw fail(422, "The branch " + a.branch + " is not on this Mac.");
  }
  throw fail(422, a.worktree ? "Its worktree is gone and it names no branch." : "This row has no worktree or branch.");
}

// An MRs row: its source branch (origin/<source>, else the local one) in the repo on this Mac whose origin is c.repo.
export async function whereForChange(c, repos, {git = gitRunner(), fsx = fs} = {}) {
  if (!refOk(c.source)) throw fail(422, "This change names no branch.");
  if (c.source === c.target) throw fail(422, "This change is from a fork (its " + c.source + " into " + c.target + "), so there is no branch here to compare.");
  if (c.state === "merged" || c.state === "closed") throw fail(422, "This change is " + c.state + ": its branch may be gone, so there is nothing to compare.");
  const dir = await repoFor(c.repo, repos, {git, fsx});
  for (const ref of ["refs/remotes/origin/" + c.source, "refs/heads/" + c.source]) {
    const r = await git(["rev-parse", "--verify", "--quiet", ref], dir);
    if (r.ok) return {dir, mode: "branch", ref: ref.replace(/^refs\/(heads|remotes)\//, ""), branch: c.source, base: refOk(c.target) ? c.target : ""};
  }
  throw fail(422, "The branch " + c.source + " is not on this Mac yet (the bridge does not fetch).");
}

async function mainOf(git, dir, fsx = fs) {
  const r = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"], dir);
  if (!r.ok) return null;
  const common = r.out.trim(), main = path.basename(common) === ".git" ? path.dirname(common) : common;
  try { return fsx.realpathSync(main); } catch { return main; }
}

// The one repo among `repos` whose origin is `repo` (owner/name), or whose folder name is `repo`. None or two: throws.
export async function repoFor(repo, repos, {git = gitRunner()} = {}) {
  const want = String(repo || "").trim();
  if (!want) { if (repos.length === 1) return repos[0]; throw fail(422, "Can't tell which repo on this Mac this is."); }
  const hits = [];
  for (const dir of repos) {
    const u = await git(["remote", "get-url", "origin"], dir);
    const byOrigin = u.ok && repoMatches(u.out, want), byName = !want.includes("/") && path.basename(dir).toLowerCase() === want.toLowerCase(); // a Work row's repo is its folder name (the hook's gitPlace)
    if (byOrigin || byName) hits.push(dir);
  }
  if (hits.length === 1) return hits[0];
  throw fail(422, hits.length ? "Two repos on this Mac match " + want + "." : "Can't find " + want + " on this Mac.");
}
