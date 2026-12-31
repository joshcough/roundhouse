import Foundation
import SwiftUI
import BridgeChat
import RoundhouseUI

/// The board's Settings, the app's side (to-do #352: one Settings in every app, the board's). The board draws Profiles,
/// Devices, Bridge and This device; the app keeps what a page cannot: the profiles in the Keychain (BridgeProfiles: the
/// ones the app already had are what the board shows, nothing to migrate), the relay pairing and its camera, Face ID for
/// a Bridge change (BridgeAdminModel), and the device's own switches. The page asks with `nrNative` messages of op
/// `shell`, `profile`, `pref`, `admin` and `settingsClosed` (`op` checks each one); the app answers with an `nr-native`
/// event of kind `shell` (its state) or `admin` (a signed change's result). Board side: board/src/Bridge/Types/Shell.purs.
enum BoardSettings {
    static let maxName = 40, maxURL = 300, maxToken = 300, maxValue = 300

    /// A Bridge setting's new value: on / off, an address, a number of seconds (to-do #517), or none (out of the settings file).
    enum Value: Equatable { case bool(Bool), text(String), int(Int), none }

    enum Op: Equatable {
        case hello
        case switchTo(UUID)
        case addDirect(name: String, url: String, token: String)
        /// to-do #837: `url` and `token` when the sheet gave an address too (a profile with both from the start)
        case addRelay(name: String, url: String = "", token: String = "")
        case pair(UUID)
        /// `url`: nil keeps the address; "" takes a paired profile's address away (to-do #837)
        case edit(UUID, name: String, url: String?, token: String?)
        case remove(UUID)
        case push(UUID, on: Bool)
        case road(UUID, RoadMode)
        case test
        case demo
        case pref(key: String, on: Bool)
        /// to-do #760: the board's Text size, as BridgeChat's TextSize (the app's own Text size follows the board's)
        case textSize(TextSize)
        case adminSet(key: String, value: Value)
        case adminRestart
        case adminForget(String)
        case closed
    }

    /// Story #281: Dictation's line about the last dictation (a note; nothing to set).
    static let timingKey = "dictationTiming"
    /// To-do #3255: hands-free's stage log, copied on his tap (a button).
    static let handsFreeLogKey = "handsFreeLog"
    /// This device's switches the board may set: notifications, and the dictation choice's options (DictationSetting; the
    /// old switch names left with to-do #836, and a pick from the board was dropped here until to-do #1273).
    /// The Macs shared with the person's other apps: the switch, and while it asks which side counts, its line and its answers.
    static let shareKey = "shareMacs", shareAskKey = "shareMacs.ask", shareMineKey = "shareMacs.mine", shareTheirsKey = "shareMacs.theirs", shareCancelKey = "shareMacs.cancel"
    static let prefKeys: Set<String> = [shareKey, shareMineKey, shareTheirsKey, shareCancelKey, "notifications", "agentNotices", LiveActivityHost.onKey, LiveActivityHost.detailsKey, DictationSetting.deviceKey, DictationSetting.macKey, DictationSetting.appleKey, handsFreeLogKey]

    /// An address the app can use: http or https with a host.
    static func usableURL(_ s: String) -> Bool {
        guard let u = URL(string: s), let scheme = u.scheme?.lowercased(), ["http", "https"].contains(scheme), let h = u.host, !h.isEmpty else { return false }
        return !s.contains(" ")
    }

