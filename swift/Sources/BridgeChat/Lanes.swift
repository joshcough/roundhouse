import Foundation

/// One lane of the window (#2008): Chat, Agents, To do and MRs side by side, as on the web board. The Graph is not a
/// lane (it takes the place of the three panels).
public enum Lane: String, CaseIterable, Codable, Sendable {
    case chat, agents, todos, mrs

    /// The lane's narrowest width; the window's thresholds leave room for every minimum plus the grips.
    public var minimum: Int { self == .chat ? 320 : 280 }

    public var title: String {
        switch self {
        case .chat: return "Chat"
        case .agents: return "Work"
        case .todos: return "To do"
        case .mrs: return "MRs"
        }
    }
}

/// The saved layout (device-local, UserDefaults `BridgeChat.lanes.<sessionKey>`): the same shape as the web board's
/// `board.lanes`. `hidden` is his choice; `widths` holds only lanes he dragged (absent = default); `last` is the lane most
/// recently brought on screen.
public struct LanesLayout: Equatable, Sendable {
    public var order: [Lane]
    public var hidden: [Lane]
    public var widths: [Lane: Int]
    public var last: Lane?

    public init(order: [Lane] = Lane.allCases, hidden: [Lane] = [], widths: [Lane: Int] = [:], last: Lane? = nil) {
        self.order = order; self.hidden = hidden; self.widths = widths; self.last = last
    }

    public static let `default` = LanesLayout()
    public func isHidden(_ l: Lane) -> Bool { hidden.contains(l) }
}

/// The lanes rules (docs/plans/2026-12-09-lanes-layout.md), pure: the web board's Lanes.purs runs the same rules, and both are
/// checked against `tests/fixtures/lanes-layout.json`. Edit the rules there and in both models together.
public enum Lanes {
    public static let chatDefault = 400
    /// The window widths for 2, 3 and 4 lanes: going up needs the first, going down falls below the second (20 apart, so a
    /// window resting on a threshold never flips).
    public static let up: [(lanes: Int, width: CGFloat)] = [(4, 1240), (3, 940), (2, 640)]
    public static let down: [(lanes: Int, width: CGFloat)] = [(4, 1220), (3, 920), (2, 620)]
    public static let wideShare = 0.45
    public static let wideMost = 720

    // MARK: rule 1: how many lanes fit

    /// From the WINDOW's width only (never a lane's). `previous` nil (launch): the "going up" column.
    public static func capacity(previous: Int?, width: CGFloat) -> Int {
        let up = column(up, width)
        guard let previous else { return up }
        if up > previous { return up }
        let down = column(down, width)
        return down < previous ? down : previous
    }

    private static func column(_ t: [(lanes: Int, width: CGFloat)], _ w: CGFloat) -> Int {
        t.first { w >= $0.width }?.lanes ?? 1
    }

    // MARK: rule 2: which lanes are on screen

    /// His shown lanes the client has, in order.
    public static func shown(_ l: LanesLayout, available: [Lane]) -> [Lane] {
        l.order.filter { !l.hidden.contains($0) && available.contains($0) }
    }

    /// The first (capacity − 1) shown lanes plus `last` (when shown and not already there), else the next in order. Nothing
    /// shown: the first available lane in order (something is always on screen).
    public static func onScreen(_ l: LanesLayout, capacity: Int, available: [Lane]) -> [Lane] {
        let s = shown(l, available: available)
        if s.isEmpty { return l.order.first { available.contains($0) }.map { [$0] } ?? [] }
        let cap = max(1, capacity)
        if s.count <= cap { return s }
        let first = Array(s.prefix(cap - 1))
        if let last = l.last, s.contains(last), !first.contains(last) { return first + [last] }
        return first + [s[cap - 1]]
    }

    // MARK: rule 3: widths

    /// Whole points summing to the room exactly (`width` less a `grip` between each two lanes). The last lane takes the rest;
    /// every other: its saved width, else chat's default, else an equal share of what is left (the last counted), then held
    /// between its minimum and what leaves the lanes after it their minimums. Holding never writes the saved width.
    public static func widths(_ l: LanesLayout, lanes: [Lane], width: CGFloat, grip: CGFloat) -> [Int] {
        let n = lanes.count
        guard n > 0 else { return [] }
        let room = Int(width.rounded(.down)) - Int(grip) * (n - 1)
        if n == 1 { return [room] }
        let base: [Int?] = lanes.enumerated().map { i, x in i == n - 1 ? nil : (l.widths[x] ?? (x == .chat ? chatDefault : nil)) }
        let fixed = base.compactMap { $0 }.reduce(0, +)
        let free = base.filter { $0 == nil }.count
        let share = Int((Double(max(0, room - fixed)) / Double(free)).rounded(.toNearestOrAwayFromZero))
        var out: [Int] = []
        var placed = 0
        for i in 0..<(n - 1) {
            let after = lanes[(i + 1)...].reduce(0) { $0 + $1.minimum }
            let v = max(lanes[i].minimum, min(base[i] ?? share, room - placed - after))
            out.append(v); placed += v
        }
        out.append(room - placed)
        return out
    }

    // MARK: what he does

    /// The ×: refused for a hidden lane and for the only shown (and available) lane. `hidden` stays in lane order.
    public static func hide(_ l: LanesLayout, _ lane: Lane, available: [Lane] = Lane.allCases) -> LanesLayout {
        if l.hidden.contains(lane) { return l }
        let s = shown(l, available: available)
        if s == [lane] { return l }
        var r = l
        r.hidden = Lane.allCases.filter { l.hidden.contains($0) || $0 == lane }
        return r
    }

