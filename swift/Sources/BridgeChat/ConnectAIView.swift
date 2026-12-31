import Foundation
import Observation
import SwiftUI

/// The result line under "Test and save": always words and a symbol, never colour alone.
public enum ConnectResult: String, Sendable, Equatable {
    /// Nothing tested yet (no line).
    case none
    /// "Testing…"
    case testing
    /// "Works. Connected to <Company>, using <model>."
    case works
    /// The company's words for the failure ("<Company> refused that key. …"), or why nothing was tested.
    case failed
    /// "Key removed from this device."
    case removed

    /// The line's symbol: an hourglass while testing, a warning on a failure, a check otherwise.
    public var symbol: String {
        switch self {
        case .testing: return "hourglass"
        case .failed: return "exclamationmark.triangle.fill"
        default: return "checkmark.circle.fill"
        }
    }
}

/// The states a snapshot or a screenshot puts the sheet in (`ConnectAIModel.preview`), with no storage and no network.
public enum ConnectAIPreview: String, CaseIterable, Sendable {
    /// The three ways in; nothing set up.
    case choices
    /// The three ways in, a key connected.
    case choicesConnected
    /// The paste page, no company picked.
    case pasteEmpty
    /// The paste page, a company picked, no key yet.
    case pastePicked
    case testing
    case works
    case failed
    /// The paste page of a connected key: "Connected to <Company>" and Remove key.
    case connected
    /// Remove key tapped once: the question.
    case removeQuestion
}

/// What the Connect sheet does, apart from the view so a test can drive it with a fake company.
@MainActor @Observable
public final class ConnectAIModel {
    public var provider: AIProvider?
    /// The pasted key while it is typed; emptied the moment it is saved.
    public var key = ""
    /// The result line's words; `result` says which kind.
    public private(set) var status = ""
    public private(set) var result: ConnectResult = .none
    public var ok: Bool { result == .works }
    public var testing: Bool { result == .testing }
    /// The company in use now (a saved key, in use).
    public private(set) var connected: AIProvider?
    /// The saved company with a key, in use or not (read once per change, not at every draw).
    public private(set) var saved: AIProvider?
    /// Remove key was tapped once: the question is up.
    public private(set) var confirmingRemove = false
    /// The sheet opens on the paste page (a preview of a paste-page state).
    public private(set) var opensOnPaste = false
    @ObservationIgnored let transport: ChatTransport?

    /// `transport`: a fake company for tests (nil: the network).
    public init(transport: ChatTransport? = nil) {
        self.transport = transport
        connected = AIConnect.companyConnected
        saved = AIConnect.saved
        provider = saved   // a saved company is picked; on first open none is
    }

    /// A model in one of the sheet's states, for a snapshot test or a screenshot: nothing is read or written (no Keychain,
    /// no UserDefaults) and nothing is sent. `provider` is the company shown; `model` the one a pass names.
    public static func preview(_ state: ConnectAIPreview, provider: AIProvider = .openai, model: String = "gpt-5-mini") -> ConnectAIModel {
        let m = ConnectAIModel(storage: false)
        m.opensOnPaste = state != .choices && state != .choicesConnected
        switch state {
        case .choices, .pasteEmpty: break
        case .choicesConnected: m.provider = provider; m.saved = provider; m.connected = provider
        case .pastePicked: m.provider = provider
        case .testing: m.provider = provider; m.key = "sk-test-not-real"; m.set(.testing, Self.testingWords)
        case .works: m.provider = provider; m.saved = provider; m.connected = provider; m.set(.works, Self.worksWords(provider, model))
        case .failed: m.provider = provider; m.key = "sk-test-not-real"; m.fail(.companySays(provider, .http(401, nil)))
        case .connected: m.provider = provider; m.saved = provider; m.connected = provider
        case .removeQuestion: m.provider = provider; m.saved = provider; m.connected = provider; m.confirmingRemove = true
        }
        return m
    }
    private init(storage: Bool) { transport = nil }

    public static let testingWords = "Testing\u{2026}"
    public static func worksWords(_ p: AIProvider, _ model: String) -> String { "Works. Connected to \(p.name), using \(model)." }
    public static let removedWords = "Key removed from this device."
    /// The connected state's line.
    public var connectedLine: String? { connected.map { "Connected to \($0.name)" } }
    /// The "Connected to <Company>" card with Remove key: not while a pass line says it (it shows when the sheet is reopened).
    public var showsConnectedCard: Bool { connected != nil && result != .works }

