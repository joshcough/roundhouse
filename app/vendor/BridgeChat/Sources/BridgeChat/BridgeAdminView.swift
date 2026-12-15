import SwiftUI

/// The bridge's own settings as GET /v1/bridge/settings answers them (bridge/settings.mjs, to-do #290). The board's
/// Bridge section reads the same answer (board/src/Bridge/Types/BridgeSettings.purs).
public struct BridgeSettingsInfo: Equatable {
    public struct Setting: Equatable, Identifiable {
        public var id: String { key }
        public let key: String
        public let label: String
        public let help: String          // one line of what it does for him (the bridge's words, the board shows the same)
        public let kind: String          // "bool", "url" or "seconds" (to-do #517)
        public let on: Bool
        public let text: String          // a url: the address in effect (ntfy.sh when none is saved)
        public let raw: String           // a url: what is saved ("" for none)
        public var seconds: Int = 0      // a seconds setting: its value
        public var choices: [Int] = []   // a seconds setting: what to offer (the value in effect is added when not among them)
        /// The choices with the value in effect among them, in order (the board's secondsChoices).
        public var secondsChoices: [Int] { choices.contains(seconds) ? choices : (choices + [seconds]).sorted() }
        /// How a choice reads: 0 is "At once", the rest "10 s" (the board's secondsText).
        public static func secondsText(_ n: Int) -> String { n == 0 ? "At once" : "\(n) s" }
        public let source: String        // flag | file | env | default
        public let from: String          // where the value came from, in his words (shown only under "The rest")
        public let pinned: Bool
        public let live: Bool
        public let pending: Bool

        /// The small line under a setting, only when there is something to know: locked by a flag, or a saved change
        /// waiting for a restart; otherwise empty (the board's settingNote, #312).
        public var note: String { pinned ? "Locked: set by a flag when the bridge starts." : pending ? "Restart needed" : "" }

        /// An older bridge sends no `from` (the board's sourceText).
        static func fromText(_ source: String) -> String {
            ["flag": "set by a flag when the bridge starts (change it there)", "file": "saved from the board or the app", "env": "from the launch agent's setup"][source] ?? "the default"
        }
    }
    /// One paired iPhone or iPad (to-do #341): id is the bridge's pairing id (this device knows its own: its channel's pid).
    public struct Device: Equatable, Identifiable {
        public let id: String
        public let name: String
        public let code: String
        public let lastSeenAt: Date?
    }
    public let settings: [Setting]
    public let readOnly: [(label: String, value: String)]
    public let restartNeeded: Bool
    public let supervised: Bool
    /// The bridge's paired devices; empty from an older bridge (it sends no list).
    public var devices: [Device] = []

    public static func == (a: Self, b: Self) -> Bool {
        a.settings == b.settings && a.restartNeeded == b.restartNeeded && a.supervised == b.supervised && a.devices == b.devices && a.readOnly.map { $0.label + "=" + $0.value } == b.readOnly.map { $0.label + "=" + $0.value }
    }

    /// nil when it is not the bridge's answer (an older bridge: 403 or another shape).
    public static func decode(_ data: Data) -> BridgeSettingsInfo? {
        guard let o = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let list = o["settings"] as? [[String: Any]] else { return nil }
        let settings: [Setting] = list.compactMap { s in
            guard let key = s["key"] as? String, let label = s["label"] as? String, let kind = s["type"] as? String else { return nil }
            let raw = s["value"] as? String ?? "", source = s["source"] as? String ?? ""
            var x = Setting(key: key, label: label, help: s["help"] as? String ?? "", kind: kind, on: s["value"] as? Bool ?? false, text: s["shown"] as? String ?? raw, raw: raw,
                            source: source, from: s["from"] as? String ?? Setting.fromText(source), pinned: s["pinned"] as? Bool ?? false, live: s["live"] as? Bool ?? false, pending: s["pending"] as? Bool ?? false)
            if kind == "seconds" {
                x.seconds = (s["value"] as? NSNumber)?.intValue ?? 0
                x.choices = (s["choices"] as? [NSNumber] ?? []).map(\.intValue)
            }
            return x
        }
        let ro = (o["readOnly"] as? [[String: Any]] ?? []).compactMap { r -> (label: String, value: String)? in
            guard let l = r["label"] as? String, let v = r["value"] as? String else { return nil }
            return (l, v)
        }
        let devices = (o["devices"] as? [[String: Any]] ?? []).compactMap { d -> Device? in
            guard let id = d["id"] as? String, let name = d["name"] as? String else { return nil }
            let seen = (d["lastSeenAt"] as? NSNumber)?.doubleValue ?? 0
            return Device(id: id, name: PhoneRelay.shown(name), code: d["code"] as? String ?? "", lastSeenAt: seen > 0 ? Date(timeIntervalSince1970: seen / 1000) : nil)
        }
        var info = BridgeSettingsInfo(settings: settings, readOnly: ro, restartNeeded: o["restartNeeded"] as? Bool ?? settings.contains { $0.pending },
                                      supervised: (o["restart"] as? [String: Any])?["supervised"] as? Bool ?? false)
        info.devices = devices
        return info
    }
}

