#if os(iOS)
import XCTest
import UIKit
import BridgeChat

/// The AI panel's UI tests, shared by every app: each app's UI target adds a thin subclass that names its ids
/// (`appId`, `sessionKey`) and every `test*` below runs in that app against an in-process `StubBridge`.
/// Tests find controls by BridgeChatID, never by visible text; the stub records what the app sent.
open class AIPanelUITestCase: XCTestCase {
    /// The app's id on the wire (`app` in POST /v1/terminal): "guitar", "tuner".
    open class var appId: String { fatalError("subclass must provide appId") }
    /// The app's chat session key: names its chat files and seeded history ("guitar-app", "tuner-app").
    open class var sessionKey: String { fatalError("subclass must provide sessionKey") }
    /// The AI button in the app's header.
    open class var aiButtonID: String { "header.ai" }
    /// The app's root view has `.deployBanner(model)` (the install countdown); opt in to its tests.
    open class var showsDeployBanner: Bool { false }
    /// The app's host sets `singleAI`: one chat, no tabs. The two-tab tests skip or take the one chat's path; the `testSingle*` tests run.
    open class var singleAI: Bool { false }

    /// This base class is linked into every UI bundle, so XCTest would discover and run it with no app: it is empty.
    open override class var defaultTestSuite: XCTestSuite {
        self == AIPanelUITestCase.self ? XCTestSuite(name: "AIPanelUITestCase (abstract)") : super.defaultTestSuite
    }

    public var stub = StubBridge()
    var appId: String { Self.appId }
    var sessionKey: String { Self.sessionKey }

    open override func setUpWithError() throws {
        continueAfterFailure = false
        stub = StubBridge()
        try stub.start()
    }
    open override func tearDown() { stub.stop() }

    // MARK: helpers

    /// Launches against the stub with the panel open unless `defaults` says otherwise.
    @discardableResult
    func launch(_ orientation: UIDeviceOrientation = .landscapeLeft, defaults: [String: Any] = [:], chat: [String: [[String: Any]]] = [:],
                numbered: Bool = false, keepState: Bool = false) -> XCUIApplication {
        // A relaunch keeps what the first launch saved: seeding aiOpen again would make the relaunch tests pass for the wrong reason.
        var d: [String: Any] = keepState ? [:] : ["aiOpen": true]
        d.merge(defaults) { _, new in new }
        // One chat: the numbered log goes to the terminal chat, the one a single-AI host shows.
        let extra = numbered && Self.singleAI ? ["-uitest-seed-terminal"] : []
        return UITestSupport.launch(Seed(defaults: d, chat: chat, bridge: stub.url, keepState: keepState, numberedChat: numbered,
                                         extraArguments: extra), orientation: orientation)
    }

    func exists(_ app: XCUIApplication, _ id: String, timeout: TimeInterval = 10) -> Bool { app.id(id).waitForExistence(timeout: timeout) }

    func type(_ app: XCUIApplication, _ words: String) {
        let box = app.id(BridgeChatID.composer)
        XCTAssertTrue(box.waitForExistence(timeout: 10), "composer")
        box.tap()
        box.typeText(words)
    }

    func send(_ app: XCUIApplication, _ words: String) {
        type(app, words)
        let button = app.id(BridgeChatID.send)
        XCTAssertTrue(button.waitForExistence(timeout: 5))
        button.tap()
    }

    /// Polls `condition` (the stub's records are not elements).
    func wait(_ what: String, timeout: TimeInterval = 15, _ condition: () -> Bool) {
        let end = Date().addingTimeInterval(timeout)
        while Date() < end { if condition() { return }; Thread.sleep(forTimeInterval: 0.25) }
        XCTFail("timed out waiting for \(what)")
    }

    func selected(_ app: XCUIApplication, _ tabID: String) -> Bool { (app.id(tabID).value as? String) == "selected" }

    // MARK: open / close

