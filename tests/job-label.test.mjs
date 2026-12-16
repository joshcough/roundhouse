// tests/job-label.test.mjs: tools/job-label.mjs, the Work lane's plain job labels from known commands and the command
// made safe to show (secrets masked, first line, 300 characters).
import test from "node:test";
import assert from "node:assert/strict";
import {jobLabel, jobCommand, isCommandText} from "../tools/job-label.mjs";

test("job labels: the known commands", () => {
  const cases = [
    ["gh run watch 123 --exit-status", "Waiting for GitHub CI"],
    ["gh pr checks 12 --watch", "Waiting for GitHub CI"],
    ["gh run list --limit 3", "Checking GitHub CI"],
    ["gh run view 99 --log-failed", "Checking GitHub CI"],
    ["cd /x && gh run list", "Checking GitHub CI"],
    ["sleep 30 && gh run view 5", "Checking GitHub CI"],
    ["until gh run view 1 --json status | grep -q completed; do sleep 30; done", "Waiting for GitHub CI"],
    ["while true; do gh run list; sleep 60; done", "Waiting for GitHub CI"],
    ["glab ci status", "Waiting for GitLab CI"],
    ["npm test", "Running tests"], ["npm run test:unit", "Running tests"], ["node --test tests/a.test.mjs", "Running tests"],
    ["npx vitest run", "Running tests"], ["spago test", "Running tests"], ["pytest -q", "Running tests"], ["swift test", "Running tests"],
    ["xcodebuild -scheme X test", "Running tests"], ["tools/test.sh full", "Running tests"], ["CI=1 yarn test", "Running tests"],
    ["npm run build", "Building"], ["spago build", "Building"], ["make all", "Building"], ["xcodebuild -scheme X build", "Building"], ["npx tsc -p .", "Building"],
    ["npm ci", "Installing packages"], ["pip install -r req.txt", "Installing packages"], ["brew install jq", "Installing packages"],
    ["npm run lint", "Linting"], ["purs-tidy check src", "Linting"],
    ["npm run dev -- --port 5173", "Dev server on port 5173"], ["python3 -m http.server 8000", "Dev server on port 8000"],
    ["node board/tools/dev.mjs 24555", "Dev server on port 24555"], ["vite", "Dev server"],
    ["tail -f /tmp/x.log", "Watching a log"], ["nodemon app.js", "Watching for changes"], ["spago build --watch", "Building"],
    ["sleep 45", "Waiting 45 s"], ["while :; do date; sleep 5; done", "Waiting in a loop (no description)"],
    ["git push -u origin main", "Pushing to git"], ["git fetch origin", "Fetching from git"],
    ["curl -s https://example.com/x?token=abc", "Fetching a URL"],
  ];
  for (const [c, want] of cases) assert.equal(jobLabel(c), want, c);
});

