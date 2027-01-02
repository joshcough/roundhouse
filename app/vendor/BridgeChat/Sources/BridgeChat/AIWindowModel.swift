import Foundation
import Observation
#if canImport(UIKit)
import UIKit
#endif
import UniformTypeIdentifiers

/// An in-panel question with two buttons; never a system dialog.
public struct ConfirmRequest: Identifiable, Equatable, Sendable {
    public let id = UUID()
    public var title: String
    public var body: String
    public var ok: String
    public var cancel: String
}

/// Everything one app's AI window shows: the Ask chat, the Terminal chat, polling, pending pictures and drafts.
@MainActor @Observable
public final class AIWindowModel {
    public let host: ChatHost
    public let sessionKey: String
    public let ask: ChatSession
    public let terminal: TerminalChat
    /// The ✦ tab as the shared Front Desk thread; used only when `host.deskEnabled` and the bridge offers it (`deskMode`).
    public let desk: DeskChat
    public let monitor: BridgeMonitor
    /// The Agents panel's list (#1503): the main session's subagents, polled while the app is in front.
    public let agents: AgentsStore
    /// The To-do panel's list (#1856): what only the person can do by hand, and investigation results.
    public let todos: TodosStore
    /// The Changes panel (#1977): nothing on screen and no request until the bridge's hint on a to-do poll.
    public let changes: ChangesStore
    /// Worker messages the bridge handed to a song's own chat (#1189): sent through the host, or waiting for their song.
    public let forwards: ChatForwards
    public let askShots: Attachments
    /// The Mac's Whisper pass over finished dictations (#1869).
    public let refiner: DictationRefiner
    public let termShots: Attachments
    /// The camera button's sheet (story #512 AC6): its own picture and note, never this window's box.
    public let capture: CaptureToChat

    /// What the person last tapped; written only by `selectTab`.
    public private(set) var savedTab: String
    public var notice: String?
    /// The message the next Worker-tab send answers (#1448): the reply bar above the box; Send carries it, ✕ drops it.
    public var replyingTo: ReplyRef?
    /// Bumped to put the cursor in the box (an Agents row's Ask about this, #1842); the window focuses it.
    public private(set) var focusBox = 0
    public private(set) var askDraft = ""
    public private(set) var termDraft = ""
    public private(set) var prefs: TerminalPrefs?
    public private(set) var visible = false
    public var confirm: ConfirmRequest?
    /// The Ask session's size as the bridge last said (nil: not asked yet or no sessions route).
    public private(set) var sessionUsage: SessionUsage?
    public private(set) var compacting = false
    /// The tab whose box holds a message that waits for the Mac; sent when the bridge answers again.
    public private(set) var waiting: AITab?
    public var offline: Bool { monitor.offline }
    private var unreadAsk = false
    private var unreadTerm = false
    /// The lanes (#2008) of a window that is the whole app (`hideChatOffered`): Chat, Agents, To do and MRs side by side.
    public let lanes: LanesStore
    /// Hide chat (#1988), now the Chat lane hidden: kept per device in the lanes layout; only on a host that offers it.
    public var chatHidden: Bool { hideChatOffered && lanes.layout.isHidden(.chat) }
    /// The chat lane is off screen now (hidden or no room, and the window wide enough): the window says so (`setChatFolded`).
    public private(set) var chatFolded = false
    /// The last message on screen when the chat went off screen, and when: the Chat button counts what came after (kept
    /// across launches).
    private var foldMark: FoldMark?
    @ObservationIgnored private var confirmWait: CheckedContinuation<Bool, Never>?
    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let configNow: () -> BridgeConfig
    @ObservationIgnored private let drafts: DraftStore
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let clock: () -> Date
    /// Who reads a new note aloud (#2006): the app's one speaker; a test passes its own.
    @ObservationIgnored var speaker: NoteSpeaker = .shared
    @ObservationIgnored private var draftTask: Task<Void, Never>?
    @ObservationIgnored private var composingSent = false
    @ObservationIgnored private var composingMic = false
    /// The message box listens now (AIWindow says so).
    @ObservationIgnored var dictating = false
    /// May what he says go to the Mac's Whisper pass? Only where the host asked for it, never for the on-device model's chat (review change 9).
    var dictationMayUseMac: Bool { host.dictationUsesMac && !onDeviceOnly && !localActive }
    @ObservationIgnored private var composingAt: Date?

    public static let tabKey = "aiTab"
    /// The device-wide keys of the first Hide chat build: read only while this chat has no key of its own.
    public static let chatHiddenKey = "BridgeChat.chatHidden"
    public static let foldMarkKey = "BridgeChat.chatFoldMark"
    /// Per chat (code review of #1988): two chats in one app (two windows, two sessions) fold on their own.
    public static func chatHiddenKey(for sessionKey: String) -> String { chatHiddenKey + "." + sessionKey }
    public static func foldMarkKey(for sessionKey: String) -> String { foldMarkKey + "." + sessionKey }
    public static func panelsBeforeKey(for sessionKey: String) -> String { "BridgeChat.chatHiddenPanels." + sessionKey }
    public static let composingEvery: TimeInterval = 20

