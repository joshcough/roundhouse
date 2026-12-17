import XCTest
import SwiftUI
@testable import BridgeChat

/// #1759: a Text size setting, kept per device, on top of the device's own text size.
final class TextSizeTests: XCTestCase {
    private func scratch() -> UserDefaults {
        let name = "TextSizeTests.\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    func testDefaultIsStandardWhenNothingStored() {
        XCTAssertEqual(TextSize.current(scratch()), .standard)
    }

    func testChoicePersistsAcrossReads() {
        let d = scratch()
        TextSize.set(.huge, d)
        XCTAssertEqual(TextSize.current(d), .huge)
        XCTAssertEqual(d.integer(forKey: TextSize.key), TextSize.huge.rawValue)
        TextSize.set(.small, d)
        XCTAssertEqual(TextSize.current(d), .small)
    }

    func testFiveStepsInOrder() {
        XCTAssertEqual(TextSize.allCases.map(\.words), ["Small", "Default", "Large", "Extra large", "Huge"])
    }

    func testDefaultFollowsTheDevice() {
        for s in DynamicTypeSize.allCases { XCTAssertEqual(TextSize.standard.applied(to: s), s) }
    }

    func testStepsMoveTheDeviceSizeAndClamp() {
        XCTAssertEqual(TextSize.small.applied(to: .large), .medium)
        XCTAssertEqual(TextSize.large.applied(to: .large), .xxLarge)
        XCTAssertEqual(TextSize.huge.applied(to: .large), .accessibility3)
        XCTAssertEqual(TextSize.huge.applied(to: .accessibility4), .accessibility5)
        XCTAssertEqual(TextSize.small.applied(to: .xSmall), .xSmall)
    }

    // MARK: Agents text size and width (#1773)

    func testAgentsTextSizeIsSameAsChatUntilChosenAndPersists() {
        let d = scratch()
        XCTAssertNil(AgentsTextSize.current(d), "Same as chat when nothing is stored")
        AgentsTextSize.set(.small, d)
        XCTAssertEqual(AgentsTextSize.current(d), .small)
        TextSize.set(.huge, d)
        XCTAssertEqual(AgentsTextSize.current(d), .small, "the chat's size does not move the Agents one")
        XCTAssertEqual(TextSize.current(d), .huge, "nor the other way round")
        AgentsTextSize.set(nil, d)
        XCTAssertNil(AgentsTextSize.current(d), "back to Same as chat")
        XCTAssertEqual(d.integer(forKey: AgentsTextSize.key), AgentsTextSize.same)
    }

    func testAgentsTextSizeResolvesOwnStepElseChats() {
        XCTAssertEqual(AgentsTextSize.resolve(step: AgentsTextSize.same, chatStep: TextSize.huge.rawValue, device: .large), .accessibility3)
        XCTAssertEqual(AgentsTextSize.resolve(step: TextSize.small.rawValue, chatStep: TextSize.huge.rawValue, device: .large), .medium)
        XCTAssertEqual(AgentsTextSize.resolve(step: TextSize.standard.rawValue, chatStep: TextSize.huge.rawValue, device: .xLarge), .xLarge)
    }

    func testAgentsWidthPersistsAndForgets() {
        let d = scratch()
        XCTAssertNil(AgentsWidth.saved(d))
        AgentsWidth.set(410, d)
        XCTAssertEqual(AgentsWidth.saved(d), 410)
        AgentsWidth.set(nil, d)
        XCTAssertNil(AgentsWidth.saved(d))
    }

    func testAgentsWidthClampsToMinimumAndHalfTheWindow() {
        XCTAssertEqual(AgentsWidth.clamp(100, room: 1194), 260)
        XCTAssertEqual(AgentsWidth.clamp(900, room: 1194), 597)
        XCTAssertEqual(AgentsWidth.clamp(400, room: 1194), 400)
        XCTAssertEqual(AgentsWidth.clamp(900, room: 0), 900, "an unmeasured window only holds the minimum")
        XCTAssertEqual(AgentsWidth.clamp(300, room: 400), 260, "a tiny window still keeps the minimum")
    }

    func testAgentsDefaultWidthFollowsItsTextSizeAndDraggedWidthWins() {
        XCTAssertEqual(AgentsWidth.resolve(saved: nil, text: .large, room: 1194), 320)
        XCTAssertLessThan(AgentsWidth.resolve(saved: nil, text: .medium, room: 1194), 320, "smaller Agents text, narrower default")
        XCTAssertGreaterThan(AgentsWidth.resolve(saved: nil, text: .xxLarge, room: 1194), 320)
        XCTAssertEqual(AgentsWidth.resolve(saved: 450, text: .medium, room: 1194), 450, "his dragged width wins")
    }

    func testFixedSizesUnchangedAtStandardAndGrowAtHuge() {
        XCTAssertEqual(TextSize.scaled(17, for: .large), 17)
        XCTAssertEqual(TextSize.scaled(20, for: .large), 20)
        XCTAssertGreaterThan(TextSize.scaled(17, for: .accessibility3), 34)
    }

    /// #1221: Clear chat's label is capped so the largest text size cannot overrun the grabber or drop "chat".
    func testClearChatLabelCapsAtXXLarge() {
        let r = AIWindowContent.clearLabelSizes
        XCTAssertEqual(r.upperBound, .xxLarge)
        XCTAssertTrue(r.contains(.large))
        for s in DynamicTypeSize.allCases where s > .xxLarge { XCTAssertFalse(r.contains(s)) }
        XCTAssertLessThan(TextSize.scaled(17, for: r.upperBound), TextSize.scaled(17, for: .accessibility3))
    }
}
