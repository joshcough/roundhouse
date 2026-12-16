import Foundation
import Observation
import Security

/// Where a pasted AI key lives: the Keychain only. Never UserDefaults, a file, a log or a request to the bridge.
public protocol AIKeyStore: AnyObject, Sendable {
    func get() -> String?
    func set(_ value: String) throws
    func remove() throws
}

/// "Connect your AI"'s own generic-password item: service `<bundle id>.ai-connect`, account `key`. No access group, not
/// synchronized, readable after the first unlock. Never the bridge token's item or any other key the app keeps.
public final class KeychainAIKeyStore: AIKeyStore, @unchecked Sendable {
    public let service: String
    public let account: String
    public init(service: String = (Bundle.main.bundleIdentifier ?? "app") + ".ai-connect", account: String = "key") {
        self.service = service; self.account = account
    }

    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
         kSecAttrSynchronizable as String: false]
    }
    public func get() -> String? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let d = out as? Data else { return nil }
        return String(data: d, encoding: .utf8)
    }
    public func set(_ value: String) throws {
        let data = Data(value.utf8)
        let s = SecItemUpdate(query as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if s == errSecSuccess { return }
        guard s == errSecItemNotFound else { throw AIKeyError(status: s) }
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let a = SecItemAdd(add as CFDictionary, nil)
        if a != errSecSuccess { throw AIKeyError(status: a) }
    }
    public func remove() throws {
        let s = SecItemDelete(query as CFDictionary)
        if s != errSecSuccess && s != errSecItemNotFound { throw AIKeyError(status: s) }
    }
}

public struct AIKeyError: LocalizedError { public let status: OSStatus; public var errorDescription: String? { "Keychain error \(status)" } }

/// For tests and previews.
public final class MemoryAIKeyStore: AIKeyStore, @unchecked Sendable {
    private let lock = NSLock()
    private var value: String?
    public init(_ value: String? = nil) { self.value = value }
    public func get() -> String? { lock.lock(); defer { lock.unlock() }; return value }
    public func set(_ v: String) throws { lock.lock(); value = v; lock.unlock() }
    public func remove() throws { lock.lock(); value = nil; lock.unlock() }
}

/// Bumped at every Connect change, so a view or model that reads `AIConnect.connected` redraws when it changes.
@Observable
public final class AIConnectStamp: @unchecked Sendable {
    public static let shared = AIConnectStamp()
    public private(set) var n = 0
    func bump() { n += 1 }
}

/// "Connect your AI": the person's own key for an AI company, which the Ask chat then calls straight from the device.
///
/// Kept apart from the bridge's settings on purpose: its own UserDefaults keys (`aiConnectProvider`, `aiConnectModel`,
/// `aiConnectInUse`) and its own Keychain item (`KeychainAIKeyStore`). It never reads or writes `bridgeURL`, `bridgeToken`
/// or `aiModel`, so profiles, the relay, push, the monitor and the agents keep pointing at the bridge and never see the key.
/// Only `ChatSession` (the Ask chat, on a host that `offersConnect`) builds a company config, with `config(_:)`.
public enum AIConnect {
    public static let providerKey = "aiConnectProvider"
    public static let modelKey = "aiConnectModel"
    /// Set by a good Test (or "Use" on a saved key), cleared by picking this device, another server or a bridge model; the
    /// key stays. `connected` needs it.
    public static let inUseKey = "aiConnectInUse"
    static let consentKey = "aiConnectConsented"

    /// The app may set its own store (tests: `MemoryAIKeyStore`) before any chat is made.
    nonisolated(unsafe) public static var keyStore: AIKeyStore = KeychainAIKeyStore()
    /// The UserDefaults the Connect keys live in.
    nonisolated(unsafe) public static var defaults: UserDefaults = .standard
    /// What a message carries besides the question, in the app's words; the app sets it at launch. It follows "your question,
    /// plus", so a noun phrase: "this document's text and comments".
    nonisolated(unsafe) public static var payloadWords = "what you are working on"
    /// The sheet's "This device" row: what the on-device model can and cannot do, in the app's words; the app sets it at launch.
    nonisolated(unsafe) public static var thisDeviceWords = "Free. Answers questions about the app on this device."
    /// Tests only: the address a company is reached at (a local stub playing it). nil: the company's own address.
    nonisolated(unsafe) public static var addressOverride: ((AIProvider) -> URL?)?

