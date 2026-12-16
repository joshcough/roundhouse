import Foundation
import Observation
import SwiftUI

/// What the Connect sheet does, apart from the view so a test can drive it with a fake company.
@MainActor @Observable
public final class ConnectAIModel {
    public var provider: AIProvider?
    /// The pasted key while it is typed; emptied the moment it is saved.
    public var key = ""
    public private(set) var status = ""
    public private(set) var ok = false
    public private(set) var testing = false
    /// The company in use now (a saved key, in use).
    public private(set) var connected: AIProvider?
    /// The saved company with a key, in use or not (read once per change, not at every draw).
    public private(set) var saved: AIProvider?
    /// Remove key was tapped once: the question is up.
    public private(set) var confirmingRemove = false
    @ObservationIgnored let transport: ChatTransport?

    public init(transport: ChatTransport? = nil) {
        self.transport = transport
        connected = AIConnect.connected
        saved = AIConnect.saved
        provider = saved
        if let c = connected { status = Self.connectedWords(c, AIConnect.model); ok = true }
    }

    static func connectedWords(_ p: AIProvider, _ model: String?) -> String {
        "Connected to \(p.name) \u{00B7} using \(model ?? "its preferred model")"
    }

    /// The saved key belongs to the company picked now.
    public var hasSavedKey: Bool { provider != nil && saved == provider }

    /// Asks the company for its models with the pasted key (or the saved one), picks one, and only then saves the key and
    /// uses it. One plain line either way; a refused key is never saved.
    public func test() async {
        guard let p = provider else { status = "Pick a company first."; ok = false; return }
        let typed = key.trimmingCharacters(in: .whitespacesAndNewlines)
        let k = typed.isEmpty ? (AIConnect.saved == p ? AIConnect.keyStore.get() : nil) : typed
        guard let k, !k.isEmpty else { status = "Paste your key first."; ok = false; return }
        testing = true
        defer { testing = false }
        status = "Testing \(p.name)\u{2026}"; ok = false
        let cfg = AIConnect.config(for: p, key: k, model: "", base: nil)
        let client = transport.map { BridgeClient(config: cfg, transport: $0) } ?? BridgeClient(config: cfg)
        do {
            let ids = try await client.models()
            let pick = p.pick(ids, saved: AIConnect.saved == p ? AIConnect.model : nil)
            guard !pick.isEmpty else { status = "\(p.name) lists no models for this key."; return }
            do { try AIConnect.save(p, key: k, model: pick) }
            catch { status = "The key was not saved: \(error.localizedDescription)"; return }
            key = ""   // never kept in the view once it is in the Keychain
            connected = p; saved = p
            status = Self.connectedWords(p, pick)
            ok = true
        } catch let e as BridgeError {
            status = e.words(for: p)
        } catch {
            status = BridgeError.unreachable.words(for: p)
        }
    }

    /// Remove key, first tap: the question (Cancel / Remove key).
    public func askRemove() { confirmingRemove = true }
    public func cancelRemove() { confirmingRemove = false }
    /// The question's "Remove key".
    public func remove() {
        confirmingRemove = false
        do { try AIConnect.disconnect() } catch { status = "The key was not removed: \(error.localizedDescription)"; ok = false; return }
        connected = nil; saved = nil; ok = false; key = ""
        status = "Key removed from this device."
    }

    /// "This device" (or another server): the key is kept but not used.
    public func useThisDevice() {
        AIConnect.setInUse(false)
        connected = nil; ok = false
        status = ""
    }
    /// Use the saved key again.
    public func useKey() {
        AIConnect.setInUse(true)
        connected = AIConnect.connected
        if let c = connected { status = Self.connectedWords(c, AIConnect.model); ok = true }
    }
}

/// The style guide's Destructive fill ("bad-fill"): white text on it is 5.2:1.
let destructiveFill = Color(red: 0xC2 / 255, green: 0x3B / 255, blue: 0x48 / 255)

/// "Connect your AI": Paste a key (leads), This device (when the app has an on-device model), Other server (when the app
/// has server settings). Same words as the web's sheet. Names no server of ours: the key goes from this device to the company.
public struct ConnectAIView: View {
    @State private var model: ConnectAIModel
    @State private var pasting: Bool
    @State private var deviceChosen: Bool
    @Environment(\.openURL) private var openURL
    @Environment(\.dismiss) private var dismiss
    let onDevice: (() -> Void)?
    let otherServer: (() -> Void)?