    /// The page's message, checked: v 1, a known op, every text within its limit, ids that are the app's own shape;
    /// nil for anything else (nothing happens).
    static func op(_ body: Any) -> Op? {
        guard let o = body as? [String: Any], let v = o["v"] as? NSNumber, CFGetTypeID(v) != CFBooleanGetTypeID(), v.doubleValue == 1,
              let op = o["op"] as? String else { return nil }
        func text(_ k: String, _ max: Int) -> String? {
            guard let s = o[k] as? String else { return nil }
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.count <= max ? t : nil
        }
        let id = (o["id"] as? String).flatMap(UUID.init(uuidString:))
        switch op {
        case "shell": return o["action"] as? String == "hello" ? .hello : nil
        case "settingsClosed": return .closed
        case "textSize":   // to-do #760: one of TextSize's five steps, a whole number
            guard let n = o["step"] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue == n.doubleValue.rounded(),
                  let size = TextSize(rawValue: n.intValue) else { return nil }
            return .textSize(size)
        case "pref":
            guard let k = o["key"] as? String, prefKeys.contains(k), let on = o["on"] as? Bool else { return nil }
            return .pref(key: k, on: on)
        case "profile":
            switch o["action"] as? String {
            case "switch": return id.map(Op.switchTo)
            case "pair": return id.map(Op.pair)
            case "remove": return id.map(Op.remove)
            case "push":   // to-do #329: that profile's notifications on this device
                guard let id, let on = o["on"] as? Bool else { return nil }
                return .push(id, on: on)
            case "test": return .test
            case "demo": return .demo   // Try the demo (DemoMode)
            case "road":   // to-do #544: Connection's road for the live profile
                guard let id, let r = (o["road"] as? String).flatMap(RoadMode.init(rawValue:)) else { return nil }
                return .road(id, r)
            case "addRelay":   // to-do #837: an address (and its token) may come with it
                guard let n = text("name", maxName) else { return nil }
                if o["url"] != nil, text("url", maxURL) == nil { return nil }
                if o["token"] != nil, text("token", maxToken) == nil { return nil }
                let u = text("url", maxURL) ?? ""
                if !u.isEmpty, !usableURL(u) { return nil }
                return .addRelay(name: n, url: u, token: u.isEmpty ? "" : text("token", maxToken) ?? "")
            case "addDirect":
                guard let n = text("name", maxName), let u = text("url", maxURL), usableURL(u) else { return nil }
                if o["token"] != nil, text("token", maxToken) == nil { return nil }
                return .addDirect(name: n, url: u, token: text("token", maxToken) ?? "")
            case "edit":
                guard let id, let n = text("name", maxName) else { return nil }
                if o["url"] != nil, text("url", maxURL) == nil { return nil }
                let u = text("url", maxURL)
                if let u, !u.isEmpty, !usableURL(u) { return nil }
                if o["token"] != nil, text("token", maxToken) == nil { return nil }
                return .edit(id, name: n, url: u, token: o["token"] == nil ? nil : text("token", maxToken))
            default: return nil
            }
        case "admin":
            switch o["action"] as? String {
            case "restart": return .adminRestart
            case "forget":
                guard let d = o["id"] as? String, (1...64).contains(d.count),
                      d.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) || "-_.:".unicodeScalars.contains($0) }) else { return nil }
                return .adminForget(d)
            case "set":
                guard let k = o["key"] as? String, (1...40).contains(k.count), k.unicodeScalars.allSatisfy({ $0.isASCII && CharacterSet.alphanumerics.contains($0) }) else { return nil }
                switch o["value"] {
                case let b as NSNumber where CFGetTypeID(b) == CFBooleanGetTypeID(): return .adminSet(key: k, value: .bool(b.boolValue))
                case let n as NSNumber where n.doubleValue == n.doubleValue.rounded() && (0...600).contains(n.doubleValue): return .adminSet(key: k, value: .int(n.intValue))
                case let s as String where s.count <= maxValue: return .adminSet(key: k, value: s.isEmpty ? .none : .text(s))
                case is NSNull: return .adminSet(key: k, value: .none)
                default: return nil
                }
            default: return nil
            }
        default: return nil
        }
    }

    /// One of this device's switches as the board draws it.
    /// `kind`: "switch"; "button" (to-do #3255: `status` is on it, a tap sends its key); or, for Dictation's one choice (to-do #836, DictationSetting), "note" (a line of words) and
    /// "choice" (one option of the run of choices it stands in: exactly one is on, and a tap picks it).
    struct Pref: Equatable {
        let key: String; let label: String; let help: String; let on: Bool; let status: String
        var kind = "switch"
        /// A choice that cannot do what it says right now: its line is drawn in the warning colour while it is picked.
        var warn = false
    }

    /// The `shell` event's detail: every profile (the live one as the app reads it now), the switches, whether a Bridge
    /// change can be signed here (a relay pairing), and the last words. A token never goes to the page, only whether
    /// there is one.
    /// `demo`: DemoMode's profile, if there is one (its summary says what it is), and whether the demo is live.
    /// `textSize`: the app's Text size if one was ever chosen (to-do #760: the board draws at it), else null.
    @MainActor static func state(_ profiles: BridgeProfiles, prefs: [Pref], admin: Bool, note: String, demo: UUID? = nil, textSize: TextSize? = nil) -> [String: Any] {
        ["kind": "shell", "active": profiles.activeID.uuidString, "admin": admin, "note": note,
         "textSize": textSize.map { $0.rawValue as Any } ?? NSNull(),
         "demo": demo != nil && demo == profiles.activeID ? "live" : "offered",
         "profiles": profiles.profiles.map { p -> [String: Any] in
             // to-do #837: `relay` is the host of the relay it is paired through ("" unpaired), `demo` the demo's profile
             ["id": p.id.uuidString, "name": p.name, "kind": p.viaRelay ? "relay" : "direct", "road": p.mode.rawValue,
              "relay": p.pairing.map { URL(string: $0.relay)?.host ?? $0.relay } ?? "", "demo": p.id == demo,
              "summary": p.id == demo ? demoSummary : p.summary,
              "url": p.url, "hasToken": !p.token.isEmpty, "paired": p.pairing != nil, "push": p.push]
         },
         "prefs": prefs.map { ["key": $0.key, "label": $0.label, "help": $0.help, "on": $0.on, "status": $0.status, "kind": $0.kind, "warn": $0.warn] }]
    }

    /// The app's Text size, only when one was chosen (TextSize.current reads nothing as Default).
    static func chosenTextSize(_ defaults: UserDefaults) -> TextSize? {
        defaults.object(forKey: TextSize.key) == nil ? nil : TextSize.current(defaults)
    }

    static let demoSummary = "Demo · made-up rows on this device"

    /// The `road` event's detail (msg #750: the header's connection label, board ConnHelpers.roadWord): the road the
    /// live profile is on now ("direct", "relay", or "" before any call has picked) and the address's host (a Tailscale or
    /// VPN address says "Direct · VPN"). Sent on the page's hello and whenever BridgeRoad's road changes.
    /// To-do #2328: on the relay, why (board ConnHelpers.relayLine says it in words): "chosen" (Relay only), "noAddress"
    /// (no address to try), "noAnswer" (the address did not answer); `net` the network's kind ("wifi", "cellular", "");
    /// `tried` when the address was last tried (epoch ms, 0 never). Sent again after every try.
    /// To-do #4034: `fix` is why the relay cannot be used (RoadTrouble: "locked", "unpaired", "addressOnly"; "" it can).
    nonisolated static func road(mode: RoadMode, paired: Bool, inUse: Road?, guess: Road, host: String?,
                                 net: String = "", tried: Date? = nil, fix: RoadTrouble? = nil) -> [String: Any] {
        let r: String
        switch mode {
        case .direct: r = "direct"
        case .relay: r = paired ? "relay" : "direct"
        case .auto: r = paired ? (inUse ?? guess).rawValue : "direct"
        }
        // a Double always: `?? 0` inside the [String: Any] literal typed the 0 as an Int (CI: `as? Double` was nil)
        let triedMs: Double = tried.map { ($0.timeIntervalSince1970 * 1000).rounded() } ?? 0.0
        return ["kind": "road", "road": r, "host": host ?? "", "why": RoadWatch.relayWhy(r, mode: mode, host: host), "net": net,
                "tried": triedMs, "fix": fix?.rawValue ?? ""]
    }
    /// The same for the live profile now.
    @MainActor static func road() -> [String: Any] {
        if DemoMode.isLive() { return ["kind": "road", "road": "demo", "host": ""] }   // the header says Demo
        let mode = RelayBoard.mode(), taken = RelayBoard.taken(), paired = KeychainPhoneLinkStore().mayBePaired, road = NativeRelay.shared.road
        // Automatic with the relay as its only way: there is no address, the built-in one is not this Mac's
        return Self.road(mode: mode, paired: paired, inUse: taken == mode ? road.road : .relay, guess: road.guess(taken, paired: paired),
                         host: taken == mode ? BoardShell.relayConfig().baseURL.host : nil, net: road.network, tried: road.lastDirectTry,
                         fix: AppProfiles.shared.roadTrouble)
    }

    /// Test's good answer, by the road the call took.
    nonisolated static func answered(_ road: String?) -> String {
        switch road {
        case "relay": return "The Mac answered through the relay."
        case "direct": return "The Mac answered at its address."
        default: return "The Mac answered."
        }
    }

    static func adminResult(error: String?, restarting: Bool) -> [String: Any] {
        ["kind": "admin", "error": error.map { $0 as Any } ?? NSNull(), "restarting": restarting]
    }

    /// The script that hands a detail to the page (an `nr-native` event, as BoardNative.script does).
    static func script(_ d: [String: Any]) -> String {
        let data = (try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys])) ?? Data("{}".utf8)
        let json = String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: \(json)}));"
    }

    /// Opens the board's Settings (the token line's "Open Settings"): board readHash takes `#/settings`.
    static let openScript = "location.hash = \"/settings\";"
    /// The bundled board showing Settings (the old-bridge page's Settings, and any app that embeds them).
    static let start = URL(string: "nr-board://app/board/#/settings")!
}

