import XCTest
import CoreGraphics
import ImageIO
@testable import BridgeChat
import BridgeChatTestSupport

/// To-do #3266: the camera button of the apps with native screens while a message is being written: the picture joins it, no
/// sheet, one Send (the board's rule: CaptureHelpers.joins, board/test/Test/ShotJoinsSpec.purs).
@MainActor
final class CaptureJoinTests: XCTestCase {
    private final class Host: ChatHost {
        var systemPrompt = "SYS"
        var bridgeDefaultURL: String? { nil }
        func context() -> String { "" }
        var tools: [ToolSpec] { [] }
        func run(_ call: ToolCall) async -> ToolResult { .result("") }
        var appName = "Test App"
        var appId = "tuner"
        var singleAI = true
        var captureFrom: (() -> String)? { { "Song editor, bar 12" } }
    }

    private var stub: StubBridge!
    private var store = ""
    override func setUp() async throws { stub = StubBridge(); try stub.start(); store = "join-" + UUID().uuidString }
    override func tearDown() async throws { stub.stop() }

    private func model() -> AIWindowModel {
        let u = URL(string: stub.url)!
        return AIWindowModel(host: Host(), sessionKey: "k", config: { BridgeConfig(baseURL: u, sessionKey: "k") },
                             directory: FileManager.default.temporaryDirectory.appendingPathComponent(store), defaults: UserDefaults(suiteName: store)!)
    }
    private var picture: ScreenPicture { ScreenPicture(data: Self.jpeg, width: 834, height: 1194) }
    private static let jpeg: Data = {
        let c = CGContext(data: nil, width: 40, height: 30, bitsPerComponent: 8, bytesPerRow: 160, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
        let out = NSMutableData(), d = CGImageDestinationCreateWithData(out, "public.jpeg" as CFString, 1, nil)!
        CGImageDestinationAddImage(d, c.makeImage()!, nil); CGImageDestinationFinalize(d)
        return out as Data
    }()
    private var sent: [String] {
        stub.requests(method: "POST", pathPrefix: "/v1/terminal").filter { $0.path == "/v1/terminal" }.compactMap { JSONValue.parse($0.body)?["text"]?.string }
    }
    private static let line = "\n(shot from: Song editor, bar 12; 834 by 1194)\n(screenshot: /tmp/2026-12-11T10-20-30-123Z.png)"

    func testWordsInTheBoxTheyGoWithItAsOneMessage() async {
        let m = model()
        m.draft = "the last bar is cut off"
        m.capture.receive(picture)
        XCTAssertFalse(m.capture.isOpen, "no sheet")
        XCTAssertEqual(m.capture.join?.phase, .adding); XCTAssertFalse(m.capture.canTake)
        m.draft += ", see"   // he goes on
        await m.capture.joinTask?.value
        XCTAssertEqual(m.draft, "the last bar is cut off, see")
        XCTAssertEqual(m.termShots.shots.map(\.place), ["Song editor, bar 12"])
        XCTAssertEqual(m.capture.join?.words, "Added to your message"); XCTAssertEqual(m.capture.join?.shown, true, "the chat is not in front")
        XCTAssertTrue(m.capture.canUndoJoin); XCTAssertTrue(m.capture.canTake)
        await m.send()?.value
        XCTAssertEqual(sent.count, 1)
        XCTAssertTrue(sent.first?.hasSuffix("[Test App] the last bar is cut off, see" + Self.line) ?? false, "\(sent)")
        XCTAssertFalse(m.capture.canUndoJoin, "sent: nothing to take off")
    }

    func testBlanksAreAnEmptyBoxAndAPictureAloneIsNot() async {
        let m = model()
        XCTAssertFalse(m.captureJoins)
        m.draft = " \n "
        m.capture.receive(picture)
        XCTAssertTrue(m.capture.isOpen); XCTAssertNil(m.capture.join)
        m.capture.close(); m.draft = ""
        m.termShots.restore(["/tmp/a.jpg"])
        m.capture.receive(picture); await m.capture.joinTask?.value
        XCTAssertFalse(m.capture.isOpen); XCTAssertEqual(m.termShots.shots.count, 2)
    }

    func testUndoTakesOffThatOneAlsoWhileItIsOnItsWay() async {
        let m = model()
        m.draft = "look"; m.termShots.restore(["/tmp/a.jpg"])
        m.capture.receive(picture); await m.capture.joinTask?.value
        XCTAssertEqual(m.termShots.shots.count, 2)
        m.capture.undoJoin()
        XCTAssertEqual(m.termShots.paths, ["/tmp/a.jpg"]); XCTAssertNil(m.capture.join); XCTAssertEqual(m.draft, "look")
        m.capture.receive(picture)
        let t = m.capture.joinTask
        m.capture.undoJoin(); await t?.value
        XCTAssertEqual(m.termShots.paths, ["/tmp/a.jpg"]); XCTAssertEqual(m.termShots.uploading, 0)
    }

    func testAFullMessageAndNoPictureAreSaid() async {
        let m = model()
        m.draft = "look"; m.termShots.restore((0..<ShotText.max).map { "/tmp/\($0).jpg" })
        m.capture.receive(picture); await m.capture.joinTask?.value
        XCTAssertEqual(m.capture.join?.phase, .failed(CaptureWords.full, again: false)); XCTAssertEqual(m.capture.join?.shown, true)
        XCTAssertEqual(m.termShots.shots.count, ShotText.max); XCTAssertEqual(m.draft, "look")
        m.capture.receive(nil)
        XCTAssertEqual(m.capture.join?.words, CaptureWords.noneAdded); XCTAssertFalse(m.capture.isOpen)
    }

    /// The Mac is gone: the picture is kept and says why; Try again adds it to the same message.
    func testAFailureKeepsThePicture() async throws {
        let m = model()
        m.draft = "look"; stub.goOffline()
        m.capture.lineStays = 0
        m.capture.receive(picture); await m.capture.joinTask?.value
        XCTAssertEqual(m.capture.join?.words, "Screenshot not added, but kept: your Mac is not answering. Is it on?")
        XCTAssertFalse(m.capture.canTake, "another one would push it out")
        try await Task.sleep(nanoseconds: 100_000_000)
        XCTAssertNotNil(m.capture.join, "it does not go by itself")
        try stub.goOnline()
        m.capture.lineStays = 6
        m.capture.retryJoin(); await m.capture.joinTask?.value
        XCTAssertEqual(m.termShots.shots.count, 1); XCTAssertEqual(m.draft, "look")
    }

    /// The draft comes back after a relaunch with the place of its screenshot.
    func testThePlaceOutlivesARelaunch() async {
        let m = model()
        m.draft = "later"
        m.capture.receive(picture); await m.capture.joinTask?.value
        m.saveDrafts()
        let again = model()
        await again.send()?.value
        XCTAssertTrue(sent.first?.hasSuffix("later" + Self.line) ?? false, "\(sent)")
    }
}
