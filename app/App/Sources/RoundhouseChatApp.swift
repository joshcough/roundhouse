import SwiftUI
import UIKit
import UserNotifications
import BridgeChat
import BridgeChatDictation
import RoundhouseUI

@main
struct RoundhouseChatApp: App {
    @UIApplicationDelegateAdaptor(ChatAppDelegate.self) private var appDelegate

    init() {
        UITestLaunch.prepare(sessionKey: ChatAppHost.sessionKey)   // simulator UI tests only: seeded log, stub bridge
        ShellRouter.shared.start()   // a board shell (Mac or iPad): a push tap lands in the board (before BridgePush can route one)
        RelayBoard.installNative()   // to-do #305: with the phone relay on, the app's own bridge calls go through it too
        BridgePush.enable()   // asks for notifications the first time the chat shows; registers with the bridge every launch
        TextSize.enable()     // Settings › Text size (#1759): five steps on top of the device's own text size
        #if DEBUG
        MacRun.listenForShots()
        ShellRouter.shared.listenForProofTaps()
        #endif
    }

    var body: some Scene {
        WindowGroup { ChatScreen() }
    }
}

/// Push: the device token goes to the bridge, which pushes Claude's notes (first line) and Allow/Deny cards for app "chat".
/// A note's banner is hidden while the app is in front (the chat already shows it); cards always show. A tap opens the app, which
/// is the chat; a "Your turn" to-do's tap opens the To-do panel on that row; a card's Allow / Deny is decided from the notification.
final class ChatAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        BridgePush.didRegister(deviceToken: deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        BridgePush.didFail(error)
    }
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.content.userInfo["note"] != nil ? [] : [.banner, .sound, .list]
    }
    /// Allow / Deny pressed on a card's notification (decided right there, O1), or a tap: a card opens the app, a "Your turn"
    /// to-do opens the To-do panel on that row (O3).
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await BridgePush.didReceive(response)
    }
}

/// The app's one AI window model: the chat on screen and the record a Siri send goes through are the same object, so
/// neither saves over the other (code review of #2006). Built by the first to ask, the window or an intent (the app may be
/// launched in the background for Siri, with no window).
@MainActor
enum ChatModel {
    static let shared: AIWindowModel = {
        let m = make()
        m.monitor.neverPolls = ChatAppHost.hostedTests   // a unit-test host never polls a bridge
        return m
    }()

    /// The window's model; tests pass a StubBridge config and their own folder and defaults.
    static func make(config: @escaping () -> BridgeConfig = { ChatAppHost.config() }, directory: URL? = nil,
                     defaults: UserDefaults = .standard) -> AIWindowModel {
        AIWindowModel(host: ChatAppHost(), sessionKey: ChatAppHost.sessionKey, config: config, directory: directory, defaults: defaults)
    }
}

/// The whole app (native shell steps 3 to 5): the web board, full screen. The Mac on its own bridge shows the keyed board
/// (step 1); everywhere else the board bundled in the app (step 2), with its native pieces (Settings, Allow / Deny,
/// dictation, push, Siri). The native window is gone from this app (BridgeChat keeps it for the other apps).
struct ChatScreen: View {
    @Environment(\.scenePhase) private var scenePhase
    @State private var ai = ChatModel.shared

    /// The web's --panel2 (buttons and the user's own bubbles); RoundhouseTheme has no token for it.
    static let panel2 = Color(hex: 0x1C2340)
    /// The cards sheet's colours (BridgeChat's card views read them): the web Ask sheet's, always dark.
    static let theme = BridgeChatTheme(
        userBubble: panel2, noteBubble: RoundhouseTheme.background, field: RoundhouseTheme.background,
        background: RoundhouseTheme.panel, text: RoundhouseTheme.text, dim: RoundhouseTheme.dim, border: RoundhouseTheme.grid,
        button: panel2, accent: RoundhouseTheme.accent,
        brandTitle: "Roundhouse", brandImage: "Mascot", brandColor: Color(hex: 0xA5B4FC),
        brandView: { full in AnyView(BrandBar(app: "AGENT CONSOLE", mascot: "Mascot", wordmark: full)) })

