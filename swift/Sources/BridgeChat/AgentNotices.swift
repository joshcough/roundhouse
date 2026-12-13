import Foundation
#if canImport(UserNotifications)
import UserNotifications
#endif
#if canImport(UIKit)
import UIKit
#endif

/// Notifications in the app (docs/plans/2026-12-11-app-parity.md, section 3 and its review): while his switch is on, this
/// device long-polls GET /v1/board/notices (as the board's board/static/notify.js) and posts its own notification when an
/// agent finishes or Claude asks; its ack stops the bridge's own Mac notification. The notification centre's delegate stays
/// the host app's (a tap goes through `BridgePush.didReceive`, which opens the AI window).

/// One notice from the bridge.
public struct AgentNotice: Decodable, Equatable, Sendable {
    public var n: Int
    public var at: Double?
    /// done | failed | question | ask
    public var kind: String
    public var agent: String?
    public var title: String?
    public var body: String?
    public var ask: String?
    /// The card's app (card notices only).
    public var app: String?
    /// APNs sends this card to that app's devices.
    public var pushed: Bool?

    public init(n: Int, kind: String, agent: String? = nil, title: String? = nil, body: String? = nil,
                ask: String? = nil, app: String? = nil, pushed: Bool? = nil) {
        self.n = n; self.kind = kind; self.agent = agent; self.title = title; self.body = body
        self.ask = ask; self.app = app; self.pushed = pushed
    }
}

/// GET /v1/board/notices' answer.
public struct NoticePage: Decodable, Equatable, Sendable {
    public var last: Int
    public var boot: String
    public var notices: [AgentNotice]
    public init(last: Int, boot: String, notices: [AgentNotice]) { self.last = last; self.boot = boot; self.notices = notices }

    enum CodingKeys: String, CodingKey { case last, boot, notices }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        last = try c.decode(Int.self, forKey: .last)
        boot = (try? c.decode(String.self, forKey: .boot)) ?? ""
        notices = (try? c.decode([AgentNotice].self, forKey: .notices)) ?? []
    }
}

/// The cursor and ack of the loop (pure). First call: no query, the head (nothing old is shown). A new bridge start (boot)
/// resets it: its numbers begin again. `ack` is the highest notice this device handled (shown, or left to APNs).
public struct NoticeCursor: Equatable, Sendable {
    public private(set) var last: Int?
    public private(set) var boot = ""
    public private(set) var acked = 0
    public init() {}

    public func query(wait: Int = 25) -> String {
        guard let last else { return "" }
        let b = boot.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? boot
        return "?since=\(last)&boot=\(b)&ack=\(acked)&wait=\(min(25, max(0, wait)))"
    }

    /// Takes an answer; returns the notices to handle (none for the head or from another bridge start).
    public mutating func take(_ p: NoticePage) -> [AgentNotice] {
        let fresh = last != nil && p.boot == boot
        if p.boot != boot { acked = 0 }
        last = p.last; boot = p.boot
        return fresh ? p.notices.filter { $0.n > acked }.sorted { $0.n < $1.n } : []
    }

    public mutating func handled(_ n: Int) { acked = max(acked, n) }
}

/// The words under the switch.
public enum AgentNoticesStatus: Equatable, Sendable {
    case off, on, deniedInSettings, needsNewerBridge
    public var words: String {
        switch self {
        case .off: return "Off"
        case .on: return "On"
        case .deniedInSettings: return PushStatus.deniedInSettings.words
        case .needsNewerBridge: return "Needs a newer bridge"
        }
    }
}

/// One notification to post.
public struct NoticeRequest: Equatable, Sendable {
    public var id: String
    public var title: String
    public var body: String
    public var userInfo: [String: String]
    /// The default sound (failed / question / ask); none for done.
    public var sound: Bool
}

public enum AgentNoticeRules {
    /// Done / failed always. A card (question / ask) is left out only when APNs pushed it to this app's devices and this
    /// device's push is on (token registered, not muted, permission allowed): APNs already showed it (review item 4).
    public static func shouldShow(_ n: AgentNotice, ownApp: String, devicePushOn: Bool) -> Bool {
        switch n.kind {
        case "question", "ask":
            let mine = !(n.app ?? "").isEmpty && n.app == ownApp
            return !((n.pushed ?? false) && mine && devicePushOn)
        default: return true
        }
    }

    public static func identifier(boot: String, n: Int) -> String { "nr-notice-\(boot)-\(n)" }

    public static func request(_ n: AgentNotice, boot: String) -> NoticeRequest {
        var info: [String: String] = [:]
        if let a = n.agent, !a.isEmpty { info["agent"] = a }
        let title = (n.title ?? "").isEmpty ? "Claude" : n.title!
        return NoticeRequest(id: identifier(boot: boot, n: n.n), title: title, body: n.body ?? "", userInfo: info, sound: n.kind != "done")
    }
}

/// The system half, so tests need no notification centre.
@MainActor public protocol NoticeSystem: AnyObject {
    func authorization() async -> PushAuth
    func requestAuthorization() async -> Bool
    /// Posts it; false when the system refused.
    func post(_ r: NoticeRequest) async -> Bool
}

#if canImport(UserNotifications)
@MainActor final class SystemNotices: NoticeSystem {
    func authorization() async -> PushAuth {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: return .notDetermined
        case .denied: return .denied
        default: return .allowed
        }
    }
    func requestAuthorization() async -> Bool {
        (try? await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound, .badge])) ?? false
    }
    func post(_ r: NoticeRequest) async -> Bool {
        let c = UNMutableNotificationContent()
        c.title = r.title; c.body = r.body; c.userInfo = r.userInfo
        if r.sound { c.sound = .default }
        do { try await UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: r.id, content: c, trigger: nil)); return true }
        catch { return false }
    }
}
#else
@MainActor final class SystemNotices: NoticeSystem {
    func authorization() async -> PushAuth { .denied }
    func requestAuthorization() async -> Bool { false }
    func post(_ r: NoticeRequest) async -> Bool { false }
}
#endif

