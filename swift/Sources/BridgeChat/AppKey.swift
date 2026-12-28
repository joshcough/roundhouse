import Accounts
import CryptoKit
import Foundation
import Security

/// Where a paired app keeps the key a bridge gave it (bridge/actor.mjs), under each address that was shown to be that
/// bridge, and under the bridge's own id ("mac:<id>") when the key came over its relay.
public protocol AppKeyStore: AnyObject, Sendable {
    /// nil: never paired. A key that is there and cannot be read now throws.
    func key(for bridge: String) throws -> String?
    func set(_ key: String?, for bridge: String)
    /// Everything a key is kept under. Throws when that cannot be read now.
    func accounts() throws -> [String]
}
public extension AppKeyStore { func accounts() throws -> [String] { [] } }

/// The Keychain (this app's own generic-password items): a program on the Mac cannot read it the way it can read the
/// app's UserDefaults plist.
public final class KeychainAppKeyStore: AppKeyStore, @unchecked Sendable {
    static let service = "BridgeChat.appKey"
    let keychain: Keychain
    public convenience init() { self.init(keychain: SystemKeychain()) }
    init(keychain: Keychain) { self.keychain = keychain }
    private func item(_ bridge: String) -> KeychainItem {
        KeychainItem(service: Self.service, account: bridge, protection: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly, keychain: keychain)
    }
    public func key(for bridge: String) throws -> String? { try item(bridge).read().flatMap { String(data: $0, encoding: .utf8) } }
    public func set(_ key: String?, for bridge: String) {
        if let key, !key.isEmpty { try? item(bridge).write(Data(key.utf8)) } else { item(bridge).remove() }
    }
    public func accounts() throws -> [String] { try KeychainItem.accounts(service: Self.service, keychain: keychain) }
}

/// For tests: kept in memory only.
public final class MemoryAppKeyStore: AppKeyStore, @unchecked Sendable {
    private var keys: [String: String] = [:]
    private let lock = NSLock()
    public init() {}
    public func key(for bridge: String) -> String? { lock.lock(); defer { lock.unlock() }; return keys[bridge] }
    public func set(_ key: String?, for bridge: String) { lock.lock(); defer { lock.unlock() }; keys[bridge] = key }
    public func accounts() -> [String] { lock.lock(); defer { lock.unlock() }; return keys.keys.sorted() }
}

/// "His own tap" on the bridge (answering his question rows, ticking them, marking rows seen, taking notices) needs proof
/// that the request is his: the board's key, or this app's own key. A header naming the app proves nothing (convention
/// audit A5). The app gets its key once, by pairing: POST /v1/app-key, which the bridge grants only after his Allow in
/// its own Mac dialog (--mac-confirm) or, on a tailnet bridge, from the approver's device on the decision listener.
/// Every request then carries `x-nr-app-key` (BridgeClient.request).
///
/// The Mac's address changes (another Wi-Fi, a new lease) and the app follows it by itself, so the key follows too
/// (to-do #3653): an address with no good key is asked to prove that it is the Mac one of the saved keys is for
/// (`proves`), and only then is that key kept for it and sent there.
@MainActor public final class BridgeAppKey {
    public static let shared = BridgeAppKey()
    nonisolated public static let header = "x-nr-app-key"
    nonisolated(unsafe) public static var store: AppKeyStore = KeychainAppKeyStore()

    /// An address as the store keeps it (no trailing slash).
    nonisolated public static func account(_ base: URL) -> String {
        var s = base.absoluteString
        while s.hasSuffix("/") { s.removeLast() }
        return s
    }
    nonisolated public static func key(for base: URL) -> String? { try? store.key(for: account(base)) }

    /// A pairing that failed is not tried again for this long (the bridge also refuses a refused device for 10 minutes).
    static let retryAfter: TimeInterval = 10 * 60
    private var checked: Set<String> = []        // bridges whose key was confirmed good this launch
    private var lastTry: [String: Date] = [:]
    private var busy = false
    private var relayAsked: Set<String> = []     // addresses a key was asked for over the relay, once a launch
    /// The relay of the live profile's pairing; a test sets its own.
    var relay: () -> NativeRelay.Via? = { NativeRelay.shared.pairedVia }
    var clock: () -> Date = { Date() }

