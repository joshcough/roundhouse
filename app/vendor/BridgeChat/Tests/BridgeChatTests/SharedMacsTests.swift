import XCTest
import Accounts
@testable import BridgeChat

/// The Macs of two apps on one shared place (memory only: no keychain is touched).
@MainActor
final class SharedMacsTests: XCTestCase {
    private var shared: Racing!
    private var suites: [String] = []
    private var clock = Date(timeIntervalSince1970: 1_800_000_000)

    override func setUp() { shared = Racing(); suites = [] }
    override func tearDown() { for s in suites { UserDefaults().removePersistentDomain(forName: s) } }

    /// One app: its own settings, profile list and pairing. `launch()` starts it (again).
    @MainActor private final class App {
        let name: String, defaults: UserDefaults, list = ListStore(), pairing = PairStore()
        let store: AccountsStore, clock: () -> Date
        var withPairing = false, builtIn = false
        /// The Mac each pairing reaches, as its bridge says it; one that is not here does not answer.
        var bridges: [String: String] = [:]
        var profiles: BridgeProfiles!, macs: SharedMacs!, accounts: Accounts!
        var reloads = 0, forgotten: [String] = []
        init(_ name: String, _ suite: String, _ store: AccountsStore, _ clock: @escaping () -> Date) {
            self.name = name; defaults = UserDefaults(suiteName: suite)!; self.store = store; self.clock = clock
        }
        @discardableResult func launch() -> App {
            profiles = BridgeProfiles(store: list, defaults: defaults, link: PhoneLink(store: pairing))
            accounts = Accounts(store: store, words: AppWords(app: name, suite: "Test"), defaults: defaults)
            macs = SharedMacs(accounts: accounts, profiles: profiles, builtInMac: builtIn, withPairing: withPairing, now: clock, whichMac: { [weak self] in self?.bridges[$0.pairing?.channel.pid ?? ""] })
            macs.onLiveChanged = { [unowned self] in reloads += 1 }
            macs.onForgotten = { [unowned self] in forgotten.append($0.name) }
            macs.start()
            return self
        }
        func mac(_ url: String) -> BridgeProfile? { profiles.profiles.first { $0.url == url } }
        var urls: [String] { profiles.profiles.map(\.url).filter { !$0.isEmpty }.sorted() }
    }
    private func app(_ name: String) -> App {
        let s = "shared-macs-\(UUID().uuidString)"; suites.append(s)
        return App(name, s, shared, { [unowned self] in clock })
    }
    /// An app that already talks to a Mac.
    private func app(_ name: String, at url: String, token: String = "t") -> App {
        let a = app(name); a.defaults.set(url, forKey: "bridgeURL"); a.defaults.set(token, forKey: "bridgeToken"); return a
    }
    private func later() { clock.addTimeInterval(60) }
    private func records() throws -> MacSet { try shared.inner.read(.macs).map { try JSONDecoder().decode(MacSet.self, from: $0) } ?? MacSet() }
    private func stored(_ tag: UInt8) -> PhoneLink.Stored {
        PhoneLink.Stored(relay: "https://relay\(tag).test", channel: PhoneRelay.Channel(key: Data(repeating: tag, count: 32), toPhone: "p\(tag)", toBridge: "b\(tag)", pid: "pid\(tag)"),
                         code: "000\(tag)", deviceKey: Data([tag]), approveKey: Data([tag, tag]), pairedAt: Date(timeIntervalSince1970: 1))
    }
    /// Lets the joining a change asked for run.
    private func settle() async { for _ in 0..<20 { await Task.yield() }; try? await Task.sleep(nanoseconds: 20_000_000) }

