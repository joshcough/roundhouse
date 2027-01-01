import Combine
import Foundation
import GameController
import SwiftUI
import UIKit
import WebKit
import os
import BridgeChat
import PhotosUI
import RoundhouseUI

/// Native shell, step 2 (the native-shell plan, "Step 2 in detail"): the iPad shows the web
/// board bundled in the app (vendor/Board, the same Roundhouse commit as BridgeChat), loaded from `nr-board://app/board/`.
/// The page has no network (CSP `connect-src 'none'`) and never sees the token (D2): every bridge call is an `nrBridge`
/// message that BridgeChat's BoardRelay checks against the app's board route list and sends with the app's headers, the
/// token and `x-nr-board: app`. Push, Siri and Allow / Deny stay native; Settings are the board's (BoardSettings).
enum BoardShell {
    static let scheme = "nr-board"
    static let host = "app"
    static let start = URL(string: "nr-board://app/board/")!
    static func withoutFragment(_ u: URL) -> URL {
        var c = URLComponents(url: u, resolvingAgainstBaseURL: false); c?.fragment = nil
        return c?.url ?? u
    }
    /// A start address with the board's Settings open (board readHash takes `#/settings`); one that names a place keeps it.
    static func inSettings(_ start: URL) -> URL {
        guard start.fragment == nil, let u = URL(string: start.absoluteString + "#/settings") else { return start }
        return u
    }
    nonisolated static let log = Logger(subsystem: "com.joshcough.nightroll.chat", category: "board-shell")

    /// bridge/board.mjs BOARD_FILES: served path → (file in the bundle's Board folder, content type). BoardBundleTests holds
    /// the bundle to it.
    static let files: [String: (file: String, type: String)] = [
        "/board/": ("index.html", "text/html; charset=utf-8"),
        "/board/index.html": ("index.html", "text/html; charset=utf-8"),
        "/board/board.js": ("board.js", "text/javascript; charset=utf-8"),
        "/board/board.css": ("board.css", "text/css; charset=utf-8"),
        "/board/icon.png": ("icon.png", "image/png"),
        "/board/apple-touch-icon.png": ("apple-touch-icon.png", "image/png"),
        "/board/notify.js": ("notify.js", "text/javascript; charset=utf-8"),
    ]

    /// bridge/board.mjs BOARD_CSP with `connect-src 'none'` in place of `'self'`: the page reaches nothing (D2).
    static let csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'none'; img-src 'self' data: blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    /// bridge/board.mjs FILE_HEADERS (every file); the document adds the CSP, COOP and x-frame-options.
    static let fileHeaders = ["Cache-Control": "no-store", "X-Content-Type-Options": "nosniff",
                              "Cross-Origin-Resource-Policy": "same-origin", "Referrer-Policy": "no-referrer"]

    /// The bundle's copy of the board.
    static var folder: URL? { Bundle.main.url(forResource: "Board", withExtension: nil) }

    /// The scheme handler's answer for a request (pure apart from reading the file): GET only, host `app` only, a path in
    /// the table only; anything else 404 (405 for another method). Always an HTTPURLResponse, so the headers reach WebKit.
    static func answer(url: URL?, method: String?, folder: URL?) -> (HTTPURLResponse, Data) {
        let fallback = URL(string: "nr-board://app/")!
        func plain(_ status: Int, _ words: String) -> (HTTPURLResponse, Data) {
            var h = fileHeaders; h["Content-Type"] = "text/plain; charset=utf-8"
            return (HTTPURLResponse(url: url ?? fallback, statusCode: status, httpVersion: "HTTP/1.1", headerFields: h)!, Data(words.utf8))
        }
        guard let url, url.scheme?.lowercased() == scheme, url.host == host, url.port == nil, url.user == nil else { return plain(404, "not found") }
        guard (method ?? "GET") == "GET" else { return plain(405, "the board is read only") }
        let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
        guard let entry = files[path], let folder,
              let data = try? Data(contentsOf: folder.appendingPathComponent(entry.file)) else { return plain(404, "not found") }
        var h = fileHeaders
        h["Content-Type"] = entry.type
        h["Content-Length"] = String(data.count)
        if entry.file == "index.html" {
            h["Content-Security-Policy"] = csp
            h["Cross-Origin-Opener-Policy"] = "same-origin"
            h["X-Frame-Options"] = "DENY"
        }
        return (HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: h)!, data)
    }

    /// Run at document start, main frame. Native push wins (the never-both rule): the page has no Notification, so notify.js
    /// draws no chip and polls nothing. `nr-app` is board.css's hook. No token: the page never holds it (D2).
    /// `nrDeviceKind` is the page's one source for what device this is (to-do #3047).
    static let startScript = """
    window.nrNativeShell = true;
    window.nrDeviceKind = \(MacShell.jsString(BridgeDevice.kind ?? ""));
    try { delete window.Notification; } catch (_) {}
    try { Object.defineProperty(window, "Notification", {value: undefined, writable: false, configurable: false}); } catch (_) {}
    try { document.documentElement.classList.add("nr-app"); } catch (_) {}
    """

    /// The `nrBridge` gate: a message is taken only from the main frame of origin `nr-board://app` (no port).
    static func accepts(mainFrame: Bool, scheme: String, host: String, port: Int) -> Bool {
        mainFrame && scheme == Self.scheme && host == Self.host && port == 0
    }

    enum Navigation: Equatable { case allow, openOutside(URL), cancel }

    /// What a navigation may do (SEC-2): the board's own pages load here; an http(s) or mailto address opens in Safari only
    /// for a link he tapped (`.linkActivated`); `location = …`, `window.open`, a refresh, a redirect and everything else
    /// is cancelled and opens nothing.
    static func navigation(_ url: URL?, type: WKNavigationType) -> Navigation {
        guard let url else { return .cancel }
        if url.scheme?.lowercased() == scheme {
            let path = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedPath ?? ""
            return url.host == host && url.port == nil && path.hasPrefix("/board/") ? .allow : .cancel
        }
        if type == .linkActivated, ["http", "https", "mailto"].contains(url.scheme?.lowercased() ?? "") { return .openOutside(url) }
        return .cancel
    }

    /// The relay's config: Settings' address and token, read at each call, as the app's own client (x-nr-app chat).
    @Sendable static func relayConfig() -> BridgeConfig {
        var c = ChatAppHost.config()
        c.appId = "chat"
        return c
    }
}

/// Which window the app shows (steps 3 to 5: the app is the board). The Mac on its own bridge → the keyed shell of step 1;
/// every other device and address (the iPad, the iPhone, a Mac on another machine's bridge) → the bundled board, unless
/// that address's bridge said it does not serve the app's board (older than step 2, or its board off) → the old-bridge
/// page. The bridge's answer is remembered per address (`boardSeen`), so a later launch decides at once; with nothing
/// remembered the launch waits for one status read (at most 3 s) and then shows the board, which says itself when the
/// bridge is not answering. A unit-test host shows nothing.
enum Shell: Equatable {
    case mac(url: URL, token: String?)
    case board

    enum Decision: Equatable { case shell(Shell), oldBridge, ask, setup, none }
    static let seenKey = "boardSeen"

    static func decide(onMac: Bool, hostedTests: Bool, macBoard: (url: URL, token: String?)?, seen: Bool?) -> Decision {
        if hostedTests { return .none }
        if onMac, let m = macBoard { return .shell(.mac(url: m.url, token: m.token)) }
        switch seen {
        case true?: return .shell(.board)
        case false?: return .oldBridge
        case nil: return .ask
        }
    }

