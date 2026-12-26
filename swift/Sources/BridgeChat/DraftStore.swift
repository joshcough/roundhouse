import Foundation

/// An unsent message per chat, kept on the device so a relaunch does not lose it.
/// UserDefaults `aiDraft.<sessionKey>.<ask|terminal>` = {text, shots:[path]}.
public struct DraftStore {
    public struct Draft: Codable, Equatable, Sendable {
        public var text: String
        public var shots: [String]
        /// Where a screenshot that joined the message is from, by its path (`ShotText.outgoing`); none in an older draft.
        public var from: [String: String]?
        public init(text: String = "", shots: [String] = [], from: [String: String]? = nil) { self.text = text; self.shots = shots; self.from = from }
        public var isEmpty: Bool { text.isEmpty && shots.isEmpty }
    }

    let sessionKey: String
    let defaults: UserDefaults
    public init(sessionKey: String, defaults: UserDefaults = .standard) { self.sessionKey = sessionKey; self.defaults = defaults }

    func key(_ tab: AITab) -> String { "aiDraft.\(sessionKey).\(tab.rawValue)" }

    public func load(_ tab: AITab) -> Draft {
        guard let d = defaults.data(forKey: key(tab)), let v = try? JSONDecoder().decode(Draft.self, from: d) else { return Draft() }
        return v
    }

    public func save(_ draft: Draft, _ tab: AITab) {
        if draft.isEmpty { defaults.removeObject(forKey: key(tab)); return }
        if let d = try? JSONEncoder().encode(draft) { defaults.set(d, forKey: key(tab)) }
    }
}
