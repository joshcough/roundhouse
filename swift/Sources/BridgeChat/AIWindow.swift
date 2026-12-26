import SwiftUI
import PhotosUI
import UniformTypeIdentifiers

/// How the window is laid out. `.classic` is the original (title or tabs, model chip and Clear chat in the header, the greeting
/// above the input, icon buttons). `.web` is the web panel's: no title of its own (the host's window chrome has the
/// title and Close), the greeting in a bordered card at the top, a big message box, full-width Speak / Paste / Send, and no
/// model chip (the web hides its). Clear chat is in the header in both styles, in plain app colours for `.web`: at the bottom
/// right (where the web page keeps it) it sat right under Send and caught stray taps (#1009, #1090).
public enum AIWindowStyle { case classic, web }

/// The AI window: tabs (Ask, Terminal), the Claude Code strip, bubbles, input, Send / Stop. One per app.
/// A host may wrap it in `.equatable()`: a parent redrawing at audio rate does not re-run it. The window itself is
/// `AIWindowContent`, which is NOT Equatable: an Equatable view whose `==` ignores its own @State made SwiftUI skip
/// the ScrollViewReader's content closure (it captures `self`) on a state change, so "Latest" and the follow-the-end
/// handlers read stale state (#448-#452; proven in the simulator).
public struct AIWindow: View, Equatable {
    let model: AIWindowModel
    let title: String
    let showsSettings: Bool
    let showsTabs: Bool
    let style: AIWindowStyle
    var onClose: (() -> Void)?
    let dictationAudio: DictationAudio?
    let dictationEngine: (() -> Dictation)?

    /// `dictation` is the app's audio tap; `dictationEngine` makes the recognizer (BridgeChatDictation's `SpeechDictation.make`).
    /// Without both there is no microphone button. `showsTabs: false`: the host draws the Front Desk / Worker tabs itself (to put its own
    /// tabs, like a per-song chat, in the same row) and drives them with `model.selectTab`; the header then shows no title either.
    public init(model: AIWindowModel, title: String = "AI", showsSettings: Bool = true, showsTabs: Bool = true, style: AIWindowStyle = .classic, dictation: DictationAudio? = nil,
                dictationEngine: (() -> Dictation)? = nil, onClose: (() -> Void)? = nil) {
        self.model = model; self.title = title; self.showsSettings = showsSettings; self.showsTabs = showsTabs; self.style = style; self.dictationAudio = dictation
        self.dictationEngine = dictationEngine; self.onClose = onClose
    }

    public static func == (a: AIWindow, b: AIWindow) -> Bool { a.model === b.model && a.title == b.title && a.style == b.style }

    public var body: some View {
        AIWindowContent(model: model, title: title, showsSettings: showsSettings, showsTabs: showsTabs, style: style, dictation: dictationAudio, engine: dictationEngine, onClose: onClose)
    }
}

struct AIWindowContent: View {
    let model: AIWindowModel
    let title: String
    let showsSettings: Bool
    let showsTabs: Bool
    let style: AIWindowStyle
    var onClose: (() -> Void)?
    let dictationAudio: DictationAudio?
    @AppStorage("aiModel") private var modelName = ""
    @State private var showSettings = false
    /// "Connect your AI" (ConnectAIView), from the empty chat or the blocked line.
    @State private var showConnect = false
    @State private var recentOpen = false
    /// Stick to the end unless he scrolled up (#1483, #1484): see ChatFollow.
    @State private var follow = ChatFollow()
    /// Bumped to make the reader scroll to the end; `jumpToEnd` animates (Latest).
    @State private var jumpToEnd = 0
    @State private var pinToEnd = 0
    /// Pictures in notes that finished loading: a content change like any other.
    @State private var imagesLoaded = 0
    @Environment(\.scenePhase) private var scenePhase
    @State private var logHeight: CGFloat = 0
    @FocusState private var focused: Bool
    @State private var dictation: Dictation
    @State private var dictationBase = ""
    /// Send ends the dictation: words the recognizer delivers after it are dropped, never typed back into the emptied box (#395).
    @State private var dictationSent = false
    /// The draft as dictation last wrote it: a late final result after Stop never overwrites what was typed since.
    @State private var dictationShown = ""
    /// The dictated part of the box and the Mac's text for it (#1869, `DictatedPart`).
    @State private var dictatedPart: DictatedPart?
    @State private var showPhotos = false
    @State private var showFiles = false
    @State private var showCamera = false
    @State private var photoPicks: [PhotosPickerItem] = []
    @State private var copiedId: String?
    private var speaker: NoteSpeaker { NoteSpeaker.shared }
    /// A tapped quote's original (#1448): the log scrolls to it, and it lights up for a moment.
    @State private var scrollTarget: String?
    @State private var flashId: String?
    /// How much of the log is drawn (to-do #1321): its newest page, and more on "Show earlier messages".
    @State private var logWindow = LogWindow()
    @AppStorage(ComposerSize.key) private var tallBox = false
    @State private var panelHeight: CGFloat = 800

    init(model: AIWindowModel, title: String, showsSettings: Bool, showsTabs: Bool, style: AIWindowStyle, dictation: DictationAudio?, engine: (() -> Dictation)?, onClose: (() -> Void)?) {
        self.model = model; self.title = title; self.showsSettings = showsSettings; self.showsTabs = showsTabs; self.style = style; self.onClose = onClose
        // A UI test's fake engine (review change 11): scripted words and clip, no microphone, no sound.
        if let fake = ScriptedDictation.fromLaunch() {
            self.dictationAudio = SilentDictationAudio()
            _dictation = State(initialValue: fake)
        } else {
            self.dictationAudio = engine == nil ? nil : dictation
            _dictation = State(initialValue: engine?() ?? Dictation())
        }
    }

