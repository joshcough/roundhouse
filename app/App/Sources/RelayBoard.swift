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
    /// answer, or .some(nil) when it did not answer in time (the board says the bridge is not answering). A picture goes
    /// in pieces, shrunk to a JPEG first when it is big (BoardRelay.relayPicture); one that cannot be is refused here.
    nonisolated static let viaRelay: BoardRelay.ViaRelay = { r in
        let l: PhoneLink? = await MainActor.run { UserDefaults.standard.bool(forKey: key) && link.paired != nil ? link : nil }
        guard let l else { return nil }
        if r.bodyBase64 {
            guard let raw = r.body.flatMap({ Data(base64Encoded: $0) }), let pic = BoardRelay.relayPicture(raw) else {
                return .some(PhoneLink.RpcAnswer(status: 413, type: "application/json",
                                                 body: Data(#"{"error":{"message":"that picture is too big to send through the relay"}}"#.utf8)))
            }
            return .some(try? await l.rpc(method: r.method, path: r.path, app: "chat", bytes: pic.data, type: pic.type))
        }
        return .some(try? await l.rpc(method: r.method, path: r.path, app: "chat", body: r.body))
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
