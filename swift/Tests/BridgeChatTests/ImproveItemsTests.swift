import XCTest
@testable import BridgeChat
import BridgeChatTestSupport
#if os(macOS)
import AppKit
#endif

/// #2006 (plan 2026-12-09-competitors-and-improvements items 7, 9, 11): Claude speaks, "Fix it" on a Changes row, the
/// usage line.
@MainActor
final class ImproveItemsTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "improve-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }

    // MARK: item 7, Claude speaks

    private final class Recorder: SpeechEngine {
        var said: [String] = [], stops = 0
        var finish: (@MainActor () -> Void)?
        func speak(_ text: String, done: @escaping @MainActor () -> Void) { said.append(text); finish = done }
        func stop() { stops += 1; finish = nil }
    }

    func testSilentSpeakerNeverMakesAVoiceButShowsSpeaking() {
        let s = NoteSpeaker(silent: true, defaults: defaults(), makeEngine: { XCTFail("a silent launch made a voice"); return Recorder() })
        s.toggle(id: "m1", text: "**Done**: the build is green.")
        XCTAssertTrue(s.isSpeaking("m1"))
        XCTAssertEqual(s.spoken, ["Done: the build is green."])
        XCTAssertFalse(s.madeEngine, "no synthesizer on a muted / -uitest launch")
        s.toggle(id: "m1", text: "ignored")
        XCTAssertNil(s.speakingId, "a second tap stops")
        XCTAssertFalse(s.madeEngine)
    }

    func testTapSpeaksTapAgainStopsAnotherNoteTakesOver() {
        let r = Recorder()
        let s = NoteSpeaker(silent: false, defaults: defaults(), makeEngine: { r })
        s.toggle(id: "a", text: "First note")
        XCTAssertEqual(r.said, ["First note"]); XCTAssertTrue(s.isSpeaking("a"))
        s.toggle(id: "b", text: "Second note")
        XCTAssertEqual(r.said, ["First note", "Second note"]); XCTAssertTrue(s.isSpeaking("b")); XCTAssertFalse(s.isSpeaking("a"))
        s.toggle(id: "b", text: "Second note")
        XCTAssertNil(s.speakingId); XCTAssertGreaterThanOrEqual(r.stops, 2)
        s.toggle(id: "c", text: "Third")
        r.finish?()
        XCTAssertNil(s.speakingId, "finishing by itself clears the button")
    }

    func testReadNewNotesAloudIsOffByDefault() {
        let r = Recorder(), d = defaults()
        let s = NoteSpeaker(silent: false, defaults: d, makeEngine: { r })
        XCTAssertFalse(s.readAloud, "off unless he turns it on")
        s.newNote(id: "n1", text: "A new note")
        XCTAssertTrue(r.said.isEmpty); XCTAssertNil(s.speakingId)
        s.readAloud = true
        XCTAssertTrue(d.bool(forKey: NoteSpeaker.readAloudKey))
        s.used()
        s.newNote(id: "n2", text: "Another note")
        XCTAssertEqual(r.said, ["Another note"])
    }

    // Code review of #2006: a test process is silent by itself, old notes are never read, the voice stops with the app.

    func testATestProcessIsASilentLaunchOnEveryPlatform() {
        XCTAssertTrue(NoteSpeaker.silentLaunch, "an XCTest process (swift test on the Mac too) never makes a voice")
        XCTAssertTrue(NoteSpeaker.shared.silent)
        NoteSpeaker.shared.toggle(id: "t", text: "words"); NoteSpeaker.shared.stop()
        XCTAssertFalse(NoteSpeaker.shared.madeEngine)
    }

    func testReadAloudNeverReadsAnOldNote() {
        let r = Recorder(), d = defaults()
        let s = NoteSpeaker(silent: false, defaults: d, makeEngine: { r })
        s.readAloud = true
        let now = Date(timeIntervalSince1970: 1_800_000_000)
        s.used(at: now)
        s.newNote(id: "old", text: "From this morning", sent: now.addingTimeInterval(-3 * 3600), now: now)
        s.newNote(id: "edge", text: "Just too old", sent: now.addingTimeInterval(-NoteSpeaker.freshFor - 1), now: now)
        XCTAssertTrue(r.said.isEmpty, "a launch or reconnect that brings old notes reads none"); XCTAssertNil(s.speakingId)
        s.newNote(id: "new", text: "Just now", sent: now.addingTimeInterval(-5), now: now)
        XCTAssertEqual(r.said, ["Just now"])
        s.toggle(id: "old", text: "From this morning")
        XCTAssertEqual(r.said, ["Just now", "From this morning"], "his own tap reads any note, however old")
    }

    func testBackgroundStopsTheVoiceAndReadsNothingUntilBack() {
        let r = Recorder(), d = defaults()
        let s = NoteSpeaker(silent: false, defaults: d, makeEngine: { r })
        s.readAloud = true
        s.used()
        s.newNote(id: "a", text: "One")
        XCTAssertTrue(s.isSpeaking("a"))
        let stops = r.stops
        s.background(true)
        XCTAssertNil(s.speakingId); XCTAssertGreaterThan(r.stops, stops, "the voice is stopped")
        s.newNote(id: "b", text: "Two")
        XCTAssertEqual(r.said, ["One"], "nothing is read in the background"); XCTAssertNil(s.speakingId)
        s.background(false)
        s.newNote(id: "c", text: "Three")
        XCTAssertEqual(r.said, ["One", "Three"])
    }

    /// Should-fix 6: only the device in front of him reads aloud — active, used in the last 10 minutes — and nothing is
    /// read while dictation listens (its start stops the voice; a 🔊 tap does nothing until it ends).
    func testReadsOnlyOnTheDeviceInFrontOfHimAndNeverWhileDictating() {
        let r = Recorder(), d = defaults()
        let s = NoteSpeaker(silent: false, defaults: d, makeEngine: { r })
        s.readAloud = true
        let t0 = Date(timeIntervalSince1970: 1_800_000_000)
        s.newNote(id: "a", text: "Never touched", now: t0)
        XCTAssertTrue(r.said.isEmpty, "a device nobody used reads nothing"); XCTAssertFalse(s.inFront(now: t0))
        s.used(at: t0)
        s.newNote(id: "b", text: "Just used", now: t0.addingTimeInterval(60))
        XCTAssertEqual(r.said, ["Just used"])
        s.newNote(id: "c", text: "Idle iPad", now: t0.addingTimeInterval(NoteSpeaker.idleAfter + 1))
        XCTAssertEqual(r.said, ["Just used"], "used over 10 minutes ago: quiet")
        s.active(false, now: t0.addingTimeInterval(700))
        s.used(at: t0.addingTimeInterval(700))
        s.newNote(id: "d", text: "Not active", now: t0.addingTimeInterval(701))
        XCTAssertEqual(r.said, ["Just used"], "the app switcher, another app in front: quiet")
        s.active(true, now: t0.addingTimeInterval(800))
        s.newNote(id: "e", text: "Brought to the front", now: t0.addingTimeInterval(801))
        XCTAssertEqual(r.said, ["Just used", "Brought to the front"], "coming to the front counts as a use")
        let stops = r.stops
        s.dictation(listening: true)
        XCTAssertNil(s.speakingId); XCTAssertGreaterThan(r.stops, stops, "the microphone starting stops the voice")
        s.newNote(id: "f", text: "While dictating", now: t0.addingTimeInterval(802))
        s.toggle(id: "f", text: "While dictating")
        XCTAssertEqual(r.said.count, 2, "nothing while the microphone listens, not even a tap"); XCTAssertNil(s.speakingId)
        s.dictation(listening: false)
        s.toggle(id: "f", text: "While dictating")
        XCTAssertEqual(r.said.last, "While dictating")
    }

    #if os(macOS)
    /// Code review of should-fix 6: the Mac's use watcher is there only while a chat window is (the last one to go removes
    /// it), and it hands every event back as it came.
    func testTheMacUseWatcherIsRemovedWithTheLastWindowAndPassesEventsThrough() throws {
        XCTAssertFalse(UseWatch.installed)
        UseWatch.install(); UseWatch.install()
        XCTAssertTrue(UseWatch.installed)
        UseWatch.remove()
        XCTAssertTrue(UseWatch.installed, "another window still shows the chat")
        UseWatch.remove()
        XCTAssertFalse(UseWatch.installed, "the last window closed: no monitor left in the app")
        UseWatch.remove()
        XCTAssertFalse(UseWatch.installed)
        UseWatch.install(); XCTAssertTrue(UseWatch.installed, "one extra remove never leaves the count below zero")
        UseWatch.remove(); XCTAssertFalse(UseWatch.installed)
        let e = try XCTUnwrap(NSEvent.keyEvent(with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: 0, context: nil,
                                               characters: "a", charactersIgnoringModifiers: "a", isARepeat: false, keyCode: 0))
        let before = Date()
        XCTAssertTrue(UseWatch.seen(e) === e, "the same event, unchanged")
        XCTAssertGreaterThanOrEqual(try XCTUnwrap(NoteSpeaker.shared.lastUsed), before)
    }
    #endif

    func testTheWindowReadsOnlyAFreshNewestNoteOfAPoll() {
        let r = Recorder(), d = defaults()
        let now = Date(timeIntervalSince1970: 1_800_000_000), ms = now.timeIntervalSince1970 * 1000
        let c = BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, directory: tmpDir(), defaults: d, clock: { now })
        m.speaker = NoteSpeaker(silent: false, defaults: d, makeEngine: { r })
        m.speaker.readAloud = true
        m.speaker.used(at: now)
        // What a launch or a reconnect brings: hours of missed notes in one poll.
        m.onNotes([InboxNote(id: 1, text: "Missed one", t: ms - 7_200_000, from: "terminal"), InboxNote(id: 2, text: "Missed two", t: ms - 3_600_000, from: "terminal")])
        XCTAssertTrue(r.said.isEmpty, "no backlog is read")
        XCTAssertEqual(m.terminal.messages.filter { $0.role == .note }.count, 2, "the notes still show")
        m.onNotes([InboxNote(id: 3, text: "Older in this poll", t: ms - 9_000, from: "terminal"), InboxNote(id: 4, text: "The build is **green**", t: ms - 2_000, from: "terminal")])
        XCTAssertEqual(r.said, ["The build is green"], "the newest note only, once")
    }

    func testMarkdownAndCodeBlocksAreStrippedToPlainSpeech() {
        let md = """
        ## Result
        **Fixed** the `npm test` run, see [the log](https://example.com/log) and https://x.example/y.
        - one *thing*
        1. two
        > quoted
        ```swift
        let secret = "do not read me"
        ```
        | Model | Tokens |
        |---|---|
        | Opus | 3 |
        snake_case_name stays
        """
        XCTAssertEqual(SpeechText.plain(md), """
        Result
        Fixed the npm test run, see the log and link
        one thing
        two
        quoted
        Model, Tokens
        Opus, 3
        snake_case_name stays
        """)
        XCTAssertEqual(SpeechText.plain("```\nonly code\n```"), "")
    }

    // MARK: item 9, Fix it

    private func store() throws -> ChangesStore {
        let s = ChangesStore(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "k")) }, defaults: defaults())
        s.setHint(5)
        let o: [String: Any] = ["last": 5, "changes": ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000), "checkedAt": 1000]
        s.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: o)))
        return s
    }

    func testFixMessageIsTheBridgesFixText() throws {
        let s = try store()
        let c = try XCTUnwrap(s.row("shop-api!41"))
        XCTAssertEqual(ChangesStore.fixMessage(c), "Fix change shop-api!41: pipeline failed, 3 new comments", "the served fix.text")
        var none = c; none.fix = nil
        XCTAssertNil(ChangesStore.fixMessage(none), "none served: no button, whatever the pipeline and comments say")
        XCTAssertNil(ChangesStore.fixMessage(try XCTUnwrap(s.row("web-app#18"))))
    }

    func testFixSendsOneMessageOnlyWhenCalledAndHidesAfter() async throws {
        let s = try store()
        let c = try XCTUnwrap(s.row("shop-api!41"))
        XCTAssertFalse(s.canFix(c), "no send path: no button")
        var sent: [String] = []
        var answer: String? = "the Mac is not answering"
        s.tell = { sent.append($0); return answer }
        XCTAssertTrue(s.canFix(c))
        XCTAssertTrue(sent.isEmpty, "nothing starts by itself")
        let first = await s.fix(c.id)
        XCTAssertFalse(first); XCTAssertTrue(s.canFix(c), "a failed send keeps the button")
        XCTAssertEqual(s.fixError, [c.id: "the Mac is not answering"], "the reason is the failed row's only")
        answer = nil
        let second = await s.fix(c.id)
        XCTAssertTrue(second)
        XCTAssertEqual(s.fixError, [:], "a send that went clears the row's reason")
        XCTAssertEqual(sent, ["Fix change shop-api!41: pipeline failed, 3 new comments", "Fix change shop-api!41: pipeline failed, 3 new comments"])
        XCTAssertFalse(s.canFix(c), "sent: the row says so instead")
        var more = c; more.fix = "Fix change shop-api!41: pipeline failed, 5 new comments"
        XCTAssertTrue(s.canFix(more), "a new served reason brings the button back")
    }

    func testFixGoesThroughTheWorkerChatsOwnSend() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let c = BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "app-a")
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, directory: tmpDir(), defaults: defaults())
        m.changes.setHint(5)
        let o: [String: Any] = ["last": 5, "changes": ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000), "checkedAt": 1000]
        m.changes.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: o)))
        XCTAssertNotNil(m.changes.tell)
        let ok = await m.changes.fix("shop-api!41")
        XCTAssertTrue(ok)
        let posts = stub.requests(method: "POST", pathPrefix: "/v1/terminal")
        XCTAssertEqual(posts.count, 1, "one message")
        XCTAssertTrue(posts[0].body.contains("Fix change shop-api!41: pipeline failed, 3 new comments"), posts[0].body)
        XCTAssertFalse(posts[0].body.contains("Add rate limiter"), "no forge text")
        XCTAssertEqual(m.terminal.messages.last?.text, "Fix change shop-api!41: pipeline failed, 3 new comments", "it shows in the chat like a typed message")
    }

    /// Should-fix 4: a failed Fix it send never writes "Fix change …" into the composer (and two failures never stack); the
    /// reason shows in the row, and its Retry sends the same one message.
    func testFailedFixLeavesTheDraftAloneAndShowsInTheRow() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let up = BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "app-a")
        let down = BridgeConfig(baseURL: URL(string: "http://127.0.0.1:1")!, sessionKey: "app-a")   // nothing listens: the send fails
        var c = down
        let m = AIWindowModel(host: FakeHost(), sessionKey: "app-a", config: { c }, directory: tmpDir(), defaults: defaults())
        m.changes.setHint(5)
        let o: [String: Any] = ["last": 5, "changes": ChangesFixture.rows(now: Date().timeIntervalSince1970 * 1000), "checkedAt": 1000]
        m.changes.apply(try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: o)))
        m.draft = "half a thought"
        let drafts = [m.askDraft, m.termDraft]
        let first = await m.changes.fix("shop-api!41")
        let second = await m.changes.fix("shop-api!41")
        XCTAssertFalse(first); XCTAssertFalse(second)
        XCTAssertEqual([m.askDraft, m.termDraft], drafts, "his draft is his: nothing added, nothing stacked")
        XCTAssertNil(m.replyingTo)
        XCTAssertNotNil(m.changes.fixError["shop-api!41"], "the row says why")
        XCTAssertNil(m.changes.fixError["shop-api!42"], "only the row that failed")
        XCTAssertFalse(m.terminal.messages.contains { $0.text.hasPrefix("Fix change") }, "a failed send is not in the chat")
        c = up
        let retry = await m.changes.fix("shop-api!41")
        XCTAssertTrue(retry)
        XCTAssertNil(m.changes.fixError["shop-api!41"])
        XCTAssertEqual([m.askDraft, m.termDraft], drafts)
    }

    // MARK: item 11, usage line

    func testUsageLineCountsOnlyAndHiddenWhenNotAvailable() throws {
        let j = #"{"available":true,"today":"2026-12-09","day":{"date":"2026-12-08","models":[{"model":"claude-opus-5-5","tokens":64100000},{"model":"claude-sonnet-5-5","tokens":12400}]},"week":{"since":"2026-12-03","until":"2026-12-09","models":[{"model":"claude-opus-5-5","tokens":3120000000},{"model":"claude-fable-5-2","tokens":760000000}]}}"#
        let u = try JSONDecoder().decode(UsageReport.self, from: Data(j.utf8))
        XCTAssertEqual(u.line, "Tokens yesterday: Opus 5.5 64M, Sonnet 5.5 12k. Last 7 days: Opus 5.5 3.1B, Fable 5.2 760M.")
        XCTAssertFalse(u.line!.contains("%"))
        XCTAssertNil(try JSONDecoder().decode(UsageReport.self, from: Data(#"{"available":false}"#.utf8)).line)
        var today = u; today.day?.date = "2026-12-09"
        XCTAssertTrue(today.line!.hasPrefix("Tokens today: "))
        var old = u; old.day?.date = "2026-12-01"
        XCTAssertTrue(old.line!.hasPrefix("Tokens on Dec 1: "))
        XCTAssertEqual(UsageReport.count(950), "950"); XCTAssertEqual(UsageReport.count(1_000_000), "1M"); XCTAssertEqual(UsageReport.count(2_500), "2.5k")
        XCTAssertEqual(UsageReport.modelName("claude-haiku-5-5"), "Haiku 5.5"); XCTAssertEqual(UsageReport.modelName("gpt-x"), "gpt-x")
    }

    func testUsageRouteAndAnOlderBridge() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let client = BridgeClient(config: BridgeConfig(baseURL: URL(string: stub.url)!, sessionKey: "k"))
        do { _ = try await client.usage(); XCTFail("404 throws") } catch BridgeError.http(404, _) {}
        stub.setUsage(["available": true, "today": "2026-12-09", "day": ["date": "2026-12-09", "models": [["model": "claude-opus-5-5", "tokens": 5]]], "week": ["models": []]])
        let u = try await client.usage()
        XCTAssertEqual(u.line, "Tokens today: Opus 5.5 5.")
    }
}
