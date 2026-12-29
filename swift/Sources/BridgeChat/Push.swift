import Foundation
#if canImport(UserNotifications)
import UserNotifications
#endif
#if canImport(UIKit)
import UIKit
#endif
import os

/// The push permission as far as the panel cares.
public enum PushAuth: Equatable, Sendable { case notDetermined, allowed, denied }

/// The one status line under Settings' Notifications switch (#1475).
public enum PushStatus: Equatable, Sendable {
    case on, offInApp, deniedInSettings, notSetUpOnMac
    public var words: String {
        switch self {
        case .on: return "On"
        case .offInApp: return "Off in this app"
        case .deniedInSettings: return "Off in iPhone Settings"
        case .notSetUpOnMac: return "Not set up on the Mac"
        }
    }
}

/// What the app found on its icon as it came up, and the last number it put there itself (nil: never). Different: something
/// else set it (to-do #3415).
public struct IconFound: Equatable, Sendable {
    public var showed: Int, lastSet: Int?
    /// To-do #3668, to tell who set it: what the icon read right after the app's own last number, and how many minutes ago
    /// that was; iOS woke the closed app (else he opened it); the first look of this process; another build than the one
    /// that set the number; how many other Macs the app knows.
    var readBack: Int?, minutes: Int?, woken = false, newProcess = false, newBuild = false, otherMacs: Int?
    /// The notifications waiting or on the Lock Screen that carry a number; nil: not looked at.
    var notices: [NoticeNumber]?
    /// To-do #3829, the registration with Apple as this look began: registered or not; minutes since the app last
    /// unregistered (nil: never); what iOS answered right after that (true: still registered); the number the app's own
    /// notification keeps on the icon (`keepIcon`; nil: none).
    var registered: Bool?, unregisteredAgo: Int?, stillAfter: Bool?, kept: Int?
    var query: String {
        var q = "&icon=\(max(0, showed))" + (lastSet.map { "&set=\($0)" } ?? "")
        if let readBack { q += "&back=\(max(0, readBack))" }
        if let minutes { q += "&ago=\(max(0, minutes))" }
        q += "&how=" + (woken ? "wake" : "open") + (newProcess ? "&fresh=1" : "") + (newBuild ? "&build=1" : "")
        if let otherMacs { q += "&macs=\(otherMacs)" }
        if let registered { q += "&reg=\(registered ? 1 : 0)" }
        if let unregisteredAgo { q += "&unreg=\(max(0, unregisteredAgo))" + (stillAfter.map { "&still=\($0 ? 1 : 0)" } ?? "") }
        if let kept { q += "&kept=\(max(0, kept))" }
        if let notices { q += "&notes=" + (notices.isEmpty ? "none" : notices.prefix(5).map(\.word).joined(separator: ",")) }
        return q
    }
}

/// A notification of this app that carries a number for the icon (to-do #3668): the number, whether it still waits, the
/// profile (Mac) it is from and its age. Never its words.
public struct NoticeNumber: Equatable, Sendable {
    public var badge: Int, waiting: Bool, profile: String?, live: Bool, minutes: Int
    /// "d15-3F2A-o-32": delivered, 15, the profile id's last four, another Mac's (l: the live one's), 32 minutes ago.
    var word: String {
        let id = (profile ?? "").filter { $0.isASCII && ($0.isLetter || $0.isNumber) }.suffix(4)
        return "\(waiting ? "w" : "d")\(min(max(0, badge), 99999))-\(id.isEmpty ? "none" : String(id))-\(live ? "l" : "o")-\(min(max(0, minutes), 99999))"
    }
}

/// The system half of push, so tests need no notification centre.
@MainActor public protocol PushSystem: AnyObject {
    func authorization() async -> PushAuth
    func requestAuthorization() async -> Bool
    func registerForRemoteNotifications()
    func unregisterForRemoteNotifications()
    /// iOS's own word on that registration; nil: not known here.
    var isRegistered: Bool? { get }
    /// Once a minute iOS itself puts `n` on the icon, also while the app is closed (to-do #3829); nil: no longer.
    func keepBadge(_ n: Int?, done: @escaping @MainActor () -> Void)
    /// The app icon's number (0 clears it). `done`: iOS answered; its reason when it did not take the number.
    func setBadge(_ n: Int, done: @escaping @MainActor (String?) -> Void)
    /// The number the icon shows now, whoever set it; nil: not known here.
    var badgeNow: Int? { get }
    /// This app's notifications that carry a number, waiting or delivered (to-do #3668); `live`: the live profile's id.
    func noticeNumbers(live: String?) async -> [NoticeNumber]
    /// Notifications on the Lock Screen that carry a number and are from a Mac not in `known` go away (to-do #3677).
    func removeStrangers(known: Set<String>) async
    /// A notification of ours still waiting keeps everything but its number: it would put an old one on the icon.
    func dropWaitingNumbers() async
    /// A local notification (the "Couldn't send" fallback of a notification's Allow / Deny).
    func notify(title: String, body: String, userInfo: [String: String])
}

/// Allow / Deny on a card's notification (2026-12-09 plan O1). The bridge puts `category: NR_ASK` on permission and blocked
/// cards only; the app registers the category with these two actions (`BridgePush.askCategory`).
/// A device that reaches the bridge through the phone relay gets `NR_ASK_APP` instead (to-do #337): there the answer must
/// be signed by the approve key behind Face ID, which a button running in the background cannot show, so its two buttons
/// open the app on that card (`BridgePush.askAppCategory`, `PushOpenCard`).
public enum PushAction {
    public static let category = "NR_ASK"
    public static let allow = "NR_ALLOW"
    public static let deny = "NR_DENY"
    public static let appCategory = "NR_ASK_APP"
    public static let allowInApp = "NR_ALLOW_APP"
    public static let denyInApp = "NR_DENY_APP"
    /// The app's own notification that only holds the icon's number (`BridgePush.keepIcon`): never shown, never traced.
    public static let iconKeeper = "bridge-icon-keeper"

    /// The decision one action asks for: the card id from the push's `ask`, allow or deny, and whether the app decides it
    /// (NR_ASK_APP's buttons) or the bridge's decision listener does. nil for any other action (the plain tap, a dismiss)
    /// or a push without a card id.
    public static func decision(actionId: String, userInfo: [AnyHashable: Any]) -> (id: String, allow: Bool, inApp: Bool)? {
        guard [allow, deny, allowInApp, denyInApp].contains(actionId), let id = userInfo["ask"] as? String, !id.isEmpty else { return nil }
        return (id, actionId == allow || actionId == allowInApp, actionId == allowInApp || actionId == denyInApp)
    }

