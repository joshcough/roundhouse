// tests/service-cmd.test.mjs: tools/service-cmd.mjs, Service or Job from a background command (issue #435 and the Fable
// review of docs/plans/2026-12-21-work-stuck.md): the wider name rules, and a test run is never a Service by its port or
// poll words (a hung test must still be able to be Stuck).
import test from "node:test";
import assert from "node:assert/strict";
import {isService} from "../tools/service-cmd.mjs";

const svc = (cmd, desc = "") => isService("Bash", cmd, desc);

test("service 1: a server started by make, just or docker compose in the foreground is a Service", () => {
  for (const c of ["make run", "cd app && make run", "make -C api run", "make serve", "make dev", "just start", "just run",
    "docker compose up", "docker-compose up", "docker compose -f dev.yml up", "docker compose --profile web up --build",
    "docker compose up web db", "npm run dev", "python3 -m http.server 8000", "node tools/dev.mjs", "tail -f log.txt"]) assert.equal(svc(c), true, c);
});

test("service 2: what ends is a Job: make run-tests, a detached compose, a compose test run, make qa, a build", () => {
  for (const c of ["make run-tests", "make runner", "make run.sh", "docker compose up -d", "docker compose up --detach", "docker-compose up -d web",
    "docker compose up --abort-on-container-exit", "docker compose up --exit-code-from tests", "docker compose run tests",
    "make qa", "make build", "npm run build", "vite build"]) assert.equal(svc(c), false, c);
});

test("service 3: a test runner's port, poll and serve words never make a Service (the Fable review's cases)", () => {
  for (const c of ["mkdir -p 2026-12-21/x && npm test", "npm test -- --port 3999", "ssh -p 2222 h make test",
    "node --test tests/poll.test.mjs", "npx playwright test --port 4000", "pytest -k serve", "node tests/bridge.test.mjs 8080"]) assert.equal(svc(c), false, c);
  assert.equal(svc("npm test", "Run tests against a fake server"), false, "a test run's description does not make it a server");
  assert.equal(svc("mkdir -p 2026-12-21/x && make build"), false, "mkdir -p with a date is no port");
});

test("service 4: the old weak rules still hold outside tests; a Workflow is never a Service", () => {
  for (const c of ["node server.mjs", "node tools/foo.mjs 8080", "ruby app.rb --port 4567", "./run.sh -p 8080", "node poll.mjs"]) assert.equal(svc(c), true, c);
  assert.equal(svc("./start.sh", "Start the dev server"), true);
  assert.equal(isService("Workflow", "make run", "serve"), false);
});
