import XCTest
import SwiftUI
import BridgeChat
@testable import RoundhouseChat

/// Story #325: the Live Activity's start / update / end decision (AC1), the Settings line (AC2), the lane a tap opens (AC3),
/// the names switch (AC4), the payload contract with the bridge, and the pictures of every surface (AC5: written to
/// $LA_SHOTS, set through TEST_RUNNER_LA_SHOTS, when given).
@MainActor
final class LiveActivityHostTests: XCTestCase {
    private let s3 = WorkState(working: 3, waiting: 1, at: 1_800_000_000)

    func testStepStartsOnlyInFrontUpdatesAndEndsAtZero() {
        typealias H = LiveActivityHost
        XCTAssertEqual(H.step(s3, on: true, running: 0, front: true), .start)
        XCTAssertEqual(H.step(s3, on: true, running: 0, front: false), .nothing, "iOS starts one only from the app in front; the bridge's push does the rest")
        XCTAssertEqual(H.step(s3, on: true, running: 1, front: false), .update)
        XCTAssertEqual(H.step(s3, on: true, running: 2, front: true), .keepOneUpdate)
        let zero = WorkState(working: 0, waiting: 0, at: 1)
        XCTAssertEqual(H.step(zero, on: true, running: 1, front: true), .endAll, "AC1: ends when both reach zero")
        XCTAssertEqual(H.step(zero, on: true, running: 0, front: true), .nothing)
        XCTAssertEqual(H.step(WorkState(working: 0, waiting: 2, at: 1), on: true, running: 0, front: true), .start, "a card alone keeps it up")
        XCTAssertEqual(H.step(s3, on: false, running: 1, front: true), .endAll, "switched off")
    }

    func testSettingsLineSaysHowItUpdates() {
        typealias H = LiveActivityHost
        XCTAssertEqual(H.words(H.road(on: true, enabledInSettings: true, push: .on, bridgePush: true)), "Stays right while Roundhouse is closed: your Mac updates it.")
        XCTAssertEqual(H.words(H.road(on: true, enabledInSettings: true, push: .notSetUpOnMac, bridgePush: false)),
                       "Updates only while Roundhouse is open. To keep it right while Roundhouse is closed, your Mac needs Apple notifications set up (Roundhouse docs, Push for permission cards).")
        XCTAssertEqual(H.words(H.road(on: true, enabledInSettings: true, push: .deniedInSettings, bridgePush: true)),
                       "Updates only while Roundhouse is open. To keep it right while Roundhouse is closed, turn on notifications for Roundhouse in iPhone Settings.")
        XCTAssertEqual(H.road(on: true, enabledInSettings: false, push: .on, bridgePush: true), .offInSettings)
        XCTAssertEqual(H.words(H.road(on: false, enabledInSettings: true, push: .on, bridgePush: true)), "")
    }

    func testNamesOnlyWithTheSwitchOn() {
        let a = BridgeActivity(working: 2, waiting: 1, cards: 1, questions: 0, forYou: 4, detail: "Working: Piano build", at: 1_800_000_000)
        XCTAssertNil(LiveActivityHost.state(a, details: false).detail)
        XCTAssertNil(LiveActivityHost.snapshot(a, details: false).detail)
        XCTAssertEqual(LiveActivityHost.state(a, details: true).detail, "Working: Piano build")
        XCTAssertEqual(LiveActivityHost.snapshot(a, details: true), WorkSnapshot(working: 2, waiting: 1, cards: 1, questions: 0, forYou: 4, detail: "Working: Piano build", at: 1_800_000_000))
        let d = UserDefaults(suiteName: "la-" + UUID().uuidString)!
        let h = LiveActivityHost(defaults: d)
        XCTAssertTrue(h.on, "the Live Activity is on by default")
        XCTAssertFalse(h.details, "names are off by default (AC4)")
    }

    func testTheRegistrationCarriesTheSwitches() {
        let d = UserDefaults(suiteName: "la-" + UUID().uuidString)!
        let h = LiveActivityHost(defaults: d)
        guard h.hasWidgets else { return XCTFail("the dev app's Info.plist says RHWidgets") }
        let la = h.registration()
        XCTAssertEqual(la?["widget"] as? Bool, true)
        XCTAssertEqual(la?["details"] as? Bool, false)
        XCTAssertEqual(la?["on"] as? Bool, h.isPhone)
        d.set(false, forKey: LiveActivityHost.onKey)
        XCTAssertEqual(h.registration()?["on"] as? Bool, false)
        XCTAssertNil(h.registration()?["token"])
    }

    func testATapOpensItsLane() {
        XCTAssertEqual(LiveActivityHost.action(WorkLink.work.url), .lane("agents"))
        XCTAssertEqual(LiveActivityHost.action(WorkLink.cards.url), .cards)
        XCTAssertEqual(LiveActivityHost.action(WorkLink.todos.url), .lane("todos"))
        XCTAssertNil(LiveActivityHost.action(URL(string: "roundhouse://lane/settings")!))
        XCTAssertNil(LiveActivityHost.action(URL(string: "https://example.com/lane/agents")!))
        XCTAssertEqual(WorkLink.main(waiting: 2), .cards)
        XCTAssertEqual(WorkLink.main(waiting: 0), .work)
        for l in WorkLink.allCases { XCTAssertTrue(ShellRouter.lanes.contains(l == .cards ? "chat" : l.rawValue)) }
    }

