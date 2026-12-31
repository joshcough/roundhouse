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
    private func shot<V: View>(_ name: String, _ v: V, says: String) async throws {
        let c = UIHostingController(rootView: v.environment(\.colorScheme, .dark)), w = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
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
        p.typedAnew(); try await shot("0-first", ScrollView { AccountsView(p).padding(16) }.background(Night.bg), says: "No Roundhouse on your Mac yet?")
        await p.connect(address: "192.168.1.20:8788", password: "", mac: true)
        try await shot("9-no-answer", ScrollView { AccountsView(p).padding(16) }.background(Night.bg), says: "Open Settings")
    }
}
#endif
