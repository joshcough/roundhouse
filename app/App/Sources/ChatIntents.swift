import AppIntents
import Foundation
import UIKit
import BridgeChat

/// Siri, Shortcuts, Spotlight and the Action button (O4, #2006): "Tell Claude" sends his words the way the composer's Send
/// does, and "What needs me?" says in one sentence what waits for him. Neither opens the app. Both read the app's own bridge
/// address and token (Settings, else the built-in address); nothing new is stored.
@MainActor
enum ChatIntents {
    /// Where the intents reach the bridge. Tests swap it for a StubBridge; the app never does.
    struct Env {
        /// The chat record a send goes through (its words land in the chat, with their tick).
        var terminal: @MainActor () -> TerminalChat
        var client: @MainActor () -> BridgeClient
        /// The device is unlocked (its protected data can be read). Tests swap it; the app never does.
        var unlocked: @MainActor () -> Bool = { UIApplication.shared.isProtectedDataAvailable }
        /// After a send went out: the composer's follow-up (pull the bridge's ack and any note in now, not on the next poll).
        var afterSent: @MainActor () async -> Void = {}

        /// Everything through one window model: its chat record (whose send also starts the monitor's fast polling) and its
        /// inbox poll, the composer's own path.
        static func through(_ model: AIWindowModel, client: @escaping @MainActor () -> BridgeClient = { ChatIntents.appClient() }) -> Env {
            Env(terminal: { model.terminal }, client: client, afterSent: { await model.monitor.pollInbox() })
        }
    }

    /// The app's one chat model (ChatModel.shared), built by whichever comes first, the window or an intent. A send from Siri
    /// goes through the record the window shows and saves, so the window never writes over it (code review of #2006: a
    /// second record over the same file lost the message to the window's next save).
    /// The follow-up refreshes the board (every window of the app is one now); the hidden native chat never polls (C3-6).
    static var env = Env(terminal: { ChatModel.shared.terminal }, client: { appClient() },
                         afterSent: { ShellRouter.shared.send(.refresh) })

    /// The app's own BridgeConfig, as the window builds it (AIWindowModel sets the session key and app id the same way).
    static func appClient() -> BridgeClient {
        var c = ChatAppHost.config()
        c.appId = ChatAppHost().appId
        return BridgeClient(config: c)
    }

    // MARK: Tell Claude

    /// What Siri says instead of sending from a locked device.
    static let lockedWords = "Not sent. Unlock this device first."

    /// "Tell Claude" as the intent runs it. Claude edits code and runs commands on the Mac, so nothing is sent from a locked
    /// device: TellClaudeIntent.authenticationPolicy has the system ask for the unlock first, and this refuses on its own
    /// if a locked run ever gets here (no record is made, nothing is posted).
    static func tellFromIntent(_ words: String) async -> String {
        guard env.unlocked() else { return lockedWords }
        return await tell(words, via: env.terminal(), then: env.afterSent)
    }

    /// How long a send waits for one already in flight (another Siri request, or the composer) before giving up.
    static let waitForSending: Duration = .seconds(20)

    /// Sends `words` through TerminalChat.send (app `chat`, the composer's path), then `then` (the composer's inbox poll);
    /// the sentence Siri says. Two overlapping requests queue on the one record: the second waits for the first's POST.
    static func tell(_ words: String, via terminal: TerminalChat, then: @MainActor () async -> Void = {}) async -> String {
        let clock = ContinuousClock(), until = clock.now + waitForSending
        while terminal.sending && clock.now < until { try? await Task.sleep(for: .milliseconds(100)) }
        switch await terminal.send(words) {
        case .sent(let p):
            await then()
            return p.id.map { "Sent to Claude (#\($0))." } ?? "Sent to Claude."
        case .failed(let w): return "Not sent. " + plain(w)
        }
    }

    /// TerminalChat's reasons, said aloud.
    static func plain(_ words: String) -> String {
        switch words {
        case BridgeError.unreachable.words, BridgeError.timeout.words, BridgeError.interrupted.words: return "The Mac isn't reachable."
        case "nothing to send": return "There was nothing to send."
        case "a message is still being sent": return "A message is still being sent."
        default: return words
        }
    }

    // MARK: What needs me?

    /// Counts for the sentence: open cards (Allow/Deny and questions), ready For-you to-dos, helpers working.
    struct Needs: Equatable {
        var cards = 0, todos = 0, helpers = 0
    }

    /// GET /v1/status (its `asks` and `cards` are GET /v1/asks's two lists, the same open cards), /v1/todos and /v1/agents.
    /// A bridge without the to-do or agents route (404) counts none of those.
    static func needs(_ client: BridgeClient) async throws -> Needs {
        async let s = client.status()
        async let t = orNone { try await client.todos(since: 0).todos ?? [] }
        async let a = orNone { try await client.agents(since: 0).agents }
        let (status, todos, agents) = try await (s, t, a)
        return Needs(cards: status.asks.count + status.cards.count,
                     todos: todos.filter(isForYouReady).count,
                     helpers: agents.filter { $0.shown.group == "working" }.count)
    }

    private static func orNone<T>(_ get: () async throws -> [T]) async throws -> [T] {
        do { return try await get() } catch BridgeError.http(404, _) { return [] }
    }