/// What the view does after an op: nothing, load the page again on the live bridge, open the relay's camera, or close a
/// sheet that shows only Settings.
enum BoardSettingsEffect: Equatable { case none, reload, scan, closed }

/// Runs the board's Settings ops on the app's own objects and tells the page what it has now.
@MainActor
final class BoardSettingsHost {
    static let shared = BoardSettingsHost()
    let profiles: BridgeProfiles
    let link: PhoneLink
    let admin: BridgeAdminModel
    let defaults: UserDefaults
    var note = ""
    /// The joining with the person's other apps; nil: this launch has none. Tests set their own.
    lazy var sharing: SharedMacs? = AppSharing.macs
    /// The Macs set up differently here and there, while the switch waits for which side counts.
    private var shareAsk: [String]?
    /// What the last answer did, until Settings is opened again.
    private var shareSaid = ""
    /// The seam that tells a profile's bridge about this device's notifications (AppProfiles.tellBridge; tests swap it).
    var tellBridge: (BridgeProfile, _ forget: Bool) async -> Bool = { p, forget in await AppProfiles.tellBridge(p, forget: forget) }
    /// The test seam for Test (the live bridge's model list). to-do #837: the answer says which way it came, in the
    /// card's own words (the address or the relay).
    var testBridge: () async -> String = {
        do {
            _ = try await BridgeClient(config: ChatAppHost.config()).models()
            let road = await BoardSettings.road()["road"] as? String
            return BoardSettings.answered(road)
        }
        catch let e as BridgeError { return e.words.prefix(1).uppercased() + e.words.dropFirst() + "." }
        catch { return "The bridge is not answering." }
    }
    /// Story #240: does the live bridge have the Dictation add-on? Asked each time the page says hello (Settings opened);
    /// the answer is saved where the rows read it. Tests swap it.
    var askDictation: (UserDefaults) async -> Bool? = { d in await DictationRefine.ask(BridgeClient(config: ChatAppHost.config(defaults: d)), d) }

