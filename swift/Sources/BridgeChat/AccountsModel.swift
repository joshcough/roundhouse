import Accounts
import Foundation
import Observation

/// What an app tells its settings page "Who should answer you?" (`AccountsView`). Everything has a default an app without
/// that thing can keep.
@MainActor
public struct AccountsHost {
    public var answers: SharedAnswers
    /// The app's list of Macs and its pairing. nil: an app that talks to none.
    public var profiles: BridgeProfiles?
    public var link: PhoneLink?
    /// This build has an address of its own for a Mac: it answers without being set up, and it is never shared.
    public var builtInMac = false
    /// What the page says to set Roundhouse up. nil: this app does not talk to Roundhouse.
    public let roundhouse: RoundhouseSetUp?
    /// A shop build without pairing: a computer is an address, whether a bridge or an AI server answers there.
    public var simple: Bool { roundhouse == nil }
    /// This app runs on a Mac: the Roundhouse on that same Mac is looked for and offered first, and no code is scanned.
    public var onMac = ThisMac.here
    /// How the chat reaches the Mac now, for the page's own look whether it answers.
    public var macConfig: () -> BridgeConfig
    /// Why the device's own AI cannot answer; nil: it can.
    public var deviceTrouble: () -> String?
    /// "It answers in …": what this app uses the one in use for.
    public var serves: (Answerer) -> String
    /// False where this app asks no AI at all (an app that does so on an iPad only, seen on an iPhone): the page is then about
    /// the other apps, and there is nothing to choose differently for this one.
    public var usesAI = true
    /// Closes the settings and opens the chat.
    public var openChat: (() -> Void)?
    /// `simple`: the address (and password) of a bridge the person typed. nil: it becomes a Mac in the list.
    public var takeComputer: ((_ address: String, _ password: String) -> Void)?
    /// The live Mac asked for its password and the person typed it: the app keeps it. nil: the list of Macs does.
    public var keepPassword: ((_ password: String) -> Void)?
    /// A Mac was forgotten here: the app tells it to stop its notifications.
    public var forgot: ((BridgeProfile) -> Void)?
    /// The live Mac changed: the app reloads what it shows of it.
    public var macChanged: (() -> Void)?
    /// "Sign out of everything" ran: the app drops its own copies.
    public var signedOut: (() -> Void)?
    /// GitHub, as this app has it. nil: nothing here uses it.
    public struct GitHub {
        public var signedIn: Bool, words: String, open: () -> Void
        public init(signedIn: Bool, words: String, open: @escaping () -> Void) { self.signedIn = signedIn; self.words = words; self.open = open }
        /// The words of the GitHub card (`GitHubCard`), when the app shows that one behind `open`.
        @MainActor public init(_ g: GitHubSignIn, open: @escaping () -> Void) {
            switch g.card {
            case .signedIn(let n): self.init(signedIn: true, words: n.isEmpty ? "Signed in." : "Signed in as \(n).", open: open)
            case .pasted(_, false, _): self.init(signedIn: true, words: "Connected with a token you pasted.", open: open)
            case .pasted: self.init(signedIn: false, words: "GitHub refused the token you pasted.", open: open)
            case .over: self.init(signedIn: false, words: "GitHub asks you to sign in again.", open: open)
            case .out, .notReady: self.init(signedIn: false, words: "Not signed in.", open: open)
            }
        }
    }
    public var gitHub: (() -> GitHub)?

    @_alwaysEmitIntoClient public init(answers: SharedAnswers, profiles: BridgeProfiles?, link: PhoneLink?, macConfig: @escaping () -> BridgeConfig,
                deviceTrouble: @escaping () -> String?, serves: @escaping (Answerer) -> String) {
        self.init(answers, profiles, link, .standard(), macConfig, deviceTrouble, serves)
    }
    /// An app that does not talk to Roundhouse (a shop build): no pairing, no "Use this Mac", and no word about them in its file.
    public init(withoutRoundhouse answers: SharedAnswers, profiles: BridgeProfiles?, macConfig: @escaping () -> BridgeConfig,
                deviceTrouble: @escaping () -> String?, serves: @escaping (Answerer) -> String) {
        self.init(answers, profiles, nil, nil, macConfig, deviceTrouble, serves)
    }
    @usableFromInline init(_ answers: SharedAnswers, _ profiles: BridgeProfiles?, _ link: PhoneLink?, _ roundhouse: RoundhouseSetUp?, _ macConfig: @escaping () -> BridgeConfig,
                 _ deviceTrouble: @escaping () -> String?, _ serves: @escaping (Answerer) -> String) {
        self.answers = answers; self.profiles = profiles; self.link = link; self.roundhouse = roundhouse; self.macConfig = macConfig
        self.deviceTrouble = deviceTrouble; self.serves = serves
    }
}

