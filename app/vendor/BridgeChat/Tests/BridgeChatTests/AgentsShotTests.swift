#if os(macOS)
import XCTest
import SwiftUI
import AppKit
@testable import BridgeChat

/// The Agents panel's two tabs drawn to PNG files (#1644, #1702 proof), only when NR_AGENTS_SHOT=<dir> is set; skipped
/// otherwise. Now (all three groups) and Finished (work not installed first), light and dark, at an iPhone's width. The
/// largest text size is not drawn here: ImageRenderer on a Mac ignores dynamicTypeSize, so that proof is a simulator's.
@MainActor
final class AgentsShotTests: XCTestCase {
    static func rows(_ now: Double) -> [AgentRun] {
        let m = 60_000.0, h = 3_600_000.0
        func show(_ g: String, _ k: String, _ t: String, _ l: String, _ step: Bool = true) -> AgentShow { AgentShow(group: g, kind: k, tone: t, line: l, step: step) }
        return [
            AgentRun(id: "a1", label: "Guitar: tuner needle", model: "opus", state: "running", startedAt: now - 14 * m, status: "Run the tuner tests", rev: 1,
                     show: show("look", "card", "orange", "Waiting for your OK: Run a shell command"), lastAt: now - 2 * m),
            AgentRun(id: "a2", label: "Piano: scroll fix", model: "opus", state: "stopped", startedAt: now - 31 * m, endedAt: now - 4 * m, finishedAt: now - 4 * m, status: "Stopped without a report", rev: 2,
                     show: show("look", "stopped-early", "orange", "Stopped early, no report. Left 6 unsaved files in chat-app.", false), unsaved: AgentUnsaved(n: 6, repo: "chat-app")),
            AgentRun(id: "a3", label: "N64 engine: Mario Kart 64", model: "opus", state: "running", startedAt: now - 2 * h, status: "Read tools/n64/seq.mjs", rev: 3,
                     show: show("look", "quiet", "orange", "No sign of life for {last}. May be stuck."), lastAt: now - 42 * m),
            AgentRun(id: "a4", label: "Retro: sound effects order", model: "opus", state: "running", startedAt: now - 9 * m, status: "Edit Sources/Player/Queue.swift", rev: 4,
                     show: show("working", "working", "green", "Working \u{b7} last step {last-ago}"), lastAt: now - m),
            AgentRun(id: "p1", label: "N64 regression: every game", model: "opus", state: "running", startedAt: now - 46 * m, rev: 13,
                     show: AgentShow(group: "working", kind: "working", tone: "green", line: "37 of 120 songs \u{b7} last: Mario Kart 64 track 5 \u{b7} {last-ago}", step: false, bar: AgentBar(done: 37, total: 120)), lastAt: now - 12_000),
            AgentRun(id: "a5", label: "DAW: paste button", model: "sonnet", state: "waiting", startedAt: now - 22 * m, status: "Waiting on its own background work (1)", rev: 5,
                     show: AgentShow(group: "working", kind: "waiting", tone: "green", line: "Working: waiting on its tests or build \u{b7} {state}", step: false, rank: 1), stateAt: now - 8 * m),
            AgentRun(id: "a8", label: "Tuner: report owed", model: "sonnet", state: "stopped", startedAt: now - 3 * m, endedAt: now - m, rev: 14,   // the newest start, grey: last in Working (#1836)
                     show: AgentShow(group: "working", kind: "stopped-early", tone: "grey", line: "Waiting on its report", step: false, rank: 2)),
            AgentRun(id: "a6", label: "Mario Kart 64 capture", state: "queued", startedAt: now - 17 * h, rev: 6, show: show("idle", "queued", "grey", "Not started: waiting its turn")),
            AgentRun(id: "a7", label: "Wave Race capture", model: "opus", state: "paused", startedAt: now - 5 * h, endedAt: now - 4 * h, rev: 7, show: show("idle", "paused", "grey", "Paused. Tap Resume.")),
            AgentRun(id: "f1", label: "NR Chat: Send button grey", model: "opus", state: "done", startedAt: now - 1.5 * h, endedAt: now - 1.4 * h, finishedAt: now - 1.4 * h, status: "Finished: report delivered", report: "Pushed 8345661", rev: 8,
                     show: show("finished", "to-install", "orange", "Done, not on your iPad yet \u{b7} {when}", false), ship: AgentShip(state: "pending", at: now - 1.4 * h)),
            AgentRun(id: "f2", label: "Agent states plan", model: "fable", state: "done", startedAt: now - 1.2 * h, endedAt: now - h, finishedAt: now - h, status: "Finished: report delivered", rev: 9,
                     show: show("finished", "done", "grey", "Done \u{b7} {when}", false)),
            AgentRun(id: "f3", label: "Retro: Skip sound effects", model: "opus", state: "done", startedAt: now - 3 * h, endedAt: now - 2.4 * h, finishedAt: now - 2.4 * h, rev: 10,
                     show: show("finished", "installed", "green", "Done and installed (iPad + iPhone) \u{b7} {ship}", false), ship: AgentShip(state: "installed", text: "iPad + iPhone", at: now - 2 * h)),
            AgentRun(id: "f4", label: "Capture: bad model name", model: "haiku", state: "failed", startedAt: now - 6 * h, endedAt: now - 6 * h, finishedAt: now - 6 * h, rev: 11,
                     show: show("finished", "failed", "red", "Failed: Model not found \u{b7} {when}", false)),
            AgentRun(id: "f5", label: "Old capture run", model: "sonnet", state: "stopped", startedAt: now - 30 * h, endedAt: now - 26 * h, finishedAt: now - 26 * h, status: "Its session ended", rev: 12,
                     show: show("finished", "stopped", "grey", "Stopped \u{b7} {when}")),
        ]
    }

    func testDrawBothTabs() throws {
        guard let dir = ProcessInfo.processInfo.environment["NR_AGENTS_SHOT"] else { throw XCTSkip("NR_AGENTS_SHOT not set") }
        let name = "agents-shot-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!; defer { d.removePersistentDomain(forName: name) }
        let s = AgentsStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: d)
        s.apply(AgentsPage(last: 12, agents: Self.rows(Date().timeIntervalSince1970 * 1000), finished: 61))
        XCTAssertEqual(s.lookCount, 3); XCTAssertEqual(s.finishedAgents.first?.id, "f1")
        for (tab, tabName) in [(AgentsTab.running, "now"), (.finished, "finished")] {
            for (scheme, schemeName) in [(ColorScheme.light, "light"), (.dark, "dark")] {
                s.tab = tab
                let view = AgentsPanel(store: s, wide: false, scrolls: false).frame(width: 390, height: 900)
                    .environment(\.colorScheme, scheme).background(scheme == .dark ? Color.black : Color.white)
                let r = ImageRenderer(content: view); r.scale = 2
                guard let cg = r.cgImage else { return XCTFail("no image") }
                let rep = NSBitmapImageRep(cgImage: cg)
                try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: dir).appendingPathComponent("agents-\(tabName)-\(schemeName).png"))
            }
        }
    }
}
#endif
