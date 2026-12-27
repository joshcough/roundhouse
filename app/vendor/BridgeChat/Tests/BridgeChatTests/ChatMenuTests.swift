import SwiftUI
import XCTest
@testable import BridgeChat

@MainActor final class ChatMenuTests: XCTestCase {
    private var log: [String] = []
    private var closes = 0

    private func open(@ChatMenuBuilder _ content: @escaping () -> [ChatMenuItem]) -> ChatMenuModel {
        let m = ChatMenuModel(content: content)
        m.onClose = { [self] a in closes += 1; a?() }
        return m
    }
    private func line(_ m: ChatMenuModel, _ title: String) -> String { m.lines.first { $0.item.title == title }!.id }
    private func lit(_ m: ChatMenuModel) -> String? { m.lines.first { $0.id == m.lit }?.item.title }

    private func sample() -> ChatMenuModel {
        open {
            ChatMenuRow("Cut") { self.log.append("cut") }
            ChatMenuRow("Copy") { self.log.append("copy") }
            ChatMenuRow("Paste") { self.log.append("paste") }.disabled(true)
            ChatMenuDivider()
            ChatSubmenu("More") { ChatMenuRow("Deep", checked: true) { self.log.append("deep") }; ChatMenuRow("Deeper", checked: false) {} }
            ChatMenuRow("Delete", role: .destructive) { self.log.append("delete") }
        }
    }

    func testAPickClosesThenRuns() {
        let m = sample()
        m.pick(line(m, "Copy"))
        XCTAssertEqual(log, ["copy"]); XCTAssertEqual(closes, 1)
    }

    func testADisabledRowDoesNothingAndIsSkippedByTheKeyboard() {
        let m = sample()
        m.pick(line(m, "Paste"))
        XCTAssertEqual(closes, 0); XCTAssertEqual(log, [])
        m.move(1); XCTAssertEqual(lit(m), "Cut")
        m.move(1); m.move(1); XCTAssertEqual(lit(m), "More")
        m.move(1); m.move(1); XCTAssertEqual(lit(m), "Delete")
        m.pickLit(); XCTAssertEqual(log, ["delete"])
    }

    func testChoicesShowTheCheckAndSet() {
        var v = 4
        let b = Binding(get: { v }, set: { v = $0 })
        let m = open { ChatMenuChoices(selection: b, options: [(3, "three"), (4, "four")], id: "beats") }
        XCTAssertEqual(m.lines.map(\.item.checked), [false, true])
        XCTAssertEqual(m.lines.map(\.item.id), ["beats.three", "beats.four"])
        XCTAssertEqual(m.reveal, line(m, "four"), "opens at the one that is set")
        m.pick(line(m, "three"))
        XCTAssertEqual(v, 3); XCTAssertEqual(closes, 1)
    }

    func testASubmenuUnfoldsInPlace() {
        let m = sample(), more = line(m, "More")
        m.pick(more)
        XCTAssertEqual(closes, 0)
        XCTAssertEqual(m.lines.map(\.item.title), ["Cut", "Copy", "Paste", "", "More", "Deep", "Deeper", "Delete"])
        XCTAssertEqual(m.lines[5].depth, 1); XCTAssertTrue(m.lines[5].checkColumn); XCTAssertFalse(m.lines[0].checkColumn)
        m.light(line(m, "Deeper"), by: .keyboard)
        m.foldLit(); XCTAssertEqual(lit(m), "More"); XCTAssertEqual(m.lines.count, 6)
        m.unfoldLit(); m.pick(line(m, "Deep")); XCTAssertEqual(log, ["deep"])
    }

    func testTypeToFind() {
        let m = sample(), t = Date()
        m.type("c", at: t); XCTAssertEqual(lit(m), "Cut")
        m.type("c", at: t.addingTimeInterval(0.2)); XCTAssertEqual(lit(m), "Copy", "the same letter again: the next one")
        m.type("d", at: t.addingTimeInterval(2)); m.type("e", at: t.addingTimeInterval(2.2)); XCTAssertEqual(lit(m), "Delete")
        m.type("x", at: t.addingTimeInterval(5)); XCTAssertEqual(lit(m), "Delete", "no such row: nothing moves")
        m.type("c", at: t.addingTimeInterval(8)); m.type("o", at: t.addingTimeInterval(8.1)); XCTAssertEqual(lit(m), "Copy")
    }