    public init(host: ChatHost, sessionKey: String, config: @escaping () -> BridgeConfig,
                transport: ChatTransport? = nil, directory: URL? = nil,
                defaults: UserDefaults = .standard, clock: @escaping () -> Date = Date.init, onMac: Bool = DictationRefine.runsOnMac) {
        self.host = host; self.sessionKey = sessionKey; self.defaults = defaults; self.clock = clock
        configNow = config
        let appId = host.appId
        let make: () -> BridgeClient = {
            var c = config()
            c.sessionKey = sessionKey
            c.appId = appId
            return transport.map { BridgeClient(config: c, transport: $0) } ?? BridgeClient(config: c)
        }
        makeClient = make
        let dir = directory ?? ChatStore.defaultDirectory()
        // A host with an on-device model keeps that chat in its own file; an existing Ask chat file stays untouched.
        let askKey = host.localBackend != nil ? sessionKey + "-ondevice" : sessionKey
        let askSession = ChatSession(host: host, sessionKey: askKey, store: ChatStore(directory: dir, sessionKey: askKey),
                                     transport: transport, config: config)
        ask = askSession
        terminal = TerminalChat(host: host, sessionKey: sessionKey,
                                store: ChatStore(directory: dir, sessionKey: sessionKey + "-terminal"), makeClient: make)
        // "Earlier chat": the Ask chat the Front Desk replaces, read-only. Its own file when the host names another key, else this window's Ask.
        let earlierMessages: @MainActor () -> [ChatMessage]
        if let k = host.earlierSessionKey, k != sessionKey {
            let old = ChatStore(directory: dir, sessionKey: k).messages
            earlierMessages = { old }
        } else { earlierMessages = { askSession.messages } }
        desk = DeskChat(host: host, sessionKey: sessionKey, directory: dir, earlier: earlierMessages, clock: clock, makeClient: make)
        monitor = BridgeMonitor(makeClient: make, clock: clock, defaults: defaults)
        monitor.neverPolls = host.onDeviceOnly
        if !host.onDeviceOnly {   // app-parity plan 3: his "Notify me" switch; the loop is one per process, the latest window's bridge
            AgentNotices.shared.attach { var c = config(); c.sessionKey = sessionKey; c.appId = appId; return c }
        }
        monitor.pollsInbox = host.terminalTab
        let mon = monitor
        agents = AgentsStore(makeClient: make, defaults: defaults, isActive: { [weak mon] in (mon?.active ?? false) && !(mon?.neverPolls ?? true) },
                             decideUrl: { [weak mon] in mon?.decideUrl })
        todos = TodosStore(makeClient: make, defaults: defaults, isActive: { [weak mon] in (mon?.active ?? false) && !(mon?.neverPolls ?? true) })
        changes = ChangesStore(makeClient: make, defaults: defaults, isActive: { [weak mon] in (mon?.active ?? false) && !(mon?.neverPolls ?? true) })
        forwards = ChatForwards(host: host, sessionKey: sessionKey, defaults: defaults)
        askShots = Attachments(makeClient: make)
        refiner = DictationRefiner(makeClient: make, defaults: defaults, onMac: onMac)   // on a Mac no clip ever goes up (#723)
        termShots = Attachments(makeClient: make)
        capture = CaptureToChat(host: host, makeClient: make)
        drafts = DraftStore(sessionKey: sessionKey, defaults: defaults)
        savedTab = defaults.string(forKey: Self.tabKey) ?? AITab.ask.rawValue
        let hiddenKey = Self.chatHiddenKey(for: sessionKey), markKey = Self.foldMarkKey(for: sessionKey)
        if defaults.object(forKey: hiddenKey) == nil, let legacy = defaults.object(forKey: Self.chatHiddenKey) as? Bool {
            defaults.set(legacy, forKey: hiddenKey)   // the first build's device-wide choice, copied to this chat once
            if let d = defaults.data(forKey: Self.foldMarkKey) { defaults.set(d, forKey: markKey) }
        }
        lanes = LanesStore(sessionKey: sessionKey, defaults: defaults,
                           chatHidden: defaults.object(forKey: hiddenKey) == nil ? nil : defaults.bool(forKey: hiddenKey))
        foldMark = defaults.data(forKey: markKey).flatMap { try? JSONDecoder().decode(FoldMark.self, from: $0) }
        // Hide chat (#1988) opened the Agents and To-do panels and noted how they were: put them back once, so a compact
        // window does not pop their sheets now that hiding the chat no longer touches them.
        let beforeKey = Self.panelsBeforeKey(for: sessionKey)
        if let p = defaults.data(forKey: beforeKey).flatMap({ try? JSONDecoder().decode(PanelsBefore.self, from: $0) }) {
            if let m = AgentsPanelMode(rawValue: p.agents) { agents.mode = m }
            todos.isOpen = p.todos
            defaults.removeObject(forKey: beforeKey)
        }
        let a = drafts.load(.ask), t = drafts.load(.terminal)
        askDraft = a.text; termDraft = t.text
        askShots.restore(a.shots); termShots.restore(t.shots, from: t.from)

        capture.deliver = { [weak self] words, path in
            guard let self else { return "the chat is closed" }
            return await self.sendCapture(words, path: path)
        }
        capture.box = .init(
            joins: { [weak self] in self?.captureJoins ?? false },
            seen: { [weak self] in self.map { $0.seeing && $0.tab == .terminal } ?? false },
            add: { [weak self] data, place, from, wanted in
                guard let self else { return .success(nil) }
                let r = await self.termShots.join(data, place: place, from: from, wanted: wanted)
                self.saveDrafts()
                return r
            },
            remove: { [weak self] id in self?.termShots.remove(id); self?.saveDrafts() },
            holds: { [weak self] id in self?.termShots.shots.contains { $0.id == id } ?? false })
        monitor.onNotes = { [weak self] in self?.onNotes($0) }
        monitor.onTicks = { [weak self] in self?.terminal.applyTicks($0) }
        monitor.onActive = { [agents, todos, changes] in agents.nap.wake(); todos.nap.wake(); changes.nap.wake() }
        monitor.onTick = { [weak self] in
            guard let self else { return }
            if !self.host.onDeviceOnly, let t = BridgePush.shared.pendingTodo { BridgePush.shared.pendingTodo = nil; self.todos.show(t) }
            self.ask.resumeIfPending()
            if !self.forwards.pending.isEmpty { self.forwards.retry() }   // a hand-off kept waiting by a busy chat or a take in progress (#1189) goes out once that is over
            if self.earlierDeskShown { Task { if await self.desk.poll(), !(self.seeing && self.tab == .terminal) { self.unreadTerm = true } } }
            if self.deskMode { Task { if await self.desk.poll(), !(self.seeing && self.tab == .ask) { self.unreadAsk = true } } }
            if self.visible && self.tab == .ask { Task { await self.refreshSession() } }
        }
        terminal.onSent = { [weak self] in self?.monitor.terminalSent() }
        monitor.onReachable = { [weak self] in self?.flushWaiting() }
        ask.onUnsent = { [weak self] words in self?.unsent(words) }
        agents.onAsk = { [weak self] a, now in self?.ask(about: a, now: now) }
        todos.onAsk = { [weak self] t in self?.ask(about: t) }
        todos.onShowAgent = { [weak self] id in self?.agents.reveal(id) }   // a blocked to-do's agent chip (#1953)
        todos.changes = changes   // a change chip's noun and title (#1977)
        agents.changes = changes; agents.todos = todos   // an agent row's MR and waiting to-dos (#2001)
        todos.onChangesHint = { [weak self] n in self?.changes.setHint(n) }
        // A panel's own way in (a quote, a push, the graph's change box) shows its lane while the lanes are drawn (#2008).
        agents.showLane = { [weak self] in self?.lanes.reveal(.agents) ?? false }
        todos.showLane = { [weak self] in self?.lanes.reveal(.todos) ?? false }
        changes.showLane = { [weak self] in self?.lanes.reveal(.mrs) ?? false }
        changes.agentName = { [weak self] id in self?.agents.agents.first { $0.id == id }?.label }
        // An auto-fix chip (story #327): its to-do in the To-do panel. A phone's Changes sheet goes first (one sheet at a time).
        changes.openTodo = { [weak self] id in
            guard let self else { return }
            if self.changes.isOpen {
                self.changes.isOpen = false
                Task { @MainActor [weak self] in try? await Task.sleep(nanoseconds: 450_000_000); self?.todos.show(id) }
            } else { self.todos.show(id) }
        }
        if host.terminalTab && !host.onDeviceOnly {   // "Fix it" on a Changes row (#2006): one normal Worker-chat message, the composer's own path
            changes.tell = { [weak self] words in
                guard let self else { return "the chat is closed" }
                return await self.sendFix(words)   // nil = sent (never `self?.… ?? …`: a sent nil would read as the fallback)
            }
        }
        // A tapped "Your turn" push (O3): the To-do panel opens on that row. A tap that came before this window existed waits
        // on BridgePush (a cold launch) until the first status poll (onTick): the window is on screen by then, and a phone's
        // sheet asked for earlier never shows.
        if !host.onDeviceOnly {
            pushTap = NotificationCenter.default.addObserver(forName: BridgePush.openAINotification, object: nil, queue: .main) { [weak self] n in
                guard let t = n.userInfo?["todo"] as? Int else { return }
                MainActor.assumeIsolated {
                    guard let self else { return }
                    BridgePush.shared.pendingTodo = nil
                    self.todos.show(t)
                }
            }
        }
    }
    @ObservationIgnored private var pushTap: NSObjectProtocol?