    func testAIButtonOpensAndClosesPanel_wide() {
        let app = launch(defaults: ["aiOpen": false])
        XCTAssertTrue(exists(app, Self.aiButtonID))
        XCTAssertFalse(app.id(BridgeChatID.panel).exists)
        app.id(Self.aiButtonID).tap()
        XCTAssertTrue(exists(app, BridgeChatID.panel))
        XCTAssertEqual(app.id(BridgeChatID.panel).value as? String, "side", "wide: a side panel")
        app.id(Self.aiButtonID).tap()
        XCTAssertTrue(app.id(BridgeChatID.panel).waitForNonExistence(timeout: 5), "the AI button closes it again")
    }

    func testAIButtonOpensAndClosesPanel_narrow() {
        let app = launch(.portrait, defaults: ["aiOpen": false])
        XCTAssertTrue(exists(app, Self.aiButtonID))
        app.id(Self.aiButtonID).tap()
        XCTAssertTrue(exists(app, BridgeChatID.panel))
        XCTAssertEqual(app.id(BridgeChatID.panel).value as? String, "sheet", "narrow: a sheet")
        app.id(BridgeChatID.close).tap()
        XCTAssertTrue(app.id(BridgeChatID.panel).waitForNonExistence(timeout: 5))
    }

    func testCloseButtonPersistsClosed() {
        var app = launch()
        XCTAssertTrue(exists(app, BridgeChatID.panel))
        app.id(BridgeChatID.close).tap()
        XCTAssertTrue(app.id(BridgeChatID.panel).waitForNonExistence(timeout: 5))
        app.terminate()
        app = launch(defaults: [:], keepState: true)
        XCTAssertTrue(exists(app, Self.aiButtonID))
        XCTAssertEqual(app.id(Self.aiButtonID).value as? String, "closed", "closed stays closed after a relaunch")
        XCTAssertFalse(app.id(BridgeChatID.panel).exists)
    }

    func testPanelReopensAfterRelaunch_side() {
        var app = launch(defaults: ["aiOpen": false])
        app.id(Self.aiButtonID).tap()
        XCTAssertTrue(exists(app, BridgeChatID.panel))
        app.terminate()
        app = launch(defaults: [:], keepState: true)
        XCTAssertTrue(exists(app, BridgeChatID.panel), "#441: what was open comes back")
        XCTAssertEqual(app.id(BridgeChatID.panel).value as? String, "side")
    }

    func testPanelReopensAfterRelaunch_sheet() {
        var app = launch(.portrait, defaults: ["aiOpen": false])
        app.id(Self.aiButtonID).tap()
        XCTAssertTrue(exists(app, BridgeChatID.panel))
        app.terminate()
        app = launch(.portrait, defaults: [:], keepState: true)
        XCTAssertTrue(exists(app, BridgeChatID.panel), "#441: what was open comes back")
        XCTAssertEqual(app.id(BridgeChatID.panel).value as? String, "sheet")
    }

    func testRotateSheetToSideKeepsPanelOpen() {
        let app = launch(.portrait)
        XCTAssertTrue(exists(app, BridgeChatID.panel))
        XCTAssertEqual(app.id(BridgeChatID.panel).value as? String, "sheet")
        XCUIDevice.shared.orientation = .landscapeLeft
        wait("the panel to become the side column") { (self.app(app).value as? String) == "side" }
        XCTAssertTrue(app.id(BridgeChatID.panel).exists, "#441: rotating is not a close")
        XCTAssertEqual(app.id(Self.aiButtonID).value as? String, "open")
    }

    private func app(_ app: XCUIApplication) -> XCUIElement { app.id(BridgeChatID.panel) }

    // MARK: install countdown

