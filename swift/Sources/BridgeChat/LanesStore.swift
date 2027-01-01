import Foundation
import Observation

/// The lanes of a window that is the whole app (#2008; Roundhouse on Mac and iPad, regular width): the saved layout and the
/// last capacity. The ONE source of truth for what is on screen there. It never reads or writes `AgentsStore.mode`,
/// `TodosStore.isOpen` or `ChangesStore.isOpen`: those drive the sheets on compact width and the column in an app's AI
/// panel, and a lanes change writing them would pop three sheets when the window goes compact.
@MainActor @Observable
public final class LanesStore {
    public static let key = "BridgeChat.lanes"
    public static func key(for sessionKey: String) -> String { key + "." + sessionKey }
    /// The line between two lanes, 12 pt to touch (the web's is 1 px).
    public static let grip: CGFloat = 12

    public private(set) var layout: LanesLayout {
        didSet { if layout != oldValue { defaults.set(Lanes.encode(layout), forKey: storeKey) } }
    }
    /// The last capacity, for the hysteresis; nil until the window is measured.
    public private(set) var capacity: Int?
    /// The window's width as last measured (0: not yet).
    public private(set) var width: CGFloat = 0
    /// The lanes are drawn now (a lanes host at regular width): a panel's reveal shows its lane instead of opening its sheet.
    public var active = false

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let storeKey: String

    /// Loads `BridgeChat.lanes.<sessionKey>`; none yet: the first launch with lanes (Q10), everything shown, Chat hidden only
    /// if Hide chat (#1988) had it hidden (`chatHidden`).
    public init(sessionKey: String, defaults: UserDefaults = .standard, chatHidden: Bool?) {
        self.defaults = defaults
        storeKey = Self.key(for: sessionKey)
        if let d = defaults.data(forKey: storeKey) {
            layout = Lanes.decode(d)
        } else {
            layout = Lanes.migrate(chatHidden: chatHidden)
            defaults.set(Lanes.encode(layout), forKey: storeKey)
        }
    }

    /// The window's width (the root GeometryReader): the capacity follows with the hysteresis. Never a lane's width.
    public func measure(_ w: CGFloat) {
        guard w > 0 else { return }
        width = w
        let c = Lanes.capacity(previous: capacity, width: w)
        if c != capacity { capacity = c }
    }

    public var cap: Int { capacity ?? Lanes.capacity(previous: nil, width: width) }

    public func onScreen(available: [Lane]) -> [Lane] { Lanes.onScreen(layout, capacity: cap, available: available) }

    public func isOnScreen(_ l: Lane, available: [Lane]) -> Bool { onScreen(available: available).contains(l) }

    public func hide(_ l: Lane, available: [Lane]) { layout = Lanes.hide(layout, l, available: available) }
    public func show(_ l: Lane) { layout = Lanes.show(layout, l) }
    public func move(_ l: Lane, right: Bool, available: [Lane] = Lane.allCases) { layout = Lanes.move(layout, l, right: right, available: available) }
    public func wide() { layout = Lanes.wide(layout, window: width) }
    public func resetWidth(_ l: Lane) { layout = Lanes.resetWidth(layout, l) }
    /// A finished drag (the window draws the drag itself and writes once, when the finger lifts).
    public func set(_ l: LanesLayout) { layout = l }
    /// Settings → Reset layout: the default order, everything shown, no widths.
    public func reset() { layout = .default }

    /// ⌘\ (Chat) and ⌘1…⌘4 (the lane in that place): on screen, hide it; else show it.
    public func toggle(_ l: Lane, available: [Lane]) {
        if isOnScreen(l, available: available) { hide(l, available: available) } else { show(l) }
    }

    /// The lane in place `n` (1-based) of his order, among the lanes this window has.
    public func lane(at n: Int, available: [Lane]) -> Lane? {
        let all = layout.order.filter { available.contains($0) }
        return n >= 1 && n <= all.count ? all[n - 1] : nil
    }

    /// A panel's own way in (a quote's row, a push's to-do, the graph's change): shows its lane when the lanes are drawn.
    /// False: no lanes now, the caller opens its sheet or column as before.
    @discardableResult public func reveal(_ l: Lane) -> Bool {
        guard active else { return false }
        show(l)
        return true
    }
}
