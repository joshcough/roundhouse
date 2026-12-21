// The To do rows' order, tab, tag, hand actions and status chip are the shared views/todos.mjs (thin bridge M2): the
// board makes them from the served row, the same functions the bridge serves them with for its other clients. The path
// is the one spago's output has (output/<Module>/foreign.js is where this file is copied to and bundled from).
import {sortTodos, todoTab, todoTag, todoActions, servedFacts, todoStatus, laterTag, todoRepeatText, startText, runText} from "../../../views/todos.mjs";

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
// where the served ones are the Mac's. 0 for a time not set.
export const startWords = ms => repeats => paused => now => startText(ms, repeats, paused, now);
export const repeatWords = text => next => due => paused => now => todoRepeatText({text, next, due, paused}, now);
export const runWords = n => at => now => runText(n, at, now);
