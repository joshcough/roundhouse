// To-do #3603: every menu of the chat and the app is our own (swift/Sources/BridgeChat/ChatMenu.swift): no system
// drop-down, held menu or menu-style picker. Write ChatMenu { }, .chatContextMenu { } or ChatMenuPicker instead.
// Right to stay the system's: the Cut / Copy / Paste bar over selected text, and what Share opens. Neither is found here.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync, readdirSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SYSTEM = /\bMenu\s*[({]|\.contextMenu\b|\.toolbarTitleMenu\b|\bUIMenu\b|\bUIContextMenuInteraction\b|\bshowsMenuAsPrimaryAction\b|\.menuStyle\b|\.pickerStyle\(\s*\.menu\s*\)/g;
const NOT_A_MENU = /^\s*\.pickerStyle\(\s*\.(segmented|inline|wheel|palette)\s*\)/;

// just past the bracket that closes the one at i; strings are skipped
const past = (s, i) => {
  const open = s[i], close = open === "(" ? ")" : "}";
  for (let d = 0; i < s.length; i++) {
    if (s[i] === '"') { for (i++; i < s.length && s[i] !== '"'; i++) if (s[i] === "\\") { if (s[i + 1] === "(") i = past(s, i + 1) - 1; else i++; } continue; }
    if (s[i] === open) d++; else if (s[i] === close && --d === 0) return i + 1;
  }
  return s.length;
};
// a Picker is a menu unless a style right after it says otherwise
const menuPickers = s => [...s.matchAll(/\bPicker\s*\(/g)].filter(m => {
  let i = past(s, m.index + m[0].length - 1);
  const block = /^\s*\{/.exec(s.slice(i));
  if (block) i = past(s, i + block[0].length - 1);
  const rest = s.slice(i);
  return !NOT_A_MENU.test(rest) && !/^\s*\.pickerStyle\(\s*\.menu/.test(rest); // that one is counted by SYSTEM
}).length;
const systemMenus = swift => {
  const code = swift.split("\n").map(l => l.replace(/^\s*\/\/.*$/, "").replace(/\s\/\/\/? .*$/, "")).join("\n");
  return (code.match(SYSTEM) ?? []).length + menuPickers(code);
};
const files = d => readdirSync(d, {withFileTypes: true}).flatMap(e => e.isDirectory() ? files(path.join(d, e.name)) : e.name.endsWith(".swift") ? [path.join(d, e.name)] : []);

test("no system menu in the chat or the app", () => {
  const found = ["swift/Sources", "app/App/Sources", "app/App/Shared"].flatMap(d => files(path.join(ROOT, d)))
    .map(f => [path.relative(ROOT, f), systemMenus(readFileSync(f, "utf8"))]).filter(([, n]) => n > 0);
  assert.deepEqual(found, [], "write ChatMenu, .chatContextMenu or ChatMenuPicker (swift/Sources/BridgeChat/ChatMenu.swift)");
});

test("the check sees every kind, and only those", () => {
  for (const bad of ["Menu { x }", 'Menu("a") { x }', ".contextMenu { x }", "b.menu = UIMenu(children: [])", 'Picker("a", selection: $a) { Text("(").tag(1) }',
    'Picker("a", selection: $a) { Text("\\(b)") }.pickerStyle(.menu)', 'Picker("a", selection: $a) { Text("b") }\n  .accessibilityIdentifier("c")']) assert.equal(systemMenus(bad), 1, bad);
  for (const good of ["ChatMenu { x }", ".chatContextMenu { x }", 'ChatMenuPicker("a", selection: $a, options: o, id: "b")',
    'Picker("a", selection: $a) { Text(")") }.pickerStyle(.segmented)', "// Menu { x }", "x() // a Menu (old)"]) assert.equal(systemMenus(good), 0, good);
});
