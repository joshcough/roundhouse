// tools/job-label.mjs: a background job's plain label and its command, made safe to show (the Work lane, the user
// 2026-12-11: "a Run gh service ... there's no extra information about it"). Used by the hook (the only place that sees
// the command) and again by the bridge on receipt. No imports: the hook loads it on every tool call.
//   jobLabel(command)  what the job does, plainly, and where: "Running tests (roundhouse · cistop)", "Waiting for UI
//                      tests", "Committing in 4 repos". Compound commands are cut into steps and cd / echo / tail / sleep
//                      housekeeping skipped; scripts are known by name (uitest.sh: "Running UI tests"); loops that poll
//                      are waits; else "Running <script or program> [<sub>]"
//   isCommandText(description, command) a "description" that is only the command's text, so not one
//   jobCommand(command) the command's first line, secrets masked (•••), at most 300 characters; "" for none
// Review R5 still holds for labels: a label never carries an argument that could be a token, only a script's file name
// and the folder names of the place, each a plain word that jobCommand would not mask. The command is only
// shown in a row's opened details, masked: best effort, the same risk class as the output lines already served.

const MASK = "•••";
const FILLER = /^(?:cd|pushd|export|env|sudo|time|nohup|exec|command|builtin|timeout|gtimeout|watch|caffeinate|then|do|else|if|while|until|!|\(|\{)$/;
const ASSIGN = /^[A-Za-z_][A-Za-z0-9_]*=/;
const base = w => String(w || "").replace(/^["']|["']$/g, "").split("/").pop();
// the words of one segment, after the filler (cd x, VAR=1, sudo, a loop keyword) is dropped
// (and a filler's own flags: sudo -u root, env -i, time -p); a "program" that is still a flag gives no words at all
function words(seg) {
  const w = seg.trim().split(/\s+/).filter(Boolean);
  let i = 0, after = false;
  while (i < w.length) {
    if (/^(?:cd|pushd)$/.test(w[i])) { i += 2; after = false; continue; }
    if (FILLER.test(w[i]) || ASSIGN.test(w[i])) { after = after || FILLER.test(w[i]); i++; continue; }
    if (after && /^-/.test(w[i])) { i += /^-[ugCDpTrhnsk]$|^--(?:user|group|chdir|prompt|close-from|host|other-user|interval|signal|kill-after)$/.test(w[i]) ? 2 : 1; continue; } // sudo -u root: the flag's value too
    if (after && /^\d+(?:\.\d+)?[smhd]?$/.test(w[i]) && /^(?:timeout|gtimeout)$/.test(w[i - 1] || "")) { i++; continue; } // timeout 600 npm test
    break;
  }
  return /^-/.test(w[i] || "") ? [] : w.slice(i);
}
// a port: --port N, -p N, port=N, localhost:N, else a last word of 4-5 digits (dev.mjs 24555); never a flag's value
const portOf = s => { const m = /(?:--port[= ]|\s-p\s?|\bport[= ]|\b(?:localhost|127\.0\.0\.1|0\.0\.0\.0):)(\d{2,5})\b/i.exec(s) || /\s(?!-)\S+\s(\d{4,5})\s*$/.exec(s); return m ? " on port " + m[1] : ""; };
// the programs whose second word is a sub-command (git push, gh api, docker compose), never an argument: only these
// put it in a fallback label
const SUBS = /^(?:git|gh|glab|docker|podman|kubectl|helm|cargo|npm|yarn|pnpm|bun|deno|brew|spago|swift|go|just|xcrun|terraform|gcloud|fly|flyctl|heroku|pip|pip3|uv|poetry|launchctl|systemctl|rustup|nvm|asdf|mise|bundle|rails|rake|mix|dotnet|az|aws|wrangler|vercel|netlify|supabase|firebase|stripe|tailscale|ollama|claude)$/;
const RUNNERS = /^(?:npm|yarn|pnpm|bun)$/;
// one segment's label from the known commands, else "" (w: its words, s: its text)
function known(w, s) {
  const p = base(w[0]), a = w[1] || "", b = w[2] || "";
  if (!p) return "";
  if (p === "gh") {
    if (a === "run" && b === "watch") return "Waiting for GitHub CI";
    if (a === "pr" && b === "checks" && /--watch\b/.test(s)) return "Waiting for GitHub CI";
    if ((a === "run" && /^(?:list|view)$/.test(b)) || (a === "pr" && /^(?:checks|status)$/.test(b))) return "Checking GitHub CI";
    return "";
  }
  if (p === "glab" && a === "ci") return "Waiting for GitLab CI";
  if (RUNNERS.test(p)) {
    const t = a === "run" ? b : a;
    if (/^test/.test(t)) return "Running tests";
    if (/^build/.test(t)) return "Building";
    if (/^lint/.test(t)) return "Linting";
    if (/^(?:install|ci|i|add)$/.test(t)) return "Installing packages";
    if (/^(?:dev|serve|start|preview)$/.test(t)) return "Dev server" + portOf(s);
    if (p !== "npm" || a === "run") return "";
  }
  if (p === "npx" || p === "bunx") {
    if (/^(?:vitest|jest|playwright|mocha|ava)$/.test(a)) return "Running tests";
    if (/^(?:tsc|vite)$/.test(a)) return a === "vite" && b !== "build" ? "Dev server" + portOf(s) : "Building";
    if (/^(?:eslint|prettier|purs-tidy)$/.test(a)) return "Linting";
  }
  if (p === "node" && a === "--test") return "Running tests";
  if (/^(?:pytest|vitest|jest|mocha)$/.test(p) || /(?:^|[-_])tests?\.sh$/.test(p)) return "Running tests";
  if (/^(?:cargo|go|swift|spago|just|make|dotnet|mix|gradle|\.\/gradlew|mvn)$/.test(p) && /^test/.test(a)) return "Running tests";
  if (p === "xcodebuild") return /\btest\b/.test(s) ? "Running tests" : "Building";
  if (p === "spago" && /^(?:build|bundle)$/.test(a)) return "Building";
  if (/^(?:cargo|swift|go|dotnet|just)$/.test(p) && a === "build") return "Building";
  if ((p === "make" && (!a || /^-|^(?:all|build|release|debug)$/.test(a))) || p === "tsc" || (p === "vite" && a === "build")) return "Building";
  if (/^(?:spago|pip|pip3|brew|apt|apt-get|gem|bundle|pod)$/.test(p) && a === "install") return "Installing packages";
  if (/^(?:eslint|purs-tidy|prettier|swiftlint)$/.test(p)) return "Linting";
  if (p === "vite" || /(?:^|[-_])dev\.mjs$/.test(base(a)) || /^server\.(?:mjs|js|py)$/.test(base(a)) || /\bhttp\.server\b/.test(s)) return "Dev server" + portOf(s);
  if (p === "tail" && /^-[a-zA-Z]*[fF]/.test(a)) return "Watching a log";
  if (/^(?:fswatch|nodemon|watchman)$/.test(p) || /--watch\b/.test(s)) return "Watching for changes";
  if (p === "git" && a === "push") return "Pushing to git";
  if (p === "git" && /^(?:fetch|pull|clone)$/.test(a)) return "Fetching from git";
  if (p === "curl" || p === "wget") return "Fetching a URL";
  return "";
}
// The command is read like a small shell script: quoted strings, $(...) and backticks are hidden first (their insides
// are never a program, only looked at on purpose), heredoc bodies and redirections dropped, then it is cut into steps
// at && || ; | & and newlines, with for / while / until loops kept as one unit each.
// The end (exclusive) of the quoted string or $(...) that starts at i: a small scanner, so a $(...) holding quotes and
// parentheses of its own (python3 -c "print(p.get('x'))") is one piece. Unclosed: the end of the text. Linear.
function pieceEnd(t, i) {
  const c = t[i];
  if (c === "'" || c === "`") { const j = t.indexOf(c, i + 1); return j < 0 ? t.length : j + 1; }
  if (c === '"') {
    for (let j = i + 1; j < t.length; j++) {
      if (t[j] === "\\") { j++; continue; }
      if (t[j] === '"') return j + 1;
      if (t[j] === "$" && t[j + 1] === "(") j = pieceEnd(t, j) - 1;
    }
    return t.length;
  }
  let depth = 0; // $( … )
  for (let j = i + 1; j < t.length; j++) {
    const d = t[j];
    if (d === "\\") { j++; continue; }
    if (d === "'" || d === '"' || d === "`") { j = pieceEnd(t, j) - 1; continue; }
    if (d === "(") depth++;
    else if (d === ")" && --depth === 0) return j + 1;
  }
  return t.length;
}
function hideAll(src, q) {
  let out = "", i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "'" || c === '"' || c === "`" || (c === "$" && src[i + 1] === "(")) {
      const e = pieceEnd(src, i);
      q.push(src.slice(i, e)); out += "\u0001" + (q.length - 1) + "\u0002"; i = e;
    } else { out += c; i++; }
  }
  return out;
}
const HID = /\u0001(\d+)\u0002/;
const hidden = w => HID.test(w || "");
const unhideWith = q => s => String(s || "").replace(new RegExp(HID.source, "g"), (m, i) => q[+i] == null ? "" : q[+i]);
const unquote = s => String(s || "").replace(/^\$\(([\s\S]*?)\)?$/, "$1").replace(/^(['"`])([\s\S]*?)\1?$/, "$2");
// heredoc bodies are data, never steps: the lines after `<<EOF` up to the EOF line go
function dropHeredocs(c) {
  const lines = c.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    out.push(lines[i]);
    const m = /(?<!<)<<-?(?!<)\s*['"]?([A-Za-z_]\w*)['"]?/.exec(lines[i]);
    if (m) { while (i + 1 < lines.length && lines[i + 1].trim() !== m[1]) i++; i++; }
  }
  return out.join("\n");
}
const dropRedirects = t => t
  .replace(/\d*>&\d*-?/g, " ").replace(/&>>?\s*[^\s;&|()]+/g, " ").replace(/<<-?\s*[^\s;&|()]+/g, " ")
  .replace(/\d*>>?\|?\s*[^\s;&|()]+/g, " ").replace(/<(?!\()\s*[^\s;&|()]+/g, " ");

// housekeeping: steps that never name a job (cd, echo, tail, grep on a log, sleep, git add ...)
const CI_API = /pipelines?\b|head_pipeline|check[-_]runs|\/checks\b|\/statuses\b|actions\/runs|\/jobs\b/;
const HOUSE = /^(?:case|esac|break|continue|cd|pushd|popd|export|unset|set|source|\.|echo|printf|sleep|tail|head|ls|mkdir|rm|rmdir|cp|mv|cat|grep|egrep|fgrep|rg|wc|sort|uniq|cut|tr|sed|awk|date|true|false|:|test|\[|\[\[|which|type|pgrep|pkill|kill|stat|touch|comm|tee|find|jq|osascript|say|wait|read|exit|return|local|trap|shift|basename|dirname|realpath|readlink|chmod|ln|diff|less|more|clear|du|df|ps|lsof|open|pbcopy|pbpaste|seq|yes|tput|column|nl|paste|xxd|od|md5|shasum|base64)$/;
const GIT_HOUSE = /^(?:add|status|diff|log|show|rev-parse|branch|checkout|switch|stash|config|remote|worktree|ls-files|reset|tag)$/;
const PREP = /^(?:Installing packages|Fetching from git)$/;
const LANG = {node: "Node", python: "Python", python3: "Python", ruby: "Ruby", perl: "Perl", bash: "shell", sh: "shell", zsh: "shell", deno: "Deno", bun: "Bun", tsx: "TypeScript", "ts-node": "TypeScript"};
// a script's job from its name (tools/uitest.sh, build-ipad.sh, testflight.sh); else "Running <name>"
const SCRIPTS = [
  [/ui[-_]?tests?|uitest/, "Running UI tests"], [/unit[-_]?tests?|unittest/, "Running unit tests"],
  [/(?:^|[-_])tests?(?:$|[-_])|^run[-_]?tests/, "Running tests"], [/testflight/, "Uploading to TestFlight"],
  [/(?:^|[-_])(?:build|archive)/, "Building"], [/deploy/, "Deploying"], [/release/, "Releasing"], [/(?:^|[-_])install/, "Installing"],
  [/lint/, "Linting"], [/(?:^|[-_])ship/, "Shipping"], [/bench/, "Benchmarking"], [/screenshot|(?:^|[-_])shots/, "Taking screenshots"],
  [/migrat/, "Migrating"], [/backup/, "Backing up"], [/upload/, "Uploading"],
];
// A file whose name says nothing (2026-12-11: "Waiting for bv0nwbnyq.output"): a Claude Code task's output file
// (<tmp>/claude-<uid>/<project>/<session>/tasks/<id>.output), anything under a tasks/ or temp folder, any *.output, and a
// stem that looks like a random id (8+ letters and digits interleaved, no separator). Its name is never put in a label.
export const taskOutputOf = f => (/\/tasks\/([\w-]{1,64})\.output$/.exec(String(f || "")) || [])[1] || "";
const RANDOM_STEM = /^(?=[a-z0-9]*[a-z]\d)(?=[a-z0-9]*\d[a-z])[a-z0-9]{8,}$/i; // letters and digits interleaved (bv0nwbnyq), never release2024
export function namelessFile(f) {
  f = String(f || "");
  const name = base(f), stem = name.replace(/\.[^.]*$/, "");
  return /\.output$/.test(name) || /(?:^|\/)tasks\//.test(f) || /^(?:\/private)?\/(?:tmp|var)\//.test(f) || /^\/var\/folders\//.test(f) || /scratchpad|\$TMPDIR|\/T\//.test(f) || RANDOM_STEM.test(stem);
}
// what a wait loop waits for, from the file it watches, else its pattern
const WAITS = [[/ui[ _-]?tests?\b|uitest/i, "UI tests"], [/unit[ _-]?tests?\b|unittest/i, "unit tests"], [/\btests?\b/i, "tests"],
  [/\bbuild\b/i, "the build"], [/deploy/i, "the deploy"], [/\breview\b/i, "a review"], [/\bci\b/i, "CI"]];
const SAFE_WORD = /^[\w][\w.-]{0,39}$/;
const safe = x => SAFE_WORD.test(x) && !/^(?:sk|glpat|xox[a-z]|ghp|gho|ghs|github_pat)[-_]/i.test(x) && jobCommand(x) === x;

function scriptLabel(path) {
  const name = base(path);
  if (!safe(name)) return null;
  const stem = name.toLowerCase().replace(/\.[a-z0-9]{1,5}$/, "");
  for (const [re, label] of SCRIPTS) if (re.test(stem)) return {label, rank: 2};
  return {label: "Running " + name, rank: 1};
}

// one step's meaning, {label, rank} (0 a prelude like npm ci, 1 a weak guess, 2 a known job), or null for housekeeping
function meaning(w, s, ctx) {
  if (!w.length) return null;
  let p = base(w[0]);
  if (hidden(w[0])) { // $(which node) x.mjs
    const m = /^(?:which|command\s+-v)\s+([\w.-]+)\s*$/.exec(unquote(ctx.unhide(w[0])));
    if (!m) return null;
    p = m[1]; w = [p, ...w.slice(1)]; s = w.join(" ");
  }
  if (/^\$/.test(w[0]) || /^\d+$/.test(p)) return null; // $SOME_BIN or a number: never a name to show
  if (p === "git" && w[1] === "-C") { w = [w[0], ...w.slice(3)]; s = w.join(" "); } // git -C /x push
  if (p === "•••") return meaning(w.slice(1), w.slice(1).join(" "), ctx); // a masked env assignment (the bridge's copy)
  if (p === "xargs") { // xargs -P 6 -I{} sh -c '...': the command it runs
    let i = 1;
    while (i < w.length && /^-/.test(w[i])) i += /^-[PInLdsEa]$/.test(w[i]) ? 2 : 1;
    return meaning(w.slice(i), w.slice(i).join(" "), ctx);
  }
  if (/^(?:sh|bash|zsh)$/.test(p) && w[1] === "-c" && hidden(w[2]) && ctx.depth < 2) {
    const inner = analyse(unquote(ctx.unhide(w[2])), ctx.depth + 1);
    return inner.best ? {label: inner.best.label, rank: inner.best.rank} : null;
  }
  if ((p === "npx" || p === "bunx") && w[1] && !/^-/.test(w[1])) { const k = known(w.slice(1), s); if (k) return {label: k, rank: 2}; }
  const k = known(w, s);
  if (k) return {label: k, rank: PREP.test(k) ? 0 : 2};
  if ((p === "gh" || p === "glab") && w[1] === "api" && CI_API.test(ctx.full)) return {label: "Checking " + (p === "gh" ? "GitHub" : "GitLab") + " CI", rank: 2}; // the call or its reader names a pipeline or checks
  if (p === "git" && w[1] === "commit") return {label: "Committing", rank: 2};
  if (p === "gh" && w[1] === "pr" && w[2] === "create") return {label: "Opening a PR", rank: 2};
  if (p === "gh" && w[1] === "pr" && w[2] === "merge") return {label: "Merging a PR", rank: 2};
  if (HOUSE.test(p) || (p === "git" && GIT_HOUSE.test(w[1] || ""))) return null;
  if (LANG[p]) {
    const a = w[1];
    if (a === "-m" && /^[\w.]+$/.test(w[2] || "")) { const x = meaning(w.slice(2), s, ctx); if (x) return x; } // python3 -m pytest
    if (!a || a === "-" || a === "-c" || a === "-e" || hidden(a)) return {label: "Running a " + LANG[p] + " script", rank: 1};
    if (!/^-/.test(a)) return scriptLabel(a) || {label: "Running a " + LANG[p] + " script", rank: 1};
  }
  if (/\//.test(w[0]) || /\.(?:sh|zsh|bash|mjs|cjs|js|ts|py|rb|pl|swift)$/.test(p)) { const x = scriptLabel(w[0]); if (x) return x; }
  const n = p.replace(/[^\w.-]/g, "").slice(0, 40);
  if (!n || !safe(n)) return null;
  if (!SUBS.test(n)) { const x = scriptLabel(n); if (x && x.rank === 2) return x; }
  const sub = RUNNERS.test(n) && w[1] === "run" ? w[2] : w[1];
  const plain = SUBS.test(n) && /^[a-z][a-z-]{1,15}$/.test(sub || "") && safe(sub); // a word, not a token
  return {label: "Running " + n + (plain ? " " + sub : ""), rank: 1};
}

// a short "where" from a cd target or a watched file: roundhouse-wt/cistop is "roundhouse · cistop", wt/x or
// .claude/worktrees/x is "x", ~/dev/<owner>/<repo>/... is "<repo>"; temp folders and relative paths say nothing
function placeOf(p) {
  p = String(p || "");
  if (!/^(?:\/|~)/.test(p) || /^(?:\/private)?\/(?:tmp|var)\//.test(p) || /scratchpad|\$/.test(p)) return "";
  const parts = p.split("/").filter(Boolean);
  let out = [], i = parts.findIndex((x, j) => /.-wt$/.test(x) && parts[j + 1]);
  if (i >= 0) out = [parts[i].slice(0, -3), parts[i + 1]];
  else if ((i = parts.findIndex((x, j) => (x === "wt" || x === "worktrees") && parts[j + 1])) >= 0) out = [parts[i + 1]];
  else if ((i = parts.lastIndexOf("dev")) >= 0) out = parts[i + 2] ? [parts[i + 2]] : [];
  else if (parts.length > 2) out = [parts[parts.length - 1]];
  return out.length && out.every(safe) ? out.join(" · ") : "";
}

// a for loop's count: "on 4 PRs" (owner/repo/12 style items), "in 4 repos" (the body cds into or -R's the loop
// variable), "3 times" (1 2 3), else "for 5 items"; nothing when the list is not plain words
function countOf(loop, cmds) {
  const it = loop.items;
  if (!it || !it.length || it.some(x => /[\u0001*?$`{]/.test(x))) return "";
  const n = it.length, s = n === 1 ? "" : "s", v = String(loop.v || "").replace(/\W/g, "");
  if (it.every(x => /^[\w.-]+\/\d+$/.test(x))) return " on " + n + " PR" + s;
  const usesVar = v && cmds.some(c => (/^(?:cd|pushd)$/.test(c.w[0]) || /\s(?:-R|--repo)\s/.test(" " + c.s + " ")) && new RegExp("\\$\\{?" + v + "\\b").test(c.s));
  if (usesVar || /^(?:r|repo|repos|d|dir)$/.test(v)) return " in " + n + " repo" + s;
  if (it.every(x => /^\d+$/.test(x))) return n === 1 ? "" : " " + n + " times";
  return " for " + n + " item" + s;
}

// a while / until loop is a wait: on GitHub CI, on a file (named by what it holds), on a server, else just polling
function waitOf(cmds, ctx) {
  for (const c of cmds) { const k = c.inner ? c.inner.label : known(c.words, c.s); if (/GitHub CI|GitLab CI/.test(k)) return {label: k.replace("Checking", "Waiting for"), rank: 2}; }
  const cond = cmds.filter(c => c.cond), text = cond.map(c => ctx.expand(ctx.unhide(c.s))).join(" ");
  const files = cond.filter(c => !/^(?:curl|wget|nc|http|xh)$/.test(base(c.words[0]))).flatMap(c => c.w.map(x => unquote(ctx.expand(unquote(ctx.unhide(x))))))
    .filter(x => /^(?:\/|~\/|\.\/)\S*\/[^\s/]+\.\w{1,6}$/.test(x)); // a path word only: never a header, a URL or a pattern
  const file = files[0] || "", nameless = !!file && namelessFile(file), name = base(file).replace(/^\d{4}-\d{2}-\d{2}-/, "");
  const where = placeOf(file);
  if (!nameless || !/\.output$/.test(name)) for (const [re, what] of WAITS) if (re.test(name)) return {label: "Waiting for " + what, rank: 2, where};
  if (name && !nameless && safe(name)) return {label: "Waiting for " + name, rank: 2, where};
  const words = files.reduce((t, f) => t.split(f).join(" "), text); // the pattern, never the path's own words
  for (const [re, what] of WAITS) if (re.test(words)) return {label: "Waiting for " + what, rank: 2, where};
  if (taskOutputOf(file)) return {label: "Waiting for another job", rank: 2};
  if (nameless) return {label: "Waiting for a file", rank: 2};
  if (cond.some(c => /^(?:curl|wget|nc)$/.test(base(c.w[0])))) return {label: "Waiting for a server", rank: 2};
  // never a bare "Polling until done" (2026-12-12): name the condition by its first few safe words
  const said = cond.flatMap(c => c.w.map(x => unquote(ctx.expand(unquote(ctx.unhide(x)))))).filter(x => !/^[-!\[]/.test(x) && !/[=$`\/~]/.test(x) && safe(x)).slice(0, 3).join(" ");
  return {label: said ? "Waiting until " + said : "Waiting in a loop (no description)", rank: 1};
}

function analyse(command, depth) {
  const src = dropHeredocs(String(command == null ? "" : command).slice(0, 4000).replace(/\s*\\\r?\n\s*/g, " ")).replace(/(^|\n)\s*#[^\n]*/g, "$1"); // the hook runs this on every tool call: bounded work
  const q = [], t = hideAll(src, q);
  const vars = {}, ctx = {depth, full: unhideWith(q)(t), unhide: unhideWith(q), expand: s => String(s).replace(/\$\{?([A-Za-z_]\w*)\}?/g, (m, v) => v === "HOME" ? "~" : vars[v] != null ? vars[v] : m)};
  const segs = dropRedirects(t).split(/&&|\|\||[;|\n&]/).map(s => s.replace(/^[\s(){}]+|[\s(){}]+$/g, "")).filter(Boolean);
  const cmds = [], stack = [];
  for (const seg of segs) {
    let w = seg.split(/\s+/).filter(Boolean);
    while (w.length) {
      const k = w[0], top = stack[stack.length - 1];
      if (k === "for") { stack.push({kind: "for", v: w[1], items: w[2] === "in" ? w.slice(3) : null, parent: top}); w = []; break; }
      if (k === "while" || k === "until") { stack.push({kind: "wait", cond: true, parent: top}); w = w.slice(1); continue; }
      if (k === "do") { if (top) top.cond = false; w = w.slice(1); continue; }
      if (k === "done") { stack.pop(); w = w.slice(1); continue; }
      if (/^(?:if|elif|then|else|fi|[(){}])$/.test(k)) { w = w.slice(1); continue; }
      break;
    }
    if (!w.length) continue;
    const loop = stack[stack.length - 1] || null;
    if (!loop && w.every(x => ASSIGN.test(x))) for (const a of w) { const i = a.indexOf("="); vars[a.slice(0, i)] = unquote(ctx.unhide(a.slice(i + 1))); }
    const s = w.join(" ");
    // r=$(glab api … | python3 …): the command inside an assignment's $(...) is a step too (one level down)
    let inner = null;
    if (depth < 2 && w.every(x => ASSIGN.test(x))) for (const a of w) {
      const v = a.slice(a.indexOf("=") + 1);
      if (!hidden(v)) continue;
      const raw = ctx.unhide(v);
      if (!/^\$\(/.test(raw)) continue;
      const r = analyse(unquote(raw), depth + 1);
      if (r.best && (!inner || r.best.rank > inner.rank)) inner = r.best;
    }
    cmds.push({w, s, words: words(s), loop, cond: !!(loop && loop.cond), ...(inner ? {inner} : {})});
  }
  const outer = l => { while (l && l.parent) l = l.parent; return l; };
  // the units: a top-level step, or a whole top-level loop
  const units = [], done = new Set();
  for (const c of cmds) {
    const L = outer(c.loop);
    if (!L) { const m = c.inner || meaning(c.words, c.s, ctx); if (m) units.push(m); continue; }
    if (done.has(L)) continue;
    done.add(L);
    const group = cmds.filter(x => outer(x.loop) === L);
    if (L.kind === "wait") { units.push(waitOf(group, ctx)); continue; }
    const inner = group.filter(x => !x.cond).map(x => x.loop && x.loop.kind === "wait" ? null : x.inner || meaning(x.words, x.s, ctx)).filter(Boolean);
    const waits = group.some(x => x.loop && x.loop.kind === "wait") ? [waitOf(group.filter(x => x.loop && x.loop.kind === "wait"), ctx)] : [];
    let best = pick([...inner, ...waits]);
    // a for loop that checks CI and sleeps between checks (for i in $(seq 1 30); do …glab api…; sleep 60; done) is a wait
    if (best && /^Checking (?:GitHub|GitLab) CI$/.test(best.label) && group.some(x => base(x.words[0]) === "sleep")) best = {label: best.label.replace("Checking", "Waiting for"), rank: best.rank};
    if (best) units.push({label: best.label + countOf(L, group), rank: best.rank});
  }
  let best = pick(units);
  if (!best) {
    const sl = cmds.find(c => !c.loop && base(c.words[0]) === "sleep");
    const rest = cmds.filter(c => c.words.length && !/^(?:sleep|cd|pushd)$/.test(base(c.words[0])));
    if (rest.length) { const n = base(rest[0].words[0]).replace(/[^\w.-]/g, "").slice(0, 40); if (n && safe(n) && !/^\$|^\d+$/.test(rest[0].words[0]) && !hidden(rest[0].words[0])) best = {label: "Running " + n, rank: 0}; }
    else if (sl) { const n = /^\d+$/.test(sl.words[1] || "") ? +sl.words[1] : 0; best = {label: "Waiting" + (!n ? "" : n < 120 ? " " + n + " s" : " " + Math.round(n / 60) + " min"), rank: 0}; }
  }
  // where: the first top-level cd, else the watched file's folder
  const cd = cmds.find(c => !c.loop && /^(?:cd|pushd)$/.test(c.w[0]) && c.w[1]);
  const where = cd ? placeOf(unquote(ctx.expand(unquote(ctx.unhide(cd.w[1]))))) : (units.find(u => u.where) || {}).where || "";
  return {best, where};
}
// the best unit: the highest rank, the first of those; several kinds of tests ("unit", "UI") are named together
function pick(units) {
  if (!units.length) return null;
  const top = Math.max(...units.map(u => u.rank)), best = units.filter(u => u.rank === top);
  const kinds = [...new Set(best.map(u => (/^Running (\w+) tests$/.exec(u.label) || [])[1]).filter(Boolean))];
  if (kinds.length > 1 && best.every(u => /^Running \w+ tests$/.test(u.label))) return {label: "Running " + kinds.join(" and ") + " tests", rank: top};
  return best[0];
}

// A job that is only a timer: `sleep 1700`, `sleep 25m; echo waited`, `sleep 90 && echo done`. Its length in seconds, or 0 for
// any other command (a loop, a pipeline, anything after the sleep that is not a plain echo/printf). Display only.
const TIMER = /^\s*sleep\s+(\d{1,7}(?:\.\d{1,3})?)([smhd]?)\s*(?:(?:;|&&|\|\|)\s*(?:echo|printf)\b[^;&|`$()<>]*)?;?\s*$/;
export function timerSeconds(command) {
  const m = TIMER.exec(String(command == null ? "" : command).slice(0, 4000));
  if (!m) return 0;
  const n = +m[1] * ({s: 1, m: 60, h: 3600, d: 86400}[m[2] || "s"]);
  return n > 0 && n <= 86400 ? n : 0;
}

export function jobLabel(command) {
  const {best, where} = analyse(command, 0);
  if (!best) return "";
  const full = best.label + (where ? " (" + where + ")" : "");
  return full.length <= 80 ? full : best.label.slice(0, 80);
}

// a "description" that is only the command's text (Claude Code lists a task with no description by its command): not
// a description at all, so the job gets a made-up label instead. Equal, or a cut-short start of it (12+ characters).
const flat = s => String(s == null ? "" : s).replace(/\s+/g, " ").trim().replace(/\s*(?:…|\.\.\.)$/, "");
export function isCommandText(description, command) {
  const d = flat(description);
  if (!d) return false;
  const ds = [d, flat(jobCommand(description))]; // masked too: an old label with a secret in it matches its masked command
  return [command, jobCommand(command)].map(flat).some(c => c && ds.some(d => d === c || (c.startsWith(d) && d.length >= Math.min(c.length, 12))));
}
// one shell word's value: quoted parts, $(...), and plain characters, glued together
const VALUE = "(?:'[^']*'?|\"(?:[^\"\\\\]|\\\\.)*\"?|\\$\\([^)]*\\)?|`[^`]*`?|\\\\.|[^\\s'\"`;&|\\\\])+";
const SECRET_KEY = String.raw`(?:password|passwd|pwd|pass|secret|token|api[_-]?key|apikey|access[_-]?key|auth|credentials?|client[_-]?secret)`;
const SECRET_NAME = /^(?:[A-Za-z0-9_]*(?:TOKEN|SECRET|KEY|PASS|PWD|AUTH|CRED|COOKIE|SESSION)[A-Za-z0-9_]*|(?:[A-Za-z0-9_]*_)?PAT(?:_[A-Za-z0-9_]*)?)=/i;
export function jobCommand(command) {
  let c = String(command == null ? "" : command).slice(0, 4000).replace(/\s*\\\r?\n\s*/g, " ");
  const nl = c.search(/\r?\n/);
  if (nl >= 0) c = c.slice(0, nl).trimEnd() + " …";
  c = c.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
  if (!c) return "";
  const http = /\b(?:curl|wget|http|https|xh)\b/.test(c), mysql = /\b(?:mysql|mariadb|mysqldump|mysqladmin|sshpass)\b/.test(c);
  c = c
    // env assigns with a secret-like name: FOO_TOKEN=abc
    .replace(new RegExp(String.raw`(^|[\s;&|(])([A-Za-z_][A-Za-z0-9_]*=)(${VALUE})?`, "g"), (m, pre, name) => SECRET_NAME.test(name) ? pre + name + MASK : m)
    // the value of a long flag that carries one, with = or a space
    .replace(new RegExp(String.raw`(^|\s)(--?(?:[\w-]*(?:token|secret|pass|key|auth|cred|bearer|cookie)[\w-]*|header|user|proxy-user|body|data(?:-raw|-binary|-urlencode|-ascii)?|form))(=|\s+)(${VALUE})`, "gi"), (m, pre, f, sep) => pre + f + sep + MASK)
    // an HTTP client's short -u / -H / -d / -F / -b, alone or last in a cluster (-sd), the value glued or the next word
    .replace(new RegExp(String.raw`(^|\s)(-[a-zA-Z]*?[uHdFbE])(?:(${VALUE})|\s+(${VALUE}))`, "g"), (m, pre, f, glued, next) => http ? pre + f + (glued ? MASK : " " + MASK) : m)
    // a password flag: mysql -pX / -p X is ambiguous, so -p with a glued value (mysql, sshpass -pX) and sshpass -p X
    .replace(new RegExp(String.raw`(^|\s)(-p)(${VALUE})`, "g"), (m, pre, f, v) => !mysql || /^\d+$/.test(v) ? m : pre + f + MASK)
    .replace(new RegExp(String.raw`(\b(?:sshpass|docker|podman|mysql|mariadb|mysqldump|mysqladmin)\b.*?\s-p\s+)(${VALUE})`, "g"), (m, pre, v) => /^\d+$/.test(v) || /\bdocker\b.*\s-p\s+\d/.test(m) ? m : pre + MASK) // docker run -p 8080:80 is a port
    .replace(new RegExp(String.raw`(\bredis-cli\b.*?\s-a\s+|\bopenssl\b.*?\s-k\s+|\bgh\s+secret\s+set\b.*?\s-b\s*)(${VALUE})`, "g"), "$1" + MASK)
    // a positional secret after a secret-looking name (aws configure set aws_secret_access_key X)
    .replace(new RegExp(String.raw`(\b\w*_(?:secret|token|password|key)\w*\s+)(${VALUE})`, "gi"), "$1" + MASK)
    // key=value and "key": "value" pairs with a secret-like key (a psql conninfo, a JSON body)
    .replace(new RegExp(String.raw`(["']?\b${SECRET_KEY}["']?\s*[=:]\s*)("(?:[^"\\]|\\.)*"|'[^']*'|[^\s&'",;}]+)`, "gi"), "$1" + MASK)
    .replace(new RegExp(String.raw`\b(Authorization|Cookie|X-[\w-]{0,60}?(?:Token|Key))\s{0,5}[:=]\s{0,5}(?:"(?:[^"\\]|\\.)*"?|'[^']*'?|(?:(?:Bearer|Basic|token)\s+)?[^\s'"]+)`, "gi"), "$1: " + MASK)
    .replace(/\b(Bearer|Basic)\s+[^\s'"]+/g, "$1 " + MASK)
    .replace(/(:\/\/)[^\/\s@'"]+@/g, "$1" + MASK + "@")
    .replace(/([?&](?:token|key|sig|signature|access_token|secret|password|passwd|pw|pwd|api_?key|apikey|auth|code)=)[^&\s'"]+/gi, "$1" + MASK)
    .replace(/\b(?:ghp_|gho_|ghs_|ghu_|ghr_|github_pat_|glpat-|sk-|sk_live_|sk_test_|rk_live_|xox[abprs]-|AKIA|eyJ)[A-Za-z0-9_\-.=]{6,}/g, MASK)
    .replace(/\b[A-Fa-f0-9]{32,}\b/g, MASK)
    .replace(/[A-Za-z0-9+_=-]{40,}/g, m => /\d/.test(m) && /[A-Za-z]/.test(m) ? MASK : m);
  return c.length > 300 ? c.slice(0, 299) + "…" : c;
}

// A label that says nothing (2026-12-11, the Work lane: "Background command", "Waiting for bv0nwbnyq.output"): the
// old fallback word, or a wait named by a file whose name says nothing (namelessFile). The bridge relabels such a row
// from its command; the hook never makes one.
export const NO_COMMAND_LABEL = "Shell job";
export function isBadLabel(label) {
  const l = String(label == null ? "" : label).trim();
  if (/^Background command$/i.test(l)) return true;
  const m = /^Waiting for (\S+\.\w{1,8})(?: \([^()]*\))?$/.exec(l);
  return !!m && namelessFile(m[1]);
}