    static func seen(_ base: URL, defaults: UserDefaults = .standard) -> Bool? {
        (defaults.dictionary(forKey: seenKey) as? [String: Bool])?[base.absoluteString]
    }
    /// After a status read that reached the bridge: whether it serves the app's board, for this address.
    static func remember(_ appBoard: Bool, for base: URL, defaults: UserDefaults = .standard) {
        var d = (defaults.dictionary(forKey: seenKey) as? [String: Bool]) ?? [:]
        guard d[base.absoluteString] != appBoard else { return }
        d[base.absoluteString] = appBoard
        defaults.set(d, forKey: seenKey)
    }

    /// After a status read: remembered only when the monitor's last good read was for this address (NC-4). BridgeMonitor
    /// keeps the old bridge's caps through an unreachable or 401 read, so right after an address change (or while one is
    /// being typed in Settings) they are not this address's answer.
    static func rememberIfCurrent(_ caps: BridgeMonitor.Caps, for base: URL, defaults: UserDefaults = .standard) {
        rememberIfCurrent(reached: caps.bridge, appBoard: caps.appBoard, for: base, defaults: defaults)
    }
    static func rememberIfCurrent(reached: Bool, appBoard: Bool, for base: URL, defaults: UserDefaults = .standard) {
        guard reached, defaults.string(forKey: BridgeMonitor.bridgeSeenKey) == base.absoluteString else { return }
        remember(appBoard, for: base, defaults: defaults)
    }

    /// First-run setup (the App Store build: no built-in address): no address in Settings or built in, and no relay
    /// pairing. The Mac on its own bridge never needs it (its own port is the default).
    static func needsSetup(onMac: Bool, hostedTests: Bool, base: URL, relayReady: Bool) -> Bool {
        !onMac && !hostedTests && !relayReady && base.host == BridgeConfig.noBridgeHost
    }

    static func decision(defaults: UserDefaults = .standard) -> Decision {
        if needsSetup(onMac: MacRun.onMac, hostedTests: ChatAppHost.hostedTests, base: ChatAppHost.config(defaults: defaults).baseURL,
                      relayReady: RelayBoard.ready(defaults: defaults)) { return .setup }
        // the board through the phone relay: no status read of the bridge's address (it may not be reachable at all)
        // (to-do #477: automatic too, which may not reach the address here: the board, unless that address is an old bridge)
        let base = ChatAppHost.config(defaults: defaults).baseURL
        if !MacRun.onMac, !ChatAppHost.hostedTests, RelayBoard.ready(defaults: defaults),
           RelayBoard.taken(defaults: defaults) == .relay || seen(base, defaults: defaults) != false { return .shell(.board) }
        return decide(onMac: MacRun.onMac, hostedTests: ChatAppHost.hostedTests, macBoard: MacShell.current(defaults: defaults),
                      seen: seen(base, defaults: defaults))
    }

    /// The shell for the app's settings now (an unknown answer is the board, as the window shows it after its wait), or
    /// nil: the old-bridge page, or a unit-test host.
    static func current(defaults: UserDefaults = .standard) -> Shell? {
        switch decision(defaults: defaults) {
        case .shell(let s): return s
        case .ask: return .board
        case .oldBridge, .setup, .none: return nil
        }
    }

    /// One status read (at most 3 s) to learn whether this address serves the app's board; remembered either way when the
    /// bridge answered. Unreachable: nothing remembered (native this time).
    static func learn(defaults: UserDefaults = .standard) async {
        var c = ChatAppHost.config(defaults: defaults)
        c.appId = "chat"
        guard let s = try? await BridgeClient(config: c).status(timeout: 3) else { return }
        remember(s.appBoard ?? false, for: c.baseURL, defaults: defaults)
    }
}

/// What a shell's page should do next, from a push tap or a Siri send. Started at launch on every device (before BridgePush
/// can route a cold launch's tap); what comes before a page is there waits (a refresh never replaces it). The board's
/// views, and the old-bridge page for a card's tap, run it.
@MainActor
final class ShellRouter {
    static let shared = ShellRouter()
    /// A to-do's "Your turn" tap: that row on the To do lane. A note's tap: Chat. A card's tap: Chat and the app's Allow /
    /// Deny sheet. Siri's "Open … in Roundhouse": one lane (one of `lanes`' fixed slugs). A Siri send: a refresh.
    /// A picture from another app's share sheet (story #512): Chat, with it in the tray.
    enum Action: Equatable { case todo(Int), refresh, chat, cards, lane(String), picture(Data) }
    /// The board's routes (board BoardHelpers.parseRoute): the only slugs a lane action may carry.
    static let lanes: Set<String> = ["chat", "agents", "todos", "graph", "mrs", "jira"]

    /// The script that does `a` in a board page (the Mac's keyed one or the bundled one). Only an Int or a fixed slug is
    /// ever put into it.
    static func script(_ a: Action) -> String {
        switch a {
        case .refresh: return MacShell.refreshScript
        case .todo(let n): return MacShell.todoScript(n)
        case .chat, .cards, .picture: return laneScript("chat")
        case .lane(let slug): return laneScript(lanes.contains(slug) ? slug : "chat")
        }
    }
    static func laneScript(_ slug: String) -> String {
        "if (location.hash !== \"#/\(slug)\") location.hash = \"/\(slug)\"; \(MacShell.refreshScript)"
    }

    private(set) var pending: Action?
    /// The shell's page, while one is on screen and loaded.
    var run: ((Action) -> Void)? { didSet { if let run, let p = pending { pending = nil; run(p) } } }
    private var observer: NSObjectProtocol?

    func start() {
        guard observer == nil else { return }
        observer = NotificationCenter.default.addObserver(forName: BridgePush.openAINotification, object: nil, queue: .main) { n in
            let todo = n.userInfo?["todo"] as? Int, card = n.userInfo?["ask"] != nil, profile = n.userInfo?["profile"] as? String
            MainActor.assumeIsolated {
                guard !ChatAppHost.hostedTests else { return }   // every window of the app is a board now (C3-6)
                AppProfiles.adoptPushProfile(profile)   // to-do #329: a push from another profile opens on that bridge
                ShellRouter.shared.send(todo.map { .todo($0) } ?? (card ? .cards : .chat))
            }
        }
    }

    /// Story #512: "Roundhouse" in another app's share sheet gives the app a copy of the picture as a file. It is read,
    /// the copy is removed, and Chat's tray gets it; nothing is sent. nil for anything that is not a picture.
    static func picture(from u: URL) -> Action? {
        guard u.isFileURL else { return nil }
        let d = BoardNative.pick(u).picture
        if u.deletingLastPathComponent().lastPathComponent == "Inbox" { try? FileManager.default.removeItem(at: u) }
        return d.map(Action.picture)
    }

    func send(_ a: Action) {
        if let run { run(a); return }
        if pending != nil, a == .refresh { return }   // anything waiting is a refresh too
        pending = a
    }
}

/// The `nrBridge` reply handler (page world): a message from the main frame of `nr-board://app` goes to BoardRelay, which
/// checks it and answers `{id, status, type, body, base64}`. Anything else is rejected and nothing is sent.
final class BoardBridgeHandler: NSObject, WKScriptMessageHandlerWithReply {
    let relay: BoardRelay
    init(relay: BoardRelay) { self.relay = relay }

