import Accounts
import Foundation
import Observation

/// One app in the place all the apps of the team on one device share: the AI key, the Macs, the AI server on the person's
/// computer, and who answers. At every start the app's old private items are copied in once
/// (they are only read), and its list of Macs is joined with the shared one.
///
/// Nothing here runs when the build is not signed for the shared place, or in a test launch: the app is then as it was before.
/// Each app starts it from a file of its own, which hands in the app's names, its old places and how it reaches its Mac.
@MainActor @Observable
public final class AppAccounts {
    /// What the app hands in. A reader gives nil for "there is none" and throws when it cannot be read now.
    public struct Places {
        /// The app's own old sign-ins, by names that never change (`accountsMoved.1.<id>` in the settings).
        public var old: [OldPlace]
        /// Those the app reads from `accounts` alone: moved in, for this app only, also in a build with no shared place.
        public var oldWhenPrivate: [OldPlace] = []
        /// Throws while the app's list of Macs cannot be read; `profiles` is not called before this went well.
        public var macListReadable: @MainActor () throws -> Void
        /// Macs the app kept outside its list, put into it before the first joining.
        public var bringMacs: (@MainActor (BridgeProfiles) -> Void)?
        /// The shared Macs as this app's list may see them, when it keeps a Mac's password somewhere else. nil: as they are.
        public var macStore: (@MainActor (AccountsStore, BridgeProfiles) -> AccountsStore)?
        /// An app that only had its built-in Mac goes over to the one another app set up; false: it stays on its own.
        public var leavesBuiltInMac = true
        public init(old: [OldPlace] = [], macListReadable: @escaping @MainActor () throws -> Void, bringMacs: (@MainActor (BridgeProfiles) -> Void)? = nil) {
            self.old = old; self.macListReadable = macListReadable; self.bringMacs = bringMacs
        }
    }

    @ObservationIgnored public let accounts: Accounts
    @ObservationIgnored public let answers: SharedAnswers
    /// The Macs' joining; nil until the list could be read.
    @ObservationIgnored public private(set) var macs: SharedMacs?
    /// The live Mac's address or password came from another app.
    @ObservationIgnored public var onLiveMacChanged: (() -> Void)?
    /// The address this app asks its live Mac at, as its requests spell it.
    @ObservationIgnored public var macAddress: (() -> String)?
    /// A Mac left because it was forgotten in another app.
    @ObservationIgnored public var onForgotten: ((BridgeProfile) -> Void)?
    /// The one line at this app's first start with something another app set up; nil: nothing to say (any more).
    public private(set) var note: String?

    @ObservationIgnored private let store: AccountsStore
    @ObservationIgnored private var macAccounts: Accounts?
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let places: Places
    @ObservationIgnored private let profiles: () -> BridgeProfiles
    @ObservationIgnored private let withPairing: Bool
    @ObservationIgnored private let builtInMac: Bool
    @ObservationIgnored private let simple: Bool
    @ObservationIgnored private let meeting: Meeting
    @ObservationIgnored private let hasMac: () -> Bool
    @ObservationIgnored private var moved = false
    public static let noteKey = "accounts.noteSeen"

    /// While the app meets the shared choice for the first time, only a Mac that was set up here before counts as this app's own
    /// way: neither the one built into a dev build, nor one that has just come from another app, is a choice made here.
    private final class Meeting { var on = true, had: Bool? }

    /// `hasMac`: a Mac (or an address typed as one) is set up in this app. `builtInMac`: this build has an address of its own,
    /// which answers without being set up. `withPairing`: this app also reaches a Mac away from home, by the pairing (a store app
    /// does not, so it shares none and takes none); `simple`: its words for a computer are the store's. `deviceFirst`: the
    /// device's own AI answers while nobody was chosen (nil: in a store app).
    public init(store: AccountsStore, words: AppWords, defaults: UserDefaults, places: Places, builtInMac: Bool, withPairing: Bool, simple: Bool, deviceFirst: Bool? = nil,
                hasMac: @escaping () -> Bool, deviceAnswers: @escaping () -> Bool, profiles: @escaping () -> BridgeProfiles) {
        self.store = store; self.defaults = defaults; self.places = places; self.profiles = profiles; self.withPairing = withPairing; self.simple = simple; self.builtInMac = builtInMac
        let meeting = Meeting()
        self.hasMac = hasMac
        self.meeting = meeting
        accounts = Accounts(store: store, words: words, defaults: defaults)
        answers = SharedAnswers(accounts: accounts, defaults: defaults, hasMac: { meeting.on ? meeting.had ?? hasMac() : hasMac() || builtInMac },
                                deviceAnswers: deviceAnswers, deviceFirst: deviceFirst ?? simple)
    }

