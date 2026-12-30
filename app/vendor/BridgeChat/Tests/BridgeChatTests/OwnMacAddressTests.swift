import XCTest
@testable import BridgeChat

/// An app on the Mac may use the bridge on that same Mac: 127.0.0.1 is only wrong on a phone or tablet.
final class OwnMacAddressTests: XCTestCase {
    func testThisMacsOwnAddressIsTakenOnAMac() throws {
        #if os(macOS) || targetEnvironment(macCatalyst)
        for s in ["http://127.0.0.1:8788", "http://localhost:8788"] { XCTAssertNil(OwnServer.problem(try XCTUnwrap(URL(string: s))), s) }
        #endif
        XCTAssertNotNil(OwnServer.problem(try XCTUnwrap(URL(string: "http://example.com:8788"))))
    }
}
