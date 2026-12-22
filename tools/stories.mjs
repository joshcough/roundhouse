#!/usr/bin/env node
// tools/stories.mjs: stories with acceptance criteria, blocked-by links and an order, kept in GitHub Issues
// (docs/stories.md; the plan is docs/plans/2026-12-16-stories.md). Plain Node, no packages, no AI. Every read and write
// goes through `gh` and its stored login; the text of a story is read and written only by tools/stories-format.mjs.
//
//   node tools/stories.mjs <command> [arguments] [flags]
//
//   new --repo <owner/repo> --title <t> --why <w> --ac <criterion>... [--ac-owner <criterion>]... [--blocked-by <ref>]...
//       [--top | --before <ref> | --after <ref> | --to <n>] [--plan <path>] [--todo <n>] [--note <text>]
//   show <ref> [--json]                     what a worker reads: why, criteria with ids, ticks and proof, blockers, rank
//   list [--ready] [--repo <owner/repo>] [--json]      open stories in rank order, unranked last
//   next [--count <n>] [--json]             every ready story with a criterion Claude can meet and nobody on it, in rank
//                                           order, up to n (default: the bridge's free worker slots, else 4)
//   update <ref> [--title <t>] [--why <w>] [--ac-add <c>]... [--ac-add-owner <c>]... [--ac-edit <id> <c>]... [--ac-drop <id>]... [--note <text>]
//   block <ref> --by <ref>                  GitHub's issue dependency first, the body's "Blocked by" line when refused
//   unblock <ref> --by <ref>
//   wait-owner <ref> --why <text>           marks a story only the owner can move (label waits-on-owner): the queue never lists it
//   unwait-owner <ref>                      clears the mark
//   rank <ref> --top | --before <ref> | --after <ref> | --to <n>       moves one line of the order issue
//   order --refresh                         rewrites the label after each story on the order issue (whose move it is);
//                                           new, rank, close, tick and untick do it too (--no-labels: not)
//   tick <ref> <id> --proof <text>          ticks one criterion and records the proof in a comment
//   untick <ref> <id> [--reason <text>]
//   check <ref> [--ready] [--json]          exit 0 when every live criterion is ticked with proof; --ready: exit 0 when
//                                           no blocker is open (may work start?)
//   close <ref> [--not-planned --reason <text>] [--note <text>]   refuses while a criterion is open, unless not
//                                           planned; --note (or --comment): a closing note, posted as Claude's (never as the owner's)
//   init --repo <owner/repo>                the labels and, in the order repo, the order issue (pinned)
//   pr-check <owner/repo#pr> [--json]       the CI gate: exit 1 while a story the pull request closes ("Closes #n", or a
//                                           link GitHub will close) has a criterion not ticked with proof
//   summary <ref> [--post] [--not-done <text>]... [--json]   the story's finished record: what changed, each criterion
//                                           with its proof, pull requests and commits, screenshots, what was not done;
//                                           --post: one comment on a closed story, edited in place on a second run
//   backfill [--repo <owner/repo>] [--post] [--json]   closed stories with no summary or with criteria not ticked with
//                                           proof, and the pull requests that closed them; --post posts each one's summary
//   parts <ref> --part <title>... [--todo <n>]   story #460: each part a GitHub sub-issue of the story (made once; a
//                                           title already there is kept), and a part of the story's to-do with its
//                                           issue (--todo, else the notes' "To-do n", else the open to-do on the story,
//                                           else a new for-claude one). --bridge none: the sub-issues only
//   recheck <ref> --workflow <file> [--wait <seconds>]   re-runs the newest pull_request run of that workflow for each
//                                           open pull request that closes the story (CI, after a tick, an untick or an edit);
//                                           a run still going is waited for (default 120 s)
//
// A <ref> is owner/repo#12, an issue's URL, or #12 when --repo is given or only one repo is configured.
// Which repos hold stories and which holds the order issue: {"repos": ["owner/app"], "order": "owner/app", "doneDays": 14},
// read from --config <file>, else the "stories" part of --watchers <file> (default: watchers.json in the bridge's state
// folder), else stories-config.json in that folder. --repos <a,b>, --order <owner/repo> and --done-days <n> replace a key.
// --state-dir <dir> names the folder (it also holds the lock every write takes; --lock-wait <seconds>, default 60, is how
// long a write waits for another one). --gh "<command>" replaces `gh` (the
// tests' fake forge): it is run with no shell and gets the same arguments. --bridge <url> names the bridge `next` asks who
// is on each story and how many worker slots are free (default: tools/bridge-target.mjs); --bridge none asks none.
// A criterion ending "(owner)" (--ac-owner, --ac-add-owner) is one only the owner can meet: `next` passes over it.
// Exit: 0 done, 1 refused or failed (the reason on stderr), 2 a command line this tool does not take.
// Shell safety: nothing runs through a shell. A story's text is data: it is printed and sent to `gh` on stdin, never run.
import {spawnSync} from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {acquireLock} from "./file-lock.mjs";
import {resolveBridge} from "./bridge-target.mjs";
import * as F from "./stories-format.mjs";
import {ownerNamesLoad} from "./public-words.mjs";
import {readLimit, noteLimit, limitText, isRateLimited} from "./github-limit.mjs";

const {StoryError, parseRef, refText, refKey, oneLine} = F;
class UsageError extends Error {}
export class GhError extends Error {}
const fail = msg => { throw new StoryError(msg); };

const GLOBAL = {"--gh": "v", "--config": "v", "--watchers": "v", "--state-dir": "v", "--repos": "v", "--order": "v", "--done-days": "v", "--lock-wait": "v", "--bridge": "v", "--no-labels": "b", "--json": "b", "--help": "b"};
const PLACE = {"--top": "b", "--before": "v", "--after": "v", "--to": "v"};
export const COMMANDS = {
  new: {args: [], flags: {"--repo": "v", "--title": "v", "--why": "v", "--ac": "m", "--ac-owner": "m", "--blocked-by": "m", ...PLACE, "--plan": "v", "--todo": "v", "--note": "v"}},
  show: {args: ["ref"], flags: {"--repo": "v"}},
  list: {args: [], flags: {"--ready": "b", "--repo": "v"}},
  next: {args: [], flags: {"--count": "v"}},
  update: {args: ["ref"], flags: {"--repo": "v", "--title": "v", "--why": "v", "--ac-add": "m", "--ac-add-owner": "m", "--ac-edit": "p", "--ac-drop": "m", "--note": "v"}},
  block: {args: ["ref"], flags: {"--repo": "v", "--by": "v"}},
  unblock: {args: ["ref"], flags: {"--repo": "v", "--by": "v"}},
  "wait-owner": {args: ["ref"], flags: {"--repo": "v", "--why": "v"}},
  "unwait-owner": {args: ["ref"], flags: {"--repo": "v"}},
  rank: {args: ["ref"], flags: {"--repo": "v", ...PLACE}},
  tick: {args: ["ref", "id"], flags: {"--repo": "v", "--proof": "v"}},
  untick: {args: ["ref", "id"], flags: {"--repo": "v", "--reason": "v"}},
  check: {args: ["ref"], flags: {"--repo": "v", "--ready": "b"}},
  close: {args: ["ref"], flags: {"--repo": "v", "--not-planned": "b", "--reason": "v", "--comment": "v", "--note": "v"}},
  order: {args: [], flags: {"--refresh": "b"}},
  init: {args: [], flags: {"--repo": "v"}},
  "pr-check": {args: ["pr"], flags: {}},
  summary: {args: ["ref"], flags: {"--repo": "v", "--post": "b", "--not-done": "m"}},
  backfill: {args: [], flags: {"--repo": "v", "--post": "b"}},
  recheck: {args: ["ref"], flags: {"--repo": "v", "--workflow": "v", "--wait": "v"}},
  parts: {args: ["ref"], flags: {"--repo": "v", "--part": "m", "--todo": "v"}},
};
export function usage() {
  const src = fs.readFileSync(fileURLToPath(import.meta.url), "utf8").split("\n");
  const from = src.findIndex(l => l.includes("node tools/stories.mjs <command>")), to = src.findIndex(l => l.startsWith("// Exit:"));
  return src.slice(from, to + 1).map(l => l.replace(/^\/\/ ?/, "")).join("\n");
}

// argv → {cmd, args, o}. o: a flag's value, true, a list (repeatable) or a list of pairs (--ac-edit <id> <text>).
export function parseArgs(argv) {
  // the command is the first word that is not a flag or a flag's value (the flags that may come before it are GLOBAL's)
  let at = -1;
  for (let i = 0; i < argv.length && at < 0; i++) { if (!argv[i].startsWith("-")) at = i; else if (GLOBAL[argv[i]] === "v") i++; }
  const cmd = at < 0 ? "" : argv[at];
  if (argv.includes("--help") || argv.includes("-h") || !cmd) return {cmd: "help"};
  const spec = COMMANDS[cmd];
  if (!spec) throw new UsageError("no such command: " + cmd);
  const flags = {...GLOBAL, ...spec.flags}, args = [], o = {};
  for (let i = 0; i < argv.length; i++) {
    let a = argv[i], inline = null;
    if (i === at) continue;
    if (a === "--") { args.push(...argv.slice(i + 1)); break; }
    if (!a.startsWith("--")) { args.push(a); continue; }
    const eq = a.indexOf("=");
    if (eq > 0) { inline = a.slice(eq + 1); a = a.slice(0, eq); }
    const kind = flags[a];
    if (!kind) throw new UsageError(`${cmd} takes no ${a}`);
    const value = () => { if (inline != null) { const v = inline; inline = null; return v; } if (i + 1 >= argv.length) throw new UsageError(a + " needs a value"); return argv[++i]; };
    if (kind === "b") o[a] = true;
    else if (kind === "v") o[a] = value();
    else if (kind === "m") (o[a] ||= []).push(value());
    else (o[a] ||= []).push([value(), value()]);
  }
  if (args.length !== spec.args.length) throw new UsageError(`${cmd} takes ${spec.args.length ? spec.args.map(a => "<" + a + ">").join(" ") : "no argument"}${args.length > spec.args.length ? ", not also " + JSON.stringify(args[spec.args.length]) : ""}`);
  return {cmd, args, o};
}