test("job labels: anything else is the script or the program and a plain sub-command, never an argument", () => {
  assert.equal(jobLabel("gh api repos/x/y"), "Running gh api");
  assert.equal(jobLabel("nr-test x"), "Running tests", "a program known by name");
  assert.equal(jobLabel("npm run x"), "Running npm");
  assert.equal(jobLabel("FOO=1 sudo ./bin/thing --flag secret"), "Running thing");
  assert.equal(jobLabel("node /a/b/c.mjs abcdef"), "Running c.mjs", "a script's file name, never its arguments");
  assert.equal(jobLabel("mycli sk-livesecretvalue"), "Running mycli", "a token-like argument is never the sub-command");
  assert.equal(jobLabel("GH_TOKEN=\"a b secretrest\" gh api x"), "Running gh api", "a quoted value is never a word of the label");
  assert.equal(jobLabel("GH_TOKEN=$(cat x) gh run watch"), "Waiting for GitHub CI");
  // the code review's label leaks: quoted values, filler flags, an argument taken for a sub-command
  assert.equal(jobLabel("FOO=\"a b\" hunter-two x"), "Running hunter-two");
  assert.equal(jobLabel("DSN='postgres://u:p w@h/db' foo"), "Running foo");
  assert.equal(jobLabel("echo hunter | docker login --password-stdin"), "Running docker login");
  assert.equal(jobLabel("mytool hunter-two"), "Running mytool");
  assert.equal(jobLabel("ssh host tokenword"), "Running ssh");
  assert.equal(jobLabel("sudo -u root x"), "Running x");
  for (const c of ["sudo -u root x", "env -i secretarg", "time -p hunter-two"]) assert.doesNotMatch(jobLabel(c), /^Run(?:ning)? -/, c);
  for (const c of ["./ghp_abcdefghijklmnop.sh", "node sk-live1234567890.mjs", "cd /Users/x/dev/o/ghp_abcdefghijklmnop && make", "xoxb-1234-abcdef x"])
    assert.doesNotMatch(jobLabel(c), /ghp_|sk-live|xoxb/, "a token-like script, program or folder never shows: " + c);
  assert.equal(jobLabel("make clean"), "Running make");
  assert.equal(jobLabel("while :; do date; sleep 5; done"), "Waiting in a loop (no description)");
  assert.equal(jobLabel("until pgrep -f server; do sleep 1; done"), "Waiting until pgrep server", "a loop names its condition");
  assert.equal(jobLabel("until foo --token=abc; do sleep 1; done"), "Waiting until foo", "never a flag or secret");
  for (const c of ["while :; do date; done", "until grep x y; do sleep 1; done", "while kill -0 $P; do sleep 1; done"]) assert.doesNotMatch(jobLabel(c), /Polling until done/, c);
  assert.equal(jobLabel("node server.mjs --max-old-space-size 4096"), "Dev server", "a flag's number is not a port");
  assert.equal(jobLabel("ls; cat x"), "Running ls", "only housekeeping: its first program");
  // the code review's probes (2026-12-11): continuations, a curl header or a URL taken for a file, flag values, comments
  assert.doesNotMatch(jobLabel("echo \\\n  hunter2pass | sudo -S true"), /hunter2pass/);
  assert.equal(jobLabel("until curl -sf -H \"X-Key: abc/def.gh\" localhost:3000; do sleep 2; done"), "Waiting for a server");
  assert.equal(jobLabel("until curl -sf api.example.com/v1/SECRETTOKEN99.json; do sleep 2; done"), "Waiting for a server");
  assert.doesNotMatch(jobLabel("xargs -a file.txt rm"), /file\.txt/);
  assert.doesNotMatch(jobLabel("sudo --user root whoami"), /root/);
  assert.equal(jobLabel("#deploy token abc\nnpm test"), "Running tests");
  assert.equal(jobLabel("timeout 600 npm test"), "Running tests");
  assert.equal(jobLabel("watch -n 5 gh run list"), "Checking GitHub CI");
  assert.equal(jobLabel("python3 -m pytest tests/"), "Running tests");
  assert.equal(jobLabel("git -C /x/y push"), "Pushing to git");
  assert.doesNotMatch(jobLabel("$SECRET_BIN foo"), /SECRET_BIN/);
  assert.equal(jobLabel("tr a b <<< word\nnpm test"), "Running tests", "a here-string is not a heredoc");
  assert.equal(jobLabel("sleep 600"), "Waiting 10 min");
  assert.equal(jobLabel(""), "");
  assert.equal(jobLabel(null), "");
});

// The user's screenshot (2026-12-11): "the titles are pretty terrible". The five commands behind those Work rows.
test("job labels: the screenshot's five commands say what the job does, and where", () => {
  const S = "/private/tmp/claude-501/s/731307638797/scratchpad";
  const cases = [
    ["cd /home/me/dev/me/roundhouse-wt/cistop; (time npm test) > " + S + "/cistop-full2.log 2>&1; tail -3 " + S + "/cistop-full2.log", "Running tests (roundhouse · cistop)"],
    ["until grep -q \"UI tests:\\|TEST BUILD FAILED\" " + S + "/shell2/uitest-full.txt; do sleep 15; done; echo done", "Waiting for UI tests"],
    ["cd /home/me/dev/me/roundhouse-chat-wt/shell2 && SIM=7674FD8D-D47D-4423-93D2-8C00B1946A30 tools/uitest.sh > " + S + "/shell2/uitest-full.txt 2>&1", "Running UI tests (roundhouse-chat · shell2)"],
    ["for r in claude-skills roundhouse-chat roundhouse-ui roundhouse; do cd /home/me/dev/me/$r-wt/cihard && git add -A && git commit -q -m \"refresh: x\" && git push -q; done", "Committing in 4 repos"],
    ["cd /home/me/dev/me && for r in claude-skills roundhouse-chat; do cd /home/me/dev/me/$r-wt/cihard && git add -A && git commit -q -m x; done", "Committing in 2 repos"],
  ];
  for (const [c, want] of cases) {
    assert.equal(jobLabel(c), want, c);
    assert.equal(jobLabel(jobCommand(c)), want, "the bridge's masked copy says the same: " + c);
  }
});