    /// The empty chat's line beside the "Connect your AI…" button when nothing can answer: no key and no address (the host may
    /// say it its own way: `ChatHost.connectWords`).
    public static let noKeyWords = "No AI is connected yet."
    /// The one note after a send with nothing to answer it (the words stay in the box; the button shows beside it).
    public static func notSentWords(_ line: String = noKeyWords) -> String { "Not sent. " + line }
    /// The pointer added to "can't reach" words when no key is connected.
    public static let pointerWords = "Or connect your AI with a key of your own."

    // MARK: state

    /// A saved company with a key, in use or not.
    public static var saved: AIProvider? {
        _ = AIConnectStamp.shared.n
        guard let p = AIProvider.byId(defaults.string(forKey: providerKey)) else { return nil }
        return (keyStore.get() ?? "").isEmpty ? nil : p
    }
    /// The company the Ask chat sends to now: a saved key, in use. nil otherwise.
    public static var connected: AIProvider? {
        _ = AIConnectStamp.shared.n
        guard defaults.bool(forKey: inUseKey), AIProvider.byId(defaults.string(forKey: providerKey)) != nil else { return nil }   // the flag first: no Keychain read while unused
        return saved
    }
    /// The model the last good Test picked; nil: the company's preferred one is picked at the first send.
    public static var model: String? {
        _ = AIConnectStamp.shared.n
        return defaults.string(forKey: modelKey).flatMap { $0.isEmpty ? nil : $0 }
    }

    /// The company config for a send: `base`'s chat name and app id, the company's address, the key, the saved model.
    /// nil unless connected. The bridge config itself is never changed.
    public static func config(_ base: BridgeConfig) -> BridgeConfig? {
        guard let p = connected, let k = keyStore.get(), !k.isEmpty else { return nil }
        return config(for: p, key: k, model: model ?? "", base: base)
    }
    static func config(for p: AIProvider, key: String, model: String, base: BridgeConfig?) -> BridgeConfig {
        let url = addressOverride?(p) ?? URL(string: p.url)!
        var c = BridgeConfig(baseURL: url, token: key, model: model, sessionKey: base?.sessionKey ?? "", providerId: p.id)
        if let base { c.appId = base.appId }
        return c
    }

    // MARK: changes

    /// A tested key: the key in the Keychain, the company and the model in their own keys, in use.
    public static func save(_ p: AIProvider, key: String, model: String) throws {
        try keyStore.set(key)
        defaults.set(p.id, forKey: providerKey)
        defaults.set(model, forKey: modelKey)
        defaults.set(true, forKey: inUseKey)
        AIConnectStamp.shared.bump()
    }
    /// Use the saved key (true) or not (false: this device, another server, a bridge model). The key stays either way.
    public static func setInUse(_ on: Bool) {
        if on && saved == nil { defaults.removeObject(forKey: inUseKey) }
        else if on { defaults.set(true, forKey: inUseKey) }
        else { defaults.removeObject(forKey: inUseKey) }
        AIConnectStamp.shared.bump()
    }
    /// Remove key: the key leaves the Keychain and the company, model and flag go.
    public static func disconnect() throws {
        try keyStore.remove()
        for k in [providerKey, modelKey, inUseKey] { defaults.removeObject(forKey: k) }
        AIConnectStamp.shared.bump()
    }

    // MARK: consent

    /// Asked once per company (Send / Cancel), the first time the chat would send to it.
    public static func consented(_ p: AIProvider) -> Bool { (defaults.stringArray(forKey: consentKey) ?? []).contains(p.id) }
    public static func consent(_ p: AIProvider) {
        var l = defaults.stringArray(forKey: consentKey) ?? []
        if !l.contains(p.id) { l.append(p.id); defaults.set(l, forKey: consentKey) }
    }
    public static func consentWords(_ p: AIProvider) -> (title: String, body: String) {
        ("Send to \(p.name)?",
         "Each message sends your question, plus \(payloadWords), from this device straight to \(p.name), using your key. Nothing goes through us. Asked once.")
    }
    /// The sheet's privacy note under the key box.
    public static func keyNote(_ p: AIProvider) -> String {
        "The key stays on this device, in the Keychain. Each message sends your question, plus \(payloadWords), from this device straight to \(p.name). Nothing goes through us. Set a spending limit on their site."
    }
    /// The one status line under an app's Settings button "Connect your AI…": "Connected to <Company>", "Using this device"
    /// (`usingThisDevice`: the app's on-device model answers now), else "Not connected".
    public static func settingsStatus(usingThisDevice: Bool) -> String {
        if let p = connected { return "Connected to \(p.name)" }
        return usingThisDevice ? "Using this device" : "Not connected"
    }
}
