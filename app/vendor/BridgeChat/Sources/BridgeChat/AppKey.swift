import Foundation
import Security

/// Where a paired app keeps the key a bridge gave it (bridge/actor.mjs). One key per bridge address.
public protocol AppKeyStore: AnyObject, Sendable {
    func key(for bridge: String) -> String?
    func set(_ key: String?, for bridge: String)
}

/// The Keychain (this app's own generic-password items): a program on the Mac cannot read it the way it can read the
/// app's UserDefaults plist.
public final class KeychainAppKeyStore: AppKeyStore, @unchecked Sendable {
    static let service = "BridgeChat.appKey"
    public init() {}
    private func query(_ bridge: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: Self.service, kSecAttrAccount as String: bridge]
    }
    public func key(for bridge: String) -> String? {
        var q = query(bridge)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    public func set(_ key: String?, for bridge: String) {
        SecItemDelete(query(bridge) as CFDictionary)
        guard let key, !key.isEmpty else { return }
        var q = query(bridge)
        q[kSecValueData as String] = Data(key.utf8)
        q[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(q as CFDictionary, nil)
    }
}

/// For tests: kept in memory only.
public final class MemoryAppKeyStore: AppKeyStore, @unchecked Sendable {
    private var keys: [String: String] = [:]
    private let lock = NSLock()
    public init() {}
    public func key(for bridge: String) -> String? { lock.lock(); defer { lock.unlock() }; return keys[bridge] }
    public func set(_ key: String?, for bridge: String) { lock.lock(); defer { lock.unlock() }; keys[bridge] = key }
}

/// "His own tap" on the bridge (answering his question rows, ticking them, marking rows seen, taking notices) needs proof
/// that the request is his: the board's key, or this app's own key. A header naming the app proves nothing (convention
/// audit A5). The app gets its key once, by pairing: POST /v1/app-key, which the bridge grants only after his Allow in
/// its own Mac dialog (--mac-confirm) or, on a tailnet bridge, from the approver's device on the decision listener.
/// Every request then carries `x-nr-app-key` (BridgeClient.request).
@MainActor public final class BridgeAppKey {
    public static let shared = BridgeAppKey()
    nonisolated public static let header = "x-nr-app-key"
    nonisolated(unsafe) public static var store: AppKeyStore = KeychainAppKeyStore()

    /// One key per bridge address (no trailing slash).
    nonisolated public static func account(_ base: URL) -> String {
        var s = base.absoluteString
        while s.hasSuffix("/") { s.removeLast() }
        return s
    }
    nonisolated public static func key(for base: URL) -> String? { store.key(for: account(base)) }

    /// A pairing that failed is not tried again for this long (the bridge also refuses a refused device for 10 minutes).
    static let retryAfter: TimeInterval = 10 * 60
    private var checked: Set<String> = []        // bridges whose key was confirmed good this launch
    private var lastTry: [String: Date] = [:]
    private var busy = false
    var clock: () -> Date = { Date() }

    /// Called on every good status poll (BridgeMonitor, in its own task: a pairing waits on his answer). Asks the bridge
    /// once a launch whether this device's key is good; pairs when it is not (a key the bridge lost is replaced), on the
    /// decision listener when the bridge pairs there, else on the bridge's own address.
    public func ensure(_ client: BridgeClient, decideUrl: String?) async {
        let acct = Self.account(client.config.baseURL)
        guard !busy, !checked.contains(acct) else { return }
        if let t = lastTry[acct], clock().timeIntervalSince(t) < Self.retryAfter { return }
        busy = true; defer { busy = false }
        lastTry[acct] = clock()
        guard let state = try? await client.appKeyState() else { return }      // an older bridge (404) or offline: nothing to do
        if state.paired { checked.insert(acct); return }
        if state.pairing == "off" { return }
        let base = (decideUrl?.isEmpty == false && state.pairing.hasPrefix("tailnet")) ? decideUrl : nil
        guard let key = try? await client.pair(name: Self.deviceName, via: base) else { return }
        Self.store.set(key, for: acct)
        checked.insert(acct)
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
    public func pair(name: String, via: String? = nil) async throws -> String {
        let body = JSONValue.object(["name": .string(String(name.prefix(60)))]).text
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
}