    func testAMacOfOneAppIsLiveInANewOneWithNotificationsOff() throws {
        let one = app("One", at: "http://desk:8788").launch()
        let two = app("Two").launch()
        XCTAssertEqual(two.profiles.active.url, "http://desk:8788"); XCTAssertEqual(two.profiles.active.token, "t")
        XCTAssertEqual(two.defaults.string(forKey: "bridgeURL"), "http://desk:8788", "where the app reads the live one")
        XCTAssertFalse(two.profiles.active.push); XCTAssertTrue(one.profiles.active.push)
        XCTAssertNotEqual(two.profiles.active.id, one.profiles.active.id, "ids stay per app")
        XCTAssertEqual(two.reloads, 1); XCTAssertEqual(one.reloads, 0)
        let before = try records()
        one.macs.join(); two.macs.join(); two.launch()
        XCTAssertEqual(try records(), before, "nothing changed: nothing written")
        XCTAssertEqual(two.profiles.profiles.count, 2)
    }

    func testAnAddedMacReachesTheOtherAppAndLeavesItsLiveOneAlone() async throws {
        let one = app("One", at: "http://desk:8788").launch(), two = app("Two", at: "http://office:8788").launch()
        one.profiles.addDirect(name: "Studio", url: "http://studio:8788", token: "s")
        await settle()   // the change joins by itself
        two.macs.join()
        XCTAssertEqual(two.urls, ["http://desk:8788", "http://office:8788", "http://studio:8788"])
        XCTAssertEqual(two.profiles.active.url, "http://office:8788"); XCTAssertEqual(two.reloads, 0)
        XCTAssertEqual(two.mac("http://studio:8788")?.name, "Studio"); XCTAssertEqual(two.mac("http://studio:8788")?.push, false)
    }

    func testAnEditGoesToTheOtherAppAndTheLastOneWins() throws {
        let one = app("One", at: "http://desk:8788").launch(), two = app("Two").launch()
        later()
        one.profiles.update(one.profiles.activeID, name: nil, url: "http://desk2:8788", token: "new"); one.macs.join()
        two.macs.join()
        XCTAssertEqual(two.profiles.active.url, "http://desk2:8788"); XCTAssertEqual(two.defaults.string(forKey: "bridgeToken"), "new")
        XCTAssertEqual(two.reloads, 2)
        // both edit before either hears of the other: the later edit stays
        later(); two.profiles.update(two.profiles.activeID, name: nil, url: nil, token: "older"); two.macs.join()
        later(); one.profiles.update(one.profiles.activeID, name: nil, url: nil, token: "newest"); one.macs.join()
        two.macs.join()
        XCTAssertEqual([one, two].map(\.profiles.active.token), ["newest", "newest"])
        XCTAssertEqual(try records().macs.count, 1)
        // settings changed while no joining ran, found at the next start
        later(); two.defaults.set("typed", forKey: "bridgeToken"); two.launch(); one.macs.join()
        XCTAssertEqual(one.profiles.active.token, "typed")
    }

    func testAForgottenMacLeavesTheOtherAppButNotWhileItIsLive() async throws {
        let one = app("One", at: "http://desk:8788").launch()
        one.profiles.addDirect(name: "Studio", url: "http://studio:8788"); one.macs.join()
        let two = app("Two").launch(), three = app("Three").launch()
        two.profiles.switchTo(try XCTUnwrap(two.mac("http://desk:8788")).id)
        three.profiles.switchTo(try XCTUnwrap(three.mac("http://studio:8788")).id)
        later()
        one.profiles.remove(try XCTUnwrap(one.mac("http://desk:8788")).id)
        await settle()
        two.macs.join(); three.macs.join()
        XCTAssertEqual(three.urls, ["http://studio:8788"]); XCTAssertEqual(three.forgotten.count, 1)
        XCTAssertEqual(two.profiles.active.url, "http://desk:8788", "it talks to this one now"); XCTAssertEqual(two.forgotten, [])
        two.defaults.set("changed", forKey: "bridgeToken"); two.macs.join()
        XCTAssertEqual(try records().macs.map(\.address), ["http://studio:8788"], "an edit does not bring it back")
        two.launch()
        XCTAssertEqual(two.urls, ["http://studio:8788"]); XCTAssertEqual(two.profiles.active.url, "http://studio:8788")
        XCTAssertEqual(two.defaults.string(forKey: "bridgeURL"), "http://studio:8788"); XCTAssertEqual(two.forgotten.count, 1)
        XCTAssertEqual(try records().forgotten.count, 1)
    }

