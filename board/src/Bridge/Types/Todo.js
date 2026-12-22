// The To do rows' order, tab, tag, hand actions and status chip are the shared views/todos.mjs (thin bridge M2): the
// board makes them from the served row, the same functions the bridge serves them with for its other clients. The path
// is the one spago's output has (output/<Module>/foreign.js is where this file is copied to and bundled from).
import {sortTodos, todoTab, todoTag, todoActions, servedFacts, todoStatus, laterTag, todoRepeatText, startText, runText, blockedWhy} from "../../../views/todos.mjs";

import {jobPartView, jobPartsSummary, jobPartsWorking} from "../../../views/parts.mjs";

// Story #460: a job's parts as drawn ({summary: "", working: false, parts: []} for a row with none).
export const jobPartsOf = j => {
  const ps = j && Array.isArray(j.parts) ? j.parts.filter(p => p && typeof p === "object") : [];
  return {summary: jobPartsSummary(ps), working: jobPartsWorking({...j, parts: ps}), parts: ps.map(jobPartView)};
};
const isRow = j => j !== null && typeof j === "object" && !Array.isArray(j);
// The served rows (Json) in the order drawn; an entry that is not an object keeps its place after them (it never decodes).
export const sortTodosJson = rows => { const ok = rows.filter(isRow); return [...sortTodos(ok), ...rows.filter(j => !isRow(j))]; };
// One served row's words: {tab, tag, actions, status ({text: ""}: none)}.
export const todoViewOf = j => {
  const st = todoStatus(j);
  return {tab: todoTab(j), tag: todoTag(j), actions: todoActions(servedFacts(j)), status: st ? {text: st.text, tone: st.tone} : {text: "", tone: ""}};
};
export const laterTagOf = laterTag;

// The chips' time words (to-do #2167): made at draw time in the DEVICE's time zone (no zone given: the browser's own),
// where the served ones are the Mac's. 0 for a time not set. `now` only says which year is this year's: 0 (the board's
// first draw, from what the device kept, comes before its first tick) reads the clock, so no year shows for a moment.
const yearNow = now => now > 0 ? now : Date.now();
export const startWords = ms => repeats => paused => now => startText(ms, repeats, paused, yearNow(now));
export const repeatWords = text => next => due => paused => now => todoRepeatText({text, next, due, paused}, yearNow(now));
export const runWords = n => at => now => runText(n, at, yearNow(now));
// To-do #2195: why a row waits ({has: false, ...} when it waits on nothing), its date in the device's zone.
export const blockedWhyOf = waits => now => changes => one => {
  const w = blockedWhy({waits}, {now: yearNow(now), changes, one});
  return w ? {has: true, dated: w.dated, until: w.until, short: w.short, parts: w.parts, lines: w.lines} : {has: false, dated: false, until: 0, short: "", parts: [], lines: []};
};