// "node /path/fake.mjs" → its words (quotes group; no shell ever sees it)
const words = s => [...String(s).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(m => m[1] ?? m[2] ?? m[3]);

// limitDir: the bridge's state folder, where tools/github-limit.mjs keeps GitHub's limit: while it holds no call is made
// (each answers "GitHub is limiting us until HH:MM"), and a rate-limit answer writes it down for every GitHub caller.
export function makeGh(command, {limitDir = null} = {}) {
  const argv0 = command ? words(command) : ["gh"];
  if (!argv0.length) throw new UsageError("--gh needs a command");
  const limited = until => Object.assign(new GhError(limitText(until)), {limitUntil: until});
  return (args, input) => {
    const held = readLimit(limitDir);
    if (held) throw limited(held.until);
    const r = spawnSync(argv0[0], [...argv0.slice(1), ...args], {encoding: "utf8", input: input == null ? undefined : input, timeout: 60000, maxBuffer: 64 * 1024 * 1024});
    if (r.error) throw new GhError(r.error.code === "ENOENT" ? "gh (the GitHub CLI) is not installed or not on PATH" : "cannot run gh: " + r.error.message);
    if (r.status !== 0) {
      let msg = String(r.stderr || "").trim();
      try { const j = JSON.parse(r.stdout); if (j && j.message) msg = j.message + (msg ? " (" + msg.split("\n")[0] + ")" : ""); } catch { /* not JSON */ }
      if (isRateLimited(msg) || isRateLimited(r.stdout)) throw limited(noteLimit(limitDir, msg || r.stdout, {gh: argv0}).until);
      const e = new GhError(oneLine(msg || "gh exit " + r.status, 300));
      e.stdout = r.stdout || "";
      throw e;
    }
    return r.stdout;
  };
}

// ---- GitHub ----
// GitHub prices a query by the connections it may read (docs/github-budget.md): a blocker's own labels are one more per
// blocker, 40 an issue. The lists (LIST_FIELDS) leave them out, which makes a page of 50 cost 3 points, not 23; world()
// learns whether a blocker is a story from the stories it read. A single issue's read keeps them (it costs 1 either way).
const DEP_BARE = "id databaseId number title state authorAssociation repository{nameWithOwner isPrivate}";
const DEP = DEP_BARE + " labels(first:10){nodes{name}}";
const fieldsOf = dep => `id databaseId number title body state stateReason url createdAt updatedAt closedAt authorAssociation repository{nameWithOwner isPrivate} labels(first:20){nodes{name}} blockedBy(first:20){nodes{${dep}}} blocking(first:20){nodes{${dep}}} closedByPullRequestsReferences(first:10,includeClosedPrs:true){nodes{number url state headRefName authorAssociation}}`;
const FIELDS = fieldsOf(DEP), LIST_FIELDS = fieldsOf(DEP_BARE);
const FEED_MORE = "comments(last:30){nodes{databaseId url body createdAt authorAssociation author{login}}} timelineItems(last:20,itemTypes:[CROSS_REFERENCED_EVENT]){nodes{... on CrossReferencedEvent{source{... on PullRequest{number url state headRefName authorAssociation body repository{nameWithOwner}}}}}}";
const PAGE = {feed: 50, list: 100};
// Every repo's first page in ONE query (aliases r0, r1, ...): a pass makes one call, not one per repo.
export function batchQuery(n, feed) {
  const v = [], parts = [];
  for (let i = 0; i < n; i++) {
    v.push(`$o${i}:String!,$n${i}:String!,$l${i}:String!`);
    parts.push(`r${i}:repository(owner:$o${i},name:$n${i}){nameWithOwner isPrivate issues(first:${feed ? PAGE.feed : PAGE.list},labels:[$l${i}],orderBy:{field:CREATED_AT,direction:ASC}){pageInfo{hasNextPage endCursor} nodes{${LIST_FIELDS}${feed ? " " + FEED_MORE : ""}}}}`);
  }
  return `query ${feed ? "StoriesFeedBatch" : "StoriesListBatch"}(${v.join(",")}){${parts.join(" ")}}`;
}
const PR = "number url title state merged body authorAssociation headRefName headRefOid repository{nameWithOwner isPrivate} mergeCommit{abbreviatedOid} commits(last:20){totalCount nodes{commit{abbreviatedOid messageHeadline}}}";
const Q = {
  // the poll's list (tools/stories-poll.mjs): each issue also with its newest comments (questions, to-do 876) and the
  // pull requests that mention it (a "Part of" one counts toward the story)
  feed: `query StoriesFeed($owner:String!,$name:String!,$label:String!,$after:String){repository(owner:$owner,name:$name){nameWithOwner isPrivate issues(first:${PAGE.feed},after:$after,labels:[$label],orderBy:{field:CREATED_AT,direction:ASC}){pageInfo{hasNextPage endCursor} nodes{${LIST_FIELDS} ${FEED_MORE}}}}}`,
  list: `query StoriesList($owner:String!,$name:String!,$label:String!,$after:String){repository(owner:$owner,name:$name){nameWithOwner isPrivate issues(first:${PAGE.list},after:$after,labels:[$label],orderBy:{field:CREATED_AT,direction:ASC}){pageInfo{hasNextPage endCursor} nodes{${LIST_FIELDS}}}}}`,
  one: `query StoryOne($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){nameWithOwner isPrivate issue(number:$number){${FIELDS} comments(last:100){nodes{body createdAt authorAssociation}}}}}`,
  repo: `query StoryRepo($owner:String!,$name:String!){repository(owner:$owner,name:$name){nameWithOwner isPrivate}}`,
  // the finished record (story #173): the comments with their ids and authors, and every pull request that closes the
  // story or mentions it, with its commits
  record: `query StoryRecord($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){nameWithOwner isPrivate issue(number:$number){${FIELDS} comments(last:100){nodes{databaseId url body createdAt authorAssociation author{login}}} closing: closedByPullRequestsReferences(first:10,includeClosedPrs:true){nodes{${PR}}} timelineItems(last:50,itemTypes:[CROSS_REFERENCED_EVENT]){nodes{... on CrossReferencedEvent{source{... on PullRequest{${PR}}}}}}}}}`,
  prCheck: `query StoryPrCheck($owner:String!,$name:String!,$number:Int!){repository(owner:$owner,name:$name){nameWithOwner defaultBranchRef{name} pullRequest(number:$number){number url body state baseRefName closingIssuesReferences(first:25){nodes{number repository{nameWithOwner}}}}}}`,
  pin: `mutation StoryPin($id:ID!){pinIssue(input:{issueId:$id}){issue{number}}}`,
};

// Does this pull request's text say "Part of #n" (its own repo) or "Part of owner/repo#n" for this story?
function partOf(pr, repo, number) {
  const home = pr.repository && pr.repository.nameWithOwner || repo;
  for (const m of String(pr.body || "").matchAll(/\bpart of[ \t]+(\S+)/gi)) { const r = parseRef(m[1].replace(/[.,;:)]+$/, ""), home); if (r && F.sameRef(r, {repo, number})) return true; }
  return false;
}
export function hub(gh) {
  // partial: a query whose data came back with errors beside it (a node the token cannot read is null) keeps the data
  const graphql = (query, vars, {partial = false} = {}) => {
    const args = ["api", "graphql", "-f", "query=" + query];
    for (const [k, v] of Object.entries(vars)) if (v != null) args.push(typeof v === "number" ? "-F" : "-f", k + "=" + v);
    let raw;
    try { raw = gh(args); }
    catch (err) { if (!(partial && err instanceof GhError && err.stdout)) throw err; raw = err.stdout; }
    const j = JSON.parse(raw);
    if (j.errors && j.errors.length && !(partial && j.data)) throw new GhError(oneLine(j.errors[0].message, 300));
    return j.data;
  };
  const rest = (method, p, body) => { const out = gh(["api", "-X", method, p, ...(body ? ["--input", "-"] : [])], body ? JSON.stringify(body) : null); try { return out.trim() ? JSON.parse(out) : null; } catch { return null; } };
  const names = repo => { if (!F.REPO_RX.test(repo) || repo.includes("..")) fail("a repo is owner/repo, not " + JSON.stringify(repo)); const [owner, name] = repo.split("/"); return {owner, name}; };
  // a blocker read without its labels (a list's LIST_FIELDS): story is not known here (null) and its title waits for
  // world(), which knows the stories it read (storyDeps)
  const dep = d => {
    const ok = F.trusted(d.authorAssociation), ref = d.repository.nameWithOwner + "#" + d.number;
    if (!d.labels) return {ref, dbId: d.databaseId, open: d.state === "OPEN", private: !!d.repository.isPrivate, story: null, trusted: ok, title: ""};
    const isStory = d.labels.nodes.some(l => l && l.name === F.STORY_LABEL);
    return {ref, dbId: d.databaseId, open: d.state === "OPEN", private: !!d.repository.isPrivate, story: isStory, trusted: ok, title: isStory && ok ? oneLine(d.title) : ""};
  };
  const model = n => {
    const repo = n.repository.nameWithOwner, labels = (n.labels?.nodes || []).map(l => l.name);
    return {
      ref: repo + "#" + n.number, repo, number: n.number, nodeId: n.id, dbId: n.databaseId, title: oneLine(n.title), body: n.body || "", open: n.state === "OPEN",
      reason: n.stateReason || "", url: n.url, createdAt: n.createdAt, closedAt: n.closedAt || "", trusted: F.trusted(n.authorAssociation), private: !!n.repository.isPrivate,
      isStory: labels.includes(F.STORY_LABEL), isOrder: labels.includes(F.ORDER_LABEL), waitsOnOwner: labels.includes(F.WAIT_OWNER_LABEL),
      api: (n.blockedBy?.nodes || []).map(dep), blocking: (n.blocking?.nodes || []).map(dep),
      // a pull request counts only from a trusted author; a branch name is cut to one line of 100 characters
      prs: (n.closedByPullRequestsReferences?.nodes || []).filter(p => p && F.trusted(p.authorAssociation)).map(p => ({number: p.number, url: p.url, state: String(p.state || "").toLowerCase(), branch: oneLine(p.headRefName, 100)})),
      comments: n.comments ? n.comments.nodes.filter(Boolean).map(c => ({body: c.body || "", createdAt: c.createdAt, association: c.authorAssociation, ...(c.databaseId ? {id: c.databaseId, url: c.url || "", login: c.author && c.author.login || ""} : {})})) : null,
      // trusted pull requests whose text says "Part of <this story>" (the feed's query only)
      parts: (n.timelineItems?.nodes || []).map(e => e && e.source).filter(p => p && p.number && F.trusted(p.authorAssociation) && partOf(p, repo, n.number)).map(p => ({number: p.number, url: p.url, state: String(p.state || "").toLowerCase(), branch: oneLine(p.headRefName, 100)})),
      parsed: F.parseStory(n.body || "", repo),
    };
  };
  const cache = new Map();
  return {
    rest,
    // every issue of a repo with this label, any state → {private, issues}; from: a first page already read (lists())
    list(repo, label, {feed = false, from = null} = {}) {
      const out = from ? [...from.issues] : []; let after = from ? from.after : null, priv = from ? from.private : false;
      for (let page = from ? 1 : 0; page < 20; page++) {
        const d = graphql(feed ? Q.feed : Q.list, {...names(repo), label, after});
        if (!d || !d.repository) throw new GhError("cannot read " + repo);
        priv = !!d.repository.isPrivate;
        out.push(...d.repository.issues.nodes.map(model));
        if (!d.repository.issues.pageInfo.hasNextPage) break;
        after = d.repository.issues.pageInfo.endCursor;
      }
      return {private: priv, issues: out};
    },
    // many (repo, label) lists, their first pages in ONE query (batchQuery) → [{private, issues} | GhError], in order.
    // A repo that cannot be read is that entry's error; a list with more pages reads the rest one page at a time.
    lists(pairs, {feed = false} = {}) {
      if (!pairs.length) return [];
      if (pairs.length === 1) { try { return [this.list(pairs[0][0], pairs[0][1], {feed})]; } catch (err) { if (err instanceof GhError) return [err]; throw err; } }
      const vars = {};
      pairs.forEach(([repo, label], i) => { const n = names(repo); vars["o" + i] = n.owner; vars["n" + i] = n.name; vars["l" + i] = label; });
      let raw;
      try { raw = gh(["api", "graphql", "-f", "query=" + batchQuery(pairs.length, feed), ...Object.entries(vars).flatMap(([k, v]) => ["-f", k + "=" + v])]); }
      catch (err) { if (!(err instanceof GhError)) throw err; if (!err.stdout) return pairs.map(() => err); raw = err.stdout; }
      let j; try { j = JSON.parse(raw); } catch { const e = new GhError("GitHub's answer is not JSON"); return pairs.map(() => e); }
      const why = i => { const e = (j.errors || []).find(x => Array.isArray(x.path) && x.path[0] === "r" + i) || (j.errors || [])[0]; return new GhError(e ? oneLine(e.message, 300) : "cannot read " + pairs[i][0]); };
      return pairs.map(([repo, label], i) => {
        const r = j.data && j.data["r" + i];
        if (!r || !r.issues) return why(i);
        const first = {private: !!r.isPrivate, issues: r.issues.nodes.map(model), after: r.issues.pageInfo.endCursor};
        if (!r.issues.pageInfo.hasNextPage) return {private: first.private, issues: first.issues};
        try { return this.list(repo, label, {feed, from: first}); } catch (err) { if (err instanceof GhError) return err; throw err; }
      });
    },
    one(ref, {fresh = false} = {}) {
      const r = typeof ref === "string" ? parseRef(ref) : ref, key = refKey(r);
      if (!fresh && cache.has(key)) return cache.get(key);
      const d = graphql(Q.one, {...names(r.repo), number: r.number});
      if (!d || !d.repository || !d.repository.issue) throw new GhError("no issue " + refText(r));
      const s = model(d.repository.issue);
      cache.set(key, s);
      return s;
    },
    // → {s (the story, comments with ids and logins), prs: [trusted pull requests that close it or say "Part of" it]}
    record(ref) {
      const r = typeof ref === "string" ? parseRef(ref) : ref;
      const d = graphql(Q.record, {...names(r.repo), number: r.number});
      if (!d || !d.repository || !d.repository.issue) throw new GhError("no issue " + refText(r));
      const n = d.repository.issue, s = model(n), repo = s.repo, prs = [];
      const pr = (p, part) => ({number: p.number, url: p.url, private: !!(p.repository && p.repository.isPrivate), title: oneLine(p.title), state: String(p.state || "").toLowerCase(), merged: !!p.merged, body: p.body || "", head: p.headRefOid || "",
        repo: p.repository ? p.repository.nameWithOwner : repo, mergeCommit: p.mergeCommit ? p.mergeCommit.abbreviatedOid : "", part,
        commits: (p.commits?.nodes || []).filter(Boolean).map(c => ({oid: c.commit.abbreviatedOid, headline: c.commit.messageHeadline})), totalCommits: p.commits ? p.commits.totalCount : 0});
      for (const p of n.closing?.nodes || []) if (p && F.trusted(p.authorAssociation) && !prs.some(x => x.url === p.url)) prs.push(pr(p, false));
      for (const e of n.timelineItems?.nodes || []) { const p = e && e.source; if (p && p.number && F.trusted(p.authorAssociation) && partOf(p, repo, n.number) && !prs.some(x => x.url === p.url)) prs.push(pr(p, true)); }
      return {s, prs};
    },
    // → {number, url, body, state, base, closes: [{repo, number}]}
    // → {number, url, body, state, base, toDefault (its base is the repo's default branch), closes: [{repo, number}]}
    pr(repo, number) {
      const d = graphql(Q.prCheck, {...names(repo), number}, {partial: true});
      if (!d || !d.repository || !d.repository.pullRequest) throw new GhError(`no pull request ${repo}#${number}`);
      const p = d.repository.pullRequest, def = d.repository.defaultBranchRef ? d.repository.defaultBranchRef.name : "";
      return {number: p.number, url: p.url, body: p.body || "", state: p.state, base: p.baseRefName, toDefault: !def || p.baseRefName === def,
        closes: (p.closingIssuesReferences?.nodes || []).filter(i => i && i.repository).map(i => ({repo: i.repository.nameWithOwner, number: i.number}))};
    },
    isPrivate(repo) { const d = graphql(Q.repo, names(repo)); if (!d || !d.repository) throw new GhError("cannot read " + repo); return !!d.repository.isPrivate; },
    pin: id => graphql(Q.pin, {id}),
  };
}

