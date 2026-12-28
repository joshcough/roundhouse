import Accounts
import Combine
import Foundation

/// Joins this app's list of Macs (BridgeProfiles) with the Macs all the apps of the team share (Accounts), so a Mac
/// connected in one app is there in the others. The list stays the app's own: which Mac is live, the road to it, its
/// notifications and its ids are never shared. An app that makes no SharedMacs keeps its Macs to itself.
///
/// The host makes one, sets its callbacks and calls `start()` once at launch, before its first window. After that it joins
/// by itself: after every change of the list, when the app comes to the front, and when another app changed something.
///
/// - Out: a Mac added or edited here becomes or updates a shared record. A profile with no address is never shared.
/// - In: a record this app lacks becomes a profile with its notifications off; one that changed after this app's copy
///   updates that profile's address, token and pairing. Its name and road stay.
/// - Forget: a Mac deleted in one app leaves the others too; the one an app is talking to stays until its next start.
/// - The first time an app joins, nothing tells whether its token for a Mac or the shared one is newer. Both stay as they
///   are, so no app loses a token that works; from then on the change made last wins. Two pairings are treated the same:
///   each app keeps the one it has until the next scan.
/// - The pairing (the way through the relay) goes along: every app signs with the same keys, so the Mac sees one device, and
///   a new scan in one app replaces it for all. A Mac that is reached only through the relay is shared by its pairing alone.
/// - One Mac, scanned in two apps (to-do #3434): two pairings look like two Macs until the Mac says which one it is, so each
///   pairing asks it once (`identify`). Then the two records become one, each app keeps the pairing it has, and the entry
///   that had come from the other app goes. An entry made in this app never goes that way.
/// - The person can stop sharing (`stopSharing`) and start again (`startSharing`). Neither takes a Mac out of this app's list.
@MainActor
public final class SharedMacs {
    /// Whether records carry the relay pairing and its keys too. On since a real device showed (2026-12-26) that a key made in
    /// the Secure Enclave by one app of the team signs in another, with and without Face ID. An app that has no pairing at all
    /// says no for itself (`withPairing`): then a Mac without an address is nothing to it, and it leaves the pairings alone.
    nonisolated public static let sharesRelayPairing = true

    /// The live profile's address, token or pairing changed, or another profile became live: the app reloads its page.
    public var onLiveChanged: (() -> Void)?
    /// A profile left because its Mac was forgotten in another app: the host tells that bridge to drop this device.
    public var onForgotten: ((BridgeProfile) -> Void)?
    /// A profile that is no Mac of the person's (a demo): it is never shared.
    public var isPrivate: (BridgeProfile) -> Bool = { _ in false }

    let accounts: Accounts
    let profiles: BridgeProfiles
    let defaults: UserDefaults
    let builtInMac: Bool
    let withPairing: Bool
    let now: () -> Date
    /// Asks the Mac behind a pairing for its bridge's id; nil: it did not say.
    let whichMac: (BridgeProfile) async -> String?

    /// What this app knows of the shared records, by its own profile's id. Kept in the settings: ids and dates, never an
    /// address, a token or a key.
    struct Book: Codable, Equatable {
        struct Link: Codable, Equatable {
            var record: UUID
            /// The record's date when the two were last the same (or `apart`).
            var changed: Date
            /// Linked while they differed, and nobody can say which is newer.
            var apart = false
            /// The record had a pairing then. nil in a book from before the pairing was shared.
            var paired: Bool?
            /// The profile was made from a record another app put there; false: made in this app. nil in an older book.
            var came: Bool?
        }
        struct Edit: Codable, Equatable { var at: Date; var renamed = false }
        var links: [UUID: Link] = [:]
        /// Changed or deleted here and not yet in the shared place (it could not be written).
        var edits: [UUID: Edit] = [:]
        var forget: Set<UUID> = []
        /// Which Mac each pairing reaches: the pairing's id (no key) to the bridge's.
        var reaches: [String: String]?
    }
    static let bookKey = "sharedMacs.1"
    private var book: Book { didSet { if book != oldValue, let d = try? JSONEncoder().encode(book) { defaults.set(d, forKey: Self.bookKey) } } }
    /// The profiles as they were after the last joining; nil: not joined since this start.
    private var seen: [UUID: BridgeProfile]?
    private var started = false, joining = false, queued = false
    private var pairingWatch: AnyCancellable?, readWatch: AnyCancellable?
    /// The joining of this start waits for the app's own list to be readable (to-do #3588).
    private var startOwed = false
    private var askedAt: [String: Date] = [:]
    static let askAgain: TimeInterval = 600

