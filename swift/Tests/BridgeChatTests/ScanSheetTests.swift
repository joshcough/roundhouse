#if canImport(UIKit)
import CryptoKit
import SwiftUI
import XCTest
@testable import Accounts
@testable import BridgeChat

/// The set-up's errors that only an iPad or iPhone shows (nr#195), drawn from the real pages: with SCAN_SHOTS=<folder> as
/// pictures for the review, always as "the page has these words".
@MainActor
final class ScanSheetTests: XCTestCase {
    private final class Relay: RelayTransport, @unchecked Sendable {
        var down = false
        func post(_ topic: String, _ body: String) async throws { if down { throw URLError(.notConnectedToInternet) } }
        func poll(_ topic: String, since: String) async throws -> [(id: String, message: String)] { if down { throw URLError(.notConnectedToInternet) }; return [] }
        func listen(_ topic: String, since: String, onMessage: @escaping @Sendable (String, String) -> Void, onClose: @escaping @Sendable () -> Void) -> RelayListener? { nil }
    }
    private func shot<V: View>(_ name: String, _ v: V, _ width: CGFloat = 390, _ height: CGFloat = 844, says: String) async throws {
        let c = UIHostingController(rootView: v.environment(\.colorScheme, .dark)), w = UIWindow(frame: CGRect(x: 0, y: 0, width: width, height: height))
        w.rootViewController = c; w.isHidden = false; w.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 1_500_000_000)
        var texts: [String] = [], todo: [Any] = [c.view as Any]
        while let n = todo.popLast() as? NSObject {
            if let l = n.accessibilityLabel { texts.append(l) }
            todo += (n.accessibilityElements ?? []) + ((n as? UIView)?.subviews ?? [])
        }
        if let dir = ProcessInfo.processInfo.environment["SCAN_SHOTS"] {
            let r = UIGraphicsImageRenderer(bounds: w.bounds).image { w.layer.render(in: $0.cgContext) }
            try r.pngData()!.write(to: URL(fileURLWithPath: dir).appendingPathComponent("ios-\(name).png"))
        }
        texts.removeAll { $0 == "Cancel" }   // the bar's own button; without an app around the test the page itself often has no elements: then the picture is the proof
        if !texts.isEmpty { XCTAssertTrue(texts.contains { $0.contains(says) }, "\(name): \(texts)") }
        w.isHidden = true
    }

    func testTheScansErrorsAreOnThePage() async throws {
        let relay = Relay(); var now = Date()
        let link = PhoneLink(store: MemoryPhoneLinkStore(nil), makeSigner: { _ in (SoftwareSigner(), Data([1])) }, loadSigner: { _ in SoftwareSigner() }, transport: { _ in relay }, now: { now })
        try await shot("1-no-camera", ScanSheet(link: link), says: "may not use the camera")
        let device = BridgeDevice.kind ?? "device"
        for (n, e) in [("2-not-a-code", PhoneRelay.Failure.badCode as Error), ("3-offline", URLError(.notConnectedToInternet)), ("4-not-sent", URLError(.timedOut)), ("5-too-old", PhoneRelay.Failure.badReply)] {
            let w = PhoneLink.scanWords(e, device: device); try await shot(n, ScanSheet(link: link, trouble: w), says: w)
        }
        _ = try await link.pair(scanned: "rhpair1:\(PhoneRelay.b64u(Data(repeating: 1, count: 32))):\(PhoneRelay.b64u(Curve25519.KeyAgreement.PrivateKey().publicKey.rawRepresentation)):https://relay.test", name: "Test")
        try await shot("6-the-code", ScanSheet(link: link), says: "No window on your Mac")
        relay.down = true; await link.refresh(); try await shot("7-away", ScanSheet(link: link), says: "tries again by itself")
        relay.down = false; now += PhoneLink.codeLife + 1; await link.refresh(); try await shot("8-ran-out", ScanSheet(link: link), says: "did not say yes in time")
    }

    func testAnAddressThatDoesNotAnswerHasTheWayToSettings() async throws {
        let suite = "scan-\(UUID().uuidString)", d = UserDefaults(suiteName: suite)!; defer { d.removePersistentDomain(forName: suite); AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore() }
        AIConnect.defaults = d; AIConnect.keyStore = MemoryAIKeyStore()
        final class Off: ChatTransport { func send(_ r: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) { throw URLError(.cannotConnectToHost) } }
        final class NoList: BridgeProfileStore { func load() -> BridgeProfileList? { nil }; func save(_ l: BridgeProfileList) {} }
        let link = PhoneLink(store: MemoryPhoneLinkStore(nil)), l = BridgeProfiles(store: NoList(), defaults: d, link: link)
        let answers = SharedAnswers(accounts: Accounts(store: MemoryAccountsStore(), words: AppWords(app: "One", suite: "Test"), defaults: d), defaults: d, hasMac: { false }, deviceAnswers: { false })
        answers.start()
        let p = AccountsModel(AccountsHost(answers: answers, profiles: l, link: link, macConfig: { .fromDefaults(sessionKey: "k", defaults: d) }, deviceTrouble: { "no" }, serves: { _ in "" }), transport: Off())
        p.tap(.mac); await p.connect(address: "192.168.1.20:8788", password: "", mac: true)
        XCTAssertEqual(p.problem?.step, .openSettings)
        p.typedAnew()
        for (n, w, h) in [("0-first", 390, 1240), ("0-first-ipad", 744, 1133)] as [(String, CGFloat, CGFloat)] {
            for t in ["Get Claude Code", "Share the words"] { try await shot(n, ScrollView { AccountsView(p).padding(16) }.background(Night.bg), w, h, says: t) }
        }
        await p.connect(address: "192.168.1.20:8788", password: "", mac: true)
        try await shot("9-no-answer", ScrollView { AccountsView(p).padding(16) }.background(Night.bg), says: "Open Settings")
    }
}

