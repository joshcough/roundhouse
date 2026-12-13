// tests/helpers/fake-gh.mjs — stands in for the gh CLI in tools/todo-sources-poll.mjs's CI source (its --gh option):
//   node fake-gh.mjs <state.json> <gh's own arguments...>
// state.json: {"repos": ["o/r"], "runs": {"o/r": [run, ...]}, "jobs": {"<run id>": [{name, conclusion, databaseId?}]}, "annotations": {"<job id>": [{message}]}?, "fail": "msg"?,
//              "workflows": {"o/r": [{id, name, state}]}? (default: one active workflow per workflowDatabaseId in its runs)}
// Answers `repo list`, `workflow list -R <repo>`, `run list -R <repo> --workflow <id>` and `run view <id> --json jobs`; with "fail" every call exits 1 with
// that message. Each call's arguments are appended (one JSON line) to <state.json>.log.
import fs from "node:fs";
const [file, ...args] = process.argv.slice(2);
fs.appendFileSync(file + ".log", JSON.stringify(args) + "\n");
const st = JSON.parse(fs.readFileSync(file, "utf8"));
if (st.fail) { console.error(st.fail); process.exit(1); }
const at = k => args[args.indexOf(k) + 1];
if (args[0] === "repo" && args[1] === "list") console.log(JSON.stringify((st.repos || []).map(r => ({nameWithOwner: r}))));
else if (args[0] === "workflow" && args[1] === "list") {
  const runs = (st.runs || {})[at("-R")];
  if (!runs) { console.error("HTTP 404: Not Found (" + at("-R") + ")"); process.exit(1); }
  const seen = new Map(runs.map(r => [r.workflowDatabaseId, {id: r.workflowDatabaseId, name: r.workflowName, state: "active"}]));
  const wfs = (st.workflows || {})[at("-R")] || [...seen.values()];
  if (wfs.length) console.log(JSON.stringify(wfs)); // like gh: nothing at all for a repo with no workflows
} else if (args[0] === "run" && args[1] === "list") {
  const runs = (st.runs || {})[at("-R")];
  if (!runs) { console.error("HTTP 404: Not Found (" + at("-R") + ")"); process.exit(1); }
  console.log(JSON.stringify(runs.filter(r => String(r.workflowDatabaseId) === at("--workflow"))));
} else if (args[0] === "run" && args[1] === "view") console.log(JSON.stringify({jobs: (st.jobs || {})[args[2]] || []}));
else if (args[0] === "api") { const m = /check-runs\/(\d+)\/annotations$/.exec(args[1] || ""); console.log(JSON.stringify((st.annotations || {})[m && m[1]] || [])); }
else { console.error("fake gh: unknown " + args.join(" ")); process.exit(1); }