// Background commands from this machine's transcripts (2026-12-11), paths as they were
test("job labels: real background commands", () => {
  const S = "/private/tmp/claude-501/s/731307638797/scratchpad", CB = "/Users/me/dev/me/roundhouse-wt";
  const cases = [
    ["cd ~/dev/me/wt/bridge-tab-toggle/board && node tools/dev.mjs 24555", "Dev server on port 24555 (bridge-tab-toggle)"],
    ["mkdir -p " + S + "/mrgraph && cd " + CB + "/mrgraph && node board/tools/dev.mjs 24581 > " + S + "/mrgraph/dev.log 2>&1", "Dev server on port 24581 (roundhouse · mrgraph)"],
    ["cd /home/me/dev/me/roundhouse-wt/cistop; ls node_modules 2>/dev/null | head -2; (time npm test) > " + S + "/b.log 2>&1; tail -5 " + S + "/b.log", "Running tests (roundhouse · cistop)"],
    ["until grep -qE \"^ui tests:|BUILD FAILED|TEST FAILED|TEST EXECUTE (SUCCEEDED|FAILED)\" " + S + "/uitest.log && ! pgrep -f \"tools/uitest.sh\" >/dev/null; do sleep 15; done; tail -3 " + S + "/uitest.log", "Waiting for UI tests"],
    ["cd " + CB + "/screens/board && npm ci --no-audit --no-fund 2>&1 | tail -3 && npx spago build 2>&1 | tail -5", "Building (roundhouse · screens)"],
    ["cd " + CB + "/compact/board && npm ci >" + S + "/npmci.log 2>&1; echo exit $?", "Installing packages (roundhouse · compact)"],
    ["cd " + CB + "/questions && sed -i '' 's/a; b/c/' tests/todo-questions.test.mjs && npm test > " + S + "/t.log 2>&1", "Running tests (roundhouse · questions)"],
    ["cd " + CB + "/bgtasks/board && BRIDGE_TASKS_BASE=" + S + "/tb node tools/dev.mjs 24577 > " + S + "/dev.log 2>&1", "Dev server on port 24577 (roundhouse · bgtasks)"],
    ["cd /home/me/dev/me/roundhouse-wt/ci-green; (npm test > " + S + "/nr-run1.log 2>&1; echo EXIT $? >> " + S + "/nr-run1.log)", "Running tests (roundhouse · ci-green)"],
    ["cd " + CB + "/ci-green; grep -rn \"Math.floor(Math.random() \\* [0-9]*)\" tests/ | cut -c1-120; for i in 1 2 3; do npm test > " + S + "/final-$i.log 2>&1; echo \"run $i\"; done", "Running tests 3 times (roundhouse · ci-green)"],
    ["cd " + CB + "/ci-green; python3 - <<'EOF'\np='tests/bridge.test.mjs'; s=open(p).read()\nimport os; os.system('rm -rf x')\nEOF", "Running a Python script (roundhouse · ci-green)"],
    ["f=" + CB + "/layout/docs/plans/2026-12-11-board-dock-layout.md; until [ -f $f ] && [ $(( $(date +%s) - $(stat -f %m $f) )) -gt 90 ]; do sleep 5; done; wc -l $f", "Waiting for board-dock-layout.md (roundhouse · layout)"],
    ["cd /private/tmp/x/cihistory && ./fetch.sh roundhouse; ls logs/roundhouse | wc -l", "Running fetch.sh"],
    ["cd /private/tmp/x/cihistory && comm -23 want.txt have.txt | sort -r | head -60 | xargs -P 6 -I{} sh -c '[ -e logs/{}.log ] || gh run view {} -R o/roundhouse --log-failed > logs/{}.log'", "Checking GitHub CI"],
    ["cd /home/me/dev/me/roundhouse-chat-wt/header && S=" + S + "; (tools/unittest.sh > $S/unit.log 2>&1; echo \"EXIT $?\" >> $S/unit.log; TEST_RUNNER_SHOT_DIR=$S/app-shots SIM=7674FD8D tools/uitest.sh > $S/ui.log 2>&1)", "Running unit and UI tests (roundhouse-chat · header)"],
    ["for p in claude-skills/1 roundhouse/2 roundhouse-agent-console/1 roundhouse-ui/1; do r=${p%/*}; n=${p#*/}; gh pr checks $n -R example-org/$r --watch --interval 20 >/dev/null 2>&1; echo \"== $p\"; done", "Waiting for GitHub CI on 4 PRs"],
    ["cd " + CB + "/apps/swift && xcodebuild build -scheme BridgeChat -destination 'generic/platform=iOS Simulator' -quiet 2>&1 | grep -E \"error\" | head", "Building (roundhouse · apps)"],
    ["until curl -s http://127.0.0.1:24777/v1/agents | grep -q '\"id\":\"bv4ffjplh\"'; do sleep 2; done; sleep 35; date +%T", "Waiting for a server"],
    ["cd /private/tmp/x/reconcile && env -i PATH=/usr/bin:/bin HOME=$HOME BRIDGE_UPSTREAMS=none=http://127.0.0.1:9 NR_TEST_PROFILE='{}' $(which node) /Users/me/dev/me/roundhouse/tests/run-bridge-profile.mjs", "Running run-bridge-profile.mjs"],
    ["cd ~/dev/me/wt/rename-roundhouse-chat; osascript -e \"set volume with output muted\"; SIM=37ADE070 tools/uitest.sh HeaderTitleUITests 2>&1 | tail -6; osascript -e \"set volume without output muted\"", "Running UI tests (rename-roundhouse-chat)"],
    ["cd ~/dev/me/wt/roundhouse-chat-nsl && tools/bridgechat-sync.sh --check 2>&1 | tail -1; tools/unittest.sh 2>&1 | tail -6", "Running unit tests (roundhouse-chat-nsl)"],
    ["cd ~/dev/me/wt/todo-sources && node --test \"tests/*.test.mjs\" > " + S + "/full.log 2>&1; grep -E \"^# (tests|pass|fail)\" " + S + "/full.log", "Running tests (todo-sources)"],
    ["cd ~/dev/me && for r in roundhouse nr roundhouse-guitar; do if [ -e \"$r\" ]; then echo \"SKIP $r\"; else git clone git@github.com:example-org/$r.git; fi; done", "Fetching from git in 3 repos"],
    ["sleep 20; for p in claude-skills/1 roundhouse/2; do gh pr checks ${p#*/} -R example-org/${p%/*} --watch; done", "Waiting for GitHub CI on 2 PRs"],
    ["~/dev/me/claude-skills/tools/pr-ship.sh /Users/me/dev/me/roundhouse-wt/joblabels", "Shipping"],
    ["cd ~/dev/me/roundhouse-ipad && tools/testflight.sh", "Uploading to TestFlight (roundhouse-ipad)"],
    ["cd /home/me/dev/me/roundhouse && ./tools/build-ipad.sh release", "Building (roundhouse)"],
    ["while pgrep -f tools/uitest.sh >/dev/null; do sleep 10; done", "Waiting for UI tests"],
  ];
  for (const [c, want] of cases) assert.equal(jobLabel(c), want, c);
});