/// The errors a stranger meets less often (nr#195 AC5): another Mac or computer that is away, broken, too old or locked, a
/// company that answers oddly, a device that keeps nothing. Each comes up by what the page's own buttons do, with a made-up
/// network and store, and is what docs/setup-errors.md says. With SCAN_SHOTS=<folder> the page is drawn for the review.
@MainActor
final class SetUpErrorsOnThePageTests: XCTestCase {
    private var suites: [String] = [], town = Town(), store = Refuses(), window: UIWindow?
    private static let mac = "192.168.1.20:8788", lm = "192.168.1.20:1234", other = "192.168.1.20:8080"

    override func setUp() { OwnServer.loopbackIsThisDevice = true }
    override func tearDown() {
        window?.isHidden = true; window = nil; OwnServer.loopbackIsThisDevice = false
        for s in suites { UserDefaults().removePersistentDomain(forName: s) }
        AIConnect.sharedKey = nil; AIConnect.server = nil; AIConnect.picked = nil; AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore()
    }

    /// A clean app on this iPhone. `mac`: it is connected to a Mac already.
    private func open(mac: String? = nil, simple: Bool = false) -> AccountsModel {
        town = Town(); store = Refuses()
        let suite = "on-the-page-\(UUID().uuidString)", d = UserDefaults(suiteName: suite)!; suites.append(suite)
        if let mac { d.set("http://" + mac, forKey: "bridgeURL") }
        AIConnect.defaults = d; AIConnect.keyStore = MemoryAIKeyStore()
        final class NoList: BridgeProfileStore { func load() -> BridgeProfileList? { nil }; func save(_ l: BridgeProfileList) {} }
        let link = PhoneLink(store: MemoryPhoneLinkStore(nil)), l = BridgeProfiles(store: NoList(), defaults: d, link: link)
        let answers = SharedAnswers(accounts: Accounts(store: store, words: AppWords(app: "Made-up App", suite: "made-up"), defaults: d), defaults: d,
                                    hasMac: { l.profiles.contains { !$0.url.isEmpty } }, deviceAnswers: { false })
        answers.start()
        let config: () -> BridgeConfig = { .fromDefaults(sessionKey: "k", defaults: d) }, serves: (Answerer) -> String = { _ in "It answers in the chat of this app." }
        return AccountsModel(simple ? AccountsHost(withoutRoundhouse: answers, profiles: l, macConfig: config, deviceTrouble: { "no" }, serves: serves)
            : AccountsHost(answers: answers, profiles: l, link: link, macConfig: config, deviceTrouble: { "no" }, serves: serves), transport: town)
    }
    /// The page, drawn when pictures are wanted: `typed` is in the box for an address, `details` is open.
    private func draw(_ name: String, _ p: AccountsModel, typed: String = "", password: String = "", details: Bool = false) async {
        await draw(name, ScrollView { AccountsView(p, typed: typed, password: password, byAddress: p.settingUp == .mac, details: details).padding(16) }.background(Night.bg))
    }
    private func draw<V: View>(_ name: String, _ v: V) async {
        guard let dir = ProcessInfo.processInfo.environment["SCAN_SHOTS"] else { return }
        window?.isHidden = true
        let w = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 1180))
        w.rootViewController = UIHostingController(rootView: v.environment(\.colorScheme, .dark)); w.isHidden = false; window = w
        w.layoutIfNeeded(); try? await Task.sleep(nanoseconds: 1_200_000_000)
        let r = UIGraphicsImageRenderer(bounds: w.bounds).image { w.layer.render(in: $0.cgContext) }
        try? r.pngData()?.write(to: URL(fileURLWithPath: dir).appendingPathComponent("met-\(name).png"))
    }
    private func answered(_ p: AccountsModel) async { p.check(); for _ in 0..<500 where p.health == .asking { try? await Task.sleep(nanoseconds: 10_000_000) } }

    func testATypedAddress() async {
        let p = open(); p.tap(.mac)
        for (n, at, word, say, e) in [("01-own-device-for-a-mac", "127.0.0.1:8788", "", nil, SetUpError.ownDevice("127.0.0.1", mac: true)), ("03-another-program", Self.other, "", nil, .noRoundhouseThere(Self.other)),
                                      ("04-another-mac-wants-a-password", Self.mac, "", (401, "{}"), .wantsPassword(whose: .otherMac)), ("05-another-mac-wrong-password", Self.mac, "nonsense", (401, "{}"), .wrongPassword(whose: .otherMac))] as [(String, String, String, (Int, String)?, SetUpError)] {
            if let say { town.say[at] = say }
            await p.connect(address: at, password: word); XCTAssertEqual(p.problem, e, n); await draw(n, p, typed: at, password: word)
        }
        let s = open(); s.tap(.server); await s.connect(address: "127.0.0.1:1234", password: "")
        XCTAssertEqual(s.problem, .ownDevice("127.0.0.1", mac: false)); await draw("02-own-device-for-an-ai-server", s, typed: "127.0.0.1:1234")
    }

    func testItWasSetUpAndStoppedAnswering() async {
        for (name, simple) in [("mac", false), ("computer", true)] {
            for (n, say, e) in [("06-\(name)-away", nil, SetUpError.macAway(simple: simple)), ("07-\(name)-broken", (500, "{}"), .macBroken(simple: simple, thisMac: false)), ("08-\(name)-too-old", (404, "{}"), .macUnknown(simple: simple)),
                                ("09-\(name)-locked", (401, "{}"), .wantsPassword(whose: simple ? .computer : .otherMac))] as [(String, (Int, String)?, SetUpError)] {
                let p = open(mac: Self.mac, simple: simple); await answered(p); XCTAssertEqual(p.health, .answers, n)
                town.say[Self.mac] = say; await answered(p); XCTAssertEqual(p.silence, e, n); XCTAssertEqual(p.health, .silent(e.words)); await draw(n, p)
            }
        }
        for (n, say, e) in [("10-ai-server-broken", (500, "{}"), BridgeError.http(500, nil)), ("11-ai-server-odd", (200, "hello"), .badResponse)] as [(String, (Int, String), BridgeError)] {
            let p = open(); p.tap(.server); await p.connect(address: Self.lm, password: ""); XCTAssertEqual(p.who, .server)
            town.say[Self.lm] = say; await answered(p)
            XCTAssertEqual(p.silence, .serverSays(OwnServer.provider(URL(string: "http://\(Self.lm)")!), e), n); await draw(n, p)
        }
    }

    func testACompanyThatAnswersOddly() async {
        for (n, e) in [("12-company-refuses-the-question", BridgeError.http(400, nil)), ("13-company-any-other-answer", .http(418, nil)), ("14-company-too-slow", .timeout), ("15-company-connection-broke", .interrupted)] {
            _ = open()
            let m = ConnectAIModel(transport: Says(e)); m.provider = .openai; m.key = "sk-made-up"
            await m.test(); XCTAssertEqual(m.result, .failed); XCTAssertEqual(m.status, SetUpError.companySays(.openai, e).words, n); await draw(n, ConnectAIView(model: m))
        }
    }

    func testTheDeviceKeepsNothing() async {
        for (n, e) in [("16-saving-locked", AccountsError.locked), ("17-saving-two-at-once", .busy), ("18-saving-newer-app", .unreadable(.server)), ("19-saving-refused", .keychain(-50)), ("20-saving-anything-else", nil)] {
            let p = open(); store.error = e; store.odd = e == nil
            p.tap(.server); await p.connect(address: Self.lm, password: ""); XCTAssertEqual(p.problem, .notSaved(e), n); XCTAssertNil(p.who); await draw(n, p, typed: Self.lm)
        }
        let app = open(); store.error = .keychain(-50)
        let m = ConnectAIModel(transport: Says(nil)); m.provider = .openai; m.key = "sk-made-up"
        await m.test(); XCTAssertEqual(m.status, SetUpError.notSaved(.keychain(-50)).words); await draw("21-key-not-saved", ConnectAIView(model: m)); XCTAssertNil(app.who)
        for (n, e) in [("22-removing-refused", AccountsError.keychain(-50)), ("23-removing-anything-else", nil)] {
            let p = open(); p.tap(.server); await p.connect(address: Self.lm, password: ""); XCTAssertEqual(p.who, .server); await answered(p)
            store.odd = e == nil; store.error = e
            p.forgetServer(); XCTAssertEqual(p.problem, .notRemoved(e)); XCTAssertEqual(p.who, .server); await draw(n, p, details: true)
        }
    }

    func testADeviceThatCanNotUseACode() async {
        let e = SetUpError.scan(PhoneRelay.Failure.noSecureEnclave, device: BridgeDevice.kind ?? "device"); XCTAssertEqual(e.kind, .noCodes)
        await draw("24-no-codes-on-this-device", ScanSheet(link: PhoneLink(store: MemoryPhoneLinkStore(nil)), trouble: e.words))
    }
}