    func testPressDragRelease() {
        let m = sample()
        m.panelFrame = CGRect(x: 0, y: 0, width: 200, height: 260)
        for (i, l) in m.lines.enumerated() { m.frames[l.id] = CGRect(x: 6, y: 6 + CGFloat(i) * 44, width: 188, height: 44) }
        m.drag(to: CGPoint(x: 50, y: 60)); XCTAssertEqual(lit(m), "Copy")
        m.drag(to: CGPoint(x: 50, y: 110)); XCTAssertNil(m.lit, "not a disabled row")
        m.point(at: CGPoint(x: 50, y: 20)); XCTAssertEqual(lit(m), "Cut"); m.point(at: nil); XCTAssertNil(m.lit, "the pointer left")
        m.move(1); m.point(at: nil); XCTAssertEqual(lit(m), "Cut", "the keyboard's light stays")
        m.drag(to: CGPoint(x: 400, y: 60)); m.release()
        XCTAssertEqual(closes, 0, "lifted beside it: the menu stays for a tap")
        m.drag(to: CGPoint(x: 50, y: 60)); m.release()
        XCTAssertEqual(log, ["copy"]); XCTAssertEqual(closes, 1)
    }

    func testNoLineAtTheEndsAndNeverTwo() {
        let show = false
        let m = open {
            ChatMenuDivider()
            ChatMenuRow("a") {}
            ChatMenuDivider()
            if show { ChatMenuRow("never") {} }
            ChatMenuDivider()
            for n in 1...2 { ChatMenuRow("n\(n)") {} }
            ChatMenuDivider()
        }
        XCTAssertEqual(m.lines.map { $0.item.kind == .divider ? "-" : $0.item.title }, ["a", "-", "n1", "n2"])
    }

    func testAStripIsOneStopForUpAndDownAndArrowsGoAlongIt() {
        var picked = ""
        let m = open {
            ChatMenuStrip([("A", "Heart", false), ("B", "Thumbs up", true), ("C", "Thumbs down", false)]) { picked = $0 }
            ChatMenuDivider()
            ChatMenuRow("Reply") { picked = "reply" }
        }
        m.move(1); XCTAssertEqual(m.lit, "0.1", "it lands on the one that is set")
        m.unfoldLit(); XCTAssertEqual(m.lit, "0.2")
        m.unfoldLit(); XCTAssertEqual(m.lit, "0.2", "the last")
        m.move(-1); XCTAssertEqual(m.lit, "0.2", "nothing above it: the button stays")
        m.move(1); XCTAssertEqual(lit(m), "Reply")
        m.move(-1); m.foldLit(); XCTAssertEqual(m.lit, "0.0")
        m.pickLit(); XCTAssertEqual(picked, "A"); XCTAssertEqual(closes, 1)
        m.frames["0.2"] = CGRect(x: 0, y: 0, width: 44, height: 44); m.panelFrame = CGRect(x: 0, y: 0, width: 200, height: 100)
        m.drag(to: CGPoint(x: 20, y: 20)); m.release(); XCTAssertEqual(picked, "C")
    }

    func testATickStandsInTheIconsColumnAndASubmenusLabelsAreFurtherIn() {
        let m = open {
            ChatSubmenu("Advisors") { ChatMenuRow("Opus", checked: true) {} }
            ChatMenuRow("Recent", checked: true) {}
            ChatMenuRow("Work", systemImage: "gear") {}
        }
        m.pick("0")
        let label = { (l: ChatMenuModel.Line) in l.lead + (l.checkColumn ? ChatMenuLook.checkWidth : 0) + (l.iconColumn ? ChatMenuLook.iconWidth : 0) }
        XCTAssertEqual(m.lines.map(label), [26, 42, 26, 26])
        XCTAssertEqual(open { ChatMenuRow("a", systemImage: "gear", checked: true) {}; ChatMenuRow("b") {} }.lines.map(label), [48, 48], "a row with both: two columns")
    }

    func testTheWidthCountsAGroupsTriangleAndItsGap() {
        let m = open { ChatSubmenu("Builders: Sonnet") { ChatMenuRow("a") {} }; ChatMenuRow("Work", systemImage: "gear") {} }
        let L = ChatMenuLook.self
        let text = L.iconWidth + L.width(of: "Builders: Sonnet", size: L.letters) + L.side(1) * 2 + L.padding * 2
        XCTAssertGreaterThanOrEqual(L.width(of: m.lines, scale: 1, room: 1000), text + 12 + L.width(of: "\u{25B8}", size: L.letters), "else the title wraps")
    }

