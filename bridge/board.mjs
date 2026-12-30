// bridge/board.mjs: the web board's server rules (#1981-#1985; plan docs/plans/2026-12-09-web-board-purescript.md,
// with its review R1-R6). Pure helpers only: server.mjs calls them, so the rules can be read and tested in one place.
//
// The board is a PureScript page served by the bridge at /board/ (built files in bridge/board/). Under the browser lock
// (--web none) a page may not call the bridge at all; the board gets through with a KEY: random bytes (never logged,
// never in a URL, a cookie, JSON or JavaScript), written into the HTML document the bridge serves to a browser on this
// Mac, and sent back by the page in the x-board-key header. The key only lifts the lock's page half; a --token, when
// set, is still required (review R1). The key is kept in <state-dir>/board-key (mode 0600) and reused at the next start,
// so an open board reconnects by itself after a restart (2026-12-12, msg 262; review S1 revised): a new one only
// with --rotate-board-key / BRIDGE_ROTATE_BOARD_KEY=1, or when the file is missing or unreadable.
import crypto from "node:crypto";
import nodeFs from "node:fs";
import nodePath from "node:path";
import {DEFAULT_APP, currentApp} from "../tools/apps.mjs";
import {shownText, replyWho} from "./served.mjs";
import {WATCHER_TABLE} from "./watchers.mjs";
import {parseGroup} from "./todos.mjs";
import {threadOrder, askWork, askText} from "../views/thread.mjs";
import {cleanName, cleanVersion, deviceKey} from "../views/origin.mjs";
// A quote as served: `who` filled for one stored before the bridge named it (to-do #195: the clients name none themselves).
export const servedQuote = q => q && typeof q === "object" && !q.who ? {...q, who: replyWho(q)} : q;

export const makeBoardKey = () => crypto.randomBytes(32).toString("base64url");

const KEY_SHAPE = /^[A-Za-z0-9_-]{43}$/;

// The board key at start: the kept one (file mode put back to 0600 if it drifted), or a new one written 0600 (a temp
// file renamed into place, so a crash never leaves half a key). rotate: always a new one. A state dir that cannot be
// written still gets a key, in memory only for this start (note says so; never the key itself).
// Returns {key, how: "kept" | "new" | "rotated", note}.
export function boardKeyAt(file, {rotate = false, fs = nodeFs, make = makeBoardKey} = {}) {
  if (!rotate) {
    try {
      const st = fs.lstatSync(file);
      const text = st.isFile() ? fs.readFileSync(file, "utf8").trim() : "";
      if (KEY_SHAPE.test(text)) {
        if ((st.mode & 0o777) !== 0o600) try { fs.chmodSync(file, 0o600); } catch {}
        return {key: text, how: "kept", note: ""};
      }
    } catch {}
  }
  const key = make();
  try {
    fs.mkdirSync(nodePath.dirname(file), {recursive: true});
    const tmp = file + "." + process.pid + ".tmp";
    fs.writeFileSync(tmp, key + "\n", {mode: 0o600});
    fs.chmodSync(tmp, 0o600); // the umask could have taken bits away, never added: this only makes sure
    fs.renameSync(tmp, file);
    return {key, how: rotate ? "rotated" : "new", note: ""};
  } catch (err) {
    return {key, how: rotate ? "rotated" : "new", note: "could not keep the board key (" + String(err.code || err.message).slice(0, 40) + "): a new one at every start"};
  }
}

// --rotate-board-key, or BRIDGE_ROTATE_BOARD_KEY=1/true/yes/on: make a new key at this start (every open board then
// shows "The bridge restarted. Reload to reconnect").
export const rotateBoardKeySetting = (flag, env) => !!flag || ["1", "true", "yes", "on"].includes(String(env || "").trim().toLowerCase());

// Constant-time compare; timingSafeEqual throws on unequal lengths, so the length is checked first (review R4e).
export function keyEquals(given, key) {
  if (typeof given !== "string" || typeof key !== "string" || !key) return false;
  const a = Buffer.from(given), b = Buffer.from(key);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// The served files: a fixed list, never a directory walk. path -> [file name, content type].
export const BOARD_FILES = {
  "/board/": ["index.html", "text/html; charset=utf-8"],
  "/board/index.html": ["index.html", "text/html; charset=utf-8"],
  "/board/board.js": ["board.js", "text/javascript; charset=utf-8"],
  "/board/board.css": ["board.css", "text/css; charset=utf-8"],
  "/board/icon.png": ["icon.png", "image/png"], // the tab icon: the Roundhouse icon (chat bubble + turntable, board/static), 64 px, rounded corners
  "/board/apple-touch-icon.png": ["apple-touch-icon.png", "image/png"], // the same at 180 px
  "/board/notify.js": ["notify.js", "text/javascript; charset=utf-8"], // browser notifications (docs/plans/2026-12-11-agent-notify.md)
};

export const BOARD_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
// A browser board's live profile on another bridge (to-do #351): the page is loaded as /board/?link=<origin> (the relay's,
// or the other bridge's address), and its connect-src gains exactly that origin and its WebSocket twin. Only a plain
// http(s) origin (scheme, host, port; no user, path, query or fragment) is taken; anything else: null (no change).
export function linkOriginOf(raw) {
  const s = String(raw == null ? "" : raw).trim();
  if (!s || s.length > 200) return null;
  let u; try { u = new URL(s); } catch { return null; }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password || u.search || u.hash || (u.pathname !== "/" && u.pathname !== "")) return null;
  if (s.replace(/\/$/, "") !== u.origin) return null; // written exactly as its origin: nothing a CSP source could read differently
  return u.origin;
}
export const boardCsp = link => {
  const o = linkOriginOf(link);
  return o ? BOARD_CSP.replace("connect-src 'self'", "connect-src 'self' " + o + " " + o.replace(/^http/, "ws")) : BOARD_CSP;
};
const FILE_HEADERS = {"cache-control": "no-store", "x-content-type-options": "nosniff", "cross-origin-resource-policy": "same-origin", "referrer-policy": "no-referrer"};
// Every board file; the document also gets the CSP, COOP and x-frame-options (review S3). link: the ?link of the page (boardCsp).
export function boardFileHeaders(contentType, isDocument, link = null) {
  return {"content-type": contentType, ...FILE_HEADERS, ...(isDocument ? {"content-security-policy": boardCsp(link), "cross-origin-opener-policy": "same-origin", "x-frame-options": "DENY"} : {})};
}

