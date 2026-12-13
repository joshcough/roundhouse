import XCTest
import CoreGraphics
@testable import BridgeChat
import BridgeChatTestSupport

/// The web board draws the same graph as the app (web board review R5): `tests/fixtures/graph-layout.json` holds graphs
/// and the exact layout `TodoGraphLayout.make` gives them (every box, every line's points, the crossings, the size). This
/// suite checks the file against the Swift layout; the board's PureScript spec checks the same file against its port.
/// `WRITE_GRAPH_FIXTURE=1 swift test --filter TodoGraphSharedFixtureTests` rewrites it (only after a deliberate layout change).
final class TodoGraphSharedFixtureTests: XCTestCase {
    static let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()   // swift/Tests/BridgeChatTests
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tests/fixtures/graph-layout.json")

    static func todo(_ id: Int, _ status: String = "ready", order: Int? = nil) -> [String: Any] {
        var n: [String: Any] = ["id": "t\(id)", "type": "todo", "todo": id, "kind": "for-you", "title": "Row \(id)", "status": status]
        if let order { n["order"] = order }
        return n
    }
    static func cases() -> [[String: Any]] {
        let e: (String, String) -> [String: Any] = { ["from": $0, "to": $1] }
        let fixture = TodoGraphFixture.graph(now: 1_000_000_000)
        return [
            ["name": "the app's fixture, stacked", "room": 0, "columns": 3, "graph": fixture],
            ["name": "the app's fixture, a wide window", "room": 900, "columns": 3, "graph": fixture],
            ["name": "a long arrow bends", "room": 0, "columns": 3, "graph": ["nodes": [todo(1), todo(2, "blocked"), todo(3, "blocked")], "edges": [e("t1", "t2"), e("t2", "t3"), e("t1", "t3")]]],
            ["name": "sweeps undo crossings", "room": 0, "columns": 2, "graph": ["nodes": [todo(1), todo(2), todo(3), todo(4, "blocked"), todo(5, "blocked"), todo(6, "blocked"), todo(7, "blocked", order: 2)],
                "edges": [e("t1", "t6"), e("t2", "t5"), e("t3", "t4"), e("t1", "t4"), e("t3", "t6"), e("t5", "t7"), e("t4", "t7")]]],
            ["name": "a hand-edited loop ends", "room": 0, "columns": 3, "graph": ["nodes": [todo(1, "blocked"), todo(2, "blocked"), todo(3)], "edges": [e("t1", "t2"), e("t2", "t1"), e("t3", "t1"), e("t3", "t3")]]],
            ["name": "only lone rows, a narrow room", "room": 300, "columns": 3, "graph": ["nodes": [todo(9), todo(8), todo(7, order: 1), ["id": "x:odd", "type": "review", "label": "R"]], "edges": [e("t9", "missing")]]],
            ["name": "nothing", "room": 0, "columns": 3, "graph": ["nodes": [], "edges": []]],
        ]
    }

    static func describe(_ l: TodoGraphLayout) -> [String: Any] {
        let r: (CGRect) -> [Double] = { [Double($0.minX), Double($0.minY), Double($0.width), Double($0.height)] }
        var boxes: [String: Any] = [:]
        for (k, v) in l.boxes { boxes[k] = r(v) }
        return ["boxes": boxes,
                "lines": l.lines.map { ["from": $0.from, "to": $0.to, "points": $0.points.map { [Double($0.x), Double($0.y)] }, "done": $0.done, "problem": $0.problem, "back": $0.back] as [String: Any] },
                "lone": l.lone, "loneHeaderY": l.loneHeaderY.map { Double($0) } as Any? ?? NSNull(), "size": [Double(l.size.width), Double(l.size.height)], "crossings": l.crossings]
    }

    func layout(_ c: [String: Any]) throws -> TodoGraphLayout {
        let g = try JSONDecoder().decode(TodoGraph.self, from: JSONSerialization.data(withJSONObject: c["graph"]!))
        return TodoGraphLayout.make(g, columns: c["columns"] as? Int ?? 3, room: CGFloat(c["room"] as? Double ?? Double(c["room"] as? Int ?? 0)))
    }

    func testTheSharedFixtureIsWhatTheAppDraws() throws {
        if ProcessInfo.processInfo.environment["WRITE_GRAPH_FIXTURE"] == "1" {
            var out: [[String: Any]] = []
            for var c in Self.cases() { c["expect"] = Self.describe(try layout(c)); out.append(c) }
            let doc: [String: Any] = ["about": "Graphs and the exact layout TodoGraphLayout.make (swift/Sources/BridgeChat/TodoGraph.swift) gives them. Read by swift TodoGraphSharedFixtureTests and the board's GraphLayoutSpec; written by WRITE_GRAPH_FIXTURE=1 swift test --filter TodoGraphSharedFixtureTests.", "cases": out]
            try JSONSerialization.data(withJSONObject: doc, options: [.prettyPrinted, .sortedKeys]).write(to: Self.file)
        }
        guard let data = try? Data(contentsOf: Self.file) else { throw XCTSkip("no shared fixture beside this package (a vendored copy)") }
        let doc = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let cases = try XCTUnwrap(doc["cases"] as? [[String: Any]])
        XCTAssertEqual(cases.count, Self.cases().count)
        for c in cases {
            let name = c["name"] as? String ?? "?"
            let want = try XCTUnwrap(c["expect"] as? [String: Any]), got = Self.describe(try layout(c))
            XCTAssertEqual(got["crossings"] as? Int, want["crossings"] as? Int, name)
            XCTAssertEqual(got["lone"] as? [String], want["lone"] as? [String], name)
            close(got["size"], want["size"], name + " size")
            close(got["loneHeaderY"], want["loneHeaderY"], name + " loneHeaderY")
            let gb = got["boxes"] as! [String: Any], wb = want["boxes"] as! [String: Any]
            XCTAssertEqual(Set(gb.keys), Set(wb.keys), name)
            for (k, v) in wb { close(gb[k], v, name + " box " + k) }
            let gl = got["lines"] as! [[String: Any]], wl = want["lines"] as! [[String: Any]]
            XCTAssertEqual(gl.count, wl.count, name)
            for (a, b) in zip(gl, wl) {
                XCTAssertEqual([a["from"] as? String, a["to"] as? String], [b["from"] as? String, b["to"] as? String], name)
                for k in ["done", "problem", "back"] { XCTAssertEqual(a[k] as? Bool, b[k] as? Bool, name + " " + k) }
                let ap = a["points"] as! [[Double]], bp = b["points"] as! [[Double]]
                XCTAssertEqual(ap.count, bp.count, name)
                for (p, q) in zip(ap, bp) { close(p, q, name + " line point") }
            }
        }
    }

    private func close(_ a: Any?, _ b: Any?, _ what: String) {
        let na = (a as? [Double]) ?? (a as? Double).map { [$0] } ?? [], nb = (b as? [Double]) ?? (b as? Double).map { [$0] } ?? (b as? [NSNumber])?.map(\.doubleValue) ?? (b as? NSNumber).map { [$0.doubleValue] } ?? []
        XCTAssertEqual(na.count, nb.count, what)
        for (x, y) in zip(na, nb) { XCTAssertEqual(x, y, accuracy: 0.01, what) }
    }
}