    /// `onDevice`: the app picks its on-device model (nil: it has none, no row). `onDeviceInUse`: that model answers now.
    /// `otherServer`: the app's own server settings (nil hides the row); the sheet closes first.
    public init(onDevice: (() -> Void)? = nil, onDeviceInUse: Bool = false, otherServer: (() -> Void)? = nil, model: ConnectAIModel? = nil) {
        let m = model ?? ConnectAIModel()
        _model = State(initialValue: m)
        _pasting = State(initialValue: onDevice == nil && otherServer == nil)   // one way only: straight to it
        _deviceChosen = State(initialValue: onDeviceInUse)
        self.onDevice = onDevice; self.otherServer = otherServer
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if pasting { pasteKey } else { choices }
                }
                .padding(16)
                .frame(maxWidth: 640, alignment: .leading)
                .frame(maxWidth: .infinity)
            }
            .navigationTitle(pasting ? "Paste a key" : "Connect your AI")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                if pasting {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Back") { pasting = false; model.cancelRemove() }.frame(minHeight: 44).accessibilityIdentifier(BridgeChatID.connectBack)
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }.frame(minHeight: 44).accessibilityIdentifier(BridgeChatID.connectDone)
                }
            }
        }
        .accessibilityIdentifier(BridgeChatID.connectSheet)
        .bridgeChatTextSize()
    }

    // MARK: the three ways

    private func inUse(_ on: Bool) -> some View {
        Label(on ? "In use" : "Not in use", systemImage: on ? "checkmark.circle.fill" : "circle")
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(on ? Color.accentColor : Color.secondary)
    }

    private func choice<Buttons: View>(_ title: String, _ words: String, inUse on: Bool?, id: String, @ViewBuilder buttons: () -> Buttons) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    Text(title).font(.headline)
                    Spacer(minLength: 8)
                    if let on { inUse(on) }
                }
                VStack(alignment: .leading, spacing: 4) {
                    Text(title).font(.headline)
                    if let on { inUse(on) }
                }
            }
            Text(words).font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { buttons() }
                VStack(alignment: .leading, spacing: 10) { buttons() }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(.quaternary, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(id)
    }

    private func secondary(_ title: String, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).font(.body.weight(.semibold)).frame(minHeight: 44).padding(.horizontal, 4) }
            .buttonStyle(.bordered)
            .accessibilityIdentifier(id)
    }

    @ViewBuilder private var choices: some View {
        Text("Pick what answers in the chat. You can change it any time.")
            .font(.subheadline).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        let keyInUse = model.connected != nil
        choice("Paste a key", "Works anywhere. Paste a key from Anthropic, OpenAI, Google or OpenRouter; you pay them for what you use, usually cents.",
               inUse: model.saved == nil ? nil : keyInUse, id: BridgeChatID.connectPasteKeyRow) {
            if model.saved != nil && !keyInUse {
                secondary("Use my key", id: BridgeChatID.connectUseKey) { model.useKey(); deviceChosen = false }
            }
            secondary(model.saved == nil ? "Set up" : "Change", id: BridgeChatID.connectPasteKey) { pasting = true }
        }
        if let onDevice {
            choice("This device", "Free and private: answers come from this device. It answers questions about the app only.",
                   inUse: !keyInUse && deviceChosen, id: BridgeChatID.connectThisDeviceRow) {
                if keyInUse || !deviceChosen {
                    secondary("Use this device", id: BridgeChatID.connectThisDevice) { model.useThisDevice(); deviceChosen = true; onDevice() }
                }
            }
        }
        if let otherServer {
            choice("Other server", "Type the address of a server you run yourself.", inUse: nil, id: BridgeChatID.connectOtherRow) {
                secondary("Open server settings", id: BridgeChatID.connectOther) {
                    model.useThisDevice()   // picking another server: the key is kept, not used
                    deviceChosen = false
                    dismiss(); otherServer()
                }
            }
        }
    }

    // MARK: paste a key

    @ViewBuilder private var pasteKey: some View {
        Text("1. Pick the company").font(.headline)
        LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 10)], spacing: 10) {
            ForEach(AIProvider.all) { p in
                let picked = model.provider == p
                Button { model.provider = p; model.cancelRemove() } label: {
                    Label(p.name, systemImage: picked ? "checkmark.circle.fill" : "circle")
                        .font(.body.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.bordered)
                .tint(picked ? .accentColor : nil)
                .accessibilityIdentifier(BridgeChatID.connectProvider(p.id))
                .accessibilityAddTraits(picked ? .isSelected : [])
            }
        }
        if let p = model.provider {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { keyLinks(p) }
                VStack(alignment: .leading, spacing: 10) { keyLinks(p) }
            }
            Text("2. Paste the key").font(.headline).padding(.top, 4)
            SecureField(model.hasSavedKey ? "Key saved. Paste a new one to replace it" : p.keyHint, text: $model.key)
                .textFieldStyle(.roundedBorder)
                .font(.body)
                .frame(minHeight: 44)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .textContentType(.password)
                #endif
                .autocorrectionDisabled()
                .accessibilityIdentifier(BridgeChatID.connectKey)
            Text("3. Test it").font(.headline).padding(.top, 4)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { testAndRemove }
                VStack(alignment: .leading, spacing: 10) { testAndRemove }
            }
            if model.confirmingRemove { removeQuestion(p) }
            if !model.status.isEmpty { statusLine }
            Text(AIConnect.keyNote(p))
                .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder private func keyLinks(_ p: AIProvider) -> some View {
        Button { openURL(p.keyPage) } label: { Label("Get a key", systemImage: "arrow.up.right.square").font(.body.weight(.semibold)).frame(minHeight: 44) }
            .buttonStyle(.bordered).accessibilityIdentifier(BridgeChatID.connectGetKey)
        Button { openURL(p.pricePage) } label: { Label("How much does it cost?", systemImage: "arrow.up.right.square").font(.body.weight(.semibold)).frame(minHeight: 44) }
            .buttonStyle(.bordered).accessibilityIdentifier(BridgeChatID.connectPrice)
    }

    /// Test is the sheet's one Primary; Remove key a Secondary (red only on the question's answer).
    @ViewBuilder private var testAndRemove: some View {
        Button { Task { await model.test() } } label: {
            Text(model.testing ? "Testing\u{2026}" : "Test").font(.body.weight(.semibold)).frame(minWidth: 100, minHeight: 44)
        }
        .buttonStyle(.borderedProminent)
        .disabled(model.testing)
        .accessibilityIdentifier(BridgeChatID.connectTest)
        if model.hasSavedKey && !model.confirmingRemove {
            secondary("Remove key", id: BridgeChatID.connectRemove) { model.askRemove() }
        }
    }

    private func removeQuestion(_ p: AIProvider) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Remove the \(p.name) key from this device? The chat stops using it. You can paste it again later.")
                .font(.body).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                Button { model.cancelRemove() } label: { Text("Cancel").font(.body.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 44) }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier(BridgeChatID.connectRemoveCancel)
                Button(role: .destructive) { model.remove() } label: {
                    Text("Remove key").font(.body.weight(.semibold)).foregroundStyle(.white).frame(maxWidth: .infinity, minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(destructiveFill)
                .accessibilityIdentifier(BridgeChatID.connectRemoveConfirm)
            }
        }
        .padding(12)
        .background(.quaternary.opacity(0.35), in: RoundedRectangle(cornerRadius: 10))
    }

    /// A word and a symbol, never colour alone.
    private var statusLine: some View {
        Label {
            Text(model.status).fixedSize(horizontal: false, vertical: true)
        } icon: {
            Image(systemName: model.testing ? "hourglass" : model.ok ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
        }
        .font(.body)
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(BridgeChatID.connectStatus)
        .accessibilityValue(model.testing ? "testing" : model.ok ? "connected" : "problem")
    }
}

/// The once-per-company question before the first message to a company (Send / Cancel): an in-panel card, never a system dialog.
public struct AIConsentCard: View {
    let session: ChatSession
    public init(session: ChatSession) { self.session = session }
    public var body: some View {
        if let a = session.consentAsk {
            let w = AIConnect.consentWords(a.provider)
            BridgeConfirmSheet(request: ConfirmRequest(title: w.title, body: w.body, ok: "Send", cancel: "Cancel")) { session.answerConsent($0) }
                .accessibilityIdentifier(BridgeChatID.connectConsent)
        }
    }
}