    // MARK: tabs

    /// The tab on screen. A saved "terminal" shows only once the bridge offers it; until then Ask shows and the
    /// saved choice stays (never written here).
    public var tab: AITab {
        if host.onDeviceOnly { return .ask }
        if host.singleAI { return localSelected || (connectActive && configNow().noBridge) ? .ask : .terminal }   // one chat: the saved tab is neither read nor written; a connected key with no bridge address answers in the Ask chat (with an address, the Worker chat stays)
        return savedTab == AITab.terminal.rawValue && terminalOffered ? .terminal : .ask
    }
    /// The Worker tab shows when the bridge offers it, or when it already has history or was the tab on screen last time: a relaunch
    /// with the Mac briefly unreachable still lands on the Worker, with its record and the offline notice.
    public var terminalOffered: Bool {
        !host.onDeviceOnly && host.terminalTab
            && (monitor.caps.terminal || !terminal.messages.isEmpty || savedTab == AITab.terminal.rawValue)
    }
    public var onDeviceOnly: Bool { host.onDeviceOnly }
    /// The attach button is there, and Paste takes a picture.
    public var takesPictures: Bool { !host.onDeviceOnly && host.showsAttach }
    /// The app has an on-device model to offer in the picker.
    public var localOffered: Bool { host.localBackend != nil }
    /// Questions go to the on-device model (picked, or the only one).
    public var localSelected: Bool {
        guard host.localBackend != nil, !connectActive else { return false }
        return host.onDeviceOnly || configNow().model == BridgeConfig.onDeviceModel
    }
    /// The chat on screen is the on-device one.
    public var localActive: Bool { localSelected && tab == .ask }
    /// Why the on-device model can't answer now; nil when it can (or is not the one in use).
    public var localBlocked: String? {
        guard localActive, case .unavailable(let why)? = host.localBackend?.availability else { return nil }
        return why
    }
    /// The Ask chat sends to an AI company with the person's own key (F1): one predicate for every gate in front of the send
    /// (the on-device pick and its blocked Send, the offline hold, the single-AI tab). Never on a host that does not offer it.
    public var connectActive: Bool {
        host.offersConnect && !host.onDeviceOnly && AIConnect.connected != nil
    }
    /// The chat offers "Connect your AI" (the empty chat's button): the host offers it and either a key is in use or there is
    /// no bridge address to answer instead.
    public var connectOffered: Bool {
        host.offersConnect && !host.onDeviceOnly && (connectActive || configNow().noBridge || localBlocked != nil)
    }
    /// The words on the empty chat's Connect button.
    public var connectLabel: String {
        connectActive ? "Connected to \(AIConnect.connected?.name ?? "")" : "Connect your AI\u{2026}"
    }
    /// The line over the chat when the on-device model can't answer: why; on a host that offers Connect, "No AI is connected
    /// yet." (the Connect button beside it says the rest).
    public var blockedLine: String? {
        guard let why = localBlocked else { return nil }
        return host.offersConnect ? noKeyLine : why
    }
    /// "No AI is connected yet.", in the host's words when it has its own: the empty chat's line beside the Connect button.
    public var noKeyLine: String { host.connectWords ?? AIConnect.noKeyWords }
    /// The on-device model answers the Ask chat now (selected and available).
    public var localAnswers: Bool { localActive && localBlocked == nil }
    /// The empty Ask chat shows the no-key line and the Connect button: only when nothing can answer (no key in use, no
    /// address, no on-device model that answers).
    public var showsNoKeyLine: Bool { connectOffered && !connectActive && blockedLine == nil && !localAnswers }
    /// The empty Ask chat's quiet line while the on-device model answers (no warning; the Connect button is optional).
    public var onDeviceLine: String? {
        host.offersConnect && !host.onDeviceOnly && localAnswers ? "Answers run on this device." : nil
    }
    /// The Ask chat ends with the one "Not sent" note: its Connect button is the only one (the blocked line drops its own).
    public var notSentShown: Bool { ask.messages.last?.id == ChatSession.notSentNoteId }
    /// The blocked line carries the Connect button (not when the "Not sent" note below carries it).
    public var blockedLineOffersConnect: Bool { blockedLine != nil && connectOffered && !notSentShown }
    /// The Connect sheet's "Other server" action: the host's own server settings, else the window's (`windowSettings`, nil
    /// when it shows none). nil hides the row.
    public func connectOtherServer(windowSettings: (() -> Void)?) -> (() -> Void)? {
        guard !host.onDeviceOnly else { return nil }
        return host.serverSettings ?? windowSettings
    }
    /// The ✦ tab is the shared Front Desk: the host opted in and the bridge has one. Otherwise it is this app's own Ask.
    public var singleAI: Bool { host.singleAI }
    /// "AI offline since …": single-AI hosts only, while the bridge says no session is reading the AI's queue.
    public var aiOfflineLine: String? {
        guard host.singleAI, !localSelected, monitor.caps.bridge else { return nil }
        // the time of the last sign of life moves at every look; who reads it is drawn again then, so only the line that shows it does
        let down = monitor.aiState == "offline" || monitor.aiState == nil && monitor.aiLive == false
        return AIText.line(state: monitor.aiState, text: monitor.aiText, live: monitor.aiLive, seenAt: down ? monitor.aiSeenAt : nil, now: clock())
    }
    /// The one chat shows the old Front Desk thread read-only above it (and keeps fetching it, so a reply addressed there is not lost).
    public var earlierDeskShown: Bool { host.singleAI && host.showsEarlierDesk && !localSelected }
    /// The terminal chat as drawn: the earlier Front Desk thread (when the host keeps it) first, then the chat.
    public var terminalMessages: [ChatMessage] { (earlierDeskShown ? desk.legacyMessages : []) + terminal.messages }
    public var deskMode: Bool { tab == .ask && !localSelected && host.deskEnabled && monitor.caps.desk }