    /// The To-do panel's For you count (TodosStore.forYouCount): open, not for Claude, not an Open question, not blocked.
    static func isForYouReady(_ t: TodoItem) -> Bool { !t.done && !t.isForClaude && !t.isOpenItem && !t.isBlocked }

    /// "2 cards, 3 to-dos for you, 4 helpers working." / "Nothing needs you." / "Nothing needs you; 1 helper working."
    static func sentence(_ n: Needs) -> String {
        func count(_ k: Int, _ one: String, _ many: String) -> String { "\(k) \(k == 1 ? one : many)" }
        let helpers = n.helpers == 0 ? nil : count(n.helpers, "helper working", "helpers working")
        var parts: [String] = []
        if n.cards > 0 { parts.append(count(n.cards, "card", "cards")) }
        if n.todos > 0 { parts.append(count(n.todos, "to-do for you", "to-dos for you")) }
        if parts.isEmpty { return "Nothing needs you" + (helpers.map { "; " + $0 } ?? "") + "." }
        if let h = helpers { parts.append(h) }
        return parts.joined(separator: ", ") + "."
    }

    /// The sentence Siri says for "What needs me?", the failure included.
    static func whatNeedsMe(_ client: BridgeClient) async -> String {
        do { return sentence(try await needs(client)) }
        catch let e as BridgeError {
            switch e {
            case .unreachable, .timeout, .interrupted: return "Couldn't check. The Mac isn't reachable."
            case .http(401, _): return "Couldn't check. " + e.words
            // May be said on a locked device: the status only, never the bridge's own message text.
            case .http(let status, _): return "Couldn't check. The Mac answered \(status)."
            case .badResponse: return "Couldn't check. " + e.words
            }
        } catch { return "Couldn't check. The Mac isn't reachable." }
    }
}

struct TellClaudeIntent: AppIntent {
    static let title: LocalizedStringResource = "Tell Claude"
    static let description = IntentDescription("Sends a message to Claude, like Send in the chat.")
    static let openAppWhenRun = false
    /// Never from a locked device (code review of #2006): whoever holds the locked phone can talk to Siri, and this message
    /// reaches an AI that edits code and runs commands on the Mac. The system asks for the unlock before perform() runs.
    static let authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Message", requestValueDialog: "What should I tell Claude?")
    var text: String

    init() {}
    init(text: String) { self.text = text }

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog & ReturnsValue<String> {
        let said = await ChatIntents.tellFromIntent(text)
        return .result(value: said, dialog: IntentDialog(stringLiteral: said))
    }
}

struct WhatNeedsMeIntent: AppIntent {
    static let title: LocalizedStringResource = "What needs me?"
    static let description = IntentDescription("Says how many cards, to-dos for you and working helpers are waiting.")
    static let openAppWhenRun = false
    /// Allowed on a locked device: it only reads, and says counts and fixed words (no title, label, message or bridge text).
    static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed

    @MainActor
    func perform() async throws -> some IntentResult & ProvidesDialog & ReturnsValue<String> {
        let said = await ChatIntents.whatNeedsMe(ChatIntents.env.client())
        return .result(value: said, dialog: IntentDialog(stringLiteral: said))
    }
}

/// A lane of the board (native shell step 5): Siri's "Open To do in Roundhouse" opens the app on it. Each case is one
/// of the board's fixed routes (ShellRouter.lanes); nothing he says goes into the page.
enum BoardLane: String, AppEnum {
    case chat, work, todos, graph, mrs, jira

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Board lane"
    static let caseDisplayRepresentations: [BoardLane: DisplayRepresentation] = [
        .chat: "Chat", .work: "Work", .todos: "To do", .graph: "Graph", .mrs: "MRs", .jira: "Jira",
    ]

    /// The board's route for the lane (board BoardHelpers.parseRoute): Work is the agents lane.
    var slug: String { self == .work ? "agents" : rawValue }
}

struct OpenLaneIntent: AppIntent {
    static let title: LocalizedStringResource = "Open a board lane"
    static let description = IntentDescription("Opens Roundhouse on one lane of the board: Chat, Work, To do, Graph, MRs or Jira.")
    static let openAppWhenRun = true

    @Parameter(title: "Lane", default: .todos)
    var lane: BoardLane

    init() {}
    init(lane: BoardLane) { self.lane = lane }

    @MainActor
    func perform() async throws -> some IntentResult {
        ShellRouter.shared.send(.lane(lane.slug))
        return .result()
    }
}

/// All three show in Shortcuts, Spotlight and the Action button's list with no set-up. A phrase can only carry an entity or enum
/// parameter, never free text, so "Tell Claude" asks for the words after its phrase.
struct ChatShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: TellClaudeIntent(),
                    phrases: ["Tell Claude in \(.applicationName)", "Message Claude in \(.applicationName)",
                              "Send Claude a message in \(.applicationName)"],
                    shortTitle: "Tell Claude", systemImageName: "paperplane")
        AppShortcut(intent: WhatNeedsMeIntent(),
                    phrases: ["What needs me in \(.applicationName)", "Ask \(.applicationName) what needs me"],
                    shortTitle: "What needs me?", systemImageName: "tray")
        AppShortcut(intent: OpenLaneIntent(),
                    phrases: ["Open \(\.$lane) in \(.applicationName)", "Show \(\.$lane) in \(.applicationName)"],
                    shortTitle: "Open a lane", systemImageName: "rectangle.split.3x1")
    }
}
