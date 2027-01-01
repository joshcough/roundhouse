import Foundation

/// Answers of the bridge's control routes. Decoders tolerate keys they do not know.

public struct StatusNow: Codable, Sendable, Equatable {
    public var text: String
    /// Epoch milliseconds.
    public var t: Double?
    public init(text: String, t: Double? = nil) { self.text = text; self.t = t }
}

public struct QuotaPct: Codable, Sendable, Equatable {
    public var pct: Double?
}

public struct Quota: Codable, Sendable, Equatable {
    public var fiveHour: QuotaPct?
    public var sevenDay: QuotaPct?
}

public struct BridgeStatus: Codable, Sendable, Equatable {
    public var now: StatusNow?
    public var recent: [StatusNow]
    public var terminal: Bool
    public var terminalLive: Bool
    /// The bridge has the shared Front Desk; `deskLive`: a session is reading its queue right now.
    public var desk: Bool
    public var deskLive: Bool
    public var sessions: Bool
    public var quota: Quota?
    /// An install is coming: ms left in its countdown (0 when none), and whether "Not now" is holding it.
    public var deployInMs: Double
    public var deployHold: Bool
    /// A session is reading the one AI's queue (nil: an older bridge that does not say), and when it last was (epoch ms).
    public var aiLive: Bool?
    public var aiSeenAt: Double?
    /// "live", "busy" (the session is working but not polling, aiLive stays true) or "offline"; nil: an older bridge.
    public var aiState: String?
    /// The words for aiState as the bridge decided them (bridge/served.mjs aiText; to-do #179). nil: an older bridge.
    public var aiText: AIStateText?
    /// Permission cards waiting for a person, and where to POST the decision (the bridge's tailnet decision listener; nil: it has none).
    public var asks: [AskCard]
    public var decideUrl: String?
    /// Question cards (work-ready plan A2): the status answer's `cards`, never `asks` (an older build draws everything in
    /// `asks` as an Allow card). A card of a kind this build does not know is dropped, not drawn wrong.
    public var cards: [QuestionCard]
    /// What waits on the person (open cards of every kind + ready for-you to-dos, 2026-12-09 plan O5): the number every push
    /// carries as its badge. nil: an older bridge.
    public var badge: Int?
    /// The bridge serves the app's bundled board (native shell step 2, D5): said only when its board is on and this caller's
    /// Host would pass the app's board gate. nil: an older bridge (the app keeps its native window).
    public var appBoard: Bool?
    /// The Lock Screen's numbers (story #325, bridge/activity.mjs): workers running, cards and questions waiting, ready For
    /// you to-dos, and the one line with names in it. nil: an older bridge.
    public var activity: BridgeActivity?

    /// This Mac can send Apple's remote notifications (it has the key; to-do #3677). nil: an older bridge.
    public var push: Bool?

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        now = try c.decodeIfPresent(StatusNow.self, forKey: .now)
        recent = try c.decodeIfPresent([StatusNow].self, forKey: .recent) ?? []
        terminal = try c.decodeIfPresent(Bool.self, forKey: .terminal) ?? false
        terminalLive = try c.decodeIfPresent(Bool.self, forKey: .terminalLive) ?? false
        desk = try c.decodeIfPresent(Bool.self, forKey: .desk) ?? false
        deskLive = try c.decodeIfPresent(Bool.self, forKey: .deskLive) ?? false
        sessions = try c.decodeIfPresent(Bool.self, forKey: .sessions) ?? false
        quota = try c.decodeIfPresent(Quota.self, forKey: .quota)
        deployInMs = try c.decodeIfPresent(Double.self, forKey: .deployInMs) ?? 0
        deployHold = try c.decodeIfPresent(Bool.self, forKey: .deployHold) ?? false
        aiLive = try c.decodeIfPresent(Bool.self, forKey: .aiLive)
        aiSeenAt = try c.decodeIfPresent(Double.self, forKey: .aiSeenAt)
        aiState = try c.decodeIfPresent(String.self, forKey: .aiState)
        aiText = (try? c.decodeIfPresent(AIStateText.self, forKey: .aiText)) ?? nil
        // one card this build cannot read is dropped, never the whole status (convention audit B4; to-do #179)
        asks = ((try? c.decodeIfPresent([Lossy<AskCard>].self, forKey: .asks)) ?? nil ?? []).compactMap(\.value)
        decideUrl = try c.decodeIfPresent(String.self, forKey: .decideUrl)
        cards = ((try? c.decodeIfPresent([Lossy<QuestionCard>].self, forKey: .cards)) ?? nil ?? []).compactMap(\.value).filter { $0.kind == "question" && !$0.questions.isEmpty }
        badge = (try? c.decodeIfPresent(Int.self, forKey: .badge)) ?? nil
        appBoard = (try? c.decodeIfPresent(Bool.self, forKey: .appBoard)) ?? nil
        activity = (try? c.decodeIfPresent(BridgeActivity.self, forKey: .activity)) ?? nil
        push = (try? c.decodeIfPresent(Bool.self, forKey: .push)) ?? nil
    }
    enum Keys: String, CodingKey { case now, recent, terminal, terminalLive, desk, deskLive, sessions, quota, deployInMs, deployHold, aiLive, aiSeenAt, aiState, aiText, asks, decideUrl, cards, badge, appBoard, activity, push }
}