    @MainActor
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping @MainActor @Sendable (Any?, String?) -> Void) {
        let o = message.frameInfo.securityOrigin
        guard BoardShell.accepts(mainFrame: message.frameInfo.isMainFrame, scheme: o.protocol, host: o.host, port: o.port) else {
            BoardShell.log.error("nrBridge message refused: not the board's main frame")
            return replyHandler(nil, "refused")
        }
        guard let req = BoardRequest(message: message.body) else { return replyHandler(nil, "not a board message") }
        let relay = relay
        guard req.bodyBase64 else {
            Task { @MainActor in
                let reply = await relay.send(req)
                replyHandler(reply.message, nil)
            }
            return
        }
        // to-do #2270: an upload tells the page how far it got (each relay piece: an nr-upload event with this call's id)
        let page = UploadPage(message.webView), report = Self.reporter(id: req.id, page: page)
        Task { @MainActor in
            let reply = await UploadProgress.$report.withValue(report) { await relay.send(req) }
            replyHandler(reply.message, nil)
        }
    }

    /// The page's `nr-upload` event for one upload (board Native.js callUpImpl): at most one in each whole percent, and
    /// the last; the page's own id, numbers only, so nothing the page sent is put in the script.
    static func reporter(id: String, page: UploadPage) -> @Sendable (Int, Int) -> Void {
        let safe = id.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) } ? id : ""
        return { sent, total in
            guard !safe.isEmpty, total > 0, sent == 0 || sent == total || sent * 100 / total != (sent - 1) * 100 / total else { return }
            let js = "window.dispatchEvent(new CustomEvent(\"nr-upload\",{detail:{id:\"\(safe)\",sent:\(sent),total:\(total)}}));0"
            Task { @MainActor in page.webView?.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil) }
        }
    }
}

/// The page an upload's progress goes to (weak: a closed board drops it).
@MainActor final class UploadPage {
    weak var webView: WKWebView?
    init(_ webView: WKWebView?) { self.webView = webView }
}

/// The `nrPrefs` handler (to-do #1273): a change to the board's device-wide preferences, from the main frame of a page the
/// app loaded (`accepts`), into the app's one copy (BridgeChat BoardDevicePrefs); `changed` then hands the new copy to
/// the page's next load. No reply.
final class BoardPrefsHandler: NSObject, WKScriptMessageHandler {
    let accepts: @MainActor (WKFrameInfo) -> Bool
    let changed: @MainActor () -> Void
    init(accepts: @escaping @MainActor (WKFrameInfo) -> Bool, changed: @escaping @MainActor () -> Void) { self.accepts = accepts; self.changed = changed }

    @MainActor
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard accepts(message.frameInfo) else { return BoardShell.log.error("nrPrefs message refused: not the board's main frame") }
        if BoardDevicePrefs.handle(message.body) { changed() }
    }
}

/// Serves the bundled board at `nr-board://app/board/…` (BoardShell.answer).
final class BoardSchemeHandler: NSObject, WKURLSchemeHandler {
    let folder: URL?
    init(folder: URL? = BoardShell.folder) { self.folder = folder }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let (resp, data) = BoardShell.answer(url: task.request.url, method: task.request.httpMethod, folder: folder)
        if resp.statusCode != 200 { BoardShell.log.notice("nr-board \(resp.statusCode): \(task.request.url?.absoluteString ?? "?", privacy: .public)") }
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }
    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}   // answered at once: nothing left to stop
}

/// The `nrNative` handler's way back to its page, without holding it.
@MainActor
final class WeakPage { weak var page: BoardShellPage? }

/// The board's web view and what it is doing.
@MainActor @Observable
final class BoardShellPage: NSObject, WKNavigationDelegate, WKUIDelegate {
    @ObservationIgnored let webView: WKWebView
    @ObservationIgnored private(set) var loaded = false
    /// Opens an address in Safari (tests swap it).
    @ObservationIgnored var openOutside: (URL) -> Void = { UIApplication.shared.open($0) }

    /// An `nrNative` message (step 4): the dictation and the cards sheet. The view sets it.
    @ObservationIgnored var onNative: (BoardNative.Message) -> Void = { _ in }
    /// A card's push tap (native, his tap): the view opens the Allow / Deny sheet.
    @ObservationIgnored var onPushCards: () -> Void = {}
    /// The page is about to load again or has gone: its dictation ends (the view sets it).
    @ObservationIgnored var onUnload: () -> Void = {}

    /// Where the page starts: the board, or (BoardSettings.start) the board showing its Settings.
    @ObservationIgnored let start: URL
    @ObservationIgnored private var roadWatch: UUID?
    @ObservationIgnored private var triesWatch: UUID?
    @ObservationIgnored private var pairingWatch: AnyCancellable?
    @ObservationIgnored private let dictation: Bool
    @ObservationIgnored private let handsFree: Bool

    init(relay: BoardRelay = BoardRelay(config: BoardShell.relayConfig, viaRelay: RelayBoard.viaRelay), folder: URL? = BoardShell.folder, dictation: Bool = true,
         handsFree: Bool = false, start: URL = BoardShell.start) {
        self.start = start
        self.dictation = dictation
        self.handsFree = handsFree
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(BoardSchemeHandler(folder: folder), forURLScheme: BoardShell.scheme)
        config.websiteDataStore = .default()   // the board's own prefs (lanes, tabs, draft) live in its localStorage
        let ucc = config.userContentController
        ucc.addScriptMessageHandler(BoardBridgeHandler(relay: relay), contentWorld: .page, name: "nrBridge")
        // the user content controller holds its handlers strongly: the handler reaches this page through a weak box
        let box = WeakPage()
        ucc.add(BoardNativeHandler { m in box.page?.onNative(m) }, contentWorld: .page, name: "nrNative")
        ucc.add(BoardPrefsHandler(accepts: { f in BoardShell.accepts(mainFrame: f.isMainFrame, scheme: f.securityOrigin.protocol, host: f.securityOrigin.host, port: f.securityOrigin.port) },
                                  changed: { box.page?.startScripts() }), contentWorld: .page, name: BoardDevicePrefs.handler)
        webView = WKWebView(frame: .zero, configuration: config)
        super.init()
        box.page = self
        startScripts()
        // msg #750: the header's connection label follows the road in use (BridgeRoad: the address or the relay)
        roadWatch = NativeRelay.shared.road.watch { _ in Task { @MainActor in box.page?.sendSettings(BoardSettings.road()) } }
        // to-do #2328: and its "tried Direct … ago" after every try of the address
        triesWatch = NativeRelay.shared.road.watchTries { Task { @MainActor in box.page?.sendSettings(BoardSettings.road()) } }
        // to-do #4034: a pairing that was read after all, made or lost: the header says whether the relay can be used
        pairingWatch = RelayBoard.link.$paired.dropFirst().sink { _ in Task { @MainActor in box.page?.sendSettings(BoardSettings.road()) } }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        webView.isOpaque = false
        webView.backgroundColor = UIColor(RoundhouseTheme.background)
        webView.scrollView.backgroundColor = webView.backgroundColor
        webView.scrollView.contentInsetAdjustmentBehavior = .never   // the view already sits inside the safe area
        webView.allowsBackForwardNavigationGestures = false
        webView.accessibilityIdentifier = "shell.board"
        #if DEBUG
        webView.isInspectable = true
        #endif
    }

