import SwiftUI
import BridgeChat
import RoundhouseUI

/// The app's profiles (to-do #307): one per bridge (work through the relay, home over Tailscale), switched without a
/// restart. The live one's settings stay where the app already reads them (Settings' address and token, the relay
/// switch, RelayBoard.link's pairing); BridgeProfiles keeps the rest in the Keychain.
@MainActor
enum AppProfiles {
    static let shared = BridgeProfiles(link: RelayBoard.link, relayKey: RelayBoard.key)

    /// Posted when a notification's tap made another profile live (to-do #329): the board's window loads that bridge.
    static let switchedByPush = Notification.Name("AppProfiles.switchedByPush")

    /// Push and the profiles (to-do #329), once at launch before BridgePush.enable(): every registration names the live
    /// profile (its id, its name for the pushes' subtitle, its switch, its road), and Allow from a direct profile that is
    /// not the live one goes to that profile's own address.
    static func installPush() {
        BridgePush.shared.profile = { shared.active.pushProfile }
        BridgePush.shared.profileConfig = { id in UUID(uuidString: id).flatMap { shared.directConfig($0) } }
    }

    /// A push from another profile (its tap, or Allow / Deny that opens the app): that profile becomes live. Returns
    /// whether it switched.
    @discardableResult
    static func adoptPushProfile(_ id: String?) -> Bool {
        guard let id, let u = UUID(uuidString: id), u != shared.activeID, shared.profiles.contains(where: { $0.id == u }) else { return false }
        guard shared.switchTo(u) else { return false }
        NotificationCenter.default.post(name: switchedByPush, object: nil)
        return true
    }

    /// Tells a profile's bridge about this device's notifications (to-do #329): its switch, its new name, or (`forget`)
    /// that the profile is gone. The live profile's own registration does it at once; another profile's goes on that
    /// profile's own road (its address, or its relay pairing). false when that bridge could not be told (it hears it the
    /// next time the profile is live).
    @discardableResult
    static func tellBridge(_ p: BridgeProfile, forget: Bool = false) async -> Bool {
        if p.id == shared.activeID, !forget { await BridgePush.shared.profileChanged(now: true); return true }
        guard let road = shared.pushRoad(p.id) else { return false }
        return await BridgePush.shared.register(elsewhere: p.pushProfile, forget: forget, send: road)
    }
}
