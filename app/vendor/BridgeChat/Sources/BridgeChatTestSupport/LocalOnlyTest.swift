#if DEBUG && canImport(XCTest)
import XCTest
import BridgeChat

extension XCTestCase {
    /// Call in `setUp`: from here to the end of the test a request that would leave this machine fails, and so does the test.
    /// For code under test in this process; a UI test's app is another process (`Seed.localOnly`).
    public func allowOnlyThisMachine(file: StaticString = #filePath, line: UInt = #line) {
        LocalOnlyGuard.install()
        addTeardownBlock {
            let away = LocalOnlyGuard.refused
            LocalOnlyGuard.uninstall()
            XCTAssertEqual(away, [], "requests that would have left this machine", file: file, line: line)
        }
    }
}
#endif
