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

    /// The live profile's road (to-do #477; BridgeChat BridgeRoad): Automatic, Address only or Relay only.
    nonisolated static func mode(defaults: UserDefaults = .standard) -> RoadMode {
        RoadMode.live(defaults: defaults, relayKey: key, paired: KeychainPhoneLinkStore().load() != nil)
    }
    /// Whether the relay can carry the board (paired, and not "Address only"): the window shows the board even when the
    /// address does not answer here.
    nonisolated static func ready(defaults: UserDefaults = .standard) -> Bool {
        KeychainPhoneLinkStore().load() != nil && mode(defaults: defaults) != .direct
    }
    /// Whether the board goes through the relay now (read without the main actor: the window's decision). Automatic says
    /// what the address did last, without waiting.
    nonisolated static func on(defaults: UserDefaults = .standard) -> Bool {
        let paired = KeychainPhoneLinkStore().load() != nil
        return NativeRelay.shared.road.guess(RoadMode.live(defaults: defaults, relayKey: key, paired: paired), paired: paired) == .relay
    }

    /// BoardRelay's second transport: nil (the bridge's address, as always) unless the relay is on; else the relay's
    /// answer, or .some(nil) when it did not answer in time (the board says the bridge is not answering). A picture goes
    /// in pieces, shrunk to a JPEG first when it is big (BoardRelay.relayPicture); one that cannot be is refused here, as is
    /// a file over 1 MB (BoardRelay.relayUpload, story #277).
    nonisolated static let viaRelay: BoardRelay.ViaRelay = { r in
        let l: PhoneLink? = await MainActor.run { link.paired != nil ? link : nil }
        // the live profile's road for this call (to-do #477): automatic takes the address while this network reaches it
        guard let l, await NativeRelay.shared.via(for: BoardShell.relayConfig()) != nil else { return nil }
        if r.bodyBase64 {   // a picture (shrunk to fit) or a file (story #277: as it is, at most 1 MB)
            guard let up = BoardRelay.relayUpload(r) else {
                let msg = (try? JSONSerialization.data(withJSONObject: ["error": ["message": BoardRelay.relayUploadRefusal(r), "code": "relay-size"]])) ?? Data()
                return .some(PhoneLink.RpcAnswer(status: 413, type: "application/json", body: msg))
            }
            return .some(try? await l.rpc(method: r.method, path: r.path, app: "chat", bytes: up.data, type: up.type))
        }
        return .some(try? await l.rpc(method: r.method, path: r.path, app: "chat", body: r.body))
    }

    /// The app's own native calls through the relay too (to-do #305; BridgeChat NativeRelay): with the relay on, every
    /// BridgeClient call (the status read behind push registration and the badge, push registration, dictation's Whisper
    /// pass, Siri, a question card's answer) goes through it, checked by NativeRelay.refusal first; nothing goes to the
    /// bridge's address. Called once at launch.
    static func installNative() {
        // BridgeChat's one relay road, shared with every app (to-do #349), on the live profile's road (to-do #477)
        NativeRelay.shared.install(link: link, mode: { mode() }, paired: { KeychainPhoneLinkStore().load() != nil })
    }

    /// How often the shell's status pump reads the bridge's status through the relay (push registration, the badge):
    /// every read is two relay messages at least, and the cards come from Phone approvals' own prompts meanwhile.
    static let statusEvery: TimeInterval = 120
}

/// The relay's sheet: pairing (the camera reads the board's QR code), the switch for the board, and the prompts waiting
/// for Allow / Deny. Reachable with no bridge connection at all: the board's strip and the old-bridge page open it.
struct RelaySheet: View {
    @ObservedObject var link: PhoneLink
    @ObservedObject var roads = RoadWatch.shared
    @AppStorage(RelayBoard.key) private var viaRelay = false
    @AppStorage(RoadMode.key) private var road = ""
    var done: () -> Void

    var body: some View {
        NavigationStack {
            PhoneApprovalsView(link: link)
                .safeAreaInset(edge: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        // to-do #477: the road, as in every app's BridgeConnectionView; "Relay only" is the old switch on
                        Picker("Road", selection: Binding(get: { RelayBoard.mode() }, set: { m in
                            road = m.rawValue; viaRelay = m == .relay; AppProfiles.shared.capture(); NativeRelay.shared.road.reset()
                        })) {
                            ForEach(RoadMode.allCases, id: \.self) { Text($0.label).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .disabled(link.paired == nil)
                        .accessibilityIdentifier("relay.board")
                        Text(link.paired == nil ? "Pair with your Mac first (below)." :
                                RoadWatch.words(roads.road, mode: RelayBoard.mode()) + " Through the relay, chat, notes, to-dos and answers are end-to-end encrypted; the Mac's bridge needs --phone-relay-board on.")
                            .font(.footnote).foregroundStyle(RoundhouseTheme.dim)
                            .accessibilityIdentifier("relay.road")
                    }
                    .padding(.horizontal, 16).padding(.vertical, 8)
                    .background(RoundhouseTheme.panel)
                }
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: done) } }
        }
        .roundhouseTheme(forceDark: true)
    }
}