test("job labels: a \"description\" that is only the command's text is none", () => {
  const c = "cd /home/me/dev/me/roundhouse-wt/cistop; (time npm test) > /private/tmp/x/cistop-full2.log 2>&1; tail -3 /private/tmp/x/cistop-full2.log";
  assert.equal(isCommandText(c, c), true);
  assert.equal(isCommandText(c.slice(0, 80), c), true, "cut at 80");
  assert.equal(isCommandText(c.slice(0, 60) + "…", c), true, "cut with an ellipsis");
  assert.equal(isCommandText("npm test", "npm test"), true);
  assert.equal(isCommandText("npm test in roundhouse", "npm test"), false, "the command and more is a description");
  assert.equal(isCommandText("GH_TOKEN=abc123secret gh run list", "GH_TOKEN=abc123secret gh run list --limit 3"), true);
  assert.equal(isCommandText("GH_TOKEN=••• gh run list", "GH_TOKEN=abc123secret gh run list"), true, "its masked text");
  assert.equal(isCommandText("Run the tests", "npm test"), false);
  assert.equal(isCommandText("npm", "npm test"), false, "a short start is a word, not the command");
  assert.equal(isCommandText("", "npm test"), false);
  assert.equal(isCommandText("make the iPad build", "make"), false, "a short command starting a sentence is not it");
  assert.equal(isCommandText("Commit and ship the follow-up", "for r in a b; do git commit; done"), false);
});

