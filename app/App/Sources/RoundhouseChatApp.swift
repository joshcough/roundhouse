import Accounts
import BackgroundTasks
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
        PrivateWeb.emptyOldCaches()   // before any request (to-do #3622)
        UITestLaunch.prepare(sessionKey: ChatAppHost.sessionKey)   // simulator UI tests only: seeded log, stub bridge
        // a demo profile's in-app bridge, before the board asks it anything (only then: the profiles are read later otherwise)
        if !ChatAppHost.hostedTests, UserDefaults.standard.string(forKey: DemoMode.profileKey) != nil { DemoMode.resume() }
        ShellRouter.shared.start()   // a board shell (Mac or iPad): a push tap lands in the board (before BridgePush can route one)
        RelayBoard.installNative()   // to-do #305: with the phone relay on, the app's own bridge calls go through it too
        AppProfiles.installPush()   // to-do #329: each registration names its profile; a push names the one it came from
        AppSharing.start()   // its Macs and the ones of the person's other apps
        BridgePush.enable()   // asks for notifications the first time the chat shows; registers with the bridge every launch
        LiveActivityHost.shared.install()   // story #325: the Live Activity and the widgets (the dev app, which has them)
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
        IconRefresh.register()
        return true
    }
    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        BridgePush.didRegister(deviceToken: deviceToken)
    }
    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        BridgePush.didFail(error)
    }
    /// Story #325: the bridge's background push with the counts, for the widgets (and the Live Activity, which the bridge
    /// also updates by its own push).
    func application(_ application: UIApplication, didReceiveRemoteNotification userInfo: [AnyHashable: Any]) async -> UIBackgroundFetchResult {
        guard let a = BridgeActivity.from(push: userInfo) else { return .noData }
        await MainActor.run { LiveActivityHost.shared.apply(a) }
        return .newData
    }
    /// A note from the live profile's bridge is hidden while the app is in front (the chat shows it); one from another
    /// profile's (to-do #329) shows, since this chat is not that bridge's.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        if notification.request.identifier == PushAction.iconKeeper { return [] }   // only the icon's number (to-do #3829)
        let info = notification.request.content.userInfo
        guard info["note"] != nil else { return [.banner, .sound, .list] }
        let from = PushAction.profile(info)
        let live = await MainActor.run { AppProfiles.shared.activeID.uuidString }
        return from == nil || from == live ? [] : [.banner, .sound, .list]
    }
    /// Allow / Deny pressed on a card's notification (decided right there, O1), or a tap: a card opens the app, a "Your turn"
    /// to-do opens the To-do panel on that row (O3).
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await BridgePush.didReceive(response)
    }
}