// ---- the config ----
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch (err) { if (err.code === "ENOENT") return null; fail("cannot read " + file + ": " + err.message); } }
function stateDir(o) {
  if (o["--state-dir"]) return path.resolve(o["--state-dir"]);
  try { const t = resolveBridge({need: []}); if (t.stateDir) return t.stateDir; } catch { /* no profile: the lock goes in the temp folder */ }
  return null;
}
export function readConfig(o) {
  const state = stateDir(o);
  let c = null;
  if (o["--config"]) c = readJson(o["--config"]) || fail("no config file " + o["--config"]);
  else {
    const w = o["--watchers"] || (state ? path.join(state, "watchers.json") : "");
    const j = w ? readJson(w) : null;
    if (o["--watchers"] && !j) fail("no file " + w);
    if (j && j.stories && typeof j.stories === "object") c = j.stories;
    else if (state) c = readJson(path.join(state, "stories-config.json"));
  }
  if (c != null && (typeof c !== "object" || Array.isArray(c))) fail('the stories config is {"repos": ["owner/repo"], "order": "owner/repo", "doneDays": 14}');
  c = c || {};
  const repos = o["--repos"] != null ? o["--repos"].split(",").map(s => s.trim()).filter(Boolean) : (c.repos || []);
  const order = o["--order"] != null ? o["--order"] : (c.order || "");
  const doneDays = o["--done-days"] != null ? +o["--done-days"] : (c.doneDays == null ? F.DONE_DAYS : c.doneDays);
  if (!Array.isArray(repos) || repos.length > 20) fail("repos is a list of at most 20 repos");
  for (const r of repos) if (typeof r !== "string" || !F.REPO_RX.test(r) || r.includes("..")) fail("a repo is owner/repo, not " + JSON.stringify(r));
  if (order && (typeof order !== "string" || !F.REPO_RX.test(order) || order.includes(".."))) fail("order is the repo that holds the order issue (owner/repo), not " + JSON.stringify(order));
  if (!Number.isInteger(doneDays) || doneDays < 1 || doneDays > 90) fail("doneDays is 1 to 90");
  const lockWaitMs = o["--lock-wait"] != null ? +o["--lock-wait"] * 1000 : 60000;
  if (!(lockWaitMs >= 0 && lockWaitMs <= 600000)) fail("--lock-wait is 0 to 600 seconds");
  return {repos, order, doneDays, lockWaitMs, lockFile: path.join(state || path.join(os.tmpdir(), "roundhouse-stories"), "stories.lock"), stateDir: state};
}
const NO_CONFIG = 'no story repos are configured: give --repos <owner/repo,...> and --order <owner/repo>, or write {"repos": [...], "order": "owner/repo"} to stories-config.json in the bridge\'s state folder';

// ---- what the CLI knows about every story ----
// → {stories: Map key → story, repos: Map repo → {private}, errors: [text], order: {issue, refs, open: [refs]} | null}
export function world(H, cfg, warn, opts = {}) {
  if (!cfg.repos.length) fail(NO_CONFIG);
  const stories = new Map(), repos = new Map(), errors = [];
  // every repo's stories and the order repo's order issue: one query (hub lists), not one a repo
  const pairs = [...cfg.repos.map(r => [r, F.STORY_LABEL]), ...(cfg.order ? [[cfg.order, F.ORDER_LABEL]] : [])];
  const got = H.lists ? H.lists(pairs, opts) : pairs.map(([r, l]) => { try { return H.list(r, l, opts); } catch (err) { if (err instanceof GhError) return err; throw err; } });
  cfg.repos.forEach((repo, i) => {
    const r = got[i];
    if (r instanceof GhError) { errors.push(`${repo}: ${r.message}`); return; }
    repos.set(repo, {private: r.private}); for (const s of r.issues) stories.set(refKey(s), s);
  });
  storyDeps(stories);
  const w = {stories, repos, errors, order: null};
  if (cfg.order) {
    const r = got[cfg.repos.length];
    if (r instanceof GhError) errors.push(`the order (${cfg.order}): ${r.message}`);
    else { try { w.order = findOrder(H, cfg, warn, {...opts, all: r.issues}); } catch (err) { if (!(err instanceof GhError)) throw err; errors.push(`the order (${cfg.order}): ${err.message}`); } }
  }
  if (w.order) w.order.open = w.order.refs.filter(r => { const s = stories.get(refKey(parseRef(r))); return !s || s.open; });
  return w;
}
// The order issue: the open one with the label, by a trusted author; with more than one, the lowest number.
// A blocker a list read without its labels (story null): a story when the stories read hold it as one, its title then
// shown as for any blocker; one outside them is not taken for a story.
export function storyDeps(stories) {
  const fix = d => { if (d.story !== null) return d; const t = stories.get(refKey(parseRef(d.ref))); const story = !!(t && t.isStory); return {...d, story, title: story && d.trusted ? t.title : ""}; };
  for (const s of stories.values()) { s.api = s.api.map(fix); s.blocking = s.blocking.map(fix); }
}
export function findOrder(H, cfg, warn = () => {}, opts = {}) {
  const all = opts.all || H.list(cfg.order, F.ORDER_LABEL, opts).issues;
  const good = all.filter(i => i.open && i.trusted).sort((a, b) => a.number - b.number);
  for (const i of all.filter(i => i.open && !i.trusted)) warn(`${i.ref} has the ${F.ORDER_LABEL} label but its author is not trusted: ignored`);
  for (const i of good.slice(1)) warn(`${i.ref} is a second order issue: ignored (${good[0].ref} is the order)`);
  if (!good.length) { if (all.some(i => !i.open)) warn(`the order issue of ${cfg.order} is closed: ignored`); return null; }
  const p = F.parseOrder(good[0].body, cfg.order);
  for (const d of p.dups) warn(`${d.ref} is in the order twice: its first line counts`);
  return {issue: good[0], refs: p.entries.map(e => e.ref)};
}
const rankOf = (w, ref) => w && w.order ? w.order.open.findIndex(r => refKey(parseRef(r)) === refKey(parseRef(ref))) + 1 : 0;