    private var web: Bool { style == .web }
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.dynamicTypeSize) private var typeSize
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var wideWindow: Bool { sizeClass != .compact }
    #else
    private var wideWindow: Bool { true }
    #endif
    /// Lanes (#2008): a wide window that is the whole app (a host that offers Hide chat: Roundhouse on Mac and iPad) shows Chat,
    /// Agents, To do and MRs side by side (LanesView.swift). Compact width and an app's AI panel keep the chat with the column
    /// or the sheets. The Graph (#1980) is drawn in the lanes, not as a cover (an app's AI panel keeps the cover, which
    /// carries the cards: todoGraphCards).
    private var lanesOn: Bool { wideWindow && model.hideChatOffered }
    private var available: [Lane] { lanesAvailable(model) }
    /// The chat lane is off screen (hidden, or no room for it): no keys, no microphone, notes count on the Chat button.
    private var folded: Bool {
        guard lanesOn else { return false }
        return !LanesRow<EmptyView>.drawn(model.lanes.layout, cap: model.lanes.cap, available: available, graph: model.todos.graph.isOpen).contains(.chat)
    }
    private var tab: AITab { model.tab }
    private var shots: Attachments { model.shots }

    // The body is split into stages (#250): as one modifier chain it took seconds to type-check.
    var body: some View {
        chrome(pickers(watchers(lifecycle(window))))
    }

    /// The window itself: the lanes, or the chat column with its banners and header; a confirm sheet on top.
    private var window: some View {
        ZStack {
            if lanesOn { lanesWindow } else {
            VStack(spacing: 0) {
                if !model.onDeviceOnly {
                    AskCards(model: model)
                    DeployBanner(model: model, compact: true)   // an install is coming: here while the panel is open (a sheet would hide the app's own)
                }
                if !clearOnSessionRow {
                    header
                    rule
                }
                chatStack
            }
            // Taller than the sheet's medium detent (the install banner on top of the chrome): keep the top, lose the bottom row's
            // slack, instead of centring and clipping the banner under the grabber.
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
            .agentsPanel(model.agents, todos: model.todos, changes: model.changes, enabled: !model.onDeviceOnly)   // #1503, #1856: AgentsPanel.swift, TodosPanel.swift
            .environment(\.todoGraphCards, model.onDeviceOnly ? nil : AnyView(AskCards(model: model)))   // a cover shows them on top
            }
            if let c = model.confirm { BridgeConfirmSheet(request: c) { model.answerConfirm($0) } }
            AIConsentCard(session: model.ask)   // the first message to an AI company: Send / Cancel, once per company
        }
    }

    /// Appearing, folding, switching tabs, dictation and draft changes.
    private func lifecycle(_ content: some View) -> some View {
        content
        .onAppear {
            model.setChatFolded(folded)   // first: opening on a folded chat must not count its notes as seen
            model.setVisible(true)
            dictation.prepare(modelWords: model.host.dictationModelWords, pronunciations: model.host.dictationPronunciations)
            model.refiner.onText = { gen, raw in macText(gen, raw) }
        }
        .onDisappear { abandonDictation(); dictationAudio?.dictationEnded(sent: false); model.setVisible(false) }
        .onChange(of: folded) { _, f in
            model.setChatFolded(f)
            if f { focused = false; abandonDictation(); dictationAudio?.dictationEnded(sent: false) }   // the box is gone: no keys, no microphone
        }
        .onChange(of: tab) { abandonDictation(); dictationAudio?.dictationEnded(sent: false); model.markSeen() }
        .onChange(of: dictation.partial) { showDictation() }
        .onChange(of: dictation.state) {
            if dictation.state != .listening { showDictation() }   // ended: the repeat clean-up runs on the whole text
            if dictation.state == .listening { model.composing(true, mic: true) } else { model.composing(false) }
        }
        .onChange(of: model.ask.busy) { if !model.ask.busy { Task { await model.refreshSession() } } }
        .onChange(of: model.draft) {
            if !model.draft.isEmpty { model.composing(true, mic: dictation.state == .listening) }
        }
        .onChange(of: focused) { if !focused { model.composing(false) } }
        .onChange(of: model.focusBox) {
            focused = true
            Task { @MainActor in focused = true }   // asked from the folded window (#1988): the box is drawn only after this pass
        }   // an Agents or To-do row's Ask about this (#1842, #1856)
    }

    /// The scene, the speaker and the use watch.
    private func watchers(_ content: some View) -> some View {
        content
        // Leaving the app puts the keys away: iOS gives the box its keyboard back on return, half the phone's screen over the
        // replies (#1905, #1909). The draft stays; a tap on the box brings the keys up.
        .onChange(of: scenePhase) { _, p in
            if p == .background { focused = false }
            speaker.background(p == .background)   // the voice stops with the app (#2006 review); nothing is read until it is back
        }
        // Read aloud only on the device in front of him (should-fix 6): the scene active and used in the last 10 minutes
        // (UseWatch sees every touch, click and key; typing in the box counts), never while the microphone listens.
        .onChange(of: scenePhase, initial: true) { _, p in speaker.active(p == .active) }
        .onChange(of: dictation.state) { _, st in speaker.dictation(listening: st == .listening) }
        .onChange(of: model.termDraft) { speaker.used() }
        .onChange(of: model.askDraft) { speaker.used() }
        .background(UseWatch())
    }

    /// The photo and file pickers that attach images.
    private func pickers(_ content: some View) -> some View {
        content
        .photosPicker(isPresented: $showPhotos, selection: $photoPicks, maxSelectionCount: max(1, shots.room), matching: .images)
        .onChange(of: photoPicks) { loadPicks() }
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.image], allowsMultipleSelection: true) { r in
            if case .success(let urls) = r { Task { await model.attachFiles(urls) } }
        }
    }

    /// The theme's colours, the window's measured size and the settings sheet.
    private func chrome(_ content: some View) -> some View {
        content
        .when(theme.text != nil) { $0.foregroundStyle(theme.text ?? .primary) }
        .background(theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background))
        // The window's size: the composer's tall box, and the lanes' capacity (#2008: the window's width, never a lane's).
        .background(GeometryReader { g in Color.clear.onChange(of: g.size, initial: true) { panelHeight = g.size.height; model.lanes.measure(g.size.width) } })
        .connectAISheet(isPresented: $showConnect) {
            ConnectAIView(onDevice: model.host.localBackend == nil ? nil : { modelName = BridgeConfig.onDeviceModel },
                          onDeviceInUse: model.localSelected,
                          otherServer: model.connectOtherServer(windowSettings: showsSettings ? { showSettings = true } : nil).map { open in
                              { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { open() } }   // after the sheet has gone
                          })
        }
        .sheet(isPresented: $showSettings) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    BridgeSettingsView(sessionKey: model.sessionKey, defaultURL: model.host.bridgeDefaultURL, changes: model.changes, offersBoard: model.host.offersWebBoard)
                    if model.hideChatOffered { settingsLanesRow }
                    settingsClearRow
                }.padding()
            }
            .presentationDetents([.medium, .large])
            .onDisappear { model.disarmClear() }
            .bridgeChatTextSize()
        }
    }

    // MARK: header

    /// Clear chat at the trailing end, the whole window away from Send (the UI test holds it 150 pt above). `.web` has no title and
    /// no model chip here, so with no tabs, gear or close button the row would be Clear chat alone: then it moves onto the session
    /// line instead (#1103: a whole row for one button).
    private var clearOnSessionRow: Bool {
        !lanesOn && web && !(showsTabs && model.terminalOffered && !model.singleAI) && !showsSettings && onClose == nil && theme.brandTitle == nil
    }

    /// A divider in the theme's border colour (the system one by default).
    @ViewBuilder private var rule: some View {
        if let b = theme.border { Rectangle().fill(b).frame(height: 1) } else { Divider() }
    }

    /// The default border: the theme's, else the faint secondary the window always used.
    private var line: Color { theme.border ?? Color.secondary.opacity(0.35) }

    /// The host's name and mascot at the header's leading end (BridgeChatTheme.brandTitle).
    @ViewBuilder private var brand: some View {
        if let t = theme.brandTitle, let custom = theme.brandView {
            // The host's own mark (#1849): the full one when it fits beside the buttons, else its compact one.
            ViewThatFits(in: .horizontal) { custom(true); custom(false) }
                .layoutPriority(1)
                .accessibilityElement(children: .combine)
                .accessibilityLabel(t)
                .accessibilityIdentifier(BridgeChatID.brand)
        } else if let t = theme.brandTitle {
            HStack(spacing: 10) {
                if let img = theme.brandImage {
                    Image(img).resizable().interpolation(.none).frame(width: 36, height: 36).accessibilityHidden(true)
                }
                Text(t).font(.system(size: 20, weight: .semibold, design: .monospaced)).tracking(2)
                    .foregroundStyle(theme.brandColor ?? theme.text ?? .primary)
                    // A long brand name (an app's full name on an iPhone, #1579) shrinks to fit beside the buttons, never truncates.
                    .lineLimit(1).minimumScaleFactor(0.5)
            }
            .layoutPriority(1)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(BridgeChatID.brand)
        }
    }

    private var header: some View {
        HStack(spacing: 12) {
            if !showsTabs {
                EmptyView()
            } else if model.terminalOffered && !model.singleAI {
                tabButton("\u{2726} Front Desk", .ask)
                tabButton("\u{2328} Worker", .terminal)
            } else if web && theme.brandTitle != nil {
                brand
            } else if !web {
                Text("\u{2726} \(title)").scaledFont(size: 20, weight: .semibold)
            }
            Spacer()
            if lanesOn { LaneBar(model: model, available: available) }
            if !web && !model.onDeviceOnly && (tab == .ask || (model.singleAI && model.localOffered)) {
                Menu {
                    if model.host.offersConnect, let p = AIConnect.saved {   // the pasted key (F3: picking anything else below stops using it, the key stays)
                        Button { AIConnect.setInUse(true) } label: { Label("\(p.name) (your key)", systemImage: model.connectActive ? "checkmark" : "") }
                    }
                    if model.singleAI && model.localOffered {
                        Button { modelName = BridgeConfig.defaultModel; if model.host.offersConnect { AIConnect.setInUse(false) } } label: { Label("Claude on the Mac", systemImage: model.connectActive || shownModel == BridgeConfig.onDeviceModel ? "" : "checkmark") }
                    } else {
                        ForEach(BridgeConfig.models, id: \.self) { m in
                            Button { modelName = m; if model.host.offersConnect { AIConnect.setInUse(false) } } label: { Label(m.replacingOccurrences(of: "claude-code-", with: ""), systemImage: !model.connectActive && shownModel == m ? "checkmark" : "") }
                        }
                    }
                    if let local = model.host.localBackend {
                        let why: String? = { if case .unavailable(let w) = local.availability { return w }; return nil }()
                        Button { modelName = BridgeConfig.onDeviceModel; if model.host.offersConnect { AIConnect.setInUse(false) } } label: {
                            Label("On this iPad" + (why.map { " \u{2014} \($0)" } ?? ""), systemImage: !model.connectActive && shownModel == BridgeConfig.onDeviceModel ? "checkmark" : "")
                        }
                        .disabled(why != nil)
                    }
                } label: {
                    Text(model.connectActive ? model.connectLabel : shownModel == BridgeConfig.onDeviceModel ? "On this iPad"
                         : model.singleAI && model.localOffered ? "Claude" : shownModel.replacingOccurrences(of: "claude-code-", with: ""))
                        .scaledFont(size: 17, weight: .semibold).lineLimit(1).fixedSize()   // never wraps: Clear chat gives way instead
                        .padding(.horizontal, 12).padding(.vertical, 6)
                        .background(.quaternary, in: RoundedRectangle(cornerRadius: 8))
                }
            }
            moreMenu
            if !showsSettings { clearButton }   // a host with no Settings sheet keeps it here; otherwise it lives in Settings (#1575)
            if !model.onDeviceOnly && !lanesOn { TodosButton(store: model.todos); AgentsButton(store: model.agents) }   // #1856, #1503; the lane bar in a lanes window
            if showsSettings {
                Button { showSettings = true } label: { Image(systemName: "gearshape").font(.system(size: 20)).frame(width: 44, height: 44) }
                    .accessibilityIdentifier(BridgeChatID.settings)
            }
            if let onClose {
                Button(action: onClose) { Image(systemName: "xmark").font(.system(size: 18, weight: .semibold)).frame(width: 44, height: 44) }
                    .accessibilityIdentifier(BridgeChatID.close)
            }
        }
        .padding(.horizontal, 14).padding(.vertical, 4)
    }

    // MARK: lanes (#2008)

    /// The chat: everything under the header. Drawn whole in the chat lane, unchanged.
    @ViewBuilder private var chatStack: some View {
        localBlockedLine
        statusStrip
        sessionRow
        messageList
        pinnedConnect
        rule
        dictationNote
        shotChip
        replyBar
        forwardRows
        offlineBanner
        aiOfflineLine
        inputBar
        bottomRow
    }

    /// The lanes window: the cards and the install banner on top (never inside a lane: an Allow/Deny card is never hidden
    /// with Chat), the header with the lane bar, the chat's own lines across the window while it is off screen, then the lanes.
    private var lanesWindow: some View {
        VStack(spacing: 0) {
            AskCards(model: model)
            DeployBanner(model: model, compact: true)
            header
            rule
            if folded { foldedLines }
            LanesRow(model: model, available: available) {
                VStack(spacing: 0) {
                    chatTitle
                    Rectangle().fill(line).frame(height: 1)
                    chatStack
                }
            }
            .agentsPanel(model.agents, todos: model.todos, changes: model.changes, enabled: true, lanes: true)
            .environment(\.todoGraphInline, true)   // drawn in the lanes, never as a cover
            .environment(\.todoGraphCards, AnyView(AskCards(model: model)))
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
    }

    /// The Chat lane's title line: its name, then ⋯ and ×.
    private var chatTitle: some View {
        HStack(spacing: 6) {
            Image(systemName: Lane.chat.symbol).font(.system(size: 15, weight: .semibold))
                .foregroundStyle(theme.dim ?? .secondary).accessibilityHidden(true)
            Text("Chat").scaledFont(size: 17, weight: .semibold).lineLimit(1).fixedSize()
            Spacer(minLength: 4)
            LaneControls(lanes: model.lanes, lane: .chat, available: available)
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 2)
    }

    /// The chat's own lines while it is off screen (code review of #1988): the offline banner, and what just happened (sent,
    /// not sent, waiting for the Mac), across the window under the header.
    @ViewBuilder private var foldedLines: some View {
        offlineBanner
        aiOfflineLine
        if let n = model.notice ?? shots.notice, !n.isEmpty {
            Text(n).font(.footnote).foregroundStyle(theme.dim.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.secondary))
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.vertical, 6)
                .accessibilityIdentifier(BridgeChatID.notice)
        }
    }

    /// Settings → Reset layout: the lanes back to Chat, Agents, To do, MRs, all shown, default widths.
    private var settingsLanesRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { model.lanes.reset() } label: {
                Text("Reset layout").scaledFont(size: 17, weight: .semibold).frame(maxWidth: .infinity).frame(minHeight: 44)
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier(LanesID.reset)
            Text("Chat, Agents, To do and MRs side by side again, all shown, at their usual widths.").font(.footnote).foregroundStyle(.secondary)
        }
    }

    /// The model in use: the stored choice, else the default (the on-device one while no bridge is set up).
    private var shownModel: String {
        modelName.isEmpty ? BridgeConfig.fromDefaults(sessionKey: "").model : modelName
    }

    /// The on-device model can't answer: why, in words, where nobody can miss it.
    @ViewBuilder private var localBlockedLine: some View {
        if let why = model.blockedLine {
            VStack(alignment: .leading, spacing: 8) {
                Text(why).scaledFont(size: 17, weight: .semibold)
                    .lineLimit(nil).fixedSize(horizontal: false, vertical: true)   // wraps at any text size, never cut
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier(BridgeChatID.localBlocked)
                if model.blockedLineOffersConnect {   // the way out, also once the chat has history; not twice (the "Not sent" note carries it then)
                    connectButton("Connect your AI\u{2026}", symbol: "key", id: BridgeChatID.connectBlockedOpen)
                }
            }
            .padding(10).background(Color.orange.opacity(0.25), in: RoundedRectangle(cornerRadius: 8))
            .padding(.horizontal, 10).padding(.top, 6)
        }
    }

    /// The one "Not sent. No AI is connected yet." note: words with a symbol, and the only Connect button on screen.
    private func notSentRow(_ m: ChatMessage, index: Int) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(m.text, systemImage: "exclamationmark.triangle.fill").scaledFont(size: 17)
                .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier(BridgeChatID.message(index)).accessibilityValue(m.role.rawValue)
            if model.connectOffered && !model.connectActive {
                connectButton("Connect your AI\u{2026}", symbol: "key", id: BridgeChatID.connectNotSent)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// The empty Ask chat's Connect button: its words and symbol, or nil when the empty chat shows none.
    private var emptyConnect: (title: String, symbol: String)? {
        guard tab == .ask && visibleMessages.isEmpty else { return nil }
        if model.showsNoKeyLine { return (model.connectLabel, "key") }
        if model.connectActive { return (model.connectLabel, "checkmark.circle") }
        if model.onDeviceLine != nil { return ("Connect your AI\u{2026}", "key") }
        return nil
    }

    /// At the largest sizes the empty chat's Connect button sits under the log, above the composer, instead of at the end
    /// of the greeting: there the greeting filled the log and the button was cut in half by the composer (ConnectPin).
    private var connectPinned: Bool { ConnectPin.pinned(typeSize) }

    @ViewBuilder private var pinnedConnect: some View {
        if connectPinned, let c = emptyConnect {
            connectButton(c.title, symbol: c.symbol, id: BridgeChatID.connectOpen)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 12).padding(.vertical, 6)
        }
    }

    /// The way into "Connect your AI": the style guide's Secondary, wraps at any text size.
    private func connectButton(_ title: String, symbol: String, id: String) -> some View {
        Button { showConnect = true } label: {
            Label(title, systemImage: symbol).scaledFont(size: 17, weight: .semibold)
                .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
        }
        .buttonStyle(NightButton())   // the style guide's Secondary: a rounded rect, not a system capsule
        .accessibilityIdentifier(id)
    }

    private func tabButton(_ label: String, _ t: AITab) -> some View {
        Button { model.selectTab(t) } label: {
            Text(label).scaledFont(size: 17, weight: .semibold)
                .padding(.horizontal, 12).frame(minHeight: 44)
                .background(tab == t ? Color.accentColor.opacity(0.25) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(t == .ask ? BridgeChatID.tabAsk : BridgeChatID.tabTerminal)
        .accessibilityValue(tab == t ? "selected" : "")
    }

    // MARK: offline

    /// Worker messages handed to a song's chat whose song is not open (#1189): one row each, in the Worker chat, until the song opens or a tap.
    @ViewBuilder private var forwardRows: some View {
        if tab == .terminal {
            ForEach(model.forwards.pending) { e in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("Waiting for \(e.songTitle): \u{201C}\(e.text)\u{201D}").font(.footnote).lineLimit(3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    Button("Send now") { model.forwards.sendNow(e.id) }.font(.footnote.weight(.semibold))
                        .accessibilityIdentifier(BridgeChatID.forwardSend(e.id))
                    Button("Dismiss") { model.forwards.dismiss(e.id) }.font(.footnote)
                        .accessibilityIdentifier(BridgeChatID.forwardDismiss(e.id))
                }
                .buttonStyle(.borderless)
                .padding(8).background(Color.yellow.opacity(0.18), in: RoundedRectangle(cornerRadius: 8))
                .padding(.horizontal, 10).padding(.top, 6)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(BridgeChatID.forward(e.id))
                .accessibilityLabel("Waiting for \(e.songTitle): \(e.text)")
            }
        }
    }

    @ViewBuilder private var offlineBanner: some View {
        if model.offline && !model.localActive {
            Text("AI server offline \u{2014} check it's running and reachable. Your message will wait.")
                .scaledFont(size: 17, weight: .semibold).foregroundStyle(.black)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(10).background(Color.orange, in: RoundedRectangle(cornerRadius: 8))
                .padding(.horizontal, 10).padding(.top, 6)
                .accessibilityIdentifier(BridgeChatID.offline)
        }
    }

    @ViewBuilder private var aiOfflineLine: some View {
        if let line = model.aiOfflineLine {
            Text(line).font(.footnote).foregroundStyle(.secondary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.top, 6)
                .accessibilityIdentifier(BridgeChatID.aiOffline)
        }
    }

    // MARK: Claude Code strip

    @ViewBuilder private var statusStrip: some View {
        // No "queued — the Worker is busy" line (#1439): the ticks and the typing bubble say where a message is.
        let queued = false
        let deskDown = model.deskMode && !model.monitor.caps.deskLive
        // Idle says nothing worth a row (2026-11-28: the top was full), and the status line is gone (2026-12-10:
        // the Agents panel shows running work): the strip is there while it has a warning to give (queued, no Front Desk),
        // or once opened from the ⋯ menu.
        if model.monitor.caps.bridge && (queued || deskDown || recentOpen) {
            VStack(alignment: .leading, spacing: 4) {
                Button { recentOpen.toggle() } label: {
                    Text((deskDown ? DeskText.notRunning + ". " : "")
                         + StatusText.clockedStrip(now: model.monitor.now, queued: queued, at: Date()))
                        .font(.footnote).foregroundStyle(.secondary)
                        .lineLimit(recentOpen ? nil : 1).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(BridgeChatID.workerStatus)
                if recentOpen {
                    let rows = [StatusText.quotaLine(model.monitor.quota)].compactMap { $0 }
                        + StatusText.clockedRecentLines(model.monitor.recent, at: Date())
                    ScrollView {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(Array(rows.enumerated()), id: \.offset) { _, r in Text(r).font(.footnote) }
                            if rows.isEmpty { Text("nothing yet").font(.footnote).foregroundStyle(.secondary) }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(maxHeight: 160)
                }
            }
            .padding(.horizontal, 14)
            if model.monitor.halt == .token {
                Text("The bridge wants its token (Settings)").font(.footnote).foregroundStyle(.red).padding(.horizontal, 14)
            }
            rule
        } else if model.monitor.halt == .token {
            Text("The bridge wants its token (Settings)").font(.footnote).foregroundStyle(.red).padding(.horizontal, 14).padding(.vertical, 6)
        }
    }

    private static let termModels = [("opus", "Opus"), ("sonnet", "Sonnet"), ("haiku", "Haiku"), ("fable", "Fable")]

    private var prefsOffered: Bool { tab == .terminal && model.terminalOffered }

    /// The ⋯ menu beside Clear chat: which models the AI gives its advisors and builders (were two chips under the status
    /// strip), and the status strip with its Recent list, which is otherwise hidden while the AI is idle.
    @ViewBuilder private var moreMenu: some View {
        if !model.onDeviceOnly && (prefsOffered || model.monitor.caps.bridge) {
            Menu {
                if prefsOffered {
                    prefMenu("Advisors", model.prefs?.advisor) { v in Task { await model.setPrefs(advisor: v) } }
                        .accessibilityIdentifier(BridgeChatID.advisors)
                    prefMenu("Builders", model.prefs?.builder) { v in Task { await model.setPrefs(builder: v) } }
                        .accessibilityIdentifier(BridgeChatID.builders)
                }
                if model.monitor.caps.bridge {
                    Button { recentOpen.toggle() } label: { Label("Recent activity", systemImage: recentOpen ? "checkmark" : "") }
                        .accessibilityIdentifier(BridgeChatID.recent)
                }
                if !lanesOn {   // a lanes window has the lane bar (these would open the sheets a compact window then shows)
                    AgentsMenuItem(store: model.agents)   // #1503
                    if !model.onDeviceOnly { TodosMenuItem(store: model.todos) }   // #1856
                    if !model.onDeviceOnly { ChangesMenuItem(store: model.changes, todos: model.todos) }   // #1977: only while the bridge holds changes
                }
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 18, weight: .semibold)).frame(width: 44, height: 44)
                    .overlay(alignment: .topTrailing) { AgentsMenuBadge(store: model.agents) }   // #1503
                    .contentShape(Rectangle())
            }
            .when(web) { $0.tint(.primary) }
            .accessibilityLabel("More")
            .accessibilityIdentifier(BridgeChatID.more)
        }
    }

    private func prefMenu(_ label: String, _ value: String?, pick: @escaping (String) -> Void) -> some View {
        Menu("\(label): \(Self.termModels.first { $0.0 == value }?.1 ?? "\u{2026}")") {
            ForEach(Self.termModels, id: \.0) { id, name in
                Button { pick(id) } label: { Label(name, systemImage: id == value ? "checkmark" : "") }
            }
        }
    }

    // MARK: session line

    @ViewBuilder private var sessionRow: some View {
        if clearOnSessionRow {
            HStack(spacing: 8) {
                Text(model.sessionLine ?? "").font(.footnote).foregroundStyle(.secondary).lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                moreMenu
                clearButton
            }
            .padding(.horizontal, 14).padding(.vertical, 2)
            .padding(.bottom, 4)
            .overlay(alignment: .bottom) { rule }   // the row takes its own space: the chat starts under this line, never under Clear
        } else if let line = model.sessionLine {
            Text(line).font(.footnote).foregroundStyle(.secondary)
                .padding(.horizontal, 14).padding(.vertical, 4)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
    }

    /// The words about what just happened, and Compact. Clear chat is in the header in both styles (#1009, #1090: under Send,
    /// here, it caught stray taps).
    private var bottomRow: some View {
        HStack(spacing: 8) {
            Text(model.notice ?? shots.notice ?? "").font(.footnote).foregroundStyle(theme.dim.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.secondary))
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(BridgeChatID.notice)
            if tab == .ask && !model.deskMode && model.monitor.caps.sessions {
                Button { Task { await model.compact() } } label: {
                    Text(model.compacting ? "Compacting\u{2026}" : "Compact").scaledFont(size: 17, weight: .semibold)
                        .padding(.horizontal, 10).frame(minHeight: 44)
                }
                .disabled(!model.canCompact)
            }
        }
        .padding(.horizontal, 12)
    }

    /// Clear chat, in the header at the far end from Send (#1009: under Send it caught stray taps). Two taps, no
    /// card (#1010): the first turns it into "Tap again to clear" for a few seconds, the second clears.
    private var clearButton: some View {
        Button(role: web ? nil : .destructive) { Task { await model.clearTapped() } } label: {
            // Armed wording the room allows: the full words, else a shorter one (a 300 pt panel shares the row with the picker and X).
            ViewThatFits(in: .horizontal) {
                clearLabel(model.clearArmed ? "Tap again to clear" : "Clear chat")
                clearLabel(model.clearArmed ? "Tap to clear" : "Clear chat")
                clearLabel(model.clearArmed ? "Sure?" : "Clear")
            }
                .padding(.horizontal, 10).frame(minHeight: 44)
                .background(model.clearArmed ? (web ? Color.accentColor.opacity(0.18) : Color.red.opacity(0.18)) : (web ? theme.button ?? Color.clear : Color.clear), in: RoundedRectangle(cornerRadius: 8))
                .overlay { if web { RoundedRectangle(cornerRadius: 8).stroke(line, lineWidth: 1) } }
        }
        .when(web) { $0.tint(theme.text ?? .primary) }
        .padding(.top, 8)   // clear of the sheet grabber (#1221)
        .layoutPriority(-1)   // the label shrinks first: the tabs, the gear and the close button never get pushed out
        .onChange(of: modelName) { _, _ in model.disarmClear() }   // Claude <-> on-device: an armed Clear never clears the other chat
        .accessibilityIdentifier(BridgeChatID.clear)
        .accessibilityValue(model.clearArmed ? "Tap again to clear" : "")
    }

    /// Clear chat in the Settings sheet (#1575: it did almost nothing, so not up in the header). Same two taps as the header
    /// button was; the sheet closes once it has cleared.
    private var settingsClearRow: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button(role: .destructive) {
                Task { let wasArmed = model.clearArmed; await model.clearTapped(); if wasArmed { showSettings = false } }
            } label: {
                Text(model.clearArmed ? "Tap again to clear" : "Clear chat").scaledFont(size: 17, weight: .semibold)
                    .frame(maxWidth: .infinity).frame(minHeight: 44)
                    .background(model.clearArmed ? Color.red.opacity(0.18) : Color.clear, in: RoundedRectangle(cornerRadius: 8))
            }
            .buttonStyle(.bordered)
            .accessibilityIdentifier(BridgeChatID.settingsClear)
            .accessibilityValue(model.clearArmed ? "Tap again to clear" : "")
            Text("Clears this screen only. Claude on the Mac keeps its context.").font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func clearLabel(_ t: String) -> some View {
        Text(t).scaledFont(size: 17, weight: .semibold, design: web ? .monospaced : .default).lineLimit(1).fixedSize()
            .dynamicTypeSize(Self.clearLabelSizes)   // outside scaledFont, so it reads the capped size (#1221)
    }

    /// Clear chat's label stops growing at xxLarge: at the largest sizes it overran the sheet grabber (portrait) and lost "chat"
    /// (side panel). The shorter words in ViewThatFits take over when even this does not fit.
    static let clearLabelSizes: ClosedRange<DynamicTypeSize> = DynamicTypeSize.xSmall...DynamicTypeSize.xxLarge

    // MARK: log

    private var visibleMessages: [ChatMessage] { model.chatMessages }

    private var lastTick: TickState? { model.terminal.messages.last?.tick }

    private var lastIsStreaming: Bool {
        guard model.ask.busy, let l = model.ask.messages.last else { return false }
        return l.role == .assistant
    }

    /// "Latest" sits in its own row under the log, never over it: floating on the log it covered the last lines of a bubble
    /// (to-do #1347). The log shrinks from the bottom when it shows, so what the reader has at the top stays put.
    private var messageList: some View {
        VStack(spacing: 0) {
            logScroll
            if follow.showsLatest {
                HStack { Spacer(minLength: 0); latestButton }
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .overlay(alignment: .top) { line.frame(height: 1) }
            }
        }
    }

    /// Outside the ScrollViewReader: its content closure was not re-run when the state changed, so "Latest" stayed
    /// up at the end of the log (#448-#452). The button asks the reader to jump. A Secondary button (style guide): the
    /// theme's button fill, a thin border, the words in the text colour (it was system material and system blue).
    private var latestButton: some View {
        Button { follow.reset(); jumpToEnd += 1 } label: {
            Label("Latest", systemImage: "arrow.down").scaledFont(size: 17, weight: .semibold)
                .foregroundStyle(theme.text ?? .primary)
                .padding(.horizontal, 14).frame(minHeight: 44)
                .background(theme.button ?? Color.secondary.opacity(0.12), in: Capsule())
                .overlay(Capsule().stroke(line, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(BridgeChatID.latest)
    }

    private var logScroll: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 8) {
                    Color.clear.frame(height: 0).id(ChatAnchor.topId)
                    let all = visibleMessages
                    let start = logWindow.start(count: all.count)
                    let msgs = all[start...]
                    // Once per pass, not per row (to-do #1321): `tab` reads the AI settings and the Keychain, and with a row
                    // asking several times each, a long chat held the main thread until the watchdog killed the app.
                    let row = LogRow(tab: tab, deskMode: model.deskMode, terminalIds: Set(model.terminal.messages.map(\.id)))
                    if start > 0 {
                        Button {
                            // The reader stays where they were: the message that was on top stays on top, the new page above it.
                            let keep = msgs.first?.id
                            logWindow.more()
                            if let keep { DispatchQueue.main.async { proxy.scrollTo(keep, anchor: .top) } }
                        } label: {
                            // A Secondary button (style guide): a quiet fill, a thin border, the words in the text colour.
                            Label("Show earlier messages (\(start))", systemImage: "arrow.up").scaledFont(size: 15, weight: .semibold)
                                .foregroundStyle(.primary)
                                .padding(.vertical, 8).padding(.horizontal, 14)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                                .overlay(RoundedRectangle(cornerRadius: 8).stroke(line, lineWidth: 1))
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(BridgeChatID.showEarlier)
                    }
                    if msgs.isEmpty || (tab == .terminal && model.earlierDeskShown && model.terminal.messages.isEmpty), let g = model.host.greeting(tab) {
                        if web {
                            Text(g).scaledFont(size: 17).padding(14).frame(maxWidth: .infinity, alignment: .leading)
                                .background(theme.noteBubble ?? Color.clear, in: RoundedRectangle(cornerRadius: 12))
                                .overlay(RoundedRectangle(cornerRadius: 12).stroke(line, lineWidth: 1))
                                .accessibilityIdentifier(BridgeChatID.greeting)
                        } else {
                            Text(g).scaledFont(size: 17).foregroundStyle(.secondary).padding(10)
                                .background(.quaternary.opacity(0.5), in: RoundedRectangle(cornerRadius: 12))
                        }
                    }
                    if msgs.isEmpty && tab == .ask && model.showsNoKeyLine {
                        // no key, nothing else to answer: one line and the way in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(model.noKeyLine).scaledFont(size: 17)
                                .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier(BridgeChatID.connectNoKey)
                            if !connectPinned { connectButton(model.connectLabel, symbol: "key", id: BridgeChatID.connectOpen) }
                        }
                    } else if msgs.isEmpty && tab == .ask && model.connectActive {
                        if !connectPinned { connectButton(model.connectLabel, symbol: "checkmark.circle", id: BridgeChatID.connectOpen) }
                    } else if msgs.isEmpty && tab == .ask, let line = model.onDeviceLine {
                        // the on-device model answers: no warning, only the quiet way to a key
                        VStack(alignment: .leading, spacing: 8) {
                            Text(line).scaledFont(size: 17).foregroundStyle(.secondary)
                                .lineLimit(nil).fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier(BridgeChatID.connectOnDevice)
                            if !connectPinned { connectButton("Connect your AI\u{2026}", symbol: "key", id: BridgeChatID.connectOpen) }
                        }
                    }
                    ForEach(Array(zip(msgs.indices, msgs)), id: \.1.id) { i, m in
                        Group {
                            if row.tab == .ask && m.id == ChatSession.notSentNoteId { notSentRow(m, index: i) } else { bubble(m, index: i, row: row) }
                        }
                            .modifier(ReplyGestures(enabled: row.replyable && ReplyRef.to(m) != nil, flash: flashId == m.id,
                                                    reply: { model.reply(to: m); focused = true }, copy: { CopyText.put(m.text) },
                                                    react: row.replyable && m.role == .note && (m.noteId ?? 0) > 0 && row.terminalIds.contains(m.id)
                                                        ? { e in model.react(to: m, emoji: e) } : nil,
                                                    current: m.reaction,
                                                    speak: m.role == .assistant || (m.role == .note && m.from != nil) ? { speaker.toggle(id: m.id, text: m.text) } : nil,
                                                    speaking: speaker.isSpeaking(m.id)))
                            .id(m.id)
                    }
                    if tab == .terminal && !model.deskMode && TypingRule.shows(after: msgs.last, now: Date()) {
                        TypingBubble().id("typing")
                    }
                    if tab == .ask && model.ask.busy && !lastIsStreaming {
                        Text(model.ask.progress ?? "thinking...").font(.footnote).foregroundStyle(.secondary).id("thinking")
                    }
                    Color.clear.frame(height: 1).id("end")
                        .background(GeometryReader { g in
                            Color.clear.preference(key: ChatEndY.self, value: g.frame(in: .named("chatLog")).minY)
                        })
                }
                .padding(12)
            }
            .coordinateSpace(name: "chatLog")
            .accessibilityIdentifier(BridgeChatID.transcript)
            .defaultScrollAnchor(ChatAnchor.top(empty: visibleMessages.isEmpty) ? .top : .bottom)   // an empty chat opens at its top: the greeting is read from its first line at any text size
            .background(GeometryReader { g in
                Color.clear.onAppear { logHeight = g.size.height }.onChange(of: g.size.height) { logHeight = g.size.height }
            })
            // iOS 17: the end marker on screen = back at the end (an off-screen marker reads as far away). iOS 18+ reads
            // the scroll view's own geometry in FollowReader.
            .onPreferenceChange(ChatEndY.self) { y in
                guard !scrollGeometryAvailable, y <= logHeight + 24 else { return }
                follow.reachedEnd()
            }
            .modifier(FollowReader(follow: $follow) { pinToEnd += 1 })
            .onChange(of: logSignature) { _, _ in if follow.shouldFollow() { toEnd(proxy) } }
            .onChange(of: logHeight) { _, _ in if follow.shouldFollow() { toEnd(proxy) } }   // the keyboard, rotation (iOS 17; 18 sees it in FollowReader)
            .onChange(of: tab) { _, _ in logWindow = LogWindow(); follow.reset(); toEnd(proxy) }
            .onAppear { follow.reset(); toEnd(proxy) }
            .onChange(of: scenePhase) { _, p in
                // Back in the app: at the end, exactly, once the keyboard, safe area and notes that came in the background
                // have laid out (#1484). Reading history earlier does not survive leaving the app.
                guard p == .active else { return }
                follow.reset()
                for d in ChatFollowResume.passes {
                    DispatchQueue.main.asyncAfter(deadline: .now() + d) { if follow.shouldFollow() { scrollToEnd(proxy) } }
                }
            }
            .onChange(of: jumpToEnd) { _, _ in toEnd(proxy, animated: true) }
            .onChange(of: pinToEnd) { _, _ in toEnd(proxy) }
            .onChange(of: scrollTarget) { _, t in
                guard let t else { return }
                scrollTarget = nil
                follow.jumpedBack()
                withAnimation { proxy.scrollTo(t, anchor: .center) }
                flashId = t
                Task { try? await Task.sleep(nanoseconds: 1_500_000_000); if flashId == t { flashId = nil } }
            }
        }
    }

    /// Now, and again on the next runloop turn: the row that triggered it may not be laid out yet.
    private func toEnd(_ proxy: ScrollViewProxy, animated: Bool = false) {
        if animated { withAnimation { scrollToEnd(proxy) } } else { scrollToEnd(proxy) }
        DispatchQueue.main.async { if follow.shouldFollow() { scrollToEnd(proxy) } }
    }

    /// The end of the log, or its top while it is empty (ChatAnchor): the greeting is never scrolled under the rows above.
    private func scrollToEnd(_ proxy: ScrollViewProxy) {
        let empty = visibleMessages.isEmpty
        proxy.scrollTo(ChatAnchor.target(empty: empty), anchor: ChatAnchor.edge(empty: empty))
    }

    /// Everything that can grow the log: one change signal for "follow the end".
    private struct LogSignature: Equatable {
        var count: Int; var lastId: String?; var lastText: String?; var lastTick: TickState?
        var typing: Bool; var busy: Bool; var progress: String?; var deskRows: Int; var images: Int
    }
    private var logSignature: LogSignature {
        let msgs = visibleMessages
        return LogSignature(count: msgs.count, lastId: msgs.last?.id, lastText: msgs.last?.text, lastTick: lastTick,
                            typing: tab == .terminal && !model.deskMode && TypingRule.shows(after: msgs.last, now: Date()),
                            busy: model.ask.busy, progress: model.ask.progress, deskRows: model.desk.rows.count, images: imagesLoaded)
    }

    @ViewBuilder private func bubble(_ m: ChatMessage, index: Int, row: LogRow) -> some View {
        let id = BridgeChatID.message(index)
        switch m.role {
        case .user:
            // A message to Claude Code carries the time it was sent.
            let clock = row.tab == .terminal || row.deskMode ? ClockText.hm(m.at.timeIntervalSince1970 * 1000) : ""
            HStack { Spacer(minLength: 40)
                VStack(alignment: .leading, spacing: 6) {
                    if let r = m.replyTo { quoteStrip(r, index: index) }
                    if DataFold.hasData(ShotText.words(m.text)) {
                        DataFoldedText(prefix: clock, text: ShotText.words(m.text), questions: false)
                            .accessibilityIdentifier(id).accessibilityValue(m.role.rawValue).accessibilityHint(m.tick?.label ?? "")
                    } else {
                    Text(clock + ShotText.words(m.text)).scaledFont(size: 17)
                        .fixedSize(horizontal: false, vertical: true)   // under a two-line quote it was cut to "…" (#1779)
                        .accessibilityIdentifier(id).accessibilityValue(m.role.rawValue).accessibilityHint(m.tick?.label ?? "")
                    }
                    #if canImport(UIKit)
                    let names = ShotText.paths(m.text).map(ShotText.name)
                    if !names.isEmpty {   // his pictures (#1542): kept on the device at send time, else from the bridge
                        NoteImageStrip(images: names.map { NoteImage(id: $0) }, fetch: { [model] name in try await model.sentShotData(name) },
                                       loaded: { imagesLoaded += 1 }, cache: .sentShots, label: "Picture you sent", side: 120,
                                       ident: { im in BridgeChatID.sentShot(index, names.firstIndex(of: im.id) ?? 0) })
                            .frame(maxWidth: CGFloat(names.count) * 126 - 6)
                    }
                    #endif
                }
                    .padding(10)
                    .padding(.bottom, row.tab == .terminal && !row.deskMode ? 10 : 0)   // the tick band is always there, so the bubble never grows after the send
                    .background(theme.userBubble ?? Color.accentColor.opacity(0.22), in: RoundedRectangle(cornerRadius: 12))
                    .overlay { if let b = theme.border { RoundedRectangle(cornerRadius: 12).stroke(b, lineWidth: 1) } }
                    .overlay(alignment: .bottomTrailing) { ticks(m.tick, index: index) }   // outside the text's identifier: the tick is its own element
                    .overlay(alignment: .topLeading) { reactionBadge(m, index: index, by: "Claude").offset(x: -10, y: -12) }   // the AI's tapback (#1817)
                    .padding(.top, m.reaction == nil ? 0 : 10) }
        case .assistant:
            HStack(alignment: .top, spacing: 2) {
                Text(BubbleText.attributed(body: m.text, questions: false)).scaledFont(size: 17).padding(10).textSelection(.enabled)
                    .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))
                    .accessibilityIdentifier(id).accessibilityValue(m.role.rawValue)
                VStack(spacing: 0) { copyButton(m); speakButton(m, index: index) }
                Spacer(minLength: 20) }
        case .note where m.from != nil:
            // A note from the Mac: its time, who it is from, then the words (a QUESTION: line picked out).
            HStack(alignment: .top, spacing: 2) {
                VStack(alignment: .leading, spacing: 6) {
                    VStack(alignment: .leading, spacing: 6) {
                        if let r = m.replyTo { quoteStrip(r, index: index) }
                        let told = DetailsFold.note(m.text)   // to-do #2666: the proof folds under Details
                        if DataFold.hasData(told.shown) {
                            DataFoldedText(prefix: ClockText.hm(m.at.timeIntervalSince1970 * 1000) + NoteText.label(from: m.from), text: told.shown, questions: true)
                                .accessibilityIdentifier(id).accessibilityValue(m.role.rawValue)
                        } else {
                        Text(BubbleText.attributed(prefix: ClockText.hm(m.at.timeIntervalSince1970 * 1000) + NoteText.label(from: m.from),
                                                   body: told.shown, questions: true))
                            .scaledFont(size: 17)
                            // A note that takes reactions has no inline selection (#1814): a double-tap selected a word and opened
                            // the edit menu over the heart. Copy stays in the long-press menu and on the copy button.
                            .when(!(row.replyable && (m.noteId ?? 0) > 0)) { $0.textSelection(.enabled) }
                            .fixedSize(horizontal: false, vertical: true)   // under a two-line quote it was cut to "…" (#1779)
                            .accessibilityIdentifier(id).accessibilityValue(m.role.rawValue)
                        }
                        if !told.details.isEmpty {
                            DetailsFoldView(id: id + ".details") {
                                Text(BubbleText.attributed(body: told.details, questions: false)).font(.footnote).foregroundStyle(.secondary)
                                    .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                        .padding(10)
                        .background(theme.noteBubble ?? Color.clear, in: RoundedRectangle(cornerRadius: 12))
                        // #665/#666: no brown fill; as the web client's .askmsg.note, the page background with a thin grid-coloured border.
                        .overlay(RoundedRectangle(cornerRadius: 12).stroke(line, lineWidth: 1))
                        .overlay(alignment: .topTrailing) { reactionBadge(m, index: index, by: "You").offset(x: 10, y: -12) }   // his tapback (#1814)
                        .padding(.top, m.reaction == nil ? 0 : 10)
                    #if canImport(UIKit)
                    if let imgs = m.images, !imgs.isEmpty {   // the AI's pictures (#1442), under the words
                        NoteImageStrip(images: imgs, fetch: { [model] id in try await model.noteImageData(id) }, loaded: { imagesLoaded += 1 })
                    }
                    #endif
                }
                VStack(spacing: 0) { copyButton(m); speakButton(m, index: index) }
                Spacer(minLength: 20) }
        default:
            Text(m.text).font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(id).accessibilityValue(m.role.rawValue)
        }
    }

    /// A tapback's badge on a bubble's corner (#1814/#1817), iMessage style; nothing without one.
    @ViewBuilder private func reactionBadge(_ m: ChatMessage, index: Int, by who: String) -> some View {
        if let r = m.reaction {
            Text(r).font(.system(size: 15))
                .frame(minWidth: 28, minHeight: 28)
                .background(.regularMaterial, in: Circle())
                .overlay(Circle().stroke(line, lineWidth: 1))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(who) reacted \(Reaction.name(r))")
                .accessibilityValue(r)
                .accessibilityIdentifier(BridgeChatID.reaction(index))
        }
    }

    /// Reply (#1448) lives on the Worker tab only: its messages and notes have the bridge's ids.
    private var replyable: Bool { tab == .terminal && !model.deskMode }

    /// A quote's original may be above the drawn page: draw down to it first, then scroll once its row exists.
    private func revealThenScroll(to id: String) {
        let all = visibleMessages
        if let i = all.firstIndex(where: { $0.id == id }), i < logWindow.start(count: all.count) {
            logWindow.reveal(index: i, count: all.count)
            DispatchQueue.main.async { scrollTarget = id }
        } else {
            scrollTarget = id
        }
    }

    /// The quoted message on top of a reply; a tap scrolls to the original (when it is still in this chat).
    private func quoteStrip(_ r: ReplyRef, index: Int) -> some View {
        Button {
            if r.isAgent, let id = r.agent { model.agents.reveal(id) }   // #1842: the row it asked about
            else if r.isTodo { model.todos.reveal(r.id) }   // #1856
            else if let o = model.terminal.original(of: r) { revealThenScroll(to: o.id) } else { model.notice = "that message is no longer in this chat" }
        } label: {
            HStack(spacing: 6) {
                RoundedRectangle(cornerRadius: 1.5).fill(Color.accentColor).frame(width: 3)
                VStack(alignment: .leading, spacing: 1) {
                    Text(r.who).scaledFont(size: 13, weight: .semibold).foregroundStyle(Color.accentColor)
                    // Two lines of it (#1779): enough to tell which of three questions this answers.
                    Text(DataFold.quoteText(r.snippet)).scaledFont(size: 14).foregroundStyle(.secondary).lineLimit(2).multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 4).padding(.horizontal, 6)
            .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel((r.isAgent ? "About agent: " : r.isTodo ? "About to-do: " : r.isMine ? "Reply to you: " : "Reply to Claude: ") + DataFold.quoteText(r.snippet))
        .accessibilityHint(r.isAgent ? "Shows the agent" : r.isTodo ? "Shows the to-do" : "Shows the original message")
        .accessibilityIdentifier(BridgeChatID.quote(index))
    }

    /// Above the box while a reply is being written: who it answers, one line of it, and ✕.
    @ViewBuilder private var replyBar: some View {
        if replyable, let r = model.replyingTo {
            HStack(spacing: 8) {
                RoundedRectangle(cornerRadius: 1.5).fill(Color.accentColor).frame(width: 3)
                VStack(alignment: .leading, spacing: 1) {
                    Text(r.isAgent ? "Asking about an agent" : r.isTodo ? "Re: to-do #\(r.id)" : r.isMine ? "Replying to you" : "Replying to Claude").scaledFont(size: 14, weight: .semibold).foregroundStyle(Color.accentColor)
                    Text(DataFold.quoteText(r.snippet)).scaledFont(size: 14).foregroundStyle(.secondary).lineLimit(1)
                }
                Spacer(minLength: 0)
                Button { model.replyingTo = nil } label: {
                    Image(systemName: "xmark").font(.system(size: 17, weight: .semibold)).foregroundStyle(.secondary).frame(width: 44, height: 44)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(r.isAgent ? "Cancel the agent quote" : r.isTodo ? "Cancel the to-do reply" : "Cancel reply")
                .accessibilityIdentifier(BridgeChatID.replyCancel)
            }
            .frame(minHeight: 44)
            .padding(.leading, 12).padding(.trailing, 4).padding(.top, 6)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(BridgeChatID.replyBar)
        }
    }

    /// WhatsApp-style trailing ticks on the user's own message: one grey = sent, two grey = delivered, two in the accent = read
    /// (the host's theme accent, as the web's .asktick.read; system blue only when the host sets none).
    @ViewBuilder private func ticks(_ state: TickState?, index: Int) -> some View {
        if let state {
            Text(state == .sent ? "\u{2713}" : "\u{2713}\u{2713}").scaledFont(size: 12, weight: .semibold)
                .foregroundStyle(state == .read ? (theme.accent ?? Color.blue) : (theme.dim ?? Color.secondary))
                .padding(.trailing, 8).padding(.bottom, 3)
                .accessibilityLabel(state.label).accessibilityIdentifier(BridgeChatID.tick(index))
        }
    }

    /// 🔊 (#2006): reads Claude's message aloud in the device's own voice; tapped again (or on another message) it stops.
    private func speakButton(_ m: ChatMessage, index: Int) -> some View {
        let on = speaker.isSpeaking(m.id)
        return Button { speaker.toggle(id: m.id, text: m.text) } label: {
            Image(systemName: on ? "stop.circle" : "speaker.wave.2").font(.system(size: 16))
                .foregroundStyle(on ? AnyShapeStyle(Color.accentColor) : theme.dim.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.secondary))
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel(on ? "Stop speaking" : "Speak")
        .accessibilityIdentifier(BridgeChatID.readAloud(index))
        .accessibilityValue(on ? (speaker.silent ? "speaking, silent" : "speaking") : "")
    }

    private func copyButton(_ m: ChatMessage) -> some View {
        Button {
            CopyText.put(m.text)
            copiedId = m.id
            Task { try? await Task.sleep(nanoseconds: 1_500_000_000); if copiedId == m.id { copiedId = nil } }
        } label: {
            Image(systemName: copiedId == m.id ? "checkmark" : "doc.on.doc").font(.system(size: 16))
                .foregroundStyle(theme.dim.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.secondary)).frame(width: 44, height: 44)
        }
        .accessibilityLabel("Copy")
    }

    // MARK: input

    @ViewBuilder private var dictationNote: some View {
        let note: String? = switch dictation.state {
        case .denied: "Speech recognition is off. Turn it on in Settings."
        case .unavailable: "Speech recognition is not available right now."
        case .failed(let m): m
        default: nil
        }
        if let note { Text(note).font(.footnote).foregroundStyle(.secondary).padding(.horizontal, 12).padding(.top, 6)
            .frame(maxWidth: .infinity, alignment: .leading) }
        // The Mac's Whisper pass (#1869): a small mark while it works. When it did not answer, nothing is said (#723).
        if model.refiner.phase == .refining && !dictationSent {
            Label("refining\u{2026}", systemImage: "wand.and.stars").font(.footnote).foregroundStyle(.secondary)
                .padding(.horizontal, 12).padding(.top, 6).frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityIdentifier(BridgeChatID.dictationRefining)
        }
        ForEach(model.refiningSends) { r in
            Text("sending\u{2026} \u{201C}\(r.text)\u{201D}").font(.footnote).foregroundStyle(.secondary).lineLimit(3)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(8).background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 8))
                .padding(.horizontal, 10).padding(.top, 6)
                .accessibilityIdentifier(BridgeChatID.dictationSending)
        }
    }

    private var micButton: some View {
        let on = dictation.state == .listening
        return Button {
            if on { dictation.finish(); submitClip() }
            else if let a = dictationAudio {
                dictationBase = model.draft; dictationShown = model.draft; dictationSent = false
                dictation.words = DictationWords.list(host: model.host.dictationWords())
                // The Mac only where the host asked for it, never for the on-device model's chat (review change 9).
                let mac = model.host.dictationUsesMac && !model.onDeviceOnly && !model.localActive
                dictation.recordsClip = model.refiner.begin(allowed: mac)
                dictatedPart = DictatedPart(generation: model.refiner.generation, base: model.draft)
                dictation.start(audio: a)
            }
        } label: {
            if web {
                Label(on ? "Stop" : "Speak", systemImage: on ? "mic.fill" : "mic").scaledFont(size: 17, weight: .semibold, design: .monospaced).lineLimit(1).minimumScaleFactor(0.5).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                    .foregroundStyle(on ? Color.red : theme.text ?? Color.primary)
                    .symbolEffect(.pulse, isActive: on)
                    .webButtonFace(theme, line: line)
            } else {
                Image(systemName: on ? "mic.fill" : "mic").font(.system(size: 22))
                    .foregroundStyle(on ? Color.red : Color.accentColor)
                    .symbolEffect(.pulse, isActive: on)
                    .frame(width: 44, height: 44)
            }
        }
        .when(web) { $0.buttonStyle(.plain) }
        .accessibilityLabel(web ? (on ? "Stop" : "Speak") : (on ? "Stop dictation" : "Dictate"))
        .accessibilityIdentifier(BridgeChatID.speak)
    }

    /// Send stops the mic first, so it cannot keep filling the box with what was already sent (#395). While the Mac still works on
    /// the words (Send while listening, or soon after Stop) the message goes when its text lands or its wait runs out (#1869).
    /// `keepFocus`: a keyboard send (#1974) leaves the caret in the box for the next message, as Messages does on the Mac.
    private func sendNow(keepFocus: Bool = false) {
        if dictation.state == .listening { showDictation(ended: true); dictationSent = true; dictation.stop(); submitClip() }
        let r = model.refiner
        var sent = false
        if r.refining, let part = dictatedPart, part.untouched(model.draft), let wait = r.claim() {
            let base = part.base, fix = model.host.dictationFixUps
            sent = model.sendWhenRefined {
                guard let mac = await wait() else { return nil }
                let final = DictationText.merge(base: base, partial: DictationText.clean(mac.text, extra: fix))
                r.reportSent(final: final, engine: "mac", clip: mac.clip)
                return final
            }
        } else {
            if r.refining { r.cancel() }   // he edited the box since Stop: his words go as they are
            else if dictatedPart?.mac != nil, dictatedPart?.untouched(model.draft) == true { r.reportSent(final: model.draft, engine: "mac") }
            sent = model.send() != nil
        }
        if sent { dictationAudio?.dictationEnded(sent: true) }   // the host's song may come back (it paused for the mic)
        // Sent: the keys go away so the reply is readable (#1909); a tap on the box brings them back for the next message.
        if sent && !keepFocus { focused = false }
        // Your own message always lands in view (#1447): sending takes hold of the end again.
        follow.reset()
        pinToEnd += 1
    }

    /// The heard text into the draft: fix-ups while listening (#1320 plan), repeat removal too once the dictation has ended.
    /// Once the Mac's text is in, Apple's late results never overwrite it (`DictatedPart`).
    private func showDictation(ended: Bool? = nil) {
        guard !dictationSent else { return }
        let done = ended ?? (dictation.state != .listening)
        if done, model.draft != dictationShown { return }
        let fix = model.host.dictationFixUps
        let heard = done ? DictationText.clean(dictation.partial, extra: fix) : DictationText.fixUp(dictation.partial, extra: fix)
        var part = dictatedPart ?? DictatedPart(generation: -1, base: dictationBase)
        if let d = part.apple(heard, draft: model.draft, ended: done) { model.draft = d; dictationShown = d }
        dictatedPart = part
    }

    /// Stop or Send: the clip (if one was recorded) goes to the Mac.
    private func submitClip() {
        model.refiner.submit(clip: dictation.takeClip(), apple: dictation.partial, words: dictation.words, app: model.host.appId)
    }

    /// The Mac's words for dictation `gen` replace the dictated part, unless he edited the box since (his edit wins).
    private func macText(_ gen: Int, _ raw: String) {
        guard !dictationSent, var part = dictatedPart else { return }
        let clean = DictationText.clean(raw, extra: model.host.dictationFixUps)
        if let d = part.mac(clean, generation: gen, draft: model.draft) { model.draft = d; dictationShown = d }
        dictatedPart = part
    }

    /// The dictation was abandoned (tab change, panel closed, Paste): its clip is thrown away, never uploaded.
    private func abandonDictation() {
        let was = dictation.state == .listening
        dictation.stop()
        _ = dictation.takeClip()
        if was || model.refiner.refining { model.refiner.cancel() }
    }

    private var boxHeight: CGFloat { ComposerSize.height(tall: tallBox, panel: panelHeight) }

    private var expandButton: some View {
        Button { tallBox.toggle() } label: {
            Image(systemName: tallBox ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right")
                .scaledFont(size: 20).frame(width: 44, height: 44)
        }
        .accessibilityLabel(tallBox ? "Shrink the message box" : "Expand the message box")
    }

    /// While dictating, the draft shows read-only and follows the newest words (#379: the text field
    /// stopped at six lines and never scrolled, so the speaker could not see what was heard).
    private var liveDraft: some View {
        ScrollViewReader { proxy in
            ScrollView {
                Text(model.draft.isEmpty ? "Listening\u{2026}" : model.draft)
                    .scaledFont(size: 17)
                    .foregroundStyle(model.draft.isEmpty ? .secondary : .primary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 8).padding(.vertical, 7)
                Color.clear.frame(height: 1).id("draftEnd")
            }
            .frame(height: boxHeight)     // fixed while listening, full width, newest at the bottom
            .overlay(RoundedRectangle(cornerRadius: 6).stroke(Color.red.opacity(0.6), lineWidth: 1.5))
            .onChange(of: model.draft) { proxy.scrollTo("draftEnd", anchor: .bottom) }
            .onAppear { proxy.scrollTo("draftEnd", anchor: .bottom) }
        }
    }

    private func loadPicks() {
        let picks = photoPicks
        photoPicks = []
        guard !picks.isEmpty else { return }
        let s = shots
        Task {
            var datas: [Data] = []
            for p in picks { if let d = try? await p.loadTransferable(type: Data.self) { datas.append(d) } }
            if !datas.isEmpty { await s.add(datas) }
            if datas.count < picks.count { s.notice = "\u{1F4F7} couldn't load that picture" }
        }
    }

    private var attachMenu: some View {
        Menu {
            #if canImport(UIKit)
            Button { model.takeScreenshot() } label: { Label("Screenshot of \(model.host.appName)", systemImage: "camera.viewfinder") }
                .accessibilityIdentifier(BridgeChatID.attachScreenshot)
            if CameraShot.offered {
                Button { if model.wantsCamera() { showCamera = true } } label: { Label("Take Photo", systemImage: "camera") }
                    .accessibilityIdentifier(BridgeChatID.attachCamera)
            }
            #endif
            Button { showPhotos = true } label: { Label("Photo Library\u{2026}", systemImage: "photo") }
            Button { showFiles = true } label: { Label("Files", systemImage: "folder") }
        } label: {
            Image(systemName: "paperclip").font(.system(size: 22)).frame(width: 44, height: 44)
        }
        .accessibilityLabel("Attach a picture")
        .accessibilityIdentifier(BridgeChatID.attach)
        #if canImport(UIKit)
        .cameraCover(isPresented: $showCamera) { model.attachCameraShot($0) }
        #endif
    }

    /// The pending pictures: a thumbnail each, and one tap to drop them all.
    @ViewBuilder private var shotChip: some View {
        if !shots.shots.isEmpty || shots.uploading > 0 {
            HStack(spacing: 8) {
                ForEach(shots.shots) { s in
                    if let place = s.place {
                        VStack(spacing: 2) {
                            ShotThumb(data: s.thumbnail)
                            Text(place).font(.caption2).foregroundStyle(.secondary).lineLimit(1).frame(maxWidth: 88)
                        }
                        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isImage).accessibilityLabel("Screenshot of \(place), to send")
                    } else { ShotThumb(data: s.thumbnail) }
                }
                if shots.uploading > 0 { ProgressView().frame(width: 44, height: 44) }
                Spacer()
                Button { shots.clear(); model.saveDrafts() } label: { Image(systemName: "xmark.circle.fill").font(.system(size: 22)) }
                    .frame(width: 44, height: 44)
                    .accessibilityLabel("Remove attached pictures")
            }
            .padding(.horizontal, 12).padding(.top, 6)
        }
    }

    private var canSend: Bool {
        shots.uploading == 0 && !model.terminal.sending && model.localBlocked == nil
            && (!model.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !shots.shots.isEmpty)
    }

    /// The message box on its own full-width row (with the expand toggle), the buttons on the row below.
    private var inputBar: some View { web ? AnyView(webInputBar) : AnyView(classicInputBar) }

    /// The web's: the big box (with the attach button beside it), then Speak and Send (Paste too when the host shows it).
    private var webInputBar: some View {
        VStack(spacing: 8) {
            HStack(alignment: .top, spacing: 6) {
                if dictation.state == .listening { liveDraft } else { draftBox }
                if model.takesPictures { attachMenu }
            }
            HStack(spacing: 8) {
                if dictationAudio != nil { micButton }
                if model.host.showsPasteButton { if model.host.hostPaste { hostPasteButton } else { webPasteButton } }
                if tab == .ask && model.ask.busy {
                    webButton("Stop", fill: .red) { model.stop() }.accessibilityIdentifier(BridgeChatID.stop)
                } else {
                    // Grey and untappable while there is nothing to send, blue once there is (#1669). While the mic
                    // listens the words are not in the draft yet, so Send stays live then.
                    let ready = canSend || (dictation.state == .listening && shots.uploading == 0 && !model.terminal.sending && model.localBlocked == nil)
                    // Not ready = the style guide's Disabled: the theme's button fill and dim words (to-do #1347; was a flat grey).
                    webButton("Send", fill: ready ? (theme.accent ?? .accentColor) : (theme.button ?? Color(white: 0.32)),
                              text: ready ? .white : (theme.dim ?? .white)) { sendNow() }
                        .disabled(!ready)
                        .accessibilityIdentifier(BridgeChatID.send)
                }
            }
            .dynamicTypeSize(...ComposerSize.buttonCap)   // capped: at accessibility sizes Paste and Send ran off the panel
        }
        .padding(10)
    }

    /// The web's Paste. The system PasteButton (no "Allow Paste" prompt; the package never reads the pasteboard itself) keeps its own size,
    /// so the full-width button is drawn round it: only the control inside is the tap target.
    private var webPasteButton: some View {
        PasteButton(supportedContentTypes: model.takesPictures ? [.image, .plainText] : [.plainText]) { (items: [NSItemProvider]) in
            abandonDictation()   // the web's askMicOff: a pasted text is not followed by words the recognizer was still hearing
            Task { await model.paste(items) }
        }
        .labelStyle(.titleAndIcon)
        .buttonBorderShape(.roundedRectangle(radius: 8))
        .tint(theme.button ?? Color(white: 0.32))   // solid: iOS blanks a PasteButton whose colours are transparent (#1084 saw an empty box); a host's button colour must be opaque
        .scaledFont(size: 17, weight: .semibold, design: .monospaced)
        .accessibilityIdentifier(BridgeChatID.paste)
        .webButtonFace(theme, line: line)
    }

    /// The host's Paste (ChatHost.hostPaste, #1451): Speak's face and size, an icon and the word; the host reads the clipboard.
    private var hostPasteButton: some View {
        Button {
            abandonDictation()   // as the system Paste: no heard words after a pasted text
            let items = model.host.pasteboardItems()
            if items.isEmpty { model.notice = "Nothing to paste"; return }
            Task { await model.paste(items) }
        } label: {
            Label("Paste", systemImage: "doc.on.clipboard").scaledFont(size: 17, weight: .semibold, design: .monospaced).lineLimit(1).minimumScaleFactor(0.5).dynamicTypeSize(...DynamicTypeSize.xxxLarge)
                .foregroundStyle(theme.text ?? Color.primary)
                .webButtonFace(theme, line: line)
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Paste")
        .accessibilityIdentifier(BridgeChatID.paste)
    }

    /// A web-style filled button, the same height as Speak and Paste.
    private func webButton(_ title: String, fill: Color, text: Color = .white, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title).scaledFont(size: 17, weight: .semibold, design: .monospaced).foregroundStyle(text).lineLimit(1).minimumScaleFactor(0.5)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(fill, in: RoundedRectangle(cornerRadius: 8))
                .contentShape(RoundedRectangle(cornerRadius: 8))
        }
        .buttonStyle(.plain)
    }

    private var classicInputBar: some View {
        VStack(spacing: 8) {
            HStack(alignment: .top, spacing: 6) {
                if dictation.state == .listening { liveDraft } else { draftBox }
                expandButton
            }
            HStack(spacing: 10) {
                if dictationAudio != nil { micButton }
                if model.takesPictures { attachMenu }
                PasteButton(supportedContentTypes: model.takesPictures ? [.image, .plainText] : [.plainText]) { (items: [NSItemProvider]) in
                    Task { await model.paste(items) }
                }
                .labelStyle(.iconOnly)
                .buttonBorderShape(.circle)
                .frame(minWidth: 44, minHeight: 44)
                Spacer()
                if tab == .ask && model.ask.busy {
                    Button { model.stop() } label: { Label("Stop", systemImage: "stop.fill").scaledFont(size: 17, weight: .semibold).lineLimit(1).fixedSize() }
                        .buttonStyle(.borderedProminent).tint(.red)
                        .accessibilityIdentifier(BridgeChatID.stop)
                } else {
                    Button { sendNow() } label: {
                        Label("Send", systemImage: "arrow.up").scaledFont(size: 17, weight: .semibold).lineLimit(1).fixedSize()
                    }
                    .buttonStyle(.borderedProminent)
                    .disabled(!canSend)
                    .accessibilityIdentifier(BridgeChatID.send)
                }
            }
            .dynamicTypeSize(...ComposerSize.buttonCap)
        }
        .padding(10)
    }

    /// Four lines when empty, grows to ten and then scrolls; expanded it is a fixed tall scrolling box.
    private var draftBox: some View {
        // Axis .vertical: Return types a newline.
        let hint = model.host.placeholder(tab) ?? (model.singleAI ? AIText.placeholder : tab == .ask ? "Ask the Front Desk, or tell it what to do" : "Message to the Worker on the Mac")
        // The host's dim colour for the hint when it sets one (to-do #1347: the system placeholder grey was about 2.4:1 on a dark box).
        let field = TextField(text: Binding(get: { model.draft }, set: { model.draft = $0 }),
                              prompt: theme.dim.map { Text(hint).foregroundColor($0) }, axis: .vertical) { Text(hint) }
            .scaledFont(size: 17)
            .focused($focused)
            .accessibilityIdentifier(BridgeChatID.composer)
            #if canImport(UIKit)
            .background(ReturnKeyCommands(mode: model.host.keyboardSend, active: focused, send: { sendNow(keepFocus: true) }))
            #endif
        return Group {
            if tallBox && !web {
                ScrollView { field.lineLimit(1...).frame(maxWidth: .infinity, minHeight: boxHeight - 16, alignment: .topLeading) }
                    .frame(height: boxHeight)
            } else {
                field.lineLimit(ComposerSize.minLines(typeSize)...ComposerSize.maxLines)
            }
        }
        .padding(8)
        .background(theme.field.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.quaternary.opacity(0.5)), in: RoundedRectangle(cornerRadius: 8))
        .overlay { if let b = theme.border { RoundedRectangle(cornerRadius: 8).stroke(b, lineWidth: 1) } else { RoundedRectangle(cornerRadius: 8).stroke(.quaternary, lineWidth: 1) } }
    }
}

