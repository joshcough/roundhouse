import SwiftUI
import BridgeChat
import RoundhouseUI

/// The app over the phone relay (docs/phone-approvals.md, "The app over the relay"): for a Mac the phone cannot reach
/// (no Tailscale, no LAN), the bundled board's calls go through the end-to-end encrypted relay instead of the bridge's
/// address, and Allow / Deny comes from Phone approvals (Face ID). Off unless he turns on "Use the relay for the board"
/// and a Mac is paired; the bridge must run with --phone-relay on and --phone-relay-board on.
@MainActor
enum RelayBoard {
    static let key = "boardViaRelay"
    /// The one pairing (Keychain, this device only).
    static let link = PhoneLink()

    /// Whether the board goes through the relay now (read without the main actor: the window's decision).
    nonisolated static func on(defaults: UserDefaults = .standard) -> Bool {
        defaults.bool(forKey: key) && KeychainPhoneLinkStore().load() != nil
    }

    /// BoardRelay's second transport: nil (the bridge's address, as always) unless the relay is on; else the relay's
    /// answer, or .some(nil) when it did not answer in time (the board says the bridge is not answering).
    nonisolated static let viaRelay: BoardRelay.ViaRelay = { method, path, body in
        let l: PhoneLink? = await MainActor.run { UserDefaults.standard.bool(forKey: key) && link.paired != nil ? link : nil }
        guard let l else { return nil }
        return .some(try? await l.rpc(method: method, path: path, app: "chat", body: body))
    }
}

/// The relay's sheet: pairing (the camera reads the board's QR code), the switch for the board, and the prompts waiting
/// for Allow / Deny. Reachable with no bridge connection at all: the board's strip and the old-bridge page open it.
struct RelaySheet: View {
    @ObservedObject var link: PhoneLink
    @AppStorage(RelayBoard.key) private var viaRelay = false
    var done: () -> Void

    var body: some View {
        NavigationStack {
            PhoneApprovalsView(link: link)
                .safeAreaInset(edge: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        Toggle("Use the relay for the board", isOn: $viaRelay)
                            .disabled(link.paired == nil)
                            .accessibilityIdentifier("relay.board")
                        Text(link.paired == nil ? "Pair with your Mac first (below)." :
                                "Chat, notes, to-dos and answers go through the relay, end-to-end encrypted. The Mac's bridge needs --phone-relay-board on.")
                            .font(.footnote).foregroundStyle(RoundhouseTheme.dim)
                    }
                    .padding(.horizontal, 16).padding(.vertical, 8)
                    .background(RoundhouseTheme.panel)
                }
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: done) } }
        }
        .roundhouseTheme(forceDark: true)
    }
}
