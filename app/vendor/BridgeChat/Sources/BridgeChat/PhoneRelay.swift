import Accounts
import Foundation
import CryptoKit
import Security

/// The phone's side of the phone relay (bridge/phonerelay.mjs, docs/phone-approvals.md): an end-to-end encrypted channel
/// to the bridge through an untrusted ntfy-compatible relay. The bridge and this code must agree byte for byte; the
/// shared vectors in tests/fixtures/phone-relay-vectors.json hold both to it.
///
/// Wire: "rh1." + base64url(nonce12 | AES-256-GCM ciphertext | tag16), AAD "rh1|v1|<direction>". Envelope:
/// {v: 1, type, id, t, body} (bridge → phone) or {v: 1, type, id, t, body: {}, bodyJson, sig} (phone → bridge, signed
/// by the device key; an answer's bodyJson carries a second signature by the approve key, behind Face ID).
public enum PhoneRelay {
    public static let prefix = "rh1."
    public static let maxBody = 4000

    public enum Direction: String { case toPhone = "to-phone", toBridge = "to-bridge" }

    public enum Failure: Error, Equatable { case badCode, badURL, tooLarge, relay(Int), notPaired, noSecureEnclave, signing, timedOut, badReply }

    // ---- base64url
    public static func b64u(_ d: Data) -> String {
        d.base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }
    public static func unb64u(_ s: String) -> Data? {
        guard s.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") }) else { return nil }
        var t = s.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
        while t.count % 4 != 0 { t += "=" }
        return Data(base64Encoded: t)
    }
    static func sha256(_ d: Data) -> Data { Data(SHA256.hash(data: d)) }

    // ---- the pairing code (QR): rhpair1:<S>:<the bridge's X25519 public key>:<relay URL>
    public struct Payload: Equatable {
        public let secret: Data
        public let bridgeKey: Data
        public let relay: String
    }
    public static func parsePayload(_ text: String) throws -> Payload {
        let parts = text.split(separator: ":", maxSplits: 3, omittingEmptySubsequences: false).map(String.init)
        guard parts.count == 4, parts[0] == "rhpair1", let s = unb64u(parts[1]), s.count == 32, let b = unb64u(parts[2]), b.count == 32
        else { throw Failure.badCode }
        guard relayAllowed(parts[3]) else { throw Failure.badURL }
        return Payload(secret: s, bridgeKey: b, relay: parts[3])
    }
    /// https only; plain http only to this device's loopback (the bridge's rule too).
    public static func relayAllowed(_ s: String) -> Bool {
        guard let u = URL(string: s), let host = u.host, u.user == nil, u.query == nil, u.fragment == nil else { return false }
        if u.scheme == "https" { return true }
        return u.scheme == "http" && ["127.0.0.1", "localhost"].contains(host)
    }

