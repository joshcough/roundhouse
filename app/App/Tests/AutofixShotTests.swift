import XCTest
import SwiftUI
import BridgeChat
@testable import RoundhouseChat

/// To-do #1694 (story #327, native parity): BridgeChat's Changes panel, as the other apps' AI window shows it on a phone,
/// with his PRs before and after auto-fix queued a fix (and a running and a given-up one), and the read-only Auto-fix
/// sheet. Drawn on a simulator (tools/unittest.sh, the silent runner); written to $AUTOFIX_SHOTS (set through
/// TEST_RUNNER_AUTOFIX_SHOTS) when given, else only checked to draw.
@MainActor
final class AutofixShotTests: XCTestCase {
    private func row(_ id: String, _ title: String, state: String = "open", pipeline: String? = nil, open: Int = 0, total: Int = 0,
                     role: String = "mine", repo: String = "acme/shop-api", chip: [String: Any]? = nil, mine: Bool = true) -> [String: Any] {
        let short = repo.split(separator: "/").last.map(String.init) ?? repo
        var r: [String: Any] = ["id": "\(short)\(id)", "title": title, "state": state, "repo": short, "role": role, "depth": 0,
                                "source": "fix/\(id.dropFirst())", "target": "main", "url": "https://github.com/\(repo)/pull/\(id.dropFirst())"]
        if let pipeline { r["pipeline"] = pipeline }
        if total > 0 { r["comments"] = ["open": open, "total": total] }
        var look: [String] = []
        if open > 0 { look.append("comments") }
        if pipeline == "failed" { look.append("pipeline") }
        if !look.isEmpty, role == "mine" { r["look"] = look; r["fix"] = ["text": "Fix change \(short)\(id): " + look.joined(separator: ", ")] }
        if mine && role == "mine" { r["autofixRepo"] = repo }
        if let chip { r["autofix"] = chip }
        return r
    }

    private func page(queued: Bool) -> [String: Any] {
        let rows: [[String: Any]] = [
            row("#41", "Rate limit the public API", pipeline: "failed", open: 2, total: 5,
                chip: queued ? ["state": "queued", "n": 1, "max": 3, "todo": 815] : nil),
            row("#44", "Retry webhooks with backoff", pipeline: "failed",
                chip: queued ? ["state": "running", "n": 2, "max": 3, "todo": 818] : nil),
            row("#39", "Move sessions to Redis", pipeline: "failed", open: 1, total: 9,
                chip: queued ? ["state": "gave-up", "n": 3, "max": 3, "todo": 820] : nil),
            row("#12", "Dark mode for the docs site", pipeline: "passed", repo: "acme/docs"),
            row("#77", "Bump the logger", pipeline: "failed", role: "review", repo: "acme/infra"),
        ]
        return ["last": queued ? 2 : 1, "changes": rows, "checkedAt": Date().timeIntervalSince1970 * 1000 - 3 * 60_000,
                "names": ["one": "PR", "many": "PRs"], "filters": ["ignoreRepos": [], "maxAgeDays": 365],
                "autofix": ["max": 3, "repos": queued ? ["acme/shop-api"] : []]]
    }

    func testDrawTheRowsWithAndWithoutAQueuedFix() throws {
        let name = "autofix-shots-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!; defer { d.removePersistentDomain(forName: name) }
        let s = ChangesStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: d)
        s.openTodo = { _ in }   // the window sets it; the chip is a button only then
        s.setHint(1)
        let dir = ProcessInfo.processInfo.environment["AUTOFIX_SHOTS"]
        func draw(_ v: some View, _ file: String, height: CGFloat) throws {
            let view = v.frame(width: 390, height: height, alignment: .top)
                .environment(\.bridgeChatTheme, ChatScreen.theme).environment(\.colorScheme, .dark)
                .background(Color(red: 0x16 / 255, green: 0x1C / 255, blue: 0x30 / 255))   // tokens.json `panel`, as a sheet on the phone
            let r = ImageRenderer(content: view); r.scale = 3
            let img = try XCTUnwrap(r.uiImage, file)
            XCTAssertGreaterThan(img.size.width, 300, file)
            if let dir, let png = img.pngData() {
                try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
                try png.write(to: URL(fileURLWithPath: dir).appendingPathComponent(file + ".png"))
            }
        }
        for queued in [false, true] {
            s.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: page(queued: queued))))
            XCTAssertEqual(s.changes.compactMap(\.autofix).count, queued ? 3 : 0)
            let tag = queued ? "queued" : "none"
            try draw(ChangesPanelStill(store: s), "autofix-rows-\(tag)", height: 860)
            try draw(ChangesAutofixSection(store: s).padding(), "autofix-sheet-\(tag)", height: 420)
        }
    }
}