    func testTheOnlyMacForgottenElsewhereLeavesAnEmptyProfile() async throws {
        let one = app("One", at: "http://desk:8788").launch(), two = app("Two", at: "http://desk:8788").launch()
        one.profiles.addDirect(name: "Other", url: ""); one.profiles.remove(try XCTUnwrap(one.mac("http://desk:8788")).id)
        await settle()
        two.launch()
        XCTAssertEqual(two.urls, []); XCTAssertEqual(two.profiles.profiles.count, 1); XCTAssertNil(two.defaults.string(forKey: "bridgeURL"))
    }

    func testTwoTokensForOneMacStayUntilOneChanges() throws {
        let one = app("One", at: "http://desk:8788", token: "a").launch(), two = app("Two", at: "HTTP://desk:8788/", token: "b").launch()
        one.macs.join(); two.macs.join(); two.launch()
        XCTAssertEqual([one, two].map(\.profiles.active.token), ["a", "b"], "nobody knows which is newer: both keep working")
        XCTAssertEqual(try records().macs.count, 1); XCTAssertEqual(two.profiles.profiles.count, 1)
        later(); two.profiles.update(two.profiles.activeID, name: nil, url: nil, token: "c"); two.macs.join(); one.macs.join()
        XCTAssertEqual([one, two].map(\.profiles.active.token), ["c", "c"])
        // an app with no token takes the shared one; it never empties it
        let three = app("Three", at: "http://desk:8788", token: "").launch()
        XCTAssertEqual(three.profiles.active.token, "c"); XCTAssertEqual(try records().macs[0].token, Secret("c"))
    }

    func testAnAppWithoutPairingSharesNoneAndNeverAnEmptyMac() throws {
        XCTAssertTrue(SharedMacs.sharesRelayPairing, "proved on a device: an app that has no pairing says so itself")
        let one = app("One"); one.pairing.saved = stored(1); one.defaults.set(true, forKey: "boardViaRelay"); one.launch()
        XCTAssertEqual(try records().macs, [], "through the relay only")
        let two = app("Two", at: "http://desk:8788"); two.pairing.saved = stored(2); two.launch()
        XCTAssertEqual(try records().macs.map(\.address), ["http://desk:8788"]); XCTAssertNil(try records().macs[0].pairing)
        one.macs.join()
        XCTAssertEqual(one.urls, ["http://desk:8788"]); XCTAssertEqual(one.profiles.active.pairing, stored(1), "its own Mac stays the live one")
        XCTAssertNil(one.mac("http://desk:8788")?.pairing)
        let built = app("Built"); built.builtIn = true; built.launch()
        XCTAssertEqual(built.profiles.active.url, "", "an app with a Mac built in never leaves it by itself")
    }

    func testWithTheSwitchOnTheNewestPairingIsEveryApps() throws {
        let one = app("One"), two = app("Two")
        for a in [one, two] { a.withPairing = true }
        one.pairing.saved = stored(1); one.defaults.set(true, forKey: "boardViaRelay"); one.launch(); two.launch()
        XCTAssertEqual(two.profiles.active.pairing, stored(1)); XCTAssertEqual(two.pairing.saved, stored(1)); XCTAssertEqual(two.profiles.active.mode, .auto, "nobody chose"); XCTAssertEqual(RoadMode.taken(defaults: two.defaults), .relay, "it has no address")
        later(); try two.profiles.link.adopt(stored(2)); two.macs.join(); one.macs.join()
        XCTAssertEqual(one.pairing.saved, stored(2)); XCTAssertEqual(one.profiles.profiles.count, 1)
    }