    deinit {
        if let w = roadWatch { NativeRelay.shared.road.unwatch(w) }
        if let w = triesWatch { NativeRelay.shared.road.unwatch(w) }
    }

    /// `settings`: the page comes back on its Settings (to-do #544: after Edit saved a new address, he sees where he was).
    /// The scripts each load runs at document start; the device's board preferences and the live profile (to-do #1273)
    /// change between loads, so they are put in again before each load and after each change.
    func startScripts() {
        let ucc = webView.configuration.userContentController
        ucc.removeAllUserScripts()
        ucc.addUserScript(WKUserScript(source: BoardShell.startScript, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.addUserScript(WKUserScript(source: KeyboardWatch.shared.script, injectionTime: .atDocumentStart, forMainFrameOnly: true))   // to-do #3072
        ucc.addUserScript(WKUserScript(source: BoardNative.featuresScript(dictation: dictation, handsFree: handsFree), injectionTime: .atDocumentStart, forMainFrameOnly: true))
        ucc.addUserScript(WKUserScript(source: BoardDevicePrefs.script(profile: "app:" + AppProfiles.shared.activeID.uuidString), injectionTime: .atDocumentStart, forMainFrameOnly: true))
    }

    func load(settings: Bool = false) {
        onUnload()
        startScripts()
        loaded = false
        ShellRouter.shared.run = nil
        let url = settings ? BoardShell.inSettings(start) : start
        // the page on Settings already has this address: a load that changes only the #fragment would not load it again
        if settings, url != start, webView.url.map(BoardShell.withoutFragment) == BoardShell.withoutFragment(url) {
            webView.evaluateJavaScript("location.hash = \"/settings\"; location.reload();", completionHandler: nil)
        } else {
            webView.load(URLRequest(url: url))
        }
    }

    /// Hands Settings' state or a signed change's result to the page (BoardSettings.script). Not held to `loaded`: the
    /// page's hello can come before didFinish, and an answer that finds no page is dropped by WebKit.
    func sendSettings(_ d: [String: Any]) {
        webView.evaluateJavaScript(BoardSettings.script(d), in: nil, in: .page, completionHandler: nil)
    }

    /// to-do #352: one op from the board's Settings, run by the app's host; what the view does next.
    func runSettings(_ op: BoardSettings.Op, host: BoardSettingsHost = .shared) async -> BoardSettingsEffect {
        if op == .hello { tellCards() }
        return await host.handle(op) { [weak self] d in self?.sendSettings(d) }
    }

    func evaluate(_ js: String) {
        guard loaded else { return }
        webView.evaluateJavaScript(js, completionHandler: nil)
    }

    /// To-do #3256: can he see and press the page's own Stop now (`nrStopSeen`, board/src/Bridge/Native.js)? A page that is not
    /// loaded, knows nothing of it or fails says no; one that is stuck never answers (MicSign waits only so long).
    static let stopSeenScript = "typeof nrStopSeen === \"function\" && nrStopSeen() === true"
    func stopSeen(_ answer: @escaping @MainActor (Bool) -> Void) {
        guard loaded else { return answer(false) }
        webView.evaluateJavaScript(Self.stopSeenScript, in: nil, in: .page) { r in
            let seen = (try? r.get()) as? Bool ?? false
            MainActor.assumeIsolated { answer(seen) }
        }
    }

    /// To-do #3071: where a card is answered on this device (BoardNative.cardsScript), told on every change and on the
    /// page's hello: it listens only then, which can be before or after didFinish (as sendSettings).
    @ObservationIgnored var cardsScript: String? { didSet { if cardsScript != oldValue { tellCards() } } }
    private func tellCards() { if let cardsScript { webView.evaluateJavaScript(cardsScript, completionHandler: nil) } }

    // MARK: WKNavigationDelegate

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        evaluate(KeyboardWatch.shared.script)   // it may have changed since the load began
        BoardShell.log.notice("board loaded: \(webView.url?.absoluteString ?? "?", privacy: .public)")
        ShellRouter.shared.run = { [weak self] a in
            self?.evaluate(ShellRouter.script(a))
            if a == .cards { self?.onPushCards() }   // a card's tap: the app's own Allow / Deny sheet
            if case .picture(let d) = a { self?.attach([d]) }
        }
        #if DEBUG
        probeIfAsked()
        #endif
    }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        BoardShell.log.error("board load failed: \(error.localizedDescription, privacy: .public)")
    }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        BoardShell.log.error("board load failed: \(error.localizedDescription, privacy: .public)")
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    /// Hands a dictation event to the page (loaded or not: one before the load is dropped, the page starts idle). `done`
    /// runs once the page has run it, or failed to, or at once when there is no page (story #281: the pacer waits for it).
    func send(_ e: BoardNative.Event, done: @escaping @MainActor () -> Void = {}) {
        guard loaded else { return done() }
        webView.evaluateJavaScript(BoardNative.script(e) + ";0", in: nil, in: .page) { _ in MainActor.assumeIsolated { done() } }
    }

    /// The attach menu's pictures to the page (BoardNative.attachScript): its tray takes them as if picked there.
    func attach(_ datas: [Data], files: [BoardNative.PickedFile] = []) {
        guard loaded, let js = BoardNative.attachScript(datas, files: files) else { return }
        webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    /// Story #512: the app's own picture of the screen he just took a screenshot of, to the page (Chat's tray).
    func screenshot(_ d: Data) {
        guard loaded, let js = PageScreenshot.script(d) else { return }
        webView.evaluateJavaScript(js, in: nil, in: .page, completionHandler: nil)
    }

    /// Story #512: the answer to the board's camera button (nil: no picture was taken, and the board says so).
    func capture(_ d: Data?) {
        guard loaded else { return }
        webView.evaluateJavaScript(PageScreenshot.captureScript(d), in: nil, in: .page, completionHandler: nil)
    }

    /// Story #152: Save transcript's file in the app's share sheet (Save to Files, Mail, AirDrop…); the page hears
    /// whether he finished it (BoardNative.shareScript), and keeps its mark only then. The file is written to a temp folder
    /// of its own and removed when the sheet closes.
    func share(name: String, text: String) { share(name: name, data: Data(text.utf8), kind: "share") }
    /// To-do #2299: a chat picture's own bytes in the same sheet, under its own name (Save Image, AirDrop, Files…).
    func share(name: String, data: Data, kind: String) {
        guard loaded else { return }
        let done: (Bool) -> Void = { [weak self] ok in
            self?.webView.evaluateJavaScript(BoardNative.shareScript(ok: ok, kind: kind), in: nil, in: .page, completionHandler: nil)
        }
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("transcript-" + UUID().uuidString, isDirectory: true)
        let file = dir.appendingPathComponent(name)
        do {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try data.write(to: file, options: .atomic)
        } catch { BoardShell.log.error("shared file not written: \(error.localizedDescription, privacy: .public)"); done(false); return }
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        sheet.completionWithItemsHandler = { _, completed, _, _ in
            try? FileManager.default.removeItem(at: dir)
            done(completed)
        }
        guard let top = webView.window?.rootViewController.map(Self.topmost) else { try? FileManager.default.removeItem(at: dir); done(false); return }
        sheet.popoverPresentationController?.sourceView = webView
        sheet.popoverPresentationController?.sourceRect = CGRect(x: webView.bounds.midX, y: webView.bounds.midY, width: 1, height: 1)
        sheet.popoverPresentationController?.permittedArrowDirections = []
        top.present(sheet, animated: true)
    }
    private static func topmost(_ vc: UIViewController) -> UIViewController {
        var v = vc
        while let p = v.presentedViewController { v = p }
        return v
    }

    /// SEC-2: the board's own pages only; a tapped link to anything else opens in Safari; nothing else opens anything.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        handle(BoardShell.navigation(action.request.url, type: action.navigationType), url: action.request.url)
    }