    /// What came of asking for the approval, for the person who pressed the button.
    public enum Outcome: String, Sendable { case approved, refused, busy, off, unreachable }

    /// Called on every good status poll (BridgeMonitor, in its own task: a pairing waits on his answer). Asks the bridge
    /// once a launch whether this device's key is good. When it is not: a key saved for this Mac under another address,
    /// then one over the relay this app is paired through, and only then a pairing (a window on the Mac, or the decision
    /// listener when the bridge pairs there).
    public func ensure(_ client: BridgeClient, decideUrl: String?) async {
        let acct = Self.account(client.config.baseURL)
        guard !busy, !checked.contains(acct) else { return }
        if let t = lastTry[acct], clock().timeIntervalSince(t) < Self.retryAfter { return }
        busy = true; defer { busy = false }
        _ = await approve(client, decideUrl: decideUrl, asked: false)
    }

    /// The person pressed Ask for approval: now, whatever was refused before.
    public func ask(_ client: BridgeClient, decideUrl: String?) async -> Outcome {
        guard !busy else { return .busy }
        busy = true; defer { busy = false }
        return await approve(client, decideUrl: decideUrl, asked: true)
    }

    private func approve(_ client: BridgeClient, decideUrl: String?, asked: Bool) async -> Outcome {
        let acct = Self.account(client.config.baseURL)
        do { _ = try Self.store.key(for: acct) } catch { return .unreachable }   // there but not readable now (to-do #3588): no new pairing over it, the next poll looks again
        lastTry[acct] = clock()
        guard let state = try? await client.appKeyState() else { return .unreachable }      // an older bridge (404) or offline: nothing to do
        if state.paired { checked.insert(acct); return .approved }
        switch await carry(to: client) {
        case .carried: checked.insert(acct); return .approved
        case .unreadable: lastTry[acct] = nil; return .unreachable
        case .none: break
        }
        if await overRelay(client) { checked = [acct]; return .approved }   // the new key took the old one's place: every other address is looked at again
        if state.pairing == "off" { return .off }
        let base = (decideUrl?.isEmpty == false && state.pairing.hasPrefix("tailnet")) ? decideUrl : nil
        do {
            Self.store.set(try await client.pair(name: Self.deviceName, via: base, asked: asked), for: acct)
            checked.insert(acct)
            return .approved
        } catch BridgeError.http(let code, _) { return code == 409 || code == 429 ? .busy : .refused } catch { return .unreachable }
    }

    public enum Carry: Sendable { case carried, none, unreadable }
    /// The key of the same Mac under another address (or under its id), kept for this address too once the address has
    /// proved to be that Mac. Also called with an address the app is about to move to, so no tap falls between.
    @discardableResult
    public func carry(to client: BridgeClient) async -> Carry {
        let acct = Self.account(client.config.baseURL)
        var tried = Set<String>()
        do {
            for other in try Self.store.accounts() where other != acct {
                guard let k = try Self.store.key(for: other), tried.insert(k).inserted, await client.proves(k) else { continue }
                Self.store.set(k, for: acct)
                return .carried
            }
        } catch { return .unreadable }
        return .none
    }

    /// The key over the relay this app is already paired through: its signed call is the proof, so nobody is asked at the
    /// Mac. Kept under the Mac's id, and for this address only when the address proves to be that Mac.
    private func overRelay(_ client: BridgeClient) async -> Bool {
        let acct = Self.account(client.config.baseURL)
        guard let via = relay(), relayAsked.insert(acct).inserted else { return false }
        let body = JSONValue.object(["device": .string(BridgeDevice.id), "name": .string(String(Self.deviceName.prefix(60)))]).text
        guard let a = await via(NativeRelayCall(method: "POST", path: "/v1/app-key", body: Data(body.utf8), app: client.config.appId)), a.status == 200,
              let j = JSONValue.parse(String(decoding: a.body, as: UTF8.self)), let key = j["key"]?.string, !key.isEmpty,
              let id = j["bridge"]?.string, !id.isEmpty else { return false }
        Self.store.set(key, for: "mac:" + id)
        guard await client.proves(key) else { return false }
        Self.store.set(key, for: acct)
        return true
    }

