// The Changes list's tree (how rows nest, their order, depth, kids, orphan, retarget and look) is the shared
// views/changes.mjs (thin bridge M4): the board makes it from the served rows, the same function the bridge serves it
// with for its other clients. The path is the one spago's output has (output/<Module>/foreign.js is where this file is
// copied to and bundled from).
import {changesDrawn} from "../../../views/changes.mjs";

const isRow = j => j !== null && typeof j === "object" && !Array.isArray(j) && typeof j.id === "string";
// The served rows (Json) in the order drawn, each with the tree's fields made here; an entry that is not a row with an
// id keeps its place after them (it never decodes).
export const changesTreeJson = rows => [...changesDrawn(rows.filter(isRow)), ...rows.filter(j => !isRow(j))];