/// One element of a list that decodes on its own: a bad one is nil instead of failing the whole list.
/// The words for the AI state (bridge/served.mjs aiText): the label beside the dot ("" when listening), its tooltip, the
/// line over the chat (nil when listening).
public struct AIStateText: Codable, Equatable, Sendable {
    public var label: String
    public var tip: String
    public var warning: String?
    public init(label: String, tip: String, warning: String?) { self.label = label; self.tip = tip; self.warning = warning }
    /// What the app shows for a state it does not know and the bridge sent no words for: unknown, never offline
    /// (bridge/served.mjs AI_TEXT_UNKNOWN; tests/contract/served.json `unknown.ai`).
    public static let unknown = AIStateText(label: "Claude: state unknown", tip: "Connected · the bridge sent an AI state this client does not know", warning: "Claude's state is unknown")
}

struct Lossy<T: Decodable>: Decodable {
    let value: T?
    init(from d: Decoder) throws { value = try? T(from: d) }
}

/// One choice on a question card: its label (what is sent back) and the line under it.
public struct CardOption: Codable, Sendable, Equatable, Hashable {
    public var label: String
    public var description: String?
}

/// One question of a question card (AskUserQuestion's own shape): a short header chip, the question, its options.
public struct CardQuestion: Codable, Sendable, Equatable {
    public var question: String
    public var header: String?
    public var multiSelect: Bool?
    public var options: [CardOption]
    public var isMulti: Bool { multiSelect ?? false }
}

/// A question the session asked (work-ready plan A2), from the status answer's `cards`. A question grants nothing: it is
/// answered on the bridge's own address by whoever holds the app, never through the decision listener.
public struct QuestionCard: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var kind: String
    public var questions: [CardQuestion]
    public var app: String?
    /// Epoch milliseconds.
    public var expiresAt: Double?
    /// Epoch milliseconds: when Claude stops waiting for the tap (the hook's 30 min; a newer bridge). The card lives longer.
    public var waitUntil: Double?
    public var createdAt: Double?
    /// One single-choice question: a tap on an option answers the card at once. Anything else is picked, then sent.
    public var answersOnTap: Bool { questions.count == 1 && !questions[0].isMulti }

    /// What the card's corner says (code review of batch 2): how long Claude still waits, never the card's 2 h life. An older
    /// bridge sends no `waitUntil`: the hook's 30 min from `createdAt`; neither: nothing. `now`: epoch milliseconds.
    public func waitWords(now: Double) -> String? {
        guard let until = waitUntil ?? createdAt.map({ $0 + 30 * 60000 }) else { return nil }
        let left = Int(((until - now) / 1000).rounded(.up))
        if left <= 0 { return "Claude went on with a default; an answer still reaches it" }
        return left >= 60 ? "Claude waits \((left + 59) / 60) min" : "Claude waits \(left) s"
    }
}

