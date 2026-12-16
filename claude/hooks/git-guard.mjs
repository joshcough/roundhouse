#!/usr/bin/env node
// The git guards behind hooks/no-var-git.sh and hooks/no-cd-git.sh (PreToolUse, Bash). Refuses (exit 2) a command
// that would wait on a permission prompt nobody sees:
//   var: a git command whose own words hold $name, ${...} or $(...): it cannot be checked before it runs.
//   cd:  `cd <dir> && git ...` (or `;`, newline): Claude Code asks before any cd + git compound.
// Only shell code counts: single-quoted text, here-document bodies with a quoted delimiter (<<'EOF'), comments and
// the parts of a command after the git command ends (`; ls $W`) are ignored, so a python here-doc or a commit message
// that mentions git or $5 passes. The refusal prints the command rewritten with the paths written out when it can.
//   node git-guard.mjs var|cd  < hook JSON           check(mode, command) is exported for the tests.
import fs from "node:fs";
import {fileURLToPath} from "node:url";

// mask(cmd) → shell code only, same length per line kept loosely: quoted text blanked (separators inside double
// quotes become spaces so they do not split a command, $ stays), comments dropped, quoted here-doc bodies dropped,
// unquoted here-doc bodies reduced to " $HEREDOC" on their command line when they expand something.
export function mask(cmd) {
  const lines = String(cmd).split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    const docs = [...line.matchAll(/<<-?\s*(['"]?)([A-Za-z_][\w-]*)\1/g)].map(m => ({quoted: !!m[1], tag: m[2], dash: m[0].startsWith("<<-")}));
    let code = scan(line);
    for (const d of docs) {
      let body = "";
      while (i + 1 < lines.length) { const b = lines[++i]; if ((d.dash ? b.replace(/^\t+/, "") : b) === d.tag) break; body += b + "\n"; }
      if (!d.quoted && /\$([A-Za-z_{(])/.test(body.replace(/\\\$/g, ""))) code += " $HEREDOC";
    }
    out.push(code);
  }
  return out.join("\n");
}
function scan(line) {
  let s = "", q = null;
  for (let j = 0; j < line.length; j++) {
    const c = line[j];
    if (q === "'") { if (c === "'") { q = null; s += "'"; } continue; }
    if (c === "\\") { s += "  "; j++; continue; }
    if (q === '"') { if (c === '"') { q = null; s += '"'; } else s += /[;&|\n]/.test(c) ? " " : c; continue; } // $(...) and `...` stay code
    if (c === "'" || c === '"') { q = c; s += c; continue; }
    if (c === "#" && (j === 0 || /\s/.test(line[j - 1]))) break;
    s += c;
  }
  return s;
}

const START = /(^|[;&|(`\n{]|\b(?:rtk|do|then|else|time|exec|nice\s+-n\s*-?\d+)\s)\s*git\b/g; // git in command position
const VAR = /\$([A-Za-z_]|\{|\()/;
// The git commands in masked code: [{at, text}] where text runs to the next ; & | newline (a $(...) inside it kept).
function gitCommands(m) {
  const res = [];
  for (const g of m.matchAll(START)) {
    const at = g.index + g[0].length - 3;
    let depth = 0, k = at;
    for (; k < m.length; k++) {
      if (m[k] === "$" && m[k + 1] === "(") { depth++; k++; continue; }
      if (m[k] === ")" && depth) { depth--; continue; }
      if (!depth && /[;&|\n)`]/.test(m[k])) break;
    }
    res.push({at, text: m.slice(at, k), nested: (g[1] === "(" && m[g.index - 1] === "$") || g[1] === "`"}); // inside $(...) or `...`: judged on the whole command, as before
  }
  return res;
}
// Literal NAME=value assignments in the command (value with no $, quote or space), for the suggested rewrite.
function assignments(m) {
  const vals = {};
  for (const a of m.matchAll(/(?:^|[;&|\s])([A-Za-z_]\w*)=([^\s;&|$'"`()]+)(?=$|[\s;&|])/g)) vals[a[1]] = vals[a[1]] === undefined ? a[2] : null;
  return vals;
}
const noRedirect = t => t.replace(/\s+\d?>.*$/, "").trim();
const fill = (text, vals) => noRedirect(text).replace(/\$\{?([A-Za-z_]\w*)\}?/g, (all, n) => vals[n] ? vals[n] : all);

export function check(mode, cmd) {
  const m = mask(cmd);
  if (mode === "var") {
    const hits = gitCommands(m).filter(g => g.nested ? VAR.test(m) : VAR.test(g.text));
    if (!hits.length) return null;
    const vals = assignments(m), tries = hits.map(g => fill(g.text.trim(), vals)).filter(t => !VAR.test(t) && !/['"]/.test(t)); // quoted text is blanked in the mask: no rewrite offered for it
    return "Refused: a git command must not contain $name, ${...} or $(...) (it cannot be checked before it runs and waits on a prompt). Write the absolute paths out, e.g. git -C /abs/path status."
      + (tries.length === hits.length ? "\nWrite it as: " + tries.join("\n  and: ") : "") + "\n";
  }
  if (mode === "cd") {
    const c = /(^|[;&|(`\n])\s*cd\s+([^;&|\n]*?)\s*(&&|;|\n)\s*(?:rtk\s+)?git\b([^;&|\n]*)/.exec(m);
    if (!c) return null;
    const dir = c[2].trim(), lit = /^\/[^\s$`'"]*$/.test(dir) ? dir : null, rest = c[4].trim();
    return "Refused: do not `cd <dir> && git ...`. Use git -C <absolute path> ... instead."
      + (/^-C\s/.test(rest) ? "\nYour git already has -C: drop the `cd`." : lit && !/['"]/.test(rest) ? `\nWrite it as: git -C ${lit} ${noRedirect(rest)}` : "") + "\n";
  }
  return null;
}

const real = p => { try { return fs.realpathSync(p); } catch { return p; } };
if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1])) {
  const mode = process.argv[2];
  let raw = ""; process.stdin.on("data", d => raw += d).on("end", () => {
    let cmd = ""; try { cmd = String(JSON.parse(raw).tool_input.command || ""); } catch { process.exit(0); }
    const why = check(mode, cmd);
    if (why) { process.stderr.write(why); process.exit(2); }
  });
}