    /// The profile a push came from (the bridge echoes the id its registration named; to-do #329), nil when none.
    public static func profile(_ userInfo: [AnyHashable: Any]) -> String? {
        guard let p = userInfo["profile"] as? String, !p.isEmpty, p.count <= 64 else { return nil }
        return p
    }

    /// A notification with a number for the icon from a Mac the app does not know, or from one that names none (to-do
    /// #3677). Every Mac the app registers with names its profile, and the app's own notifications carry no number.
    static func isStrangers(badge: Int?, userInfo: [AnyHashable: Any], known: Set<String>) -> Bool {
        guard badge != nil else { return false }
        return !(profile(userInfo).map(known.contains) ?? false)
    }

    /// A to-do id from a "Your turn" push (`todo`, a JSON number), nil otherwise.
    public static func todo(_ userInfo: [AnyHashable: Any]) -> Int? {
        if let n = userInfo["todo"] as? Int { return n }
        if let n = userInfo["todo"] as? NSNumber { return n.intValue }
        if let t = userInfo["todo"] as? String { return Int(t) }
        return nil
    }
}

/// How a decision sent from a notification ended.
public enum PushDecideOutcome: Equatable, Sendable {
    /// The bridge took it.
    case sent
    /// The card was already decided, expired or gone (409 / 404 / 410): nothing to say.
    case settled
    /// It did not go through (no bridge saved, no decision listener, the Mac unreachable, refused): the fallback notice.
    case failed
}

/// The live profile as push needs it (to-do #329): its id and name (the bridge puts the name on every push as the alert's
/// subtitle, and echoes the id), whether its notifications are on (Settings › Profiles), and whether the app reaches it
/// through the phone relay (its cards' buttons then open the app, #337).
public struct PushProfile: Equatable, Sendable {
    public var id: String
    public var label: String
    public var on: Bool
    public var relay: Bool
    public init(id: String, label: String, on: Bool = true, relay: Bool = false) { self.id = id; self.label = label; self.on = on; self.relay = relay }
}

/// A card to open from Allow or Deny on its notification (to-do #337, NR_ASK_APP): the app shows it and starts that answer
/// at once, signed by the approve key, so Face ID is the only step left. `profile` names the bridge it came from.
public struct PushOpenCard: Equatable, Sendable {
    public let ask: String
    public let allow: Bool
    public let profile: String?
    public init(ask: String, allow: Bool, profile: String? = nil) { self.ask = ask; self.allow = allow; self.profile = profile }

    /// What the cards sheet does with the prompts it has now: answer that card (Face ID asks), say why it cannot be
    /// allowed here (its text was cut: only Deny, or the Mac), or wait for it to come through the relay.
    public enum Step: Equatable { case answer(PhoneRelay.Prompt, allow: Bool), allowOnMac(PhoneRelay.Prompt), wait }
    public func step(_ prompts: [PhoneRelay.Prompt]) -> Step {
        guard let pr = prompts.first(where: { $0.ask == ask }) else { return .wait }
        return allow && !pr.allowable ? .allowOnMac(pr) : .answer(pr, allow: allow)
    }
    /// How long the sheet waits for the card before saying it is gone (answered elsewhere, or expired).
    public static let wait: TimeInterval = 15
    public static let goneWords = "That card was already answered, or it expired."
}

#if canImport(UserNotifications) && canImport(UIKit)
@MainActor final class SystemPush: PushSystem {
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
    func registerForRemoteNotifications() { UIApplication.shared.registerForRemoteNotifications() }
    func unregisterForRemoteNotifications() { UIApplication.shared.unregisterForRemoteNotifications() }
    var isRegistered: Bool? { UIApplication.shared.isRegisteredForRemoteNotifications }
    func keepBadge(_ n: Int?, done: @escaping @MainActor () -> Void) {
        let c = UNUserNotificationCenter.current(), id = PushAction.iconKeeper
        guard let n else { c.removePendingNotificationRequests(withIdentifiers: [id]); return done() }
        let m = UNMutableNotificationContent()
        m.badge = NSNumber(value: n)   // nothing else: no words, no sound, so nothing shows but the number
        // a repeating trigger takes 60 seconds at the least; the same id replaces the one before
        c.add(UNNotificationRequest(identifier: id, content: m, trigger: UNTimeIntervalNotificationTrigger(timeInterval: 60, repeats: true))) { _ in
            Task { @MainActor in done() }
        }
    }
    func setBadge(_ n: Int, done: @escaping @MainActor (String?) -> Void) {
        UNUserNotificationCenter.current().setBadgeCount(n) { e in
            let why = e?.localizedDescription
            Task { @MainActor in done(why) }
        }
    }
    func noticeNumbers(live: String?) async -> [NoticeNumber] {
        let c = UNUserNotificationCenter.current(), now = Date()
        func number(_ r: UNNotificationRequest, waiting: Bool, at: Date) -> NoticeNumber? {
            guard r.identifier != PushAction.iconKeeper, let n = r.content.badge?.intValue else { return nil }
            let p = PushAction.profile(r.content.userInfo)
            return NoticeNumber(badge: n, waiting: waiting, profile: p, live: p != nil && p == live, minutes: Int(now.timeIntervalSince(at) / 60))
        }
        let waiting = await c.pendingNotificationRequests().compactMap { number($0, waiting: true, at: now) }
        return waiting + (await c.deliveredNotifications()).sorted { $0.date > $1.date }.compactMap { number($0.request, waiting: false, at: $0.date) }
    }
    func removeStrangers(known: Set<String>) async {
        let c = UNUserNotificationCenter.current()
        let ids = await c.deliveredNotifications().map(\.request)
            .filter { $0.identifier != PushAction.iconKeeper }
            .filter { PushAction.isStrangers(badge: $0.content.badge?.intValue, userInfo: $0.content.userInfo, known: known) }.map(\.identifier)
        if !ids.isEmpty { c.removeDeliveredNotifications(withIdentifiers: ids) }
    }
    func dropWaitingNumbers() async {
        let c = UNUserNotificationCenter.current()
        for r in await c.pendingNotificationRequests() where r.content.badge != nil && r.identifier != PushAction.iconKeeper {
            guard let m = r.content.mutableCopy() as? UNMutableNotificationContent else { continue }
            m.badge = nil
            try? await c.add(UNNotificationRequest(identifier: r.identifier, content: m, trigger: r.trigger))   // the same id: replaced, not doubled
        }
    }
    // the one way iOS has to read the number (setBadgeCount only writes it)
    var badgeNow: Int? { UIApplication.shared.applicationIconBadgeNumber }
    func notify(title: String, body: String, userInfo: [String: String]) {
        let c = UNMutableNotificationContent()
        c.title = title; c.body = body; c.userInfo = userInfo; c.sound = .default
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: "bridge-push-fallback-" + UUID().uuidString, content: c, trigger: nil))
    }
}
#else
@MainActor final class SystemPush: PushSystem {
    func authorization() async -> PushAuth { .denied }
    func requestAuthorization() async -> Bool { false }
    func registerForRemoteNotifications() {}
    func unregisterForRemoteNotifications() {}
    var isRegistered: Bool? { nil }
    func keepBadge(_ n: Int?, done: @escaping @MainActor () -> Void) { done() }
    func removeStrangers(known: Set<String>) async {}
    func setBadge(_ n: Int, done: @escaping @MainActor (String?) -> Void) {}
    var badgeNow: Int? { nil }
    func noticeNumbers(live: String?) async -> [NoticeNumber] { [] }
    func dropWaitingNumbers() async {}
    func notify(title: String, body: String, userInfo: [String: String]) {}
}
#endif