/// One open permission card (the status answer's `asks`). `kind`: "permission" (a prompt) or "blocked" (auto mode refused it).
public struct AskCard: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var kind: String
    public var tool: String
    public var summary: String
    public var detail: String?
    /// The tool call's own plain description, apart from the block reason (a newer bridge).
    public var what: String?
    /// Why it asks: the auto-mode block reason ("Classifier unavailable"), nil on a prompt.
    public var reason: String?
    /// What Claude is trying to do in plain words (the bridge's line; `plain` falls back for an older bridge).
    public var blurb: String?
    public var repo: String?
    public var agent_type: String?
    /// A background worker's card: the worker's plain label (its Work row's), nil for the main session's or an older bridge.
    public var worker: String?
    /// Epoch milliseconds.
    public var expiresAt: Double?
    /// A worker's refusal card: Allow lets the worker try again ("Retry").
    public var retry: Bool?
    /// The head and the buttons as the bridge words them (bridge/cardtext.mjs cardHead, cardButtons; convention audit
    /// B1, B3); nil from an older bridge, which keeps the app's own words.
    public var head: String?
    public var allow: String?
    public var deny: String?
    /// What a paired phone can do with it (to-do #4150); nil: not sent to one, or an older bridge.
    public var phone: PhoneLimit?
    /// cut: the phone did not get the whole text, so it can only deny it; until: the end of its time to answer, epoch ms.
    public struct PhoneLimit: Codable, Sendable, Equatable {
        public var cut: Bool?
        public var until: Double?
        public init(cut: Bool? = nil, until: Double? = nil) { self.cut = cut; self.until = until }
    }
    public var isBlocked: Bool { kind == "blocked" }
    public var isRetry: Bool { retry ?? false }
    public var allowLabel: String { nonEmpty(allow) ?? (isRetry ? "Retry" : "Allow once") }
    public var denyLabel: String { nonEmpty(deny) ?? (isBlocked || isRetry ? "Leave it" : "Deny") }
    private func nonEmpty(_ s: String?) -> String? { s.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 } }
    /// The card's head: the bridge's, else what it asks, where, and whose (a worker by its label, else the agent type).
    public var headline: String {
        if let h = nonEmpty(head) { return h }
        let repo = (repo ?? "").isEmpty ? "" : " in \(repo!)"
        let label = (worker ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let who = !label.isEmpty ? " (worker \"\(label)\")" : (agent_type ?? "").isEmpty ? "" : " (\(agent_type!))"
        return isBlocked ? "Auto mode blocked: \(tool)\(repo)\(who)" : "Claude wants to run: \(tool)\(repo)\(who)"
    }
    /// The dimmed "Why it asks" line; "Classifier unavailable" becomes plain words. nil when there is no reason.
    public var whyLine: String? {
        guard let r = (reason ?? (isBlocked ? detail : nil))?.trimmingCharacters(in: .whitespacesAndNewlines), !r.isEmpty else { return nil }
        let plainReason = r.lowercased().contains("classifier unavailable") ? "Auto-approval couldn't check this one" : r
        return "Why it asks: " + plainReason
    }
    /// The line that leads the card (#1096): the tool's own description, else a short phrase from the tool name.
    public var plain: String {
        for t in [what, blurb, isBlocked ? nil : detail] { if let t, !t.trimmingCharacters(in: .whitespaces).isEmpty { return t } }
        let file = String(summary.prefix(100))
        switch tool {
        case "Bash": return "Run a shell command"
        case "Edit", "MultiEdit", "Write", "NotebookEdit": return file.isEmpty ? "Edit a file" : "Edit " + file
        case "Read": return file.isEmpty ? "Read a file" : "Read " + file
        case "WebFetch", "WebSearch": return file.isEmpty ? "Look something up online" : "Look up " + file
        default: return tool.isEmpty ? "Do something" : "Use " + tool
        }
    }
}

/// One card's state, and the answer to a decision.
public struct AskReply: Codable, Sendable, Equatable {
    public var status: String
    public var decision: String?
    /// A question card's answers (question → the labels picked, comma-separated, or the typed text).
    public var answers: [String: String]?
}

