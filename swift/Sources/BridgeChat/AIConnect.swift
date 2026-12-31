import Accounts
import Foundation
import Observation
import Security

/// Where a pasted AI key lives: the Keychain only. Never UserDefaults, a file, a log or a request to the bridge.
public protocol AIKeyStore: AnyObject, Sendable {
    /// nil: no key. One that is there and cannot be read now throws.
    func get() throws -> String?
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
    public func get() throws -> String? {
        var q = query
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        let (s, out) = SystemKeychain().copy(q)
        if s == errSecItemNotFound || s == errSecMissingEntitlement { return nil }   // none, or a build with no keychain
        guard s == errSecSuccess, let d = out else { throw AIKeyError(status: s == errSecSuccess ? errSecDecode : s) }
        return String(data: d, encoding: .utf8)
    }
    public func set(_ value: String) throws {
        let data = Data(value.utf8)
        let s = SystemKeychain().update(query, [kSecValueData as String: data])
        if s == errSecSuccess { return }
        guard s == errSecItemNotFound else { throw AIKeyError(status: s) }
        var add = query
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        let a = SystemKeychain().add(add)
        if a != errSecSuccess { throw AIKeyError(status: a) }
    }
    public func remove() throws {
        let s = SystemKeychain().delete(query)
        if s != errSecSuccess && s != errSecItemNotFound { throw AIKeyError(status: s) }
    }
}