    enum Screen: Equatable { case deciding, shell(Shell), oldBridge, empty }

    /// Decided at launch, when Settings close and on coming to the front, never under his hands in between.
    @State private var screen: Screen = Self.screen(for: Shell.decision())

    static func screen(for d: Shell.Decision, asked: Bool = false) -> Screen {
        switch d {
        case .shell(let s): return .shell(s)
        case .oldBridge: return .oldBridge
        case .none: return .empty
        case .ask: return asked ? .shell(.board) : .deciding   // no answer in 3 s: the board, which says so itself
        }
    }

    var body: some View {
        Group {
            switch screen {
            case .deciding, .empty:
                RoundhouseTheme.background.ignoresSafeArea()
                    .task { if screen == .deciding { await decide() } }
            case .shell(.mac(let url, let token)):
                MacShellView(url: url, token: token) { Task { await decide() } }
                    .onAppear { MacRun.limitWindow() }
                    .task { ai.monitor.active = false }   // the board polls; push and the badge come from the shell's status read
            case .shell(.board):
                BoardShellView(model: ai) { Task { await decide() } }
                    .onAppear { MacRun.limitWindow() }
                    .task { ai.monitor.active = false }   // the board polls its own lanes; the shell's pump reads status
            case .oldBridge:
                OldBridgeView(model: ai) { Task { await decide(learn: true) } }
                    .onAppear { MacRun.limitWindow() }
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await decide() } } }
        // Every status read keeps this address's answer for the next decision.
        .onChange(of: ai.monitor.caps) { Shell.rememberIfCurrent(ai.monitor.caps, for: ChatAppHost.config().baseURL) }
    }

    private func decide(learn: Bool = false) async {
        if learn || Shell.decision() == .ask { await Shell.learn() }
        let next = Self.screen(for: Shell.decision(), asked: true)
        if next != screen { screen = next }
    }
}

