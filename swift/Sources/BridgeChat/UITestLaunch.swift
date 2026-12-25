import Foundation

/// Launch arguments and environment the apps' XCUITest targets pass. Simulator DEBUG builds only: on a device (or in
/// release) everything here compiles to nothing, so no launch can wipe or seed the user's stored data.
///   -uitest              the app skips its audio boot (the simulator's microphone RPC can hang and abort the app) and
///                        starts from clean state: the bundle's saved preferences and `Application Support/ai/` are removed
///   -uitest-keep-state   with -uitest: keep what the previous launch saved (relaunch tests)
///   -uitest-seed-chat    the Ask chat for `sessionKey` is replaced with 60 numbered messages ("Message 0" ...)
///   -uitest-seed-terminal  with -uitest-seed-chat: the numbered messages go to the terminal chat instead (single-AI hosts)
///   NR_SEED_DEFAULTS     JSON object; each key is written to the persistent defaults domain (never as `-key value`
///                        launch arguments: the argument domain overrides reads, so a toggle would appear not to save)
///   NR_SEED_CHAT         JSON object `{ "<file key>": [ {role, text, from?}... ] }`; the key is the session key for the
///                        Ask chat, `<key>-terminal` for the Worker tab. A row may carry `images: [{id, w, h}]`, `rowId`, `noteId` and `replyTo: {kind, id, snippet}` (#1779). `<key>-desk` takes Front Desk rows
///                        `[ {kind, id, t, text, src?, label?, fwd?, from?, oneoff?, answered?} ]`
///   NR_BRIDGE_URL        written as `bridgeURL`
///   NR_SEED_PAIRING      a relay address: a stand-in relay pairing is saved (its keys sign nothing), as a paired phone has
///   NR_STUB_CAMERA       the attach menu's Take Photo attaches a stand-in picture instead of opening the camera
///   NR_FAKE_DICTATION    JSON `{partials, every, seconds, turns?}`: Speak runs ScriptedDictation (fixed words, a silent clip), no microphone;
///                        `turns` (story #323): one list of partials per start, as hands-free listens again and again
///   NR_FAKE_SPEECH       JSON `{seconds, bargeIn?}` (story #323): hands-free's silent voice "reads" for that long; the listed
///                        readings (1 is the first) are cut off halfway as if he spoke over them
///   NR_PUSH_TAP          JSON userInfo of a tapped push (`{"todo": 7}`): BridgePush.enable routes it as a real tap (O3)
///   NR_STUB_ANTHROPIC    the address of a StubAnthropic on this machine: Anthropic is reached there (any other address is ignored)
///   NR_HARDWARE_KEYBOARD the app says a hardware keyboard is connected (to-do #3072); without it a UI test has none
///   NR_LOCAL_ONLY        the app ends at the first request that would leave this machine (LocalOnlyGuard)
public enum UITestLaunch {
    /// Also true in a hosted XCTest process, which launches the app too.
    public static var active: Bool {
        #if DEBUG && targetEnvironment(simulator)
        let p = ProcessInfo.processInfo
        return p.arguments.contains("-uitest") || p.environment["XCTestConfigurationFilePath"] != nil
        #else
        return false
        #endif
    }

    /// `NR_FAKE_INPUT` (a ear-app TestSignal.Script text) on a -uitest launch; nil otherwise. The apps' models start the
    /// scripted fake input instead of the microphone when this is set.
    public static var fakeInputScript: String? { env("NR_FAKE_INPUT") }

    /// The environment value for `name` (simulator DEBUG UI-test launches only; nil otherwise).
    public static func env(_ name: String) -> String? {
        #if DEBUG && targetEnvironment(simulator)
        guard ProcessInfo.processInfo.arguments.contains("-uitest") else { return nil }
        return ProcessInfo.processInfo.environment[name]
        #else
        return nil
        #endif
    }

