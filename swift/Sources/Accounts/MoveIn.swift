import Foundation
import Security

/// One place where this app kept a sign-in before the apps shared them. It is only ever read.
public struct OldPlace: Sendable {
    public enum Value: Sendable {
        case ai(AIAccount), github(GitHubAccount), macs([MacRecord])
    }
    /// Names the place in this app's settings (`accountsMoved.1.<id>`): keep it the same in every version.
    public let id: String
    public let slot: AccountSlot
    let read: @Sendable () throws -> Value?

    /// `key` gives the old key, nil when there is none, and must throw when it cannot be read now: `OldPlace.keychainText`
    /// does. `company` is that key's company.
    public static func ai(_ id: String, addedIn: String, company: @escaping @Sendable () -> String?, key: @escaping @Sendable () throws -> String?) -> OldPlace {
        OldPlace(id: id, slot: .ai) {
            guard let k = try key(), !k.isEmpty, let c = company(), !c.isEmpty else { return nil }
            return .ai(AIAccount(company: c, key: Secret(k), addedIn: addedIn))
        }
    }
    /// A pasted token. Its account's name is asked from GitHub later.
    public static func gitHub(_ id: String, token: @escaping @Sendable () throws -> String?) -> OldPlace {
        OldPlace(id: id, slot: .github) {
            guard let t = try token(), !t.isEmpty else { return nil }
            return .github(GitHubAccount(login: "", kind: .pasted, token: Secret(t)))
        }
    }
    public static func macs(_ id: String, _ records: @escaping @Sendable () throws -> [MacRecord]) -> OldPlace {
        OldPlace(id: id, slot: .macs) {
            let r = try records().filter { !$0.address.isEmpty }
            return r.isEmpty ? nil : .macs(r)
        }
    }

    /// Text in this app's own part of the keychain: nil when there is none, an error when it is there and cannot be read
    /// now. (A reader that gives nil for both would make a locked device look like "nothing to move".)
    public static func keychainText(service: String, account: String) throws -> String? {
        try keychainText(service: service, account: account, keychain: SystemKeychain())
    }
    static func keychainText(service: String, account: String, keychain: Keychain) throws -> String? {
        let r = keychain.copy([kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account,
                               kSecReturnData as String: true, kSecMatchLimit as String: kSecMatchLimitOne])
        if r.status == errSecItemNotFound { return nil }
        guard r.status == errSecSuccess else { throw AccountsError(r.status) }
        return r.data.flatMap { String(data: $0, encoding: .utf8) }
    }
}

/// This app's old places, in the order they are tried.
public struct OldItems: Sendable {
    public var places: [OldPlace]
    public init(_ places: [OldPlace] = []) { self.places = places }
}

/// What `moveIn` did, by place. It holds no account.
public struct MoveReport: Equatable, Sendable {
    public enum Outcome: String, Equatable, Sendable {
        case copied          // the shared place had none (or, for Macs, lacked some)
        case same            // the shared place has it already
        case different       // both have one: the shared one is used and the person chooses
        case nothing         // nothing in the old place
        case doneBefore
        case notNow          // locked, or the shared one cannot be read: tried again at the next start
    }
    public struct Line: Equatable, Sendable { public let place: String; public let slot: AccountSlot; public let outcome: Outcome }
    public var lines: [Line] = []
    public subscript(place: String) -> Outcome? { lines.first { $0.place == place }?.outcome }
}

/// "This app had its own key": an old sign-in that is not the shared one.
public struct OldDifference: Equatable, Identifiable, Sendable {
    /// The old place's id.
    public let id: String
    public let slot: AccountSlot
    /// The old key's company; nil for GitHub.
    public let company: String?
}

extension Accounts {
    /// Brings this app's old sign-ins to the shared place. Call it at every start: each place is copied once. The old items
    /// and settings are only read, never changed, so an older version of the app still finds everything.
    @discardableResult
    public func moveIn(_ old: OldItems) -> MoveReport {
        self.old = old
        different = []
        var report = MoveReport()
        for p in old.places { report.lines.append(.init(place: p.id, slot: p.slot, outcome: move(p))) }
        return report
    }

    // A build without the shared place marks its places apart, so they still move when it is signed for it. "seen": the old
    // one differed once, so from then on only the person's choice moves it, also when the shared one has been removed since.
    private func doneKey(_ place: String) -> String { "accountsMoved.1." + (isPrivate ? "private." : "") + place }
    private func seenKey(_ place: String) -> String { doneKey(place) + ".different" }

    private func move(_ p: OldPlace) -> MoveReport.Outcome {
        do {
            // The shared side first: it settles whether this build has a shared place, and so which marks to look at.
            enum Shared { case ai(AIAccount?), github(GitHubAccount?), macs(MacSet) }
            let shared: Shared
            switch p.slot {
            case .ai: shared = .ai(try load(.ai, AIAccount.self))
            case .github: shared = .github(try load(.github, GitHubAccount.self))
            case .macs: shared = .macs(try load(.macs, MacSet.self) ?? MacSet())
            case .apps, .server, .answers: return .nothing
            }
            if defaults.bool(forKey: doneKey(p.id)) { return .doneBefore }
            guard let value = try p.read() else { return .nothing }

            switch (value, shared) {
            case (.ai(let mine), .ai(let theirs)):
                if let theirs, theirs.company == mine.company, theirs.key == mine.key { return done(p, .same) }
                if theirs != nil || defaults.bool(forKey: seenKey(p.id)) { return differs(p, mine.company) }
                try putAI(mine)
                return done(p, .copied)
            case (.github(let mine), .github(let theirs)):
                if let theirs, theirs.token == mine.token { return done(p, .same) }
                if theirs != nil || defaults.bool(forKey: seenKey(p.id)) { return differs(p, nil) }
                try putGitHub(mine)
                return done(p, .copied)
            case (.macs(let mine), .macs(let theirs)):
                try changeMacs { $0.join(mine) }
                return done(p, macs == theirs ? .same : .copied)
            default: return .nothing
            }
        } catch { return .notNow }
    }
    private func done(_ p: OldPlace, _ o: MoveReport.Outcome) -> MoveReport.Outcome { defaults.set(true, forKey: doneKey(p.id)); return o }
    private func differs(_ p: OldPlace, _ company: String?) -> MoveReport.Outcome {
        defaults.set(true, forKey: seenKey(p.id))
        different.append(OldDifference(id: p.id, slot: p.slot, company: company))
        return .different
    }

    /// The person's answer: `useOld` "Use that one everywhere", else "Keep the shared one". The old item stays as it is.
    public func settle(_ d: OldDifference, useOld: Bool) throws {
        guard let p = old.places.first(where: { $0.id == d.id }) else { return }
        if useOld {
            switch try p.read() {
            case .ai(let a): try putAI(a)
            case .github(let g): try putGitHub(g)
            case .macs, nil: break
            }
        }
        defaults.set(true, forKey: doneKey(d.id))
        different.removeAll { $0.id == d.id }
    }

    /// The person set or removed this account themselves: this app's old ones no longer move in by themselves.
    func settleOld(_ slot: AccountSlot) {
        for p in old.places where p.slot == slot { defaults.set(true, forKey: doneKey(p.id)) }
        different.removeAll { $0.slot == slot }
    }
}