/// The icon's number while the app is closed (to-do #3415), with no Apple push key: iOS wakes the app for a moment now and
/// then (when it likes: often used apps more, at most every `every`), and it asks the bridge again. Only where the
/// Info.plist names the task (the dev app); no entitlement is needed. Never on a Mac, which runs the app itself.
@MainActor
enum IconRefresh {
    nonisolated static let every: TimeInterval = 30 * 60
    nonisolated static var id: String? {
        guard !ProcessInfo.processInfo.isiOSAppOnMac else { return nil }
        return (Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String])?.first { $0.hasSuffix(".icon") }
    }

    /// At launch, before it ends (BGTaskScheduler's rule).
    static func register() {
        guard let id else { return }
        BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: .main) { task in
            MainActor.assumeIsolated {
                ask()   // the next one, whatever becomes of this
                let work = Task { @MainActor in
                    let answered = await BridgePush.shared.refreshIcon()
                    task.setTaskCompleted(success: answered)
                }
                task.expirationHandler = { work.cancel() }
            }
        }
        NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { ask() }
        }
    }

    private static func ask() {
        guard let id, BridgePush.shared.enabled else { return }
        let r = BGAppRefreshTaskRequest(identifier: id)
        r.earliestBeginDate = Date(timeIntervalSinceNow: every)
        try? BGTaskScheduler.shared.submit(r)   // refused: Background App Refresh is off in iOS Settings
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

    enum Screen: Equatable { case deciding, shell(Shell), oldBridge, setup, empty }

    /// Decided at launch, when Settings close and on coming to the front, never under his hands in between.
    @State private var screen: Screen = Self.screen(for: Shell.decision())

    static func screen(for d: Shell.Decision, asked: Bool = false) -> Screen {
        switch d {
        case .shell(let s): return .shell(s)
        case .oldBridge: return .oldBridge
        case .none: return .empty
        case .setup: return .setup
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
            case .setup:
                FirstRunView { Task { await decide() } }
            }
        }
        .onChange(of: scenePhase) { if scenePhase == .active { Task { await decide(); await AppProfiles.learnAddress() } } }
        // to-do #1318: a new pairing (and launch) asks the bridge where it is on this network
        .onReceive(RelayBoard.link.$paired.map { $0?.code }.removeDuplicates()) { _ in Task { await AppProfiles.learnAddress(force: true) } }
        // to-do #1954: the Mac's address moved (a new hotel, a new lease): the moment the road takes the relay, and every
        // minute while it stays there, the bridge is asked where it is now and the app goes back to the address it finds
        .onReceive(RoadWatch.shared.$road.removeDuplicates()) { r in if r == .relay { Task { await AppProfiles.learnAddress(force: true) } } }
        .task { await AppProfiles.rediscoverLoop() }
        // story #325: a tap on the widget or the Live Activity opens its lane
        // story #512: a picture from another app's share sheet waits in Chat's tray
        .onOpenURL { url in if let a = ShellRouter.picture(from: url) ?? LiveActivityHost.action(url) { ShellRouter.shared.send(a) } }
        // Every status read keeps this address's answer for the next decision.
        .onChange(of: ai.monitor.caps) { Shell.rememberIfCurrent(ai.monitor.caps, for: ChatAppHost.config().baseURL) }
    }

    private func decide(learn: Bool = false) async {
        if !ChatAppHost.hostedTests, UserDefaults.standard.string(forKey: DemoMode.profileKey) != nil { DemoMode.resume() }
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
                }
                // to-do #352: Settings is the board's own (Profiles: another profile's bridge may serve the board)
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
                CardsButton(monitor: model.monitor, link: RelayBoard.link) { cards = true }
                if model.monitor.halt == .token {
                    Button { settings = true } label: {
                        HStack(spacing: 8) {
                            Text("Your Mac wants a password. Type it in Settings.").foregroundStyle(RoundhouseTheme.text)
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
            CardsSheet(model: model, link: RelayBoard.link) { cards = false }
        }
        .sheet(isPresented: $settings, onDismiss: { AppProfiles.shared.capture(); retry() }) {
            // to-do #352: the board's Settings, the same page as everywhere (its Close closes the sheet)
            BoardSettingsSheet { settings = false }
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
                await RelayBoard.refreshCards(model.monitor)
                let base = ChatAppHost.config().baseURL
                Shell.rememberIfCurrent(model.monitor.caps, for: base)
                if Shell.seen(base) == true { retry(); return }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }
}

/// First-run setup (the App Store build has no built-in address): what the app is for, Connect to your Mac (the board's
/// Settings, where a relay pairing or an address is added) and Try the demo (DemoMode: made-up rows from a stub bridge
/// inside the app, for someone with no Mac yet, an App Store reviewer among them). RoundhouseUI tokens, as the old-bridge
/// page: `panel` with a 1px `grid` line, `accent` for the primary button, every target at least 44 pt.
struct FirstRunView: View {
    /// Setup is done (a profile was added or the demo started): the window decides again.
    var done: () -> Void
    @State private var settings = false
    static let guide = URL(string: "https://github.com/joshcough/roundhouse#readme")!

    var body: some View {
        ZStack {
            RoundhouseTheme.background.ignoresSafeArea()
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Image("Mascot").resizable().interpolation(.none).frame(width: 48, height: 48).accessibilityHidden(true)
                    Text("Connect Roundhouse to your Mac").font(.title3.weight(.semibold)).foregroundStyle(RoundhouseTheme.text)
                        .accessibilityAddTraits(.isHeader)
                    Text("Roundhouse shows what Claude Code is doing on your Mac: its chat, the agents at work, your to-dos and pull requests. It asks you before a command runs.")
                        .font(.body).foregroundStyle(RoundhouseTheme.text).fixedSize(horizontal: false, vertical: true)
                    Text("It needs the free Roundhouse bridge on that Mac. Then pair this \(DictationPrivacy.deviceWord) with the code the Mac shows, or type its address.")
                        .font(.body).foregroundStyle(RoundhouseTheme.text).fixedSize(horizontal: false, vertical: true)
                    VStack(spacing: 8) {
                        Button { settings = true } label: {
                            Text("Connect to your Mac").fontWeight(.semibold).foregroundStyle(.white)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(RoundhouseTheme.accent, in: RoundedRectangle(cornerRadius: 10))
                        }
                        .accessibilityIdentifier("shell.setup.connect")
                        Button { if DemoMode.enter() { AppProfiles.shared.capture() }; done() } label: {
                            Text("Try the demo").foregroundStyle(RoundhouseTheme.text)
                                .frame(maxWidth: .infinity, minHeight: 44)
                                .background(RoundedRectangle(cornerRadius: 10).fill(ChatScreen.panel2)
                                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(RoundhouseTheme.grid, lineWidth: 1)))
                        }
                        .accessibilityIdentifier("shell.setup.demo")
                    }
                    .padding(.top, 4)
                    Text("The demo runs on this \(DictationPrivacy.deviceWord) with made-up rows; nothing is sent anywhere. Leave it in Settings, Connection.")
                        .font(.footnote).foregroundStyle(RoundhouseTheme.dim).fixedSize(horizontal: false, vertical: true)
                    Link("How to set up the bridge on your Mac", destination: Self.guide)
                        .font(.footnote).foregroundStyle(RoundhouseTheme.accent).frame(minHeight: 44)
                        .accessibilityIdentifier("shell.setup.guide")
                }
                .padding(16)
                .frame(maxWidth: 480, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 12).fill(RoundhouseTheme.panel)
                    .overlay(RoundedRectangle(cornerRadius: 12).stroke(RoundhouseTheme.grid, lineWidth: 1)))
                .padding(16)
                .frame(maxWidth: .infinity)
            }
            .scrollBounceBehavior(.basedOnSize)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("shell.setup")
        .sheet(isPresented: $settings, onDismiss: { AppProfiles.shared.capture(); done() }) {
            // the board's Settings: Connection's Add profile (relay pairing or an address), and Try the demo there too
            BoardSettingsSheet { settings = false }
                .settingsPageSizing()
                .roundhouseTheme(forceDark: true)
        }
    }
}