/// Apple Push for permission cards (#1093). Opt-in: an app calls `BridgePush.enable()` once at launch and forwards
/// two app-delegate callbacks (`didRegister`, `didFail`). The notification permission is asked the first time a card
/// arrives or the AI panel is open, never at launch. The device token goes to the bridge (POST /v1/apns/register), which
/// pushes a new card to every device of the card's app. Tapping the notification opens the app and posts
/// `openAINotification`, so a host can show its AI panel where the card is.
@MainActor public final class BridgePush {
    public static let shared = BridgePush()
    static let tokenKey = "bridgePushToken"
    /// The app's own Notifications switch, off (#1475: allowed in iOS, silenced here). Sent with every registration.
    static let mutedKey = "bridgePushMuted"
    /// Posted (main queue) when the user taps a card's notification; `userInfo["ask"]` is the card id when the push carried one,
    /// `userInfo["todo"]` (Int) the to-do of a "Your turn" push (the AI window opens its To-do panel on that row).
    public static let openAINotification = Notification.Name("BridgePush.openAI")
    /// The last saved bridge address and app id (written on every status poll), so a notification's Allow / Deny can reach
    /// the bridge from a launch that never showed a window. The token stays where Settings keeps it (`bridgeToken`).
    static let baseKey = "bridgePushBase", appKey = "bridgePushApp"
    /// Set once this install has asked iOS for the badge. A device that allowed notifications before the badge existed
    /// (alert + sound only) shows no number at all until the permission is asked again with it; asking again when already
    /// allowed shows no alert (code review of #2006).
    static let badgeAskedKey = "bridgePushBadgeAsked"
    /// A "Your turn" tap that arrived before any AI window existed (a cold launch): the first window takes it.
    public var pendingTodo: Int?
    /// Allow or Deny pressed on a relay card's notification (#337): the cards sheet takes it once (`takeOpenCard`).
    public private(set) var openCard: PushOpenCard?
    /// The app's live profile (to-do #329), read at every registration; nil: an app with no profiles (no profile fields).
    public var profile: (@MainActor () -> PushProfile?)?
    /// The app does not know its profiles yet (the device was locked, to-do #3588): no bridge is told anything until it does.
    public var profilesUnread: (@MainActor () -> Bool)?
    /// A profile's own bridge, by the id a push carries, for Allow / Deny from a profile that is not the live one; nil:
    /// the live one's (as saved by the last poll).
    public var profileConfig: (@MainActor (String) -> BridgeConfig?)?
    /// Story #325: each status read's `activity` (BridgeMonitor), for a host's Live Activity and widgets. nil: no host wants it.
    public var onActivity: (@MainActor (BridgeActivity) -> Void)?
    /// Story #325: the registration's `la` object (the Live Activity switches and tokens), sent only to the live profile's
    /// bridge (`post`), never to another profile's (`register(elsewhere:)`): two bridges pushing their own numbers to one
    /// activity would make it flip between them. nil: none.
    public var registrationExtra: (@MainActor () -> [String: Any]?)?
    /// Before the one retry of a decision sent from a notification (tests: 0).
    var decideRetryDelay: TimeInterval = 1
    private static let log = Logger(subsystem: "BridgeChat", category: "icon-number")
    private var badgeShown: Int?
    /// Kept across launches (to-do #3415): the last number this app put on the icon, and when a bridge last said it.
    static let badgeSetKey = "bridgePushBadgeSet", badgeSaidAtKey = "bridgePushBadgeSaidAt"
    /// To-do #3668: when it was put there, what the icon read right after, and by which build.
    static let badgeSetAtKey = "bridgePushBadgeSetAt", badgeBackKey = "bridgePushBadgeBack", badgeBuildKey = "bridgePushBadgeBuild"
    /// How many Macs the app knows besides the live one (profiles; to-do #3668); nil: an app with none.
    public var otherMacs: (@MainActor () -> Int)?
    /// This build, by its program file's time (dev builds share one version number).
    var build: String = ((try? FileManager.default.attributesOfItem(atPath: Bundle.main.executablePath ?? ""))?[.modificationDate] as? Date).map { String(Int($0.timeIntervalSince1970)) } ?? ""
    private var lookedInProcess = false
    /// Numbers on their way to iOS (`landed`).
    private var landing = 0
    /// A number no bridge has confirmed for this long is taken off.
    static let badgeOld: TimeInterval = 6 * 3600
    /// What was on the icon as this visit began, until a bridge has been told.
    private(set) var iconFound: IconFound?
    private var iconLooked = false
    func iconFoundSaid() { iconFound = nil }
    /// Once a visit, before this visit's first number goes on the icon.
    func lookAtIcon(woken: Bool = false) {
        guard enabled, !iconLooked else { return }
        iconLooked = true
        iconFound = system.badgeNow.map { n in
            var f = IconFound(showed: n, lastSet: defaults.object(forKey: Self.badgeSetKey) as? Int)
            f.readBack = defaults.object(forKey: Self.badgeBackKey) as? Int
            if let at = defaults.object(forKey: Self.badgeSetAtKey) as? Double { f.minutes = Int((clock().timeIntervalSince1970 - at) / 60) }
            f.woken = woken; f.newProcess = !lookedInProcess
            f.newBuild = defaults.string(forKey: Self.badgeBuildKey).map { $0 != build } ?? false
            f.otherMacs = otherMacs?()
            f.registered = system.isRegistered
            if let at = defaults.object(forKey: Self.unregisteredAtKey) as? Double {
                f.unregisteredAgo = Int((clock().timeIntervalSince1970 - at) / 60)
                f.stillAfter = defaults.object(forKey: Self.stillRegisteredKey) as? Bool
            }
            f.kept = defaults.object(forKey: Self.keptKey) as? Int
            return f
        }
        lookedInProcess = true
    }
    /// The notifications that carry a number, for the same trace; before the first status read of the visit.
    func lookAtNotices() async {
        guard enabled, iconFound != nil, iconFound?.notices == nil else { return }
        let seen = await system.noticeNumbers(live: liveProfile)
        iconFound?.notices = seen
        guard let f = iconFound, profilesUnread?() != true else { return }
        let known = knownProfiles?()
        let stranger = known.map { k in seen.contains { !$0.waiting && !($0.profile.map(k.contains) ?? false) } } ?? false
        // a push with a number and no words leaves no notification: with a Mac that cannot push, only a stranger sets one
        let changed = livePush == false && f.lastSet.map { $0 != f.showed } ?? false
        if stranger || changed { defaults.set(clock().timeIntervalSince1970, forKey: Self.strangerAtKey) }
    }

