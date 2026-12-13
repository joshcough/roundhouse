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
            guard let s = paired else { return }
            let key = SymmetricKey(data: s.channel.key)
            for m in try await transport(s.relay).poll(s.channel.toPhone, since: cursor ?? String(Int(now().timeIntervalSince1970) - 600)) {
                cursor = m.id
                switch PhoneRelay.read(key, m.message) {
                case .prompt(let pr)?: if !closed.contains(pr.ask) && !prompts.contains(where: { $0.ask == pr.ask }) { prompts.append(pr) }
                case .closed(let ask)?: closed.insert(ask); prompts.removeAll { $0.ask == ask }
                default: break
                }
            }
            dropExpired()
            note = ""
        } catch { note = "The relay did not answer: prompts stay on the Mac." }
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

    public func forget() { store.clear(); paired = nil; pending = nil; pairingCode = nil; prompts = []; cursor = nil }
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
