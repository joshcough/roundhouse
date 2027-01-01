import XCTest
import CryptoKit
import ImageIO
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
        XCTAssertEqual(b["deviceKind"] as? String, BridgeDevice.kind, "to-do #3047: the bridge keeps the kind with the pairing")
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

        // Leave it (to-do #4150): gone from this device, nothing posted, and the same prompt read again does not come back
        relay.add(ch.toPhone, out("prompt", ["ask": "card-5", "tool": "Bash", "expiresAt": later, "allowable": false]))
        await link.refresh()
        XCTAssertEqual(link.prompts.map(\.ask), ["card-5"])
        let posted = relay.topics[ch.toBridge]!.count
        link.putAway("card-5")
        relay.add(ch.toPhone, out("prompt", ["ask": "card-5", "tool": "Bash", "expiresAt": later, "allowable": false]))
        await link.refresh()
        XCTAssertTrue(link.prompts.isEmpty); XCTAssertEqual(relay.topics[ch.toBridge]!.count, posted)

        // several devices (to-do #341): a card on screen here that another device answered first goes, and says who
        relay.add(ch.toPhone, out("prompt", ["ask": "card-4", "tool": "Bash", "expiresAt": later, "allowable": true]))
        await link.refresh()
        XCTAssertEqual(link.prompts.map(\.ask), ["card-4"]); XCTAssertNil(link.handledElsewhere)
        relay.add(ch.toPhone, out("closed", ["ask": "card-4", "status": "allowed", "by": "iPad"]))
        relay.add(ch.toPhone, out("closed", ["ask": "card-1", "status": "allowed", "by": "Test"]))   // answered here: not "elsewhere"
        await link.refresh()
        XCTAssertTrue(link.prompts.isEmpty)
        XCTAssertEqual(link.handledElsewhere, "Allowed on iPad")
        XCTAssertEqual(PhoneLink.handledText(status: "denied", by: "the Mac"), "Denied on the Mac")
        XCTAssertEqual(PhoneLink.handledText(status: "expired", by: ""), "Expired")
        XCTAssertEqual(PhoneLink.handledText(status: "allowed", by: ""), "Allowed", "an older bridge names no one")
        // pairing again with the same bridge names the old pairing, so the bridge keeps no stale twin
        let secret2 = Data((0..<32).map { UInt8(255 - $0) })
        _ = try await link.pair(scanned: "rhpair1:\(PhoneRelay.b64u(secret2)):\(PhoneRelay.b64u(bridgeX.publicKey.rawRepresentation)):https://relay.test", name: "Test")
        let pk2 = PhoneRelay.pairKeys(secret: secret2)
        let plain2 = try XCTUnwrap(PhoneRelay.open(pk2.key, .toBridge, relay.topics[pk2.topic]!.last!))
        let b2 = try JSONSerialization.jsonObject(with: Data(((try JSONSerialization.jsonObject(with: plain2) as! [String: Any])["bodyJson"] as! String).utf8)) as! [String: Any]
        XCTAssertEqual(b2["replaces"] as? String, ch.pid)
        link.cancelPairing()
        link.forget()
        XCTAssertNil(link.paired); XCTAssertTrue(store.cleared)
    }
}