public struct AIKeyError: LocalizedError { public let status: OSStatus; public var errorDescription: String? { AccountsError.keychain(status).errorDescription } }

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

    /// The key all the apps share (`SharedAnswers` keeps it up to date); nil: this app has only its own `keyStore`. While it is
    /// there it is the only one read: a key taken out in another app is gone here too.
    public struct SharedKey {
        public var company: String?
        var key: String?
        var save: (AIProvider, String) throws -> Void
        var remove: () throws -> Void
    }
    nonisolated(unsafe) static var sharedKey: SharedKey?
    /// The person's own AI server and whether it answers here (`SharedAnswers`).
    public struct OwnServerUse: Equatable, Sendable { var provider: AIProvider; var password: String?; var model: String }
    nonisolated(unsafe) static var server: OwnServerUse?
    static let serverInUseKey = "aiServerInUse"
    /// The person picked who answers outside the settings page (the chat's menu, a key that was just tested).
    nonisolated(unsafe) static var picked: (@MainActor (Answerer) -> Void)?
    /// Whose `sharedKey`, `server` and `picked` these are. They go with it: a key saved into the place of an owner that is gone
    /// would never be read again, and every send would say "No AI is connected yet".
    nonisolated(unsafe) static var owner: ObjectIdentifier?
    static func ownerGone(_ id: ObjectIdentifier) {
        guard owner == id else { return }
        owner = nil; sharedKey = nil; server = nil; picked = nil
    }
    /// A pick in the chat's own menu. The app writes its model itself.
    @MainActor public static func pick(_ who: Answerer) { setInUse(who == .key); picked?(who) }
    static var currentKey: String? { sharedKey.map(\.key) ?? (try? keyStore.get()) }
    /// This app's own key is there, or may be, and cannot be read now (to-do #3588): that is no reason to stop using it.
    static var keyUnreadable: Bool {
        guard sharedKey == nil else { return false }
        do { _ = try keyStore.get(); return false } catch { return true }
    }
    private static var currentCompany: String? { sharedKey.map(\.company) ?? defaults.string(forKey: providerKey) }

    /// The app may set its own store (tests: `MemoryAIKeyStore`) before any chat is made.
    nonisolated(unsafe) public static var keyStore: AIKeyStore = KeychainAIKeyStore()
    /// The UserDefaults the Connect keys live in.
    nonisolated(unsafe) public static var defaults: UserDefaults = .standard
    /// What a message carries besides the question, in the app's words; the app sets it at launch. It follows "your question,
    /// plus", so a noun phrase: "this document's text and comments".
    nonisolated(unsafe) public static var payloadWords = "what you are working on"
    /// The sheet's "This device" row: what the on-device model can and cannot do, in the app's words; the app sets it at launch.
    nonisolated(unsafe) public static var thisDeviceWords = "Free. Answers questions about the app on this device."
    /// What uses the key once it works, in the app's words, before "it"; the app sets it at launch when it has no chat.
    nonisolated(unsafe) public static var keyUser = "the chat uses"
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
        guard let p = AIProvider.byId(currentCompany) else { return nil }
        return (currentKey ?? "").isEmpty ? nil : p
    }
    /// Who the Ask chat sends to straight from this device: the person's own AI server, or the company of a saved key, in use.
    /// nil: the bridge, or the model on the device.
    public static var connected: AIProvider? { serverConnected ?? companyConnected }
    static var serverConnected: AIProvider? {
        _ = AIConnectStamp.shared.n
        return defaults.bool(forKey: serverInUseKey) ? server?.provider : nil
    }
    static var companyConnected: AIProvider? {
        _ = AIConnectStamp.shared.n
        guard defaults.bool(forKey: inUseKey), AIProvider.byId(currentCompany) != nil else { return nil }   // the flag first: no Keychain read while unused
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
        if let c = serverConfig(base) { return c }
        guard let p = companyConnected, let k = currentKey, !k.isEmpty else { return nil }
        return config(for: p, key: k, model: model ?? "", base: base)
    }
    /// The config of the person's own AI server while it answers here; nil otherwise. For an app's one-off asks, which go to
    /// the bridge or to such a server but never to a company.
    public static func serverConfig(_ base: BridgeConfig) -> BridgeConfig? {
        guard serverConnected != nil, let s = server else { return nil }
        return config(of: s, base: base)
    }
    static func config(of s: OwnServerUse, base: BridgeConfig?) -> BridgeConfig {
        var c = BridgeConfig(baseURL: URL(string: s.provider.url)!, token: s.password, model: s.model, sessionKey: base?.sessionKey ?? "")
        c.ownServer = s.provider
        if let base { c.appId = base.appId }
        return c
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
        if let sharedKey { try sharedKey.save(p, key) } else { try keyStore.set(key) }
        defaults.set(p.id, forKey: providerKey)
        defaults.set(model, forKey: modelKey)
        defaults.set(true, forKey: inUseKey)
        defaults.removeObject(forKey: serverInUseKey)
        AIConnectStamp.shared.bump()
        tell(.key)
    }
    private static func tell(_ who: Answerer) { if let picked, Thread.isMainThread { MainActor.assumeIsolated { picked(who) } } }
    /// Use the saved key (true) or not (false: this device, another server, a bridge model). The key stays either way.
    public static func setInUse(_ on: Bool) {
        defaults.removeObject(forKey: serverInUseKey)
        if on && saved == nil && !keyUnreadable { defaults.removeObject(forKey: inUseKey) }
        else if on { defaults.set(true, forKey: inUseKey) }
        else { defaults.removeObject(forKey: inUseKey) }
        AIConnectStamp.shared.bump()
    }
    static func useServer() { defaults.set(true, forKey: serverInUseKey); defaults.removeObject(forKey: inUseKey); AIConnectStamp.shared.bump() }
    /// Remove key: the key leaves the Keychain and the company, model and flag go.
    public static func disconnect() throws {
        try sharedKey?.remove()
        try keyStore.remove()
        for k in [providerKey, modelKey, inUseKey] { defaults.removeObject(forKey: k) }
        AIConnectStamp.shared.bump()
    }

    // MARK: consent

    /// Asked once per company (Send / Cancel), the first time the chat would send to it.
    public static func consented(_ p: AIProvider) -> Bool { p.isOwnServer || (defaults.stringArray(forKey: consentKey) ?? []).contains(p.id) }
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
