import Foundation
import Observation

/// The sign-ins every app of the team shares on one device: the AI key, GitHub and the Macs, and this app's own switch for
/// each. Make one per app, with `AccountsStores.forThisApp()`, and call `moveIn` once at the start.
///
/// GitHub's sign-in and repos, and the joining of the Macs with an app's own list, are built on this in later steps.
@MainActor @Observable
public final class Accounts {
    public enum State: Equatable, Sendable {
        case ready
        /// Something could not be read yet; what was read before stays. `reload()` tries again.
        case lockedForNow
        /// This build has no shared place: its accounts are kept for this app alone. The reason, in words to show.
        case privateOnly(String)
    }

    public private(set) var ai: AIAccount?
    public private(set) var github: GitHubAccount?
    public private(set) var macs = MacSet()
    /// The apps that have used the shared place, by the names they gave.
    public private(set) var usedBy: [String] = []
    public private(set) var state: State = .ready
    /// Accounts that are there in a shape this version cannot read. They are never overwritten by themselves.
    public private(set) var unreadable: Set<AccountSlot> = []
    /// This app's old sign-ins that are not the shared ones: the person chooses (`settle`).
    public internal(set) var different: [OldDifference] = []

    public let words: AppWords
    let defaults: UserDefaults
    @ObservationIgnored private(set) var store: AccountsStore
    @ObservationIgnored private let notice: AccountsNotice?
    @ObservationIgnored var old = OldItems()
    @ObservationIgnored private var privateWhy: String?
    private var switchedOff: Set<AccountSlot> = []
    /// Runs after a `reload()` that came by itself: this app came to the front, or another app changed something.
    @ObservationIgnored public var onHeard: (@MainActor () -> Void)?

    /// `defaults` keeps this app's switches and what has been moved in: never an account.
    public convenience init(store: AccountsStore, words: AppWords, defaults: UserDefaults = .standard) {
        self.init(store: store, words: words, defaults: defaults, notice: store is KeychainAccountsStore ? DarwinNotice() : nil)
    }
    init(store: AccountsStore, words: AppWords, defaults: UserDefaults, notice: AccountsNotice?) {
        self.store = store; self.words = words; self.defaults = defaults; self.notice = notice
        if let k = store as? KeychainAccountsStore, k.group == nil { privateWhy = "This build names no shared place." }
        switchedOff = Set(AccountSlot.allCases.filter { defaults.object(forKey: Self.useKey($0)) as? Bool == false })
        reload()
        notice?.listen { [weak self] in self?.reload(); self?.onHeard?() }
    }

    // MARK: this app's switches

    private static func useKey(_ slot: AccountSlot) -> String { "accounts.use." + slot.rawValue }
    /// "Use it in this app". On until it is turned off; the account itself stays for the other apps.
    public func use(_ slot: AccountSlot) -> Bool { !switchedOff.contains(slot) }
    public func setUse(_ slot: AccountSlot, _ on: Bool) {
        if on { switchedOff.remove(slot) } else { switchedOff.insert(slot) }
        defaults.set(on, forKey: Self.useKey(slot))
    }

    // MARK: reading

    /// Reads everything again: another app may have changed it. Runs by itself when this app comes to the front and when
    /// another app says it changed something.
    public func reload() {
        var locked = false
        unreadable = []
        func take<T: Decodable>(_ slot: AccountSlot, _ type: T.Type, _ set: (T?) -> Void) {
            do { set(try load(slot, type)) }
            catch AccountsError.locked { locked = true }   // what is on the screen stays
            catch AccountsError.unreadable { unreadable.insert(slot); set(nil) }
            catch {}                                       // a keychain hiccup: what was read before stays
        }
        take(.ai, AIAccount.self) { if ai != $0 { ai = $0 } }
        take(.github, GitHubAccount.self) { if github != $0 { github = $0 } }
        take(.macs, MacSet.self) { let m = $0 ?? MacSet(); if macs != m { macs = m } }
        take(.apps, [String].self) { let a = $0 ?? []; if usedBy != a { usedBy = a } }
        if !locked, !unreadable.contains(.apps), !usedBy.contains(words.app) {
            let all = usedBy + [words.app]
            if (try? save(.apps, all)) != nil { usedBy = all }
        }
        let now: State = privateWhy.map(State.privateOnly) ?? (locked ? .lockedForNow : .ready)
        if state != now { state = now }
    }

