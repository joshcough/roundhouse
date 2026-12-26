import GameController
import XCTest
import UIKit
import WebKit
import BridgeChat
@testable import RoundhouseChat

/// The iPad's board shell (the native-shell plan, step 2, done-test 4): which window shows,
/// the scheme handler's table and headers, the message gate, the navigation rule (SEC-2), the start script, and in a real
/// WebKit page: the CSP from the scheme handler (D2) and a round trip through the relay to a StubBridge.
@MainActor
final class BoardShellTests: XCTestCase {
    private let mac = (url: URL(string: "http://127.0.0.1:8788/board/")!, token: String?.none)

    private func decide(onMac: Bool = false, hosted: Bool = false, macBoard: (url: URL, token: String?)? = nil,
                        seen: Bool? = true) -> Shell.Decision {
        Shell.decide(onMac: onMac, hostedTests: hosted, macBoard: macBoard, seen: seen)
    }

    // MARK: The strip under the board while typing (to-do #2251)

    /// On an iPhone with the keyboard up the strip (Via relay and the other chips) steps aside; the Hands-free or
    /// Listening sign stays while it is needed (MicSign); an iPad, and the keyboard down, keep all.
    func testTheStripStepsAsideWhileAPhoneTypes() {
        XCTAssertEqual(BoardShellView.strip(keyboardUp: true, phone: true, stopSign: false), .nothing)
        XCTAssertEqual(BoardShellView.strip(keyboardUp: true, phone: true, stopSign: true), .stopSignOnly)
        XCTAssertEqual(BoardShellView.strip(keyboardUp: false, phone: true, stopSign: false), .all)
        XCTAssertEqual(BoardShellView.strip(keyboardUp: true, phone: false, stopSign: false), .all, "an iPad keeps its strip")
        XCTAssertEqual(BoardShellView.strip(keyboardUp: false, phone: false, stopSign: true), .all)
    }

    // MARK: The native Stop only while the page's own cannot be seen (to-do #3256)

    private func sign(_ answer: @escaping () -> Bool?) -> (sign: MicSign, at: (Double) -> Void) {
        let s = MicSign()
        var t = 100.0
        s.now = { t }
        s.ask = { a in if let yes = answer() { a(yes) } }   // nil: the page never answers
        s.microphone(on: true)
        return (s, { t = 100 + $0; s.tick() })
    }

    func testNoNativeStopWhileThePagesIsOnTheScreen() {
        let (s, at) = sign { true }
        for t in stride(from: 0.0, through: 30, by: 0.5) { at(t); XCTAssertFalse(s.shows, "\(t) s") }
        s.microphone(on: false)
        XCTAssertFalse(s.shows)
    }

    /// The page draws its Stop a moment after the microphone comes on: nothing may flash. Gone from the screen, the native
    /// one comes; back on it, it goes at once; the microphone off, it goes.
    func testTheNativeStopComesWhenThePagesIsGoneAndGoesWhenItIsBack() {
        var seen = false
        let (s, at) = sign { seen }
        at(0); at(0.5); XCTAssertFalse(s.shows, "not before the page had time to draw it")
        seen = true; at(0.7); seen = false
        at(1.2); XCTAssertFalse(s.shows)
        at(1.7); XCTAssertTrue(s.shows, "Chat left the screen")
        seen = true; at(2.2); XCTAssertFalse(s.shows, "Chat is back")
        seen = false; at(4); XCTAssertTrue(s.shows)
        s.microphone(on: false); XCTAssertFalse(s.shows, "the microphone is off")
    }

    func testAPageThatDoesNotAnswerGetsTheNativeStop() {
        var answers = true
        let (s, at) = sign { answers ? true : nil }
        at(0); answers = false
        at(0.5); at(2); XCTAssertFalse(s.shows, "a busy page answers late: nothing moves for that")
        at(3.1); XCTAssertTrue(s.shows, "stuck")
    }

