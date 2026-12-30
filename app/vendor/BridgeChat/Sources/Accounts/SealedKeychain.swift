#if DEBUG && (os(macOS) || targetEnvironment(macCatalyst))
import CryptoKit
import Foundation
import Security

/// The keychain of a Debug build for the Mac (Mac Catalyst). Such a build is signed with a certificate alone, and macOS gives it no
/// keychain, so nothing could be signed in to. Its items are kept in one file in the app's own folder, each sealed with a key that only
/// this Mac's Secure Enclave can work with: the file is of no use on another Mac. No other build has this.
package final class SealedKeychain: Keychain, @unchecked Sendable {
    private struct Box: Codable { var enclave: Data, items: [String: Data] }
    private let file: URL, lock = NSLock()
    package init(file: URL) { self.file = file }
    package static let ofThisApp = SealedKeychain(file: FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("dev-keychain.json"))

    private static func service(_ q: [String: Any]) -> String { q[kSecAttrService as String] as? String ?? "" }
    private static func name(_ q: [String: Any]) -> String { service(q) + "\n" + (q[kSecAttrAccount as String] as? String ?? "") }

    /// nil: no file yet. One that is there and cannot be read throws: it is never taken for "nothing" and written over.
    private func load() throws -> Box? {
        guard FileManager.default.fileExists(atPath: file.path) else { return nil }
        return try JSONDecoder().decode(Box.self, from: Data(contentsOf: file))
    }
    private func save(_ b: Box) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(b).write(to: file, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    }
    private func key(_ b: Box) throws -> SymmetricKey {
        let k = try SecureEnclave.P256.KeyAgreement.PrivateKey(dataRepresentation: b.enclave)
        return try k.sharedSecretFromKeyAgreement(with: k.publicKey).hkdfDerivedSymmetricKey(using: SHA256.self, salt: Data(), sharedInfo: Data("dev-keychain".utf8), outputByteCount: 32)
    }
    private func seal(_ d: Data, _ name: String, _ b: Box) throws -> Data? { try AES.GCM.seal(d, using: key(b), authenticating: Data(name.utf8)).combined }
    private func guarded(_ f: () throws -> OSStatus) -> OSStatus { lock.withLock { do { return try f() } catch { return errSecIO } } }

    package func copy(_ q: [String: Any]) -> (status: OSStatus, data: Data?) {
        var out: Data?
        let s = guarded {
            guard let b = try load(), let d = b.items[Self.name(q)] else { return errSecItemNotFound }
            out = try AES.GCM.open(.init(combined: d), using: key(b), authenticating: Data(Self.name(q).utf8))
            return errSecSuccess
        }
        return (s, out)
    }
    package func add(_ i: [String: Any]) -> OSStatus {
        guarded {
            guard let d = i[kSecValueData as String] as? Data else { return errSecParam }
            var b = try load() ?? Box(enclave: SecureEnclave.P256.KeyAgreement.PrivateKey().dataRepresentation, items: [:])
            guard b.items[Self.name(i)] == nil else { return errSecDuplicateItem }
            b.items[Self.name(i)] = try seal(d, Self.name(i), b)
            try save(b)
            return errSecSuccess
        }
    }
    package func update(_ q: [String: Any], _ c: [String: Any]) -> OSStatus {
        guarded {
            guard var b = try load(), b.items[Self.name(q)] != nil else { return errSecItemNotFound }
            guard let d = c[kSecValueData as String] as? Data else { return errSecSuccess }
            b.items[Self.name(q)] = try seal(d, Self.name(q), b)
            try save(b)
            return errSecSuccess
        }
    }
    package func delete(_ q: [String: Any]) -> OSStatus {
        guarded {
            guard var b = try load(), b.items.removeValue(forKey: Self.name(q)) != nil else { return errSecItemNotFound }
            try save(b)
            return errSecSuccess
        }
    }
    package func accounts(_ q: [String: Any]) -> (status: OSStatus, names: [String]) {
        var names: [String] = []
        let s = guarded {
            let start = Self.service(q) + "\n"
            names = try (load()?.items.keys.filter { $0.hasPrefix(start) } ?? []).map { String($0.dropFirst(start.count)) }.sorted()
            return names.isEmpty ? errSecItemNotFound : errSecSuccess
        }
        return (s, names)
    }
}
#endif