/// What the page knows and does, apart from the view so a test can drive it.
@MainActor @Observable
public final class AccountsModel {
    /// Whether the one in use answers, asked when the page opens and after each change.
    public enum Health: Equatable { case unknown, asking, answers, silent(String) }
    public private(set) var health = Health.unknown
    /// Why it is silent.
    private(set) var silence: SetUpError?
    /// The live Mac answers, but only with its password: the page has the box for it. `refusedPassword`: the one just typed was wrong.
    public private(set) var wantsPassword = false
    private(set) var refusedPassword = false
    @ObservationIgnored private var gavePassword = false
    @ObservationIgnored private var typedAsMac = false
    /// A choice whose set-up is open.
    public var settingUp: Answerer?
    /// Something was just connected: the page says what to do next.
    public private(set) var fresh = false
    /// Why the last set-up did not work, and whether one runs.
    private(set) var problem: SetUpError? { didSet { redo = nil } }
    /// The same thing once more, when it was the device that would not keep or remove it.
    @ObservationIgnored private var redo: (@MainActor () -> Void)?
    func failed(_ e: SetUpError, redo again: @escaping @MainActor () -> Void) { problem = e; redo = again }
    func tryAgain() { redo?() }
    public var trouble: String? { problem?.words }
    /// "Add another Mac" is open: its trouble belongs there.
    var adding = false { didSet { problem = nil; same = nil } }
    /// The box for an AI server's password is open; it opens by itself when one is wanted.
    var asksPassword = false
    public private(set) var working = false
    public private(set) var workingWords = "Looking\u{2026}"
    /// The models the AI server has, when the page has asked.
    public private(set) var models: [String] = []
    /// Whether Roundhouse runs on the Mac this app is on.
    /// `unknown`: something answers there that this app does not know, an old Roundhouse or another program.
    public enum Here: Equatable { case looking, runs, unknown, absent }
    public private(set) var here = Here.looking
    /// "Look for Roundhouse again": it runs now, and it found nothing.
    public private(set) var lookingAgain = false
    public private(set) var lookedInVain = false
    /// The one click is at work, not an address somebody typed.
    public private(set) var joining = false
    /// Bumped when the list of Macs changed (it is no Observable).
    private(set) var macStamp = 0

    /// What keeps the live Mac's way through the relay from being used (to-do #4034), looked at with every `check`.
    private(set) var roadTrouble: RoadTrouble?

    @ObservationIgnored public let host: AccountsHost
    @ObservationIgnored let transport: ChatTransport?
    @ObservationIgnored private var ask = 0
    /// The Mac that was live before "Add a Mac" made an empty one to scan for.
    @ObservationIgnored private var before: (live: UUID, added: UUID)?
    /// Where a scan that was cut off (the app was closed) left its empty entry.
    private static let scanKey = "accounts.scanning"
    /// A Mac answered at an address that was typed, and one is set up here already.
    private var same: (known: UUID, url: String, password: String)?

    public init(_ host: AccountsHost, transport: ChatTransport? = nil) { self.host = host; self.transport = transport }

    var answers: SharedAnswers { host.answers }
    var accounts: Accounts { host.answers.accounts }
    public var who: Answerer? { _ = macStamp; return answers.who }

    // MARK: the Macs

    /// The Macs worth a line: the empty entry an app starts with is none.
    public var macs: [BridgeProfile] {
        _ = macStamp
        return (host.profiles?.profiles ?? []).filter { isMac($0) }
    }
    private func isMac(_ p: BridgeProfile) -> Bool { !p.url.isEmpty || (!host.simple && p.pairing != nil) || (host.builtInMac && !p.viaRelay) }
    public var liveMac: BridgeProfile? { _ = macStamp; 
        // while a code is scanned the live entry is an empty one: the page goes on about the Mac that was there
        if let b = before, let p = host.profiles?.profiles.first(where: { $0.id == b.live }), isMac(p) { return p }
        return host.profiles.map(\.active).flatMap { isMac($0) ? $0 : nil }
    }
    /// The one built into this build: it has no address of its own, so there is nothing to share or to forget.
    public func isBuiltIn(_ p: BridgeProfile) -> Bool { host.builtInMac && p.url.isEmpty && p.pairing == nil }
    func road(_ p: BridgeProfile) -> String {
        if isBuiltIn(p) { return "By the address built into this version of the app" }
        if isThisMac(p) { return "Directly: Roundhouse runs on this Mac" }
        let at = URL(string: p.url)?.host ?? p.url
        guard p.pairing != nil, !host.simple else { return "By its address, \(at)" }
        if p.mode == .direct, !at.isEmpty { return "By its address only, \(at)" }
        return at.isEmpty || p.mode == .relay ? "By the code you scanned, at home and away" : "By its address, \(at), and away from home by the code you scanned"
    }
    /// The app this Mac was added in; nil: nobody noted it, or it is the one built in.
    func addedIn(_ p: BridgeProfile) -> String? { isBuiltIn(p) ? nil : host.profiles.flatMap { SharedMacs.addedIn(p, accounts, $0.defaults) } }
    public var hasMac: Bool { !macs.isEmpty }

