import Foundation
import Observation

@MainActor
public protocol ChatHost: AnyObject {
    var systemPrompt: String { get }
    /// Facts block, built fresh each send.
    func context() -> String
    var tools: [ToolSpec] { get }
    func run(_ call: ToolCall) async -> ToolResult
    /// A tool call grows while the model writes it: `call.arguments` is all there is so far (not yet whole JSON), `piece` what is
    /// new in it. For showing the first parts of a long answer early; nothing more may be done with it, because a call can still be
    /// cut off, and then `run` never comes. When it does, it brings the whole call, whose spacing may differ. A turn picked up after a
    /// lost connection starts the call over (`call.arguments == piece`), and through the relay the pieces are larger and rarer.
    /// Default: nothing.
    func callGrew(_ call: ToolCall, piece: String)
    /// The app's display name; goes in front of every Terminal message as "[<appName>] ".
    var appName: String { get }
    /// The app's id on the bridge ("guitar", "tuner"; "chat" when not overridden): notes, terminal messages and the status line are per app.
    var appId: String { get }
    /// The empty-chat bubble of a tab (the host's words).
    func greeting(_ tab: AITab) -> String?
    /// Facts to put before a Terminal message; nil for none.
    func terminalContext() -> String?
    /// The message box's placeholder for a tab; nil: the window's own wording.
    func placeholder(_ tab: AITab) -> String?
    /// Opt in to the shared Front Desk tab (the ✦ tab becomes the one thread every app shares). Off: the tab stays this app's own Ask.
    var deskEnabled: Bool { get }
    /// One line of this app's context for a Front Desk message ("C major \u{00B7} position 3"); "" for none.
    func deskLabel() -> String
    /// The session key of the Ask chat the Front Desk replaces; its file is shown read-only as "Earlier chat". nil: this window's own Ask chat.
    var earlierSessionKey: String? { get }
    /// One AI, one chat: the window has no tab bar, always shows the terminal chat, and every inbox note lands in it. The Ask
    /// session line, Compact and the Front Desk view are hidden. The old Ask chat file stays on disk, untouched.
    var singleAI: Bool { get }
    /// A single-AI host that used to have the Front Desk tab: the old thread (and any reply still addressed to it) shows read-only,
    /// above the one chat, under "Earlier chat". Nothing is sent to it and nothing stored is deleted. Default false.
    var showsEarlierDesk: Bool { get }
    /// false: this window is an Ask chat only (a per-song chat): no Worker tab, and it never polls the bridge's inbox (the
    /// Worker window of the same app owns the notes). Default true.
    var terminalTab: Bool { get }
    /// The model that runs on this device (no bridge, no tools); nil: the app offers none. Needs the three hooks below.
    var localBackend: LocalBackend? { get }
    /// Only the on-device model: no bridge is ever contacted, and the window shows nothing of it (no model menu, settings,
    /// permission cards, status line, install banner, pictures). The model is always the on-device one.
    var onDeviceOnly: Bool { get }
    /// The bridge address to try when the person has typed none (Settings); nil: this app has no bridge.
    var bridgeDefaultURL: String? { get }
    /// Help text for an on-device answer, picked for the question, at most `maxChars` characters.
    func localHelp(for question: String, maxChars: Int) -> String
    /// The few lines of live state that go with an on-device question (default: the whole context).
    func localContext() -> String
    /// A Worker message the bridge handed to a song's own chat (#1189, `InboxNote.isChat`). Return true once the message is on its way
    /// in that song's chat (the song is open — or, with `force`, the person tapped Send now and the host opens the song itself);
    /// false keeps it waiting in the window (`ChatForwards`), to be tried again when a song opens. Default: never taken.
    func forwardChat(_ note: InboxNote, force: Bool) -> Bool
    /// The "[App]" word this client prefixes to its Worker messages (TerminalChat sends "[appName] …"), which the bridge echoes as the
    /// hand-off's `tag`: a hand-off tagged for another client is not this one's and is dropped. Default: `appName`.
    var chatTag: String? { get }
    /// Names dictation should expect right now (the app's own names, the open song's title, album, tracks): they go in front of
    /// `DictationWords.shared`. Default: none.
    func dictationWords() -> [String]
    /// The app's own mis-hearings to fix in dictated text, whole words ("cooper netties" = "Kubernetes"), before `DictationText.fixUps`.
    var dictationFixUps: [DictationText.FixUp] { get }
    /// The app's FIXED names for the on-device custom language model (#1869 step 1): never what is open now (that stays in
    /// `dictationWords`), so the model is not recompiled at every song change. Default: none.
    var dictationModelWords: [String] { get }
    /// How the app's own names are said (X-SAMPA), for that model ("Kubernetes" → f r E t w 3` k s). Default: none.
    var dictationPronunciations: [DictationPronunciation] { get }
    /// Offer the Mac's Whisper pass at all (#1869; the settings still decide: `DictationRefine.macRuns`). Default true
    /// (#723: every app's Speak uses it on an iPhone or iPad); a host returns false only to keep its voice off the Mac. On a Mac the
    /// pass never runs, whatever this says (`DictationRefine.runsOnMac`).
    var dictationUsesMac: Bool { get }
    /// The `.web` window's Paste (#1451). false (default): the system PasteButton, which never prompts but draws itself (iOS sizes it,
    /// dims it while the clipboard is empty, and on an iPad it showed as an empty box). true: a plain Paste button in Speak's style that
    /// calls `pasteboardItems()` on a tap. The host reads the pasteboard (this package never does), so iOS may ask "Allow Paste?".
    var hostPaste: Bool { get }
    /// false hides the web composer's Paste button (#1871: he pastes by tapping the text box); Speak and Send take the width.
    var showsPasteButton: Bool { get }
    /// What the clipboard holds now, read by the host on a Paste tap (only with `hostPaste`).
    func pasteboardItems() -> [NSItemProvider]
    /// Which hardware-keyboard keys send from the composer (#1974). Default `.none`: Return types a newline.
    var keyboardSend: KeyboardSend { get }
    /// Offer Hide chat (#1988): in a wide window the chat folds to a strip and Agents, To do and Changes fill the window. A host
    /// whose whole app is the chat opts in (Roundhouse); default false, so an app's AI panel never loses its chat.
    var offersHideChat: Bool { get }
    /// Offer "Show the web board" in Settings (native shell step 2, BoardChoice): the bundled board in place of the native
    /// window. Roundhouse offers it on the iPad only (S2-R4); default false, so no other app draws the switch.
    var offersWebBoard: Bool { get }
    /// Offer "Connect your AI" (a pasted key for an AI company, called straight from this device; AIConnect, ConnectAIView):
    /// when connected, the Ask chat sends to the company; the empty Ask chat offers the sheet. Default false: the chat never
    /// sends to a company, key or not.
    var offersConnect: Bool { get }
    /// Opens the app's page "Who should answer you?" (`AccountsView`). With it, "Connect your AI…" in the chat opens that page
    /// and not the sheet for a key alone. Default nil: the sheet.
    var openAccounts: (() -> Void)? { get }
    /// The note when no key is connected and there is no address, in the app's own words; nil: `AIConnect.noKeyWords`.
    var connectWords: String? { get }
    /// Opens the app's own server settings (the Connect sheet's "Other server" row). nil: the AI window's own settings,
    /// when it shows them, else no row.
    var serverSettings: (() -> Void)? { get }
    /// false hides the attach button and pastes words only: an app whose asks take no picture. Default true.
    var showsAttach: Bool { get }
    /// true: every ask goes out alone, with `systemPrompt`, `context()` and its own tool rounds but none of the earlier chat (an
    /// app that uses the package for single asks). The bridge also remembers a chat, by its session key, so there each ask has
    /// a key of its own (`<session key>-ask-<id>`), forgotten after it. The messages stay in the chat file either way.
    /// Default false: the chat so far goes with each message.
    var asksAlone: Bool { get }
    /// What the screen is called now, in the app's own words ("Song editor, bar 12"): where a screenshot sent with the camera
    /// button (`CaptureButton`) says it is from. nil (default), or an empty answer: the app's name.
    var captureFrom: (() -> String)? { get }
}

