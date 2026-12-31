#if os(macOS)
import AppKit
import SwiftUI
import XCTest
@testable import Accounts
@testable import BridgeChat

/// The set-up's pages and the docked chat as a Mac draws them, in a window that is never shown. MAC_SHOTS=<folder>: as pictures.
@MainActor
final class SetUpMacPagesTests: XCTestCase {
    private var suites: [String] = []
    override func tearDown() {
        for s in suites { UserDefaults().removePersistentDomain(forName: s) }
        AIConnect.sharedKey = nil; AIConnect.server = nil; AIConnect.picked = nil; AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore()
    }
    private final class NoLists: BridgeProfileStore { func load() -> BridgeProfileList? { nil }; func save(_ l: BridgeProfileList) {} }
    private final class Net: ChatTransport, @unchecked Sendable {
        enum Say { case nothing, other, fine, locked }
        var say = Say.nothing
        func send(_ r: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            func a(_ s: Int, _ t: String) -> (status: Int, lines: AsyncThrowingStream<String, Error>) { (s, AsyncThrowingStream { $0.yield(t); $0.finish() }) }
            if say == .nothing { throw URLError(.cannotConnectToHost) }
            if r.url!.path == "/health" { return a(200, say == .other ? "{}" : #"{"ok":true,"commit":"abc","startedAt":"now"}"#) }
            return say == .locked ? a(401, "{}") : a(200, #"{"data":[{"id":"claude-code-sonnet"}]}"#)
        }
    }
    private func page(_ net: Net) -> AccountsModel {
        let suite = "mac-pages-\(UUID().uuidString)", d = UserDefaults(suiteName: suite)!; suites.append(suite)
        AIConnect.defaults = d; AIConnect.keyStore = MemoryAIKeyStore()
        let link = PhoneLink(store: MemoryPhoneLinkStore(nil)), l = BridgeProfiles(store: NoLists(), defaults: d, link: link)
        let answers = SharedAnswers(accounts: Accounts(store: MemoryAccountsStore(), words: AppWords(app: "Made-up App", suite: "made-up"), defaults: d), defaults: d,
                                    hasMac: { l.profiles.contains { !$0.url.isEmpty } }, deviceAnswers: { false })
        answers.start()
        var h = AccountsHost(answers: answers, profiles: l, link: link, macConfig: { .fromDefaults(sessionKey: "k", defaults: d) }, deviceTrouble: { "no" }, serves: { _ in "It answers in the chat of this app." })
        h.onMac = true; h.openChat = {}
        return AccountsModel(h, transport: net)
    }
    @discardableResult private func draw<V: View>(_ name: String, _ v: V, _ w: CGFloat, _ h: CGFloat) async throws -> NSView {
        let host = NSHostingView(rootView: v.frame(width: w, height: h, alignment: .top).environment(\.colorScheme, .dark)); host.sizingOptions = []; host.frame = CGRect(x: 0, y: 0, width: w, height: h)
        let window = NSWindow(contentRect: host.frame, styleMask: .borderless, backing: .buffered, defer: true)   // never ordered in
        window.isReleasedWhenClosed = false; window.contentView = host; window.appearance = NSAppearance(named: .darkAqua)
        host.layoutSubtreeIfNeeded(); try await Task.sleep(nanoseconds: 700_000_000); host.layoutSubtreeIfNeeded()
        if let dir = ProcessInfo.processInfo.environment["MAC_SHOTS"], let r = host.bitmapImageRepForCachingDisplay(in: host.bounds) {
            host.cacheDisplay(in: host.bounds, to: r)
            try r.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: dir).appendingPathComponent("mac-\(name).png"))
        }
        keep = window
        return host
    }
    private var keep: NSWindow?
    private func settle(_ p: AccountsModel) async { for _ in 0..<500 where p.health == .asking { try? await Task.sleep(nanoseconds: 10_000_000) } }

    func testThePagesOfASetUp() async throws {
        func show(_ n: String, _ p: AccountsModel) async throws { try await draw(n, AccountsView(p).padding(16).frame(maxHeight: .infinity, alignment: .top).background(Night.bg), 720, 900) }
        let net = Net(), p = page(net); await p.lookHere()
        try await show("1-first", p)
        p.tap(.mac); XCTAssertEqual(p.here, .absent); try await show("2-no-roundhouse", p)
        net.say = .other; await p.lookHere(); XCTAssertEqual(p.here, .unknown); try await show("3-another-program", p)
        net.say = .locked; await p.lookHere(); await p.useThisMac(); try await show("4-password", p)
        await p.useThisMac(password: "nonsense"); XCTAssertEqual(p.problem, .wrongPassword(whose: .thisMac)); try await show("5-wrong-password", p)
        net.say = .fine; await p.useThisMac(); await settle(p); XCTAssertEqual(p.health, .answers); try await show("6-connected", p)
        net.say = .locked; p.check(); await settle(p); try await show("7-connected-password", p)
    }

    /// The docked chat over a keyboard is about 400 points high: the greeting is never cut in half under a banner.
    func testABannerLeavesTheGreetingWholeInADockedChat() async throws {
        final class Greets: ChatHost {
            var systemPrompt = "", appName = "Made-up App"
            var bridgeDefaultURL: String? { nil }
            var tools: [ToolSpec] { [] }
            func run(_ call: ToolCall) async -> ToolResult { fatalError("no tools here") }
            func context() -> String { "" }
            func greeting(_ tab: AITab) -> String? { "Ask me anything about this app, for example:\n\u{2022} How do I begin?\n\u{2022} What can you do?" }
            var openAccounts: (() -> Void)? { {} }
        }
        let net = Net(); net.say = .locked
        let suite = "docked-\(UUID().uuidString)", d = UserDefaults(suiteName: suite)!; suites.append(suite)
        let c = BridgeConfig(baseURL: URL(string: "https://h.example/claude")!, sessionKey: "docked")
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(suite); defer { try? FileManager.default.removeItem(at: dir) }
        let m = AIWindowModel(host: Greets(), sessionKey: "docked", config: { c }, transport: net, directory: dir, defaults: d)
        await m.monitor.tick(); XCTAssertEqual(m.monitor.halt, .token)
        for (n, w, h) in [("8-docked-low", 700, 400), ("9-docked-high", 700, 760)] as [(String, CGFloat, CGFloat)] {
            let v = try await draw(n, AIWindow(model: m, title: "AI", showsSettings: false, showsTabs: false, style: .web, onClose: {}), w, h)
            var todo: [NSView] = [v], logs: [NSScrollView] = []
            while let x = todo.popLast() { if let s = x as? NSScrollView, s.hasVerticalScroller || s.documentView != nil { logs.append(s) }; todo += x.subviews }
            let log = try XCTUnwrap(logs.max { $0.frame.height * $0.frame.width < $1.frame.height * $1.frame.width }), text = log.documentView?.frame.height ?? 0
            XCTAssertLessThanOrEqual(text, log.contentView.bounds.height + 1, "\(n): the greeting is cut")
            if h > 520 { XCTAssertGreaterThan(text, 100, "the greeting is there") }
            print("ROOM \(n): log \(log.contentView.bounds.height), greeting \(text)")
        }
    }
}
#endif
