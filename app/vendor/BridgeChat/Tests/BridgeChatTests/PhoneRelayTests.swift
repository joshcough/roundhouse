import XCTest
import CryptoKit
@testable import BridgeChat

/// The phone relay's phone side (docs/phone-approvals.md) against the bridge's own vectors
/// (tests/fixtures/phone-relay-vectors.json, written by tests/helpers/phone-relay-vectors.mjs; the bridge's
/// tests/phone-relay.test.mjs reads the same file). PHONE_RELAY_WRITE_VECTORS=1 writes the "cryptokit" half that the
/// bridge's test verifies (signatures and an envelope made here).
final class PhoneRelayTests: XCTestCase {
    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    private static let file = root.appendingPathComponent("tests/fixtures/phone-relay-vectors.json")
    private func vectors() throws -> [String: Any] { try JSONSerialization.jsonObject(with: Data(contentsOf: Self.file)) as! [String: Any] }
    private func d(_ s: Any?) -> Data { PhoneRelay.unb64u(s as! String)! }

    func testKeysAndPromptMatchTheBridge() throws {
        let v = try vectors()
        let secret = d(v["secret"])
        XCTAssertEqual(PhoneRelay.pairKeys(secret: secret).topic, v["pairTopic"] as? String)
        let ch = PhoneRelay.channelKeys(shared: d(v["shared"]), secret: secret)
        XCTAssertEqual(PhoneRelay.b64u(ch.key), v["channelKey"] as? String)
        XCTAssertEqual(ch.toPhone, v["toPhone"] as? String)
        XCTAssertEqual(ch.toBridge, v["toBridge"] as? String)
        XCTAssertEqual(ch.pid, v["pid"] as? String)
        let p = v["prompt"] as! [String: Any]
        guard case .prompt(let pr)? = PhoneRelay.read(SymmetricKey(data: ch.key), p["body"] as! String) else { return XCTFail("the bridge's prompt does not open") }
        XCTAssertEqual(pr.ask, p["ask"] as? String)
        XCTAssertEqual(pr.ph, p["ph"] as? String, "the same hash over the same bytes")
        XCTAssertTrue(pr.allowable)
        XCTAssertNil(PhoneRelay.open(SymmetricKey(data: ch.key), .toBridge, p["body"] as! String), "never the other direction")
        let ph = v["phone"] as! [String: Any]
        XCTAssertEqual(PhoneRelay.pairCode(x: d(ph["x"]), device: d(ph["device"]), approve: d(ph["approve"])), ph["code"] as? String)
    }