    /// Every case that was simple while pairings stayed home.
    func testPairingsMeetWithoutCostingAnyAppItsWayToTheMac() async throws {
        // both paired by themselves with the same Mac: each keeps its own until the next scan, which is everybody's
        let one = app("One", at: "http://desk:8788"), two = app("Two", at: "http://desk:8788")
        for (a, tag) in [(one, UInt8(1)), (two, 2)] { a.withPairing = true; a.pairing.saved = stored(tag); a.launch() }
        one.macs.join(); two.macs.join(); two.launch()
        XCTAssertEqual([one, two].map(\.pairing.saved), [stored(1), stored(2)]); XCTAssertEqual(try records().macs.count, 1)
        later(); try two.profiles.link.adopt(stored(3))
        await settle()   // a scan goes out by itself
        one.macs.join()
        XCTAssertEqual(one.pairing.saved, stored(3)); XCTAssertEqual(one.reloads, 1)

        // "Forget this Mac" in the pairing sheet: the address stays, the pairing goes for all, and nobody brings it back
        later(); one.profiles.link.forget()
        await settle()
        two.macs.join(); one.macs.join(); two.macs.join()
        XCTAssertNil(two.pairing.saved); XCTAssertEqual(two.profiles.active.url, "http://desk:8788"); XCTAssertNil(try records().macs[0].pairing)
    }

    func testAPairingFromBeforeTheyWereSharedGoesOutAndAnAppWithoutPairingLeavesItAlone() throws {
        let one = app("One", at: "http://desk:8788"); one.pairing.saved = stored(1); one.launch()   // the version before: the record has none
        XCTAssertNil(try records().macs[0].pairing)
        let shop = app("Shop").launch()
        later(); shop.profiles.update(shop.profiles.activeID, name: nil, url: "http://desk2:8788", token: nil); shop.macs.join()   // and it changed meanwhile
        later(); one.withPairing = true; one.launch()
        XCTAssertEqual(one.pairing.saved, stored(1), "the update costs nobody the pairing"); XCTAssertEqual(one.profiles.active.url, "http://desk2:8788")
        XCTAssertNotNil(try records().macs[0].pairing)
        later(); shop.profiles.update(shop.profiles.activeID, name: nil, url: nil, token: "n"); shop.macs.join(); one.macs.join()
        XCTAssertNil(shop.profiles.active.pairing); XCTAssertEqual(one.pairing.saved, stored(1)); XCTAssertEqual(one.profiles.active.token, "n")
        let two = app("Two"); two.withPairing = true; two.launch()
        XCTAssertEqual(two.pairing.saved, stored(1))
    }

    func testAnotherAppWritingInBetweenLosesNothing() throws {
        let one = app("One", at: "http://desk:8788").launch(), two = app("Two", at: "http://office:8788").launch()
        later()
        one.profiles.update(one.profiles.activeID, name: "Den", url: nil, token: "x")
        two.profiles.addDirect(name: "Studio", url: "http://studio:8788")
        shared.onRead = { [unowned self] in shared.onRead = nil; MainActor.assumeIsolated { two.macs.join() } }
        one.macs.join()
        XCTAssertEqual(Set(try records().macs.map(\.address)), ["http://desk:8788", "http://office:8788", "http://studio:8788"])
        XCTAssertEqual(try records().macs.first { $0.address == "http://desk:8788" }?.name, "Den")
        XCTAssertEqual(one.urls.count, 3)
    }

    func testWhatCouldNotBeWrittenGoesOutLater() throws {
        let one = app("One", at: "http://desk:8788").launch(), two = app("Two").launch()
        shared.locked = true
        later(); one.profiles.update(one.profiles.activeID, name: nil, url: nil, token: "offline"); one.macs.join()
        shared.locked = false
        one.macs.join(); two.macs.join()
        XCTAssertEqual(two.profiles.active.token, "offline")
    }

