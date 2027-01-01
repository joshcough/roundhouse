import SwiftUI

/// The camera button in the package's own look (Secondary, the Night palette, 44 pt). An app whose bar has its own buttons
/// passes their style.
public struct CaptureButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body).foregroundStyle(Night.text)
            .padding(.horizontal, 10).frame(minWidth: 44, minHeight: 44)
            .background(Night.panel2, in: RoundedRectangle(cornerRadius: Night.radius))
            .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(Night.grid, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(RoundedRectangle(cornerRadius: Night.radius))
    }
}

/// The camera button with a label and a style of the app's own: `CaptureTap(model: ai) { Image(systemName: CaptureWords.symbol) }
/// .buttonStyle(.bordered)`, for a bar of system buttons. What it does, and when it is there: `CaptureButton`.
public struct CaptureTap<Label: View>: View {
    private let model: AIWindowModel
    private let id: String
    private let always: Bool
    private let label: Label
    @Environment(\.dynamicTypeSize) private var size

    public init(model: AIWindowModel, id: String = BridgeChatID.capture, always: Bool = true, @ViewBuilder label: () -> Label) {
        self.model = model; self.id = id; self.always = always; self.label = label()
    }

    public var body: some View {
        #if canImport(UIKit)
        if model.captureOffered || (always && model.capturePossible) {
            Button {
                if model.captureLacksMac { model.capture.openWithoutMac(); return }
                // a moment for the button to come up again: the picture is the screen as it was, without a pressed button
                Task { try? await Task.sleep(for: .milliseconds(120)); model.capture.take(text: size) }
            } label: { label }
            .disabled(!model.capture.canTake)
            .help(CaptureWords.button)
            .accessibilityLabel(CaptureWords.button)
            .accessibilityIdentifier(id)
        }
        #endif
    }
}

/// One tap: a picture of this screen and the sheet to send it. With no Mac connected there is no button, or with `always` a tap
/// says what is missing and leads to the app's AI settings; an app whose chat is never Claude's on a Mac has no button either way. `says`: the word "Screenshot" beside the icon, where the bar has room for it.
public struct CaptureButton<Style: ButtonStyle>: View {
    private let model: AIWindowModel
    private let says: Bool
    private let style: Style
    private let id: String
    private let always: Bool

    /// `id`: its accessibility id, for a second button on the same screen (a full-screen sheet's own).
    public init(model: AIWindowModel, says: Bool = false, style: Style, id: String = BridgeChatID.capture, always: Bool = false) {
        self.model = model; self.says = says; self.style = style; self.id = id; self.always = always
    }

    public var body: some View {
        CaptureTap(model: model, id: id, always: always) {
            HStack(spacing: 6) {
                Image(systemName: CaptureWords.symbol)
                if says { Text(CaptureWords.short).lineLimit(1).fixedSize() }
            }
        }
        .buttonStyle(style)
    }
}

public extension CaptureButton where Style == CaptureButtonStyle {
    init(model: AIWindowModel, says: Bool = false, id: String = BridgeChatID.capture, always: Bool = false) {
        self.init(model: model, says: says, style: CaptureButtonStyle(), id: id, always: always)
    }
}

public extension View {
    /// The sheet `CaptureButton` opens: once, on the app's root view (and inside a sheet that has a button of its own).
    /// `openChat` shows the app's chat with Claude; nil: no "Open chat" after a send. A screenshot that joined the message he is
    /// writing has a line here instead, under the content, where the chat is not in front of him.
    /// `dictation` and `dictationEngine`: what the app gives `AIWindow`, for Speak beside the note (to-do #3292). They have no
    /// default: an app that left them out had a sheet without Speak and nothing said so (to-do #3770). An app that has no
    /// microphone says nil.
    /// `active`: false while a sheet of the app covers this view and has a `captureSheet` of its own (the chat as a sheet on a narrow
    /// screen, under which the button is still in reach): iOS shows one sheet from a view at a time.
    func captureSheet(model: AIWindowModel, dictation: DictationAudio?, dictationEngine: (() -> Dictation)?, active: Bool = true, openChat: (() -> Void)? = nil) -> some View {
        modifier(CaptureSheetHost(capture: model.capture, active: active, settings: model.host.openAccounts ?? model.host.serverSettings, openChat: openChat))
            .onAppear { model.captureListens(dictation, engine: dictationEngine) }
    }
}