    /// `builtInMac`: this build has an address of its own for the profile without one, so that profile is a Mac too and the
    /// app never leaves it by itself.
    /// `withPairing`: false in an app that never goes through the relay.
    public convenience init(accounts: Accounts, profiles: BridgeProfiles, builtInMac: Bool = false, withPairing: Bool = SharedMacs.sharesRelayPairing) {
        self.init(accounts: accounts, profiles: profiles, builtInMac: builtInMac, withPairing: withPairing, now: Date.init, whichMac: { await Self.askWhichMac($0, live: $0.id == profiles.activeID ? profiles.link : nil) })
    }
    init(accounts: Accounts, profiles: BridgeProfiles, builtInMac: Bool = false, withPairing: Bool, now: @escaping () -> Date,
         whichMac: @escaping (BridgeProfile) async -> String? = { _ in nil }) {
        self.accounts = accounts; self.profiles = profiles; self.builtInMac = builtInMac; self.withPairing = withPairing; self.now = now; self.whichMac = whichMac
        defaults = profiles.defaults
        book = defaults.data(forKey: Self.bookKey).flatMap { try? JSONDecoder().decode(Book.self, from: $0) } ?? Book()
    }

    public func start() {
        guard !started else { return }
        started = true
        profiles.onEdit = { [weak self] in self?.edited(deleted: $0) }
        accounts.onHeard = { [weak self] in self?.join() }
        // a scan (or "Forget this Mac") changes the pairing without touching the list: it goes to the others at once, because
        // the Mac drops the old pairing the moment it takes the new one
        if withPairing { pairingWatch = profiles.link.$paired.dropFirst().removeDuplicates().sink { [weak self] _ in self?.edited(deleted: nil) } }
        readWatch = profiles.wasRead.sink { [weak self] in self?.accounts.reload(); self?.join() }
        accounts.reload()
        join(starting: true)
    }

    /// The person's switch for the Macs in this app, and a build that really has a shared place.
    var on: Bool {
        if case .privateOnly = accounts.state { return false }
        return accounts.use(.macs)
    }

    // MARK: the person's switch

    /// Where this app and the others have the same Mac set up differently, which side counts.
    public enum Side: Sendable { case shared, mine }
    /// Whether this app shares now.
    public var isSharing: Bool { on }
    /// This build is signed for the shared place.
    public var canShare: Bool { if case .privateOnly = accounts.state { return false } else { return true } }
    /// The other apps that have used the shared place, by the names they gave.
    public var otherApps: [String] { accounts.usedBy.filter { $0 != accounts.words.app } }

    /// The joining stops. This app keeps every Mac it has, and the shared ones stay as they are for the other apps; what
    /// changes here from now on, a new scan too, is this app's alone.
    public func stopSharing() { accounts.setUse(.macs, false) }

    /// The joining starts again. Every Mac of either side is in both afterwards, also one that another app forgot meanwhile.
    public func startSharing(_ side: Side) {
        accounts.setUse(.macs, true)
        accounts.reload()
        join(side: side)
    }

    /// The Macs (this app's names for them) that `startSharing` has to choose a side for.
    public func differences() -> [String] {
        accounts.reload()
        profiles.capture()
        return profiles.profiles.filter { p in
            guard sharable(p), let r = accounts.macs.macs.first(where: { $0.id == book.links[p.id]?.record ?? p.id }) ?? accounts.macs.macs.first(where: { isSameMac(p, $0) }) else { return false }
            let theirs = pairing(r)
            return (!p.url.isEmpty && !r.address.isEmpty && !MacSet.sameAddress(p.url, r.address))
                || (!p.token.isEmpty && !r.token.reveal().isEmpty && p.token != r.token.reveal())
                || (withPairing && p.pairing != nil && theirs != nil && p.pairing != theirs)
        }.map(\.name)
    }

    // MARK: which Mac a pairing reaches

    private func reached(_ s: PhoneLink.Stored?) -> String? { withPairing ? s.flatMap { book.reaches?[$0.channel.pid] } : nil }
    private func isSameMac(_ p: BridgeProfile, _ r: MacRecord) -> Bool {
        if let m = reached(p.pairing), m == r.mac { return true }
        return MacSet.sameAddress(p.url, r.address)
    }

