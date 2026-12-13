import Foundation

/// GET /v1/usage (#2006, plan item 11): token counts per model from the improve miner's history on the Mac. Counts only;
/// no share of any plan (there is no reliable source for one). `available: false` (no history there): Settings shows nothing.
public struct UsageReport: Decodable, Equatable, Sendable {
    public struct Model: Decodable, Equatable, Sendable {
        public var model: String
        public var tokens: Int
        public init(model: String, tokens: Int) { self.model = model; self.tokens = tokens }
    }
    public struct Span: Decodable, Equatable, Sendable {
        public var date: String?
        public var since: String?
        public var until: String?
        public var models: [Model]
        public init(date: String? = nil, since: String? = nil, until: String? = nil, models: [Model]) {
            self.date = date; self.since = since; self.until = until; self.models = models
        }
    }
    public var available: Bool
    public var today: String?
    /// The newest day the miner wrote (it writes a day once it is over, so usually yesterday).
    public var day: Span?
    /// The 7 days ending today.
    public var week: Span?

    public init(available: Bool, today: String? = nil, day: Span? = nil, week: Span? = nil) {
        self.available = available; self.today = today; self.day = day; self.week = week
    }

    /// "Tokens yesterday: Opus 5.5 64M, Sonnet 5.5 10k. Last 7 days: Opus 5.5 3.1B, Fable 5.2 760M." Nil: nothing to show.
    public var line: String? {
        guard available else { return nil }
        var parts: [String] = []
        if let d = day, let date = d.date, !d.models.isEmpty {
            parts.append("Tokens \(Self.dayWord(date, today: today)): " + Self.list(d.models))
        }
        if let w = week, !w.models.isEmpty { parts.append((parts.isEmpty ? "Tokens, last 7 days: " : "Last 7 days: ") + Self.list(w.models)) }
        return parts.isEmpty ? nil : parts.joined(separator: ". ") + "."
    }

    static func list(_ ms: [Model]) -> String { ms.prefix(4).map { "\(modelName($0.model)) \(count($0.tokens))" }.joined(separator: ", ") }

    /// "claude-opus-5-5" → "Opus 5.5"; anything else as it is.
    public static func modelName(_ id: String) -> String {
        guard id.hasPrefix("claude-") else { return id }
        let p = id.dropFirst(7).split(separator: "-").map(String.init)
        guard let name = p.first, !name.isEmpty else { return id }
        let version = p.dropFirst().joined(separator: ".")
        return name.prefix(1).uppercased() + name.dropFirst() + (version.isEmpty ? "" : " " + version)
    }

    /// 950 → "950", 12_400 → "12k", 64_100_000 → "64M", 3_120_000_000 → "3.1B".
    public static func count(_ n: Int) -> String {
        func f(_ v: Double, _ u: String) -> String { v < 10 ? String(format: "%.1f%@", v, u).replacingOccurrences(of: ".0", with: "") : "\(Int(v.rounded()))\(u)" }
        let d = Double(n)
        if d >= 1e9 { return f(d / 1e9, "B") }
        if d >= 1e6 { return f(d / 1e6, "M") }
        if d >= 1e3 { return f(d / 1e3, "k") }
        return "\(n)"
    }

    /// "today", "yesterday", else "Dec 7".
    static func dayWord(_ date: String, today: String?) -> String {
        if date == today { return "today" }
        let f = DateFormatter(); f.calendar = Calendar(identifier: .gregorian); f.locale = Locale(identifier: "en_US_POSIX"); f.dateFormat = "yyyy-MM-dd"
        guard let d = f.date(from: date) else { return date }
        if let t = today.flatMap({ f.date(from: $0) }), let y = Calendar(identifier: .gregorian).date(byAdding: .day, value: -1, to: t), f.string(from: y) == date { return "yesterday" }
        let out = DateFormatter(); out.locale = Locale(identifier: "en_US_POSIX"); out.dateFormat = "MMM d"
        return "on " + out.string(from: d)
    }
}

extension BridgeClient {
    /// GET /v1/usage. An older bridge answers 404 (thrown): the caller shows nothing.
    public func usage() async throws -> UsageReport {
        let (status, t) = try await exchange(request("GET", "/v1/usage", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(UsageReport.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }
}