    nonisolated static var deviceName: String { ProcessInfo.processInfo.hostName }
}

public struct AppKeyState: Sendable, Equatable { public var paired: Bool; public var pairing: String }

extension BridgeClient {
    /// GET /v1/app-key: is this device's key good on this bridge, and how would it pair.
    public func appKeyState() async throws -> AppKeyState {
        let (status, t) = try await exchange(request("GET", "/v1/app-key", timeout: 8))
        guard status == 200, let j = JSONValue.parse(t) else { throw BridgeError.http(status, Self.message(t)) }
        return AppKeyState(paired: j["paired"]?.bool ?? false, pairing: j["pairing"]?.string ?? "off")
    }

    /// POST /v1/app-key {name}: waits for his answer in the Mac dialog (up to a minute and a bit). `via`: the decision
    /// listener's base URL, when the bridge pairs there. Returns the key.
    public func pair(name: String, via: String? = nil, asked: Bool = false) async throws -> String {
        var o: [String: JSONValue] = ["name": .string(String(name.prefix(60)))]
        if asked { o["asked"] = .bool(true) }   // the person pressed the button: a refusal a moment ago does not count
        let body = JSONValue.object(o).text
        var r = request("POST", "/v1/app-key", body: Data(body.utf8), timeout: 90)
        if var base = via {
            while base.hasSuffix("/") { base.removeLast() }
            guard let u = URL(string: base + "/v1/app-key") else { throw BridgeError.badResponse }
            r.url = u
        }
        let (status, t) = try await exchange(r)
        guard status == 200, let key = JSONValue.parse(t)?["key"]?.string, !key.isEmpty else { throw BridgeError.http(status, Self.message(t)) }
        return key
    }

    /// Is this address the Mac that gave us `key`? The bridge answers with a proof made from what it keeps of that key, our
    /// question and the address we called (bridge/actor.mjs keyProof). The request carries neither the key nor the token,
    /// and an answer fetched from the real Mac by a stranger at this address names another address, so it does not fit.
    func proves(_ key: String) async -> Bool {
        let nonce = PhoneRelay.randomId()
        guard let host = Self.hostHeader(config.baseURL), config.provider == nil else { return false }
        var r = URLRequest(url: url("/v1/app-key/proof?nonce=" + nonce))
        r.setValue(BridgeDevice.id, forHTTPHeaderField: "x-nr-device")
        r.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        r.timeoutInterval = 5
        guard let (status, lines) = try? await transport.send(r), status == 200 else { return false }
        var text = ""
        do { for try await l in lines { text += l; if text.count > 1000 { return false } } } catch { return false }
        guard let proof = JSONValue.parse(text)?["proof"]?.string else { return false }
        return proof == Self.keyProof(key, device: BridgeDevice.id, host: host, nonce: nonce)
    }
    static func keyProof(_ key: String, device: String, host: String, nonce: String) -> String {
        let hash = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        let text = ["roundhouse app key", device, host.lowercased(), nonce].joined(separator: "\n")
        return PhoneRelay.b64u(Data(HMAC<SHA256>.authenticationCode(for: Data(text.utf8), using: SymmetricKey(data: Data(hash.utf8)))))
    }
    /// The Host header a request to this address carries: no port when it is the scheme's own.
    static func hostHeader(_ u: URL) -> String? {
        guard var h = u.host, !h.isEmpty else { return nil }
        if h.contains(":"), !h.hasPrefix("[") { h = "[" + h + "]" }
        guard let p = u.port, p != (u.scheme?.lowercased() == "https" ? 443 : 80) else { return h.lowercased() }
        return h.lowercased() + ":" + String(p)
    }
}