    /// Makes sure a real Mac is live when there is one.
    private func liveOne() {
        guard let l = host.profiles, !isMac(l.active), let first = l.profiles.first(where: { isMac($0) }) else { return }
        l.switchTo(first.id); macMoved()
    }
    private func macMoved() { macStamp += 1; host.macChanged?() }

    /// Another app changed the live Mac.
    public func macMovedElsewhere() { macStamp += 1; answers.heard(); check() }
    public func talk(to p: BridgeProfile) {
        guard host.profiles?.switchTo(p.id) == true else { return }
        macMoved(); check()
    }
    public func rename(_ p: BridgeProfile, _ name: String) { host.profiles?.rename(p.id, to: name); macStamp += 1 }

    /// Takes a Mac out of this app and, through the shared list, out of the others. The Mac itself still lists this device.
    public func forget(_ p: BridgeProfile) {
        guard let l = host.profiles, let gone = l.profiles.first(where: { $0.id == p.id }), !isBuiltIn(gone) else { return }
        l.forget(gone.id, next: l.profiles.first { $0.id != gone.id && isMac($0) }?.id)
        host.forgot?(gone)
        macMoved(); next()
    }
    /// Who answers when this one is gone: another that is set up, so nobody is left without an answer they already had.
    func successor(without w: Answerer) -> Answerer? {
        if w == .mac, macs.count > 1 || macs.contains(where: { isBuiltIn($0) }) { return .mac }
        return [.mac, .server, .key, .device].first { $0 != w && answers.can($0) }
    }
    /// The end of a Forget's question: what happens then.
    public func afterwards(without w: Answerer) -> String {
        guard answers.who == w, let n = successor(without: w) else { return "" }
        switch n {
        case .mac: return w == .mac && macs.contains(where: { isBuiltIn($0) }) ? " The Mac built into this version of the app answers then." : " Your \(w == .mac ? "other " : "")Mac answers then."
        case .server: return " The AI on your computer answers then."
        case .key: return " \(AIConnect.saved?.knownAs ?? "Your AI company") answers then."
        case .device: return " The AI built into this \(Self.device) answers then."
        }
    }
    /// After something was taken out: the next one that is set up answers.
    private func next() {
        answers.heard(); fresh = false; problem = nil
        if answers.who == nil, let n = [Answerer.mac, .server, .key, .device].first(where: { answers.can($0) }) { try? answers.choose(n) }
        check()
    }

    /// "Scan the code": an empty entry becomes the live one, because a scan pairs the live one. `scanEnded` puts the old one
    /// back when nothing was scanned, so looking at the camera never costs anybody their Mac.
    public func scanStarts() {
        guard let l = host.profiles, before == nil else { return }
        let live = l.activeID
        let added = l.addRelay(name: "My Mac").id
        before = (live, added)
        l.defaults.set("\(live.uuidString)|\(added.uuidString)", forKey: Self.scanKey)
    }
    /// The page went away with the camera open: the sheet may never say that it closed.
    func pageClosed() { if before != nil { scanEnded() } }
    /// The app was closed in the middle of a scan: the Mac that was there comes back, and the empty entry goes.
    func pageOpened() {
        guard before == nil, let l = host.profiles, let kept = l.defaults.string(forKey: Self.scanKey) else { return }
        let ids = kept.split(separator: "|").compactMap { UUID(uuidString: String($0)) }
        guard ids.count == 2 else { return l.defaults.removeObject(forKey: Self.scanKey) }
        l.capture()
        guard let added = l.profiles.first(where: { $0.id == ids[1] }), !isMac(added) else { return l.defaults.removeObject(forKey: Self.scanKey) }
        before = (ids[0], ids[1]); scanEnded()
    }
    public func scanEnded() {
        guard let l = host.profiles, let b = before else { return }
        before = nil
        l.defaults.removeObject(forKey: Self.scanKey)
        l.capture()
        if let added = l.profiles.first(where: { $0.id == b.added }), !isMac(added) {
            host.link?.cancelPairing()   // a yes that comes from the Mac later would pair the one that was there
            if l.activeID == b.added { l.switchTo(b.live) }
            l.remove(b.added); macMoved()
            return
        }
        if let empty = l.profiles.first(where: { $0.id == b.live }), !isMac(empty) { l.remove(empty.id); l.rename(b.added, to: empty.name) }
        macMoved(); connected(.mac)
    }