test("job command: secrets masked, one pattern at a time; the secret never survives", () => {
  const cases = [
    ["GH_TOKEN=s3cr3tvalue gh run list", "s3cr3tvalue", "GH_TOKEN=••• gh run list"],
    ["export API_KEY='abc def' && x", "abc def"],
    ["mycli --token abc123zz run", "abc123zz", "mycli --token ••• run"],
    ["mycli --password=hunter2", "hunter2"],
    ["curl -H 'Authorization: Bearer abc.def.ghi' https://x", "abc.def.ghi"],
    ["curl -u user:pw123 https://x", "pw123"],
    ["curl -d 'pass=pw456' https://x", "pw456"],
    ["git clone https://user:pw789@github.com/x/y", "pw789"],
    ["curl 'https://x/a?access_token=tok999&b=1'", "tok999"],
    ["echo ghp_ABCDEFGHIJKLMNOPQRSTUVWX", "ghp_ABCDEFGHIJKLMNOPQRSTUVWX"],
    ["echo glpat-abcdefghijklmnop", "glpat-abcdefghijklmnop"],
    ["echo sk-ant-abcdefghijk", "sk-ant-abcdefghijk"],
    ["echo AKIAABCDEFGHIJKLMNOP", "AKIAABCDEFGHIJKLMNOP"],
    ["echo eyJhbGciOiJIUzI1NiJ9.e30.x", "eyJhbGciOiJIUzI1NiJ9"],
    ["echo 0123456789abcdef0123456789abcdef", "0123456789abcdef0123456789abcdef"],
    ["echo QWxhZGRpbjpvcGVuIHNlc2FtZQ1234567890abcdefgh", "QWxhZGRpbjpvcGVuIHNlc2FtZQ1234567890abcdefgh"],
    // the code review's leaks: glued and clustered short flags, quoting, conninfo and JSON bodies
    ["mysql -u root -pS3cretPass db", "S3cretPass"], ["sshpass -p hunter2 ssh host", "hunter2"],
    ["psql \"host=x password=hunter2 dbname=y\"", "hunter2"],
    ["GH_TOKEN=$(cat secretfile) gh run watch", "secretfile"], ["GH_TOKEN=\"a\\\"b secretrest\" gh api", "secretrest"],
    ["curl -uadmin:hunter2 https://x", "admin:hunter2"], ["curl -sd 'password=hunter2' https://x", "hunter2"],
    ["curl -su admin:hunter2 https://x", "hunter2"], ["curl -X POST -d '{\"password\":\"hunter2\"}' https://x", "hunter2"],
    ["git clone https://tokenonly@github.com/x", "tokenonly"],
  ];
  for (const [c, secret, want] of cases) {
    const got = jobCommand(c);
    assert.equal(got.includes(secret), false, c + " -> " + got);
    assert.ok(got.includes("•••"), c);
    if (want) assert.equal(got, want);
  }
  assert.equal(jobCommand("git push -u origin main"), "git push -u origin main", "-u is masked for an HTTP client only");
  assert.equal(jobCommand("gh run watch 123 --exit-status"), "gh run watch 123 --exit-status");
  assert.equal(jobCommand("ls /Users/me/dev/me/roundhouse-wt/workfilter/board"), "ls /Users/me/dev/me/roundhouse-wt/workfilter/board", "a long path is not a secret");
});

test("job command: the first line only (a continued line joined), at most 300 characters, control characters gone", () => {
  assert.equal(jobCommand("cat <<EOF > x\nsecret body\nEOF"), "cat <<EOF > x …");
  assert.equal(jobCommand("npm \\\n  test"), "npm test");
  const long = jobCommand("echo " + "word ".repeat(100));
  assert.equal(long.length, 300);
  assert.ok(long.endsWith("…"));
  assert.equal(jobCommand("a\u0007b"), "a b");
  assert.equal(jobCommand(""), "");
  assert.equal(jobCommand(undefined), "");
});

