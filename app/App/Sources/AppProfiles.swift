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

/// The strip's profile chip: the live profile's name, a tap lists the others with a check on the live one.
struct ProfileChip: View {
    @ObservedObject var profiles = AppProfiles.shared
    /// After a switch: the page reloads on the new bridge and the window decides again.
    var switched: () -> Void

    var body: some View {
        if profiles.profiles.count > 1 {
            Menu {
                ForEach(profiles.profiles) { p in
                    Button {
                        if profiles.switchTo(p.id) { switched() }
                    } label: {
                        if p.id == profiles.activeID { Label(p.name, systemImage: "checkmark") } else { Text(p.name) }
                    }
                }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "person.crop.circle").font(.system(size: 15))
                    Text(profiles.active.name).font(.subheadline.weight(.semibold)).lineLimit(1)
                }
                .foregroundStyle(RoundhouseTheme.text)
                .padding(.horizontal, 12).frame(minWidth: 44, minHeight: 44)
                .background(RoundedRectangle(cornerRadius: 10).fill(RoundhouseTheme.panel)
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(RoundhouseTheme.grid, lineWidth: 1)))
                .contentShape(Rectangle())
            }
            .accessibilityLabel("Profile \(profiles.active.name). Switch profile")
            .accessibilityIdentifier("shell.profile")
        }
    }
}