    // MARK: the Mac this app is on

    func isThisMac(_ p: BridgeProfile) -> Bool { host.onMac && p.pairing == nil && ThisMac.isIt(p.url) }
    /// The Mac that answers (or would) is the one this app is on.
    public var liveIsThisMac: Bool { liveMac.map { isThisMac($0) } ?? false }
    /// An app on a Mac that talks to Macs, and does not talk to this one yet.
    public var wantsThisMac: Bool { host.onMac && !host.simple && host.profiles != nil && !liveIsThisMac }
    /// Its one button is shown.
    public var offersThisMac: Bool { wantsThisMac && here == .runs }

    /// Looks for Roundhouse on this Mac. `again`: the person asked, so they see that it looks.
    public func lookHere(again: Bool = false) async {
        guard wantsThisMac else { return }
        #if DEBUG
        if transport == nil, UITestLaunch.active { return }
        #endif
        if again { lookingAgain = true; lookedInVain = false; problem = nil }
        let now: Here
        switch await ThisMac.look(transport) { case .roundhouse: now = .runs; case .unknown: now = .unknown; case .nothing: now = .absent }
        if again { try? await Task.sleep(nanoseconds: 500_000_000); lookingAgain = false; lookedInVain = now == .absent }   // long enough to be seen
        if now != here { here = now }
    }
    /// The one click.
    public func useThisMac(password: String = "") async {
        guard !working else { return }
        joining = true; defer { joining = false }
        let had = host.profiles?.profiles.first { isThisMac($0) }
        await connect(address: ThisMac.address.absoluteString, password: password.isEmpty ? had?.token ?? "" : password, gave: !password.isEmpty)
        if liveIsThisMac, had == nil, let p = liveMac { rename(p, "This Mac") }
    }
    /// Why the address of a Mac did not work. nil: what an AI server's address would say fits.
    private func macTrouble(_ typed: String, _ t: OwnServer.Trouble, gave: Bool) -> SetUpError? {
        let at = typed.trimmingCharacters(in: .whitespaces), it = host.onMac && host.roundhouse != nil && ThisMac.isIt(at)
        guard it || adding || settingUp == .mac || typedAsMac else { return nil }
        if t.wantsPassword { let w = it ? SetUpError.Whose.thisMac : .otherMac; return gave ? .wrongPassword(whose: w) : .wantsPassword(whose: w) }
        if settingUp == .server, !joining, !typedAsMac { return nil }   // the box for an AI server: its own words and button
        if t.broken { return .macBroken(simple: false, thisMac: it) }
        if t.silent {
            if it { return .thisMacSilent }
            if host.onMac, ThisMac.isLoopback(ThisMac.url(at)) { return .silentHere(at) }
            if !at.contains(".") { return .notAnAddress(at) }
            return .silentMac(at, onMac: host.onMac)
        }
        switch t.error {
        case .noAddress: return .noAddress(mac: true)
        case .ownDevice(let h, _): return .ownDevice(h, mac: true)
        case .noServerThere: return it ? host.roundhouse.map { .thisMacUnknown($0.unknown) } : .noRoundhouseThere(at)
        default: return nil
        }
    }

    // MARK: choosing

    /// A tap on a choice: it answers at once when it is there, else its set-up opens (or closes).
    public func tap(_ w: Answerer) {
        problem = nil; same = nil
        if w == .mac, hasMac { liveOne() }
        else if w == .mac, offersThisMac { Task { await useThisMac() }; return }
        if answers.can(w) || (w == .server && host.simple && hasMac) { connected(w == .server && !answers.can(.server) ? .mac : w, fresh: false) }
        else { settingUp = settingUp == w ? nil : w }
    }
    /// Another address is typed: what was wrong with the last one is over.
    func typedAnew() { movedNow = false; if problem != nil { problem = nil }; if same != nil { same = nil } }
    /// Roundhouse is here, but it was set up without Claude for apps: Claude can put that right.
    var claudeIsOff: Bool { problem?.kind == .thisMacClaudeOff }
    /// The card with "Use this Mac" is open by itself.
    var thisMacCard: Bool { offersThisMac && !hasMac }
    /// The computer that answers got another address.
    public func change() { problem = nil; settingUp = .server }
    public func keepAddress() { problem = nil; settingUp = nil }
    private func connected(_ w: Answerer, fresh f: Bool = true) {
        do { try answers.choose(w) } catch { failed(.notSaved(error)) { [weak self] in self?.connected(w, fresh: f) }; return }
        settingUp = nil; problem = nil; fresh = f
        check()
    }
    /// The key sheet closed.
    public func keySheetClosed() { answers.heard(); if answers.who == .key { settingUp = nil; fresh = true }; check() }

