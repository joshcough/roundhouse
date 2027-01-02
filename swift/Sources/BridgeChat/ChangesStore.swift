import Foundation
import Observation

/// One comment on a change (bridge/changes.mjs, #1977): the forge's words as the coordinator last saw them. `at` is epoch ms.
public struct ChangeComment: Codable, Equatable, Sendable {
    public var author: String
    public var text: String
    public var at: Double?
    public var `where`: String?
    public var resolved: Bool

    public init(author: String, text: String, at: Double? = nil, where w: String? = nil, resolved: Bool = false) {
        self.author = author; self.text = text; self.at = at; self.where = w; self.resolved = resolved
    }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        author = ((try? c.decodeIfPresent(String.self, forKey: .author)) ?? nil) ?? ""
        text = ((try? c.decodeIfPresent(String.self, forKey: .text)) ?? nil) ?? ""
        at = (try? c.decodeIfPresent(Double.self, forKey: .at)) ?? nil
        self.where = (try? c.decodeIfPresent(String.self, forKey: .where)) ?? nil
        resolved = ((try? c.decodeIfPresent(Bool.self, forKey: .resolved)) ?? nil) ?? false
    }
}

/// A change's comment counts and the newest few (at most 10).
public struct ChangeComments: Codable, Equatable, Sendable {
    public var open: Int
    public var total: Int
    public var latest: [ChangeComment]
    public init(open: Int, total: Int, latest: [ChangeComment] = []) { self.open = open; self.total = total; self.latest = latest }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        open = ((try? c.decodeIfPresent(Int.self, forKey: .open)) ?? nil) ?? 0
        total = ((try? c.decodeIfPresent(Int.self, forKey: .total)) ?? nil) ?? 0
        latest = ((try? c.decodeIfPresent([ChangeComment].self, forKey: .latest)) ?? nil) ?? []
    }
}

public struct ChangeApprovals: Codable, Equatable, Sendable {
    public var have: Int
    public var need: Int?
    public init(have: Int, need: Int? = nil) { self.have = have; self.need = need }
}

/// Auto-fix on one of his own rows (story #327, bridge/autofix.mjs autofixServed): served only while a fix to-do is queued
/// or running, or auto-fix gave up. `todo` is the fix row (the For you row after a give-up); `n` the try, `max` the cap.
public struct ChangeAutofix: Codable, Equatable, Sendable {
    /// queued | running | gave-up (an unknown word is drawn as queued: a fix to-do exists)
    public var state: String
    public var n: Int
    public var max: Int
    public var todo: Int
    public init(state: String, n: Int, max: Int = 3, todo: Int) { self.state = state; self.n = n; self.max = max; self.todo = todo }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        state = ((try? c.decodeIfPresent(String.self, forKey: .state)) ?? nil) ?? "queued"
        n = ((try? c.decodeIfPresent(Int.self, forKey: .n)) ?? nil) ?? 0
        max = ((try? c.decodeIfPresent(Int.self, forKey: .max)) ?? nil) ?? 3
        todo = try c.decode(Int.self, forKey: .todo)   // no to-do: no chip (the whole field is dropped)
    }
    public var gaveUp: Bool { state == "gave-up" }
    /// The chip's words, the web board's (ChangesAutofix.chipText): the state always in words, never colour alone.
    public var text: String {
        switch state {
        case "running": return "Auto-fix: Claude is fixing it (to-do #\(todo), try \(n) of \(max))"
        case "gave-up": return "Auto-fix gave up after \(max) tries: to-do #\(todo) is yours"
        default: return "Auto-fix: to-do #\(todo) waits for Claude (try \(n) of \(max))"
        }
    }
}

/// The top-level `autofix` of GET /v1/changes (story #327): the cap and the repos (owner/name) it is on for. Served once a
/// row of his or a switch exists; an older bridge serves none. The app only shows it: the switch is the Mac's board's.
public struct ChangesAutofix: Codable, Equatable, Sendable {
    public var max: Int
    public var repos: [String]
    public init(max: Int = 3, repos: [String] = []) { self.max = max; self.repos = repos }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        max = ((try? c.decodeIfPresent(Int.self, forKey: .max)) ?? nil) ?? 3
        repos = ((try? c.decodeIfPresent([String].self, forKey: .repos)) ?? nil) ?? []
    }
}