extension PhoneRelayTests {
    /// The app's board over the relay (rpc): a call goes out signed by the device key with the exact route and body; the
    /// bridge's pieces (node's own, tests/fixtures/phone-relay-rpc-vectors.json) come back joined; a read's etag brings
    /// "same", answered from the copy; a refused or silent bridge is an answer or a timeout, never a hang.
    @MainActor
    func testBoardCallsOverTheRelay() async throws {
        let v = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.root.appendingPathComponent("tests/fixtures/phone-relay-rpc-vectors.json"))) as! [String: Any]
        let relay = FakeRelay(), dev = SoftwareSigner(), appr = SoftwareSigner()
        let ch = PhoneRelay.channelKeys(shared: Data((0..<32).map { UInt8($0) }), secret: Data(repeating: 7, count: 32))
        let store = MemoryStore()
        store.saved = PhoneLink.Stored(relay: "https://relay.test", channel: ch, code: "ABCD-1234", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date())
        let link = PhoneLink(store: store, makeSigner: { _ in throw PhoneRelay.Failure.signing }, loadSigner: { $0 == Data([1]) ? dev : appr }, transport: { _ in relay })
        link.rpcPollEvery = 0.01
        let key = SymmetricKey(data: ch.key)
        var seen: [[String: Any]] = []
        var mode = "parts"
        relay.onPost = { topic, body in
            guard topic == ch.toBridge, let plain = PhoneRelay.open(key, .toBridge, body),
                  let env = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], let bj = env["bodyJson"] as? String,
                  let b = try? JSONSerialization.jsonObject(with: Data(bj.utf8)) as? [String: Any] else { return }
            let pub = dev.key.publicKey
            XCTAssertEqual(env["type"] as? String, "rpc")
            XCTAssertTrue(pub.isValidSignature(try! .init(rawRepresentation: PhoneRelay.unb64u(env["sig"] as! String)!), for: Data(PhoneRelay.envSigText(.toBridge, type: "rpc", id: env["id"] as! String, t: (env["t"] as! NSNumber).int64Value, bodyJson: bj).utf8)))
            seen.append(b)
            let rid = b["rid"] as! String
            let parts: [[String: Any]]
            switch mode {
            case "parts": parts = (v["parts"] as! [[String: Any]]).reversed().map { var p = $0; p["rid"] = rid; return p }
            case "same": parts = [["rid": rid, "i": 0, "n": 1, "status": 200, "type": "application/json", "etag": b["etag"] as! String, "same": true]]
            default: parts = []
            }
            for p in parts { relay.add(ch.toPhone, try! PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "rpc-reply", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": p]).utf8))) }
        }
        let a = try await link.rpc(method: "GET", path: "/v1/todos?since=AbC", app: "chat", body: nil)
        XCTAssertEqual(a.status, 200); XCTAssertEqual(String(decoding: a.body, as: UTF8.self), v["body"] as? String)
        XCTAssertEqual(seen[0]["path"] as? String, "/v1/todos?since=AbC"); XCTAssertNil(seen[0]["etag"]); XCTAssertNil(seen[0]["body"])
        mode = "same"
        let b = try await link.rpc(method: "GET", path: "/v1/todos?since=AbC", app: "chat", body: nil)
        XCTAssertEqual(b, a, "same: the copy")
        XCTAssertEqual(seen[1]["etag"] as? String, (v["parts"] as! [[String: Any]])[0]["etag"] as? String)
        mode = "parts"
        _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{\"text\":\"hi\"}")
        XCTAssertEqual(seen[2]["body"] as? String, "{\"text\":\"hi\"}"); XCTAssertEqual(seen[2]["method"] as? String, "POST")
        XCTAssertEqual(seen[2]["deviceKind"] as? String, "Mac", "to-do #3047: a send says what this device is"); XCTAssertNil(seen[0]["deviceKind"], "a read does not")
        XCTAssertEqual(seen[2]["deviceName"] as? String, BridgeDevice.name, "story #625: a message names its device, sealed"); XCTAssertNil(seen[0]["deviceName"])
        XCTAssertEqual(seen[2]["appName"] as? String, BridgeApp.name)
        mode = "silent"; link.rpcTimeout = 0.2
        do { _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil); XCTFail("no answer") } catch { XCTAssertEqual(error as? PhoneRelay.Failure, .timedOut) }

        // BoardRelay's second transport: the board's checks first (a decision never leaves), then the relay's answer
        mode = "parts"
        let board = BoardRelay(config: { BridgeConfig(baseURL: URL(string: "https://no-bridge.invalid/")!, sessionKey: "t") },
                               viaRelay: { r in .some(try? await link.rpc(method: r.method, path: r.path, app: "chat", body: r.body)) })
        let r = await board.send(BoardRequest(id: "1", method: "GET", path: "/v1/agents"))
        XCTAssertEqual(r.status, 200); XCTAssertEqual(r.body, v["body"] as? String)
        let n = seen.count
        let d = await board.send(BoardRequest(id: "2", method: "POST", path: "/v1/asks/abcdefgh12", body: "{\"decision\":\"allow\"}", bodyType: "application/json"))
        XCTAssertEqual(d.status, 403); XCTAssertEqual(seen.count, n, "refused on the phone: nothing sent")
    }

    func testRpcPiecesFromNode() throws {
        let v = try JSONSerialization.jsonObject(with: Data(contentsOf: Self.root.appendingPathComponent("tests/fixtures/phone-relay-rpc-vectors.json"))) as! [String: Any]
        let part = { (o: [String: Any]) in PhoneRelay.RpcPart(rid: "RID", i: o["i"] as! Int, n: o["n"] as! Int, status: o["status"] as! Int, type: o["type"] as! String, etag: o["etag"] as! String, same: false, data: o["data"] as! String) }
        let parts = (v["parts"] as! [[String: Any]]).map(part)
        XCTAssertEqual(PhoneRelay.rpcJoin(parts.reversed()).map { String(decoding: $0, as: UTF8.self) }, v["body"] as? String)
        XCTAssertNil(PhoneRelay.rpcJoin(Array(parts.dropLast())), "a missing piece")
        XCTAssertEqual(PhoneRelay.rpcJoin((v["empty"] as! [[String: Any]]).map(part)), Data())
    }
}

extension PhoneRelayTests {
    /// msg #462: the approve key's first use (Face ID) failed in the middle of a scan. A failed scan stores nothing and
    /// leaves no code on screen (the sheet shows "Scan" again); a later good scan still pairs; a waiting pairing can be
    /// cancelled back to "Scan"; nothing of it outlives the app (a new PhoneLink on the same store is unpaired).
    @MainActor
    func testFailedOrCancelledPairingLeavesTheScanButton() async throws {
        let relay = FakeRelay(), store = MemoryStore()
        var failApprove = true
        let link = PhoneLink(store: store,
                             makeSigner: { biometry in
                                 if biometry && failApprove { throw PhoneRelay.Failure.signing }
                                 let s = SoftwareSigner(); return (s, s.key.rawRepresentation) },
                             loadSigner: { _ in SoftwareSigner() }, transport: { _ in relay })
        let payload = "rhpair1:\(PhoneRelay.b64u(Data(repeating: 7, count: 32))):\(PhoneRelay.b64u(Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation)):https://relay.test"

        do { try await link.pair(scanned: payload, name: "iPad"); XCTFail("the approve key failed") } catch {}
        XCTAssertNil(link.pairingCode); XCTAssertNil(link.pending); XCTAssertNil(link.paired); XCTAssertNil(store.saved)
        XCTAssertTrue(relay.topics.isEmpty, "nothing sent")

        failApprove = false
        let code = try await link.pair(scanned: payload, name: "iPad")
        XCTAssertEqual(link.pairingCode, code)
        // a bad scan after it: the old code goes, the Scan button comes back
        do { try await link.pair(scanned: "rhpair1:junk", name: "iPad"); XCTFail("a bad payload") } catch {}
        XCTAssertNil(link.pairingCode); XCTAssertNil(link.pending)

        _ = try await link.pair(scanned: payload, name: "iPad")
        link.cancelPairing()
        XCTAssertNil(link.pairingCode); XCTAssertNil(link.pending); XCTAssertNil(store.saved)
        XCTAssertNil(PhoneLink(store: store, transport: { _ in relay }).paired)
    }
}

