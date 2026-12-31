import XCTest
import Accounts
import BridgeChat
@testable import RoundhouseChat

/// to-do #352: the board's Settings, the app's side. The messages the app takes (and the ones it drops), the state it
/// sends (the profiles it already keeps, never a token), and the ops on its own profiles: switch and add reload the
/// page, a relay profile opens the camera, Edit and Delete change the list, Close closes a Settings-only sheet.
@MainActor
final class BoardSettingsTests: XCTestCase {
    private var suite = ""
    private var defaults: UserDefaults!
    private var store: MemProfiles!
    private var link: PhoneLink!

    override func setUp() {
        suite = "board-settings-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
        store = MemProfiles()
        link = PhoneLink(store: MemLink(), transport: { _ in NoRelay() })
    }
    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    /// What the host told a profile's bridge (to-do #329): its name, its switch, and whether it was a forget.
    private var told: [(name: String, on: Bool, forget: Bool)] = []
    private var reachable = true

    private func host() -> (BoardSettingsHost, BridgeProfiles) {
        let p = BridgeProfiles(store: store, defaults: defaults, link: link)
        let h = BoardSettingsHost(profiles: p, link: link, defaults: defaults)
        h.tellBridge = { [unowned self] pr, forget in told.append((pr.name, pr.push, forget)); return reachable }
        h.askDictation = { _ in nil }   // no bridge here: a test that wants an answer sets its own
        return (h, p)
    }

    /// Story #240: Settings opening (the page's hello) asks the bridge about the Dictation add-on; an answer that changes
    /// the rows sends them again, now with the Mac's option, "This iPhone only" still picked (the default).
    func testHelloAsksTheBridgeAndTheMacOptionAppears() async throws {
        let (h, _) = host()
        h.dictationOffered = { true }
        h.askDictation = { d in d.set(true, forKey: DictationRefine.offeredKey); return true }
        var sent: [[String: Any]] = []
        _ = await h.handle(.hello) { sent.append($0) }
        for _ in 0..<100 where !sent.contains(where: { ($0["prefs"] as? [[String: Any]])?.contains { $0["key"] as? String == "dictationWhere.mac" } == true }) {
            try await Task.sleep(for: .milliseconds(20))
        }
        let rows = try XCTUnwrap(sent.last?["prefs"] as? [[String: Any]]).filter { ($0["key"] as? String ?? "").hasPrefix("dictationWhere") }
        XCTAssertEqual(rows.compactMap { $0["key"] as? String }, ["dictationWhere", "dictationWhere.device", "dictationWhere.mac"])
        XCTAssertEqual(rows.filter { $0["on"] as? Bool == true && $0["kind"] as? String == "choice" }.compactMap { $0["key"] as? String }, ["dictationWhere.device"])
    }