    @discardableResult
    func handle(_ n: BoardShell.Navigation, url: URL?) -> WKNavigationActionPolicy {
        switch n {
        case .allow: return .allow
        case .openOutside(let u):
            BoardShell.log.notice("link opened outside: \(u.absoluteString, privacy: .public)")
            openOutside(u); return .cancel
        case .cancel:
            BoardShell.log.notice("navigation cancelled: \(url?.absoluteString ?? "?", privacy: .public)")
            return .cancel
        }
    }

    // MARK: WKUIDelegate

    /// target=_blank and window.open: the same rule; the board's own page loads here, a tapped link opens in Safari.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if handle(BoardShell.navigation(action.request.url, type: action.navigationType), url: action.request.url) == .allow {
            webView.load(action.request)
        }
        return nil
    }
}

#if DEBUG
extension BoardShellPage {
    /// Done-test 7 (DEBUG, `-boardProbe`): inside the real page, an <img> from elsewhere and a fetch of the bridge's own
    /// address must each raise a securitypolicyviolation (img-src, connect-src), the fetch must reject, and a scripted
    /// `location = …` must leave the page where it is (and open nothing). Logged as "board probe: {…}".
    static let probeScript = """
    const v = [];
    document.addEventListener("securitypolicyviolation", e => v.push(e.violatedDirective + " " + e.blockedURI));
    await new Promise(r => { const i = document.createElement("img"); i.onerror = r; i.onload = r; i.src = "https://example.invalid/x.png"; document.body.appendChild(i); setTimeout(r, 3000); });
    let f;
    try { await fetch(bridge); f = "resolved"; } catch (e) { f = "rejected: " + e; }
    await new Promise(r => setTimeout(r, 500));
    const before = location.href;
    try { location = "https://example.invalid/"; } catch (e) {}
    await new Promise(r => setTimeout(r, 1500));
    return JSON.stringify({violations: v, fetch: f, stayed: location.href === before, href: location.href});
    """

