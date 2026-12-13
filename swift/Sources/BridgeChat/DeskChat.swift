import Foundation
import Observation

/// What the device keeps of the Front Desk thread: `Application Support/ai/<sessionKey>-desk.json` = {version, last, rows}.
/// The bridge holds the live window and the front-desk repo the archive, so this is only a cache. A file that does not
/// decode is set aside as `.bad-<ISO8601>`, never deleted.
struct DeskStore {
    struct File: Codable { var version = 1; var last: Double = 0; var rows: [DeskRow] = [] }

    let fileURL: URL
    var last: Double = 0
    var rows: [DeskRow] = []
    private(set) var readOnly = false

    init(directory: URL, sessionKey: String, now: Date = Date()) {
        let safe = sessionKey.map { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" ? $0 : "_" }
        fileURL = directory.appendingPathComponent(String(safe) + "-desk.json")
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        if let data = try? Data(contentsOf: fileURL), let f = try? JSONDecoder().decode(File.self, from: data) { last = f.last; rows = f.rows; return }
        let stamp = ISO8601DateFormatter().string(from: now)
        var dest = directory.appendingPathComponent(fileURL.lastPathComponent + ".bad-\(stamp)")
        var n = 1
        while FileManager.default.fileExists(atPath: dest.path) { dest = directory.appendingPathComponent(fileURL.lastPathComponent + ".bad-\(stamp)-\(n)"); n += 1 }
        do { try FileManager.default.moveItem(at: fileURL, to: dest) } catch { readOnly = true }
    }

    /// UI-test seeding: replaces the saved Front Desk thread for `sessionKey`.
    static func writeFixture(rows: [DeskRow], last: Double, sessionKey: String, directory: URL) throws {
        var store = DeskStore(directory: directory, sessionKey: sessionKey)
        store.rows = rows; store.last = last
        try store.save()
    }

    func save() throws {
        guard !readOnly else { throw CocoaError(.fileWriteNoPermission) }
        try FileManager.default.createDirectory(at: fileURL.deletingLastPathComponent(), withIntermediateDirectories: true)
        let enc = JSONEncoder(); enc.outputFormatting = [.sortedKeys]
        try enc.encode(File(last: last, rows: rows)).write(to: fileURL, options: .atomic)
    }
}

/// The ✦ tab as the Front Desk: ONE session on the Mac shared by every app. Sending queues a message with this app's id
/// and a one-line context (no model call here); the thread comes from `GET /v1/desk`, merged by time and de-duplicated by
/// kind + id. The old Ask chat shows read-only above it. A host opts in with `ChatHost.deskEnabled`.
@MainActor @Observable
public final class DeskChat {
    public enum Outcome: Equatable {
        case sent(DeskPosted)
        /// Not sent; `words` is why, in words. Nothing was added to the thread.
        case failed(words: String)
    }

    public static let cap = 400
    /// A one-off answer is "coming" for this long after the row.
    static let oneOffWindow: TimeInterval = 10 * 60

    public private(set) var rows: [DeskRow]
    public private(set) var last: Double
    public private(set) var sending = false

    @ObservationIgnored private var store: DeskStore
    @ObservationIgnored private let host: ChatHost
    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let earlier: @MainActor () -> [ChatMessage]
    @ObservationIgnored private let clock: () -> Date
    @ObservationIgnored var onSent: (() -> Void)?

    public init(host: ChatHost, sessionKey: String, directory: URL = ChatStore.defaultDirectory(),
                earlier: @escaping @MainActor () -> [ChatMessage] = { [] }, clock: @escaping () -> Date = Date.init,
                makeClient: @escaping () -> BridgeClient) {
        self.host = host; self.makeClient = makeClient; self.earlier = earlier; self.clock = clock
        store = DeskStore(directory: directory, sessionKey: sessionKey, now: clock())
        rows = store.rows; last = store.last
    }

    /// De-duplicated by kind + id (the newer copy wins: `answered` arrives later), ordered by time, capped.
    static func merge(_ cur: [DeskRow], _ incoming: [DeskRow]) -> [DeskRow] {
        var by: [String: DeskRow] = [:]
        for r in cur { by[r.uid] = r }
        for r in incoming { by[r.uid] = r }
        let sorted = by.values.sorted { a, b in a.t != b.t ? a.t < b.t : a.kind != b.kind ? a.kind < b.kind : a.id < b.id }
        return Array(sorted.suffix(cap))
    }

    // MARK: sending

    /// POSTs `"<context>...</context>\n\n" + "[<appName> · <label>] " + words + screenshot lines` to the Front Desk. On success the row is
    /// in the thread at once; when nobody is reading the desk (`live == false`) one quick one-off is asked too, and the bridge writes its
    /// answer into the thread. On failure nothing is added.
    @discardableResult
    public func send(_ words: String, shots: [String] = []) async -> Outcome {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sending else { return .failed(words: "a message is still being sent") }
        guard !trimmed.isEmpty || !shots.isEmpty else { return .failed(words: "nothing to send") }
        sending = true
        defer { sending = false }
        let outgoing = ShotText.outgoing(text: trimmed, paths: shots)
        let label = host.deskLabel()
        var body = ""
        if let ctx = host.terminalContext() { body += "<context>\n\(ctx)\n</context>\n\n" }
        body += "[\(host.appName)" + (label.isEmpty ? "" : " \u{00B7} \(label)") + "] " + outgoing
        let client = makeClient()
        do {
            let posted = try await client.postDesk(body, label: label)
            let t = posted.t ?? clock().timeIntervalSince1970 * 1000
            if let id = posted.id {
                absorb([DeskRow(kind: "msg", id: id, t: t, src: host.appId, label: label.isEmpty ? nil : label, text: body,
                                oneoff: posted.live == false ? true : nil)])
                if posted.live == false {
                    let system = host.systemPrompt, job = "desk-" + UUID().uuidString
                    Task { try? await client.askOneOff(system: system, text: body, deskRow: id, job: job) }
                }
            }
            onSent?()
            return .sent(posted)
        } catch {
            return .failed(words: (error as? BridgeError)?.words ?? BridgeError.unreachable.words)
        }
    }