public struct InboxNote: Codable, Sendable, Equatable {
    public var id: Int
    public var text: String
    public var t: Double?
    public var from: String?
    /// The bridge's routine acknowledgement ("Got it (#n).", "Claude has #n now."): the chat shows ticks instead.
    public var routine: Bool?
    /// "chat": a Worker message handed to a song's own chat (#1189) — `text` is the message, `song` the song's path (or its title when
    /// the sender gave no path), `songTitle` its title, `tag` the "[App]" word the sending client prefixed (nil: none), `device` the
    /// `x-nr-device` id the sending client put on its POST (nil: an older row — the tag decides whose it is), `row` the queue row.
    public var kind: String?
    public var song: String?
    public var songTitle: String?
    public var tag: String?
    public var device: String?
    public var row: Int?
    /// Pictures the AI sent with the note (`--image`, #1442); fetched by id from GET /v1/images/<id>. The text may then be empty.
    public var images: [NoteImage]?
    /// The message or note this note answers (`--reply-to`, #1448).
    public var replyTo: ReplyRef?
    public init(id: Int, text: String, t: Double? = nil, from: String? = nil, routine: Bool? = nil,
                kind: String? = nil, song: String? = nil, songTitle: String? = nil, tag: String? = nil, device: String? = nil, row: Int? = nil,
                images: [NoteImage]? = nil, replyTo: ReplyRef? = nil) {
        self.id = id; self.text = text; self.t = t; self.from = from; self.routine = routine
        self.kind = kind; self.song = song; self.songTitle = songTitle; self.tag = tag; self.device = device; self.row = row
        self.images = images; self.replyTo = replyTo
    }
    /// Hidden from the chat: flagged by the bridge, or (an older bridge) one of the three routine acks by its words.
    public var isRoutine: Bool { routine == true || TickText.isRoutine(text) }
    /// A hand-off to a song's chat: never a note in the Worker chat (ChatForwards takes it).
    public var isChat: Bool { kind == "chat" && !(song ?? "").isEmpty }
}

/// One picture on a note: the bridge's id and its pixel size (0 when the bridge could not read it).
public struct NoteImage: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var id: String
    public var w: Int?
    public var h: Int?
    public init(id: String, w: Int? = nil, h: Int? = nil) { self.id = id; self.w = w; self.h = h }
    /// Width over height, for a placeholder of the right shape before the bytes arrive.
    public var aspect: Double? { if let w, let h, w > 0, h > 0 { return Double(w) / Double(h) }; return nil }
}

/// A message's delivery state, WhatsApp style: one grey tick, two grey, two blue.
public enum TickState: String, Codable, Sendable, Equatable, Comparable {
    case sent, delivered, read
    private var rank: Int { switch self { case .sent: 0; case .delivered: 1; case .read: 2 } }
    public static func < (a: TickState, b: TickState) -> Bool { a.rank < b.rank }
    /// The spoken label.
    public var label: String { switch self { case .sent: "Sent"; case .delivered: "Delivered"; case .read: "Read" } }
}

/// One of the user's own messages as the bridge tracked it (`ticks` on GET /v1/inbox): when it was stored, printed to the AI, acted on.
public struct RowTick: Codable, Sendable, Equatable {
    public var id: Int
    /// The row's creation time (ms): row ids restart if the bridge's file is reset, so a tick only applies to a message sent at about this time.
    public var t: Double?
    public var receivedAt: Double?
    public var deliveredAt: Double?
    public var readAt: Double?
    /// The AI's tapback on this message (#1817: `--react n ❤️`); nil = none. An older bridge never sends it.
    public var reaction: String?
    /// The row's words, the device that sent it (`x-nr-device`, or "board" for the web board) and its quote (web board review R3),
    /// so a message sent from another device or the board is drawn here too. An older bridge sends none of them.
    public var text: String?
    public var device: String?
    public var replyTo: ReplyRef?
    /// True when the bridge cut `text` to its first 4,000 characters (a poll carries 30 rows every few seconds). The bridge leaves
    /// `text` out of this device's own rows (it sent `x-nr-device`), so only other devices' rows arrive with words.
    public var textCut: Bool?
    /// True when the AI read it and sends no words back (`--read n --no-reply`, #1554): the typing dots end. An older bridge never sends it.
    public var noReply: Bool?
    public init(id: Int, t: Double? = nil, receivedAt: Double? = nil, deliveredAt: Double? = nil, readAt: Double? = nil, reaction: String? = nil,
                text: String? = nil, device: String? = nil, replyTo: ReplyRef? = nil, textCut: Bool? = nil, noReply: Bool? = nil) {
        self.id = id; self.t = t; self.receivedAt = receivedAt; self.deliveredAt = deliveredAt; self.readAt = readAt; self.reaction = reaction
        self.text = text; self.device = device; self.replyTo = replyTo; self.textCut = textCut; self.noReply = noReply
    }
    /// nil: the bridge has not stored it (no ticks).
    public var state: TickState? {
        if readAt != nil { return .read }
        if deliveredAt != nil { return .delivered }
        return receivedAt != nil ? .sent : nil
    }
}

