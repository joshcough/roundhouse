import SwiftUI
import BridgeChat
import RoundhouseUI

/// The app's profiles (to-do #307): one per bridge (work through the relay, home over Tailscale), switched without a
/// restart. The live one's settings stay where the app already reads them (Settings' address and token, the relay
/// switch, RelayBoard.link's pairing); BridgeProfiles keeps the rest in the Keychain.
@MainActor
enum AppProfiles {
    static let shared = BridgeProfiles(link: RelayBoard.link, relayKey: RelayBoard.key)
}
