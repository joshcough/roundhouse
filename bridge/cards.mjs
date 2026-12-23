// bridge/cards.mjs: which agents belong to one Work card, and when a card has finished (story #392). The rule is the board's
// (board/src/Component/AgentsHelpers.purs ticketIn, minus the Jira poll's host, which only the board knows): an agent's card is
// its story; else its to-do lifted to that to-do's story; else its brief's "Ticket: KEY" line; else that to-do's Jira ext key;
// else its to-do; else the agent that started it (a helper's worker, a job's agent; by id or aka, at most 4 hops); else the
// agent itself. tests/fixtures/work-cards.json holds the shared cases (tests/card-contract.test.mjs here, board/test/Test/CardContractSpec.purs there). A card is Working while any of its agents (a helper too) has not
// ended; the moment the last one ends it moves to Just finished, and that is the one push.

import {storyRef} from "./stories-store.mjs";
import {reportResult} from "../tools/report-result.mjs";

const ENDED = ["done", "failed", "stopped"];
const BRIEF_TICKET = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?ticket:(?:\*\*)?[ \t]*(?:<?https?:\/\/[^ \t\r\n/]+(?:\/[^ \t\r\n/]+)*\/browse\/|\[)?([a-z][a-z0-9_]+-[1-9][0-9]*)(?![a-z0-9_]|-[0-9])/im;
const LEAD_KEY = /^\s*\[?([A-Z][A-Z0-9_]+-[1-9][0-9]*)(?![A-Za-z0-9_]|-[0-9])/;
const one = v => String(v == null ? "" : v).replace(/\s+/g, " ").trim();

const story = ref => { const r = storyRef(ref); return r ? {key: "story:" + r.toLowerCase(), kind: "story", ref: r, num: +r.slice(r.lastIndexOf("#") + 1)} : null; };
const jiraCard = k => ({key: "jira:" + k.toUpperCase(), kind: "jira", ref: k.toUpperCase(), num: 0});
const todoCard = n => ({key: "todo:" + n, kind: "todo", ref: "#" + n, num: n});
const extHost = e => { e = String(e || ""); const i = e.lastIndexOf("/"); return e.startsWith("issue:jira:") && i > 11 ? e.slice(11, i) : ""; };
const extKey = e => { e = String(e || ""); const i = e.lastIndexOf("/"); const k = e.startsWith("issue:jira:") && i > 11 ? e.slice(i + 1) : ""; const m = k && LEAD_KEY.exec(k); return m && m[1] === k ? k : ""; };
const leadKey = s => { const m = LEAD_KEY.exec(String(s || "")); return m ? m[1] : ""; };
// A Jira host is known (the board's jiraKnown): the Jira poll names one, or a to-do is a Jira ticket's row. Without one a title's
// leading key is not read (so "UTF-8 cleanup" never becomes a card); a brief's Ticket line and a Jira to-do's ext still count.
export const jiraKnown = (host, todos) => !!host || (todos || []).some(t => extHost(t.ext));

// The card an agent is on: {key, kind, ref, num} or null. rows: every loaded agent row; todos: the to-do list.
export function cardOf(rows, todos, a0, host = null) {
  const jira = jiraKnown(host, todos);
  const todoOf = n => (todos || []).find(x => x.id === n);
  const walk = (n, seen, a) => {
    if (n > 4 || seen.includes(a.id)) return null;
    const s = story(a.story); if (s) return s;
    const ids = Array.isArray(a.todos) ? a.todos : Array.isArray(a.todoIds) ? a.todoIds : [];
    const tn = ids.length ? ids[0] : ((todos || []).find(x => !x.done && x.work && (x.work.agent === a.id || (a.aka && x.work.agent === a.aka))) || {}).id;
    const td = tn != null ? todoOf(tn) : null;
    const lifted = td && story(td.story);
    if (lifted) return lifted;
    const bk = BRIEF_TICKET.exec(String(a.brief || ""));
    const own = bk ? bk[1] : (jira && !a.parent ? leadKey(a.label) : ""); // a helper's label never splits it from its worker's card (its brief line still counts)
    if (own) return jiraCard(own);
    const k = td && (extKey(td.ext) || (jira ? leadKey(td.title) : ""));
    if (k) return jiraCard(k);
    if (tn != null) return todoCard(tn);
    const parent = a.parent && (rows || []).find(x => x.id === a.parent || (x.aka && x.aka === a.parent));
    return parent ? walk(n + 1, [...seen, a.id], parent) : null;
  };
  return walk(0, [], a0);
}

const isLive = a => !a.task && !ENDED.includes(a.state);

// The cards of the agent rows: Map key -> {key, kind, ref, num, agents: [rows], live: bool}. A row on no ticket is its own
// card "agent:<id>" (a helper with no worker found too). keyOf: ids already placed (a card survives its to-do being ticked).
export function cardsOf(rows, todos, placed = new Map(), host = null) {
  const cards = new Map();
  for (const a of rows || []) {
    if (!a || !a.id || a.task) continue;
    const c = cardOf(rows, todos, a, host) || (placed.get(a.id) ? placed.get(a.id) : {key: "agent:" + a.id, kind: "agent", ref: "", num: 0});
    if (!cards.has(c.key)) cards.set(c.key, {...c, agents: [], live: false});
    const k = cards.get(c.key); k.agents.push(a); if (isLive(a)) k.live = true;
  }
  return cards;
}

// How a finished card ended: failed (a top-level agent failed), needs-you (a report that asks a decision or is blocked), else done.
// null when nothing in it ended done or failed (only stopped: no push).
export function cardOutcome(card) {
  const tops = card.agents.filter(a => !a.parent && ENDED.includes(a.state));
  if (!tops.some(a => a.state === "done" || a.state === "failed")) return null;
  if (tops.some(a => a.state === "failed")) return "failed";
  const asks = tops.some(a => { const r = reportResult(String(a.report || "")); const s = r && String(r.status || "").toLowerCase(); return s === "needs-decision" || s === "blocked"; });
  return asks ? "needs-you" : "done";
}

// The card's words: its story's title, its to-do's title, its Jira key, else the agent's label.
export function cardTitle(card, todos, stories) {
  const t = (todos || []).find(x => card.kind === "todo" && x.id === card.num);
  if (card.kind === "story") { const s = (stories || []).find(x => String(x.ref || "").toLowerCase() === card.ref.toLowerCase()); return one(s && s.title) || "Story #" + card.num; }
  if (card.kind === "todo") return one(t && t.title) || "To-do #" + card.num;
  if (card.kind === "jira") { const x = (todos || []).find(y => extKey(y.ext) === card.ref); return card.ref + (x && one(x.title) ? " " + one(x.title).replace(LEAD_KEY, "").replace(/^[\s:\u2013\u2014-]+/, "") : ""); }
  const a = card.agents[0]; return one(a && (a.label || a.id)) || "Work";
}

// What a save of the agent rows changed: {seen, fire}. seen: Map key -> live (null = the first look at start: seeds, fires
// nothing); placed: Map agentId -> card (kept by the caller). fire: [{card, outcome}] for each card that was Working and now has
// no live agent.
export function cardChanges(seen, rows, todos, placed = new Map(), host = null) {
  const cards = cardsOf(rows, todos, placed, host), next = new Map(), fire = [];
  for (const [key, c] of cards) {
    next.set(key, c.live);
    for (const a of c.agents) placed.set(a.id, {key: c.key, kind: c.kind, ref: c.ref, num: c.num});
    if (!seen || c.live || !seen.get(key)) continue;
    const outcome = cardOutcome(c);
    if (outcome) fire.push({card: c, outcome});
  }
  for (const [key, was] of seen || []) if (was && !next.has(key)) next.set(key, true); // a card whose rows all left the list: still waits for its next look; never fires a vanished card
  return {seen: next, fire};
}

export const CARD_WORDS = {done: "Work finished", failed: "Work failed", "needs-you": "Needs you"};

// The pushes a save sends: one {key, title, outcome} per finished card; none when the switch is off.
export const cardPushes = (fire, todos, stories, on) => on ? fire.map(f => ({key: f.card.key, title: cardTitle(f.card, todos, stories), outcome: f.outcome})) : [];