    // MARK: To-do #3829: the app's own number comes back by itself
    // Unregistering did not stop an unknown Mac's pushes on his phone, Apple gives the same address again after a new
    // registration, and an app cannot refuse or change a push that was not sent for it (`mutable-content`). A background
    // wake comes when iOS likes, half an hour or hours apart. A notification of the app's own needs none of that: iOS
    // delivers it with the app closed, and one with only a number changes only the icon. So where an unknown Mac was seen
    // and the live one cannot push (else its pushes' newer numbers would be overwritten), one repeats every minute.

    /// When a number from an unknown Mac was last seen, and the number held against it.
    static let strangerAtKey = "bridgePushStrangerAt", keptKey = "bridgePushKept"
    /// Held this long after the last sighting.
    static let strangerFor: TimeInterval = 14 * 86400
    /// When this app last unregistered, and whether iOS still called it registered right after.
    static let unregisteredAtKey = "bridgePushUnregisteredAt", stillRegisteredKey = "bridgePushStillRegistered"
    private var livePush: Bool? { (liveConfig?() ?? pushConfig()).flatMap { canPush($0) } }

    /// After every number and every word on push. Asks iOS only for a change: a new request starts its minute again.
    private func keepIcon() {
        guard enabled else { return }
        let seen = defaults.object(forKey: Self.strangerAtKey) as? Double
        let on = livePush == false && seen.map { clock().timeIntervalSince1970 - $0 < Self.strangerFor } ?? false
        let n = on ? defaults.object(forKey: Self.badgeSetKey) as? Int : nil
        guard n != defaults.object(forKey: Self.keptKey) as? Int || (n != nil && !keptInProcess) else { return }
        keptInProcess = n != nil
        if let n { defaults.set(n, forKey: Self.keptKey) } else { defaults.removeObject(forKey: Self.keptKey) }
        keeping += 1
        system.keepBadge(n) { [weak self] in if let self { keeping = max(0, keeping - 1) } }
    }
    /// Said to iOS by this process (a build before this one takes the number out of a waiting notification).
    private var keptInProcess = false
    private var keeping = 0
    /// The number is on the icon, or iOS refused it. iOS stops the app the moment a wake or a leave is over, so both wait
    /// for this first (at most 3 s; to-do #3668: they did not).
    func landed() async {
        for _ in 0..<60 where landing > 0 || keeping > 0 { try? await Task.sleep(nanoseconds: 50_000_000) }
    }
    /// The ids of every Mac the app knows, the live one too (to-do #3677); nil: an app with no profiles.
    public var knownProfiles: (@MainActor () -> Set<String>)?
    private var strangersCleared = false
    /// Once a visit: the Lock Screen keeps no numbered notification of a Mac the app does not know.
    func clearStrangers() async {
        guard enabled, !strangersCleared, let known = knownProfiles?(), profilesUnread?() != true else { return }
        strangersCleared = true
        await system.removeStrangers(known: known)
    }
    var clock: () -> Date = Date.init
    /// Why iOS last refused the number, so a refusal at every poll is one line in the log.
    private var badgeRefused: String?
    /// A bridge said its number during this visit (from the app coming up to the app leaving).
    private var badgeKnown = false
    /// Goes up with every answer to "he read the chat": a status asked for before it is older than what he has read.
    private var badgeReads = 0
    /// Goes up as the app comes up, so the last read of a visit he cut short by coming back changes nothing.
    private var visit = 0
    /// The live bridge as the app's settings have it now (an app with profiles: the last poll may be another profile's);
    /// nil: the last poll's.
    public var liveConfig: (@MainActor () -> BridgeConfig)?

    public private(set) var enabled = false
    public private(set) var token: String?
    /// The Notifications switch is off: the bridge keeps this device but pushes nothing to it.
    public private(set) var muted: Bool
    /// The bridge's last word on whether push is set up on the Mac (nil until a registration got through).
    public private(set) var bridgePushOn: Bool?
    var system: PushSystem
    var defaults: UserDefaults
    var bundleId: String
    var environment: String
    private var asked = false, registered = false, posting = false
    /// This launch told iOS the app takes no remote notifications (to-do #3677).
    private var unregistered = false
    /// The bridge that last said whether it can push, and its word ("<profile id, else address>|1"), for an older bridge
    /// that says it only in its answer to the registration: without it every launch would register and unregister.
    static let canPushKey = "bridgePushCan"