    // MARK: polling

    /// Fetches what is new and merges it in. A row still waiting for its one-off answer is re-asked from its own time,
    /// so `answered` lands. True when the thread changed. Unreachable: nothing changes.
    @discardableResult
    public func poll() async -> Bool {
        let waiting = rows.filter { $0.kind == "msg" && $0.oneoff == true && $0.answered == nil }.map(\.t)
        let since = ([last] + waiting).min() ?? last
        guard let w = try? await makeClient().desk(since: since) else { return false }
        return absorb(w.rows, last: w.last)
    }

    @discardableResult
    func absorb(_ incoming: [DeskRow], last newLast: Double? = nil) -> Bool {
        let merged = Self.merge(rows, incoming)
        let changed = merged != rows
        rows = merged
        last = max(last, newLast ?? 0, merged.last?.t ?? 0)
        store.rows = rows; store.last = last
        try? store.save()
        return changed
    }

    // MARK: what the window draws

    /// The thread as an "Earlier chat" above a single AI's one chat: read-only, one heading, the old Ask chat and the shared rows in
    /// their order. Empty while there is nothing to show.
    public var legacyMessages: [ChatMessage] {
        let body = messages.filter { $0.id != "desk-earlier-head" && $0.id != "desk-earlier-tail" }
        guard !body.isEmpty else { return [] }
        return [ChatMessage(id: "desk-earlier-head", role: .note, text: DeskText.earlierOne, at: .distantPast)] + body
            + [ChatMessage(id: "desk-earlier-tail", role: .note, text: DeskText.dividerOne, at: .distantPast)]
    }

    /// The thread as chat bubbles: the old Ask chat first (read-only, behind a divider), then the shared rows.
    public var messages: [ChatMessage] {
        var out: [ChatMessage] = []
        let old = earlier().filter { $0.role != .tool }
        if !old.isEmpty {   // a note with no sender draws as a small grey line
            out.append(ChatMessage(id: "desk-earlier-head", role: .note, text: DeskText.earlier, at: .distantPast))
            out.append(contentsOf: old)
            out.append(ChatMessage(id: "desk-earlier-tail", role: .note, text: DeskText.divider, at: .distantPast))
        }
        let now = clock().timeIntervalSince1970 * 1000
        for r in rows {
            let at = Date(timeIntervalSince1970: r.t / 1000)
            if r.kind == "msg", let f = r.fwd {   // a Worker reporting back to the desk
                out.append(ChatMessage(id: r.uid, role: .note, text: DeskText.words(r.text), at: at, from: DeskText.workerName(f)))
            } else if r.kind == "msg" {
                let foreign = r.src.map { $0 != host.appId } ?? false
                let tag = foreign ? DeskText.appName(r.src ?? "") + (r.label.map { $0.isEmpty ? "" : " \u{00B7} \($0)" } ?? "") + ": " : ""
                out.append(ChatMessage(id: r.uid, role: .user, text: tag + DeskText.words(r.text), at: at))
                if r.oneoff == true, r.answered == nil, now - r.t < Self.oneOffWindow * 1000 {
                    out.append(ChatMessage(id: r.uid + "-wait", role: .note, text: DeskText.oneOffComing, at: at))   // no sender: a small grey line
                }
            } else {
                out.append(ChatMessage(id: r.uid, role: .note, text: r.text, at: at, from: DeskText.noteFrom(r.from)))
            }
        }
        return out
    }
}

/// Wording of the Front Desk thread (web parity: `AI_TEXT` desk* in web/client.js).
public enum DeskText {
    public static let earlier = "Earlier chat \u{2014} from before the Front Desk (read only)"
    public static let earlierOne = "Earlier chat \u{2014} the Front Desk and general chat, read only"
    public static let dividerOne = "Claude"
    public static let divider = "Front Desk"
    public static let oneOffComing = "Front Desk isn't running \u{2014} one-off answer coming"
    public static let notRunning = "Front Desk isn't running \u{2014} start it with start-all.sh"

    /// The words of a row: the <context> block and the leading "[App · label] " are the wire's, not the reading.
    static func words(_ text: String) -> String {
        var t = text
        if t.hasPrefix("<context>"), let r = t.range(of: "</context>") {
            t = String(t[r.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if t.hasPrefix("["), let r = t.range(of: "]") { t = String(t[r.upperBound...]).trimmingCharacters(in: .whitespaces) }
        return t
    }

    /// "guitar" -> "Guitar", a hyphenated id -> two capitalised words.
    static func appName(_ id: String) -> String {
        id.split(separator: "-").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }
    static func workerName(_ id: String) -> String { appName(id) + " Worker" }

    /// The `from` a thread note carries into `NoteText.label`: a hand-off reads on its own, a one-off says so, anything else is the desk.
    static func noteFrom(_ from: String?) -> String {
        switch from {
        case "front-desk": return "handoff"
        case "one-off": return "one-off"
        default: return "Front Desk"
        }
    }
}