// Rule 2: a board file is served only to the browser's own load of it: Origin absent or exactly this bridge's own
// http://<Host> (a module script tag sends its page's Origin even on the same origin), Sec-Fetch-Site absent / none /
// same-origin (a typed address, a bookmark, a reload, the page's own script and style tags), and never into a frame.
// [status, message] or null.
export function staticError(h) {
  if (h.origin != null && h.origin !== "http://" + String(h.host || "")) return [403, "the board is not served to another page"];
  const site = h["sec-fetch-site"];
  if (site != null && site !== "none" && site !== "same-origin") return [403, "the board is not served to another site or port: open it by its address"];
  if (["iframe", "frame", "embed", "object"].includes(String(h["sec-fetch-dest"] || ""))) return [403, "the board is never shown inside another page"];
  return null;
}
// Review S4: a link to the board clicked on another page is a cross-site navigation. That one case gets a small keyless
// page (no key, same headers) with a same-origin link, so a click from it loads the board.
export const isForeignNavigation = h => h.origin == null && ["cross-site", "same-site"].includes(String(h["sec-fetch-site"] || "")) && String(h["sec-fetch-mode"] || "") === "navigate" && ["", "document"].includes(String(h["sec-fetch-dest"] || ""));
export const OPEN_PAGE = "<!doctype html><meta charset=\"utf-8\"><title>Roundhouse</title><link rel=\"icon\" href=\"data:,\"><p>This link came from another page. <a href=\"/board/\">Open the board</a></p>\n";
// Review S2: the key goes only into a document load (not a fetch of the HTML by a script, which a same-origin page could
// do anyway, but this keeps the key out of everything that is not the page itself).
export const isDocumentLoad = h => ["", "document"].includes(String(h["sec-fetch-dest"] || "")) && ["", "navigate"].includes(String(h["sec-fetch-mode"] || ""));
// The Host header's name, without the port (an IPv6 literal keeps its brackets), lower case.
export const hostName = host => { const h = String(host || "").trim().toLowerCase(); return h.startsWith("[") ? h.slice(0, h.indexOf("]") + 1) : h.replace(/:\d+$/, ""); };
// The key is filled in, and a keyed request accepted, only when the page was loaded by an IP literal: "localhost" can
// resolve to ::1, where another account on this Mac could bind the same port and be handed the board's origin (code
// review should-fix 1). A document load by localhost is sent to 127.0.0.1 instead (boardLocalRedirect).
export const isIpHost = host => { const n = hostName(host); return /^\d{1,3}(\.\d{1,3}){3}$/.test(n) || /^\[[0-9a-f:.]+\]$/.test(n); };
// The address a document load of http://localhost:<port>/board/... goes to (302), or null.
export function boardLocalRedirect(h, pathname, listenHost) {
  if (hostName(h.host) !== "localhost" || !isDocumentLoad(h)) return null;
  const port = (/:(\d+)$/.exec(String(h.host || "").trim()) || [])[1];
  return "http://" + (listenHost === "::1" ? "[::1]" : "127.0.0.1") + (port ? ":" + port : "") + pathname;
}
// Rule 3: the key, filled into the page's meta tag. The key is base64url, so it never needs escaping.
export const fillKey = (html, key) => html.replace('<meta name="board-key" content="">', `<meta name="board-key" content="${key}">`);