    func probeIfAsked() {
        guard ProcessInfo.processInfo.arguments.contains("-boardProbe") else { return }
        let bridge = ChatAppHost.config().baseURL.absoluteString
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(3))
            do {
                let r = try await webView.callAsyncJavaScript(Self.probeScript, arguments: ["bridge": bridge], contentWorld: .page)
                BoardShell.log.notice("board probe: \(String(describing: r ?? "nil"), privacy: .public)")
            } catch {
                BoardShell.log.error("board probe failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }
}
#endif

/// The page's view.
struct BoardWebView: UIViewRepresentable {
    let page: BoardShellPage
    func makeUIView(context: Context) -> WKWebView { page.webView }
    func updateUIView(_ uiView: WKWebView, context: Context) {}
}

/// The app's window on the iPad, the iPhone and a Mac on another machine's bridge: the bundled board inside the safe area
/// (and above the keyboard), with native pieces bottom-left (no gear: Settings are the board's, to-do #352): a capsule when Allow / Deny cards wait
/// (opens them in a sheet, as the board's own card buttons do), a capsule with Stop while the microphone is on and the
/// page's own Stop cannot be seen (MicSign, to-do #3256), and the token line. With nothing to show it has no height. RoundhouseUI tokens:
/// `panel` with a 1px `grid` line, `radius-md`, no shadow; `text` words, `accent` buttons; every target at least 44 pt.
struct BoardShellView: View {
    let model: AIWindowModel
    /// Settings closed: the address, token or the window choice may have changed (the caller decides again).
    var settingsClosed: () -> Void
    @State private var page: BoardShellPage?
    /// The app's dictation for the board's composer (step 4).
    @State private var dictation: BoardDictation?
    /// Story #323: hands-free (the page's loop asks; this listens, speaks and ends it).
    @State private var handsFree: BoardHandsFree?
    /// To-do #3256: is the native Stop needed (the page's own cannot be seen)?
    @State private var micSign = MicSign()
    @State private var cards = false
    /// Allow or Deny pressed on a relay card's notification (to-do #337): the cards sheet opens on it and starts it.
    @State private var openCard: PushOpenCard?
    /// The phone relay's sheet (RelayBoard): the camera that pairs a profile (the board's "Add and scan the code" and "Pair"),
    /// and Phone approvals.
    @State private var relay = false
    @ObservedObject private var link = RelayBoard.link
    @ObservedObject private var roads = RoadWatch.shared
    /// To-do #2251: the keyboard up on an iPhone hides the strip under the board (Self.strip).
    @ObservedObject private var keyboard = KeyboardWatch.shared
    /// P3-R8: a sheet the page asked for takes no touch for its first 0.7 s (a tap already on its way lands on nothing).
    @State private var cardsLocked = false
    /// The board's 📎 (msg #470): the app's own attach menu, with a screenshot of the app taken just before it opened.
    @State private var attachMenu = false
    @State private var attachShot: Data?
    @State private var showPhotos = false
    @State private var photoPicks: [PhotosPickerItem] = []
    @State private var showFiles = false
    @State private var showCamera = false
    /// The address and token the page was loaded with.
    @State private var loadedFor: String?
    @Environment(\.scenePhase) private var scenePhase

    /// Settings' bridge address and token, as one value to compare.
    static func bridgeKey(_ defaults: UserDefaults = .standard) -> String {
        let c = ChatAppHost.config(defaults: defaults)
        return c.baseURL.absoluteString + "|" + (c.token ?? "") + (RelayBoard.on(defaults: defaults) ? "|relay" : "")
            + "|" + AppProfiles.shared.activeID.uuidString   // two relay profiles can share an address (to-do #307)
    }

    /// The page on the live bridge (after a profile switch, or Settings / the relay sheet changed it) and the window decides again.
    private func reloadIfChanged(inSettings: Bool = false) {
        AppProfiles.shared.capture()
        if let page, loadedFor != Self.bridgeKey() { loadedFor = Self.bridgeKey(); page.load(settings: inSettings) }
        else if inSettings, let page { Task { @MainActor in _ = await page.runSettings(.hello) } }   // same bridge: Settings' new state
        settingsClosed()   // the window decides again on the live bridge (RoundhouseChatApp.decide)
    }

    var body: some View {
        let shows = Self.strip(keyboardUp: keyboard.up, phone: UIDevice.current.userInterfaceIdiom == .phone,
                               stopSign: micSign.shows)
        // P3-R9: the native row is a strip under the board, never over its composer (attach, Speak, Send)
        VStack(spacing: 0) {
            ZStack {
                RoundhouseTheme.background.ignoresSafeArea(edges: .top)
                if let page { BoardWebView(page: page) }
            }
            // to-do #352: no gear and no profile chip here: Settings (Profiles first) and the chip are the board's
            HStack(spacing: 8) {
                if shows == .all {
                    CardsButton(monitor: model.monitor, link: link) { openCards() }.padding(.vertical, Self.stripPad)   // to-do #3071: one button, wherever they are answered
                    if link.updateNeeded {   // to-do #333: the bridge is newer than this app's relay protocol
                        Button { relay = true } label: {
                            Label("Update the app", systemImage: "arrow.down.app").font(.subheadline.weight(.semibold))
                                .foregroundStyle(.white)
                                .padding(.horizontal, 14).frame(minHeight: 44)
                                .background(RoundhouseTheme.accent, in: RoundedRectangle(cornerRadius: 10))
                        }
                        .accessibilityIdentifier("shell.updateApp").padding(.vertical, Self.stripPad)
                    }
                    if RelayBoard.on(), let words = Self.relayWords(trouble: link.trouble, reconnecting: link.reconnecting) {
                        // to-do #402: which road failed and why, or that a new socket is on its way; never a silent failure
                        Button { relay = true } label: {
                            Label(words, systemImage: "wifi.exclamationmark").font(.footnote).foregroundStyle(RoundhouseTheme.text)
                                .lineLimit(2).multilineTextAlignment(.leading)
                                .padding(.horizontal, 12).frame(minHeight: 44).background(chip)
                        }
                        .accessibilityIdentifier("shell.relayTrouble").padding(.vertical, Self.stripPad)
                    }
                    if RelayBoard.taken() == .auto, roads.road == .relay, link.trouble == nil, !link.reconnecting {
                        // to-do #477: the automatic road took the relay (the Mac's address does not answer on this network)
                        Button { relay = true } label: {
                            Label("Via relay", systemImage: "antenna.radiowaves.left.and.right").font(.footnote).foregroundStyle(RoundhouseTheme.text)
                                .padding(.horizontal, 12).frame(minHeight: 44).background(chip)
                        }
                        .accessibilityLabel("Using the relay: the Mac's address does not answer on this network")
                        .accessibilityIdentifier("shell.road").padding(.vertical, Self.stripPad)
                    }
                }
                if micSign.shows, handsFree?.on == true {   // story #323: so has the whole hands-free session
                    Button { handsFree?.end(why: "") } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "waveform").foregroundStyle(RoundhouseTheme.accent).symbolEffect(.pulse)
                            Text("Hands-free").foregroundStyle(RoundhouseTheme.text)
                            Text("Stop").fontWeight(.semibold).foregroundStyle(RoundhouseTheme.text)
                        }
                        .font(.subheadline).padding(.horizontal, 12).frame(minHeight: 44).background(chip)
                    }
                    .accessibilityLabel("Hands-free is on. Stop hands-free")
                    .accessibilityIdentifier("shell.handsfree").padding(.vertical, Self.stripPad)
                } else if micSign.shows, dictation?.listening == true {   // the microphone is never on without a Stop he can see: the page's, else this one
                    Button { dictation?.stop() } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "mic.fill").foregroundStyle(BoardNative.bad).symbolEffect(.pulse)
                            Text("Listening").foregroundStyle(RoundhouseTheme.text)
                            Text("Stop").fontWeight(.semibold).foregroundStyle(RoundhouseTheme.text)
                        }
                        .font(.subheadline).padding(.horizontal, 12).frame(minHeight: 44).background(chip)
                    }
                    .accessibilityLabel("Listening. Stop dictation")
                    .accessibilityIdentifier("shell.listening").padding(.vertical, Self.stripPad)
                }
                if shows == .all, model.monitor.halt == .token {   // the bridge refused the profile's token (or wants one): the board's Settings
                    Button { page?.evaluate(BoardSettings.openScript) } label: {
                        HStack(spacing: 8) {
                            Text("Your Mac wants a password. Type it in Settings.").foregroundStyle(RoundhouseTheme.text)
                            Text("Open Settings").fontWeight(.semibold).foregroundStyle(RoundhouseTheme.text)
                        }
                        .font(.footnote).padding(.horizontal, 12).frame(minHeight: 44).background(chip)
                    }
                    .accessibilityIdentifier("shell.token").padding(.vertical, Self.stripPad)
                }
                Spacer(minLength: 0)
            }
            // to-do #3256: the room above and under is each button's own (stripPad), so nothing to show is no height at all;
            // the strip stays in the tree for its Attach menu
            .padding(.horizontal, 8)
            .background(RoundhouseTheme.background.ignoresSafeArea(edges: .bottom))
            .confirmationDialog("Attach", isPresented: $attachMenu, titleVisibility: .hidden) {
                if attachShot != nil {
                    Button("Screenshot of this screen") { if let d = attachShot { page?.attach([d]) }; attachShot = nil }
                        .accessibilityIdentifier("shell.attach.screenshot")
                }
                Button("Photo Library") { showPhotos = true }.accessibilityIdentifier("shell.attach.photos")
                if CameraShot.offered { Button("Take Photo") { showCamera = true }.accessibilityIdentifier("shell.attach.camera") }
                Button("Choose Files") { showFiles = true }.accessibilityIdentifier("shell.attach.files")
                Button("Cancel", role: .cancel) { attachShot = nil }
            }
        }
        .photosPicker(isPresented: $showPhotos, selection: $photoPicks, maxSelectionCount: ShotText.max, matching: .images)
        .onChange(of: photoPicks) {
            let picks = photoPicks
            photoPicks = []
            guard !picks.isEmpty else { return }
            Task { @MainActor in
                // one at a time: twenty photos in one script is more than the page's process can hold
                for p in picks { if let d = try? await p.loadTransferable(type: Data.self) { page?.attach([d]) } }
            }
        }
        // story #277: any file, not only pictures; a picture still goes as a picture, the rest as files the bridge keeps
        .fileImporter(isPresented: $showFiles, allowedContentTypes: [.item], allowsMultipleSelection: true) { r in
            guard case .success(let urls) = r else { return }
            // one over the limit still goes to the page, which says that no more fit
            for u in urls.prefix(ShotText.max + 1) {
                let p = BoardNative.pick(u)
                page?.attach([p.picture].compactMap { $0 }, files: [p.file].compactMap { $0 })
            }
        }
        .cameraCover(isPresented: $showCamera) { d in if let d { page?.attach([d]) } }
        .sheet(isPresented: $relay, onDismiss: {
            // a profile paired (or the relay switched on or off): the page starts again on its new transport, and the
            // window decides again (its cursors and rows were the other bridge's, NC-3)
            reloadIfChanged()
        }) {
            RelaySheet(link: link) { relay = false }
        }
        .sheet(isPresented: $cards) {
            CardsSheet(model: model, link: link, open: openCard) { cards = false }
                .allowsHitTesting(!cardsLocked)
            .onDisappear { openCard = nil }
        }
        // to-do #329: a notification's tap made another profile live: the page loads that bridge
        .onReceive(NotificationCenter.default.publisher(for: AppProfiles.switchedByPush)) { n in reloadIfChanged(inSettings: n.object != nil) }
        // story #512: he pressed the device's screenshot buttons (the system's own picture goes to Photos as always)
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.userDidTakeScreenshotNotification)) { _ in takeScreenshot() }
        .onChange(of: handsFree?.on == true || dictation?.listening == true) { _, on in micSign.microphone(on: on) }
        .onAppear {
            guard page == nil else { return }
            let p = BoardShellPage(dictation: BoardDictation.offered, handsFree: BoardHandsFree.offered())
            let d = BoardDictation.make(refiner: model.refiner)
            let h = BoardHandsFree.make(dictation: d)
            h.send = { [weak p] js in p?.evaluate(js) }
            d.send = { [weak p] e in p?.send(e) }
            d.deliver = { [weak p] e, done in if let p { p.send(e, done: done) } else { done() } }
            p.onUnload = { [weak d, weak h] in h?.end(why: nil); d?.cancel() }
            p.onPushCards = { if !relay { openCard = BridgePush.shared.takeOpenCard(); cards = true } }   // his tap on a card's notification, or its Allow / Deny (#337)
            p.onNative = { m in
                switch m {
                case .cards: openCardsForPage()
                case .leaveCard(let id): leaveCard(id)   // to-do #3071
                case .attach: openAttachMenu()
                case .capture: p.capture(screenNow())   // story #512: the board's camera button
                case .approve:   // to-do #3653
                    Task { @MainActor [weak p] in
                        let c = BridgeClient(config: ChatAppHost.config())
                        let o = await BridgeAppKey.shared.ask(c, decideUrl: (try? await c.status())?.decideUrl)
                        p?.evaluate(BoardNative.approvalScript(o))
                    }
                case .share(let name, let text): p.share(name: name, text: text)   // story #152: Save transcript
                case .sharePicture(let name, let data): p.share(name: name, data: data, kind: "sharePicture")   // to-do #2299
                case .dictation(let a, let draft, let send): d.handle(a, draft: draft, send: send)
                case .handsFree(let a): h.handle(a)   // story #323
                case .shell(let op):   // to-do #352: the board's Settings
                    Task { @MainActor in
                        switch await p.runSettings(op) {
                        case .reload:   // an Edit comes back on Settings; a switch or a new profile on the board
                            if case .edit = op { reloadIfChanged(inSettings: true) } else { reloadIfChanged() }
                        case .scan: reloadIfChanged(); relay = true
                        case .none, .closed: break
                        }
                    }
                }
            }
            micSign.ask = { [weak p] answer in if let p { p.stopSeen(answer) } else { answer(false) } }
            page = p; dictation = d; handsFree = h
            Task { await d.learnWords() }
            loadedFor = Self.bridgeKey(); p.load()
        }
        .onDisappear { ShellRouter.shared.run = nil; handsFree?.end(why: nil); dictation?.cancel(); micSign.microphone(on: false) }
        // story #323: a native sheet over the chat ends hands-free (as Chat leaving the screen does)
        .onChange(of: cards) { if cards { handsFree?.end(why: "a sheet opened") } }
        .onChange(of: relay) { if relay { handsFree?.end(why: "a sheet opened") } }
        // to-do #3071, #3072: what the page has to know of the app: where a card is answered, and the keyboard
        .onChange(of: cardsScript, initial: true) { page?.cardsScript = cardsScript }
        .onChange(of: page == nil) { page?.cardsScript = cardsScript }
        .onChange(of: keyboard.state) { page?.evaluate(keyboard.script) }
        .onChange(of: attachMenu) { if attachMenu { handsFree?.end(why: "a sheet opened") } }
        .onChange(of: scenePhase) {
            handsFree?.scene(scenePhase)   // story #323: never in the background
            if scenePhase == .active {
                NativeRelay.shared.road.foreground()   // to-do #2328: on Automatic's relay, try the Mac's address now
                page?.evaluate(MacShell.refreshScript)
                if let d = dictation { Task { await d.learnWords() } }
                // back from iPhone Settings: the board's This device shows the notification permission as it is now
                if let p = page { Task { @MainActor in _ = await p.runSettings(.hello) } }
            }
            if scenePhase == .background { dictation?.stop() }   // the microphone never runs behind his back
        }
        // The status pump (R2 of step 1: monitor.active stays false; the board polls its own lanes): push registration, the
        // badge and the open Allow / Deny cards, every 5 s while the app is in front, stopped in the background. Inactive
        // (a system alert such as the first launch's notification request, Control Center) keeps it going: the token line
        // and the cards must not wait for the alert to be answered.
        .task(id: scenePhase == .background) {
            guard scenePhase != .background else { return }
            if RelayBoard.on() { link.foreground() }   // back in front: ping the relay's listener now (to-do #402)
            let monitor = model.monitor
            monitor.panelVisible = true
            var statusAt = Date.distantPast, profile = AppProfiles.shared.activeID
            while !Task.isCancelled {
                if RelayBoard.on() {
                    // to-do #305: the status read (push registration, the badge) through the relay too, less often; beside
                    // the prompts, not after them, so a short visit gets its number (to-do #3120), and for a new profile at once
                    let due = Date().timeIntervalSince(statusAt) >= RelayBoard.statusEvery || profile != AppProfiles.shared.activeID
                    if due { statusAt = Date(); profile = AppProfiles.shared.activeID }
                    async let status: Void = due ? monitor.tick() : ()
                    await link.refresh()   // the relay's prompts (Allow / Deny with Face ID), for the strip's capsule
                    await status
                } else { await RelayBoard.refreshCards(monitor); Shell.rememberIfCurrent(monitor.caps, for: ChatAppHost.config().baseURL) }
                try? await Task.sleep(for: .seconds(5))
            }
        }
    }

    /// The strip's relay line (to-do #402): the trouble's own words, else "Reconnecting…" while a new listener is on its way.
    static func relayWords(trouble: String?, reconnecting: Bool) -> String? {
        if let t = trouble { return t }
        return reconnecting ? "Connecting to your Mac again…" : nil
    }

    /// What the strip under the board shows (to-do #2251). On an iPhone with the keyboard up the strip (Via relay and the
    /// other chips, about 60 pt) sat between the board's message box and the keyboard: it steps aside then, and comes
    /// back when the keyboard goes down. The one exception is the Hands-free or Listening sign, which shows only while the
    /// page's own Stop cannot be seen (MicSign). An iPad keeps the strip as it was.
    enum StripShows: Equatable { case all, stopSignOnly, nothing }
    /// Above and under each button of the strip.
    static let stripPad: CGFloat = 6
    static func strip(keyboardUp: Bool, phone: Bool, stopSign: Bool) -> StripShows {
        guard phone, keyboardUp else { return .all }
        return stopSign ? .stopSignOnly : .nothing
    }

    /// What the board is told of the cards; nil until a status was read (it then shows its card as an older app's).
    private var cardsScript: String? {
        let m = model.monitor, road = RelayBoard.cardRoad(m)
        guard m.caps.bridge || road == .paired else { return nil }
        return BoardNative.cardsScript(road: road, device: BridgeDevice.kind ?? "", left: m.putAway)
    }

    /// His tap on the strip's button. The cards are read again behind the sheet: on the relay the status can be 2 minutes old.
    private func openCards() {
        cards = true
        if RelayBoard.on() { Task { await model.monitor.tick() } }
    }

    /// The board's Leave it, on a card this device cannot answer: put away here, as the app's own Leave it. Nothing is
    /// decided, so it is taken only for a card that cannot be allowed here (not paired, too long, or too late; to-do #4150).
    private func leaveCard(_ id: String) {
        Task { @MainActor in
            let m = model.monitor
            if !m.asks.contains(where: { $0.id == id }) { await m.tick() }
            guard let card = m.asks.first(where: { $0.id == id }), RelayBoard.cannotAllow(card, m) else { return }
            m.hide(card)
            link.putAway(id)
        }
    }

    /// P3-R8: the board's "Allow or deny in the app" (a page message, so possibly not his tap): only while the app is in
    /// front and no sheet is up, after a fresh status read (never an empty sheet), and deaf to touch for 0.7 s.
    private func openCardsForPage() {
        // the app's own state, not this view's scenePhase: the closure that calls this holds the view from its first
        // appearance, whose environment never changes (C3-1)
        let inFront = { UIApplication.shared.applicationState == .active }
        guard inFront(), !relay, !cards else { return }
        Task { @MainActor in
            await RelayBoard.refreshCards(model.monitor)
            guard inFront(), !relay, !cards else { return }
            cardsLocked = true
            cards = true
            try? await Task.sleep(for: .milliseconds(700))
            cardsLocked = false
        }
    }

    /// The board's 📎: the screenshot is taken now, before the menu covers anything, so it shows the app as he saw it.
    private func openAttachMenu() {
        guard UIApplication.shared.applicationState == .active, !cards, !relay, !attachMenu else { return }
        attachShot = ScreenCapture.capture()
        attachMenu = true
    }

    /// Story #512: the screen as it is now goes to the page at once, before anything opens. Not while a native sheet is
    /// up (PageScreenshot.takes); a pairing code or a token on the board itself is the page's to refuse.
    private func takeScreenshot() {
        if let d = screenNow() { page?.screenshot(d) }
    }

    private func screenNow() -> Data? {
        let covered = page?.webView.window?.rootViewController?.presentedViewController != nil || cards || relay || attachMenu
        guard PageScreenshot.takes(inFront: UIApplication.shared.applicationState == .active, covered: covered) else { return nil }
        return ScreenCapture.capture()
    }

    private var chip: some View {
        RoundedRectangle(cornerRadius: 10).fill(RoundhouseTheme.panel)
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(RoundhouseTheme.grid, lineWidth: 1))
    }
}