    private func set(_ r: ConnectResult, _ words: String) { result = r; status = words }
    private func fail(_ e: SetUpError) { set(.failed, e.words) }

    /// The saved key belongs to the company picked now.
    public var hasSavedKey: Bool { provider != nil && saved == provider }

    /// Test and save can act: a company picked and a key pasted (or that company's key already saved), and no test
    /// running. Otherwise the button is drawn Disabled, with `testNeeds` under it.
    public var canTest: Bool { !testing && testNeeds == nil }
    /// What Test and save still needs, in words, or nil when it can act (or a test is running).
    public var testNeeds: String? {
        if testing { return nil }
        let typed = !key.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        switch (provider != nil, typed || hasSavedKey) {
        case (false, false): return "Pick the company and paste the key first."
        case (false, true): return "Pick the company first."
        case (true, false): return "Paste the key first."
        case (true, true): return nil
        }
    }

    /// Step 2's heading: always shown, as on the web; it names the company once one is picked (its buttons show only then).
    public var stepTwo: String { "2. Get a key at \(provider?.name ?? "the company") and copy it" }

    /// Test and save: asks the company for its models with the pasted key (or the saved one), picks one, and only then saves
    /// the key and uses it. One line either way; a refused key is never saved.
    public func test() async {
        guard let p = provider else { fail(.noCompany); return }
        let typed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let k = typed.isEmpty ? (saved == p ? AIConnect.currentKey : nil) : typed
        guard let k, !k.isEmpty else { fail(.noKey); return }
        set(.testing, Self.testingWords)
        let cfg = AIConnect.config(for: p, key: k, model: "", base: nil)
        let client = transport.map { BridgeClient(config: cfg, transport: $0) } ?? BridgeClient(config: cfg)
        do {
            let ids = try await client.models()
            let pick = p.pick(ids, saved: saved == p ? AIConnect.model : nil)
            guard !pick.isEmpty else { fail(.noModels(p)); return }
            do { try AIConnect.save(p, key: k, model: pick) }
            catch { fail(.notSaved(error)); return }
            key = ""   // never kept in the view once it is in the Keychain
            connected = p; saved = p
            set(.works, Self.worksWords(p, pick))
        } catch let e as BridgeError {
            fail(.companySays(p, e))
        } catch {
            fail(.companySays(p, .unreachable))
        }
    }

    /// Remove key, first tap: the question (Cancel / Remove key).
    public func askRemove() { confirmingRemove = true }
    public func cancelRemove() { confirmingRemove = false }
    /// The question's "Remove key".
    public func remove() {
        confirmingRemove = false
        do { try AIConnect.disconnect() } catch { fail(.notRemoved(error)); return }
        connected = nil; saved = nil; key = ""
        set(.removed, Self.removedWords)
    }

    /// "This device" (or another server): the key is kept but not used.
    public func useThisDevice() {
        AIConnect.setInUse(false)
        connected = nil
        set(.none, "")
    }
    /// Use the saved key again.
    public func useKey() {
        AIConnect.setInUse(true)
        connected = AIConnect.companyConnected
    }
}

/// The style guide's Night palette (nr style guide tokens.json), written out here because BridgeChat imports no app theme.
/// Only the Connect sheet uses it; elsewhere BridgeChat follows the host's tint.
enum Night {
    static func hex(_ v: UInt32) -> Color { Color(red: Double(v >> 16 & 0xFF) / 255, green: Double(v >> 8 & 0xFF) / 255, blue: Double(v & 0xFF) / 255) }
    static let bg = hex(0x0D1120)
    static let panel = hex(0x161C30)
    static let panel2 = hex(0x1C2340)
    static let grid = hex(0x242C48)
    static let text = hex(0xC7D0E8)
    /// Secondary text: the lifted dim (#929CC2) that passes 4.5:1 on bg; the token's #6B77A0 does not.
    static let dim = hex(0x929CC2)
    static let accent = hex(0x5B78E8)
    /// The accent as text on bg (contrast).
    static let accentText = hex(0x7D95F0)
    /// The Destructive button's fill ("bad-fill"): white text on it is 5.2:1.
    static let badFill = hex(0xC23B48)
    /// Status colours for symbols (the words carry the meaning): ok for a pass, bad for a failure.
    static let ok = hex(0x5BC48A)
    static let bad = hex(0xE0606A)
    static let warn = hex(0xE89A4B)
    static let radius: CGFloat = 10

