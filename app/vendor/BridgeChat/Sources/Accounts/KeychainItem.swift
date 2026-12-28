import Foundation
import Security

/// A keychain item that is there, or may be, and could not be read or written.
package struct KeychainFailure: Error, Equatable {
    package let status: OSStatus
    package init(_ status: OSStatus) { self.status = status }
    /// The device is locked: it works again by itself.
    package var isLocked: Bool { status == errSecInteractionNotAllowed }
}

/// One generic password of this app's own. "Nothing saved" and "could not be read" are never the same answer, and a save
/// changes the item where it is: a delete goes through on a locked device and the add after it does not (to-do #3588).
package struct KeychainItem {
    let service: String, account: String, protection: CFString, keychain: Keychain
    package init(service: String, account: String, protection: CFString, keychain: Keychain = SystemKeychain()) {
        self.service = service; self.account = account; self.protection = protection; self.keychain = keychain
    }
    private var query: [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account] }

    /// nil: nothing was ever saved. A build with no keychain at all (an unsigned one in the simulator) has nothing either.
    package func read() throws -> Data? {
        let r = keychain.copy(query.merging([kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne]) { $1 })
        if r.status == errSecItemNotFound || r.status == errSecMissingEntitlement { return nil }
        guard r.status == errSecSuccess else { throw KeychainFailure(r.status) }
        guard let d = r.data else { throw KeychainFailure(errSecDecode) }
        return d
    }
    /// The same for JSON. One in a shape this version does not know is not "nothing" either.
    package func read<T: Decodable>(_ type: T.Type) throws -> T? {
        guard let d = try read() else { return nil }
        do { return try JSONDecoder().decode(type, from: d) } catch { throw KeychainFailure(errSecDecode) }
    }
    package func write(_ data: Data) throws {
        let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: protection]
        var s = keychain.update(query, values)
        if s == errSecItemNotFound { s = keychain.add(query.merging(values) { $1 }) }
        guard s == errSecSuccess else { throw KeychainFailure(s) }
    }
    /// The accounts this app has saved under one service.
    package static func accounts(service: String, keychain: Keychain) throws -> [String] {
        let r = keychain.accounts([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service])
        if r.status == errSecItemNotFound || r.status == errSecMissingEntitlement { return [] }
        guard r.status == errSecSuccess else { throw KeychainFailure(r.status) }
        return r.names
    }
    package func remove() { _ = keychain.delete(query) }
}
