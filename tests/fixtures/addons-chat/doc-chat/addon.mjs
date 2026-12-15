// An in-app chat add-on (docs/add-ons.md "Chats"). An app keeps one chat per document its user has open; this add-on
// tells the bridge which chat keys those are (they run lean) and hands a terminal row to the chat of the document its
// sender had open: by the read-only helper's own verdict, or when asked at its route. Everything that is one app's
// vocabulary is in config.json beside this file, so the same code serves the tests (tests/fixtures/addons-chat/) and
// a copy in <state>/local-addons/ with another config:
//   leanKeys     regexes (no flags): the chat keys that are document chats
//   apps         the apps whose clients run a handed-over message in the document's chat (the only ones the helper's
//                verdict may land in; the route works for a row of any app)
//   openLine     the <context> line that names the open document: `<openLine>: Title (path, where) …` or
//                `<openLine>: "Title" (…)`; pathLine: a line that gives the path alone (`<pathLine>: <path>`)
//   titleStrip   a regex cut from a path's last part to make a title
//   chatName, sentNote ({title}), flag   the words of its messages
//   verdictHead, verdictSys   the helper's extra verdict; sys (optional): the system text of a document chat, when
//                the host profile gives none (ctx.sys)
// POST <route> {id, target?, text?, from?}: hand row id over. → {id, app, target, title, note, chat}; 404 no such row,
// 409 already handed over or answered by the helper, 400 no open document named and no target given.
// What it writes: a short note to the row's app, then the words as a note of kind "chat" {song: the document's path
// (else its title), songTitle, tag, device, row}: the fields the BridgeChat client reads (swift ChatForwards.swift).
import fs from "node:fs";
import path from "node:path";

const esc = s => String(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// What a terminal row says about the document its sender had open. A native client prefixes its words with "[App] ".
// → {target (the path when known, else the title; null when none is open), title, tag, text (the words alone)}
export function targetOf(rowText, cfg) {
  const all = String(rowText || "");
  const m = /<context>\n?([\s\S]*?)\n?<\/context>\s*/.exec(all);
  const ctx = m ? m[1] : "", body = (m ? all.slice(m.index + m[0].length) : all).trim();
  const tagM = /^\[([^\]\n]{1,40})\]\s+/.exec(body);
  const tag = tagM ? tagM[1] : null, text = tagM ? body.slice(tagM[0].length).trim() : body;
  const open = esc(cfg.openLine);
  const pathLine = cfg.pathLine ? new RegExp("^" + esc(cfg.pathLine) + ":\\s*(\\S+)", "m").exec(ctx) : null;
  const quoted = new RegExp("^" + open + ":\\s*\"([^\"\\n]+)\"", "m").exec(ctx);
  const plain = quoted ? null : new RegExp("^" + open + ":\\s*(.+?)\\s*\\(([^,()\\n]+),", "m").exec(ctx);
  const title = quoted ? quoted[1].trim() : plain ? plain[1].trim() : null;
  const target = pathLine ? pathLine[1] : plain ? plain[2].trim() : title;
  return {target: target || null, title: title || target || null, tag, text};
}

export function readConfig(dir) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, "config.json"), "utf8"));
  const str = (k, d) => typeof j[k] === "string" && j[k].trim() ? j[k] : d;
  return {
    leanKeys: (Array.isArray(j.leanKeys) ? j.leanKeys : []).map(s => new RegExp(String(s))),
    apps: (Array.isArray(j.apps) ? j.apps : []).map(String),
    openLine: str("openLine", "open document"), pathLine: str("pathLine", ""),
    titleStrip: j.titleStrip ? new RegExp(String(j.titleStrip), "i") : null,
    chatName: str("chatName", "document chat"), sentNote: str("sentNote", "→ sent to the chat for {title}"), flag: str("flag", "a target"),
    verdictHead: str("verdictHead", "CHAT"), verdictSys: str("verdictSys", ""), sys: str("sys", ""),
  };
}