    /// The result symbol's tint, as the web does: ok for a pass, bad for a failure, text while testing.
    static func tint(for r: ConnectResult) -> Color {
        switch r {
        case .works, .removed: return ok
        case .failed: return bad
        case .testing, .none: return text
        }
    }
}

/// The style guide's three buttons: one shape (radius-md, 8 / 14 padding, 44pt), Primary accent, Secondary panel2 with a grid
/// border, Destructive bad-fill; disabled = panel2 and dim text, shown, never hidden.
struct NightButton: ButtonStyle {
    enum Kind { case primary, secondary, destructive }
    var kind: Kind = .secondary
    var fullWidth = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        let fill: Color = !enabled ? Night.panel2 : kind == .primary ? Night.accent : kind == .destructive ? Night.badFill : Night.panel2
        let fg: Color = !enabled ? Night.dim : kind == .secondary ? Night.text : .white
        configuration.label
            .font(.body.weight(.semibold))
            .multilineTextAlignment(.leading)
            .fixedSize(horizontal: false, vertical: true)
            .foregroundStyle(fg)
            .padding(.vertical, 8).padding(.horizontal, 14)
            .frame(maxWidth: fullWidth ? .infinity : nil, minHeight: 44)
            .background(fill, in: RoundedRectangle(cornerRadius: Night.radius))
            .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(kind == .secondary || !enabled ? Night.grid : .clear, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(RoundedRectangle(cornerRadius: Night.radius))
    }
}

/// "Connect your AI": Paste a key (first), This device (when the app has an on-device model), Other server (when the app
/// has a server setting). The same words as the web's sheet. Names no server of ours: the key goes from this device to the
/// company.
public struct ConnectAIView: View {
    @State private var model: ConnectAIModel
    @State private var pasting: Bool
    @State private var deviceChosen: Bool
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    let onDevice: (() -> Void)?
    let otherServer: (() -> Void)?
    /// The sheet is for the key alone (a page before it had the choice): no way back to other ways, and it closes when the key works.
    private var keyOnly: Bool { onDevice == nil && otherServer == nil }

    /// `onDevice`: the app picks its on-device model (nil: it has none, no row; its words: `AIConnect.thisDeviceWords`).
    /// `onDeviceInUse`: that model answers now. `otherServer`: the app's own server settings (nil hides the row); the sheet
    /// closes first. `model`: a test's or a preview's (`ConnectAIModel.preview`).
    public init(onDevice: (() -> Void)? = nil, onDeviceInUse: Bool = false, otherServer: (() -> Void)? = nil, model: ConnectAIModel? = nil) {
        let m = model ?? ConnectAIModel()
        _model = State(initialValue: m)
        _pasting = State(initialValue: m.opensOnPaste || (onDevice == nil && otherServer == nil))   // one way only: straight to it
        _deviceChosen = State(initialValue: onDeviceInUse)
        self.onDevice = onDevice; self.otherServer = otherServer
    }