    public func selectTab(_ t: AITab) {
        disarmClear()   // an armed Clear on one tab never clears the other
        savedTab = t.rawValue
        defaults.set(t.rawValue, forKey: Self.tabKey)
        markSeen()
        if t == .terminal { Task { await loadPrefs() } } else { Task { await refreshSession() } }
    }

    public var draft: String {
        get { tab == .ask ? askDraft : termDraft }
        set {
            if tab == .ask { askDraft = newValue } else { termDraft = newValue }
            scheduleDraftSave()
        }
    }

    public var shots: Attachments { tab == .ask ? askShots : termShots }

    // MARK: the app's AI button

    public var working: Bool { monitor.working }

    public var hasUnread: Bool {
        return (!monitor.asks.isEmpty && !visible) || (unreadAsk && !(seeing && tab == .ask)) || (unreadTerm && !(seeing && tab == .terminal))
    }

    /// The panel (sheet or column) is on screen or not.
    public func setVisible(_ on: Bool) {
        visible = on
        monitor.panelVisible = on
        if !on { disarmClear() }
        if on {
            markSeen()
            // The banner is right the moment the panel opens; the status comes first, so the model pickers (which need
            // `caps.terminal`) load on the panel's first opening too, not only after a tap on a tab.
            if host.onDeviceOnly { return }   // no bridge: nothing to poll or load
            Task { await monitor.tick(); if tab == .terminal { await loadPrefs() } else { await refreshSession() } }
        } else { composing(false) }
    }

    func markSeen() {
        guard seeing else { return }
        if tab == .ask { unreadAsk = false } else { unreadTerm = false }
        // A mark left by a launch that never unfolded (folded, quit, reopened in a narrow window): the chat is on screen now,
        // so a later fold starts its count afresh instead of counting what he has read.
        if foldMark != nil { saveFoldMark(nil) }
    }

    /// The chat's messages are on screen: the window is, and the chat is not folded to its strip (#1988).
    var seeing: Bool { visible && !chatFolded }

    // MARK: hide chat (#1988)

    /// The window offers Hide chat: the host opts in and there is a bridge (the column holds the bridge's panels).
    public var hideChatOffered: Bool { host.offersHideChat && !host.onDeviceOnly }

    /// Hide or show the Chat lane (its ×, its lane button, ⌘\, an Ask about this). Only the lanes layout changes: the other
    /// panels' open state is the sheets' and the column's, never touched here (#2008).
    public func setChatHidden(_ on: Bool) {
        guard hideChatOffered, on != chatHidden else { return }
        if on { lanes.hide(.chat, available: Lane.allCases) } else { lanes.show(.chat) }
    }

    /// The lanes are drawn (a wide window): the panels' own open state now means only "its sheet is up on a compact window",
    /// and no sheet is up on a wide one. Closed here, by the window and never by a lanes change, so a column left open by a
    /// build before lanes (or a sheet left up before the window widened) neither pops a sheet when the window goes compact
    /// (Split View, rotation) nor keeps a hidden lane on the fast poll (code review of #2008).
    public func lanesDrawn() {
        guard hideChatOffered else { return }
        if agents.mode == .open { agents.mode = .closed }
        if todos.isOpen { todos.isOpen = false }
        if changes.isOpen { changes.isOpen = false }
    }

    /// The chat lane on screen for a quote, a draft or a "not sent" line: un-hidden, and given the last place when it is
    /// shown but has no room (moved right in a narrow window). On screen already: nothing, so `last` keeps his pick.
    private func showChatLane() {
        guard hideChatOffered else { return }
        if !lanes.isOnScreen(.chat, available: lanesAvailable(self)) { lanes.show(.chat) }
    }

    /// The #1988 build's record of the panels before hiding opened them; read once at launch and put back (init).
    struct PanelsBefore: Codable, Equatable { var agents: String; var todos: Bool }
    public func toggleChatHidden() { setChatHidden(!chatHidden) }

    /// The window says whether the chat lane is off screen (hidden, or no room for it) or back. Going off marks the last
    /// message on screen (a relaunch that goes off again keeps the old mark, so the count survives); coming back drops the
    /// mark and the chat counts as seen.
    public func setChatFolded(_ on: Bool) {
        guard on != chatFolded else { return }
        chatFolded = on
        if on {
            composing(false)
            if foldMark == nil { saveFoldMark(FoldMark(id: chatMessages.last?.id, at: clock())) }
        } else {
            saveFoldMark(nil)
            markSeen()
        }
    }