/// One merge request / pull request row as the bridge serves it (changesView): the stored row plus where it sits in the
/// tree (`depth`, `kids`, `orphan`, `then`) and why it needs a look. Every field but `id` may be missing (a newer or older
/// bridge); an unknown state is kept as its word and drawn as open.
public struct ChangeItem: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var ref: String
    public var repo: String?
    public var title: String
    public var url: String?
    public var source: String?
    public var target: String?
    public var parent: String?
    public var base: String?
    /// draft | open | merged | closed
    public var state: String
    /// running | passed | failed | canceled | none
    public var pipeline: String?
    public var conflicts: Bool
    public var approvals: ChangeApprovals?
    public var comments: ChangeComments?
    public var agent: String?
    public var agentLabel: String?
    public var author: String?
    public var updated: Double?
    public var created: Double?
    public var endedAt: Double?
    public var depth: Int
    public var kids: [String]
    public var orphan: String?
    /// Where it lands once its parents are in ("main"), served on a row under a tracked parent.
    public var then: String?
    /// Its parent merged and it is still open: "Ready to retarget to <to>".
    public var retargetTo: String?
    public var retarget: Bool
    /// Why it needs a look: comments, pipeline, conflicts, retarget, parent-closed. Empty = nothing.
    public var look: [String]
    /// Whose change it is to him (#1997): mine (his or his agents'), review (he is asked to review it), watch (open in a
    /// repo he watches). An older bridge serves none: mine.
    public var role: String
    /// #1998: on a row a filter matches that a pin keeps, why it is still here (wait, agent, keep, stack, kids) and which
    /// filter matched (repo, age). Both nil on every other row.
    public var pin: String?
    public var filtered: String?
    /// "Fix it" (#2006; to-do #195): the one chat message the bridge decided for this row (bridge/changes.mjs changeFix).
    /// Nil: no button. The app builds no message of its own.
    public var fix: String?
    /// Story #327: the repo key auto-fix's switch takes (owner/name), on his own live rows; and the chip's state.
    public var autofixRepo: String?
    public var autofix: ChangeAutofix?

    public var isReview: Bool { role == "review" }
    public var isWatch: Bool { role == "watch" }

    public var isLive: Bool { state != "merged" && state != "closed" }
    public var isDraft: Bool { state == "draft" }
    public var needsLook: Bool { !look.isEmpty }
    public var parentClosed: Bool { look.contains("parent-closed") }

    public init(id: String, title: String, state: String = "open", ref: String? = nil, repo: String? = nil, url: String? = nil,
                source: String? = nil, target: String? = nil, parent: String? = nil, pipeline: String? = nil, conflicts: Bool = false,
                approvals: ChangeApprovals? = nil, comments: ChangeComments? = nil, agent: String? = nil, agentLabel: String? = nil,
                updated: Double? = nil, endedAt: Double? = nil, depth: Int = 0, kids: [String] = [], orphan: String? = nil,
                then: String? = nil, retarget: Bool = false, retargetTo: String? = nil, look: [String] = [], role: String = "mine",
                pin: String? = nil, filtered: String? = nil, fix: String? = nil, autofixRepo: String? = nil, autofix: ChangeAutofix? = nil) {
        self.id = id; self.title = title; self.state = state; self.ref = ref ?? Self.defaultRef(id); self.repo = repo; self.url = url
        self.source = source; self.target = target; self.parent = parent; self.pipeline = pipeline; self.conflicts = conflicts
        self.approvals = approvals; self.comments = comments; self.agent = agent; self.agentLabel = agentLabel
        self.updated = updated; self.endedAt = endedAt; self.depth = depth; self.kids = kids; self.orphan = orphan
        self.then = then; self.retarget = retarget; self.retargetTo = retargetTo; self.look = look; self.role = role
        self.pin = pin; self.filtered = filtered; self.fix = fix; self.autofixRepo = autofixRepo; self.autofix = autofix
    }

    /// The id's trailing "!41" or "#18", else the id (the bridge's own default).
    public static func defaultRef(_ id: String) -> String {
        if let r = id.range(of: "[!#][0-9]+$", options: .regularExpression) { return String(id[r]) }
        return id
    }

    private enum Keys: String, CodingKey {
        case id, ref, repo, title, url, source, target, parent, base, state, pipeline, conflicts, approvals, comments, agent, agentLabel
        case author, updated, created, endedAt, depth, kids, orphan, then, retarget, look, role, pin, filtered, fix
        case autofixRepo, autofix
    }
    private struct Retarget: Decodable { var to: String? }
    private struct Fix: Codable { var text: String }

    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: Keys.self)
        func s(_ k: Keys) -> String? { (try? c.decodeIfPresent(String.self, forKey: k)) ?? nil }
        id = try c.decode(String.self, forKey: .id)
        ref = s(.ref) ?? Self.defaultRef(id)
        repo = s(.repo); title = s(.title) ?? ""; url = s(.url); source = s(.source); target = s(.target)
        parent = s(.parent); base = s(.base); state = s(.state) ?? "unknown"; pipeline = s(.pipeline)   // none sent: unknown, never open (convention audit B1)
        conflicts = ((try? c.decodeIfPresent(Bool.self, forKey: .conflicts)) ?? nil) ?? false
        approvals = (try? c.decodeIfPresent(ChangeApprovals.self, forKey: .approvals)) ?? nil
        comments = (try? c.decodeIfPresent(ChangeComments.self, forKey: .comments)) ?? nil
        agent = s(.agent); agentLabel = s(.agentLabel); author = s(.author)
        updated = (try? c.decodeIfPresent(Double.self, forKey: .updated)) ?? nil
        created = (try? c.decodeIfPresent(Double.self, forKey: .created)) ?? nil
        endedAt = (try? c.decodeIfPresent(Double.self, forKey: .endedAt)) ?? nil
        depth = max(0, ((try? c.decodeIfPresent(Int.self, forKey: .depth)) ?? nil) ?? 0)
        kids = ((try? c.decodeIfPresent([String].self, forKey: .kids)) ?? nil) ?? []
        orphan = s(.orphan); then = s(.then)
        let r = (try? c.decodeIfPresent(Retarget.self, forKey: .retarget)) ?? nil
        retarget = r != nil; retargetTo = r?.to
        look = ((try? c.decodeIfPresent([String].self, forKey: .look)) ?? nil) ?? []
        role = s(.role) ?? "unknown"   // the bridge always sends it; none: unknown, nobody's (no Fix it)
        pin = s(.pin); filtered = s(.filtered)
        fix = ((try? c.decodeIfPresent(Fix.self, forKey: .fix)) ?? nil)?.text
        autofixRepo = s(.autofixRepo)
        autofix = (try? c.decodeIfPresent(ChangeAutofix.self, forKey: .autofix)) ?? nil
    }
    public func encode(to e: Encoder) throws {
        var c = e.container(keyedBy: Keys.self)
        try c.encode(id, forKey: .id); try c.encode(ref, forKey: .ref); try c.encode(title, forKey: .title); try c.encode(state, forKey: .state)
        try c.encodeIfPresent(repo, forKey: .repo); try c.encodeIfPresent(url, forKey: .url)
        try c.encodeIfPresent(source, forKey: .source); try c.encodeIfPresent(target, forKey: .target)
        try c.encodeIfPresent(parent, forKey: .parent); try c.encodeIfPresent(base, forKey: .base)
        try c.encodeIfPresent(pipeline, forKey: .pipeline); if conflicts { try c.encode(true, forKey: .conflicts) }
        try c.encodeIfPresent(approvals, forKey: .approvals); try c.encodeIfPresent(comments, forKey: .comments)
        try c.encodeIfPresent(agent, forKey: .agent); try c.encodeIfPresent(agentLabel, forKey: .agentLabel)
        try c.encodeIfPresent(author, forKey: .author); try c.encodeIfPresent(updated, forKey: .updated)
        try c.encodeIfPresent(created, forKey: .created); try c.encodeIfPresent(endedAt, forKey: .endedAt)
        try c.encode(depth, forKey: .depth); if !kids.isEmpty { try c.encode(kids, forKey: .kids) }
        try c.encodeIfPresent(orphan, forKey: .orphan); try c.encodeIfPresent(then, forKey: .then)
        if !look.isEmpty { try c.encode(look, forKey: .look) }
        try c.encode(role, forKey: .role)   // always: a saved row read back without one would be unknown
        try c.encodeIfPresent(pin, forKey: .pin); try c.encodeIfPresent(filtered, forKey: .filtered)
        try c.encodeIfPresent(fix.map { Fix(text: $0) }, forKey: .fix)
        try c.encodeIfPresent(autofixRepo, forKey: .autofixRepo); try c.encodeIfPresent(autofix, forKey: .autofix)
    }
}