    // ---- keys
    static func hkdf(_ ikm: Data, salt: Data, info: String, _ n: Int) -> Data {
        let k = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: Data(info.utf8), outputByteCount: n)
        return k.withUnsafeBytes { Data($0) }
    }
    static let salt = Data("roundhouse-relay-v1".utf8)
    public static func pairKeys(secret: Data) -> (key: SymmetricKey, topic: String) {
        (SymmetricKey(data: hkdf(secret, salt: salt, info: "pair key", 32)), "rh-" + b64u(hkdf(secret, salt: salt, info: "pair topic", 16)))
    }
    public struct Channel: Equatable, Codable {
        public let key: Data
        public let toPhone: String
        public let toBridge: String
        public let pid: String
    }
    public static func channelKeys(shared: Data, secret: Data) -> Channel {
        let key = hkdf(shared, salt: secret, info: "roundhouse-relay-v1 channel key", 32)
        let sub = { (info: String, n: Int) in hkdf(key, salt: salt, info: info, n) }
        return Channel(key: key, toPhone: "rh-" + b64u(sub("topic to-phone", 16)), toBridge: "rh-" + b64u(sub("topic to-bridge", 16)), pid: b64u(sub("pairing id", 16)))
    }
    public static func pairCode(x: Data, device: Data, approve: Data) -> String {
        let h = sha256(x + device + approve).prefix(4).map { String(format: "%02X", $0) }.joined()
        return String(h.prefix(4)) + "-" + String(h.suffix(4))
    }

    // ---- sealing
    public static func seal(_ key: SymmetricKey, _ dir: Direction, _ plain: Data, nonce: AES.GCM.Nonce = AES.GCM.Nonce()) throws -> String {
        let box = try AES.GCM.seal(plain, using: key, nonce: nonce, authenticating: Data(("rh1|v1|" + dir.rawValue).utf8))
        let body = prefix + b64u(box.combined!)
        guard body.count <= maxBody else { throw Failure.tooLarge }
        return body
    }
    /// The plaintext bytes, or nil (not ours, the other direction, tampered, too big).
    public static func open(_ key: SymmetricKey, _ dir: Direction, _ body: String) -> Data? {
        guard body.hasPrefix(prefix), body.count <= maxBody, let raw = unb64u(String(body.dropFirst(prefix.count))), raw.count >= 30,
              let box = try? AES.GCM.SealedBox(combined: raw) else { return nil }
        return try? AES.GCM.open(box, using: key, authenticating: Data(("rh1|v1|" + dir.rawValue).utf8))
    }

    // ---- what the phone signs
    public static func envSigText(_ dir: Direction, type: String, id: String, t: Int64, bodyJson: String) -> String {
        ["rh1-env", dir.rawValue, type, id, String(t), b64u(sha256(Data(bodyJson.utf8)))].joined(separator: "\n")
    }
    public static func answerSigText(pid: String, ask: String, decision: String, ph: String, t: Int64, n: String) -> String {
        ["rh1-answer", "v1", pid, ask, decision, ph, String(t), n].joined(separator: "\n")
    }
    public static func pairSigText(id: String, t: Int64, x: String, device: String, approve: String, name: String) -> String {
        ["rh1-pair", id, String(t), x, device, approve, name].joined(separator: "\n")
    }
    /// Bridge settings and restart (bridge/phonerelay.mjs adminSigText, to-do #290): signed by the approve key (Face ID).
    public static func adminSigText(pid: String, rid: String, op: String, args: String, t: Int64, n: String) -> String {
        ["rh1-admin", "v1", pid, rid, op, b64u(sha256(Data(args.utf8))), String(t), n].joined(separator: "\n")
    }
    public static func randomId() -> String { var b = [UInt8](repeating: 0, count: 16); _ = SecRandomCopyBytes(kSecRandomDefault, 16, &b); return b64u(Data(b)) }
    public static func nowMs() -> Int64 { Int64(Date().timeIntervalSince1970 * 1000) }
    public static func json(_ o: [String: Any]) -> String { String(data: try! JSONSerialization.data(withJSONObject: o, options: [.sortedKeys]), encoding: .utf8)! }

    /// A phone → bridge envelope: body as exact JSON text, signed by the device key, sealed for the bridge.
    public static func envelope(_ key: SymmetricKey, type: String, body: [String: Any], device: PhoneSigner, t: Int64 = nowMs(), id: String = randomId()) throws -> String {
        let bodyJson = json(body)
        let sig = try device.sign(Data(envSigText(.toBridge, type: type, id: id, t: t, bodyJson: bodyJson).utf8))
        let env: [String: Any] = ["v": 1, "type": type, "id": id, "t": t, "body": [String: Any](), "bodyJson": bodyJson, "sig": b64u(sig)]
        return try seal(key, .toBridge, Data(json(env).utf8))
    }

    // ---- what the bridge sends
    public struct Prompt: Equatable, Identifiable {
        public var id: String { ask }
        public let ask: String
        public let kind: String
        public let tool: String
        public let what: String
        public let command: String
        public let reason: String
        public let repo: String
        public let worker: String
        public let expiresAt: Int64
        public let allowable: Bool
        /// sha256 of the exact plaintext the phone opened: the answer names it, so it can only be for this text.
        public let ph: String
    }
    /// One piece of the bridge's answer to an rpc (bridge/phonerelay.mjs rpcReplies): `n` pieces of raw-deflated,
    /// base64url data, or one piece saying `same` (the phone's etag matched: its copy is current).
    public struct RpcPart: Equatable {
        public let rid: String
        public let i: Int
        public let n: Int
        public let status: Int
        public let type: String
        public let etag: String
        public let same: Bool
        public let data: String
        /// A long answer's (more than `rpcMaxParts` pieces) whole size and sha256 (base64url), on every piece; nil otherwise.
        public let size: Int?
        public let sha: String?
        /// The bridge's relay protocol (bridge/phonerelay.mjs PROTOCOL), on every piece; nil from a bridge older than #333.
        public let pv: Int?
        public init(rid: String, i: Int, n: Int, status: Int, type: String, etag: String, same: Bool, data: String, size: Int? = nil, sha: String? = nil, pv: Int? = nil) {
            self.rid = rid; self.i = i; self.n = n; self.status = status; self.type = type; self.etag = etag; self.same = same; self.data = data
            self.size = size; self.sha = sha; self.pv = pv
        }
    }
    /// This app's relay protocol (bridge/phonerelay.mjs PROTOCOL and its history), sent as `pv` on every board call: the
    /// bridge answers each call with what this version reads (to-do #333), or 426 "update-app" when it no longer speaks it.
    public static let protocolVersion = 2
    /// The answer the board gets when the bridge is newer than this app: words for the board, never "not answering".
    public static let updateAppBody = Data(#"{"error":{"message":"Update the app: the bridge on the Mac is newer and speaks a relay protocol this app does not","code":"update-app"}}"#.utf8)
    /// The bridge's RPC_MAX_CHUNKS (any answer) and RPC_LONG_CHUNKS (a picture's answer, to-do #321: GET /v1/shots/… or
    /// /v1/images/…). A long answer's pieces carry its size and sha256, checked after joining.
    public static let rpcMaxParts = 96
    public static let rpcLongMaxParts = 240
    /// closed: the card's ask, how it ended (allowed, denied, expired, gone) and who answered it ("iPhone", "the Mac";
    /// "" from an older bridge): every paired device gets each card, and the first answer wins (to-do #341).
    /// rpcTooNew: a piece of an answer this app cannot read, from a bridge whose protocol is newer (its call is answered
    /// "Update the app" at once instead of timing out as "not answering").
    public enum Incoming: Equatable { case prompt(Prompt), closed(String, status: String, by: String), paired(code: String, pid: String), rpcReply(RpcPart), rpcTooNew(String), changed([String]), other(String) }
    public static func read(_ key: SymmetricKey, _ body: String) -> Incoming? {
        guard let plain = open(key, .toPhone, body),
              let o = try? JSONSerialization.jsonObject(with: plain) as? [String: Any], (o["v"] as? Int) == 1,
              let type = o["type"] as? String, let b = o["body"] as? [String: Any] else { return nil }
        let s = { (k: String) in (b[k] as? String) ?? "" }
        switch type {
        case "prompt":
            guard !s("ask").isEmpty, let exp = (b["expiresAt"] as? NSNumber)?.int64Value else { return nil }
            return .prompt(Prompt(ask: s("ask"), kind: s("kind"), tool: s("tool"), what: s("what"), command: s("command"), reason: s("reason"),
                                  repo: s("repo"), worker: s("worker"), expiresAt: exp, allowable: (b["allowable"] as? Bool) == true, ph: b64u(sha256(plain))))
        case "closed": return .closed(s("ask"), status: s("status"), by: shown(s("by")))
        case "changed":
            // the bridge's push (bridge/phonerelay.mjs changeWatch): the board paths whose answers moved
            guard let paths = b["paths"] as? [String], paths.count <= 16 else { return nil }
            // "*": the bridge started again and watches nothing yet: every copy is old, and the phone watches again
            return .changed(paths.filter { ($0.hasPrefix("/v1/") && $0.count <= 64) || $0 == "*" })
        case "paired": return .paired(code: s("code"), pid: s("pid"))
        case "rpc-reply":
            let pv = (b["pv"] as? NSNumber)?.intValue
            let tooNew: Incoming? = !s("rid").isEmpty && (pv ?? 0) > protocolVersion ? .rpcTooNew(s("rid")) : nil
            guard let i = (b["i"] as? NSNumber)?.intValue, let n = (b["n"] as? NSNumber)?.intValue, let st = (b["status"] as? NSNumber)?.intValue,
                  !s("rid").isEmpty, n >= 1, n <= rpcLongMaxParts, i >= 0, i < n else { return tooNew }
            let same = (b["same"] as? Bool) == true
            guard same || s("z") == "deflate-raw" else { return tooNew }
            let size = (b["size"] as? NSNumber)?.intValue, sha = b["sha"] as? String
            if n > rpcMaxParts { guard let size, size >= 0, let sha, sha.count == 43 else { return tooNew } }
            return .rpcReply(RpcPart(rid: s("rid"), i: i, n: n, status: st, type: s("type"), etag: s("etag"), same: same, data: s("data"), size: size, sha: sha, pv: pv))
        default: return .other(type)
        }
    }
    /// The bytes of an rpc answer from all its pieces (any order); nil when a piece is missing, the pieces disagree, the
    /// data is bad, or a long answer is not the size and sha256 its pieces name.
    public static func rpcJoin(_ parts: [RpcPart]) -> Data? {
        guard let first = parts.first, parts.count == first.n, Set(parts.map(\.i)) == Set(0..<first.n),
              parts.allSatisfy({ $0.n == first.n && $0.size == first.size && $0.sha == first.sha }) else { return nil }
        if first.n > rpcMaxParts, first.size == nil || first.sha == nil { return nil }
        guard let z = unb64u(parts.sorted { $0.i < $1.i }.map(\.data).joined()) else { return nil }
        let out: Data
        if z.isEmpty || z == Data([0x03, 0x00]) { out = Data() }   // an empty answer, deflated
        else { guard let d = inflateRaw(z) else { return nil }; out = d }
        if let size = first.size, let sha = first.sha { guard out.count == size, b64u(sha256(out)) == sha else { return nil } }
        return out
    }
    // ---- a long request (bridge/phonerelay.mjs rpcCheck, rpcAssembler, rpcSplit): a body too big for one envelope (a
    // picture, a long message) goes as a head {parts, size, sha, type} on the rpc, then `parts` rpc-part envelopes
    // {rid, i, data}: the body's bytes, base64url, cut into rpcPartChunk characters (each relay message stays under 4 KB).
    /// The bridge's RPC_PART_CHUNK, and the most of a body that goes inline (its RPC_BODY_MAX is 2500 bytes).
    public static let rpcPartChunk = 2400
    public static let rpcInlineMax = 2400
    /// The bridge's RPC_UPLOAD_MAX: the most a picture may be through the relay (BoardRelay shrinks a bigger one).
    public static let rpcUploadMax = 1024 * 1024
    public static func rpcPartsFor(_ size: Int) -> Int { max(1, (((size * 4) + 2) / 3 + rpcPartChunk - 1) / rpcPartChunk) }
    /// The head's fields and the pieces' bodies for one long request.
    public static func rpcSplit(rid: String, data: Data, type: String) -> (head: [String: Any], pieces: [[String: Any]]) {
        let all = Array(b64u(data).utf8), n = rpcPartsFor(data.count)
        let pieces: [[String: Any]] = (0..<n).map { i in
            let lo = i * rpcPartChunk, hi = min(all.count, lo + rpcPartChunk)
            return ["rid": rid, "i": i, "data": String(decoding: all[lo..<hi], as: UTF8.self)]
        }
        return (["parts": n, "size": data.count, "sha": b64u(sha256(data)), "type": type], pieces)
    }

    /// Raw DEFLATE (RFC 1951), as node's zlib.deflateRawSync writes it: Apple's `.zlib` algorithm is exactly that.
    static func inflateRaw(_ z: Data) -> Data? {
        #if canImport(Darwin)
        guard let d = try? (z as NSData).decompressed(using: .zlib) as Data, d.count <= 4 * 1024 * 1024 else { return nil }   // the bridge's RPC_RESPONSE_MAX
        return d
        #else
        return nil
        #endif
    }

    /// Text from the Mac shown safely: control and bidi characters become visible escapes.
    public static func shown(_ s: String) -> String {
        String(s.unicodeScalars.map { u -> String in
            if u == "\n" { return "\n" }
            if u.properties.generalCategory == .control || u.properties.generalCategory == .format || (0x202A...0x202E).contains(u.value) || (0x2066...0x2069).contains(u.value) {
                return String(format: "\\u{%04X}", u.value)
            }
            return String(u)
        }.joined())
    }

    /// An admin body (bridge settings or restart), signed by the approve key (on a real phone: Face ID now). `args` is the
    /// exact JSON text the bridge hashes.
    public static func adminBody(pid: String, rid: String, op: String, args: String, approve: PhoneSigner, t: Int64 = nowMs(), n: String = randomId()) throws -> [String: Any] {
        let sig = try approve.sign(Data(adminSigText(pid: pid, rid: rid, op: op, args: args, t: t, n: n).utf8))
        return ["rid": rid, "op": op, "args": args, "t": t, "n": n, "asig": b64u(sig)]
    }

    /// The answer's body, signed by the approve key (on a real phone: Face ID now).
    public static func answerBody(pid: String, prompt: Prompt, allow: Bool, approve: PhoneSigner, t: Int64 = nowMs(), n: String = randomId()) throws -> [String: Any] {
        let decision = allow ? "allow" : "deny"
        let sig = try approve.sign(Data(answerSigText(pid: pid, ask: prompt.ask, decision: decision, ph: prompt.ph, t: t, n: n).utf8))
        return ["ask": prompt.ask, "decision": decision, "ph": prompt.ph, "t": t, "n": n, "asig": b64u(sig)]
    }
}