public extension ChatHost {
    func callGrew(_ call: ToolCall, piece: String) {}
    var appId: String { "chat" }
    func greeting(_ tab: AITab) -> String? { nil }
    func placeholder(_ tab: AITab) -> String? { nil }
    func terminalContext() -> String? { nil }
    var deskEnabled: Bool { false }
    func deskLabel() -> String { "" }
    var earlierSessionKey: String? { nil }
    var singleAI: Bool { false }
    var showsEarlierDesk: Bool { false }
    var terminalTab: Bool { true }
    var localBackend: LocalBackend? { nil }
    var onDeviceOnly: Bool { false }
    func localHelp(for question: String, maxChars: Int) -> String { "" }
    func localContext() -> String { context() }
    func forwardChat(_ note: InboxNote, force: Bool) -> Bool { false }
    var chatTag: String? { appName }
    func dictationWords() -> [String] { [] }
    var dictationFixUps: [DictationText.FixUp] { [] }
    var dictationModelWords: [String] { [] }
    var dictationPronunciations: [DictationPronunciation] { [] }
    var dictationUsesMac: Bool { true }
    var hostPaste: Bool { false }
    var showsPasteButton: Bool { true }
    func pasteboardItems() -> [NSItemProvider] { [] }
    var keyboardSend: KeyboardSend { .none }
    var offersHideChat: Bool { false }
    var offersWebBoard: Bool { false }
    var offersConnect: Bool { false }
    var openAccounts: (() -> Void)? { nil }
    var connectWords: String? { nil }
    var serverSettings: (() -> Void)? { nil }
    var showsAttach: Bool { true }
    var asksAlone: Bool { false }
    var captureFrom: (() -> String)? { nil }
}