    init(profiles: BridgeProfiles = AppProfiles.shared, link: PhoneLink = RelayBoard.link, defaults: UserDefaults = .standard) {
        self.profiles = profiles; self.link = link; self.defaults = defaults
        admin = BridgeAdminModel(link: link)
    }

    /// Applies `op`; `send` hands a detail to the page. The answer says what the view does next.
    func handle(_ op: BoardSettings.Op, send: @escaping ([String: Any]) -> Void) async -> BoardSettingsEffect {
        var effect = BoardSettingsEffect.none
        switch op {
        case .hello:
            shareAsk = nil; shareSaid = ""   // Settings opened anew: a question left open is over, and sharing is off
            profiles.readAgain()   // "Try again" of an unreadable pairing says hello (to-do #4034)
            send(BoardSettings.road())   // the header's connection label
            // story #240: the Mac's dictation option shows only once the bridge says it has the add-on; ask, and send
            // the rows again when the answer changes them
            if dictationOffered(), !DictationRefine.runsOnMac {
                let before = DictationRefine.offered(defaults)
                Task { [weak self] in
                    guard let self, let now = await self.askDictation(self.defaults), now != before else { return }
                    send(await self.state())
                }
            }
        case .closed: return .closed
        case .switchTo(let id): note = ""; if profiles.switchTo(id) { effect = .reload }
        case .addDirect(let name, let url, let token): note = ""; profiles.addDirect(name: name, url: url, token: token); effect = .reload
        case .addRelay(let name, let url, let token):
            // to-do #837: with an address it is a profile by address that the camera then pairs (address and relay:
            // Automatic); if the scan is given up, the address still works
            note = ""
            if url.isEmpty { profiles.addRelay(name: name) } else { profiles.addDirect(name: name, url: url, token: token) }
            effect = .scan
        case .pair(let id):
            note = ""
            if id != profiles.activeID { _ = profiles.switchTo(id) }
            effect = .scan
        case .edit(let id, let name, let url, let token):
            // to-do #544: a relay profile takes an address too (its Mac on this network).
            // To-do #837: an empty address takes the address away, only from a paired profile (the relay is then all it
            // has); an unpaired one keeps its address, the one way to its Mac.
            // To-do #4034: neither changes the road he chose; Automatic uses what there is.
            let old = profiles.profiles.first { $0.id == id }
            let before = old?.name
            let url = url == "" && old?.pairing == nil ? nil : url
            if profiles.update(id, name: name, url: url, token: token) { effect = .reload }
            if let old, old.pairing != nil, old.url.isEmpty, let url, !url.isEmpty {
                profiles.setRelayOnly(id, false); effect = .reload   // update() already made the road probe the new address
            }
            if let old, old.pairing != nil, !old.url.isEmpty, url == "" {
                profiles.setRelayOnly(id, true)
                if id == profiles.activeID { effect = .reload }
            }
            // a new name is that bridge's pushes' new subtitle (to-do #329)
            if let p = profiles.profiles.first(where: { $0.id == id }), p.name != before { Task { await tellBridge(p, false) } }
        case .remove(let id):
            // that bridge stops pushing to this device (to-do #329); its pairing goes with the profile, so ask first
            if let p = profiles.profiles.first(where: { $0.id == id }), id != profiles.activeID { Task { await tellBridge(p, true) } }
            profiles.remove(id)
        case .push(let id, let on):
            if profiles.setPush(id, on: on), let p = profiles.profiles.first(where: { $0.id == id }) {
                note = await tellBridge(p, false) ? "" : "Couldn't reach \(p.name) now: it hears this when you next use it."
            }
        case .road(let id, let m):
            note = ""
            if profiles.profiles.first(where: { $0.id == id })?.mode != m {
                profiles.setRoad(id, m)
                // each call reads the road as it goes (RelayBoard.viaRelay): no reload, so Settings stays open on it
                if id == profiles.activeID { NativeRelay.shared.road.reset(); send(BoardSettings.road()) }
            }
        case .test:
            note = "Testing…"; send(await state())
            note = await testBridge()
        case .demo: note = ""; if DemoMode.enter(profiles, defaults: defaults) { effect = .reload }
        case .pref(let key, let on): await setPref(key, on)
        case .textSize(let size): TextSize.set(size, defaults)   // the native sheets follow; the state below says it back
        case .adminSet(let key, let value):
            guard link.paired != nil else { break }
            switch value {
            case .bool(let b): await admin.set(key, b)
            case .text(let s): await admin.set(key, s)
            case .int(let n): await admin.set(key, n)
            case .none: await admin.set(key, nil)
            }
            send(BoardSettings.adminResult(error: admin.error, restarting: false))
        case .adminRestart:
            guard link.paired != nil else { break }
            Task { await admin.restart() }   // it waits for the bridge to come back: the page hears at once
            try? await Task.sleep(for: .milliseconds(300))
            send(BoardSettings.adminResult(error: admin.error, restarting: admin.error == nil))
        case .adminForget(let d):
            guard link.paired != nil else { break }
            await admin.forget(id: d)
            send(BoardSettings.adminResult(error: admin.error, restarting: false))
            profiles.capture()   // forgetting this device unpairs it here too
        }
        if profiles.error != nil, note.isEmpty { note = profiles.error ?? "" }
        if effect == .none { send(await state()) }   // a reload says hello again
        return effect
    }

