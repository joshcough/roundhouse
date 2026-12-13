import XCTest
import CoreGraphics
@testable import BridgeChat
import BridgeChatTestSupport

/// The to-do graph (#1980): decoding the bridge's shape, the filters, the layout (ready on top, no overlaps, bends around
/// boxes, few crossings, the same every time, loops safe) and the store (load, an older bridge, state kept across launches).
@MainActor
final class TodoGraphTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "graph-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func fixture() throws -> TodoGraph {
        try JSONDecoder().decode(TodoGraph.self, from: JSONSerialization.data(withJSONObject: TodoGraphFixture.graph(now: 1_000_000_000)))
    }
    private func g(_ ids: [String], _ edges: [(String, String)]) -> TodoGraph {
        TodoGraph(nodes: ids.map { id in TodoGraphNode(id: id, type: "todo", todo: Int(id.dropFirst()) ?? 0, kind: "for-you", title: id, status: "ready") },
                  edges: edges.map { TodoGraphEdge(from: $0.0, to: $0.1) })
    }
    private func assertNoOverlap(_ l: TodoGraphLayout, file: StaticString = #filePath, line: UInt = #line) {
        let fs = l.boxes.sorted { $0.key < $1.key }
        for i in 0..<fs.count { for j in (i + 1)..<max(i + 1, fs.count) {
            XCTAssertFalse(fs[i].value.insetBy(dx: 1, dy: 1).intersects(fs[j].value), "\(fs[i].key) overlaps \(fs[j].key)", file: file, line: line)
        } }
        for (_, f) in l.boxes { XCTAssertTrue(f.minX >= 0 && f.minY >= 0 && f.maxX <= l.size.width && f.maxY <= l.size.height, "inside the drawing", file: file, line: line) }
    }

    func testDecodesTheBridgeShapeAndUnknownKinds() throws {
        let f = try fixture()
        XCTAssertEqual(f.nodes.count, 12); XCTAssertEqual(f.edges.count, 8); XCTAssertEqual(f.days, 7)
        let a = try XCTUnwrap(f.nodes.first { $0.id == "a:w2" })
        XCTAssertTrue(a.isAgent); XCTAssertEqual(a.problem, "stopped"); XCTAssertEqual(a.status, "stopped")
        XCTAssertTrue(try XCTUnwrap(f.nodes.first { $0.id == "t38" }).isDone)
        XCTAssertEqual(f.edges.first { $0.from == "t38" }?.done, true)
        let odd = try JSONDecoder().decode(TodoGraph.self, from: Data(#"{"nodes": [{"id": "review:R9", "type": "review", "label": "Design review"}, {"id": "t1", "todo": 1, "status": "ready", "order": -3}], "edges": [{"from": "review:R9", "to": "t1", "problem": 3}]}"#.utf8))
        XCTAssertEqual(odd.nodes[0].type, "review"); XCTAssertFalse(odd.nodes[0].isTodo); XCTAssertNil(odd.nodes[0].group)
        XCTAssertEqual(odd.nodes[1].type, "todo"); XCTAssertNil(odd.nodes[1].order); XCTAssertEqual(odd.nodes[1].group, "you")
        XCTAssertNil(odd.edges[0].problem); XCTAssertEqual(odd.last, 0)
        XCTAssertEqual(try JSONDecoder().decode(TodoGraph.self, from: Data("{}".utf8)).nodes, [])
    }

    func testFiltersKeepWhatAShownRowWaitsOn() throws {
        let f = try fixture()
        XCTAssertEqual(f.filtered(showDone: true, hidden: []).nodes.count, 12)
        let noDone = f.filtered(showDone: false, hidden: [])
        XCTAssertNil(noDone.nodes.first { $0.id == "t38" }); XCTAssertNil(noDone.edges.first { $0.from == "t38" })
        let mine = f.filtered(showDone: true, hidden: ["claude"])
        XCTAssertEqual(Set(mine.nodes.map(\.id)), ["t41", "t44", "t46", "t48"], "Claude's rows go, and the agents and change only they waited on")
        XCTAssertEqual(mine.edges, [], "no arrow loses an end")
        let claude = f.filtered(showDone: true, hidden: ["you", "open"])
        XCTAssertEqual(Set(claude.nodes.map(\.id)), ["t42", "t43", "t45", "t47", "a:w1", "a:w2", "c:shop-api!41"], "a hidden done blocker of his stays hidden")
    }

    func testLayoutPutsReadyOnTopAndEachRowBelowWhatItWaitsOn() throws {
        let f = try fixture()
        let l = TodoGraphLayout.make(f)
        XCTAssertEqual(l.boxes.count, 12)
        for e in f.edges { XCTAssertLessThan(l.boxes[e.from]!.maxY, l.boxes[e.to]!.minY, "\(e.from) above \(e.to)") }
        XCTAssertEqual(l.boxes["t41"]!.minY, l.boxes["a:w1"]!.minY, "both sources on the part's top layer")
        XCTAssertEqual(l.lone, ["t48"], "a row with no arrow goes to the grid")
        XCTAssertNotNil(l.loneHeaderY)
        XCTAssertGreaterThan(l.boxes["t48"]!.minY, l.loneHeaderY!)
        XCTAssertGreaterThan(l.boxes["t48"]!.minY, l.boxes["t44"]!.maxY, "the grid under the drawing")
        XCTAssertLessThan(l.boxes["t44"]!.minY, l.boxes["t45"]!.minY, "the biggest part first, parts stacked")
        XCTAssertEqual(l.crossings, 0)
        XCTAssertEqual(l.lines.count, 8)
        assertNoOverlap(l)
        XCTAssertLessThan(l.size.width, 2 * TodoGraphLayout.boxW + 3 * TodoGraphLayout.gapX + 2 * TodoGraphLayout.margin + 1, "two boxes wide at most: fits a phone at 80 percent")
        XCTAssertEqual(TodoGraphLayout.make(f), l, "the same graph always lays out the same way")
        XCTAssertEqual(TodoGraphLayout.make(TodoGraph(nodes: f.nodes.reversed(), edges: f.edges.reversed())).boxes, l.boxes, "whatever order the bridge sent")
    }

    func testALongArrowBendsAroundTheBoxesBetween() {
        let l = TodoGraphLayout.make(g(["t1", "t2", "t3"], [("t1", "t2"), ("t2", "t3"), ("t1", "t3")]))
        let long = l.lines.first { $0.from == "t1" && $0.to == "t3" }!
        XCTAssertEqual(long.points.count, 3, "one bend in the middle layer")
        XCTAssertFalse(l.boxes["t2"]!.contains(long.points[1]), "the bend is beside t2, not through it")
        assertNoOverlap(l)
    }

    func testSweepsUndoACrossing() {
        // by number t3 would sit left of t4, but t1 (left) waits only into t4 and t2 into t3
        let l = TodoGraphLayout.make(g(["t1", "t2", "t3", "t4", "t5"], [("t1", "t4"), ("t2", "t3"), ("t5", "t3"), ("t5", "t4")]))
        XCTAssertEqual(l.crossings, 0)
        for e in l.lines { XCTAssertFalse(e.back) }
        assertNoOverlap(l)
    }

    func testAHandEditedLoopStillDraws() {
        let l = TodoGraphLayout.make(g(["t1", "t2", "t3"], [("t1", "t2"), ("t2", "t1"), ("t2", "t3")]))
        XCTAssertEqual(l.boxes.count, 3)
        XCTAssertEqual(l.lines.filter(\.back).count, 1, "the edge that closes the loop is drawn as a side curve")
        assertNoOverlap(l)
        XCTAssertEqual(TodoGraphLayout.make(TodoGraph(nodes: [], edges: [])).size.height, 0)
    }

    func testGridColumnsAndManyLoneRows() {
        let ids = (1...7).map { "t\($0)" }
        let l = TodoGraphLayout.make(g(ids, []), columns: 3)
        XCTAssertEqual(l.lone, ids); XCTAssertEqual(l.lines, [])
        XCTAssertEqual(Set(l.boxes.values.map(\.minY)).count, 3, "7 boxes, 3 a row")
        assertNoOverlap(l)
    }

    func testStoreLoadsFiltersAndKeepsItsStateAcrossLaunches() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let d = defaults()
        let client = { BridgeClient(config: BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k")) }
        let s = TodoGraphStore(makeClient: client, defaults: d)
        XCTAssertFalse(s.isOpen); XCTAssertTrue(s.showDone); XCTAssertTrue(TodoGraphStore.groups.allSatisfy(s.shows))
        await s.load()
        XCTAssertTrue(s.unsupported, "an older bridge: 404")
        stub.setTodoGraph(TodoGraphFixture.graph(now: Date().timeIntervalSince1970 * 1000))
        await s.load()
        XCTAssertFalse(s.unsupported); XCTAssertEqual(s.graph?.nodes.count, 12); XCTAssertTrue(s.hasOpen)
        s.toggle("claude"); s.showDone = false; s.isOpen = true
        XCTAssertEqual(s.shown?.nodes.count, 4)
        let again = TodoGraphStore(makeClient: client, defaults: d)
        XCTAssertTrue(again.isOpen); XCTAssertFalse(again.showDone); XCTAssertFalse(again.shows("claude")); XCTAssertTrue(again.shows("you"))
        again.toggle("claude")
        XCTAssertTrue(again.shows("claude"))
    }
}

extension TodoGraphTests {
    /// Code review of #1980: the graph polls only while the app is active, like the To-do store it belongs to (an open graph
    /// on a Mac in the background, or an on-device-only host, asked the bridge every 5 s).
    func testStorePollsOnlyWhileTheAppIsActive() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setTodoGraph(TodoGraphFixture.graph(now: Date().timeIntervalSince1970 * 1000))
        let client = { BridgeClient(config: BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k")) }
        var active = false
        let todos = TodosStore(makeClient: client, defaults: defaults(), isActive: { active })
        let s = todos.graph
        let asked = { stub.requests.filter { $0.path.hasPrefix("/v1/todos/graph") }.count }
        let task = Task { await s.run() }
        try await Task.sleep(nanoseconds: 1_200_000_000)
        XCTAssertEqual(asked(), 0, "not active: the bridge is never asked")
        XCTAssertFalse(s.loaded)
        active = true
        let until = Date().addingTimeInterval(5)
        while !s.loaded && Date() < until { try await Task.sleep(nanoseconds: 100_000_000) }
        XCTAssertEqual(s.graph?.nodes.count, 12, "active again: it loads on the next tick")
        XCTAssertEqual(asked(), 1)
        task.cancel()
        _ = await task.value
    }

    func testAWideWindowPutsPartsSideBySide() throws {
        let f = try fixture()
        let narrow = TodoGraphLayout.make(f, room: 360), wide = TodoGraphLayout.make(f, room: 1400)
        XCTAssertLessThan(narrow.boxes["t44"]!.maxY, narrow.boxes["t38"]!.minY, "a phone: parts stacked")
        XCTAssertEqual(wide.boxes["t41"]!.minY, wide.boxes["t38"]!.minY, "a wide window: the parts in one row")
        XCTAssertLessThan(wide.size.height, narrow.size.height)
        XCTAssertLessThanOrEqual(wide.size.width, 1400 + 2 * TodoGraphLayout.margin)
        XCTAssertEqual(wide.crossings, 0)
        for (a, fa) in wide.boxes { for (b, fb) in wide.boxes where a < b { XCTAssertFalse(fa.insetBy(dx: 1, dy: 1).intersects(fb), "\(a) overlaps \(b)") } }
    }
}

/// Code review of #1980: the layout is worked out once per (graph, room) and a zoom only scales it; a big board stays
/// bounded and its arrows are drawn in tiles; a tap with nowhere to go leaves the graph open, and a merged change unfolds
/// "Merged and closed"; a cancelled load is not an unreachable bridge.
extension TodoGraphTests {
    private func fan(_ n: Int) -> TodoGraph {
        var nodes = [TodoGraphNode(id: "a:w1", type: "agent", agent: "w1", label: "build")]
        var edges: [TodoGraphEdge] = []
        for i in 1...n {
            nodes.append(TodoGraphNode(id: "t\(i)", type: "todo", todo: i, kind: "for-you", title: "row \(i)", status: "blocked"))
            edges.append(TodoGraphEdge(from: "a:w1", to: "t\(i)"))
        }
        return TodoGraph(nodes: nodes, edges: edges)
    }

    /// Samples every forward arrow as the view draws it (an S-curve per piece) and checks no point falls inside a box other
    /// than its two ends.
    private func assertCurvesMissBoxes(_ l: TodoGraphLayout, file: StaticString = #filePath, line: UInt = #line) {
        for ln in l.lines where !ln.back {
            for i in 1..<ln.points.count {
                let s = ln.points[i - 1], e = ln.points[i], dy = (e.y - s.y) / 2
                let c1 = CGPoint(x: s.x, y: s.y + dy), c2 = CGPoint(x: e.x, y: e.y - dy)
                for k in 1..<20 {
                    let t = CGFloat(k) / 20, u = 1 - t
                    let p = CGPoint(x: u * u * u * s.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * e.x,
                                    y: u * u * u * s.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * e.y)
                    for (id, b) in l.boxes where id != ln.from && id != ln.to && b.insetBy(dx: 2, dy: 2).contains(p) {
                        XCTFail("\(ln.from)→\(ln.to) runs through \(id) at \(p)", file: file, line: line); return
                    }
                }
            }
        }
    }

    private func assertTiled(_ l: TodoGraphLayout, file: StaticString = #filePath, line: UInt = #line) {
        for t in l.tiles {
            XCTAssertLessThanOrEqual(t.rect.width, TodoGraphLayout.tileMax, "tile width", file: file, line: line)
            XCTAssertLessThanOrEqual(t.rect.height, TodoGraphLayout.tileMax, "tile height", file: file, line: line)
            XCTAssertTrue(CGRect(origin: .zero, size: l.size).contains(t.rect), "inside the drawing", file: file, line: line)
        }
        let covered = Set(l.tiles.flatMap(\.lines))
        XCTAssertEqual(covered, Set(l.lines.indices), "every arrow is drawn", file: file, line: line)
        for (i, ln) in l.lines.enumerated() {
            // every piece of the arrow is in a tile that lists it
            for p in ln.points {
                XCTAssertTrue(l.tiles.contains { $0.lines.contains(i) && $0.rect.insetBy(dx: -1, dy: -1).contains(p) },
                              "\(ln.from)→\(ln.to) at \(p) has a tile", file: file, line: line)
            }
        }
    }

    func testMemoLaysOutOncePerGraphAndRoomAndZoomNeverReflows() throws {
        let f = try fixture()
        let memo = TodoGraphLayoutMemo()
        let a = memo.plan(f, viewport: CGSize(width: 390, height: 700))
        let builds = memo.builds
        XCTAssertLessThanOrEqual(builds, 2, "the fit's room, and the room at that fit")
        for _ in 0..<5 { XCTAssertEqual(memo.plan(f, viewport: CGSize(width: 390.3, height: 700)).layout, a.layout) }
        XCTAssertEqual(memo.builds, builds, "the same graph and room: no new layout (a body pass, a poll with nothing new)")
        XCTAssertLessThan(a.fit, 1, "a phone: the drawing is wider than the window, the fit zoom is under 100 percent")
        XCTAssertEqual(a.layout, TodoGraphLayout.make(f, room: (390 / a.fit - 2 * TodoGraphLayout.margin).rounded()),
                       "laid out at the fit zoom's room; a pinch or − / + only scales this")
        var g2 = f; g2.nodes[0].title = "renamed"
        _ = memo.plan(g2, viewport: CGSize(width: 390, height: 700))
        XCTAssertGreaterThan(memo.builds, builds, "a changed graph lays out again")
    }

    func testABigFanOutStaysNarrowAndIsTiled() {
        let g = fan(200)
        let l = TodoGraphLayout.make(g, room: 1000)
        XCTAssertEqual(l.boxes.count, 201)
        let rowW = CGFloat(TodoGraphLayout.maxRow) * (TodoGraphLayout.boxW + TodoGraphLayout.gapX)
        XCTAssertLessThan(l.size.width, rowW + 200, "a layer wraps at \(TodoGraphLayout.maxRow) boxes: \(l.size.width) pt, not 40,000")
        for e in g.edges { XCTAssertLessThan(l.boxes[e.from]!.maxY, l.boxes[e.to]!.minY, "still points down") }
        XCTAssertTrue(l.lines.allSatisfy { !$0.back })
        assertNoOverlap(l)
        assertTiled(l)
        XCTAssertGreaterThan(l.tiles.count, 1, "\(l.size.height) pt tall: more than one canvas")
        // the wrapped rows' arrows share one bend per row, down the row's side: no arrow runs through a box
        assertCurvesMissBoxes(l)
        XCTAssertEqual(Set(l.boxes.filter { $0.key != "a:w1" }.values.map(\.minX)).count, TodoGraphLayout.maxRow, "the wrapped rows line up")
    }

    func testALongChainAndManyPartsAreTiled() {
        let ids = (1...200).map { "t\($0)" }
        let chain = TodoGraphLayout.make(g(ids, (1..<200).map { ("t\($0)", "t\($0 + 1)") }), room: 800)
        XCTAssertGreaterThan(chain.size.height, 8000)
        assertTiled(chain)
        assertNoOverlap(chain)
        var nodes: [TodoGraphNode] = [], edges: [TodoGraphEdge] = []
        for i in 1...200 {
            nodes.append(TodoGraphNode(id: "t\(i)", type: "todo", todo: i, kind: "for-claude", title: "r\(i)", status: "blocked"))
            nodes.append(TodoGraphNode(id: "a:x\(i)", type: "agent", agent: "x\(i)"))
            edges.append(TodoGraphEdge(from: "a:x\(i)", to: "t\(i)"))
        }
        let parts = TodoGraphLayout.make(TodoGraph(nodes: nodes, edges: edges), room: 1200)
        XCTAssertLessThanOrEqual(parts.size.width, 1200 + 2 * TodoGraphLayout.margin)
        assertTiled(parts)
        assertNoOverlap(parts)
    }

    func testATapWithNowhereToGoLeavesTheGraphOpen() throws {
        let todos = TodosStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: defaults())
        let odd = TodoGraphNode(id: "review:R9", type: "review", label: "Design review")
        let agent = TodoGraphNode(id: "a:w1", type: "agent", agent: "w1")
        let change = TodoGraphNode(id: "c:shop-api!30", type: "change", change: "shop-api!30", label: "!30")
        XCTAssertEqual(TodoGraphView.target(TodoGraphNode(id: "t4", type: "todo", todo: 4), store: todos), .todo(4))
        XCTAssertNil(TodoGraphView.target(odd, store: todos), "a wait kind this build does not know")
        XCTAssertNil(TodoGraphView.target(agent, store: todos), "no Agents panel to show it in")
        todos.onShowAgent = { _ in }
        XCTAssertEqual(TodoGraphView.target(agent, store: todos), .agent("w1"))
        XCTAssertNil(TodoGraphView.target(change, store: todos), "no Changes store")
        let changes = ChangesStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: defaults())
        todos.changes = changes
        XCTAssertNil(TodoGraphView.target(change, store: todos), "the bridge holds no changes")
        changes.setHint(5)
        XCTAssertEqual(TodoGraphView.target(change, store: todos), .change("shop-api!30"))

        // a merged change: the lower slot switches, "Merged and closed" unfolds, the row opens and is scrolled to
        let page = try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject:
            ["last": 5, "checkedAt": 1000, "changes": ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000)]))
        changes.apply(page)
        XCTAssertTrue(changes.endedCollapsed)
        changes.reveal("shop-api!30")
        XCTAssertEqual(changes.lower, .changes)
        XCTAssertFalse(changes.endedCollapsed, "Merged and closed unfolds for an ended change")
        XCTAssertTrue(changes.expanded.contains("shop-api!30"))
        XCTAssertEqual(changes.revealed, "shop-api!30")
        changes.endedCollapsed = true
        changes.reveal("shop-api!41")
        XCTAssertTrue(changes.endedCollapsed, "a live change leaves the group as it was")
    }

    func testACancelledLoadIsNotUnreachable() async throws {
        final class Throwing: ChatTransport, @unchecked Sendable {
            let error: Error; let wait: UInt64
            init(_ e: Error, wait: UInt64 = 0) { error = e; self.wait = wait }
            func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
                if wait > 0 { try? await Task.sleep(nanoseconds: wait) }   // ignores the cancel, as a slow socket may
                throw error
            }
        }
        let cfg = BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")
        for e: Error in [URLError(.cancelled), NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled), CancellationError()] {
            let s = TodoGraphStore(makeClient: { BridgeClient(config: cfg, transport: Throwing(e)) }, defaults: defaults())
            await s.load()
            XCTAssertFalse(s.unreachable, "\(e)"); XCTAssertFalse(s.loaded)
        }
        // the graph closed mid-request, and the request then failed some other way: still not unreachable
        let s = TodoGraphStore(makeClient: { BridgeClient(config: cfg, transport: Throwing(URLError(.notConnectedToInternet), wait: 300_000_000)) }, defaults: defaults())
        let task = Task { await s.load() }
        try await Task.sleep(nanoseconds: 50_000_000)
        task.cancel()
        await task.value
        XCTAssertFalse(s.unreachable)
        let live = TodoGraphStore(makeClient: { BridgeClient(config: cfg, transport: Throwing(URLError(.notConnectedToInternet))) }, defaults: defaults())
        await live.load()
        XCTAssertTrue(live.unreachable, "a real failure still says so")
        XCTAssertTrue(BridgeClient.isCancellation(URLError(.cancelled)))
        XCTAssertFalse(BridgeClient.isCancellation(URLError(.timedOut)))
    }
}
