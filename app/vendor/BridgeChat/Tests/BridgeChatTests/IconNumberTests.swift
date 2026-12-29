import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The number on the app's icon (to-do #3120): it said 15 long after he had read the chat, while the bridge said 0. The
/// icon here keeps whatever was set last, as a phone's does.
@MainActor
final class IconNumberTests: XCTestCase {
    @MainActor final class Icon: PushSystem {
        var number = 15, refuses = false, asked = 0
        var badgeNow: Int? { number }
        func authorization() async -> PushAuth { auth }   // the registration is PushProfilesTests' business
        func requestAuthorization() async -> Bool { false }
        var registers = 0, unregisters = 0, auth: PushAuth = .denied, cleared: [Set<String>] = []
        func registerForRemoteNotifications() { registers += 1 }
        func unregisterForRemoteNotifications() { unregisters += 1 }
        /// To-do #3829: the number iOS puts back every minute (`minute`), as the last request said.
        var isRegistered: Bool?, kept: Int?, keeps: [Int?] = []
        func keepBadge(_ n: Int?, done: @escaping @MainActor () -> Void) { kept = n; keeps.append(n); done() }
        func minute() { if let kept { number = kept } }
        func removeStrangers(known: Set<String>) async { cleared.append(known); notices = [] }
        /// To-do #3668: iOS takes a moment (`slow`), or says yes and keeps its old number (`ignores`).
        var slow = false, ignores = false, notices: [NoticeNumber] = []
        func setBadge(_ n: Int, done: @escaping @MainActor (String?) -> Void) {
            asked += 1
            if refuses { return done("not allowed") }
            guard slow else { if !ignores { number = n }; return done(nil) }
            Task { @MainActor in try? await Task.sleep(nanoseconds: 100_000_000); self.number = n; done(nil) }
        }
        func noticeNumbers(live: String?) async -> [NoticeNumber] { notices }
        func dropWaitingNumbers() async {}
        func notify(title: String, body: String, userInfo: [String: String]) {}
    }
    /// A bridge that answers its status (and what else is asked) from here.
    final class Net: ChatTransport, @unchecked Sendable {
        private let lock = NSLock(); private var _status: String?
        init(_ status: String?) { _status = status }
        private var _paths: [String] = []
        var paths: [String] { lock.lock(); defer { lock.unlock() }; return _paths }
        /// Runs once inside the next read, before its answer: what happened while the status was on its way.
        var during: (@Sendable () async -> Void)?
        var status: String? { get { lock.lock(); defer { lock.unlock() }; return _status } set { lock.lock(); _status = newValue; lock.unlock() } }
        func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            let s = status, d = during; during = nil
            lock.lock(); _paths.append(req.url.map { $0.path + "?" + ($0.query ?? "") } ?? ""); lock.unlock()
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

    // MARK: to-do #3415: the same 15 came back while the bridge said 0

    /// iOS woke the app for a moment: the icon is right again though nobody opened it, also when this app never set the 15.
    func testABackgroundWakePutsTheBridgesNumberOnTheIcon() async {
        BridgePush.shared.liveConfig = { [config] in config }
        net.status = #"{"badge":0}"#
        await monitor().tick()
        XCTAssertEqual(icon.number, 0)
        icon.number = 15   // something else put it back
        let answered = await BridgePush.shared.refreshIcon()
        XCTAssertTrue(answered)
        XCTAssertEqual(icon.number, 0)
    }

    func testANumberNoBridgeConfirmedForHoursIsTakenOffAndAFreshOneStays() async {
        BridgePush.shared.liveConfig = { [config] in config }
        let start = Date(); var now = start
        BridgePush.shared.clock = { now }
        net.status = #"{"badge":4}"#
        await monitor().tick()
        net.status = nil   // the Mac is asleep
        now = start.addingTimeInterval(3600)
        var answered = await BridgePush.shared.refreshIcon()
        XCTAssertFalse(answered)
        XCTAssertEqual(icon.number, 4, "confirmed an hour ago")
        now = start.addingTimeInterval(7 * 3600)
        answered = await BridgePush.shared.refreshIcon()
        XCTAssertFalse(answered)
        XCTAssertEqual(icon.number, 0, "nobody confirmed it for hours")
    }

    func testAWakeThatHeOvertakesByOpeningTheAppChangesNothing() async {
        BridgePush.shared.liveConfig = { [config] in config }
        net.status = #"{"badge":3}"#
        net.during = { await MainActor.run { BridgePush.shared.arrived() } }
        _ = await BridgePush.shared.refreshIcon()
        XCTAssertEqual(icon.asked, 0)
    }