    /// The state the board draws.
    func state() async -> [String: Any] {
        profiles.capture()
        return BoardSettings.state(profiles, prefs: await prefs(), admin: link.paired != nil, note: note, demo: DemoMode.profileID(profiles, defaults: defaults),
                                   textSize: BoardSettings.chosenTextSize(defaults))
    }

    /// Puts words on the clipboard, on his tap only (tests swap it: never the real one).
    var copy: (String) -> Void = { UIPasteboard.general.string = $0 }
    private var copiedLog = false

    /// Does this app dictate? The recognizer says so when it is made (`DictationPrivacy.offered`); a UI test's scripted
    /// engine stands in for it. A unit test sets this.
    var dictationOffered: () -> Bool = { DictationPrivacy.offered || (UITestLaunch.active && BoardDictation.offered) }

    func prefs() async -> [BoardSettings.Pref] {
        var out: [BoardSettings.Pref] = []
        if BridgePush.shared.enabled {
            let st = await BridgePush.shared.status()
            out.append(.init(key: "notifications", label: "Notifications", help: "Claude's notes and Allow / Deny cards on this \(DictationPrivacy.deviceWord), from the bridge.",
                             on: !BridgePush.shared.muted, status: st.words))
        }
        let notices = await AgentNotices.shared.refreshStatus()
        out.append(.init(key: "agentNotices", label: "Notify me when a worker finishes or Claude asks", help: "This \(DictationPrivacy.deviceWord)'s own notification.",
                         on: AgentNotices.shared.on, status: notices == .off ? "" : notices.words))
        out += sharePrefs()
        out += await LiveActivityHost.shared.prefs()   // story #325: the Lock Screen (iPhone with the widgets only)
        // where his voice goes (to-do #836): the shared rows, the same words as every app's own Settings
        out += DictationSetting.rows(defaults, speech: dictationOffered()).map {
            .init(key: $0.key, label: $0.label, help: $0.help, on: $0.on, status: "", kind: $0.kind.rawValue, warn: $0.warn)
        }
        // story #281: what the last dictation measured, under the choice (the card's caption; none before a dictation)
        if dictationOffered(), let line = DictationTiming.line(defaults) {
            out.append(.init(key: BoardSettings.timingKey, label: line, help: "", on: false, status: "", kind: "note"))
        }
        if HandsFreeLog.sessions(defaults).isEmpty == false {
            out.append(.init(key: BoardSettings.handsFreeLogKey, label: "Hands-free log", help: "What the last \(HandsFreeLog.keep) hands-free sessions did: times and numbers, none of your words. Paste it into the chat when hands-free goes wrong.",
                             on: false, status: copiedLog ? "Copied" : "Copy", kind: "button"))
        }
        copiedLog = false
        return out
    }