private struct CaptureSheetHost: ViewModifier {
    let capture: CaptureToChat
    let active: Bool
    let settings: (() -> Void)?
    let openChat: (() -> Void)?
    /// What opens once the sheet is gone: a page opened while it still slides away would not come up.
    @State private var next: (() -> Void)?
    func body(content: Content) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if active, let j = capture.join, j.shown { CaptureJoinLine(capture: capture, join: j, openChat: openChat) }
            }
            .onChange(of: capture.join?.phase) { _, now in
                if case .adding = now { return }   // said once it is there
                if active, let j = capture.join { AccessibilityNotification.Announcement(j.words).post() }
            }
            .sheet(isPresented: Binding(get: { active && capture.isOpen }, set: { if !$0 { capture.close() } }), onDismiss: { let go = next; next = nil; go?() }) {
                CaptureSheets(capture: capture, settings: settings.map { go in { next = go; capture.close() } }, openChat: openChat.map { go in { next = go } })
            }
    }
}

/// Which of the two sheets came up, kept while it slides away.
private struct CaptureSheets: View {
    let capture: CaptureToChat
    let settings: (() -> Void)?
    let openChat: (() -> Void)?
    @State private var noMac: Bool
    init(capture: CaptureToChat, settings: (() -> Void)?, openChat: (() -> Void)?) {
        self.capture = capture; self.settings = settings; self.openChat = openChat
        _noMac = State(initialValue: capture.lacksMac)
    }
    var body: some View {
        if noMac { CaptureNoMac(close: { capture.close() }, settings: settings) } else { CaptureSheet(capture: capture, openChat: openChat) }
    }
}

/// What became of a screenshot that joins the message: the board's line (Component.Board shotSaidLine).
struct CaptureJoinLine: View {
    let capture: CaptureToChat
    let join: CaptureToChat.Join
    let openChat: (() -> Void)?

    private var bad: Bool { if case .failed = join.phase { return true }; return false }
    private var again: Bool { if case .failed(_, again: true) = join.phase { return true }; return false }

    var body: some View {
        VStack(spacing: 0) {
            Night.grid.frame(height: 1)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { words.fixedSize(); Spacer(minLength: 8); acts }
                VStack(alignment: .leading, spacing: 8) {
                    words.fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) { acts }
                        VStack(alignment: .trailing, spacing: 8) { acts }
                    }
                    .frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .padding(.horizontal, 16).padding(.vertical, 8)
        }
        .background(Night.panel.ignoresSafeArea(edges: .bottom))
        .accessibilityElement(children: .contain).accessibilityIdentifier(BridgeChatID.captureJoined)
        .bridgeChatTextSize()
    }

    private var words: some View {
        HStack(spacing: 8) {
            if bad { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.bad).accessibilityHidden(true) }
            else if join.phase == .adding { ProgressView().tint(Night.text) }
            Text(join.words).font(.body).foregroundStyle(Night.text)
        }
    }

    @ViewBuilder private var acts: some View {
        if again {
            Button("Discard") { capture.undoJoin() }.buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.captureJoinDrop)
            Button("Try again") { capture.retryJoin() }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(BridgeChatID.captureJoinAgain)
        } else {
            if capture.canUndoJoin {
                Button("Undo") {
                    capture.undoJoin()
                    AccessibilityNotification.Announcement(CaptureWords.removed).post()
                }.buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.captureUndo)
            }
            if let openChat, !join.seen, join.phase != .adding {
                Button("Open chat") { openChat() }.buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.captureJoinChat)
            }
        }
    }
}

/// The camera button was tapped and no Mac is connected: what is missing, and the way to the settings that end it.
struct CaptureNoMac: View {
    let close: () -> Void
    let settings: (() -> Void)?
    @State private var height = 220.0

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                Text(CaptureWords.title).font(.headline).foregroundStyle(Night.text).accessibilityAddTraits(.isHeader)
                Text(CaptureWords.noMac).font(.body).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(BridgeChatID.captureNoMac)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { Spacer(minLength: 0); acts }
                    VStack(alignment: .trailing, spacing: 8) { acts }.frame(maxWidth: .infinity, alignment: .trailing)
                }
            }
            .padding(16).padding(.top, 8).frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: Double.self, of: { $0.size.height }) { height = $0 }
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Night.panel)
        .preferredColorScheme(.dark)
        .presentationDetents([.height(height)])
        .presentationBackground(Night.panel)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(BridgeChatID.captureSheet)
        .bridgeChatTextSize()
    }

    @ViewBuilder private var acts: some View {
        Button("Close", action: close).buttonStyle(NightButton()).keyboardShortcut(.cancelAction).accessibilityIdentifier(BridgeChatID.captureCancel)
        if let settings {
            Button(CaptureWords.connect, action: settings).buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(BridgeChatID.captureConnect)
        }
    }
}

