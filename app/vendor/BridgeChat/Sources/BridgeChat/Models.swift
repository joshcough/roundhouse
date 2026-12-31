import Foundation

/// A JSON value, so tool schemas and request bodies stay Sendable and Codable.
public enum JSONValue: Codable, Sendable, Equatable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    public subscript(key: String) -> JSONValue? {
        if case .object(let o) = self { return o[key] }
        return nil
    }
    public subscript(index: Int) -> JSONValue? {
        if case .array(let a) = self, a.indices.contains(index) { return a[index] }
        return nil
    }
    public var string: String? { if case .string(let s) = self { return s }; return nil }
    public var array: [JSONValue]? { if case .array(let a) = self { return a }; return nil }
    public var object: [String: JSONValue]? { if case .object(let o) = self { return o }; return nil }
    public var double: Double? { if case .number(let n) = self { return n }; return nil }
    public var int: Int? { if case .number(let n) = self, n == n.rounded() { return Int(n) }; return nil }
    public var bool: Bool? { if case .bool(let b) = self { return b }; return nil }

    public static func parse(_ text: String) -> JSONValue? {
        guard let d = text.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(JSONValue.self, from: d)
    }

    /// Compact text with sorted keys (deterministic).
    public var text: String {
        let e = JSONEncoder()
        e.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return (try? e.encode(self)).flatMap { String(data: $0, encoding: .utf8) } ?? "null"
    }
}

/// An OpenAI function tool. `schema` is the JSON-schema `parameters` object.
public struct ToolSpec: Sendable, Equatable {
    public var name: String
    public var description: String
    public var schema: JSONValue
    public init(name: String, description: String, schema: JSONValue) {
        self.name = name; self.description = description; self.schema = schema
    }
    var wire: JSONValue {
        .object(["type": .string("function"),
                 "function": .object(["name": .string(name), "description": .string(description),
                                      "parameters": schema])])
    }
}

public struct ToolCall: Codable, Sendable, Equatable {
    public var id: String
    public var name: String
    /// The JSON the model wrote, whole. A model can write broken JSON: the host parses it and answers with an error when it does not parse.
    public var arguments: String
    public init(id: String, name: String, arguments: String) {
        self.id = id; self.name = name; self.arguments = arguments
    }
    var wire: JSONValue {
        .object(["id": .string(id), "type": .string("function"),
                 "function": .object(["name": .string(name), "arguments": .string(arguments)])])
    }
}

/// The next piece of a tool call that is still being written. A preview: only `.toolCalls` says the call is whole and may run.
public struct ToolCallPiece: Sendable, Equatable {
    /// Tells the calls of one reply apart (not always counted from 0).
    public var index: Int
    public var id: String
    public var name: String
    /// What was written since the last piece, cut anywhere.
    public var arguments: String
    public init(index: Int, id: String, name: String, arguments: String) {
        self.index = index; self.id = id; self.name = name; self.arguments = arguments
    }
}

/// `.final`: the line is the whole answer, no second model round. `.result`: goes back to the model.
public enum ToolResult: Sendable, Equatable {
    case final(String)
    case result(String)
    public var text: String {
        switch self { case .final(let s), .result(let s): return s }
    }
    public var isFinal: Bool { if case .final = self { return true }; return false }
}

public struct ChatMessage: Codable, Sendable, Equatable, Identifiable {
    public enum Role: String, Codable, Sendable { case user, assistant, tool, note }
    public var id: String
    public var role: Role
    public var text: String
    public var at: Date
    public var toolCalls: [ToolCall]?
    public var toolCallId: String?
    /// Who a note came from ("terminal", ...); nil for everything else. Old files decode it as nil.
    public var from: String?
    /// The bridge's queue row for a message sent to Claude Code, and its ticks. Old files decode both as nil (no ticks).
    public var rowId: Int?
    public var tick: TickState?
    /// A note's pictures (#1442). Old files decode it as nil.
    public var images: [NoteImage]?
    /// The bridge's inbox id of a note (#1448), so a reply can name it. Old files decode it as nil.
    public var noteId: Int?
    /// The message or note this one answers (#1448). Old files decode it as nil.
    public var replyTo: ReplyRef?
    /// A tapback (#1814/#1817): on a note, his; on his message, the AI's. One per message. Old files decode it as nil.
    public var reaction: String?
    /// His message the AI read with no words back meant (`--read n --no-reply`, #1554). Old files decode it as nil.
    public var noReply: Bool?
    public init(id: String = UUID().uuidString, role: Role, text: String, at: Date = Date(),
                toolCalls: [ToolCall]? = nil, toolCallId: String? = nil, from: String? = nil,
                rowId: Int? = nil, tick: TickState? = nil, images: [NoteImage]? = nil,
                noteId: Int? = nil, replyTo: ReplyRef? = nil, reaction: String? = nil, noReply: Bool? = nil) {
        self.id = id; self.role = role; self.text = text; self.at = at
        self.toolCalls = toolCalls; self.toolCallId = toolCallId; self.from = from
        self.rowId = rowId; self.tick = tick; self.images = images
        self.noteId = noteId; self.replyTo = replyTo; self.reaction = reaction; self.noReply = noReply
    }
}