    /// The strip's count: notes and replies that arrived in the folded chat since it folded.
    public var foldedUnread: Int {
        guard chatFolded, let mark = foldMark else { return 0 }
        let all = chatMessages
        let after: ArraySlice<ChatMessage>
        if let id = mark.id, let i = all.lastIndex(where: { $0.id == id }) { after = all[(i + 1)...] }
        else { after = all.filter { $0.at > mark.at }[...] }   // the marked message is gone (cleared): by time
        return after.filter { $0.role == .note || $0.role == .assistant }.count
    }

    /// The chat the window would show: the tab's messages, tool turns left out.
    var chatMessages: [ChatMessage] {
        (deskMode ? desk.messages : tab == .ask ? ask.messages : terminalMessages).filter { $0.role != .tool }
    }

    private func saveFoldMark(_ m: FoldMark?) {
        foldMark = m
        let k = Self.foldMarkKey(for: sessionKey)
        if let m, let d = try? JSONEncoder().encode(m) { defaults.set(d, forKey: k) } else { defaults.removeObject(forKey: k) }
    }

    struct FoldMark: Codable, Equatable { var id: String?; var at: Date }

    // MARK: notes

    /// The app opened a song: a hand-off waiting for it goes out now (#1189).
    public func songOpened() { forwards.retry() }

    func onNotes(_ all: [InboxNote]) {
        let waitingBefore = forwards.pending.count
        let notes = forwards.take(all.filter { !$0.isRoutine })   // "Got it (#n)." and the like are ticks now; a chat hand-off is sent or kept waiting, never a note here
        if forwards.pending.count > waitingBefore, !(seeing && tab == .terminal) { unreadTerm = true }   // the waiting row shows in the Worker chat
        let one = host.singleAI
        let toTerm = notes.filter { one || $0.from == nil || $0.from == "terminal" }
        let toAsk = notes.filter { !(one || $0.from == nil || $0.from == "terminal") }
        if !toTerm.isEmpty {
            terminal.addNotes(toTerm)
            if !(seeing && tab == .terminal) { unreadTerm = true }
        }
        if !toAsk.isEmpty {
            ask.addNotes(toAsk)
            if !(seeing && tab == .ask) { unreadAsk = true }
        }
        if let last = notes.last {   // "Read new notes aloud" (#2006): off unless he turned it on; the newest note only, and only one just sent (never the backlog of a launch or a reconnect)
            let shown = toTerm.last?.id == last.id ? terminal.messages.last(where: { $0.noteId == last.id }) : ask.messages.last(where: { $0.role == .note })
            if let m = shown { speaker.newNote(id: m.id, text: m.text, sent: last.t.map { Date(timeIntervalSince1970: $0 / 1000) }, now: clock()) }
        }
    }

    // MARK: sending

    /// Routes by tab. Ask: the shot lines go into the text. Terminal: a POST that can fail; then the words come back.
    @discardableResult
    public func send() -> Task<Void, Never>? {
        let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let s = shots
        guard s.uploading == 0, !words.isEmpty || !s.shots.isEmpty else { return nil }
        notice = nil
        if monitor.offline && !localActive && !(tab == .ask && connectActive) { hold(); return nil }   // nothing sent, the box untouched (a connected company does not need the bridge)
        if deskMode {
            guard !desk.sending else { return nil }
            let paths = s.paths
            draft = ""; saveDrafts(); composing(false)
            return Task { await sendDesk(words, shots: paths) }
        }
        if tab == .ask {
            guard !ask.busy else { return nil }
            let out = s.outgoing(words)
            draft = ""; s.clear(); saveDrafts(); composing(false)
            ask.send(out)
            return nil
        }
        guard !terminal.sending else { return nil }
        let paths = s.paths, reply = replyingTo
        draft = ""; replyingTo = nil; saveDrafts(); composing(false)
        return Task { _ = await sendTerminal(words, shots: paths, replyTo: reply) }
    }

    /// Sends, and says whether the words left the box: `send` has no task to give back when a company or a computer answers (to-do #4066).
    public func sends() -> Bool {
        let had = !draft.isEmpty
        return send() != nil || had && draft.isEmpty
    }

    /// Swipe right or long-press → Reply (#1448): the next Worker message quotes `m`.
    public func reply(to m: ChatMessage) {
        guard let r = ReplyRef.to(m) else { return }
        replyingTo = r
    }

    /// Ask about an Agents row (#1842, "hey I wanna know what's going on with this agent"): a Worker message quoting the row
    /// (its label and state) and carrying its id, which the watcher prints for the main session. `now` false (long-press →
    /// Ask about this): the quote waits above the box and the cursor goes in it. `now` true (double-tap): the stock question
    /// goes at once; whatever he was typing stays in the box.
    public func ask(about a: AgentRun, now: Bool) {
        if tab != .terminal && terminalOffered { selectTab(.terminal) }
        guard tab == .terminal, !deskMode else { showChatLane(); notice = "agents are asked about in the Claude chat \u{2014} pick Claude, not the on-device model"; return }
        let quote = ReplyRef.about(a, now: clock())
        if now {
            guard !terminal.sending else { notice = "still sending \u{2014} try again in a moment"; return }
            let words = ReplyRef.question(about: a)
            Task {
                // Not sendTerminal: its success clears the box's pictures, which this message does not carry.
                switch await terminal.send(words, replyTo: quote) {
                case .sent:
                    notice = "sent"
                    if host.singleAI { await monitor.pollInbox() }
                case .failed(let w):
                    if termDraft.isEmpty && replyingTo == nil { termDraft = words; replyingTo = quote; scheduleDraftSave() }
                    notice = "not sent \u{2014} " + w
                    showChatLane()   // the question is back in the box, and the notice is the chat's line
                }
            }
        } else {
            replyingTo = quote
            showChatLane()   // the quote and the box are the chat's (#1988): asking from the folded window shows it
            focusBox += 1
        }
    }

