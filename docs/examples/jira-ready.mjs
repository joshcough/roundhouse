#!/usr/bin/env node
// docs/examples/jira-ready.mjs: an example watcher of your own (docs/own-watchers.md). Each run it looks for Jira issues
// that are waiting on other issues, and moves the ones whose blockers are all done to "Ready for development". What it
// moved is said on the run (lines and the note); an issue it could not move becomes a To do row for you, and that row
// ticks itself once a later run no longer lists it. Plain Node 18+, no packages.
//
// Settings, from its environment (put them in a small wrapper script, or in the command: env JIRA_URL=... node ...):
//   JIRA_URL       your Jira site, e.g. https://jira.example.com
//   JIRA_EMAIL     the account's e-mail (Jira Cloud) ...
//   JIRA_TOKEN     ... and an API token for it
//   JIRA_JQL       which issues to look at (default: project = DEMO AND status = Blocked)
//   JIRA_READY     the transition to make (default: Ready for development)
//   DRY_RUN=1      say what it would move, move nothing
const env = process.env;
const base = String(env.JIRA_URL || "").replace(/\/+$/, "");
if (!base || !env.JIRA_EMAIL || !env.JIRA_TOKEN) { console.error("jira-ready: set JIRA_URL, JIRA_EMAIL and JIRA_TOKEN"); process.exit(1); }
const jql = env.JIRA_JQL || "project = DEMO AND status = Blocked";
const ready = env.JIRA_READY || "Ready for development";
const auth = "Basic " + Buffer.from(env.JIRA_EMAIL + ":" + env.JIRA_TOKEN).toString("base64");

async function jira(method, p, body) {
  const r = await fetch(base + p, {method, headers: {authorization: auth, accept: "application/json", ...(body ? {"content-type": "application/json"} : {})}, body: body ? JSON.stringify(body) : undefined});
  if (!r.ok) throw new Error(`${method} ${p.split("?")[0]}: HTTP ${r.status}`);
  return r.status === 204 ? null : r.json();
}

// The issues this one waits on ("is blocked by" links), and whether each is done.
const blockers = issue => (issue.fields.issuelinks || [])
  .filter(l => l.inwardIssue && /blocked by/i.test(l.type && l.type.inward || ""))
  .map(l => ({key: l.inwardIssue.key, done: ((l.inwardIssue.fields || {}).status || {}).statusCategory?.key === "done"}));

const found = await jira("GET", "/rest/api/3/search/jql?jql=" + encodeURIComponent(jql) + "&fields=summary,issuelinks&maxResults=50");
const rows = [], lines = [];
for (const issue of found.issues || []) {
  const b = blockers(issue);
  if (!b.length || b.some(x => !x.done)) { console.log(`${issue.key}: still waiting on ${b.filter(x => !x.done).map(x => x.key).join(", ") || "nothing linked"}`); continue; }
  const t = (await jira("GET", `/rest/api/3/issue/${issue.key}/transitions`)).transitions.find(x => x.name === ready);
  if (!t) { // a person has to look: a To do row, until a run no longer finds it
    rows.push({key: issue.key, title: `${issue.key} is unblocked but cannot move to ${ready}`, detail: `${base}/browse/${issue.key}\nIts blockers are done (${b.map(x => x.key).join(", ")}), but Jira offers no "${ready}" step from its status.`});
    continue;
  }
  if (env.DRY_RUN !== "1") await jira("POST", `/rest/api/3/issue/${issue.key}/transitions`, {transition: {id: t.id}});
  lines.push(`${issue.key} ${env.DRY_RUN === "1" ? "would move" : "moved"} to ${ready} (${b.map(x => x.key).join(", ")} done)`);
  console.log(lines.at(-1));
}
// The last line: the rows that are true now (one left out next time is ticked), what it did (kept with the run) and one
// line for the watcher's card.
console.log("WATCHER-RESULT " + JSON.stringify({rows, lines, note: `${(found.issues || []).length} waiting; ${lines.length} ${env.DRY_RUN === "1" ? "could move" : "moved"}${rows.length ? "; " + rows.length + (rows.length === 1 ? " needs" : " need") + " you" : ""}`}));
