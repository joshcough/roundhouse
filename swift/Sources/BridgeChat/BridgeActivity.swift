import Foundation

/// The Lock Screen's numbers (story #325): `GET /v1/status`'s `activity`, and the `activity` of the bridge's background
/// push for the widgets (bridge/activity.mjs). One rule in the bridge, so the app, the widgets and the pushes agree:
/// `working` live workers running or waiting, `waiting` open cards and questions (`cards` + `questions`), `forYou` ready
/// For you to-dos. `detail` is the one line with names in it (a card's title, or working labels); a host shows it only
/// when the person turned names on.
public struct BridgeActivity: Codable, Sendable, Equatable {
    public var working: Int
    public var waiting: Int
    public var cards: Int
    public var questions: Int
    public var forYou: Int
    public var detail: String?
    /// When the bridge counted, epoch seconds (the push carries it; the status does not).
    public var at: Double?

    public init(working: Int = 0, waiting: Int = 0, cards: Int = 0, questions: Int = 0, forYou: Int = 0, detail: String? = nil, at: Double? = nil) {
        self.working = working; self.waiting = waiting; self.cards = cards; self.questions = questions; self.forYou = forYou
        self.detail = detail; self.at = at
    }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        func n(_ k: Keys) -> Int { max(0, (try? c.decodeIfPresent(Int.self, forKey: k)) ?? nil ?? 0) }
        working = n(.working); waiting = n(.waiting); cards = n(.cards); questions = n(.questions); forYou = n(.forYou)
        detail = ((try? c.decodeIfPresent(String.self, forKey: .detail)) ?? nil).flatMap { $0.isEmpty ? nil : String($0.prefix(80)) }
        at = (try? c.decodeIfPresent(Double.self, forKey: .at)) ?? nil
    }
    enum Keys: String, CodingKey { case working, waiting, cards, questions, forYou, detail, at }

    /// The same numbers without the names line (the switch is off).
    public var withoutDetail: BridgeActivity { var a = self; a.detail = nil; return a }

    /// From a background push's userInfo (`activity: {...}`), nil when it has none.
    public static func from(push userInfo: [AnyHashable: Any]) -> BridgeActivity? {
        guard let o = userInfo["activity"] as? [String: Any], JSONSerialization.isValidJSONObject(o),
              let data = try? JSONSerialization.data(withJSONObject: o) else { return nil }
        return try? JSONDecoder().decode(BridgeActivity.self, from: data)
    }
}
