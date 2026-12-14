import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// To do sources (docs/plans/2026-12-11-app-parity.md section 1): the new fields decoded tolerantly, the board's
/// TodosHelpers rules (tag, isJira, isExternal, isCardQuestion, fileName, questionStatus, the From filter and the repo list),
/// canHandAct, the For you count leaving out rows with `ext`, and a refused hand action (400) put back with the bridge's words.
@MainActor
final class TodoSourcesTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "todo-sources-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func client(_ url: String) -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: url)!, sessionKey: "k")) }

    private func decode(_ json: String) throws -> TodoItem { try JSONDecoder().decode(TodoItem.self, from: Data(json.utf8)) }

    // MARK: decode

    func testDecodesTheNewFieldsTolerantly() throws {
        let issue = try decode(#"{"id": 1, "title": "Fix login", "source": "issue", "ext": "issue:github:o/r#12", "repo": "o/r", "url": "https://github.com/o/r/issues/12"}"#)
        XCTAssertEqual(issue.source, "issue"); XCTAssertEqual(issue.ext, "issue:github:o/r#12"); XCTAssertEqual(issue.repo, "o/r")
        XCTAssertEqual(issue.url, "https://github.com/o/r/issues/12")
        let plan = try decode(#"{"id": 2, "title": "Step", "source": "plan", "ext": "plan:o/r:docs/plans/x.md:42", "repo": "o/r", "path": "docs/plans/x.md", "line": 42}"#)
        XCTAssertEqual(plan.path, "docs/plans/x.md"); XCTAssertEqual(plan.line, 42)
        let q = try decode(#"{"id": 3, "title": "Which?", "source": "question", "ext": "question:card:a1", "ask": "a1", "options": ["Yes", "No"], "done": true, "outcome": "timed out"}"#)
        XCTAssertEqual(q.ask, "a1"); XCTAssertEqual(q.options, ["Yes", "No"]); XCTAssertEqual(q.outcome, "timed out")

        let bare = try decode(#"{"id": 9}"#)
        XCTAssertEqual(bare.source, "quick", "no source: a quick row")
        XCTAssertNil(bare.ext); XCTAssertNil(bare.repo); XCTAssertNil(bare.url); XCTAssertNil(bare.path); XCTAssertNil(bare.line)
        XCTAssertNil(bare.ask); XCTAssertEqual(bare.options, []); XCTAssertNil(bare.outcome)

        let odd = try decode(#"{"id": 10, "title": "x", "source": "newer-kind", "url": "javascript:alert(1)", "line": 0, "repo": "", "options": "nope", "ask": 5}"#)
        XCTAssertEqual(odd.source, "unknown", "a source a newer bridge adds is unknown, never quick (convention audit B1)")
        XCTAssertEqual(odd.tag, "Unknown"); XCTAssertFalse(odd.canHandAct); XCTAssertEqual(odd.handActions, [])
        XCTAssertNil(odd.url, "only an http(s) link is kept")
        XCTAssertNil(odd.line); XCTAssertNil(odd.repo); XCTAssertEqual(odd.options, []); XCTAssertNil(odd.ask)
    }

    // MARK: the board's helpers

    func testTagsAndKinds() {
        let jira = TodoItem(id: 1, title: "t", source: "issue", ext: "issue:jira:acme.atlassian.net/ABC-12")
        let gh = TodoItem(id: 2, title: "t", source: "issue", ext: "issue:github:o/r#3")
        let plan = TodoItem(id: 3, title: "t", source: "plan")
        let card = TodoItem(id: 4, title: "t", source: "question", ask: "a1")
        let note = TodoItem(id: 5, title: "t", source: "question")
        let quick = TodoItem(id: 6, title: "t")
        XCTAssertEqual([jira, gh, plan, card, note, quick].map(\.tag), ["Jira", "Issue", "Plan", "Question", "Question", "Quick"])
        XCTAssertEqual([jira, gh, plan, card, note, quick].map(\.isJira), [true, false, false, false, false, false])
        XCTAssertEqual([jira, gh, plan, card, note, quick].map(\.isExternal), [true, true, true, false, false, false])
        XCTAssertEqual([jira, gh, plan, card, note, quick].map(\.isCardQuestion), [false, false, false, true, false, false])
        XCTAssertEqual([jira, gh, plan, card, note, quick].map(\.canHandAct), [false, false, false, false, true, true],
                       "a hand tick only on a quick row and a note question row")
        XCTAssertFalse(TodoItem(id: 7, title: "t", source: "plan", ext: "issue:jira:x/A-1").isJira, "Jira is an issue row only")
    }

    func testFileName() {
        XCTAssertEqual(TodoItem(id: 1, title: "t", source: "plan", path: "docs/plans/multi-tab-board.md", line: 42).fileName, "multi-tab-board.md:42")
        XCTAssertEqual(TodoItem(id: 1, title: "t", source: "plan", path: "README.md").fileName, "README.md")
        XCTAssertNil(TodoItem(id: 1, title: "t").fileName)
    }

    func testQuestionStatus() {
        func q(_ outcome: String?, done: Bool = true, ask: String? = nil, note: String? = nil) -> String? {
            TodoItem(id: 1, title: "t", done: done, source: "question", ask: ask, outcome: outcome, doneNote: note).questionStatus
        }
        XCTAssertEqual(q("answered"), "Answered")
        XCTAssertEqual(q("timed out"), "Timed out")
        XCTAssertEqual(q("withdrawn"), "Withdrawn")
        XCTAssertEqual(q("closed"), "Closed")
        XCTAssertEqual(q("superseded"), "Superseded")
        XCTAssertEqual(q("vanished"), "vanished", "a newer bridge's word as it comes")
        XCTAssertEqual(q(nil), "Done")
        XCTAssertEqual(q(nil, ask: "a1"), "Answered", "an older card row was only ever ticked by its answer")
        XCTAssertEqual(q(nil, note: "answered in the chat"), "Answered")
        XCTAssertNil(q("answered", done: false), "an open row has none")
        XCTAssertNil(TodoItem(id: 1, title: "t", done: true, outcome: "answered").questionStatus, "only question rows")
        XCTAssertTrue(TodoItem.statusIsGood("Answered")); XCTAssertTrue(TodoItem.statusIsGood("Done")); XCTAssertTrue(TodoItem.statusIsGood("Ticked"), "an older bridge's word")
        XCTAssertFalse(TodoItem.statusIsGood("Timed out")); XCTAssertFalse(TodoItem.statusIsGood("Withdrawn"))
    }

    func testFilterAndRepos() {
        let rows = [
            TodoItem(id: 1, title: "q", from: TodoFrom(repo: "o/app")),
            TodoItem(id: 2, title: "i", source: "issue", ext: "issue:github:o/lib#1", repo: "o/lib"),
            TodoItem(id: 3, title: "p", source: "plan", ext: "plan:x", repo: "o/app"),
            TodoItem(id: 4, title: "?", source: "question", ask: "a"),
            TodoItem(id: 5, title: "plain"),
        ]
        func ids(_ s: TodoSource, _ r: String? = nil) -> [Int] { rows.filter { TodoSources.passes(s, repo: r, $0) }.map(\.id) }
        XCTAssertEqual(ids(.all), [1, 2, 3, 4, 5])
        XCTAssertEqual(ids(.quick), [1, 5])
        XCTAssertEqual(ids(.issue), [2])
        XCTAssertEqual(ids(.plan), [3])
        XCTAssertEqual(ids(.question), [4])
        XCTAssertEqual(ids(.all, "o/app"), [1, 3], "a quick row's repo is where it came from")
        XCTAssertEqual(ids(.quick, "o/app"), [1])
        XCTAssertEqual(ids(.all, "nowhere"), [])
        XCTAssertEqual(TodoSources.repos(rows), ["o/app", "o/lib"], "sorted, each once")
        XCTAssertEqual(TodoSource.allCases.map(\.rawValue), ["all", "quick", "issue", "plan", "question"], "the board's ids")
        XCTAssertEqual(TodoSource.allCases.map(\.name), ["All", "Quick", "Issues", "Plans", "Questions"])
    }

    // MARK: the store

    func testTheForYouCountLeavesOutRowsWithExt() {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(TodosPage(last: 1, todos: [
            TodoItem(id: 1, title: "quick", created: 1),
            TodoItem(id: 2, title: "issue", created: 2, source: "issue", ext: "issue:github:o/r#1", repo: "o/r"),
            TodoItem(id: 3, title: "card", created: 3, source: "question", ext: "question:card:a", ask: "a"),
        ]))
        XCTAssertEqual(s.ready(.open).map(\.id), [3, 2, 1], "the list still has them")
        XCTAssertEqual(s.forYouCount, 1, "the For you count and the badge leave out rows with ext, as the bridge's badge")
    }

    /// The bridge refuses a hand action on an issue, plan or card row (400): the row is put back and its words shown.
    func testARefusedHandActionIsPutBackWithTheBridgesWords() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodos([
            ["id": 1, "title": "Fix login", "kind": "for-you", "created": 1000.0, "done": false, "source": "issue",
             "ext": "issue:github:o/r#12", "repo": "o/r", "url": "https://github.com/o/r/issues/12"],
            ["id": 2, "title": "Which build?", "kind": "for-you", "created": 2000.0, "done": false, "source": "question",
             "ext": "question:card:a1", "ask": "a1", "options": ["Debug", "Release"]],
            ["id": 3, "title": "Plug in the iPad", "kind": "for-you", "created": 500.0, "done": false],
        ])
        let s = TodosStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.todos.first { $0.id == 2 }?.options, ["Debug", "Release"])

        await s.act(.done, 1)
        XCTAssertEqual(s.openTodos.map(\.id), [2, 1, 3], "put back")
        XCTAssertEqual(s.actionError, "#1 comes from its issue (o/r); it is done when the issue says so, not by hand")
        await s.act(.delete, 2)
        XCTAssertEqual(s.todos.count, 3, "a refused delete puts the row back")
        XCTAssertEqual(s.actionError, "#2 is a question card: answer it in the chat card (or on the row); it leaves the list when the card closes")
        await s.poll()
        XCTAssertEqual(s.openTodos.map(\.id), [2, 1, 3], "and a later poll does not flip it")

        await s.act(.done, 3)
        XCTAssertNil(s.actionError, "a quick row still ticks")
        XCTAssertEqual(s.doneTodos.map(\.id), [3])
    }
}