extension PhoneRelayTests {
    /// A long request (bridge/phonerelay.mjs rpcSplit and rpcAssembler): the split matches node's (the same head for the
    /// same bytes), every piece fits one relay message, and the pieces join back to the bytes.
    func testLongRequestSplit() throws {
        let data = Data((0..<5000).map { UInt8($0 % 256) })
        let sp = PhoneRelay.rpcSplit(rid: "RID", data: data, type: "image/png")
        XCTAssertEqual(sp.head["parts"] as? Int, 3); XCTAssertEqual(sp.head["size"] as? Int, 5000); XCTAssertEqual(sp.head["type"] as? String, "image/png")
        XCTAssertEqual(sp.head["sha"] as? String, "gCblyWzx5QLI3rPon4uLw0L1A5uHGRGpLrEO35xlQtM", "node's rpcSplit says the same")
        XCTAssertEqual(sp.pieces.map { $0["i"] as? Int }, [0, 1, 2])
        XCTAssertEqual(sp.pieces.dropLast().map { ($0["data"] as! String).count }, [2400, 2400], "every piece but the last is whole")
        XCTAssertEqual(PhoneRelay.unb64u(sp.pieces.map { $0["data"] as! String }.joined()), data)
        for (size, n) in [(1, 1), (1800, 1), (1801, 2), (1024 * 1024, 583)] { XCTAssertEqual(PhoneRelay.rpcPartsFor(size), n, "\(size)") }
        let key = SymmetricKey(data: Data(repeating: 3, count: 32)), dev = SoftwareSigner()
        let big = PhoneRelay.rpcSplit(rid: PhoneRelay.randomId(), data: Data((0..<20000).map { _ in UInt8.random(in: 0...255) }), type: "image/jpeg")
        for p in big.pieces { XCTAssertLessThanOrEqual(try PhoneRelay.envelope(key, type: "rpc-part", body: p, device: dev).count, PhoneRelay.maxBody) }
    }

    /// A picture through the relay: the head, then every piece signed by the device key, a "slow down" waited out; the
    /// bridge's answer comes after the last piece. A chat message too long for one envelope goes the same way.
    @MainActor
    func testLongRequestOverTheRelay() async throws {
        let relay = FakeRelay(), dev = SoftwareSigner()
        let ch = PhoneRelay.channelKeys(shared: Data((0..<32).map { UInt8($0) }), secret: Data(repeating: 9, count: 32))
        let store = MemoryStore()
        store.saved = PhoneLink.Stored(relay: "https://relay.test", channel: ch, code: "ABCD-1234", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date())
        let link = PhoneLink(store: store, makeSigner: { _ in throw PhoneRelay.Failure.signing }, loadSigner: { _ in dev }, transport: { _ in relay })
        link.rpcPollEvery = 0.01; link.relayBusyWait = 0.01
        let key = SymmetricKey(data: ch.key)
        var heads: [[String: Any]] = [], pieces: [String: [Int: String]] = [:]
        relay.onPost = { topic, body in
            guard topic == ch.toBridge, let plain = PhoneRelay.open(key, .toBridge, body),
                  let env = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], let bj = env["bodyJson"] as? String,
                  let b = try? JSONSerialization.jsonObject(with: Data(bj.utf8)) as? [String: Any], let type = env["type"] as? String else { return }
            XCTAssertTrue(dev.key.publicKey.isValidSignature(try! .init(rawRepresentation: PhoneRelay.unb64u(env["sig"] as! String)!), for: Data(PhoneRelay.envSigText(.toBridge, type: type, id: env["id"] as! String, t: (env["t"] as! NSNumber).int64Value, bodyJson: bj).utf8)))
            let rid = b["rid"] as! String
            if type == "rpc" { heads.append(b); return }
            XCTAssertEqual(type, "rpc-part")
            pieces[rid, default: [:]][b["i"] as! Int] = b["data"] as? String
            guard let head = heads.first(where: { $0["rid"] as? String == rid }), pieces[rid]!.count == head["parts"] as? Int else { return }
            let joined = PhoneRelay.unb64u((0..<pieces[rid]!.count).map { pieces[rid]![$0]! }.joined())!
            let answer = Data(#"{"path":"/x/shots/a.png","bytes":\#(joined.count)}"#.utf8)
            let z = (try? (answer as NSData).compressed(using: .zlib) as Data) ?? Data()
            relay.add(ch.toPhone, try! PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "rpc-reply", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(),
                "body": ["rid": rid, "i": 0, "n": 1, "status": 200, "type": "application/json", "etag": "e", "z": "deflate-raw", "data": PhoneRelay.b64u(z)]]).utf8)))
        }
        let pic = Data([0x89, 0x50, 0x4E, 0x47] + (0..<9000).map { _ in UInt8.random(in: 0...255) })
        relay.busy = 2
        let a = try await link.rpc(method: "POST", path: "/v1/shot", app: "chat", bytes: pic, type: "image/png")
        XCTAssertEqual(a.status, 200)
        XCTAssertEqual(String(decoding: a.body, as: UTF8.self), #"{"path":"/x/shots/a.png","bytes":9004}"#)
        XCTAssertEqual(heads[0]["path"] as? String, "/v1/shot"); XCTAssertNil(heads[0]["body"]); XCTAssertEqual(heads[0]["size"] as? Int, 9004)
        XCTAssertEqual(heads[0]["parts"] as? Int, PhoneRelay.rpcPartsFor(9004))
        // a long chat message: in pieces too, as JSON
        let text = "{\"text\":\"" + String(repeating: "word ", count: 1000) + "\"}"
        _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: text)
        XCTAssertEqual(heads[1]["type"] as? String, "application/json"); XCTAssertNil(heads[1]["body"])
        XCTAssertEqual(PhoneRelay.unb64u((0..<(heads[1]["parts"] as! Int)).map { pieces[heads[1]["rid"] as! String]![$0]! }.joined()), Data(text.utf8))
    }

    /// A picture too big for the relay is drawn again as a smaller JPEG; a small PNG or JPEG goes as it is.
    func testRelayPictureShrinks() throws {
        let w = 1400, h = 1400
        var px = [UInt8](repeating: 0, count: w * h * 4)
        for i in 0..<px.count { px[i] = UInt8.random(in: 0...255) }
        let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let out = NSMutableData(), dst = CGImageDestinationCreateWithData(out, "public.png" as CFString, 1, nil)!
        CGImageDestinationAddImage(dst, ctx.makeImage()!, nil); XCTAssertTrue(CGImageDestinationFinalize(dst))
        let png = out as Data
        XCTAssertGreaterThan(png.count, BoardRelay.relayPictureMax)
        let small = try XCTUnwrap(BoardRelay.relayPicture(png))
        XCTAssertEqual(small.type, "image/jpeg"); XCTAssertLessThanOrEqual(small.data.count, BoardRelay.relayPictureMax)
        XCTAssertTrue(small.data.starts(with: [0xFF, 0xD8]))
        let tiny = Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3])
        XCTAssertEqual(BoardRelay.relayPicture(tiny)?.data, tiny, "a small PNG goes as it is")
        XCTAssertNil(BoardRelay.relayPicture(Data(repeating: 7, count: BoardRelay.relayPictureMax + 1)), "not a picture")
    }
}