    /// Asks each pairing once which Mac it reaches, and joins again when one answered. One that did not answer (the Mac is
    /// off, or its bridge is too old to say) is asked again at a later joining.
    private func identify() {
        guard withPairing else { return }
        for p in profiles.profiles where !isPrivate(p) {
            guard let pid = p.pairing?.channel.pid, book.reaches?[pid] == nil,
                  askedAt[pid].map({ now().timeIntervalSince($0) >= Self.askAgain }) ?? true else { continue }
            askedAt[pid] = now()
            Task { [weak self, whichMac] in
                guard let id = await whichMac(p), let self else { return }
                self.book.reaches = (self.book.reaches ?? [:]).merging([pid: id]) { $1 }
                self.join()
            }
        }
    }

    /// `lan=1`: the part of the status only a paired device gets.
    static func askWhichMac(_ p: BridgeProfile, live: PhoneLink?) async -> String? {
        guard let s = p.pairing else { return nil }
        let link = live ?? PhoneLink(store: MemoryPhoneLinkStore(s))
        defer { if live == nil { link.forget() } }   // its listener closes; the store is memory only
        guard let a = try? await link.rpc(method: "GET", path: "/v1/status?app=chat&lan=1", app: "chat", body: nil), a.status == 200 else { return nil }
        return bridgeID(status: a.body)
    }
    nonisolated static func bridgeID(status: Data) -> String? {
        guard let id = (try? JSONSerialization.jsonObject(with: status) as? [String: Any])?["bridge"] as? String, (16...64).contains(id.count) else { return nil }
        return id
    }

    /// The app a Mac was added in, for the settings page; nil: nobody noted it.
    static func addedIn(_ p: BridgeProfile, _ accounts: Accounts, _ defaults: UserDefaults) -> String? {
        let book = defaults.data(forKey: bookKey).flatMap { try? JSONDecoder().decode(Book.self, from: $0) }
        let id = book?.links[p.id]?.record ?? p.id
        return (accounts.macs.macs.first { $0.id == id } ?? accounts.macs.macs.first { MacSet.sameAddress($0.address, p.url) })?.addedIn
    }

    /// The list changed in this app. A deleted Mac is noted now; the joining waits for the next turn, because the list may
    /// be in the middle of a change (a switch, an edit).
    private func edited(deleted: UUID?) {
        guard !joining else { return }
        if let deleted {
            let link = book.links[deleted]
            // the same Mac may be here twice: then it is still this app's
            let mac = reached(seen?[deleted]?.pairing)
            let twin = profiles.profiles.first { p in
                if let l = book.links[p.id] { return l.record == link?.record }
                return MacSet.sameAddress(p.url, seen?[deleted]?.url ?? "") || (mac != nil && reached(p.pairing) == mac)
            }
            if let twin { if let link, book.links[twin.id] == nil { book.links[twin.id] = link } }
            else if on { book.forget.insert(link?.record ?? deleted) }
            book.links[deleted] = nil; book.edits[deleted] = nil; seen?[deleted] = nil
        }
        guard !queued else { return }
        queued = true
        Task { [weak self] in self?.queued = false; self?.join() }
    }

    // MARK: the joining

    /// What one pass over the shared set decided. The pass can run again when another app wrote in between.
    private struct Pass {
        var links: [UUID: Book.Link] = [:]
        var update: [(profile: UUID, record: MacRecord)] = []
        var add: [MacRecord] = []
        var gone: [UUID] = []
        /// Came from another app, and is a Mac this app has an entry of its own for.
        var twins: [UUID] = []
    }

    /// Brings the two lists together. Does nothing while the shared place cannot be read or written: what changed here is
    /// kept and goes out the next time.
    public func join() { join(starting: false) }

    private func join(starting: Bool = false, side: Side? = nil) {
        guard started, !joining, on else { return }
        joining = true
        defer { joining = false }
        profiles.capture()   // the live one's settings may have been edited where the app keeps them
        let starting = starting || startOwed
        startOwed = starting && profiles.unread
        guard !profiles.unread else { return }   // its Macs are not known: nothing to join, and nothing was deleted
        noteEdits()
        if side != nil { book.edits = [:] }   // the answer decides, not the clock
        let t = now(), mine = profiles.profiles
        var pass: Pass?
        do { try accounts.changeMacs { pass = self.run(&$0, mine, at: t, side) } } catch { return }
        guard let pass else { return }
        guard apply(pass, starting: starting) else { return }
        seen = Dictionary(uniqueKeysWithValues: profiles.profiles.map { ($0.id, $0) })
        identify()
    }