    /// "Share with my other apps", under the profiles.
    func sharePrefs() -> [BoardSettings.Pref] {
        guard let sharing else { return [] }
        let device = DictationPrivacy.deviceWord
        guard sharing.canShare else {
            return [.init(key: BoardSettings.shareAskKey, label: "This build of Roundhouse cannot share its Macs with your other apps.", help: "", on: false, status: "", kind: "note")]
        }
        let on = sharing.isSharing, others = sharing.otherApps, asks = !on && shareAsk != nil
        var out = [BoardSettings.Pref(key: BoardSettings.shareKey, label: "Share with my other apps",
                                      help: asks ? "Not sharing yet. Choose below to start." : on ? "Your other apps on this \(device) can use the Macs above, and Roundhouse can use theirs."
                                          : "Off: Roundhouse keeps the Macs above to itself. Your other apps keep the ones they have.",
                                      on: on || asks, status: on && !shareSaid.isEmpty ? shareSaid : on && !others.isEmpty ? "Shared with \(others.formatted(.list(type: .and)))" : "")]
        guard let macs = shareAsk, !on else { return out }
        out.append(.init(key: BoardSettings.shareAskKey, label: "\(macs.formatted(.list(type: .and))) \(macs.count == 1 ? "is" : "are") set up differently in Roundhouse than in your other apps. Which setup should all of them use? No Mac is removed.",
                         help: "", on: false, status: "", kind: "note"))
        out.append(.init(key: BoardSettings.shareMineKey, label: "The setup in Roundhouse", help: "Your other apps change to it.", on: false, status: "Use Roundhouse's", kind: "button"))
        out.append(.init(key: BoardSettings.shareTheirsKey, label: "The setup in my other apps", help: "Roundhouse changes to it.", on: false, status: "Use theirs", kind: "button"))
        out.append(.init(key: BoardSettings.shareCancelKey, label: "Not now", help: "Nothing changes.", on: false, status: "Keep it off", kind: "button"))
        return out
    }