    /// The set-up's one button for a computer: finds what answers at the address and takes it for what it is, a Mac or an AI
    /// server, whichever box it was typed in.
    /// `mac`: it was typed as the address of a Mac. `gave`: the person typed this password now; nil: whenever there is one.
    public func connect(address: String, password: String, mac: Bool = false, gave: Bool? = nil) async {
        guard !working else { return }
        working = true; problem = nil; typedAsMac = mac; workingWords = "Looking\u{2026}"
        defer { working = false }
        switch await OwnServer.find(address, password: password, transport: transport) {
        case .failure(let t):
            if t.wantsPassword { asksPassword = true }
            problem = macTrouble(address, t, gave: gave ?? !password.isEmpty) ?? t.error
            if problem == .thisMacSilent, who == nil { settingUp = .mac }   // it is gone in a moment: its card stays open, with these words and the button that looks again
        case .success(let f) where f.isMac:
            let url = f.address.absoluteString
            if let take = host.takeComputer { take(url, password) }
            else if let l = host.profiles {
                if let had = l.profiles.first(where: { MacSet.sameAddress($0.url, url) }) { l.update(had.id, name: nil, url: nil, token: password); l.switchTo(had.id) }
                else if let known = liveMac, !isBuiltIn(known), !isThisMac(known), !(host.onMac && ThisMac.isIt(url)) { same = (known.id, url, password); return }
                else { add(url, password, l) }
            }
            macMoved(); connected(.mac)
        case .success where host.onMac && host.roundhouse != nil && ThisMac.isIt(address):
            problem = host.roundhouse.map { .thisMacClaudeOff($0.noClaude) }
        case .success(let f):
            workingWords = "Asking it a test question\u{2026}"
            guard let model = await OwnServer.talker(f, password: password, saved: accounts.server?.model, transport: transport) else {
                let name = OwnServer.name(f.address)
                let it = name == OwnServer.unnamed ? "It" : name
                problem = OwnServer.talking(f.models).isEmpty ? .noTalkingModel(it) : .noModelAnswered(it)
                return
            }
            // an address that was taken for a Mac before (a shop build had one box for both)
            if host.simple, let p = macs.first(where: { MacSet.sameAddress($0.url, f.address.absoluteString) }) { forget(p) }
            do {
                try accounts.saveServer(ServerAccount(name: OwnServer.name(f.address), address: f.address.absoluteString, password: Secret(password), model: model, addedIn: accounts.words.app))
            } catch { failed(.notSaved(error)) { [weak self] in Task { await self?.connect(address: address, password: password, mac: mac, gave: gave) } }; return }
            models = OwnServer.talking(f.models)
            answers.heard(); connected(.server)
        }
    }
    private func add(_ url: String, _ password: String, _ l: BridgeProfiles) {
        let empty = isMac(l.active) ? nil : l.active
        let made = l.addDirect(name: BridgeProfiles.firstName(url: url, paired: false), url: url, token: password)
        if let empty { l.remove(empty.id); if made.name.hasPrefix("My Mac") { l.rename(made.id, to: "My Mac") } }
    }
    /// The Mac the question is about ("is it the same one, at a new address?"); nil: nothing is asked.
    var sameName: String? { same.flatMap { s in host.profiles?.profiles.first { $0.id == s.known }?.name } }
    /// It was yes: said beside the address until something else is done.
    private(set) var movedNow = false
    /// Yes: the Mac that is here gets the address and keeps its pairing, its name and its road. No: it is one more.
    func answerSame(_ yes: Bool) {
        guard let s = same, let l = host.profiles else { return }
        same = nil
        if yes {
            l.switchTo(s.known); l.update(s.known, name: nil, url: s.url, token: s.password.isEmpty ? nil : s.password)
            if !s.password.isEmpty { host.keepPassword?(s.password) }
            NativeRelay.shared.road.reset()
        } else { add(s.url, s.password, l) }
        adding = false; movedNow = yes
        macMoved(); connected(.mac)
    }
    public func pickModel(_ id: String) {
        guard var s = accounts.server else { return }
        s.model = id; problem = nil
        do { try accounts.saveServer(s) } catch { failed(.notSaved(error)) { [weak self] in self?.pickModel(id) } }
        answers.heard()
    }
    public func forgetServer() { do { try accounts.removeServer() } catch { return failed(.notRemoved(error)) { [weak self] in self?.forgetServer() } }; models = []; next() }
    public func removeKey() { do { try AIConnect.disconnect() } catch { return failed(.notRemoved(error)) { [weak self] in self?.removeKey() } }; next() }
    public func setDifferent(_ on: Bool) { answers.setDifferent(on); fresh = false; check() }