    // MARK: where it goes

    private let screen = CGRect(x: 8, y: 30, width: 1000, height: 700)

    func testItStaysWholeOnTheScreenWhereverTheButtonIs() {
        for w in [300.0, 1000.0] {
            for h in [250.0, 700.0] {
                let b = CGRect(x: 8, y: 30, width: w, height: h)
                for x in stride(from: -40.0, through: w + 40, by: 60) {
                    for y in stride(from: -40.0, through: h + 60, by: 40) {
                        for size in [CGSize(width: 210, height: 90), CGSize(width: 420, height: 2000)] {
                            let f = ChatMenuPlacement.frame(anchor: CGRect(x: x, y: y, width: 44, height: 44), size: size, in: b)
                            XCTAssertTrue(b.insetBy(dx: -0.01, dy: -0.01).contains(f), "\(f) outside \(b) for \(x),\(y)")
                            XCTAssertGreaterThanOrEqual(f.height, min(90, size.height))
                        }
                    }
                }
            }
        }
    }

    func testBelowThenAboveThenTheRoomierSide() {
        let size = CGSize(width: 240, height: 300)
        let top = ChatMenuPlacement.frame(anchor: CGRect(x: 100, y: 60, width: 80, height: 44), size: size, in: screen)
        XCTAssertEqual(top, CGRect(x: 100, y: 108, width: 240, height: 300))
        let bottom = ChatMenuPlacement.frame(anchor: CGRect(x: 100, y: 660, width: 80, height: 44), size: size, in: screen)
        XCTAssertEqual(bottom.maxY, 656)
        let right = ChatMenuPlacement.frame(anchor: CGRect(x: 920, y: 60, width: 80, height: 44), size: size, in: screen)
        XCTAssertEqual(right.maxX, 1000, "hangs from the button's right side")
        let long = ChatMenuPlacement.frame(anchor: CGRect(x: 100, y: 200, width: 80, height: 44), size: CGSize(width: 240, height: 3000), in: screen)
        XCTAssertEqual(long.minY, 248); XCTAssertEqual(long.maxY, screen.maxY)
        let grown = ChatMenuPlacement.frame(anchor: CGRect(x: 100, y: 500, width: 80, height: 44), size: CGSize(width: 240, height: 400), in: screen, stay: true)
        XCTAssertEqual(grown.minY, 548, "a submenu that unfolds does not throw the menu over its button")
    }

    func testAHeldThingsMenuHangsFromAChipButFromTheFingerInAWideRow() {
        let chip = CGRect(x: 40, y: 100, width: 160, height: 44)
        XCTAssertEqual(ChatMenuPlacement.anchor(held: chip, at: CGPoint(x: 150, y: 120)), chip)
        let row = ChatMenuPlacement.anchor(held: CGRect(x: 0, y: 100, width: 900, height: 50), at: CGPoint(x: 500, y: 120))
        XCTAssertEqual(row, CGRect(x: 480, y: 100, width: 40, height: 50))
        let note = ChatMenuPlacement.anchor(held: CGRect(x: 8, y: 100, width: 280, height: 150), at: CGPoint(x: 60, y: 120))
        XCTAssertEqual(ChatMenuPlacement.frame(anchor: note, size: CGSize(width: 200, height: 200), in: screen).minY, 254, "under the whole note, not over its last lines")
    }

    func testAButtonAtTheRightEndOfAColumnKeepsItsMenuInThere() {
        let f = ChatMenuPlacement.frame(anchor: CGRect(x: 300, y: 60, width: 44, height: 44), size: CGSize(width: 200, height: 140), in: screen, trailing: true)
        XCTAssertEqual(f.maxX, 344)
        XCTAssertEqual(ChatMenuPlacement.frame(anchor: CGRect(x: 40, y: 60, width: 44, height: 44), size: CGSize(width: 200, height: 140), in: screen, trailing: true).minX, screen.minX, "never off the left edge")
    }

    func testVoiceOversWayOutNeverLiesOverARow() {
        for f in [CGRect(x: 8, y: 30, width: 420, height: 700), CGRect(x: 100, y: 500, width: 300, height: 230), CGRect(x: 588, y: 30, width: 420, height: 90)] {
            let free = ChatMenuPlacement.free(beside: f, in: screen)
            XCTAssertTrue(free.intersection(f).isEmpty); XCTAssertGreaterThan(min(free.width, free.height), 100)
        }
    }
}