public enum AITab: String, Sendable, Equatable { case ask, terminal }

/// The user-facing turn loop: send, stream, run tool calls, finish or go another round.
@MainActor @Observable
public final class ChatSession {
    public static let maxRounds = 4

    public private(set) var messages: [ChatMessage]
    public private(set) var busy = false
    /// Latest progress note from the bridge while waiting ("using Read ...").
    public private(set) var progress: String?
    /// A send waiting for the person's yes: the first message to an AI company (AIConsentCard shows it).
    public struct ConsentAsk: Equatable, Sendable { public let provider: AIProvider; public let text: String }
    public private(set) var consentAsk: ConsentAsk?

    /// The answer to `consentAsk`: yes remembers the company and sends; no puts the words back in the box.
    @discardableResult
    public func answerConsent(_ yes: Bool) -> Task<Void, Never>? {
        guard let ask = consentAsk else { return nil }
        consentAsk = nil
        if yes { AIConnect.consent(ask.provider); return send(ask.text) }
        onUnsent?(ask.text)
        return nil
    }

    @ObservationIgnored private let host: ChatHost
    @ObservationIgnored private let store: ChatStore
    @ObservationIgnored private let sessionKey: String
    @ObservationIgnored private let makeClient: (_ sessionKey: String) -> BridgeClient
    @ObservationIgnored private let config: () -> BridgeConfig
    @ObservationIgnored private let transport: ChatTransport?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var currentJob: String?
    @ObservationIgnored private var currentClient: BridgeClient?
    /// A question the Mac never got: its words, to put back in the box.
    @ObservationIgnored var onUnsent: ((String) -> Void)?

