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

export function missingSections(userText, templateText) {
  const have = new Set(sections(userText).map(s => s.heading));
  return sections(templateText).filter(s => !have.has(s.heading) && !BASELINE.includes(s.heading));
}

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
  if (added.length) fs.writeFileSync(config, text);
  for (const h of added) console.log(`added to ${config}: ## ${h} (new in the template; its example lines are yours to change)`);
}