// A story's blockers: GitHub's dependencies and the body's fallback line, each once.
export function blockers(H, s, w = null) {
  const out = s.api.map(d => ({...d, via: "api"}));
  for (const ref of s.parsed.blockedBy) {
    if (out.some(b => refKey(parseRef(b.ref)) === refKey(parseRef(ref)))) continue;
    let t = w && w.stories.get(refKey(parseRef(ref)));
    if (!t) { try { t = H.one(ref); } catch (err) { if (!(err instanceof GhError)) throw err; } }
    out.push(t ? {ref: t.ref, dbId: t.dbId, open: t.open, private: t.private, story: t.isStory, trusted: t.trusted, title: t.isStory && t.trusted ? t.title : "", via: "body"}
      : {ref, open: true, unknown: true, story: false, trusted: false, title: "", via: "body"});
  }
  return out;
}
// The state GitHub alone shows (docs/stories.md): first match wins.
export function stateOf(s, by) {
  if (!s.trusted) return "not-trusted";
  if (!s.open) return s.reason === "COMPLETED" ? "done" : "dropped";
  if (by.some(b => b.open)) return "blocked";
  if (s.prs.some(p => p.state === "open")) return "doing";
  return "ready";
}
// Open stories in rank order, then the unranked ones, oldest first. → [{s, rank, by, state}]
export function ordered(H, w) {
  const open = [...w.stories.values()].filter(s => s.open && s.isStory);
  const row = s => { const by = s.trusted ? blockers(H, s, w) : []; return {s, rank: rankOf(w, s.ref), by, state: stateOf(s, by)}; };
  const rows = open.map(row);
  return [...rows.filter(r => r.rank).sort((a, b) => a.rank - b.rank), ...rows.filter(r => !r.rank).sort((a, b) => String(a.s.createdAt).localeCompare(String(b.s.createdAt)) || a.s.number - b.s.number)];
}
const ON_UNKNOWN = "unknown here (the bridge knows: GET /v1/stories names the to-dos and agents on each story)";
const blockerJson = b => ({ref: b.ref, open: b.open, ...(b.title ? {title: b.title} : {}), via: b.via, ...(b.unknown ? {unknown: true} : {})});
const blockerText = b => `${b.ref} (${b.unknown ? "cannot be read" : b.open ? "open" : "closed"})${b.title ? " " + b.title : ""}`;
function rowJson({s, rank, by, state}) {
  if (!s.trusted) return {ref: s.ref, title: s.title, url: s.url, state, rank: rank || null, trusted: false};
  const live = F.liveCriteria(s.parsed);
  return {ref: s.ref, title: s.title, url: s.url, state, rank: rank || null, trusted: true, criteria: {done: live.filter(c => c.done).length, total: live.length},
    blockedBy: by.map(blockerJson), prs: s.prs, on: null, flags: s.parsed.flags, format: s.parsed.format};
}
function rowText(r) {
  const {s, rank, by, state} = r, live = F.liveCriteria(s.parsed);
  const head = `${rank ? String(rank).padStart(3) + "." : "   -"} ${s.ref}  ${state}`;
  if (!s.trusted) return `${head}  ${s.title}\n       not trusted: its author is not an owner, member or collaborator; its text is not read`;
  const lines = [`${head}  ${live.filter(c => c.done).length}/${live.length}  ${s.title}`];
  const openBy = by.filter(b => b.open);
  if (openBy.length) lines.push("       blocked by: " + openBy.map(blockerText).join("; "));
  if (s.parsed.format) lines.push("       format: " + s.parsed.flags.join(", "));
  return lines.join("\n");
}

// ---- writes ----
function locked(cfg, what, fn) {
  let release;
  try { release = acquireLock(cfg.lockFile, "stories " + what, {waitMs: cfg.lockWaitMs, name: "stories lock", log: m => console.error("stories: " + m), waiting: cur => `waiting for another stories write (pid ${cur ? cur.pid : "?"})`, timedOut: cur => `another stories write (pid ${cur ? cur.pid : "?"}) still holds ${cfg.lockFile}: nothing was written`}); }
  catch (err) { fail(err.message); }
  try { return fn(); } finally { release(); }
}
const repoPath = s => `repos/${s.repo}/issues/${s.number}`;
// Every comment this tool writes goes through here: it carries the hidden mark, so the Stories watcher never reads it
// back as the owner's question (gh posts as the owner; to-do 906).
const comment = (H, s, text) => H.rest("POST", repoPath(s) + "/comments", {body: F.claudeMarked(text)});
function writable(s) {
  if (!s.isStory) fail(`${s.ref} is not a story (it has no ${F.STORY_LABEL} label)`);
  if (!s.trusted) fail(`${s.ref} is not trusted (its author is not an owner, member or collaborator): it is not read or changed`);
  return s;
}
// Read the story now, change its body, write it: under the lock, so two workers on one Mac do not undo each other.
function editBody(H, cfg, ref, what, fn) {
  return locked(cfg, what, () => {
    const s = writable(H.one(ref, {fresh: true})), res = fn(s), body = typeof res === "string" ? res : res.body;
    if (body !== s.body) H.rest("PATCH", repoPath(s), {body});
    return {s, res, changed: body !== s.body};
  });
}
// A private repo's reference is never written into a public issue's body.
function noPrivateRefs(H, repo, isPrivate, text, what) {
  if (isPrivate) return;
  for (const r of F.refsIn(text)) {
    if (r.repo.toLowerCase() === repo.toLowerCase()) continue;
    let priv = true;
    try { priv = H.isPrivate(r.repo); } catch (err) { if (!(err instanceof GhError)) throw err; }
    if (priv) fail(`${what} names ${refText(r)}, which is in a private repo (or one that cannot be read): a public story never names a private one`);
  }
}
// The label after a story on the order (docs/stories.md): whose move it is, and how many criteria are open.
//   blocked by <ref>        a blocker is open
//   Claude: working         the bridge says a to-do or an agent is on it
//   waiting on: you         the owner label, or every open criterion is the owner's (F.ownerOnly)
//   waiting on: Claude      anything else
export function ownerLabel(H, w, s, {on = new Map(), owners = [], showPrivate = false} = {}) {
  if (!s.open || !s.isStory || !s.trusted) return "";
  const live = F.liveCriteria(s.parsed), open = live.filter(c => !c.done), by = blockers(H, s, w).filter(b => b.open);
  const count = ` (${open.length} open)`;
  if (by.length) return "blocked by " + by.map(b => b.private && !showPrivate ? "a private story" : b.ref).join(", ") + count;
  if (on.get(refKey(s))) return "Claude: working" + count;
  if (s.waitsOnOwner || (open.length && !F.claudeOpen(live, owners).length)) return "waiting on: you" + count;
  return "waiting on: Claude" + count;
}
// → ref text → label | undefined, for F.editOrder: a story this run cannot see keeps its line as it is
function labelFn(H, cfg, w, story, orderPrivate) {
  const L = cfg.labels;
  if (!L) return null;
  return r => {
    const k = refKey(parseRef(r)), s = story && refKey(parseRef(story.ref)) === k ? story : w && w.stories.get(k);
    return s ? ownerLabel(H, w, s, {on: L.on, owners: L.owners, showPrivate: orderPrivate}) : undefined;
  };
}
const same = (a, b) => String(a).replace(/\r\n/g, "\n").trimEnd() === String(b).replace(/\r\n/g, "\n").trimEnd();
// One write of the order issue: under the lock; refused when the issue changed between the read and the write; read
// again after the write and tried once more when the change is not there. Every write also drops a story's second
// line and the lines of stories closed more than doneDays ago.
function writeOrder(H, cfg, w, change, warn) {
  if (!cfg.order) fail("no order repo is configured (--order <owner/repo>)");
  return locked(cfg, "order", () => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const order = findOrder(H, cfg, attempt ? () => {} : warn);
      if (!order) fail(`${cfg.order} has no open order issue: run init --repo ${cfg.order} --order ${cfg.order}`);
      if (!order.issue.private) {
        const priv = [...(w ? [...w.stories.values()] : []), ...(change.story ? [change.story] : [])].find(s => s.private);
        if (priv) fail(`the order issue ${order.issue.ref} is in a public repo and ${priv.ref} is in a private one: keep the order in a private repo`);
      }
      const old = Date.now() - cfg.doneDays * 86400000;
      const known = r => w && w.stories.get(refKey(parseRef(r)));
      const prune = order.refs.filter(r => { const s = known(r); return s && !s.open && s.closedAt && Date.parse(s.closedAt) < old; });
      const res = F.editOrder(order.issue.body, cfg.order, {move: change.move, place: change.place, remove: change.remove, prune, labels: labelFn(H, cfg, w, change.story, order.issue.private), isOpen: r => { const s = known(r); return !s || s.open; }});
      if (res.body === order.issue.body) return {...res, order: order.issue.ref, written: false};
      if (H.one(order.issue.ref, {fresh: true}).body !== order.issue.body) fail(`the order issue ${order.issue.ref} changed since it was read: nothing was written. Run the command again.`);
      H.rest("PATCH", repoPath(order.issue), {body: res.body});
      if (same(H.one(order.issue.ref, {fresh: true}).body, res.body)) return {...res, order: order.issue.ref, written: true};
    }
    fail("the order issue does not show the change after two tries: look at it on GitHub");
  });
}
// Move one story in the order issue: `rank`, and the Stories watcher writing his drag on the Plan (story #399).
// place: {top: true} | {before: ref} | {after: ref} | {to: n}. → {s, res: writeOrder's answer, above: warnings}
export function rankStory(H, cfg, ref, place, warn = () => {}) {
  if (!cfg.order) fail("no order repo is configured (--order <owner/repo>)");
  const s = writable(H.one(ref));
  if (!s.open) fail(`${s.ref} is closed: a closed story has no rank`);
  const c = cfg.repos.length ? cfg : {...cfg, repos: [s.repo]};
  const res = writeOrder(H, c, world(H, c, () => {}), {move: s.ref, place, story: s}, warn);
  return {s, res, above: aboveBlocker(H, world(H, c, () => {}), s)};
}
function placeOf(o) {
  const given = Object.keys(PLACE).filter(k => o[k] != null);
  if (given.length > 1) throw new UsageError("give one of --top, --before, --after, --to");
  if (!given.length) return null;
  const k = given[0];
  if (k === "--top") return {top: true};
  if (k === "--to") { if (!/^[1-9][0-9]{0,3}$/.test(o[k])) throw new UsageError("--to takes a rank (1, 2, ...)"); return {to: +o[k]}; }
  const r = parseRef(o[k], o["--repo"] || "") || fail("not a story reference: " + o[k]);
  return {[k.slice(2)]: refText(r)};
}
// Would "a is blocked by b" close a loop: is b blocked, through any chain, by a?
function loopThrough(H, a, b) {
  const seen = new Set(), todo = [b.ref];
  while (todo.length && seen.size < 200) {
    const ref = todo.shift(), key = refKey(parseRef(ref));
    if (seen.has(key)) continue;
    seen.add(key);
    if (key === refKey(a)) return true;
    let s; try { s = H.one(ref); } catch (err) { if (!(err instanceof GhError)) throw err; continue; }
    todo.push(...s.api.map(d => d.ref), ...s.parsed.blockedBy);
  }
  return false;
}
// → "api" | "body" | "already"
function link(H, cfg, a, b) {
  if (refKey(a) === refKey(b)) fail("a story cannot block itself");
  if (blockers(H, a).some(x => refKey(parseRef(x.ref)) === refKey(b))) return "already";
  if (loopThrough(H, a, b)) fail(`${b.ref} is already blocked (directly or through others) by ${a.ref}: this link would close a loop`);
  try { H.rest("POST", repoPath(a) + "/dependencies/blocked_by", {issue_id: b.dbId}); return "api"; }
  catch (err) {
    if (!(err instanceof GhError)) throw err;
    if (!a.private && b.private) fail(`GitHub refused the link (${err.message}), and ${b.ref} is in a private repo: its reference is never written into a public issue's body. Not linked.`);
    editBody(H, cfg, a, "block", s => F.setBlockedBy(s.body, [...s.parsed.blockedBy, b.ref]));
    return "body";
  }
}
function aboveBlocker(H, w, s) {
  const mine = rankOf(w, s.ref);
  if (!mine) return [];
  return blockers(H, s, w).filter(b => b.open && rankOf(w, b.ref) > mine).map(b => `${s.ref} is ranked above its blocker ${b.ref}; to fix: rank ${s.ref} --after ${b.ref}`);
}