    /// A lane button: un-hides and makes it `last` (it takes the last place when there is no room). It never hides.
    public static func show(_ l: LanesLayout, _ lane: Lane) -> LanesLayout {
        var r = l
        r.hidden.removeAll { $0 == lane }
        r.last = lane
        return r
    }

    /// ⋯ → Move left / Move right: swaps with the nearest shown lane on that side; none, no change. A hidden lane, and one
    /// this bridge lacks (`available`), is passed over and keeps its place, as on the web board.
    public static func move(_ l: LanesLayout, _ lane: Lane, right: Bool, available: [Lane] = Lane.allCases) -> LanesLayout {
        guard let i = l.order.firstIndex(of: lane) else { return l }
        let others = right ? Array(l.order.indices.filter { $0 > i }) : Array(l.order.indices.filter { $0 < i }.reversed())
        guard let j = others.first(where: { !l.hidden.contains(l.order[$0]) && available.contains(l.order[$0]) }) else { return l }
        var r = l
        r.order.swapAt(i, j)
        return r
    }

    /// Wide on the Chat lane: chat's saved width becomes 45% of the window (at most 720); tapped while chat (saved, else 400)
    /// is already at least that, it forgets the width.
    public static func wide(_ l: LanesLayout, window: CGFloat) -> LanesLayout {
        let target = min(wideMost, Int((Double(window) * wideShare).rounded(.toNearestOrAwayFromZero)))
        var r = l
        if (l.widths[.chat] ?? chatDefault) >= target { r.widths[.chat] = nil } else { r.widths[.chat] = target }
        return r
    }

    /// A double tap on a grip, or ⋯ → Default width.
    public static func resetWidth(_ l: LanesLayout, _ lane: Lane) -> LanesLayout {
        var r = l
        r.widths[lane] = nil
        return r
    }

    /// A drag (or a key step) on the grip after `lane`: its new width, held between its minimum and what leaves the lanes
    /// after it their minimums. Only a lane on screen and not last.
    public static func drag(_ l: LanesLayout, _ lane: Lane, to: CGFloat, width: CGFloat, previous: Int?, available: [Lane], grip: CGFloat) -> LanesLayout {
        let lanes = onScreen(l, capacity: capacity(previous: previous, width: width), available: available)
        return drag(l, lane, to: to, lanes: lanes, width: width, grip: grip)
    }

    /// The same, with the lanes on screen already worked out (the window has them).
    public static func drag(_ l: LanesLayout, _ lane: Lane, to: CGFloat, lanes: [Lane], width: CGFloat, grip: CGFloat) -> LanesLayout {
        guard let i = lanes.firstIndex(of: lane), i < lanes.count - 1 else { return l }
        let ws = widths(l, lanes: lanes, width: width, grip: grip)
        let room = Int(width.rounded(.down)) - Int(grip) * (lanes.count - 1)
        let before = ws.prefix(i).reduce(0, +)
        let after = lanes[(i + 1)...].reduce(0) { $0 + $1.minimum }
        var r = l
        r.widths[lane] = max(lane.minimum, min(Int(Double(to).rounded(.toNearestOrAwayFromZero)), room - before - after))
        return r
    }

    // MARK: saved form

    /// Not JSON, not an object or `v` ≠ 1: the default. Unknown lanes dropped, duplicates kept once, missing lanes appended
    /// in default order; hidden in lane order (all four hidden: none); widths positive finite numbers, rounded.
    public static func decode(_ data: Data?) -> LanesLayout {
        guard let data, let o = (try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])) as? [String: Any],
              let v = number(o["v"]), v == 1 else { return .default }
        var order: [Lane] = []
        for x in (o["order"] as? [Any]) ?? [] { if let s = x as? String, let l = Lane(rawValue: s), !order.contains(l) { order.append(l) } }
        for l in Lane.allCases where !order.contains(l) { order.append(l) }
        let hiddenNames = Set(((o["hidden"] as? [Any]) ?? []).compactMap { $0 as? String })
        var hidden = Lane.allCases.filter { hiddenNames.contains($0.rawValue) }
        if hidden.count == Lane.allCases.count { hidden = [] }
        var widths: [Lane: Int] = [:]
        if let w = o["widths"] as? [String: Any] {
            for l in Lane.allCases {
                if let d = number(w[l.rawValue]), d.isFinite && d > 0 { widths[l] = Int(d.rounded(.toNearestOrAwayFromZero)) }
            }
        }
        let last = (o["last"] as? String).flatMap(Lane.init(rawValue:))
        return LanesLayout(order: order, hidden: hidden, widths: widths, last: last)
    }

    /// A JSON number (not true / false, which JSONSerialization also hands back as NSNumber).
    private static func number(_ a: Any?) -> Double? {
        guard let n = a as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
        return n.doubleValue
    }

    public static func encode(_ l: LanesLayout) -> Data {
        var o: [String: Any] = ["v": 1, "order": l.order.map(\.rawValue), "hidden": l.hidden.map(\.rawValue),
                                "widths": Dictionary(uniqueKeysWithValues: l.widths.map { ($0.key.rawValue, $0.value) })]
        o["last"] = l.last?.rawValue ?? NSNull()
        return (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data()
    }

    /// The app's first launch with lanes (Q10): everything shown, Chat hidden only if Hide chat (#1988) had it hidden.
    public static func migrate(chatHidden: Bool?) -> LanesLayout {
        LanesLayout(hidden: chatHidden == true ? [.chat] : [])
    }
}
