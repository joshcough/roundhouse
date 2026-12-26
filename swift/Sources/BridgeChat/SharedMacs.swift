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

    let accounts: Accounts
    let profiles: BridgeProfiles
    let defaults: UserDefaults
    let builtInMac: Bool
    let withPairing: Bool
    let now: () -> Date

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
        }
        struct Edit: Codable, Equatable { var at: Date; var renamed = false }
        var links: [UUID: Link] = [:]
        /// Changed or deleted here and not yet in the shared place (it could not be written).
        var edits: [UUID: Edit] = [:]
        var forget: Set<UUID> = []
    }
    static let bookKey = "sharedMacs.1"
    private var book: Book { didSet { if book != oldValue, let d = try? JSONEncoder().encode(book) { defaults.set(d, forKey: Self.bookKey) } } }
    /// The profiles as they were after the last joining; nil: not joined since this start.
    private var seen: [UUID: BridgeProfile]?
    private var started = false, joining = false, queued = false
    private var pairingWatch: AnyCancellable?

    /// `builtInMac`: this build has an address of its own for the profile without one, so that profile is a Mac too and the
    /// app never leaves it by itself.
    /// `withPairing`: false in an app that never goes through the relay.
    public convenience init(accounts: Accounts, profiles: BridgeProfiles, builtInMac: Bool = false, withPairing: Bool = SharedMacs.sharesRelayPairing) {
        self.init(accounts: accounts, profiles: profiles, builtInMac: builtInMac, withPairing: withPairing, now: Date.init)
    }
    init(accounts: Accounts, profiles: BridgeProfiles, builtInMac: Bool = false, withPairing: Bool, now: @escaping () -> Date) {
        self.accounts = accounts; self.profiles = profiles; self.builtInMac = builtInMac; self.withPairing = withPairing; self.now = now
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
        accounts.reload()
        join(starting: true)
    }

    /// The person's switch for the Macs in this app, and a build that really has a shared place.
    var on: Bool {
        if case .privateOnly = accounts.state { return false }
        return accounts.use(.macs)
    }

    /// The list changed in this app. A deleted Mac is noted now; the joining waits for the next turn, because the list may
    /// be in the middle of a change (a switch, an edit).
    private func edited(deleted: UUID?) {
        guard !joining else { return }
        if let deleted {
            let link = book.links[deleted]
            // the same Mac may be here twice: then it is still this app's
            let twin = profiles.profiles.first { p in book.links[p.id] == nil && MacSet.sameAddress(p.url, seen?[deleted]?.url ?? "") }
            if let twin { if let link { book.links[twin.id] = link } }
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
    }

    /// Brings the two lists together. Does nothing while the shared place cannot be read or written: what changed here is
    /// kept and goes out the next time.
    public func join() { join(starting: false) }

    private func join(starting: Bool) {
        guard started, !joining, on else { return }
        joining = true
        defer { joining = false }
        profiles.capture()   // the live one's settings may have been edited where the app keeps them
        noteEdits()
        let t = now(), mine = profiles.profiles
        var pass: Pass?
        do { try accounts.changeMacs { pass = self.run(&$0, mine, at: t) } } catch { return }
        guard let pass else { return }
        apply(pass, starting: starting)
        seen = Dictionary(uniqueKeysWithValues: profiles.profiles.map { ($0.id, $0) })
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

    private func sharable(_ p: BridgeProfile) -> Bool { !p.url.isEmpty || (withPairing && p.pairing != nil) }
    private func usable(_ r: MacRecord) -> Bool { !r.address.isEmpty || pairing(r) != nil }
    private func pairing(_ r: MacRecord) -> PhoneLink.Stored? {
        withPairing ? r.pairing.flatMap { try? JSONDecoder().decode(PhoneLink.Stored.self, from: $0) } : nil
    }
    private func same(_ p: BridgeProfile, _ r: MacRecord) -> Bool {
        (p.url, p.token) == (r.address, r.token.reveal()) && (!withPairing || p.pairing == pairing(r))
    }
    private func write(_ p: BridgeProfile, to r: inout MacRecord, at: Date) {
        r.address = p.url; r.token = Secret(p.token); r.changed = at
        if withPairing { r.pairing = p.pairing.flatMap { try? JSONEncoder().encode($0) } }
    }

    private func run(_ set: inout MacSet, _ mine: [BridgeProfile], at t: Date) -> Pass {
        var pass = Pass()
        for id in book.forget { set.forget(id, now: t) }
        var taken = Set(book.links.values.map(\.record))   // records this app has a profile for
        for p in mine {
            // A record made here carries the profile's own id, so it is found again after the settings were lost.
            let known = book.links[p.id]?.record ?? p.id
            if let i = set.macs.firstIndex(where: { $0.id == known }) {
                pass.links[p.id] = meet(p, &set.macs[i], at: t, &pass)
            } else if set.forgotten[known] != nil {
                pass.gone.append(p.id)
            } else if sharable(p) {
                if book.links[p.id] == nil, let i = set.macs.firstIndex(where: { MacSet.sameAddress($0.address, p.url) }) {
                    if taken.contains(set.macs[i].id) { continue }   // the same Mac twice in this app: one of them is shared
                    pass.links[p.id] = meet(p, &set.macs[i], at: t, &pass)
                } else {
                    // Added just now, or the one in use at the first joining: now. Another one: nobody knows when.
                    let at = seen != nil || p.id == profiles.activeID ? t : p.pairing?.pairedAt ?? Date(timeIntervalSince1970: 0)
                    var r = MacRecord(id: known, name: p.name, address: "", token: Secret(""))
                    write(p, to: &r, at: at)
                    set.macs.append(r)
                    pass.links[p.id] = link(r)
                }
            }
            if let l = pass.links[p.id] { taken.insert(l.record) }
        }
        pass.add = set.macs.filter { !taken.contains($0.id) && usable($0) }
        return pass
    }

    private func link(_ r: MacRecord, apart: Bool = false) -> Book.Link { Book.Link(record: r.id, changed: r.changed, apart: apart, paired: pairing(r) != nil) }

    /// One profile and its record: whichever changed last goes to the other side.
    private func meet(_ p: BridgeProfile, _ r: inout MacRecord, at t: Date, _ pass: inout Pass) -> Book.Link {
        let edit = book.edits[p.id]
        if let edit, edit.at > r.changed {
            if edit.renamed { r.name = p.name }
            if sharable(p), !same(p, r) { write(p, to: &r, at: edit.at) }
            return link(r)
        }
        let known = book.links[p.id], newer = max(t, r.changed.addingTimeInterval(0.001))
        if same(p, r) || !usable(r) { return link(r) }
        if let known, r.changed <= known.changed {
            if known.apart || !sharable(p) { return known }
            write(p, to: &r, at: newer)   // edited while no joining was running
            return link(r)
        }
        if known == nil, sharable(p) {   // the first time these two meet
            if r.token.reveal().isEmpty, !p.token.isEmpty {
                let theirs = r.pairing
                write(p, to: &r, at: newer)
                if withPairing, r.pairing == nil { r.pairing = theirs }
                if !same(p, r) { pass.update.append((p.id, r)) }
                return link(r)
            }
            if !p.token.isEmpty, p.token != r.token.reveal() { return link(r, apart: true) }
            if let a = p.pairing, let b = pairing(r), a != b { return link(r, apart: true) }   // both work: the next scan decides
        }
        // The record is newer. It has no pairing because nobody put one there yet (not because one was taken out): this app's goes along.
        if withPairing, let mine = p.pairing, pairing(r) == nil, known?.paired != true { r.pairing = try? JSONEncoder().encode(mine); r.changed = newer }
        pass.update.append((p.id, r))
        return link(r)
    }

    private func apply(_ pass: Pass, starting: Bool) {
        let before = profiles.active
        let noMac = !builtInMac && profiles.profiles.allSatisfy { $0.url.isEmpty && $0.token.isEmpty && $0.pairing == nil }
        var links = pass.links
        var added: [(profile: UUID, changed: Date)] = []
        profiles.take { l in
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
                links[p.id] = link(r)
                added.append((p.id, r.changed))
            }
        }
        if noMac, let newest = added.max(by: { $0.changed < $1.changed }) { profiles.switchTo(newest.profile) }
        leave(pass.gone, starting: starting, &links)
        book = Book(links: links)
        let after = profiles.active
        if after.id != before.id || after.url != before.url || after.token != before.token || after.pairing != before.pairing { onLiveChanged?() }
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