    func testWithTheSwitchOffNothingMovesAndNoSecretIsInTheSettings() async throws {
        let one = app("One", at: "http://desk:8788", token: "hush-1").launch(), two = app("Two", at: "http://office:8788", token: "hush-2").launch()
        one.macs.join()
        let book = try XCTUnwrap(one.defaults.data(forKey: SharedMacs.bookKey)), text = String(decoding: book, as: UTF8.self)
        XCTAssertFalse(text.contains("hush") || text.contains("desk") || text.contains("office"))
        two.accounts.setUse(.macs, false)
        let before = try records()
        let studio = two.profiles.addDirect(name: "Studio", url: "http://studio:8788")
        two.profiles.switchTo(two.profiles.profiles[0].id); two.profiles.remove(studio.id)
        await settle()
        XCTAssertEqual(try records(), before)
    }

    // MARK: one Mac, scanned in two apps (to-do #3434)

    /// Two apps that each scanned the code of one Mac with no address.
    private func scannedTwice() -> (App, App) {
        let one = app("One"), two = app("Two")
        for (a, tag) in [(one, UInt8(1)), (two, 2)] {
            a.withPairing = true; a.pairing.saved = stored(tag); a.defaults.set(true, forKey: "boardViaRelay")
            a.bridges = ["pid1": "the-same-bridge-id", "pid2": "the-same-bridge-id", "pid9": "another-bridge-id-"]
        }
        return (one, two)
    }

    func testOneRelayOnlyMacScannedInTwoAppsIsOneEntry() async throws {
        let (one, two) = scannedTwice()
        one.launch(); await settle(); two.launch(); await settle()
        one.macs.join(); await settle(); two.macs.join(); await settle()
        XCTAssertEqual(try records().macs.count, 1)
        XCTAssertEqual([one, two].map(\.profiles.profiles.count), [1, 1])
        XCTAssertEqual([one, two].map(\.pairing.saved), [stored(1), stored(2)], "each keeps the pairing it scanned")
        XCTAssertEqual(one.forgotten + two.forgotten, [], "the Mac is not told to drop this device")
        XCTAssertEqual(try records().forgotten.count, 0)
        let before = try records()
        one.launch(); two.launch(); await settle()
        XCTAssertEqual(try records(), before, "and it stays so")
        // a new app gets it once; a later scan is everybody's
        let three = app("Three"); three.withPairing = true; three.bridges = one.bridges; three.launch(); await settle()
        XCTAssertEqual(three.profiles.profiles.filter { $0.pairing != nil }.count, 1)
        later(); two.bridges["pid3"] = "the-same-bridge-id"; try two.profiles.link.adopt(stored(3)); await settle()
        one.macs.join(); three.macs.join()
        XCTAssertEqual([one, three].map(\.pairing.saved), [stored(3), stored(3)])
    }

    func testTwoEntriesFromBeforeTheMacSaidWhichOneItIsBecomeOne() async throws {
        let (one, two) = scannedTwice()
        let ids = one.bridges
        one.bridges = [:]; two.bridges = [:]   // an older bridge: it does not say
        one.launch(); two.launch(); one.macs.join(); await settle()
        XCTAssertEqual([one, two].map(\.profiles.profiles.count), [2, 2]); XCTAssertEqual(try records().macs.count, 2)
        one.bridges = ids; two.bridges = ids
        one.launch(); await settle(); two.launch(); await settle(); one.macs.join()
        XCTAssertEqual([one, two].map(\.profiles.profiles.count), [1, 1]); XCTAssertEqual(try records().macs.count, 1)
        XCTAssertEqual([one, two].map(\.pairing.saved), [stored(1), stored(2)])
    }

