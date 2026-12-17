// Roundhouse on Android (story #250, docs/android.md): the one script the app adds to the board's page, before
// board.js. The board does the rest: Bridge/Link.js keeps the profiles and talks to the bridge through the relay (the
// same sealed, signed wire as the iPhone app), and with globalThis.nrStandalone set it knows this page has no bridge
// of its own. This file only gives it what Android has and a web page does not:
//   - nrStandalone: the device's name for pairing, and the camera (the Scanner plugin reads the pairing QR code);
//   - notifications: Claude's notes in the chat while the app is in the background (the iPhone's come from Apple's
//     push service; Android's from this page, kept running and ticked by the Listen plugin while a profile is in use).
(function () {
  "use strict";
  var C = window.Capacitor, P = (C && C.Plugins) || {};
  var tablet = Math.min(screen.width, screen.height) >= 600;
  window.nrStandalone = {
    name: tablet ? "Android tablet" : "Android phone",
    scan: P.Scanner ? function () { return P.Scanner.scan().then(function (r) { return (r && r.text) || ""; }); } : undefined,
  };
  document.documentElement.classList.add("nr-android");

  var LN = P.LocalNotifications, Listen = P.Listen, App = P.App;
  // Is the app in front? Android's own answer (the App plugin), not document.hidden: while it listens in the background
  // the web view is kept "visible" so Chromium does not freeze the page (MainActivity.onStop).
  var inFront = true;
  if (App) {
    try { Promise.resolve(App.addListener("appStateChange", function (st) { inFront = !!(st && st.isActive); })).catch(function () {}); } catch (_) { /* no App plugin */ }
  } else document.addEventListener("visibilitychange", function () { inFront = !document.hidden; });
  var ASKED = "roundhouse.android.notifyAsked", EVERY_MS = 5000;
  var seen = null; // the newest note id when the app last looked (null: not read yet)

  // A note's notification: its first non-empty line, short (bridge/apns.mjs noteAlert, the iPhone's words).
  function alertOf(n) {
    var first = String(n.text || "").split("\n").map(function (x) { return x.trim(); }).filter(Boolean)[0] || "";
    var k = Array.isArray(n.images) ? n.images.length : 0;
    var line = k ? (k > 1 ? "Claude sent " + k + " images" : "Claude sent an image") + (first ? ": " + first : "") : first || "New note";
    return line.length > 180 ? line.slice(0, 179) + "…" : line;
  }

  function read() {
    var link = window.nrLink;
    if (!link || !link.bridge) return Promise.resolve(null);
    return link.bridge.postMessage({v: 1, method: "GET", path: "/v1/board/thread", want: "json", body: null, bodyType: null, bodyBase64: false})
      .then(function (a) { if (!a || a.status !== 200) return null; try { return JSON.parse(a.body); } catch (_) { return null; } });
  }

  var busy = false;
  function round() {
    if (busy) return Promise.resolve(); // one read at a time: a slow relay answer is not asked for again meanwhile
    busy = true;
    return read().then(function (t) {
      if (!t || !Array.isArray(t.rows)) return;
      var notes = t.rows.filter(function (r) { return r && r.kind === "note" && Number.isInteger(r.id); });
      var top = notes.reduce(function (m, r) { return Math.max(m, r.id); }, 0);
      if (seen === null || inFront) { seen = Math.max(seen || 0, top); return; } // in front: the chat shows it
      var fresh = notes.filter(function (r) { return r.id > seen && !r.auto; }); // a canned ack stays quiet, as on the iPhone
      seen = Math.max(seen, top);
      if (!fresh.length || !LN) return;
      return LN.schedule({notifications: fresh.slice(-5).map(function (n) {
        return {id: n.id % 2147483647, title: "Claude", body: alertOf(n), channelId: "claude", isExactNotification: false, extra: {note: n.id}}; // now: no exact-alarm prompt
      })});
    }).catch(function () { /* the next round tries again */ }).then(function () { busy = false; });
  }

  // a plugin's addListener answers a handle or a promise of one, by plugin: either way nothing may stop the caller
  function listen(plugin, event, f) {
    try { Promise.resolve(plugin.addListener(event, f)).catch(function () {}); } catch (_) { /* no such event */ }
  }

  function start() {
    var link = window.nrLink;
    if (!link || !link.active) return; // nothing paired yet: nothing to hear
    var go = function () {
      round();
      // in the background a web view runs its own timers about once a minute: the Listen plugin's tick drives the
      // check instead (and its service keeps the app from being frozen); a page without it keeps its own timer
      if (Listen) {
        listen(Listen, "tick", round);
        Listen.start({}).catch(function () {});
      } else setInterval(round, EVERY_MS);
    };
    if (!LN) return go();
    LN.createChannel({id: "claude", name: "Claude's notes", description: "A note from Claude in the chat while the app is in the background", importance: 4, visibility: 0})
      .catch(function () {})
      .then(function () { return LN.checkPermissions(); })
      .then(function (p) {
        // asked once, after the first pairing (never before there is anything to hear); a no is kept
        if (p && p.display === "prompt" && !localStorage.getItem(ASKED)) { localStorage.setItem(ASKED, "1"); return LN.requestPermissions(); }
        return p;
      })
      .catch(function () { return null; })
      .then(go);
    // a tap on a note's notification opens the chat it came from
    listen(LN, "localNotificationActionPerformed", function () {
      var tab = document.querySelector('[data-testid="board.tab.chat"]');
      if (tab) tab.click();
    });
    if (App) listen(App, "appStateChange", function (st) {
      if (st && st.isActive) LN.removeAllDeliveredNotifications().catch(function () {}); // he is looking at the chat
    });
  }
  // board.js (a module) runs after this script and installs window.nrLink
  var tries = 0;
  (function wait() { if (window.nrLink || tries++ > 100) return start(); setTimeout(wait, 100); })();
})();
