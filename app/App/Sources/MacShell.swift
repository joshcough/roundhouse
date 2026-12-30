import Foundation
import SwiftUI
import UIKit
import WebKit
import notify
import os
import BridgeChat

/// Native shell, step 1 (the native-shell plan): on the Mac, Roundhouse shows the bridge's own
/// web board (http://127.0.0.1:<port>/board/) in a WKWebView, keyed exactly as a Mac browser is (the app is a process on the
/// bridge's Mac, its load a top-level navigation, the page's requests same-origin). No bridge rule changes. Push, Siri and
/// Settings stay native. The iPad and iPhone keep the native window (isiOSAppOnMac is false there).
enum MacShell {
    /// The board's address for this bridge, or nil (the native window). Only on the Mac and only for a bridge on this Mac:
    /// the bridge gives the board key only to a page loaded by an IP address from this Mac, so localhost becomes 127.0.0.1
    /// and a tailnet name gets the native window (it could never be keyed).
    nonisolated static func boardURL(_ base: URL, onMac: Bool) -> URL? {
        guard onMac, base.scheme?.lowercased() == "http", let raw = base.host?.lowercased() else { return nil }
        let host: String
        switch raw.trimmingCharacters(in: CharacterSet(charactersIn: "[]")) {
        case "127.0.0.1", "localhost": host = "127.0.0.1"
        case "::1": host = "[::1]"
        default: return nil
        }
        return URL(string: "http://\(host)\(base.port.map { ":\($0)" } ?? "")/board/")
    }

    /// The board for the app's current settings (address and token as Settings keep them), or nil.
    nonisolated static func current(defaults: UserDefaults = .standard) -> (url: URL, token: String?)? {
        if ChatAppHost.hostedTests { return nil }
        let c = ChatAppHost.config(defaults: defaults)
        guard let url = boardURL(c.baseURL, onMac: MacRun.onMac) else { return nil }
        return (url, c.token)
    }

    /// A JavaScript string literal (JSON: quotes, backslashes and control characters escaped).
    nonisolated static func jsString(_ s: String) -> String {
        guard let d = try? JSONEncoder().encode(s), let lit = String(data: d, encoding: .utf8) else { return "\"\"" }
        return lit.replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
    }

    /// Run at document start, before notify.js and board.js. Native push wins on the Mac (the never-both rule): the page has
    /// no Notification, so notify.js draws no chip and never long-polls /v1/board/notices, and the bridge shows its own Mac
    /// notification as when no board is open. Settings' token (when there is one) goes where the board keeps it
    /// (localStorage board.token), so the board does not ask for it again.
    nonisolated static func startScript(token: String?) -> String {
        var js = """
        window.nrNativeShell = true;
        window.nrDeviceKind = "Mac";
        try { delete window.Notification; } catch (_) {}
        try { Object.defineProperty(window, "Notification", {value: undefined, writable: false, configurable: false}); } catch (_) {}
        """
        if let t = token?.trimmingCharacters(in: .whitespacesAndNewlines), !t.isEmpty {
            js += "\ntry { localStorage.setItem(\"board.token\", \(jsString(t))); } catch (_) {}"
        }
        return js
    }

    /// The board looks again at once: its Visibility handler re-reads the state and its next tick polls everything.
    nonisolated static let refreshScript = "document.dispatchEvent(new Event(\"visibilitychange\"));"

    /// A "Your turn" push: the To do lane, then that row scrolled into view and outlined for 2 s (looked for for up to 5 s
    /// while the lane draws and the to-dos arrive).
    nonisolated static func todoScript(_ id: Int) -> String {
        """
        (function (n) {
          if (location.hash !== "#/todos") location.hash = "/todos";
          \(refreshScript)
          var tries = 0;
          (function look() {
            var el = document.getElementById("row-todo-" + n);
            if (el) {
              el.scrollIntoView({block: "center"});
              el.style.outline = "2px solid #5B78E8";   // RoundhouseUI accent (focus), as on the iPad (S2-R5)
              setTimeout(function () { el.style.outline = ""; }, 2000);
              return;
            }
            if (++tries < 20) setTimeout(look, 250);
          })();
        })(\(id));
        """
    }

    /// Same origin: scheme, host and port (the board's links to MRs and Jira open in the default browser instead).
    nonisolated static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        a.scheme?.lowercased() == b.scheme?.lowercased() && a.host?.lowercased() == b.host?.lowercased() && a.port == b.port
    }
}

/// The prefs handler's way back to its page, without holding it.
@MainActor
final class WeakMacPage { weak var page: MacShellPage? }