    /// An answer to an ask of the dictation before says nothing of this one.
    func testALateAnswerOfTheDictationBeforeCountsForNothing() {
        let s = MicSign()
        var t = 0.0, late: [@MainActor (Bool) -> Void] = []
        s.now = { t }; s.ask = { late.append($0) }
        s.microphone(on: true); s.tick()
        s.microphone(on: false); s.microphone(on: true)
        t = 3; s.tick()
        late[0](false)
        XCTAssertFalse(s.shows)
        t = 6; s.tick(); XCTAssertTrue(s.shows, "this one's own silence")
    }

    /// The page in a real WebKit: its Stop on the screen is seen, covered it is not, and a page without the script says no.
    func testThePageSaysWhetherItsStopIsSeen() async throws {
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 400))
        func seen() async throws -> Bool { try await web.evaluateJavaScript(BoardShellPage.stopSeenScript) as? Bool ?? false }
        let none = try await seen()
        XCTAssertFalse(none, "an older page")
        _ = try await web.evaluateJavaScript("window.nrStopSeen = () => true; 0")
        let yes = try await seen()
        XCTAssertTrue(yes)
    }

    /// The keyboard is up when its end frame covers at least 120 pt of the screen: not a hardware keyboard's bar, not a
    /// frame below the screen, not an empty one.
    func testTheKeyboardIsUpOnlyWhenItCoversTheScreen() {
        let screen = CGRect(x: 0, y: 0, width: 393, height: 852)
        XCTAssertTrue(KeyboardWatch.isUp(end: CGRect(x: 0, y: 516, width: 393, height: 336), screen: screen))
        XCTAssertFalse(KeyboardWatch.isUp(end: CGRect(x: 0, y: 852, width: 393, height: 336), screen: screen), "moved below the screen")
        XCTAssertFalse(KeyboardWatch.isUp(end: CGRect(x: 0, y: 797, width: 393, height: 55), screen: screen), "a hardware keyboard's bar")
        XCTAssertFalse(KeyboardWatch.isUp(end: .zero, screen: screen))
        XCTAssertFalse(KeyboardWatch.isUp(end: nil, screen: screen))
    }

    /// The watch follows UIKit's notifications: a frame change up, a hide down.
    func testTheKeyboardWatchFollowsUIKit() {
        let center = NotificationCenter()
        let watch = KeyboardWatch(center: center, connected: { false })
        XCTAssertFalse(watch.up)
        let shown = UIScreen.main.bounds
        center.post(name: UIResponder.keyboardWillChangeFrameNotification, object: nil,
                    userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: shown.height - 300, width: shown.width, height: 300))])
        XCTAssertTrue(watch.up)
        center.post(name: UIResponder.keyboardWillHideNotification, object: nil, userInfo: nil)
        XCTAssertFalse(watch.up)
    }

    /// To-do #3072: with a hardware keyboard the board's Reply takes the focus. One the system lists while the on-screen
    /// keyboard still comes up is not in use; its bar at the bottom, or connecting it again, says it is.
    func testAHardwareKeyboardCountsOnlyWhileNoOnScreenOneComesUp() {
        let center = NotificationCenter(), screen = UIScreen.main.bounds
        let rise = { (h: CGFloat) in
            center.post(name: UIResponder.keyboardWillChangeFrameNotification, object: nil,
                        userInfo: [UIResponder.keyboardFrameEndUserInfoKey: NSValue(cgRect: CGRect(x: 0, y: screen.height - h, width: screen.width, height: h))])
        }
        let hide = { center.post(name: UIResponder.keyboardWillHideNotification, object: nil, userInfo: nil) }
        var connected = true
        let watch = KeyboardWatch(center: center, connected: { connected })
        XCTAssertEqual(watch.state, .hardware)
        XCTAssertTrue(watch.script.hasPrefix("window.nrKeyboard = \"hardware\";"), watch.script)
        rise(300); XCTAssertEqual(watch.state, .up)
        hide(); XCTAssertEqual(watch.state, .down)
        rise(55); XCTAssertEqual(watch.state, .hardware)
        connected = false; center.post(name: .GCKeyboardDidDisconnect, object: nil)
        XCTAssertEqual(watch.state, .down)
        connected = true; center.post(name: .GCKeyboardDidConnect, object: nil)
        XCTAssertEqual(watch.state, .hardware)
    }

    // MARK: Shell.current (steps 3 to 5: the app is the board)

    /// to-do #544: after Edit saves a new address the page comes back on Settings (its #/settings), not on the board.
    func testAReloadCanComeBackOnSettings() {
        XCTAssertEqual(BoardShell.inSettings(BoardShell.start).absoluteString, "nr-board://app/board/#/settings")
        XCTAssertEqual(BoardShell.inSettings(BoardSettings.start), BoardSettings.start, "already a place: kept")
        XCTAssertEqual(BoardShell.navigation(BoardShell.inSettings(BoardShell.start), type: .other), .allow)
    }

    func testTheMacKeepsStepOne() {
        XCTAssertEqual(decide(onMac: true, macBoard: mac), .shell(.mac(url: mac.url, token: nil)))
        XCTAssertEqual(decide(onMac: true, macBoard: nil), .shell(.board), "a Mac on another machine's bridge: the bundled board (Q8)")
        XCTAssertEqual(decide(onMac: true, macBoard: nil, seen: false), .oldBridge)
    }

    func testEveryOtherDeviceShowsTheBundledBoard() {
        XCTAssertEqual(decide(), .shell(.board), "iPad and iPhone alike: no setting, no native window")
        XCTAssertEqual(decide(seen: false), .oldBridge, "the bridge said no appBoard (older than step 2, or its board off)")
        XCTAssertEqual(decide(seen: nil), .ask, "nothing remembered: one status read first")
    }

    func testAnUnknownAnswerIsTheBoardAfterTheWait() {
        XCTAssertEqual(ChatScreen.screen(for: .ask), .deciding)
        XCTAssertEqual(ChatScreen.screen(for: .ask, asked: true), .shell(.board))
        XCTAssertEqual(ChatScreen.screen(for: .oldBridge, asked: true), .oldBridge)
        XCTAssertEqual(ChatScreen.screen(for: .none), .empty)
    }

    /// The store build (no built-in address): first-run setup until an address, a relay pairing or the demo exists.
    func testFirstRunSetupOnlyWithNoAddressAndNoPairing() {
        let none = URL(string: "https://\(BridgeConfig.noBridgeHost)/")!, some = URL(string: "http://127.0.0.1:47613")!
        XCTAssertTrue(Shell.needsSetup(onMac: false, hostedTests: false, base: none, relayReady: false))
        XCTAssertFalse(Shell.needsSetup(onMac: false, hostedTests: false, base: some, relayReady: false), "an address (the demo's too)")
        XCTAssertFalse(Shell.needsSetup(onMac: false, hostedTests: false, base: none, relayReady: true), "paired through the relay")
        XCTAssertFalse(Shell.needsSetup(onMac: true, hostedTests: false, base: none, relayReady: false), "the Mac has its own port")
        XCTAssertFalse(Shell.needsSetup(onMac: false, hostedTests: true, base: none, relayReady: false))
        XCTAssertEqual(ChatScreen.screen(for: .setup), .setup)
        XCTAssertEqual(ChatScreen.screen(for: .setup, asked: true), .setup)
    }

    func testHostedTestsShowNothing() {
        XCTAssertEqual(decide(hosted: true), .none)
        XCTAssertNil(Shell.current())   // this process hosts the unit tests
    }

    func testTheAnswerIsRememberedPerAddress() throws {
        let d = try XCTUnwrap(UserDefaults(suiteName: "board-seen-\(UUID().uuidString)"))
        let a = URL(string: "http://127.0.0.1:8791")!, b = URL(string: "https://mac.tail.ts.net/claude")!
        XCTAssertNil(Shell.seen(a, defaults: d))
        Shell.remember(true, for: a, defaults: d)
        Shell.remember(false, for: b, defaults: d)
        XCTAssertEqual(Shell.seen(a, defaults: d), true)
        XCTAssertEqual(Shell.seen(b, defaults: d), false)
        Shell.remember(false, for: a, defaults: d)
        XCTAssertEqual(Shell.seen(a, defaults: d), false)
    }

    /// NC-4: an answer is remembered only for the address the monitor last read status from.
    func testOnlyTheCurrentAddressIsRemembered() throws {
        let name = "board-seen2-\(UUID().uuidString)"
        let d = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { d.removePersistentDomain(forName: name) }
        let old = URL(string: "http://127.0.0.1:8791")!, new = URL(string: "http://127.0.0.1:8792")!
        d.set(old.absoluteString, forKey: BridgeMonitor.bridgeSeenKey)
        Shell.rememberIfCurrent(reached: true, appBoard: true, for: new, defaults: d)
        XCTAssertNil(Shell.seen(new, defaults: d), "stale caps from the old bridge are not the new address's answer")
        Shell.rememberIfCurrent(reached: true, appBoard: true, for: old, defaults: d)
        XCTAssertEqual(Shell.seen(old, defaults: d), true)
        d.set(new.absoluteString, forKey: BridgeMonitor.bridgeSeenKey)
        Shell.rememberIfCurrent(reached: false, appBoard: true, for: new, defaults: d)
        XCTAssertNil(Shell.seen(new, defaults: d), "no good read: nothing remembered")
    }

    // MARK: the scheme handler

    private func answer(_ s: String, method: String = "GET") -> HTTPURLResponse { BoardShell.answer(url: URL(string: s), method: method, folder: BoardShell.folder).0 }

    func testTheSchemeHandlerServesTheTableOnly() {
        for p in BoardShell.files.keys { XCTAssertEqual(answer("nr-board://app" + p).statusCode, 200, p) }
        XCTAssertEqual(answer("nr-board://app/board/VERSION").statusCode, 404, "a file in the folder but not in the table")
        XCTAssertEqual(answer("nr-board://app/board/SOURCE").statusCode, 404)
        XCTAssertEqual(answer("nr-board://app/board/../board/board.js").statusCode, 404)
        XCTAssertEqual(answer("nr-board://app/board").statusCode, 404)
        XCTAssertEqual(answer("nr-board://app/v1/status").statusCode, 404)
        XCTAssertEqual(answer("nr-board://evil/board/").statusCode, 404, "host app only")
        XCTAssertEqual(answer("nr-board://app:8/board/").statusCode, 404)
        XCTAssertEqual(answer("http://app/board/").statusCode, 404)
        XCTAssertEqual(answer("nr-board://app/board/", method: "POST").statusCode, 405)
    }

    func testTheDocumentCarriesTheCSPWithNoNetwork() {
        let doc = answer("nr-board://app/board/")
        let csp = doc.value(forHTTPHeaderField: "Content-Security-Policy") ?? ""
        XCTAssertTrue(csp.contains("connect-src 'none'"), csp)
        XCTAssertFalse(csp.contains("connect-src 'self'"))
        XCTAssertTrue(csp.contains("default-src 'none'") && csp.contains("script-src 'self'") && csp.contains("frame-ancestors 'none'"))
        XCTAssertEqual(doc.value(forHTTPHeaderField: "Content-Type"), "text/html; charset=utf-8")
        XCTAssertEqual(doc.value(forHTTPHeaderField: "X-Frame-Options"), "DENY")
        XCTAssertEqual(doc.value(forHTTPHeaderField: "Cache-Control"), "no-store")
        let js = answer("nr-board://app/board/board.js")
        XCTAssertEqual(js.value(forHTTPHeaderField: "Content-Type"), "text/javascript; charset=utf-8")
        XCTAssertEqual(js.value(forHTTPHeaderField: "X-Content-Type-Options"), "nosniff")
        XCTAssertNil(js.value(forHTTPHeaderField: "Content-Security-Policy"))
    }

    // MARK: the gate, navigation, the start script

    func testTheMessageGate() {
        XCTAssertTrue(BoardShell.accepts(mainFrame: true, scheme: "nr-board", host: "app", port: 0))
        XCTAssertFalse(BoardShell.accepts(mainFrame: false, scheme: "nr-board", host: "app", port: 0), "a frame")
        XCTAssertFalse(BoardShell.accepts(mainFrame: true, scheme: "https", host: "app", port: 0))
        XCTAssertFalse(BoardShell.accepts(mainFrame: true, scheme: "nr-board", host: "evil", port: 0))
        XCTAssertFalse(BoardShell.accepts(mainFrame: true, scheme: "", host: "", port: 0), "an opaque origin")
        XCTAssertFalse(BoardShell.accepts(mainFrame: true, scheme: "http", host: "127.0.0.1", port: 8788))
    }

    func testOnlyATappedLinkOpensOutside() {
        let mr = URL(string: "https://gitlab.com/x/-/merge_requests/1")!
        XCTAssertEqual(BoardShell.navigation(mr, type: .linkActivated), .openOutside(mr))
        XCTAssertEqual(BoardShell.navigation(URL(string: "mailto:a@b.c")!, type: .linkActivated), .openOutside(URL(string: "mailto:a@b.c")!))
        for t: WKNavigationType in [.other, .formSubmitted, .reload, .backForward, .formResubmitted] {
            XCTAssertEqual(BoardShell.navigation(mr, type: t), .cancel, "the same address, type \(t.rawValue): opens nothing")
        }
        XCTAssertEqual(BoardShell.navigation(URL(string: "nr-board://app/board/#/todos")!, type: .other), .allow)
        XCTAssertEqual(BoardShell.navigation(URL(string: "nr-board://app/board/")!, type: .reload), .allow)
        XCTAssertEqual(BoardShell.navigation(URL(string: "nr-board://evil/board/")!, type: .linkActivated), .cancel)
        XCTAssertEqual(BoardShell.navigation(URL(string: "javascript:alert(1)")!, type: .linkActivated), .cancel)
        XCTAssertEqual(BoardShell.navigation(URL(string: "tel:123")!, type: .linkActivated), .cancel)
        XCTAssertEqual(BoardShell.navigation(URL(string: "about:blank")!, type: .other), .cancel)
        XCTAssertEqual(BoardShell.navigation(nil, type: .linkActivated), .cancel)
    }

    func testTheStartScriptHoldsNoToken() {
        let s = BoardShell.startScript
        XCTAssertTrue(s.contains("window.nrNativeShell = true"))
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
        XCTAssertTrue(s.contains("window.nrDeviceKind = \"\(kind)\""), s)
        XCTAssertTrue(s.contains("Notification"))
        XCTAssertTrue(s.contains("nr-app"))
        XCTAssertFalse(s.lowercased().contains("token"))
        XCTAssertFalse(s.contains("localStorage"))
    }

    // MARK: a real page

    /// D2 rests on this: WebKit applies the CSP that the scheme handler's HTTPURLResponse carries. An image from elsewhere
    /// and a fetch of the bridge's address are each blocked with a violation (img-src, connect-src), the fetch rejects, and
    /// a scripted navigation leaves the page where it is and opens nothing (SEC-2).
    func testCSPHoldsOnTheScheme() async throws {
        let page = BoardShellPage(relay: BoardRelay(config: { BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t") }))
        var opened: [URL] = []
        page.openOutside = { opened.append($0) }
        let host = UIWindow(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        page.webView.frame = host.bounds
        host.addSubview(page.webView)
        page.load()
        try await waitLoaded(page)
        let r = try await page.webView.callAsyncJavaScript(BoardShellPage.probeScript, arguments: ["bridge": "http://127.0.0.1:8788/v1/status"], contentWorld: .page) as? String
        let o = try XCTUnwrap(r.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any], r ?? "nil")
        let v = (o["violations"] as? [String]) ?? []
        XCTAssertTrue(v.contains { $0.hasPrefix("img-src") }, "img-src violation: \(v)")
        XCTAssertTrue(v.contains { $0.hasPrefix("connect-src") }, "connect-src violation: \(v)")
        XCTAssertTrue((o["fetch"] as? String ?? "").hasPrefix("rejected"), "\(o)")
        XCTAssertEqual(o["stayed"] as? Bool, true, "\(o)")
        XCTAssertTrue(opened.isEmpty, "a scripted navigation opens nothing: \(opened)")
        let shell = try await page.webView.evaluateJavaScript("typeof window.Notification + ',' + window.nrNativeShell + ',' + document.documentElement.classList.contains('nr-app')") as? String
        XCTAssertEqual(shell, "undefined,true,true")
    }

    /// To-do #1273: every load hands the page the device's board preferences and the live profile (the board keeps that
    /// profile's own preferences apart); a change the page sends comes back into the one copy, a bridge's own never does,
    /// and the next load has it.
    func testTheDevicesBoardPrefsReachEachLoadAndAChangeComesBack() async throws {
        let d = UserDefaults.standard, before = d.object(forKey: BoardDevicePrefs.key)
        defer { if let before { d.set(before, forKey: BoardDevicePrefs.key) } else { d.removeObject(forKey: BoardDevicePrefs.key) } }
        d.set(["textSize": "huge"], forKey: BoardDevicePrefs.key)
        let page = BoardShellPage(relay: BoardRelay(config: { BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t") }))
        let host = UIWindow(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        page.webView.frame = host.bounds
        host.addSubview(page.webView)
        page.load()
        try await waitLoaded(page)
        let first = try await page.webView.evaluateJavaScript("JSON.stringify(window.nrPrefs)") as? String ?? ""
        XCTAssertTrue(first.contains("\"textSize\":\"huge\""), first)
        XCTAssertTrue(first.contains("\"profile\":\"app:\(AppProfiles.shared.activeID.uuidString)\""), first)
        _ = try await page.webView.evaluateJavaScript("webkit.messageHandlers.nrPrefs.postMessage({key: 'todoRepo', value: 'r'}); webkit.messageHandlers.nrPrefs.postMessage({key: 'lanes', value: 'L'}); 0")
        for _ in 0..<40 where BoardDevicePrefs.values()?["lanes"] == nil { try await Task.sleep(nanoseconds: 50_000_000) }
        XCTAssertEqual(BoardDevicePrefs.values()?["lanes"], "L")
        XCTAssertNil(BoardDevicePrefs.values()?["todoRepo"], "a bridge's own is never the device's")
        page.load()
        try await waitLoaded(page)
        let second = try await page.webView.evaluateJavaScript("JSON.stringify(window.nrPrefs.device)") as? String ?? ""
        XCTAssertTrue(second.contains("\"lanes\":\"L\""), second)
    }

    /// The page's message reaches the bridge through the relay, with the app's headers and x-nr-board: app; a decision does not.
    func testARoundTripThroughTheRelay() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        stub.setAppBoard()
        let base = URL(string: stub.url)!
        let page = BoardShellPage(relay: BoardRelay(config: { var c = BridgeConfig(baseURL: base, token: "tok", sessionKey: "t"); c.appId = "chat"; return c }))
        let host = UIWindow(frame: CGRect(x: 0, y: 0, width: 800, height: 600))
        page.webView.frame = host.bounds
        host.addSubview(page.webView)
        page.load()
        try await waitLoaded(page)
        let js = """
        const r = await webkit.messageHandlers.nrBridge.postMessage({v: 1, id: "t1", method: "GET", path: "/v1/status", want: "json", body: null, bodyType: null, bodyBase64: false});
        const d = await webkit.messageHandlers.nrBridge.postMessage({v: 1, id: "t2", method: "POST", path: "/v1/asks/abcdefgh12", want: "json", body: "{\\"decision\\":\\"allow\\"}", bodyType: "application/json", bodyBase64: false});
        let bad = "answered";
        try { await webkit.messageHandlers.nrBridge.postMessage({v: 2}); } catch (e) { bad = "rejected"; }
        return JSON.stringify({s: r.status, appBoard: JSON.parse(r.body).appBoard, d: d.status, code: JSON.parse(d.body).error.code, bad});
        """
        let r = try await page.webView.callAsyncJavaScript(js, contentWorld: .page) as? String
        let o = try XCTUnwrap(r.flatMap { try? JSONSerialization.jsonObject(with: Data($0.utf8)) } as? [String: Any], r ?? "nil")
        XCTAssertEqual(o["s"] as? Int, 200)
        XCTAssertEqual(o["appBoard"] as? Bool, true)
        XCTAssertEqual(o["d"] as? Int, 403)
        XCTAssertEqual(o["code"] as? String, "app-board")
        XCTAssertEqual(o["bad"] as? String, "rejected")
        let h = try XCTUnwrap(stub.lastHeaders(path: "/v1/status"))
        XCTAssertEqual(h["x-nr-board"], "app")
        XCTAssertEqual(h["x-nr-app"], "chat")
        XCTAssertEqual(h["authorization"], "Bearer tok")
        XCTAssertTrue(stub.requests(method: "POST", pathPrefix: "/v1/asks").isEmpty, "a decision never leaves the device")
    }

    /// Story #213: the board keeps chat history in IndexedDB (board/src/Utils/History.js). In the app's own page
    /// (nr-board://app, the default data store) a row written by one page is read back by the next page, as after the
    /// app is closed and opened again, with no bridge.
    func testChatHistoryOutlivesThePage() async throws {
        let js = """
        const open = () => new Promise((res, rej) => { const r = indexedDB.open("roundhouse-history-probe", 1); r.onupgradeneeded = () => r.result.createObjectStore("rows", {keyPath: "id"}); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
        const db = await open();
        const out = await new Promise((res, rej) => {
          const tx = db.transaction("rows", mode), st = tx.objectStore("rows");
          let got = null;
          if (mode === "readwrite") st.put({id: "app:p1|note:7", text: "kept"}); else { const g = st.get("app:p1|note:7"); g.onsuccess = () => { got = g.result ? g.result.text : "none"; }; }
          tx.oncomplete = () => res(got); tx.onerror = () => rej(tx.error);
        });
        db.close();
        if (mode === "readonly") await new Promise(res => { const d = indexedDB.deleteDatabase("roundhouse-history-probe"); d.onsuccess = d.onerror = d.onblocked = () => res(); });
        return location.protocol + (out || "");
        """
        func page() async throws -> BoardShellPage {
            let p = BoardShellPage(relay: BoardRelay(config: { BridgeConfig(baseURL: URL(string: "http://127.0.0.1:9")!, sessionKey: "t") }))
            let host = UIWindow(frame: CGRect(x: 0, y: 0, width: 400, height: 600))
            p.webView.frame = host.bounds
            host.addSubview(p.webView)
            p.load()
            try await waitLoaded(p)
            return p
        }
        let first = try await page()
        let w = try await first.webView.callAsyncJavaScript(js, arguments: ["mode": "readwrite"], contentWorld: .page) as? String
        XCTAssertEqual(w, "nr-board:")
        first.webView.removeFromSuperview()
        let second = try await page()
        let r = try await second.webView.callAsyncJavaScript(js, arguments: ["mode": "readonly"], contentWorld: .page) as? String
        XCTAssertEqual(r, "nr-board:kept", "the next page reads what the last one kept")
    }

    private func waitLoaded(_ page: BoardShellPage) async throws {
        for _ in 0..<100 where !page.loaded { try await Task.sleep(for: .milliseconds(100)) }
        XCTAssertTrue(page.loaded, "the bundled board loaded")
    }
}
