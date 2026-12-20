#!/usr/bin/env node
// claude/tools/coordinator-config.mjs: bring a `## ` heading that is new in the template into an existing coordinator.md
// (story #360). The user's file is kept byte for byte; each missing section is appended at the end with the template's
// body, and what was added is printed. Only headings outside BASELINE count as new: those were in the template before
// this tool, so a user who deleted one (to get the skill's defaults) does not get it back. Lines inside an existing
// section and top-of-file `key:` lines are never touched: those are the user's settings.
//   node claude/tools/coordinator-config.mjs --merge <template> <config>
import fs from "node:fs";
import {fileURLToPath} from "node:url";

// the template's headings when this tool was written; never add to this list: a heading added to the template later is new
export const BASELINE = ["Dispatch", "Approvals", "Limits", "Locks", "Models", "Changes", "Repos"];
const norm = h => h.trim().replace(/\s+/g, " ");
const same = h => norm(h).toLowerCase();

// [{heading, body}] for each `## ` heading outside ``` fences; body runs to the next such heading
export function sections(text) {
  const out = [];
  let fence = false, cur = null;
  for (const line of text.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = !fence && /^##\s+(.+?)\s*$/.exec(line);
    if (m) { cur = {heading: norm(m[1]), lines: []}; out.push(cur); }
    else if (cur) cur.lines.push(line);
  }
  return out.map(s => ({heading: s.heading, body: s.lines.join("\n").replace(/^\n+|\s+$/g, "")}));
}

// a `## ` line anywhere in the user's file counts as present, even inside a fence: an unclosed fence must not make
// the same heading get appended on every install
export function missingSections(userText, templateText) {
  const have = new Set([...userText.replace(/\r\n/g, "\n").matchAll(/^##\s+(.+?)\s*$/gm)].map(m => same(m[1])));
  return sections(templateText).filter(s => !have.has(same(s.heading)) && !BASELINE.includes(s.heading));
}

// the headings an install would append to the config at coordPath; [] when either file is missing
export function newTemplateHeadings(coordPath, templatePath) {
  if (!fs.existsSync(coordPath) || !fs.existsSync(templatePath)) return [];
  return missingSections(fs.readFileSync(coordPath, "utf8"), fs.readFileSync(templatePath, "utf8")).map(s => s.heading);
}

// the uninstall manifest's sum for a coordinator.md the installer created: when it was untouched before the merge
// (recorded === before), the merged file is still the installer's own, so its new sum is recorded
export const manifestSum = (recorded, before, after) => recorded === before ? after : recorded;

// {text, added}: text is userText unchanged plus the missing sections; added names their headings
export function mergeConfig(userText, templateText) {
  const miss = missingSections(userText, templateText);
  if (!miss.length) return {text: userText, added: []};
  let add = "";
  for (const s of miss) add += `\n## ${s.heading}\n` + (s.body ? `\n${s.body}\n` : "");
  if (userText.length && !userText.endsWith("\n")) add = "\n" + add;
  if (!userText.length) add = add.slice(1);
  if (userText.includes("\r\n")) add = add.replace(/\n/g, "\r\n");
  return {text: userText + add, added: miss.map(s => s.heading)};
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const args = process.argv.slice(2);
  if (args[0] !== "--merge" || args.length !== 3) { console.error("usage: coordinator-config.mjs --merge <template> <config>"); process.exit(2); }
  const [, template, config] = args;
  const {text, added} = mergeConfig(fs.readFileSync(config, "utf8"), fs.readFileSync(template, "utf8"));
  // temp file + rename, so an interrupted run never leaves the user's file cut short; the real path keeps a symlink a symlink
  if (added.length) { const real = fs.realpathSync(config), tmp = `${real}.rh-merge-${process.pid}`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, real); }
  for (const h of added) console.log(`added to ${config}: ## ${h} (new in the template; its example lines are yours to change)`);
}