/// The words on screen, set by the coordinator (`--changes-names --one MR --many MRs [--review "To review"]`); 12
/// characters each, and the header over the rows he is asked to review (24; default "To review").
public struct ChangeNames: Codable, Equatable, Sendable {
    public var one: String
    public var many: String
    public var review: String?
    public init(one: String, many: String, review: String? = nil) { self.one = one; self.many = many; self.review = review }
}

/// One group of the open trees (#1997): his own (no header), the ones he is asked to review, the ones he watches.
public struct ChangeGroup: Equatable, Sendable {
    public var role: String
    public var rows: [ChangeItem]
}

/// The bridge's Changes filters (#1998): repos he ignores and the age limit in days (0 = off). Held by the bridge, edited from
/// Settings or the panel's funnel; never kept on the device.
public struct ChangeFilters: Codable, Equatable, Sendable {
    public var ignoreRepos: [String]
    public var maxAgeDays: Int
    public init(ignoreRepos: [String] = [], maxAgeDays: Int = 365) { self.ignoreRepos = ignoreRepos; self.maxAgeDays = maxAgeDays }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        ignoreRepos = ((try? c.decodeIfPresent([String].self, forKey: .ignoreRepos)) ?? nil) ?? []
        maxAgeDays = max(0, ((try? c.decodeIfPresent(Int.self, forKey: .maxAgeDays)) ?? nil) ?? 365)
    }
    /// The choices on screen: Off, 6 months, 1 year, 2 years.
    public static let ageChoices: [(days: Int, label: String)] = [(0, "Off"), (183, "6 months"), (365, "1 year"), (730, "2 years")]
    public static func ageLabel(_ days: Int) -> String { ageChoices.first { $0.days == days }?.label ?? "\(days) days" }
}