/// The app's Bridge settings (to-do #290): the same switches as the board's Bridge section, through the phone relay.
/// Reading is a board call; every change and Restart is signed with Face ID (PhoneLink.admin), never the device key alone.
@MainActor
public final class BridgeAdminModel: ObservableObject {
    @Published public private(set) var info: BridgeSettingsInfo?
    @Published public private(set) var error: String?
    @Published public private(set) var busy = false
    @Published public private(set) var restarting = false
    let link: PhoneLink
    public init(link: PhoneLink) { self.link = link }

    public func load() async {
        guard link.paired != nil else { return }
        do {
            let a = try await link.rpc(method: "GET", path: "/v1/bridge/settings", app: "chat", body: nil)
            if a.status == 200, let i = BridgeSettingsInfo.decode(a.body) { info = i; error = nil; restarting = false }
            else if !restarting { error = Self.message(a) ?? "This bridge has no Bridge settings yet (update it)." }
        } catch { if !restarting { self.error = "The relay did not answer." } }
    }

    /// One setting: true / false, a relay address, or nil (take it out of the file: the launch agent's value applies).
    public func set(_ key: String, _ value: Any?) async {
        busy = true; defer { busy = false }
        do {
            let a = try await link.admin(op: "settings", args: [key: value ?? NSNull()])
            if a.status == 200, let i = BridgeSettingsInfo.decode(a.body) { info = i; error = nil } else { error = Self.message(a) ?? "Not saved." }
        } catch { self.error = "Not saved (\(error))." }
    }

    public func restart() async {
        busy = true; defer { busy = false }
        do {
            let a = try await link.admin(op: "restart")
            if a.status == 200 { restarting = true; error = nil } else { error = Self.message(a) ?? "Not restarted." }
        } catch { self.error = "Not restarted (\(error))." }
        // back: the first good read after it went (a relay setting it now reads may have changed what answers)
        for _ in 0..<15 where restarting { try? await Task.sleep(nanoseconds: 3_000_000_000); await load() }
    }

    /// Forget one paired device (to-do #341): signed with Face ID like a setting (admin op "forget"). Forgetting this
    /// device itself also drops its own pairing here once the bridge has answered.
    public func forget(_ d: BridgeSettingsInfo.Device) async { await forget(id: d.id) }

    /// The same by the device's pairing id (the board's Devices, to-do #352).
    public func forget(id: String) async {
        busy = true; defer { busy = false }
        let mine = id == link.paired?.channel.pid
        do {
            let a = try await link.admin(op: "forget", args: ["id": id])
            guard a.status == 200 else { error = Self.message(a) ?? "Not forgotten."; return }
            error = nil
            if mine { link.forget(); info = nil; return }
            await load()
        } catch { self.error = "Not forgotten (\(error))." }
    }

    static func message(_ a: PhoneLink.RpcAnswer) -> String? {
        ((try? JSONSerialization.jsonObject(with: a.body) as? [String: Any])?["error"] as? [String: Any])?["message"] as? String
    }
}

public struct BridgeAdminView: View {
    @ObservedObject var link: PhoneLink
    @StateObject private var model: BridgeAdminModel
    @State private var url = ""
    @State private var confirmOff = false
    @State private var confirmForget: String?

    public init(link: PhoneLink) { self.link = link; _model = StateObject(wrappedValue: BridgeAdminModel(link: link)) }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Bridge").font(.headline)
            if link.paired == nil {
                Text("Pair this device with your Mac to change the bridge's settings from here.").font(.footnote).foregroundStyle(.secondary)
            } else if let info = model.info {
                ForEach(info.settings) { s in row(s) }
                if !info.devices.isEmpty { devices(info.devices) }
                HStack {
                    Button(model.restarting ? "Restarting…" : "Restart bridge") { Task { await model.restart() } }
                        .buttonStyle(.borderedProminent)
                        .disabled(model.busy || model.restarting || !info.supervised)
                        .accessibilityIdentifier(BridgeChatID.bridgeAdminRestart)
                    Text(model.restarting ? "It reconnects by itself." : !info.restartNeeded ? "" : info.supervised ? "Restart needed: your saved changes start working after a restart." : "Restart needed: restart the bridge on the Mac to use your saved changes.")
                        .font(.footnote).fontWeight(info.restartNeeded && !model.restarting ? .semibold : .regular)
                        .foregroundStyle(info.restartNeeded && !model.restarting ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
                }
                DisclosureGroup("The rest (read-only)") {
                    ForEach(Array(info.readOnly.enumerated()), id: \.offset) { _, r in
                        Text("\(r.label): \(r.value)").font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
                    }
                    Text("Where each setting above comes from:").font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
                    ForEach(info.settings) { s in
                        Text("\(s.label): \(s.from)").font(.footnote).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }.font(.footnote)
                Text("Each change asks for Face ID.").font(.caption).foregroundStyle(.secondary)
            } else {
                Text(model.restarting ? "Restarting…" : "Reading the bridge's settings…").font(.footnote).foregroundStyle(.secondary)
            }
            if let e = model.error { Text(e).font(.footnote).foregroundStyle(.red).accessibilityIdentifier(BridgeChatID.bridgeAdminError) }
        }
        .task { await model.load() }
    }