    public var body: some View {
        NavigationStack {
            ScrollViewReader { reader in
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if pasting { pasteKey } else { choices }
                    }
                    .padding(16)
                    .frame(maxWidth: 640, alignment: .leading)
                    .frame(maxWidth: .infinity)
                }
                .onChange(of: model.result) { _, r in
                    if r != .none { withAnimation { reader.scrollTo(Self.resultId, anchor: .center) } }
                }
                // a pasted key: the button comes out from under the keyboard
                .onChange(of: model.canTest) { _, can in if can { withAnimation { reader.scrollTo(BridgeChatID.connectTest, anchor: .bottom) } } }
            }
            .background(Night.bg)
            .navigationTitle(pasting ? "Paste a key" : "Connect your AI")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Night.panel, for: .navigationBar)
            .toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar {
                if pasting, !keyOnly {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Back") { pasting = false; model.cancelRemove() }.frame(minHeight: 44).accessibilityIdentifier(BridgeChatID.connectBack)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(keyOnly ? "Cancel" : "Done") { dismiss() }.frame(minHeight: 44).accessibilityIdentifier(BridgeChatID.connectDone)
                }
            }
        }
        .onChange(of: model.result) { _, r in if keyOnly, r == .works { dismiss() } }
        .tint(Night.accentText)
        .foregroundStyle(Night.text)
        .preferredColorScheme(.dark)
        .presentationDetents([.large])   // full height: at Huge text every card, Test and the note stay reachable by scrolling
        .presentationBackground(Night.bg)
        .accessibilityIdentifier(BridgeChatID.connectSheet)
        .bridgeChatTextSize()
    }

    // MARK: the three ways

    private func choice<Buttons: View>(_ title: String, _ words: String, id: String, @ViewBuilder buttons: () -> Buttons) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.headline).foregroundStyle(Night.text)
            Text(words).font(.body).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { buttons() }
                VStack(alignment: .leading, spacing: 10) { buttons() }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Night.panel, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Night.grid, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    @ViewBuilder private var choices: some View {
        let keyInUse = model.connected
        choice("Paste a key", "Works anywhere. You pay the AI company for what you use, usually cents.", id: BridgeChatID.connectPasteKeyRow) {
            Button { pasting = true } label: {
                if let c = keyInUse { Label(c.name, systemImage: "checkmark.circle.fill") } else { Text("Set up") }
            }
            .buttonStyle(NightButton())
            .accessibilityIdentifier(BridgeChatID.connectPasteKey)
            .accessibilityValue(keyInUse == nil ? "" : "connected")
        }
        if let onDevice {
            choice("This device", AIConnect.thisDeviceWords, id: BridgeChatID.connectThisDeviceRow) {
                let inUse = keyInUse == nil && deviceChosen
                Button { model.useThisDevice(); deviceChosen = true; onDevice() } label: {
                    if inUse { Label("In use", systemImage: "checkmark.circle.fill") } else { Text("Use this device") }
                }
                .buttonStyle(NightButton())
                .disabled(inUse)
                .accessibilityIdentifier(BridgeChatID.connectThisDevice)
                .accessibilityValue(inUse ? "in use" : "")
            }
        }
        if let otherServer {
            choice("Other server", "The address of a server you run yourself.", id: BridgeChatID.connectOtherRow) {
                Button("Set up") {
                    model.useThisDevice()   // picking another server: the key is kept, not used
                    deviceChosen = false
                    dismiss(); otherServer()
                }
                .buttonStyle(NightButton())
                .accessibilityIdentifier(BridgeChatID.connectOther)
            }
        }
    }

    // MARK: paste a key

    static let resultId = "connect.result"

    private func step(_ s: String) -> some View {
        Text(s).font(.headline).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true).padding(.top, 4)
    }

    @ViewBuilder private var pasteKey: some View {
        if model.showsConnectedCard, let line = model.connectedLine { connectedState(line) }
        step("1. Pick the company")
        LazyVGrid(columns: typeSize.isAccessibilitySize ? [GridItem(.flexible())] : [GridItem(.flexible(), spacing: 10), GridItem(.flexible())], spacing: 10) {
            ForEach(AIProvider.all) { p in
                let picked = model.provider == p
                Button { model.provider = p; model.cancelRemove() } label: {
                    Label(p.knownAs, systemImage: picked ? "checkmark.circle.fill" : "circle").frame(maxWidth: .infinity, alignment: .leading)
                }
                .buttonStyle(NightButton(fullWidth: true))
                .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(picked ? Night.accent : .clear, lineWidth: 2))
                .accessibilityIdentifier(BridgeChatID.connectProvider(p.id))
                .accessibilityAddTraits(picked ? .isSelected : [])
            }
        }
        step(model.stepTwo)
        if let p = model.provider {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { keyLinks(p) }
                VStack(alignment: .leading, spacing: 10) { keyLinks(p) }
            }
        } else {   // as high as the buttons that come here, so nothing below moves under the finger
            Text("The links come when a company is picked.").font(.body).foregroundStyle(Night.dim).frame(minHeight: 44, alignment: .leading)
        }
        step("3. Paste it here and test it")
        SecureField("", text: $model.key, prompt: Text("Paste the key").foregroundStyle(Night.dim))
            .textFieldStyle(.plain)
            .font(.body)
            .foregroundStyle(Night.text)
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(Night.panel2, in: RoundedRectangle(cornerRadius: Night.radius))
            .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(Night.grid, lineWidth: 1))
            #if os(iOS)
            .textInputAutocapitalization(.never)
            .textContentType(.password)
            #endif
            .autocorrectionDisabled()
            .submitLabel(.go)
            .onSubmit { if model.canTest { Task { await model.test() } } }
            .accessibilityIdentifier(BridgeChatID.connectKey)
        Button { Task { await model.test() } } label: { Text("Test and save") }
            .buttonStyle(NightButton(kind: .primary))   // the sheet's one Primary; Disabled until a company and a key
            .disabled(!model.canTest)
            .accessibilityIdentifier(BridgeChatID.connectTest)
            .id(BridgeChatID.connectTest)
            .accessibilityValue(model.canTest ? "enabled" : "disabled")
        if let needs = model.testNeeds {   // why it is Disabled, in words, right under it
            Text(needs).font(.footnote).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.connectTestNeeds)
        }
        if model.result != .none { resultLine.id(Self.resultId) }   // right under Test and save; the page scrolls to it
        Text("If the key works, it is saved on this device and \(AIConnect.keyUser) it.")
            .font(.footnote).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true)
        if let p = model.provider {
            Text(AIConnect.keyNote(p))
                .font(.footnote).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.connectNote)
        }
    }

    @ViewBuilder private func keyLinks(_ p: AIProvider) -> some View {
        Button { openURL(p.keyPage) } label: { Label("Get a key at \(p.name)", systemImage: "arrow.up.right.square") }
            .buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.connectGetKey)
        Button { openURL(p.pricePage) } label: { Label("How much does it cost?", systemImage: "arrow.up.right.square") }
            .buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.connectPrice)
    }

    /// "Connected to <Company>" and a Secondary Remove key; its tap asks first (Cancel / the Destructive Remove key).
    private func connectedState(_ line: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Label(line, systemImage: "checkmark.circle.fill")
                .font(.headline).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.connectConnected)
            if model.confirmingRemove {
                Text("Remove the key from this device?").font(.body).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(BridgeChatID.connectRemoveQuestion)
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { removeAnswers }
                    VStack(alignment: .leading, spacing: 10) { removeAnswers }
                }
            } else {
                Button("Remove key") { model.askRemove() }
                    .buttonStyle(NightButton())
                    .accessibilityIdentifier(BridgeChatID.connectRemove)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Night.panel, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Night.grid, lineWidth: 1))
    }

    @ViewBuilder private var removeAnswers: some View {
        Button("Cancel") { model.cancelRemove() }
            .buttonStyle(NightButton())
            .accessibilityIdentifier(BridgeChatID.connectRemoveCancel)
        Button("Remove key", role: .destructive) { model.remove() }
            .buttonStyle(NightButton(kind: .destructive))
            .accessibilityIdentifier(BridgeChatID.connectRemoveConfirm)
    }

    /// A word and a symbol, never colour alone.
    private var resultLine: some View {
        Label {
            Text(model.status).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: model.result.symbol).foregroundStyle(Night.tint(for: model.result))
        }
        .font(.body)
        .foregroundStyle(Night.text)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(BridgeChatID.connectStatus)
        .accessibilityValue(model.result.rawValue)
    }
}

