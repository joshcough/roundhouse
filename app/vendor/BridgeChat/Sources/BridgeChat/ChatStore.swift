import Foundation

/// A request in flight, kept so a dropped stream can be resumed under the same job id.
public struct PendingTurn: Codable, Sendable, Equatable {
    public var base: String        // first job id of the turn
    public var round: Int          // 0 for the first POST, then base-r1, base-r2 ...
    public var body: JSONValue     // the exact request body of this round
    /// A turn to an AI company (a pasted key). Such a turn keeps no job anywhere, so its marker is never written; one found
    /// (an older build) is dropped with no request. Old files decode it as false.
    public var provider: Bool = false
    public init(base: String, round: Int, body: JSONValue, provider: Bool = false) {
        self.base = base; self.round = round; self.body = body; self.provider = provider
    }
    enum CodingKeys: String, CodingKey { case base, round, body, provider }
    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        base = try c.decode(String.self, forKey: .base)
        round = try c.decode(Int.self, forKey: .round)
        body = try c.decode(JSONValue.self, forKey: .body)
        provider = try c.decodeIfPresent(Bool.self, forKey: .provider) ?? false
    }
    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(base, forKey: .base); try c.encode(round, forKey: .round); try c.encode(body, forKey: .body)
        if provider { try c.encode(provider, forKey: .provider) }   // a bridge turn's file is as before
    }
    public var jobId: String { round == 0 ? base : "\(base)-r\(round)" }
}

/// `Application Support/ai/<sessionKey>.json`. Everything stays on disk; a file that does not
/// decode is renamed to `.bad-<ISO8601>`, never deleted.
public final class ChatStore {
    struct File: Codable { var version = 1; var messages: [ChatMessage] = []; var pending: PendingTurn?; var clearedAt: Date? }

    public let fileURL: URL
    public var messages: [ChatMessage] = []
    public var pending: PendingTurn?
    /// When Clear chat last emptied this store (nil: never). A message another device sent before it is not drawn again (web board R3). Old files decode it as nil.
    public var clearedAt: Date?
    /// The file on disk could neither be read nor moved aside: `save()` refuses, so it is never written over.
    public private(set) var readOnly = false
    /// How many text rows go on the wire.
    public static let wireLimit = 12

    public static func defaultDirectory() -> URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("ai", isDirectory: true)
    }

    public init(directory: URL = ChatStore.defaultDirectory(), sessionKey: String, now: () -> Date = Date.init) {
        let safe = sessionKey.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" }
        fileURL = directory.appendingPathComponent(String(safe) + ".json")
        load(now: now())
    }

    private static func encoder() -> JSONEncoder {
        let e = JSONEncoder(); e.dateEncodingStrategy = .iso8601; e.outputFormatting = [.sortedKeys]; return e
    }
    private static func decoder() -> JSONDecoder {
        let d = JSONDecoder(); d.dateDecodingStrategy = .iso8601; return d
    }

    private func load(now: Date) {
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        if let data = try? Data(contentsOf: fileURL), let f = try? Self.decoder().decode(File.self, from: data) {
            messages = f.messages; pending = f.pending; clearedAt = f.clearedAt
            return
        }
        // Unreadable or undecodable: set it aside under a dated name (never delete it).
        let stamp = ISO8601DateFormatter().string(from: now)
        var dest = fileURL.deletingLastPathComponent()
            .appendingPathComponent(fileURL.lastPathComponent + ".bad-\(stamp)")
        var n = 1
        while FileManager.default.fileExists(atPath: dest.path) {
            dest = fileURL.deletingLastPathComponent()
                .appendingPathComponent(fileURL.lastPathComponent + ".bad-\(stamp)-\(n)"); n += 1
        }
        do { try FileManager.default.moveItem(at: fileURL, to: dest) }
        catch { readOnly = true }   // still in the way: a save would overwrite it, so saves are refused
    }

    public func save() throws {
        guard !readOnly else { throw CocoaError(.fileWriteNoPermission) }
        try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let data = try Self.encoder().encode(File(messages: messages, pending: pending, clearedAt: clearedAt))
        try data.write(to: fileURL, options: .atomic)
    }

    /// UI-test seeding: replaces the saved chat for `sessionKey` with `messages`, in the store's own format.
    public static func writeFixture(_ messages: [ChatMessage], sessionKey: String, directory: URL = ChatStore.defaultDirectory()) throws {
        let store = ChatStore(directory: directory, sessionKey: sessionKey)
        store.messages = messages
        store.pending = nil
        try store.save()
    }

    /// Clear chat: the file moves to `<name>.json.cleared-<ISO8601>` (never deleted), then the store is empty.
    /// Throws, changing nothing, when the file could not be read at load (it is left where it is).
    public func archive(now: Date = Date()) throws {
        guard !readOnly else { throw CocoaError(.fileWriteNoPermission) }
        if FileManager.default.fileExists(atPath: fileURL.path) {
            let dir = fileURL.deletingLastPathComponent()
            let stamp = ISO8601DateFormatter().string(from: now)
            var dest = dir.appendingPathComponent(fileURL.lastPathComponent + ".cleared-\(stamp)")
            var n = 1
            while FileManager.default.fileExists(atPath: dest.path) {
                dest = dir.appendingPathComponent(fileURL.lastPathComponent + ".cleared-\(stamp)-\(n)"); n += 1
            }
            try FileManager.default.moveItem(at: fileURL, to: dest)
        }
        messages = []
        pending = nil
        clearedAt = now
    }

    /// The last `wireLimit` user/assistant text rows: no notes, no tool rows.
    public static func wireHistory(_ messages: [ChatMessage]) -> [JSONValue] {
        messages.filter { ($0.role == .user || $0.role == .assistant) && $0.toolCalls == nil && !$0.text.isEmpty }
            .suffix(wireLimit)
            .map { .object(["role": .string($0.role.rawValue), "content": .string($0.text)]) }
    }
}
