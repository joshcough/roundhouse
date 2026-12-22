#!/usr/bin/env node
// tests/helpers/fake-gh-stories.mjs: a fake `gh` for tools/stories.mjs (tests/stories.test.mjs). It answers the few
// `gh api` calls the CLI makes from one JSON file, and writes every change back to it:
//   node fake-gh-stories.mjs <state.json> api graphql -f query=<StoriesList|StoriesListBatch|StoriesFeedBatch|StoryOne|StoryRepo|StoryPin> -f owner=.. ...
//   (a Batch query names its repos o0/n0/l0, o1/n1/l1, ...; state.batches counts them)
//   node fake-gh-stories.mjs <state.json> api -X <GET|POST|PATCH|DELETE> repos/<owner>/<repo>/... [--input -]
// state: {repos: {"o/r": {private, labels: [name]}}, issues: [{repo, number, id, title, body, state, stateReason, labels,
//   assoc, createdAt, closedAt, blockedBy: ["o/r#1"], prs: [...], comments: [{body, createdAt, authorAssociation}]}],
//   log: ["PATCH repos/..."] (every write, in order),
//   refuseDeps: true        the dependencies API refuses every link (an older host)
//   failRepos: ["o/x"]      reading that repo fails
//   editOnRead: {ref, at, body}   someone else edits that issue: just before its `at`-th single read is answered, its body is `body`
//   loseWrites: n           the next n body writes are answered but not kept
//   pageSize: n             issues per page of a list (default 100)
//   pinFails: true
//   refuseComments: true    a new comment is refused (502)
//   pulls: [{repo, number, body, state, baseRefName, closes: ["o/r#2"], headRefOid}]   pull requests (StoryPrCheck)
//   runs: [{id, workflow, head_sha, event}]   workflow runs (GET .../actions/workflows/<file>/runs, POST .../runs/<id>/rerun)
//   refuseRerun: true       a re-run is refused (403)
//   refuseSubIssues: true   adding a sub-issue is refused (422)}
// An issue's `parent` ("o/r#n") makes it a sub-issue (GET/POST .../issues/<n>/sub_issues, story #460).
// StoryRecord answers an issue with its comments, `prs` as its closing pull requests and `mentions` as its cross-references
// (each [{number, url, title, state, merged, body, authorAssociation, headRefOid, mergeCommit, commits, repository}]).
// PATCH repos/<o>/<r>/issues/comments/<id> edits a comment.
// The poll's list (StoriesFeed) also carries each issue's comments (a comment with an `id` gets a databaseId, a url and an
// author) and `mentions`: the pull requests that mention the issue ([{number, url, state, headRefName, authorAssociation, body}]).
// seedState() builds a state from tests/fixtures/stories-seed.json.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

export const FAKE = fileURLToPath(import.meta.url);
const key = (repo, number) => (repo + "#" + number).toLowerCase();

