import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The To-do panel's store (#1856): decoding the bridge's shape, command lines in a detail, the order, the panel's state kept
/// across launches (#441), and a poll, a tick and a delete against the StubBridge.
@MainActor
final class TodosTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "todos-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func client(_ url: String) -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: url)!, sessionKey: "k")) }

    func testDecodesTheBridgeShapeAndMissingFields() throws {
        let p = try JSONDecoder().decode(TodosPage.self, from: Data("""
        {"last": 4, "todos": [
          {"id": 2, "title": "Found it", "kind": "result", "created": 2000, "done": false, "rev": 2, "note": 31},
          {"id": 1, "title": "Sign in to Xcode", "detail": "a\\n$ xcodebuild -version", "kind": "for-you", "app": "chat", "created": 1000, "done": true, "doneAt": 3000, "rev": 3}
        ]}
        """.utf8))
        XCTAssertEqual(p.last, 4)
        XCTAssertEqual(p.todos?.map(\.id), [2, 1])
        XCTAssertTrue(p.todos?[0].isResult ?? false)
        XCTAssertEqual(p.todos?[0].note, 31)
        XCTAssertEqual(p.todos?[1].app, "chat")
        XCTAssertEqual(p.todos?[1].doneAt, 3000)
        let u = try JSONDecoder().decode(TodosPage.self, from: Data(#"{"last": 4, "unchanged": true}"#.utf8))
        XCTAssertNil(u.todos); XCTAssertEqual(u.unchanged, true)
        let bare = try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 9}"#.utf8))
        XCTAssertEqual(bare.kind, "unknown", "no kind: not his to-do"); XCTAssertEqual(bare.appTab, .later); XCTAssertFalse(bare.done); XCTAssertFalse(bare.isResult)
    }

    func testCommandLinesInADetail() {
        let l = TodoItem.lines("Open Settings.\n$ xcodebuild -version\n```\nmake a\n\nmake b\n```\nThen tap Allow.")
        XCTAssertEqual(l, [.init(text: "Open Settings.", command: false), .init(text: "xcodebuild -version", command: true),
                           .init(text: "make a", command: true), .init(text: "make b", command: true), .init(text: "Then tap Allow.", command: false)])
    }

    /// #1953: ready rows first (newest first), then blocked ones (next one up in the chain first), then done ones. Only ready
    /// rows are counted.
    func testOrderAndCounts() {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 3, todos: [
            TodoItem(id: 1, title: "old", created: 1), TodoItem(id: 2, title: "result", kind: "result", created: 3),
            TodoItem(id: 3, title: "done", created: 2, done: true, doneAt: 9), TodoItem(id: 4, title: "new", created: 5),
            TodoItem(id: 5, title: "after 6", created: 9, waits: [TodoWait(todo: 6, title: "after 1")], depth: 2),
            TodoItem(id: 6, title: "after 1", created: 6, waits: [TodoWait(todo: 1, title: "old")], blocks: [5], depth: 1),
        ]))
        XCTAssertEqual(s.openTodos.map(\.id), [4, 2, 1, 6, 5], "ready ones, the newest first, then blocked ones by depth")
        XCTAssertEqual(s.ready(.open).map(\.id), [4, 2, 1]); XCTAssertEqual(s.blocked(.open).map(\.id), [6, 5])
        XCTAssertEqual(s.doneTodos.map(\.id), [3])
        XCTAssertEqual(s.forYouCount, 3, "a result to read is for you too; a blocked row is not counted")
        XCTAssertEqual(s.openTitle, "Needs you 3"); XCTAssertEqual(s.doneTitle, "Done 1")
        s.apply(TodosPage(last: 3, unchanged: true))
        XCTAssertEqual(s.todos.count, 6, "an unchanged answer keeps the list")
    }

    func testDecodesWaitsBlocksDepthReadyAt() throws {
        let p = try JSONDecoder().decode(TodosPage.self, from: Data("""
        {"last": 9, "todos": [
          {"id": 3, "title": "Test it", "kind": "for-you", "created": 3, "done": false, "rev": 9, "readyAt": 5000},
          {"id": 2, "title": "Install", "kind": "for-claude", "created": 2, "done": false, "rev": 8, "depth": 1,
           "waits": [{"todo": 1, "title": "Sign in"}, {"agent": "build-1", "label": "Scroll fix", "problem": "stopped"}, {"weird": true}],
           "blocks": [4, 5]}
        ]}
        """.utf8))
        let t = try XCTUnwrap(p.todos)
        XCTAssertEqual(t[0].waits, []); XCTAssertFalse(t[0].isBlocked); XCTAssertEqual(t[0].readyAt, 5000)
        XCTAssertTrue(t[0].nowReady(at: Date(timeIntervalSince1970: 6))); XCTAssertFalse(t[0].nowReady(at: Date(timeIntervalSince1970: 5 + 86_400)))
        XCTAssertTrue(t[1].isBlocked); XCTAssertEqual(t[1].depth, 1); XCTAssertEqual(t[1].blocks, [4, 5])
        XCTAssertEqual(t[1].waits.count, 3, "an unknown wait shape decodes, it does not drop the page")
        XCTAssertEqual(t[1].waits[0].text, "#1 Sign in"); XCTAssertFalse(t[1].waits[0].isAgent)
        XCTAssertEqual(t[1].waits[1].text, "Scroll fix \u{b7} stopped"); XCTAssertTrue(t[1].waits[1].isAgent)
        XCTAssertFalse(t[1].nowReady(), "a blocked row is never Now ready")
        let bad = try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 1, "waits": "x", "blocks": null, "depth": "two"}"#.utf8))
        XCTAssertEqual(bad.waits, []); XCTAssertEqual(bad.blocks, []); XCTAssertEqual(bad.depth, 0)
    }

    /// A tab with only blocked rows has no number on its chip; the header, badge and For you chip still agree.
    func testATabWithOnlyBlockedRowsHasNoNumber() {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 2, todos: [
            TodoItem(id: 1, title: "owed", kind: "for-claude", created: 1, waits: [TodoWait(agent: "a", label: "A")], depth: 1),
            TodoItem(id: 2, title: "his", created: 2, waits: [TodoWait(todo: 1, title: "owed")], depth: 2),
        ]))
        XCTAssertEqual(s.claudeTitle(), "Claude's work"); XCTAssertEqual(s.openTitle, "Needs you"); XCTAssertEqual(s.forYouCount, 0)
        XCTAssertEqual(s.blocked(.open).map(\.id), [2])
    }

    /// Ticking a blocker against the stub: the waiter turns ready (Now ready), moves above the blocked rows, and every count
    /// goes up by one. A local tick re-sorts and keeps blocked rows below ready ones.
    func testTickUnblocksAgainstTheStub() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodos([
            ["id": 1, "title": "Turn on iCloud", "kind": "for-you", "created": 1000.0, "done": false, "blocks": [3]],
            ["id": 2, "title": "Plug in", "kind": "for-you", "created": 2000.0, "done": false],
            ["id": 3, "title": "Test sync", "kind": "for-you", "created": 3000.0, "done": false, "depth": 1,
             "waits": [["todo": 1, "title": "Turn on iCloud"]]],
            ["id": 4, "title": "Test the fix", "kind": "for-you", "created": 4000.0, "done": false, "depth": 1,
             "waits": [["agent": "build-1", "label": "Scroll fix"]]],
        ])
        let s = TodosStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.openTodos.map(\.id), [2, 1, 4, 3])
        XCTAssertEqual(s.forYouCount, 2); XCTAssertEqual(s.openTitle, "Needs you 2")
        await s.act(.done, 2)
        XCTAssertEqual(s.openTodos.map(\.id), [1, 4, 3], "a local tick keeps blocked rows below ready ones")
        await s.act(.undo, 2)
        await s.act(.done, 1)
        await s.poll()
        XCTAssertEqual(s.ready(.open).map(\.id), [3, 2], "the waiter is ready, newest first")
        XCTAssertEqual(s.blocked(.open).map(\.id), [4])
        XCTAssertTrue(s.todos.first { $0.id == 3 }?.nowReady() ?? false, "Now ready")
        XCTAssertEqual(s.forYouCount, 2); XCTAssertEqual(s.openTitle, "Needs you \(s.forYouCount)")
    }

    func testRevealSetsTheRowToScrollTo() {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 1, todos: [TodoItem(id: 7, title: "x", kind: "for-claude")]))
        var shown: String?
        s.onShowAgent = { shown = $0 }
        s.reveal(7)
        XCTAssertEqual(s.revealed, 7); XCTAssertEqual(s.tab, .claude); XCTAssertTrue(s.expanded.contains(7))
        s.onShowAgent?("build-1"); XCTAssertEqual(shown, "build-1")
    }

    /// The user's iPad: the header said "14 for you" and the badge 14 while the For you chip said 15 (one open `result`).
    /// All three are one number: the rows the For you tab shows.
    func testHeaderBadgeAndForYouChipAgree() {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 5, todos: [
            TodoItem(id: 1, title: "by hand", created: 1), TodoItem(id: 2, title: "finding", kind: "result", created: 2),
            TodoItem(id: 3, title: "owed", kind: "for-claude", created: 3), TodoItem(id: 4, title: "later", kind: "open", created: 4),
            TodoItem(id: 5, title: "ticked", created: 5, done: true, doneAt: 9),
            TodoItem(id: 6, title: "blocked", created: 6, waits: [TodoWait(todo: 1, title: "by hand")], depth: 1),
        ]))
        XCTAssertEqual(s.forYouCount, s.ready(.open).count, "header and badge count the ready rows the For you tab shows")
        XCTAssertEqual(s.openTitle, "Needs you \(s.forYouCount)", "the chip says the same number")
        XCTAssertEqual(s.forYouCount, 2, "a blocked row is not counted (#1953)")
    }

    func testForClaudeKindHasItsOwnTab() {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 3, todos: [
            TodoItem(id: 1, title: "mine"), TodoItem(id: 2, title: "owed", kind: "for-claude", created: 2),
            TodoItem(id: 3, title: "owed done", kind: "for-claude", created: 1, done: true, doneAt: 9),
        ]))
        XCTAssertEqual(s.openTodos.map(\.id), [1], "For you leaves out what the assistant owes")
        XCTAssertEqual(s.claudeTodos.map(\.id), [2]); XCTAssertEqual(s.doneTodos.map(\.id), [3], "Done holds both")
        XCTAssertEqual(s.forYouCount, 1, "the button counts only the person's")
        XCTAssertEqual(s.claudeTitle(), "Claude's work 1"); XCTAssertEqual(s.claudeTitle("Ada"), "Ada's work 1")
        s.reveal(2); XCTAssertEqual(s.tab, .claude)
        let old = try? JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 1, "kind": "for-you"}"#.utf8))
        XCTAssertEqual(old?.isForClaude, false, "old items keep working")
    }

    func testOpenKindHasItsOwnTabAndMovesToForYou() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodos([
            ["id": 1, "title": "mine", "kind": "for-you", "created": 1000.0, "done": false],
            ["id": 2, "title": "which icon?", "kind": "open", "created": 2000.0, "done": false],
            ["id": 3, "title": "old kind", "kind": "somethingnew", "created": 500.0, "done": false],
        ])
        let s = TodosStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.openTodos.map(\.id), [1], "For you leaves out open questions and a kind this app does not know (to-do #179)")
        XCTAssertEqual(s.laterTodos.map(\.id), [2, 3]); XCTAssertEqual(s.laterTitle, "Later 2")
        XCTAssertEqual(s.forYouCount, 1, "the button counts only what is for you")
        s.reveal(2); XCTAssertEqual(s.tab, .later)
        await s.act(.foryou, 2)
        XCTAssertEqual(s.laterTodos.map(\.id), [3]); XCTAssertEqual(s.openTodos.map(\.id), [2, 1])
        XCTAssertEqual(stub.todos.first { $0["id"] as? Int == 2 }?["kind"] as? String, "for-you", "and on the bridge")
    }

    func testPanelStateKeptAcrossLaunches() {
        let d = defaults()
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertFalse(s.isOpen); XCTAssertEqual(s.tab, .open, "For you is the default tab"); XCTAssertEqual(s.split, TodosStore.defaultSplit)
        s.apply(TodosPage(last: 1, todos: [TodoItem(id: 5, title: "x")]))
        s.toggle(); s.collapsed = true; s.tab = .done; s.setExpanded(5, true); s.split = 0.95
        XCTAssertEqual(s.split, 0.95)
        let again = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertTrue(again.isOpen); XCTAssertTrue(again.collapsed); XCTAssertEqual(again.tab, .done)
        XCTAssertEqual(again.expanded, [5]); XCTAssertEqual(again.split, 0.8, "a saved divider is held to 20 to 80 percent")
        again.toggle()
        XCTAssertFalse(TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).isOpen)
    }

    func testPollTickUndoDeleteAgainstTheStub() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodos([
            ["id": 1, "title": "Plug in the iPad", "kind": "for-you", "created": 1000.0, "done": false],
            ["id": 2, "title": "Why it scrolled", "kind": "result", "created": 2000.0, "done": false],
        ])
        let s = TodosStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertTrue(s.loaded); XCTAssertFalse(s.unsupported)
        XCTAssertEqual(s.openTodos.map(\.id), [2, 1])

        await s.act(.done, 1)
        XCTAssertEqual(s.doneTodos.map(\.id), [1], "moves to Done at once")
        XCTAssertEqual(stub.todos.first { $0["id"] as? Int == 1 }?["done"] as? Bool, true, "and on the bridge")
        await s.poll()
        XCTAssertEqual(s.doneTodos.map(\.id), [1])

        let r = ReplyRef.about(s.doneTodos[0])
        XCTAssertEqual(r.kind, "todo"); XCTAssertEqual(r.id, 1); XCTAssertEqual(r.who, "To-do #1"); XCTAssertTrue(r.isTodo)

        await s.act(.undo, 1)
        XCTAssertEqual(s.openTodos.map(\.id), [2, 1])
        await s.act(.delete, 2)
        XCTAssertEqual(s.todos.map(\.id), [1])
        XCTAssertEqual(stub.todos.count, 1)
        s.reveal(1)
        XCTAssertTrue(s.isOpen); XCTAssertEqual(s.tab, .open); XCTAssertTrue(s.expanded.contains(1))
    }

    func testARefusedTickIsPutBack() async {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 1, todos: [TodoItem(id: 1, title: "x")]))
        await s.act(.done, 1)
        XCTAssertEqual(s.openTodos.map(\.id), [1], "the Mac did not take it: the row comes back")
        XCTAssertNotNil(s.actionError)
    }

    // MARK: build 2: soft order, collapsible Blocked, Move to ready

    func testDecodesOrder() throws {
        let p = try JSONDecoder().decode(TodosPage.self, from: Data("""
        {"last": 2, "todos": [{"id": 1, "title": "a", "order": 2}, {"id": 2, "title": "b"}, {"id": 3, "title": "c", "order": "x"}]}
        """.utf8))
        XCTAssertEqual(p.todos?.map(\.order), [2, nil, nil], "absent or not a number: no step")
    }

    /// Ready rows with a step come first (ascending), then the rest newest first; blocked rows by depth, then step. Steps are
    /// numbered 1, 2, 3 per tab among the ready rows that have one; a blocked or done row has none.
    func testOrderedWithStepsAndStepNumbersPerTab() {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 3, todos: [
            TodoItem(id: 1, title: "plain old", created: 1), TodoItem(id: 2, title: "step 20", created: 2, order: 20),
            TodoItem(id: 3, title: "step 5", created: 3, order: 5), TodoItem(id: 4, title: "plain new", created: 4),
            TodoItem(id: 5, title: "blocked step", created: 5, waits: [TodoWait(todo: 1, title: "plain old")], depth: 1, order: 1),
            TodoItem(id: 6, title: "blocked", created: 6, waits: [TodoWait(todo: 1, title: "plain old")], depth: 1),
            TodoItem(id: 7, title: "claude step", kind: "for-claude", created: 7, order: 9),
        ]))
        XCTAssertEqual(s.openTodos.map(\.id), [3, 2, 4, 1, 5, 6])
        XCTAssertEqual(s.step(s.todos.first { $0.id == 3 }!, in: .open), 1)
        XCTAssertEqual(s.step(s.todos.first { $0.id == 2 }!, in: .open), 2, "numbered 1, 2, 3, not the stored 5, 20")
        XCTAssertNil(s.step(s.todos.first { $0.id == 4 }!, in: .open))
        XCTAssertNil(s.step(s.todos.first { $0.id == 5 }!, in: .open), "a blocked row has no step number")
        XCTAssertEqual(s.step(s.todos.first { $0.id == 7 }!, in: .claude), 1, "each tab counts its own")
        XCTAssertEqual(TodosStore.ordered(s.todos.reversed()).map(\.id), s.todos.map(\.id), "a local re-sort keeps the bridge's order")
    }

    func testBlockedGroupCollapseKeptAcrossLaunches() {
        let d = defaults()
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertFalse(s.blockedCollapsed, "open by default")
        s.blockedCollapsed = true
        XCTAssertTrue(TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).blockedCollapsed, "kept (#441)")
        s.apply(TodosPage(last: 1, todos: [TodoItem(id: 1, title: "a"), TodoItem(id: 2, title: "b", waits: [TodoWait(todo: 1, title: "a")], depth: 1)]))
        s.reveal(2)
        XCTAssertFalse(s.blockedCollapsed, "revealing a blocked row opens the group")
    }

    /// Move to ready against the stub: the row joins the ready ones at once (Now ready), the row it waited on stops listing
    /// it, and every count goes up by one.
    func testMoveToReadyAgainstTheStub() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodos([
            ["id": 1, "title": "Sign in", "kind": "for-you", "created": 1000.0, "done": false, "blocks": [2]],
            ["id": 2, "title": "Test it", "kind": "for-you", "created": 2000.0, "done": false, "depth": 1, "waits": [["todo": 1, "title": "Sign in"]]],
        ])
        let s = TodosStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.forYouCount, 1); XCTAssertEqual(s.blocked(.open).map(\.id), [2])
        await s.act(.unblock, 2)
        XCTAssertEqual(s.ready(.open).map(\.id), [2, 1], "ready at once, newest first")
        XCTAssertTrue(s.todos.first { $0.id == 2 }!.nowReady())
        XCTAssertEqual(s.forYouCount, 2)
        XCTAssertNil(s.actionError)
        await s.poll()
        XCTAssertEqual(s.blocked(.open).map(\.id), [])
        XCTAssertEqual(s.todos.first { $0.id == 1 }!.blocks, [], "the row it waited on no longer lists it")
    }

    func testARefusedMoveToReadyIsPutBackWithWhy() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodos([
            ["id": 1, "title": "Sign in", "kind": "for-you", "created": 1000.0, "done": false, "blocks": [2]],
            ["id": 2, "title": "Test it", "kind": "for-you", "created": 2000.0, "done": false, "depth": 1, "waits": [["todo": 1, "title": "Sign in"]]],
        ])
        stub.refuseTodoUnblock()
        let s = TodosStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        await s.act(.unblock, 2)
        XCTAssertEqual(s.blocked(.open).map(\.id), [2], "a loopback bridge keeps it to the Mac: the row stays blocked")
        XCTAssertEqual(s.actionError, "Move to ready works only on the Mac for this bridge. Ask Claude to do it.")
    }
}

