import Foundation
import SwiftUI
#if canImport(ActivityKit)
import ActivityKit
#endif

// Story #325 (docs/plans/2026-12-18-live-activity.md): what the app and its widget extension share. The Live Activity's
// attributes, the widget's saved numbers, the links a tap opens and the words. Compiled into both targets.

/// The numbers the Lock Screen shows. The same shape as the bridge's Live Activity content-state (bridge/activity.mjs
/// contentState; tests/fixtures/live-activity.json is the contract), so a push decodes as it is: no `Date` (epoch
/// seconds in `at`), `detail` only when the person turned names on.
public struct WorkState: Codable, Hashable, Sendable {
    public var working: Int
    public var waiting: Int
    public var detail: String?
    public var at: Double

    public init(working: Int, waiting: Int, detail: String? = nil, at: Double) {
        self.working = working; self.waiting = waiting; self.detail = detail; self.at = at
    }
    /// Live: something runs or waits on him. At zero the activity ends (AC1).
    public var live: Bool { working + waiting > 0 }
}

#if canImport(ActivityKit) && os(iOS)
/// The Live Activity (AC1). No fixed fields: the bridge's push-to-start sends `attributes: {}` with
/// `attributes-type: WorkActivityAttributes`, which must stay this type's name.
public struct WorkActivityAttributes: ActivityAttributes {
    public typealias ContentState = WorkState
    public init() {}
}
#endif

/// The widget's numbers (AC3): every count the bridge sends, saved by the app in the App Group for the extension.
public struct WorkSnapshot: Codable, Equatable, Sendable {
    public var working: Int
    public var waiting: Int
    public var cards: Int
    public var questions: Int
    public var forYou: Int
    public var detail: String?
    /// When the app last heard these, epoch seconds.
    public var at: Double

    public init(working: Int = 0, waiting: Int = 0, cards: Int = 0, questions: Int = 0, forYou: Int = 0, detail: String? = nil, at: Double) {
        self.working = working; self.waiting = waiting; self.cards = cards; self.questions = questions; self.forYou = forYou
        self.detail = detail; self.at = at
    }
    public var date: Date { Date(timeIntervalSince1970: at) }
    /// The same numbers, `at` aside (a widget reload is worth it only when one changed).
    public func sameNumbers(_ o: WorkSnapshot?) -> Bool {
        guard let o else { return false }
        return (working, waiting, cards, questions, forYou, detail) == (o.working, o.waiting, o.cards, o.questions, o.forYou, o.detail)
    }

    /// The widget's sample (the gallery, placeholders and the screenshots).
    public static let sample = WorkSnapshot(working: 3, waiting: 1, cards: 1, questions: 0, forYou: 2, at: Date().timeIntervalSince1970)
}

/// Where the widget's numbers live: the App Group's defaults (its id is the Info.plist key `RHAppGroup`, set per target in
/// project.yml). nil when the bundle names no group or the group cannot be opened (not signed with it): the widget then
/// asks to open the app.
public enum WorkStore {
    public static let key = "workSnapshot"
    public static var groupID: String? {
        (Bundle.main.object(forInfoDictionaryKey: "RHAppGroup") as? String).flatMap { $0.isEmpty ? nil : $0 }
    }
    public static func defaults(_ id: String? = groupID) -> UserDefaults? { id.flatMap { UserDefaults(suiteName: $0) } }

    public static func load(_ d: UserDefaults? = defaults()) -> WorkSnapshot? {
        guard let data = d?.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(WorkSnapshot.self, from: data)
    }
    public static func save(_ s: WorkSnapshot, _ d: UserDefaults? = defaults()) {
        guard let d, let data = try? JSONEncoder().encode(s) else { return }
        d.set(data, forKey: key)
    }
}

/// What a tap opens (AC3): a board lane, by a `roundhouse://lane/<slug>` link. The app's `onOpenURL` takes only these
/// slugs; a widget's or a Live Activity's tap reaches the app with no URL scheme registered.
public enum WorkLink: String, CaseIterable, Sendable {
    /// The Work lane (the board's route is `agents`).
    case work = "agents"
    /// Chat, with the Allow / Deny and question cards on top.
    case cards
    /// To do, where the For you rows are.
    case todos

    public var url: URL { URL(string: "roundhouse://lane/\(rawValue)")! }
    public static func from(_ url: URL) -> WorkLink? {
        guard url.scheme == "roundhouse", url.host == "lane" else { return nil }
        return WorkLink(rawValue: url.lastPathComponent)
    }
    /// The one place a single tap goes: the cards when any wait on him, else Work.
    public static func main(waiting: Int) -> WorkLink { waiting > 0 ? .cards : .work }
}

/// The words, one place for every surface (style guide: plain words, sentence case, facts).
public enum WorkWords {
    public static let brand = "Roundhouse"
    /// Under a number.
    public static func workingLabel(_ n: Int) -> String { "working" }
    public static func needsLabel(_ n: Int) -> String { n == 1 ? "needs you" : "need you" }
    public static func forYouLabel(_ n: Int) -> String { n == 1 ? "to-do" : "to-dos" }
    /// One line: "3 working · 1 needs you", "Nothing running".
    public static func line(working: Int, waiting: Int) -> String {
        var parts: [String] = []
        if working > 0 { parts.append("\(working) working") }
        if waiting > 0 { parts.append("\(waiting) \(needsLabel(waiting))") }
        return parts.isEmpty ? "Nothing running" : parts.joined(separator: " \u{00B7} ")
    }
    /// The VoiceOver reading of the numbers.
    public static func spoken(working: Int, waiting: Int, forYou: Int? = nil) -> String {
        var s = "\(working) \(working == 1 ? "worker" : "workers") running, \(waiting) \(waiting == 1 ? "card waits" : "cards wait") for you"
        if let f = forYou { s += ", \(f) \(f == 1 ? "to-do" : "to-dos") for you" }
        return s
    }
    public static let stale = "Last updated "   // then the time, in warn with a triangle: how old, not a verdict
    /// The hint under the numbers when no names line shows.
    public static func hint(waiting: Int) -> String { waiting > 0 ? "Tap to answer" : "Tap to open" }
    /// A widget's numbers older than this are shown as old (the bridge or the app stopped saying).
    public static let widgetStaleAfter: TimeInterval = 30 * 60
    public static let noData = "Open Roundhouse once to see your workers here."
}

/// The style guide's Night palette (nr/style-guide tokens.json), written out: the extension imports no app theme.
public enum WorkPalette {
    static func c(_ hex: UInt32) -> Color {
        Color(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
    public static let bg = c(0x0D1120), panel = c(0x161C30), panel2 = c(0x1C2340), grid = c(0x242C48)
    public static let text = c(0xC7D0E8), dim = c(0x929CC2)   // dim: the style guide's lifted #929CC2 (4.5:1 on bg; #6B77A0 fails for small text)
    public static let accent = c(0x5B78E8), gold = c(0xE4C36A), ok = c(0x5BC48A), warn = c(0xE89A4B)
}
