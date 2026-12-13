import Foundation
import CryptoKit
import Security

/// The phone's end of the phone relay (PhoneRelay; docs/phone-approvals.md): pairing from the board's QR code, the open
/// prompts, Allow / Deny. Stores the pairing in the Keychain (this device only, after first unlock never: when unlocked).
@MainActor
public final class PhoneLink: ObservableObject {
    public struct Stored: Codable, Equatable {
        public let relay: String
        public let channel: PhoneRelay.Channel
        public let code: String
        public let deviceKey: Data   // the Secure Enclave blob (a software key's raw bytes in tests)
        public let approveKey: Data
        public let pairedAt: Date
    }
    struct Pending { let payload: PhoneRelay.Payload; let pair: (key: SymmetricKey, topic: String); let stored: Stored; var cursor: String }

    @Published public private(set) var paired: Stored?
    @Published public private(set) var prompts: [PhoneRelay.Prompt] = []
    @Published public private(set) var pairingCode: String?   // shown while the Mac waits for it to be typed
    @Published public var note: String = ""

    let store: PhoneLinkStore
    let makeSigner: (_ biometry: Bool) throws -> (PhoneSigner, Data)
    let loadSigner: (Data) throws -> PhoneSigner
    let transport: (String) -> RelayTransport
    let now: () -> Date
    var pending: Pending?
    var cursor: String?
    var closed = Set<String>()
    /// The board's calls waiting for the bridge's answer (rpc), by rid; the pieces that came so far.
    struct RpcWait { let cont: CheckedContinuation<RpcAnswer, Error>; let path: String; let deadline: Date; var parts: [Int: PhoneRelay.RpcPart] = [:] }
    var rpcWaiting: [String: RpcWait] = [:]
    /// The last answer to each read (GET path), and its etag: the bridge answers "same" when it has not changed.
    var rpcCache: [String: (etag: String, answer: RpcAnswer)] = [:]
    var pumping = false
    var polling = false
    var deviceSigner: PhoneSigner?
    /// How long a board call waits for its answer, and how often the phone's topic is read meanwhile.
    public var rpcTimeout: TimeInterval = 25
    public var rpcPollEvery: TimeInterval = 0.6

    /// An answer from the bridge to one board call through the relay.
    public struct RpcAnswer: Equatable, Sendable {
        public let status: Int
        public let type: String
        public let body: Data
        public init(status: Int, type: String, body: Data) { self.status = status; self.type = type; self.body = body }
    }

    public init(store: PhoneLinkStore = KeychainPhoneLinkStore(),
                makeSigner: @escaping (Bool) throws -> (PhoneSigner, Data) = { b in let s = try EnclaveSigner.make(biometry: b); return (s, s.key.dataRepresentation) },
                loadSigner: @escaping (Data) throws -> PhoneSigner = { try EnclaveSigner.load($0) },
                transport: @escaping (String) -> RelayTransport = { PhoneRelayClient(base: $0) },
                now: @escaping () -> Date = Date.init) {
        self.store = store; self.makeSigner = makeSigner; self.loadSigner = loadSigner; self.transport = transport; self.now = now
        paired = store.load()
    }