    /// `config` is read at each send so edits in Settings apply to the next message.
    public init(host: ChatHost, sessionKey: String, store: ChatStore? = nil,
                transport: ChatTransport? = nil,
                config: @escaping () -> BridgeConfig = { BridgeConfig.fromDefaults(sessionKey: "") }) {
        self.host = host
        self.sessionKey = sessionKey
        self.config = config
        self.transport = transport
        let appId = host.appId
        let s = store ?? ChatStore(sessionKey: sessionKey)
        self.store = s
        messages = s.messages
        makeClient = { key in
            var c = config()
            c.sessionKey = key
            c.appId = appId
            if c.model == BridgeConfig.onDeviceModel { c.model = BridgeConfig.defaultModel }   // never a bridge model name
            return transport.map { BridgeClient(config: c, transport: $0) } ?? BridgeClient(config: c)
        }
        if s.readOnly {
            messages.append(ChatMessage(role: .note, text: "The saved chat file could not be read and is left untouched; this chat is not being saved."))
        }
    }

    /// Notes from the Mac that belong in this chat (not the terminal's).
    public func addNotes(_ notes: [InboxNote]) {
        for n in notes where !n.isRoutine {
            let at = n.t.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date()
            messages.append(ChatMessage(role: .note, text: n.text, at: at, from: n.from ?? "terminal", images: n.images.flatMap { $0.isEmpty ? nil : $0 }))
        }
        persist()
    }

    /// Clear chat: the saved file is archived, the log starts empty. Returns why not, or nil when done.
    @discardableResult
    public func clear(now: Date = Date()) -> String? {
        if busy { return "wait for the reply to finish (or Stop it) first" }
        do { try store.archive(now: now) }
        catch { return "the saved chat file could not be read; nothing was cleared" }
        messages = []
        persist()
        return nil
    }

    // MARK: sending

    @discardableResult
    public func send(_ text: String) -> Task<Void, Never> {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !busy, !trimmed.isEmpty else { return Task {} }
        // A connected key wins over the on-device default and the bridge (the Ask chat only; F3: "in use" is the person's pick).
        if let company = companyClient() {
            guard let p = company.provider else { return Task {} }
            if !AIConnect.consented(p) {
                consentAsk = ConsentAsk(provider: p, text: trimmed)   // once per company, before the first words go out
                return Task {}
            }
            return start(trimmed, company: company)
        }
        if host.onDeviceOnly || config().model == BridgeConfig.onDeviceModel, let backend = host.localBackend {
            return sendLocal(trimmed, backend)
        }
        if host.offersConnect && config().noBridge {
            // No key, no address, nothing on this device: one "Not sent" note (the window puts the Connect button beside it),
            // the words go back, no request.
            notSent(trimmed)
            return Task {}
        }
        return start(trimmed)
    }

    /// The line that says no AI is connected, in the host's words when it has its own.
    var connectWords: String { host.connectWords ?? AIConnect.noKeyWords }
    /// The id of the one "Not sent. No AI is connected yet." note: a second send replaces it, never stacks.
    public static let notSentNoteId = "connect-not-sent"

    private func notSent(_ text: String) {
        messages.removeAll { $0.id == Self.notSentNoteId }
        append(ChatMessage(id: Self.notSentNoteId, role: .note, text: AIConnect.notSentWords(connectWords)))
        onUnsent?(text)
    }

    /// The company client when the host offers Connect and a key is connected (and in use); nil otherwise.
    private func companyClient() -> BridgeClient? {
        guard host.offersConnect, !host.onDeviceOnly else { return nil }
        var base = config()
        base.sessionKey = sessionKey
        base.appId = host.appId
        guard let c = AIConnect.config(base) else { return nil }
        return transport.map { BridgeClient(config: c, transport: $0) } ?? BridgeClient(config: c)
    }