    /// Settings › AI in a launch with no shared place (a test): the same page, with nothing moved, joined or shared.
    public func startAlone() {
        meeting.on = false
        answers.keyMovedIn = false   // the app's own key is the one in use
        answers.start()
    }

    /// Once at launch, before the first window.
    public func start() {
        accounts.onHeard = { [weak self] in self?.heard() }
        bring()
        answers.keyMovedIn = moved
        answers.start()
        settle()
    }

    /// This app came to the front, or another app changed something (`accounts` has been read again already).
    public func heard() {
        bring()
        if let a = macAccounts, a.use(.macs) != accounts.use(.macs) { a.setUse(.macs, accounts.use(.macs)) }
        macs?.join()
        answers.keyMovedIn = moved
        answers.heard()   // after the Macs: a Mac that came or left changes who can answer
        settle()
    }

    /// The first meeting is over once the shared place could be read; from then on the built-in Mac counts.
    private func settle() {
        if meeting.on, accounts.state != .lockedForNow { meeting.on = false; answers.heard() }
        knowTheMac()
        lookForNote()
    }

    /// The chat says "offline" only of a Mac that has answered before. A shared one has, in the app that set it up: without this
    /// a Mac that is off at this app's first start gives a green dot and a chat that says nothing.
    private func knowTheMac() {
        guard macs != nil, answers.who == .mac, let address = macAddress?() else { return }
        let live = profiles().active
        guard !live.url.isEmpty || (withPairing && live.pairing != nil) else { return }   // the built-in one: as before
        if defaults.string(forKey: BridgeMonitor.bridgeSeenKey) != address { defaults.set(address, forKey: BridgeMonitor.bridgeSeenKey) }
    }

    /// What could not be done yet (the device was locked) is tried again the next time.
    private func bring() {
        if case .privateOnly = accounts.state { return bringPrivate() }
        if !moved {
            let r = accounts.moveIn(OldItems(places.old))
            moved = !r.lines.contains { $0.outcome == .notNow }
        }
        if case .privateOnly = accounts.state { return bringPrivate() }   // the first write can be what shows it
        guard macs == nil, accounts.state == .ready, (try? places.macListReadable()) != nil else { return }
        let list = profiles()
        guard list.readAgain() else { return }   // a start while locked shows a stand-in: nothing is brought into it or joined
        if meeting.on { meeting.had = hasMac() }
        places.bringMacs?(list)
        let a = places.macStore.map { Accounts(store: $0(store, list), words: accounts.words, defaults: defaults) } ?? accounts
        if a !== accounts { macAccounts = a }
        let m = SharedMacs(accounts: a, profiles: list, builtInMac: builtInMac && !places.leavesBuiltInMac, withPairing: withPairing)
        m.onLiveChanged = { [weak self] in self?.knowTheMac(); self?.onLiveMacChanged?() }
        m.onForgotten = { [weak self] in self?.onForgotten?($0) }
        macs = m
        m.start()
        accounts.onHeard = { [weak self] in self?.heard() }   // SharedMacs took it; `heard` joins too
    }

    private func bringPrivate() { if !places.oldWhenPrivate.isEmpty { accounts.moveIn(OldItems(places.oldWhenPrivate)) } }

    /// Who answers, for the row that leads to the page.
    public var whoWords: String {
        switch answers.who {
        case .mac: return simple ? "Your computer" : "Your Mac"
        case .server: return "Your computer"
        case .device: return "This \(AccountsModel.device)"
        case .key: return AIConnect.saved?.knownAs ?? "Your key"
        case nil: return "Not set up"
        }
    }

    // MARK: the note