    /// Scanned: make the keys, send the pairing message, and show the code he must type at the Mac. The pairing is
    /// stored only when the bridge answers "paired" with this code (refresh()).
    @discardableResult
    public func pair(scanned: String, name: String) async throws -> String {
        cancelPairing()   // a new scan starts over: a failed one leaves the Scan button, never an old code (msg #462)
        let p = try PhoneRelay.parsePayload(scanned)
        let x = Curve25519.KeyAgreement.PrivateKey()
        let shared = try x.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: p.bridgeKey)).withUnsafeBytes { Data($0) }
        let (device, deviceBlob) = try makeSigner(false), (approve, approveBlob) = try makeSigner(true)
        let pk = PhoneRelay.pairKeys(secret: p.secret)
        let xs = PhoneRelay.b64u(x.publicKey.rawRepresentation), ds = PhoneRelay.b64u(device.publicKeyX963), aps = PhoneRelay.b64u(approve.publicKeyX963)
        let nm = String(name.unicodeScalars.filter { $0.isASCII && $0.value >= 0x20 && $0.value < 0x7f }.map(Character.init).prefix(32))
        let id = PhoneRelay.randomId(), t = PhoneRelay.nowMs()
        let asig = try approve.sign(Data(PhoneRelay.pairSigText(id: id, t: t, x: xs, device: ds, approve: aps, name: nm).utf8))
        let body: [String: Any] = ["x": xs, "device": ds, "approve": aps, "name": nm, "asig": PhoneRelay.b64u(asig)]
        let since = String(Int(now().timeIntervalSince1970) - 5)
        try await transport(p.relay).post(pk.topic, try PhoneRelay.envelope(pk.key, type: "pair", body: body, device: device, t: t, id: id))
        let code = PhoneRelay.pairCode(x: x.publicKey.rawRepresentation, device: device.publicKeyX963, approve: approve.publicKeyX963)
        let stored = Stored(relay: p.relay, channel: PhoneRelay.channelKeys(shared: shared, secret: p.secret), code: code, deviceKey: deviceBlob, approveKey: approveBlob, pairedAt: now())
        pending = Pending(payload: p, pair: pk, stored: stored, cursor: since)
        pairingCode = code
        return code
    }

    /// One poll: the pairing answer while pairing, else the prompts. Errors become `note` (the list stays as it was).
    public func refresh() async {
        do {
            if var p = pending {
                for m in try await transport(p.stored.relay).poll(p.pair.topic, since: p.cursor) {
                    p.cursor = m.id
                    if case .paired(let code, let pid)? = PhoneRelay.read(p.pair.key, m.message), code == p.stored.code, pid == p.stored.channel.pid {
                        try store.save(p.stored); paired = p.stored; pending = nil; pairingCode = nil; cursor = nil; note = ""
                        return
                    }
                }
                pending = p
                return
            }
            try await pollChannel()
            dropExpired()
            note = ""
        } catch { note = "The relay did not answer: prompts stay on the Mac." }
    }

    /// One read of the phone's topic: prompts, closed cards and the board's answers. One read at a time (the cursor is shared).
    func pollChannel() async throws {
        guard let s = paired, !polling else { return }
        polling = true
        defer { polling = false }
        let key = SymmetricKey(data: s.channel.key)
        for m in try await transport(s.relay).poll(s.channel.toPhone, since: cursor ?? String(Int(now().timeIntervalSince1970) - 600)) {
            cursor = m.id
            switch PhoneRelay.read(key, m.message) {
            case .prompt(let pr)?: if !closed.contains(pr.ask) && !prompts.contains(where: { $0.ask == pr.ask }) { prompts.append(pr) }
            case .closed(let ask)?: closed.insert(ask); prompts.removeAll { $0.ask == ask }
            case .rpcReply(let part)?: rpcPart(part)
            default: break
            }
        }
    }

    // MARK: the app's board over the relay (rpc; bridge/phonerelay.mjs rpcCheck)

    /// One board call through the relay: signed by the device key (no Face ID: the bridge never takes a decision this way),
    /// answered in pieces on the phone's topic. A read sends the etag of the copy it holds; "same" answers that copy. A
    /// body too long for one message (a long chat message) goes in pieces (`rpc(…, bytes:type:)`).
    public func rpc(method: String, path: String, app: String, body: String?) async throws -> RpcAnswer {
        if let body, body.utf8.count > PhoneRelay.rpcInlineMax {
            return try await rpc(method: method, path: path, app: app, bytes: Data(body.utf8), type: "application/json")
        }
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        if deviceSigner == nil { deviceSigner = try loadSigner(s.deviceKey) }
        let rid = PhoneRelay.randomId()
        var b: [String: Any] = ["rid": rid, "method": method, "path": path, "app": app]
        if let body { b["body"] = body }
        if method == "GET", let c = rpcCache[path] { b["etag"] = c.etag }
        let env = try PhoneRelay.envelope(SymmetricKey(data: s.channel.key), type: "rpc", body: b, device: deviceSigner!)
        try await transport(s.relay).post(s.channel.toBridge, env)
        return try await reply(rid, path: method == "GET" ? path : "")
    }

    /// A long request (a picture, a long message; bridge/phonerelay.mjs rpcAssembler): the call with the body's size,
    /// sha256 and type, then the body in pieces under 3 KB, each its own envelope signed by the device key, one after
    /// another (a relay that says "slow down" is waited out). The bridge runs it once every piece has come.
    public func rpc(method: String, path: String, app: String, bytes: Data, type: String) async throws -> RpcAnswer {
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        if deviceSigner == nil { deviceSigner = try loadSigner(s.deviceKey) }
        let rid = PhoneRelay.randomId(), split = PhoneRelay.rpcSplit(rid: rid, data: bytes, type: type)
        var b: [String: Any] = ["rid": rid, "method": method, "path": path, "app": app]
        b.merge(split.head) { _, new in new }
        let key = SymmetricKey(data: s.channel.key), relay = transport(s.relay)
        try await postPatiently(relay, s.channel.toBridge, try PhoneRelay.envelope(key, type: "rpc", body: b, device: deviceSigner!))
        for p in split.pieces {
            guard paired != nil else { throw PhoneRelay.Failure.notPaired }   // forgotten meanwhile
            try await postPatiently(relay, s.channel.toBridge, try PhoneRelay.envelope(key, type: "rpc-part", body: p, device: deviceSigner!))
        }
        return try await reply(rid, path: "")
    }

    /// How long a "slow down" (429) from the relay is waited out before the same message is sent again, and how often.
    public var relayBusyWait: TimeInterval = 1.5
    public var relayBusyTries = 8
    func postPatiently(_ relay: RelayTransport, _ topic: String, _ body: String) async throws {
        var tries = 0
        while true {
            do { return try await relay.post(topic, body) } catch PhoneRelay.Failure.relay(429) where tries + 1 < relayBusyTries {
                tries += 1
                try await Task.sleep(nanoseconds: UInt64(relayBusyWait * 1_000_000_000))
            }
        }
    }

    /// Waits for the bridge's answer to `rid` (pump reads the phone's topic meanwhile).
    func reply(_ rid: String, path: String) async throws -> RpcAnswer {
        try await withCheckedThrowingContinuation { cont in
            rpcWaiting[rid] = RpcWait(cont: cont, path: path, deadline: now().addingTimeInterval(rpcTimeout))
            pump()
        }
    }

    /// Change the bridge's settings or restart it (to-do #290; bridge/phonerelay.mjs adminCheck): signed by the approve key,
    /// so Face ID asks first, never the device key alone. op "settings" with the change ({key: value | NSNull}), or
    /// "restart" with no args. The bridge answers on the phone's topic like a board call, and only then applies a relay
    /// change (at its restart) or restarts, so the answer always arrives.
    public func admin(op: String, args: [String: Any] = [:]) async throws -> RpcAnswer {
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        if deviceSigner == nil { deviceSigner = try loadSigner(s.deviceKey) }
        let rid = PhoneRelay.randomId()
        let body = try PhoneRelay.adminBody(pid: s.channel.pid, rid: rid, op: op, args: PhoneRelay.json(args), approve: try loadSigner(s.approveKey))
        let env = try PhoneRelay.envelope(SymmetricKey(data: s.channel.key), type: "admin", body: body, device: deviceSigner!)
        try await transport(s.relay).post(s.channel.toBridge, env)
        return try await withCheckedThrowingContinuation { cont in
            rpcWaiting[rid] = RpcWait(cont: cont, path: "", deadline: now().addingTimeInterval(rpcTimeout))
            pump()
        }
    }

    /// Reads the phone's topic often while a board call waits, and stops when none does.
    func pump() {
        guard !pumping else { return }
        pumping = true
        Task { @MainActor in
            defer { pumping = false }
            while !rpcWaiting.isEmpty {
                try? await pollChannel()
                for (rid, w) in rpcWaiting where now() > w.deadline { rpcWaiting[rid] = nil; w.cont.resume(throwing: PhoneRelay.Failure.timedOut) }
                if rpcWaiting.isEmpty { break }
                try? await Task.sleep(nanoseconds: UInt64(rpcPollEvery * 1_000_000_000))
            }
        }
    }

    func rpcPart(_ p: PhoneRelay.RpcPart) {
        guard var w = rpcWaiting[p.rid] else { return }
        w.parts[p.i] = p
        guard w.parts.count >= p.n else { rpcWaiting[p.rid] = w; return }
        rpcWaiting[p.rid] = nil
        if p.same {
            if let c = rpcCache[w.path], c.etag == p.etag { return w.cont.resume(returning: c.answer) }
            return w.cont.resume(throwing: PhoneRelay.Failure.badReply)
        }
        guard let data = PhoneRelay.rpcJoin(Array(w.parts.values)) else { return w.cont.resume(throwing: PhoneRelay.Failure.badReply) }
        let a = RpcAnswer(status: p.status, type: p.type, body: data)
        // the board's JSON reads only (never a picture), at most 32 paths
        if !w.path.isEmpty, p.status == 200, !p.etag.isEmpty, !w.path.hasPrefix("/v1/images/"), !w.path.hasPrefix("/v1/shots/") {
            if rpcCache[w.path] == nil, rpcCache.count >= 32 { rpcCache.removeAll() }
            rpcCache[w.path] = (p.etag, a)
        }
        w.cont.resume(returning: a)
    }
    func dropExpired() { let ms = Int64(now().timeIntervalSince1970 * 1000); prompts.removeAll { $0.expiresAt < ms } }

    /// His Allow or Deny (the approve key asks for Face ID here). An Allow of a prompt the phone could not show in full is refused.
    public func answer(_ prompt: PhoneRelay.Prompt, allow: Bool) async throws {
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        guard !allow || prompt.allowable else { throw PhoneRelay.Failure.signing }
        let body = try PhoneRelay.answerBody(pid: s.channel.pid, prompt: prompt, allow: allow, approve: try loadSigner(s.approveKey))
        let env = try PhoneRelay.envelope(SymmetricKey(data: s.channel.key), type: "answer", body: body, device: try loadSigner(s.deviceKey))
        try await transport(s.relay).post(s.channel.toBridge, env)
        closed.insert(prompt.ask); prompts.removeAll { $0.ask == prompt.ask }
    }

    /// Gives up on a pairing the Mac has not confirmed: nothing was stored, so the sheet shows "Scan" again.
    public func cancelPairing() { pending = nil; pairingCode = nil }

    /// A profile switch (BridgeProfiles, to-do #307): this pairing, or none, becomes the live one. Everything the old one
    /// held (prompts, cursor, cached reads, a pairing under way, calls waiting) goes; nothing is sent to either bridge.
    public func adopt(_ s: Stored?) throws {
        forget()
        guard let s else { return }
        try store.save(s); paired = s
    }

    public func forget() {
        store.clear(); paired = nil; pending = nil; pairingCode = nil; prompts = []; cursor = nil; rpcCache = [:]; deviceSigner = nil
        for (_, w) in rpcWaiting { w.cont.resume(throwing: PhoneRelay.Failure.notPaired) }
        rpcWaiting = [:]
    }
}

public protocol PhoneLinkStore {
    func load() -> PhoneLink.Stored?
    func save(_ s: PhoneLink.Stored) throws
    func clear()
}
/// The pairing in the Keychain: this device only, readable while unlocked, never in a backup.
public struct KeychainPhoneLinkStore: PhoneLinkStore {
    let service = "roundhouse.phone-relay", account = "pairing"
    public init() {}
    var query: [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account] }
    public func load() -> PhoneLink.Stored? {
        var q = query; q[kSecReturnData as String] = true
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return try? JSONDecoder().decode(PhoneLink.Stored.self, from: d)
    }
    public func save(_ s: PhoneLink.Stored) throws {
        clear()
        var q = query; q[kSecValueData as String] = try JSONEncoder().encode(s); q[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        guard SecItemAdd(q as CFDictionary, nil) == errSecSuccess else { throw PhoneRelay.Failure.signing }
    }
    public func clear() { SecItemDelete(query as CFDictionary) }
}
