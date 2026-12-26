import Foundation
import Observation

/// The Terminal tab's record: what was sent to Claude Code on the Mac, and the notes it sent back.
/// `Application Support/ai/<sessionKey>-terminal.json`, a second `ChatStore`.
@MainActor @Observable
public final class TerminalChat {
    public enum Outcome: Equatable {
        case sent(TerminalPosted)
        /// Not sent; `words` is why, in words. The message is not in the record.
        case failed(words: String)
    }

    public private(set) var messages: [ChatMessage]
    /// A POST is in flight: Send waits.
    public private(set) var sending = false

    @ObservationIgnored private let host: ChatHost
    @ObservationIgnored private let store: ChatStore
    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored var onSent: (() -> Void)?
    /// This install's `x-nr-device` id: a tick row with it is one of this device's own sends, never inserted.
    @ObservationIgnored let deviceId: String

    public init(host: ChatHost, sessionKey: String, store: ChatStore? = nil, deviceId: String = BridgeDevice.id, makeClient: @escaping () -> BridgeClient) {
        self.host = host
        self.deviceId = deviceId
        let s = store ?? ChatStore(sessionKey: sessionKey + "-terminal")
        self.store = s
        self.makeClient = makeClient
        messages = s.messages
        if s.readOnly {
            messages.append(ChatMessage(role: .note, text: "The saved chat file could not be read and is left untouched; this chat is not being saved."))
        }
    }

    /// POSTs `"<context>...</context>\n\n" + "[<appName>] " + words + screenshot lines`. The record keeps the raw words
    /// and the screenshot lines. On failure the message is taken back out.
    @discardableResult
    public func send(_ words: String, shots: [String] = [], from: [String: String] = [:], replyTo: ReplyRef? = nil) async -> Outcome {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !sending else { return .failed(words: "a message is still being sent") }
        guard !trimmed.isEmpty || !shots.isEmpty else { return .failed(words: "nothing to send") }
        sending = true
        defer { sending = false }
        let outgoing = ShotText.outgoing(text: trimmed, paths: shots, from: from)
        let msg = ChatMessage(role: .user, text: outgoing, replyTo: replyTo)
        messages.append(msg)
        persist()
        var body = ""
        if let ctx = host.terminalContext() { body += "<context>\n\(ctx)\n</context>\n\n" }
        body += "[\(host.appName)] " + outgoing
        do {
            let posted = try await makeClient().postTerminal(body, replyTo: replyTo)
            if let rid = posted.id, let i = messages.firstIndex(where: { $0.id == msg.id }) {
                messages[i].rowId = rid; messages[i].tick = .sent; persist()   // stored on the Mac: one tick
            }
            onSent?()
            return .sent(posted)
        } catch {
            messages.removeAll { $0.id == msg.id }
            persist()
            return .failed(words: (error as? BridgeError)?.words ?? BridgeError.unreachable.words)
        }
    }

    /// Notes the Mac sent to the terminal conversation.
    public func addNotes(_ notes: [InboxNote]) {
        for n in notes where !n.isRoutine {   // the routine acks are ticks on the message, not notes
            let at = n.t.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date()
            messages.append(ChatMessage(role: .note, text: n.text, at: at, from: n.from ?? "terminal", images: n.images.flatMap { $0.isEmpty ? nil : $0 },
                                       noteId: n.id, replyTo: n.replyTo))
        }
        persist()
    }

