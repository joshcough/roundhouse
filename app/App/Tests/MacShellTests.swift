import XCTest
import WebKit
@testable import RoundhouseChat

/// The Mac's board shell (the native-shell plan, step 1): which bridge gets the board, the
/// scripts the page is given, and the push / Siri router. The board itself is proved on the Mac (tools/build-mac.sh).
@MainActor
final class MacShellTests: XCTestCase {
    private func board(_ s: String, onMac: Bool = true) -> String? { MacShell.boardURL(URL(string: s)!, onMac: onMac)?.absoluteString }

    func testBoardOnlyForABridgeOnThisMac() {
        XCTAssertEqual(board("http://127.0.0.1:8787"), "http://127.0.0.1:8787/board/")
        XCTAssertEqual(board("http://127.0.0.1:8788/"), "http://127.0.0.1:8788/board/")   // build-mac.sh's -bridgeURL for the home bridge
        XCTAssertEqual(board("http://localhost:8788"), "http://127.0.0.1:8788/board/")   // the key is given only to an IP host
        XCTAssertEqual(board("http://LOCALHOST:24561/x"), "http://127.0.0.1:24561/board/")
        XCTAssertEqual(board("http://[::1]:8787"), "http://[::1]:8787/board/")
        XCTAssertEqual(board("http://127.0.0.1"), "http://127.0.0.1/board/")
        XCTAssertNil(board("http://100.64.0.7:8787"))          // the tailnet: never keyed, the native window
        XCTAssertNil(board("https://mac.tail1234.ts.net"))
        XCTAssertNil(board("https://127.0.0.1:8787"))            // the bridge is plain http
        XCTAssertNil(board("http://127.0.0.1:8787", onMac: false))   // the iPad and iPhone keep the native window
    }

    func testNotOnAMacMeansNative() {
        XCTAssertNil(MacShell.current())   // a simulator / unit-test host: never the shell
    }

    func testStartScriptRemovesNotificationsAndSetsTheToken() {
        let none = MacShell.startScript(token: nil)
        XCTAssertTrue(none.contains("window.nrNativeShell = true"))
        XCTAssertTrue(none.contains("window.nrDeviceKind = \"Mac\""))
        XCTAssertTrue(none.contains("delete window.Notification"))
        XCTAssertFalse(none.contains("board.token"))
        XCTAssertFalse(MacShell.startScript(token: "  ").contains("board.token"))
        let t = MacShell.startScript(token: "a\"b\u{2028}\\c")
        XCTAssertTrue(t.contains("localStorage.setItem(\"board.token\", \(MacShell.jsString("a\"b\u{2028}\\c")))"), t)
        XCTAssertFalse(t.contains("\u{2028}"))   // a raw line separator would end the line in older JavaScript
        XCTAssertEqual(MacShell.jsString("a\"b"), #""a\"b""#)
    }

    func testScriptsRunInAPage() async throws {
        // The scripts are valid JavaScript and do what they say, in a real WebKit page.
        let config = WKWebViewConfiguration()
        config.userContentController.addUserScript(WKUserScript(source: MacShell.startScript(token: "tok\"1"), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        // Served by a scheme handler, not loadHTMLString with an unreachable http base: on CI's older simulator WebKit treated
        // the todo script's `location.hash =` there as a new load of that base (which failed), so the hash never changed (to-do #316).
        let page = PageScheme("<!doctype html><body><div style=\"height:3000px\"></div><div id=\"row-todo-7\">x</div></body>")
        config.setURLSchemeHandler(page, forURLScheme: "nr-test")
        let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 400, height: 400), configuration: config)
        let done = expectation(description: "loaded")
        let nav = LoadWait { done.fulfill() }
        web.navigationDelegate = nav
        web.load(URLRequest(url: URL(string: "nr-test://board/")!))
        await fulfillment(of: [done], timeout: 10)
        let kind = try await web.evaluateJavaScript("typeof window.Notification + ',' + window.nrNativeShell") as? String
        XCTAssertEqual(kind, "undefined,true")
        _ = try await web.evaluateJavaScript(MacShell.todoScript(7) + ";0")
        // Polled, not one fixed 300 ms: on CI's slower simulator the hash change had not landed yet (to-do #316).
        var hash: String?
        for _ in 0..<40 {
            hash = try await web.evaluateJavaScript("location.hash + ',' + document.getElementById('row-todo-7').style.outlineStyle") as? String
            if hash == "#/todos,solid" { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(hash, "#/todos,solid")
        _ = try await web.evaluateJavaScript(MacShell.refreshScript + ";0")
    }

    func testRouterHoldsATapUntilThePageIsThere() {
        let r = ShellRouter.shared
        r.run = nil
        r.send(.todo(4))
        r.send(.refresh)   // a refresh never replaces anything waiting
        XCTAssertEqual(r.pending, .todo(4))
        var got: [ShellRouter.Action] = []
        r.run = { got.append($0) }
        XCTAssertEqual(got, [.todo(4)])
        XCTAssertNil(r.pending)
        r.send(.refresh)
        XCTAssertEqual(got, [.todo(4), .refresh])
        r.run = nil
    }

    func testSameOrigin() {
        let b = URL(string: "http://127.0.0.1:8787/board/")!
        XCTAssertTrue(MacShell.sameOrigin(URL(string: "http://127.0.0.1:8787/board/#/todos")!, b))
        XCTAssertFalse(MacShell.sameOrigin(URL(string: "http://127.0.0.1:8788/board/")!, b))
        XCTAssertFalse(MacShell.sameOrigin(URL(string: "https://gitlab.com/x")!, b))
    }
}

/// One HTML page for any nr-test:// URL.
final class PageScheme: NSObject, WKURLSchemeHandler {
    let html: Data
    init(_ html: String) { self.html = Data(html.utf8) }
    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        task.didReceive(URLResponse(url: url, mimeType: "text/html", expectedContentLength: html.count, textEncodingName: "utf-8"))
        task.didReceive(html)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class LoadWait: NSObject, WKNavigationDelegate {
    let done: () -> Void
    init(_ done: @escaping () -> Void) { self.done = done }
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { done() }
}