    // MARK: To-do #3677: registered with Apple only while the live Mac can push
    // A Mac the app no longer knows kept the phone's push address and went on sending notifications with its own number.
    // The app cannot tell it anything, but an app that takes no remote notifications gets none from any Mac. With a live
    // Mac that has no key there is nothing to lose: what still works is all local (docs/apns.md).

    /// What the live Mac last said, by its status or by its answer to the registration; nil: nothing (as before: registered).
    private func canPush(_ c: BridgeConfig) -> Bool? {
        let who = profile?()?.id ?? c.baseURL.absoluteString
        switch defaults.string(forKey: Self.canPushKey) {
        case who + "|1": return true
        case who + "|0": return false
        default: return nil
        }
    }
    private func heardCanPush(_ can: Bool, _ c: BridgeConfig) {
        defaults.set((profile?()?.id ?? c.baseURL.absoluteString) + (can ? "|1" : "|0"), forKey: Self.canPushKey)
        bridgePushOn = can
        if !can { unregister() }
        keepIcon()
    }
    /// Once a visit and once a wake, whatever was set before: iOS keeps a registration from one launch to the next, and
    /// one call a launch did not stop the pushes (to-do #3829).
    private func unregister() {
        guard !unregistered || unregisteredVisit != visit else { return }
        unregistered = true; registered = false; unregisteredVisit = visit
        tellAppleNo()
    }
    private var unregisteredVisit = 0
    private func tellAppleNo() {
        system.unregisterForRemoteNotifications()
        defaults.set(clock().timeIntervalSince1970, forKey: Self.unregisteredAtKey)
        if let still = system.isRegistered { defaults.set(still, forKey: Self.stillRegisteredKey) } else { defaults.removeObject(forKey: Self.stillRegisteredKey) }
    }
    /// The registration this launch already delivered. In memory on purpose: the bridge prunes dead tokens and its
    /// devices.json can be wiped, so a device must re-register every launch (the bridge treats a repeat as a refresh).
    private var posted: String?

    init(system: PushSystem? = nil, defaults: UserDefaults = .standard, bundleId: String = Bundle.main.bundleIdentifier ?? "", environment: String? = nil) {
        self.system = system ?? SystemPush(); self.defaults = defaults; self.bundleId = bundleId
        #if DEBUG
        self.environment = environment ?? "development"
        #else
        self.environment = environment ?? "production"
        #endif
        token = defaults.string(forKey: Self.tokenKey)
        muted = defaults.bool(forKey: Self.mutedKey)
        defaults.removeObject(forKey: "bridgePushPosted")   // the permanent memo of earlier builds; see `posted`
    }

