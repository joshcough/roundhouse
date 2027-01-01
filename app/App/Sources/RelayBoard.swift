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
        RoadMode.live(defaults: defaults)
    }
    /// The same as the calls take it (RoadMode.taken).
    nonisolated static func taken(defaults: UserDefaults = .standard) -> RoadMode { RoadMode.taken(defaults: defaults, relayKey: key) }
    /// Whether the relay can carry the board (paired, and not "Address only"): the window shows the board even when the
    /// address does not answer here.
    nonisolated static func ready(defaults: UserDefaults = .standard) -> Bool {
        KeychainPhoneLinkStore().mayBePaired && mode(defaults: defaults) != .direct
    }
    /// Whether the board goes through the relay now (read without the main actor: the window's decision). Automatic says
    /// what the address did last, without waiting.
    nonisolated static func on(defaults: UserDefaults = .standard) -> Bool {
        NativeRelay.shared.road.guess(taken(defaults: defaults), paired: KeychainPhoneLinkStore().mayBePaired) == .relay
    }

    /// BoardRelay's second transport: nil (the bridge's address, as always) unless the relay is on; else the relay's
    /// answer, or .some(nil) when it did not answer in time (the board says the bridge is not answering). A picture goes
    /// in pieces, shrunk to a JPEG first when it is big (BoardRelay.relayPicture); one that cannot be is refused here, as is
    /// a file over 1 MB (BoardRelay.relayUpload, story #277).
    nonisolated static let viaRelay: BoardRelay.ViaRelay = { r in
        let (l, unread): (PhoneLink?, Bool) = await MainActor.run { link.readAgain(); return (link.paired != nil ? link : nil, link.unread) }
        // the live profile's road for this call (to-do #477): automatic takes the address while this network reaches it
        guard l != nil || unread, await NativeRelay.shared.via(for: BoardShell.relayConfig()) != nil else { return nil }
        guard let l else { return .some(nil) }   // the pairing cannot be read now (to-do #4034): no answer, not another road
        if r.bodyBase64 {   // a picture (shrunk to fit) or a file (story #277: as it is, at most 1 MB)
            guard let up = BoardRelay.relayUpload(r) else {
                let msg = (try? JSONSerialization.data(withJSONObject: ["error": ["message": BoardRelay.relayUploadRefusal(r), "code": "relay-size"]])) ?? Data()
                return .some(PhoneLink.RpcAnswer(status: 413, type: "application/json", body: msg))
            }
            return .some(try? await l.rpc(method: r.method, path: r.path, app: "chat", bytes: up.data, type: up.type))
        }
        return .some(try? await l.rpc(method: r.method, path: r.path, app: "chat", body: r.body))
    }

    /// To-do #3071: where a card is answered now, and the one count of those that wait (BridgeChat CardRoad).
    static func cardRoad(_ monitor: BridgeMonitor) -> CardRoad { CardRoad.of(relay: on(), decides: monitor.decideUrl != nil, paired: link.paired != nil) }
    static func waiting(_ monitor: BridgeMonitor) -> CardRoad.Waiting {
        // a card answered here is still listed by the bridge until its next status: not counted again
        let road = cardRoad(monitor), asks = road == .paired ? link.notHere(monitor.asks) : monitor.asks
        return road.waiting(relay: on(), asks: asks, prompts: link.prompts)
    }
    /// Whether this device cannot allow that card (to-do #4150): the board's Leave it is taken for these only.
    static func cannotAllow(_ card: AskCard, _ monitor: BridgeMonitor) -> Bool {
        switch cardRoad(monitor) {
        case .none: return true
        case .direct: return false
        case .paired: return card.limit() != nil || link.prompts.contains { $0.ask == card.id && !$0.allowable }
        }
    }
    /// Fresh cards for the button and the sheet: the bridge's own, and the relay's prompts where those are what he answers.
    static func refreshCards(_ monitor: BridgeMonitor) async {
        await monitor.tick()
        if cardRoad(monitor) == .paired { await link.refresh() }
    }

    /// The app's own native calls through the relay too (to-do #305; BridgeChat NativeRelay): with the relay on, every
    /// BridgeClient call (the status read behind push registration and the badge, push registration, dictation's Whisper
    /// pass, Siri, a question card's answer) goes through it, checked by NativeRelay.refusal first; nothing goes to the
    /// bridge's address. Called once at launch.
    static func installNative() {
        // BridgeChat's one relay road, shared with every app (to-do #349), on the live profile's road (to-do #477)
        NativeRelay.shared.install(link: link, mode: { taken() }, paired: { KeychainPhoneLinkStore().mayBePaired })
    }

    /// How often the shell's status pump reads the bridge's status through the relay (push registration, the badge):
    /// every read is two relay messages at least, and the cards come from Phone approvals' own prompts meanwhile.
    static let statusEvery: TimeInterval = 120
}