    /// Puts the software keyboard away so a screenshot shows the panel, not the keys. The iPad keyboard has a "Hide keyboard"
    /// key; without one (a hardware keyboard, or none up) there is nothing to do.
    func hideKeyboard(_ app: XCUIApplication) {
        let hide = app.keyboards.buttons["Hide keyboard"]
        guard app.keyboards.count > 0 else { return }
        if hide.exists { hide.tap() } else { app.id(BridgeChatID.transcript).tap() }
        _ = app.keyboards.element.waitForNonExistence(timeout: 5)
    }

    /// A screenshot kept with the result bundle (the user: no unseen layout ships).
    func shoot(_ name: String) {
        let a = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }

    private func phase(_ app: XCUIApplication) -> String? { app.id(BridgeChatID.deployBanner).value as? String }

    /// An install is coming (what `--deploy-in` does): the banner shows over the app, Not now holds, Install now ends the wait.
    func testInstallBannerShowsHoldsAndInstallsNow() throws {
        try XCTSkipUnless(Self.showsDeployBanner, "this app has no .deployBanner")
        let app = launch(defaults: ["aiOpen": false])
        XCTAssertTrue(exists(app, Self.aiButtonID))
        XCTAssertFalse(app.id(BridgeChatID.deployBanner).exists, "no install, no banner")
        stub.startDeploy(inSec: 60)
        XCTAssertTrue(exists(app, BridgeChatID.deployBanner, timeout: 20), "shows with the AI panel closed")
        XCTAssertEqual(phase(app), "counting")
        shoot("install-banner-counting")
        app.id(BridgeChatID.deployNotNow).tap()
        wait("the hold to reach the bridge") { self.stub.deployState.held }
        XCTAssertEqual(stub.deployState.app, appId, "the hold names this app: another app's countdown is not ours")
        wait("the banner to say held") { self.phase(app) == "held" }
        XCTAssertFalse(app.id(BridgeChatID.deployNotNow).exists, "held: only Install now is left")
        shoot("install-banner-held")
        app.id(BridgeChatID.deployNow).tap()
        wait("the hold to release") { !self.stub.deployState.held }
        XCTAssertGreaterThan(stub.deployState.secLeft, 0, "a released hold restarts a short countdown")
        wait("the short countdown to end") { self.phase(app) == "installing" }
        XCTAssertFalse(app.id(BridgeChatID.deployNow).exists, "installing: nothing left to press")
        shoot("install-banner-installing")
    }

    /// The panel open (a sheet, portrait): the banner is inside it, once, where the sheet cannot cover it.
    func testInstallBannerShowsInsideTheOpenPanel() throws {
        try XCTSkipUnless(Self.showsDeployBanner, "this app has no .deployBanner")
        let app = launch(.portrait)
        XCTAssertTrue(exists(app, BridgeChatID.panel))
        XCTAssertEqual(app.id(BridgeChatID.panel).value as? String, "sheet")
        stub.startDeploy(inSec: 60)
        let inPanel = self.app(app).descendants(matching: .any).matching(identifier: BridgeChatID.deployBanner)
        XCTAssertTrue(inPanel.firstMatch.waitForExistence(timeout: 15), "inside the panel")
        XCTAssertEqual(app.descendants(matching: .any).matching(identifier: BridgeChatID.deployBanner).count, 1, "one banner, not one under the sheet too")
        shoot("install-banner-in-sheet")
        inPanel.firstMatch.descendants(matching: .any).matching(identifier: BridgeChatID.deployNow).firstMatch.tap()
        wait("Install now to reach the bridge") { self.stub.deployState.secLeft == 0 && !self.stub.deployState.held }
        XCTAssertEqual(stub.deployState.app, appId)
        app.id(BridgeChatID.close).tap()
        XCTAssertTrue(app.id(BridgeChatID.panel).waitForNonExistence(timeout: 5))
        XCTAssertTrue(exists(app, BridgeChatID.deployBanner, timeout: 5), "closed: the app's own banner takes over")
        XCTAssertEqual(phase(app), "installing")
    }

    // MARK: tabs