/// To-do #3256: the native Stop under the board ("redundant because there's another stop button right above it"). While the
/// microphone is on, the page is asked twice a second whether its own Stop is on the screen. The native one shows only when
/// it is not (Chat scrolled away or covered, another panel, a page that does not answer), so a running microphone can always
/// be stopped, and it goes as soon as the page's is seen. It waits a moment first: the page draws its Stop just after the
/// microphone comes on, and a busy page answers late, and neither may move the chat.
@MainActor @Observable
final class MicSign {
    private(set) var shows = false
    /// Asks the page; the view sets it.
    @ObservationIgnored var ask: (@escaping @MainActor (Bool) -> Void) -> Void = { $0(false) }
    @ObservationIgnored var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    /// Seconds: between two asks; of "no" before the sign shows; of no answer at all before it shows.
    static let every = 0.5, unseen = 0.8, silent = 2.5
    @ObservationIgnored private var run = 0          // one microphone session; an answer to an older one counts for nothing
    @ObservationIgnored private var seenAt = 0.0
    @ObservationIgnored private var askedAt: Double?  // an ask still without an answer
    @ObservationIgnored private var saidNo = false
    @ObservationIgnored private var clock: Task<Void, Never>?

    func microphone(on: Bool) {
        clock?.cancel(); clock = nil
        run += 1
        askedAt = nil; saidNo = false; seenAt = now()
        if shows { shows = false }
        guard on else { return }
        clock = Task { [weak self] in
            while !Task.isCancelled {
                guard let self else { return }
                self.tick()
                try? await Task.sleep(for: .seconds(Self.every))
            }
        }
    }

