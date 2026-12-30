import Foundation

/// A Debug build for the Mac (Mac Catalyst) is signed with a certificate alone, and such a build has no keychain at all. So it could
/// not even keep who answers, and "Connect" ended in an error. Here those two slots, which hold no secret, live in the app's own
/// settings. Everything else goes to the keychain as before, and is refused as before: no key and no password is ever written here.
struct DeskStore: AccountsStore, @unchecked Sendable {
    static let open: Set<AccountSlot> = [.answers, .apps]
    let keychain: AccountsStore, defaults: UserDefaults
    private func key(_ s: AccountSlot) -> String { "accounts.desk." + s.rawValue }

    func read(_ slot: AccountSlot) throws -> Data? { Self.open.contains(slot) ? defaults.data(forKey: key(slot)) : try keychain.read(slot) }
    func write(_ slot: AccountSlot, _ data: Data) throws {
        if Self.open.contains(slot) { defaults.set(data, forKey: key(slot)) } else { try keychain.write(slot, data) }
    }
    func remove(_ slot: AccountSlot) throws {
        if Self.open.contains(slot) { defaults.removeObject(forKey: key(slot)) } else { try keychain.remove(slot) }
    }

    /// The store of an app that has no shared place.
    static func alone(_ k: KeychainAccountsStore, _ defaults: UserDefaults) -> AccountsStore {
        #if DEBUG && targetEnvironment(macCatalyst)
        return DeskStore(keychain: k, defaults: defaults)
        #else
        return k
        #endif
    }
}
