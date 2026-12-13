import XCTest
@testable import BridgeChat

/// An agent row's links (#2001): the bridge's fields decode (and an older bridge's row without them still does), the MR,
/// its url and the waiting to-dos are joined from the Changes and To-do stores, and only an http(s) link is ever opened.
@MainActor
final class AgentLinksTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "agent-links-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func client() -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }

    func testDecodesTheLinksAndAnOlderRowWithout() throws {
        let a = try JSONDecoder().decode(AgentRun.self, from: Data("""
        {"id": "w1", "label": "Links", "state": "done", "startedAt": 1, "repo": "roundhouse", "branch": "agent-links",
         "worktree": "/Users/x/wt/cb", "change": "Org/cb!41", "commits": ["abc1234", "def5678"], "fromMsg": 2001, "aka": "a0b1"}
        """.utf8))
        XCTAssertEqual([a.repo, a.branch, a.worktree, a.change, a.aka], ["roundhouse", "agent-links", "/Users/x/wt/cb", "Org/cb!41", "a0b1"])
        XCTAssertEqual(a.commits, ["abc1234", "def5678"]); XCTAssertEqual(a.fromMsg, 2001)
        XCTAssertTrue(a.hasLinks); XCTAssertEqual(a.waitIDs, ["w1", "a0b1"])
        let old = try JSONDecoder().decode(AgentRun.self, from: Data(#"{"id": "w2", "label": "Old", "commits": "not a list", "fromMsg": "x"}"#.utf8))
        XCTAssertNil(old.branch); XCTAssertNil(old.commits); XCTAssertNil(old.fromMsg); XCTAssertFalse(old.hasLinks)
    }

    func testOnlyAWebLinkOpens() {
        XCTAssertEqual(AgentLinkInfo.webURL("https://forge.example/cb/-/merge_requests/41")?.host, "forge.example")
        XCTAssertNotNil(AgentLinkInfo.webURL(" http://gitlab.local/x/41 "))
        for bad in ["javascript:alert(1)", "file:///etc/passwd", "demoapp://open", "https://", "ftp://x.y/z", "", "not a url"] {
            XCTAssertNil(AgentLinkInfo.webURL(bad), bad)
        }
        XCTAssertNil(AgentLinkInfo.webURL(nil))
    }

    func testJoinsTheChangeAndTheWaitingTodos() {
        let agents = AgentsStore(makeClient: client, defaults: defaults())
        let changes = ChangesStore(makeClient: client, defaults: defaults())
        let todos = TodosStore(makeClient: client, defaults: defaults())
        agents.changes = changes; agents.todos = todos
        changes.setHint(5)
        changes.apply(ChangesPage(last: 5, changes: [ChangeItem(id: "Org/cb!41", title: "Agent links", state: "merged", ref: "!41", url: "https://forge.example/41"),
                                                     ChangeItem(id: "Org/cb!42", title: "Bad link", ref: "!42", url: "javascript:alert(1)")]))
        todos.apply(TodosPage(last: 3, todos: [
            TodoItem(id: 52, title: "Test on the iPad", created: 1, waits: [TodoWait(agent: "w1", label: "Links")]),
            TodoItem(id: 53, title: "By its Claude id", created: 2, waits: [TodoWait(agent: "a0b1", label: "Links")]),
            TodoItem(id: 54, title: "Done already", created: 3, done: true, waits: [TodoWait(agent: "w1", label: "Links")]),
            TodoItem(id: 55, title: "Someone else's", created: 4, waits: [TodoWait(agent: "w9", label: "Other")]),
        ]))
        let a = AgentRun(id: "w1", label: "Links", state: "done", startedAt: 1, branch: "agent-links", change: "Org/cb!41", aka: "a0b1")
        let l = agents.links(a)
        XCTAssertEqual(l.change?.ref, "!41"); XCTAssertEqual(l.mrURL?.absoluteString, "https://forge.example/41")
        XCTAssertEqual(Set(l.todos.map(\.id)), [52, 53], "open to-dos that wait on its id or its Claude id")
        let bad = agents.links(AgentRun(id: "w2", label: "x", startedAt: 1, change: "Org/cb!42"))
        XCTAssertNil(bad.mrURL, "a non-web url is never offered")
        let missing = agents.links(AgentRun(id: "w3", label: "x", startedAt: 1, change: "Org/cb!99"))
        XCTAssertNil(missing.change); XCTAssertEqual(missing.changeID, "Org/cb!99"); XCTAssertNil(missing.mrURL)
        // a tap on the MR: the Changes panel shows that row in the lower slot
        agents.showChange("Org/cb!41", wide: true)
        XCTAssertEqual(changes.lower, .changes); XCTAssertTrue(changes.expanded.contains("Org/cb!41")); XCTAssertTrue(todos.isOpen)
        // a tap on a waiting to-do: back to the To-do panel on that row
        agents.showTodo(52, wide: true)
        XCTAssertEqual(changes.lower, .todos); XCTAssertTrue(todos.expanded.contains(52))
    }

    func testNoStoresNoLinks() {
        let agents = AgentsStore(makeClient: client, defaults: defaults())
        let l = agents.links(AgentRun(id: "w1", label: "x", startedAt: 1, change: "c!1"))
        XCTAssertNil(l.change); XCTAssertEqual(l.changeID, "c!1"); XCTAssertTrue(l.todos.isEmpty)
    }
}
