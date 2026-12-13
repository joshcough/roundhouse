import XCTest
@testable import BridgeChat

/// Hide chat (#1988), now the Chat lane hidden (#2008): a host that offers it hides the chat lane; the choice is kept per
/// device in the lanes layout, notes that arrive while the lane is off screen are unread and counted on the Chat button
/// (across a relaunch), and bringing it back marks them seen. Hosts that do not offer it never fold.
@MainActor
final class HideChatTests: XCTestCase {
    private func make(offers: Bool = true, defaults: UserDefaults? = nil, dir: URL? = nil,
                      transport: FakeTransport = FakeTransport { _, _ in (200, ["{}"]) }) -> (AIWindowModel, UserDefaults, URL) {
        let h = FakeHost(); h.single = true; h.hideChat = offers
        let d = defaults ?? UserDefaults(suiteName: "hide-" + UUID().uuidString)!
        let folder = dir ?? tmpDir()
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "chat-app")
        let m = AIWindowModel(host: h, sessionKey: "chat-app", config: { c }, transport: transport,
                              directory: folder, defaults: d, clock: { Date(timeIntervalSince1970: 1_790_000_100) })
        return (m, d, folder)
    }

    private func note(_ id: Int, _ text: String) -> InboxNote { InboxNote(id: id, text: text, t: nil, from: "terminal") }

    func testOnlyAHostThatOffersItHides() {
        let (m, d, _) = make(offers: false)
        XCTAssertFalse(m.hideChatOffered)
        m.setChatHidden(true)
        XCTAssertFalse(m.chatHidden)
        XCTAssertFalse(d.bool(forKey: AIWindowModel.chatHiddenKey))
        d.set(true, forKey: AIWindowModel.chatHiddenKey)
        XCTAssertFalse(make(offers: false, defaults: d).0.chatHidden, "a stored choice is ignored where it is not offered")
    }

    /// Lanes (#2008): hiding is the Chat lane hidden, kept in the lanes layout; it never opens or closes another panel (their
    /// open state is the compact sheets', and writing it would pop them when the window narrows).
    func testHidingIsKeptAndNeverTouchesThePanels() {
        let (m, d, dir) = make()
        m.agents.mode = .closed
        m.todos.isOpen = false
        m.toggleChatHidden()
        XCTAssertTrue(m.chatHidden)
        XCTAssertTrue(m.lanes.layout.isHidden(.chat))
        XCTAssertEqual(m.agents.mode, .closed)
        XCTAssertFalse(m.todos.isOpen)
        XCTAssertFalse(m.changes.isOpen)
        XCTAssertTrue(make(defaults: d, dir: dir).0.chatHidden, "a relaunch comes back hidden (#441)")
        m.toggleChatHidden()
        XCTAssertFalse(make(defaults: d, dir: dir).0.chatHidden)
        XCTAssertEqual(m.agents.mode, .closed)
        XCTAssertFalse(m.todos.isOpen)
    }

    func testNotesWhileFoldedAreCountedAndUnreadUntilShown() {
        let (m, _, _) = make()
        m.onNotes([note(1, "before")])
        m.setVisible(true)
        XCTAssertFalse(m.hasUnread)
        m.setChatHidden(true)
        m.setChatFolded(true)
        XCTAssertEqual(m.foldedUnread, 0)
        m.onNotes([note(2, "one"), note(3, "two")])
        XCTAssertEqual(m.foldedUnread, 2)
        XCTAssertTrue(m.hasUnread, "the window is on screen but the chat is folded")
        m.setChatHidden(false)
        m.setChatFolded(false)
        XCTAssertEqual(m.foldedUnread, 0)
        XCTAssertFalse(m.hasUnread, "unfolding shows them")
    }

    func testHisOwnMessagesAreNotCounted() async {
        let (m, _, _) = make(transport: FakeTransport { req, _ in
            (200, [(req.url?.path ?? "").hasSuffix("/v1/terminal") ? "{\"id\":7}" : "{}"])
        })
        m.setChatHidden(true)
        m.setChatFolded(true)
        m.draft = "mine"
        await m.send()?.value
        XCTAssertEqual(m.terminal.messages.map(\.role), [.user])
        m.onNotes([note(4, "reply")])
        XCTAssertEqual(m.foldedUnread, 1)
    }

    func testTheCountSurvivesARelaunch() {
        let (m, d, dir) = make()
        m.onNotes([note(1, "seen")])
        m.setChatHidden(true)
        m.setChatFolded(true)
        m.onNotes([note(2, "new"), note(3, "newer")])
        let (again, _, _) = make(defaults: d, dir: dir)
        XCTAssertEqual(again.foldedUnread, 0, "not folded until the window says so")
        again.setChatFolded(true)
        XCTAssertEqual(again.foldedUnread, 2, "the mark from before the relaunch, not a new one")
    }

    func testANarrowWindowNeverFoldsSoNothingIsCounted() {
        let (m, _, _) = make()
        m.setVisible(true)
        m.setChatHidden(true)   // hidden, but the window (a phone, a narrow split) shows the chat: it never calls setChatFolded(true)
        m.onNotes([note(5, "x")])
        XCTAssertEqual(m.foldedUnread, 0)
        XCTAssertFalse(m.hasUnread)
    }

    /// Code review of #1988: folded, quit, reopened where the chat shows (a narrow window): he has read it, so the old mark
    /// must not come back as a count when the window widens and folds again.
    func testAMarkFromBeforeIsDroppedOnceTheChatIsSeen() {
        let (m, d, dir) = make()
        m.onNotes([note(1, "seen")])
        m.setChatHidden(true)
        m.setChatFolded(true)
        m.onNotes([note(2, "new"), note(3, "newer")])
        let (again, _, _) = make(defaults: d, dir: dir)
        again.setChatFolded(false)   // the window opens narrow: the chat is on screen
        again.setVisible(true)
        XCTAssertNil(d.data(forKey: AIWindowModel.foldMarkKey), "read, so the mark goes")
        again.setChatFolded(true)    // widened: folds again
        XCTAssertEqual(again.foldedUnread, 0, "nothing new since he read them")
        again.onNotes([note(4, "after")])
        XCTAssertEqual(again.foldedUnread, 1)
    }

    /// Code review of #1988: Ask about this on an Agents or To-do row needs the box and the quote above it, which are the
    /// chat's: asking from the folded window brings the chat back instead of filling a box nobody sees.
    func testAskAboutARowShowsTheChat() {
        let (m, _, _) = make()
        m.setVisible(true)
        m.setChatHidden(true)
        m.setChatFolded(true)
        m.ask(about: TodoItem(id: 12, title: "ship it", created: 1))
        XCTAssertFalse(m.chatHidden)
        XCTAssertEqual(m.replyingTo?.id, 12)
        XCTAssertEqual(m.focusBox, 1)
    }
}