    /// Moves each message's ticks forward (never back) from the bridge's rows. A row this chat does not hold, sent from another
    /// device or the web board (its `device` is not this one's) and carrying its words, is inserted as his message, placed by
    /// its time (web board review R3): once, never twice, never one of this device's own sends, never one from before Clear chat.
    public func applyTicks(_ ticks: [RowTick]) {
        var changed = false
        for t in ticks {
            if let m = Self.otherDevicesMessage(t, mine: deviceId, holding: messages, clearedAt: store.clearedAt, sending: sending) {
                let at = messages.firstIndex(where: { $0.at > m.at }) ?? messages.endIndex
                messages.insert(m, at: at); changed = true
                continue
            }
            guard let s = t.state, let i = messages.lastIndex(where: { $0.rowId == t.id && $0.role == .user }) else { continue }
            if let rt = t.t, abs(rt - messages[i].at.timeIntervalSince1970 * 1000) >= 120_000 { continue }   // a reused row id after a bridge reset
            if messages[i].tick.map({ s > $0 }) ?? true { messages[i].tick = s; changed = true }
            if messages[i].reaction != t.reaction { messages[i].reaction = t.reaction; changed = true }   // the AI's tapback (#1817)
            if t.noReply == true && messages[i].noReply != true { messages[i].noReply = true; changed = true }   // read, no words back (#1554)
        }
        if changed { persist() }
    }

    /// The message to insert for tick row `t`, or nil. Nil for: no words (an older bridge), this device's own row, a row
    /// already held (by row id, within the 2-minute reuse window), a row from before Clear chat, and any row with no device
    /// while this device has a send in flight (its id is not known yet, so it could be that send).
    static func otherDevicesMessage(_ t: RowTick, mine: String, holding: [ChatMessage], clearedAt: Date?, sending: Bool) -> ChatMessage? {
        guard let raw = t.text, let rt = t.t, t.device != mine else { return nil }
        if t.device == nil && sending { return nil }
        let at = Date(timeIntervalSince1970: rt / 1000)
        if let c = clearedAt, at <= c { return nil }
        if holding.contains(where: { $0.role == .user && $0.rowId == t.id && abs($0.at.timeIntervalSince(at)) < 120 }) { return nil }
        var words = raw.trimmingCharacters(in: .whitespacesAndNewlines)   // served already stripped of an app's <context> and [App] tag (bridge/served.mjs shownText; to-do #195)
        guard !words.isEmpty else { return nil }
        if t.textCut == true { words += " \u{2026}" }   // the bridge sent the first 4,000 characters
        return ChatMessage(role: .user, text: words, at: at, rowId: t.id, tick: t.state, replyTo: t.replyTo, reaction: t.reaction, noReply: t.noReply)
    }

    /// His tapback on a note (#1814): `emoji` on the note with chat id `id`; the same emoji again takes it off. Shown at once
    /// and saved; the bridge is told, and on failure the badge goes back. Nil when sent, else why not, in words.
    @discardableResult
    public func react(_ id: String, emoji: String) async -> String? {
        guard let i = messages.firstIndex(where: { $0.id == id }), messages[i].role == .note, let nid = messages[i].noteId, nid > 0 else {
            return "that note can't take a reaction"
        }
        let was = messages[i].reaction
        let now = was == emoji ? nil : emoji
        messages[i].reaction = now
        persist()
        do {
            try await makeClient().react(note: nid, emoji: now ?? "")
            return nil
        } catch {
            if let j = messages.firstIndex(where: { $0.id == id }), messages[j].reaction == now { messages[j].reaction = was; persist() }
            return (error as? BridgeError)?.words ?? BridgeError.unreachable.words
        }
    }

    /// Clear chat: the saved file is archived; nothing is told to the bridge (the terminal queue has no session).
    @discardableResult
    public func clear(now: Date = Date()) -> String? {
        if sending { return "a message is still being sent" }
        do { try store.archive(now: now) }
        catch { return "the saved chat file could not be read; nothing was cleared" }
        messages = []
        persist()
        return nil
    }

    /// Where a quote points (#1448): the chat message it names, by row (his) or note id; nil when it is not in this chat.
    public func original(of r: ReplyRef) -> ChatMessage? {
        guard r.id > 0 else { return nil }
        return messages.last { r.isMine ? ($0.role == .user && $0.rowId == r.id) : ($0.role == .note && $0.noteId == r.id) }
    }

    private func persist() {
        store.messages = messages
        try? store.save()
    }
}
