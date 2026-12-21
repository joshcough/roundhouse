// views/changes.mjs: how the Changes (PRs / MRs) list nests, orders and flags its rows (thin bridge, audit M4). Pure
// functions of the rows as stored, which GET /v1/changes serves whole, so the board (Bridge/Types/Change.js, by FFI)
// makes the tree itself and the bridge (bridge/changes.mjs changesView) serves the same fields, made here, for its other
// clients (the CLI's --change-list, termboard, the legacy Swift panels). No imports: the store's privacy lint
// (tests/changes.test.mjs) holds this file to none.

export const LIVE = s => s === "draft" || s === "open";
const ROLE_RANK = {mine: 0, review: 1, watch: 2};

// The short name on screen: the stored ref, else the id's trailing !<n> or #<n>, else the id.
export const changeRef = row => row.ref || ((/[!#]\d+$/.exec(row.id) || [])[0]) || row.id;
const byIdOrder = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
export const newestFirst = (a, b) => (b.updated || b.created || 0) - (a.updated || a.created || 0) || byIdOrder(a, b);

// The parent each row is drawn under, loops cut: {byId, parentOf: Map(id → parent id), kids: Map(id → rows)}.
// The parent: the stored one when tracked; with none stored, the tracked row in the same repo whose source is this row's
// target (an open one first, else the newest merged one; never a row whose own source is its target, which is a fork's
// change: with watched repos (#1997) a fork's main into main would take every change into main as its kid). A loop (a
// hand-edited file, two rows whose branches name each other) is cut: the row reached again is drawn as a root.
// The rows are taken in id order (thin bridge M4), so the answer is the same whatever order they come in (the bridge has
// them in changes.json's order, the board in the served order): two merged candidates that ended at the same time go
// to the lower id, and a loop is walked from the lowest id first.
export function changesParents(rows0) {
  const rows = rows0.slice().sort(byIdOrder);
  const byId = new Map(rows.map(c => [c.id, c]));
  const parentOf = new Map();
  for (const c of rows) {
    if (c.parent) { if (byId.has(c.parent) && c.parent !== c.id) parentOf.set(c.id, c.parent); continue; }
    if (!c.target) continue;
    const cand = rows.filter(x => x.id !== c.id && x.source === c.target && x.source !== x.target && (x.repo || "") === (c.repo || "")); // source = target: a fork's change (its main into main), never a branch to stack on
    const pick = cand.filter(x => LIVE(x.state)).sort(newestFirst)[0] || cand.filter(x => x.state === "merged").sort((a, b) => (b.endedAt || 0) - (a.endedAt || 0))[0];
    if (pick) parentOf.set(c.id, pick.id);
  }
  for (const c of rows) { // cut every loop: walk up; the first row seen twice loses its parent
    const seen = new Set();
    for (let at = c.id; parentOf.has(at);) {
      seen.add(at);
      const up = parentOf.get(at);
      if (seen.has(up)) { parentOf.delete(at); break; }
      at = up;
    }
  }
  const kids = new Map();
  for (const [k, p] of parentOf) { if (!kids.has(p)) kids.set(p, []); kids.get(p).push(byId.get(k)); }
  return {byId, parentOf, kids};
}

// The tree: [{row, depth, kids?, orphan?, then?, retarget?, look?}] in the order drawn, one per row. Each is
//   depth   its place under its tracked ancestors (0 = a root)
//   kids    tracked rows drawn under it (in this order)
//   orphan  its stored parent's id when that parent is not tracked (drawn as a root)
//   then    where it lands once its tracked parents are in: base, else the parent's own landing, else its target
//   retarget {to?}  its tracked parent is merged and it is still draft or open
//   look    why it needs a look (draft and open rows only): comments, pipeline, conflicts, retarget, parent-closed
// Order: roots with a look in their subtree first, then newest (updated, else created); roots with nothing draft or open
// in their subtree last, newest endedAt first. Kids the same way. Live roots come grouped by role first (mine, then
// review, then watch; none is mine), so a client draws one header per group: a row belongs to its root's group (a kid of
// another role stays in its tree).
export function changesTree(rows) {
  const {byId, parentOf, kids} = changesParents(rows);
  const lookOf = new Map();
  const landing = (c, seen = new Set()) => { // where c's work ends up once its tracked parents are in
    if (seen.has(c.id)) return c.target;
    seen.add(c.id);
    const p = parentOf.has(c.id) ? byId.get(parentOf.get(c.id)) : null;
    return p ? c.base || landing(p, seen) : c.target;
  };
  for (const c of rows) {
    const look = [], p = parentOf.has(c.id) ? byId.get(parentOf.get(c.id)) : null;
    if (LIVE(c.state)) {
      if (c.comments && c.comments.open > 0) look.push("comments");
      if (c.pipeline === "failed") look.push("pipeline");
      if (c.conflicts) look.push("conflicts");
      if (p && p.state === "merged") look.push("retarget");
      if (p && p.state === "closed") look.push("parent-closed");
    }
    lookOf.set(c.id, look);
  }
  const sub = new Map(); // id → {look, live} over its subtree
  const subOf = c => {
    if (sub.has(c.id)) return sub.get(c.id);
    const s = {look: lookOf.get(c.id).length > 0, live: LIVE(c.state)};
    sub.set(c.id, s);
    for (const k of kids.get(c.id) || []) { const t = subOf(k); s.look = s.look || t.look; s.live = s.live || t.live; }
    return s;
  };
  const order = (a, b) => {
    const sa = subOf(a), sb = subOf(b);
    if (sa.live !== sb.live) return sa.live ? -1 : 1;
    if (!sa.live) return (b.endedAt || 0) - (a.endedAt || 0) || newestFirst(a, b);
    const ra = ROLE_RANK[a.role] || 0, rb = ROLE_RANK[b.role] || 0;
    if (ra !== rb) return ra - rb;
    if (sa.look !== sb.look) return sa.look ? -1 : 1;
    return newestFirst(a, b);
  };
  const out = [], placed = new Set();
  const place = (c, depth) => {
    if (placed.has(c.id)) return;
    placed.add(c.id);
    const t = {row: c, depth};
    const ks = (kids.get(c.id) || []).slice().sort(order);
    if (ks.length) t.kids = ks.map(k => k.id);
    if (c.parent && !byId.has(c.parent)) t.orphan = c.parent;
    const p = parentOf.has(c.id) ? byId.get(parentOf.get(c.id)) : null;
    if (p) { const then = landing(c); if (then) t.then = then; }
    if (p && p.state === "merged" && LIVE(c.state)) { const to = c.base || landing(p); t.retarget = to ? {to} : {}; }
    const look = lookOf.get(c.id);
    if (look.length) t.look = look;
    out.push(t);
    for (const k of ks) place(k, depth + 1);
  };
  for (const root of rows.filter(c => !parentOf.has(c.id)).sort(order)) place(root, 0);
  return out;
}

// The fields changesTree makes. A served row's own copies of them are dropped before the tree is made again (the board).
export const TREE_FIELDS = ["depth", "kids", "orphan", "then", "retarget", "look"];
// The served rows (as GET /v1/changes gives them, in any order) → the rows as drawn: in tree order, each with ref and the
// tree's fields made here (the served ones are not read). A row's served role is kept as it is (none: the client's rule).
export function changesDrawn(rows) {
  const clean = rows.map(r => { const c = {...r}; for (const k of TREE_FIELDS) delete c[k]; return c; });
  return changesTree(clean).map(({row, ...t}) => ({...row, ref: changeRef(row), ...t}));
}