/// The filters' dry run (to-do #195): per patch, how many stored rows it would take out (and by which filter), and their ids.
public struct ChangeFiltersDryRun: Decodable, Equatable, Sendable {
    public struct Leave: Decodable, Equatable, Sendable {
        public var leave: Int
        public var repo: Int
        public var age: Int
        public var ids: [String]
    }
    public var last: Int
    public var leave: [Leave]
}

/// How many changes the filters keep out of the list, by reason (#1998): counts only.
public struct ChangeHidden: Codable, Equatable, Sendable {
    public var repo: Int
    public var age: Int
    public init(repo: Int = 0, age: Int = 0) { self.repo = repo; self.age = age }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        repo = max(0, ((try? c.decodeIfPresent(Int.self, forKey: .repo)) ?? nil) ?? 0)
        age = max(0, ((try? c.decodeIfPresent(Int.self, forKey: .age)) ?? nil) ?? 0)
    }
    public var total: Int { repo + age }
    /// "2 ignored, 1 old"
    public var reasons: String { [repo > 0 ? "\(repo) ignored" : nil, age > 0 ? "\(age) old" : nil].compactMap { $0 }.joined(separator: ", ") }
}

/// GET /v1/changes[?since=last]: every row in tree order, or `unchanged` when nothing moved since `last`. `filters` and
/// `hidden` (#1998) come on a full answer while the bridge has changes or filters (an older bridge: neither).
public struct ChangesPage: Decodable, Equatable, Sendable {
    public var last: Int
    public var changes: [ChangeItem]?
    public var unchanged: Bool?
    public var checkedAt: Double?
    public var names: ChangeNames?
    public var filters: ChangeFilters?
    public var hidden: ChangeHidden?
    /// Story #327: the cap and the repos auto-fix is on for (nil: an older bridge, or nothing of his yet).
    public var autofix: ChangesAutofix?
    public init(last: Int, changes: [ChangeItem]? = nil, unchanged: Bool? = nil, checkedAt: Double? = nil, names: ChangeNames? = nil,
                filters: ChangeFilters? = nil, hidden: ChangeHidden? = nil, autofix: ChangesAutofix? = nil) {
        self.last = last; self.changes = changes; self.unchanged = unchanged; self.checkedAt = checkedAt; self.names = names
        self.filters = filters; self.hidden = hidden; self.autofix = autofix
    }
    private enum CodingKeys: String, CodingKey { case last, changes, unchanged, checkedAt, names, filters, hidden, autofix }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        last = try c.decode(Int.self, forKey: .last)
        changes = try c.decodeIfPresent([ChangeItem].self, forKey: .changes)
        unchanged = try c.decodeIfPresent(Bool.self, forKey: .unchanged)
        checkedAt = try c.decodeIfPresent(Double.self, forKey: .checkedAt)
        names = try c.decodeIfPresent(ChangeNames.self, forKey: .names)
        filters = try c.decodeIfPresent(ChangeFilters.self, forKey: .filters)
        hidden = try c.decodeIfPresent(ChangeHidden.self, forKey: .hidden)
        autofix = (try? c.decodeIfPresent(ChangesAutofix.self, forKey: .autofix)) ?? nil   // a bad one never loses the page
    }
}

/// One change to the filters (#1998): repos to stop ignoring, repos to ignore, a new age. The bridge applies them in that
/// order; add and remove commute, so two devices never overwrite each other's list.
public struct ChangeFiltersPatch: Equatable, Sendable {
    public var ignoreAdd: [String] = []
    public var ignoreRemove: [String] = []
    public var maxAgeDays: Int?
    public init(ignoreAdd: [String] = [], ignoreRemove: [String] = [], maxAgeDays: Int? = nil) {
        self.ignoreAdd = ignoreAdd; self.ignoreRemove = ignoreRemove; self.maxAgeDays = maxAgeDays
    }
    var body: [String: Any] {
        var b: [String: Any] = [:]
        if !ignoreAdd.isEmpty { b["ignoreAdd"] = ignoreAdd }
        if !ignoreRemove.isEmpty { b["ignoreRemove"] = ignoreRemove }
        if let maxAgeDays { b["maxAgeDays"] = maxAgeDays }
        return b
    }
    /// The filters as they will be once the bridge takes this (shown at once; put back if the write fails).
    public func applied(to f: ChangeFilters) -> ChangeFilters {
        let gone = Set(ignoreRemove.map { $0.lowercased() })
        var list = f.ignoreRepos.filter { !gone.contains($0.lowercased()) }
        for e in ignoreAdd where !list.contains(where: { $0.lowercased() == e.lowercased() }) { list.append(e) }
        return ChangeFilters(ignoreRepos: list, maxAgeDays: maxAgeDays ?? f.maxAgeDays)
    }
}

