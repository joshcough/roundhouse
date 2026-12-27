import Foundation
import BridgeChat

/// "Try the demo" (docs/app-store/review-notes.md): someone with no Mac yet (an App Store reviewer, a new user) sees the
/// whole app against BridgeChat's DemoBridge, a stub bridge inside the app on loopback with made-up rows. It is a profile
/// like any other ("Demo", a direct address on 127.0.0.1), so Settings' Connection switches away from it and back; its
/// id is remembered here, so the header can say Demo and its server can start again at the next launch. Nothing leaves
/// the device.
@MainActor
enum DemoMode {
    static let profileKey = "demoProfile"
    static let name = "Demo"

    /// The demo profile's id, while that profile exists.
    static func profileID(_ profiles: BridgeProfiles = AppProfiles.shared, defaults: UserDefaults = .standard) -> UUID? {
        guard let id = defaults.string(forKey: profileKey).flatMap(UUID.init(uuidString:)),
              profiles.profiles.contains(where: { $0.id == id }) else { return nil }
        return id
    }

    /// The live profile is the demo.
    static func isLive(_ profiles: BridgeProfiles = AppProfiles.shared, defaults: UserDefaults = .standard) -> Bool {
        profileID(profiles, defaults: defaults) == profiles.activeID
    }

    /// What the board's Settings say about the demo: "live", else "offered".
    static func state(_ profiles: BridgeProfiles = AppProfiles.shared, defaults: UserDefaults = .standard) -> String {
        isLive(profiles, defaults: defaults) ? "live" : "offered"
    }

    /// Starts the demo bridge and makes its profile live (made once, then reused). The board loads on it at once: its
    /// answer (it serves the app's board) is remembered for its address. Returns whether the live profile changed.
    @discardableResult
    static func enter(_ profiles: BridgeProfiles = AppProfiles.shared, defaults: UserDefaults = .standard,
                      start: () throws -> String = { try DemoBridge.shared.start() }) -> Bool {
        guard profiles.readAgain(), let url = try? start() else { return false }
        Shell.remember(true, for: URL(string: url)!, defaults: defaults)
        if let id = profileID(profiles, defaults: defaults) {
            if profiles.profiles.first(where: { $0.id == id })?.url != url { profiles.update(id, name: nil, url: url, token: "") }
            return profiles.switchTo(id)
        }
        let p = profiles.addDirect(name: name, url: url)
        defaults.set(p.id.uuidString, forKey: profileKey)
        return true
    }

    /// At launch and whenever the window decides: a demo profile that exists gets its server (it lives only as long as
    /// the app), at the address its profile names when that port is free, else its profile follows the new one.
    static func resume(_ profiles: BridgeProfiles = AppProfiles.shared, defaults: UserDefaults = .standard,
                       start: () throws -> String = { try DemoBridge.shared.start() }) {
        guard profiles.readAgain() else { return }   // the device is locked: the demo may well be there (to-do #3588)
        guard let id = profileID(profiles, defaults: defaults) else { defaults.removeObject(forKey: profileKey); return }
        guard let url = try? start() else { return }
        Shell.remember(true, for: URL(string: url)!, defaults: defaults)
        if profiles.profiles.first(where: { $0.id == id })?.url != url { profiles.update(id, name: nil, url: url, token: nil) }
    }
}