    /// Call once at launch. `environment` overrides the Debug=development / otherwise=production guess.
    public static func enable(environment: String? = nil) {
        if let tap = UITestLaunch.env("NR_PUSH_TAP"), let d = tap.data(using: .utf8),
           let info = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any] { shared.route(info) }   // UI tests: a simulated tap
        if testLaunch() { return }   // a system permission alert would block the UI tests
        shared.enabled = true
        if let environment { shared.environment = environment }
        #if canImport(UserNotifications) && canImport(UIKit)
        UNUserNotificationCenter.current().setNotificationCategories([askCategory, askAppCategory])
        Task { await shared.system.dropWaitingNumbers() }
        if shared.activeObserver == nil {
            shared.activeObserver = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { shared.badgeMayBeStale() }
            }
            NotificationCenter.default.addObserver(forName: UIApplication.willEnterForegroundNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { shared.arrived() }
            }
            NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { _ in
                MainActor.assumeIsolated { shared.leaveInBackground() }
            }
        }
        #endif
    }
    private var activeObserver: NSObjectProtocol?

    #if canImport(UserNotifications)
    /// NR_ASK (O1): Allow needs the device unlocked (Face ID / passcode: an Allow runs a command on the Mac) and never opens
    /// the app; Deny is destructive and needs no unlock.
    public nonisolated static var askCategory: UNNotificationCategory {
        let allow = UNNotificationAction(identifier: PushAction.allow, title: "Allow", options: [.authenticationRequired])
        let deny = UNNotificationAction(identifier: PushAction.deny, title: "Deny", options: [.destructive])
        return UNNotificationCategory(identifier: PushAction.category, actions: [allow, deny], intentIdentifiers: [], options: [])
    }

    /// NR_ASK_APP (to-do #337, a device on the relay): the answer is signed in the app by the approve key behind Face ID,
    /// which needs the app in front, so both buttons open it (on that card, the answer started); Allow also needs the
    /// device unlocked first.
    public nonisolated static var askAppCategory: UNNotificationCategory {
        let allow = UNNotificationAction(identifier: PushAction.allowInApp, title: "Allow", options: [.authenticationRequired, .foreground])
        let deny = UNNotificationAction(identifier: PushAction.denyInApp, title: "Deny", options: [.destructive, .foreground])
        return UNNotificationCategory(identifier: PushAction.appCategory, actions: [allow, deny], intentIdentifiers: [], options: [])
    }
    #endif

    /// The app delegate's `didReceive`: Allow / Deny decide the card here; a plain tap opens the card or the to-do.
    public static func didReceive(actionId: String, userInfo: [AnyHashable: Any]) async {
        await shared.handle(actionId: actionId, userInfo: userInfo)
    }

    func handle(actionId: String, userInfo: [AnyHashable: Any]) async {
        badgeMayBeStale()   // the push this answers carried its own badge
        if let d = PushAction.decision(actionId: actionId, userInfo: userInfo) {
            if d.inApp {   // #337: the app is coming to the front; the cards sheet starts this answer (Face ID)
                openCard = PushOpenCard(ask: d.id, allow: d.allow, profile: PushAction.profile(userInfo))
                route(userInfo)
                return
            }
            if await decideFromPush(id: d.id, allow: d.allow, profile: PushAction.profile(userInfo)) == .failed {
                var info = ["ask": d.id]
                if let p = PushAction.profile(userInfo) { info["profile"] = p }
                system.notify(title: "Couldn't send", body: "Couldn't send: open \(appName)", userInfo: info)
            }
            return
        }
        if [PushAction.allow, PushAction.deny, PushAction.allowInApp, PushAction.denyInApp].contains(actionId) { return }   // no card id: nothing to decide, nothing to open
        #if canImport(UserNotifications)
        if actionId == UNNotificationDismissActionIdentifier { return }
        #endif
        route(userInfo)
    }

    /// A plain tap: tell the windows which card or to-do it was about.
    func route(_ userInfo: [AnyHashable: Any]) {
        var info: [String: Any] = [:]
        if let t = PushAction.todo(userInfo) { info["todo"] = t; pendingTodo = t }
        else if let a = userInfo["ask"] as? String { info["ask"] = a }
        if let p = PushAction.profile(userInfo) { info["profile"] = p }   // a push from another profile: the app switches to it
        NotificationCenter.default.post(name: Self.openAINotification, object: nil, userInfo: info.isEmpty ? nil : info)
    }

    /// The card Allow or Deny was pressed for on its notification (#337), once: the cards sheet that shows it takes it.
    public func takeOpenCard() -> PushOpenCard? { defer { openCard = nil }; return openCard }

    /// The app's name in the fallback notice ("open Roundhouse").
    var appName: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String) ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? "the app"
    }

    /// The bridge as the last poll knew it, else as saved by an earlier launch; nil when this device never reached one.
    func pushConfig() -> BridgeConfig? {
        if let c = lastConfig { return c }
        guard let raw = defaults.string(forKey: Self.baseKey), let url = URL(string: raw) else { return nil }
        let tok = (defaults.string(forKey: "bridgeToken") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var c = BridgeConfig(baseURL: url, token: tok.isEmpty ? nil : tok, sessionKey: "push")
        if let app = defaults.string(forKey: Self.appKey) { c.appId = app }
        return c
    }

    /// Allow or Deny from the notification: the status for the decision listener, then the in-app card's own path
    /// (`BridgeMonitor.decideSending`, one retry). Never decides a card the bridge no longer has open (its 409 / 404).
    /// `profile`: the push's (to-do #329). A direct profile's own bridge (`profileConfig`, nil for one on the relay) goes
    /// straight to its address, never the relay road the live profile may be on; otherwise the live one's, its usual road.
    func decideFromPush(id: String, allow: Bool, profile: String? = nil) async -> PushDecideOutcome {
        let own = profile.flatMap { profileConfig?($0) }
        guard let c = own ?? pushConfig() else { return .failed }
        let make = { [transportFactory] in BridgeClient(config: c, transport: transportFactory(), direct: own != nil) }
        guard let s = try? await make().status(), let url = s.decideUrl else { return .failed }
        do {
            _ = try await BridgeMonitor.decideSending(make, id, allow: allow, url, retryDelay: decideRetryDelay)
            return .sent
        } catch BridgeError.http(409, _), BridgeError.http(404, _), BridgeError.http(410, _) {
            return .settled
        } catch {
            return .failed
        }
    }

    /// The icon's number (O5), set on every status poll; only a change reaches the system. One iOS refused (notifications
    /// not allowed yet) is not the one showing: it is logged and the next poll tries again.
    func setBadge(_ n: Int) {
        guard enabled else { return }
        badgeKnown = true
        defaults.set(clock().timeIntervalSince1970, forKey: Self.badgeSaidAtKey)
        show(n)
    }

    private func show(_ n: Int) {
        guard enabled, n != badgeShown else { return }
        lookAtIcon()
        badgeShown = n
        defaults.set(n, forKey: Self.badgeSetKey)
        defaults.set(clock().timeIntervalSince1970, forKey: Self.badgeSetAtKey)
        defaults.set(build, forKey: Self.badgeBuildKey)
        defaults.removeObject(forKey: Self.badgeBackKey)
        keepIcon()
        landing += 1
        system.setBadge(n) { [weak self] why in
            guard let self else { return }
            landing = max(0, landing - 1)
            // a newer number may be on its way: only the last one's answer says what the icon reads now
            if landing == 0, let back = system.badgeNow {
                defaults.set(back, forKey: Self.badgeBackKey)
                if why == nil, badgeShown == n, back != n { badgeShown = nil; Self.log.error("the icon reads \(back) right after \(n) was set") }   // the next poll sets it again
            }
            guard let why else { badgeRefused = nil; return }
            if badgeShown == n { badgeShown = nil }
            if badgeRefused != why { badgeRefused = why; Self.log.error("the icon's number \(n) was not taken: \(why, privacy: .public)") }
        }
    }

    // MARK: To-do #3120: the number is right after every visit
    // He opened the app at 15 unread, read them and left. The first status read put 15 on the icon, and the next one, up to
    // two minutes later over the relay, never came: the icon kept 15 until some later visit. So the bridge's answer to
    // "he read the chat" sets the number too, and leaving the app asks once more.

    /// Taken before a status is asked for, given back with its number (`statusSaid`).
    var badgeAsk: Int { badgeReads }

    /// A status answer's number. One asked for before he read the chat is dropped: that read's own answer is newer.
    func statusSaid(_ s: BridgeStatus, asked: Int) {
        guard asked == badgeReads else { return }
        setBadge(BridgeMonitor.badge(s))
    }

    /// The live profile, to tell whether an answer still belongs to it.
    var liveProfile: String? { profile?()?.id }

    /// The bridge's answer to the board's POST /v1/board/seen (BoardRelay.send): `{seen, badge}`. `asked`: the live profile
    /// when it was sent.
    func chatRead(status: Int, body: String, asked: String?) {
        guard status == 200, asked == liveProfile, let n = JSONValue.parse(body)?["badge"]?.int, n >= 0 else { return }   // an older bridge: no such answer
        badgeReads += 1
        setBadge(n)
    }

    /// The app is coming up: a new visit.
    func arrived() {
        visit += 1; badgeKnown = false
        iconLooked = false; iconFound = nil; strangersCleared = false
    }

    /// To-do #3415: iOS woke the app for a moment while it is closed (BGAppRefreshTask; no Apple push key needed): the
    /// number is asked for again. Whatever is on the icon is replaced, also a number this app never put there. No answer:
    /// it stays while a bridge confirmed it in the last hours, else it is taken off. Returns whether a bridge answered.
    @discardableResult
    public func refreshIcon() async -> Bool {
        guard enabled else { return false }
        let mine = visit
        if let c = liveConfig?() ?? pushConfig() {
            let asked = badgeAsk, who = liveProfile
            iconLooked = false; lookAtIcon(woken: true)
            await lookAtNotices()
            let icon = iconFound
            iconFoundSaid()
            let s = try? await BridgeClient(config: c, transport: transportFactory()).status(timeout: 15, icon: icon)
            guard mine == visit else { return false }   // he opened it meanwhile: that visit's own reads say the number
            if let s, who == liveProfile, asked == badgeAsk {
                if s.push == false { unregistered = false; heardCanPush(false, c) }   // a wake says it again too
                badgeMayBeStale(); statusSaid(s, asked: asked); await landed(); return true
            }
        }
        let said = defaults.double(forKey: Self.badgeSaidAtKey)
        if !Task.isCancelled, clock().timeIntervalSince1970 - said > Self.badgeOld {
            Self.log.notice("no bridge confirmed the icon's number for hours: cleared")
            badgeMayBeStale(); show(0)
            await landed()
        }
        return false
    }

    /// He leaves the app: its number as it is now. The page tells the bridge what he read as it goes, so this asks a moment
    /// after. When no bridge said a number in the whole visit, an old one does not stay.
    func left() async {
        guard enabled else { return }
        let mine = visit
        if leaveDelay > 0 { try? await Task.sleep(nanoseconds: UInt64(leaveDelay * 1e9)) }
        guard mine == visit else { return }
        if let c = liveConfig?() ?? pushConfig() {
            let asked = badgeAsk, who = liveProfile
            let s = try? await BridgeClient(config: c, transport: transportFactory()).status()
            guard mine == visit else { return }
            if let s, who == liveProfile { badgeMayBeStale(); statusSaid(s, asked: asked) }   // set again even when it is the same
        }
        leftUnknown()
        await landed()
    }
    var leaveDelay: TimeInterval = 1

    private func leftUnknown() {
        guard !badgeKnown else { return }
        Self.log.notice("no bridge said the icon's number in this visit: cleared")
        show(0)
    }

    #if canImport(UIKit)
    private func leaveInBackground() {
        let mine = visit
        var task = UIBackgroundTaskIdentifier.invalid
        let end = { if task != .invalid { UIApplication.shared.endBackgroundTask(task); task = .invalid } }
        task = UIApplication.shared.beginBackgroundTask(withName: "icon-number") { [weak self] in
            MainActor.assumeIsolated { if let self, mine == self.visit { self.leftUnknown() }; end() }
        }
        Task { await left(); end() }
    }
    #endif

    /// A push that arrived while the app was not in front set the icon's number itself, so the one remembered here may no
    /// longer be the one showing (0 remembered, a card's push made it 1, the card was answered on the Mac: the next poll
    /// says 0 again and the icon would keep its 1). Called when the app comes to the front and on a notification's tap or
    /// button: the next poll sets the number again (code review of #2006).
    func badgeMayBeStale() { badgeShown = nil }

    /// `-uitest`, or a process launched by XCTest (the apps' UITestLaunch check, so a hosted test run never sees the alert either).
    nonisolated static func testLaunch(arguments: [String] = CommandLine.arguments, environment: [String: String] = ProcessInfo.processInfo.environment) -> Bool {
        arguments.contains("-uitest") || environment["XCTestConfigurationFilePath"] != nil
    }

    func enableForTest() { enabled = true }
    func disableForTest() { enabled = false; badgeShown = nil; badgeRefused = nil; badgeKnown = false; iconFound = nil; iconLooked = false; lookedInProcess = false; landing = 0; registered = false; unregistered = false; strangersCleared = false; posted = nil; otherMacs = nil; knownProfiles = nil; keptInProcess = false; keeping = 0; clock = Date.init }

    /// App delegate: `application(_:didRegisterForRemoteNotificationsWithDeviceToken:)`.
    public nonisolated static func didRegister(deviceToken: Data) {
        let hex = tokenHex(deviceToken)
        Task { @MainActor in shared.tokenArrived(hex) }
    }
    /// App delegate: `application(_:didFailToRegisterForRemoteNotificationsWithError:)`. Nothing to do; the next poll tries again.
    public nonisolated static func didFail(_ error: Error) {
        Task { @MainActor in shared.registered = false }
    }

    nonisolated static func tokenHex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

    func tokenArrived(_ hex: String) {
        token = hex; defaults.set(hex, forKey: Self.tokenKey)
        if unregistered { tellAppleNo(); return }   // iOS's late answer: the live Mac cannot push
        if let c = lastConfig { Task { await post(c) } }
    }

    private var lastConfig: BridgeConfig?
    /// The live profile when `lastConfig` was saved: a registration never goes to one bridge with another profile's name.
    private var lastProfileID: String?

    /// Settings' Notifications switch. Remembered, and told to the bridge at once (and again on every launch's registration).
    public func setNotifications(on: Bool) async {
        muted = !on; defaults.set(muted, forKey: Self.mutedKey)
        if let c = lastConfig { await post(c) }
    }

    /// The live profile changed (its switch, its name, or another profile became live, to-do #329): the next poll tells
    /// that bridge; `now` tells the last one at once (its config is still the live one's when only the switch moved).
    public func profileChanged(now: Bool = false) async {
        guard now, let c = lastConfig, profile?()?.id == lastProfileID else { return }   // another profile is live: its own poll
        await post(c)
    }

    /// What the status line says now.
    public func status() async -> PushStatus {
        if await system.authorization() == .denied { return .deniedInSettings }
        if bridgePushOn == false { return .notSetUpOnMac }
        return muted ? .offInApp : .on
    }

    /// Called on every status poll (BridgeMonitor). `wanted`: a card is open or the panel is showing, so asking is fair.
    func tick(_ client: BridgeClient, wanted: Bool, canPush said: Bool? = nil) async {
        guard enabled else { return }
        lastConfig = client.config; lastProfileID = profile?()?.id
        if defaults.string(forKey: Self.baseKey) != client.config.baseURL.absoluteString { defaults.set(client.config.baseURL.absoluteString, forKey: Self.baseKey) }
        if defaults.string(forKey: Self.appKey) != client.config.appId { defaults.set(client.config.appId, forKey: Self.appKey) }
        if let said { heardCanPush(said, client.config) } else if canPush(client.config) == false { unregister() }
        switch await system.authorization() {
        case .denied: return
        case .notDetermined:
            guard wanted, !asked, !muted else { return }   // switched off here: no reason to ask iOS
            asked = true
            defaults.set(true, forKey: Self.badgeAskedKey)
            guard await system.requestAuthorization() else { return }
        case .allowed:
            if !defaults.bool(forKey: Self.badgeAskedKey) {
                defaults.set(true, forKey: Self.badgeAskedKey)
                _ = await system.requestAuthorization()
            }
        }
        // the id of the live profile may have moved while iOS was asked: its own poll registers
        guard profile?()?.id == lastProfileID else { return }
        if canPush(client.config) != false { register() }
        await post(client.config)
        if canPush(client.config) == true { register() }   // an older bridge, by its answer just now
    }

    private func register() {
        guard !registered else { return }
        registered = true
        if unregistered { unregistered = false; posted = nil }   // told again, also when Apple gives the same address
        system.registerForRemoteNotifications()
    }

    /// The bytes POSTed to /v1/apns/register. `profile` (to-do #329): its id, name (the pushes' subtitle) and road; its
    /// switch off mutes this device on that bridge. `forget`: drop this device there (a deleted profile).
    func registrationBody(_ c: BridgeConfig, profile p: PushProfile? = nil, forget: Bool = false, la: [String: Any]? = nil) -> Data? {
        registrationBody(app: c.appId, profile: p, forget: forget, la: la)
    }
    /// `icon` false (to-do #3668): this Mac is not the live one, so its pushes carry no number for the icon.
    func registrationBody(app: String, profile p: PushProfile?, forget: Bool = false, la: [String: Any]? = nil, icon: Bool = true) -> Data? {
        guard let token else { return nil }
        var o: [String: Any] = ["app": app, "bundleId": bundleId, "token": token, "env": environment]
        if forget { o["forget"] = true; return try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]) }
        if !icon { o["icon"] = false }
        if muted || p?.on == false { o["muted"] = true }   // only when off, so an unmuted body is what it always was
        if let p {
            o["profile"] = p.id; o["road"] = p.relay ? "relay" : "direct"
            if !p.label.isEmpty { o["label"] = String(p.label.prefix(40)) }
        }
        if let la, JSONSerialization.isValidJSONObject(la) { o["la"] = la }
        return try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])
    }

    /// Tells a bridge that is not the live one about this device (to-do #329): a profile's switch, its new name, or
    /// (`forget`) that the profile is gone. `send` is that profile's own road (its address, or its relay pairing). false
    /// when there is no token yet or the bridge did not take it.
    public func register(elsewhere p: PushProfile, app: String = "chat", forget: Bool = false,
                         send: (Data) async throws -> (ok: Bool, push: Bool?)) async -> Bool {
        guard enabled, let body = registrationBody(app: app, profile: p, forget: forget, icon: false) else { return false }
        guard (try? await send(body))?.ok == true else { return false }
        posted = nil   // the live profile may be the same bridge, or p became live meanwhile: it registers this phone again
        if !forget, let c = lastConfig, profile?()?.id == lastProfileID { await post(c) }
        return true
    }

    /// Story #325: the `la` object changed (a switch, a new activity or push-to-start token): tell the live bridge now.
    /// From a background launch (iOS woke the app for an activity the bridge started) no poll has run yet: the saved bridge.
    /// A post in flight or a failed one is tried again a few times (code review 4): on a background wake no status read
    /// follows to repair it, and a lost activity token leaves the Lock Screen unchanged until the app is opened.
    public func registrationChanged(tries: Int = 4) async {
        for i in 0..<max(1, tries) {
            guard let c = lastConfig ?? pushConfig() else { return }
            if await post(c) { return }
            if i < tries - 1 { try? await Task.sleep(nanoseconds: UInt64(retryDelay * Double(i + 1) * 1_000_000_000)) }
        }
    }
    var retryDelay: Double = 2

    /// Whether the bridge has this registration now (true too when there is nothing to send).
    @discardableResult
    private func post(_ c: BridgeConfig) async -> Bool {
        if profilesUnread?() == true { return false }
        let p = profile?()
        let la = registrationExtra?()
        guard let body = registrationBody(c, profile: p, la: la) else { return true }
        guard !posting else { return false }
        let laKey = la.flatMap { try? JSONSerialization.data(withJSONObject: $0, options: [.sortedKeys]) }.map { String(decoding: $0, as: UTF8.self) } ?? ""
        let key = "\(c.baseURL.absoluteString)|\(c.appId)|\(token ?? "")|\(environment)|\(muted)|\(p.map { "\($0.id)|\($0.label)|\($0.on)|\($0.relay)" } ?? "")|\(laKey)"
        guard posted != key else { return true }   // already told this bridge, this launch
        posting = true; defer { posting = false }
        if let r = try? await BridgeClient(config: c, transport: transportFactory()).registerPush(body), r.ok {
            posted = key
            if let on = r.push {
                // the live Mac's own word only: the last poll may have been another one's
                if c.baseURL == lastConfig?.baseURL, p?.id == lastProfileID, profile?()?.id == lastProfileID { heardCanPush(on, c) } else { bridgePushOn = on }
            }
        }
        return posted == key
    }

    var transportFactory: () -> ChatTransport = { URLSessionTransport() }
}