    private func share(_ side: SharedMacs.Side) {
        let names = (shareAsk ?? []).formatted(.list(type: .and))
        shareSaid = names.isEmpty ? "" : side == .mine ? "Your other apps now use Roundhouse's setup for \(names)" : "Roundhouse now uses your other apps' setup for \(names)"
        shareAsk = nil
        AppSharing.fromSettings = true
        sharing?.startSharing(side)
        AppSharing.fromSettings = false
    }

    func setPref(_ key: String, _ on: Bool) async {
        switch key {
        case BoardSettings.shareKey:
            shareAsk = nil; shareSaid = ""
            guard let sharing else { break }
            guard on else { sharing.stopSharing(); break }
            // it asks when an answer changes something; else both lists are simply joined
            let differ = sharing.differences()
            if differ.isEmpty { share(.shared) } else { shareAsk = differ }
        case BoardSettings.shareMineKey: if shareAsk != nil { share(.mine) }
        case BoardSettings.shareTheirsKey: if shareAsk != nil { share(.shared) }
        case BoardSettings.shareCancelKey: shareAsk = nil
        case "notifications": await BridgePush.shared.setNotifications(on: on)
        case "agentNotices": await AgentNotices.shared.setOn(on)
        case BoardSettings.handsFreeLogKey: if let t = HandsFreeLog.text(defaults) { copy(t); copiedLog = true }
        case LiveActivityHost.onKey, LiveActivityHost.detailsKey: await LiveActivityHost.shared.set(key, on)
        default: DictationSetting.set(key, on, defaults)
        }
    }
}

/// The board's Settings alone (the bundled board at `#/settings`), for a window that has no board to open them from:
/// the old-bridge page. Its Close (or Esc) closes the sheet; a switch or a new profile loads it again on the live
/// profile; "Add and scan the code" (or Pair) opens the relay's camera over it.
struct BoardSettingsSheet: View {
    var done: () -> Void
    @State private var page: BoardShellPage?
    @State private var relay = false

    var body: some View {
        ZStack {
            RoundhouseTheme.background.ignoresSafeArea()
            if let page { BoardWebView(page: page) }
        }
        .onAppear {
            guard page == nil else { return }
            let p = BoardShellPage(dictation: false, start: BoardSettings.start)
            p.onNative = { [weak p] m in
                guard case .shell(let op) = m, let p else { return }
                Task { @MainActor in
                    let effect = await p.runSettings(op)
                    if case .demo = op, effect == .reload { done(); return }   // the demo is on: the window shows it
                    switch effect {
                    case .closed: done()
                    case .reload: p.load()
                    case .scan: p.load(); relay = true
                    case .none: break
                    }
                }
            }
            page = p
            p.load()
        }
        .sheet(isPresented: $relay, onDismiss: { AppProfiles.shared.capture(); page?.load() }) {
            RelaySheet(link: RelayBoard.link) { relay = false }
        }
        .accessibilityIdentifier("shell.settingsPage")
    }
}