    func testFrontDeskSendShowsReply() throws {
        try XCTSkipIf(Self.singleAI, "one chat: there is no Front Desk tab")
        stub.queueAskReply("Stub says hello")
        let app = launch()
        send(app, "hello stub")
        XCTAssertTrue(exists(app, BridgeChatID.message(1), timeout: 20), "the reply bubble appears")
        XCTAssertEqual(app.id(BridgeChatID.message(1)).value as? String, "assistant")
        XCTAssertTrue(app.id(BridgeChatID.message(1)).label.contains("Stub says hello"))
        XCTAssertTrue(app.id(BridgeChatID.message(0)).label.contains("hello stub"))
        let posts = stub.requests(method: "POST", pathPrefix: "/v1/chat/completions")
        XCTAssertEqual(posts.count, 1)
        XCTAssertTrue(posts[0].body.contains("hello stub"), "the question is in the request body")
    }

    func testWorkerSendPostsTerminalWithAppId() {
        let app = launch(defaults: ["aiTab": "terminal"])
        if !Self.singleAI {
            XCTAssertTrue(exists(app, BridgeChatID.tabTerminal, timeout: 20), "the stub offers the Worker tab")
            wait("the Worker tab to be selected") { self.selected(app, BridgeChatID.tabTerminal) }
        }
        send(app, "please build it")
        wait("POST /v1/terminal") { !self.stub.requests(method: "POST", pathPrefix: "/v1/terminal").isEmpty }
        let body = stub.requests(method: "POST", pathPrefix: "/v1/terminal")[0].body
        XCTAssertTrue(body.contains("\"app\":\"\(appId)\""), body)
        XCTAssertTrue(body.contains("please build it"), body)
    }