    public func signOutEverything() {
        do { try accounts.signOutEverything(); problem = nil } catch { failed(.notRemoved(error)) { [weak self] in self?.signOutEverything() } }
        for p in macs where !isBuiltIn(p) { host.profiles?.forget(p.id, next: nil); host.forgot?(p) }
        try? AIConnect.keyStore.remove()
        host.signedOut?()
        models = []; fresh = false
        macMoved(); answers.heard(); check()
    }

    /// The live Mac got its password in another window of the app: when that was wrong too, the page says so.
    public func passwordTyped() { gavePassword = true; check() }
    /// The password the live Mac asked for.
    public func givePassword(_ word: String) {
        let word = word.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !word.isEmpty, let p = liveMac else { return }
        if let keep = host.keepPassword { keep(word) } else { host.profiles?.update(p.id, name: nil, url: nil, token: word) }
        gavePassword = true
        macMoved(); check()
    }

    // MARK: does it answer

    /// Asks the one in use for its models: the smallest question both a Mac and an AI server answer. A company is not asked
    /// just because the page opened.
    /// `quiet`: while the page is open it looks again now and then, without a flicker.
    public func check(quiet: Bool = false) {
        lookAtRoad()
        if quiet, working || who != .mac && who != .server { return }
        ask += 1
        let n = ask, w = answers.who
        guard w == .mac || w == .server else { health = w == nil ? .unknown : .answers; return }
        guard let cfg = w == .mac ? host.macConfig() : AIConnect.serverConfig(BridgeConfig(baseURL: URL(string: "https://unused.invalid")!, sessionKey: "")) else { return }
        #if DEBUG   // a walk with a made-up Mac asks it; no other test launch asks anybody's
        if transport == nil, UITestLaunch.active, !AccountsDemo.on { health = .unknown; return }
        #endif
        if !quiet { health = .asking }
        Task { [weak self, transport] in
            let client = transport.map { BridgeClient(config: cfg, transport: $0) } ?? BridgeClient(config: cfg)
            var now: Health
            let ids: [String]
            var why: SetUpError?
            var locked = false
            do {
                ids = try await client.models()
                why = self.flatMap { $0.unable(w!, ids) }; now = why.map { .silent($0.words) } ?? .answers
            }
            catch { ids = []; locked = w == .mac && (error as? BridgeError)?.wantsPassword == true; let e = Self.silent(w!, error as? BridgeError ?? .unreachable, cfg, simple: self?.host.simple == true, thisMac: self?.liveIsThisMac == true, setUp: self?.host.roundhouse); why = e; now = .silent(e.words) }
            guard let self, self.ask == n else { return }
            let refused = locked && (quiet ? self.refusedPassword : self.gavePassword)   // the one sentence about the password says it was wrong
            if refused, case .wantsPassword(let whose)? = why { let e = SetUpError.wrongPassword(whose: whose); why = e; now = .silent(e.words) }
            self.health = now; self.silence = why; self.wantsPassword = locked
            self.refusedPassword = refused; if !quiet { self.gavePassword = false }
            if w == .server { self.models = OwnServer.talking(ids) }
        }
    }
    private func lookAtRoad() {
        guard !host.simple, let l = host.profiles else { return }
        if l.unread || l.link.unread { l.capture() }   // it reads again first
        if l.roadTrouble != roadTrouble { roadTrouble = l.roadTrouble; macStamp += 1 }
    }
    /// The one to say on the page: Address only is a choice, so only while the Mac does not answer. A Mac has no camera for a code.
    var roadSays: RoadTrouble? {
        guard who == .mac, before == nil, let t = roadTrouble else { return nil }
        switch t {
        case .locked: return t
        case .unpaired: return host.onMac ? nil : t
        case .addressOnly: return silence?.kind == .macAway && isSilent ? t : nil
        }
    }
    /// The Mac does not answer, and this is why: it stands in place of the general words for a silent Mac.
    var roadIsWhy: Bool { roadSays != nil && silence?.kind == .macAway && isSilent }
    /// Its one button. True: the page opens the camera.
    func mendRoad() -> Bool {
        switch roadSays {
        case .unpaired: return true
        case .addressOnly: host.profiles?.setRoad(.auto); NativeRelay.shared.road.reset()
        case .locked: host.profiles?.capture()
        case nil: break
        }
        macMoved(); check()
        return false
    }
    /// The camera closed: the pairing it made is the live Mac's.
    func roadScanEnded() { host.profiles?.capture(); macMoved(); check() }