extension PhoneRelayTests {
    /// To-do #308: on the Roundhouse relay the phone holds a listener instead of polling; a read is asked once and then
    /// answered from its copy until the bridge pushes `changed` for it (or the phone writes, or its watch runs out); a
    /// closed listener falls back to polling.
    @MainActor
    func testListenerAndPushInsteadOfPolling() async throws {
        let relay = ListeningRelay(), dev = SoftwareSigner()
        let ch = PhoneRelay.channelKeys(shared: Data((0..<32).map { UInt8($0) }), secret: Data(repeating: 9, count: 32))
        let store = MemoryStore()
        store.saved = PhoneLink.Stored(relay: "https://relay.test", channel: ch, code: "ABCD-1234", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date())
        let link = PhoneLink(store: store, makeSigner: { _ in throw PhoneRelay.Failure.signing }, loadSigner: { _ in dev }, transport: { _ in relay })
        link.rpcPollEvery = 0.01
        let key = SymmetricKey(data: ch.key)
        var types: [String] = []
        var n = 0
        let reply = { (b: [String: Any]) -> String in
            let rid = b["rid"] as! String, etag = "E" + (b["path"] as! String).filter { $0.isLetter }
            var body: [String: Any] = ["rid": rid, "i": 0, "n": 1, "status": 200, "type": "application/json", "etag": etag]
            if b["etag"] as? String == etag { body["same"] = true } else { body["z"] = "deflate-raw"; body["data"] = "q1YqSS0uUbIyrAUA" } // {"test":1} deflated
            n += 1
            return try! PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "rpc-reply", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": body]).utf8))
        }
        relay.onPost = { topic, body in
            guard topic == ch.toBridge, let plain = PhoneRelay.open(key, .toBridge, body),
                  let env = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], let bj = env["bodyJson"] as? String,
                  let b = try? JSONSerialization.jsonObject(with: Data(bj.utf8)) as? [String: Any] else { return }
            types.append(env["type"] as! String)
            guard env["type"] as? String == "rpc" else { return }
            let r = reply(b)
            if relay.open { relay.push("p\(n)", r) } else { relay.add(ch.toPhone, r) }
        }
        let a = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertEqual(String(decoding: a.body, as: UTF8.self), "{\"test\":1}")
        XCTAssertTrue(link.live); XCTAssertEqual(relay.polls, 0, "the answer came over the listener: no poll")
        XCTAssertEqual(types, ["watch", "rpc"], "a watch first, then the call")
        // asked again: answered here, nothing sent
        let a2 = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertEqual(a2, a); XCTAssertEqual(types.count, 2); XCTAssertEqual(link.localAnswers, 1)
        // the bridge says the status changed: the next read asks (with its etag), then it is fresh again
        relay.push("c1", try PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "changed", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": ["paths": ["/v1/status"]]]).utf8)))
        try await Task.sleep(nanoseconds: 50_000_000)
        _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertEqual(types, ["watch", "rpc", "rpc"])
        _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertEqual(types.count, 3)
        // the bridge started again ("*"): every copy is old, and the next call watches again
        relay.push("c2", try PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "changed", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": ["paths": ["*"]]]).utf8)))
        try await Task.sleep(nanoseconds: 50_000_000)
        _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertEqual(types, ["watch", "rpc", "rpc", "watch", "rpc"])
        types = Array(types.prefix(3))
        // a path the bridge does not push (Jira) is always asked
        _ = try await link.rpc(method: "GET", path: "/v1/jira", app: "chat", body: nil)
        _ = try await link.rpc(method: "GET", path: "/v1/jira", app: "chat", body: nil)
        XCTAssertEqual(types.count, 5)
        // a write: every copy is asked again
        _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{\"text\":\"hi\"}")
        _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertEqual(types.count, 7)
        // the watch runs out: renewed before the next call
        link.watchRenew = 0
        _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertEqual(Array(types.suffix(2)), ["watch", "rpc"])
        link.watchRenew = 240
        // the listener closes: back to polling, and no copy is trusted
        relay.close()
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertFalse(link.live)
        _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil)
        XCTAssertGreaterThan(relay.polls, 0, "answered by polling")
    }
}