    /// What the icon showed as he came, beside the app's own last number: once a visit, and again if the first ask failed.
    func testTheBridgeIsToldOnceAVisitWhatTheIconShowed() async {
        let m = monitor()
        net.status = nil
        await m.tick()
        net.status = #"{"badge":2}"#
        await m.tick(); await m.tick()
        XCTAssertEqual(net.paths.filter { $0.hasPrefix("/v1/status") }.map { $0.contains("icon=15") && !$0.contains("set=") }, [true, true, false])
        icon.number = 15
        BridgePush.shared.arrived()
        await m.tick(); await m.tick()
        XCTAssertEqual(net.paths.suffix(2).map { $0.contains("&icon=15&set=2") }, [true, false])
    }

    // MARK: to-do #3668: who set it

    /// Failed before: the wake ended while the number was still on its way, and iOS stops the app right then.
    func testAWakeAndALeaveEndOnlyWhenTheNumberIsOnTheIcon() async {
        BridgePush.shared.liveConfig = { [config] in config }
        icon.slow = true
        net.status = #"{"badge":2}"#
        _ = await BridgePush.shared.refreshIcon()
        XCTAssertEqual(icon.number, 2)
        net.status = #"{"badge":1}"#
        await BridgePush.shared.left()
        XCTAssertEqual(icon.number, 1)
    }

    func testTheTraceSaysHowLongAgoWhatItReadBackAndWhichNotificationsCarryANumber() async {
        BridgePush.shared.liveConfig = { [config] in config }
        BridgePush.shared.otherMacs = { 1 }; BridgePush.shared.build = "100"
        let start = Date(); var now = start
        BridgePush.shared.clock = { now }
        net.status = #"{"badge":3}"#
        await monitor().tick()
        icon.number = 15; now = start.addingTimeInterval(30 * 60); BridgePush.shared.build = "200"
        icon.notices = [NoticeNumber(badge: 15, waiting: false, profile: "0000-3F2A", live: false, minutes: 12), NoticeNumber(badge: 4, waiting: true, profile: nil, live: false, minutes: 0)]
        _ = await BridgePush.shared.refreshIcon()
        let q = net.paths.last ?? ""
        XCTAssertTrue(q.hasSuffix("&icon=15&set=3&back=3&ago=30&how=wake&build=1&macs=1&notes=d15-3F2A-o-12,w4-none-o-0"), q)
        icon.notices = []
        BridgePush.shared.arrived()
        await monitor().tick()
        XCTAssertTrue(net.paths.last?.hasSuffix("&icon=3&set=3&back=3&ago=0&how=open&macs=1&notes=none") == true, net.paths.last ?? "")
    }

    // MARK: to-do #3677: only the live Mac reaches the app

    /// Failed before: nothing looked at what the status says about push, and a Mac asleep for a moment is no answer.
    func testTheStatusReadDecidesAndAMacOutOfReachDoesNot() async {
        icon.auth = .allowed
        let m = monitor()
        net.status = #"{"badge":0,"push":true}"#
        await m.tick()
        net.status = nil
        await m.tick(); await m.tick()
        net.status = #"{"badge":0,"push":true}"#
        await m.tick()
        XCTAssertEqual([icon.registers, icon.unregisters], [1, 0])
        net.status = #"{"badge":0,"push":false}"#
        await m.tick(); await m.tick()
        XCTAssertEqual([icon.registers, icon.unregisters], [1, 1])
    }

    func testTheAnswerOfTheMacHeLeftDecidesNothing() async {
        icon.auth = .allowed
        net.status = #"{"badge":0,"push":false}"#
        net.during = { await MainActor.run { self.live = self.work } }
        await monitor().tick()
        XCTAssertEqual([icon.registers, icon.unregisters], [0, 0])
    }

    /// Once a visit, after the trace has told the bridge what was there, also when the Mac is out of reach; never before
    /// the app knows its Macs.
    func testComingUpTakesTheUnknownMacsNumberedNotificationsAway() async {
        let p = BridgePush.shared
        p.knownProfiles = { ["home", "work"] }; p.profilesUnread = { true }
        defer { p.knownProfiles = nil; p.profilesUnread = nil }
        icon.notices = [NoticeNumber(badge: 15, waiting: false, profile: nil, live: false, minutes: 30)]
        let m = monitor()
        await m.tick()
        XCTAssertEqual(icon.cleared, [])
        p.profilesUnread = { false }
        net.status = #"{"badge":0}"#
        await m.tick(); await m.tick()
        XCTAssertEqual(icon.cleared, [["home", "work"]])
        XCTAssertTrue(net.paths.contains { $0.contains("notes=d15-none-o-30") })
        p.arrived()
        net.status = nil
        await m.tick()
        XCTAssertEqual(icon.cleared.count, 2)
    }