// ---- the finished record (story #173) ----
// The summary of one story, and (post) its one comment: a summary comment already there (F.isSummary) is edited, else
// one is added. → {text, s, prs, posted: "added" | "edited" | "unchanged" | ""}
export function summaryOf(H, ref, {closing = "", notDone = [], post = false, closedOnly = false} = {}) {
  const rec = H.record(ref), s = rec.s;
  if (!s.isStory) fail(`${s.ref} is not a story (it has no ${F.STORY_LABEL} label)`);
  if (!s.trusted) fail(`${s.ref} is not trusted: no summary is written for it`);
  // a public story never names a private one: a private repo's pull request is left out, and a private reference in
  // what is left is blanked
  const prs = s.private ? rec.prs : rec.prs.filter(p => !p.private);
  if (post && closedOnly && s.open) fail(`${s.ref} is open: its summary is posted when it closes (close posts it; so does the stories workflow)`);
  const old = (s.comments || []).filter(F.isSummary).pop();
  // a note added with --not-done stays when the summary is written again (the workflow, backfill) without one
  if (!notDone.length && old) notDone = F.summaryNotes(old.body);
  let text = F.buildSummary({story: s, parsed: s.parsed, comments: s.comments || [], prs, closing, notDone});
  if (!s.private) for (const r of F.refsIn(text)) {
    if (r.repo.toLowerCase() === s.repo.toLowerCase()) continue;
    let priv = true;
    try { priv = H.isPrivate(r.repo); } catch (err) { if (!(err instanceof GhError)) throw err; }
    if (priv) text = text.split(refText(r)).join("(a private reference)");
  }
  let posted = "";
  if (post) {
    if (old && old.id) {
      if (same(old.body, text)) posted = "unchanged";
      else { H.rest("PATCH", `repos/${s.repo}/issues/comments/${old.id}`, {body: text}); posted = "edited"; }
    } else { comment(H, s, text); posted = "added"; }
  }
  return {text, s, prs, posted};
}
// "owner/repo#12" or a pull request's URL → {repo, number}
function prRef(text) {
  const m = /^https:\/\/github\.com\/([^/\s]+\/[^/\s]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(String(text).trim());
  const r = m ? {repo: m[1], number: +m[2]} : parseRef(text);
  if (!r || !r.repo) throw new UsageError("pr-check takes owner/repo#12 or a pull request's URL, not " + JSON.stringify(text));
  return r;
}

// ---- next (to-do #1539) ----
// The top ready story alone hid the rest: one whose only open criterion was a try on the owner's device made the queue
// look empty while sixteen below it had work. `next` lists every ready story (rank order) that has an open criterion
// Claude can meet (F.claudeOpen: not the owner's by marker or text), not marked waits-on-owner, with nobody on it (the
// bridge's `on`: a to-do or a live agent carries it), up to --count: the bridge's free worker slots (at least 1), else
// NEXT_COUNT. --bridge <url> names the bridge, --bridge none skips it (nothing is then known to be on a story).
export const NEXT_COUNT = 4;
const BRIDGE_WAIT_MS = 2000;
export async function bridgeView(o) {
  if (o["--bridge"] === "none") return null;
  let t; try { t = resolveBridge({url: o["--bridge"] || null, need: ["url"]}); } catch { return null; }
  const get = async p => {
    const r = await fetch(t.url + p, {headers: {"content-type": "application/json", ...(t.token ? {authorization: "Bearer " + t.token} : {})}, signal: AbortSignal.timeout(BRIDGE_WAIT_MS)});
    if (!r.ok) throw new Error(p + ": " + r.status);
    return r.json();
  };
  try {
    const [q, st] = await Promise.all([get("/v1/queue-ready").catch(() => null), get("/v1/stories")]);
    const on = new Map();
    for (const s of (st && st.stories) || []) { const r = parseRef(s && s.ref); if (r && Array.isArray(s.on) && s.on.length) on.set(refKey(r), s.on); }
    return {free: q && Number.isInteger(q.free) ? q.free : null, on};
  } catch { return null; }
}
const onText = on => on.map(x => x.kind === "agent" ? "agent " + oneLine(x.id || x.label || "", 40) : x.kind === "todo" ? "to-do #" + x.id : oneLine(x.kind || "?", 20)).join(", ");
// rows (ordered) → {pick: [{r, mine, owner}], passed: [{ref, why}]}. Pure: the CLI's world and the bridge's view.
export function nextPick(rows, {count = NEXT_COUNT, on = new Map(), owners = []} = {}) {
  const pick = [], passed = [];
  for (const r of rows) {
    if (pick.length >= count) break;
    if (r.state !== "ready" || !r.s.trusted) continue;
    const live = F.liveCriteria(r.s.parsed), mine = F.claudeOpen(live, owners), owner = live.filter(c => !c.done && F.ownerOnly(c.text, owners));
    const who = on.get(refKey(r.s));
    if (r.s.waitsOnOwner) passed.push({ref: r.s.ref, why: "waits on the owner"});
    else if (!mine.length) { if (owner.length) passed.push({ref: r.s.ref, why: "only the owner's criteria are open"}); }
    else if (who) passed.push({ref: r.s.ref, why: "on it: " + onText(who)});
    else pick.push({r, mine, owner});
  }
  return {pick, passed};
}
async function nextStories(rows, o, cfg, w, io, json, warn) {
  let count = null;
  if (o["--count"] != null) { count = +o["--count"]; if (!Number.isInteger(count) || count < 1 || count > 50) throw new UsageError("--count is 1 to 50"); }
  const b = await bridgeView(o);
  if (!b && o["--bridge"] !== "none") warn("the bridge did not answer: who is on each story is not checked");
  if (count == null) count = b && b.free != null ? Math.max(1, b.free) : NEXT_COUNT;
  const {pick, passed} = nextPick(rows, {count, on: b ? b.on : new Map(), owners: cfg.stateDir ? ownerNamesLoad(cfg.stateDir) : []});
  const ids = cs => cs.map(c => c.id || "(no id)").join(", ");
  if (o["--json"]) json({stories: pick.map(p => ({...rowJson(p.r), claude: p.mine.map(c => c.id), owner: p.owner.map(c => c.id)})), passed, count, bridge: !!b, errors: w.errors});
  else {
    if (!pick.length) io.out("no ready story with work for Claude");
    for (const p of pick) io.out(rowText(p.r) + "\n       for Claude: " + ids(p.mine) + (p.owner.length ? "   the owner's: " + ids(p.owner) : ""));
    if (passed.length) io.out("passed over: " + passed.slice(0, 8).map(x => `${x.ref} (${x.why})`).join("; ") + (passed.length > 8 ? ` (+${passed.length - 8} more)` : ""));
  }
  return w.errors.length ? 1 : 0;
}

// ---- a story's parts (story #460 AC7) ----
// Each part is a GitHub sub-issue of the story and a part of its to-do (bridge/todo-job-parts.mjs), so the coordinator
// runs one worker per part ("Part: n" in the brief) and the bridge ticks each from its merge. Script, not model work.
export const PARTS_MAX = 12; // the to-do's cap (bridge/todo-job-parts.mjs JOB_PARTS_MAX)
const sameTitle = (a, b) => oneLine(a).toLowerCase() === oneLine(b).toLowerCase();
// The story's sub-issues in GitHub's order → [{ref, number, id, title, open}]
function subIssues(H, s) {
  const out = H.rest("GET", repoPath(s) + "/sub_issues?per_page=100");
  return (Array.isArray(out) ? out : []).filter(i => i && i.number).map(i => {
    const repo = (/repos\/([^/]+\/[^/]+)\/issues\//.exec(i.url || "") || [])[1] || s.repo;
    return {ref: repo + "#" + i.number, number: i.number, id: i.id, title: oneLine(i.title), open: String(i.state || "open").toLowerCase() === "open"};
  });
}
// An open issue this tool made as a part of story s that is not its sub-issue (GitHub refused the link): found again by
// its title and its body's first words, so a second run links it instead of making a twin.
function orphanPart(H, s, title) {
  const out = H.rest("GET", `repos/${s.repo}/issues?state=open&per_page=100&sort=created&direction=desc`);
  const rx = new RegExp("^Part \\d+ of #" + s.number + " ");
  return (Array.isArray(out) ? out : []).find(i => i && !i.pull_request && i.number !== s.number && sameTitle(i.title, title) && rx.test(String(i.body || ""))) || null;
}
// Make the parts that are not sub-issues yet (the caller holds the lock: two runs never make a twin). → {subs, made: [ref]}
export function storyPartsWrite(H, cfg, ref, titles, warn = () => {}) {
  {
    const s = writable(H.one(ref, {fresh: true}));
    if (!s.open) fail(`${s.ref} is closed: a closed story gets no parts`);
    noPrivateRefs(H, s.repo, s.private, titles.join("\n"), "a part's title");
    const subs = subIssues(H, s), made = [];
    const add = titles.filter((t, i) => !subs.some(x => sameTitle(x.title, t)) && titles.findIndex(y => sameTitle(y, t)) === i);
    if (subs.length + add.length > PARTS_MAX) fail(`${s.ref} would have ${subs.length + add.length} parts; at most ${PARTS_MAX}`);
    for (const title of add) {
      const k = subs.length + 1;
      const i = orphanPart(H, s, title) || H.rest("POST", `repos/${s.repo}/issues`, {title, body: `Part ${k} of #${s.number} (${s.title}).\n\nIts pull request says \`Closes #<this issue>\` and \`Part of #${s.number}\`.`});
      if (!i || !i.number || !i.id) fail("GitHub did not say which issue it made for part " + k);
      try { H.rest("POST", repoPath(s) + "/sub_issues", {sub_issue_id: i.id}); }
      catch (err) { if (!(err instanceof GhError)) throw err; warn(`GitHub refused ${s.repo}#${i.number} as a sub-issue of ${s.ref} (${err.message}); its body names the story`); }
      subs.push({ref: s.repo + "#" + i.number, number: i.number, id: i.id, title: oneLine(title), open: true});
      made.push(s.repo + "#" + i.number);
    }
    return {s, subs, made};
  }
}
// The bridge's answer to one call (a process on this Mac, like the bridge CLI). null: --bridge none.
async function bridgeCall(o, method, p, body) {
  if (o["--bridge"] === "none") return null;
  const t = resolveBridge({url: o["--bridge"] || null, need: ["url"]});
  const r = await fetch(t.url + p, {method, headers: {"content-type": "application/json", ...(t.token ? {authorization: "Bearer " + t.token} : {})}, ...(body ? {body: JSON.stringify(body)} : {}), signal: AbortSignal.timeout(10000)});
  const j = await r.json().catch(() => ({}));
  if (!r.ok) fail(`the bridge refused ${method} ${p}: ${oneLine((j.error && j.error.message) || "HTTP " + r.status, 300)}`);
  return j;
}
const WORK_KINDS = ["for-claude", "open"];
// The story's to-do: --todo, else its notes' "To-do n", else an open to-do on the story, else null (the caller adds one).
export function partsTodo(todos, s, given) {
  const usable = t => t && !t.done && WORK_KINDS.includes(t.kind);
  if (given != null) {
    const n = +String(given).replace(/^#/, ""), t = todos.find(x => x.id === n);
    if (!usable(t)) fail(`to-do #${String(given).replace(/^#/, "")} ${!t ? "is not open on the bridge" : t.done ? "is done" : "is a " + t.kind + " row"}: give an open for-claude to-do, or leave --todo out`);
    return t;
  }
  for (const m of String(s.parsed.notes || "").matchAll(/^to-?do:?\s*#?(\d{1,9})\b/gim)) { const t = todos.find(x => x.id === +m[1]); if (usable(t)) return t; }
  const key = refKey(s);
  return todos.find(t => usable(t) && t.story && parseRef(t.story) && refKey(parseRef(t.story)) === key) || null;
}
// The to-do's part for each sub-issue (matched by issue, then by title): → [{action: "part", ...}] to send, in order.
export function partsActions(todo, subs) {
  const parts = Array.isArray(todo && todo.parts) ? todo.parts : [], out = [], taken = new Set();
  for (const x of subs) {
    const has = parts.find(p => p.issue && p.issue.toLowerCase() === x.ref.toLowerCase());
    if (has) { taken.add(has.n); continue; }
    const named = parts.find(p => !p.issue && !taken.has(p.n) && sameTitle(p.title, x.title));
    if (named) { taken.add(named.n); out.push({action: "part", n: named.n, issue: x.ref}); continue; }
    out.push({action: "part", title: x.title.slice(0, 200), issue: x.ref});
  }
  return out;
}
async function storyParts(H, cfg, o, r, io, warn) {
  const titles = (o["--part"] || []).map(t => oneLine(t, 201)).filter(Boolean);
  if (!titles.length) throw new UsageError("parts needs --part <title> (one per part, in order)");
  if (titles.some(t => t.length > 200)) fail("a part's title is at most 200 characters");
  // one lock from the first read to the last bridge call: two runs at once never make twin issues or twin to-dos
  let release;
  try { release = acquireLock(cfg.lockFile, "stories parts", {waitMs: cfg.lockWaitMs, name: "stories lock", log: m => console.error("stories: " + m), waiting: cur => `waiting for another stories write (pid ${cur ? cur.pid : "?"})`, timedOut: cur => `another stories write (pid ${cur ? cur.pid : "?"}) still holds ${cfg.lockFile}: nothing was written`}); }
  catch (err) { fail(err.message); }
  try { return await storyPartsLocked(H, cfg, o, r, io, warn, titles); } finally { release(); }
}
async function storyPartsLocked(H, cfg, o, r, io, warn, titles) {
  const {s, subs, made} = storyPartsWrite(H, cfg, r, titles, warn);
  io.out(`${s.ref} parts:`);
  subs.forEach((x, i) => io.out(`  ${i + 1}. ${x.ref} ${x.title}${made.includes(x.ref) ? " (new)" : x.open ? "" : " (closed)"}`));
  if (o["--bridge"] === "none") { warn("--bridge none: no to-do was given the parts"); return 0; }
  const all = (await bridgeCall(o, "GET", "/v1/todos")).todos || [];
  let todo = partsTodo(all, s, o["--todo"]), added = false;
  if (!todo) {
    todo = (await bridgeCall(o, "POST", "/v1/todos", {title: s.title.slice(0, 200), kind: "for-claude", why: "Story " + s.ref + ": one worker per part, in order", story: s.ref})).todo;
    added = true;
  }
  const acts = partsActions(todo, subs.filter(x => x.open));
  for (const a of acts) todo = (await bridgeCall(o, "POST", "/v1/todos/" + todo.id + "/action", a)).todo || todo;
  io.out(`to-do #${todo.id}${added ? " (new)" : ""}: ${(todo.parts || []).length} parts${acts.length ? " (" + acts.length + " added or linked)" : ", nothing to add"}`);
  return 0;
}

// ---- the commands ----
// Whose move each story on the order is (the label after its line): the bridge says who is on it, so ask it first.
const LABELLED = new Set(["new", "rank", "close", "tick", "untick", "order"]);
export async function run(argv, io = {out: s => process.stdout.write(s + "\n"), err: s => process.stderr.write(s + "\n")}) {
  const {cmd, o} = parseArgs(argv);
  let labels = null;
  if (LABELLED.has(cmd) && !o["--no-labels"]) {
    const b = await bridgeView(o);
    labels = {on: b ? b.on : new Map(), owners: []};
  }
  return runCmd(argv, io, labels);
}
function runCmd(argv, io, labels) {
  const {cmd, args, o} = parseArgs(argv);
  if (cmd === "help") { io.out(usage()); return 0; }
  const cfg = readConfig(o), H = hub(makeGh(o["--gh"], {limitDir: cfg.stateDir}));
  if (labels && cfg.stateDir) labels.owners = ownerNamesLoad(cfg.stateDir);
  cfg.labels = cfg.order ? labels : null;
  const warn = m => io.err("stories: " + m), json = x => io.out(JSON.stringify(x, null, 1));
  const defaultRepo = o["--repo"] || (cfg.repos.length === 1 ? cfg.repos[0] : "");
  const ref = text => parseRef(text, defaultRepo) || fail(`not a story reference: ${text} (owner/repo#12, an issue's URL, or #12 with --repo)`);
  const need = (flag, what) => { const v = o[flag]; if (v == null || (typeof v === "string" && !v.trim())) throw new UsageError(`${cmd} needs ${flag} <${what}>`); return v; };
  // the world when repos are configured, else only what the one story shows
  const maybeWorld = r => { const c = cfg.repos.length ? cfg : {...cfg, repos: [r.repo]}; try { return world(H, c, warn); } catch (err) { if (err instanceof GhError) { warn(err.message); return null; } throw err; } };
  // the labels on the order after a change to a story: said, not a failure, when the order cannot be written
  const refreshLabels = s => {
    if (!cfg.order || !cfg.labels) return null;
    try { return writeOrder(H, cfg, maybeWorld(s), {}, warn); }
    catch (err) { if (!(err instanceof StoryError || err instanceof GhError)) throw err; warn("the order labels were not refreshed: " + err.message); return null; }
  };

  const view = (s, w, by) => {
    const p = F.proofs(s.comments), g = F.gate(s.parsed, s.comments);
    return {ref: s.ref, title: s.title, url: s.url, state: stateOf(s, by), rank: rankOf(w, s.ref) || null, trusted: true, why: s.parsed.why,
      criteria: s.parsed.criteria.map(c => ({id: c.id, text: c.text, done: c.done, dropped: c.dropped, proof: c.id && c.done && p[c.id] ? p[c.id].proof : null})),
      notes: s.parsed.notes, other: s.parsed.other, blockedBy: by.map(blockerJson), blocks: s.blocking.map(b => ({ref: b.ref, open: b.open, ...(b.title ? {title: b.title} : {})})),
      prs: s.prs, on: null, flags: s.parsed.flags, format: s.parsed.format, gate: g};
  };

  if (cmd === "list" || cmd === "next") {
    const w = world(H, cfg, warn);
    for (const e of w.errors) warn("could not read " + e);
    let rows = ordered(H, w);
    if (o["--repo"]) rows = rows.filter(r => r.s.repo.toLowerCase() === o["--repo"].toLowerCase());
    if (cmd === "next") return nextStories(rows, o, cfg, w, io, json, warn);
    if (o["--ready"]) rows = rows.filter(r => r.state === "ready");
    if (o["--json"]) json({stories: rows.map(rowJson), order: w.order ? w.order.issue.ref : null, errors: w.errors});
    else {
      if (!rows.length) io.out(o["--ready"] ? "no ready story" : "no open story");
      let unranked = false;
      for (const r of rows) { if (!r.rank && !unranked && w.order) { unranked = true; io.out("Not ranked yet:"); } io.out(rowText(r)); }
    }
    return w.errors.length ? 1 : 0;
  }

  if (cmd === "show") {
    const s = H.one(ref(args[0]));
    if (!s.isStory) fail(`${s.ref} is not a story (it has no ${F.STORY_LABEL} label)`);
    if (!s.trusted) {
      if (o["--json"]) json({ref: s.ref, title: s.title, url: s.url, state: "not-trusted", trusted: false});
      fail(`${s.ref} is not trusted: its author is not an owner, member or collaborator, so its text is not shown`);
    }
    const w = maybeWorld(s), by = blockers(H, s, w), v = view(s, w, by);
    if (o["--json"]) { json(v); return 0; }
    const out = [`${v.ref}  ${v.title}`, `state: ${v.state}   rank: ${v.rank || "not ranked"}   ${v.url}`, "who is on it: " + ON_UNKNOWN, "", "## Why", v.why || "(none)", "", "## Acceptance criteria"];
    for (const c of v.criteria) out.push(c.dropped ? `(dropped) ${c.id || "(no id)"}: ${c.text}` : `[${c.done ? "x" : " "}] ${c.id || "(no id)"}: ${c.text}` + (c.done ? (c.proof ? `\n      proof: ${c.proof}` : "\n      TICKED WITHOUT PROOF") : ""));
    if (!v.criteria.length) out.push("(none)");
    if (v.format) out.push("format: " + v.flags.join(", "));
    if (v.blockedBy.length) out.push("", "Blocked by:", ...by.map(b => "  " + blockerText(b)));
    if (v.blocks.length) out.push("", "Blocks:", ...v.blocks.map(b => `  ${b.ref} (${b.open ? "open" : "closed"})${b.title ? " " + b.title : ""}`));
    if (v.prs.length) out.push("", "Pull requests:", ...v.prs.map(p => `  #${p.number} ${p.state} ${p.branch} ${p.url}`));
    if (v.notes) out.push("", "## Notes", v.notes);
    for (const x of v.other) out.push("", "## " + oneLine(x.heading), x.text);
    io.out(out.join("\n"));
    return 0;
  }

  if (cmd === "check") {
    const s = H.one(ref(args[0]));
    if (!s.isStory) fail(`${s.ref} is not a story (it has no ${F.STORY_LABEL} label)`);
    if (!s.trusted) fail(`${s.ref} is not trusted: it cannot pass a check`);
    const by = blockers(H, s), openBy = by.filter(b => b.open), g = F.gate(s.parsed, s.comments);
    if (o["--ready"]) {
      const ok = s.open && !openBy.length;
      if (o["--json"]) json({ref: s.ref, ready: ok, open: s.open, blockedBy: openBy.map(blockerJson)});
      else if (ok) io.out(`${s.ref} may start: no blocker is open`);
      else io.out(!s.open ? `${s.ref} is closed` : `${s.ref} waits for:\n` + openBy.map(b => "  " + blockerText(b)).join("\n"));
      return ok ? 0 : 1;
    }
    if (o["--json"]) json({ref: s.ref, ...g, blockedBy: openBy.map(blockerJson)});
    else {
      if (g.ok) io.out(`${s.ref}: every criterion is ticked with proof`);
      if (g.format) io.out(`${s.ref}: format: ${s.parsed.flags.join(", ")}`);
      for (const id of g.open) io.out(`open: ${id}: ${(s.parsed.criteria.find(c => c.id === id) || {text: ""}).text}`);
      for (const id of g.unproven) io.out(`ticked without proof: ${id} (tick ${s.ref} ${id} --proof <text> records it)`);
    }
    for (const b of openBy) warn(`warning: blocker still open: ${blockerText(b)}`);
    return g.ok ? 0 : 1;
  }

  if (cmd === "new") {
    const repo = need("--repo", "owner/repo"), title = F.checkTitle(need("--title", "the outcome"));
    const notes = [o["--note"], o["--plan"] ? "Plan: " + oneLine(o["--plan"]) : "", o["--todo"] ? "To-do " + String(o["--todo"]).replace(/^#/, "") : ""].filter(Boolean).join("\n");
    const built = F.buildStory({why: o["--why"], criteria: [...(o["--ac"] || []), ...(o["--ac-owner"] || []).map(F.withOwnerMark)], notes});
    const place = placeOf(o);
    if (place && !cfg.order) fail("no order repo is configured (--order <owner/repo>), so the story cannot be placed");
    const priv = H.isPrivate(repo);
    noPrivateRefs(H, repo, priv, [title, built.body].join("\n"), "the story");
    const by = (o["--blocked-by"] || []).map(b => H.one(parseRef(b, repo) || fail("not a reference: " + b)));
    let w = null;
    if (cfg.order) {
      w = maybeWorld({repo});
      const order = findOrder(H, cfg);
      if (!order) fail(`${cfg.order} has no open order issue: run init --repo ${cfg.order} --order ${cfg.order}`);
      if (!order.issue.private && priv) fail(`the order issue ${order.issue.ref} is in a public repo and ${repo} is private: keep the order in a private repo`);
      // a place that cannot be used is found now, before the issue exists
      const anchor = place && (place.before || place.after);
      if (anchor && !order.refs.some(r => refKey(parseRef(r)) === refKey(parseRef(anchor)))) fail(`${anchor} is not in the order, so nothing can be ranked against it`);
    }
    try { H.rest("GET", `repos/${repo}/labels/${F.STORY_LABEL}`); } catch (err) { if (!(err instanceof GhError)) throw err; H.rest("POST", `repos/${repo}/labels`, {name: F.STORY_LABEL, color: "1d76db", description: "An outcome with acceptance criteria"}); }
    const made = H.rest("POST", `repos/${repo}/issues`, {title, body: built.body, labels: [F.STORY_LABEL]});
    if (!made || !made.number) fail("GitHub did not say which issue it made");
    const s = H.one({repo, number: made.number}, {fresh: true});
    if (built.warning) warn(built.warning);
    for (const b of by) {
      try { const how = link(H, cfg, s, b); if (how === "body") warn(`GitHub refused the link to ${b.ref}; it is written in the body's Blocked by line`); }
      catch (err) { if (!(err instanceof StoryError)) throw err; warn(err.message); }
    }
    if (cfg.order) {
      const res = writeOrder(H, cfg, w, {move: s.ref, place: place || {end: true}, story: by.length ? H.one(s.ref, {fresh: true}) : s}, warn);
      io.out(`${s.ref} ${s.url}\nrank ${res.rank} in ${res.order}`);
    } else { io.out(`${s.ref} ${s.url}`); warn("no order repo is configured: the story is not ranked"); }
    return 0;
  }

  if (cmd === "update") {
    const r = ref(args[0]), changes = [], text = [o["--title"], o["--why"], o["--note"], ...(o["--ac-add"] || []), ...(o["--ac-add-owner"] || []), ...(o["--ac-edit"] || []).map(p => p[1])].filter(x => x != null);
    if (!text.length && !(o["--ac-drop"] || []).length) throw new UsageError("update needs something to change (--title, --why, --ac-add, --ac-add-owner, --ac-edit, --ac-drop, --note)");
    const title = o["--title"] != null ? F.checkTitle(o["--title"]) : null;
    const first = writable(H.one(r));
    noPrivateRefs(H, first.repo, first.private, text.join("\n"), "the new text");
    const warnings = [];
    const {s, changed} = editBody(H, cfg, r, "update", s => {
      let body = s.body;
      const take = res => { body = res.body; for (const g of res.given) changes.push(`${g.id} is the id of: ${g.text}`); if (res.warning) warnings.push(res.warning); return res; };
      if (o["--why"] != null) body = F.setWhy(body, o["--why"]);
      for (const [id, t] of o["--ac-edit"] || []) { const res = take(F.editCriterion(body, id, t)); changes.push(`${res.id} changed. It was: ${res.was}`); }
      for (const id of o["--ac-drop"] || []) { const res = take(F.dropCriterion(body, id)); changes.push(`${res.id} dropped: ${res.was}`); }
      for (const t of [...(o["--ac-add"] || []), ...(o["--ac-add-owner"] || []).map(F.withOwnerMark)]) { const res = take(F.addCriterion(body, t)); changes.push(`${res.id} added: ${F.checkCriterion(t)}`); }
      if (o["--note"] != null) body = F.setNotes(body, o["--note"]);
      return body;
    });
    if (title != null && title !== s.title) H.rest("PATCH", repoPath(s), {title});
    if (changes.length) comment(H, s, "Criteria changed:\n" + changes.map(c => "- " + c).join("\n"));
    for (const m of warnings) warn(m);
    io.out(`${s.ref} ${changed || (title != null && title !== s.title) ? "updated" : "unchanged"}${changes.length ? ": " + changes.join("; ") : ""}`);
    return 0;
  }

  if (cmd === "block" || cmd === "unblock") {
    const a = writable(H.one(ref(args[0]), {fresh: true})), b = H.one(parseRef(need("--by", "ref"), a.repo) || fail("not a reference: " + o["--by"]), {fresh: true});
    if (cmd === "block") {
      const how = link(H, cfg, a, b);
      io.out(how === "already" ? `${a.ref} is already blocked by ${b.ref}` : `${a.ref} is blocked by ${b.ref}` + (how === "body" ? " (GitHub refused the link; it is written in the body's Blocked by line)" : ""));
      if (cfg.order && how !== "already") { const w = maybeWorld(a); if (w) for (const m of aboveBlocker(H, w, H.one(a.ref, {fresh: true}))) warn(m); }
      return 0;
    }
    let did = false;
    if (a.api.some(d => refKey(parseRef(d.ref)) === refKey(b))) { H.rest("DELETE", `${repoPath(a)}/dependencies/blocked_by/${b.dbId}`); did = true; }
    if (a.parsed.blockedBy.some(x => refKey(parseRef(x)) === refKey(b))) { editBody(H, cfg, a, "unblock", s => F.setBlockedBy(s.body, s.parsed.blockedBy.filter(x => refKey(parseRef(x)) !== refKey(b)))); did = true; }
    if (!did) fail(`${a.ref} is not blocked by ${b.ref}`);
    io.out(`${a.ref} is no longer blocked by ${b.ref}`);
    return 0;
  }

  if (cmd === "wait-owner" || cmd === "unwait-owner") {
    const s = writable(H.one(ref(args[0]), {fresh: true}));
    if (!s.isStory) fail(`${s.ref} is not a story (it has no ${F.STORY_LABEL} label)`);
    if (cmd === "wait-owner") {
      const why = oneLine(need("--why", "what only the owner can do"), 300);
      if (s.waitsOnOwner) { io.out(`${s.ref} already waits on the owner`); return 0; }
      try { H.rest("GET", `repos/${s.repo}/labels/${F.WAIT_OWNER_LABEL}`); } catch (err) { if (!(err instanceof GhError)) throw err; H.rest("POST", `repos/${s.repo}/labels`, {name: F.WAIT_OWNER_LABEL, color: "fbca04", description: "Only the owner can move this story"}); }
      H.rest("POST", repoPath(s) + "/labels", {labels: [F.WAIT_OWNER_LABEL]});
      comment(H, s, "Waits on: owner \u2014 " + why);
      io.out(`${s.ref} waits on the owner: ${why}`);
      return 0;
    }
    if (!s.waitsOnOwner) { io.out(`${s.ref} does not wait on the owner`); return 0; }
    H.rest("DELETE", repoPath(s) + "/labels/" + F.WAIT_OWNER_LABEL);
    io.out(`${s.ref} no longer waits on the owner`);
    return 0;
  }

  if (cmd === "rank") {
    const r = ref(args[0]), place = placeOf(o);
    if (!place) throw new UsageError("rank needs one of --top, --before <ref>, --after <ref>, --to <n>");
    const {s, res, above} = rankStory(H, cfg, r, place, warn);
    io.out(`${s.ref} is rank ${res.rank} in ${res.order}` + (res.written ? "" : " (it was already there)") + (res.removed.length ? `; removed closed: ${res.removed.join(", ")}` : ""));
    for (const m of above) warn(m);
    return 0;
  }

  if (cmd === "tick" || cmd === "untick") {
    const r = ref(args[0]), done = cmd === "tick", proof = done ? oneLine(need("--proof", "a test name, a commit, a screenshot link"), 1000) : oneLine(o["--reason"] || "", 1000);
    const {s, res} = editBody(H, cfg, r, cmd, s => F.tickCriterion(s.body, args[1], done));
    comment(H, s, done ? F.proofLine(res.id, proof) : F.untickLine(res.id, proof));
    io.out(`${s.ref} ${res.id} ${done ? "ticked" : "unticked"}: ${res.text}`);
    refreshLabels(s);
    return 0;
  }

  if (cmd === "order") {
    if (!o["--refresh"]) throw new UsageError("order needs --refresh (it rewrites the label after each story on the order issue)");
    if (!cfg.order) fail("no order repo is configured (--order <owner/repo>)");
    if (!cfg.labels) fail("--no-labels and --refresh do not go together");
    const w = world(H, cfg, warn);
    for (const e of w.errors) warn("could not read " + e);
    const res = writeOrder(H, cfg, w, {}, warn);
    io.out(`${res.order} labels ${res.written ? "refreshed" : "already current"}`);
    return 0;
  }

  if (cmd === "close") {
    const s = writable(H.one(ref(args[0]), {fresh: true})), dropped = !!o["--not-planned"];
    if (dropped) need("--reason", "why it will not be done");
    else if (o["--reason"] != null) throw new UsageError("--reason goes with --not-planned");
    if (o["--comment"] != null && o["--note"] != null) throw new UsageError("--note and --comment are the same: give one");
    const noteIn = o["--note"] != null ? o["--note"] : o["--comment"]; // --note is the name to use; --comment still works
    const note = noteIn == null ? "" : F.cap(String(noteIn).trim(), F.COMMENT_MAX).text;
    if (note) noPrivateRefs(H, s.repo, s.private, note, "the comment");
    if (!dropped) {
      const g = F.gate(s.parsed, s.comments);
      if (!g.ok) fail(`${s.ref} is not done: ${[g.format ? "format: " + s.parsed.flags.join(", ") : "", g.open.length ? "open: " + g.open.join(", ") : "", g.unproven.length ? "ticked without proof: " + g.unproven.join(", ") : ""].filter(Boolean).join("; ")}. Tick them with proof, or close it with --not-planned --reason <text>.`);
    }
    if (s.open) {
      if (dropped) comment(H, s, "Not planned: " + oneLine(o["--reason"], 1000));
      if (note) comment(H, s, note);
      // the finished record goes on the story before it closes, so the workflow the close fires edits this one comment
      // instead of adding a second (story #173)
      try { summaryOf(H, s, {closing: dropped ? "not planned" : "completed", post: true}); }
      catch (err) { if (!(err instanceof GhError)) throw err; warn("the summary was not posted: " + err.message + " (summary " + s.ref + " --post writes it)"); }
      H.rest("PATCH", repoPath(s), {state: "closed", state_reason: dropped ? "not_planned" : "completed"});
    }
    let tail = "";
    if (cfg.order) {
      // the story is closed by now: an order that cannot be written is said, not a failure of the close
      try { const res = writeOrder(H, cfg, maybeWorld(s), {remove: s.ref}, warn); tail = res.removed.length ? `; removed from the order ${res.order}` : ""; }
      catch (err) { if (!(err instanceof StoryError || err instanceof GhError)) throw err; warn("the order was not changed: " + err.message); }
    }
    io.out(`${s.ref} ${s.open ? "closed" : "was already closed"} as ${dropped ? "not planned" : "completed"}${tail}`);
    return 0;
  }

  if (cmd === "pr-check") {
    const pr = prRef(args[0]), p = H.pr(pr.repo, pr.number), refs = [];
    // GitHub closes issues only from a pull request into the default branch: elsewhere the keywords close nothing
    if (!p.toDefault) { io.out(`${refText(pr)} goes into ${p.base}, not the default branch: it will close no issue, so nothing to check`); return 0; }
    for (const r of [...p.closes, ...F.closingRefs(p.body, pr.repo)]) if (!refs.some(x => F.sameRef(x, r))) refs.push(r);
    const res = [];
    for (const r of refs) {
      let s;
      try { s = H.one(r); } catch (err) { if (!(err instanceof GhError)) throw err; res.push({ref: refText(r), skipped: "cannot be read: " + err.message}); continue; }
      if (!s.isStory) { res.push({ref: s.ref, skipped: "not a story"}); continue; }
      if (!s.trusted) { res.push({ref: s.ref, skipped: "not trusted"}); continue; }
      res.push({ref: s.ref, title: s.title, ...F.gate(s.parsed, s.comments)});
    }
    const bad = res.filter(x => !x.skipped && !x.ok);
    if (o["--json"]) json({pr: refText(pr), stories: res, ok: !bad.length});
    else {
      if (!res.length) io.out(`${refText(pr)} closes no issue: nothing to check`);
      for (const x of res) {
        if (x.skipped) { io.out(`${x.ref}: skipped (${x.skipped})`); continue; }
        if (x.ok) { io.out(`${x.ref}: every criterion is ticked with proof (${x.title})`); continue; }
        io.out(`${x.ref}: NOT DONE (${x.title})`);
        if (x.format) io.out("  format: the story has no criteria or an id written twice");
        for (const id of x.open) io.out(`  open: ${id}`);
        for (const id of x.unproven) io.out(`  ticked without proof: ${id}`);
        io.out(`  Tick each with proof (node tools/stories.mjs tick ${x.ref} <id> --proof <text>), or say "Part of" instead of "Closes".`);
      }
    }
    for (const x of res) if (x.skipped && x.skipped.startsWith("cannot")) warn(`warning: ${x.ref} ${x.skipped}`);
    return bad.length ? 1 : 0;
  }

  if (cmd === "summary") {
    const res = summaryOf(H, ref(args[0]), {notDone: o["--not-done"] || [], post: !!o["--post"], closedOnly: true});
    if (o["--json"]) json({ref: res.s.ref, url: res.s.url, posted: res.posted, text: res.text});
    else io.out(o["--post"] ? `${res.s.ref} summary ${res.posted}: ${res.s.url}` : res.text);
    return 0;
  }

  if (cmd === "backfill") {
    const repos = o["--repo"] ? [o["--repo"]] : cfg.repos;
    if (!repos.length) fail(NO_CONFIG);
    const rows = [];
    for (const repo of repos) {
      for (const i of H.list(repo, F.STORY_LABEL).issues) {
        if (i.open || !i.isStory || !i.trusted) continue;
        const {s, prs} = H.record(i);
        const g = F.gate(s.parsed, s.comments || []), has = (s.comments || []).some(F.isSummary);
        const dropped = s.reason === "NOT_PLANNED";
        if (has && (dropped || g.ok)) continue;
        rows.push({ref: s.ref, title: s.title, url: s.url, dropped, summary: has, open: dropped ? [] : g.open, unproven: dropped ? [] : g.unproven, prs: prs.map(p => ({number: p.number, url: p.url, title: p.title, merged: p.merged, mergeCommit: p.mergeCommit, part: p.part}))});
      }
    }
    if (o["--post"]) for (const row of rows) { row.posted = summaryOf(H, row.ref, {post: true}).posted; }
    if (o["--json"]) json({stories: rows});
    else {
      if (!rows.length) io.out("every closed story has its summary and its criteria ticked with proof");
      for (const row of rows) {
        io.out(`${row.ref}  ${row.title}${row.dropped ? "  (not planned)" : ""}`);
        if (row.open.length) io.out("  open: " + row.open.join(", "));
        if (row.unproven.length) io.out("  ticked without proof: " + row.unproven.join(", "));
        for (const p of row.prs) io.out(`  ${p.part ? "part of it" : "closed by"}: #${p.number} ${p.merged ? "merged " + p.mergeCommit : "not merged"} ${p.title}`);
        io.out("  summary: " + (row.posted ? row.posted + " " + row.url : row.summary ? "posted" : "none yet"));
      }
    }
    return 0;
  }

  if (cmd === "recheck") {
    const file = need("--workflow", "the workflow's file name");
    if (!/^[\w.-]+\.ya?ml$/.test(file)) throw new UsageError("--workflow takes a workflow's file name (stories.yml), not " + JSON.stringify(file));
    const waitMs = o["--wait"] != null ? +o["--wait"] * 1000 : 120000;
    if (!(waitMs >= 0 && waitMs <= 600000)) throw new UsageError("--wait is 0 to 600 seconds");
    const r = ref(args[0]), {s, prs} = H.record(r);
    if (!s.isStory) { io.out(`${s.ref} is not a story: nothing to re-run`); return 0; }
    const open = prs.filter(p => !p.part && p.state === "open" && p.head);
    if (!open.length) io.out(`${s.ref}: no open pull request closes it`);
    const sleep = ms => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    for (const p of open) {
      if (p.repo.toLowerCase() !== s.repo.toLowerCase()) { io.out(`#${p.number} is in ${p.repo}: its own checks re-run there (push, or edit its body)`); continue; }
      const newest = () => { const runs = H.rest("GET", `repos/${s.repo}/actions/workflows/${file}/runs?event=pull_request&head_sha=${p.head}&per_page=1`); return runs && runs.workflow_runs && runs.workflow_runs[0]; };
      // a run still going may have read the story before this tick, and GitHub refuses to re-run it until it ends
      let run = newest();
      for (const end = Date.now() + waitMs; run && run.status && run.status !== "completed" && Date.now() < end;) { sleep(Math.min(5000, Math.max(1, end - Date.now()))); run = newest(); }
      if (!run) { io.out(`#${p.number}: no ${file} run for ${p.head.slice(0, 7)}`); continue; }
      if (run.status && run.status !== "completed") { io.out(`#${p.number}: run ${run.id} is still ${run.status}: not re-run (push, or edit its body, to check again)`); continue; }
      try { H.rest("POST", `repos/${s.repo}/actions/runs/${run.id}/rerun`); io.out(`#${p.number}: re-ran ${file} run ${run.id}`); }
      catch (err) { if (!(err instanceof GhError)) throw err; io.out(`#${p.number}: GitHub refused to re-run run ${run.id} (${err.message}): re-run it by hand, or edit the pull request's body`); }
    }
    return 0;
  }

  if (cmd === "parts") return storyParts(H, cfg, o, ref(args[0]), io, warn);

  if (cmd === "init") {
    const repo = need("--repo", "owner/repo");
    const label = (name, color, description) => { try { H.rest("GET", `repos/${repo}/labels/${name}`); return false; } catch (err) { if (!(err instanceof GhError)) throw err; H.rest("POST", `repos/${repo}/labels`, {name, color, description}); return true; } };
    const priv = H.isPrivate(repo), did = [];
    if (label(F.STORY_LABEL, "1d76db", "An outcome with acceptance criteria")) did.push(`made the ${F.STORY_LABEL} label`);
    if (cfg.order && cfg.order.toLowerCase() === repo.toLowerCase()) {
      if (label(F.ORDER_LABEL, "5319e7", "The order stories are planned in")) did.push(`made the ${F.ORDER_LABEL} label`);
      const order = findOrder(H, cfg, warn);
      if (order) did.push(`the order issue is ${order.issue.ref}`);
      else {
        if (!priv) for (const r of cfg.repos) if (r.toLowerCase() !== repo.toLowerCase() && H.isPrivate(r)) fail(`${repo} is public and ${r} is private: keep the order issue in a private repo`);
        const made = H.rest("POST", `repos/${repo}/issues`, {title: "Story order", body: F.newOrderBody(), labels: [F.ORDER_LABEL]});
        did.push(`made the order issue ${repo}#${made.number}`);
        try { H.pin(made.node_id); did.push("pinned it"); } catch (err) { if (!(err instanceof GhError)) throw err; warn("could not pin the order issue: " + err.message); }
      }
    }
    io.out(`${repo}: ${did.length ? did.join("; ") : "nothing to do"}`);
    return 0;
  }
  throw new UsageError("no such command: " + cmd);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let code;
  try { code = await run(process.argv.slice(2)); }
  catch (err) {
    if (err instanceof UsageError) { console.error("stories: " + err.message + "\n(--help lists the commands)"); code = 2; }
    else if (err instanceof StoryError || err instanceof GhError) { console.error("stories: " + err.message); code = 1; }
    else throw err;
  }
  process.exitCode = code;
}
