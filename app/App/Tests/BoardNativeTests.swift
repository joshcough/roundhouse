import XCTest
import WebKit
import BridgeChat
@testable import RoundhouseChat

/// Native shell steps 3 to 5 (the native-shell plan, "Step 4", "Step 5"): the `nrNative`
/// messages, the `nr-native` event script in a real page, the app's dictation for the board's box (the scripted engine,
/// the Mac's Whisper pass through a StubBridge), the router's actions and the Siri lanes.
@MainActor
final class BoardNativeTests: XCTestCase {

    // MARK: the messages

    func testTheMessagesTheAppTakes() {
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "cards"]), .cards)
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "cards", "leave": "ask-1"]), .leaveCard("ask-1"))   // to-do #3071
        XCTAssertNil(BoardNative.message(["v": 1, "op": "cards", "leave": ""]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "cards", "leave": 7]))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "attach"]), .attach)
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "share", "name": "roundhouse-chat-2026-12-17-1504.md", "text": "# Chat"]), .share(name: "roundhouse-chat-2026-12-17-1504.md", text: "# Chat"))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "dictation", "action": "start", "draft": "fix the"]), .dictation(.start, draft: "fix the"))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "dictation", "action": "start"]), .dictation(.start, draft: ""))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "dictation", "action": "stop", "draft": "ignored"]), .dictation(.stop, draft: ""))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "dictation", "action": "stop", "send": true]), .dictation(.stop, draft: "", send: true))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "dictation", "action": "cancel", "send": true]), .dictation(.cancel, draft: ""))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "dictation", "action": "cancel"]), .dictation(.cancel, draft: ""))
    }

    /// Story #323: hands-free's four asks; a speak needs an id and words; only a real true lets his voice cut it off.
    func testTheHandsFreeMessages() {
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "listen"]), .handsFree(.listen))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "quiet"]), .handsFree(.quiet))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "end"]), .handsFree(.end))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "speak", "id": "n7", "text": "Done.", "bargeIn": true]), .handsFree(.speak(id: "n7", text: "Done.", bargeIn: true)))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "speak", "id": "n7", "text": "Done.", "bargeIn": 1]), .handsFree(.speak(id: "n7", text: "Done.", bargeIn: false)))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "handsfree", "action": "speak", "id": "n7", "text": "Done."]), .handsFree(.speak(id: "n7", text: "Done.", bargeIn: false)))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "handsfree", "action": "speak", "text": "Done."]), "no id")
        XCTAssertNil(BoardNative.message(["v": 1, "op": "handsfree", "action": "speak", "id": "n7", "text": String(repeating: "a", count: BoardNative.maxSpeak + 1)]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "handsfree", "action": "allow"]), "no way to decide a card by voice")
        XCTAssertNil(BoardNative.message(["v": 1, "op": "handsfree"]))
        let js = BoardNative.handsFreeScript("heard", text: "deploy \"it\"\u{2028}")
        XCTAssertTrue(js.hasPrefix("window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: {"))
        XCTAssertTrue(js.contains(#""event":"heard""#) && js.contains(#""kind":"handsfree""#) && js.contains("\\u2028"), js)
    }

    func testAnythingElseIsDropped() {
        XCTAssertNil(BoardNative.message("cards"))
        XCTAssertNil(BoardNative.message(["op": "cards"]), "no version")
        XCTAssertNil(BoardNative.message(["v": 2, "op": "cards"]))
        XCTAssertNil(BoardNative.message(["v": true, "op": "cards"]), "a boolean is not version 1")
        XCTAssertNil(BoardNative.message(["v": "1", "op": "cards"]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "decide", "id": "a1", "allow": true]), "no way to decide a card")
        XCTAssertNil(BoardNative.message(["v": 1, "op": "dictation", "action": "record"]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "dictation"]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "share", "name": "../x.md", "text": "a"]), "story #152: a file name is never a path")
        XCTAssertNil(BoardNative.message(["v": 1, "op": "share", "name": "x.html", "text": "a"]), "only a Markdown file")
        XCTAssertNil(BoardNative.message(["v": 1, "op": "share", "name": "x.md"]), "no text")
        XCTAssertNil(BoardNative.message(["v": 1, "op": "share", "name": "x.md", "text": String(repeating: "a", count: BoardNative.maxShare + 1)]))
        XCTAssertEqual(BoardNative.shareScript(ok: true), "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: {kind: \"share\", ok: true}}));")
        // to-do #2299: a chat picture's own bytes, under a picture's name; never a path, never anything but a picture
        let png = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 13, 1, 2])
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "sharePicture", "name": "img_abc123.png", "base64": png.base64EncodedString()]), .sharePicture(name: "img_abc123.png", data: png))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "sharePicture", "name": "../img.png", "base64": png.base64EncodedString()]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "sharePicture", "name": "img.html", "base64": png.base64EncodedString()]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "sharePicture", "name": "img.png", "base64": Data("<html>not a picture</html>".utf8).base64EncodedString()]))
        XCTAssertNil(BoardNative.message(["v": 1, "op": "sharePicture", "name": "img.png", "base64": "%%%"]))
        XCTAssertEqual(BoardNative.shareScript(ok: false, kind: "sharePicture"), "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: {kind: \"sharePicture\", ok: false}}));")
        XCTAssertNil(BoardNative.message(["v": 1, "op": "dictation", "action": "start", "draft": String(repeating: "a", count: BoardNative.maxDraft + 1)]))
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "dictation", "action": "start", "draft": String(repeating: "a", count: BoardNative.maxDraft)]),
                       .dictation(.start, draft: String(repeating: "a", count: BoardNative.maxDraft)))
    }

    /// The handler's gate is step 2's: the main frame of nr-board://app only.
    func testTheGate() {
        XCTAssertTrue(BoardShell.accepts(mainFrame: true, scheme: "nr-board", host: "app", port: 0))
        XCTAssertFalse(BoardShell.accepts(mainFrame: false, scheme: "nr-board", host: "app", port: 0))
        XCTAssertFalse(BoardShell.accepts(mainFrame: true, scheme: "http", host: "127.0.0.1", port: 8788))
    }

    /// Story #512: the board's camera button.
    func testTheCaptureMessage() {
        XCTAssertEqual(BoardNative.message(["v": 1, "op": "capture"]), .capture)
        XCTAssertNil(BoardNative.message(["v": 2, "op": "capture"]))
    }

    func testTheFeaturesScript() {
        XCTAssertEqual(BoardNative.featuresScript(dictation: true), "window.nrNativeFeatures = Object.freeze({dictation: true, attach: true, share: true, sharePicture: true, capture: true, handsFree: false});")
        XCTAssertEqual(BoardNative.featuresScript(dictation: false), "window.nrNativeFeatures = Object.freeze({dictation: false, attach: true, share: true, sharePicture: true, capture: true, handsFree: false});")
        XCTAssertEqual(BoardNative.featuresScript(dictation: true, handsFree: true), "window.nrNativeFeatures = Object.freeze({dictation: true, attach: true, share: true, sharePicture: true, capture: true, handsFree: true});")
    }

    /// The attach menu's pictures (msg #470): a PNG or JPEG goes as it is, base64, in one `nr-native` attach event;
    /// something that is not a picture is left out, and nothing at all sends no event.
    func testTheAttachScript() throws {
        XCTAssertNil(BoardNative.attachScript([]))
        XCTAssertNil(BoardNative.attachScript([Data("not a picture".utf8)]))
        let png = Data([0x89, 0x50, 0x4E, 0x47, 1]), jpg = Data([0xFF, 0xD8, 0xFF, 2])
        let js = try XCTUnwrap(BoardNative.attachScript([png, Data("x".utf8), jpg]))
        XCTAssertTrue(js.hasPrefix("window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: {"))
        XCTAssertTrue(js.contains("\"kind\":\"attach\""))
        XCTAssertTrue(js.contains(png.base64EncodedString())); XCTAssertTrue(js.contains(jpg.base64EncodedString()))
        XCTAssertEqual(BoardNative.picture(png)?.mime, "image/png"); XCTAssertEqual(BoardNative.picture(jpg)?.mime, "image/jpeg")
    }

    /// Story #277: a file from Files that is not a picture goes in the same event as {name, base64}; one over 10 MB as
    /// {name, size, tooBig} with no bytes (the page says it is too big); files alone still make an event.
    func testTheAttachScriptCarriesFiles() throws {
        let pdf = Data("%PDF-1.7 x".utf8)
        let js = try XCTUnwrap(BoardNative.attachScript([], files: [BoardNative.PickedFile(name: "Q3 \"report\".pdf", data: pdf, size: pdf.count),
                                                                    BoardNative.PickedFile(name: "huge.mov", data: nil, size: 50_000_000)]))
        XCTAssertTrue(js.contains("\"pictures\":[]"))
        XCTAssertTrue(js.contains(pdf.base64EncodedString()))
        XCTAssertTrue(js.contains(#"{"name":"huge.mov","size":50000000,"tooBig":true}"#), js)
        let over = try XCTUnwrap(BoardNative.attachScript([], files: [BoardNative.PickedFile(name: "x.bin", data: Data(count: BoardNative.fileMax + 1), size: BoardNative.fileMax + 1)]))
        XCTAssertTrue(over.contains("\"tooBig\":true")); XCTAssertLessThan(over.count, 400, "bytes over the cap are never sent to the page")
        XCTAssertNil(BoardNative.attachScript([], files: []))
    }

    /// Story #277: Files' pick: a picture by its type goes as a picture, a text file as a file, a big one with no bytes read.
    func testPickReadsOnlyWhatFits() throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let txt = dir.appendingPathComponent("notes.txt"), png = dir.appendingPathComponent("shot.png"), big = dir.appendingPathComponent("big.zip")
        try Data("hello".utf8).write(to: txt)
        try Data([0x89, 0x50, 0x4E, 0x47, 1, 2, 3]).write(to: png)
        try Data(count: BoardNative.fileMax + 1).write(to: big)
        let t = BoardNative.pick(txt)
        XCTAssertNil(t.picture); XCTAssertEqual(t.file, BoardNative.PickedFile(name: "notes.txt", data: Data("hello".utf8), size: 5))
        let p = BoardNative.pick(png)
        XCTAssertNotNil(p.picture); XCTAssertNil(p.file)
        let b = BoardNative.pick(big)
        XCTAssertNil(b.picture); XCTAssertEqual(b.file?.data, nil); XCTAssertEqual(b.file?.size, BoardNative.fileMax + 1)
        XCTAssertTrue(BoardNative.pick(dir).picture == nil && BoardNative.pick(dir).file == nil, "a folder is nothing")
    }

    // MARK: the event script, in a real page

    func testTheEventReachesThePageAsItWasSent() async throws {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 200, height: 200))
        web.loadHTMLString("<html><body></body></html>", baseURL: nil)
        for _ in 0..<50 where web.isLoading { try await Task.sleep(for: .milliseconds(100)) }
        _ = try await web.evaluateJavaScript("window.got = []; window.addEventListener('nr-native', e => window.got.push(JSON.stringify(e.detail))); 0")
        let awkward = "it's \"quoted\" </script><script>alert(1)</script> \\ back\u{2028}line\u{2029}para \u{1F600}"
        let e = BoardNative.Event(listening: true, refining: false, note: "", was: "", text: awkward)
        _ = try await web.evaluateJavaScript(BoardNative.script(e) + ";0")
        _ = try await web.evaluateJavaScript(BoardNative.script(BoardNative.Event(listening: false, refining: true, note: "Mac didn\u{2019}t answer")) + ";0")
        let got = try await web.evaluateJavaScript("JSON.stringify(window.got)") as? String
        let rows = try JSONSerialization.jsonObject(with: Data((got ?? "[]").utf8)) as? [String]
        XCTAssertEqual(rows?.count, 2)
        let first = try JSONSerialization.jsonObject(with: Data((rows?[0] ?? "{}").utf8)) as? [String: Any]
        XCTAssertEqual(first?["kind"] as? String, "dictation")
        XCTAssertEqual(first?["text"] as? String, awkward, "the text arrives exactly, nothing of it run")
        XCTAssertEqual(first?["was"] as? String, "")
        XCTAssertEqual(first?["listening"] as? Bool, true)
        let second = try JSONSerialization.jsonObject(with: Data((rows?[1] ?? "{}").utf8)) as? [String: Any]
        XCTAssertTrue(second?["text"] is NSNull)
        XCTAssertTrue(second?["was"] is NSNull)
        XCTAssertEqual(second?["refining"] as? Bool, true)
        let alerted = try await web.evaluateJavaScript("typeof window.alerted") as? String
        XCTAssertEqual(alerted, "undefined")
    }

    // MARK: the app's dictation

    private var stub = StubBridge()

    override func setUpWithError() throws {
        stub = StubBridge()
        try stub.start()
    }
    override func tearDown() { stub.stop() }

    private func dictation(_ partials: [String], seconds: Double = 2, defaults: UserDefaults) -> (BoardDictation, ScriptedDictation) {
        let engine = ScriptedDictation(script: .init(partials: partials, every: 0.05, seconds: seconds))
        let base = URL(string: stub.url)!
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: base, sessionKey: "t")) }, defaults: defaults)
        let d = BoardDictation(engine: engine, audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost())
        d.inFront = { true }
        return (d, engine)
    }

    private func defaults() throws -> UserDefaults {
        let name = "board-dictation-\(UUID().uuidString)"
        let d = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { d.removePersistentDomain(forName: name) }
        // he picked the Mac and the bridge has the add-on (story #240: neither is the default any more)
        d.set(true, forKey: DictationRefine.useMacKey); d.set(true, forKey: DictationRefine.offeredKey)
        return d
    }

    private func wait(_ what: String, _ ok: @escaping () -> Bool, seconds: Double = 5) async {
        let until = Date().addingTimeInterval(seconds)
        while !ok() && Date() < until { try? await Task.sleep(for: .milliseconds(25)) }
        XCTAssertTrue(ok(), what)
    }

    /// The page's rule (board ChatHelpers.dictatedDraft): an event's text replaces the box only while it is `was`.
    private func apply(_ events: [BoardNative.Event], to draft: String) -> String {
        events.reduce(draft) { box, e in
            if let w = e.was, let t = e.text, w == box { return t }
            return box
        }
    }

    func testSpeakFillsTheBoxThenTheMacsWordsReplaceIt() async throws {
        stub.setTranscribe(text: "Open GitHub on the iPad.", delay: 0.2)
        let (d, _) = dictation(["open get", "open get hub on the"], defaults: try defaults())
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "Hi.")
        XCTAssertTrue(d.listening)
        XCTAssertEqual(events.first?.listening, true)
        await wait("Apple's words, fixed up, onto the base", { self.apply(events, to: "Hi.").contains("GitHub on the") }, seconds: 30)
        d.stop()
        XCTAssertFalse(d.listening)
        // The event, not the clock: the clip reached the Mac, the Mac's text landed, and the refining state was cleared.
        await wait("the clip went to the Mac", { self.stub.requests(method: "POST", pathPrefix: "/v1/transcribe").count == 1 }, seconds: 30)
        await wait("the Mac's text replaced the dictated part", { self.apply(events, to: "Hi.") == "Hi. Open GitHub on the iPad." }, seconds: 30)
        await wait("refining cleared", { events.last?.refining == false }, seconds: 30)
        XCTAssertTrue(events.contains { $0.refining }, "refining shown while the Mac works")
        XCTAssertFalse(events.last?.refining ?? true)
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/transcribe").count, 1, "the clip went to the Mac")
    }

    /// To-do #3047: Send stops the microphone and the page sends once neither listening nor refining is on. Without the
    /// Mac's pass that was at once, so the message went with a first guess, before the recognizer's last words were in.
    func testStopSaysRefiningUntilTheLastWordsAreIn() async throws {
        let own = try defaults()
        own.set(false, forKey: DictationRefine.useMacKey)
        let engine = ScriptedDictation(script: .init(partials: ["install the latest"], every: 0.1, last: "install the latest Game maker app"))
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t")) }, defaults: own)
        let d = BoardDictation(engine: engine, audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost())
        d.inFront = { true }
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "")
        await wait("a first guess", { events.contains { $0.text == "install the latest" } })
        d.stop()
        await wait("stopped", { events.last?.listening == false && events.last?.refining == false })
        let sent = try XCTUnwrap(events.firstIndex { !$0.listening && !$0.refining && $0.note.isEmpty })
        XCTAssertEqual(apply(Array(events[...sent]), to: ""), "install the latest Game maker app", "what the page sends")
    }

    // MARK: Send while listening (to-do #3270)

    /// The page's part of a held Send (board NativeEvent, SendNow): each event's words go in, and the first one with nothing on its
    /// way any more sends the box and empties it.
    @MainActor private final class Page {
        var box = "", dictated: String? = "", sent: [String] = [], sentAt: Date?, holding = false
        func take(_ e: BoardNative.Event) {
            if let w = e.was, let t = e.text, w == box || dictated == box, t != box { box = t; dictated = t }
            if holding, !e.listening, !e.refining { sent.append(box); box = ""; dictated = nil; holding = false; sentAt = Date() }
        }
        func send(_ d: BoardDictation) -> Date { holding = true; let t = Date(); d.stop(sending: true); return t }
    }

    private func sendWhileListening(_ script: ScriptedDictation.Script, mac: Bool = true, macText: String = "", delay: Double = 0,
                                    after: Double = 0) async throws -> (page: Page, took: Double, d: BoardDictation) {
        stub.setTranscribe(text: macText, delay: delay)
        let own = try defaults(), base = URL(string: stub.url)!
        own.set(mac, forKey: DictationRefine.useMacKey)
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: base, sessionKey: "t")) }, defaults: own)
        let d = BoardDictation(engine: ScriptedDictation(script: script), audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost())
        d.inFront = { true }
        let page = Page()
        d.send = { page.take($0) }
        d.start(draft: "")
        await wait("his words in the box") { page.box.contains("fix the") }
        try await Task.sleep(for: .seconds(after))
        let t = page.send(d)
        await wait("sent", { !page.sent.isEmpty }, seconds: 12)
        return (page, (page.sentAt ?? Date()).timeIntervalSince(t), d)
    }
    /// Nothing more is written or sent once it went; the next message is his own.
    private func assertOver(_ page: Page, _ words: String, line: UInt = #line) async throws {
        page.box = "next"
        try await Task.sleep(for: .seconds(3))
        XCTAssertEqual(page.sent, [words], "sent once, whole", line: line)
        XCTAssertEqual(page.box, "next", "no late words in the next message", line: line)
    }

    func testSendTakesTheMacsWordsWhenTheyComeSoon() async throws {
        for after in [0, 0.3] {
            let r = try await sendWhileListening(.init(partials: ["fix the"], every: 0.05, seconds: 2, last: "fix the bored today", lastAfter: 0.3),
                                                 macText: "Fix the board today.", delay: 0.5, after: after)
            XCTAssertLessThan(r.took, 1.5 + 1)
            try await assertOver(r.page, "Fix the board today.")
        }
    }

    func testSendDoesNotWaitForASlowMacAndLosesNoWord() async throws {
        let r = try await sendWhileListening(.init(partials: ["fix the"], every: 0.05, seconds: 2, last: "fix the bored today", lastAfter: 0.3),
                                             macText: "Fix the board today.", delay: 2.5)
        XCTAssertGreaterThan(r.took, 1.2, "the Mac had its time")
        XCTAssertLessThan(r.took, 1.5 + 0.8, "and no more")
        try await assertOver(r.page, "fix the bored today")
    }

    /// The device's own last words are never cut by the Mac's time running out.
    func testSendWaitsForTheDevicesLastWordsLongerThanForTheMac() async throws {
        let r = try await sendWhileListening(.init(partials: ["fix the"], every: 0.05, seconds: 2, last: "fix the board today", lastAfter: 1.9),
                                             macText: "Late.", delay: 6)
        try await assertOver(r.page, "fix the board today")
    }

    func testSendAfterStopStillHasTheCap() async throws {
        stub.setTranscribe(text: "Late.", delay: 4)
        let (d, _) = dictation(["fix the board"], defaults: try defaults())
        let page = Page()
        d.send = { page.take($0) }
        d.start(draft: "")
        await wait("words") { page.box == "fix the board" }
        d.stop()
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(page.sent, [], "a plain Stop sends nothing")
        let t = page.send(d)
        await wait("sent", { !page.sent.isEmpty }, seconds: 12)
        XCTAssertLessThan(try XCTUnwrap(page.sentAt).timeIntervalSince(t), 2.3)
        try await assertOver(page, "fix the board")
    }

    /// A plain Stop still gives the Mac its whole time: the box is there to look at, nothing hangs.
    func testAPlainStopWaitsForASlowMac() async throws {
        stub.setTranscribe(text: "Fix the board today.", delay: 2.5)
        let (d, _) = dictation(["fix the bored today"], defaults: try defaults())
        let page = Page()
        d.send = { page.take($0) }
        d.start(draft: "")
        await wait("words") { page.box == "fix the bored today" }
        d.stop()
        await wait("the Mac's", { page.box == "Fix the board today." }, seconds: 8)
    }

    func testHisEditWins() async throws {
        stub.setTranscribe(text: "The Mac's words.", delay: 0.1)
        let (d, _) = dictation(["some words"], defaults: try defaults())
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "")
        await wait("words arrived") { events.contains { $0.text == "some words" } }
        d.stop()
        await wait("the refine answered") { events.contains { $0.text?.contains("The Mac") == true } }
        XCTAssertEqual(apply(events, to: "some words, typed"), "some words, typed", "a box he changed is never written")
    }

    func testCancelDropsTheClipAndWritesNothingMore() async throws {
        stub.setTranscribe(text: "Never.", delay: 0.1)
        let (d, _) = dictation(["one", "one two", "one two three"], defaults: try defaults())
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "")
        await wait("a first word") { events.contains { $0.text == "one" } }
        d.cancel()
        XCTAssertFalse(d.listening)
        let n = events.filter { $0.text != nil }.count
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertEqual(events.filter { $0.text != nil }.count, n, "nothing written after a cancel")
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/transcribe").count, 0, "no clip uploaded")
        XCTAssertEqual(events.last?.listening, false)
    }

    func testNoStartWhileTheAppIsNotInFront() throws {
        let (d, engine) = dictation(["x"], defaults: try defaults())
        d.inFront = { false }
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "")
        XCTAssertFalse(d.listening)
        XCTAssertNotEqual(engine.state, .listening)
        XCTAssertTrue(events.isEmpty)
    }

    func testListeningEndsByItselfAfterTheLimit() async throws {
        let (d, _) = dictation(["a", "a b", "a b c", "a b c d"], defaults: try defaults())
        d.maxListen = .milliseconds(150)
        d.start(draft: "")
        XCTAssertTrue(d.listening)
        await wait("stopped at the limit") { !d.listening }
    }

    /// #723: a Mac that does not answer leaves Apple's words and says nothing.
    func testAMacThatDoesNotAnswerLeavesApplesWordsSilently() async throws {
        stub.setTranscribe(text: "late", delay: 30)
        let (d, _) = dictation(["short words"], seconds: 0.6, defaults: try defaults())
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "")
        await wait("words") { events.contains { $0.text == "short words" } }
        d.stop()
        await wait("the wait ran out", { events.last?.refining == false && events.contains { $0.refining } }, seconds: 25)   // ends as soon as it holds; 12 s was too short once on a loaded runner
        XCTAssertTrue(events.allSatisfy { $0.note.isEmpty }, "no 'didn't answer' line")
        XCTAssertEqual(apply(events, to: ""), DictationText.clean("short words", extra: ChatAppHost().dictationFixUps), "Apple's words, cleaned up, stay")
    }

    /// C3-3: Stop while a start is still on its way (the permission alerts): the microphone never comes on.
    func testStopDuringAStartKeepsTheMicrophoneOff() async throws {
        let engine = SlowStart()
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t")) },
                                       defaults: try defaults())
        let d = BoardDictation(engine: engine, audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost())
        d.inFront = { true }
        d.start(draft: "")
        XCTAssertEqual(engine.state, .idle, "still asking for permission")
        d.stop()
        try await Task.sleep(for: .milliseconds(400))
        XCTAssertNotEqual(engine.state, .listening, "the pending start was dropped")
        XCTAssertFalse(d.listening)
    }

    private func hand(_ engine: HandEngine) throws -> BoardDictation {
        let own = try defaults()
        own.set(false, forKey: DictationRefine.useMacKey)
        let refiner = DictationRefiner(makeClient: { BridgeClient(config: BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t")) }, defaults: own)
        let d = BoardDictation(engine: engine, audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost())
        d.inFront = { true }
        return d
    }

    /// To-do #2728: the button says "Wait…" until sound is kept, then "Stop"; what may be missing is said in words.
    func testThePageIsToldWhenTheMicrophoneIsComingOn() async throws {
        let engine = HandEngine(), d = try hand(engine)
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "")
        XCTAssertEqual(events.last?.starting, true); XCTAssertEqual(events.last?.listening, false)
        engine.state = .listening
        await wait("listening") { events.last?.listening == true && events.last?.starting == false }
        engine.missed = "A few words may be missing."
        await wait("told") { events.last?.note == "A few words may be missing." }
        d.cancel()
    }

    /// To-do #2728: Send while the microphone comes on asks for a stop and waits for the answer.
    func testAStopWhileItComesOnIsAnswered() throws {
        let engine = HandEngine(), d = try hand(engine)
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "typed")
        d.stop()
        XCTAssertEqual(events.last, BoardNative.Event())
        XCTAssertEqual(engine.stops, 1)
    }

    /// To-do #2728: the keyboard's autocorrect settles as Speak is tapped: the words come after the box as it is now.
    func testABoxThatChangedUnderTheTapGetsTheWords() async throws {
        let engine = HandEngine(), d = try hand(engine)
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "teh")
        d.start(draft: "the")
        XCTAssertEqual(engine.starts, 1)
        engine.state = .listening
        engine.partial = "red one"
        await wait("the words") { self.apply(events, to: "the") == "the red one" }
        d.start(draft: "something else")   // once words are in it the box is the app's
        engine.partial = "red one please"
        await wait("the next words") { self.apply(events, to: "the") == "the red one please" }
        d.cancel()
    }

    /// To-do #2728: Speak again while the last words of the one before are still coming: both keep all of theirs.
    func testSpeakAgainWaitsForTheLastWords() async throws {
        let engine = HandEngine(), d = try hand(engine)
        var events: [BoardNative.Event] = []
        d.send = { events.append($0) }
        d.start(draft: "")
        engine.state = .listening
        engine.partial = "do not"
        await wait("words") { self.apply(events, to: "") == "do not" }
        d.stop()
        d.start(draft: "do not")
        XCTAssertEqual(engine.starts, 1, "not yet")
        XCTAssertEqual(events.last?.starting, true)
        engine.partial = "do not send it"
        engine.finishing = false
        await wait("begun") { engine.starts == 2 }
        engine.state = .listening
        engine.partial = "before Friday"
        await wait("all of it") { self.apply(events, to: "") == "do not send it before Friday" }
        d.cancel()
    }

    func testAWaitingActionSurvivesARefresh() {
        let r = ShellRouter.shared
        r.run = nil
        for a in [ShellRouter.Action.cards, .chat, .lane("mrs")] {
            r.send(a)
            r.send(.refresh)
            XCTAssertEqual(r.pending, a)
            var got: [ShellRouter.Action] = []
            r.run = { got.append($0) }
            XCTAssertEqual(got, [a])
            r.run = nil
        }
    }

    // MARK: push and Siri

    func testTheRouterScripts() {
        XCTAssertEqual(ShellRouter.script(.refresh), MacShell.refreshScript)
        XCTAssertEqual(ShellRouter.script(.todo(7)), MacShell.todoScript(7))
        XCTAssertTrue(ShellRouter.script(.chat).contains("location.hash = \"/chat\""))
        XCTAssertTrue(ShellRouter.script(.cards).contains("location.hash = \"/chat\""))
        XCTAssertTrue(ShellRouter.script(.lane("jira")).contains("location.hash = \"/jira\""))
        XCTAssertTrue(ShellRouter.script(.lane("\"; alert(1); \"")).contains("location.hash = \"/chat\""), "only a fixed slug goes in")
    }

    func testTheSiriLanesAreTheBoardsRoutes() {
        XCTAssertEqual(BoardLane.allCases.map(\.slug), ["chat", "agents", "todos", "graph", "mrs", "jira"])
        XCTAssertEqual(Set(BoardLane.allCases.map(\.slug)), ShellRouter.lanes)
    }

    func testOpenLaneRoutesThroughTheRouter() async throws {
        let r = ShellRouter.shared
        r.run = nil
        var got: [ShellRouter.Action] = []
        r.run = { got.append($0) }
        _ = try await OpenLaneIntent(lane: .work).perform()
        XCTAssertEqual(got, [.lane("agents")])
        r.run = nil
    }

    func testTheLaneScriptsMoveARealPage() async throws {
        // As MacShellTests.testScriptsRunInAPage (to-do #316): the page comes from a scheme handler, the test waits for the
        // load to finish, and the hash is polled. It used to be loadHTMLString with an unreachable https base and at most
        // 5 s of isLoading: on a slow CI simulator the script ran before the page was there, and the hash stayed "".
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(PageScheme("<!doctype html><body></body>"), forURLScheme: "nr-test")
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 200, height: 200), configuration: config)
        let done = expectation(description: "loaded")
        let nav = LoadWait { done.fulfill() }
        web.navigationDelegate = nav
        web.load(URLRequest(url: URL(string: "nr-test://board/")!))
        await fulfillment(of: [done], timeout: 60)
        _ = try await web.evaluateJavaScript(ShellRouter.script(.lane("mrs")) + ";0")
        var hash: String?
        for _ in 0..<40 {
            hash = try await web.evaluateJavaScript("location.hash") as? String
            if hash == "#/mrs" { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(hash, "#/mrs")
    }
}

/// An engine whose start comes on only after a while (SpeechDictation waits for the permission alerts) and is dropped by
/// a stop before then.
@MainActor final class SlowStart: Dictation {
    private var pending: Task<Void, Never>?
    override func start(audio: DictationAudio) {
        pending = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(200))
            guard !Task.isCancelled else { return }
            self?.state = .listening
        }
    }
    override func stop() { pending?.cancel(); pending = nil; if state == .listening { state = .idle } }
}

/// To-do #2728: an engine the test moves by hand.
@MainActor final class HandEngine: Dictation {
    var starts = 0, stops = 0
    override func start(audio: DictationAudio) { starts += 1; partial = ""; finishing = false }
    override func stop() { stops += 1; state = .idle; finishing = false }
    override func finish() { finishing = true; state = .idle; audioEnded() }
}