private extension View {
    /// Speak's and Paste's face: full width, 44 high, the theme's button fill (quaternary by default) and border.
    func webButtonFace(_ theme: BridgeChatTheme, line: Color) -> some View {
        frame(maxWidth: .infinity, minHeight: 44)
            .background(theme.button.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.quaternary.opacity(0.6)), in: RoundedRectangle(cornerRadius: 8))
            .overlay(RoundedRectangle(cornerRadius: 8).stroke(line, lineWidth: 1))
            .contentShape(RoundedRectangle(cornerRadius: 8))
    }
}

/// A pending picture's thumbnail; a restored or unreadable one shows the camera glyph alone.
struct ShotThumb: View {
    let data: Data?
    var body: some View {
        Group {
            if let image { image.resizable().scaledToFill() } else { Text("\u{1F4F7}").scaledFont(size: 22) }
        }
        .frame(width: 44, height: 44)
        .background(.quaternary)
        .clipShape(RoundedRectangle(cornerRadius: 6))
    }
    private var image: Image? {
        guard let data else { return nil }
        #if canImport(UIKit)
        return UIImage(data: data).map { Image(uiImage: $0) }
        #else
        return NSImage(data: data).map { Image(nsImage: $0) }
        #endif
    }
}

/// Where the chat log's end marker sits, in the log's own coordinates.
private struct ChatEndY: PreferenceKey {
    /// No marker reported (the lazy log dropped it off screen) = far from the end. 0 here read as "at the end"
    /// and hid "Latest" for good (#449).
    static let defaultValue: CGFloat = .infinity
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

private var scrollGeometryAvailable: Bool { if #available(iOS 18, macOS 15, *) { return true } else { return false } }

/// iOS 18+: who is scrolling (the scroll phase) and the scroll view's own geometry. Only his drag or fling moving up lets
/// go of the end; any change of the content's or the container's size (a note, a picture, the keyboard) while holding on
/// asks for the end again. iOS 17 has no phase: a drag pulling older messages down lets go instead.
private struct FollowReader: ViewModifier {
    @Binding var follow: ChatFollow
    var toEnd: () -> Void
    private struct Geo: Equatable { var y: Double; var end: Bool; var content: CGFloat; var container: CGFloat }
    func body(content: Content) -> some View {
        if #available(iOS 18, macOS 15, *) {
            content
                .onScrollPhaseChange { _, p in
                    if follow.phase(user: p == .interacting || p == .tracking || p == .decelerating) { toEnd() }
                }
                .onScrollGeometryChange(for: Geo.self) { g in
                    Geo(y: g.contentOffset.y, end: g.contentOffset.y + g.containerSize.height >= g.contentSize.height + g.contentInsets.bottom - 30,
                        content: g.contentSize.height, container: g.containerSize.height)
                } action: { old, new in
                    follow.scrolled(fromY: old.y, toY: new.y, atEnd: new.end)
                    if (old.content != new.content || old.container != new.container) && follow.shouldFollow() { toEnd() }
                }
        } else {
            content.simultaneousGesture(DragGesture(minimumDistance: 10).onChanged { v in follow.dragged(downBy: v.translation.height) })
        }
    }
}

private extension View {
    /// Applies `f` only when `on`: the `.classic` window keeps its original modifiers exactly.
    @ViewBuilder func when<V: View>(_ on: Bool, _ f: (Self) -> V) -> some View { if on { f(self) } else { self } }
}

/// Reply on a chat bubble (#1448): swipe it right (the bubble follows the finger, a reply arrow shows) or long-press → Reply / Copy.
/// Simultaneous, so the log still scrolls; only a mostly-sideways drag counts. `flash` lights the bubble a quote jumped to.
private struct ReplyGestures: ViewModifier {
    let enabled: Bool
    let flash: Bool
    let reply: () -> Void
    let copy: () -> Void
    /// A note's tapbacks (#1814): nil on anything that can't take one. Double-tap = ❤️; long-press puts the bar above Reply / Copy.
    var react: ((String) -> Void)? = nil
    /// His tapback on this note now (#2004): the Mac's menu checks it.
    var current: String? = nil
    /// Claude's messages (#2006): "Speak" / "Stop speaking" in the menu (the Mac's way to the 🔊 button).
    var speak: (() -> Void)? = nil
    var speaking = false
    @GestureState private var dx: CGFloat = 0
    private static let trigger: CGFloat = 60