    /// One ask at a time, then what is known now. Tests call it.
    func tick() {
        if askedAt == nil {
            askedAt = now()
            let mine = run
            ask { [weak self] seen in
                guard let self, self.run == mine else { return }
                self.askedAt = nil
                self.saidNo = !seen
                if seen { self.seenAt = self.now() }
                self.settle()
            }
        }
        settle()
    }

    private func settle() {
        let t = now() - seenAt
        let needed = (saidNo && t >= Self.unseen) || (askedAt.map { now() - $0 >= Self.silent } ?? false)
        if shows != needed { shows = needed }
    }
}

extension View {
    /// to-do #327 (msg #495: Settings was too narrow): on an iPad (iOS 18+) and a Mac (15+), Settings opens as a page-sized
    /// sheet instead of the narrow form sheet; an iPhone's sheet is the full width already.
    @ViewBuilder func settingsPageSizing() -> some View {
        if #available(iOS 18.0, macOS 15.0, *) { self.presentationSizing(.page) } else { self }
    }
}

/// The keyboard as the app knows it: on screen or not, from UIKit's keyboard notifications (to-do #2251: the strip under the
/// board steps aside while it is, on an iPhone: BoardShellView.strip), and whether he types on a hardware one (to-do
/// #3072: the board then puts the focus in its box on Reply; without one that would bring the keyboard over half the screen).
@MainActor
final class KeyboardWatch: ObservableObject {
    static let shared = KeyboardWatch()
    enum State: String { case up, down, hardware }
    @Published private(set) var up = false
    /// A hardware keyboard is connected (GameController), and no on-screen one has come up since: iOS can list one that is
    /// not in use, and a keyboard over half the screen says so.
    @Published private(set) var hardware = false
    private var softSeen = false
    private let connected: () -> Bool
    private var observers: [NSObjectProtocol] = []

    var state: State { up ? .up : hardware ? .hardware : .down }
    /// For the page (board Utils/Dom.js fingerTyping, isTyping; `kb-up` is board.css's: a short board with the keyboard up).
    var script: String { "window.nrKeyboard = \"\(state.rawValue)\"; try { document.documentElement.classList.toggle(\"kb-up\", \(up)); } catch (_) {}" }

    /// A UI test says it itself (the simulator may count the Mac's keyboard).
    nonisolated static func systemConnected() -> Bool {
        UITestLaunch.active ? UITestLaunch.env("NR_HARDWARE_KEYBOARD") != nil : GCKeyboard.coalesced != nil
    }

    init(center: NotificationCenter = .default, connected: @escaping () -> Bool = KeyboardWatch.systemConnected) {
        self.connected = connected
        hardware = connected()
        observers.append(center.addObserver(forName: UIResponder.keyboardWillChangeFrameNotification, object: nil, queue: .main) { [weak self] n in
            let end = (n.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue)?.cgRectValue
            MainActor.assumeIsolated { self?.moved(to: end, screen: UIScreen.main.bounds) }
        })
        observers.append(center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.set(false) }
        })
        for name in [Notification.Name.GCKeyboardDidConnect, .GCKeyboardDidDisconnect] {
            observers.append(center.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.softSeen = false; self?.settle() }
            })
        }
    }

    private func set(_ v: Bool) { if up != v { up = v } }
    private func settle() { let h = connected() && !softSeen; if hardware != h { hardware = h } }

    private func moved(to end: CGRect?, screen: CGRect) {
        let isUp = Self.isUp(end: end, screen: screen)
        if isUp { softSeen = true } else if Self.shown(end: end, screen: screen) > 0 { softSeen = false }   // a hardware keyboard's bar
        set(isUp); settle()
    }

    nonisolated static func shown(end: CGRect?, screen: CGRect) -> CGFloat {
        guard let end, !end.isEmpty else { return 0 }
        let shown = end.intersection(screen)
        return shown.isNull ? 0 : shown.height
    }

    /// A keyboard is up when its end frame covers at least 120 pt of the screen's bottom: a hardware keyboard's bar
    /// (about 55 pt) or a frame below the screen is not one.
    nonisolated static func isUp(end: CGRect?, screen: CGRect) -> Bool { shown(end: end, screen: screen) >= 120 }
}