    func testTheEntryInUseAndTwoRealMacsStay() async throws {
        let (one, two) = scannedTwice()
        let ids = one.bridges
        one.bridges = [:]; two.bridges = [:]
        one.launch(); two.launch(); one.macs.join(); await settle()
        // he uses the entry that came from the other app: it stays while he does, and so does the one made here
        let own = one.profiles.activeID, came = try XCTUnwrap(one.profiles.profiles.first { $0.id != own })
        one.profiles.switchTo(came.id)
        one.bridges = ids; one.launch(); await settle()
        XCTAssertEqual(Set(one.profiles.profiles.map(\.id)), [own, came.id])
        one.profiles.switchTo(own); await settle()
        XCTAssertEqual(one.profiles.profiles.map(\.id), [own])
        // another bridge is another Mac
        let four = app("Four"); four.withPairing = true; four.bridges = ids; four.pairing.saved = stored(9); four.launch(); await settle()
        XCTAssertEqual(four.profiles.profiles.count, 2)
    }

    // MARK: the person's switch

    /// Nothing saved in this app is lost, whatever the switch does.
    func testTheSwitchNeverCostsThisAppAMac() async throws {
        for side in [SharedMacs.Side.shared, .mine] {
            shared = Racing()
            let one = app("One", at: "http://desk:8788", token: "mine"); one.withPairing = true; one.pairing.saved = stored(1); one.launch()
            one.profiles.addDirect(name: "Studio", url: "http://studio:8788", token: "s"); await settle()
            let two = app("Two").launch(), saved = one.list.saved
            one.macs.stopSharing()
            XCTAssertFalse(one.macs.isSharing); XCTAssertEqual(one.list.saved, saved, "off changes nothing here")
            // while it is off: the other app forgets one Mac and changes the other; a scan here is this app's alone
            let before = try records()
            later()
            one.profiles.switchTo(try XCTUnwrap(one.mac("http://desk:8788")).id); try one.profiles.link.adopt(stored(5)); await settle()
            XCTAssertEqual(try records(), before, "a scan while off does not replace the shared one")
            let studio = try XCTUnwrap(two.mac("http://studio:8788")), desk = try XCTUnwrap(two.mac("http://desk:8788"))
            two.profiles.switchTo(desk.id); two.profiles.remove(studio.id); await settle()
            two.profiles.update(desk.id, name: nil, url: nil, token: "theirs"); two.macs.join()
            one.launch(); await settle()
            XCTAssertEqual(one.urls, ["http://desk:8788", "http://studio:8788"]); XCTAssertEqual(one.pairing.saved, stored(5)); XCTAssertEqual(one.profiles.active.token, "mine")
            XCTAssertEqual(one.macs.differences(), [one.profiles.active.name])

            later(); one.macs.startSharing(side); two.macs.join(); await settle()
            XCTAssertEqual(one.urls, ["http://desk:8788", "http://studio:8788"], "every Mac is still here")
            XCTAssertEqual(two.urls, one.urls, "and in the other app")
            let token = side == .mine ? "mine" : "theirs"
            XCTAssertEqual([one, two].map { $0.mac("http://desk:8788")?.token }, [token, token])
            XCTAssertEqual(one.pairing.saved, side == .mine ? stored(5) : stored(1))
            XCTAssertEqual(one.macs.differences(), [])
            one.launch(); two.launch(); one.macs.join()
            XCTAssertEqual(one.urls.count, 2); XCTAssertEqual(two.urls.count, 2)
        }
    }

    /// The other side's setup never takes a way to the Mac that only this app has.
    func testTheirSetupLeavesWhatTheyDoNotHave() async throws {
        let one = app("One", at: "http://desk:8788", token: "t"); one.withPairing = true; one.pairing.saved = stored(1)
        one.launch(); one.macs.stopSharing()
        try shared.inner.write(.macs, JSONEncoder().encode(MacSet(macs: [MacRecord(name: "Desk", address: "http://desk:8788", token: Secret(""))])))
        one.macs.startSharing(.shared); await settle()
        XCTAssertEqual(one.profiles.active.url, "http://desk:8788"); XCTAssertEqual(one.profiles.active.token, "t"); XCTAssertEqual(one.pairing.saved, stored(1))
        XCTAssertEqual(try records().macs.count, 1)
    }