    /// The bridge's client for the turn `base`: this chat's session, or one for this ask only (`ChatHost.asksAlone`).
    private func bridgeClient(_ base: String) -> BridgeClient {
        makeClient(host.asksAlone ? "\(sessionKey.prefix(100))-ask-\(base)" : sessionKey)
    }
    /// The turn is over: the bridge may drop that ask's own session (best effort; a turn waiting to be picked up keeps it).
    private func forgetAlone(_ client: BridgeClient) {
        let key = client.config.sessionKey
        guard client.provider == nil, key != sessionKey, store.pending == nil else { return }
        Task { await client.deleteSession(key) }   // its own task: after Stop this one is cancelled
    }

    private func start(_ trimmed: String, company: BridgeClient? = nil) -> Task<Void, Never> {
        let base = UUID().uuidString
        let client = company ?? bridgeClient(base)
        let history = host.asksAlone ? [] : ChatStore.wireHistory(messages)
        append(ChatMessage(role: .user, text: trimmed))
        busy = true
        progress = nil
        currentClient = client
        let ctx = host.context()
        let userWire = JSONValue.object(["role": .string("user"),
                                         "content": .string("<context>\n\(ctx)\n</context>\n\n\(trimmed)")])
        let body = client.body(system: host.systemPrompt, messages: history + [userWire], tools: host.tools)
        let t = Task {
            await drive(client: client, base: base, round: 0, body: body, mode: .post)
            forgetAlone(client)
        }
        task = t
        return t
    }

    /// The on-device path: no bridge, no tools, nothing saved for resume. Unavailable: the question goes back to the box.
    private func sendLocal(_ text: String, _ backend: LocalBackend) -> Task<Void, Never> {
        if case .unavailable(let why) = backend.availability {
            if host.offersConnect { notSent(text); return Task {} }
            append(ChatMessage(role: .note, text: why))
            onUnsent?(text)
            return Task {}
        }
        let past = (host.asksAlone ? [] : messages).compactMap { m -> LocalTurn? in
            switch m.role {
            case .user: return LocalTurn(isUser: true, text: m.text)
            case .assistant: return LocalTurn(isUser: false, text: m.text)
            default: return nil
            }
        }
        let ctx = host.localContext()
        let budget = LocalPrompt.helpBudget(appName: host.appName, context: ctx, history: past, question: text)
        let built = LocalPrompt.build(appName: host.appName, help: host.localHelp(for: text, maxChars: budget),
                                      context: ctx, history: past, question: text)
        append(ChatMessage(role: .user, text: text))
        busy = true
        progress = nil
        let job = UUID().uuidString
        let t = Task {
            let r = await consume(backend.reply(system: built.system, prompt: built.prompt), job: job)
            if r.stopped { finishTurn(note: "stopped") }
            else if let e = r.error { finishTurn(note: e) }
            else { finishTurn(note: nil) }
        }
        task = t
        return t
    }

    /// Cancels the in-flight turn and tells the bridge to stop the job.
    public func stop() {
        guard busy else { return }
        task?.cancel()
        if let job = currentJob, let c = currentClient { Task { await c.stop(job: job) } }
    }

    // MARK: resume

    public var hasPending: Bool { store.pending != nil }

    /// Call when the scene becomes active: a turn whose stream dropped is picked up, not re-asked.
    /// A turn still in flight (busy) is left alone; if its stream then fails, `drive` resumes it itself.
    @discardableResult
    public func resumeIfPending() -> Task<Void, Never> {
        guard !busy, let p = store.pending else { return Task {} }
        if p.provider {   // a company keeps no job: nothing to pick up, nothing is asked anywhere (F2)
            finishTurn(note: BridgeError.interrupted.words + " Ask again.")
            if let q = messages.last(where: { $0.role == .user }) { onUnsent?(q.text) }
            return Task {}
        }
        busy = true
        messages.removeAll { $0.id == "drop-\(p.base)" }
        let client = bridgeClient(p.base)
        currentClient = client
        let t = Task {
            await resume(p, client: client, retry: true)
            forgetAlone(client)
        }
        task = t
        return t
    }