    @ViewBuilder func body(content: Content) -> some View {
        if enabled {
            content
                .background(RoundedRectangle(cornerRadius: 12).fill(Color.accentColor.opacity(flash ? 0.18 : 0)).animation(.easeOut(duration: 0.3), value: flash))
                .offset(x: dx)
                .overlay(alignment: .leading) {
                    if dx > 6 {
                        Image(systemName: "arrowshape.turn.up.left.fill").font(.system(size: 18)).foregroundStyle(.secondary)
                            .opacity(min(1, dx / Self.trigger)).offset(x: dx - 30).accessibilityHidden(true)
                    }
                }
                .simultaneousGesture(
                    DragGesture(minimumDistance: 20)
                        .updating($dx) { v, s, _ in
                            let w = v.translation.width
                            if w > 0 && abs(v.translation.height) < w { s = min(w, Self.trigger + 20) }
                        }
                        .onEnded { v in
                            if v.translation.width >= Self.trigger && abs(v.translation.height) < 40 { reply() }
                        })
                .animation(.interactiveSpring(), value: dx)
                .when(react != nil) { $0.simultaneousGesture(TapGesture(count: 2).onEnded { react?(Reaction.heart) }) }
                .contextMenu {
                    if let react, Reaction.listsInMenu {
                        // The Mac (#2004): its menu shows the palette's text-only buttons as an empty row, so plain rows,
                        // a checkmark on his current tapback (choosing it again takes it off, as on the bar).
                        ForEach(Reaction.all, id: \.self) { e in
                            Toggle(Reaction.menuTitle(e), isOn: Binding(get: { current == e }, set: { _ in react(e) }))
                        }
                        Divider()
                    } else if let react {
                        ControlGroup {
                            ForEach(Reaction.all, id: \.self) { e in
                                Button { react(e) } label: { Text(e) }.accessibilityLabel(Reaction.name(e))
                            }
                        }
                        .controlGroupStyle(.palette)
                    }
                    Button(action: reply) { Label("Reply", systemImage: "arrowshape.turn.up.left") }
                    Button(action: copy) { Label("Copy", systemImage: "doc.on.doc") }
                    if let speak {
                        Button(action: speak) { Label(speaking ? "Stop speaking" : "Speak", systemImage: speaking ? "stop.circle" : "speaker.wave.2") }
                    }
                }
                .accessibilityAction(named: "Reply", reply)
                .accessibilityActions {
                    if let react { ForEach(Reaction.all, id: \.self) { e in Button("React \(Reaction.name(e))") { react(e) } } }
                }
        } else {
            content
        }
    }
}