/// To-do #3071: the one button for the cards that wait, on the board's strip and the old-bridge page.
struct CardsButton: View {
    let monitor: BridgeMonitor
    @ObservedObject var link: PhoneLink
    let open: () -> Void
    /// Nothing to answer here: not the row's primary button.
    private func quiet(_ n: CardRoad.Waiting) -> Bool { RelayBoard.cardRoad(monitor) == .none || n.here == 0 }

    var body: some View {
        let n = RelayBoard.waiting(monitor), quiet = quiet(n)
        if let words = PermissionCardsView.capsuleWords(n.here, mac: n.mac, road: RelayBoard.cardRoad(monitor)) {
            Button(action: open) {
                Label(words, systemImage: "hand.raised").font(.subheadline.weight(.semibold))
                    .foregroundStyle(quiet ? RoundhouseTheme.text : .white)
                    .padding(.horizontal, 14).frame(minHeight: 44)
                    .background(quiet ? RoundhouseTheme.panel : RoundhouseTheme.accent, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(quiet ? RoundhouseTheme.grid : .clear, lineWidth: 1))
            }
            .accessibilityIdentifier("shell.cards")
        }
    }
}

/// And the one sheet it, the card in Chat and a notification open: the paired approvals (signed by the approve key, Face ID)
/// where those are what the bridge takes, else the bridge's own cards. `open`: a notification's Allow or Deny (to-do #337).
struct CardsSheet: View {
    let model: AIWindowModel
    @ObservedObject var link: PhoneLink
    var open: PushOpenCard?
    let close: () -> Void

    var body: some View {
        NavigationStack {
            Group {
                if RelayBoard.cardRoad(model.monitor) == .paired || (open != nil && link.paired != nil) {
                    PhoneApprovalsView(link: link, open: open, monitor: model.monitor).id(open?.ask ?? "")
                } else { PermissionCardsView(model: model) }
            }
            .navigationTitle("Cards")
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done", action: close) } }
        }
        .environment(\.bridgeChatTheme, ChatScreen.theme)
        .roundhouseTheme(forceDark: true)
    }
}

/// The relay's sheet: pairing (the camera reads the board's QR code), the switch for the board, and the prompts waiting
/// for Allow / Deny. Reachable with no bridge connection at all: the board's strip and the old-bridge page open it.
struct RelaySheet: View {
    @ObservedObject var link: PhoneLink
    @ObservedObject var roads = RoadWatch.shared
    @AppStorage(RoadMode.key) private var road = ""
    var done: () -> Void

    var body: some View {
        NavigationStack {
            PhoneApprovalsView(link: link)
                .safeAreaInset(edge: .top) {
                    VStack(alignment: .leading, spacing: 4) {
                        // to-do #477: the road, as in every app's BridgeConnectionView; "Relay only" is the old switch on
                        Picker("Road", selection: Binding(get: { RelayBoard.mode() }, set: { m in
                            AppProfiles.shared.setRoad(m); road = m.rawValue; NativeRelay.shared.road.reset()
                        })) {
                            ForEach(RoadMode.allCases, id: \.self) { Text($0.label).tag($0) }
                        }
                        .pickerStyle(.segmented)
                        .disabled(link.paired == nil)
                        .accessibilityIdentifier("relay.board")
                        Text(link.paired == nil ? (AppProfiles.shared.roadTrouble == .locked ? RoadTrouble.locked.words : "Pair with your Mac first (below).") :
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
