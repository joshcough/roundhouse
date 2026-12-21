// board/static/notify.js: browser notifications when an agent finishes or a card wants him (docs/plans/2026-12-11-
// agent-notify.md). Plain JS beside board.js (loaded before it, so it can read the board key before board.js removes the
// meta tag; the key then lives only in this module's memory). A chip, bottom right, asks for permission only when he
// clicks it, never on load. While on (permission granted, not turned off here) this tab long-polls
// GET /v1/board/notices: the bridge then sends its notices here and shows no Mac notification of its own. Off, or no
// tab open: the bridge shows the Mac's own notification instead. Never both.
const KEY = (document.querySelector('meta[name="board-key"]') || {getAttribute: () => ""}).getAttribute("content") || "";
const PREF = "board.notify", SHOWN = "board.notifyShown";
const store = {
  get: k => { try { return localStorage.getItem(k); } catch (_) { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch (_) { /* private window: per tab only */ } },
};
const supported = typeof window.Notification === "function";
let chip = null, why = null, running = false, stopped = false, last = null, boot = "", acked = 0, gen = 0, ctl = null;

const wanted = () => supported && Notification.permission === "granted" && store.get(PREF) !== "off";

function draw() {
  if (!chip) return;
  const p = supported ? Notification.permission : "denied";
  const on = wanted();
  chip.textContent = p === "denied" ? "Notifications blocked" : p === "default" ? "Turn on notifications" : on ? "Notifications: on" : "Notifications: off"; // #2010 review: says its state
  chip.title = p === "denied" ? "This browser blocks notifications for this page: allow them in the site settings, then reload. Until then the Mac shows its own."
    : p === "default" ? "Ask this browser for permission to show a notification when an agent finishes or Claude needs you"
    : on ? "This tab shows a notification when an agent finishes or Claude needs you. Click to turn off (the Mac then shows its own)."
    : "Off: the Mac shows its own notification. Click to turn on.";
  chip.className = "nr-notify" + (on ? " on" : "") + (p === "denied" ? " blocked" : "");
  // to-do #2015: blocked says why in words beside the chip (a phone has no hover, so the title alone was never seen)
  if (why) { why.textContent = p === "denied" ? "This browser blocks notifications for this page. Allow them in its site settings, then reload; until then the Mac shows its own." : ""; why.hidden = p !== "denied"; }
}

async function click() {
  if (!supported) return;
  if (Notification.permission === "default") {
    let p; try { p = await Notification.requestPermission(); } catch (_) { p = Notification.permission; }
    if (p === "granted") store.set(PREF, "on");
  } else if (Notification.permission === "granted") store.set(PREF, wanted() ? "off" : "on");
  draw(); sync();
}

const headers = () => {
  const h = {"x-board-key": KEY}, t = store.get("board.token");
  if (t) h.authorization = "Bearer " + t;
  return h;
};

function show(n, boot) {
  // one tab shows each notice: the newest shown is kept per bridge start (the tag also folds a second one)
  const had = String(store.get(SHOWN) || ""), [hb, hn] = had.split(":");
  if (hb === boot && +hn >= n.n) return true; // another tab of this browser showed it
  store.set(SHOWN, boot + ":" + n.n);
  let note;
  try { note = new Notification(String(n.title || "Claude"), {body: String(n.body || ""), tag: "nr-" + boot + "-" + n.n, icon: "icon.png"}); } catch (_) { return false; }
  note.onclick = () => {
    try { window.focus(); } catch (_) {}
    note.close();
    if (!n.agent) return;
    const el = document.getElementById("row-" + ("agent:" + n.agent).replace(/!/g, "_").replace(/:/g, "-"));
    if (el && el.scrollIntoView) el.scrollIntoView({block: "center"});
  };
  return true;
}

async function loop(my) {
  let fails = 0;
  while (my === gen && wanted() && !stopped) {
    const q = last == null ? "" : "?since=" + last + "&boot=" + encodeURIComponent(boot) + "&ack=" + acked + "&wait=25";
    let res, body;
    ctl = new AbortController();
    // the bridge holds the request 25 s at most: one that has not answered in 40 s hung (the Mac slept, the network
    // moved, a restart cut it) and is dropped, or the notices stopped for good
    const mine = ctl, hung = setTimeout(() => mine.abort(), 40000);
    try { res = await fetch("../v1/board/notices" + q, {headers: headers(), cache: "no-store", signal: ctl.signal}); body = await res.json(); } catch (_) { res = null; }
    clearTimeout(hung);
    if (my !== gen) return;
    if (!res || !res.ok || !body || typeof body.last !== "number") {
      if (res && (res.status === 403 || res.status === 401)) { stopped = true; break; } // an old key (the board reloads) or a token it lacks
      fails++;
      await new Promise(r => setTimeout(r, Math.min(30000, 2000 * fails)));
      continue;
    }
    fails = 0;
    if (String(body.boot || "") !== boot) acked = 0; // a new bridge start: its numbers begin again
    if (last != null && wanted()) for (const n of body.notices || []) if (show(n, String(body.boot || ""))) acked = Math.max(acked, n.n); // only what was shown is acked: the rest goes to the Mac
    last = body.last; boot = String(body.boot || "");
  }
  if (my === gen) running = false;
}

function sync() {
  if (wanted() && !running && !stopped) {
    running = true; last = null;
    const my = ++gen;
    // one tab polls (the others wait for the lock and take over when it closes or turns off)
    const go = () => { if (my === gen && wanted()) return loop(my); if (my === gen) running = false; };
    if (navigator.locks && navigator.locks.request) navigator.locks.request("nr-board-notices", go).catch(() => { if (my === gen) running = false; });
    else go();
  }
  else if (!wanted() && running) { gen++; running = false; if (ctl) ctl.abort(); } // the held request ends within 25 s; the bridge then shows Mac ones
}

function home() {
  if (!chip) return;
  const slot = document.getElementById("nr-notify-slot"), at = slot || document.body;
  if (chip.parentNode !== at) at.appendChild(chip);
  // the words go with the chip into Settings only (at the foot of the page the chip's state word is enough)
  if (why && slot && why.parentNode !== slot) slot.appendChild(why);
  else if (why && !slot && why.parentNode) why.parentNode.removeChild(why);
}

function start() {
  if (!KEY || !supported) return;
  chip = document.createElement("button");
  chip.type = "button";
  chip.addEventListener("click", click);
  why = document.createElement("p");
  why.className = "nr-notify-why";
  why.setAttribute("data-testid", "board.browserNotify.why");
  why.hidden = true;
  home();
  // #2010: the chip lives in Settings > General while that card is drawn (#nr-notify-slot), else at the foot of the
  // page (which a phone does not show: it sat under the message box). The board redraws Settings on its own, so
  // every change to the page looks again where the chip belongs (two lookups, nothing more).
  new MutationObserver(home).observe(document.body, {childList: true, subtree: true});
  draw(); sync();
  window.addEventListener("storage", e => { if (e.key === PREF) { draw(); sync(); } }); // turned on or off in another tab
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start); else start();