    /// Reply on a To-do row (#1856, #2013: long-press, swipe or its detail → Reply): "Re: to-do #n" and its title above the box, its number riding along, the
    /// cursor in the box. Nothing goes until he sends.
    public func ask(about t: TodoItem) {
        if tab != .terminal && terminalOffered { selectTab(.terminal) }
        guard tab == .terminal, !deskMode else { showChatLane(); notice = "to-dos are asked about in the Claude chat \u{2014} pick Claude, not the on-device model"; return }
        replyingTo = ReplyRef.about(t)
        showChatLane()
        focusBox += 1
    }

    /// A tapback on a note (#1814): long-press → the bar, or double-tap = ❤️. The same one again takes it off.
    public func react(to m: ChatMessage, emoji: String) {
        Task { if let w = await terminal.react(m.id, emoji: emoji) { notice = "reaction not sent \u{2014} " + w } }
    }

    /// A message sent while the Mac's Whisper was still working on its words (#1869): shown as "sending…" with Apple's text.
    public struct RefiningSend: Identifiable, Equatable, Sendable { public let id: UUID; public let text: String }
    public private(set) var refiningSends: [RefiningSend] = []

    /// Send pressed while the dictated words are still being refined (review change 2). The box clears at once, so he can type or
    /// speak the next message; this one goes when `better` answers (the Mac's text with the box's earlier words) or its wait runs
    /// out (nil: Apple's words, as shown). Pictures and the quoted reply go with it. false: nothing was sent (as `send()`'s nil).
    @discardableResult
    public func sendWhenRefined(_ better: @escaping @MainActor () async -> String?) -> Bool {
        let words = draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let s = shots
        guard s.uploading == 0, !words.isEmpty || !s.shots.isEmpty else { return false }
        if monitor.offline && !localActive && !(tab == .ask && connectActive) { return send() != nil || waiting != nil }   // the Mac is gone: Apple's words wait in the box
        let t = tab, isDesk = deskMode
        if isDesk { guard !desk.sending else { return false } }
        else if t == .ask { guard !ask.busy else { return false } }
        else { guard !terminal.sending else { return false } }
        let paths = s.paths, reply = replyingTo
        let row = RefiningSend(id: UUID(), text: words)
        refiningSends.append(row)
        notice = nil
        draft = ""; replyingTo = nil; s.clear(); saveDrafts(); composing(false)
        Task { [weak self] in
            let final = (await better()).map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.flatMap { $0.isEmpty ? nil : $0 } ?? words
            guard let self else { return }
            self.refiningSends.removeAll { $0.id == row.id }
            if isDesk { await self.sendDesk(final, shots: paths) }
            else if t == .ask { self.ask.send(ShotText.outgoing(text: final, paths: paths)) }
            else if !(await self.sendTerminal(final, shots: paths, replyTo: reply, clearsShots: false)) {
                if self.termShots.shots.isEmpty { self.termShots.restore(paths) }   // the pictures come back with the words
            }
        }
        return true
    }

    @discardableResult
    func sendTerminal(_ words: String, shots paths: [String], replyTo: ReplyRef? = nil, clearsShots: Bool = true) async -> Bool {
        switch await terminal.send(words, shots: paths, from: termShots.from, replyTo: replyTo) {
        case .sent:
            if clearsShots { termShots.clear() }
            saveDrafts()
            notice = "sent"   // what Claude Code is doing shows once, in the status line at the top (#398)
            if host.singleAI { await monitor.pollInbox() }   // the bridge's ack is already waiting: show it now, not on the next poll
            return true
        case .failed(let w):
            // The words and the pictures come back to the box.
            termDraft = termDraft.isEmpty ? words : words + "\n" + termDraft
            if replyingTo == nil { replyingTo = replyTo }
            scheduleDraftSave()
            notice = "not sent \u{2014} " + w
            await holdIfGone(.terminal)
            return false
        }
    }

    /// "Fix it" (#2006): the Worker chat's own send, but a failure stays in the Changes row (should-fix 4). His draft, his
    /// reply and his pictures are never touched, and nothing waits to resend: the row's Retry is the only resend.
    func sendFix(_ words: String) async -> String? {
        switch await terminal.send(words) {
        case .sent:
            notice = "sent"
            if host.singleAI { await monitor.pollInbox() }
            return nil
        case .failed(let w):
            return w
        }
    }

    /// The camera button is there: this window has Claude's chat, and the bridge at its address takes messages for it. No
    /// address, a company's key alone, or a model server that is no bridge: no button.
    public var captureOffered: Bool { !host.onDeviceOnly && host.terminalTab && monitor.takesTerminal }

    /// This app's chat can be Claude's on a Mac at all: there `CaptureButton(always: true)` is on the screen, connected or not.
    public var capturePossible: Bool { !host.onDeviceOnly && host.terminalTab }

    /// No Mac to send a screenshot to: no address and no pairing, or what answers at the address takes no messages for Claude.
    /// A Mac that only does not answer now is not missing: the sheet keeps the picture and says so.
    public var captureLacksMac: Bool {
        guard !captureOffered else { return false }
        return monitor.answered || (configNow().noBridge && NativeRelay.shared.pairedVia == nil)
    }

    /// To-do #3266, the board's rule (board CaptureHelpers.joins): the camera button's picture joins the message he is writing to
    /// Claude when there are words or a picture in its box (blanks are no words), or it listens for them; else the sheet comes up. Not while that
    /// message is on its way out: its pictures are cleared when it is sent.
    var captureJoins: Bool {
        takesPictures && !terminal.sending
            && ((dictating && tab == .terminal) || !termDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !termShots.shots.isEmpty || termShots.uploading > 0)
    }

    /// A screenshot sent from the camera button's sheet: always Claude on the Mac, never the Ask chat, the Front Desk or a song's chat,
    /// whatever tab is on screen. As `sendFix`: his draft, his reply and his pictures are never touched, and a failure stays
    /// in the capture's sheet, whose Try again is the only resend.
    func sendCapture(_ words: String, path: String) async -> String? {
        switch await terminal.send(words, shots: [path]) {
        case .sent:
            if host.singleAI { await monitor.pollInbox() }
            return nil
        case .failed(let w): return w
        }
    }

