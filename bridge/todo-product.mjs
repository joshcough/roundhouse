// bridge/todo-product.mjs — which product a new to-do belongs to (its group), found when the row is made. Data and
// defaults only: how names are merged for display is the board's (board/src/Component/Projects.purs).
//
// The list is yours and private: <state>/todo-products.json, never in this repo. A made-up one:
//   {"products": [{"name": "Tide Pool", "repos": ["acme/tide-pool", "acme/tide-pool-ipad"]},
//                 {"name": "Sky Lark", "repos": ["acme/sky-lark"]}]}
// A repo is matched in any spelling: letter case, a ".git", and "tide-pool" for "acme/tide-pool" (only while one product
// alone has a repo of that name). No file: rows still take the group of the row they come from.
//
// How a row is made, what it knows, and what that gives (docs/setup.md, "To-dos by product"):
//   made by                                  knows                                       its group, first that answers
//   --todo-add, POST /v1/todos               its story, change, repo and worktree;       --group; story, change, worktree;
//                                            --from-agent: that worker's too             then the worker's own to-do
//   a worker's report (result, handoff,      the worker: its to-do, story, change,       the worker's to-do's group; then
//     "Left from ...")                       repo, worktree                              story, change, worktree
//   an answered question's follow-up         the question row                            the question's group; its hints
//   a question (--ask --todo <row>)          the row it is about                         that row's group; its hints
//   a question in a note, or a card          nothing                                     none
//   CI, merge queue and auto-fix rows        repo, branch or change                      the group of the to-do whose worker
//                                                                                        owns the change; then the repo
//   review comment rows                      repo and change                             the same
//   issue and plan rows                      repo                                        the repo
//   a recurring row's run                    the row                                     the row's group (todos.mjs todoRun)
//   a watcher that fails, a wrong Work row   nothing                                     none
// "none" is a row with no group: it is always made. A group is only ever set when the row is made, so one a person set,
// changed or cleared stays as he left it.
import fs from "node:fs";
import path from "node:path";

export const PRODUCTS_FILE = "todo-products.json";
export const PRODUCTS_MAX = 60, PRODUCT_REPOS_MAX = 60;
const REPO_RX = /^[A-Za-z0-9._~-]+(?:\/[A-Za-z0-9._~-]+)*$/;

// The file's text (parsed) → [{name, repos}]: bad entries are left out, never an error (a row is never lost to the list).
// parseGroup: todos.mjs's rule for a group's name.
export function productsClean(raw, parseGroup = s => String(s).trim()) {
  const out = [], seen = new Set();
  for (const p of raw && Array.isArray(raw.products) ? raw.products.slice(0, PRODUCTS_MAX) : []) {
    if (!p || typeof p !== "object") continue;
    let name = ""; try { name = parseGroup(p.name); } catch { continue; }
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const repos = (Array.isArray(p.repos) ? p.repos : []).filter(r => typeof r === "string").map(r => r.trim()).filter(r => REPO_RX.test(r)).slice(0, PRODUCT_REPOS_MAX);
    out.push({name, repos: [...new Set(repos)]});
  }
  return out;
}
// Reads <dir>/todo-products.json, again only when the file changed. Missing or broken: no products (a broken one is logged once).
export function productsReader(dir, {parseGroup, log = () => {}, fsx = fs} = {}) {
  const file = path.join(dir, PRODUCTS_FILE);
  let key = null, list = [];
  return () => {
    let k = ""; try { const s = fsx.statSync(file); k = s.mtimeMs + ":" + s.size + ":" + s.ino; } catch { /* no file */ }
    if (k === key) return list;
    key = k; list = [];
    if (k) try { list = productsClean(JSON.parse(fsx.readFileSync(file, "utf8")), parseGroup); } catch (err) { log(PRODUCTS_FILE + " cannot be read (new to-dos get no product from it): " + err.message); }
    return list;
  };
}