/// A relay with a listener: push() delivers a message on it at once; close() ends it.
private final class ListeningRelay: FakeRelay {
    var polls = 0
    var onMessage: (@Sendable (String, String) -> Void)?
    var onClose: (@Sendable () -> Void)?
    var open = false
    final class L: RelayListener { func cancel() {} }
    override func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] { polls += 1; return try await super.poll(topic, since: since) }
    override func listen(_ topic: String, since: String, onMessage: @escaping @Sendable (String, String) -> Void, onClose: @escaping @Sendable () -> Void) -> RelayListener? {
        guard !closedOnce else { return nil }
        self.onMessage = onMessage; self.onClose = onClose; open = true; onListen?()
        return L()
    }
    var closedOnce = false
    var onListen: (() -> Void)?
    func push(_ id: String, _ body: String) { onMessage?(id, body) }
    func close() { open = false; closedOnce = true; onClose?() }
}

private class FakeRelay: RelayTransport, @unchecked Sendable {
    var topics: [String: [String]] = [:]
    var onPost: ((String, String) -> Void)?
    func add(_ topic: String, _ body: String) { topics[topic, default: []].append(body) }
    /// The next `busy` posts are refused with 429 (the relay's "slow down").
    var busy = 0
    /// An error every post throws now (no network, DNS, TLS), or nil.
    var failPost: (() -> Error?)?
    var failPoll: (() -> Error?)?
    func post(_ topic: String, _ body: String) async throws {
        if let e = failPost?() { throw e }
        if busy > 0 { busy -= 1; throw PhoneRelay.Failure.relay(429) }
        add(topic, body); onPost?(topic, body)
    }
    func listen(_ topic: String, since: String, onMessage: @escaping @Sendable (String, String) -> Void, onClose: @escaping @Sendable () -> Void) -> RelayListener? { nil }
    func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] {
        if let e = failPoll?() { throw e }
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

extension PhoneRelayTests {
    /// nr#195: a Mac that said no, or never saw the code, sends nothing: the wait ends, and the page says what to do.
    @MainActor
    func testACodeThatRanOutSaysSo() async throws {
        let relay = FakeRelay(); var now = Date(), offline = false
        relay.failPoll = { offline ? URLError(.notConnectedToInternet) : nil }
        let link = PhoneLink(store: MemoryStore(), makeSigner: { _ in let s = SoftwareSigner(); return (s, s.key.rawRepresentation) }, loadSigner: { _ in SoftwareSigner() }, transport: { _ in relay }, now: { now })
        func scan(_ n: UInt8) async throws {
            _ = try await link.pair(scanned: "rhpair1:\(PhoneRelay.b64u(Data(repeating: n, count: 32))):\(PhoneRelay.b64u(Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation)):https://relay.test", name: "Test")
        }
        try await scan(1); await link.refresh()
        XCTAssertNotNil(link.pairingCode); XCTAssertNil(link.pairingTrouble)
        offline = true; await link.refresh()
        XCTAssertTrue(link.pairingTrouble?.contains("tries again by itself") == true); XCTAssertNotNil(link.pairingCode, "it goes on")
        offline = false; await link.refresh(); XCTAssertNil(link.pairingTrouble)
        now += PhoneLink.codeLife + 1; await link.refresh()
        XCTAssertNil(link.pairingCode); XCTAssertEqual(link.pairingTrouble, SetUpError.codeRanOut.words)
        await link.refresh(); XCTAssertNotNil(link.pairingTrouble, "it stays until the next scan")
        try await scan(2); XCTAssertNil(link.pairingTrouble); XCTAssertNotNil(link.pairingCode)
    }

    /// To-do #321: a picture he sent (a 350 KB screenshot) read back through the relay. The bridge's answer is longer than
    /// a short answer's 96 pieces, so each piece carries the whole answer's size and sha256 (bridge/phonerelay.mjs
    /// rpcReplies, RPC_LONG_CHUNKS); the phone joins them in any order and checks both. The board asks for the bridge's
    /// thumbnail (?thumb=1). A missing or changed piece, a long answer without its size and sha, one past 240 pieces, or a
    /// long answer to anything but a picture is refused, never shown cut off.
    @MainActor
    func testLongPictureAnswerJoinsAndIsChecked() async throws {
        var pic = Data(), i = 0
        while pic.count < 350 * 1024 { pic.append(PhoneRelay.sha256(Data("rh-321-\(i)".utf8))); i += 1 }   // incompressible
        pic[0] = 0xFF; pic[1] = 0xD8
        let z = try (pic as NSData).compressed(using: .zlib) as Data, all = Array(PhoneRelay.b64u(z).utf8)
        let n = (all.count + PhoneRelay.rpcPartChunk - 1) / PhoneRelay.rpcPartChunk, sha = PhoneRelay.b64u(PhoneRelay.sha256(pic))
        XCTAssertTrue(n > PhoneRelay.rpcMaxParts && n <= PhoneRelay.rpcLongMaxParts, "\(n) pieces")
        let body = { (rid: String, k: Int, size: Int?, sha: String?) -> [String: Any] in
            var b: [String: Any] = ["rid": rid, "i": k, "n": n, "status": 200, "type": "image/jpeg", "etag": "e", "z": "deflate-raw",
                                    "data": String(decoding: all[(k * PhoneRelay.rpcPartChunk)..<min(all.count, (k + 1) * PhoneRelay.rpcPartChunk)], as: UTF8.self)]
            if let size { b["size"] = size }
            if let sha { b["sha"] = sha }
            return b
        }
        let part = { (b: [String: Any]) in PhoneRelay.RpcPart(rid: b["rid"] as! String, i: b["i"] as! Int, n: n, status: 200, type: "image/jpeg", etag: "e", same: false, data: b["data"] as! String, size: b["size"] as? Int, sha: b["sha"] as? String) }
        let parts = (0..<n).map { part(body("RID", $0, pic.count, sha)) }
        XCTAssertEqual(PhoneRelay.rpcJoin(parts.reversed()), pic, "byte for byte, in any order")
        XCTAssertNil(PhoneRelay.rpcJoin(Array(parts.dropLast())), "a missing piece")
        XCTAssertNil(PhoneRelay.rpcJoin(parts.map { part(body("RID", $0.i, pic.count, $0.i == 3 ? String(sha.reversed()) : sha)) }), "pieces that disagree")
        XCTAssertNil(PhoneRelay.rpcJoin((0..<n).map { part(body("RID", $0, pic.count, String(sha.reversed()))) }), "not the bytes they name")
        XCTAssertNil(PhoneRelay.rpcJoin((0..<n).map { part(body("RID", $0, pic.count + 1, sha)) }), "not the size they name")
        XCTAssertNil(PhoneRelay.rpcJoin((0..<n).map { part(body("RID", $0, nil, nil)) }), "a long answer without its size and sha")
        var changed = parts; let p3 = parts[3]
        changed[3] = PhoneRelay.RpcPart(rid: "RID", i: 3, n: n, status: 200, type: "image/jpeg", etag: "e", same: false, data: (p3.data.first == "A" ? "B" : "A") + p3.data.dropFirst(), size: pic.count, sha: sha)
        XCTAssertNil(PhoneRelay.rpcJoin(changed), "a piece changed on the way")

        // the envelopes as they come: past 240 pieces, or long without size and sha, is not even read
        let ch = PhoneRelay.channelKeys(shared: Data((0..<32).map { UInt8($0) }), secret: Data(repeating: 9, count: 32)), key = SymmetricKey(data: ch.key)
        let sealed = { (b: [String: Any]) in try! PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "rpc-reply", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": b]).utf8)) }
        XCTAssertNotNil(PhoneRelay.read(key, sealed(body("RID", 0, pic.count, sha))))
        XCTAssertNil(PhoneRelay.read(key, sealed(body("RID", 0, nil, nil))), "long without size and sha")
        var tooMany = body("RID", 0, pic.count, sha); tooMany["n"] = PhoneRelay.rpcLongMaxParts + 1
        XCTAssertNil(PhoneRelay.read(key, sealed(tooMany)), "past 240 pieces")
        for b in [body("RID", 0, pic.count, sha), tooMany] { XCTAssertLessThanOrEqual(sealed(b).utf8.count, 4000, "one piece is one relay message") }

        // through PhoneLink and BoardRelay, as the board's picture fetch: the thumbnail is asked for, the picture comes back whole
        let relay = FakeRelay(), dev = SoftwareSigner(), appr = SoftwareSigner(), store = MemoryStore()
        store.saved = PhoneLink.Stored(relay: "https://relay.test", channel: ch, code: "ABCD-1234", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date())
        let link = PhoneLink(store: store, makeSigner: { _ in throw PhoneRelay.Failure.signing }, loadSigner: { $0 == Data([1]) ? dev : appr }, transport: { _ in relay })
        link.rpcPollEvery = 0.01
        var paths: [String] = []
        relay.onPost = { topic, env in
            guard topic == ch.toBridge, let plain = PhoneRelay.open(key, .toBridge, env),
                  let e = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], (e["type"] as? String) == "rpc", let bj = e["bodyJson"] as? String,
                  let b = try? JSONSerialization.jsonObject(with: Data(bj.utf8)) as? [String: Any], let rid = b["rid"] as? String else { return }
            paths.append(b["path"] as? String ?? "")
            for k in (0..<n).reversed() { relay.add(ch.toPhone, sealed(body(rid, k, pic.count, sha))) }
        }
        let board = BoardRelay(config: { BridgeConfig(baseURL: URL(string: "https://no-bridge.invalid/")!, sessionKey: "t") },
                               viaRelay: { r in .some(try? await link.rpc(method: r.method, path: r.path, app: "chat", body: r.body)) })
        let name = "/v1/shots/2026-12-13T23-39-24-945Z.jpg"
        let r = await board.send(BoardRequest(id: "1", method: "GET", path: name, want: "bytes"))
        XCTAssertEqual(r.status, 200); XCTAssertTrue(r.base64); XCTAssertEqual(r.type, "image/jpeg")
        XCTAssertEqual(Data(base64Encoded: r.body), pic, "the picture, whole")
        XCTAssertEqual(paths, [name + "?thumb=1"], "the board asks the relay for the thumbnail")
        // a long answer to a read that is not a picture: refused
        do { _ = try await link.rpc(method: "GET", path: "/v1/status", app: "chat", body: nil); XCTFail("a long answer to /v1/status") }
        catch { XCTAssertEqual(error as? PhoneRelay.Failure, .badReply) }
        XCTAssertEqual(BoardRelay.relayRequest(BoardRequest(id: "2", method: "GET", path: "/v1/status")).path, "/v1/status", "only a picture's read")
    }
}

extension PhoneRelayTests {
    /// To-do #333: every board call says the app's relay protocol (`pv`, bridge/phonerelay.mjs PROTOCOL); a bridge that
    /// no longer speaks it answers 426 "update-app", and an answer in a newer protocol than this app reads is answered
    /// "Update the app" at once: both set `updateNeeded` (the shell's "Update the app"), never a 25 s "not answering".
    /// And a listener that says it is open but hears nothing (it died quietly, e.g. across a bridge restart and an iPad
    /// sleep) is opened again after the first call that times out, so the next call is answered.
    @MainActor
    func testProtocolHandshakeUpdateAppAndDeafListener() async throws {
        let relay = ListeningRelay(), dev = SoftwareSigner(), store = MemoryStore()
        let ch = PhoneRelay.channelKeys(shared: Data((0..<32).map { UInt8($0) }), secret: Data(repeating: 9, count: 32)), key = SymmetricKey(data: ch.key)
        store.saved = PhoneLink.Stored(relay: "https://relay.test", channel: ch, code: "ABCD-1234", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date())
        let link = PhoneLink(store: store, makeSigner: { _ in throw PhoneRelay.Failure.signing }, loadSigner: { _ in dev }, transport: { _ in relay })
        link.rpcPollEvery = 0.01; link.rpcTimeout = 0.3
        let sealed = { (b: [String: Any]) in try! PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "rpc-reply", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(), "body": b]).utf8)) }
        var mode = "ok", pvs: [Int] = [], listens = 0
        relay.onListen = { listens += 1 }
        relay.onPost = { topic, body in
            guard topic == ch.toBridge, let plain = PhoneRelay.open(key, .toBridge, body),
                  let env = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], env["type"] as? String == "rpc", let bj = env["bodyJson"] as? String,
                  let b = try? JSONSerialization.jsonObject(with: Data(bj.utf8)) as? [String: Any], let rid = b["rid"] as? String else { return }
            pvs.append(b["pv"] as? Int ?? -1)
            let piece: String
            switch mode {
            case "deaf": return   // the listener hears nothing, and nothing is kept to poll either
            case "426": piece = sealed(["rid": rid, "i": 0, "n": 1, "status": 426, "type": "application/json", "etag": "e", "z": "deflate-raw", "pv": 9,
                                        "data": PhoneRelay.b64u(try! (PhoneRelay.updateAppBody as NSData).compressed(using: .zlib) as Data)])
            case "newer": piece = sealed(["rid": rid, "i": 0, "n": 1, "status": 200, "type": "application/json", "etag": "e", "z": "zstd", "pv": PhoneRelay.protocolVersion + 1, "data": "AA"])
            default: piece = sealed(["rid": rid, "i": 0, "n": 1, "status": 200, "type": "application/json", "etag": "E" + rid, "z": "deflate-raw", "data": "q1YqSS0uUbIyrAUA", "pv": 2])
            }
            if relay.open { relay.push("p\(pvs.count)", piece) } else { relay.add(ch.toPhone, piece) }
        }
        let a = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{\"text\":\"hi\"}")
        XCTAssertEqual(a.status, 200); XCTAssertEqual(pvs, [PhoneRelay.protocolVersion], "the call says the app's protocol")
        XCTAssertFalse(link.updateNeeded)

        // deaf: the first call times out, the listener is opened again, and the next call is answered
        mode = "deaf"
        do { _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}"); XCTFail("answered by a deaf listener") }
        catch { XCTAssertEqual(error as? PhoneRelay.Failure, .timedOut) }
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(listens, 2, "the deaf listener was replaced")
        mode = "ok"
        let again = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}")
        XCTAssertEqual(again.status, 200)

        // a bridge that no longer speaks this protocol: its 426 says so
        mode = "426"
        let u = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}")
        XCTAssertEqual(u.status, 426); XCTAssertTrue(String(decoding: u.body, as: UTF8.self).contains("update-app"))
        XCTAssertTrue(link.updateNeeded)
        link.reopenListener()
        // an answer in a newer protocol the app cannot read: "Update the app" at once, not a timeout
        try link.adopt(store.saved)
        XCTAssertFalse(link.updateNeeded)
        mode = "newer"
        let started = Date()
        let n = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}")
        XCTAssertEqual(n.status, 426); XCTAssertTrue(link.updateNeeded)
        XCTAssertLessThan(Date().timeIntervalSince(started), 0.25, "answered at once, not at the deadline")
        // an unreadable piece from a bridge of this protocol or older is still just dropped
        XCTAssertNil(PhoneRelay.read(key, sealed(["rid": "R", "i": 0, "n": 1, "status": 200, "type": "t", "etag": "e", "z": "zstd", "data": "AA", "pv": 2])))
        XCTAssertEqual(PhoneRelay.read(key, sealed(["rid": "R", "i": 0, "n": 1, "status": 200, "type": "t", "etag": "e", "z": "zstd", "data": "AA", "pv": 3])), .rpcTooNew("R"))
    }
}