    /// Speak for the screenshot sheet's note (`captureSheet`): the message box's code with the note as its box.
    func captureListens(_ audio: DictationAudio?, engine: (() -> Dictation)?) {
        capture.listen {
            let given = DictationBox.source(audio: audio, engine: engine)
            guard given.audio != nil else { return nil }
            return DictationBox(engine: given.engine, audio: given.audio, host: host, refiner: refiner, usesMac: { [weak self] in self?.dictationMayUseMac ?? false },
                                read: { [weak self] in self?.capture.note ?? "" }, write: { [weak self] in self?.capture.note = $0 })
        }
        capture.speech?.engine.prepare(modelWords: host.dictationModelWords, pronunciations: host.dictationPronunciations)
    }

    func sendDesk(_ words: String, shots paths: [String]) async {
        switch await desk.send(words, shots: paths) {
        case .sent(let posted):
            askShots.clear()
            saveDrafts()
            notice = posted.live == false ? DeskText.oneOffComing : "sent"
        case .failed(let w):
            askDraft = askDraft.isEmpty ? words : words + "\n" + askDraft
            scheduleDraftSave()
            notice = "not sent \u{2014} " + w
            await holdIfGone(.ask)
        }
    }

    // MARK: offline

    /// The bridge is unreachable: the message in the box waits, and goes out once when it answers.
    func hold() {
        waiting = tab
        notice = "waiting for the Mac \u{2014} your message sends when it is back" + (connectPointer ? " " + AIConnect.pointerWords : "")
    }
    /// The hold's line points at Connect your AI: the host offers it and no key is in use.
    private var connectPointer: Bool { host.offersConnect && !host.onDeviceOnly && !connectActive && tab == .ask }

    /// A send failed on the network: ask the bridge once more; if it is really gone, the words wait.
    func holdIfGone(_ t: AITab) async {
        await monitor.tick()
        if monitor.offline { waiting = t; notice = "waiting for the Mac \u{2014} your message sends when it is back" }
    }

    /// An Ask question the Mac never got comes back to the box (never lost, never a copy and paste).
    func unsent(_ words: String) {
        askDraft = askDraft.isEmpty ? words : words + "\n" + askDraft
        scheduleDraftSave()
        if !localSelected && !connectActive && !configNow().noBridge { Task { await holdIfGone(.ask) } }   // a company's failure or the connect note is not the bridge being gone
    }

    /// The Mac answers again. Cleared before the send, so a second answer can never send it twice.
    func flushWaiting() {
        guard let t = waiting else { return }
        waiting = nil
        if t != tab { notice = "the Mac is back \u{2014} your waiting message is in the \(t == .ask ? "Front Desk" : "Worker") tab, tap Send"; return }
        let busy = shots.uploading > 0 || (t == .ask ? (deskMode ? desk.sending : ask.busy) : terminal.sending)
        if !busy { send() }   // send() clears the notice, so the line is set after it
        notice = busy ? "the Mac is back \u{2014} your message is still in the box; tap Send when this reply finishes"
                      : "the Mac is back \u{2014} sent your waiting message"
    }

    public func stop() { ask.stop() }

    // MARK: pictures

    public func attach(_ datas: [Data]) async { await shots.add(datas) }
    public func attachFiles(_ urls: [URL]) async { await shots.addFiles(urls) }

    #if canImport(UIKit)
    public func takeScreenshot() {
        let s = shots
        guard let d = ScreenCapture.capture() else { s.notice = "\u{1F4F7} no screenshot"; return }
        Task { await s.add([d]) }
    }

    /// Take Photo (#1671): true = open the camera. A UI test's stand-in picture is attached here instead (no camera in
    /// the simulator); camera access turned off says so in the status line.
    public func wantsCamera() -> Bool {
        if CameraShot.stubbed { attachCameraShot(CameraShot.stubPhoto()); return false }
        if CameraShot.refused { shots.notice = "\u{1F4F7} the camera is turned off for \(host.appName) \u{2014} allow it in Settings"; return false }
        return true
    }

    /// The camera's shot, attached the way a picked photo is.
    public func attachCameraShot(_ data: Data?) {
        let s = shots
        guard let data, !data.isEmpty else { s.notice = "\u{1F4F7} couldn't read that photo"; return }
        Task { await s.add([data]) }
    }
    #endif

    // MARK: paste