struct CaptureSheet: View {
    let capture: CaptureToChat
    let openChat: (() -> Void)?
    @State private var full = false
    /// The last picture shown: it stays while the sheet slides away.
    @State private var kept: CaptureToChat.Shot?
    @FocusState private var noting: Bool
    /// The height over the buttons: with the keyboard up the picture gives way, so that the note is whole.
    @State private var room = 600.0
    @Environment(\.dynamicTypeSize) private var size
    @Environment(\.scenePhase) private var scenePhase

    private var speech: DictationBox? { capture.speech.flatMap { $0.offered ? $0 : nil } }
    private var listening: Bool { speech?.listening == true }
    private var shot: CaptureToChat.Shot? { capture.shot ?? kept }
    /// Room for a bigger note under the whole picture.
    private var tall: Bool { room >= 556 && !size.isAccessibilitySize }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(CaptureWords.title).font(.headline).foregroundStyle(Night.text).accessibilityAddTraits(.isHeader)
                    if let shot { facts(shot) }
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize)
            .onGeometryChange(for: Double.self, of: { $0.size.height }) { room = $0 }
            Night.grid.frame(height: 1)
            VStack(alignment: .leading, spacing: 12) {
                status
                buttons
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Night.panel)
        .preferredColorScheme(.dark)
        .presentationDetents([.large])
        .presentationBackground(Night.panel)
        .interactiveDismissDisabled(capture.busy || listening || !capture.note.isEmpty || failed != nil)   // a note is never lost to a swipe
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(BridgeChatID.captureSheet)
        .bridgeChatTextSize()
        .onAppear { kept = capture.shot }
        .onChange(of: speech?.engine.partial) { speech?.show() }
        .onChange(of: speech?.engine.state) { if !listening { speech?.show() }; NoteSpeaker.shared.dictation(listening: listening) }
        .onChange(of: scenePhase) { _, p in if p == .background, listening { speech?.stop() } }   // the microphone never runs behind his back
        .onChange(of: capture.phase) { _, p in
            if case .failed(let why) = p { AccessibilityNotification.Announcement(CaptureWords.notSent(why)).post() }
            if p == .sent { AccessibilityNotification.Announcement(CaptureWords.sent).post() }
        }
    }

    @ViewBuilder private func facts(_ s: CaptureToChat.Shot) -> some View {
        if let p = s.picture {
            Button { full = true } label: {
                CapturePicture(data: p.data).frame(maxWidth: .infinity, maxHeight: min(340, max(72, room - 172)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("The screenshot: open full screen").accessibilityIdentifier(BridgeChatID.capturePicture)
            #if os(iOS)
            .fullScreenCover(isPresented: $full) { CaptureFull(data: p.data) { full = false } }
            #endif
            Text(CaptureWords.from(s.place)).font(.footnote).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.captureFrom)
            if p.covered {
                Label(CaptureWords.covered, systemImage: "eye.slash").font(.footnote).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(BridgeChatID.captureCovered)
            }
            if listening { liveNote } else {
            TextField("", text: Binding(get: { capture.note }, set: { capture.note = $0 }),
                      prompt: Text(speech?.starting == true ? "Getting the microphone ready\u{2026}" : CaptureWords.note).foregroundStyle(Night.dim), axis: .vertical)
                .lineLimit((tall ? 4 : 2)...6).font(.body).foregroundStyle(capture.phase == .sent ? Night.dim : Night.text).tint(Night.accentText).focused($noting)
                .padding(10).frame(minHeight: 44)
                .background(Night.bg, in: RoundedRectangle(cornerRadius: Night.radius))
                .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(noting ? Night.accent : Night.grid, lineWidth: 1))
                .disabled(capture.busy || capture.phase == .sent)
                .accessibilityLabel(CaptureWords.note).accessibilityIdentifier(BridgeChatID.captureNote)
            }
        } else {
            Text(CaptureWords.noPicture).font(.body).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
        }
    }

    /// While it listens the note is the microphone's: read only, its newest words in view (as AIWindow's liveDraft).
    private var liveNote: some View {
        ScrollViewReader { proxy in
            ScrollView {
                Text(capture.note.isEmpty ? "Listening\u{2026} speak now" : capture.note).font(.body)
                    .foregroundStyle(capture.note.isEmpty ? Night.dim : Night.text).frame(maxWidth: .infinity, alignment: .leading).padding(10)
                    .accessibilityIdentifier(BridgeChatID.captureNote)
                Color.clear.frame(height: 1).id("noteEnd")
            }
            .frame(height: tall ? 140 : 88)
            .background(Night.bg, in: RoundedRectangle(cornerRadius: Night.radius))
            .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(Night.accent, lineWidth: 1))
            .onChange(of: capture.note) { proxy.scrollTo("noteEnd", anchor: .bottom) }
            .onAppear { proxy.scrollTo("noteEnd", anchor: .bottom) }
        }
    }

    /// The message box's Speak in this sheet's look; "Wait…" until sound is really kept.
    private func speakButton(_ s: DictationBox) -> some View {
        Button { noting = false; s.toggle() } label: {
            Label(s.listening ? "Stop" : s.starting ? "Wait\u{2026}" : "Speak", systemImage: s.listening ? "mic.fill" : "mic")
                .lineLimit(1).fixedSize().frame(minWidth: 96, maxWidth: 220)
        }
        .buttonStyle(NightButton())
        .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(s.listening ? Night.accent : .clear, lineWidth: 1))
        .disabled(s.starting || s.settling || capture.busy)
        .accessibilityIdentifier(BridgeChatID.captureSpeak)
    }

    /// Why it does not listen, what may be missing, or that the last words are still being settled.
    private var speechLine: String? {
        guard let s = speech, capture.phase != .sent else { return nil }
        return s.refusal ?? (s.engine.missed.isEmpty ? nil : s.engine.missed) ?? (s.refining || s.engine.finishing ? "refining\u{2026}" : nil)
    }

    private var failed: String? { if case .failed(let why) = capture.phase { return why }; return nil }

    @ViewBuilder private var status: some View {
        if let l = speechLine {
            Text(l).font(.footnote).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(BridgeChatID.captureSpeakNote)
        }
        if capture.leaving {
            Text(CaptureWords.leaving).font(.body).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(BridgeChatID.captureLeaving)
        }
        if let why = failed { line(CaptureWords.notSent(why), "exclamationmark.triangle.fill", Night.bad) }
        else if capture.phase == .sent { line(CaptureWords.sent, "checkmark.circle.fill", Night.ok) }
        else if capture.busy {
            HStack(spacing: 8) { ProgressView().tint(Night.text); Text("Sending the screenshot\u{2026}") }
                .font(.body).foregroundStyle(Night.text).accessibilityElement(children: .combine).accessibilityIdentifier(BridgeChatID.captureStatus)
        }
    }
    private func line(_ words: String, _ symbol: String, _ tint: Color) -> some View {
        Label { Text(words).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: symbol).foregroundStyle(tint) }
            .font(.body).foregroundStyle(Night.text).accessibilityElement(children: .combine).accessibilityIdentifier(BridgeChatID.captureStatus)
    }

    private var buttons: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { Spacer(minLength: 0); acts }
            VStack(alignment: .trailing, spacing: 8) { acts }.frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
    @ViewBuilder private var acts: some View {
        if capture.phase == .sent {
            if let openChat {
                Button("Open chat") { capture.close(); openChat() }.buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.captureOpenChat)
            }
            Button("Done") { capture.close() }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(BridgeChatID.captureDone)
        } else if capture.leaving {
            Button("Keep it") { capture.keepNote() }.buttonStyle(NightButton()).keyboardShortcut(.cancelAction).accessibilityIdentifier(BridgeChatID.captureKeep)
            Button("Throw it away") { capture.close() }.buttonStyle(NightButton(kind: .destructive)).accessibilityIdentifier(BridgeChatID.captureThrow)
        } else {
            Button("Cancel") { capture.askToClose() }.buttonStyle(NightButton()).disabled(capture.phase == .sending)
                .keyboardShortcut(.cancelAction).accessibilityIdentifier(BridgeChatID.captureCancel)
            if let speech { speakButton(speech) }
            Button(failed == nil ? "Send" : "Try again") { noting = false; capture.send() }.buttonStyle(NightButton(kind: .primary)).disabled(!capture.canSend)
                .keyboardShortcut(.return, modifiers: .command).accessibilityIdentifier(BridgeChatID.captureSend)
        }
    }
}

/// The picture, whole, with a hairline round it.
private struct CapturePicture: View {
    let data: Data
    var body: some View {
        if let i = Self.image(data) {
            i.resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Night.grid, lineWidth: 1))
        }
    }
    static func image(_ d: Data) -> Image? {
        #if canImport(UIKit)
        return UIImage(data: d).map { Image(uiImage: $0) }
        #else
        return NSImage(data: d).map { Image(nsImage: $0) }
        #endif
    }
}

#if os(iOS)
private struct CaptureFull: View {
    let data: Data
    let done: () -> Void
    var body: some View {
        VStack(spacing: 8) {
            HStack { Spacer(); Button("Done", action: done).buttonStyle(NightButton()).keyboardShortcut(.cancelAction).accessibilityIdentifier(BridgeChatID.captureFullDone) }
            CapturePicture(data: data).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(16).background(Night.bg.ignoresSafeArea()).preferredColorScheme(.dark)
    }
}
#endif
