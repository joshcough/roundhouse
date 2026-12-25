import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The number on the app's icon (to-do #3120): it said 15 long after he had read the chat, while the bridge said 0. The
/// icon here keeps whatever was set last, as a phone's does.
@MainActor
final class IconNumberTests: XCTestCase {
    @MainActor final class Icon: PushSystem {
        var number = 15, refuses = false, asked = 0
        func authorization() async -> PushAuth { .denied }   // the registration is PushProfilesTests' business
        func requestAuthorization() async -> Bool { false }
        func registerForRemoteNotifications() {}
        func setBadge(_ n: Int, failed: @escaping @MainActor (String) -> Void) { asked += 1; if refuses { failed("not allowed") } else { number = n } }
        func notify(title: String, body: String, userInfo: [String: String]) {}
    }
    /// A bridge that answers its status (and what else is asked) from here.
    final class Net: ChatTransport, @unchecked Sendable {
        private let lock = NSLock(); private var _status: String?
        init(_ status: String?) { _status = status }
        /// Runs once inside the next read, before its answer: what happened while the status was on its way.
        var during: (@Sendable () async -> Void)?
        var status: String? { get { lock.lock(); defer { lock.unlock() }; return _status } set { lock.lock(); _status = newValue; lock.unlock() } }
        func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            let s = status, d = during; during = nil
            await d?()
            guard let s else { throw BridgeError.unreachable }
            return (200, AsyncThrowingStream { c in c.yield(s); c.finish() })
        }
    }

    let home = PushProfile(id: "home", label: "Home"), work = PushProfile(id: "work", label: "Work")
    var icon = Icon(), live = PushProfile(id: "home", label: "Home"), net = Net(nil)

    override func setUp() async throws {
        icon = Icon(); live = home; net = Net(nil)
        BridgePush.shared.system = icon
        BridgePush.shared.defaults = UserDefaults(suiteName: "icon-" + UUID().uuidString)!
        BridgePush.shared.profile = { [unowned self] in live }
        BridgePush.shared.transportFactory = { [unowned self] in net }
        BridgePush.shared.leaveDelay = 0
        BridgePush.shared.arrived()
        BridgePush.shared.enableForTest()
    }
    override func tearDown() async throws {
        let p = BridgePush.shared
        p.disableForTest(); p.profile = nil; p.liveConfig = nil; p.leaveDelay = 1; p.system = SystemPush(); p.defaults = .standard; p.transportFactory = { URLSessionTransport() }
    }
    private let config: BridgeConfig = {
        var c = BridgeConfig(baseURL: URL(string: "https://mac.example")!, sessionKey: "k"); c.appId = "chat"
        return c
    }()
    private func monitor() -> BridgeMonitor {
        BridgeMonitor(makeClient: { [net, config] in BridgeClient(config: config, transport: net) }, defaults: UserDefaults(suiteName: "icon-m-" + UUID().uuidString)!)
    }
    /// The board's "he read the chat", answered as the bridge does.
    private func read(_ answer: String = #"{"seen":9,"badge":0}"#, status: Int = 200) async {
        let board = BoardRelay(config: { BridgeConfig(baseURL: URL(string: "https://mac.example")!, sessionKey: "k") },
                               viaRelay: { _ in .some(PhoneLink.RpcAnswer(status: status, type: "application/json", body: Data(answer.utf8))) })
        _ = await board.send(BoardRequest(id: "1", method: "POST", path: "/v1/board/seen", body: #"{"t":9}"#, bodyType: "application/json"))
    }

    /// Failed before the fix (15): the status was read as the app opened, then he read the chat. Over the relay the next
    /// status read is two minutes away, long after he left.
    func testReadingTheChatTakesTheNumberAwayAtOnce() async {
        net.status = #"{"badge":15}"#
        await monitor().tick()
        XCTAssertEqual(icon.number, 15)
        await read()
        XCTAssertEqual(icon.number, 0)
        await read(#"{"error":{"message":"no such call"}}"#, status: 404)
        XCTAssertEqual(icon.number, 0, "an older bridge's refusal changes nothing")
    }

    func testAStatusAskedForBeforeHeReadTheChatDoesNotBringItBack() async {
        net.status = #"{"badge":15}"#
        net.during = { await self.read() }
        await monitor().tick()
        XCTAssertEqual(icon.number, 0)
        net.status = #"{"badge":1}"#   // a new note
        await monitor().tick()
        XCTAssertEqual(icon.number, 1)
    }

    /// He read it on this phone or on the Mac, and leaves before the next status read.
    func testLeavingTheAppAsksOnceMore() async {
        net.status = #"{"badge":15}"#
        BridgePush.shared.liveConfig = { [config] in config }
        await monitor().tick()
        net.status = #"{"badge":0}"#
        await BridgePush.shared.left()
        XCTAssertEqual(icon.number, 0)
    }

    func testAnOldNumberDoesNotOutliveAVisitWithNoAnswer() async {
        net.status = #"{"badge":15}"#
        await monitor().tick()
        net.status = nil
        await BridgePush.shared.left()
        XCTAssertEqual(icon.number, 15, "said in this visit: kept")
        BridgePush.shared.arrived(); BridgePush.shared.badgeMayBeStale()
        await monitor().tick()
        XCTAssertEqual(icon.number, 15)
        await BridgePush.shared.left()
        XCTAssertEqual(icon.number, 0, "a whole visit with no answer")
    }

    func testComingBackAtOnceLeavesTheLastReadBehind() async {
        BridgePush.shared.liveConfig = { [config] in config }
        net.status = #"{"badge":3}"#
        net.during = { await MainActor.run { BridgePush.shared.arrived() } }
        await BridgePush.shared.left()
        XCTAssertEqual(icon.asked, 0, "the new visit's own reads say the number")
    }

    func testARefusedNumberIsTriedAgain() async {
        net.status = #"{"badge":0}"#; icon.refuses = true
        let m = monitor()
        await m.tick()
        XCTAssertEqual(icon.number, 15)
        icon.refuses = false   // notifications allowed now
        await m.tick()
        XCTAssertEqual(icon.number, 0)
    }

    /// Two profiles do no harm: the icon is the live one's, and an answer still on its way from the other is dropped.
    func testAnAnswerFromTheProfileHeLeftIsDropped() async {
        net.status = #"{"badge":7}"#
        net.during = { await MainActor.run { self.live = self.work } }
        await monitor().tick()
        XCTAssertEqual(icon.number, 15, "not the bridge he is looking at")
        net.status = #"{"badge":2}"#
        await monitor().tick()
        XCTAssertEqual(icon.number, 2)
    }
}
