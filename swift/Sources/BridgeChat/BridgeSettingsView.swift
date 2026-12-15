import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// URL, optional token, and a Test button. Keys: bridgeURL, bridgeToken. In an app that turned push on (BridgePush.enable),
/// also the app's own Notifications switch and one status line (#1475).
public struct BridgeSettingsView: View {
    @AppStorage("bridgeURL") private var url = ""
    @AppStorage("bridgeToken") private var token = ""
    @State private var result: String?
    @State private var testing = false
    @State private var notificationsOn = !BridgePush.shared.muted
    @State private var pushStatus: PushStatus?
    @AppStorage(AgentNotices.onKey) private var agentNoticesOn = false
    @AppStorage(DictationRefine.useMacKey) private var dictationUseMac = true
    @AppStorage(DictationRefine.offeredKey) private var dictationMacOffered = false
    @AppStorage private var dictationLocalOnly: Bool
    @AppStorage(NoteSpeaker.readAloudKey) private var readAloud = false
    @State private var usage: UsageReport?
    @AppStorage(BoardChoice.key) private var boardWindow = BoardChoice.native.rawValue
    private let sessionKey: String
    private let defaultURL: String?
    /// #1998 review should-fix 3: the Changes filters, drawn only while this store has the bridge's hint. Nil (a host that
    /// passes none) or no hint: nothing drawn, nothing sent.
    private let changes: ChangesStore?
    /// Draw "Show the web board" (BoardChoice; native shell step 2). The host decides (ChatHost.offersWebBoard).
    private let offersBoard: Bool
    /// Draw the address, token and Test (default). False where BridgeConnectionView above owns the connection (to-do #390).
    private let showsAddress: Bool