/// The tapbacks (#1814), in the bar's order; the bridge takes exactly these. Double-tap = the first.
public enum Reaction {
    public static let all = ["\u{2764}\u{FE0F}", "\u{1F44D}", "\u{1F44E}", "\u{203C}\u{FE0F}", "\u{2753}"]
    public static let heart = all[0]
    /// The spoken name of each.
    public static func name(_ e: String) -> String {
        switch e { case all[0]: "Heart"; case all[1]: "Thumbs up"; case all[2]: "Thumbs down"; case all[3]: "Exclamation"; case all[4]: "Question"; default: e }
    }
    /// A menu row on the Mac (#2004): the emoji and its tapback word, "❤️ Love". There each tapback
    /// is a row of its own, with room for its word.
    public static func menuTitle(_ e: String) -> String {
        let word: String = switch e { case all[0]: "Love"; case all[1]: "Like"; case all[2]: "Dislike"; case all[3]: "Important"; case all[4]: "Question"; default: name(e) }
        return "\(e) \(word)"
    }
    /// True where the long-press menu lists the tapbacks as rows (the Mac: "Designed for iPad" or native) instead of the bar.
    public static var listsInMenu: Bool {
        #if os(macOS)
        true
        #else
        ProcessInfo.processInfo.isiOSAppOnMac || ProcessInfo.processInfo.isMacCatalystApp
        #endif
    }
}

/// A quoted earlier message (#1448): `kind` "msg" = his message (a terminal row id), "note" = the AI's note (an inbox id),
/// "agent" = an Agents-panel row (#1842; `agent` is its id, `id` 0), "todo" = a To-do row (#1856; `id` is its number). `id` 0 otherwise: a message saved before ids were
/// kept; the snippet alone is quoted.
public struct ReplyRef: Codable, Sendable, Equatable {
    public var kind: String
    public var id: Int
    public var snippet: String
    /// The agent a message asks about (#1842); nil for every other quote. Old files and bridges leave it out.
    public var agent: String?
    /// The words the strip names, as the bridge stored them with the quote (bridge/served.mjs replyWho; to-do #179). nil:
    /// a quote from an older bridge, or one the app made itself.
    public var servedWho: String? = nil
    enum CodingKeys: String, CodingKey { case kind, id, snippet, agent, servedWho = "who" }
    public init(kind: String, id: Int, snippet: String, agent: String? = nil) {
        self.kind = kind; self.id = id; self.snippet = snippet; self.agent = agent
    }
    public var isMine: Bool { kind == "msg" }
    public var isAgent: Bool { kind == "agent" }
    public var isTodo: Bool { kind == "todo" }
    /// Who the quote strip names: the bridge's `who` ("MR !69", "Job"); a quote without one: "You", "Agent", "To-do #3"
    /// (#2013; "To do" with no number), "Claude" for a note, "Change" for a change, "Unknown" for a kind this app does not know.
    public var who: String {
        if let w = servedWho, !w.isEmpty { return w }
        switch kind {
        case "msg": return "You"
        case "agent": return "Agent"
        case "todo": return id > 0 ? "To-do #\(id)" : "To do"
        case "note": return "Claude"
        case "change": return "Change"
        default: return "Unknown"
        }
    }
    /// The quote of a To-do row (#1856): its title, and its number for the main session.
    public static func about(_ t: TodoItem) -> ReplyRef { ReplyRef(kind: "todo", id: t.id, snippet: snippet(t.title)) }
    /// The quote of an Agents-panel row (#1842): its label and the state its sentence gives, and its id for the main session.
    public static func about(_ a: AgentRun, now: Date = Date()) -> ReplyRef {
        let state = a.line(now: now)
        return ReplyRef(kind: "agent", id: 0, snippet: snippet(state.isEmpty ? a.label : a.label + " \u{b7} " + state), agent: a.id)
    }
    /// What a double-tap on an Agents row sends (#1842), the row quoted with it.
    public static func question(about a: AgentRun) -> String { "What's going on with \"\(a.label)\"?" }
    /// The quote for a chat message: his own message names its row, a note its inbox id. Nil for anything else.
    public static func to(_ m: ChatMessage) -> ReplyRef? {
        let snippet = Self.snippet(ShotText.display(m.text))
        switch m.role {
        case .user: return ReplyRef(kind: "msg", id: m.rowId ?? 0, snippet: snippet)
        case .note where m.from != nil:
            return ReplyRef(kind: "note", id: m.noteId ?? 0, snippet: snippet.isEmpty && !(m.images ?? []).isEmpty ? "\u{1F5BC} picture" : snippet)
        default: return nil
        }
    }
    /// About two lines of the quote strip (#1779), at most 160 characters (the bridge cuts its own quotes the same way).
    public static let snippetLimit = 160
    public static func snippet(_ text: String) -> String {
        let one = DataFold.quoteText(text).split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        return one.count > snippetLimit ? String(one.prefix(snippetLimit - 1)).trimmingCharacters(in: .whitespaces) + "\u{2026}" : one
    }
}