/// A P-256 signing key: the Secure Enclave's in the app, a software key in tests. Signatures are raw r|s (64 bytes).
public protocol PhoneSigner {
    var publicKeyX963: Data { get }
    func sign(_ data: Data) throws -> Data
}
public struct SoftwareSigner: PhoneSigner {
    public let key: P256.Signing.PrivateKey
    public init(_ key: P256.Signing.PrivateKey = .init()) { self.key = key }
    public var publicKeyX963: Data { key.publicKey.x963Representation }
    public func sign(_ data: Data) throws -> Data { try key.signature(for: data).rawRepresentation }
}
/// A Secure Enclave key; `dataRepresentation` is a blob only this device's enclave can use. `biometry`: every signature
/// needs Face ID / Touch ID of the faces enrolled now (no passcode fallback; a new enrolment voids the key).
public struct EnclaveSigner: PhoneSigner {
    public let key: SecureEnclave.P256.Signing.PrivateKey
    public static func make(biometry: Bool) throws -> EnclaveSigner {
        guard SecureEnclave.isAvailable else { throw PhoneRelay.Failure.noSecureEnclave }
        var flags: SecAccessControlCreateFlags = [.privateKeyUsage]
        if biometry { flags.insert(.biometryCurrentSet) }
        guard let ac = SecAccessControlCreateWithFlags(nil, kSecAttrAccessibleWhenUnlockedThisDeviceOnly, flags, nil) else { throw PhoneRelay.Failure.signing }
        return EnclaveSigner(key: try SecureEnclave.P256.Signing.PrivateKey(accessControl: ac))
    }
    public static func load(_ blob: Data) throws -> EnclaveSigner { EnclaveSigner(key: try SecureEnclave.P256.Signing.PrivateKey(dataRepresentation: blob)) }
    public var publicKeyX963: Data { key.publicKey.x963Representation }
    public func sign(_ data: Data) throws -> Data { try key.signature(for: data).rawRepresentation }
}