    func testWords() {
        XCTAssertEqual(WorkWords.line(working: 3, waiting: 1), "3 working \u{00B7} 1 needs you")
        XCTAssertEqual(WorkWords.line(working: 0, waiting: 2), "2 need you")
        XCTAssertEqual(WorkWords.line(working: 0, waiting: 0), "Nothing running")
        XCTAssertEqual([WorkWords.forYouLabel(1), WorkWords.forYouLabel(2)], ["to-do", "to-dos"], "UI review 2: a to-do is not a card")
        XCTAssertEqual([WorkWords.hint(waiting: 1), WorkWords.hint(waiting: 0)], ["Tap to answer", "Tap to open"])

    }

    /// The contract (plan review 12): what the bridge sends (tests/fixtures/live-activity.json, written by its test) decodes
    /// into the Live Activity's state with a plain JSONDecoder, as ActivityKit does; one that did not would be dropped silently.
    func testTheBridgesPayloadsDecode() throws {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../tests/fixtures/live-activity.json").standardizedFileURL
        let o = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        for k in ["start", "update", "end"] {
            let aps = try XCTUnwrap(o[k] as? [String: Any])
            let cs = try JSONSerialization.data(withJSONObject: try XCTUnwrap(aps["content-state"]))
            let s = try JSONDecoder().decode(WorkState.self, from: cs)
            XCTAssertEqual(s.at, 1_800_000_000, k)
            XCTAssertEqual(s.live, k != "end", k)
        }
        XCTAssertEqual((o["start"] as? [String: Any])?["attributes-type"] as? String, String(describing: WorkActivityAttributes.self))
        XCTAssertEqual(try JSONDecoder().decode(WorkState.self, from: JSONSerialization.data(withJSONObject: (o["update"] as! [String: Any])["content-state"]!)).detail, "Claude needs your OK")
        let w = BridgeActivity.from(push: ["activity": o["widget"]!])
        XCTAssertEqual(w, BridgeActivity(working: 1, waiting: 1, cards: 1, questions: 0, forYou: 0, detail: "Claude needs your OK", at: 1_800_000_000))
    }

    func testTheWidgetStoreRoundTrips() {
        let d = UserDefaults(suiteName: "la-" + UUID().uuidString)!
        XCTAssertNil(WorkStore.load(d))
        WorkStore.save(.sample, d)
        XCTAssertEqual(WorkStore.load(d), .sample)
        XCTAssertTrue(WorkSnapshot.sample.sameNumbers(WorkSnapshot(working: 3, waiting: 1, cards: 1, questions: 0, forYou: 2, at: 1)))
    }

    // MARK: Pictures (AC5)