    private func noteEdits() {
        guard let seen else { return }
        for p in profiles.profiles {
            guard let was = seen[p.id], let link = book.links[p.id], was.name != p.name || differs(was, p) else { continue }
            // later than what it was made on, also when the clock was set back
            let at = max(now(), link.changed.addingTimeInterval(0.001))
            book.edits[p.id] = Book.Edit(at: at, renamed: was.name != p.name || book.edits[p.id]?.renamed == true)
        }
    }
    private func differs(_ a: BridgeProfile, _ b: BridgeProfile) -> Bool {
        (a.url, a.token) != (b.url, b.token) || (withPairing && a.pairing != b.pairing)
    }

    private func sharable(_ p: BridgeProfile) -> Bool { !isPrivate(p) && (!p.url.isEmpty || (withPairing && p.pairing != nil)) }
    private func usable(_ r: MacRecord) -> Bool { !r.address.isEmpty || pairing(r) != nil }
    private func pairing(_ r: MacRecord) -> PhoneLink.Stored? {
        withPairing ? r.pairing.flatMap { try? JSONDecoder().decode(PhoneLink.Stored.self, from: $0) } : nil
    }
    private func same(_ p: BridgeProfile, _ r: MacRecord) -> Bool {
        (p.url, p.token) == (r.address, r.token.reveal()) && (!withPairing || p.pairing == pairing(r))
    }
    private func write(_ p: BridgeProfile, to r: inout MacRecord, at: Date) {
        r.address = p.url; r.token = Secret(p.token); r.changed = at
        if withPairing { r.pairing = p.pairing.flatMap { try? JSONEncoder().encode($0) }; r.mac = reached(p.pairing) }
    }

    /// What this app and the records know of which Mac a pairing reaches, told to each other.
    private func learn(_ set: inout MacSet, _ mine: [BridgeProfile]) {
        guard withPairing else { return }
        for i in set.macs.indices {
            guard let s = pairing(set.macs[i]) else { continue }
            if let m = reached(s) { if set.macs[i].mac != m { set.macs[i].mac = m } }
            else if let m = set.macs[i].mac, mine.contains(where: { $0.pairing?.channel.pid == s.channel.pid }) {
                book.reaches = (book.reaches ?? [:]).merging([s.channel.pid: m]) { $1 }
            }
        }
    }

    /// Two records of one Mac become one: the one with an address, else the one that changed last (every app picks the same).
    /// No marker is left: nobody forgot that Mac. Answers where each record that went is now.
    private func fold(_ set: inout MacSet) -> [UUID: UUID] {
        guard withPairing else { return [:] }
        var moved: [UUID: UUID] = [:]
        for (_, same) in Dictionary(grouping: set.macs.filter { $0.mac != nil }, by: { $0.mac! }) where same.count > 1 {
            let best = same.min { a, b in
                if a.address.isEmpty != b.address.isEmpty { return b.address.isEmpty }
                return a.changed != b.changed ? a.changed > b.changed : a.id.uuidString < b.id.uuidString
            }!
            for r in same where r.id != best.id { moved[r.id] = best.id }
        }
        if !moved.isEmpty { set.macs.removeAll { moved[$0.id] != nil } }
        return moved
    }

    /// In an older book: another app's record, taken in with its notifications off and not changed since.
    private func cameFromAnother(_ p: BridgeProfile) -> Bool {
        guard let l = book.links[p.id] else { return false }
        return l.came ?? (l.record != p.id && !l.apart && !p.push)
    }

