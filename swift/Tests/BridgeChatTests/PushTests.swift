import XCTest
#if canImport(UserNotifications)
import UserNotifications
#endif
@testable import BridgeChat
import BridgeChatTestSupport

@MainActor private final class FakeSystem: PushSystem {
        var badgeNow: Int? { nil }
    var auth: PushAuth = .notDetermined, grants = true, requests = 0, registers = 0, unregisters = 0
    var badges: [Int] = [], notices: [(title: String, body: String, userInfo: [String: String])] = []
    func authorization() async -> PushAuth { auth }
    func requestAuthorization() async -> Bool { requests += 1; auth = grants ? .allowed : .denied; return grants }
    func registerForRemoteNotifications() { registers += 1 }
    func unregisterForRemoteNotifications() { unregisters += 1 }
        var isRegistered: Bool? { nil }
        func keepBadge(_ n: Int?, done: @escaping @MainActor () -> Void) { done() }
    func removeStrangers(known: Set<String>) async {}
    func setBadge(_ n: Int, done: @escaping @MainActor (String?) -> Void) { badges.append(n); done(nil) }
    func noticeNumbers(live: String?) async -> [NoticeNumber] { [] }
    func dropWaitingNumbers() async {}
    func notify(title: String, body: String, userInfo: [String: String]) { notices.append((title, body, userInfo)) }
}

private final class PostBridge: ChatTransport, @unchecked Sendable {
    private let lock = NSLock(); private var _bodies: [String] = []; var code = 200; var reply = "{}"
    var bodies: [String] { lock.lock(); defer { lock.unlock() }; return _bodies }
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        lock.lock(); if (req.url?.path ?? "").hasSuffix("/v1/apns/register") { _bodies.append(String(decoding: req.httpBody ?? Data(), as: UTF8.self)) }; lock.unlock()
        let r = reply
        return (code, AsyncThrowingStream { c in c.yield(r); c.finish() })
    }
}