extension PhoneRelayTests {
    /// To-do #402: a socket that died without a word (Wi-Fi to cellular, the phone asleep) is found by its heartbeat:
    /// a ping every pingEvery, and nothing heard pongWait after one is dead. A pong (or any message) keeps it alive; a
    /// network change pings at once.
    func testRelayHeartbeatFindsADeadSocket() {
        let t0 = Date(timeIntervalSince1970: 1_000_000)
        var hb = RelayHeartbeat(now: t0, pingEvery: 20, pongWait: 8)
        XCTAssertEqual(hb.step(t0.addingTimeInterval(5)), .wait)
        XCTAssertEqual(hb.step(t0.addingTimeInterval(20)), .ping)
        hb.heard(t0.addingTimeInterval(20.1))                        // the pong
        XCTAssertEqual(hb.step(t0.addingTimeInterval(35)), .wait, "answered: alive")
        XCTAssertEqual(hb.step(t0.addingTimeInterval(40)), .ping)
        XCTAssertEqual(hb.step(t0.addingTimeInterval(47)), .wait, "still inside pongWait")
        XCTAssertEqual(hb.step(t0.addingTimeInterval(48)), .dead, "no pong: dead, though no close ever came")
        // a network change: a ping now, dead pongWait later if nothing answers
        var p = RelayHeartbeat(now: t0, pingEvery: 20, pongWait: 8)
        XCTAssertEqual(p.probe(t0.addingTimeInterval(3)), .ping)
        XCTAssertEqual(p.probe(t0.addingTimeInterval(4)), .wait, "one ping out at a time")
        XCTAssertEqual(p.step(t0.addingTimeInterval(11)), .dead)
        var q = RelayHeartbeat(now: t0, pingEvery: 20, pongWait: 8)
        _ = q.probe(t0.addingTimeInterval(3)); q.heard(t0.addingTimeInterval(3.2))
        XCTAssertEqual(q.step(t0.addingTimeInterval(12)), .wait, "answered the probe")
    }