export default function create(ctx) {
  const cfg = readConfig(ctx.dir);
  const route = JSON.parse(fs.readFileSync(path.join(ctx.dir, "addon.json"), "utf8")).routes[0];
  const apps = cfg.apps.map(a => ctx.appId(a));
  const sys = ctx.sys || cfg.sys || undefined;

  // Hand the row over: the row's app gets a short note (o.text, or the default) and then the words as a kind "chat"
  // note; the row is done and read. o.helper hides it from the watcher (the helper's own hand-off). null: no target.
  function forward(row, o = {}) {
    const tgt = targetOf(row.text, cfg);
    const target = String(o.target || tgt.target || "").trim();
    if (!target) return null;
    const last = target.split("/").pop();
    const title = o.target && o.target !== tgt.target ? (cfg.titleStrip ? last.replace(cfg.titleStrip, "") : last) : tgt.title || target;
    const from = o.from || "terminal";
    const note = ctx.notes.add(o.text || cfg.sentNote.replaceAll("{title}", title), from, row.app);
    const chat = ctx.notes.add(tgt.text || row.text, from, row.app, {kind: "chat", song: target, songTitle: title, ...(tgt.tag ? {tag: tgt.tag} : {}), ...(row.device ? {device: row.device} : {}), row: row.id}); // device: only the sender's own device runs it (two devices poll the same inbox)
    ctx.terminal.mark(row.id, {done: Date.now(), answered: note.id, chat: chat.id, ...(o.helper ? {helper: true, hold: 0} : {})});
    ctx.terminal.read(row.id);
    ctx.log(`terminal #${row.id} [${ctx.appId(row.app)}] to the ${cfg.chatName} for ${title} (${target})${o.helper ? " by helper" : ""}: note #${note.id}, chat #${chat.id}`);
    return {target, title, note, chat, text: tgt.text || row.text};
  }
  const one = (x, n) => String(x).replace(/\s+/g, " ").trim().slice(0, n);

  return {
    status: () => ({installed: true, assets: []}),
    chatKind: key => cfg.leanKeys.some(re => re.test(key)) ? {lean: true, ...(sys ? {sys} : {})} : null,
    // offered only for a row from one of its apps whose <context> names an open document: a wrong verdict silently
    // turns a request into an edit, so the row must name the document and carry words
    routeVerdict(row) {
      if (!cfg.verdictSys || !apps.includes(ctx.appId(row.app))) return null;
      const t = targetOf(row.text, cfg);
      if (!t.target || !t.text) return null;
      return {head: cfg.verdictHead, sys: cfg.verdictSys, run: r => { const f = forward(r, {helper: true}); return f ? `FORWARDED #${r.id} [${r.app}] to the ${cfg.chatName} for ${f.title}: ${one(f.text, 300)}` : null; }};
    },
    async handle(req, res, url, {json}) {
      if (url.pathname !== route || req.method !== "POST") return false;
      let raw = ""; for await (const c of req) { raw += c; if (raw.length > 65536) return json(res, 413, {error: {message: "too large"}}), true; }
      let b; try { b = JSON.parse(raw); } catch { return json(res, 400, {error: {message: "bad JSON"}}), true; }
      const row = ctx.terminal.row(b && b.id);
      if (!row) return json(res, 404, {error: {message: "no terminal row #" + (b && b.id) + " (older than the last 200?)"}}), true;
      if (row.chat) return json(res, 409, {error: {message: "#" + row.id + " was already sent to the " + cfg.chatName + " (note #" + row.chat + ")"}}), true;
      if (row.helper) return json(res, 409, {error: {message: "#" + row.id + " was already answered by the helper; nothing to do"}}), true;
      const r = forward(row, {target: String(b.target || "").trim(), text: String(b.text || "").trim(), from: b.from});
      if (!r) return json(res, 400, {error: {message: "#" + row.id + " names no " + cfg.openLine + " in its <context>; pass " + cfg.flag + " <path>"}}), true;
      return json(res, 200, {id: row.id, app: ctx.appId(row.app), target: r.target, title: r.title, note: r.note.id, chat: r.chat.id}), true;
    },
  };
}
