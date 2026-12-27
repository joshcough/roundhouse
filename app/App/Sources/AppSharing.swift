import Accounts
import BridgeChat
import Foundation

/// The Macs of this app in the place the team's apps on one device share (Accounts, SharedMacs): a Mac added here is in the
/// other apps, and theirs are here. Settings' switch "Share with my other apps" stops and starts it (BoardSettingsHost).
/// The app's own list stays where it was (AppProfiles, the same Keychain items), so nothing it saved depends on this.
@MainActor
enum AppSharing {
    private(set) static var macs: SharedMacs?
    /// Settings is starting the sharing now: a change of the live Mac loads the page again on Settings.
    static var fromSettings = false

    /// Once at launch, before the first window. Not on a Mac (its bridge is on that same Mac, an address of no use to
    /// another app), and not in a launch that found the Keychain locked: what it read as "no Macs" would be joined.
    static func start() {
        guard macs == nil, !ChatAppHost.hostedTests, !MacRun.onMac else { return }
        let profiles = AppProfiles.shared
        guard AppProfiles.readable else { return }
        let m = make(store: store(), profiles: profiles, builtInMac: ChatAppHost.defaultBridgeURL != nil)
        m.onLiveChanged = { NotificationCenter.default.post(name: AppProfiles.switchedByPush, object: fromSettings ? "settings" : nil) }
        m.onForgotten = { p in Task { await AppProfiles.tellBridge(p, forget: true) } }
        macs = m
        m.start()
    }

    static func make(store: AccountsStore, profiles: BridgeProfiles, defaults: UserDefaults = .standard, builtInMac: Bool = false) -> SharedMacs {
        let m = SharedMacs(accounts: Accounts(store: store, words: AppWords(app: "Roundhouse", suite: "Roundhouse"), defaults: defaults),
                           profiles: profiles, builtInMac: builtInMac)
        m.isPrivate = { $0.id == DemoMode.profileID(profiles, defaults: defaults) }
        return m
    }

    /// Both parts of the list need the device unlocked, and read as empty before that.
    static func listIsReadable() -> Bool {
        do {
            _ = try OldPlace.keychainText(service: "roundhouse.profiles", account: "profiles")
            _ = try OldPlace.keychainText(service: "roundhouse.phone-relay", account: "pairing")
            return true
        } catch { return false }
    }

    /// `NR_SEED_SHARED` (UI tests, in memory only): `{"app": "Another app", "macs": [{"name", "address", "token"}]}`, as if
    /// another app had put them there.
    private static func store() -> AccountsStore {
        let store = AccountsStores.forThisApp()
        guard let json = UITestLaunch.env("NR_SEED_SHARED")?.data(using: .utf8), store is MemoryAccountsStore,
              let o = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
              let d = UserDefaults(suiteName: "uitest-shared") else { return store }
        let other = Accounts(store: store, words: AppWords(app: o["app"] as? String ?? "Another app", suite: ""), defaults: d)
        try? other.changeMacs { $0.macs = (o["macs"] as? [[String: String]] ?? []).map {
            MacRecord(name: $0["name"] ?? "Mac", address: $0["address"] ?? "", token: Secret($0["token"] ?? ""), changed: Date(timeIntervalSince1970: 1_790_000_000))
        } }
        return store
    }
}
