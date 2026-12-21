// tools/service-cmd.mjs: is a background job a Service (meant to run until stopped) or a Job (it ends)? Decided from its
// command and description when the hook sees it start (tools/bridge-hook.mjs sends `service: true`); the bridge falls
// back to the label's words (bridge/agents.mjs). A Service is never Stuck: a server is quiet by design. No imports: the
// hook loads it on every tool call.
//
// 2026-12-11: servers (http.server, npm/yarn/pnpm dev|serve|start, vite, a listen or --port), watchers (--watch, tail -f,
// fswatch, nodemon) and poll loops (a *poll* script, while true). A Monitor by the same rules (to-do #958: most Monitors
// are waits, `until … done`, and read as a Job; one that tails a log or polls is still a Service).
//
// Issue #435 (a worker's `make run` was a Job, went quiet after it came up, and its card read Stuck), with the Fable
// review of the plan (docs/plans/2026-12-21-work-stuck.md): no port test and no watcher, the name rules instead.
//   - STRONG names say "runs until stopped" on their own: also `make|just run|serve|dev|start` (not `make run-tests`),
//     `docker compose up` / `docker-compose up` in the foreground (not -d/--detach, not a test run that ends with
//     --abort-on-container-exit / --exit-code-from).
//   - WEAK words (serve, listen, poll, --port, -p 8080, a port number) say so only when the command runs no test
//     runner: `npm test -- --port 3999`, `node --test tests/poll.test.mjs`, `ssh -p 2222 h make test` are Jobs, so a hung
//     test can still be Stuck. `-p 2026-12-21` (mkdir -p with a date) is no port.
export const SERVICE_STRONG = /\bhttp\.server\b|\b(?:npm|yarn|pnpm)\s+(?:run\s+)?(?:dev|serve|start)\b|\bvite\b(?!\s+build)|\bdev\.mjs\b|--watch\b|\btail\s+-[fF]\b|\bfswatch\b|\bnodemon\b|\bwatchman\b|\bwhile\s+(?:true|:)\b|term-watch\.sh|server\.(?:mjs|js|py)\b|\b(?:make|just)\s+(?:-[A-Za-z]\s+[^-\s]\S*\s+|-\S+\s+)*(?:run|serve|dev|start)(?![-\w.])|\bdocker(?:\s+compose|-compose)\b(?:\s+-{1,2}[\w-]+(?:[= ](?!up\b)[^\s|;&]+)?)*\s+up\b(?![^|;&]*?(?:\s-\w*d\w*\b|\s--detach\b|--abort-on-container-exit|--exit-code-from))/;
export const SERVICE_WEAK = /\bserve\b|\blisten\b|--port\b|\bports?[= ]\d{2,5}\b|\s-p\s?\d{3,5}\b(?![-\/.])|\.(?:mjs|cjs|js|ts|py)\s+\d{4,5}\b|\bpoll\b/;
export const SERVICE_DESC = /\b(?:serve[rs]?|serving|poll(?:s|er|ing)?|watch(?:es|er|ing)?|listen(?:s|er|ing)?|daemons?|on port \d+|ports? \d{2,5}|dev (?:server|bridge)|bridge server)\b/i;
// A test runner in the command: its server, port or poll words are a test's, and the test ends.
export const TEST_CMD = /\b(?:npm|yarn|pnpm)\s+(?:run\s+)?test\b|\bnode\s+(?:--[\w-]+\s+)*--test\b|\b(?:make|just)\s+(?:-[A-Za-z]\s+[^-\s]\S*\s+|-\S+\s+)*test[\w-]*|\b(?:jest|vitest|mocha|pytest|tox)\b|\bplaywright\s+test\b|\b(?:go|cargo|swift|xcodebuild|dotnet|mvn|gradle)\s+(?:\S+\s+)*?test\b|\btest-clean-home\.sh\b|\.test\.(?:mjs|cjs|js|ts)\b|\buitest\.sh\b/;
export function isService(tool, command, description) {
  if (tool === "Workflow") return false;
  const c = String(command || ""), d = String(description || "");
  if (SERVICE_STRONG.test(c)) return true;
  if (TEST_CMD.test(c)) return false;
  return SERVICE_WEAK.test(c) || SERVICE_DESC.test(d);
}