/// The loop. One per process (`shared`); an AI window attaches the bridge config. Mac build: polls while the process runs;
/// iPad / iPhone: only while the app is in front. Never polls or asks permission under tests (`BridgePush.testLaunch`).
@MainActor @Observable public final class AgentNotices {
    public static let shared = AgentNotices(allowed: !BridgePush.testLaunch() && NSClassFromString("XCTestCase") == nil)   // swift test sets no XCTest env
    /// Device-local, default off.
    public static let onKey = "BridgeChat.agentNotices"

    public private(set) var status: AgentNoticesStatus = .off
    public private(set) var running = false

    @ObservationIgnored var system: NoticeSystem
    @ObservationIgnored var defaults: UserDefaults
    @ObservationIgnored var transportFactory: () -> ChatTransport = { URLSessionTransport() }
    @ObservationIgnored var devicePushOn: () async -> Bool
    /// Seconds to wait after the n-th failure in a row (notify.js: 2 s more each time, at most 30).
    @ObservationIgnored var backoff: (Int) -> Double = { min(30, 2 * Double($0)) }
    @ObservationIgnored var isMac = ProcessInfo.processInfo.isiOSAppOnMac
    @ObservationIgnored var foreground = true
    private let allowed: Bool
    @ObservationIgnored private var config: (() -> BridgeConfig)?
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var stopped = false
    @ObservationIgnored private var observers: [NSObjectProtocol] = []

    init(allowed: Bool, system: NoticeSystem? = nil, defaults: UserDefaults = .standard, devicePushOn: (() async -> Bool)? = nil) {
        self.allowed = allowed
        self.system = system ?? SystemNotices()
        self.defaults = defaults
        self.devicePushOn = devicePushOn ?? {
            let p = BridgePush.shared
            guard p.enabled, p.token != nil, !p.muted else { return false }
            return await p.system.authorization() == .allowed
        }
        #if canImport(UIKit)
        if allowed {
            let nc = NotificationCenter.default
            observers.append(nc.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.foreground = false; self?.sync() }
            })
            observers.append(nc.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.foreground = true; self?.sync() }
            })
        }
        #endif
    }

    /// The switch (device-local).
    public var on: Bool { defaults.bool(forKey: Self.onKey) }

    /// An AI window's bridge (the latest wins). Starts the loop when the switch is on.
    public func attach(config: @escaping () -> BridgeConfig) {
        self.config = config
        sync()
    }

    /// His switch. On asks the notification permission (a user action, never at launch). Returns the status to show.
    @discardableResult
    public func setOn(_ on: Bool) async -> AgentNoticesStatus {
        defaults.set(on, forKey: Self.onKey)
        stopped = false
        if on, allowed, await system.authorization() == .notDetermined { _ = await system.requestAuthorization() }
        stop()
        sync()
        return await refreshStatus()
    }

    /// The status line now (the permission may have changed in Settings).
    @discardableResult
    public func refreshStatus() async -> AgentNoticesStatus {
        if !on { status = .off }
        else if stopped { status = .needsNewerBridge }
        else if allowed, await system.authorization() == .denied { status = .deniedInSettings }
        else { status = .on }
        if on, !stopped, status == .on { sync() }   // allowed again in Settings
        return status
    }

    /// Starts or stops the loop to match the switch, the app's state and the bridge.
    func sync() {
        let want = allowed && on && config != nil && !stopped && (isMac || foreground)
        if want, task == nil { start() } else if !want { stop() }
    }

    func stop() { task?.cancel(); task = nil; running = false }

    private func start() {
        guard let config else { return }
        running = true
        task = Task { [weak self] in
            await self?.run(config)
            if let self, !Task.isCancelled { self.task = nil; self.running = false }
        }
    }

    private func run(_ config: () -> BridgeConfig) async {
        guard await system.authorization() == .allowed else {
            if on, await system.authorization() == .denied { status = .deniedInSettings }
            return
        }
        var cfg = config()
        var client = BridgeClient(config: cfg, transport: transportFactory())   // one for the loop; a new one only when Settings change the bridge
        var cursor = NoticeCursor()
        var fails = 0
        while !Task.isCancelled {
            let now = config()
            if now.baseURL != cfg.baseURL || now.token != cfg.token || now.appId != cfg.appId {
                cfg = now; client = BridgeClient(config: cfg, transport: transportFactory()); cursor = NoticeCursor()
            }
            do {
                let page = try await client.notices(cursor.query())
                if Task.isCancelled { return }
                fails = 0
                let todo = cursor.take(page)
                if todo.isEmpty { continue }
                let pushOn = await devicePushOn()
                for n in todo {
                    if AgentNoticeRules.shouldShow(n, ownApp: cfg.appId, devicePushOn: pushOn) {
                        if await system.post(AgentNoticeRules.request(n, boot: page.boot)) { cursor.handled(n.n) }   // only what was shown is acked: the rest goes to the Mac
                    } else { cursor.handled(n.n) }   // APNs showed it here
                }
            } catch BridgeError.http(let code, _) where code == 401 || code == 403 || code == 404 {
                stopped = true; status = .needsNewerBridge
                return
            } catch {
                if Task.isCancelled || BridgeClient.isCancellation(error) { return }
                fails += 1
                let s = backoff(fails)
                if s > 0 { try? await Task.sleep(nanoseconds: UInt64(s * 1_000_000_000)) }
            }
        }
    }
}