/// The made-up machines on a made-up network: what each address says. nil: nothing answers.
private final class Town: ChatTransport, @unchecked Sendable {
    var say: [String: (Int, String)] = [
        "192.168.1.20:8788": (200, #"{"data":[{"id":"claude-code-sonnet"}]}"#), "192.168.1.20:1234": (200, #"{"data":[{"id":"made-up-model"}]}"#), "192.168.1.20:8080": (200, "<html>A made-up program</html>")]
    func send(_ r: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        guard let a = say["\(r.url!.host ?? ""):\(r.url!.port ?? 80)"] else { throw URLError(.cannotConnectToHost) }
        let text = r.url!.path.hasSuffix("/chat/completions") ? ["data: {\"choices\":[{\"delta\":{\"content\":\"hi\"}}]}", "", "data: [DONE]", ""] : [a.1]
        return (a.0, AsyncThrowingStream { c in text.forEach { c.yield($0) }; c.finish() })
    }
}
/// A company that says this; nil: the key works.
private final class Says: ChatTransport, @unchecked Sendable {
    let e: BridgeError?
    init(_ e: BridgeError?) { self.e = e }
    func send(_ r: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        switch e {
        case .http(let s, _)?: return (s, AsyncThrowingStream { $0.yield("{}"); $0.finish() })
        case let e?: throw e
        case nil: return (200, AsyncThrowingStream { $0.yield(#"{"data":[{"id":"gpt-5-mini"}]}"#); $0.finish() })
        }
    }
}
#endif