    private func run(_ set: inout MacSet, _ mine: [BridgeProfile], at t: Date, _ side: Side?) -> Pass {
        var pass = Pass()
        for id in book.forget { set.forget(id, now: t) }
        learn(&set, mine)
        let moved = fold(&set), live = profiles.activeID
        // Where two entries here are one Mac, the first of these speaks for it: the live one, then this app's own.
        func rank(_ p: BridgeProfile) -> Int { p.id == live ? 0 : cameFromAnother(p) ? 3 : book.links[p.id] != nil ? 1 : 2 }
        let mine = mine.enumerated().sorted { (rank($0.element), $0.offset) < (rank($1.element), $1.offset) }.map(\.element)
        var spoken = Set<UUID>()   // records this app has a profile for
        for p in mine {
            let link = book.links[p.id]
            // A record made here carries the profile's own id, so it is found again after the settings were lost.
            let known = link.map { moved[$0.record] ?? $0.record } ?? p.id
            if side != nil { set.forgotten[known] = nil }   // still in this app's list: sharing again brings it back
            let at = set.macs.firstIndex { $0.id == known }
                ?? (set.forgotten[known] == nil && sharable(p) ? set.macs.firstIndex { isSameMac(p, $0) } : nil)
            if let i = at {
                // a record made here has the profile's own id: an older version of this app did not write its name
                if set.macs[i].addedIn == nil, known == p.id, !cameFromAnother(p) { set.macs[i].addedIn = accounts.words.app }
                let r = set.macs[i]
                if spoken.contains(r.id) {
                    if let link {
                        if cameFromAnother(p), p.id != live { pass.twins.append(p.id) }
                        else { pass.links[p.id] = Book.Link(record: r.id, changed: r.changed, apart: true, paired: link.paired, came: link.came) }
                    }
                    continue   // the same Mac twice in this app: one of them is shared
                }
                pass.links[p.id] = meet(p, &set.macs[i], link?.record == r.id ? link : nil, at: t, side, &pass)
                pass.links[p.id]?.came = link == nil ? false : cameFromAnother(p)
                spoken.insert(r.id)
            } else if set.forgotten[known] != nil {
                pass.gone.append(p.id)
            } else if sharable(p) {
                // Added just now, or the one in use at the first joining: now. Another one: nobody knows when.
                let at = seen != nil || p.id == live ? t : p.pairing?.pairedAt ?? Date(timeIntervalSince1970: 0)
                var r = MacRecord(id: known, name: p.name, address: "", token: Secret(""), addedIn: cameFromAnother(p) ? nil : accounts.words.app)
                write(p, to: &r, at: at)
                set.macs.append(r)
                pass.links[p.id] = self.link(r)
                pass.links[p.id]?.came = link == nil ? false : cameFromAnother(p)
                spoken.insert(r.id)
            }
        }
        let taken = spoken.union(book.links.values.map { moved[$0.record] ?? $0.record })
        pass.add = set.macs.filter { !taken.contains($0.id) && usable($0) }
        return pass
    }

    private func link(_ r: MacRecord, apart: Bool = false) -> Book.Link { Book.Link(record: r.id, changed: r.changed, apart: apart, paired: pairing(r) != nil) }

    /// One profile and its record: whichever changed last goes to the other side, or the side the person chose.
    /// `known`: how they were when they last met; nil: they never did.
    private func meet(_ p: BridgeProfile, _ r: inout MacRecord, _ known: Book.Link?, at t: Date, _ side: Side?, _ pass: inout Pass) -> Book.Link {
        let newer = max(t, r.changed.addingTimeInterval(0.001))
        if known == nil || side != nil, sharable(p) {   // neither side's only way to the Mac is lost to the other's
            if r.address.isEmpty, !p.url.isEmpty { r.address = p.url; r.token = Secret(p.token); r.changed = newer }
        }
        if let side, sharable(p) {
            if side == .mine {
                let theirs = r
                write(p, to: &r, at: newer)
                if p.url.isEmpty { r.address = theirs.address; r.token = theirs.token }
                if r.token.reveal().isEmpty { r.token = theirs.token }
                if p.pairing == nil { r.pairing = theirs.pairing; r.mac = theirs.mac }
            } else {
                if r.token.reveal().isEmpty, !p.token.isEmpty { r.token = Secret(p.token); r.changed = newer }
                if withPairing, let mine = p.pairing, pairing(r) == nil { r.pairing = try? JSONEncoder().encode(mine); r.mac = reached(mine); r.changed = newer }
            }
            if !same(p, r) { pass.update.append((p.id, r)) }
            return link(r)
        }
        let edit = book.edits[p.id]
        if let edit, edit.at > r.changed {
            if edit.renamed { r.name = p.name }
            if sharable(p), !same(p, r) { write(p, to: &r, at: edit.at) }
            return link(r)
        }
        if same(p, r) || !usable(r) { return link(r) }
        if let known, r.changed <= known.changed {
            if known.apart || !sharable(p) { return known }
            write(p, to: &r, at: newer)   // edited while no joining was running
            return link(r)
        }
        if known == nil, sharable(p) {   // the first time these two meet
            if r.token.reveal().isEmpty, !p.token.isEmpty {
                let theirs = r.pairing, reaches = r.mac
                write(p, to: &r, at: newer)
                if withPairing, r.pairing == nil { r.pairing = theirs; r.mac = reaches }
                if !same(p, r) { pass.update.append((p.id, r)) }
                return link(r)
            }
            if !p.token.isEmpty, p.token != r.token.reveal() { return link(r, apart: true) }
            if let a = p.pairing, let b = pairing(r), a != b { return link(r, apart: true) }   // both work: the next scan decides
        }
        // The record is newer. It has no pairing because nobody put one there yet (not because one was taken out): this app's goes along.
        if withPairing, let mine = p.pairing, pairing(r) == nil, known?.paired != true { r.pairing = try? JSONEncoder().encode(mine); r.mac = reached(mine); r.changed = newer }
        pass.update.append((p.id, r))
        return link(r)
    }