    public init(sessionKey: String, defaultURL: String? = nil, changes: ChangesStore? = nil, offersBoard: Bool = false,
                showsAddress: Bool = true) {
        self.sessionKey = sessionKey; self.defaultURL = defaultURL; self.changes = changes; self.offersBoard = offersBoard
        self.showsAddress = showsAddress
        // never set: on where this device recognises speech by itself, off where it cannot (the Speak button keeps working)
        _dictationLocalOnly = AppStorage(wrappedValue: DictationPrivacy.onDeviceSupported, DictationPrivacy.localOnlyKey)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if showsAddress { address }
            if let changes, changes.available, changes.filters != nil {   // under the bridge group, above text size (review: Swift Settings placement)
                ChangesFiltersSection(store: changes).padding(.top, 8)
            }
            if offersBoard { boardSwitch }
            if TextSize.enabled { TextSizePicker().padding(.top, 8) }
            if BridgePush.shared.enabled { notifications }
            agentNotices
            if DictationPrivacy.offered { dictationLocal }
            if dictationMacOffered && !DictationRefine.runsOnMac { dictationMac }   // on a Mac the pass never runs (#723)
            speech
            if let line = usage?.line {   // #2006: hidden without the miner's numbers (or on an older bridge)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Usage").font(.headline)
                    Text(line).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(BridgeChatID.settingsUsage)
                }
                .padding(.top, 8)
            }
        }
        .task { await loadUsage() }
    }

    /// The heading, address, token and Test: one block, so `showsAddress: false` drops all of it (to-do #390).
    private var address: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("AI bridge").font(.headline)
            TextField(defaultURL ?? "https://", text: $url)
                .textFieldStyle(.roundedBorder)
                .scaledFont(size: 17)
                .autocorrectionDisabled()
                .accessibilityIdentifier(BridgeChatID.settingsBridgeURL)
            SecureField("Token (optional)", text: $token)
                .textFieldStyle(.roundedBorder)
                .scaledFont(size: 17)
                .accessibilityIdentifier(BridgeChatID.settingsBridgeToken)
            HStack {
                Button(testing ? "Testing..." : "Test") { Task { await test() } }
                    .buttonStyle(.bordered)
                    .disabled(testing)
                    .accessibilityIdentifier(BridgeChatID.settingsBridgeTest)
                if let result { Text(result).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier(BridgeChatID.settingsBridgeResult) }
            }
        }
    }

    /// Native shell step 2: the bundled web board in place of the app's own window, when the bridge serves it.
    private var boardSwitch: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle("Show the web board", isOn: Binding(get: { boardWindow == BoardChoice.web.rawValue },
                                                       set: { boardWindow = ($0 ? BoardChoice.web : BoardChoice.native).rawValue }))
                .font(.headline)
                .frame(minHeight: 44)
                .accessibilityIdentifier(BridgeChatID.settingsBoardWindow)
            Text(boardWindow == BoardChoice.web.rawValue ? "The board from your Mac, in this app. Off: the app's own panels." : "Off: the app's own panels. On: the board from your Mac, when the bridge offers it.")
                .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
        .padding(.top, 8)
    }

    /// #2006: Claude's notes in the device's own voice. Off by default; the 🔊 button on a note works either way.
    private var speech: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle("Read new notes aloud", isOn: $readAloud)
                .font(.headline)
                .accessibilityIdentifier(BridgeChatID.settingsReadAloud)
                .onChange(of: readAloud) { _, on in if !on { NoteSpeaker.shared.stop() } }
            Text("In this \(DictationPrivacy.deviceWord)'s own voice. Nothing leaves it.").font(.footnote).foregroundStyle(.secondary)
        }
        .padding(.top, 8)
    }

    private func loadUsage() async {
        let client = BridgeClient(config: BridgeConfig.fromDefaults(sessionKey: sessionKey, defaultURL: defaultURL))
        usage = try? await client.usage()
    }

    /// Work-ready plan B6: on, a device that cannot recognise speech by itself refuses to dictate. Its default follows the device.
    private var dictationLocal: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle("Dictation never leaves this \(DictationPrivacy.deviceWord)", isOn: $dictationLocalOnly)
                .font(.headline)
                .accessibilityIdentifier(BridgeChatID.settingsDictationLocal)
            Text(dictationLocalOnly ? "If this \(DictationPrivacy.deviceWord) can't recognise speech by itself, dictation stays off." : "When this \(DictationPrivacy.deviceWord) can't recognise speech by itself, Apple's servers hear it.")
                .font(.footnote).foregroundStyle(.secondary)
        }
        .padding(.top, 8)
    }

    /// Shown once a Mac has offered its Whisper pass (`/v1/jobs` transcribe: true; #1869, review change 9). Off: no clip is recorded.
    private var dictationMac: some View {
        VStack(alignment: .leading, spacing: 4) {
            Toggle("Use my Mac for dictation", isOn: $dictationUseMac)
                .font(.headline)
                .accessibilityIdentifier(BridgeChatID.settingsDictationMac)
            Text("Your voice is sent to your own Mac, nowhere else.").font(.footnote).foregroundStyle(.secondary)
        }
        .padding(.top, 8)
    }

    private var notifications: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle("Notifications", isOn: $notificationsOn)
                .font(.headline)
                .accessibilityIdentifier(BridgeChatID.settingsNotifications)
                .onChange(of: notificationsOn) { _, on in
                    Task { await BridgePush.shared.setNotifications(on: on); pushStatus = await BridgePush.shared.status() }
                }
            HStack {
                if let pushStatus {
                    Text(pushStatus.words).font(.footnote).foregroundStyle(.secondary)
                        .accessibilityIdentifier(BridgeChatID.settingsNotificationsStatus)
                }
                #if canImport(UIKit)
                if pushStatus == .deniedInSettings, let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                    Button("Open Settings") { UIApplication.shared.open(url) }.buttonStyle(.bordered)
                }
                #endif
            }
        }
        .padding(.top, 8)
        .task { pushStatus = await BridgePush.shared.status() }
        #if canImport(UIKit)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            Task { pushStatus = await BridgePush.shared.status() }   // back from iPhone Settings
        }
        #endif
    }

    /// App-parity plan 3: this device's own notification when an agent finishes or Claude asks (device-local, default off).
    /// Turning it on asks the permission; under the Notifications (push) switch, with its own status line.
    private var agentNotices: some View {
        VStack(alignment: .leading, spacing: 6) {
            Toggle("Notify me when an agent finishes or Claude asks", isOn: $agentNoticesOn)
                .font(.headline)
                .accessibilityIdentifier(BridgeChatID.settingsAgentNotices)
                .onChange(of: agentNoticesOn) { _, on in
                    Task { await AgentNotices.shared.setOn(on) }
                }
            HStack {
                if AgentNotices.shared.status != .off {   // observed: the loop sets "Needs a newer bridge"
                    Text(AgentNotices.shared.status.words).font(.footnote).foregroundStyle(.secondary)
                        .accessibilityIdentifier(BridgeChatID.settingsAgentNoticesStatus)
                }
                #if canImport(UIKit)
                if AgentNotices.shared.status == .deniedInSettings, let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                    Button("Open Settings") { UIApplication.shared.open(url) }.buttonStyle(.bordered)
                }
                #endif
            }
        }
        .padding(.top, 8)
        .task { await AgentNotices.shared.refreshStatus() }
        #if canImport(UIKit)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            Task { await AgentNotices.shared.refreshStatus() }   // back from Settings
        }
        #endif
    }

    private func test() async {
        testing = true
        result = nil
        let client = BridgeClient(config: BridgeConfig.fromDefaults(sessionKey: sessionKey, defaultURL: defaultURL))
        do {
            let ids = try await client.models()
            result = "connected, \(ids.count) models"
        } catch let e as BridgeError {
            result = e.words
        } catch { result = BridgeError.unreachable.words }
        testing = false
    }
}
