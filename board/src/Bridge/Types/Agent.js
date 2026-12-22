// A Work row's words (sentence, tone, step flag, bar), its taps and its request line are the shared views/agents.mjs
// (thin bridge M1): the board makes them from the served row's `say` (the case the bridge picked and its facts), worker,
// state and show kind, the same functions the bridge serves them with for its other clients. A row with no `say` (an
// older bridge) or a case this file does not know (a newer one) keeps its served words. The path is the one spago's
// output has (output/<Module>/foreign.js is where this file is copied to and bundled from).
import {agentWords, agentActionsOf, requestLine, requestKnown} from "../../../views/agents.mjs";

const isObj = j => j !== null && typeof j === "object" && !Array.isArray(j);
// The served row (Json) with its words made here.
export const agentViewJson = j => {
  if (!isObj(j) || !isObj(j.show) || !isObj(j.say)) return j;
  const w = agentWords(j.say);
  if (!w) return j;
  const {bar, ...show} = j.show;
  const out = {...j, show: {...show, tone: w.tone, line: w.line, step: w.step, ...(w.bar ? {bar: w.bar} : {})}};
  out.actions = agentActionsOf({job: ["job", "service", "workflow"].includes(j.worker), state: j.state, kind: j.show.kind, group: j.show.group});
  if (isObj(j.request) && requestKnown(j.request.action)) out.request = {...j.request, line: requestLine(j.request.action, j.request.lapsed === true)};
  return out;
};