    func testCryptoKitVectorsForTheBridge() throws {
        var v = try vectors()
        let ch = PhoneRelay.channelKeys(shared: d(v["shared"]), secret: d(v["secret"]))
        let signer = SoftwareSigner()
        let text = "rh1-answer\nv1\nPID\nASK\nallow\nPH\n1\nN"
        let sig = try signer.sign(Data(text.utf8))
        XCTAssertEqual(sig.count, 64, "raw r|s")
        let env = try PhoneRelay.envelope(SymmetricKey(data: ch.key), type: "answer", body: ["ask": "card-0001", "decision": "deny"], device: signer)
        let opened = PhoneRelay.open(SymmetricKey(data: ch.key), .toBridge, env)
        XCTAssertNotNil(opened)
        if ProcessInfo.processInfo.environment["PHONE_RELAY_WRITE_VECTORS"] == "1" {
            v["cryptokit"] = ["pub": PhoneRelay.b64u(signer.publicKeyX963), "text": text, "sig": PhoneRelay.b64u(sig), "envelope": env]
            let out = try JSONSerialization.data(withJSONObject: v, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
            try (String(decoding: out, as: UTF8.self) + "\n").write(to: Self.file, atomically: true, encoding: .utf8)
        }
    }

    func testPayloadAndShownText() throws {
        let s = PhoneRelay.b64u(Data(repeating: 7, count: 32))
        XCTAssertEqual(try PhoneRelay.parsePayload("rhpair1:\(s):\(s):https://ntfy.sh").relay, "https://ntfy.sh")
        XCTAssertThrowsError(try PhoneRelay.parsePayload("rhpair1:\(s):\(s):http://ntfy.sh"))
        XCTAssertThrowsError(try PhoneRelay.parsePayload("rhpair2:\(s):\(s):https://ntfy.sh"))
        XCTAssertThrowsError(try PhoneRelay.parsePayload("rhpair1:short:\(s):https://ntfy.sh"))
        XCTAssertEqual(PhoneRelay.shown("rm \u{202E}txt.exe"), "rm \\u{202E}txt.exe")
        XCTAssertEqual(PhoneRelay.shown("a\u{1B}[2Jb\nc"), "a\\u{001B}[2Jb\nc")
    }

    /// The whole phone side against a fake relay and a bridge played here: pair (stored only on the bridge's "paired"
    /// with our code), a prompt shows, Allow goes out sealed for the bridge, signed by both keys, bound to the prompt.
    @MainActor
    func testPairPromptAnswer() async throws {
        let relay = FakeRelay(), store = MemoryStore()
        var keys: [Data: SoftwareSigner] = [:]
        let link = PhoneLink(store: store,
                             makeSigner: { _ in let s = SoftwareSigner(); keys[s.key.rawRepresentation] = s; return (s, s.key.rawRepresentation) },
                             loadSigner: { keys[$0]! }, transport: { _ in relay })
        let secret = Data((0..<32).map { UInt8($0) }), bridgeX = Curve25519.KeyAgreement.PrivateKey()
        let payload = "rhpair1:\(PhoneRelay.b64u(secret)):\(PhoneRelay.b64u(bridgeX.publicKey.rawRepresentation)):https://relay.test"
        let code = try await link.pair(scanned: payload, name: "Test\u{202E}Phone")
        XCTAssertEqual(link.pairingCode, code)
        XCTAssertNil(store.saved, "nothing stored before the bridge says paired")

        // the bridge's side: open the pair message, check both signatures, compute the channel, answer "paired"
        let pk = PhoneRelay.pairKeys(secret: secret)
        let plain = try XCTUnwrap(PhoneRelay.open(pk.key, .toBridge, relay.topics[pk.topic]!.last!))
        let env = try JSONSerialization.jsonObject(with: plain) as! [String: Any], bodyJson = env["bodyJson"] as! String
        let b = try JSONSerialization.jsonObject(with: Data(bodyJson.utf8)) as! [String: Any]
        XCTAssertEqual(b["name"] as? String, "TestPhone", "printable ASCII only")
        let dev = try P256.Signing.PublicKey(x963Representation: d(b["device"])), appr = try P256.Signing.PublicKey(x963Representation: d(b["approve"]))
        let t = (env["t"] as! NSNumber).int64Value, id = env["id"] as! String
        XCTAssertTrue(dev.isValidSignature(try .init(rawRepresentation: d(env["sig"])), for: Data(PhoneRelay.envSigText(.toBridge, type: "pair", id: id, t: t, bodyJson: bodyJson).utf8)))
        XCTAssertTrue(appr.isValidSignature(try .init(rawRepresentation: d(b["asig"])), for: Data(PhoneRelay.pairSigText(id: id, t: t, x: b["x"] as! String, device: b["device"] as! String, approve: b["approve"] as! String, name: "TestPhone").utf8)))
        XCTAssertEqual(PhoneRelay.pairCode(x: d(b["x"]), device: d(b["device"]), approve: d(b["approve"])), code)
        let shared = try bridgeX.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: d(b["x"]))).withUnsafeBytes { Data($0) }
        let ch = PhoneRelay.channelKeys(shared: shared, secret: secret)
        let out = { (type: String, body: [String: Any]) -> String in
            try! PhoneRelay.seal(type == "paired" ? pk.key : SymmetricKey(data: ch.key), .toPhone, Data(PhoneRelay.json(["v": 1, "type": type, "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": body]).utf8))
        }
        relay.add(pk.topic, out("paired", ["code": "0000-0000", "pid": ch.pid]))   // another code: ignored
        await link.refresh()
        XCTAssertNil(link.paired)
        relay.add(pk.topic, out("paired", ["code": code, "pid": ch.pid]))
        await link.refresh()
        XCTAssertEqual(link.paired?.channel, ch); XCTAssertNotNil(store.saved); XCTAssertNil(link.pairingCode)