#if canImport(UIKit) && canImport(UserNotifications)
extension BridgePush {
    /// An app with its own notification-centre delegate calls this from `didReceive` (Roundhouse's ChatAppDelegate).
    public static func didReceive(_ response: UNNotificationResponse) async {
        let info = response.notification.request.content.userInfo
        await didReceive(actionId: response.actionIdentifier, userInfo: info)
    }
}

/// The tiny app-side adaptor: `@UIApplicationDelegateAdaptor(BridgePushAppDelegate.self) var pushDelegate` in the App struct.
/// An app with its own delegate calls `BridgePush.didRegister(deviceToken:)` / `didFail(_:)` from the same two callbacks instead,
/// and shows foreground pushes itself. This one also becomes the notification centre's delegate (only when the host set none), so
/// a card's push shows as a banner while the app is open (#1096: cards expired unseen) and a tap posts `openAINotification`.
public final class BridgePushAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    public func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        let center = UNUserNotificationCenter.current()
        if center.delegate == nil { center.delegate = self }
        return true
    }
    public func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        BridgePush.didRegister(deviceToken: deviceToken)
    }
    public func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        BridgePush.didFail(error)
    }
    public func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.identifier == PushAction.iconKeeper ? [] : [.banner, .sound, .list]
    }
    public func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        await BridgePush.didReceive(response)
    }
}
#endif
