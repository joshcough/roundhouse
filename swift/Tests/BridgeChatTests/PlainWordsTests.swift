import XCTest
@testable import Accounts
@testable import BridgeChat

/// What the chat, the approvals page and the settings page say when something does not work: what to do next, for somebody who
/// never heard of a bridge, a token or a port (nr#195).
@MainActor
final class PlainWordsTests: XCTestCase {
    private var suites: [String] = []
    override func tearDown() {
        for s in suites { UserDefaults().removePersistentDomain(forName: s) }
        BridgeWords.computer = "Mac"; AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore()
    }

    private static let jargon = #"\b(bridge|token|port|relay|QR|tailnet|prompts?|board|unreadable|unreachable|HTTP|json|bad[A-Z]\w+|not[A-Z]\w+|Failure)\b|\bnil\b|Error Domain"#
    private func plain(_ w: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertNil(w.range(of: Self.jargon, options: .regularExpression), w, file: file, line: line)
        XCTAssertGreaterThan(w.split(separator: " ").count, 4, w, file: file, line: line)
    }

    func testTheChatsErrors() {
        let all: [BridgeError] = [.unreachable, .timeout, .interrupted, .http(401, "this bridge wants its token"), .http(500, nil), .http(400, "not a PNG or JPEG"), .badResponse]
        for e in all { plain(e.words) }
        XCTAssertEqual(BridgeError.http(401, nil).words, "Your Mac wants a password before it answers. Type it in Settings.")
        let here = URL(string: "http://127.0.0.1:8788")!, there = URL(string: "http://192.168.1.20:8788")!
        plain(BridgeError.unreachable.words(at: here, onMac: true)); XCTAssertTrue(BridgeError.unreachable.words(at: here, onMac: true).contains("not running on this Mac"))
        XCTAssertEqual(BridgeError.unreachable.words(at: there, onMac: true), BridgeError.unreachable.words); XCTAssertEqual(BridgeError.unreachable.words(at: here, onMac: false), BridgeError.unreachable.words)
        BridgeWords.computer = "computer"
        for e in all { XCTAssertFalse(e.words.contains("Mac"), e.words) }
    }

    func testAFailedScan() {
        let failures: [PhoneRelay.Failure] = [.badCode, .badURL, .tooLarge, .relay(429), .notPaired, .noSecureEnclave, .signing, .timedOut, .badReply]
        let all: [Error] = failures.map { $0 as Error } + [URLError(.notConnectedToInternet), URLError(.timedOut), CocoaError(.fileNoSuchFile)]
        for d in ["iPad", "iPhone"] { for e in all { plain(PhoneLink.scanWords(e, device: d)) } }
        XCTAssertTrue(PhoneLink.scanWords(PhoneRelay.Failure.badCode, device: "iPad").contains("scan the new code"))
        XCTAssertTrue(PhoneLink.scanWords(URLError(.notConnectedToInternet), device: "iPhone").hasPrefix("This iPhone is not online"))
        plain(PhoneLink.noConnection); plain(PhoneLink.notSent)
    }

    func testTheDevicesOwnAINamesTheDevice() {
        for d in ["Mac", "iPad", "iPhone"] {
            for w in [DeviceAIWords.cannot(d), DeviceAIWords.off(d), DeviceAIWords.notReady(d), DeviceAIWords.other(d), DeviceAIWords.tooOld(d)] {
                plain(w)
                for other in ["Mac", "iPad", "iPhone"] where other != d { XCTAssertNil(w.range(of: "\\b\(other)\\b", options: .regularExpression), w) }
            }
        }
        // the settings page tells these two apart by how they begin
        XCTAssertTrue(DeviceAIWords.off().hasPrefix("Turn on Apple Intelligence")); XCTAssertTrue(DeviceAIWords.notReady().contains("getting ready"))
        #if os(macOS)
        XCTAssertTrue(DeviceAIWords.cannot().hasPrefix("This Mac"))
        #endif
    }

    private final class Kept { var word: String? }
    private func page(keep: Bool) -> (AccountsModel, BridgeProfiles, Kept) {
        let suite = "plain-\(UUID().uuidString)", d = UserDefaults(suiteName: suite)!; suites.append(suite)
        d.set("http://192.168.1.20:8788", forKey: "bridgeURL")
        AIConnect.defaults = d; AIConnect.keyStore = MemoryAIKeyStore()
        let link = PhoneLink(store: MemoryPhoneLinkStore(nil)), l = BridgeProfiles(store: Nothing(), defaults: d, link: link)
        let answers = SharedAnswers(accounts: Accounts(store: MemoryAccountsStore(), words: AppWords(app: "One", suite: "Test"), defaults: d), defaults: d,
                                    hasMac: { true }, deviceAnswers: { false })
        answers.start()
        let kept = Kept()
        var h = AccountsHost(answers: answers, profiles: l, link: link, macConfig: {
            var c = BridgeConfig.fromDefaults(sessionKey: "k", defaults: d); if let w = kept.word { c.token = w }; return c
        }, deviceTrouble: { "no" }, serves: { _ in "It answers." })
        h.onMac = false
        if keep { h.keepPassword = { kept.word = $0 } }
        return (AccountsModel(h, transport: Locked()), l, kept)
    }
    private func settle(_ p: AccountsModel) async { for _ in 0..<500 where p.health == .asking { try? await Task.sleep(nanoseconds: 10_000_000) } }

    func testTheMacsPasswordIsTypedRightWhereItIsAskedFor() async {
        for keep in [false, true] {
            let (p, l, kept) = page(keep: keep)
            p.check(); await settle(p)
            XCTAssertTrue(p.wantsPassword); XCTAssertFalse(p.refusedPassword); XCTAssertTrue(p.title.hasSuffix("wants its password"), p.title)
            guard case .silent(let w) = p.health else { return XCTFail() }
            plain(w); XCTAssertTrue(w.contains("Type the password"), w)
            p.givePassword("  "); XCTAssertEqual(p.health, .silent(w), "nothing typed: nothing happens")
            p.givePassword("wrong"); await settle(p); XCTAssertTrue(p.wantsPassword); XCTAssertTrue(p.refusedPassword)
            p.givePassword("right"); await settle(p)
            XCTAssertEqual(p.health, .answers); XCTAssertFalse(p.wantsPassword); XCTAssertFalse(p.refusedPassword)
            if keep { XCTAssertEqual(kept.word, "right"); XCTAssertEqual(l.active.token, "") } else { XCTAssertEqual(l.active.token, "right") }
        }
    }

    func testAnAppWithoutRoundhouseSaysNothingAboutIt() {
        let p = page(keep: false).0
        let h = AccountsHost(withoutRoundhouse: p.host.answers, profiles: p.host.profiles, macConfig: p.host.macConfig, deviceTrouble: { nil }, serves: { _ in "" })
        XCTAssertTrue(h.simple); XCTAssertNil(h.roundhouse); XCTAssertNil(h.link); XCTAssertFalse(p.host.simple)
    }
}

private final class Nothing: BridgeProfileStore { func load() -> BridgeProfileList? { nil }; func save(_ l: BridgeProfileList) {} }

/// A Mac that answers only to "right".
private final class Locked: ChatTransport, @unchecked Sendable {
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let ok = req.value(forHTTPHeaderField: "Authorization") == "Bearer right"
        return (ok ? 200 : 401, AsyncThrowingStream { $0.yield(ok ? #"{"data":[{"id":"claude-code-sonnet"}]}"# : "{}"); $0.finish() })
    }
}