    // MARK: To-do #3829

    private let stranger = NoticeNumber(badge: 15, waiting: false, profile: nil, live: false, minutes: 6)
    private func deaf(_ badge: Int) -> String { #"{"now":null,"recent":[],"terminal":true,"push":false,"badge":\#(badge)}"# }

    /// Failed before: the 15 stayed until iOS woke the app, half an hour to hours later.
    func testAnUnknownMacsNumberIsReplacedWithTheAppClosed() async {
        let p = BridgePush.shared; p.knownProfiles = { ["home"] }; p.liveConfig = { [config] in config }
        icon.notices = [stranger]; net.status = deaf(2)
        await monitor().tick()
        XCTAssertEqual(icon.kept, 2)
        await p.left()
        icon.number = 15; icon.minute()
        XCTAssertEqual(icon.number, 2)
        // a wake's newer number is the one held from then on
        net.status = deaf(0)
        await p.refreshIcon()
        icon.number = 15; icon.minute()
        XCTAssertEqual([icon.number, icon.keeps.count], [0, 2], "asked only for a change")
    }

    /// A push with only a number leaves no notification.
    func testANumberTheAppDidNotSetCountsAsAnUnknownMacs() async {
        let p = BridgePush.shared; p.knownProfiles = { ["home"] }; p.liveConfig = { [config] in config }
        icon.number = 0; net.status = deaf(0)
        await p.refreshIcon()
        XCTAssertNil(icon.kept, "nobody else set a number")
        icon.number = 15
        await p.refreshIcon()
        XCTAssertEqual(icon.kept, 0)
    }

    /// A Mac that pushes sends newer numbers while the app is closed: nothing of the app's own may overwrite them.
    func testNothingIsHeldAgainstALiveMacThatCanPushNorForeverAfterTheLastOne() async {
        let p = BridgePush.shared; p.knownProfiles = { ["home"] }; p.liveConfig = { [config] in config }
        icon.notices = [stranger]; net.status = deaf(1)
        await p.refreshIcon()
        XCTAssertEqual(icon.kept, 1)
        net.status = #"{"now":null,"recent":[],"terminal":true,"push":true,"badge":1}"#
        await monitor().tick()
        XCTAssertNil(icon.kept)
        net.status = deaf(1); p.arrived(); icon.notices = [stranger]
        await monitor().tick()
        XCTAssertEqual(icon.kept, 1)
        icon.notices = []; p.clock = { Date().addingTimeInterval(15 * 86400) }
        await p.refreshIcon()
        XCTAssertNil(icon.kept)
    }

    /// Failed before: once a launch, and a wake never.
    func testEveryVisitAndWakeUnregistersAgainAndTheTraceSaysWhatBecameOfIt() async {
        let p = BridgePush.shared; p.liveConfig = { [config] in config }
        net.status = deaf(0); icon.isRegistered = true
        let m = monitor()
        await m.tick(); await m.tick()
        XCTAssertEqual(icon.unregisters, 1)
        XCTAssertTrue(net.paths[0].contains("&reg=1") && !net.paths[0].contains("unreg="), net.paths[0])
        p.arrived(); icon.isRegistered = false
        await m.tick()
        XCTAssertEqual(icon.unregisters, 2)
        XCTAssertTrue(net.paths.last!.contains("&reg=0&unreg=0&still=1"), net.paths.last!)
        await p.refreshIcon()
        XCTAssertEqual(icon.unregisters, 3)
        XCTAssertTrue(net.paths.last!.contains("&reg=0&unreg=0&still=0"), net.paths.last!)
    }

    func testANumberIOSTookButDoesNotShowIsSetAgainAndTold() async {
        icon.ignores = true
        net.status = #"{"badge":0}"#
        let m = monitor()
        await m.tick()
        icon.ignores = false
        await m.tick()
        XCTAssertEqual(icon.number, 0)
        icon.ignores = true; icon.number = 15
        BridgePush.shared.arrived(); BridgePush.shared.badgeMayBeStale()
        await m.tick()
        BridgePush.shared.arrived()
        await m.tick()
        XCTAssertTrue(net.paths.last?.contains("&icon=15&set=0&back=15") == true, net.paths.last ?? "")
    }
}