        // a prompt, an expired one, and one closed again
        let later = PhoneRelay.nowMs() + 120_000
        relay.add(ch.toPhone, out("prompt", ["ask": "card-1", "kind": "permission", "tool": "Bash", "what": "Delete build", "command": "rm -rf build", "expiresAt": later, "allowable": true]))
        relay.add(ch.toPhone, out("prompt", ["ask": "card-old", "tool": "Bash", "expiresAt": PhoneRelay.nowMs() - 1, "allowable": true]))
        relay.add(ch.toPhone, out("prompt", ["ask": "card-2", "tool": "Bash", "expiresAt": later, "allowable": false]))
        relay.add(ch.toPhone, out("closed", ["ask": "card-2"]))
        await link.refresh()
        XCTAssertEqual(link.prompts.map(\.ask), ["card-1"])

        let pr = link.prompts[0]
        try await link.answer(pr, allow: true)
        XCTAssertTrue(link.prompts.isEmpty)
        let ans = try XCTUnwrap(PhoneRelay.open(SymmetricKey(data: ch.key), .toBridge, relay.topics[ch.toBridge]!.last!))
        let ae = try JSONSerialization.jsonObject(with: ans) as! [String: Any], aj = ae["bodyJson"] as! String
        let ab = try JSONSerialization.jsonObject(with: Data(aj.utf8)) as! [String: Any]
        XCTAssertEqual(ab["decision"] as? String, "allow"); XCTAssertEqual(ab["ph"] as? String, pr.ph); XCTAssertEqual(ab["ask"] as? String, "card-1")
        let txt = PhoneRelay.answerSigText(pid: ch.pid, ask: "card-1", decision: "allow", ph: pr.ph, t: (ab["t"] as! NSNumber).int64Value, n: ab["n"] as! String)
        XCTAssertTrue(appr.isValidSignature(try .init(rawRepresentation: d(ab["asig"])), for: Data(txt.utf8)))
        XCTAssertTrue(dev.isValidSignature(try .init(rawRepresentation: d(ae["sig"])), for: Data(PhoneRelay.envSigText(.toBridge, type: "answer", id: ae["id"] as! String, t: (ae["t"] as! NSNumber).int64Value, bodyJson: aj).utf8)))

        let cut = PhoneRelay.Prompt(ask: "c3", kind: "", tool: "", what: "", command: "", reason: "", repo: "", worker: "", expiresAt: later, allowable: false, ph: "x")
        do { try await link.answer(cut, allow: true); XCTFail("an Allow of a cut prompt") } catch {}
        link.forget()
        XCTAssertNil(link.paired); XCTAssertTrue(store.cleared)
    }
}

private final class FakeRelay: RelayTransport, @unchecked Sendable {
    var topics: [String: [String]] = [:]
    func add(_ topic: String, _ body: String) { topics[topic, default: []].append(body) }
    func post(_ topic: String, _ body: String) async throws { add(topic, body) }
    func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] {
        let all = (topics[topic] ?? []).enumerated().map { (id: String(format: "m%06d", $0.offset + 1), message: $0.element) }
        return since.hasPrefix("m") ? all.filter { $0.id > since } : all
    }
}
private final class MemoryStore: PhoneLinkStore {
    var saved: PhoneLink.Stored?, cleared = false
    func load() -> PhoneLink.Stored? { saved }
    func save(_ s: PhoneLink.Stored) throws { saved = s }
    func clear() { saved = nil; cleared = true }
}
