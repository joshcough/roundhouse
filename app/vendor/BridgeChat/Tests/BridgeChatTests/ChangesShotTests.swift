#if os(macOS)
import XCTest
import SwiftUI
import AppKit
@testable import BridgeChat
import BridgeChatTestSupport

/// The Changes panel drawn to PNG files (#1977, the builder's fast loop; the proof is Roundhouse's ChangesPanelUITests), only
/// when NR_CHANGES_SHOT=<dir> is set; skipped otherwise. The stack with "Ready to retarget", then !41 opened, then the
/// "To review" and "Watching" groups (#1997), light and dark, at an iPhone's width.
@MainActor
final class ChangesShotTests: XCTestCase {
    func testDrawTheStack() throws {
        guard let dir = ProcessInfo.processInfo.environment["NR_CHANGES_SHOT"] else { throw XCTSkip("NR_CHANGES_SHOT not set") }
        let name = "changes-shot-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!; defer { d.removePersistentDomain(forName: name) }
        let s = ChangesStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: d)
        let now = Date().timeIntervalSince1970 * 1000
        s.setHint(1)
        s.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: ["last": 1, "changes": ChangesFixture.rows(now: now), "checkedAt": now - 4 * 60_000, "names": ["one": "MR", "many": "MRs"]] as [String: Any])))
        XCTAssertEqual(s.lookCount, 1)
        for (open, tag, review) in [(false, "list", false), (true, "opened", false), (false, "review", true)] {
            if review { s.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: ["last": 2, "changes": ChangesFixture.rows(now: now, review: true), "checkedAt": now - 4 * 60_000, "names": ["one": "MR", "many": "MRs"]] as [String: Any]))) }
            s.setExpanded("shop-api!41", open)
            for (scheme, schemeName) in [(ColorScheme.light, "light"), (.dark, "dark")] {
                let view = ChangesPanel(store: s, wide: false, scrolls: false).frame(width: 390, height: 900)
                    .environment(\.colorScheme, scheme).background(scheme == .dark ? Color.black : Color.white)
                let r = ImageRenderer(content: view); r.scale = 2
                guard let cg = r.cgImage else { return XCTFail("no image") }
                let rep = NSBitmapImageRep(cgImage: cg)
                try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: dir).appendingPathComponent("changes-\(tag)-\(schemeName).png"))
            }
        }
    }

    /// #1998: the panel with the "3 not shown" line and a grey "kept" tag, the panel with nothing left but the line, and the
    /// filters section, at an iPhone's width.
    func testDrawTheFilters() throws {
        guard let dir = ProcessInfo.processInfo.environment["NR_CHANGES_SHOT"] else { throw XCTSkip("NR_CHANGES_SHOT not set") }
        let name = "changes-filters-shot-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!; defer { d.removePersistentDomain(forName: name) }
        let s = ChangesStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: d)
        let now = Date().timeIntervalSince1970 * 1000
        var rows = ChangesFixture.rows(now: now)
        var kept = ChangesFixture.oldToolRows(now: now)[2]; kept["pin"] = "wait"; kept["filtered"] = "repo"; kept["waited"] = nil
        rows.insert(kept, at: 4)
        s.setHint(1)
        let filters: [String: Any] = ["ignoreRepos": ["old-tool", "legacy-site"], "maxAgeDays": 365]
        s.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: ["last": 1, "changes": rows, "checkedAt": now - 4 * 60_000, "names": ["one": "PR", "many": "PRs"], "filters": filters, "hidden": ["repo": 2, "age": 1]] as [String: Any])))
        func draw(_ v: some View, _ file: String, height: CGFloat) throws {
            for (scheme, schemeName) in [(ColorScheme.light, "light"), (.dark, "dark")] {
                let r = ImageRenderer(content: v.frame(width: 390, height: height).environment(\.colorScheme, scheme).background(scheme == .dark ? Color.black : Color.white)); r.scale = 2
                guard let cg = r.cgImage else { return XCTFail("no image") }
                try NSBitmapImageRep(cgImage: cg).representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(file)-\(schemeName).png"))
            }
        }
        try draw(ChangesPanel(store: s, wide: false, scrolls: false), "changes-filters-list", height: 1000)
        try draw(ChangesFiltersSection(store: s).padding(), "changes-filters-section", height: 520)
        s.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: ["last": 2, "changes": [], "checkedAt": now - 4 * 60_000, "names": ["one": "PR", "many": "PRs"], "filters": filters, "hidden": ["repo": 2, "age": 1]] as [String: Any])))
        try draw(ChangesPanel(store: s, wide: false, scrolls: false), "changes-filters-empty", height: 300)
    }
}
#endif
