import Foundation
import SwiftUI

/// Whether the chat log sticks to its end (#1483, #1484): it does, unless HE scrolled up. Only a user-driven scroll
/// (a drag or its fling) moving toward older messages lets go; reaching the end again, Latest, a tab switch or the app
/// coming back takes hold again. Geometry alone never lets go: the log reads "not at the end" every time it GROWS (a
/// note, the typing dots, a picture, the keyboard) before the scroll catches up, and the old geometry-derived `atEnd`
/// took that for him scrolling away (#1447, #1461).
struct ChatFollow: Equatable {
    /// He scrolled up to read; nothing scrolls the log for him until he comes back.
    private(set) var away = false
    /// His finger (or the fling after it) is moving the log: a programmatic scroll now would fight him.
    private(set) var interacting = false
    /// A quote jump scrolls back from the end: passing near the end on the way must not read as "back at the end".
    private var heldBack = false

    var showsLatest: Bool { away }

    /// The log's content changed (a message, a tick, the typing dots, a picture loaded, a quote) or its frame did
    /// (keyboard, rotation, safe area). True = scroll to the end.
    func shouldFollow() -> Bool { !away && !interacting }

    /// The scroll phase: `user` while he drags or the drag's fling decelerates. True when it ends and the log should
    /// catch up with what arrived during it.
    mutating func phase(user: Bool) -> Bool {
        let ended = interacting && !user
        interacting = user
        return ended && !away
    }

    /// The offset moved. While he scrolls: up (toward older messages) and off the end = away; at the end = back. Otherwise
    /// (the log grew, a programmatic scroll, the keyboard) it only ever takes hold again, at the end.
    mutating func scrolled(fromY old: Double, toY new: Double, atEnd: Bool) {
        guard interacting else { if atEnd { reachedEnd() }; return }
        if atEnd { away = false; heldBack = false } else if new < old - 1 { away = true }
    }

    /// iOS 17's fallback (no scroll phase): a drag whose finger moves down pulls older messages into view.
    mutating func dragged(downBy dy: Double) { if dy > 8 { away = true } }

    /// The end is on screen, however it got there.
    mutating func reachedEnd() { if !heldBack { away = false } }

    /// A tapped quote scrolled to its original: he is reading history now.
    mutating func jumpedBack() { away = true; heldBack = true }

    /// Latest, a tab switch, the window appearing, the app becoming active: back to the end. Always scrolls.
    mutating func reset() { away = false; interacting = false; heldBack = false }
}

/// When to scroll again after the app comes back: the keyboard, safe area and notes that arrived in the background lay
/// out over several passes, and one early scroll landed "a little bit" up (#1484).
enum ChatFollowResume {
    static let passes: [TimeInterval] = [0, 0.15, 0.4, 0.8]
}

/// Where a chat opens: an empty one at its top (its greeting, however tall at Huge text, is read from the first line, never
/// from under the session row), one with messages at its end.
enum ChatAnchor {
    static func top(empty: Bool) -> Bool { empty }
    /// The row "follow the end" scrolls to: in an empty chat the top marker (above the greeting, the banner's twin, the
    /// Connect line), so opening, a keyboard or a taller text size never pushes the greeting's first lines out of view.
    static func target(empty: Bool) -> String { empty ? topId : endId }
    /// The edge the target is lined up with.
    static func edge(empty: Bool) -> UnitPoint { empty ? .top : .bottom }
    static let topId = "top"
    static let endId = "end"
}

/// How much of a chat's log is drawn (to-do #1321): the newest `page` messages, a page more per "Show earlier messages".
/// The log is a plain stack (every row laid out), so a chat of 900 notes drawn whole held the main thread for seconds on
/// open, and on a relaunch that reopened it, past the watchdog: a black screen. The stored chat is never trimmed.
struct LogWindow: Equatable {
    static let page = 150
    private(set) var limit = LogWindow.page
    /// The index of the first drawn message in a log of `count`.
    func start(count: Int) -> Int { max(0, count - limit) }
    mutating func more() { limit += Self.page }
    /// Draw down to the message at `index` (a tapped quote's original), with a few above it.
    mutating func reveal(index: Int, count: Int) { limit = max(limit, count - index + 5) }
}

/// What every row of one log pass reads, read once for the pass (to-do #1321): `tab` and `deskMode` read the AI settings
/// and the Keychain, which a row asked several times, per row, per pass.
struct LogRow {
    let tab: AITab
    let deskMode: Bool
    /// The Worker chat's own message ids (a reaction goes only to those).
    let terminalIds: Set<String>
    var replyable: Bool { tab == .terminal && !deskMode }
}