    /// Said once, and only about what another app set up: whoever opened Settings › AI here knows already.
    private func lookForNote() {
        guard note == nil, macs != nil, accounts.state == .ready, !defaults.bool(forKey: Self.noteKey) else { return }
        note = noteLine()
    }
    /// For an app that got the note later than the joining: whoever used it before knows. Called before `start()`.
    public func noteOnlyAtTheFirstMeeting() { if defaults.bool(forKey: Accounts.metKey) { noteSeen() } }
    public func noteSeen() { defaults.set(true, forKey: Self.noteKey) }
    public func closeNote() { noteSeen(); note = nil }

    private func noteLine() -> String? {
        let app = accounts.words.app, others = accounts.usedBy.filter { $0 != app }
        let what: String, by: String?
        switch answers.who {
        case .mac:
            let live = profiles().active
            guard !live.url.isEmpty || (withPairing && live.pairing != nil) else { return nil }   // the built-in one: nobody set it up
            what = simple ? "the AI on your computer" : "Claude on your Mac"; by = SharedMacs.addedIn(live, accounts, defaults) ?? (others.count == 1 ? others[0] : nil)
            if by == app { return nil }
        case .server:
            guard let s = accounts.server, s.addedIn != app else { return nil }
            what = "the AI on your computer"; by = s.addedIn
        case .key:
            guard let a = accounts.ai, a.addedIn != app, let c = AIConnect.saved?.knownAs else { return nil }
            what = "your \(c) key"; by = a.addedIn
        case .device, nil: return nil
        }
        guard !others.isEmpty else { return nil }
        return "\(app) uses \(what) too. Set up in \(by ?? "your other \(accounts.words.suite) apps"), nothing to enter again."
    }
}

#if DEBUG
/// `-accounts-demo`: a made-up shared place, so the page and the note can be walked through on a simulator (its builds are not
/// signed for the real one). Without more it is empty. As if another app had set something up: `NR_DEMO_MAC` and `NR_DEMO_SERVER`
/// (addresses on this machine), `NR_DEMO_KEY` (a company's id; the key is made up), `NR_DEMO_WHO` (mac, server, key).
@MainActor
public enum AccountsDemo {
    public static let on = ProcessInfo.processInfo.arguments.contains("-accounts-demo")
    /// `other`: the names of the app that did it.
    public static func store(as other: AppWords) -> AccountsStore? {
        let e = ProcessInfo.processInfo.environment
        guard on else { return nil }
        let store = MemoryAccountsStore()
        guard e["NR_DEMO_WHO"] != nil, let d = UserDefaults(suiteName: "accounts-demo") else { return store }
        d.removePersistentDomain(forName: "accounts-demo")
        let a = Accounts(store: store, words: other, defaults: d)
        if let u = e["NR_DEMO_MAC"] { try? a.changeMacs { $0.macs = [MacRecord(name: "Studio Mac", address: u, token: Secret("made-up"), addedIn: other.app)] } }
        if let u = e["NR_DEMO_SERVER"] { try? a.saveServer(ServerAccount(name: "LM Studio", address: u, model: "made-up-model", addedIn: other.app)) }
        if let c = e["NR_DEMO_KEY"] { try? a.saveAI(AIAccount(company: c, key: Secret("made-up"), addedIn: other.app)) }
        if let w = e["NR_DEMO_WHO"].flatMap(Answerer.init(rawValue:)) { try? a.choose(w) }
        return store
    }
}
#endif

extension AppAccounts {
    /// Both parts of this package's list need the device unlocked. A pairing asked for while it was locked is read again here;
    /// still unknown, nothing is joined this time.
    public static func macListIsReadable() throws {
        _ = try OldPlace.keychainText(service: "roundhouse.profiles", account: "profiles")
        AppRelay.link.readAgain()
        if try OldPlace.keychainText(service: "roundhouse.phone-relay", account: "pairing") != nil, AppRelay.link.paired == nil { throw AccountsError.locked }
    }

    /// A Mac left this app: it stops sending notifications to this device.
    public static func left(_ p: BridgeProfile, app: String) {
        Task {
            guard let road = BridgeProfiles.pushRoad(of: p, app: app) else { return }
            _ = await BridgePush.shared.register(elsewhere: p.pushProfile, app: app, forget: true, send: road)
        }
    }
}