    /// GET the job first — a blind re-POST of an id the bridge forgot would start a new run.
    private func resume(_ p: PendingTurn, client: BridgeClient, retry: Bool) async {
        currentJob = p.jobId   // so Stop here still DELETEs it
        let st: JobStatus
        do { st = try await client.job(p.jobId) }
        catch is CancellationError { finishTurn(note: "stopped"); return }
        catch {
            // Keep the marker: the Mac may be reachable next time.
            let f = (error as? BridgeError) ?? .unreachable
            finishTurn(note: pointed(f.words(at: client.config.baseURL) + " It will pick up when you come back.", f), clearPending: false, noteId: "drop-\(p.base)")
            return
        }
        switch st {
        case .notFound:
            finishTurn(note: "The Mac never got that question (or it is older than a day) - ask again.")
            if let q = messages.last(where: { $0.role == .user }) { onUnsent?(q.text) }
        case .failed(let m):
            finishTurn(note: m)
        case .running(let text):
            showLive(job: p.jobId, text: text)
            await drive(client: client, base: p.base, round: p.round, body: p.body, mode: .post, retry: retry)
        case .done(let text, let calls):
            await drive(client: client, base: p.base, round: p.round, body: p.body,
                        mode: .finished(text: text, calls: calls), retry: retry)
        }
    }

    // MARK: the loop

    private enum Mode { case post, finished(text: String, calls: [ToolCall]) }

    private struct Round { var content = ""; var calls: [ToolCall] = []; var blocks: JSONValue?; var error: String?; var failure: BridgeError? ; var stopped = false }

    /// `retry`: on a dropped stream, ask the Mac about the job once, right away, before giving up until
    /// the next scene activation. (Backgrounded mid-reply, the drop surfaces only after the app is active
    /// again — when `resumeIfPending` has already seen `busy` and stepped aside.)
    private func drive(client: BridgeClient, base: String, round startRound: Int, body startBody: JSONValue,
                       mode startMode: Mode, retry: Bool = true) async {
        var body = startBody
        var round = startRound
        var mode = startMode
        while true {
            let job = round == 0 ? base : "\(base)-r\(round)"
            currentJob = job
            if client.provider == nil {   // a company turn keeps no job to resume: no marker (F2)
                store.pending = PendingTurn(base: base, round: round, body: body)
                persist()
            }
            var r = Round()
            switch mode {
            case .post: r = await consume(client.stream(body: body, job: job), job: job)
            case .finished(let text, let calls):
                r.content = text; r.calls = calls
                if !text.isEmpty { setAssistant(job: job, text: text) }
            }
            mode = .post

            if let f = r.failure, let p = client.provider {
                // An AI company keeps no job to pick up: say what happened, the question goes back to the box.
                finishTurn(note: f.words(for: p))
                if let q = messages.last(where: { $0.role == .user }) { onUnsent?(q.text) }
                return
            }
            if let f = r.failure {
                // Cancelled by Stop reads as "stopped"; a dropped link keeps the marker for resume.
                if f == .interrupted || f == .unreachable || f == .timeout {
                    if retry {
                        await resume(PendingTurn(base: base, round: round, body: body), client: client, retry: false)
                        return
                    }
                    finishTurn(note: pointed(f.words(at: client.config.baseURL) + " It will pick up when you come back.", f), clearPending: false, noteId: "drop-\(base)")
                } else { finishTurn(note: f.wantsPassword && client.config.provider == nil ? "Not answered: your \(BridgeWords.computer) wants its password." : pointed(f.words(at: client.config.baseURL), f)) }
                return
            }
            if r.stopped { finishTurn(note: "stopped"); return }
            if let e = r.error { finishTurn(note: e); return }
            if r.calls.isEmpty { finishTurn(note: nil); return }

            // Run the calls in order.
            var results: [ToolResult] = []
            for c in r.calls {
                if Task.isCancelled { finishTurn(note: "stopped"); return }
                results.append(await host.run(c))
            }
            if Task.isCancelled { finishTurn(note: "stopped"); return }
            if results.allSatisfy(\.isFinal) {
                let content = r.content.trimmingCharacters(in: .whitespacesAndNewlines)
                let reply = (content.isEmpty ? [] : [content]) + results.map(\.text)
                setAssistant(job: job, text: reply.joined(separator: "\n"))
                finishTurn(note: nil)
                return
            }
            if round + 1 >= Self.maxRounds {
                append(ChatMessage(role: .note, text: "(the model kept calling tools - try again)"))
                finishTurn(note: nil)
                return
            }
            // Another round: the assistant call row, then one tool row per call.
            var msgs = body["messages"]?.array ?? []
            var row: [String: JSONValue] = ["role": .string("assistant"), "content": .string(""), "tool_calls": .array(r.calls.map(\.wire))]
            if let b = r.blocks { row[AnthropicWire.blocksKey] = b }   // Anthropic: its own blocks (thinking included) go back unchanged
            msgs.append(.object(row))
            for (c, res) in zip(r.calls, results) {
                msgs.append(.object(["role": .string("tool"), "tool_call_id": .string(c.id),
                                     "content": .string(res.text)]))
            }
            var o = body.object ?? [:]
            o["messages"] = .array(msgs)
            body = .object(o)
            round += 1
        }
    }

