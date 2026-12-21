// The To do rows' order, tab, tag, hand actions and status chip are the shared views/todos.mjs (thin bridge M2): the
// board makes them from the served row, the same functions the bridge serves them with for its other clients. The path
// is the one spago's output has (output/<Module>/foreign.js is where this file is copied to and bundled from).
import {sortTodos, todoTab, todoTag, todoActions, servedFacts, todoStatus, laterTag} from "../../../views/todos.mjs";

const isRow = j => j !== null && typeof j === "object" && !Array.isArray(j);
// The served rows (Json) in the order drawn; an entry that is not an object keeps its place after them (it never decodes).
export const sortTodosJson = rows => { const ok = rows.filter(isRow); return [...sortTodos(ok), ...rows.filter(j => !isRow(j))]; };
// One served row's words: {tab, tag, actions, status ({text: ""}: none)}.
export const todoViewOf = j => {
  const st = todoStatus(j);
  return {tab: todoTab(j), tag: todoTag(j), actions: todoActions(servedFacts(j)), status: st ? {text: st.text, tone: st.tone} : {text: "", tone: ""}};
};
export const laterTagOf = laterTag;