// The board list (review R4a): method + exact pathname, string equality against a fixed table. Never a prefix, never a
// pattern. Batch 1: the panels' reads, the thread, and the one write (a chat message, narrowed by boardMessage).
// Batch 2 adds BOARD_ID_ROUTES below. #2002 adds his tapback on a note (narrowed by boardReact; only a note in the
// board's own thread).
export const BOARD_ROUTES = new Set([
  "GET /v1/agents", "GET /v1/todos", "GET /v1/todos/graph", "GET /v1/changes", "GET /v1/jira", "GET /v1/stories", "GET /v1/status", "GET /v1/board/thread", "GET /v1/board/notices",
  "POST /v1/terminal", "POST /v1/inbox/react", "POST /v1/shot", "POST /v1/file", "POST /v1/todos/seen", "POST /v1/todos/later", "GET /v1/bridge/settings", "GET /v1/watchers", "GET /v1/processes", "GET /v1/addons", "GET /v1/tokens",
  "POST /v1/board/origins", // story #625: a device's name, an app left out of the main chat; his own tap (actor rule "origins")
  "POST /v1/board/tabs", // to-do #1007: Hide this tab / Show (Settings > Hidden tabs), his own tap (actor rule "tabs")
  "POST /v1/installs", // to-do #3300: when new versions go on (Settings > New versions), and Install on the Work tab, his own tap (actor rule "installs")
  "GET /v1/board/search", // story #326: search everything (bridge/search.mjs); the chat part only in the caller's own thread
  "POST /v1/board/dismissed", // to-do #1039: Dismiss on a Just finished row, his own tap (actor rule "dismiss-finished")
  "POST /v1/board/seen", // to-do #2424: the chat seen up to a note's time, so the icon's unread badge drops (actor rule "chat-seen")
  "POST /v1/board/star", "GET /v1/board/stars", // story #212: star a chat message, his own tap (actor rule "star"); the Starred list (bridge/stars.mjs)
  "GET /v1/board/pictures", // story #592: every picture of the caller's own thread, paged (bridge/pictures.mjs)
  "GET /v1/board/transcript", // story #152: Save transcript (Settings > General), his own tap (actor rule "transcript"; bridge/transcript.mjs)
  "GET /v1/diff", // story #322: Changes on a Work or MRs row (bridge/diff.mjs): read only, from git, only when he taps
  "POST /v1/session/compact", // to-do #516: Compact, his own tap (actor rule "compact"; bridge/compact.mjs); the app's board too (#1492)
  "POST /v1/session/clear", "POST /v1/session/restart", // story #357: Clear and Restart beside Compact, his own tap (actor rule "session-reset"); the app's board too (to-do #1834)
  "POST /v1/stories/order", // story #399: his drag on the Plan's Up next (actor rule "story-order"); the app's board too (to-do #2494)
  "POST /v1/todos/order", // to-do #2496: his drag of a to-do there (actor rule "todo-order"); the app's board too (to-do #2494)
]);
// Batch 2 (plan steps 13-15): the routes with an id in the path. Still method + the WHOLE pathname: each pattern is
// anchored at both ends and its id part is the route's own id syntax (a to-do number, an ask id, an image id), so no
// prefix, no extra segment, no dot-segment and no escape can match. What each may do is narrowed again in its route
// (boardTodoAction: done / undo / seen only; boardAnswer: a question card only).
export const BOARD_ID_ROUTES = [
  ["POST", /^\/v1\/todos\/[1-9][0-9]{0,8}\/action$/], // tick / un-tick
  ["POST", /^\/v1\/asks\/[A-Za-z0-9_-]{8,64}$/],       // answer a question card
  ["GET", /^\/v1\/images\/img_[a-z0-9]{6,40}$/],        // a picture in a note or an agent row
  ["POST", /^\/v1\/agents\/[\w.:-]{1,64}\/wrong$/],     // "This is wrong" on a Work row (docs/plans/2026-12-11-work-reconcile.md): closes it, files a to-do
  ["POST", /^\/v1\/agents\/[\w.:-]{1,64}\/react$/],     // ❓ on a Work row (story #170): a REACTION line to the main session, ❓ only
  ["GET", /^\/v1\/agents\/[\w.:-]{1,64}\/output$/],     // Show output on an agent row (story #306): its last few messages and tools, read only when asked
  ["POST", /^\/v1\/processes\/[\w.-]{1,100}\/stop$/],     // Stop on a row of the Processes list (story #569): his tap, one recorded process
  ["GET", /^\/v1\/watchers\/[a-z0-9][a-z0-9_-]{0,39}$/], // a watcher's card (to-do #710): what it watches, its last passes; read only
  ["POST", /^\/v1\/watchers\/own-[a-z0-9][a-z0-9-]{0,35}$/], // story #432: your own watcher on or off (the route takes only {on} from the app's board; its command is the Mac's board's)
  ["GET", /^\/v1\/shots\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z(-[1-9]\d?)?\.(png|jpg)$/], // a picture he sent (docs/plans/2026-12-11-board-send-pictures.md): the bridge's own file names only
];
// Phone pairing (bridge/phonerelay.mjs): the Mac's keyed board only, never the app's board (APP_BOARD_ROUTES has none of
// them). The routes answer 404 while phone approvals are off.
export const BOARD_PHONE_ROUTES = new Set(["GET /v1/phone", "POST /v1/phone/pair", "POST /v1/phone/forget"]);
// Story #277: a file dropped from Finder is already on this Mac; the keyed board (a browser on this Mac) asks for its path
// (bridge/files.mjs dropPaths). Never the app's board, never the relay: they have no Finder to ask.
export const BOARD_LOCAL_ROUTES = new Set(["POST /v1/board/paths"]);
export const boardLocalRouteOk = (method, pathname) => BOARD_LOCAL_ROUTES.has(String(method) + " " + String(pathname));
// Bridge settings and restart (to-do #290, bridge/settings.mjs): saving and restarting are the Mac's keyed board's only
// (the app sends them through the relay signed with Face ID, never as a board call); reading them is on both lists.
// The code host (story #175, bridge/codehost.mjs): changed from the Mac's keyed board only; both boards read it on GET
// /v1/watchers?settings=1 (its codeHost part), so no read route is added to either list.
export const BOARD_ADMIN_ROUTES = new Set(["POST /v1/bridge/settings", "POST /v1/bridge/restart", "POST /v1/code-host", "POST /v1/tokens/switches", "POST /v1/tokens/pace", "POST /v1/changes/autofix", "POST /v1/pacing"]); // token switches: story #194; plan pacing: story #191; auto-fix: story #327; pacing rules: to-do #1952
// Watchers (bridge/watchers.mjs, to-do #483): turning one on or off, its settings and Run now are the Mac's keyed board's
// only (the app's board shows them read-only). The id is one of the bridge's own watchers: made from WATCHER_TABLE, so a new
// watcher's switch works on the board without a second list (worktrees was missing from a hand-written one).
export const BOARD_ADMIN_ID_ROUTES = [["POST", new RegExp("^/v1/watchers/(" + WATCHER_TABLE.map(w => w.id).join("|") + ")(/run)?$")],
  ["POST", /^\/v1\/watchers\/(own|own-[a-z0-9][a-z0-9-]{0,35}\/run)$/]]; // story #432: add a watcher of your own; Run now on one
// Add-ons (bridge/addons.mjs, docs/add-ons.md): one add-on's switch, settings and jobs are the Mac's keyed board's only
// (Settings > Add-ons; the list itself, GET /v1/addons, is on both boards: the app's shows it read-only). The id is the
// add-on id syntax, the whole pathname; the route itself answers 404 for an unknown one.
export const BOARD_ADDON_ROUTES = [["POST", /^\/v1\/addons\/[a-z][a-z0-9-]{1,30}(\/(install|update|uninstall|check|cancel))?$/], ["DELETE", /^\/v1\/addons\/[a-z][a-z0-9-]{1,30}\/job$/]];
export const boardRouteOk = (method, pathname) => BOARD_ROUTES.has(String(method) + " " + String(pathname)) || BOARD_PHONE_ROUTES.has(String(method) + " " + String(pathname)) || BOARD_ADMIN_ROUTES.has(String(method) + " " + String(pathname)) ||
  [...BOARD_ID_ROUTES, ...BOARD_ADMIN_ID_ROUTES, ...BOARD_ADDON_ROUTES].some(([m, re]) => m === String(method) && re.test(String(pathname)));

