import XCTest
import CryptoKit
@testable import BridgeChat

/// Bridge settings from the app (to-do #290; bridge/settings.mjs, bridge/phonerelay.mjs adminCheck): the bridge's real
/// answer decodes (tests/fixtures/bridge-admin-vectors.json, kept in step by tests/bridge-settings.test.mjs), the signed
/// text matches node's byte for byte, and a change goes out as an "admin" envelope whose body the APPROVE key signed
/// (Face ID), never an rpc signed by the device key alone; the answer comes back like a board call's.
final class BridgeAdminTests: XCTestCase {
    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    private func vectors() throws -> [String: Any] {
        try JSONSerialization.jsonObject(with: Data(contentsOf: Self.root.appendingPathComponent("tests/fixtures/bridge-admin-vectors.json"))) as! [String: Any]
    }

    func testTheBridgesAnswerDecodes() throws {
        let v = try vectors()
        let data = try JSONSerialization.data(withJSONObject: v["settings"]!)
        let info = try XCTUnwrap(BridgeSettingsInfo.decode(data))
        XCTAssertEqual(info.settings.map(\.key), ["phoneRelay", "phoneRelayBoard", "phoneRelayUrl", "agentShowAfter", "macConfirm"])
        let show = try XCTUnwrap(info.settings.first { $0.key == "agentShowAfter" })   // to-do #517
        XCTAssertEqual([show.kind, "\(show.seconds)"], ["seconds", "10"])
        XCTAssertEqual(show.secondsChoices, [0, 5, 10, 30, 60])
        var other = show; other.seconds = 20
        XCTAssertEqual(other.secondsChoices, [0, 5, 10, 20, 30, 60], "a value set elsewhere is among the choices")
        XCTAssertEqual(BridgeSettingsInfo.Setting.secondsText(0), "At once")
        XCTAssertEqual(info.settings.first { $0.key == "phoneRelayUrl" }?.text, "https://ntfy.sh")
        XCTAssertEqual(info.settings.first { $0.key == "phoneRelayUrl" }?.raw, "")
        XCTAssertGreaterThan(info.readOnly.count, 5)
        XCTAssertFalse(info.supervised)
        XCTAssertEqual(info.settings[0].label, "Approve Claude's requests from your iPhone or iPad")
        XCTAssertFalse(info.settings[0].help.isEmpty, "every setting says what it does")
        XCTAssertEqual(info.settings[0].note, "", "nothing waiting, nothing locked: no line under it")
        XCTAssertEqual(info.settings[0].from, "the default")
        XCTAssertNil(BridgeSettingsInfo.decode(Data("{\"error\":{\"message\":\"no\"}}".utf8)), "a refusal is not settings")
    }

    func testTheLineUnderASettingOnlyWhenThereIsSomethingToKnow() throws {
        func one(_ extra: String) throws -> BridgeSettingsInfo.Setting {
            let j = "{\"settings\":[{\"key\":\"phoneRelay\",\"label\":\"L\",\"type\":\"bool\",\"value\":true,\"source\":\"file\"\(extra)}]}"
            return try XCTUnwrap(BridgeSettingsInfo.decode(Data(j.utf8))?.settings.first)
        }
        XCTAssertEqual(try one(",\"pending\":true").note, "Restart needed")
        XCTAssertEqual(try one(",\"pinned\":true").note, "Locked: set by a flag when the bridge starts.")
        XCTAssertEqual(try one("").note, "")
        XCTAssertEqual(try one("").from, "saved from the board or the app", "an older bridge sends no from")
        XCTAssertTrue(try XCTUnwrap(BridgeSettingsInfo.decode(Data("{\"settings\":[{\"key\":\"phoneRelay\",\"label\":\"L\",\"type\":\"bool\",\"pending\":true}]}".utf8))).restartNeeded)
    }

    func testSignedTextMatchesNode() throws {
        let s = try vectors()["sig"] as! [String: Any]
        XCTAssertEqual(PhoneRelay.adminSigText(pid: s["pid"] as! String, rid: s["rid"] as! String, op: s["op"] as! String, args: s["args"] as! String,
                                               t: (s["t"] as! NSNumber).int64Value, n: s["n"] as! String), s["text"] as? String)
    }

