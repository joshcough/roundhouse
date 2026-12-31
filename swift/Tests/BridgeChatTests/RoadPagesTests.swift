#if canImport(UIKit)
import SwiftUI
import XCTest
@testable import Accounts
@testable import BridgeChat

/// The connection pages when the relay cannot be used (to-do #4034), with a made-up Mac; ROAD_SHOTS=<folder>: as pictures.
@MainActor
final class RoadPagesTests: XCTestCase {
    private final class Links: PhoneLinkStore {
        var saved: PhoneLink.Stored?, locked = false
        func load() throws -> PhoneLink.Stored? { if locked { throw AccountsError.locked }; return saved }
        func save(_ s: PhoneLink.Stored) throws { saved = s }
        func clear() { saved = nil }
    }
    private final class Lists: BridgeProfileStore { var saved: BridgeProfileList?; func load() -> BridgeProfileList? { saved }; func save(_ l: BridgeProfileList) { saved = l } }
    private final class Mac: ChatTransport, @unchecked Sendable {
        let there: Bool; init(_ there: Bool) { self.there = there }
        func send(_ r: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
            guard there else { throw URLError(.cannotConnectToHost) }
            return (200, AsyncThrowingStream { $0.yield(#"{"data":[{"id":"claude-code-sonnet"}]}"#); $0.finish() })
        }
    }
    enum Case: String, CaseIterable { case automatic = "1-automatic-on-the-relay", locked = "2-pairing-unreadable", unpaired = "3-pairing-gone", addressOnly = "4-address-only-away", atHome = "5-pairing-gone-at-home" }

    func testEveryCaseSaysItOnThePageWithItsOneButton() async throws {
        let shots = ProcessInfo.processInfo.environment["ROAD_SHOTS"]
        defer { AIConnect.defaults = .standard; AIConnect.keyStore = KeychainAIKeyStore() }
        for c in Case.allCases {
            let suite = "road-pages-\(UUID().uuidString)", d = UserDefaults(suiteName: suite)!; defer { d.removePersistentDomain(forName: suite) }
            AIConnect.defaults = d; AIConnect.keyStore = MemoryAIKeyStore()
            let links = Links(), lists = Lists()
            links.saved = PhoneLink.Stored(relay: "https://relay.example", channel: PhoneRelay.Channel(key: Data(repeating: 1, count: 32), toPhone: "p", toBridge: "b", pid: "pid"), code: "AB12-CD34", deviceKey: Data([1]), approveKey: Data([2]), pairedAt: Date(timeIntervalSince1970: 1))
            d.set("http://192.168.1.20:8788", forKey: "bridgeURL")
            var p = BridgeProfiles(store: lists, defaults: d, link: PhoneLink(store: links)); p.rename(p.activeID, to: "My Mac")
            switch c {
            case .automatic: p.setRoad(.auto)
            case .locked: links.locked = true; p = BridgeProfiles(store: lists, defaults: d, link: PhoneLink(store: links))
            case .unpaired, .atHome: p.link.forget(); p.capture()
            case .addressOnly: p.setRoad(.direct)
            }
            let want: RoadTrouble? = [.locked: .locked, .unpaired: .unpaired, .atHome: .unpaired, .addressOnly: .addressOnly][c]
            let answers = SharedAnswers(accounts: Accounts(store: MemoryAccountsStore(), words: AppWords(app: "One", suite: "Test"), defaults: d), defaults: d, hasMac: { true }, deviceAnswers: { false })
            answers.start(); try answers.choose(.mac)
            let m = AccountsModel(AccountsHost(answers: answers, profiles: p, link: p.link, macConfig: { .fromDefaults(sessionKey: "k", defaults: d) }, deviceTrouble: { "no" }, serves: { _ in "It answers in the chat of this app." }),
                                  transport: Mac(c != .unpaired && c != .addressOnly))
            m.check(); for _ in 0..<500 where m.health == .asking { try await Task.sleep(nanoseconds: 10_000_000) }
            XCTAssertEqual(m.roadSays, want, c.rawValue)
            if c == .unpaired { XCTAssertTrue(m.title.hasSuffix("is no longer paired with your Mac"), "it does not come back by itself: \(m.title)") }
            if c == .addressOnly { XCTAssertTrue(m.title.hasSuffix("right now"), m.title) }
            guard let shots else { continue }
            NativeRelay.shared.road.addressChanged()
            if c == .automatic { NativeRelay.shared.road.directFailed(.fromDefaults(sessionKey: "k", defaults: d)); try await Task.sleep(nanoseconds: 50_000_000) }
            for s in [ColorScheme.dark, .light] {
                let n = "\(c.rawValue)-\(s == .dark ? "dark" : "light")"
                try await draw("answers-" + n, ScrollView { AccountsView(m, typed: "", byAddress: false, details: true).padding(16) }.background(Night.bg), s, shots)
                try await draw("settings-" + n, ScrollView { BridgeConnectionView(profiles: p, link: p.link).padding(16) }.background(Color(uiColor: .systemBackground)), s, shots)
            }
        }
    }
    private func draw<V: View>(_ name: String, _ v: V, _ s: ColorScheme, _ dir: String) async throws {
        let w = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        w.overrideUserInterfaceStyle = s == .dark ? .dark : .light
        w.rootViewController = UIHostingController(rootView: v); w.isHidden = false; w.layoutIfNeeded()
        try await Task.sleep(nanoseconds: 900_000_000)
        let r = UIGraphicsImageRenderer(bounds: w.bounds).image { w.layer.render(in: $0.cgContext) }
        try r.pngData()!.write(to: URL(fileURLWithPath: dir).appendingPathComponent(name + ".png"))
        w.isHidden = true
    }
}
#endif
