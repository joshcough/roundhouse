import XCTest
@testable import BridgeChat

/// Auto-fix in the native Changes panel (story #327, docs/plans/2026-12-18-autofix.md; to-do #1694): the served shape
/// decodes (and a bad value never loses a page or a row), the chip's words are the web board's, the repos listed and their
/// state are the bridge's, and the chip opens its to-do. Read-only: nothing here writes the switch.
@MainActor
final class AutofixNativeTests: XCTestCase {
    private func defaults() -> UserDefaults { let n = "autofix-native-\(UUID().uuidString)"; return UserDefaults(suiteName: n)! }
    private func client() -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }
    private func store() -> ChangesStore { ChangesStore(makeClient: { self.client() }, defaults: defaults()) }
    private func page(_ json: String) throws -> ChangesPage { try JSONDecoder().decode(ChangesPage.self, from: Data(json.utf8)) }

    // MARK: decoding

    /// tests/contract/served.json's `autofix` section (made by bridge/autofix.mjs autofixServed): the top list and, per row,
    /// the repo key and the chip's state are the bridge's.
    func testTheServedContractDecodes() throws {
        let j = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: ServedContractTests.file)) as? [String: Any])
        let sec = try XCTUnwrap(j["autofix"] as? [String: Any])
        let p = try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(sec["served"])))
        let want = try XCTUnwrap(sec["expect"] as? [String: Any])
        let top = try XCTUnwrap(want["top"] as? [String: Any])
        XCTAssertEqual(p.autofix, ChangesAutofix(max: try XCTUnwrap(top["max"] as? Int), repos: try XCTUnwrap(top["repos"] as? [String])))
        let rows = try XCTUnwrap(want["rows"] as? [[String: Any]]), got = try XCTUnwrap(p.changes)
        XCTAssertEqual(got.map(\.id), rows.map { $0["id"] as? String ?? "" })
        XCTAssertEqual(got.map { $0.autofixRepo ?? "-" }, rows.map { $0["autofixRepo"] as? String ?? "-" })
        XCTAssertEqual(got.map { $0.autofix?.state ?? "-" }, rows.map { $0["chip"] as? String ?? "-" })
        XCTAssertEqual(got.first?.autofix, ChangeAutofix(state: "queued", n: 1, max: 3, todo: 1))
        XCTAssertEqual(rows.compactMap { $0["chip"] as? String }.count, 1, "the seed serves one chip")
    }

    func testAnOlderBridgeServesNoneAndNothingShows() throws {
        let p = try page(#"{"last": 1, "changes": [{"id": "a!1", "title": "T", "state": "open", "role": "mine"}]}"#)
        XCTAssertNil(p.autofix); XCTAssertNil(p.changes?.first?.autofix); XCTAssertNil(p.changes?.first?.autofixRepo)
        let s = store(); s.setHint(1); s.apply(p)
        XCTAssertNil(s.autofixSummary, "no line on an older bridge")
        XCTAssertTrue(s.autofixRepos.isEmpty)
    }

    func testABadValueNeverLosesThePageOrTheRow() throws {
        let p = try page(#"""
        {"last": 2, "autofix": true, "changes": [
          {"id": "a!1", "title": "T", "state": "open", "autofix": "queued"},
          {"id": "a!2", "title": "T", "state": "open", "autofix": {"state": "running", "n": 2}},
          {"id": "a!3", "title": "T", "state": "open", "autofixRepo": 7, "autofix": {"todo": 9}}]}
        """#)
        XCTAssertNil(p.autofix)
        XCTAssertEqual(p.changes?.map(\.id), ["a!1", "a!2", "a!3"])
        XCTAssertNil(p.changes?[0].autofix)
        XCTAssertNil(p.changes?[1].autofix, "no to-do: no chip (nothing to open)")
        XCTAssertEqual(p.changes?[2].autofix, ChangeAutofix(state: "queued", n: 0, max: 3, todo: 9), "missing words read as queued: a to-do exists")
        XCTAssertNil(p.changes?[2].autofixRepo)
        let top = try page(#"{"last": 3, "changes": [], "autofix": {"repos": "x"}}"#)
        XCTAssertEqual(top.autofix, ChangesAutofix(max: 3, repos: []))
    }

    func testARowKeepsItsAutofixThroughASave() throws {
        let c = ChangeItem(id: "a!1", title: "T", autofixRepo: "o/a", autofix: ChangeAutofix(state: "gave-up", n: 3, todo: 44))
        let back = try JSONDecoder().decode(ChangeItem.self, from: JSONEncoder().encode(c))
        XCTAssertEqual(back, c)
    }

    // MARK: words (the web board's ChangesAutofix.chipText)

    func testTheChipSaysTheStateInWords() {
        XCTAssertEqual(ChangeAutofix(state: "queued", n: 1, todo: 815).text, "Auto-fix: to-do #815 waits for Claude (try 1 of 3)")
        XCTAssertEqual(ChangeAutofix(state: "running", n: 2, todo: 815).text, "Auto-fix: Claude is fixing it (to-do #815, try 2 of 3)")
        XCTAssertEqual(ChangeAutofix(state: "gave-up", n: 3, todo: 900).text, "Auto-fix gave up after 3 tries: to-do #900 is yours")
        XCTAssertEqual(ChangeAutofix(state: "later-word", n: 1, todo: 5).text, "Auto-fix: to-do #5 waits for Claude (try 1 of 3)")
        XCTAssertTrue(ChangeAutofix(state: "gave-up", n: 3, todo: 1).gaveUp)
        XCTAssertFalse(ChangeAutofix(state: "running", n: 1, todo: 1).gaveUp)
    }

    // MARK: the store (read-only state)

    func testTheReposAreHisRowsAndTheOnesThatAreOnOnceEachSorted() throws {
        let s = store(); s.setHint(1)
        s.apply(try page(#"""
        {"last": 4, "autofix": {"max": 3, "repos": ["acme/shop-api", "acme/zeta"]}, "changes": [
          {"id": "shop-api#41", "title": "T", "state": "open", "role": "mine", "autofixRepo": "acme/shop-api",
           "autofix": {"state": "queued", "n": 1, "max": 3, "todo": 815}},
          {"id": "web#2", "title": "T", "state": "draft", "role": "mine", "autofixRepo": "Acme/Web"},
          {"id": "SHOP#9", "title": "T", "state": "open", "role": "mine", "autofixRepo": "ACME/SHOP-API"},
          {"id": "other#1", "title": "T", "state": "open", "role": "review"}]}
        """#))
        XCTAssertEqual(s.autofixRepos, ["acme/shop-api", "Acme/Web", "acme/zeta"])
        XCTAssertTrue(s.autofixOn("ACME/shop-api")); XCTAssertTrue(s.autofixOn("acme/zeta")); XCTAssertFalse(s.autofixOn("acme/web"))
        XCTAssertEqual(s.autofixSummary, "Auto-fix: on for acme/shop-api, acme/zeta")
        s.apply(try page(#"{"last": 5, "autofix": {"max": 3, "repos": []}, "changes": [{"id": "web#2", "title": "T", "state": "open", "role": "mine", "autofixRepo": "acme/web"}]}"#))
        XCTAssertEqual(s.autofixSummary, "Auto-fix: off for every repo")
        XCTAssertEqual(s.autofixRepos, ["acme/web"])
        s.apply(try page(#"{"last": 6, "unchanged": true}"#))
        XCTAssertEqual(s.autofixSummary, "Auto-fix: off for every repo", "an unchanged answer keeps it")
        s.apply(try page(#"{"last": 7, "changes": []}"#))
        XCTAssertNil(s.autofix, "no rows: the panel goes, and its auto-fix state with it")
    }

    func testTheChipOpensItsTodo() throws {
        let s = store(); s.setHint(1)
        s.apply(try page(#"{"last": 1, "changes": [{"id": "a!1", "title": "T", "state": "open", "role": "mine", "autofix": {"state": "running", "n": 1, "max": 3, "todo": 815}}, {"id": "a!2", "title": "T", "state": "open", "role": "mine"}]}"#))
        var opened: [Int] = []
        s.openAutofixTodo(try XCTUnwrap(s.row("a!1")))   // no window: nothing, no crash
        s.openTodo = { opened.append($0) }
        s.openAutofixTodo(try XCTUnwrap(s.row("a!1")))
        s.openAutofixTodo(try XCTUnwrap(s.row("a!2")))   // no chip: nothing
        XCTAssertEqual(opened, [815])
    }

    /// The window wires the chip to the To-do panel: the row it names opens there (or waits for the page that holds it).
    func testTheWindowOpensTheChipsTodoInToDo() throws {
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, directory: tmpDir(),
                              defaults: UserDefaults(suiteName: "autofix-window-" + UUID().uuidString)!)
        m.changes.setHint(1)
        m.changes.apply(try page(#"{"last": 1, "changes": [{"id": "a!1", "title": "T", "state": "open", "role": "mine", "autofix": {"state": "queued", "n": 1, "max": 3, "todo": 815}}]}"#))
        m.changes.lower = .changes
        m.changes.openAutofixTodo(try XCTUnwrap(m.changes.row("a!1")))
        XCTAssertEqual(m.todos.pendingReveal, 815, "no page holds #815 yet: it opens once one does")
        XCTAssertEqual(m.changes.lower, .todos, "the lower slot shows To do")
    }
}