/// The once-per-company question before the first message to a company: an in-panel card, never a system dialog. Secondary
/// Cancel first, then Primary Send, pinned to the card's bottom inside the safe area; when the words do not fit only they
/// scroll. At accessibility sizes or a narrow width the buttons stack full width, one per line.
public struct AIConsentCard: View {
    let session: ChatSession
    @Environment(\.dynamicTypeSize) private var typeSize
    /// The scrolling words: the bottom of their end marker and the height of the box they scroll in (the "More below" hint).
    @State private var wordsEnd: CGFloat = 0
    @State private var wordsBox: CGFloat = 0
    public init(session: ChatSession) { self.session = session }

    /// The backdrop's dimming: dark enough to read as "the chat is behind this" on the dark app, also at accessibility sizes
    /// where the card covers most of the panel.
    public static let backdrop: Double = 0.65
    /// The margin around the card: a wider one at accessibility sizes so the dimmed chat still shows around it.
    public static func margin(_ size: DynamicTypeSize) -> CGFloat { size.isAccessibilitySize ? 28 : 16 }
    /// "More below" shows while the end of the words is below the box they scroll in.
    public static func showsMore(end: CGFloat, box: CGFloat) -> Bool { box > 0 && end > box + 2 }

    public var body: some View {
        if let a = session.consentAsk {
            let w = AIConnect.consentWords(a.provider)
            ZStack {
                Color.black.opacity(Self.backdrop).ignoresSafeArea()   // only the backdrop leaves the safe area
                VStack(alignment: .leading, spacing: 14) {
                    ViewThatFits(in: .vertical) {
                        words(w)
                        scrollingWords(w)
                    }
                    buttons.layoutPriority(1)   // never squeezed: the words give way
                }
                .padding(18)
                .frame(maxWidth: 520)
                .background(Night.panel, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(Night.grid, lineWidth: 1))
                .padding(Self.margin(typeSize))
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(BridgeChatID.connectConsent)
        }
    }

    /// The words when they do not fit: a visible scroll bar that flashes on arrival, and a "More below" line over a fade at
    /// the bottom until the end of the words is on screen.
    private func scrollingWords(_ w: (title: String, body: String)) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                words(w)
                Color.clear.frame(height: 1)
                    .background(GeometryReader { g in
                        Color.clear.preference(key: ConsentWordsEnd.self, value: g.frame(in: .named("consentWords")).maxY)
                    })
            }
        }
        .coordinateSpace(name: "consentWords")
        .scrollIndicators(.visible)
        .scrollIndicatorsFlash(onAppear: true)
        .background(GeometryReader { g in
            Color.clear.onAppear { wordsBox = g.size.height }.onChange(of: g.size.height) { _, h in wordsBox = h }
        })
        .onPreferenceChange(ConsentWordsEnd.self) { wordsEnd = $0 }
        .overlay(alignment: .bottom) {
            if Self.showsMore(end: wordsEnd, box: wordsBox) {
                Label("More below", systemImage: "chevron.down")
                    .font(.footnote.weight(.semibold)).foregroundStyle(Night.text)
                    .frame(maxWidth: .infinity).padding(.top, 18).padding(.bottom, 2)
                    .background(LinearGradient(colors: [Night.panel.opacity(0), Night.panel, Night.panel], startPoint: .top, endPoint: .bottom))
                    .allowsHitTesting(false)
                    .accessibilityIdentifier(BridgeChatID.connectConsentMore)
            }
        }
    }

    private func words(_ w: (title: String, body: String)) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Text(w.title).font(.title3.weight(.semibold)).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
            Text(w.body).font(.body).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private var buttons: some View {
        if typeSize.isAccessibilitySize { VStack(spacing: 10) { answers } }
        else {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { answers }
                VStack(spacing: 10) { answers }
            }
        }
    }

    @ViewBuilder private var answers: some View {
        Button("Cancel") { session.answerConsent(false) }
            .buttonStyle(NightButton(fullWidth: true))
            .accessibilityIdentifier(BridgeChatID.connectConsentCancel)
        Button("Send") { session.answerConsent(true) }
            .buttonStyle(NightButton(kind: .primary, fullWidth: true))
            .accessibilityIdentifier(BridgeChatID.connectConsentSend)
    }
}