    /// The paired devices (to-do #341), the board's Settings > Devices: each with its name, when the bridge last heard
    /// from it, and its own Forget (Face ID). This device is marked; forgetting it unpairs it here too.
    @ViewBuilder private func devices(_ list: [BridgeSettingsInfo.Device]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Devices").font(.subheadline).fontWeight(.semibold)
            ForEach(list) { d in
                let mine = d.id == link.paired?.channel.pid
                HStack {
                    VStack(alignment: .leading, spacing: 1) {
                        Text(d.name + (mine ? " (this device)" : "")).font(.callout)
                        if let at = d.lastSeenAt {
                            Text("last seen ") + Text(at, style: .relative) + Text(" ago")
                        }
                    }.font(.caption).foregroundStyle(.secondary)
                    Spacer()
                    if confirmForget == d.id {
                        Button("Forget", role: .destructive) { confirmForget = nil; Task { await model.forget(d) } }
                            .accessibilityIdentifier(BridgeChatID.bridgeAdminForgetConfirm)
                        Button("Keep") { confirmForget = nil }
                    } else {
                        Button("Forget") { confirmForget = d.id }.disabled(model.busy || model.restarting)
                            .accessibilityIdentifier(BridgeChatID.bridgeAdminForget(d.id))
                    }
                }.buttonStyle(.bordered)
                if confirmForget == d.id && mine {
                    Text("This device stops getting Claude's requests and can no longer reach the bridge through the relay until you pair it again.")
                        .font(.footnote).foregroundStyle(.orange)
                }
            }
            Text("Claude's requests go to every device here; the first answer counts.").font(.caption).foregroundStyle(.secondary)
        }
    }

    @ViewBuilder private func row(_ s: BridgeSettingsInfo.Setting) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            if s.kind == "bool" {
                Toggle(s.label, isOn: Binding(get: { s.on }, set: { v in
                    if s.key == "phoneRelay" && !v { confirmOff = true } else { Task { await model.set(s.key, v) } }
                }))
                .disabled(s.pinned || model.busy || model.restarting)
                .accessibilityIdentifier(BridgeChatID.bridgeAdminToggle(s.key))
            } else if s.kind == "seconds" {
                Picker(s.label, selection: Binding(get: { s.seconds }, set: { v in Task { await model.set(s.key, v) } })) {
                    ForEach(s.secondsChoices, id: \.self) { n in Text(BridgeSettingsInfo.Setting.secondsText(n)).tag(n) }
                }
                .disabled(s.pinned || model.busy || model.restarting)
                .accessibilityIdentifier(BridgeChatID.bridgeAdminSeconds(s.key))
            } else {
                Text(s.label)
                HStack {
                    // to-do #327: wraps, so the whole relay address shows at any width (it was cut off)
                    TextField(s.text, text: $url, axis: .vertical)
                        .lineLimit(1...4)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                        .disabled(s.pinned || model.busy || model.restarting)
                        .onAppear { url = s.raw }
                        .accessibilityIdentifier(BridgeChatID.bridgeAdminURL)
                    Button("Save") { Task { await model.set(s.key, url.isEmpty ? nil : url) } }
                        .disabled(s.pinned || model.busy || url == s.raw)
                }
            }
            if !s.help.isEmpty { Text(s.help).font(.caption).foregroundStyle(.secondary) }
            if !s.note.isEmpty {
                Text(s.note).font(.caption).fontWeight(s.pending ? .semibold : .regular)
                    .foregroundStyle(s.pending ? AnyShapeStyle(.orange) : AnyShapeStyle(.secondary))
            }
            if s.key == "phoneRelay" && confirmOff {   // asked in place (no native dialogs in this package)
                Text("After the bridge restarts, this device can no longer reach it through the relay; only the Mac can turn it back on.")
                    .font(.footnote).foregroundStyle(.orange)
                HStack {
                    Button("Turn off at the next restart", role: .destructive) { confirmOff = false; Task { await model.set("phoneRelay", false) } }
                        .accessibilityIdentifier(BridgeChatID.bridgeAdminConfirmOff)
                    Button("Keep it on") { confirmOff = false }
                }.buttonStyle(.bordered)
            }
        }
    }
}