/// The address's bridge said it does not serve the app's board (older than native shell step 2, or started with its
/// board off): what to do, Settings and Retry. Its status read keeps running (push registration, the badge) and a later
/// answer that does serve it brings the board at the next decision.
struct OldBridgeView: View {
    let model: AIWindowModel
    var retry: () -> Void
    @Environment(\.scenePhase) private var scenePhase
    @State private var settings = false
    @State private var cards = false
    @State private var relay = false
    @State private var pairAfterSettings = false
    @ObservedObject private var profiles = AppProfiles.shared

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            RoundhouseTheme.background.ignoresSafeArea()
            VStack(alignment: .leading, spacing: 12) {
                Text("This bridge does not serve the app's board").font(.headline).foregroundStyle(RoundhouseTheme.text)
                Text("Update Roundhouse on the Mac, check that its board is on, and that it knows this address (BRIDGE_HOSTS). Then retry.")
                    .font(.body).foregroundStyle(RoundhouseTheme.text).fixedSize(horizontal: false, vertical: true)
                Text(ChatAppHost.config().baseURL.absoluteString).font(.footnote.monospaced()).foregroundStyle(RoundhouseTheme.dim)
                HStack(spacing: 8) {
                    Button { retry() } label: {
                        Text("Retry").fontWeight(.semibold).foregroundStyle(.white).padding(.horizontal, 16).frame(minHeight: 44)
                            .background(RoundhouseTheme.accent, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .accessibilityIdentifier("shell.oldBridge.retry")
                    Button { settings = true } label: {
                        Text("Settings").foregroundStyle(RoundhouseTheme.text).padding(.horizontal, 16).frame(minHeight: 44)
                            .background(RoundedRectangle(cornerRadius: 10).fill(RoundhouseTheme.panel)
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(RoundhouseTheme.grid, lineWidth: 1)))
                    }
                    .accessibilityIdentifier("shell.oldBridge.settings")
                    Button { relay = true } label: {
                        Text("Device relay").foregroundStyle(RoundhouseTheme.text).padding(.horizontal, 16).frame(minHeight: 44)
                            .background(RoundedRectangle(cornerRadius: 10).fill(RoundhouseTheme.panel)
                                .overlay(RoundedRectangle(cornerRadius: 10).stroke(RoundhouseTheme.grid, lineWidth: 1)))
                    }
                    .accessibilityIdentifier("shell.oldBridge.relay")
                    ProfileChip { retry() }   // to-do #307: another profile's bridge may serve the board
                }
            }
            .padding(16)
            .frame(maxWidth: 480, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 12).fill(RoundhouseTheme.panel)
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(RoundhouseTheme.grid, lineWidth: 1)))
            .padding(16)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("shell.oldBridge")
            // P3-R5: the cards and the token line still show here (push, the badge and Allow / Deny live on)
            HStack(spacing: 8) {
                if let words = PermissionCardsView.capsuleWords(model.monitor.asks.count) {
                    Button { cards = true } label: {
                        Label(words, systemImage: "hand.raised").font(.subheadline.weight(.semibold)).foregroundStyle(.white)
                            .padding(.horizontal, 14).frame(minHeight: 44)
                            .background(RoundhouseTheme.accent, in: RoundedRectangle(cornerRadius: 10))
                    }
                    .accessibilityIdentifier("shell.cards")
                }
                if model.monitor.halt == .token {
                    Button { settings = true } label: {
                        HStack(spacing: 8) {
                            Text("The bridge wants its token.").foregroundStyle(RoundhouseTheme.text)
                            Text("Open Settings").fontWeight(.semibold).foregroundStyle(RoundhouseTheme.text)
                        }
                        .font(.footnote).padding(.horizontal, 12).frame(minHeight: 44)
                        .background(RoundedRectangle(cornerRadius: 10).fill(RoundhouseTheme.panel)
                            .overlay(RoundedRectangle(cornerRadius: 10).stroke(RoundhouseTheme.grid, lineWidth: 1)))
                    }
                    .accessibilityIdentifier("shell.token")
                }
            }
            .padding(8)
        }
        .sheet(isPresented: $cards) {
            NavigationStack {
                PermissionCardsView(model: model)
                    .navigationTitle("Cards")
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { cards = false } } }
            }
            .environment(\.bridgeChatTheme, ChatScreen.theme)
            .roundhouseTheme(forceDark: true)
        }
        .sheet(isPresented: $relay, onDismiss: { AppProfiles.shared.capture(); retry() }) { RelaySheet(link: RelayBoard.link) { relay = false } }
        .sheet(isPresented: $settings, onDismiss: {
            if pairAfterSettings { pairAfterSettings = false; relay = true }
            AppProfiles.shared.capture(); retry()
        }) {
            NavigationStack {
                ScrollView {
                    // to-do #307: which bridge is live; a switch decides the window again when Settings close
                    ProfilesView(profiles: profiles, switched: {}, pairRelay: { pairAfterSettings = true; settings = false })
                        .padding([.horizontal, .top])
                    BridgeSettingsView(sessionKey: ChatAppHost.sessionKey, defaultURL: ChatAppHost.defaultBridgeURL).padding()
                        .id(profiles.activeID)
                    BridgeAdminView(link: RelayBoard.link).padding()   // to-do #290: the bridge's own settings and Restart (Face ID)
                        .id(profiles.activeID)
                }
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { settings = false } } }
            }
            .settingsPageSizing()
            .roundhouseTheme(forceDark: true)
        }
        // a card's push tap opens the sheet here too (C3-6)
        .onAppear { ShellRouter.shared.run = { a in if a == .cards { cards = true } } }
        .onDisappear { ShellRouter.shared.run = nil }
        // push registration, the badge and the cards, as the shells' status pump, while the app is not in the background;
        // a bridge that now serves the board brings it at once
        .task(id: scenePhase == .background) {
            guard scenePhase != .background else { return }
            model.monitor.active = false
            model.monitor.panelVisible = true
            while !Task.isCancelled {
                await model.monitor.tick()
                let base = ChatAppHost.config().baseURL
                Shell.rememberIfCurrent(model.monitor.caps, for: base)
                if Shell.seen(base) == true { retry(); return }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }
}