    /// False: this app's list could not be kept now, and nothing is noted as joined.
    private func apply(_ pass: Pass, starting: Bool) -> Bool {
        let before = profiles.active
        let noMac = !builtInMac && profiles.profiles.allSatisfy { (isPrivate($0) && $0.id != before.id) || ($0.url.isEmpty && $0.token.isEmpty && $0.pairing == nil) }
        var links = pass.links
        var added: [(profile: UUID, changed: Date)] = []
        let kept = profiles.take { l in
            for u in pass.update {
                guard let i = l.profiles.firstIndex(where: { $0.id == u.profile }) else { continue }
                let r = u.record, was = l.profiles[i]
                l.profiles[i].url = r.address; l.profiles[i].token = r.token.reveal()
                // none in the record: taken out in another app. The Mac's way through the relay is gone for all, so this app's goes too.
                if withPairing { l.profiles[i].pairing = pairing(r) }
                // an address the app found by itself stays one it may look for again (BridgeProfiles.learnAddress)
                if was.url == was.lan, DirectRediscovery.lanLiteral(r.address) { l.profiles[i].lan = r.address }
            }
            for r in pass.add {
                var p = BridgeProfile(name: profiles.uniqueName(r.name, fallback: "Mac", among: l.profiles), url: r.address, token: r.token.reveal(), pairing: pairing(r), push: false)
                p.viaRelay = p.url.isEmpty
                l.profiles.append(p)
                links[p.id] = link(r); links[p.id]?.came = true
                added.append((p.id, r.changed))
            }
        }
        guard kept else { return false }
        if noMac, let newest = added.max(by: { $0.changed < $1.changed }) { profiles.switchTo(newest.profile) }
        leave(pass.gone, starting: starting, &links)
        // not `onForgotten`: the Mac still has this device, by the entry that stays
        if !pass.twins.isEmpty { profiles.take { l in l.profiles.removeAll { pass.twins.contains($0.id) } } }
        let pids = Set(profiles.profiles.compactMap { $0.pairing?.channel.pid })
        book = Book(links: links, reaches: book.reaches?.filter { pids.contains($0.key) })
        let after = profiles.active
        if after.id != before.id || after.url != before.url || after.token != before.token || after.pairing != before.pairing { onLiveChanged?() }
        return true
    }

    /// Takes out the profiles whose Mac was forgotten in another app. The live one stays until the next start, and then the
    /// Mac that changed last takes its place.
    private func leave(_ gone: [UUID], starting: Bool, _ links: inout [UUID: Book.Link]) {
        guard !gone.isEmpty else { return }
        if gone.contains(profiles.activeID) {
            if starting {
                let rest = profiles.profiles.filter { !gone.contains($0.id) }
                if let next = rest.max(by: { links[$0.id]?.changed ?? .distantPast < links[$1.id]?.changed ?? .distantPast }) { profiles.switchTo(next.id) }
                else {
                    let empty = BridgeProfile(name: "My Mac")
                    profiles.take { $0.profiles.append(empty) }
                    profiles.switchTo(empty.id)
                }
            } else if let l = book.links[profiles.activeID] {
                links[profiles.activeID] = l   // still known as forgotten
            }
        }
        let out = profiles.profiles.filter { gone.contains($0.id) && $0.id != profiles.activeID }
        profiles.take { l in l.profiles.removeAll { p in out.contains { $0.id == p.id } } }
        for p in out { onForgotten?(p) }
    }
}
