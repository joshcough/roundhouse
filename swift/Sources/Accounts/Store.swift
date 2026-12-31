import Foundation
import Security

/// One item per slot, so two apps changing two different accounts never touch each other's.
/// `server`: an AI server of the person's own beside the Macs; `answers`: which of them all answers.
public enum AccountSlot: String, CaseIterable, Codable, Sendable { case ai, github, macs, apps, server, answers }

public protocol AccountsStore: Sendable {
    /// nil: nothing there. A thing that is there and cannot be read now throws: never take that for "nothing".
    func read(_ slot: AccountSlot) throws -> Data?
    func write(_ slot: AccountSlot, _ data: Data) throws
    func remove(_ slot: AccountSlot) throws
}

/// No case carries a stored value or a decoder's words, so an error is safe to show and to log.
public enum AccountsError: Error, Equatable, LocalizedError {
    /// Before the first unlock after a restart, or an item that needs the device unlocked.
    case locked
    /// This build is not signed for the shared group.
    case notSignedForGroup
    /// The item is there, in a shape this version does not know (a newer app wrote it).
    case unreadable(AccountSlot)
    /// Other apps kept writing at the same moment.
    case busy
    case keychain(OSStatus)

    init(_ s: OSStatus) {
        switch s {
        case errSecInteractionNotAllowed: self = .locked
        case errSecMissingEntitlement: self = .notSignedForGroup
        default: self = .keychain(s)
        }
    }
    public var errorDescription: String? {
        switch self {
        case .locked: return "This device is locked. Unlock it, then try again."
        case .notSignedForGroup: return AccountsError.aloneWords
        case .unreadable: return "A newer version of one of the apps saved this. Update this app to use it."
        case .busy: return "Another app is changing this. Try again."
        case .keychain: return "This device did not let the app keep it. Close the app, open it again and try once more."
        }
    }
    /// The number of a refusal, for the log and a dev build's own check; a person can do nothing with it.
    public var code: OSStatus? { if case .keychain(let s) = self { return s }; return nil }
    /// What an app says that has its sign-ins for itself: what that means for the person, never why.
    public static let aloneWords = "Set up your other apps the same way, each in its own settings."
}

/// The four keychain calls, so tests can play the keychain.
package protocol Keychain: Sendable {
    func copy(_ query: [String: Any]) -> (status: OSStatus, data: Data?)
    func add(_ item: [String: Any]) -> OSStatus
    func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus
    func delete(_ query: [String: Any]) -> OSStatus
    /// The account names of every item the query finds, never their secrets.
    func accounts(_ query: [String: Any]) -> (status: OSStatus, names: [String])
}
package extension Keychain {
    func accounts(_ query: [String: Any]) -> (status: OSStatus, names: [String]) { (errSecItemNotFound, []) }
}

/// The keychain, for every item of our apps. In a Debug build for the Mac it is `SealedKeychain`: macOS gives such a build none.
public struct SystemKeychain: Keychain {
    #if DEBUG && targetEnvironment(macCatalyst)
    private let real: Keychain = SealedKeychain.ofThisApp
    /// What is kept here is this app's alone: no other app reads its file.
    public static let isThisAppsAlone = true
    #else
    private let real: Keychain = DeviceKeychain()
    public static let isThisAppsAlone = false
    #endif
    public init() {}
    public func copy(_ query: [String: Any]) -> (status: OSStatus, data: Data?) { real.copy(query) }
    public func accounts(_ query: [String: Any]) -> (status: OSStatus, names: [String]) { real.accounts(query) }
    public func add(_ item: [String: Any]) -> OSStatus { real.add(item) }
    public func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus { real.update(query, changes) }
    public func delete(_ query: [String: Any]) -> OSStatus { real.delete(query) }
}

private struct DeviceKeychain: Keychain {
    func copy(_ query: [String: Any]) -> (status: OSStatus, data: Data?) {
        var out: CFTypeRef?
        let s = SecItemCopyMatching(query as CFDictionary, &out)
        return (s, out as? Data)
    }
    func accounts(_ query: [String: Any]) -> (status: OSStatus, names: [String]) {
        var out: CFTypeRef?
        let s = SecItemCopyMatching(query.merging([kSecReturnAttributes as String: true, kSecMatchLimit as String: kSecMatchLimitAll]) { $1 } as CFDictionary, &out)
        return (s, (out as? [[String: Any]] ?? []).compactMap { $0[kSecAttrAccount as String] as? String })
    }
    func add(_ item: [String: Any]) -> OSStatus { SecItemAdd(item as CFDictionary, nil) }
    func update(_ query: [String: Any], _ changes: [String: Any]) -> OSStatus { SecItemUpdate(query as CFDictionary, changes as CFDictionary) }
    func delete(_ query: [String: Any]) -> OSStatus { SecItemDelete(query as CFDictionary) }
}

/// The shared place: one generic password per slot in a keychain access group that every app of the team is signed for.
/// The group is named in every call, nothing syncs, and nothing is ever written anywhere else.
public final class KeychainAccountsStore: AccountsStore {
    static let sharedService = "shared.accounts", privateService = "private.accounts"
    let group: String?
    let service: String
    let keychain: Keychain