    @MainActor
    func testAChangeIsSignedByTheApproveKey() async throws {
        let relay = AdminFakeRelay(), dev = SoftwareSigner(), appr = SoftwareSigner()
        let ch = PhoneRelay.channelKeys(shared: Data((0..<32).map { UInt8($0) }), secret: Data(repeating: 9, count: 32))
        let store = AdminMemoryStore()
        store.saved = PhoneLink.Stored(relay: "https://relay.test", channel: ch, code: "ABCD-1234", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date())
        let link = PhoneLink(store: store, makeSigner: { _ in throw PhoneRelay.Failure.signing }, loadSigner: { $0 == Data([1]) ? dev : appr }, transport: { _ in relay })
        link.rpcPollEvery = 0.01
        let key = SymmetricKey(data: ch.key)
        let answer = try JSONSerialization.data(withJSONObject: try vectors()["settings"]!)
        var seen: [(type: String, body: [String: Any])] = []
        relay.onPost = { topic, body in
            guard topic == ch.toBridge, let plain = PhoneRelay.open(key, .toBridge, body),
                  let env = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], let bj = env["bodyJson"] as? String,
                  let b = try? JSONSerialization.jsonObject(with: Data(bj.utf8)) as? [String: Any] else { return }
            seen.append((env["type"] as! String, b))
            let z = try! (answer as NSData).compressed(using: .zlib) as Data
            let p: [String: Any] = ["rid": b["rid"] as! String, "i": 0, "n": 1, "status": 200, "type": "application/json", "etag": "e", "z": "deflate-raw", "data": PhoneRelay.b64u(z)]
            relay.add(ch.toPhone, try! PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "rpc-reply", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": p]).utf8)))
        }
        let model = BridgeAdminModel(link: link)
        await model.set("phoneRelay", false)
        XCTAssertNil(model.error)
        XCTAssertEqual(model.info?.settings.count, 5)
        let (type, b) = try XCTUnwrap(seen.first)
        XCTAssertEqual(type, "admin", "never an rpc")
        XCTAssertEqual(b["op"] as? String, "settings")
        XCTAssertEqual(b["args"] as? String, "{\"phoneRelay\":false}")
        let text = PhoneRelay.adminSigText(pid: ch.pid, rid: b["rid"] as! String, op: "settings", args: b["args"] as! String, t: (b["t"] as! NSNumber).int64Value, n: b["n"] as! String)
        let sig = try P256.Signing.ECDSASignature(rawRepresentation: PhoneRelay.unb64u(b["asig"] as! String)!)
        XCTAssertTrue(appr.key.publicKey.isValidSignature(sig, for: Data(text.utf8)), "the approve key (Face ID) signed it")
        XCTAssertFalse(dev.key.publicKey.isValidSignature(sig, for: Data(text.utf8)), "not the device key")
        await model.set("phoneRelayUrl", nil)
        XCTAssertEqual(seen.last?.body["args"] as? String, "{\"phoneRelayUrl\":null}", "nil takes the key out of the file")

        // Forget a device (to-do #341): an admin op too (Face ID), its id in args; another device's keeps this pairing
        await model.forget(.init(id: "pid-of-the-ipad-000000", name: "iPad", code: "", lastSeenAt: nil))
        let fg = try XCTUnwrap(seen.last { $0.type == "admin" })   // then the list is read again (an rpc)
        XCTAssertEqual(fg.body["op"] as? String, "forget")
        XCTAssertEqual(fg.body["args"] as? String, "{\"id\":\"pid-of-the-ipad-000000\"}")
        XCTAssertNotNil(link.paired)
        // forgetting this very device unpairs it here once the bridge answered
        await model.forget(.init(id: ch.pid, name: "me", code: "", lastSeenAt: nil))
        XCTAssertNil(link.paired); XCTAssertNil(store.saved)
    }

    func testTheDevicesListDecodes() throws {
        let j = #"{"settings":[],"devices":[{"id":"pid-a","name":"iPad","code":"AB12-CD34","pairedAt":1,"lastSeenAt":1700000000000},{"id":"pid-b","name":"iPhone\u001b","code":"EF56-7890","pairedAt":2},{"name":"no id"}]}"#
        let info = try XCTUnwrap(BridgeSettingsInfo.decode(Data(j.utf8)))
        XCTAssertEqual(info.devices.map(\.id), ["pid-a", "pid-b"])
        XCTAssertEqual(info.devices[0].lastSeenAt, Date(timeIntervalSince1970: 1_700_000_000))
        XCTAssertNil(info.devices[1].lastSeenAt)
        XCTAssertEqual(info.devices[1].name, PhoneRelay.shown("iPhone\u{1B}"), "shown safely")
        XCTAssertTrue(try XCTUnwrap(BridgeSettingsInfo.decode(Data(#"{"settings":[]}"#.utf8))).devices.isEmpty, "an older bridge: no list")
    }
}

private final class AdminFakeRelay: RelayTransport, @unchecked Sendable {
    var topics: [String: [String]] = [:]
    var onPost: ((String, String) -> Void)?
    func add(_ topic: String, _ body: String) { topics[topic, default: []].append(body) }
    func post(_ topic: String, _ body: String) async throws { add(topic, body); onPost?(topic, body) }
    func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] {
        let all = (topics[topic] ?? []).enumerated().map { (id: String(format: "m%06d", $0.offset + 1), message: $0.element) }
        return all.filter { $0.id > since || !since.hasPrefix("m") }
    }
}
private final class AdminMemoryStore: PhoneLinkStore {
    var saved: PhoneLink.Stored?
    func load() -> PhoneLink.Stored? { saved }
    func save(_ s: PhoneLink.Stored) throws { saved = s }
    func clear() { saved = nil }
}
