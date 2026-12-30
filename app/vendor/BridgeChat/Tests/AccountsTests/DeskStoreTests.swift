import Security
import XCTest
@testable import Accounts

/// A Mac test build with no keychain keeps who answers, and still no secret.
final class DeskStoreTests: XCTestCase {
    private struct NoKeychain: Keychain {
        func copy(_ q: [String: Any]) -> (status: OSStatus, data: Data?) { (errSecMissingEntitlement, nil) }
        func add(_ i: [String: Any]) -> OSStatus { errSecMissingEntitlement }
        func update(_ q: [String: Any], _ c: [String: Any]) -> OSStatus { errSecMissingEntitlement }
        func delete(_ q: [String: Any]) -> OSStatus { errSecMissingEntitlement }
    }
    func testWhoAnswersIsKeptAndSecretsAreRefused() throws {
        let name = "desk." + UUID().uuidString, d = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { d.removePersistentDomain(forName: name) }
        let s = DeskStore(keychain: KeychainAccountsStore.privateToApp(keychain: NoKeychain()), defaults: d)
        for slot in AccountSlot.allCases {
            if DeskStore.open.contains(slot) {
                try s.write(slot, Data("x".utf8)); XCTAssertEqual(try s.read(slot), Data("x".utf8)); try s.remove(slot); XCTAssertNil(try s.read(slot))
            } else {
                XCTAssertThrowsError(try s.write(slot, Data("secret".utf8))) { XCTAssertEqual($0 as? AccountsError, .notSignedForGroup) }
            }
        }
        XCTAssertEqual(DeskStore.open, [.answers, .apps])
        XCTAssertTrue((d.persistentDomain(forName: name) ?? [:]).isEmpty)
    }
}
