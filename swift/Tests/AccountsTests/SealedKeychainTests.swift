#if DEBUG && (os(macOS) || targetEnvironment(macCatalyst))
import CryptoKit
import Security
import XCTest
@testable import Accounts

/// The keychain of a Mac test build: it keeps what the real one keeps, and its file shows no secret.
final class SealedKeychainTests: XCTestCase {
    private let file = FileManager.default.temporaryDirectory.appendingPathComponent("sealed-\(UUID().uuidString)/k.json")
    override func setUpWithError() throws { try XCTSkipUnless(SecureEnclave.isAvailable) }
    override func tearDown() { try? FileManager.default.removeItem(at: file.deletingLastPathComponent()) }

    func testAnItemIsKeptChangedAndRemovedAndTheFileShowsNothing() throws {
        let i = KeychainItem(service: "s", account: "a", protection: kSecAttrAccessibleAfterFirstUnlock, keychain: SealedKeychain(file: file))
        XCTAssertNil(try i.read())
        try i.write(Data("a-secret-word".utf8)); try i.write(Data("another-secret".utf8))
        let again = SealedKeychain(file: file)   // the next start
        XCTAssertEqual(try KeychainItem(service: "s", account: "a", protection: kSecAttrAccessibleAfterFirstUnlock, keychain: again).read(), Data("another-secret".utf8))
        XCTAssertNil(try KeychainItem(service: "s", account: "b", protection: kSecAttrAccessibleAfterFirstUnlock, keychain: again).read())
        XCTAssertEqual(try KeychainItem.accounts(service: "s", keychain: again), ["a"])
        let raw = try Data(contentsOf: file), plain = Data("another-secret".utf8)
        XCTAssertNil(raw.range(of: plain)); XCTAssertNil(raw.range(of: plain.base64EncodedData()))
        XCTAssertEqual(try FileManager.default.attributesOfItem(atPath: file.path)[.posixPermissions] as? Int, 0o600)
        i.remove(); XCTAssertNil(try i.read())
    }
    func testEverySlotOfTheAccountsIsKept() throws {
        let s = KeychainAccountsStore(group: "TEAM.shared.accounts", keychain: SealedKeychain(file: file))
        for slot in AccountSlot.allCases { try s.write(slot, Data(slot.rawValue.utf8)) }
        for slot in AccountSlot.allCases { XCTAssertEqual(try s.read(slot), Data(slot.rawValue.utf8)) }
    }
    func testAFileThatCannotBeReadIsNotNothing() throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data("damaged".utf8).write(to: file)
        let i = KeychainItem(service: "s", account: "a", protection: kSecAttrAccessibleAfterFirstUnlock, keychain: SealedKeychain(file: file))
        XCTAssertThrowsError(try i.read()); XCTAssertThrowsError(try i.write(Data("x".utf8)))
        XCTAssertEqual(try Data(contentsOf: file), Data("damaged".utf8))
    }
}
#endif
