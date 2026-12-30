import XCTest
@testable import BridgeChat

final class GitHubWishTests: XCTestCase {
    func testWhatIsTypedBecomesOwnerAndName() {
        func r(_ t: String) -> String? { GitHubWish.read(t, login: "someone") }
        XCTAssertEqual(r(" my-songs "), "someone/my-songs", "a bare name is one of their own")
        XCTAssertEqual(r("Some-Club/songs"), "Some-Club/songs")
        XCTAssertEqual(r("https://github.com/Some-Club/songs/tree/main"), "Some-Club/songs"); XCTAssertEqual(r("github.com/someone/songs.git"), "someone/songs")
        XCTAssertEqual(r("my new songs"), "someone/my-new-songs", "GitHub writes it so")
        for bad in ["", "  ", "/", "a b/c", "someone/..", "!!!"] { XCTAssertNil(r(bad), bad) }
        XCTAssertNil(GitHubWish.read("songs", login: ""), "nobody knows whose")
    }
}
