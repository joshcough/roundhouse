import XCTest
@testable import BridgeChat

/// The lanes rules (#2008) against the shared table `tests/fixtures/lanes-layout.json`, which the web board's LanesSpec runs
/// too, plus the sweeps: every width, every hidden set, three orders.
final class LanesTests: XCTestCase {
    static let file = URL(fileURLWithPath: #filePath).deletingLastPathComponent()   // swift/Tests/BridgeChatTests
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        .appendingPathComponent("tests/fixtures/lanes-layout.json")

    static func fixture() throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any])
    }

    /// A fixture layout, read strictly (not through `Lanes.decode`, which the decode cases check).
    func layout(_ any: Any?, file: StaticString = #filePath, line: UInt = #line) throws -> LanesLayout {
        let o = try XCTUnwrap(any as? [String: Any], file: file, line: line)
        XCTAssertEqual(o["v"] as? Int, 1, file: file, line: line)
        let order = try (o["order"] as? [String] ?? []).map { try XCTUnwrap(Lane(rawValue: $0), file: file, line: line) }
        let hidden = try (o["hidden"] as? [String] ?? []).map { try XCTUnwrap(Lane(rawValue: $0), file: file, line: line) }
        var widths: [Lane: Int] = [:]
        for (k, v) in o["widths"] as? [String: Any] ?? [:] { widths[try XCTUnwrap(Lane(rawValue: k), file: file, line: line)] = (v as? NSNumber)?.intValue }
        let last = (o["last"] as? String).flatMap(Lane.init(rawValue:))
        return LanesLayout(order: order, hidden: hidden, widths: widths, last: last)
    }

    func lanes(_ any: Any?) -> [Lane] { (any as? [String] ?? Lane.allCases.map(\.rawValue)).compactMap(Lane.init(rawValue:)) }
    func num(_ any: Any?) -> CGFloat { CGFloat((any as? NSNumber)?.doubleValue ?? 0) }
    func int(_ any: Any?) -> Int? { (any as? NSNumber)?.intValue }

    func testTheRulesMatchTheFixture() throws {
        let rules = try XCTUnwrap(Self.fixture()["rules"] as? [String: Any])
        XCTAssertEqual(rules["lanes"] as? [String], Lane.allCases.map(\.rawValue))
        let mins = try XCTUnwrap(rules["minimums"] as? [String: Int])
        for l in Lane.allCases { XCTAssertEqual(mins[l.rawValue], l.minimum, l.rawValue) }
        XCTAssertEqual(rules["chatDefault"] as? Int, Lanes.chatDefault)
        let th = try XCTUnwrap(rules["thresholds"] as? [String: [String: Int]])
        for t in Lanes.up { XCTAssertEqual(th["up"]?[String(t.lanes)], Int(t.width)) }
        for t in Lanes.down { XCTAssertEqual(th["down"]?[String(t.lanes)], Int(t.width)) }
        let wide = try XCTUnwrap(rules["wide"] as? [String: Any])
        XCTAssertEqual((wide["share"] as? NSNumber)?.doubleValue, Lanes.wideShare)
        XCTAssertEqual(wide["max"] as? Int, Lanes.wideMost)
    }

    func testEveryFixtureCase() throws {
        let cases = try XCTUnwrap(Self.fixture()["cases"] as? [[String: Any]])
        XCTAssertGreaterThan(cases.count, 90)
        var ran = 0
        for c in cases {
            let name = c["name"] as? String ?? "?"
            switch c["kind"] as? String {
            case "capacity":
                XCTAssertEqual(Lanes.capacity(previous: int(c["previous"]), width: num(c["width"])), int(c["expect"]), name)
            case "layout":
                let l = try layout(c["layout"]), e = try XCTUnwrap(c["expect"] as? [String: Any], name)
                let cap = Lanes.capacity(previous: int(c["previous"]), width: num(c["width"]))
                XCTAssertEqual(cap, int(e["capacity"]), name)
                let on = Lanes.onScreen(l, capacity: cap, available: lanes(c["available"]))
                XCTAssertEqual(on, lanes(e["onScreen"]), name)
                XCTAssertEqual(Lanes.widths(l, lanes: on, width: num(c["width"]), grip: num(c["grip"])), e["widths"] as? [Int], name)
            case "action":
                let l = try layout(c["layout"]), a = try XCTUnwrap(c["action"] as? [String: Any], name)
                let lane = (a["lane"] as? String).flatMap(Lane.init(rawValue:))
                let got: LanesLayout
                switch a["do"] as? String {
                case "hide": got = Lanes.hide(l, try XCTUnwrap(lane), available: lanes(a["available"]))
                case "show": got = Lanes.show(l, try XCTUnwrap(lane))
                case "move": got = Lanes.move(l, try XCTUnwrap(lane), right: a["dir"] as? String == "right", available: lanes(a["available"]))
                case "wide": got = Lanes.wide(l, window: num(a["window"]))
                case "resetWidth": got = Lanes.resetWidth(l, try XCTUnwrap(lane))
                case "drag":
                    got = Lanes.drag(l, try XCTUnwrap(lane), to: num(a["to"]), width: num(a["width"]), previous: int(a["previous"]),
                                     available: lanes(a["available"]), grip: num(a["grip"]))
                default: XCTFail("unknown action in \(name)"); continue
                }
                XCTAssertEqual(got, try layout(c["expect"]), name)
            case "decode":
                let data = (c["json"] as? String).map { Data($0.utf8) }
                XCTAssertEqual(Lanes.decode(data), try layout(c["expect"]), name)
            case "migrate":
                if c.keys.contains("swift") {
                    XCTAssertEqual(Lanes.migrate(chatHidden: c["swift"] as? Bool), try layout(c["expect"]), name)
                } else { continue }   // the web's board.chat
            default: XCTFail("unknown kind in \(name)"); continue
            }
            ran += 1
        }
        XCTAssertGreaterThan(ran, 90)
    }

    func testEncodeDecodeRoundTrip() {
        let l = LanesLayout(order: [.agents, .chat, .mrs, .todos], hidden: [.todos], widths: [.chat: 520, .agents: 300], last: .mrs)
        XCTAssertEqual(Lanes.decode(Lanes.encode(l)), l)
        XCTAssertEqual(Lanes.decode(Lanes.encode(.default)), .default)
    }

    // MARK: sweeps

    static let orders: [[Lane]] = [Lane.allCases, [.mrs, .todos, .agents, .chat], [.agents, .chat, .mrs, .todos]]
    static let hiddenSets: [[Lane]] = (0..<16).map { m in Lane.allCases.enumerated().filter { m & (1 << $0.offset) != 0 }.map(\.element) }

    func testSweepWidthsSumToTheRoomAndHoldTheMinimums() {
        for order in Self.orders {
            for hidden in Self.hiddenSets {
                for dragged in [[:], [Lane.chat: 900, .agents: 290], [Lane.todos: 2000]] as [[Lane: Int]] {
                    let l = LanesLayout(order: order, hidden: hidden, widths: dragged)
                    for w in 320...2200 {
                        let width = CGFloat(w)
                        let cap = Lanes.capacity(previous: nil, width: width)
                        for grip in [CGFloat(1), 12] {
                            let on = Lanes.onScreen(l, capacity: cap, available: Lane.allCases)
                            XCTAssertFalse(on.isEmpty)
                            XCTAssertLessThanOrEqual(on.count, cap)
                            let ws = Lanes.widths(l, lanes: on, width: width, grip: grip)
                            XCTAssertEqual(ws.reduce(0, +), w - Int(grip) * (on.count - 1), "\(order) \(hidden) \(w)")
                            if on.count > 1 || w >= 320 {
                                for (lane, x) in zip(on, ws) where on.count > 1 || x >= lane.minimum {
                                    XCTAssertGreaterThanOrEqual(x, lane.minimum, "\(order) \(hidden) \(w) \(lane)")
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    /// Up from 320 to 2200 and back down: each threshold changes the capacity once each way, never back and forth.
    func testSweepCapacityNeverFlaps() {
        var cap: Int? = nil
        var changes: [(Int, Int)] = []
        for w in Array(320...2200) + Array((320...2200).reversed()) {
            let c = Lanes.capacity(previous: cap, width: CGFloat(w))
            if let p = cap, p != c { changes.append((w, c)) }
            cap = c
        }
        XCTAssertEqual(changes.map(\.1), [2, 3, 4, 3, 2, 1])
        XCTAssertEqual(changes.map(\.0), [640, 940, 1240, 1219, 919, 619])
        // Resting on a threshold, a point either way never flips it.
        for (p, w) in [(4, 1230), (4, 1235), (3, 930), (2, 630)] {
            XCTAssertEqual(Lanes.capacity(previous: p, width: CGFloat(w)), p)
            XCTAssertEqual(Lanes.capacity(previous: p - 1, width: CGFloat(w)), p - 1)
        }
    }

    func testHoldingAWidthNeverWritesIt() {
        let l = LanesLayout(widths: [.chat: 600])
        let on = Lanes.onScreen(l, capacity: 4, available: Lane.allCases)
        XCTAssertEqual(Lanes.widths(l, lanes: on, width: 1240, grip: 12).first, 1240 - 36 - 840)
        XCTAssertEqual(l.widths[.chat], 600)   // drawn narrower, saved as dragged
        XCTAssertEqual(Lanes.widths(l, lanes: on, width: 1800, grip: 12).first, 600)
    }
}