// The app's board (docs/plans/2026-12-11-native-shell.md, step 2, D1): the bundled board inside the iPad app sends every
// request through native code, which adds `x-nr-board: app` (plus x-nr-app, x-nr-device and the token when there is one).
// The header is a marker, not a credential: it only NARROWS (the board's bodies and caps, never a decision, never
// notices) and adds exactly the two board-only routes, GET /v1/board/thread and POST /v1/agents/<id>/wrong. What keeps a
// browser out is appBoardHeaderError below. No key, never req.board.
export const APP_BOARD_HEADER = "x-nr-board", APP_BOARD_VALUE = "app";
// Written out, not derived: BOARD_ROUTES without GET /v1/board/notices, plus POST /v1/pacing (a test pins the
// equality, so a route added to the board later is a choice made here). The app's native relay (swift BoardRelay) and a
// paired browser (board/src/Bridge/Link.js) keep the same list. The id routes are BOARD_ID_ROUTES, all nine.
export const APP_BOARD_ROUTES = new Set([
  "GET /v1/agents", "GET /v1/todos", "GET /v1/todos/graph", "GET /v1/changes", "GET /v1/jira", "GET /v1/stories", "GET /v1/status", "GET /v1/board/thread",
  "POST /v1/terminal", "POST /v1/inbox/react", "POST /v1/shot", "POST /v1/file", "POST /v1/todos/seen", "POST /v1/todos/later", "GET /v1/bridge/settings", "GET /v1/watchers", "GET /v1/processes", "GET /v1/addons", "GET /v1/tokens",
  "POST /v1/board/origins", // story #625: a device's name, an app left out of the main chat; his own tap (actor rule "origins")
  "POST /v1/board/tabs", // to-do #1007: Hide this tab / Show (Settings > Hidden tabs), his own tap (actor rule "tabs")
  "POST /v1/installs", // to-do #3300: when new versions go on (Settings > New versions), and Install on the Work tab, his own tap (actor rule "installs")
  "GET /v1/board/search", // story #326: search everything (bridge/search.mjs); the chat part only in the caller's own thread
  "POST /v1/board/dismissed", // to-do #1039: Dismiss on a Just finished row, his own tap (actor rule "dismiss-finished")
  "POST /v1/board/seen", // to-do #2424: the chat seen up to a note's time, so the icon's unread badge drops (actor rule "chat-seen")
  "POST /v1/board/star", "GET /v1/board/stars", // story #212: star a chat message, his own tap (actor rule "star"); the Starred list (bridge/stars.mjs)
  "GET /v1/board/pictures", // story #592: every picture of the caller's own thread, paged (bridge/pictures.mjs)
  "GET /v1/board/transcript", // story #152: Save transcript (Settings > General), his own tap (actor rule "transcript"; bridge/transcript.mjs)
  "GET /v1/diff", // story #322: Changes on a Work or MRs row (bridge/diff.mjs): read only, from git, only when he taps
  "POST /v1/session/compact", // to-do #516: Compact, his own tap (actor rule "compact"; bridge/compact.mjs); the app's board too (#1492)
  "POST /v1/session/clear", "POST /v1/session/restart", // to-do #1834: Clear and Restart, a paired device's tap only, as Compact (actor rule "session-reset")
  "POST /v1/pacing", // to-do #2489: the usage popover's Pacing (Auto, Manual, Pin), a paired device's tap only (actor rule "pacing"); on the Mac's keyed board it is BOARD_ADMIN_ROUTES'
  "POST /v1/stories/order", "POST /v1/todos/order", // to-do #2494: moving a story or a to-do on the Plan, a paired device's move only (actor rules "story-order", "todo-order")
]);
// What the board's page fetches that the app's board never may, by path, each with why (to-do #321, the seed of #305's
// parity test): tests/relay-parity.test.mjs reads every "../v1/..." the board's source fetches and holds each one to
// "reachable on the app's board (so through the relay)" or "named here". A path the board starts to fetch is a choice made
// here or in APP_BOARD_ROUTES, never a picture or button that silently fails on the iPad.
export const APP_BOARD_MAC_ONLY = Object.freeze({
  "/v1/board/paths": "a file dropped from Finder is already on the Mac: only the Mac's own board asks for its path (story #277); the app uploads the file instead (POST /v1/file)",
  "/v1/phone/pair": "pairing shows its QR code on the Mac's own board: the phone scans it, it never pairs itself",
  "/v1/phone/forget": "forgetting a device is the Mac's board's, or the app's with Face ID (an admin envelope, op forget: bridge/phonerelay.mjs adminCheck), never a board call",
  "/v1/addons/echo/install": "an add-on is turned on or off, set up, installed, updated and removed from the Mac's own board (Settings > Add-ons): an install downloads gigabytes and runs a script; the app's board shows the list and live progress read-only",
  "/v1/bridge/restart": "the app restarts the bridge with a Face ID-signed admin envelope (bridge/phonerelay.mjs adminCheck), never a board call",
  "/v1/tokens/switches": "the token switches (story #194) change what the bridge and its hook allow, so they are set from the Mac's own board (Settings > Tokens); the app's board reads GET /v1/tokens and shows them read-only",
  "/v1/tokens/pace": "plan pacing (story #191) changes how many workers the coordinator may start, so it is turned on and its reading entered from the Mac's own board (Settings > Tokens); the app's board reads it on GET /v1/tokens and shows it read-only",
  "/v1/code-host": "the code host (story #175) is changed from the Mac's own board; the app's board reads it on GET /v1/watchers?settings=1 and shows it read-only",
  "/v1/changes/autofix": "auto-fix (story #327) lets the bridge file fix rows Claude spends tokens on, so a repo's switch is set from the Mac's own board (MRs > Filters) or by Claude there; the app's board reads it on GET /v1/changes and shows it read-only",});
export const appBoardRouteOk = (method, pathname) => APP_BOARD_ROUTES.has(String(method) + " " + String(pathname)) ||
  BOARD_ID_ROUTES.some(([m, re]) => m === String(method) && re.test(String(pathname)));
// The app's own native calls (not its board's page) that also go through the phone relay (to-do #305): push
// registration, so the bridge's APNs pushes reach a phone that cannot reach the bridge (docs/apns.md; APNs is the
// bridge's outbound call to Apple), and dictation's Whisper pass (the probe, the clip, the "sent" note, the person's own words; docs/transcribe.md).
// Only the paired phone's rpc reaches them with x-nr-board: app (appBoardGate checks x-nr-rpc first): the board's page
// never does (the app's BoardRelay keeps its own list, and a direct board request with the header is refused as before).
// The native chat window of the other apps (to-do #349) too: a chat turn (POST
// /v1/chat/completions, answered at once with its job id through the relay; the app then reads the job), the job's
// reads, the model list, the Worker inbox and the Front Desk's window. And (to-do #369) Stop on a chat job (DELETE
// /v1/jobs/<id>) and a chat's usage line (GET /v1/sessions/<key>): both need only the token on the direct road too.
// Clear (DELETE /v1/sessions/<key>) and compact stay direct-only. And (to-do #443) Write part (bridge/addons/write-part/addon.mjs,
// optional): the writers' list, a job's start, reads, cancel and kept vote, which need only the token on the direct road
// too; a start's JSON goes in pieces up to the parts' own body cap (bridge/phonerelay.mjs RPC_WRITE_PART_MAX). The relay
// carries GET, POST and, only here, DELETE.
export const APP_NATIVE_RELAY_ROUTES = new Set(["GET /v1/jobs", "POST /v1/apns/register", "POST /v1/transcribe", "GET /v1/transcribe/words",
  "POST /v1/chat/completions", "GET /v1/models", "GET /v1/inbox", "GET /v1/desk", "GET /v1/parts",
  "POST /v1/app-key"]); // to-do #3653: this app's own key for the direct road (server.mjs pairRoute: only for the signed call of a paired app)