/// Lanes (#2008): the #1988 build's opened panels are put back once at launch; folding never touches them again. The choice
/// and the Chat button's mark are kept per chat.
extension HideChatTests {
    func testThePanelsHidingOpenedGoBackOnceAtLaunch() {
        let d = UserDefaults(suiteName: "hide-" + UUID().uuidString)!
        let before = try! JSONEncoder().encode(AIWindowModel.PanelsBefore(agents: "collapsed", todos: false))
        d.set(before, forKey: AIWindowModel.panelsBeforeKey(for: "chat-app"))
        d.set(AgentsPanelMode.open.rawValue, forKey: AgentsStore.modeKey)   // what #1988's hiding opened
        d.set(true, forKey: TodosStore.openKey)
        d.set(true, forKey: AIWindowModel.chatHiddenKey(for: "chat-app"))
        let (m, _, dir) = make(defaults: d)
        XCTAssertEqual(m.agents.mode, .collapsed, "as before hiding: a compact window pops no sheet")
        XCTAssertFalse(m.todos.isOpen)
        XCTAssertNil(d.data(forKey: AIWindowModel.panelsBeforeKey(for: "chat-app")))
        XCTAssertTrue(m.chatHidden, "his hidden chat carries over (Q10)")
        m.todos.isOpen = true
        XCTAssertTrue(make(defaults: d, dir: dir).0.todos.isOpen, "only once")
    }

    func testFoldingNeverTouchesThePanels() {
        let (m, _, _) = make()
        m.agents.mode = .closed
        m.todos.isOpen = false
        m.setChatHidden(true)
        m.setChatFolded(true)
        m.setChatFolded(false)
        m.setChatFolded(true)
        m.setChatHidden(false)
        m.setChatFolded(false)
        XCTAssertEqual(m.agents.mode, .closed)
        XCTAssertFalse(m.todos.isOpen)
    }

    func testTheChoiceIsKeptPerChat() {
        let d = UserDefaults(suiteName: "hide-" + UUID().uuidString)!
        let h = FakeHost(); h.single = true; h.hideChat = true
        func model(_ key: String) -> AIWindowModel {
            let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: key)
            return AIWindowModel(host: h, sessionKey: key, config: { c }, transport: FakeTransport { _, _ in (200, ["{}"]) },
                                 directory: tmpDir(), defaults: d, clock: { Date(timeIntervalSince1970: 1_790_000_100) })
        }
        let one = model("chat-one")
        one.setChatHidden(true)
        one.setChatFolded(true)
        XCTAssertEqual(Lanes.decode(d.data(forKey: LanesStore.key(for: "chat-one"))).hidden, [.chat])
        XCTAssertNotNil(d.data(forKey: AIWindowModel.foldMarkKey(for: "chat-one")))
        XCTAssertFalse(model("chat-two").chatHidden, "another chat keeps its own choice")
        XCTAssertNil(d.data(forKey: AIWindowModel.foldMarkKey(for: "chat-two")))
        XCTAssertTrue(model("chat-one").chatHidden)

        // the first build's device-wide keys: copied to a chat that has none, once
        let old = UserDefaults(suiteName: "hide-" + UUID().uuidString)!
        old.set(true, forKey: AIWindowModel.chatHiddenKey)
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "chat-app")
        let m = AIWindowModel(host: h, sessionKey: "chat-app", config: { c }, transport: FakeTransport { _, _ in (200, ["{}"]) },
                              directory: tmpDir(), defaults: old, clock: { Date() })
        XCTAssertTrue(m.chatHidden, "an upgrade keeps his choice")
        m.setChatHidden(false)
        XCTAssertFalse(make(defaults: old).0.chatHidden, "and the old key never overrides the chat's own again")
    }
}
