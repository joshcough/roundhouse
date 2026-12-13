import Foundation
import Observation

/// A Worker message handed to a song's own chat (#1189): the bridge's `kind:"chat"` notes (its `--to-chat`, or its helper's CHAT
/// verdict). The host sends (`ChatHost.forwardChat`) and this keeps the books: every note id is handled once — a relaunch or a second
/// poll never sends a message twice — and a message whose song is not open waits here, to go out when that song opens, on
/// Send now, or never (Dismiss). Persisted in `UserDefaults` under `<sessionKey>-chatfwd` as `{pending, done}`. The web's
/// `web/forward.js` is the same book in the same words.
@MainActor @Observable
public final class ChatForwards {
    public struct Entry: Codable, Sendable, Equatable, Identifiable {
        public var id: Int
        public var text: String
        public var song: String
        public var songTitle: String
        public var t: Double?
        public var row: Int?
        public init(_ n: InboxNote) {
            id = n.id; text = n.text; song = n.song ?? ""; songTitle = n.songTitle ?? n.song ?? ""; t = n.t; row = n.row
        }
        var note: InboxNote { InboxNote(id: id, text: text, t: t, from: "terminal", kind: "chat", song: song, songTitle: songTitle, device: BridgeDevice.id, row: row) }
    }
    private struct Book: Codable { var pending: [Entry] = []; var done: [Int] = [] }

    public static let doneCap = 200
    public private(set) var pending: [Entry] = []
    @ObservationIgnored private var done: [Int] = []
    @ObservationIgnored private let host: ChatHost
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let key: String

    public init(host: ChatHost, sessionKey: String, defaults: UserDefaults = .standard) {
        self.host = host; self.defaults = defaults; key = sessionKey + "-chatfwd"
        if let d = defaults.data(forKey: key), let b = try? JSONDecoder().decode(Book.self, from: d) { pending = b.pending; done = b.done }
    }

    /// This client's hand-off: kind chat, and sent from THIS device (`device` is the `x-nr-device` id BridgeClient puts on every
    /// request; every device of an app polls the same inbox, and the words must run once). A note without a device (an older bridge,
    /// a row from before) is this client's when tagged (or not) the way this client tags its own Worker messages.
    public func isMine(_ n: InboxNote) -> Bool {
        guard n.isChat else { return false }
        if let d = n.device, !d.isEmpty { return d == BridgeDevice.id }
        return (n.tag ?? "") == (host.chatTag ?? "")
    }

    /// One poll's notes → the ones to show as notes. The hand-offs for this client are sent now or kept waiting, each id once;
    /// another client's hand-off is dropped.
    public func take(_ notes: [InboxNote]) -> [InboxNote] {
        var out: [InboxNote] = []
        var changed = false
        for n in notes {
            if !n.isChat { out.append(n); continue }
            if !isMine(n) { continue }
            if done.contains(n.id) || pending.contains(where: { $0.id == n.id }) { continue }
            tryOne(Entry(n), force: false)
            changed = true
        }
        if changed { persist() }
        return out
    }

    /// A song opened: every waiting message whose song it is goes out (the host says which, by answering true).
    @discardableResult
    public func retry() -> Int {
        guard !pending.isEmpty else { return 0 }
        var sent = 0
        for e in pending where tryOne(e, force: false) { sent += 1 }
        if sent > 0 { persist() }
        return sent
    }

    /// The person's tap: the host opens the song itself.
    @discardableResult
    public func sendNow(_ id: Int) -> Bool {
        guard let e = pending.first(where: { $0.id == id }) else { return false }
        let took = tryOne(e, force: true)
        if took { persist() }
        return took
    }

    @discardableResult
    public func dismiss(_ id: Int) -> Bool {
        guard pending.contains(where: { $0.id == id }) else { return false }
        pending.removeAll { $0.id == id }
        if !done.contains(id) { done.append(id) }
        persist()
        return true
    }

    private func tryOne(_ e: Entry, force: Bool) -> Bool {
        let took = host.forwardChat(e.note, force: force)
        if took {
            pending.removeAll { $0.id == e.id }
            if !done.contains(e.id) { done.append(e.id) }
        } else if !pending.contains(where: { $0.id == e.id }) { pending.append(e) }
        return took
    }

    private func persist() {
        done = Array(done.suffix(Self.doneCap))
        if let d = try? JSONEncoder().encode(Book(pending: pending, done: done)) { defaults.set(d, forKey: key) }
    }
}