public enum TickText {
    /// The three routine acks the bridge has said: they are ticks now.
    public static func isRoutine(_ text: String) -> Bool {
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return t.range(of: #"^(Got it \(#\d+\)\.|Claude has #\d+ now\.|Sent to Claude \(#\d+\)\.?( It'll answer here\.)?)$"#, options: .regularExpression) != nil
    }
}

public struct Inbox: Codable, Sendable, Equatable {
    public var last: Int
    public var notes: [InboxNote]
    public var ticks: [RowTick]
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        last = try c.decodeIfPresent(Int.self, forKey: .last) ?? 0
        notes = try c.decodeIfPresent([InboxNote].self, forKey: .notes) ?? []
        ticks = try c.decodeIfPresent([RowTick].self, forKey: .ticks) ?? []
    }
    enum Keys: String, CodingKey { case last, notes, ticks }
}

/// POST /v1/terminal's answer. Every field is optional on the wire.
public struct TerminalPosted: Codable, Sendable, Equatable {
    public var id: Int?
    public var now: StatusNow?
    public init(id: Int? = nil, now: StatusNow? = nil) { self.id = id; self.now = now }
}

public struct SessionUsage: Codable, Sendable, Equatable {
    public var turns: Int
    public var tokens: Int
    public var cost: Double
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        turns = try c.decodeIfPresent(Int.self, forKey: .turns) ?? 0
        tokens = try c.decodeIfPresent(Int.self, forKey: .tokens) ?? 0
        cost = try c.decodeIfPresent(Double.self, forKey: .cost) ?? 0
    }
    enum Keys: String, CodingKey { case turns, tokens, cost }
}

public struct CompactResult: Codable, Sendable, Equatable {
    public var turnsBefore: Int
    public var turnsAfter: Int
    public var tokensBefore: Int
    public var tokensAfter: Int
}

public struct TerminalPrefs: Codable, Sendable, Equatable {
    public var advisor: String?
    public var builder: String?
}

/// One row of the Front Desk thread (GET /v1/desk): a message to it (`msg`; a Worker reporting back has `fwd`) or a note from it.
/// `uid` (kind + id) is the identity: the queue and the inbox count ids separately.
public struct DeskRow: Codable, Sendable, Equatable {
    public var kind: String
    public var id: Int
    public var t: Double
    public var src: String?
    public var label: String?
    public var fwd: String?
    public var from: String?
    public var text: String
    public var oneoff: Bool?
    public var answered: Int?
    public init(kind: String, id: Int, t: Double, src: String? = nil, label: String? = nil, fwd: String? = nil, from: String? = nil,
                text: String, oneoff: Bool? = nil, answered: Int? = nil) {
        self.kind = kind; self.id = id; self.t = t; self.src = src; self.label = label; self.fwd = fwd; self.from = from
        self.text = text; self.oneoff = oneoff; self.answered = answered
    }
    public var uid: String { "\(kind)#\(id)" }
}

public struct DeskWindow: Codable, Sendable, Equatable {
    public var last: Double
    public var rows: [DeskRow]
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        last = try c.decodeIfPresent(Double.self, forKey: .last) ?? 0
        rows = try c.decodeIfPresent([DeskRow].self, forKey: .rows) ?? []
    }
    enum Keys: String, CodingKey { case last, rows }
}

/// POST /v1/terminal {app: "front-desk"}'s answer. `live == false`: nobody is reading the Front Desk's queue, the row is a one-off.
public struct DeskPosted: Codable, Sendable, Equatable {
    public var id: Int?
    public var t: Double?
    public var live: Bool?
    public var now: StatusNow?
    public init(id: Int? = nil, t: Double? = nil, live: Bool? = nil, now: StatusNow? = nil) { self.id = id; self.t = t; self.live = live; self.now = now }
}