    private func consume(_ stream: AsyncThrowingStream<BridgeEvent, Error>, job: String) async -> Round {
        var r = Round()
        var growing: [Int: ToolCall] = [:]
        do {
            for try await e in stream {
                switch e {
                case .delta(let s): r.content += s; setAssistant(job: job, text: r.content); progress = nil
                case .note(let n): progress = n.trimmingCharacters(in: .whitespacesAndNewlines)
                case .toolCallPiece(let p):
                    if Task.isCancelled { break }   // after Stop the host hears no more of it
                    var c = growing[p.index] ?? ToolCall(id: p.id, name: p.name, arguments: "")
                    c.arguments += p.arguments
                    growing[p.index] = c
                    host.callGrew(c, piece: p.arguments)
                case .toolCalls(let c): r.calls += c
                case .assistantBlocks(let b): r.blocks = b
                case .error(let m): if m == "stopped" { r.stopped = true } else { r.error = m }
                case .done: break
                }
            }
        } catch is CancellationError {
            r.stopped = true
        } catch let e as BridgeError {
            r.failure = e
        } catch { r.failure = .unreachable }
        if Task.isCancelled { r.stopped = true; r.failure = nil }
        return r
    }

    /// "Can't reach" words on a host that offers Connect, with no key in use: the pointer to Connect your AI goes with them.
    private func pointed(_ words: String, _ f: BridgeError) -> String {
        guard host.offersConnect, !host.onDeviceOnly, f == .unreachable || f == .timeout, AIConnect.connected == nil else { return words }
        return words + " " + AIConnect.pointerWords
    }

    // MARK: message bookkeeping

    private func append(_ m: ChatMessage) { messages.append(m); persist() }

    private func assistantId(_ job: String) -> String { "a-\(job)" }

    private func setAssistant(job: String, text: String) {
        let id = assistantId(job)
        if let i = messages.firstIndex(where: { $0.id == id }) { messages[i].text = text }
        else { messages.append(ChatMessage(id: id, role: .assistant, text: text)) }
    }

    private func showLive(job: String, text: String) { if !text.isEmpty { setAssistant(job: job, text: text) } }

    private func finishTurn(note: String?, clearPending: Bool = true, noteId: String = UUID().uuidString) {
        if let note {
            messages.removeAll { $0.id == noteId }   // a drop note is re-issued, never duplicated
            append(ChatMessage(id: noteId, role: .note, text: note))
        }
        if clearPending { store.pending = nil }
        busy = false
        progress = nil
        currentJob = nil
        persist()
    }

    private func persist() {
        store.messages = messages
        try? store.save()
    }
}