@MainActor
final class PushTests: XCTestCase {
    private func make(defaults: UserDefaults = UserDefaults(suiteName: "push-" + UUID().uuidString)!) -> (BridgePush, FakeSystem, PostBridge, BridgeClient) {
        let sys = FakeSystem(), net = PostBridge()
        let p = BridgePush(system: sys, defaults: defaults, bundleId: "com.j.app", environment: "development")
        p.transportFactory = { net }
        var c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "k"); c.appId = "guitar"
        return (p, sys, net, BridgeClient(config: c, transport: net))
    }

    func testTokenHex() {
        XCTAssertEqual(BridgePush.tokenHex(Data([0x0a, 0xff, 0x01])), "0aff01")
    }

    func testNothingHappensUntilEnabled() async {
        let (p, sys, _, c) = make()
        await p.tick(c, wanted: true)
        XCTAssertEqual(sys.requests, 0); XCTAssertEqual(sys.registers, 0)
    }

    func testPermissionIsAskedOnlyWhenACardOrThePanelIsThere() async {
        let (p, sys, _, c) = make(); p.enableForTest()
        await p.tick(c, wanted: false)
        XCTAssertEqual(sys.requests, 0, "not at launch")
        await p.tick(c, wanted: true)
        XCTAssertEqual(sys.requests, 1); XCTAssertEqual(sys.registers, 1)
        await p.tick(c, wanted: true)
        XCTAssertEqual(sys.requests, 1); XCTAssertEqual(sys.registers, 1, "once per launch")
    }

    func testDeniedAsksOnceAndNeverRegisters() async {
        let (p, sys, _, c) = make(); p.enableForTest(); sys.grants = false
        await p.tick(c, wanted: true); await p.tick(c, wanted: true)
        XCTAssertEqual(sys.requests, 1); XCTAssertEqual(sys.registers, 0)
    }

    func testTokenIsPostedOnceWithAppBundleAndEnv() async {
        let (p, _, net, c) = make(); p.enableForTest()
        await p.tick(c, wanted: true)
        p.tokenArrived("ab12")
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(net.bodies, ["{\"app\":\"guitar\",\"bundleId\":\"com.j.app\",\"env\":\"development\",\"token\":\"ab12\"}"])
        await p.tick(c, wanted: true)
        XCTAssertEqual(net.bodies.count, 1, "the bridge already has it")
    }

    func testTheNextLaunchPostsAgain() async {
        // The "already told the bridge" memo lives only in memory: the bridge prunes dead tokens and devices.json can be wiped,
        // so a fresh launch (a new BridgePush over the same saved token) must register again.
        let defaults = UserDefaults(suiteName: "push-" + UUID().uuidString)!
        defaults.set("stale", forKey: "bridgePushPosted")   // an earlier build's permanent memo
        let (p, _, net, c) = make(defaults: defaults); p.enableForTest()
        await p.tick(c, wanted: true); p.tokenArrived("ab12")
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(net.bodies.count, 1)
        XCTAssertNil(defaults.object(forKey: "bridgePushPosted"), "no memo on disk, and the old one is gone")
        let (p2, _, net2, c2) = make(defaults: defaults); p2.enableForTest()   // the saved token comes back, the memo does not
        XCTAssertEqual(p2.token, "ab12")
        await p2.tick(c2, wanted: true)
        try? await Task.sleep(nanoseconds: 200_000_000)
        XCTAssertEqual(net2.bodies.count, 1, "re-registered on the new launch")
    }

    // MARK: to-do #3677: registered with Apple only while the live Mac can push

    /// Failed before: the app stayed registered whatever the live Mac said, so a Mac it does not know went on reaching it.
    func testALiveMacWithoutAKeyUnregistersOnceAndALaterKeyRegistersAndTellsIt() async {
        let (p, sys, net, client) = make(); p.enableForTest()
        sys.auth = .allowed; net.reply = #"{"ok":true,"push":false}"#
        p.tokenArrived("ab12")   // known from before
        await p.tick(client, wanted: true, canPush: false)
        await p.tick(client, wanted: true, canPush: false)
        XCTAssertEqual([sys.registers, sys.unregisters], [0, 1], "once, not at every poll")
        let line = await p.status()
        XCTAssertEqual(line, .notSetUpOnMac)
        // Apple's answer to an earlier registration comes late: off again
        p.tokenArrived("ab12")
        XCTAssertEqual(sys.unregisters, 2)
        // the Mac gets its key
        let before = net.bodies.count
        net.reply = #"{"ok":true,"push":true}"#
        await p.tick(client, wanted: true, canPush: true)
        XCTAssertEqual([sys.registers, sys.unregisters], [1, 2])
        XCTAssertGreaterThan(net.bodies.count, before, "told again, also when Apple gives the same address")
        p.tokenArrived("cd34")
        for _ in 0..<50 where !(net.bodies.last ?? "").contains("cd34") { try? await Task.sleep(nanoseconds: 10_000_000) }
        XCTAssertTrue((net.bodies.last ?? "").contains("cd34"))
        // and loses it
        await p.tick(client, wanted: true, canPush: false)
        XCTAssertEqual([sys.registers, sys.unregisters], [1, 3])
    }

    func testDeniedNotificationsStillUnregister() async {
        let (p, sys, _, client) = make(); p.enableForTest(); sys.auth = .denied
        await p.tick(client, wanted: true, canPush: false)
        XCTAssertEqual([sys.registers, sys.unregisters], [0, 1])
    }

    /// The permission is still asked: the icon's number and the app's own notifications need it.
    func testWithoutAKeyThePermissionIsStillAsked() async {
        let (p, sys, _, client) = make(); p.enableForTest()
        await p.tick(client, wanted: true, canPush: false)
        XCTAssertEqual([sys.requests, sys.registers], [1, 0])
    }

    /// An older bridge says it only in its answer to the registration: taken there, and remembered for the next launch,
    /// which asks that bridge again with the address it has.
    func testAnOlderBridgeSaysItInTheRegistrationsAnswer() async {
        let d = UserDefaults(suiteName: "push-" + UUID().uuidString)!
        let (p, sys, net, client) = make(defaults: d); p.enableForTest(); sys.auth = .allowed
        net.reply = #"{"ok":true,"push":false}"#
        p.tokenArrived("ab12")
        await p.tick(client, wanted: true)
        XCTAssertEqual([sys.registers, sys.unregisters], [1, 1])
        let (p2, sys2, net2, client2) = make(defaults: d); p2.enableForTest(); sys2.auth = .allowed
        net2.reply = #"{"ok":true,"push":false}"#
        await p2.tick(client2, wanted: true)
        XCTAssertEqual([sys2.registers, sys2.unregisters, net2.bodies.count], [0, 1, 1])
        let (p3, sys3, net3, client3) = make(defaults: d); p3.enableForTest(); sys3.auth = .allowed
        net3.reply = #"{"ok":true,"push":true}"#   // it has a key now
        await p3.tick(client3, wanted: true)
        XCTAssertEqual(sys3.registers, 1)
    }

    /// A bridge that says nothing at all counts as before, and one out of reach changes nothing.
    func testNoWordAboutPushRegistersAndNoAnswerChangesNothing() async {
        let (p, sys, net, client) = make(); p.enableForTest(); sys.auth = .allowed
        p.tokenArrived("ab12")
        await p.tick(client, wanted: true)
        XCTAssertEqual([sys.registers, sys.unregisters], [1, 0])
        net.code = 503
        await p.tick(client, wanted: true)
        XCTAssertEqual([sys.registers, sys.unregisters], [1, 0])
    }

    func testANumberedNotificationOfAnUnknownMacIsAStrangers() {
        let known: Set<String> = ["LIVE", "OTHER"]
        XCTAssertTrue(PushAction.isStrangers(badge: 15, userInfo: [:], known: known))
        XCTAssertTrue(PushAction.isStrangers(badge: 15, userInfo: ["profile": "GONE"], known: known))
        XCTAssertFalse(PushAction.isStrangers(badge: 15, userInfo: ["profile": "LIVE"], known: known))
        XCTAssertFalse(PushAction.isStrangers(badge: 15, userInfo: ["profile": "OTHER"], known: known))
        XCTAssertFalse(PushAction.isStrangers(badge: nil, userInfo: [:], known: known), "the app's own carry no number")
    }

    func testSwitchOffSendsMutedAndIsRememberedAcrossLaunches() async {
        // #1475: allowed in iOS, off in the app. The bridge keeps the device but skips it; the next launch says so again.
        let defaults = UserDefaults(suiteName: "push-" + UUID().uuidString)!
        let (p, _, net, c) = make(defaults: defaults); p.enableForTest()
        await p.tick(c, wanted: true); p.tokenArrived("ab12")
        try? await Task.sleep(nanoseconds: 200_000_000)
        var st = await p.status(); XCTAssertEqual(st, .on)
        await p.setNotifications(on: false)
        XCTAssertEqual(net.bodies.last, "{\"app\":\"guitar\",\"bundleId\":\"com.j.app\",\"env\":\"development\",\"muted\":true,\"token\":\"ab12\"}")
        st = await p.status(); XCTAssertEqual(st, .offInApp)
        let (p2, sys2, net2, c2) = make(defaults: defaults); p2.enableForTest(); sys2.auth = .allowed   // allowed in iOS earlier
        XCTAssertTrue(p2.muted)
        await p2.tick(c2, wanted: true)
        XCTAssertTrue(net2.bodies.last?.contains("\"muted\":true") == true, "re-sent on launch")
        await p2.setNotifications(on: true)
        XCTAssertEqual(net2.bodies.last, "{\"app\":\"guitar\",\"bundleId\":\"com.j.app\",\"env\":\"development\",\"token\":\"ab12\"}")
        XCTAssertFalse(defaults.bool(forKey: "bridgePushMuted"))
    }

    func testStatusLine() async {
        let (p, sys, net, c) = make(); p.enableForTest(); sys.auth = .allowed
        net.reply = #"{"ok":true,"push":false}"#
        await p.tick(c, wanted: false); p.tokenArrived("ab12")
        try? await Task.sleep(nanoseconds: 200_000_000)
        var st = await p.status(); XCTAssertEqual(st, .notSetUpOnMac)
        sys.auth = .denied
        st = await p.status(); XCTAssertEqual(st, .deniedInSettings)
        XCTAssertEqual(PushStatus.deniedInSettings.words, "Off in iPhone Settings")
    }

    func testSwitchedOffNeverAsksIOS() async {
        let defaults = UserDefaults(suiteName: "push-" + UUID().uuidString)!
        defaults.set(true, forKey: "bridgePushMuted")
        let (p, sys, _, c) = make(defaults: defaults); p.enableForTest()
        await p.tick(c, wanted: true)
        XCTAssertEqual(sys.requests, 0)
    }

    func testEnableIsSkippedUnderUITestOrXCTest() {
        XCTAssertTrue(BridgePush.testLaunch(arguments: ["app", "-uitest"], environment: [:]))
        XCTAssertTrue(BridgePush.testLaunch(arguments: ["app"], environment: ["XCTestConfigurationFilePath": "/tmp/x.xctestconfiguration"]))
        XCTAssertFalse(BridgePush.testLaunch(arguments: ["app"], environment: ["PATH": "/usr/bin"]))
        // (not asserted on `enable()` itself: `swift test` on the Mac does not set XCTestConfigurationFilePath; Xcode's hosted runs do)
    }

    func testFailedPostIsRetriedOnTheNextPoll() async {
        let (p, _, net, c) = make(); p.enableForTest(); net.code = 500
        await p.tick(c, wanted: true); p.tokenArrived("ab12")
        try? await Task.sleep(nanoseconds: 200_000_000)
        net.code = 200
        await p.tick(c, wanted: true)
        XCTAssertEqual(net.bodies.count, 2)
    }

    func testCardLeadsWithPlainWordsThenCommand() {
        func card(_ j: String) -> AskCard { try! JSONDecoder().decode(AskCard.self, from: Data(j.utf8)) }
        let a = card(#"{"id":"ask-12345678","kind":"permission","tool":"Bash","summary":"gh pr merge 12","detail":"Merge the PR","blurb":"Merge the PR"}"#)
        XCTAssertEqual(a.plain, "Merge the PR")
        XCTAssertEqual(card(#"{"id":"x","kind":"permission","tool":"Bash","summary":"ls","detail":""}"#).plain, "Run a shell command")
        XCTAssertEqual(card(#"{"id":"x","kind":"permission","tool":"Edit","summary":"/a/b.swift"}"#).plain, "Edit /a/b.swift")
        let b = card(#"{"id":"x","kind":"blocked","tool":"Bash","summary":"zsh term-watch.sh","what":"Watch for messages","detail":"Classifier unavailable","reason":"Classifier unavailable"}"#)
        XCTAssertEqual(b.plain, "Watch for messages")
        XCTAssertEqual(b.whyLine, "Why it asks: Auto-approval couldn't check this one")
        XCTAssertEqual(card(#"{"id":"x","kind":"blocked","tool":"Bash","summary":"x","detail":"Classifier unavailable"}"#).plain, "Run a shell command")
        XCTAssertEqual(card(#"{"id":"x","kind":"permission","tool":"Mystery","summary":""}"#).plain, "Use Mystery")
    }

    // MARK: O1 Allow / Deny on the notification (2026-12-09 plan)

    #if canImport(UserNotifications)
    func testAskCategoryAllowNeedsUnlockAndNeverOpensTheAppDenyIsDestructive() {
        let c = BridgePush.askCategory
        XCTAssertEqual(c.identifier, "NR_ASK")
        XCTAssertEqual(c.actions.map(\.identifier), ["NR_ALLOW", "NR_DENY"])
        let allow = c.actions[0], deny = c.actions[1]
        XCTAssertEqual(allow.title, "Allow"); XCTAssertEqual(deny.title, "Deny")
        XCTAssertTrue(allow.options.contains(.authenticationRequired), "an Allow runs a command on the Mac: the device must be unlocked")
        XCTAssertFalse(allow.options.contains(.foreground), "Allow never opens the app")
        XCTAssertTrue(deny.options.contains(.destructive))
        XCTAssertFalse(deny.options.contains(.foreground))
    }
    #endif

    func testActionMapsToADecision() {
        let d = PushAction.decision(actionId: "NR_ALLOW", userInfo: ["ask": "ask-1", "app": "chat"])
        XCTAssertEqual(d?.id, "ask-1"); XCTAssertEqual(d?.allow, true)
        XCTAssertEqual(PushAction.decision(actionId: "NR_DENY", userInfo: ["ask": "ask-1"])?.allow, false)
        XCTAssertNil(PushAction.decision(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: ["ask": "ask-1"]), "a plain tap decides nothing")
        XCTAssertNil(PushAction.decision(actionId: "NR_ALLOW", userInfo: [:]), "no card id")
        XCTAssertNil(PushAction.decision(actionId: "NR_ALLOW", userInfo: ["ask": ""]))
        XCTAssertEqual(PushAction.todo(["todo": 7]), 7); XCTAssertEqual(PushAction.todo(["todo": NSNumber(value: 8)]), 8); XCTAssertNil(PushAction.todo(["ask": "x"]))
    }

    /// A BridgePush whose saved bridge is `stub` (the poll before saved it), with no retry wait.
    private func pushOn(_ stub: StubBridge) async -> (BridgePush, FakeSystem) {
        let defaults = UserDefaults(suiteName: "push-" + UUID().uuidString)!
        let sys = FakeSystem(); sys.auth = .denied   // the tick only saves the bridge; nothing is asked of iOS
        let p = BridgePush(system: sys, defaults: defaults, bundleId: "com.j.chat", environment: "development")
        p.enableForTest(); p.decideRetryDelay = 0
        var c = BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k"); c.appId = "chat"
        await p.tick(BridgeClient(config: c), wanted: false)
        return (BridgePush(system: sys, defaults: defaults, bundleId: "com.j.chat", environment: "development").then { $0.decideRetryDelay = 0 }, sys)   // a fresh launch: only what was saved
    }

    func testAllowAndDenyFromTheNotificationDecideThroughTheBridge() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setDecides(true)
        stub.setAskCards([["id": "ask-allow-1", "kind": "permission", "tool": "Bash", "summary": "ls"], ["id": "ask-deny-1", "kind": "blocked", "tool": "Bash", "summary": "rm"]])
        let (p, sys) = await pushOn(stub)
        await p.handle(actionId: "NR_ALLOW", userInfo: ["ask": "ask-allow-1", "app": "chat"])
        await p.handle(actionId: "NR_DENY", userInfo: ["ask": "ask-deny-1", "app": "chat"])
        XCTAssertEqual(stub.askDecisions.map { "\($0.id)=\($0.decision)" }, ["ask-allow-1=allow", "ask-deny-1=deny"])
        XCTAssertTrue(sys.notices.isEmpty)
        let posts = stub.requests(method: "POST", pathPrefix: "/v1/asks/")
        XCTAssertEqual(posts.count, 2)
        XCTAssertTrue(posts.allSatisfy { $0.body.contains("\"app\":\"chat\"") }, "the in-app card's own body")
    }

    func testAnAlreadyDecidedOrGoneCardIsSilent() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setDecides(true)
        stub.setAskCards([["id": "ask-once-1", "kind": "permission", "tool": "Bash", "summary": "ls"]])
        let (p, sys) = await pushOn(stub)
        var r = await p.decideFromPush(id: "ask-once-1", allow: true); XCTAssertEqual(r, .sent)
        r = await p.decideFromPush(id: "ask-once-1", allow: true); XCTAssertEqual(r, .settled, "409: decided at the Mac or in the app first")
        r = await p.decideFromPush(id: "ask-never-1", allow: false); XCTAssertEqual(r, .settled, "404: the bridge no longer has it")
        await p.handle(actionId: "NR_ALLOW", userInfo: ["ask": "ask-once-1"])
        XCTAssertTrue(sys.notices.isEmpty, "never a notice for a card that is already closed")
        XCTAssertEqual(stub.askDecisions.count, 1, "a closed card is never decided again")
    }

    func testAnUnreachableBridgePostsTheFallbackNoticeThatOpensTheCard() async throws {
        let stub = StubBridge(); try stub.start()
        stub.setDecides(true)
        let (p, sys) = await pushOn(stub)
        stub.stop()   // the Mac went away after the last poll
        await p.handle(actionId: "NR_ALLOW", userInfo: ["ask": "ask-far-1"])
        XCTAssertEqual(sys.notices.count, 1)
        XCTAssertTrue(sys.notices[0].body.hasPrefix("Couldn't send: open "))
        XCTAssertEqual(sys.notices[0].userInfo, ["ask": "ask-far-1"], "its tap opens the card")
    }

    func testNoDecisionListenerOrNoSavedBridgeIsTheFallback() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setAskCards([["id": "ask-nl-1", "kind": "permission", "tool": "Bash", "summary": "ls"]])   // decides off: no decideUrl
        let (p, sys) = await pushOn(stub)
        await p.handle(actionId: "NR_DENY", userInfo: ["ask": "ask-nl-1"])
        XCTAssertEqual(sys.notices.count, 1); XCTAssertTrue(stub.askDecisions.isEmpty)
        let fresh = BridgePush(system: sys, defaults: UserDefaults(suiteName: "push-" + UUID().uuidString)!, bundleId: "x.y.z", environment: "development")
        let r = await fresh.decideFromPush(id: "ask-nl-1", allow: true)
        XCTAssertEqual(r, .failed, "never reached a bridge: nothing to send to")
    }

    func testTheSavedBridgeKeepsTheTokenWhereSettingsKeepsIt() async {
        let defaults = UserDefaults(suiteName: "push-" + UUID().uuidString)!
        defaults.set(" tok123 ", forKey: "bridgeToken")
        let sys = FakeSystem(); sys.auth = .denied
        let p = BridgePush(system: sys, defaults: defaults, bundleId: "com.j.chat", environment: "development"); p.enableForTest()
        var c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, token: "tok123", sessionKey: "k"); c.appId = "chat"
        await p.tick(BridgeClient(config: c), wanted: false)
        let again = BridgePush(system: sys, defaults: defaults, bundleId: "com.j.chat", environment: "development").pushConfig()
        XCTAssertEqual(again?.baseURL.absoluteString, "https://h.example/claude"); XCTAssertEqual(again?.appId, "chat"); XCTAssertEqual(again?.token, "tok123")
        XCTAssertNil(defaults.string(forKey: "bridgePushToken.secret"))
        XCTAssertFalse(defaults.dictionaryRepresentation().keys.contains { $0.hasPrefix("bridgePush") && (defaults.string(forKey: $0) ?? "").contains("tok123") }, "the token is not copied anywhere new")
    }

    // MARK: O3 the "Your turn" tap route

    func testATodoTapPostsTheRowAndKeepsItForAColdLaunch() async {
        let (p, _, _, _) = make()
        var got: Int?
        let o = NotificationCenter.default.addObserver(forName: BridgePush.openAINotification, object: nil, queue: nil) { got = $0.userInfo?["todo"] as? Int }
        defer { NotificationCenter.default.removeObserver(o) }
        await p.handle(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: ["todo": 12, "aps": [:]])
        XCTAssertEqual(got, 12); XCTAssertEqual(p.pendingTodo, 12)
        await p.handle(actionId: "NR_ALLOW", userInfo: ["todo": 13])
        XCTAssertEqual(got, 12, "an action without a card id opens nothing")
    }

    func testATodoTapOpensThePanelOnThatRowOnceAPageHoldsIt() {
        let s = TodosStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) },
                           defaults: UserDefaults(suiteName: "todo-" + UUID().uuidString)!)
        s.show(5)
        XCTAssertTrue(s.isOpen); XCTAssertEqual(s.pendingReveal, 5); XCTAssertNil(s.revealed)
        let page = try! JSONDecoder().decode(TodosPage.self, from: Data(#"{"last":3,"todos":[{"id":5,"title":"Test it on your phone","kind":"for-you","created":1,"done":false,"rev":3}]}"#.utf8))
        s.apply(page)
        XCTAssertEqual(s.revealed, 5); XCTAssertNil(s.pendingReveal); XCTAssertEqual(s.tab, .open); XCTAssertTrue(s.expanded.contains(5))
        s.isOpen = false; s.show(5)
        XCTAssertTrue(s.isOpen); XCTAssertEqual(s.revealed, 5, "a loaded row: at once")
    }

    // MARK: O5 badge

    func testBadgeComesFromTheBridgeElseTheOpenCards() throws {
        func st(_ j: String) throws -> BridgeStatus { try JSONDecoder().decode(BridgeStatus.self, from: Data(j.utf8)) }
        XCTAssertEqual(BridgeMonitor.badge(try st(#"{"badge":4,"asks":[{"id":"a1","kind":"permission","tool":"Bash","summary":"ls"}]}"#)), 4)
        XCTAssertEqual(BridgeMonitor.badge(try st(#"{"asks":[{"id":"a1","kind":"permission","tool":"Bash","summary":"ls"}],"cards":[{"id":"q1","kind":"question","questions":[{"question":"Which?","options":[{"label":"A"}]}]}]}"#)), 2, "an older bridge: the open cards")
        XCTAssertEqual(BridgeMonitor.badge(try st(#"{}"#)), 0)
        XCTAssertEqual(BridgeMonitor.badge(try st(#"{"badge":"x"}"#)), 0, "a bad badge is ignored, not fatal")
    }

    func testBadgeIsSetOnlyWhenEnabledAndOnlyOnAChange() {
        let (p, sys, _, _) = make()
        p.setBadge(3); XCTAssertEqual(sys.badges, [], "not enabled (a test launch): nothing")
        p.enableForTest()
        p.setBadge(3); p.setBadge(3); p.setBadge(1); p.setBadge(0)
        XCTAssertEqual(sys.badges, [3, 1, 0])
    }

    // Code review of #2006: 0 shown, a card's push makes the icon 1 while the app is away, the card is answered on the Mac.
    // The next poll says 0 again, which is what this app last set: without the reset the icon keeps its 1.
    func testBadgeIsSetAgainAfterAPushMayHaveChangedIt() async {
        let (p, sys, _, _) = make(); p.enableForTest()
        p.setBadge(0); p.setBadge(0)
        XCTAssertEqual(sys.badges, [0])
        p.badgeMayBeStale()   // the app came to the front
        p.setBadge(0); p.setBadge(0)
        XCTAssertEqual(sys.badges, [0, 0], "set once more, then only on a change")
        await p.handle(actionId: "com.apple.UNNotificationDefaultActionIdentifier", userInfo: ["note": 3])   // a tap
        p.setBadge(0)
        XCTAssertEqual(sys.badges, [0, 0, 0])
    }

    // A device that allowed notifications before the badge existed is asked once more (no alert on a real device), so
    // the icon can show a number; never again after that, and never when notifications are off in Settings.
    func testAnAlreadyAllowedDeviceAsksOnceMoreForTheBadge() async {
        let defaults = UserDefaults(suiteName: "push-" + UUID().uuidString)!
        let (p, sys, _, c) = make(defaults: defaults); p.enableForTest()
        sys.auth = .allowed
        await p.tick(c, wanted: false)
        XCTAssertEqual(sys.requests, 1, "asked again for the badge, even with no card open")
        await p.tick(c, wanted: true)
        XCTAssertEqual(sys.requests, 1, "once per install")
        let (p2, sys2, _, c2) = make(defaults: defaults); p2.enableForTest()
        sys2.auth = .allowed
        await p2.tick(c2, wanted: true)
        XCTAssertEqual(sys2.requests, 0, "the next launch does not ask")
        let (p3, sys3, _, c3) = make(); p3.enableForTest()
        sys3.auth = .denied
        await p3.tick(c3, wanted: true)
        XCTAssertEqual(sys3.requests, 0, "off in Settings: never asked")
        let (p4, sys4, _, c4) = make(); p4.enableForTest()
        await p4.tick(c4, wanted: true); await p4.tick(c4, wanted: true)
        XCTAssertEqual(sys4.requests, 1, "a new install asks once: that ask carries the badge")
    }

    func testMonitorPollSetsTheBadge() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setAskCards([["id": "ask-b-1", "kind": "permission", "tool": "Bash", "summary": "ls"], ["id": "ask-b-2", "kind": "permission", "tool": "Bash", "summary": "pwd"]])
        let sys = FakeSystem(); sys.auth = .denied
        let saved = BridgePush.shared.system
        BridgePush.shared.system = sys; BridgePush.shared.enableForTest()
        defer { BridgePush.shared.system = saved; BridgePush.shared.disableForTest() }
        let m = BridgeMonitor(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k")) }, defaults: UserDefaults(suiteName: "mon-" + UUID().uuidString)!)
        await m.tick()
        XCTAssertEqual(sys.badges.last, 2, "two cards open: the icon reads 2")
        stub.setAskCards([])
        await m.tick()
        XCTAssertEqual(sys.badges.last, 0, "answered: it clears")
    }
}

private extension BridgePush {
    func then(_ f: (BridgePush) -> Void) -> BridgePush { f(self); return self }
}
