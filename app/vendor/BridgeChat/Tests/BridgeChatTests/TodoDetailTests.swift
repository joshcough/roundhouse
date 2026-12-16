import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// A to-do's detail (#1999, #2000): `from` and `noDetail` decoded tolerantly, the change a branch links, and the phone's
/// sheet closing when its row goes.
@MainActor
final class TodoDetailTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "todo-detail-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func client(_ url: String) -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: url)!, sessionKey: "k")) }
    private func todos(_ json: String) throws -> TodosPage { try JSONDecoder().decode(TodosPage.self, from: Data(json.utf8)) }

    func testDecodesFromAndNoDetail() throws {
        let p = try todos("""
        {"last": 3, "todos": [
          {"id": 3, "title": "Pick the change", "kind": "for-you", "created": 1000, "done": false, "noDetail": true, "from": {"app": "chat", "at": 1000}},
          {"id": 2, "title": "Upload", "detail": "Why: x", "kind": "for-claude", "created": 900, "done": false,
           "from": {"app": "chat", "at": 900, "msg": 1999, "agent": "w1", "label": "Rework run", "repo": "roundhouse", "branch": "todo-detail",
                    "worktree": "/Users/me/wt/cb", "change": "cb!7", "url": "https://example.org/7", "commits": ["abc1234def"], "files": ["a.mjs"]}},
          {"id": 1, "title": "Old", "created": 1, "done": false, "from": {"msg": "x", "url": "javascript:alert(1)", "commits": 5}}
        ]}
        """)
        let rows = try XCTUnwrap(p.todos)
        XCTAssertTrue(rows[0].noDetail); XCTAssertFalse(rows[0].hasDetail); XCTAssertEqual(rows[0].from?.app, "chat")
        XCTAssertFalse(rows[0].from?.hasLinks ?? true)
        let f = try XCTUnwrap(rows[1].from)
        XCTAssertEqual([f.msg.map(String.init), f.agent, f.label, f.repo, f.branch, f.worktree, f.change, f.url],
                       ["1999", "w1", "Rework run", "roundhouse", "todo-detail", "/Users/me/wt/cb", "cb!7", "https://example.org/7"])
        XCTAssertEqual(f.commits.map(TodoFrom.short), ["abc1234"]); XCTAssertEqual(f.files, ["a.mjs"]); XCTAssertTrue(f.hasLinks)
        XCTAssertTrue(rows[1].hasDetail); XCTAssertFalse(rows[1].noDetail)
        let bad = try XCTUnwrap(rows[2].from)
        XCTAssertNil(bad.msg); XCTAssertNil(bad.url, "only an http(s) link is kept"); XCTAssertEqual(bad.commits, [])
        XCTAssertNil(try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 9}"#.utf8)).from, "an older bridge's row: no from")
    }

    /// To-do #283: the parts decode (empty ones dropped) and count as a detail; `code` is monospaced, an unpaired backtick stays.
    func testDecodesThePartsAndInlineCode() throws {
        let t = try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 4, "title": "T", "why": "w", "steps": ["a", "", "b"], "doneWhen": ""}"#.utf8))
        XCTAssertEqual([t.why, t.doneWhen], ["w", nil]); XCTAssertEqual(t.steps, ["a", "b"]); XCTAssertTrue(t.hasParts); XCTAssertTrue(t.hasDetail)
        XCTAssertFalse(try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 5, "title": "Old", "detail": "x"}"#.utf8)).hasParts)
        let a = TodoText.inline("run `npm test` then `x")
        XCTAssertEqual(String(a.characters), "run npm test then `x")
        let code = a.runs.filter { $0.inlinePresentationIntent == .code }.map { String(a[$0.range].characters) }
        XCTAssertEqual(code, ["npm test"])
    }

    /// Msg #882: a step's bare address ("github.com/…", no https://) is a link, opened as https, its comma left out.
    func testABareAddressInAStepIsALink() {
        let addr = "github.com/joshcough/roundhouse/blob/app-store/docs/app-store/checklist.md"
        let a = TodoText.inline("Open \(addr), sections 2-7")
        XCTAssertEqual(String(a.characters), "Open \(addr), sections 2-7")
        XCTAssertEqual(a.runs.compactMap(\.link).map(\.absoluteString), ["https://" + addr])
        XCTAssertEqual(a.runs.filter { $0.link != nil }.map { String(a[$0.range].characters) }, [addr])
        XCTAssertEqual(BubbleText.urls(in: "see http://h.example/a, (example.com/a/b) and README.md"), ["http://h.example/a", "https://example.com/a/b"])
    }

    /// To-do #295: a step's checkbox. The state decodes (an older bridge's row has none: no boxes); an input step waits for
    /// its value and sends it; a tick posts {action: step, step, done, value?} and is drawn at once.
    func testStepTicksPostTheStepAndAnInputStepWaitsForItsValue() async throws {
        let row: [String: Any] = ["id": 7, "title": "Set up", "kind": "for-you", "created": 1.0, "done": false, "steps": ["a", "b", "c"], "stepTicks": true,
                                  "stepState": [["done": false, "tell": false], ["done": false, "tell": true, "input": "Account username"], ["done": false, "tell": false]]]
        let old = try JSONDecoder().decode(TodoItem.self, from: Data(#"{"id": 5, "title": "Old", "steps": ["a"]}"#.utf8))
        XCTAssertFalse(old.stepTicks); XCTAssertEqual(old.stepAt(0), TodoStepState()); XCTAssertNil(old.stepsProgress)
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodos([row])
        let s = TodosStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        XCTAssertEqual(s.todos.first?.stepsProgress, "0/3")
        XCTAssertEqual(s.todos.first?.stepAt(1).input, "Account username")
        await s.tickStep(7, step: 2, done: true, value: "  ")
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/todos/").count, 0, "an input step without its value sends nothing")
        await s.tickStep(7, step: 1, done: true)
        await s.tickStep(7, step: 2, done: true, value: " sam ")
        let bodies = stub.requests(method: "POST", pathPrefix: "/v1/todos/").map { (try? JSONSerialization.jsonObject(with: Data($0.body.utf8))) as? [String: Any] ?? [:] }
        XCTAssertEqual(bodies.count, 2)
        XCTAssertEqual(bodies.map { $0["action"] as? String }, ["step", "step"])
        XCTAssertEqual(bodies.map { $0["step"] as? Int }, [1, 2])
        XCTAssertEqual(bodies.map { $0["value"] as? String }, [nil, "sam"])
    }

    func testTheChangeABranchLinks() throws {
        let changes = ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.changes = changes
        let row = { (from: String) in try XCTUnwrap(try self.todos(#"{"last": 1, "todos": [{"id": 1, "title": "T", "created": 1, "done": false, "from": \#(from)}]}"#).todos?.first) }
        XCTAssertEqual(s.changeID(try row(#"{"change": "stored!1", "branch": "feature/rate-limit"}"#)), "stored!1", "the bridge's link wins")
        XCTAssertNil(s.changeID(try row(#"{"branch": "feature/rate-limit"}"#)), "no Changes rows yet")
        changes.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: ["last": 5, "changes": ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000), "checkedAt": 1000, "names": ["one": "MR", "many": "MRs"]])))
        XCTAssertEqual(s.changeID(try row(#"{"branch": "feature/rate-limit", "repo": "shop-api"}"#)), "shop-api!41")
        XCTAssertNil(s.changeID(try row(#"{"branch": "feature/rate-limit", "repo": "web-app"}"#)), "another repo")
        XCTAssertNil(s.changeID(try row(#"{"branch": "no-such-branch"}"#)))
        XCTAssertEqual(s.changeLinkText("shop-api!41"), "MR !41 Add rate limiter")
    }

    func testAStaleChangeIsGoneNotADeadChip() throws {
        let changes = ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        XCTAssertFalse(s.changeGone("pruned!9"), "no Changes store: never gone")
        s.changes = changes
        XCTAssertFalse(s.changeGone("pruned!9"), "not loaded yet: it may still be there")
        changes.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: ["last": 5, "changes": ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000), "checkedAt": 1000])))
        XCTAssertTrue(s.changeGone("pruned!9"), "loaded and no such row: pruned, drawn as gone")
        XCTAssertFalse(s.changeGone("shop-api!41"), "a row the panel holds is a link")
    }

    func testTheSheetClosesWhenItsRowGoes() throws {
        let s = TodosStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.apply(try todos(#"{"last": 2, "todos": [{"id": 1, "title": "A", "created": 1, "done": false}, {"id": 2, "title": "B", "created": 2, "done": false}]}"#))
        s.sheetRow = 2
        s.apply(try todos(#"{"last": 3, "todos": [{"id": 2, "title": "B", "created": 2, "done": true}]}"#))
        XCTAssertEqual(s.sheetRow, 2, "a tick keeps it open (Not done is in the sheet)")
        s.apply(try todos(#"{"last": 4, "todos": [{"id": 1, "title": "A", "created": 1, "done": false}]}"#))
        XCTAssertNil(s.sheetRow, "deleted elsewhere: the sheet goes")
    }

    func testWhenWords() {
        XCTAssertEqual(TodoDetailView.when(0), "at an unknown time")
        XCTAssertTrue(TodoDetailView.when(Date().timeIntervalSince1970 * 1000).hasSuffix("M"), "today: the time alone, \"9:22 AM\" (to-do #932)")
    }
}