/// The Mac window: the board, full size, with a small native gear for the bridge's Settings.
struct MacShellView: View {
    let url: URL
    let token: String?
    /// Settings closed: the address or token may have changed (the caller re-reads them, and may go back to the native window).
    var settingsClosed: () -> Void
    /// Made once, on first appear (a @State initial value would build a spare WKWebView on every parent redraw).
    @State private var page: MacShellPage?
    @State private var settings = false
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        ZStack(alignment: .bottomLeading) {
            if let page { overlays(page) }
            Button { settings = true } label: {
                Image(systemName: "gearshape").font(.system(size: 13)).padding(7)
                    .background(Color.black.opacity(0.35), in: Circle())
            }
            .foregroundStyle(.white.opacity(0.7))
            .padding(8)
            .accessibilityLabel("Bridge settings")
            .accessibilityIdentifier("shell.settings")
        }
        .background(Color(red: 0.05, green: 0.06, blue: 0.1).ignoresSafeArea())
        .onChange(of: settings) { page?.settingsOpen = settings }
        .sheet(isPresented: $settings, onDismiss: settingsClosed) {
            NavigationStack {
                BridgeSettingsView(sessionKey: ChatAppHost.sessionKey, defaultURL: ChatAppHost.defaultBridgeURL)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { settings = false } } }
            }
        }
        .onAppear {
            let p = page ?? MacShellPage()
            page = p
            p.configure(url: url, token: token)
        }
        .onChange(of: url) { page?.configure(url: url, token: token) }
        .onChange(of: token) { page?.configure(url: url, token: token) }
        .onDisappear {
            ShellRouter.shared.run = nil
            page?.stopPump()
        }
        .onChange(of: scenePhase) {
            // On the Mac the window stays on screen while another app has the focus (inactive): only background stops it.
            guard let page else { return }
            if scenePhase == .background { page.stopPump() } else { page.startPump() }
            if scenePhase == .active { page.evaluate(MacShell.refreshScript); page.tickNow() }
        }
    }

    @ViewBuilder private func overlays(_ page: MacShellPage) -> some View {
        MacBoardWebView(page: page)
            .ignoresSafeArea()
        if let problem = page.problem {
            VStack(spacing: 12) {
                Text(problem).foregroundStyle(.white)
                Button("Retry") { page.load() }
            }
            .padding(24)
            .background(Color.black.opacity(0.85), in: RoundedRectangle(cornerRadius: 10))
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .accessibilityIdentifier("shell.problem")
        }
        if page.tokenRefused && page.problem == nil {
            Button { settings = true } label: {
                Text("Notifications are off: your Mac wants a password. Type it in Settings.").font(.footnote)
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .background(Color.black.opacity(0.8), in: Capsule())
            }
            .foregroundStyle(.white)
            .padding(.leading, 44).padding(.bottom, 10)
            .accessibilityIdentifier("shell.token")
        }
    }
}

/// The web view and what it is doing.
@MainActor @Observable
final class MacShellPage: NSObject, WKNavigationDelegate, WKUIDelegate {
    @ObservationIgnored let webView: WKWebView
    @ObservationIgnored private(set) var url: URL?
    @ObservationIgnored private var token: String?
    @ObservationIgnored private var retry: Task<Void, Never>?
    @ObservationIgnored private var pump: Task<Void, Never>?
    @ObservationIgnored private var loaded = false
    /// The bridge isn't answering (the words on screen), or nil.
    var problem: String?
    /// The bridge refused Settings' token (or wants one): push and the badge stop until Settings has the right one.
    var tokenRefused = false
    /// The Settings sheet is up (the DEBUG proof shot then draws the window, not the web page).
    @ObservationIgnored var settingsOpen = false
    /// The page on screen (DEBUG proof shots draw it; drawHierarchy leaves a web view blank).
    static weak var current: MacShellPage?
    nonisolated static let log = Logger(subsystem: "com.joshcough.nightroll.chat", category: "shell")

    override init() {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .default()   // the board's own prefs (lanes, tabs, draft) live in its localStorage
        // to-do #1273: the device-wide ones are the app's (BoardDevicePrefs), the same on every bridge's page
        let box = WeakMacPage()
        config.userContentController.add(BoardPrefsHandler(accepts: { f in box.page?.accepts(f) ?? false }, changed: { box.page?.startScripts() }),
                                         name: BoardDevicePrefs.handler)
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        box.page = self
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = UIColor(red: 0.05, green: 0.06, blue: 0.1, alpha: 1)
        webView.scrollView.backgroundColor = webView.backgroundColor
        webView.allowsBackForwardNavigationGestures = false
        #if DEBUG
        webView.isInspectable = true   // Safari › Develop on this Mac
        #endif
    }

    func configure(url: URL, token: String?) {
        let same = self.url == url && self.token == token
        self.url = url; self.token = token
        guard !same else { return }   // the same board: a failed load is already retried every 5 s
        Self.current = self
        load()
        startPump()
        tickNow()   // a new address or token: the token line and push registration looked at again at once
    }