/// #1977: a to-do may wait on a change. The wait carries the change's id and ref only; the chip joins the title from the
/// Changes rows, and the `changes` hint is read from both answer shapes.
@MainActor
final class TodoChangeWaitTests: XCTestCase {
    func testDecodesAChangeWaitAndItsChipText() throws {
        let t = try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 55, "title": "Review", "waits": [{"change": "shop-api!41", "label": "!41"}, {"change": "s!29", "label": "!29", "problem": "closed"}], "depth": 1}"#.utf8))
        XCTAssertTrue(t.isBlocked)
        XCTAssertEqual(t.waits[0], TodoWait(change: "shop-api!41", label: "!41"))
        XCTAssertTrue(t.waits[0].isChange); XCTAssertFalse(t.waits[0].isAgent)
        XCTAssertEqual(t.waits[0].text, "!41")
        XCTAssertEqual(t.waits[0].changeText(noun: "MR", title: "Add rate limiter"), "MR !41 Add rate limiter")
        XCTAssertEqual(t.waits[1].changeText(noun: "Change", title: nil), "Change !29 \u{b7} closed")
    }

    func testTheHintIsReadFromBothAnswerShapes() throws {
        let full = try JSONDecoder().decode(TodosPage.self, from: Data(#"{"last": 3, "todos": [], "changes": 7}"#.utf8))
        let same = try JSONDecoder().decode(TodosPage.self, from: Data(#"{"last": 3, "unchanged": true, "changes": 8}"#.utf8))
        let none = try JSONDecoder().decode(TodosPage.self, from: Data(#"{"last": 3, "todos": []}"#.utf8))
        XCTAssertEqual([full.changes, same.changes, none.changes], [7, 8, nil])
        let name = "todo-change-\(UUID().uuidString)", d = UserDefaults(suiteName: name)!
        defer { d.removePersistentDomain(forName: name) }
        let s = TodosStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: d)
        var seen: [Int?] = []
        s.onChangesHint = { seen.append($0) }
        s.apply(full); s.apply(same); s.apply(none)
        XCTAssertEqual(seen, [7, 8, nil])
    }

    /// #2012: closesOn and doneNote decode; the row's small line says "closes when … or …" while open, the note once ticked.
    func testDecodesClosesOnAndDoneNote() throws {
        let t = try JSONDecoder().decode(TodoItem.self, from: Data(##"{"id": 4, "title": "T", "closesOn": [{"change": "org/repo#3", "label": "#3", "when": "merged"}, {"change": "x!1", "when": "closed"}, {"change": "y!2", "when": "ended"}, {"agent": "w9", "label": "Scroll fix"}]}"##.utf8))
        XCTAssertEqual(t.closesOn.count, 4)
        XCTAssertEqual(t.closesLine, "closes when change org/repo#3 merged or change x!1 closed unmerged or change y!2 ends or agent \"Scroll fix\" done")
        let d = try JSONDecoder().decode(TodoItem.self, from: Data(##"{"id": 5, "title": "T", "done": true, "doneBy": "auto", "doneNote": "closed by change org/repo#3 merged"}"##.utf8))
        XCTAssertEqual(d.closesLine, "closed by change org/repo#3 merged")
        let old = try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 1, "title": "Old", "closesOn": "x"}"#.utf8))
        XCTAssertEqual(old.closesOn, []); XCTAssertNil(old.closesLine)
        let back = try JSONDecoder().decode(TodoItem.self, from: JSONEncoder().encode(t))
        XCTAssertEqual(back, t, "kept across launches as served")
    }
}