    /// `group`: the full name with the team's prefix, as the entitlement has it.
    public convenience init(group: String) { self.init(group: group, keychain: SystemKeychain()) }
    init(group: String, keychain: Keychain) { self.group = group; service = Self.sharedService; self.keychain = keychain }

    /// The same items kept in this app's own part of the keychain, for a build that has no shared place. Another
    /// service name, so they are never taken for the shared ones.
    private init(privateTo keychain: Keychain) { group = nil; service = Self.privateService; self.keychain = keychain }
    static func privateToApp(keychain: Keychain = SystemKeychain()) -> KeychainAccountsStore { KeychainAccountsStore(privateTo: keychain) }

    private func query(_ account: String) -> [String: Any] {
        var q: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
                                kSecAttrSynchronizable as String: false, kSecUseDataProtectionKeychain as String: true]
        if let group { q[kSecAttrAccessGroup as String] = group }
        return q
    }

    public func read(_ slot: AccountSlot) throws -> Data? { try read(account: slot.rawValue) }
    public func write(_ slot: AccountSlot, _ data: Data) throws { try write(account: slot.rawValue, data, Self.protection(slot, data)) }
    public func remove(_ slot: AccountSlot) throws { try remove(account: slot.rawValue) }

    private func read(account: String) throws -> Data? {
        var q = query(account)
        q[kSecReturnData as String] = true; q[kSecMatchLimit as String] = kSecMatchLimitOne
        let r = keychain.copy(q)
        if r.status == errSecItemNotFound { return nil }
        guard r.status == errSecSuccess else { throw AccountsError(r.status) }
        guard let d = r.data else { throw AccountsError.keychain(errSecDecode) }
        return d
    }
    private func write(account: String, _ data: Data, _ protection: CFString) throws {
        let q = query(account), values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: protection]
        var s = keychain.update(q, values)
        if s == errSecItemNotFound {
            s = keychain.add(q.merging(values) { $1 })
            if s == errSecDuplicateItem { s = keychain.update(q, values) }   // another app added it in between
        }
        guard s == errSecSuccess else { throw AccountsError(s) }
    }
    private func remove(account: String) throws {
        let s = keychain.delete(query(account))
        guard s == errSecSuccess || s == errSecItemNotFound else { throw AccountsError(s) }
    }

    /// The AI key and a pasted GitHub token travel in an encrypted backup, as they did before; everything else stays on
    /// this device: a refresh token works once, and a Mac's keys cannot leave the device at all.
    static func protection(_ slot: AccountSlot, _ data: Data) -> CFString {
        struct Kind: Decodable { let kind: GitHubAccount.Kind }
        switch slot {
        case .ai, .server: return kSecAttrAccessibleAfterFirstUnlock
        case .github: return (try? JSONDecoder().decode(Kind.self, from: data))?.kind == .pasted ? kSecAttrAccessibleAfterFirstUnlock : kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        case .macs: return kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        case .apps, .answers: return kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        }
    }

    /// Writes, reads and removes a made-up item of its own. It touches no account.
    func check() throws {
        let account = "self-check." + UUID().uuidString, made = Data("made-up".utf8)
        try write(account: account, made, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly)
        defer { try? remove(account: account) }
        guard try read(account: account) == made else { throw AccountsError.keychain(errSecItemNotFound) }
    }
}

/// Unit tests, previews and every UI-test launch: nothing reaches the keychain.
public final class MemoryAccountsStore: AccountsStore, @unchecked Sendable {
    private let lock = NSLock()
    private var items: [AccountSlot: Data] = [:]
    public init() {}
    public func read(_ slot: AccountSlot) throws -> Data? { lock.withLock { items[slot] } }
    public func write(_ slot: AccountSlot, _ data: Data) throws { lock.withLock { items[slot] = data } }
    public func remove(_ slot: AccountSlot) throws { lock.withLock { items[slot] = nil } }
}

/// Which store an app opens.
public enum AccountsStores {
    /// The Info.plist key with the group's full name: `$(AppIdentifierPrefix)shared.accounts`.
    public static let groupKey = "AccountsGroup"

    /// The shared place of this app's Info.plist. No group there: this app's own part of the keychain. A test launch:
    /// memory, so no test ever reads or clears a real sign-in.
    public static func forThisApp() -> AccountsStore {
        let p = ProcessInfo.processInfo
        return pick(group: Bundle.main.object(forInfoDictionaryKey: groupKey) as? String, arguments: p.arguments, environment: p.environment)
    }
    static func pick(group: String?, arguments: [String], environment: [String: String]) -> AccountsStore {
        if arguments.contains("-uitest") || environment["XCTestConfigurationFilePath"] != nil { return MemoryAccountsStore() }
        // An unsigned build leaves the prefix out (".accounts" with no team) or the variable as it was written.
        guard let group, group.hasSuffix(".shared.accounts"), !group.hasPrefix("."), !group.contains("$(") else { return KeychainAccountsStore.privateToApp() }
        return KeychainAccountsStore(group: group)
    }
}
