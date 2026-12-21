# The app's board: the full Claude menu, and a group to Later in one call (to-dos #1834, #1825)

**Why the routes were Mac-only.** `POST /v1/session/clear`, `/v1/session/restart` and `/v1/todos/later` were in
`APP_BOARD_MAC_ONLY` only because the app's native relay (BoardRelay.swift) did not list them and Swift work was paused
(PRs #377 and #374 say so, as do the entries themselves). It was not a safety rule: `session-reset` allows "person",
which already covers a paired app.

**Who may use them.** As Compact: the caller needs the bridge's token when there is one, and must be a paired device
(its app key, or a call signed by the paired phone through the relay). Anyone else gets 403 `person-proof`.
`/v1/todos/later` gets the same check for the app's board; the Mac's board and the CLI are unchanged.

**Steps**
1. The three routes in `APP_BOARD_ROUTES`, BoardRelay.swift, Link.js (a paired browser) and the shared parity table;
   out of `APP_BOARD_MAC_ONLY`.
2. `GET /v1/status` sends `session` to the app's board, so it draws the menu it already has.
3. The board already tries `/v1/todos/later` first and falls back to one call a row; the fallback stays for an older
   bridge or an unpaired app.
4. `todoGroupFolds` becomes a bridge's own preference (Prefs.js and BoardDevicePrefs.swift): its keys are group names
   and story refs, which belong to one bridge. The old device-wide value is dropped, so folded groups open once.

**An older app with a newer bridge** draws the menu, but its own relay refuses Clear and Restart until it is updated.