    /// To-do #402: the strip says which road failed and why: the relay unreachable (no internet, DNS, TLS, a refusal), or
    /// the relay fine and the Mac silent (asleep); "Reconnecting…" while a new listener is on its way after a network
    /// change; and nothing once an answer comes.
    @MainActor
    func testRouteTroubleWordsAndReconnect() async throws {
        let relay = ListeningRelay(), dev = SoftwareSigner(), store = MemoryStore()
        let ch = PhoneRelay.channelKeys(shared: Data((0..<32).map { UInt8($0) }), secret: Data(repeating: 9, count: 32)), key = SymmetricKey(data: ch.key)
        store.saved = PhoneLink.Stored(relay: "https://roundhouse-relay.example.workers.dev", channel: ch, code: "ABCD-1234", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date())
        let link = PhoneLink(store: store, makeSigner: { _ in throw PhoneRelay.Failure.signing }, loadSigner: { _ in dev }, transport: { _ in relay })
        link.rpcPollEvery = 0.01; link.rpcTimeout = 0.2; link.watchesNetwork = false
        var mode = "ok", listens = 0
        relay.onListen = { listens += 1 }
        relay.failPost = { mode == "offline" ? URLError(.notConnectedToInternet) : mode == "dns" ? URLError(.cannotFindHost) : mode == "tls" ? URLError(.secureConnectionFailed) : nil }
        relay.onPost = { topic, body in
            guard mode == "ok", topic == ch.toBridge, let plain = PhoneRelay.open(key, .toBridge, body),
                  let env = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], env["type"] as? String == "rpc", let bj = env["bodyJson"] as? String,
                  let b = try? JSONSerialization.jsonObject(with: Data(bj.utf8)) as? [String: Any], let rid = b["rid"] as? String else { return }
            let piece = try! PhoneRelay.seal(key, .toPhone, Data(PhoneRelay.json(["v": 1, "type": "rpc-reply", "id": PhoneRelay.randomId(), "t": PhoneRelay.nowMs(),
                "body": ["rid": rid, "i": 0, "n": 1, "status": 200, "type": "application/json", "etag": "E" + rid, "z": "deflate-raw", "data": "q1YqSS0uUbIyrAUA", "pv": 2]]).utf8))
            relay.push(PhoneRelay.randomId(), piece)
        }
        _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}")
        XCTAssertNil(link.trouble)
        for (m, words) in [("offline", "no internet connection"), ("dns", ": DNS)"), ("tls", ": TLS)")] {
            mode = m
            do { _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}"); XCTFail(m) } catch {}
            XCTAssertEqual(link.trouble?.hasPrefix("Your Mac can't be reached from here: "), true, link.trouble ?? "nil"); XCTAssertEqual(link.trouble?.contains("roundhouse-relay.example.workers.dev"), m != "offline")
            XCTAssertTrue(link.trouble?.contains(words) == true, m + ": " + (link.trouble ?? "nil"))
        }
        // the relay takes the call but the Mac is asleep: the relay is fine, the Mac is the trouble
        mode = "asleep"
        do { _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}"); XCTFail("answered") } catch {}
        XCTAssertEqual(link.trouble, PhoneLink.macSilent)
        mode = "ok"
        _ = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}")
        XCTAssertNil(link.trouble, "answered: nothing to say")
        // Wi-Fi to cellular: the listener is replaced at once (not after a timed-out call), and the strip says so meanwhile
        let before = listens
        link.networkChanged("satisfied|wifi|en0")
        XCTAssertEqual(listens, before, "the first report is only remembered")
        link.networkChanged("satisfied|cell|pdp_ip0")
        XCTAssertEqual(listens, before + 1, "a new listener on the new network")
        XCTAssertTrue(link.reconnecting)
        let a = try await link.rpc(method: "POST", path: "/v1/terminal", app: "chat", body: "{}")
        XCTAssertEqual(a.status, 200)
        XCTAssertFalse(link.reconnecting, "heard: reconnected")
        // a listener that closes (its heartbeat found it dead): reconnecting until the next one hears something
        relay.closedOnce = false
        relay.onClose?()
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertTrue(link.reconnecting); XCTAssertFalse(link.live)
    }
}