    /// One call to the store. A build that turns out not to be signed for the group goes on with its own part of the keychain.
    private func attempt<T>(_ f: (AccountsStore) throws -> T) throws -> T {
        do { return try f(store) }
        catch AccountsError.notSignedForGroup {
            guard let k = store as? KeychainAccountsStore, k.group != nil else { throw AccountsError.notSignedForGroup }
            store = KeychainAccountsStore.privateToApp(keychain: k.keychain)
            let why = AccountsError.notSignedForGroup.errorDescription ?? ""
            privateWhy = why; state = .privateOnly(why)
            return try f(store)
        }
    }
    func load<T: Decodable>(_ slot: AccountSlot, _ type: T.Type) throws -> T? {
        guard let d = try attempt({ try $0.read(slot) }) else { return nil }
        do { return try JSONDecoder().decode(type, from: d) } catch { throw AccountsError.unreadable(slot) }   // never the decoder's words: they can quote the item
    }
    private func save<T: Encodable>(_ slot: AccountSlot, _ value: T) throws {
        let d = try JSONEncoder().encode(value)
        try attempt { try $0.write(slot, d) }
        unreadable.remove(slot)
        notice?.post()
    }
    private func clear(_ slot: AccountSlot) throws {
        try attempt { try $0.remove(slot) }
        unreadable.remove(slot)
        notice?.post()
    }

    var isPrivate: Bool { privateWhy != nil }

    // MARK: changing

    /// A new key, in every app. It takes the place of the one there.
    public func saveAI(_ a: AIAccount) throws { try putAI(a); settleOld(.ai) }
    /// Takes the key out of every app.
    public func removeAI() throws { try clear(.ai); ai = nil; settleOld(.ai) }
    func putAI(_ a: AIAccount) throws { try save(.ai, a); ai = a }

    func putGitHub(_ a: GitHubAccount) throws { try save(.github, a); github = a }
    /// Takes GitHub out of every app. GitHub itself still lists the sign-in until the person revokes it there.
    public func signOutGitHub() throws { try clear(.github); github = nil; settleOld(.github) }

    /// Changes the shared Macs: reads them again, applies `edit`, counts and writes. When another app wrote in between it
    /// starts over, so `edit` can run more than once.
    public func changeMacs(_ edit: (inout MacSet) -> Void) throws {
        for _ in 0..<5 {
            let before = try load(.macs, MacSet.self) ?? MacSet()
            var next = before
            edit(&next)
            next.dropOldMarkers(now: Date())
            next.count = before.count
            if next == before { macs = before; return }
            next.count += 1
            guard try load(.macs, MacSet.self)?.count ?? 0 == before.count else { continue }
            try save(.macs, next)
            macs = next
            return
        }
        throw AccountsError.busy
    }

    /// Takes every account out of every app. One that cannot be removed does not stop the others; the first error is thrown
    /// at the end. The Macs leave their markers, so an app that still has one does not bring it back.
    public func signOutEverything() throws {
        var first: Error?
        func attemptEach(_ f: () throws -> Void) { do { try f() } catch { first = first ?? error } }
        attemptEach(removeAI)
        attemptEach(signOutGitHub)
        attemptEach {
            do { try changeMacs { set in for m in set.macs { set.forget(m.id) } } }
            catch AccountsError.unreadable { try clear(.macs); macs = MacSet() }
            settleOld(.macs)
        }
        if let first { throw first }
    }

    // MARK: the self-check

    /// One line for a dev build's Settings: "Shared place: ready, 3 accounts". In a keychain store it also writes, reads
    /// and removes a made-up item. It never names or shows an account.
    public func selfCheck() -> String {
        reload()
        if case .privateOnly(let why) = state { return "Shared place: not used. " + why }
        do { try attempt { try ($0 as? KeychainAccountsStore)?.check() } }
        catch AccountsError.locked { return "Shared place: not readable now" }
        catch { return "Shared place: check failed. " + ((error as? AccountsError)?.errorDescription ?? "") }
        switch state {
        case .privateOnly(let why): return "Shared place: not used. " + why
        case .lockedForNow: return "Shared place: not readable now"
        case .ready:
            let n = (ai == nil ? 0 : 1) + (github == nil ? 0 : 1) + macs.macs.count
            return "Shared place: ready, \(n) account\(n == 1 ? "" : "s")" + (unreadable.isEmpty ? "" : ", \(unreadable.count) not readable by this version")
        }
    }
}
