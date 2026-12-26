import Foundation
import os

/// To-do #3255: what hands-free did, step by step, so one try on a real iPad says what happened there. Times, stages and
/// numbers only: never a word he said or heard, never sound. The last `keep` sessions stay on this device; Settings >
/// Dictation copies them when he asks.
@MainActor public final class HandsFreeLog {
    public struct Line: Codable, Equatable, Sendable { public var t: Double; public var what: String }
    public struct Session: Codable, Equatable, Sendable { public var began: Date; public var about: String; public var lines: [Line] }

    public static let key = "handsFreeLog", keep = 5, maxLines = 240
    private static let log = Logger(subsystem: "BridgeChat", category: "hands-free")
    private let defaults: UserDefaults
    private let now: () -> Double
    private var current: Session?
    private var startedAt = 0.0

    public init(defaults: UserDefaults = .standard, now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }) {
        self.defaults = defaults; self.now = now
    }

    public var open: Bool { current != nil }

    /// `about`: the app's version and the system's.
    public func begin(about: String) {
        startedAt = now()
        current = Session(began: Date(), about: about, lines: [])
        add("on")
    }

    /// Kept at once, so a crash leaves what led to it. The first lines and the newest ones stay when it grows long.
    public func add(_ what: String) {
        guard var s = current else { return }
        Self.log.info("\(what, privacy: .public)")
        s.lines.append(Line(t: ((now() - startedAt) * 100).rounded() / 100, what: String(what.prefix(200))))
        if s.lines.count > Self.maxLines { s.lines.remove(at: 40) }
        current = s
        save(Self.sessions(defaults).filter { $0.began != s.began } + [s])
    }

    public func end(_ why: String) {
        guard open else { return }
        add("off: " + (why.isEmpty ? "his own Stop" : why))
        current = nil
    }

    private func save(_ all: [Session]) {
        if let d = try? JSONEncoder().encode(Array(all.suffix(Self.keep))) { defaults.set(d, forKey: Self.key) }
    }

    public static func sessions(_ defaults: UserDefaults = .standard) -> [Session] {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode([Session].self, from: $0) } ?? []
    }

    /// What Copy puts on the clipboard, the newest session first; nil with none.
    public static func text(_ defaults: UserDefaults = .standard) -> String? {
        let all = sessions(defaults)
        guard !all.isEmpty else { return nil }
        let day = ISO8601DateFormatter()
        return "Hands-free log (times and numbers only, no words)\n\n" + all.reversed().map { s in
            "\(day.string(from: s.began)) \(s.about)\n" + s.lines.map { String(format: "%7.2f  ", $0.t) + $0.what }.joined(separator: "\n")
        }.joined(separator: "\n\n") + "\n"
    }
}