    func testTheMessagesTheAppTakes() {
        let id = UUID()
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "shell", "action": "hello"]), .shell(.hello))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "settingsClosed"]), .shell(.closed))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "switch", "id": id.uuidString]), .switchTo(id))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "addDirect", "name": " Home ", "url": "https://h.test:8787", "token": "t"]),
                       .addDirect(name: "Home", url: "https://h.test:8787", token: "t"))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "addRelay", "name": "Work"]), .addRelay(name: "Work"))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "addRelay", "name": "Work", "url": ""]), .addRelay(name: "Work"))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "addRelay", "name": "Home", "url": "http://192.168.1.20:8788", "token": "t"]),
                       .addRelay(name: "Home", url: "http://192.168.1.20:8788", token: "t"), "to-do #837: an address and its token with the relay")
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "edit", "id": id.uuidString, "name": "W", "url": ""]),
                       .edit(id, name: "W", url: "", token: nil), "no token typed: kept; an empty address is said (to-do #837)")
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "edit", "id": id.uuidString, "name": "W"]),
                       .edit(id, name: "W", url: nil, token: nil), "no address in the message: kept")
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "pref", "key": "notifications", "on": false]), .pref(key: "notifications", on: false))
        for k in [DictationSetting.deviceKey, DictationSetting.macKey, DictationSetting.appleKey] {   // to-do #1273: the board's dictation pick
            XCTAssertEqual(BoardSettings.op(["v": 1, "op": "pref", "key": k, "on": true]), .pref(key: k, on: true), k)
        }
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "pref", "key": "dictationMac", "on": true]), "the old switch names are gone")
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "admin", "action": "set", "key": "phoneRelay", "value": false]), .adminSet(key: "phoneRelay", value: .bool(false)))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "admin", "action": "set", "key": "phoneRelayUrl", "value": NSNull()]), .adminSet(key: "phoneRelayUrl", value: .none))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "admin", "action": "set", "key": "agentShowAfter", "value": 0]), .adminSet(key: "agentShowAfter", value: .int(0)))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "admin", "action": "set", "key": "agentShowAfter", "value": 2.5]), "a number is whole seconds only")
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "admin", "action": "forget", "id": "pid-1"]), .adminForget("pid-1"))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "admin", "action": "restart"]), .adminRestart)
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "push", "id": id.uuidString, "on": false]), .push(id, on: false))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "push", "id": id.uuidString, "on": "no"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "push", "on": true]), "no profile")
    }

    func testAnythingElseIsDropped() {
        XCTAssertNil(BoardSettings.op(["v": 2, "op": "shell", "action": "hello"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "switch", "id": "not-a-uuid"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "addDirect", "name": "H", "url": "file:///etc/passwd"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "addDirect", "name": "H", "url": "mac.local"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "addRelay", "name": String(repeating: "n", count: 41)]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "addRelay", "name": "H", "url": "mac.local"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "edit", "id": UUID().uuidString, "name": "H", "url": "mac.local"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "pref", "key": "bridgeToken", "on": true]), "only this device's switches")
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "admin", "action": "set", "key": "phone relay", "value": true]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "admin", "action": "set", "key": "phoneRelay", "value": ["x"]]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "admin", "action": "forget", "id": "a b"]))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "admin", "action": "decide"]))
    }

    /// The state: the profiles the app already keeps (migration made the first), the live one, never a token.
    /// msg #750: the header's connection label, from the road the app's calls take now.
    func testTheRoadEventSaysWhichRoadAndTheHost() {
        func r(_ m: RoadMode, paired: Bool = true, inUse: Road? = nil, guess: Road = .direct) -> String {
            BoardSettings.road(mode: m, paired: paired, inUse: inUse, guess: guess, host: "mac.tail1.ts.net")["road"] as? String ?? "?"
        }
        XCTAssertEqual(r(.direct), "direct"); XCTAssertEqual(r(.relay), "relay")
        XCTAssertEqual(r(.relay, paired: false), "direct", "no pairing: the address is its only road")
        XCTAssertEqual(r(.auto, inUse: .relay), "relay"); XCTAssertEqual(r(.auto, inUse: .direct, guess: .relay), "direct")
        XCTAssertEqual(r(.auto, guess: .relay), "relay", "before any call: what the address did last")
        let d = BoardSettings.road(mode: .auto, paired: true, inUse: .direct, guess: .direct, host: "mac.tail1.ts.net")
        XCTAssertEqual(d["kind"] as? String, "road"); XCTAssertEqual(d["host"] as? String, "mac.tail1.ts.net")
        XCTAssertEqual(d["why"] as? String, ""); XCTAssertEqual(d["tried"] as? Double, 0)
        // to-do #2328: on the relay, why, the network's kind and when the address was last tried (epoch ms)
        let relay = BoardSettings.road(mode: .auto, paired: true, inUse: .relay, guess: .relay, host: "192.168.1.20",
                                       net: "wifi", tried: Date(timeIntervalSince1970: 1_700_000_000))
        XCTAssertEqual(relay["why"] as? String, "noAnswer"); XCTAssertEqual(relay["net"] as? String, "wifi")
        XCTAssertEqual(relay["tried"] as? Double, 1_700_000_000_000)
        XCTAssertEqual(BoardSettings.road(mode: .relay, paired: true, inUse: nil, guess: .relay, host: "192.168.1.20")["why"] as? String, "chosen")
        // to-do #4034: what keeps the app off its relay goes along
        XCTAssertEqual(d["fix"] as? String, "")
        XCTAssertEqual(BoardSettings.road(mode: .auto, paired: false, inUse: nil, guess: .direct, host: "mac", fix: .unpaired)["fix"] as? String, "unpaired")
    }

    /// To-do #836: the board gets the shared dictation rows, one choice ("note" then "choice" rows), and a pick saves
    /// through the same code as every app's own Settings. The old switches' saved values show as the outcome they had.
    func testTheDictationChoiceTheBoardDraws() async throws {
        defaults.set(true, forKey: DictationRefine.offeredKey)
        defaults.set(true, forKey: DictationPrivacy.localOnlyKey)    // the old "never leaves" switch, on
        defaults.set(false, forKey: DictationRefine.useMacKey)       // and the old "Use my Mac", off
        let (h, p) = host()
        func rows() async throws -> [[String: Any]] {
            let d = BoardSettings.state(p, prefs: await h.prefs(), admin: false, note: "")
            return try XCTUnwrap(d["prefs"] as? [[String: Any]]).filter { ($0["key"] as? String ?? "").hasPrefix("dictationWhere") }
        }
        func picked(_ r: [[String: Any]]) -> [String] { r.filter { $0["kind"] as? String == "choice" && $0["on"] as? Bool == true }.compactMap { $0["key"] as? String } }
        var r = try await rows()
        XCTAssertEqual(r.count, 0, "an app that does not dictate draws no Dictation")
        h.dictationOffered = { true }
        r = try await rows()
        XCTAssertEqual(r.compactMap { $0["kind"] as? String }, ["note", "choice", "choice"])
        XCTAssertEqual(r.first?["label"] as? String, "Where your voice goes when you tap Speak.")
        XCTAssertEqual(r.compactMap { $0["warn"] as? Bool }, [false, false, false])
        XCTAssertEqual(picked(r), ["dictationWhere.device"], "the old values: kept on the device")
        await h.setPref("dictationWhere.mac", true)
        r = try await rows()
        XCTAssertEqual(picked(r), ["dictationWhere.mac"])
        XCTAssertTrue(DictationRefine.macRuns(defaults))
        await h.setPref("dictationWhere.device", true)
        r = try await rows()
        XCTAssertEqual(picked(r), ["dictationWhere.device"])
        XCTAssertFalse(DictationRefine.macRuns(defaults), "kept on the device again: no clip for the Mac")
        let plain = BoardSettings.state(p, prefs: [.init(key: "notifications", label: "Notifications", help: "", on: true, status: "")], admin: false, note: "")
        XCTAssertEqual((plain["prefs"] as? [[String: Any]])?.first?["kind"] as? String, "switch")
    }

    func testTheStateTheBoardDraws() throws {
        defaults.set("https://mac.tail.test:8787", forKey: BridgeProfiles.urlKey)
        defaults.set("secret-token", forKey: BridgeProfiles.tokenKey)
        let (_, p) = host()
        let d = BoardSettings.state(p, prefs: [.init(key: "dictationMac", label: "Use my Mac", help: "", on: true, status: "")], admin: false, note: "")
        XCTAssertEqual(d["kind"] as? String, "shell")
        XCTAssertEqual(d["active"] as? String, p.activeID.uuidString)
        let rows = try XCTUnwrap(d["profiles"] as? [[String: Any]])
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows[0]["name"] as? String, "mac", "the migrated profile")
        XCTAssertEqual(rows[0]["kind"] as? String, "direct")
        XCTAssertEqual(rows[0]["hasToken"] as? Bool, true)
        XCTAssertEqual(rows[0]["push"] as? Bool, true, "to-do #329: every profile's notifications on unless he turned them off")
        let script = BoardSettings.script(d)
        XCTAssertFalse(script.contains("secret-token"), "the page never sees a token")
        XCTAssertTrue(script.hasPrefix("window.dispatchEvent(new CustomEvent(\"nr-native\""))
    }

    /// to-do #760 (msg #899): the board's Text size and the app's own are one value. The app says its own only when one
    /// was chosen (the board then draws at it); the board's choice is kept as BridgeChat's TextSize and said back.
    func testTheBoardsTextSizeIsTheAppsOwn() async {
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "textSize", "step": 4]), .shell(.textSize(.extraLarge)))
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "textSize", "step": -1]), .textSize(.small))
        for bad: Any in [3, 2.5, true, "4", NSNull()] { XCTAssertNil(BoardSettings.op(["v": 1, "op": "textSize", "step": bad]), "\(bad)") }
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "textSize"]))

        let (h, p) = host()
        XCTAssertNil(BoardSettings.chosenTextSize(defaults), "never chosen: the board keeps its own")
        XCTAssertTrue(BoardSettings.state(p, prefs: [], admin: false, note: "")["textSize"] is NSNull)
        let before = await h.state()
        XCTAssertTrue(before["textSize"] is NSNull)

        var sent: [[String: Any]] = []
        let effect = await h.handle(.textSize(.huge)) { sent.append($0) }
        XCTAssertEqual(effect, .none, "no reload: the page already drew it")
        XCTAssertEqual(TextSize.current(defaults), .huge, "the app's own Text size follows the board's")
        XCTAssertEqual(sent.last?["textSize"] as? Int, TextSize.huge.rawValue, "and the state says it back")

        TextSize.set(.standard, defaults)   // Default, chosen: said as 0, not as nothing
        XCTAssertEqual(BoardSettings.chosenTextSize(defaults), .standard)
        let after = await h.state()
        XCTAssertEqual(after["textSize"] as? Int, 0)
    }

    func testOpsOnTheAppsProfiles() async {
        let (h, p) = host()
        var sent: [[String: Any]] = []
        let send: ([String: Any]) -> Void = { sent.append($0) }
        let r1 = await h.handle(.addDirect(name: "Home", url: "https://home.test:8787", token: "t"), send: send)
        XCTAssertEqual(r1, .reload)
        XCTAssertEqual(p.active.name, "Home")
        XCTAssertEqual(defaults.string(forKey: BridgeProfiles.urlKey), "https://home.test:8787")
        let first = p.profiles[0].id
        let r2 = await h.handle(.switchTo(first), send: send)
        XCTAssertEqual(r2, .reload)
        XCTAssertEqual(p.activeID, first)
        let r3 = await h.handle(.switchTo(first), send: send)
        XCTAssertEqual(r3, .none, "already live")
        XCTAssertEqual((sent.last?["kind"] as? String), "shell", "a change that needs no reload sends the state")
        let home = p.profiles[1].id
        _ = await h.handle(.edit(home, name: "House", url: "https://house.test", token: nil), send: send)
        XCTAssertEqual(p.profiles[1].name, "House")
        XCTAssertEqual(p.profiles[1].url, "https://house.test")
        _ = await h.handle(.remove(home), send: send)
        XCTAssertEqual(p.profiles.count, 1)
        let r4 = await h.handle(.addRelay(name: "Work"), send: send)
        XCTAssertEqual(r4, .scan, "a relay profile opens the camera")
        XCTAssertTrue(p.active.viaRelay)
        let r5 = await h.handle(.closed, send: send)
        XCTAssertEqual(r5, .closed)
    }

    /// to-do #329: a profile's switch, its new name and its deletion are told to that profile's bridge.
    func testEachProfilesNotificationsSwitchIsToldToItsBridge() async throws {
        let (h, p) = host()
        var sent: [[String: Any]] = []
        let send: ([String: Any]) -> Void = { sent.append($0) }
        _ = await h.handle(.addDirect(name: "Home", url: "https://home.test:8787", token: ""), send: send)
        let first = p.profiles[0].id, home = p.profiles[1].id
        _ = await h.handle(.switchTo(first), send: send)
        _ = await h.handle(.push(home, on: false), send: send)
        XCTAssertEqual(p.profiles[1].push, false)
        XCTAssertEqual(told.last?.name, "Home"); XCTAssertEqual(told.last?.on, false); XCTAssertEqual(told.last?.forget, false)
        let rows = try XCTUnwrap(sent.last?["profiles"] as? [[String: Any]])
        XCTAssertEqual(rows.map { $0["push"] as? Bool }, [true, false])
        let n = told.count
        _ = await h.handle(.push(home, on: false), send: send)
        XCTAssertEqual(told.count, n, "no change: nothing to tell")
        reachable = false
        _ = await h.handle(.push(home, on: true), send: send)
        XCTAssertEqual(sent.last?["note"] as? String, "Couldn't reach Home now: it hears this when you next use it.")
        reachable = true
        _ = await h.handle(.remove(home), send: send)
        for _ in 0..<50 where !(told.last?.forget ?? false) { try await Task.sleep(nanoseconds: 20_000_000) }
        XCTAssertEqual(told.last?.forget, true, "a deleted profile's bridge drops this device")
        XCTAssertEqual(p.profiles.count, 1)
    }

    /// to-do #544: a phone paired through the relay only, with no address. Connection's Edit takes the Mac's address on
    /// this network (a relay profile's address was dropped before), which sets the road to Automatic; the road op sets
    /// it back, with no reload, and the state carries it.
    func testARelayProfileTakesAnAddressAndARoad() async throws {
        let k = Data(repeating: 7, count: 32).base64EncodedString()
        let json = #"{"relay":"https://relay.test","channel":{"key":"\#(k)","toPhone":"p","toBridge":"b","pid":"x"},"code":"A-1","deviceKey":"AQ==","approveKey":"Ag==","pairedAt":0}"#
        let mem = MemLink(); mem.saved = try JSONDecoder().decode(PhoneLink.Stored.self, from: Data(json.utf8))
        link = PhoneLink(store: mem, transport: { _ in NoRelay() })
        defaults.set(true, forKey: "boardViaRelay"); defaults.set("relay", forKey: RoadMode.key)
        let (h, p) = host()
        XCTAssertEqual(p.active.mode, .relay)
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "road", "id": p.activeID.uuidString, "road": "auto"]), .road(p.activeID, .auto))
        XCTAssertNil(BoardSettings.op(["v": 1, "op": "profile", "action": "road", "id": p.activeID.uuidString, "road": "fast"]))
        var sent: [[String: Any]] = []
        let send: ([String: Any]) -> Void = { sent.append($0) }
        let r1 = await h.handle(.edit(p.activeID, name: p.active.name, url: "http://192.168.254.183:8788", token: "tok"), send: send)
        XCTAssertEqual(r1, .reload, "the live profile's new address")
        XCTAssertEqual(p.active.url, "http://192.168.254.183:8788")
        XCTAssertEqual(p.active.token, "tok")
        XCTAssertEqual(p.active.mode, .relay, "Relay only that he chose stays (to-do #4034)")
        _ = await h.handle(.road(p.activeID, .auto), send: send)
        XCTAssertEqual(p.active.mode, .auto); XCTAssertFalse(defaults.bool(forKey: "boardViaRelay"))
        let r2 = await h.handle(.road(p.activeID, .relay), send: send)
        XCTAssertEqual(r2, .none, "Settings stays open: the state goes to the page")
        XCTAssertEqual(p.active.mode, .relay)
        let rows = try XCTUnwrap(sent.last?["profiles"] as? [[String: Any]])
        XCTAssertEqual(rows.first?["road"] as? String, "relay")
        _ = await h.handle(.edit(p.activeID, name: p.active.name, url: "http://192.168.254.184:8788", token: nil), send: send)
        XCTAssertEqual(p.active.mode, .relay, "a later address keeps the road he chose")
    }

    /// to-do #837 (msg #949): the card says what the relay is, the address can be taken away again (the profile is then
    /// on its relay), and a profile with no pairing keeps the one way it has.
    func testAPairedProfileSaysItsRelayAndCanLoseItsAddress() async throws {
        let k = Data(repeating: 7, count: 32).base64EncodedString()
        let json = #"{"relay":"https://relay.test","channel":{"key":"\#(k)","toPhone":"p","toBridge":"b","pid":"x"},"code":"A-1","deviceKey":"AQ==","approveKey":"Ag==","pairedAt":0}"#
        let mem = MemLink(); mem.saved = try JSONDecoder().decode(PhoneLink.Stored.self, from: Data(json.utf8))
        link = PhoneLink(store: mem, transport: { _ in NoRelay() })
        defaults.set(true, forKey: "boardViaRelay"); defaults.set("relay", forKey: RoadMode.key)
        let (h, p) = host()
        var sent: [[String: Any]] = []
        let send: ([String: Any]) -> Void = { sent.append($0) }
        let state = await h.state()
        let first = try XCTUnwrap(state["profiles"] as? [[String: Any]]).first
        XCTAssertEqual(first?["relay"] as? String, "relay.test")
        XCTAssertEqual(first?["demo"] as? Bool, false)
        _ = await h.handle(.edit(p.activeID, name: p.active.name, url: "http://192.168.254.183:8788", token: nil), send: send)
        _ = await h.handle(.road(p.activeID, .auto), send: send)
        XCTAssertEqual(p.active.mode, .auto); XCTAssertEqual(RoadMode.taken(defaults: defaults), .auto)
        let r = await h.handle(.edit(p.activeID, name: p.active.name, url: "", token: nil), send: send)
        XCTAssertEqual(r, .reload, "the live profile's address went")
        XCTAssertEqual(p.active.url, "")
        XCTAssertEqual(p.active.mode, .auto, "his choice stays (to-do #4034)")
        XCTAssertEqual(RoadMode.taken(defaults: defaults), .relay, "the relay is all it has")
        XCTAssertTrue(defaults.bool(forKey: "boardViaRelay"))
        XCTAssertNil(defaults.string(forKey: BridgeProfiles.urlKey))
    }

    func testTheTestAnswerSaysWhichWayItCame() {
        XCTAssertEqual(BoardSettings.answered("relay"), "The Mac answered through the relay.")
        XCTAssertEqual(BoardSettings.answered("direct"), "The Mac answered at its address.")
        XCTAssertEqual(BoardSettings.answered(""), "The Mac answered.")
        XCTAssertEqual(BoardSettings.answered(nil), "The Mac answered.")
    }

    func testAnUnpairedProfileKeepsItsAddressAndAddTakesBoth() async throws {
        let (h, p) = host()
        var sent: [[String: Any]] = []
        let send: ([String: Any]) -> Void = { sent.append($0) }
        _ = await h.handle(.addDirect(name: "Home", url: "https://home.test:8787", token: "t"), send: send)
        _ = await h.handle(.edit(p.activeID, name: "Home", url: "", token: nil), send: send)
        XCTAssertEqual(p.active.url, "https://home.test:8787", "no relay pairing: the address is the one way to its Mac")
        let state = await h.state()
        let rows = try XCTUnwrap(state["profiles"] as? [[String: Any]])
        XCTAssertEqual(rows.last?["relay"] as? String, "", "not paired")
        // Add with an address and the relay together: a profile by address, then the camera
        let r = await h.handle(.addRelay(name: "Cabin", url: "http://192.168.1.20:8788", token: "k"), send: send)
        XCTAssertEqual(r, .scan)
        XCTAssertEqual(p.active.name, "Cabin")
        XCTAssertEqual(p.active.url, "http://192.168.1.20:8788")
        XCTAssertEqual(p.active.token, "k")
        XCTAssertFalse(p.active.viaRelay, "the scan given up: the address still works")
        XCTAssertEqual(p.active.mode, .auto, "once the camera has paired it: Automatic")
    }

    /// With no relay pairing nothing can be signed here: a Bridge change is dropped, and the state says so.
    /// Try the demo (DemoMode): the board's message, a Demo profile made once and made live (the page reloads on it), its
    /// summary and the state's "live"; switching away leaves it "offered"; a second time reuses the profile.
    func testTryTheDemo() async throws {
        XCTAssertEqual(BoardSettings.op(["v": 1, "op": "profile", "action": "demo"]), .demo)
        let (h, p) = host()
        let first = p.activeID
        var sent: [[String: Any]] = []
        XCTAssertEqual(DemoMode.state(p, defaults: defaults), "offered")
        let fake = { "http://127.0.0.1:47613" }
        XCTAssertTrue(DemoMode.enter(p, defaults: defaults, start: fake))
        let demo = try XCTUnwrap(DemoMode.profileID(p, defaults: defaults))
        XCTAssertEqual(p.activeID, demo)
        XCTAssertEqual(p.active.name, "Demo")
        XCTAssertEqual(defaults.string(forKey: "bridgeURL"), "http://127.0.0.1:47613", "the live address is the demo bridge's")
        XCTAssertEqual(Shell.seen(URL(string: "http://127.0.0.1:47613")!, defaults: defaults), true, "the board at once, no status wait")
        let st = BoardSettings.state(p, prefs: [], admin: false, note: "", demo: demo)
        XCTAssertEqual(st["demo"] as? String, "live")
        let rows = try XCTUnwrap(st["profiles"] as? [[String: Any]])
        XCTAssertEqual(rows.first { $0["name"] as? String == "Demo" }?["summary"] as? String, BoardSettings.demoSummary)
        // leave it: Use on the first profile
        let left = await h.handle(.switchTo(first)) { sent.append($0) }
        XCTAssertEqual(left, .reload)
        XCTAssertEqual(DemoMode.state(p, defaults: defaults), "offered")
        XCTAssertNil(defaults.string(forKey: "bridgeURL"), "back to no address: first-run setup again")
        // again, on another port: the same profile, its address follows
        XCTAssertTrue(DemoMode.enter(p, defaults: defaults, start: { "http://127.0.0.1:50000" }))
        XCTAssertEqual(p.profiles.filter { $0.name.hasPrefix("Demo") }.count, 1)
        XCTAssertEqual(p.activeID, demo)
        XCTAssertEqual(defaults.string(forKey: "bridgeURL"), "http://127.0.0.1:50000")
        // a demo bridge that cannot start changes nothing
        _ = p.switchTo(first)
        XCTAssertFalse(DemoMode.enter(p, defaults: defaults, start: { throw URLError(.cannotConnectToHost) }))
        XCTAssertEqual(p.activeID, first)
    }

    func testResumeFollowsANewPortAndForgetsADeletedDemo() throws {
        let (_, p) = host()
        let first = p.activeID
        DemoMode.enter(p, defaults: defaults, start: { "http://127.0.0.1:47613" })
        let demo = try XCTUnwrap(DemoMode.profileID(p, defaults: defaults))
        _ = p.switchTo(first)
        DemoMode.resume(p, defaults: defaults, start: { "http://127.0.0.1:50001" })
        XCTAssertEqual(p.profiles.first { $0.id == demo }?.url, "http://127.0.0.1:50001")
        p.remove(demo)
        var started = false
        DemoMode.resume(p, defaults: defaults, start: { started = true; return "x" })
        XCTAssertFalse(started, "no demo profile: no demo server")
        XCTAssertNil(defaults.string(forKey: DemoMode.profileKey))
    }

    // MARK: "Share with my other apps"

    /// The host with a shared place (memory) where another app has already put `macs`.
    private func sharingHost(_ macs: [MacRecord]) throws -> (BoardSettingsHost, BridgeProfiles, MemoryAccountsStore) {
        let (h, p) = host(), place = MemoryAccountsStore()
        try place.write(.macs, JSONEncoder().encode(MacSet(macs: macs))); try place.write(.apps, JSONEncoder().encode(["Another app"]))
        let m = AppSharing.make(store: place, profiles: p, defaults: defaults)
        m.start(); h.sharing = m
        return (h, p, place)
    }
    private func shared(_ s: MemoryAccountsStore) throws -> MacSet { try JSONDecoder().decode(MacSet.self, from: XCTUnwrap(s.read(.macs))) }
    private func keys(_ h: BoardSettingsHost) -> [String] { h.sharePrefs().map(\.key) }

    func testSharingIsOnAndStopsAndAsksWhichSetupCountsWhenItStartsAgain() async throws {
        defaults.set("http://desk.test:8788", forKey: "bridgeURL"); defaults.set("mine", forKey: "bridgeToken")
        let (h, p, place) = try sharingHost([MacRecord(name: "Studio", address: "http://studio.test:8788", token: Secret("s"))])
        XCTAssertEqual(Set(p.profiles.map(\.url)), ["http://desk.test:8788", "http://studio.test:8788"], "theirs is here")
        XCTAssertEqual(Set(try shared(place).macs.map(\.address)), ["http://desk.test:8788", "http://studio.test:8788"], "and ours is there")
        XCTAssertEqual(h.sharePrefs().first?.on, true); XCTAssertEqual(h.sharePrefs().first?.status, "Shared with Another app")

        _ = await h.handle(.pref(key: "shareMacs", on: false)) { _ in }
        XCTAssertEqual(keys(h), ["shareMacs"]); XCTAssertEqual(h.sharePrefs().first?.on, false)
        let before = try shared(place)
        p.update(p.activeID, name: nil, url: nil, token: "scanned")
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(try shared(place), before, "what changes while it is off stays here"); XCTAssertEqual(p.profiles.count, 2)

        for (answer, token) in [("shareMacs.cancel", nil), ("shareMacs.mine", "scanned")] as [(String, String?)] {
            _ = await h.handle(.pref(key: "shareMacs", on: true)) { _ in }
            XCTAssertEqual(keys(h), ["shareMacs", "shareMacs.ask", "shareMacs.mine", "shareMacs.theirs", "shareMacs.cancel"], "it asks")
            XCTAssertEqual(h.sharing?.isSharing, false, "and nothing is shared before the answer"); XCTAssertEqual(h.sharePrefs().first?.on, true, "the switch stays where he put it")
            _ = await h.handle(.pref(key: answer, on: true)) { _ in }
            XCTAssertEqual(keys(h), ["shareMacs"]); XCTAssertEqual(h.sharePrefs().first?.on, token != nil)
            XCTAssertEqual(try shared(place).macs.first { $0.address == "http://desk.test:8788" }?.token, Secret(token ?? "mine"))
        }
        // nothing is different now: nothing to ask
        _ = await h.handle(.pref(key: "shareMacs", on: false)) { _ in }
        _ = await h.handle(.pref(key: "shareMacs", on: true)) { _ in }
        XCTAssertEqual(keys(h), ["shareMacs"]); XCTAssertEqual(h.sharePrefs().first?.on, true)
        XCTAssertEqual(p.profiles.count, 2)
    }

    func testWithNoSharedPlaceThereIsNoSwitch() { let (h, _) = host(); XCTAssertNil(h.sharing); XCTAssertEqual(keys(h), []) }

    func testNoPairingNoAdmin() async {
        let (h, _) = host()
        var sent: [[String: Any]] = []
        _ = await h.handle(.adminSet(key: "phoneRelay", value: .bool(false)), send: { sent.append($0) })
        XCTAssertFalse(sent.contains { $0["kind"] as? String == "admin" })
        XCTAssertEqual(sent.last?["admin"] as? Bool, false)
    }
}

private final class MemProfiles: BridgeProfileStore {
    var saved: BridgeProfileList?
    func load() -> BridgeProfileList? { saved }
    func save(_ l: BridgeProfileList) throws { saved = l }
}
private final class MemLink: PhoneLinkStore {
    var saved: PhoneLink.Stored?
    func load() -> PhoneLink.Stored? { saved }
    func save(_ s: PhoneLink.Stored) throws { saved = s }
    func clear() { saved = nil }
}
private final class NoRelay: RelayTransport, @unchecked Sendable {
    func post(_ topic: String, _ body: String) async throws {}
    func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] { [] }
}
