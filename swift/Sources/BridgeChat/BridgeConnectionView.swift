import SwiftUI

/// Every app's one way to its bridge over the relay (to-do #349): the pairing (Keychain, this app on this device only)
/// and the profiles, and the relay road for every BridgeClient call. Roundhouse's own app keeps its RelayBoard (it adds
/// the board's relay switch); the other apps call `install()` once at launch and put
/// BridgeConnectionView in their AI settings.
@MainActor
public enum AppRelay {
    /// The relay switch (UserDefaults bool), the same key as Roundhouse's: a relay profile turns it on (BridgeProfiles).
    nonisolated public static let key = "boardViaRelay"
    public static let link = PhoneLink()
    public static let profiles = BridgeProfiles(link: link, relayKey: key)

    /// The live profile's road (to-do #477): his choice, else Automatic.
    nonisolated public static func mode(defaults: UserDefaults = .standard) -> RoadMode { RoadMode.live(defaults: defaults) }
    /// Whether bridge calls go through the relay now (without waiting: "auto" says what the address did last).
    nonisolated public static func on(defaults: UserDefaults = .standard) -> Bool {
        NativeRelay.shared.road.guess(RoadMode.taken(defaults: defaults, relayKey: key), paired: KeychainPhoneLinkStore().mayBePaired) == .relay
    }

    /// Once at launch: every BridgeClient call takes the live profile's road (NativeRelay, BridgeRoad): the address, the
    /// relay, or (auto) the address while this network reaches it, else the relay.
    public static func install() {
        NativeRelay.shared.install(link: link, mode: { RoadMode.taken(relayKey: key) }, paired: { KeychainPhoneLinkStore().mayBePaired })
    }
}

/// Settings › the AI's bridge, the same in every app (msg #522): the profiles (ProfilesView) with "Add a Mac" →
/// "Scan its code" or "Type its address", and for a live relay profile its pairing line and the scan sheet
/// (PhoneApprovalsView: the code to type at the Mac, then Device approvals). `switched` runs after the live profile
/// changed (the app reloads whatever it holds from the old bridge).
public struct BridgeConnectionView: View {
    @ObservedObject var profiles: BridgeProfiles
    @ObservedObject var link: PhoneLink
    @ObservedObject var roads = RoadWatch.shared
    let switched: () -> Void
    @State private var pairing = false

    public init(profiles: BridgeProfiles, link: PhoneLink, switched: @escaping () -> Void = {}) {
        self.profiles = profiles; self.link = link; self.switched = switched
    }
    /// The app's own (AppRelay): its profiles and its pairing.
    @MainActor public init(switched: @escaping () -> Void = {}) {
        self.init(profiles: AppRelay.profiles, link: AppRelay.link, switched: switched)
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            ProfilesView(profiles: profiles, switched: switched, pairRelay: { pairing = true })
            if link.paired != nil || profiles.roadTrouble == .locked { roadLine }
            if let t = profiles.roadTrouble, t != .addressOnly, !(ThisMac.here && t == .unpaired) { troubleLine(t) }   // Address only says it itself
            else if profiles.active.viaRelay || (link.paired != nil && profiles.liveMode != .direct) { relayLine }
        }
        .onChange(of: link.paired) { _, _ in profiles.capture() }
        #if canImport(UIKit)
        .sheet(isPresented: $pairing, onDismiss: { profiles.capture() }) {
            NavigationStack {
                PhoneApprovalsView(link: link)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { pairing = false }.accessibilityIdentifier(BridgeChatID.relayPairDone) } }
            }
        }
        #endif
    }

    /// The live profile's road (to-do #477): Automatic, Address only or Relay only, and the one in use now.
    private var roadLine: some View {
        VStack(alignment: .leading, spacing: 4) {
            Picker("Road", selection: Binding(get: { profiles.liveMode }, set: { m in profiles.setRoad(m); NativeRelay.shared.road.reset() })) {
                ForEach(RoadMode.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented)
            .accessibilityIdentifier(BridgeChatID.roadPicker)
            Text(RoadWatch.words(roads.road, mode: profiles.liveMode, trouble: profiles.roadTrouble)).font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.roadInUse)
        }
    }

    /// The relay cannot be used (to-do #4034): why, and the one button that mends it.
    private func troubleLine(_ t: RoadTrouble) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Label { Text(t.words).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange) }
                .font(.footnote).accessibilityElement(children: .combine).accessibilityIdentifier(BridgeChatID.roadTrouble)
            Button(t.button) { if t == .unpaired { pairing = true } else { profiles.capture() } }
                .buttonStyle(.bordered).frame(minHeight: 44).accessibilityIdentifier(BridgeChatID.roadMend)
        }
    }

    /// The live relay profile: paired or not, and the button that scans (or shows the pairing and approvals).
    private var relayLine: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(Self.relayWords(link.paired)).font(.footnote).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.relayPairStatus)
            if link.paired != nil, let t = link.trouble ?? (link.reconnecting ? "Connecting to your Mac again…" : nil) {
                Text(t).font(.footnote).foregroundStyle(.orange).fixedSize(horizontal: false, vertical: true)   // to-do #402
            }
            if link.paired != nil || !ThisMac.here {
                Button(link.paired == nil ? "Scan the pairing code" : "Pairing and approvals") { pairing = true }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier(BridgeChatID.relayPairOpen)
            }
        }
    }

    /// What the live relay profile's line says.
    public static func relayWords(_ paired: PhoneLink.Stored?) -> String {
        guard let p = paired else {
            if ThisMac.here { return "Not paired yet. On a Mac, add the address Roundhouse shows instead: \u{201C}Add a Mac\u{201D}, then \u{201C}Type its address\u{201D}." }
            return "Not paired yet: on your Mac, open Roundhouse and press \"Pair a device\", then scan its code. Until then nothing is sent."
        }
        return "Paired (code \(p.code)) through \(URL(string: p.relay)?.host ?? p.relay). What goes through the relay is end-to-end encrypted."
    }
}