export const PARTS_JOB_RE = /^\/v1\/parts\/\d{8}-\d{6}-[a-z0-9]{4}$/; // a Write part job (bridge/addons/write-part/addon.mjs ID_RE)
export const APP_NATIVE_RELAY_ID_ROUTES = [
  ["POST", /^\/v1\/transcribe\/\d{8}-\d{6}-[a-z0-9]{4}\/sent$/], // keep the clip of a dictation that was sent (bridge/addons/dictation/addon.mjs CLIP_RE)
  ["GET", /^\/v1\/jobs\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/], // a chat job's read (the bridge's own x-nr-job rule; never "." or "..")
  ["DELETE", /^\/v1\/jobs\/[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}$/], // Stop: the chat job ends on the Mac too (to-do #369; the token alone, as direct)
  ["GET", /^\/v1\/sessions\/(?!\.\.?$)[A-Za-z0-9._~%!$&'()*+,;=:@-]{1,480}$/], // a chat's usage line (to-do #369): the key path-escaped, one segment, never "." or ".."
  ["GET", PARTS_JOB_RE], ["POST", PARTS_JOB_RE], ["DELETE", PARTS_JOB_RE], // Write part (to-do #443): a job's read, start and cancel
  ["POST", /^\/v1\/parts\/\d{8}-\d{6}-[a-z0-9]{4}\/kept$/], // and the take kept from a finished job
];
export const appNativeRelayRouteOk = (method, pathname) => APP_NATIVE_RELAY_ROUTES.has(String(method) + " " + String(pathname)) ||
  APP_NATIVE_RELAY_ID_ROUTES.some(([m, re]) => m === String(method) && re.test(String(pathname)));
// Every other path the app's Swift code (swift/Sources, app/App/Sources) calls on a bridge URL, by path, with why it does
// not go through the relay (tests/relay-parity.test.mjs reads every "/v1/..." in that code and holds each one to
// "reachable through the relay" or "named here"). A call the app starts to make is a choice made here or in a route list.
const NATIVE_CHAT = "the native chat window (BridgeChat's other apps); Roundhouse shows the board, whose chat goes through POST /v1/terminal";
export const APP_NATIVE_DIRECT_ONLY = Object.freeze({
  "/v1/sessions/s1/compact": NATIVE_CHAT + " (compact)",
  "/v1/terminal-prefs": NATIVE_CHAT + " (the Terminal tab's settings)",
  "/v1/app-state": NATIVE_CHAT + " (which tab is open, for the Mac's notices)",
  "/v1/deploy": NATIVE_CHAT + " (the Deploy hold of an app that deploys)",
  "/v1/usage": NATIVE_CHAT + " (the usage line); the board shows usage from GET /v1/status",
  "/v1/agents/w-1/action": "the native Agents panel (BridgeChat's other apps); its pause / stop go to the decision listener (decideUrl), a tailnet address the relay cannot reach; the board's Work rows use /wrong",
  "/v1/changes/filters": "the native Changes panel's filter editor (BridgeChat's other apps); the board does not edit filters",
  "/v1/changes/filters/dry-run": "the native Changes panel's filter editor (BridgeChat's other apps); the board does not edit filters",
  "/v1/app-key/proof": "asks one address whether it is this Mac, so it is always called at that address",
  "/v1/messages": "an AI company's own chat route (Anthropic, a key the person pasted: Connect your AI): sent from the device straight to the company, never to the bridge and never through the relay",
  "/v1/board/notices": "the 35 s long poll for agent notices (off by default): through the relay the bridge's APNs push (POST /v1/apns/register, relayed) and the board's own lanes carry them",
});
// The header half of an app's board request: exactly `app`; never with the key (a request is keyed or the app's, never
// both); no Origin; none of Sec-Fetch-Site / -Mode / -Dest (URLSession sends none; every browser fetch sends them, and a
// typed address, the one `none`, cannot carry a header). A message, or null.
export function appBoardHeaderError(h) {
  if (h[APP_BOARD_HEADER] !== APP_BOARD_VALUE) return "x-nr-board must be exactly \"app\"";
  if (h["x-board-key"] != null) return "a request is the keyed board's or the app's board's, never both";
  if (h.origin != null) return "the app's board never comes from a web page (Origin)";
  for (const k of ["sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"]) if (h[k] != null) return "the app's board never comes from a web page (" + k + ")";
  return null;
}
// The app's board's conversation: x-nr-app, required, a plain app id by boardAppOf's rule (never all, never front-desk).
export function appBoardAppOf(raw) {
  if (raw == null || String(raw).trim() === "") return {error: "the app's board names its app in x-nr-app"};
  const r = boardAppOf(String(raw).trim());
  return r.error ? {error: "x-nr-app " + JSON.stringify(String(raw).slice(0, 40)) + " is not a plain app id (never all or front-desk)"} : r;
}

// Rule 4, the header half of a keyed request (the caller adds fromThisMac, the Host rule and the token).
// Sec-Fetch-Site exactly same-origin (another port on 127.0.0.1 is same-site: refused); Origin absent or exactly this
// bridge's own http://<Host>.
export function keyedHeaderError(h) {
  if (String(h["sec-fetch-site"] || "") !== "same-origin") return "the board's requests come only from its own page (Sec-Fetch-Site same-origin)";
  if (h.origin != null && h.origin !== "http://" + String(h.host || "")) return "the board's requests come only from its own page (Origin)";
  return null;
}

// The board's app id for messages and the conversation (profile.boardApp; default chat = Roundhouse's thread). Refused
// (board off, a banner line) when it is all, the Front Desk or not a plain app id (review R4c).
export function boardAppOf(raw) {
  if (raw == null || raw === "") return {app: "chat"};
  const s = String(raw);
  if (!/^[a-z0-9][a-z0-9_.-]{0,39}$/i.test(s) || s === "all" || s === "front-desk") return {error: "profile.boardApp " + JSON.stringify(s.slice(0, 40)) + " is not a plain app id (never all or front-desk)"};
  return {app: s};
}

export const BOARD_BODY_MAX = 64 * 1024, BOARD_TEXT_MAX = 20000, BOARD_SENDS_PER_MIN = 30;
// A Terminal row's text (bridge/server.mjs terminalAdd, POST /v1/terminal): his messages were cut at 8000 in silence
// (to-do #1782, msg #1763). Now any message up to this is kept whole and a longer POST is refused (413), never cut;
// it sits above BOARD_TEXT_MAX (the composer's limit) so a message the board accepts always fits.
export const TERMINAL_TEXT_MAX = 50000;
// Batch 2's writes have their own caps (code review of batch 2): a page stuck in a loop cannot rewrite todos.json or
// flood the AI with answers. A refused write is not counted.
export const BOARD_TICKS_PER_MIN = 60, BOARD_ANSWERS_PER_MIN = 30, BOARD_REACTS_PER_MIN = 20;
// Unkeyed POST /v1/inbox/react (Roundhouse's call) has its own count of the same size: each real tapback wakes the AI.
// Only a real change is counted; a repeat (a retry) or a refusal is not.
export const INBOX_REACTS_PER_MIN = 20;
// The send: only text and replyTo are read from the body; everything else (app, fwd, src, label, shot, oneoff, device)
// is dropped. [status, message] on a refusal, else {text, replyTo}.
export function boardMessage(contentType, raw) {
  if (!/^application\/json\s*(;|$)/i.test(String(contentType || "").trim())) return {error: [415, "the board sends application/json"]};
  let b; try { b = JSON.parse(raw); } catch { return {error: [400, "bad JSON"]}; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return {error: [400, "bad JSON"]};
  const text = typeof b.text === "string" ? b.text.trim() : "";
  if (!text) return {error: [400, "a message needs text"]};
  if (text.length > BOARD_TEXT_MAX) return {error: [400, `a message is at most ${BOARD_TEXT_MAX} characters (this one is ${text.length})`]};
  return {text, replyTo: b.replyTo, ...(b.shell === "mac" ? {shell: "mac"} : {}), ...(b.tap === true ? {tap: true} : {}), ...(typeof b.answers === "boolean" ? {answers: b.answers} : {})}; // shell (to-do #340): the Mac app's window, a label only; tap (#3047): a button wrote it; answers (story #361): his reply answers its question (true) or only comments (false)
}
// The board's to-do write (batch 2, plan step 13): {action: "done" | "undo" | "seen"}, or {action: "priority", priority}
// (his priority chip: high | normal | low, checked here), and nothing else is read (no force: his tap is his choice).
// Delete, block, unblock, order (and anything new) are 403: the board never removes a row or changes what waits on what.
export const BOARD_TODO_ACTIONS = ["done", "undo", "seen", "priority", "dismiss", "step", "pass", "stale", "later", "back", "group", "pause", "resume", "drop"]; // pause / resume / drop: a recurring row (story #324; drop deletes only a recurring row, the bridge refuses it on any other) // group: his hand-made group (story #358) // later / back: Later and Bring back (story #253) // stale: his answer for one row a "Still want these?" row lists (bridge/todos.mjs staleSet) // pass: only "Back to Claude" (to: "claude") // step: a step's checkbox (to-do #295) // seen: Catch up (docs/plans/2026-12-11-todo-catch-up.md)
export function boardTodoAction(contentType, raw) {
  if (!/^application\/json\s*(;|$)/i.test(String(contentType || "").trim())) return {error: [415, "the board sends application/json"]};
  let b; try { b = JSON.parse(raw); } catch { return {error: [400, "bad JSON"]}; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return {error: [400, "bad JSON"]};
  if (!BOARD_TODO_ACTIONS.includes(b.action)) return {error: [403, "the board only ticks, un-ticks, dismisses, marks seen, ticks a step, moves a row to Later and back, groups it, pauses, resumes or drops a recurring row and sets the priority of a to-do"]};
  if (b.action === "group") { if (typeof b.group !== "string") return {error: [400, "group is {group: \"name\"} (\"\" takes it out of its group)"]}; try { return {action: "group", group: parseGroup(b.group) || "none"}; } catch (err) { return {error: [400, err.message]}; } }
  if (b.action === "priority") return ["high", "normal", "low"].includes(b.priority) ? {action: "priority", priority: b.priority} : {error: [400, "priority is high, normal or low"]};
  if (b.action === "pass") return b.to === "claude" ? {action: "pass", to: "claude", ...(typeof b.text === "string" && b.text.trim() ? {text: b.text.slice(0, 300)} : {})} : {error: [403, "the board only sends a row back to Claude"]};
  if (b.action === "stale") return Number.isInteger(b.row) && ["now", "notbefore", "drop"].includes(b.do) ? {action: "stale", row: b.row, do: b.do, ...(typeof b.notBefore === "string" ? {notBefore: b.notBefore.slice(0, 40)} : {})} : {error: [400, "stale is {row: n, do: now|notbefore|drop, notBefore?}"]};
  if (b.action === "step") return Number.isInteger(b.step) && b.step >= 1 && typeof b.done === "boolean" ? {action: "step", step: b.step, done: b.done, ...(typeof b.value === "string" ? {value: b.value.slice(0, 1000)} : {})} : {error: [400, "step is {step: n, done: true|false, value?}"]};
  return {action: b.action};
}
// The board's answer to a question card (batch 2, plan step 14): the shape Roundhouse sends (BridgeClient.answer: the
// text-keyed `answers` and the by-index `byIndex`); nothing else is read (no app: the Answered note goes to the card's
// own app; no decision: a question is answered, never allowed). The caller has already refused every card that is not a question.
export function boardAnswer(contentType, raw) {
  if (!/^application\/json\s*(;|$)/i.test(String(contentType || "").trim())) return {error: [415, "the board sends application/json"]};
  let b; try { b = JSON.parse(raw); } catch { return {error: [400, "bad JSON"]}; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return {error: [400, "bad JSON"]};
  return {...(b.answers !== undefined ? {answers: b.answers} : {}), ...(b.byIndex !== undefined ? {byIndex: b.byIndex} : {})};
}

// His tapback from the board (#2002): {note, emoji} and nothing else is read (no app: the route keeps it to the board's
// own thread). The emoji itself is checked by the route's own rule (reactionOf), the same one Roundhouse's taps meet.
export function boardReact(contentType, raw) {
  if (!/^application\/json\s*(;|$)/i.test(String(contentType || "").trim())) return {error: [415, "the board sends application/json"]};
  let b; try { b = JSON.parse(raw); } catch { return {error: [400, "bad JSON"]}; }
  if (!b || typeof b !== "object" || Array.isArray(b)) return {error: [400, "bad JSON"]};
  const note = typeof b.note === "number" ? b.note : typeof b.note === "string" && /^[1-9][0-9]{0,8}$/.test(b.note) ? +b.note : NaN;
  if (!Number.isInteger(note) || note < 1) return {error: [400, "a reaction needs a note id"]};
  if (typeof b.emoji !== "string") return {error: [400, "a reaction needs an emoji (\"\" takes it off)"]};
  return {note, emoji: b.emoji};
}

// His pictures from the board (docs/plans/2026-12-11-board-send-pictures.md): POST /v1/shot, the apps' upload, with the
// board's own caps. The body is the raw bytes, declared image/png or image/jpeg (anything else 415, before a byte is
// read); the bridge still sniffs them. The page shrinks a big one first (Utils/Pictures.js), so 10 MB is plenty.
// One message takes MESSAGE_SHOTS_MAX pictures or files (the board's maxShots, the app's ShotText.max: tests/files.test.mjs
// holds the three to one number); the cap a minute leaves room for three full messages.
export const MESSAGE_SHOTS_MAX = 20;
export const BOARD_SHOT_MAX = 10 * 1024 * 1024, BOARD_SHOTS_PER_MIN = 3 * MESSAGE_SHOTS_MAX;
export function boardShotType(contentType) {
  const t = String(contentType || "").trim().toLowerCase();
  return t === "image/png" || t === "image/jpeg" ? null : [415, "the board sends a picture as image/png or image/jpeg"];
}
// At most n sends a minute; a refused send is not counted.
export function rateGate(n = BOARD_SENDS_PER_MIN, windowMs = 60000) {
  const at = [], prune = now => { while (at.length && now - at[0] >= windowMs) at.shift(); };
  const gate = (now = Date.now()) => { prune(now); if (at.length >= n) return false; at.push(now); return true; };
  gate.full = (now = Date.now()) => { prune(now); return at.length >= n; }; // a look that counts nothing (a refusal before a body is read)
  return gate;
}

// GET /v1/board/thread (review R2): the conversation for one app, his rows (the ones the app's own ticks list: acked,
// not a hand-off) and the notes, by time then kind then id. Without `before`: the newest window, whole, with a rev (a
// hash of the window) so a poll with ?since=<rev> answers {unchanged} and any tick, reaction, star or new row changes it.
// opts.stars (story #212): the "msg:<id>" / "note:<id>" keys starred in this app (bridge/stars.mjs starKeys).
// With `before` (a time in ms): the page of rows older than it. Reads only: no poll stamp, no delivery or read mark.
export function boardThread(terminalBox, inboxBox, app, opts) {
  const o = opts || {}, stars = o.stars instanceof Set ? o.stars : new Set(), limit = Math.max(1, Math.min(200, Math.floor(+o.limit) || 200)), before = +o.before || 0;
  const appOf = v => currentApp(String(v == null || v === "" ? DEFAULT_APP : v).replace(/[^\w.-]/g, "_").slice(0, 40) || DEFAULT_APP);
  const msgs = ((terminalBox && terminalBox.msgs) || []).filter(m => m && appOf(m.app) === app && m.acked && !m.fwd).map(m => ({
    kind: "msg", id: m.id, t: m.t, text: shownText(m.text, m.device), ...(m.replyTo ? {replyTo: servedQuote(m.replyTo)} : {}), ...(m.device ? {device: m.device} : {}),
    receivedAt: m.receivedAt || null, deliveredAt: m.deliveredAt || null, readAt: m.readAt || null, ...(m.reaction ? {reaction: m.reaction} : {}),
    ...(m.noReply ? {noReply: true} : {}), // #1554: read with no words back (--read --no-reply): the typing dots end
    ...(stars.has("msg:" + m.id) ? {starred: true} : {}), // story #212
    ...(m.origin && m.origin.label ? {origin: String(m.origin.label)} : {}), // to-do #340: where he sent it from; an older row has none
    ...fromView(m.origin, app), // story #625: the app and the device behind it, as they named themselves
  }));
  // to-do #958: his ❓ on a Work row (a kind:"reaction" row naming the row, never acked: the AI only hears it) is drawn
  // as his own message quoting that row, so Claude's answer in Chat has its question above it
  const asks = ((terminalBox && terminalBox.msgs) || []).filter(m => m && appOf(m.app) === app && m.kind === "reaction" && m.react && m.react.agent && !m.fwd).map(m => ({
    kind: "msg", id: m.id, t: m.t, text: askText(m.react.work), ask: askWork(m.react.work), // ask (thin bridge M9): the board makes the words (views/thread.mjs askWords); text stays for an older board
    replyTo: servedQuote({kind: "agent", id: 0, agent: String(m.react.agent), work: askWork(m.react.work), snippet: String(m.text || m.react.agent)}),
    receivedAt: m.receivedAt || null, deliveredAt: m.deliveredAt || null, readAt: m.readAt || null,
  }));
  const notes = ((inboxBox && inboxBox.notes) || []).filter(n => n && appOf(n.app) === app).map(n => ({
    kind: "note", id: n.id, t: n.t, from: String(n.from || "terminal"), text: String(n.text || ""), ...(n.routine ? {routine: true} : {}), ...(n.auto ? {auto: true} : {}),
    ...(n.reaction ? {reaction: n.reaction} : {}), ...(stars.has("note:" + n.id) ? {starred: true} : {}), ...(Array.isArray(n.images) && n.images.length ? {images: n.images} : {}), ...(n.replyTo ? {replyTo: servedQuote(n.replyTo)} : {}),
  }));
  let rows = [...msgs, ...asks, ...notes].sort(threadOrder); // the order the board draws (views/thread.mjs): the window, the page and rev are cut from it
  if (before) rows = rows.filter(r => r.t < before);
  const more = rows.length > limit;
  rows = rows.slice(-limit);
  const rev = crypto.createHash("sha256").update(JSON.stringify(rows)).digest("base64url").slice(0, 22);
  return {rev, rows, more};
}

// To-do #340: where one of his chat messages came from, stored on the row (`origin`) and shown by its time. One builder:
// the web board ("Web"; "Mac app" when the page runs in the Mac app's window and says so), a paired device through the relay (its kind browser: "Web"; else its name read as iPad, iPhone
// or Mac), an app talking to the bridge itself (the name it paired its key under, else "Mac app" on this Mac, else
// "App"), and a program on this Mac with no app headers ("Mac terminal"). null: nothing known, nothing shown.
// road: web | relay | app | terminal; name: the device's own name when there is one.
// To-do #3047: a device's name need not say what it is, so an app says its kind itself: `sent`, with the message
// (x-nr-device-kind, or the rpc's deviceKind through the relay), then `kept`, with its pairing, and only then the name.
export const DEVICE_KIND_HEADER = "x-nr-device-kind";
const KIND_LABELS = Object.freeze({iPad: "iPad", iPhone: "iPhone", Mac: "Mac app"});
export const deviceKindOf = v => typeof v === "string" && Object.hasOwn(KIND_LABELS, v) ? v : ""; // anything else: not said
export function deviceLabel(name) {
  const n = String(name == null ? "" : name);
  if (/ipad/i.test(n)) return "iPad";
  if (/iphone/i.test(n)) return "iPhone";
  if (/\bmac/i.test(n)) return "Mac app";
  return "";
}
// Story #625: an app also names itself (appName, version; its id is x-nr-app) and its device, with the message alone and
// with no other call. Stored as said, cleaned; the words are the board's (views/origin.mjs). The web board on this Mac
// has this Mac's own name; a browser through the relay the name it paired under. `called`: the name he gave the device,
// for Claude's line. What is not said is not stored.
export const APP_NAME_HEADER = "x-nr-app-name", APP_VERSION_HEADER = "x-nr-app-version", DEVICE_NAME_HEADER = "x-nr-device-name";
const said = v => { try { return decodeURIComponent(String(v == null ? "" : v).slice(0, 600)); } catch { return ""; } };
export const saidOf = h => ({appName: cleanName(said(h[APP_NAME_HEADER]), 40), version: cleanVersion(said(h[APP_VERSION_HEADER])), device: cleanName(said(h[DEVICE_NAME_HEADER]))});
export function originWith(o, {appId = "", appName = "", version = "", device = "", kind = "", macName = "", names = {}} = {}) {
  if (!o) return o;
  const web = o.road === "web", browser = o.road === "relay" && o.label === "Web";
  const dev = web ? cleanName(macName) : cleanName(device) || (browser ? o.name || "" : ""), k = web ? (dev ? "Mac" : "") : deviceKindOf(kind);
  const key = deviceKey(dev || o.name || ""), called = key && Object.hasOwn(names, key) ? names[key] : "";
  const app = web || browser ? {} : {...(/^[\w.-]{1,40}$/.test(appId) ? {app: appId} : {}), ...(appName ? {appName} : {}), ...(appName && version ? {version} : {})};
  return {...o, ...app, ...(dev ? {device: dev} : {}), ...(k ? {kind: k} : {}), ...(called ? {called} : {})};
}
// A row's `from` for the board: {app, version, device, kind, own}. own: sent from the app whose conversation this is, so
// there is no other app to leave it to. An older row: the device's name when it had one, and nothing else.
export function fromView(o, thread) {
  if (!o || typeof o !== "object") return {};
  const s = v => typeof v === "string" ? v : "", device = s(o.device) || (o.road === "terminal" ? "" : s(o.name)), app = s(o.appName);
  if (!device && !app) return {};
  return {from: {...(app ? {app} : {}), ...(s(o.version) ? {version: o.version} : {}), ...(device ? {device} : {}), ...(s(o.kind) ? {kind: o.kind} : {}), ...(!app || o.app === thread ? {own: true} : {})}};
}
export function originOf({board = false, shell = "", relay = null, app = false, thisMac = false, name = "", sent = "", kept = ""} = {}) {
  const nm = String(name == null ? "" : name).replace(/[^\x20-\x7e]/g, "").trim().slice(0, 60);
  const named = n => n ? {name: n} : {};
  const said = KIND_LABELS[deviceKindOf(sent) || deviceKindOf(relay ? relay.deviceKind : kept)] || "";
  if (board) return shell === "mac" ? {road: "web", label: "Mac app"} : {road: "web", label: "Web"};
  if (relay) {
    const rn = String(relay.name == null ? "" : relay.name).replace(/[^\x20-\x7e]/g, "").trim().slice(0, 60);
    return {road: "relay", label: relay.kind === "browser" ? (/android/i.test(rn) ? "Android" : "Web") : said || deviceLabel(rn) || "App", ...named(rn)};
  }
  if (app) return {road: "app", label: said || deviceLabel(nm) || (thisMac ? "Mac app" : "App"), ...named(nm)};
  if (thisMac) return {road: "terminal", label: "Mac terminal"};
  return null;
}

// GET /v1/inbox ticks (web board review R3, code review should-fix 3): a row's words go only to a client that did not
// send it (its x-nr-device differs; a row with no device, or a caller with none, keeps them as before), and at most
// TICK_TEXT_MAX characters with textCut: true, so a 30-row poll every few seconds stays small.
export const TICK_TEXT_MAX = 4000;
export const deviceIdOf = v => String(v == null ? "" : v).replace(/[^\w.-]/g, "").slice(0, 64);
export function tickText(m, callerDevice) {
  const me = deviceIdOf(callerDevice);
  if (me && m.device && m.device === me) return {};
  const t = String(m.text == null ? "" : m.text);
  return t.length > TICK_TEXT_MAX ? {text: t.slice(0, TICK_TEXT_MAX), textCut: true} : {text: t};
}

// #2019: the build of the board this bridge serves NOW, so an open page can see it is older and offer a reload. Read
// from bridge/board/SOURCE (the stamp board/tools/stamp.mjs writes, and embeds in board.js) at serve time, and read
// again only when the file's stat changes: a board rebuilt under a running bridge (a second Mac's case) is seen at
// the next poll, with no restart. A release is the same: whatever the bridge serves is the build. "" when there is none.
export const BUILD_RE = /^[0-9a-f]{16}$/;
export function buildReader(file, fsm) {
  let seen = "", stamp = "";
  return () => {
    let st; try { st = fsm.statSync(file); } catch { seen = ""; return stamp = ""; }
    const sig = st.mtimeMs + ":" + st.ctimeMs + ":" + st.size + ":" + st.ino;
    if (sig !== seen) {
      let raw = ""; try { raw = fsm.readFileSync(file, "utf8").trim(); } catch {}
      stamp = BUILD_RE.test(raw) ? raw : "";
      seen = sig;
    }
    return stamp;
  };
}