    /// The system Paste button's items: words join the draft, a picture becomes an attachment.
    public func paste(_ items: [NSItemProvider]) async {
        for p in items {
            if p.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
                if let d = await Self.load(p, UTType.plainText), let t = String(data: d, encoding: .utf8) ?? String(data: d, encoding: .utf16), !t.isEmpty { addToDraft(t) }
            } else if host.showsAttach, p.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                if let d = await Self.load(p, UTType.image) { await shots.add([d]) } else { shots.notice = "\u{1F4F7} couldn't load that picture" }
            }
        }
    }

    func addToDraft(_ t: String) {
        let d = draft
        draft = d.isEmpty || d.hasSuffix(" ") || d.hasSuffix("\n") ? d + t : d + " " + t
    }

    private static func load(_ p: NSItemProvider, _ type: UTType) async -> Data? {
        await withCheckedContinuation { c in
            p.loadDataRepresentation(forTypeIdentifier: type.identifier) { d, _ in c.resume(returning: d) }
        }
    }

    // MARK: drafts

    public func saveDrafts() {
        draftTask?.cancel()
        drafts.save(.init(text: askDraft, shots: askShots.paths), .ask)
        let paths = termShots.paths, from = termShots.from.filter { paths.contains($0.key) }
        drafts.save(.init(text: termDraft, shots: paths, from: from.isEmpty ? nil : from), .terminal)
    }

    private func scheduleDraftSave() {
        draftTask?.cancel()
        draftTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 300_000_000)
            if !Task.isCancelled { self?.saveDrafts() }
        }
    }

    // MARK: composing

    /// Tells the Mac a person is typing so a build waits: at most once per 20 s while the draft changes
    /// (at once when the mic changes), and `false` when it stops, only if the last thing sent was `true`.
    public func composing(_ on: Bool, mic: Bool = false) {
        if host.onDeviceOnly { return }
        if on {
            if composingSent, composingMic == mic, let t = composingAt, clock().timeIntervalSince(t) < Self.composingEvery { return }
            composingSent = true; composingMic = mic; composingAt = clock()
            let c = makeClient()
            Task { await c.appState(composing: true, mic: mic) }
        } else {
            guard composingSent else { return }
            composingSent = false; composingMic = false
            let c = makeClient()
            Task { await c.appState(composing: false, mic: false) }
        }
    }

    /// A note's picture (#1442) from the bridge this window talks to; NoteImageCache keeps it on the device.
    public func noteImageData(_ id: String) async throws -> Data { try await makeClient().imageData(id: id) }

    /// A picture he sent (#1542) whose device copy is gone: the bridge still has it under shots/.
    public func sentShotData(_ name: String) async throws -> Data { try await makeClient().shotData(name: name) }

    // MARK: terminal model pickers

    public func loadPrefs() async {
        guard !host.onDeviceOnly, monitor.caps.terminal else { return }
        if let p = try? await makeClient().terminalPrefs() { prefs = p }
    }

    public func setPrefs(advisor: String? = nil, builder: String? = nil) async {
        let a = advisor ?? prefs?.advisor ?? "opus", b = builder ?? prefs?.builder ?? "sonnet"
        prefs = TerminalPrefs(advisor: a, builder: b)
        do { try await makeClient().setTerminalPrefs(advisor: a, builder: b) }
        catch { notice = "model choice not saved \u{2014} " + ((error as? BridgeError)?.words ?? BridgeError.unreachable.words) }
    }

    // MARK: session line, Compact, Clear

    /// "N turns · ~12k tokens · $0.40": only on the Ask tab, only when the bridge keeps sessions.
    public var sessionLine: String? {
        guard tab == .ask, !deskMode, monitor.caps.bridge, monitor.caps.sessions, let u = sessionUsage else { return nil }
        return SessionText.line(u)
    }

    public var canCompact: Bool {
        tab == .ask && !deskMode && monitor.caps.sessions && (sessionUsage?.turns ?? 0) > 0 && !compacting && !ask.busy
    }

    /// GET /v1/sessions/<key>. Unreachable: the last numbers stay.
    public func refreshSession() async {
        guard !localSelected, monitor.caps.bridge, monitor.caps.sessions else { return }
        if let u = try? await makeClient().session(sessionKey) { sessionUsage = u }
    }

    private static func failureWords(_ e: Error) -> String {
        if case BridgeError.http(_, let m?) = e { return m }
        return (e as? BridgeError)?.words ?? BridgeError.unreachable.words
    }

    /// Compact (Ask tab): the card first, then the bridge summarizes the session's memory.
    public func compact() async {
        guard canCompact else { return }
        let yes = await confirmAsk(title: "Compact chat", body: SessionText.compactBody(sessionUsage), ok: "Compact", cancel: "Cancel")
        guard yes else { return }
        compacting = true
        defer { compacting = false }
        notice = "compacting\u{2026}"
        let c = makeClient()
        do {
            let r = try await c.compact(sessionKey, model: SessionText.compactModel(c.config.model))
            notice = SessionText.compacted(r)
        } catch { notice = "\u{26A0} Compact failed \u{2014} " + Self.failureWords(error) }
        await refreshSession()
    }

    // MARK: clear chat (two taps)

    /// Clear chat is two taps on the one button, no card (#1009/#1010: it sat under Send, and the card a stray
    /// tap opened was as annoying as a clear). The first tap arms it ("Tap again to clear") for `clearArmSeconds`;
    /// a second tap inside that window clears; left alone it quietly disarms. A tab change or closing the panel disarms too.
    public private(set) var clearArmed = false
    /// How long the armed button waits for the second tap. Tests shorten it.
    @ObservationIgnored public var clearArmSeconds: TimeInterval = 3
    @ObservationIgnored private var clearArmTask: Task<Void, Never>?

    /// The Clear chat button: arm, or (armed) clear.
    public func clearTapped() async {
        if clearArmed { disarmClear(); await clear(); return }
        // What would refuse the clear is said on the first tap, so the button never arms for nothing.
        if let why = clearRefusal { notice = why; return }
        clearArmed = true
        var secs = clearArmSeconds
        #if canImport(UIKit)
        if UIAccessibility.isVoiceOverRunning { secs = max(secs, 8) }   // a screen-reader user needs longer to find the button again
        #endif
        let wait = UInt64(max(0, secs) * 1_000_000_000)
        clearArmTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: wait)
            guard !Task.isCancelled else { return }
            self?.clearArmed = false
            self?.clearArmTask = nil
        }
    }

    public func disarmClear() {
        clearArmTask?.cancel(); clearArmTask = nil
        clearArmed = false
    }

    /// Why a clear is not possible right now, in the words the notice shows; nil when it is.
    private var clearRefusal: String? {
        if localActive { return nil }
        if deskMode { return "the Front Desk thread is shared \u{2014} nothing to clear here" }
        if tab == .ask && ask.busy { return "wait for the reply to finish (or Stop it) first" }
        return nil
    }

    /// Clear chat (the tab on screen), at once: the old chat file is archived, never deleted. The Ask tab also tells
    /// the bridge to forget its session, so the next question starts a new one (best effort). `clearTapped` is the button.
    public func clear() async {
        disarmClear()
        if let why = clearRefusal { notice = why; return }
        if localActive {
            if let why = ask.clear(now: clock()) { notice = why; return }
            notice = "chat cleared"
            return
        }
        if tab == .ask {
            if let why = ask.clear(now: clock()) { notice = why; return }
            await makeClient().deleteSession(sessionKey)
            sessionUsage = nil
            await refreshSession()
        } else if let why = terminal.clear(now: clock()) { notice = why; return }
        notice = "chat cleared \u{2014} the old one is kept on the iPad"
    }

    // MARK: in-panel confirm

    /// Shows the card and waits for a button.
    public func confirmAsk(title: String, body: String, ok: String, cancel: String) async -> Bool {
        confirmWait?.resume(returning: false)
        return await withCheckedContinuation { cont in
            confirmWait = cont
            confirm = ConfirmRequest(title: title, body: body, ok: ok, cancel: cancel)
        }
    }

    public func answerConfirm(_ yes: Bool) {
        confirm = nil
        let w = confirmWait; confirmWait = nil
        w?.resume(returning: yes)
    }
}