    /// It answers, but has nobody to answer in the chat: Roundhouse here without Claude for apps, an AI server without a model.
    private func unable(_ w: Answerer, _ ids: [String]) -> SetUpError? {
        if w == .server { return OwnServer.talking(ids).isEmpty ? .noTalkingModel(accounts.server.map { $0.name == OwnServer.unnamed ? "It" : $0.name } ?? "It") : nil }
        guard w == .mac, liveIsThisMac, let r = host.roundhouse, !ids.contains(where: { $0.hasPrefix("claude-code") }) else { return nil }
        return .thisMacClaudeOff(r.noClaude)
    }
    static func silent(_ w: Answerer, _ e: BridgeError, _ c: BridgeConfig, simple: Bool, thisMac: Bool = false, setUp: RoundhouseSetUp? = nil) -> SetUpError {
        if w == .server {
            switch e {
            case .unreachable, .timeout, .interrupted: return .serverAway
            case _ where e.wantsPassword: return .serverLocked(c.provider.map { $0.name == OwnServer.unnamed ? "It" : $0.name } ?? "It")
            default: return c.provider.map { .serverSays($0, e) } ?? .serverAway
            }
        }
        switch e {
        case .http(401, _), .http(403, _): return .wantsPassword(whose: simple ? .computer : thisMac ? .thisMac : .otherMac)
        case .http(404, _), .badResponse: return thisMac && setUp != nil ? .thisMacUnknown(setUp!.unknown) : .macUnknown(simple: simple)
        case .http: return .macBroken(simple: simple, thisMac: thisMac)
        case _ where thisMac && setUp != nil: return .thisMacStopped(setUp!.stopped)
        default: return .macAway(simple: simple)
        }
    }

    // MARK: words

    /// "iPad", "iPhone" or "Mac".
    static let device = BridgeDevice.kind ?? "device"
    var suite: String { accounts.words.suite }
    /// The apps that used the shared place, this one too.
    var apps: [String] { let a = accounts.usedBy; return a.contains(accounts.words.app) ? a : a + [accounts.words.app] }
    var hasOtherApps: Bool { apps.count > 1 }
    var isPrivate: Bool { if case .privateOnly = accounts.state { return true }; return false }

    /// Said before anything is tapped: whom a choice counts for. Nothing when no other app is there.
    var countsFor: String? {
        guard host.usesAI, hasOtherApps || accounts.answersDifferently else { return nil }
        return accounts.answersDifferently ? "What you choose counts in this app only." : "What you choose counts in all your \(suite) apps."
    }

    /// It was asked just now and has not answered yet: no green tick before it does.
    public var notYetKnown: Bool { health == .asking && (who == .mac || who == .server) }
    /// The Mac in use is not paired with this device, and could be.
    var couldPair: Bool { guard !host.onMac, !host.simple, host.link != nil, let p = liveMac else { return false }; return p.pairing == nil && !isBuiltIn(p) && roadSays == nil }
    static let pairingGives = "This \(device) finds your Mac by its address, usually only at home. To use it away from home too, press \u{201C}Pair a device\u{201D} on the page of Roundhouse on your Mac (Settings, Connection), then scan the code here."
    public var isSilent: Bool { if case .silent = health { return true }; return false }

    /// In the Mac app "your Mac" would be the one in front of the person.
    private var otherMac: String { host.onMac ? "Your other Mac" : "Your Mac" }
    public var title: String {
        let quiet = isSilent, place = host.usesAI ? "here" : "in your other apps"
        if who == .mac, wantsPassword { return host.simple ? "The AI on your computer wants its password" : liveIsThisMac ? "Roundhouse on this Mac wants its password" : "Roundhouse on \(host.onMac ? "your other Mac" : "your Mac") wants its password" }
        if who == .mac, roadIsWhy { return roadSays == .unpaired ? "This \(Self.device) is no longer paired with your Mac" : "This \(Self.device) can't reach \(host.onMac ? "your other Mac" : "your Mac") right now" }   // not the Mac's fault
        switch who {
        case .mac where notYetKnown: return host.simple ? "Asking the AI on your computer\u{2026}" : liveIsThisMac ? "Asking Claude on this Mac\u{2026}" : "Asking \(host.onMac ? "your other Mac" : "your Mac")\u{2026}"
        case .server where notYetKnown: return "Asking \(accounts.server.map { $0.name == OwnServer.unnamed ? "the AI" : $0.name } ?? "the AI") on your computer\u{2026}"
        case .mac: return host.simple ? (quiet ? "The AI on your computer does not answer right now" : "The AI on your computer answers \(place)")
                 : liveIsThisMac ? (quiet ? "Claude on this Mac does not answer right now" : "Claude on this Mac answers \(place)")
                                      : (quiet ? "\(otherMac) does not answer right now" : "Claude on your Mac answers \(place)")
        case .server: let n = accounts.server.map { $0.name == OwnServer.unnamed ? "The AI" : $0.name } ?? "The AI"
            return quiet ? "\(n) on your computer does not answer right now" : "\(n) on your computer answers \(place)"
        case .device: return "The AI built into this \(Self.device) answers questions about the app"
        case .key: return "\(AIConnect.saved?.knownAs ?? "The company") answers \(place)"
        case nil: return "Who should answer you?"
        }
    }