export function issue(repo, number, o = {}) {
  return {repo, number, id: o.id || 100000 + number + repo.length * 1000, title: o.title || "Story " + number, body: o.body == null ? "## Why\nBecause.\n\n## Acceptance criteria\n- [ ] AC1: It works\n" : o.body,
    state: o.state || "OPEN", stateReason: o.stateReason || null, labels: o.labels || ["story"], assoc: o.assoc || "OWNER", createdAt: o.createdAt || `2026-12-0${1 + (number % 9)}T00:00:00Z`,
    closedAt: o.closedAt || null, blockedBy: o.blockedBy || [], prs: o.prs || [], comments: o.comments || []};
}
// The seed: this repo's first stories exactly as GitHub returned them, the order issue, and a made-up story for every
// reference of the order that is in another (private) repo.
export function seedState() {
  const seed = JSON.parse(fs.readFileSync(path.join(path.dirname(FAKE), "../fixtures/stories-seed.json"), "utf8"));
  const state = {repos: {}, issues: [], log: []};
  for (const n of seed.nodes) {
    const repo = n.repository.nameWithOwner;
    state.repos[repo] = {private: n.repository.isPrivate, labels: ["story"]};
    state.issues.push({repo, number: n.number, id: n.databaseId, nodeId: n.id, title: n.title, body: n.body, state: n.state, stateReason: n.stateReason, labels: n.labels.nodes.map(l => l.name),
      assoc: n.authorAssociation, createdAt: n.createdAt, closedAt: n.closedAt, blockedBy: n.blockedBy.nodes.map(b => b.repository.nameWithOwner + "#" + b.number), prs: n.closedByPullRequestsReferences.nodes, comments: []});
  }
  state.repos[seed.order.repo] = {private: true, labels: ["story", "story-order"]};
  state.issues.push(issue(seed.order.repo, seed.order.number, {title: "Story order", body: seed.order.body, labels: ["story-order"]}));
  for (const m of seed.order.body.matchAll(/^1\. (\S+)#(\d+)$/gm)) {
    const repo = m[1], number = +m[2];
    if (state.issues.some(i => key(i.repo, i.number) === key(repo, number))) continue;
    state.repos[repo] ||= {private: true, labels: ["story"]};
    state.issues.push(issue(repo, number, {assoc: "MEMBER"}));
  }
  return {state, seed};
}

function main(argv) {
  const file = argv[0], args = argv.slice(1);
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  state.log ||= []; state.reads ||= {};
  const save = () => fs.writeFileSync(file, JSON.stringify(state, null, 1));
  const out = (x, code = 0) => { save(); if (x !== undefined) process.stdout.write(typeof x === "string" ? x : JSON.stringify(x)); process.exit(code); };
  const refuse = (status, message) => { process.stderr.write(`gh: ${message} (HTTP ${status})\n`); out({message, status: String(status)}, 1); };
  const find = (repo, number) => state.issues.find(i => key(i.repo, i.number) === key(repo, number));
  const repoOf = name => { const k = Object.keys(state.repos).find(r => r.toLowerCase() === String(name).toLowerCase()); return k && !(state.failRepos || []).includes(k) ? k : null; };
  const labels = i => ({nodes: i.labels.map(name => ({name}))});
  const dep = i => ({id: i.nodeId || "I_" + i.id, databaseId: i.id, number: i.number, title: i.title, state: i.state, authorAssociation: i.assoc, repository: {nameWithOwner: i.repo, isPrivate: !!state.repos[i.repo].private}, labels: labels(i)});
  const node = (i, withComments) => {
    const by = i.blockedBy.map(r => { const [repo, n] = r.split("#"); return find(repo, +n); }).filter(Boolean);
    const blocking = state.issues.filter(x => x.blockedBy.some(r => r.toLowerCase() === key(i.repo, i.number)));
    return {...dep(i), body: i.body, stateReason: i.stateReason, url: `https://github.com/${i.repo}/issues/${i.number}`, createdAt: i.createdAt, updatedAt: i.createdAt, closedAt: i.closedAt,
      blockedBy: {nodes: by.map(dep)}, blocking: {nodes: blocking.map(dep)}, closedByPullRequestsReferences: {nodes: i.prs},
      ...(withComments ? {comments: {nodes: i.comments.map(c => ({...c, ...(c.id ? {databaseId: c.id, url: `https://github.com/${i.repo}/issues/${i.number}#issuecomment-${c.id}`, author: {login: c.login || "owner"}} : {})}))}} : {}),
      ...(withComments === "feed" ? {timelineItems: {nodes: (i.mentions || []).map(source => ({source}))}} : {})};
  };
  if (args[0] !== "api") refuse(400, "the fake gh only knows `gh api`");

  if (args[1] === "graphql") {
    const vars = {};
    for (let i = 2; i < args.length; i += 2) { const eq = args[i + 1].indexOf("="); vars[args[i + 1].slice(0, eq)] = args[i + 1].slice(eq + 1); }
    const name = (/^(?:query|mutation) (\w+)/.exec(vars.query) || [])[1];
    if (name === "StoriesListBatch" || name === "StoriesFeedBatch") { // every repo's first page in one query (aliases r0, r1, ...)
      state.batches = (state.batches || 0) + 1;
      const data = {}, errors = [];
      for (let i = 0; vars["o" + i] != null; i++) {
        const r = repoOf(vars["o" + i] + "/" + vars["n" + i]);
        if (!r) { data["r" + i] = null; errors.push({type: "NOT_FOUND", path: ["r" + i], message: `Could not resolve to a Repository with the name '${vars["o" + i]}/${vars["n" + i]}'.`}); continue; }
        const all = state.issues.filter(x => x.repo === r && x.labels.includes(vars["l" + i])).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number);
        const size = state.pageSize || 100, page = all.slice(0, size);
        data["r" + i] = {nameWithOwner: r, isPrivate: !!state.repos[r].private, issues: {pageInfo: {hasNextPage: size < all.length, endCursor: String(size)}, nodes: page.map(x => node(x, name === "StoriesFeedBatch" ? "feed" : false))}};
      }
      if (errors.length) { process.stderr.write("gh: " + errors[0].message + "\n"); out({data, errors}, 1); }
      out({data});
    }
    if (name === "StoryPin") { if (state.pinFails) refuse(403, "Resource not accessible"); state.log.push("PIN " + vars.id); out({data: {pinIssue: {issue: {number: 1}}}}); }
    const repo = repoOf(vars.owner + "/" + vars.name);
    if (!repo) refuse(404, `Could not resolve to a Repository with the name '${vars.owner}/${vars.name}'.`);
    const head = {nameWithOwner: repo, isPrivate: !!state.repos[repo].private};
    if (name === "StoryRepo") out({data: {repository: head}});
    if (name === "StoriesList" || name === "StoriesFeed") {
      const all = state.issues.filter(i => i.repo === repo && i.labels.includes(vars.label)).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.number - b.number);
      const size = state.pageSize || 100, from = vars.after ? +vars.after : 0, page = all.slice(from, from + size);
      out({data: {repository: {...head, issues: {pageInfo: {hasNextPage: from + size < all.length, endCursor: String(from + size)}, nodes: page.map(i => node(i, name === "StoriesFeed" ? "feed" : false))}}}});
    }
    if (name === "StoryPrCheck") {
      const p = (state.pulls || []).find(x => key(x.repo, x.number) === key(repo, +vars.number));
      if (!p) refuse(404, "Could not resolve to a PullRequest with the number of " + vars.number + ".");
      const closes = (p.closes || []).map(r => { const [cr, n] = r.split("#"); return {number: +n, repository: {nameWithOwner: cr}}; });
      out({data: {repository: {...head, defaultBranchRef: {name: "main"}, pullRequest: {number: p.number, url: `https://github.com/${repo}/pull/${p.number}`, body: p.body || "", state: p.state || "OPEN", baseRefName: p.baseRefName || "main", closingIssuesReferences: {nodes: closes}}}}});
    }
    if (name === "StoryRecord") {
      const i = find(repo, +vars.number);
      if (!i) refuse(404, "Could not resolve to an Issue with the number of " + vars.number + ".");
      const n = node(i, true);
      out({data: {repository: {...head, issue: {...n, comments: {nodes: i.comments.map(c => ({...c, databaseId: c.id || null, url: c.id ? `https://github.com/${i.repo}/issues/${i.number}#issuecomment-${c.id}` : "", author: {login: c.login || "owner"}}))},
        closing: {nodes: i.prs}, timelineItems: {nodes: (i.mentions || []).map(source => ({source}))}}}}});
    }
    if (name === "StoryOne") {
      const i = find(repo, +vars.number);
      if (!i) refuse(404, "Could not resolve to an Issue with the number of " + vars.number + ".");
      const k = key(i.repo, i.number), e = state.editOnRead;
      state.reads[k] = (state.reads[k] || 0) + 1;
      if (e && e.ref.toLowerCase() === k && state.reads[k] === e.at) { i.body = e.body; delete state.editOnRead; }
      out({data: {repository: {...head, issue: node(i, true)}}});
    }
    refuse(400, "the fake gh does not know the query " + name);
  }

  const method = args[2], p = args[3], body = args.includes("--input") ? JSON.parse(fs.readFileSync(0, "utf8") || "{}") : null;
  const m = /^repos\/([^/]+\/[^/]+)(?:\/(.*))?$/.exec(p || "");
  const repo = m && repoOf(m[1]);
  if (!repo) refuse(404, "Not Found");
  const rest = m[2] || "";
  const now = () => new Date(Date.now() + (state.clock = (state.clock || 0) + 1000)).toISOString(); // each write a second later than the last
  if (method !== "GET") state.log.push(`${method} ${p}`);
  let x;
  if ((x = /^labels\/(.+)$/.exec(rest)) && method === "GET") { if (!state.repos[repo].labels.includes(x[1])) refuse(404, "Not Found"); out({name: x[1]}); }
  if (rest === "labels" && method === "POST") { if (state.repos[repo].labels.includes(body.name)) refuse(422, "Validation Failed"); state.repos[repo].labels.push(body.name); out({name: body.name}); }
  if (rest === "issues" && method === "POST") {
    for (const l of body.labels || []) if (!state.repos[repo].labels.includes(l)) state.repos[repo].labels.push(l);
    const number = Math.max(0, ...state.issues.filter(i => i.repo === repo).map(i => i.number)) + 1;
    const i = issue(repo, number, {title: body.title, body: body.body, labels: body.labels || [], createdAt: now(), id: 500000 + state.issues.length});
    state.issues.push(i);
    out({number, id: i.id, node_id: "I_" + i.id, html_url: `https://github.com/${repo}/issues/${number}`});
  }
  if (/^issues\?/.test(rest) && method === "GET") out(state.issues.filter(i => i.repo === repo && i.state === "OPEN").sort((a, b) => b.number - a.number).map(i => ({id: i.id, number: i.number, title: i.title, body: i.body, state: "open"})));
  if ((x = /^issues\/comments\/(\d+)$/.exec(rest)) && method === "PATCH") {
    const c = state.issues.flatMap(i => i.comments).find(c => c.id === +x[1]);
    if (!c) refuse(404, "Not Found");
    c.body = body.body;
    out({id: c.id});
  }
  if ((x = /^actions\/workflows\/([^/?]+)\/runs\?(.*)$/.exec(rest)) && method === "GET") {
    const q = new URLSearchParams(x[2]);
    const runs = (state.runs || []).filter(r => r.workflow === x[1] && (!q.get("head_sha") || r.head_sha === q.get("head_sha")) && (!q.get("event") || r.event === q.get("event"))).sort((a, b) => b.id - a.id);
    out({total_count: runs.length, workflow_runs: runs.slice(0, +(q.get("per_page") || 30))});
  }
  if ((x = /^actions\/runs\/(\d+)\/rerun$/.exec(rest)) && method === "POST") {
    if (state.refuseRerun) refuse(403, "Resource not accessible by integration");
    out("");
  }
  if ((x = /^issues\/(\d+)(?:\/(.*))?$/.exec(rest))) {
    const i = find(repo, +x[1]), sub = x[2] || "";
    if (!i) refuse(404, "Not Found");
    if (!sub && method === "PATCH") {
      if (body.body != null) { if (state.loseWrites > 0) state.loseWrites--; else i.body = body.body; }
      if (body.title != null) i.title = body.title;
      if (body.state === "closed") { i.state = "CLOSED"; i.stateReason = body.state_reason === "not_planned" ? "NOT_PLANNED" : "COMPLETED"; i.closedAt = now(); }
      out({number: i.number});
    }
    if (sub === "comments" && method === "POST") { if (state.refuseComments) refuse(502, "Bad Gateway"); const id = 9000 + (state.commentSeq = (state.commentSeq || 0) + 1); i.comments.push({id, body: body.body, createdAt: now(), authorAssociation: state.commentAs || "OWNER"}); out({id}); }
    if (sub === "labels" && method === "POST") { for (const l of body.labels || []) if (!i.labels.includes(l)) i.labels.push(l); out(i.labels.map(name => ({name}))); }
    if ((x = /^labels\/(.+)$/.exec(sub)) && method === "DELETE") { if (!i.labels.includes(x[1])) refuse(404, "Label does not exist"); i.labels = i.labels.filter(l => l !== x[1]); out(i.labels.map(name => ({name}))); }
    if (sub.split("?")[0] === "sub_issues" && method === "GET") out(state.issues.filter(q => q.parent && q.parent.toLowerCase() === key(i.repo, i.number)).map(q => ({id: q.id, number: q.number, title: q.title, state: q.state.toLowerCase(), url: `https://api.github.com/repos/${q.repo}/issues/${q.number}`})));
    if (sub === "sub_issues" && method === "POST") {
      const c = state.issues.find(q => q.id === body.sub_issue_id);
      if (state.refuseSubIssues || !c || typeof body.sub_issue_id !== "number") refuse(422, "Validation Failed");
      c.parent = i.repo + "#" + i.number;
      out({number: i.number});
    }
    if (sub === "dependencies/blocked_by" && method === "POST") {
      const b = state.issues.find(q => q.id === body.issue_id);
      if (state.refuseDeps || !b) refuse(state.refuseDeps ? 404 : 422, state.refuseDeps ? "Not Found" : "Validation Failed");
      i.blockedBy.push(b.repo + "#" + b.number);
      out({number: i.number});
    }
    if ((x = /^dependencies\/blocked_by\/(\d+)$/.exec(sub)) && method === "DELETE") {
      const b = state.issues.find(q => q.id === +x[1]);
      if (!b) refuse(404, "Not Found");
      i.blockedBy = i.blockedBy.filter(r => r.toLowerCase() !== key(b.repo, b.number));
      out("");
    }
  }
  refuse(404, "the fake gh does not know " + method + " " + p);
}

if (process.argv[1] && path.resolve(process.argv[1]) === FAKE) main(process.argv.slice(2));
