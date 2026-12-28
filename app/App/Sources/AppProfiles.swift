import Combine
import SwiftUI
import BridgeChat
import RoundhouseUI

/// The app's profiles (to-do #307): one per bridge (work through the relay, home over Tailscale), switched without a
/// restart. The live one's settings stay where the app already reads them (Settings' address and token, the relay
/// switch, RelayBoard.link's pairing); BridgeProfiles keeps the rest in the Keychain.
@MainActor
enum AppProfiles {
    static let shared: BridgeProfiles = {
        let p = BridgeProfiles(link: RelayBoard.link, relayKey: RelayBoard.key)
        // iOS started the app while the device was locked, and now the Macs are known: the window decides again
        read = p.wasRead.sink { NotificationCenter.default.post(name: switchedByPush, object: nil) }
        return p
    }()
    private static var read: AnyCancellable?

    /// Posted when a notification's tap made another profile live (to-do #329): the board's window loads that bridge.
    static let switchedByPush = Notification.Name("AppProfiles.switchedByPush")

    /// Push and the profiles (to-do #329), once at launch before BridgePush.enable(): every registration names the live
    /// profile (its id, its name for the pushes' subtitle, its switch, its road), and Allow from a direct profile that is
    /// not the live one goes to that profile's own address.
    static func installPush() {
        BridgePush.shared.profile = { shared.active.pushProfile }
        BridgePush.shared.profilesUnread = { shared.unread }
        BridgePush.shared.liveConfig = { ChatAppHost.config() }   // to-do #3120: the icon's number as he leaves is the live bridge's
        BridgePush.shared.profileConfig = { id in UUID(uuidString: id).flatMap { shared.directConfig($0) } }
        BridgePush.shared.knownProfiles = { Set(shared.profiles.map(\.pushProfile.id)) }   // to-do #3677
        BridgePush.shared.otherMacs = { shared.profiles.filter { $0.id != shared.activeID }.count }
        shared.onSwitch = { left in told[left.id] = nil; Task { await leaveIconAlone([left]) } }
        NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated {
                guard BridgePush.shared.enabled, !ChatAppHost.hostedTests, !shared.unread else { return }
                let others = shared.profiles.filter { $0.id != shared.activeID }
                Task { await leaveIconAlone(others) }
            }
        }
    }

    // MARK: To-do #3668: the icon's number is the live Mac's
    // Every Mac's pushes carried its own unread count, so one he is not looking at put its number over the live one's. The
    // others are told (`icon: false`) at the switch, and once a launch as the app comes to the front (one that could not be
    // reached is tried again the next time). In memory only: a bridge that has not learned `icon` yet hears it again.
    static var told: [UUID: String] = [:]
    private static var telling: Set<UUID> = []

    static func leaveIconAlone(_ others: [BridgeProfile]) async {
        for p in others {
            let token = BridgePush.shared.token ?? ""
            guard !token.isEmpty, told[p.id] != token, p.id != shared.activeID, !telling.contains(p.id) else { continue }
            telling.insert(p.id)
            let ok = await leftBridge(p)
            telling.remove(p.id)
            if ok, p.id != shared.activeID { told[p.id] = token }   // live again meanwhile: it registers as the live one
        }
    }

    /// Story #325: the bridge just left is told again without `la` (register(elsewhere:) never carries it), so it stops
    /// pushing to the Live Activity the new profile's bridge now drives, and (to-do #3668) numbers to the icon. Tests swap it.
    static var leftBridge: (BridgeProfile) async -> Bool = { p in await tellBridge(p) }

    /// A push from another profile (its tap, or Allow / Deny that opens the app): that profile becomes live. Returns
    /// whether it switched.
    @discardableResult
    static func adoptPushProfile(_ id: String?) -> Bool {
        guard let id, let u = UUID(uuidString: id), u != shared.activeID, shared.profiles.contains(where: { $0.id == u }) else { return false }
        guard shared.switchTo(u) else { return false }
        NotificationCenter.default.post(name: switchedByPush, object: nil)
        return true
    }

    /// To-do #1318: the live profile's address on this network, from its own bridge (GET /v1/status?lan=1 through the
    /// relay, end-to-end encrypted): the pairing code carries none, and a build with no built-in address (an App Store
    /// build, or tools/build-ipad.sh on a Mac without Tailscale) knew none, so a phone on the Mac's Wi-Fi went through the
    /// relay. To-do #1954 (a new hotel gave the Mac a new address and the app sat on the relay): every address the bridge
    /// gives is tried straight from here with its token (DirectRediscovery) and the first that answers is kept, so the
    /// road goes back to the address at once and the next launch starts there; none answers (another network): the
    /// relay stays. Asked at launch, on a new pairing, when the app comes back, the moment the road takes the relay, and
    /// every minute while it is on the relay (every 5 minutes otherwise); only for a paired profile whose address is
    /// empty, the one learned before, or (on the relay) a bare LAN address (BridgeProfiles.learnAddress).
    private static var lastAsked: Date?
    private static var asking = false
    static func learnAddress(force: Bool = false) async {
        guard !ChatAppHost.hostedTests, !MacRun.onMac, RelayBoard.link.paired != nil, !DemoMode.isLive(), !asking else { return }
        let p = shared.active
        let onRelay = NativeRelay.shared.road.road == .relay
        guard p.url.isEmpty || p.url == p.lan || (onRelay && DirectRediscovery.lanLiteral(p.url)) else { return }
        guard DirectRediscovery.due(now: Date(), last: lastAsked, onRelay: onRelay, force: force) else { return }
        asking = true; defer { asking = false }
        lastAsked = Date()
        guard let a = try? await RelayBoard.link.rpc(method: "GET", path: "/v1/status?app=chat&lan=1", app: "chat", body: nil), a.status == 200,
              let lan = BridgeProfiles.lanAddresses(status: a.body), shared.active.id == p.id else { return }
        if let u = await DirectRediscovery.pick(urls: lan.urls, token: lan.token, prefer: shared.active.url), shared.active.id == p.id {
            // the key first, so no tap from the new address goes without it (to-do #3653)
            if let base = URL(string: u) { await BridgeAppKey.shared.carry(to: BridgeClient(config: BridgeConfig(baseURL: base, sessionKey: "rediscover"), direct: true)) }
            guard shared.active.id == p.id else { return }
            if shared.learnAddress(u, token: lan.token, verified: true) { BoardShell.log.notice("the bridge's address on this network: found and kept") }
            // it answered just now: the next call goes direct (and the connection chip says so) without another probe
            if RelayBoard.mode() == .auto, shared.active.url == u { NativeRelay.shared.road.directWorked(BoardShell.relayConfig()) }
            return
        }
        // none answered here: the relay stays; an empty address still takes the first, for "Automatic" to try later
        guard shared.active.id == p.id, shared.active.url.isEmpty, let first = lan.urls.first else { return }
        if shared.learnAddress(first, token: lan.token) { BoardShell.log.notice("the bridge's address on this network: learned") }
    }

    /// The minute pump behind learnAddress while the app is in front (to-do #1954): it only asks when due.
    static func rediscoverLoop() async {
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: UInt64(DirectRediscovery.relayEvery * 1_000_000_000))
            if UIApplication.shared.applicationState == .active { await learnAddress() }
        }
    }

    /// Tells a profile's bridge about this device's notifications (to-do #329): its switch, its new name, or (`forget`)
    /// that the profile is gone. The live profile's own registration does it at once; another profile's goes on that
    /// profile's own road (its address, or its relay pairing). false when that bridge could not be told (it hears it the
    /// next time the profile is live). A forgotten profile is never live again, so that is tried three times.
    @discardableResult
    static func tellBridge(_ p: BridgeProfile, forget: Bool = false) async -> Bool {
        if p.id == shared.activeID, !forget { await BridgePush.shared.profileChanged(now: true); return true }
        guard let road = BridgeProfiles.pushRoad(of: p) else { return false }   // of p, not its id: a deleted one has left the list
        for wait in forget ? [10, 60, 0] : [0] {
            if await BridgePush.shared.register(elsewhere: p.pushProfile, forget: forget, send: road) { return true }
            if wait > 0 { try? await Task.sleep(for: .seconds(wait)) }
        }
        if forget { BoardShell.log.error("a deleted profile's bridge could not be told: it may keep pushing to this device") }
        return false
    }
}