    /// Every surface drawn at its system size, on the system's own backgrounds: the Lock Screen activity on its tint, the
    /// Dynamic Island on black, the Home Screen widgets on their panel, the Lock Screen widgets on a wallpaper-like grey.
    func testRenderEverySurface() throws {
        let now = Date().timeIntervalSince1970 - 120
        let state = WorkState(working: 3, waiting: 1, at: now)
        let named = WorkState(working: 3, waiting: 1, detail: "Worker \"Piano build\" needs your OK", at: now)
        let calm = WorkState(working: 2, waiting: 0, at: now)
        let snap = WorkSnapshot(working: 3, waiting: 1, cards: 1, questions: 0, forYou: 2, at: now)
        let named2 = WorkState(working: 1, waiting: 2, detail: "Claude needs your OK \u{00B7} 1 more", at: now)
        let namedSnap = WorkSnapshot(working: 3, waiting: 1, cards: 1, questions: 0, forYou: 2, detail: "Worker \"Piano build\" needs your OK", at: now)
        let calmSnap = WorkSnapshot(working: 2, waiting: 0, cards: 0, questions: 0, forYou: 1, at: now)
        let later = Date(timeIntervalSince1970: now + 3600)
        let island = Color.black, lock = Color(white: 0.18)
        func expanded(_ s: WorkState) -> some View {
            VStack(spacing: 6) {
                HStack { IslandExpandedLeading(state: s); Spacer(); IslandExpandedTrailing(state: s) }
                IslandExpandedBottom(state: s)
            }.padding(.horizontal, 18).padding(.top, 18).padding(.bottom, 10).frame(width: 371).background(island, in: RoundedRectangle(cornerRadius: 44))
        }
        let shots: [(String, AnyView)] = [
            ("lockscreen-activity", AnyView(LockScreenActivityView(state: state).frame(width: 364).background(WorkPalette.panel).clipShape(RoundedRectangle(cornerRadius: 22)))),
            ("lockscreen-activity-names-on", AnyView(LockScreenActivityView(state: named).frame(width: 364).background(WorkPalette.panel).clipShape(RoundedRectangle(cornerRadius: 22)))),
            ("lockscreen-activity-nothing-waiting", AnyView(LockScreenActivityView(state: calm).frame(width: 364).background(WorkPalette.panel).clipShape(RoundedRectangle(cornerRadius: 22)))),
            ("lockscreen-activity-stale", AnyView(LockScreenActivityView(state: state, stale: true).frame(width: 364).background(WorkPalette.panel).clipShape(RoundedRectangle(cornerRadius: 22)))),
            ("island-compact", AnyView(HStack { IslandLeading(state: state); Spacer(); IslandTrailing(state: state) }.padding(.horizontal, 14).frame(width: 250, height: 37).background(island, in: Capsule()))),
            ("island-compact-nothing-waiting", AnyView(HStack { IslandLeading(state: calm); Spacer(); IslandTrailing(state: calm) }.padding(.horizontal, 14).frame(width: 250, height: 37).background(island, in: Capsule()))),
            ("island-minimal", AnyView(IslandMinimal(state: state).frame(width: 37, height: 37).background(island, in: Circle()))),
            ("island-expanded", AnyView(expanded(state))),
            ("island-expanded-nothing-waiting", AnyView(expanded(calm))),
            ("island-expanded-names-on", AnyView(expanded(named))),
            ("island-expanded-names-on-two-waiting", AnyView(expanded(named2))),
            ("island-minimal-nothing-waiting", AnyView(IslandMinimal(state: calm).frame(width: 37, height: 37).background(island, in: Circle()))),
            ("lockscreen-activity-names-on-two-waiting", AnyView(LockScreenActivityView(state: named2).frame(width: 364).background(WorkPalette.panel).clipShape(RoundedRectangle(cornerRadius: 22)))),
            ("lockscreen-activity-names-on-stale", AnyView(LockScreenActivityView(state: named, stale: true).frame(width: 364).background(WorkPalette.panel).clipShape(RoundedRectangle(cornerRadius: 22)))),
            ("widget-small-stale", AnyView(SmallWidgetView(snap: snap, now: later).padding(16).frame(width: 170, height: 170).background(WorkPalette.panel, in: RoundedRectangle(cornerRadius: 22)))),
            ("widget-medium-stale", AnyView(MediumWidgetView(snap: snap, now: later).padding(16).frame(width: 364, height: 170).background(WorkPalette.panel, in: RoundedRectangle(cornerRadius: 22)))),
            ("widget-medium-names-on", AnyView(MediumWidgetView(snap: namedSnap).padding(16).frame(width: 364, height: 170).background(WorkPalette.panel, in: RoundedRectangle(cornerRadius: 22)))),
            ("lock-widget-circular-nothing-waiting", AnyView(CircularWidgetView(snap: calmSnap).foregroundStyle(.white).frame(width: 76, height: 76).background(Color.white.opacity(0.18), in: Circle()).padding(8).background(lock))),
            ("lock-widget-rectangular-nothing-waiting", AnyView(RectangularWidgetView(snap: calmSnap).foregroundStyle(.white).frame(width: 172, height: 76).padding(8).background(lock, in: RoundedRectangle(cornerRadius: 12)))),
            ("widget-small", AnyView(SmallWidgetView(snap: snap).padding(16).frame(width: 170, height: 170).background(WorkPalette.panel, in: RoundedRectangle(cornerRadius: 22)))),
            ("widget-medium", AnyView(MediumWidgetView(snap: snap).padding(16).frame(width: 364, height: 170).background(WorkPalette.panel, in: RoundedRectangle(cornerRadius: 22)))),
            ("widget-small-no-data", AnyView(SmallWidgetView(snap: nil).padding(16).frame(width: 170, height: 170).background(WorkPalette.panel, in: RoundedRectangle(cornerRadius: 22)))),
            ("lock-widget-rectangular", AnyView(RectangularWidgetView(snap: snap).foregroundStyle(.white).frame(width: 172, height: 76).padding(8).background(lock, in: RoundedRectangle(cornerRadius: 12)))),
            ("lock-widget-circular", AnyView(CircularWidgetView(snap: snap).foregroundStyle(.white).frame(width: 76, height: 76).background(Color.white.opacity(0.18), in: Circle()).padding(8).background(lock))),
            ("lock-widget-inline", AnyView(InlineWidgetView(snap: snap).font(.body).foregroundStyle(.white).padding(10).background(lock))),
        ]
        let dir = ProcessInfo.processInfo.environment["LA_SHOTS"]
        for (name, v) in shots {
            let r = ImageRenderer(content: v.environment(\.colorScheme, .dark).padding(12).background(Color(white: 0.08)))
            r.scale = 3
            let img = try XCTUnwrap(r.uiImage, name)
            XCTAssertGreaterThan(img.size.width, 30, name)
            if let dir, let png = img.pngData() {
                try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
            }
        }
    }
}