/// What the phone needs from a relay (PhoneRelayClient; a fake in tests).
public protocol RelayTransport {
    func post(_ topic: String, _ body: String) async throws
    func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)]
    /// A held-open listener on a topic (the Roundhouse relay's GET /<topic>/ws): the kept messages after `since`, then
    /// each new one, to `onMessage(id, body)`; `onClose` once when it ends. nil: this relay has none (ntfy.sh), so poll.
    func listen(_ topic: String, since: String, onMessage: @escaping @Sendable (String, String) -> Void, onClose: @escaping @Sendable () -> Void) -> RelayListener?
}
public extension RelayTransport {
    func listen(_ topic: String, since: String, onMessage: @escaping @Sendable (String, String) -> Void, onClose: @escaping @Sendable () -> Void) -> RelayListener? { nil }
}
public protocol RelayListener: AnyObject {
    func cancel()
    /// Ping now (the network changed, the app came back to the front): a socket that does not answer within the
    /// heartbeat's pongWait is closed (onClose), so the caller opens a new one. Fakes need not.
    func probe()
}
public extension RelayListener { func probe() {} }

/// A held-open listener's heartbeat (to-do #402). A WebSocket can die without a word: Wi-Fi to cellular, the phone
/// asleep, the relay dropping it. Nothing then arrives, not even a close, and a listener that only reads waits forever.
/// So it says "ping" every `pingEvery` (Cloudflare answers "pong" itself, without waking the topic: free), and a socket that
/// heard nothing, neither a pong nor a message, `pongWait` after a ping is dead.
public struct RelayHeartbeat: Equatable, Sendable {
    public enum Step: Equatable, Sendable { case wait, ping, dead }
    public var pingEvery: TimeInterval
    public var pongWait: TimeInterval
    public private(set) var pingAt: Date
    public private(set) var heardAt: Date
    public init(now: Date, pingEvery: TimeInterval = 20, pongWait: TimeInterval = 8) {
        self.pingEvery = pingEvery; self.pongWait = pongWait; pingAt = now; heardAt = now
    }
    /// Anything came on the socket (a pong or a message).
    public mutating func heard(_ now: Date) { heardAt = max(heardAt, now) }
    /// What to do now; `.ping` marks the ping as sent.
    public mutating func step(_ now: Date) -> Step {
        if pingAt > heardAt, now.timeIntervalSince(pingAt) >= pongWait { return .dead }
        if now.timeIntervalSince(pingAt) >= pingEvery { pingAt = now; return .ping }
        return .wait
    }
    /// A ping now, whatever the time since the last (a network change).
    public mutating func probe(_ now: Date) -> Step {
        if pingAt > heardAt { return now.timeIntervalSince(pingAt) >= pongWait ? .dead : .wait }   // one is already out
        pingAt = max(now, heardAt.addingTimeInterval(0.001)); return .ping
    }
}