    /// Call first thing in the App's `init()`, before any model or @AppStorage reads what it seeds.
    public static func prepare(sessionKey: String, directory: URL = ChatStore.defaultDirectory()) {
        #if DEBUG && targetEnvironment(simulator)
        let args = ProcessInfo.processInfo.arguments
        guard args.contains("-uitest") else { return }
        let env = ProcessInfo.processInfo.environment
        if env["NR_LOCAL_ONLY"] != nil { LocalOnlyGuard.install(stopApp: true) }
        if let u = env["NR_STUB_ANTHROPIC"].flatMap({ URL(string: $0) }), LocalOnlyGuard.isLocal(u) {
            AIConnect.addressOverride = { $0.id == AIProvider.anthropic.id ? u : nil }
        }
        let defaults = UserDefaults.standard
        if !args.contains("-uitest-keep-state") {
            if let id = Bundle.main.bundleIdentifier { defaults.removePersistentDomain(forName: id) }
            try? FileManager.default.removeItem(at: directory)
            KeychainBridgeProfileStore().clear(); KeychainPhoneLinkStore().clear()   // profiles and the pairing start over too
        }
        if let json = env["NR_SEED_DEFAULTS"], let obj = parse(json) as? [String: Any] {
            for (k, v) in obj { defaults.set(v, forKey: k) }
        }
        if let url = env["NR_BRIDGE_URL"] { defaults.set(url, forKey: "bridgeURL") }
        if let relay = env["NR_SEED_PAIRING"] {
            let ch = PhoneRelay.Channel(key: Data(repeating: 7, count: 32), toPhone: "uitest-phone", toBridge: "uitest-bridge", pid: "uitest")
            try? KeychainPhoneLinkStore().save(PhoneLink.Stored(relay: relay, channel: ch, code: "TEST-0001", deviceKey: Data([1]),
                                                                approveKey: Data([2]), pairedAt: Date(timeIntervalSince1970: 1_790_000_000)))
        }
        let base = Date(timeIntervalSince1970: 1_790_000_000)
        if let json = env["NR_SEED_CHAT"], let obj = parse(json) as? [String: Any] {
            for (key, value) in obj {
                guard let rows = value as? [[String: Any]] else { continue }
                if key.hasSuffix("-desk") {
                    let desk = rows.enumerated().compactMap { i, r -> DeskRow? in
                        guard let data = try? JSONSerialization.data(withJSONObject: r) else { return nil }
                        return try? JSONDecoder().decode(DeskRow.self, from: data)
                    }
                    try? DeskStore.writeFixture(rows: desk, last: desk.map(\.t).max() ?? 0,
                                                sessionKey: String(key.dropLast("-desk".count)), directory: directory)
                } else {
                    let msgs = rows.enumerated().map { i, r in
                        ChatMessage(id: "uitest-\(key)-\(i)", role: ChatMessage.Role(rawValue: r["role"] as? String ?? "user") ?? .user,
                                    text: r["text"] as? String ?? "", at: base.addingTimeInterval(Double(i) * 60), from: r["from"] as? String,
                                    rowId: r["rowId"] as? Int,
                                    images: (r["images"] as? [[String: Any]]).map { $0.compactMap { d in
                                        (d["id"] as? String).map { NoteImage(id: $0, w: d["w"] as? Int, h: d["h"] as? Int) } } },
                                    noteId: r["noteId"] as? Int,
                                    replyTo: (r["replyTo"] as? [String: Any]).flatMap { q in
                                        (q["id"] as? Int).map { ReplyRef(kind: q["kind"] as? String ?? "msg", id: $0, snippet: q["snippet"] as? String ?? "") } })
                    }
                    try? ChatStore.writeFixture(msgs, sessionKey: key, directory: directory)
                }
            }
        }
        if args.contains("-uitest-seed-chat") {
            let msgs = (0..<60).map { i -> ChatMessage in
                let user = i % 2 == 0
                let text = user ? "Message \(i): which scale fits over this progression?"
                    : "Message \(i): " + String(repeating: "Try the dorian mode over the minor harmony and keep the root on the downbeat. ", count: 1 + i % 4)
                return ChatMessage(id: "uitest-\(i)", role: user ? .user : .assistant, text: text, at: base.addingTimeInterval(Double(i) * 60))
            }
            let key = args.contains("-uitest-seed-terminal") ? sessionKey + "-terminal" : sessionKey
            try? ChatStore.writeFixture(msgs, sessionKey: key, directory: directory)
        }
        #endif
    }

    private static func parse(_ json: String) -> Any? {
        json.data(using: .utf8).flatMap { try? JSONSerialization.jsonObject(with: $0) }
    }
}