public struct BridgeConfig: Sendable, Equatable {
    public static let defaultModel = "claude-code-sonnet"
    /// The model name that means "answer on this device" (see `LocalBackend`); never sent to a bridge.
    public static let onDeviceModel = "on-device"
    public static let models = ["claude-code-sonnet", "claude-code-opus", "claude-code-haiku", "claude-code-fable"]

    public var baseURL: URL
    public var token: String?
    public var model: String
    public var sessionKey: String
    /// Which app on the bridge this client is (notes, terminal messages and status are per app).
    public var appId: String = "chat"
    /// The AI company this config talks to with a pasted key ("anthropic", …; `AIConnect.config`); nil = the bridge or a
    /// server of the person's own. Only AIConnect sets it: `fromDefaults` (the bridge's own keys) never does.
    public var providerId: String?
    /// The person's own AI server (`AIProvider.ownServer`), beside the Mac: only AIConnect sets it.
    public var ownServer: AIProvider?
    /// How hard Claude thinks before it answers, on the bridge only (its request field `effort`); nil: Claude Code's own setting.
    /// Never sent to an AI company. A bridge from before the field takes no notice of it.
    public enum Effort: String, Sendable, CaseIterable { case low, medium, high }
    public var effort: Effort?
    public init(baseURL: URL, token: String? = nil, model: String = BridgeConfig.defaultModel, sessionKey: String, providerId: String? = nil) {
        self.baseURL = baseURL; self.token = token; self.model = model; self.sessionKey = sessionKey; self.providerId = providerId
    }
    /// The AI company of a pasted key (the direct road: BridgeClient never takes the relay for it); nil for the bridge.
    public var provider: AIProvider? { ownServer ?? AIProvider.byId(providerId) }
    /// No address at all: neither typed nor built in (`noBridgeHost`).
    public var noBridge: Bool { baseURL.host == Self.noBridgeHost }

    /// Reads the keys BridgeSettingsView and the panel's model menu write.
    /// `defaultURL`: the host's own address (`ChatHost.bridgeDefaultURL`) when none is typed; nil: no bridge, nothing is reachable.
    /// The host of the address used when there is none (no Settings address, none built in): it resolves nowhere.
    public static let noBridgeHost = "no-bridge.invalid"