const plain = r => String(r || "").trim().toLowerCase().replace(/\.git$/, "");
const tail = r => r.slice(r.lastIndexOf("/") + 1);
// A repo in any spelling → its product's name, or "".
export function productOfRepo(products, repo) {
  const want = plain(repo);
  if (!want) return "";
  const all = products.flatMap(p => p.repos.map(r => ({name: p.name, repo: plain(r)})));
  const same = all.find(x => x.repo === want);
  if (same) return same.name;
  const near = all.filter(x => tail(x.repo) === tail(want) && (!want.includes("/") || !x.repo.includes("/"))); // one of the two is a bare name
  return new Set(near.map(x => x.name)).size === 1 ? near[0].name : "";
}
// A checkout's folder → its product: the "<repo>-wt" folder worktrees sit in, else the nearest folder named as a repo.
export function productOfPath(products, dir) {
  const parts = String(dir || "").split("/").filter(Boolean).reverse();
  for (const p of parts) if (/.-wt$/.test(p)) { const n = productOfRepo(products, p.slice(0, -3)); if (n) return n; }
  for (const p of parts) { const n = productOfRepo(products, p); if (n) return n; }
  return "";
}
// "acme/app#12", "app!3" → the repo's part.
const refRepo = ref => { const m = /^(.+?)[#!]\d+$/.exec(String(ref || "").trim()); return m ? m[1] : ""; };
const changeRepo = c => c ? c.repo || refRepo(c.id) : "";

// The branch a CI row is about (ci:github:<repo>:<workflow>:<branch>, ci:gitlab:<project>:<branch>), never the main one.
const ciBranch = ext => { const m = /^ci:(?:github:[^:]+:[^:]+|gitlab:[^:]+):(.+)$/.exec(String(ext || "")); return m && !/^(main|master)$/.test(m[1]) ? m[1] : ""; };
// The pull request a merge queue row is about (its key, "pr:<repo>:<number>:<why>").
const queuePr = key => { const m = /^pr:([^:]+):(\d+):/.exec(String(key || "")); return m ? {repo: m[1], n: m[2]} : null; };
const sameRepo = (a, b) => { const x = plain(a), y = plain(b); return !!x && !!y && (x === y || ((!x.includes("/") || !y.includes("/")) && tail(x) === tail(y))); };

// The group for row `t` (as built, not yet grouped), or "".
//   box: the to-dos; products: the list; findAgent(id), findChange(id); changes: every Changes row
//   opts.parent: the row it is made from; opts.key: a watcher row's key
//   opts.inherit: made from another row by the bridge, so that row's group comes before the repo's product
export function todoProduct(t, {box, products = [], findAgent = () => null, findChange = () => null, changes = []} = {}, {parent = null, key = "", inherit = false} = {}) {
  const from = t.from || {}, pf = (parent && parent.from) || {};
  const repos = [t.repo, from.repo], paths = [from.worktree];
  const found = [t.change, from.change, ...(t.closesOn || []).map(w => w.change)].map(id => id && (findChange(id) || {id}));
  const branch = ciBranch(t.ext), pr = queuePr(key);
  if (branch) found.push(only(changes.filter(c => c.source === branch && sameRepo(changeRepo(c), t.repo))));
  if (pr) { found.push(only(changes.filter(c => new RegExp("[#!]" + pr.n + "$").test(String(c.id)) && sameRepo(changeRepo(c), pr.repo)))); repos.push(pr.repo); }
  // the changes its words name: only when they are all of one product
  const named = new Set((t.links || []).map(l => productOfRepo(products, changeRepo(findChange(l.change) || {id: l.change}))));
  const direct = found.filter(Boolean);
  // the workers it comes from: its own, each change's, and the ones that started them
  const agents = [];
  for (const id of [from.agent, ...direct.map(c => c.agent), pf.agent, parent && parent.work && parent.work.agent]) {
    for (let a = id && findAgent(id), n = 0; a && n < 4 && !agents.includes(a); a = a.parent && findAgent(a.parent), n++) agents.push(a);
  }
  const rows = [parent, ...agents.flatMap(a => box.todos.filter(x => x !== t && ((a.todoIds || []).includes(x.id) || (x.work && x.work.agent === a.id))))].filter(Boolean);
  const inherited = () => (rows.find(x => x.group) || {}).group || "";
  const first = (list, f) => { for (const x of list) { const n = x && f(x); if (n) return n; } return ""; };
  const byRepo = r => productOfRepo(products, r);
  const placed = () =>
    first([t.story, ...agents.map(a => a.story), ...rows.map(x => x.story)].map(refRepo), byRepo)
    || first([...direct, ...agents.map(a => a.change && (findChange(a.change) || {id: a.change})), ...rows.map(x => x.change && (findChange(x.change) || {id: x.change}))].map(changeRepo), byRepo)
    || (named.size === 1 ? [...named][0] : "")
    || first([...repos, ...agents.map(a => a.repo), parent && parent.repo, pf.repo], byRepo)
    || first([...paths, ...agents.map(a => a.worktree), pf.worktree], p => productOfPath(products, p));
  return inherit ? inherited() || placed() : placed() || inherited();
}
const only = list => list.length === 1 ? list[0] : null;