/// The relay's HTTP side (ntfy's API): POST /<topic> with the text body, GET /<topic>/json?poll=1&since=… as NDJSON.
public struct PhoneRelayClient: RelayTransport {
    public let base: String
    public let session: URLSession
    public init(base: String, session: URLSession = PrivateWeb.session) { self.base = base; self.session = session }
    public func post(_ topic: String, _ body: String) async throws {
        var r = URLRequest(url: URL(string: base + "/" + topic)!, timeoutInterval: 8)
        r.httpMethod = "POST"; r.httpBody = Data(body.utf8)
        r.setValue("text/plain", forHTTPHeaderField: "Content-Type"); r.setValue("no", forHTTPHeaderField: "Firebase")
        let (_, resp) = try await session.data(for: r)
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else { throw PhoneRelay.Failure.relay(code) }
    }
    /// Messages after `since` (a relay id or unix seconds), oldest first: (id, body).
    public func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] {
        let q = since.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? since
        let (d, resp) = try await session.data(for: URLRequest(url: URL(string: base + "/" + topic + "/json?poll=1&since=" + q)!, timeoutInterval: 10))
        let code = (resp as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(code) else { throw PhoneRelay.Failure.relay(code) }
        return Self.parse(d.prefix(256 * 1024))
    }
    /// A WebSocket on the Roundhouse relay (never ntfy.sh: there the phone polls, as before). Its heartbeat
    /// (RelayHeartbeat) pings every 20 s (the relay answers without waking: Cloudflare closes a silent socket after
    /// about 100 s) and closes a socket that stopped answering.
    public func listen(_ topic: String, since: String, onMessage: @escaping @Sendable (String, String) -> Void, onClose: @escaping @Sendable () -> Void) -> RelayListener? {
        guard base != "https://ntfy.sh", var c = URLComponents(string: base + "/" + topic + "/ws") else { return nil }
        c.scheme = c.scheme == "https" ? "wss" : "ws"
        c.queryItems = [URLQueryItem(name: "since", value: since)]
        guard let url = c.url else { return nil }
        let l = SocketListener(task: session.webSocketTask(with: url), onMessage: onMessage, onClose: onClose)
        l.start()
        return l
    }
    static func parse(_ d: Data) -> [(id: String, message: String)] {
        String(decoding: d, as: UTF8.self).split(separator: "\n").prefix(200).compactMap { line in
            guard let o = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any], (o["event"] as? String) == "message",
                  let id = o["id"] as? String, let m = o["message"] as? String else { return nil }
            return (id, m)
        }
    }
}