extension BridgeClient {
    /// GET /v1/changes?since=: every change, or `unchanged`. Sent only after the bridge's hint (#1977).
    public func changes(since: Int) async throws -> ChangesPage {
        let (status, t) = try await exchange(request("GET", "/v1/changes?since=\(since)", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(ChangesPage.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }
    /// POST /v1/changes/filters/dry-run (to-do #195): what each patch would take out of the list, by the bridge's own rule
    /// and pins; nothing is changed.
    public func changeFiltersDryRun(_ patches: [ChangeFiltersPatch]) async throws -> ChangeFiltersDryRun {
        let body = try JSONSerialization.data(withJSONObject: ["patches": patches.map(\.body)])
        let (status, t) = try await exchange(request("POST", "/v1/changes/filters/dry-run", body: body, timeout: 10))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(ChangeFiltersDryRun.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }
    /// POST /v1/changes/filters (#1998): a patch; answers the whole list as GET /v1/changes does (the bridge has swept it).
    public func changeFilters(_ patch: ChangeFiltersPatch) async throws -> ChangesPage {
        let body = try JSONSerialization.data(withJSONObject: patch.body)
        let (status, t) = try await exchange(request("POST", "/v1/changes/filters", body: body, timeout: 10))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(ChangesPage.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }
}

/// Which panel the right-hand column's lower slot shows when the bridge has changes (#1977): To do or Changes.
public enum LowerSlot: String, Sendable { case todos, changes }

/// The Changes panel's data (#1977, docs/plans/2026-12-09-changes-panel.md): the merge requests / pull requests the coordinator
/// tracks. It exists only after the bridge's hint (the `changes` key on a to-do poll): with none (home) it sends no request
/// and nothing of it is on screen. Polls every 3 s while its panel is on screen and 30 s otherwise, only while the app is in
/// front; an answer with no rows takes the hint away again. The hint, the lower slot's choice, the sheet, the open rows and
/// the "Merged and closed" fold are kept in UserDefaults (#441). The app never changes a change: it only shows them.
@MainActor @Observable
public final class ChangesStore {
    public static let hintKey = "BridgeChat.changesHint"
    public static let lowerKey = "BridgeChat.lowerSlot"
    public static let openKey = "BridgeChat.changesOpen"
    public static let expandedKey = "BridgeChat.changesExpanded"
    public static let endedCollapsedKey = "BridgeChat.changesEndedCollapsed"
    public static let everyOpen: TimeInterval = 3
    public static let everyClosed: TimeInterval = 30
    /// "checked … ago" turns orange past this: nothing refreshes the rows by itself but the coordinator's poll.
    public static let staleAfter: TimeInterval = 30 * 60

    public private(set) var changes: [ChangeItem] = []
    public private(set) var last = 0
    public private(set) var loaded = false
    public private(set) var unreachable = false
    public private(set) var checkedAt: Double?
    public private(set) var names: ChangeNames?
    /// #1998: the bridge's filters (nil until a full answer carries them: an older bridge) and what they keep out.
    public private(set) var filters: ChangeFilters?
    public private(set) var hidden = ChangeHidden()
    /// Story #327: the repos auto-fix is on for, as the bridge serves them (nil: an older bridge, or nothing of his yet).
    public private(set) var autofix: ChangesAutofix?
    /// A filters write that failed (the control is put back): the usual unreachable words.
    public private(set) var filtersError: String?
    public private(set) var filtersSaving = false
    /// The bridge's `changes` hint (its changes store's `last`): nil = no changes there, so no panel, no switch, no request.
    public private(set) var hint: Int? {
        didSet { if hint != oldValue { if let hint { defaults.set(hint, forKey: Self.hintKey) } else { defaults.removeObject(forKey: Self.hintKey) } } }
    }
    /// The lower slot's choice while there is a hint.
    public var lower: LowerSlot {
        didSet { if lower != oldValue { defaults.set(lower.rawValue, forKey: Self.lowerKey) } }
    }
    /// The sheet (compact width).
    public var isOpen: Bool {
        didSet { if isOpen != oldValue { defaults.set(isOpen, forKey: Self.openKey); if isOpen { nextPoll = .distantPast } } }
    }
    public private(set) var expanded: Set<String> {
        didSet { if expanded != oldValue { defaults.set(expanded.sorted(), forKey: Self.expandedKey) } }
    }
    /// The "Merged and closed" group shows only its header. Folded until he opens it.
    public var endedCollapsed: Bool {
        didSet { if endedCollapsed != oldValue { defaults.set(endedCollapsed, forKey: Self.endedCollapsedKey) } }
    }
    /// Set by the window: shows the MRs lane when the lanes are drawn (true); else the lower slot switches as before.
    @ObservationIgnored public var showLane: (@MainActor () -> Bool)?
    /// The panel is on screen (set by the panel): the 3 s cadence. A lanes window's hidden MRs lane polls every 30 s.
    @ObservationIgnored public var visible = false { didSet { if visible && !oldValue { nextPoll = .distantPast } } }
    /// The live Agents row's label for an agent id (the chat window sets it); else the row's own agentLabel.
    @ObservationIgnored public var agentName: (@MainActor (String) -> String?)?

    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let isActive: @MainActor () -> Bool
    @ObservationIgnored private var nextPoll = Date.distantPast { didSet { if nextPoll == .distantPast { nap.wake() } } }
    @ObservationIgnored let nap = PollNap()
    /// How often the loop has woken (tests).
    @ObservationIgnored private(set) var turns = 0
    @ObservationIgnored private var polling = false

    public init(makeClient: @escaping () -> BridgeClient, defaults: UserDefaults = .standard, isActive: @escaping @MainActor () -> Bool = { true }) {
        self.makeClient = makeClient; self.defaults = defaults; self.isActive = isActive
        hint = defaults.object(forKey: Self.hintKey) as? Int
        lower = LowerSlot(rawValue: defaults.string(forKey: Self.lowerKey) ?? "") ?? .todos
        isOpen = defaults.bool(forKey: Self.openKey)
        expanded = Set((defaults.array(forKey: Self.expandedKey) as? [String]) ?? [])
        endedCollapsed = defaults.object(forKey: Self.endedCollapsedKey) as? Bool ?? true
    }

    /// The bridge holds changes: the switch, the ⋯ item and the polling exist only then.
    public var available: Bool { hint != nil }

    /// A to-do poll's `changes` key (both answer shapes): nil = the bridge holds none. A new number polls soon.
    public func setHint(_ n: Int?) {
        guard n != hint else { return }
        hint = n
        if n == nil { clear() } else if n != last { nextPoll = .distantPast }
    }

    private func clear() {
        changes = []; last = 0; loaded = false; checkedAt = nil; filters = nil; hidden = ChangeHidden(); autofix = nil
        if lower == .changes { lower = .todos }
        isOpen = false
    }

    public var one: String { names?.one ?? "Change" }
    public var many: String { names?.many ?? "Changes" }
    /// The header over the rows he is asked to review, and over the watched repos' rows (#1997).
    public var reviewHeader: String { names?.review ?? "To review" }
    public static let watchHeader = "Watching"
    public func header(_ role: String) -> String? { role == "review" ? reviewHeader : role == "watch" ? Self.watchHeader : role == "unknown" ? "Unknown role" : nil }

    /// Rows that need a look (open rows only: the bridge serves `look` on draft and open rows).
    public var lookCount: Int { changes.filter(\.needsLook).count }

    /// The served list split in two: the trees with something draft or open in them (top), and the trees that are all
    /// merged or closed (the folded "Merged and closed" group). A tree is a root and the rows after it with depth > 0.
    public var trees: (active: [ChangeItem], ended: [ChangeItem]) {
        var active: [ChangeItem] = [], ended: [ChangeItem] = [], tree: [ChangeItem] = []
        func flush() { if tree.contains(where: \.isLive) { active += tree } else { ended += tree }; tree = [] }
        for c in changes { if c.depth == 0 && !tree.isEmpty { flush() }; tree.append(c) }
        if !tree.isEmpty { flush() }
        return (active, ended)
    }
    /// The open trees grouped by their root's role (#1997), in the order mine, review, watch; empty groups left out. A row
    /// of another role inside a tree stays in its tree (the bridge serves the roots grouped already; this keeps the order).
    public var groups: [ChangeGroup] {
        var by: [String: [ChangeItem]] = [:], role = "mine"
        for c in trees.active {
            if c.depth == 0 { role = ["mine", "review", "watch"].contains(c.role) ? c.role : "unknown" }   // a role this app does not know: its own group, nobody's
            by[role, default: []].append(c)
        }
        return ["mine", "review", "watch", "unknown"].compactMap { r in by[r].map { ChangeGroup(role: r, rows: $0) } }
    }

    /// The number of ended trees' roots (the group's count).
    public var endedCount: Int { trees.ended.filter { $0.depth == 0 }.count }

    public func row(_ id: String) -> ChangeItem? { changes.first { $0.id == id } }
    /// The ref of a row's tracked parent ("!40"), for the "→ !40, then main" line.
    public func parentRef(_ c: ChangeItem) -> String? {
        guard c.depth > 0, let i = changes.firstIndex(where: { $0.id == c.id }) else { return nil }
        return changes[..<i].last { $0.kids.contains(c.id) }?.ref
    }
    public func agentText(_ c: ChangeItem) -> String? {
        guard let a = c.agent else { return nil }
        return agentName?(a) ?? c.agentLabel ?? a
    }

    /// "checked 4m ago" from checkedAt, and whether it is stale (orange).
    public func checkedText(now: Date = Date()) -> String? {
        guard let at = checkedAt else { return nil }
        return "checked " + Self.age(at, now: now)
    }
    public func stale(now: Date = Date()) -> Bool {
        guard let at = checkedAt else { return false }
        return now.timeIntervalSince1970 - at / 1000 > Self.staleAfter
    }
    /// "5 s ago", "4m ago", "2h 05m ago": the one time spec (TimeText.secondsAgo; to-do #195).
    public static func age(_ ms: Double, now: Date = Date()) -> String {
        TimeText.secondsAgo(now.timeIntervalSince1970 * 1000 - ms)
    }

    public func setExpanded(_ id: String, _ open: Bool) { if open { expanded.insert(id) } else { expanded.remove(id) } }

    /// A row the panel scrolls to once it has it (the graph's change box), then forgets.
    public var revealed: String?

    /// Shows one row (the graph's change box, code review of #1980): the lower slot switches to changes, the row opens, a
    /// merged or closed one unfolds "Merged and closed", and the panel scrolls to it.
    public func reveal(_ id: String) {
        if showLane?() != true { lower = .changes }
        setExpanded(id, true)
        if trees.ended.contains(where: { $0.id == id }) { endedCollapsed = false }
        revealed = id
    }

    /// The sheet (compact) or the lower slot (wide, through the to-do store's open state): shown, or hidden.
    public func toggle() { isOpen.toggle() }

    /// Takes a page: the whole list, unless it says nothing changed. No rows and nothing hidden by the filters: the hint goes
    /// (the switch and the item too). With rows hidden the panel stays, to say how many and why (#1998).
    public func apply(_ page: ChangesPage) {
        if let rows = page.changes {
            changes = rows
            expanded = expanded.intersection(Set(rows.map(\.id)))
            names = page.names
            filters = page.filters
            hidden = page.hidden ?? ChangeHidden()
            autofix = page.autofix
        }
        if let c = page.checkedAt { checkedAt = c }
        last = page.last
        loaded = true
        if page.changes?.isEmpty == true && hidden.total == 0 { hint = nil; clear() }
    }

    // MARK: Fix it (#2006, plan item 9)

    /// Sends one chat message to the coordinator through the chat's own send path (the window model sets it). Nil: no
    /// "Fix it" anywhere (a host without the Worker chat). Answers nil once sent, else why it was not, in words.
    @ObservationIgnored public var tell: (@MainActor (String) async -> String?)?
    /// Per row: sending, or sent at (the button says so), or why the last send failed (the row shows it with a Retry;
    /// should-fix 4). Not kept across launches: a new failure shows the button again.
    public private(set) var fixSending: Set<String> = []
    public private(set) var fixSent: [String: String] = [:]
    public private(set) var fixError: [String: String] = [:]

    /// The one message "Fix it" sends: the bridge's (`fix`), never one the app builds (to-do #195).
    public static func fixMessage(_ c: ChangeItem) -> String? { c.fix }

    /// "Fix it" shows on this row: a reason, a send path, and not this very message already sent.
    public func canFix(_ c: ChangeItem) -> Bool {
        guard tell != nil, let m = Self.fixMessage(c) else { return false }
        return fixSent[c.id] != m
    }

    /// Sends the row's message once (after his confirm in the row). Nothing starts by itself: only this call sends.
    @discardableResult
    public func fix(_ id: String) async -> Bool {
        guard let c = row(id), let m = Self.fixMessage(c), let tell, !fixSending.contains(id) else { return false }
        fixSending.insert(id); defer { fixSending.remove(id) }
        let why = await tell(m)
        if let why { fixError[id] = why } else { fixSent[id] = m; fixError[id] = nil }
        return why == nil
    }

    // MARK: auto-fix (story #327; read-only here)

    /// Opens a to-do in the To-do panel (the window model sets it: TodosStore.show). Nil: the chip is plain words.
    @ObservationIgnored public var openTodo: (@MainActor (Int) -> Void)?

    /// The repos to list, as the web board lists them (ChangesAutofix.repos): his own live rows' repos, then the ones that
    /// are on, once each (case ignored), sorted.
    public var autofixRepos: [String] {
        var seen = Set<String>(), out: [String] = []
        for r in changes.compactMap(\.autofixRepo) + (autofix?.repos ?? []) where seen.insert(r.lowercased()).inserted { out.append(r) }
        return out.sorted { $0.lowercased() < $1.lowercased() }
    }
    public func autofixOn(_ repo: String) -> Bool { autofix?.repos.contains { $0.lowercased() == repo.lowercased() } ?? false }
    /// "Auto-fix: on for o/r" / "Auto-fix: off for every repo", the panel's line (nil: an older bridge).
    public var autofixSummary: String? {
        guard let a = autofix else { return nil }
        return "Auto-fix: " + (a.repos.isEmpty ? "off for every repo" : "on for " + a.repos.joined(separator: ", "))
    }

    /// The chip's tap: its to-do in the To-do panel.
    public func openAutofixTodo(_ c: ChangeItem) {
        guard let a = c.autofix, let openTodo else { return }
        openTodo(a.todo)
    }

    // MARK: filters (#1998)

    /// "3 not shown: 2 ignored, 1 old", or nil while nothing is hidden.
    public var hiddenText: String? { hidden.total > 0 ? "\(hidden.total) not shown: \(hidden.reasons)" : nil }
    /// The grey tag on a row a filter matches that a pin keeps.
    public func keptText(_ c: ChangeItem) -> String? {
        switch c.pin {
        case nil: return nil
        case "wait": return "kept: a to-do waits on it"
        case "agent": return "kept: an agent is on it"
        case "keep": return "kept: pinned"
        case "stack": return "kept: part of a stack"
        case "kids": return "kept: " + (c.kids.compactMap { row($0)?.ref }.first ?? "a change") + " targets it"
        default: return "kept"
        }
    }
    /// The rows kept despite a filter.
    public var keptCount: Int { changes.filter { $0.pin != nil }.count }
    /// The repos in the panel now that are not ignored yet: the add menu (no typing for the usual case).
    public var reposToIgnore: [String] {
        let ignored = Set((filters?.ignoreRepos ?? []).map { $0.lowercased() })
        var seen = Set<String>(), out: [String] = []
        for r in changes.compactMap(\.repo) where !ignored.contains(r.lowercased()) && seen.insert(r.lowercased()).inserted { out.append(r) }
        return out.sorted { $0.lowercased() < $1.lowercased() }
    }
    /// How many rows leave the list when this repo name is ignored, as the bridge's dry run answered it (to-do #195: its
    /// own match rule and pins, a to-do's wait included); nil until it has answered for the list as it is now.
    public func leaveCount(_ repo: String) -> Int? {
        guard let l = leave[repo.lowercased()], l.last == last else { return nil }
        return l.count
    }
    /// The dry run's answers, by repo name (lowercased), with the list's `last` they were made for.
    public private(set) var leave: [String: (count: Int, last: Int)] = [:]
    /// Asks the bridge what ignoring this repo would take out of the list (POST /v1/changes/filters/dry-run); nothing changes.
    /// A failed ask leaves the count unknown (the confirm then names no number).
    public func loadLeave(_ repo: String) async {
        guard leaveCount(repo) == nil else { return }
        do {
            let r = try await makeClient().changeFiltersDryRun([ChangeFiltersPatch(ignoreAdd: [repo])])
            if let first = r.leave.first { leave[repo.lowercased()] = (first.leave, r.last) }
        } catch { /* unknown: no number */ }
    }

    /// Sends a patch. The control shows the new value at once; a write that fails puts it back and says so.
    public func setFilters(_ patch: ChangeFiltersPatch) async {
        guard !patch.body.isEmpty else { return }
        let was = filters
        filters = patch.applied(to: filters ?? ChangeFilters())
        filtersError = nil; filtersSaving = true
        defer { filtersSaving = false }
        do {
            apply(try await makeClient().changeFilters(patch))
            unreachable = false
        } catch {
            filters = was
            filtersError = (error as? BridgeError)?.words ?? BridgeError.unreachable.words
        }
    }

    public func poll() async {
        guard !polling, available else { return }
        polling = true; defer { polling = false }
        do {
            let c = makeClient()
            var page = try await c.changes(since: last)
            if page.changes == nil && page.unchanged != true { page = try await c.changes(since: -1) }
            apply(page)
            unreachable = false
        } catch BridgeError.http(404, _) {
            hint = nil; clear()   // an older bridge: no such route
        } catch {
            if Task.isCancelled || BridgeClient.isCancellation(error) { return }   // the view went away: not unreachable
            unreachable = true; loaded = true
        }
    }

    /// Runs for as long as the calling task: polls on the shown/hidden cadence while the app is active and the bridge has
    /// changes. No hint: no request at all.
    public func run() async {
        while !Task.isCancelled {
            turns += 1
            if available && isActive() && Date() >= nextPoll {
                await poll()
                nextPoll = Date().addingTimeInterval(visible || isOpen ? Self.everyOpen : Self.everyClosed)
            }
            await nap.wait(available && isActive() ? nextPoll.timeIntervalSinceNow : PollNap.away)
        }
    }
}