    public static func fromDefaults(sessionKey: String, defaultURL: String? = nil, defaults: UserDefaults = .standard) -> BridgeConfig {
        let raw = (defaults.string(forKey: "bridgeURL") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let none = URL(string: "https://\(noBridgeHost)/")!
        let url = URL(string: raw.isEmpty ? (defaultURL ?? "") : raw) ?? defaultURL.flatMap { URL(string: $0) } ?? none
        let tok = (defaults.string(forKey: "bridgeToken") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let stored = defaults.string(forKey: "aiModel").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 }
        let model = stored ?? defaultModel
        return BridgeConfig(baseURL: url, token: tok.isEmpty ? nil : tok,
                            model: model, sessionKey: sessionKey)   // any typed id goes through (the web's model field is free text); the bridge answers an unknown one
    }
}

/// What went wrong, as a kind. Wording is in `words`.
public enum BridgeError: Error, Sendable, Equatable {
    case unreachable
    case timeout
    case interrupted          // the stream ended before [DONE]
    case http(Int, String?)   // status, the bridge's own message
    case badResponse

    public var words: String {
        let it = "Your \(BridgeWords.computer)"
        switch self {
        case .unreachable: return "\(it) does not answer. Is it on, awake and online?"
        case .timeout: return "\(it) did not answer in time. It may be busy or asleep. Try again."
        case .interrupted: return "The connection dropped before the reply finished. Ask again."
        case .http(401, _): return "\(it) wants a password before it answers. Type it in Settings."
        case .http(503, let m?) where m.hasPrefix("Claude on your Mac "): return m   // the Mac says all of it itself
        case .http(_, let m?) where !m.isEmpty: return "\(it) could not do that: \(m)"
        case .http(let s, _): return "Something went wrong on your \(BridgeWords.computer) (error \(s)). Try again. If this stays, restart that \(BridgeWords.computer)."
        case .badResponse: return "\(it) sent an answer this app does not understand. Update both, then try again."
        }
    }
    /// The same when the one that was asked is known: on the very Mac this app runs on, "is it on?" is no question.
    func words(at u: URL?, onMac: Bool = ThisMac.here) -> String {
        guard self == .unreachable, onMac, ThisMac.isLoopback(u) else { return words }
        return "The program that answers you is not running on this Mac. It starts by itself when you log in, so restarting the Mac starts it too."
    }

    /// The words for this failure when the other end is an AI company (`p`), else `words`. A company's own error text is
    /// never shown for 401/403 (it can echo part of the key).
    public func words(for p: AIProvider?) -> String {
        guard let p else { return words }
        if p.isOwnServer {
            switch self {
            case .unreachable: return "\(p.name) does not answer. Is it open on your computer, with its server on, and is this device on the same Wi-Fi?"
            case .timeout: return "\(p.name) did not answer in time. A large model can take a minute to start: try again."
            default: break
            }
        }
        switch self {
        case .unreachable: return "\(p.name) could not be reached. Check that this device is online, then try again."
        case .timeout: return "\(p.name) did not answer in time. Try again."
        case .interrupted: return "The connection to \(p.name) dropped before the reply finished. Ask again."
        case .http(let s, let m): return p.words(status: s, message: m)
        case .badResponse: return "\(p.name) sent an answer this app does not understand. Try again. If this stays, update this app."
        }
    }
}

/// Stream events.
public enum BridgeEvent: Sendable, Equatable {
    case delta(String)
    /// A progress note ("using Read ..."), never reply text.
    case note(String)
    case toolCalls([ToolCall])
    /// A tool call grows (`ChatHost.callGrew`); `.toolCalls` still brings it whole. A bridge from before the pieces: one, at the end.
    case toolCallPiece(ToolCallPiece)
    /// The model's own content blocks for this turn (Anthropic), to send back unchanged with the tool results.
    case assistantBlocks(JSONValue)
    case done
    /// The bridge reported an error inside the stream (the stream still ends).
    case error(String)

    /// `.error`'s words when the model ran out of room in the middle of a tool call: the call is dropped, never run.
    public static let cutOffWords = "The reply was cut off before it was complete, so nothing was done with it. Ask again."
    /// `.error`'s words when the model declined.
    public static let declinedWords = "The model declined to answer that."
}

/// A job's state as GET /v1/jobs/:id reports it.
public enum JobStatus: Sendable, Equatable {
    case notFound
    case running(text: String)
    case done(text: String, calls: [ToolCall])
    case failed(String)
}