    /// The choices in the order they are offered, the same with a Mac and without one: the person's Mac first, a company's key last.
    public var order: (main: [Answerer], other: [Answerer]) {
        let device: [Answerer] = host.deviceTrouble() == nil ? [.device] : []
        return ((host.simple ? [.server] : [.mac, .server]) + device, [.key])
    }

    /// When the device's own AI is one step away from answering.
    public var deviceHint: String? {
        guard let why = host.deviceTrouble(), who != .device else { return nil }
        if why.hasPrefix("Turn on Apple Intelligence") { return "This \(Self.device) has an AI of its own too, free. To use it, turn on Apple Intelligence in \(Self.device == "Mac" ? "System Settings" : "the \(Self.device)\u{2019}s Settings"), then come back here." }
        return why.contains("getting ready") ? "This \(Self.device) has an AI of its own too, free. It is still getting ready: look here again later." : nil
    }

    public func name(_ w: Answerer) -> String {
        switch w {
        case .mac: return host.onMac && (!hasMac || liveIsThisMac) ? "Claude on this Mac" : "Claude on my Mac"
        case .server: return "An AI on my computer"
        case .device: return "The AI built into this \(Self.device)"
        case .key: return "An AI company"
        }
    }
    public func line(_ w: Answerer) -> String {
        switch w {
        case .mac where host.onMac && !hasMac:
            let plan = "Nothing extra to pay when you have a paid Claude plan."
            switch here {
            case .looking: return plan + " Looking for it on this Mac\u{2026}"
            case .runs: return (problem != nil || asksPassword ? "" : "It is ready. ") + plan
            case .unknown: return plan + " Something on this Mac has to be put right first."
            case .absent: return plan + " It needs Roundhouse, our free program, which is not running on this Mac."
            }
        case .mac: return hasMac ? "\(liveMac?.name ?? macs[0].name) is \(isSilent && who == .mac ? "chosen" : "connected"). Nothing extra to pay: it uses your own Claude plan." : "Nothing extra to pay when you have a paid Claude plan. It needs Claude Code and Roundhouse, our free program, on your Mac."
        case .server:
            if let s = accounts.server { return (s.name == OwnServer.unnamed ? "It is connected, with " : "\(s.name), with ") + "\(s.model)." }
            if host.simple, hasMac { return "Your computer is connected." }
            return "Free. For a computer that runs an AI with a program like LM Studio or Ollama."
        case .device: return AIConnect.thisDeviceWords
        case .key:
            if let p = AIConnect.saved { return "Your \(p.knownAs) key is here. Each question costs a little." }
            return hasMac || answers.can(.server) ? "It gives you a key, a long password, that you paste here, and you pay it for what you use. With \(host.simple ? "an AI on your computer" : "Claude on your Mac") you do not need one."
                          : "ChatGPT, Claude or Gemini. You make an account with the company and pay it for what you use, usually cents. It gives you a key, a long password, that you paste here."
        }
    }

    /// What is in the shared place, by name: "0 accounts" would tell nobody anything.
    public var contents: [String] {
        var l = macs.map { isBuiltIn($0) ? "Your Mac, built into this version of the app. It is not shared." : "Your \(host.simple ? "computer" : "Mac"): \($0.name)" }
        if let s = accounts.server { l.append(s.name == OwnServer.unnamed ? "The AI on your computer, at \(s.address)" : "The AI on your computer: \(s.name)") }
        if let p = AIConnect.saved { l.append("Your key for \(p.knownAs)") }
        if accounts.github != nil { l.append("Your GitHub") }
        return l
    }
}

extension BridgeProfiles {
    /// Takes a profile out, the live one too: `next` becomes live, or an empty one when there is no other.
    func forget(_ id: UUID, next: UUID?) {
        if id == activeID {
            if let next { switchTo(next) } else { addDirect(name: "My Mac", url: "") }
        }
        remove(id)
    }
}