    /// The scripts each load runs at document start: the token, and the device's board preferences (to-do #1273), which
    /// change between loads. This page's origin is its bridge's, so no profile.
    func startScripts() {
        let ucc = webView.configuration.userContentController
        ucc.removeAllUserScripts()
        ucc.addUserScript(WKUserScript(source: MacShell.startScript(token: token), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.addUserScript(WKUserScript(source: BoardDevicePrefs.script(profile: nil), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    /// An `nrPrefs` message is taken only from the main frame of the board this page loaded.
    func accepts(_ f: WKFrameInfo) -> Bool {
        guard f.isMainFrame, let url, let o = URL(string: "\(f.securityOrigin.protocol)://\(f.securityOrigin.host)" + (f.securityOrigin.port == 0 ? "" : ":\(f.securityOrigin.port)")) else { return false }
        return MacShell.sameOrigin(o, url)
    }

    func load() {
        guard let url else { return }
        startScripts()
        retry?.cancel(); retry = nil
        loaded = false
        ShellRouter.shared.run = nil
        webView.load(URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData))
    }

    func evaluate(_ js: String) {
        guard loaded else { return }
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// Push registration and the badge: BridgeMonitor's status read (status only; no inbox poll, no note read aloud), at
    /// once and every 30 s while the window is up (the native window's monitor loop is off in the shell).
    func startPump() {
        guard pump == nil else { return }
        pump = Task { @MainActor in
            let monitor = ChatModel.shared.monitor
            monitor.panelVisible = true   // the window is on screen: the first launch may ask for notifications, as the native window does
            while !Task.isCancelled {
                await monitor.tick()
                tokenRefused = monitor.halt == .token
                try? await Task.sleep(for: .seconds(30))
            }
        }
    }

    func stopPump() { pump?.cancel(); pump = nil }

    /// Back in front: push and the badge looked at once (the pump's next read may be 30 s away).
    func tickNow() {
        Task { @MainActor in
            let monitor = ChatModel.shared.monitor
            if monitor.halt != nil { monitor.rearm() }   // Settings may have the token now
            await monitor.tick()
            tokenRefused = monitor.halt == .token
        }
    }

    private func failed(_ error: Error) {
        let e = error as NSError
        if e.code == NSURLErrorCancelled { return }   // a newer load replaced this one
        if e.domain == "WebKitErrorDomain" && e.code == 102 { return }   // a link sent to the default browser (policy cancel)
        Self.log.error("board load failed: \(error.localizedDescription, privacy: .public)")
        loaded = false
        problem = "The bridge isn't answering at \(url?.absoluteString ?? "?")."
        retry?.cancel()
        retry = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(5))
            guard !Task.isCancelled, let self else { return }
            self.retry = nil
            self.load()
        }
    }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true; problem = nil
        Self.log.notice("board loaded: \(webView.url?.absoluteString ?? "?", privacy: .public)")
        ShellRouter.shared.run = { [weak self] a in self?.evaluate(ShellRouter.script(a)) }   // a card's tap: Chat (Allow / Deny on the notification)
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { failed(error) }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    /// Only the board's own origin loads here; its links to anything else (an MR, a Jira issue) open in the default browser.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        guard let target = action.request.url else { return .cancel }
        if target.scheme == "about" { return .allow }
        if let url, MacShell.sameOrigin(target, url) { return .allow }
        if ["http", "https", "mailto"].contains(target.scheme?.lowercased() ?? "") { await UIApplication.shared.open(target) }
        return .cancel
    }

    // MARK: WKUIDelegate

    /// target=_blank and window.open: the default browser (or this view, for the board's own origin).
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let target = action.request.url {
            if let url, MacShell.sameOrigin(target, url) { webView.load(action.request) }
            else if ["http", "https", "mailto"].contains(target.scheme?.lowercased() ?? "") { UIApplication.shared.open(target) }
        }
        return nil
    }
}

/// The page's view.
struct MacBoardWebView: UIViewRepresentable {
    let page: MacShellPage
    func makeUIView(context: Context) -> WKWebView { page.webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

#if DEBUG
extension ShellRouter {
    /// Mac proof without a real push: `notifyutil -s com.joshcough.nightroll.chat.pushtap <todo id>` then
    /// `notifyutil -p com.joshcough.nightroll.chat.pushtap` posts what BridgePush posts for a "Your turn" tap (0 = a plain
    /// tap). DEBUG builds on a Mac only.
    func listenForProofTaps() {
        guard MacRun.onMac else { return }
        let name = "com.joshcough.nightroll.chat.pushtap"
        var token: Int32 = 0
        notify_register_dispatch(name, &token, .main) { t in
            var state: UInt64 = 0
            notify_get_state(t, &state)
            MainActor.assumeIsolated {
                // what BridgePush.route posts for a tap
                NotificationCenter.default.post(name: BridgePush.openAINotification, object: nil, userInfo: state > 0 ? ["todo": Int(state)] : nil)
            }
        }
    }
}
#endif

#if DEBUG
extension MacShellPage {
    /// The page as drawn (WKWebView.takeSnapshot: drawHierarchy leaves a web view blank), for the Mac proof shot.
    func snapshotJPEG() async -> Data? {
        // something native over the board (a line, the Settings sheet): the window's own drawing shows it (the web part blank)
        guard problem == nil, !tokenRefused, !settingsOpen, webView.window != nil, webView.bounds.width > 0 else { return nil }
        let image = try? await webView.takeSnapshot(configuration: nil)
        return image?.jpegData(compressionQuality: 0.85)
    }
}
#endif