    func testWorkerReplyAndStatusAppear() {
        stub.setWorkerStatus("Reading the code")
        stub.queueWorkerReply("All done here")
        let app = launch(defaults: ["aiTab": "terminal"])
        // The status row is hidden unless it has a warning (2026-12-10): the ⋯ menu's Recent activity opens it.
        XCTAssertTrue(exists(app, BridgeChatID.more, timeout: 20))
        app.id(BridgeChatID.more).tap()
        XCTAssertTrue(exists(app, BridgeChatID.recent, timeout: 10))
        app.id(BridgeChatID.recent).tap()
        XCTAssertTrue(exists(app, BridgeChatID.workerStatus, timeout: 10), "Recent activity brings the status row back")
        wait("the status line") { app.id(BridgeChatID.workerStatus).label.contains("Reading the code") }
        XCTAssertTrue(exists(app, BridgeChatID.message(0), timeout: 20), "the Worker's note arrives")
        XCTAssertTrue(app.id(BridgeChatID.message(0)).label.contains("All done here"))
        XCTAssertEqual(app.id(BridgeChatID.message(0)).value as? String, "note")
        XCTAssertFalse(app.id(BridgeChatID.message(0)).label.contains("from the Worker"), "#664: the time and the words only")
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot()); shot.name = "worker note"; shot.lifetime = .keepAlways; add(shot)
    }

    func testTabSurvivesRelaunch() throws {
        try XCTSkipIf(Self.singleAI, "one chat: there is no tab to keep")
        var app = launch()
        XCTAssertTrue(exists(app, BridgeChatID.tabTerminal, timeout: 20))
        app.id(BridgeChatID.tabTerminal).tap()
        wait("the Worker tab to be selected") { self.selected(app, BridgeChatID.tabTerminal) }
        app.terminate()
        app = launch(defaults: [:], keepState: true)
        XCTAssertTrue(exists(app, BridgeChatID.tabTerminal, timeout: 20))
        wait("the Worker tab to be selected again") { self.selected(app, BridgeChatID.tabTerminal) }
        XCTAssertFalse(selected(app, BridgeChatID.tabAsk))
    }

    // MARK: offline

    func testOfflineBannerShowsWhenBridgeDown() {
        let url = stub.url
        stub.goOffline()
        // The banner needs a bridge this app has seen answer once (BridgeMonitor): seed the stub's own address as seen.
        let app = launch(defaults: ["aiBridgeSeen": url])
        XCTAssertTrue(exists(app, BridgeChatID.offline, timeout: 30), "unreachable + seen before = the offline banner")
    }

    func testOfflineMessageWaitsThenSends() throws {
        let url = stub.url
        stub.goOffline()
        let app = launch(defaults: ["aiBridgeSeen": url])
        XCTAssertTrue(exists(app, BridgeChatID.offline, timeout: 30))
        send(app, "wait for me")
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(stub.requests(method: "POST", pathPrefix: Self.singleAI ? "/v1/terminal" : "/v1/chat/completions").isEmpty, "nothing is sent while offline")
        try stub.goOnline()
        XCTAssertTrue(app.id(BridgeChatID.offline).waitForNonExistence(timeout: 30), "the banner clears once the bridge answers")
        let route = Self.singleAI ? "/v1/terminal" : "/v1/chat/completions"
        wait("the waiting message to be sent", timeout: 30) { !self.stub.requests(method: "POST", pathPrefix: route).isEmpty }
        XCTAssertTrue(stub.requests(method: "POST", pathPrefix: route)[0].body.contains("wait for me"))
    }

    // MARK: the log

    func testSeededHistoryRenders() {
        let ask = [["role": "user", "text": "earlier question"], ["role": "assistant", "text": "earlier answer"]]
        let app = launch(chat: [Self.singleAI ? sessionKey + "-terminal" : sessionKey: ask])
        XCTAssertTrue(exists(app, BridgeChatID.message(1)))
        XCTAssertEqual(app.id(BridgeChatID.message(0)).value as? String, "user")
        XCTAssertTrue(app.id(BridgeChatID.message(0)).label.contains("earlier question"))
        XCTAssertTrue(app.id(BridgeChatID.message(1)).label.contains("earlier answer"))
    }

    // MARK: Clear chat

    /// Clear chat is in the header, far from Send, and takes two taps: the first arms it (no card, nothing cleared),
    /// a second one inside the window clears; left alone it disarms itself (#1009/#1010).
    func testClearChatIsFarFromSendAndNeedsTwoTaps() {
        let rows = [["role": "user", "text": "earlier question"], ["role": "assistant", "text": "earlier answer"]]
        let app = launch(chat: [Self.singleAI ? sessionKey + "-terminal" : sessionKey: rows])
        XCTAssertTrue(exists(app, BridgeChatID.message(1)))
        if app.id(BridgeChatID.settings).waitForExistence(timeout: 3) { return }   // Settings hosts: testClearChatLivesInSettings
        let clear = app.id(BridgeChatID.clear), send = app.id(BridgeChatID.send)
        XCTAssertTrue(clear.waitForExistence(timeout: 5), "Clear chat is there")
        XCTAssertTrue(send.waitForExistence(timeout: 5))
        XCTAssertGreaterThan(send.frame.minY - clear.frame.maxY, 150, "Clear chat is far above Send, not under it")
        func armed() -> Bool { (clear.value as? String) == "Tap again to clear" }

        clear.tap()
        wait("the button to arm") { armed() }
        XCTAssertTrue(app.id(BridgeChatID.message(0)).exists, "one tap clears nothing")
        XCTAssertFalse(app.buttons["Keep"].exists, "no card opens")
        wait("the button to disarm on its own", timeout: 10) { !armed() }
        XCTAssertTrue(app.id(BridgeChatID.message(0)).exists, "still nothing cleared")

        clear.tap()
        wait("the button to arm") { armed() }
        clear.tap()
        XCTAssertTrue(app.id(BridgeChatID.message(0)).waitForNonExistence(timeout: 10), "two taps clear the chat")
        XCTAssertFalse(armed())
        shoot("ai-clear-chat-header")
    }

    /// Where the host shows Settings (the gear), Clear chat is not in the header: it is a row in the Settings sheet, same two
    /// taps, with a footer saying it clears this screen only (#1575).
    func testClearChatLivesInSettings() {
        let rows = [["role": "user", "text": "earlier question"], ["role": "assistant", "text": "earlier answer"]]
        let app = launch(chat: [Self.singleAI ? sessionKey + "-terminal" : sessionKey: rows])
        XCTAssertTrue(exists(app, BridgeChatID.message(1)))
        let gear = app.id(BridgeChatID.settings)
        guard gear.waitForExistence(timeout: 3) else { return }   // a host without Settings keeps the header button (the other test)
        XCTAssertFalse(app.id(BridgeChatID.clear).exists, "no Clear chat in the header")
        gear.tap()
        let row = app.id(BridgeChatID.settingsClear)
        XCTAssertTrue(row.waitForExistence(timeout: 5), "Settings has Clear chat")
        XCTAssertTrue(app.staticTexts["Clears this screen only. Claude on the Mac keeps its context."].exists)
        row.tap()
        wait("the row to arm") { (row.value as? String) == "Tap again to clear" }
        XCTAssertTrue(app.id(BridgeChatID.message(0)).exists, "one tap clears nothing")
        row.tap()
        XCTAssertTrue(app.id(BridgeChatID.message(0)).waitForNonExistence(timeout: 10), "two taps clear the chat")
        shoot("ai-clear-chat-settings")
    }

    func testBadgeShowsUnseenNote() {
        stub.queueWorkerReply("something for you")
        let app = launch(defaults: ["aiOpen": false])
        XCTAssertTrue(exists(app, BridgeChatID.badge, timeout: 10))
        wait("the unseen-note badge", timeout: 30) { (app.id(BridgeChatID.badge).value as? String) == "unread" }
    }

    /// The log's end is on screen: the last numbered message ends inside the transcript.
    private func endOnScreen(_ app: XCUIApplication, last n: Int) -> Bool {
        let m = app.id(BridgeChatID.message(n)), log = app.id(BridgeChatID.transcript)
        guard m.exists, log.exists else { return false }
        return m.frame.maxY <= log.frame.maxY + 1 && m.frame.maxY > log.frame.minY
    }

    func testLatestHiddenAtBottom() throws {
        let app = launch(numbered: true)
        XCTAssertTrue(exists(app, BridgeChatID.message(59)))
        sleep(1)
        XCTAssertTrue(endOnScreen(app, last: 59), "the log opens at its end")
        XCTAssertFalse(app.id(BridgeChatID.latest).exists, "Latest is hidden at the end")
    }

    func testLatestShowsWhenScrolledUp() throws {
        let app = launch(numbered: true)
        XCTAssertTrue(exists(app, BridgeChatID.message(59)))
        sleep(1)
        for _ in 0..<3 { app.id(BridgeChatID.transcript).swipeDown(velocity: .fast) }
        XCTAssertTrue(app.id(BridgeChatID.latest).waitForExistence(timeout: 5), "Latest shows when scrolled up")
        // its own row under the log, never over a bubble's text (to-do #1347)
        let latest = app.id(BridgeChatID.latest).frame, log = app.id(BridgeChatID.transcript).frame
        XCTAssertGreaterThanOrEqual(latest.minY, log.maxY - 1, "Latest \(latest) sits below the log \(log), not on it")
    }

    func testLatestTapScrollsToEnd() throws {
        let app = launch(numbered: true)
        XCTAssertTrue(exists(app, BridgeChatID.message(59)))
        sleep(1)
        for _ in 0..<3 { app.id(BridgeChatID.transcript).swipeDown(velocity: .fast) }
        let latest = app.id(BridgeChatID.latest)
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        latest.tap()
        XCTAssertTrue(latest.waitForNonExistence(timeout: 5), "Latest hides once the end is on screen")
        XCTAssertTrue(endOnScreen(app, last: 59))
    }

    func testLatestStaysHiddenWhenAMessageArrivesAtTheEnd() throws {
        // Two tabs: the Front Desk's reply is row 61. One chat: the routine ack is hidden (a tick), so the sent message is the last row, 60.
        if Self.singleAI { stub.ackTerminalSends() } else { stub.queueAskReply("a reply that lands at the end") }
        let app = launch(numbered: true)
        XCTAssertTrue(exists(app, BridgeChatID.message(59)))
        send(app, "hello from the test")
        let last = Self.singleAI ? 60 : 61
        XCTAssertTrue(exists(app, BridgeChatID.message(last), timeout: 20), "the new rows are up to \(last)")
        sleep(1)
        XCTAssertTrue(endOnScreen(app, last: last), "the new rows are on screen")
        XCTAssertFalse(app.id(BridgeChatID.latest).exists, "Latest stays hidden at the end after new messages")
    }

    // MARK: one chat (singleAI)

    /// No tab bar, no Front Desk; the Worker's old words are gone from the composer; the ack of a send shows in a second or so.
    func testSingleChatHasNoTabsAndShowsTheAckFast() throws {
        try XCTSkipUnless(Self.singleAI, "this app keeps two tabs")
        stub.ackTerminalSends()
        stub.setAI(live: true, seenAt: Date().timeIntervalSince1970 * 1000)
        let app = launch()
        XCTAssertTrue(exists(app, BridgeChatID.composer, timeout: 20))
        XCTAssertFalse(app.id(BridgeChatID.tabAsk).exists, "no Front Desk tab")
        XCTAssertFalse(app.id(BridgeChatID.tabTerminal).exists, "no Worker tab")
        XCTAssertFalse(app.id(BridgeChatID.aiOffline).exists, "the AI is live")
        XCTAssertFalse(app.id(BridgeChatID.advisors).exists, "no model chips in the default view: they live in the \u{22EF} menu")
        XCTAssertFalse(app.id(BridgeChatID.workerStatus).exists, "an idle AI has no status row")
        XCTAssertTrue(exists(app, BridgeChatID.more, timeout: 10), "the \u{22EF} menu holds the model pickers")
        wait("the bridge's choice to load") { !self.stub.requests(method: "GET", pathPrefix: "/v1/terminal-prefs").isEmpty }
        app.id(BridgeChatID.more).tap()
        XCTAssertTrue(exists(app, BridgeChatID.advisors, timeout: 10), "the model pickers stay: they choose the AI's advisors and builders")
        wait("the pickers to show the bridge's choice") { app.id(BridgeChatID.advisors).label.contains("Opus") && app.id(BridgeChatID.builders).label.contains("Sonnet") }
        app.id(BridgeChatID.recent).tap()   // closes the menu; the status row opens on request
        XCTAssertTrue(exists(app, BridgeChatID.workerStatus, timeout: 10), "Recent activity brings the status row back")
        send(app, "hello claude")
        let sentAt = Date()
        XCTAssertTrue(app.id(BridgeChatID.tick(0)).waitForExistence(timeout: 3), "the tick shows right after the send, not on the next 5 s poll")
        XCTAssertLessThan(Date().timeIntervalSince(sentAt), 3)
        XCTAssertEqual(app.id(BridgeChatID.tick(0)).label, "Sent")
        XCTAssertEqual(app.id(BridgeChatID.message(0)).value as? String, "user")
        XCTAssertFalse(app.id(BridgeChatID.message(1)).exists, "the routine ack is a tick, not a note")
        XCTAssertTrue(stub.requests(method: "POST", pathPrefix: "/v1/chat/completions").isEmpty, "nothing goes to the old Ask route")
        let body = stub.requests(method: "POST", pathPrefix: "/v1/terminal")[0].body
        XCTAssertTrue(body.contains("\"app\":\"\(appId)\""), body)
    }

    /// Every inbox note lands in the one chat, whoever it is from.
    func testSingleChatShowsEveryNote() throws {
        try XCTSkipUnless(Self.singleAI, "this app keeps two tabs")
        stub.queueNote("from the terminal", from: "terminal")
        stub.queueNote("from the bridge", from: "bridge")
        stub.queueNote("from the desk", from: "front-desk")
        let app = launch()
        XCTAssertTrue(exists(app, BridgeChatID.message(2), timeout: 30), "all three notes are in the one chat")
        XCTAssertTrue(app.id(BridgeChatID.message(0)).label.contains("from the terminal"))
        XCTAssertTrue(app.id(BridgeChatID.message(1)).label.contains("from the bridge"))
        XCTAssertTrue(app.id(BridgeChatID.message(2)).label.contains("from the desk"))
    }

    func testSingleChatShowsAIOfflineLine() throws {
        try XCTSkipUnless(Self.singleAI, "this app keeps two tabs")
        stub.setAI(live: false, seenAt: Date().addingTimeInterval(-3600).timeIntervalSince1970 * 1000)
        let app = launch()
        XCTAssertTrue(exists(app, BridgeChatID.aiOffline, timeout: 30), "no reader: the line shows")
        XCTAssertTrue(app.id(BridgeChatID.aiOffline).label.hasPrefix("AI offline since "), app.id(BridgeChatID.aiOffline).label)
        stub.setAI(live: true, seenAt: Date().timeIntervalSince1970 * 1000)
        XCTAssertTrue(app.id(BridgeChatID.aiOffline).waitForNonExistence(timeout: 30), "the reader is back: the line goes")
    }

    /// The user: no unseen layout ships. A kept screenshot of the one chat with a note in it.
    func testSingleChatScreenshot() throws {
        try XCTSkipUnless(Self.singleAI, "this app keeps two tabs")
        stub.ackTerminalSends()
        stub.setAI(live: true, seenAt: Date().timeIntervalSince1970 * 1000)
        stub.setWorkerStatus("Reading the code")
        let app = launch()
        send(app, "can you look at the metronome button?")
        XCTAssertTrue(exists(app, BridgeChatID.message(0), timeout: 10))
        stub.queueNote("Looking at the metronome button now.", from: "terminal")   // a real note: the "Claude has #n now." ack is a tick, hidden
        XCTAssertTrue(exists(app, BridgeChatID.message(1), timeout: 30))
        hideKeyboard(app)
        shoot("single chat landscape")
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(exists(app, BridgeChatID.message(1), timeout: 10), "the chat is still there as a sheet")
        sleep(1)
        shoot("single chat portrait")
        XCUIDevice.shared.orientation = .landscapeLeft
    }

    /// Kept screenshots of the three tick states under one sent message: one grey, two grey, two blue.
    func testSingleChatTickScreenshots() throws {
        try XCTSkipUnless(Self.singleAI, "this app keeps two tabs")
        stub.ackTerminalSends()
        stub.setAI(live: true, seenAt: Date().timeIntervalSince1970 * 1000)
        let app = launch()
        send(app, "can you look at the metronome button?")
        XCTAssertTrue(app.id(BridgeChatID.tick(0)).waitForExistence(timeout: 5))
        hideKeyboard(app)
        XCTAssertEqual(app.id(BridgeChatID.tick(0)).label, TickState.sent.label)
        shoot("ticks 1 sent")
        stub.setTicks(delivered: true)
        wait("two grey ticks") { app.id(BridgeChatID.tick(0)).label == TickState.delivered.label }
        shoot("ticks 2 delivered")
        stub.setTicks(delivered: true, read: true)
        wait("two blue ticks") { app.id(BridgeChatID.tick(0)).label == TickState.read.label }
        shoot("ticks 3 read")
    }
}
#endif