private struct ConsentWordsEnd: PreferenceKey {
    static let defaultValue: CGFloat = 0
    static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) { value = nextValue() }
}

/// How the Connect sheet is presented: full screen at accessibility text sizes (an iPad's form sheet stays a small card
/// whatever its detents), a large sheet otherwise.
public enum ConnectAIPresentation: Sendable, Equatable {
    case sheet, fullScreen
    public static func style(for size: DynamicTypeSize) -> ConnectAIPresentation { size.isAccessibilitySize ? .fullScreen : .sheet }
}

public extension View {
    /// The one way to show "Connect your AI" (`ConnectAIView`, which has its own Done): full screen at accessibility text
    /// sizes, a large sheet otherwise. The apps' Settings and the AI window all use it.
    func connectAISheet<Sheet: View>(isPresented: Binding<Bool>, onDismiss: (() -> Void)? = nil,
                                     @ViewBuilder content: @escaping () -> Sheet) -> some View {
        modifier(ConnectAIPresenter(isPresented: isPresented, onDismiss: onDismiss, sheet: content))
    }
}

struct ConnectAIPresenter<Sheet: View>: ViewModifier {
    @Binding var isPresented: Bool
    let onDismiss: (() -> Void)?
    let sheet: () -> Sheet
    @Environment(\.dynamicTypeSize) private var env
    @AppStorage(TextSize.key) private var step = TextSize.standard.rawValue

    /// The size the sheet will draw at: the device's own, moved by the Text size setting (as `bridgeChatTextSize`).
    private var style: ConnectAIPresentation {
        .style(for: (TextSize(rawValue: step) ?? .standard).applied(to: TextSize.device(fallback: env)))
    }
    private func shown(_ s: ConnectAIPresentation) -> Binding<Bool> {
        Binding(get: { isPresented && style == s }, set: { if !$0 { isPresented = false } })
    }

    func body(content: Content) -> some View {
        #if os(iOS)
        content
            .sheet(isPresented: shown(.sheet), onDismiss: onDismiss, content: sheet)
            .fullScreenCover(isPresented: shown(.fullScreen), onDismiss: onDismiss, content: sheet)
        #else
        content.sheet(isPresented: $isPresented, onDismiss: onDismiss, content: sheet)
        #endif
    }
}