    func testADemoIsNeverShared() async throws {
        let one = app("One", at: "http://desk:8788").launch()
        one.macs.isPrivate = { $0.name == "Demo" }
        one.profiles.addDirect(name: "Demo", url: "http://127.0.0.1:9"); await settle()
        XCTAssertEqual(try records().macs.map(\.address), ["http://desk:8788"]); XCTAssertEqual(one.profiles.active.name, "Demo")
    }

    func testTheBridgesIdIsReadFromItsStatus() {
        XCTAssertEqual(SharedMacs.bridgeID(status: Data(#"{"bridge":"abcdefghijklmnopqrstuv"}"#.utf8)), "abcdefghijklmnopqrstuv")
        for s in ["{}", #"{"bridge":""}"#, #"{"bridge":7}"#, "no"] { XCTAssertNil(SharedMacs.bridgeID(status: Data(s.utf8))) }
    }

    /// To-do #3588: iOS started the app while the device was locked. Its own list reads as nothing known, not as "no Macs".
    func testALockedStartJoinsNothingAndTheUnlockDoes() async throws {
        let one = app("One", at: "http://desk:8788").launch(), two = app("Two", at: "http://office:8788").launch()
        one.profiles.addDirect(name: "Studio", url: "http://studio:8788", token: "s"); await settle(); two.macs.join(); one.macs.join()
        let list = one.list.saved, before = try records(), book = one.defaults.data(forKey: SharedMacs.bookKey)
        one.list.locked = true
        one.launch(); one.macs.join(); await settle()
        XCTAssertEqual(one.list.saved, list); XCTAssertEqual(try records(), before); XCTAssertEqual(one.defaults.data(forKey: SharedMacs.bookKey), book)
        later(); two.profiles.remove(try XCTUnwrap(two.mac("http://studio:8788")).id); await settle()
        one.list.locked = false; one.profiles.readAgain(); await settle()
        XCTAssertEqual(one.urls, ["http://desk:8788", "http://office:8788"], "joined at the unlock, with what happened meanwhile")
        XCTAssertEqual(try records().macs.count, 2)
    }

    func testAnAppWithoutSharingIsAsBefore() {
        let a = app("Alone", at: "http://desk:8788"), p = BridgeProfiles(store: a.list, defaults: a.defaults, link: PhoneLink(store: a.pairing))
        p.addDirect(name: "Studio", url: "http://studio:8788"); p.remove(p.profiles[0].id)
        XCTAssertEqual(p.profiles.map(\.url), ["http://studio:8788"]); XCTAssertNil(p.onEdit); XCTAssertNil(a.defaults.data(forKey: SharedMacs.bookKey))
    }
}

private final class ListStore: BridgeProfileStore {
    var saved: BridgeProfileList?
    var locked = false
    func load() throws -> BridgeProfileList? { if locked { throw AccountsError.locked }; return saved }
    func save(_ l: BridgeProfileList) throws { saved = l }
}
private final class PairStore: PhoneLinkStore {
    var saved: PhoneLink.Stored?
    func load() -> PhoneLink.Stored? { saved }
    func save(_ s: PhoneLink.Stored) throws { saved = s }
    func clear() { saved = nil }
}
/// The shared place. `onRead` runs after a read of the Macs, as another app writing at that moment does.
private final class Racing: AccountsStore, @unchecked Sendable {
    let inner = MemoryAccountsStore()
    var onRead: (() -> Void)?
    var locked = false
    func read(_ s: AccountSlot) throws -> Data? {
        if locked { throw AccountsError.locked }
        let d = try inner.read(s); if s == .macs { onRead?() }; return d
    }
    func write(_ s: AccountSlot, _ d: Data) throws { if locked { throw AccountsError.locked }; try inner.write(s, d) }
    func remove(_ s: AccountSlot) throws { try inner.remove(s) }
}