/// One URLSessionWebSocketTask: reads until it fails or its heartbeat finds it dead, then calls onClose once.
final class SocketListener: RelayListener, @unchecked Sendable {
    let task: URLSessionWebSocketTask
    let onMessage: @Sendable (String, String) -> Void
    let onClose: @Sendable () -> Void
    private let lock = NSLock()
    private var ended = false
    private var pinger: Task<Void, Never>?
    private var beat = RelayHeartbeat(now: Date())
    init(task: URLSessionWebSocketTask, onMessage: @escaping @Sendable (String, String) -> Void, onClose: @escaping @Sendable () -> Void) {
        self.task = task; self.onMessage = onMessage; self.onClose = onClose
    }
    func start() {
        task.resume()
        receive()
        pinger = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard let self, !self.isEnded else { return }
                self.act(self.locked { $0.step(Date()) })
            }
        }
    }
    func probe() { act(locked { $0.probe(Date()) }) }
    private func locked(_ f: (inout RelayHeartbeat) -> RelayHeartbeat.Step) -> RelayHeartbeat.Step { lock.lock(); defer { lock.unlock() }; return f(&beat) }
    private func act(_ s: RelayHeartbeat.Step) {
        switch s {
        case .wait: break
        case .ping: task.send(.string("ping")) { _ in }
        case .dead: end()
        }
    }
    private var isEnded: Bool { lock.lock(); defer { lock.unlock() }; return ended }
    private func end() {
        lock.lock(); let was = ended; ended = true; lock.unlock()
        guard !was else { return }
        pinger?.cancel()
        task.cancel(with: .normalClosure, reason: nil)
        onClose()
    }
    private func receive() {
        task.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure: self.end()
            case .success(let m):
                self.lock.lock(); self.beat.heard(Date()); self.lock.unlock()
                if case .string(let text) = m, text.utf8.count <= 16384,
                   let o = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any], (o["event"] as? String) == "message",
                   let id = o["id"] as? String, let body = o["message"] as? String { self.onMessage(id, body) }
                if !self.isEnded { self.receive() }
            }
        }
    }
    func cancel() {
        lock.lock(); let was = ended; ended = true; lock.unlock()
        guard !was else { return }
        pinger?.cancel()
        task.cancel(with: .normalClosure, reason: nil)
    }
}
