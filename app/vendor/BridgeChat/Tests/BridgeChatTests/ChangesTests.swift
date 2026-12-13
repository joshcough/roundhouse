import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The Changes panel's store (#1977): decoding the bridge's shape, the counts and words, the trees, state kept across
/// launches, and the hint: no request at all before it (home), polling after it, stopping when the list comes back empty.
@MainActor
final class ChangesTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "changes-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func client(_ url: String) -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: url)!, sessionKey: "k")) }
    private func page(_ rows: [[String: Any]], last: Int = 5, names: [String: String]? = nil) throws -> ChangesPage {
        var o: [String: Any] = ["last": last, "changes": rows, "checkedAt": 1000]
        if let names { o["names"] = names }
        return try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: o))
    }

    func testDecodesEveryFieldAndOnlyTheRequiredOnes() throws {
        let now = Date().timeIntervalSince1970 * 1000
        let p = try page(ChangesFixture.rows(now: now), names: ["one": "MR", "many": "MRs"])
        let c = try XCTUnwrap(p.changes?.first { $0.id == "shop-api!41" })
        XCTAssertEqual([c.ref, c.repo, c.title, c.state, c.source, c.target, c.parent, c.pipeline, c.then, c.retargetTo, c.agent, c.agentLabel],
                       ["!41", "shop-api", "Add rate limiter", "open", "feature/rate-limit", "feature/quota-core", "shop-api!40", "failed", "main", "main", "a-limit", "Rate limiter build"])
        XCTAssertEqual(c.depth, 1); XCTAssertEqual(c.kids, ["shop-api!42"]); XCTAssertTrue(c.retarget)
        XCTAssertEqual(c.look, ["comments", "pipeline", "retarget"])
        XCTAssertEqual(c.comments?.open, 3); XCTAssertEqual(c.comments?.latest.count, 4); XCTAssertEqual(c.comments?.latest[2].resolved, true)
        XCTAssertEqual(c.comments?.latest[0].where, "src/limit.ts:88")
        XCTAssertEqual(c.approvals, ChangeApprovals(have: 0, need: 2))
        XCTAssertEqual(p.names, ChangeNames(one: "MR", many: "MRs")); XCTAssertEqual(p.checkedAt, 1000)
        let bare = try JSONDecoder().decode(ChangeItem.self, from: Data(#"{"id": "x!3", "title": "T", "state": "open"}"#.utf8))
        XCTAssertEqual([bare.ref, bare.title, bare.state], ["!3", "T", "open"]); XCTAssertEqual(bare.depth, 0); XCTAssertFalse(bare.retarget)
        XCTAssertTrue(bare.look.isEmpty); XCTAssertFalse(bare.conflicts)
        let odd = try JSONDecoder().decode(ChangeItem.self, from: Data(#"{"id": "plain", "state": "queued-for-merge", "depth": -2, "look": "x"}"#.utf8))
        XCTAssertEqual(odd.state, "queued-for-merge"); XCTAssertTrue(odd.isLive, "an unknown state reads as live"); XCTAssertEqual(odd.ref, "plain"); XCTAssertEqual(odd.depth, 0)
        let u = try JSONDecoder().decode(ChangesPage.self, from: Data(#"{"last": 5, "unchanged": true, "checkedAt": 9}"#.utf8))
        XCTAssertNil(u.changes); XCTAssertEqual(u.unchanged, true)
    }

    func testLookCountNamesTreesAndParentRef() throws {
        let s = ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        XCTAssertEqual([s.one, s.many], ["Change", "Changes"], "no names: Change / Changes")
        s.setHint(5)
        s.apply(try page(ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000), names: ["one": "MR", "many": "MRs"]))
        XCTAssertEqual([s.one, s.many], ["MR", "MRs"])
        XCTAssertEqual(s.lookCount, 1, "only !41 needs a look")
        XCTAssertEqual(s.trees.active.map(\.id), ["shop-api!40", "shop-api!41", "shop-api!42", "web-app#18"], "a merged parent with open kids stays in the tree")
        XCTAssertEqual(s.trees.ended.count, 5); XCTAssertEqual(s.endedCount, 5)
        XCTAssertEqual(s.parentRef(s.row("shop-api!42")!), "!41"); XCTAssertNil(s.parentRef(s.row("web-app#18")!))
        XCTAssertEqual(s.agentText(s.row("shop-api!41")!), "Rate limiter build")
        s.agentName = { $0 == "a-limit" ? "Limiter (live label)" : nil }
        XCTAssertEqual(s.agentText(s.row("shop-api!41")!), "Limiter (live label)", "the live Agents row's label wins")
        XCTAssertEqual(ChangesStore.age(Date().timeIntervalSince1970 * 1000 - 4 * 60_000), "4m ago")
    }

    /// #1997: role decoded (none sent = unknown: to-do #179), the open trees grouped mine / review / watch by their root, the review header's
    /// words from names (default "To review").
    func testRolesGroupUnderTheirHeaders() throws {
        let s = ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.setHint(5)
        s.apply(try page(ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000, review: true), names: ["one": "PR", "many": "PRs"]))
        XCTAssertEqual(s.row("lib-core#7")?.role, "review"); XCTAssertTrue(s.row("lib-core#7")!.isReview)
        XCTAssertEqual(s.row("infra#5")?.role, "watch"); XCTAssertEqual(s.row("web-app#18")?.role, "mine")
        XCTAssertEqual(s.groups.map(\.role), ["mine", "review", "watch"])
        XCTAssertEqual(s.groups[0].rows.map(\.id), ["shop-api!40", "shop-api!41", "shop-api!42", "web-app#18"])
        XCTAssertEqual(s.groups[1].rows.map(\.id), ["lib-core#7"]); XCTAssertEqual(s.groups[2].rows.map(\.id), ["infra#5"])
        XCTAssertEqual([s.header("mine"), s.header("review"), s.header("watch")], [nil, "To review", "Watching"])
        XCTAssertEqual(s.trees.ended.count, 5, "merged and closed rows are not grouped by role")
        s.apply(try page(ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000, review: true), last: 6, names: ["one": "MR", "many": "MRs", "review": "Asked of me"]))
        XCTAssertEqual(s.reviewHeader, "Asked of me")
        // a review row inside one of his trees stays in that tree
        let bare = try JSONDecoder().decode(ChangeItem.self, from: Data(#"{"id": "a#3", "title": "B"}"#.utf8))
        XCTAssertEqual(bare.role, "unknown", "none sent: nobody's, never mine"); XCTAssertEqual(bare.state, "unknown"); XCTAssertNil(ChangesStore.fixMessage(bare))
        let kid = try JSONDecoder().decode(ChangeItem.self, from: Data(#"{"id": "a#2", "title": "K", "state": "open", "role": "review", "depth": 1}"#.utf8))
        XCTAssertEqual(kid.role, "review")
        let back = try JSONDecoder().decode(ChangeItem.self, from: JSONEncoder().encode(kid))
        XCTAssertEqual(back.role, "review", "role survives a round trip")
        s.apply(ChangesPage(last: 7, changes: [ChangeItem(id: "a#1", title: "R"), kid]))
        XCTAssertEqual(s.groups.map(\.role), ["mine"]); XCTAssertEqual(s.groups[0].rows.map(\.id), ["a#1", "a#2"])
        XCTAssertEqual(s.lookCount, 0)
    }

    func testStateKeptAcrossLaunches() {
        let d = defaults()
        let a = ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertFalse(a.available); XCTAssertTrue(a.endedCollapsed, "Merged and closed starts folded"); XCTAssertEqual(a.lower, .todos)
        a.setHint(3); a.lower = .changes; a.isOpen = true; a.setExpanded("shop-api!41", true); a.endedCollapsed = false
        let b = ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d)
        XCTAssertTrue(b.available, "the hint is kept, so the switch is there at the next launch before the first poll")
        XCTAssertEqual(b.lower, .changes); XCTAssertTrue(b.isOpen); XCTAssertEqual(b.expanded, ["shop-api!41"]); XCTAssertFalse(b.endedCollapsed)
        b.setHint(nil)
        XCTAssertFalse(b.available); XCTAssertEqual(b.lower, .todos, "no changes: the slot goes back to To do"); XCTAssertFalse(b.isOpen)
        XCTAssertFalse(ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: d).available)
    }

    /// Home: a bridge with agents and to-dos and no changes. The to-do polls carry no hint, so the store never asks for
    /// /v1/changes (the stub's request log).
    func testNoHintNoRequest() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let now = Date().timeIntervalSince1970 * 1000
        stub.setTodos(ChangesFixture.todos(now: now)); stub.setAgents(ChangesFixture.agents(now: now))
        let d = defaults()
        let todos = TodosStore(makeClient: { self.client(stub.url) }, defaults: d)
        let changes = ChangesStore(makeClient: { self.client(stub.url) }, defaults: d)
        todos.onChangesHint = { changes.setHint($0) }; todos.changes = changes
        let run = Task { await changes.run() }
        for _ in 0..<3 { await todos.poll(); await changes.poll(); try await Task.sleep(nanoseconds: 200_000_000) }
        run.cancel()
        XCTAssertFalse(changes.available)
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/todos").count, 3)
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/changes").count, 0, "no hint: not one /v1/changes request")
    }

    /// The hint arrives on a to-do poll (both answer shapes), the store polls, and an empty list stops it again.
    func testHintStartsPollingAndAnEmptyListStopsIt() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let now = Date().timeIntervalSince1970 * 1000
        stub.setTodos(ChangesFixture.todos(now: now))
        let d = defaults()
        let todos = TodosStore(makeClient: { self.client(stub.url) }, defaults: d)
        let changes = ChangesStore(makeClient: { self.client(stub.url) }, defaults: d)
        todos.onChangesHint = { changes.setHint($0) }; todos.changes = changes
        await todos.poll()
        XCTAssertFalse(changes.available)
        stub.setChanges(ChangesFixture.rows(now: now), names: (one: "MR", many: "MRs"), checkedAt: now - 4 * 60_000)
        await todos.poll()
        XCTAssertTrue(changes.available, "the full answer's hint")
        await changes.poll()
        XCTAssertEqual(changes.changes.count, 9); XCTAssertEqual(changes.many, "MRs"); XCTAssertEqual(changes.checkedText(), "checked 4m ago")
        XCTAssertFalse(changes.stale())
        XCTAssertEqual(todos.todos.first { $0.id == 55 }!.chips.map(\.text), ["MR !41"], "the chip is the bridge's words (no forge text in to-dos)")
        // the unchanged answer carries the hint too: a store that lost it gets it back
        changes.setHint(nil)
        await todos.poll()
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/todos").last.map { $0.path.contains("since=") }, true)
        XCTAssertTrue(changes.available, "the unchanged answer's hint")
        stub.markChangeMerged("shop-api!41")
        await todos.poll(); await changes.poll()
        XCTAssertEqual(changes.row("shop-api!41")?.state, "merged")
        XCTAssertNil(todos.todos.first { $0.id == 55 }?.waits.first, "the wait on it ended")
        XCTAssertTrue(todos.todos.first { $0.id == 55 }!.nowReady())
        stub.setChanges([])
        await changes.poll()
        XCTAssertFalse(changes.available, "an empty list takes the hint away")
        await todos.poll()
        XCTAssertFalse(changes.available, "and the to-do poll no longer carries it")
        let before = stub.requests(method: "GET", pathPrefix: "/v1/changes").count
        await changes.poll()
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/changes").count, before, "stopped: no more requests")
    }
}