// 2026-12-11, a second Mac's Work lane: "Waiting for bv0nwbnyq.output" (twice) and "Background command". The real
// commands, from that bridge's agents.json (paths as they were); a task output file or a random id never names a label.
test("job labels: the screenshot's three jobs", async () => {
  const {isBadLabel, namelessFile, NO_COMMAND_LABEL} = await import("../tools/job-label.mjs");
  const T = "/private/tmp/claude-501/-Users-me-dev-acme-service-service-api/11b9082b-9301-4307-a4dc-cdc5c1d3a4a5/tasks";
  const cases = [
    // bv0nwbnyq ("Background command"): a for loop polling the MR's pipeline through glab api, the program inside $(...)
    ["P=projects/acme%2Fservice%2Fservice-api; cd /Users/me/dev/acme/service/field-roles; for i in $(seq 1 30); do r=$(glab api --hostname gitlab.example.com \"$P/merge_requests/69\" | python3 -c \"import sys,json;d=json.load(sys.stdin);p=d['head_pipeline'] or {};print(p.get('status',''),d['sha'][:8])\"); echo \"$r\"; case \"$r\" in success*|failed*|canceled*) break;; esac; sleep 60; done", "Waiting for GitLab CI (service)"],
    // b4mqb8ywz, ba1upujua ("Waiting for bv0nwbnyq.output"): waits on that job's output file
    ["until tail -1 " + T + "/bv0nwbnyq.output | grep -qE \"(success|failed|canceled) adada9a1\"; do sleep 20; done; rtk read " + T + "/bv0nwbnyq.output", "Waiting for another job"],
    ["until tail -1 " + T + "/bv0nwbnyq.output | grep -qE \"(success|failed|canceled) adada9a1\"; do sleep 15; done; echo done", "Waiting for another job"],
    ["until [ -s " + T + "/bv0nwbnyq.output ]; do sleep 5; done", "Waiting for another job"],
    // other files with no meaningful name
    ["until [ -s /private/tmp/x/a8f3k2m9q1.txt ]; do sleep 5; done", "Waiting for a file"],
    ["until grep -q ALL /var/folders/s1/T/tmp.x/out.log; do sleep 5; done", "Waiting for a file"],
    // meaningful names still name the wait
    ["until grep -q ALL /Users/x/dev/o/repo/proof.log; do sleep 5; done", "Waiting for proof.log (repo)"],
    ["until grep -q ok /private/tmp/s/uitest.log; do sleep 5; done", "Waiting for UI tests"],
  ];
  for (const [c, want] of cases) assert.equal(jobLabel(c), want, c);
  // the bridge's copy (first line, masked, 300 characters) still names the waits; the cut glab loop says at least its program
  assert.equal(jobLabel(jobCommand(cases[1][0])), "Waiting for another job");
  assert.notEqual(jobLabel(jobCommand(cases[0][0])), "");
  for (const l of ["Background command", "Waiting for bv0nwbnyq.output", "Waiting for x9k2m4p7q1.json (repo)"]) assert.equal(isBadLabel(l), true, l);
  for (const l of ["Waiting for proof.log", "Waiting for GitLab CI", "Running tests", NO_COMMAND_LABEL, "Waiting for phase2.log", "Waiting for release2024.txt"]) assert.equal(isBadLabel(l), false, l);
  assert.equal(namelessFile(T + "/b4mqb8ywz.output"), true);
});

test("timerSeconds: a bare sleep (optionally followed by an echo) is a timer; anything else is not (to-do #994)", async () => {
  const {timerSeconds} = await import("../tools/job-label.mjs");
  assert.equal(timerSeconds("sleep 1700; echo waited"), 1700);
  assert.equal(timerSeconds("sleep 1500"), 1500);
  assert.equal(timerSeconds("sleep 25m && echo done"), 1500);
  assert.equal(timerSeconds("sleep 90"), 90);
  for (const c of ["", "sleep", "sleep abc", "sleep 5; npm test", "sleep 30 && gh run view 5", "while :; do sleep 5; done", "sleep 5 | cat", "sleep 5; echo $(rm x)", "echo hi", "sleep 999999999"]) assert.equal(timerSeconds(c), 0, c);
});
