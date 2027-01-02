import Foundation
import Observation

/// One thing a to-do waits on (#1953, bridge/todos.mjs): another to-do (`todo` and its `title`), an agent (`agent`, its row id
/// in the Agents panel, and `label`) or a change (#1977: `change`, its id in the Changes panel, and `label`, its ref only).
/// `problem` ("failed", "stopped" or "quiet" for an agent; "closed" or "gone" for a change): it will not end the wait by itself.
public struct TodoWait: Codable, Equatable, Sendable {
    public var todo: Int?
    public var title: String?
    public var agent: String?
    public var change: String?
    public var label: String?
    public var problem: String?

    public init(todo: Int, title: String) { self.todo = todo; self.title = title }
    public init(agent: String, label: String, problem: String? = nil) { self.agent = agent; self.label = label; self.problem = problem }
    public init(change: String, label: String, problem: String? = nil) { self.change = change; self.label = label; self.problem = problem }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        todo = try? c.decodeIfPresent(Int.self, forKey: .todo)
        title = try? c.decodeIfPresent(String.self, forKey: .title)
        agent = try? c.decodeIfPresent(String.self, forKey: .agent)
        change = try? c.decodeIfPresent(String.self, forKey: .change)
        label = try? c.decodeIfPresent(String.self, forKey: .label)
        problem = try? c.decodeIfPresent(String.self, forKey: .problem)
    }

    public var isAgent: Bool { agent != nil }
    public var isChange: Bool { change != nil && agent == nil && todo == nil }
    /// The chip's words: "#52 Turn on iCloud", or the agent's label with " · stopped" when it will not end by itself.
    public var text: String {
        if let todo { return "#\(todo)" + ((title ?? "").isEmpty ? "" : " " + (title ?? "")) }
        return (label ?? agent ?? change ?? "agent") + (problem.map { " \u{b7} " + $0 } ?? "")
    }
    /// A change chip's words (#1977): "<noun> <ref>", then the title when the Changes panel has the row, then the problem:
    /// "MR !41 Add rate limiter", "Change !41 · closed". The title comes from the app's own rows, never from the to-do.
    public func changeText(noun: String, title: String?) -> String {
        noun + " " + (label ?? change ?? "") + ((title ?? "").isEmpty ? "" : " " + (title ?? "")) + (problem.map { " \u{b7} " + $0 } ?? "")
    }
}

/// One chip of a row's "waits on" or "unblocks" line, as the bridge serves it (to-do #195; bridge/todos.mjs todoChips): the
/// kind of row it names (todo, agent, change; another kind is drawn with no jump), that row's id, its role ("waits" or
/// "unblocks"), the words and the tone ("warn": it will not end the wait by itself). The app builds no chip words.
public struct TodoChip: Codable, Equatable, Sendable {
    public var kind: String
    public var id: String
    public var role: String
    public var text: String
    public var tone: String
    public init(kind: String, id: String, role: String = "waits", text: String, tone: String = "plain") {
        self.kind = kind; self.id = id; self.role = role; self.text = text; self.tone = tone
    }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        text = try c.decode(String.self, forKey: .text)
        kind = ((try? c.decodeIfPresent(String.self, forKey: .kind)) ?? nil) ?? "unknown"
        id = ((try? c.decodeIfPresent(String.self, forKey: .id)) ?? nil) ?? ""
        role = ((try? c.decodeIfPresent(String.self, forKey: .role)) ?? nil) ?? "waits"
        tone = ((try? c.decodeIfPresent(String.self, forKey: .tone)) ?? nil) ?? "plain"
    }
    public var warn: Bool { tone == "warn" }
    public var unblocks: Bool { role == "unblocks" }
    /// A recurring row's chip (story #324): "daily 07:00 · next Dec 19 07:00", drawn on its own "repeats" line.
    public var repeats: Bool { role == "repeats" }
    /// A kind this app can jump to.
    public var jumps: Bool { ["todo", "agent", "change"].contains(kind) }
}

/// What finishes a to-do by itself (#2012, bridge/todos.mjs closesOn): a change merging (`when` "merged"), closed
/// without merging ("closed") or ending either way ("ended", issue #52), or an agent finishing. Shown as a small "closes when …" line; nothing here runs.
public struct TodoClose: Codable, Equatable, Sendable {
    public var change: String?
    public var agent: String?
    public var label: String?
    public var when: String?

    public init(change: String, label: String? = nil, when: String = "merged") { self.change = change; self.label = label; self.when = when }
    public init(agent: String, label: String? = nil) { self.agent = agent; self.label = label }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        change = try? c.decodeIfPresent(String.self, forKey: .change)
        agent = try? c.decodeIfPresent(String.self, forKey: .agent)
        label = try? c.decodeIfPresent(String.self, forKey: .label)
        when = try? c.decodeIfPresent(String.self, forKey: .when)
    }
    /// "change org/repo#3 merged", "change shop!41 closed unmerged", "change shop!41 ends", "agent \"Scroll fix\" done"; a kind a newer bridge adds: its label.
    public var text: String {
        if let change { return "change \(change) " + (when == "closed" ? "closed unmerged" : when == "ended" ? "ends" : "merged") }
        if let agent { return "agent \"\(label ?? agent)\" done" }
        return label ?? ""
    }
}

/// One to-do (bridge/todos.mjs, #1856): something only the person can do by hand (`for-you`), or an investigation's
/// finding to read (`result`). Times are epoch ms.
/// Where a to-do came from (#1999, #2000), as the bridge stored it when it was added (bridge/todos.mjs todoFrom): the app and
/// time always; the chat message, the agent (and its label then), and any repo, branch, worktree, change, link, commits and
/// files the adder knew. Every field optional: an older row has none. Shown and tapped only; nothing here is ever run.
public struct TodoFrom: Codable, Equatable, Sendable {
    public var app: String?
    public var at: Double?
    public var msg: Int?
    public var agent: String?
    public var label: String?
    public var repo: String?
    public var branch: String?
    public var worktree: String?
    public var change: String?
    public var url: String?
    public var commits: [String]
    public var files: [String]

    public init(app: String? = nil, at: Double? = nil, msg: Int? = nil, agent: String? = nil, label: String? = nil, repo: String? = nil,
                branch: String? = nil, worktree: String? = nil, change: String? = nil, url: String? = nil, commits: [String] = [], files: [String] = []) {
        self.app = app; self.at = at; self.msg = msg; self.agent = agent; self.label = label; self.repo = repo
        self.branch = branch; self.worktree = worktree; self.change = change; self.url = url; self.commits = commits; self.files = files
    }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        func s(_ k: CodingKeys) -> String? { ((try? c.decodeIfPresent(String.self, forKey: k)) ?? nil).flatMap { $0.isEmpty ? nil : $0 } }
        app = s(.app); at = try? c.decodeIfPresent(Double.self, forKey: .at)
        msg = ((try? c.decodeIfPresent(Int.self, forKey: .msg)) ?? nil).flatMap { $0 > 0 ? $0 : nil }
        agent = s(.agent); label = s(.label); repo = s(.repo); branch = s(.branch); worktree = s(.worktree); change = s(.change)
        url = s(.url).flatMap { $0.hasPrefix("https://") || $0.hasPrefix("http://") ? $0 : nil }
        commits = ((try? c.decodeIfPresent([String].self, forKey: .commits)) ?? nil) ?? []
        files = ((try? c.decodeIfPresent([String].self, forKey: .files)) ?? nil) ?? []
    }
    /// A commit as shown: its first 7 characters.
    public static func short(_ sha: String) -> String { String(sha.prefix(7)) }
    /// Anything beyond the app and the time: a repo, a link, a source.
    public var hasLinks: Bool { repo != nil || branch != nil || worktree != nil || change != nil || url != nil || !commits.isEmpty || !files.isEmpty }
}

public struct TodoItem: Codable, Equatable, Identifiable, Sendable {
    public var id: Int
    public var title: String
    /// Several lines; a line starting with "$ ", or inside a ``` fence, is a command and gets a copy button.
    public var detail: String?
    /// "for-you", "result", "for-claude" (what the assistant owes) or "open" (undecided or future questions); a kind a newer bridge adds reads as for-you.
    public var kind: String
    public var app: String?
    /// The chat note it came with, if any.
    public var note: Int?
    public var created: Double
    public var done: Bool
    public var doneAt: Double?
    /// What it still waits on (#1953); empty = ready. Served only on open rows.
    public var waits: [TodoWait]
    /// The bridge's chips for its waits, then for the rows it unblocks (to-do #195); empty from an older bridge.
    public var chips: [TodoChip] = []
    /// Open rows that wait on this one (ascending).
    public var blocks: [Int]
    /// A blocked row's place in its chain (1 = the next one up); 0 when ready.
    public var depth: Int
    /// When it last went from blocked to ready (epoch ms): the "Now ready" tag for 24 hours.
    public var readyAt: Double?
    /// A soft step number (1 to 9999, set on the Mac with --order / --todo-order): ready rows with one come first, ascending,
    /// and the panel numbers them 1, 2, 3 on their tab. nil: no step.
    public var order: Int?
    /// Where it came from (#1999): nil on a row an older bridge added.
    public var from: TodoFrom?
    /// Added on purpose with no detail (--no-detail): the detail view says so.
    public var noDetail: Bool
    /// To-do #283: the detail as parts (bridge/todos.mjs todoParts): a short Why, numbered steps, Done when. When any is
    /// served the detail view draws them in place of `detail` (the bridge serves an old run-on detail cut into them too).
    public var why: String? = nil
    public var steps: [String] = []
    public var doneWhen: String? = nil
    public var hasParts: Bool { why != nil || !steps.isEmpty || doneWhen != nil }
    /// To-do #295: one state per step (bridge/todos.mjs todoStepState; same order as `steps`), and whether his tap may tick
    /// them (`stepTicks`: not a source's row, a question or a result). An older bridge serves neither: no checkboxes.
    public var stepState: [TodoStepState] = []
    public var stepTicks: Bool = false
    /// Step i's state (0-based); one the bridge did not serve reads unticked.
    public func stepAt(_ i: Int) -> TodoStepState { i >= 0 && i < stepState.count ? stepState[i] : TodoStepState() }
    /// "2/5" on a row whose steps he ticks; nil on any other.
    public var stepsProgress: String? { stepTicks && !steps.isEmpty ? "\(steps.indices.filter { stepAt($0).done }.count)/\(steps.count)" : nil }
    /// What ticks it by itself (#2012): served on open rows only; empty on an older bridge.
    public var closesOn: [TodoClose] = []
    /// A row the bridge ticked by its closes-on: "closed by change org/repo#3 merged" (doneBy "auto").
    public var doneNote: String?
    /// Where the row comes from (docs/plans/2026-12-11-app-parity.md, TodoSources.swift): "quick" (the default: every row a
    /// person or the CLI adds), "issue" (an issue assigned to him), "plan" (a `- [ ]` line in a repo's plans) or "question"
    /// (an open question to him), "ci" (a workflow red on main). A source this app does not know (a newer bridge's) reads
    /// "unknown": no tick, no hand action (convention audit B1), never quick.
    public var source: String = "quick"
    /// Decided by the bridge (bridge/todos.mjs todoTag, todoActions; convention audit B1, B2): the row's tag, the hand
    /// actions it takes now ("done", "undo", "delete", "foryou") and its place in the served order. nil from an older
    /// bridge (TodoSources.swift falls back to the app's own rule).
    public var servedTag: String?
    public var actions: [String]?
    public var ord: Int?
    /// Also decided by the bridge (convention audit B1, B2; to-do #179): the tab the row is on ("forYou", "forClaude",
    /// "open", "catchUp", "done"), whether it is blocked, and a done row's status chip where one is shown. nil from an
    /// older bridge (the app's own rule then).
    public var servedTab: String? = nil
    public var servedBlocked: Bool? = nil
    public var status: TodoStatus? = nil
    /// An issue or plan row's stable key (issue:github:o/r#12, issue:jira:<host>/ABC-12, plan:...), a question row's too.
    public var ext: String?
    /// An issue or plan row's repo.
    public var repo: String?
    /// An issue row's page (http(s) only).
    public var url: String?
    /// A plan row's file and line.
    public var path: String?
    public var line: Int?
    /// A question card's row: the card's id, and its first question's option labels.
    public var ask: String?
    public var options: [String] = []
    /// How a closed question row ended ("answered", "timed out", "withdrawn", "closed", "superseded"); nil on a hand tick.
    public var outcome: String?
    /// Story #324: the row repeats on a schedule (its chip says when next), and is paused (Resume brings it back). The
    /// bridge serves {repeat: {text, next?, due?, paused?, runs}}; an older bridge none.
    public var repeating: Bool = false
    public var repeatPaused: Bool = false
    /// A done row that is one finished run of recurring row #runOf (its doneNote says which run and when).
    public var runOf: Int? = nil
    /// The row's small line: "closes when … or …" while open, the done note once the bridge ticked it; nil: no line.
    public var closesLine: String? {
        if !done { let w = closesOn.map(\.text).filter { !$0.isEmpty }; return w.isEmpty ? nil : "closes when " + w.joined(separator: " or ") }
        return (doneNote ?? "").isEmpty ? nil : doneNote
    }
    /// No detail text at all (an old row, or --no-detail): the detail view offers Reply.
    public var hasDetail: Bool { hasParts || !(detail ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Open and waiting on something: shown greyed under the tab's Blocked header, not counted.
    public var isBlocked: Bool { servedBlocked ?? (!done && !waits.isEmpty) }
    /// The app's tab for the row: the bridge's `tab` (Catch up rows sit under Done here); a tab this app does not know is
    /// Later, never his For you (convention audit B1). An older bridge: the app's own rule, an unknown kind on Later too.
    public var appTab: TodosTab {
        switch servedTab {
        case "forYou"?: return .open
        case "forClaude"?: return .claude
        case "open"?: return .later
        case "catchUp"?, "done"?: return .done
        case _?: return .later
        case nil:
            if done { return .done }
            switch kind { case "for-claude": return .claude; case "open": return .later; case "for-you", "result": return .open; default: return .later }
        }
    }
    public static let nowReadyFor: TimeInterval = 24 * 60 * 60
    public func nowReady(at now: Date = Date()) -> Bool {
        guard !done, !isBlocked, let r = readyAt else { return false }
        return now.timeIntervalSince1970 * 1000 - r < Self.nowReadyFor * 1000
    }

    public var isResult: Bool { kind == "result" }
    public var isForClaude: Bool { kind == "for-claude" }
    public var isOpenItem: Bool { kind == "open" }

    public init(id: Int, title: String, detail: String? = nil, kind: String = "for-you", app: String? = nil, note: Int? = nil,
                created: Double = 0, done: Bool = false, doneAt: Double? = nil,
                waits: [TodoWait] = [], blocks: [Int] = [], depth: Int = 0, readyAt: Double? = nil, order: Int? = nil,
                from: TodoFrom? = nil, noDetail: Bool = false, source: String = "quick", ext: String? = nil, repo: String? = nil,
                url: String? = nil, path: String? = nil, line: Int? = nil, ask: String? = nil, options: [String] = [],
                outcome: String? = nil, doneNote: String? = nil) {
        self.from = from; self.noDetail = noDetail
        self.source = source; self.ext = ext; self.repo = repo; self.url = url; self.path = path; self.line = line
        self.ask = ask; self.options = options; self.outcome = outcome; self.doneNote = doneNote
        self.id = id; self.title = title; self.detail = detail; self.kind = kind; self.app = app; self.note = note
        self.created = created; self.done = done; self.doneAt = doneAt
        self.waits = waits; self.blocks = blocks; self.depth = depth; self.readyAt = readyAt; self.order = order
    }
    /// Tolerant: a field the bridge left out takes its default.
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(Int.self, forKey: .id)
        title = (try? c.decodeIfPresent(String.self, forKey: .title)) ?? ""
        detail = try? c.decodeIfPresent(String.self, forKey: .detail)
        kind = ((try? c.decodeIfPresent(String.self, forKey: .kind)) ?? nil) ?? "unknown"   // none sent: not his to-do (convention audit B1)
        app = try? c.decodeIfPresent(String.self, forKey: .app)
        note = try? c.decodeIfPresent(Int.self, forKey: .note)
        created = (try? c.decodeIfPresent(Double.self, forKey: .created)) ?? 0
        done = (try? c.decodeIfPresent(Bool.self, forKey: .done)) ?? false
        doneAt = try? c.decodeIfPresent(Double.self, forKey: .doneAt)
        waits = (((try? c.decodeIfPresent([Lossy<TodoWait>].self, forKey: .waits)) ?? nil) ?? []).compactMap(\.value)   // one bad wait is dropped, never the list
        blocks = ((try? c.decodeIfPresent([Int].self, forKey: .blocks)) ?? nil) ?? []
        chips = (((try? c.decodeIfPresent([Lossy<TodoChip>].self, forKey: .chips)) ?? nil) ?? []).compactMap(\.value)
        depth = ((try? c.decodeIfPresent(Int.self, forKey: .depth)) ?? nil) ?? 0
        readyAt = try? c.decodeIfPresent(Double.self, forKey: .readyAt)
        order = ((try? c.decodeIfPresent(Int.self, forKey: .order)) ?? nil).flatMap { $0 > 0 ? $0 : nil }
        from = (try? c.decodeIfPresent(TodoFrom.self, forKey: .from)) ?? nil
        noDetail = ((try? c.decodeIfPresent(Bool.self, forKey: .noDetail)) ?? nil) ?? false
        why = ((try? c.decodeIfPresent(String.self, forKey: .why)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
        steps = (((try? c.decodeIfPresent([String].self, forKey: .steps)) ?? nil) ?? []).filter { !$0.isEmpty }
        doneWhen = ((try? c.decodeIfPresent(String.self, forKey: .doneWhen)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
        stepState = (((try? c.decodeIfPresent([Lossy<TodoStepState>].self, forKey: .stepState)) ?? nil) ?? []).compactMap(\.value)
        stepTicks = ((try? c.decodeIfPresent(Bool.self, forKey: .stepTicks)) ?? nil) ?? false
        closesOn = ((try? c.decodeIfPresent([TodoClose].self, forKey: .closesOn)) ?? nil) ?? []
        doneNote = ((try? c.decodeIfPresent(String.self, forKey: .doneNote)) ?? nil).flatMap { $0.isEmpty ? nil : $0 }
        func s(_ k: CodingKeys) -> String? { ((try? c.decodeIfPresent(String.self, forKey: k)) ?? nil).flatMap { $0.isEmpty ? nil : $0 } }
        switch s(.source) { case "issue": source = "issue"; case "plan": source = "plan"; case "question": source = "question"; case "ci": source = "ci"; case "review": source = "review"; case nil, "quick": source = "quick"; default: source = "unknown" }
        let named = try d.container(keyedBy: NamedKey.self)   // the served key is "tag" (the app's own `tag` is the computed words)
        servedTag = (((try? named.decodeIfPresent(String.self, forKey: NamedKey("tag"))) ?? nil) ?? s(.servedTag)).flatMap { $0.isEmpty ? nil : $0 }
        actions = (try? c.decodeIfPresent([String].self, forKey: .actions)) ?? nil
        // served as "tab" / "blocked"; the app's own saved copy (encode) says "servedTab" / "servedBlocked"
        servedTab = (((try? named.decodeIfPresent(String.self, forKey: NamedKey("tab"))) ?? nil) ?? s(.servedTab)).flatMap { $0.isEmpty ? nil : $0 }
        servedBlocked = ((try? named.decodeIfPresent(Bool.self, forKey: NamedKey("blocked"))) ?? nil) ?? ((try? c.decodeIfPresent(Bool.self, forKey: .servedBlocked)) ?? nil)
        status = (try? c.decodeIfPresent(TodoStatus.self, forKey: .status)) ?? nil
        ord = (try? c.decodeIfPresent(Int.self, forKey: .ord)) ?? nil
        ext = s(.ext); repo = s(.repo); path = s(.path); ask = s(.ask); outcome = s(.outcome)
        url = s(.url).flatMap { $0.hasPrefix("https://") || $0.hasPrefix("http://") ? $0 : nil }
        line = ((try? c.decodeIfPresent(Int.self, forKey: .line)) ?? nil).flatMap { $0 > 0 ? $0 : nil }
        options = (((try? c.decodeIfPresent([String].self, forKey: .options)) ?? nil) ?? []).filter { !$0.isEmpty }
        let rp = (try? named.decodeIfPresent(TodoRepeatServed.self, forKey: NamedKey("repeat"))) ?? nil   // story #324
        repeating = rp != nil || (((try? c.decodeIfPresent(Bool.self, forKey: .repeating)) ?? nil) ?? false)
        repeatPaused = rp?.paused ?? (((try? c.decodeIfPresent(Bool.self, forKey: .repeatPaused)) ?? nil) ?? false)
        runOf = ((try? named.decodeIfPresent(TodoRunOfServed.self, forKey: NamedKey("runOf"))) ?? nil)?.todo ?? ((try? c.decodeIfPresent(Int.self, forKey: .runOf)) ?? nil)
    }

    /// One line of the detail: words, or a command (shown in a monospaced box with a copy button; `text` without the "$ ").
    public struct Line: Equatable, Sendable {
        public var text: String
        public var command: Bool
    }
    /// The detail split into lines; fence lines themselves are dropped, a blank line kept as words.
    public static func lines(_ detail: String) -> [Line] {
        var out: [Line] = [], fenced = false
        for raw in detail.components(separatedBy: "\n") {
            if raw.trimmingCharacters(in: .whitespaces).hasPrefix("```") { fenced.toggle(); continue }
            if fenced { if !raw.trimmingCharacters(in: .whitespaces).isEmpty { out.append(Line(text: raw, command: true)) }; continue }
            let t = raw.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("$ ") { out.append(Line(text: String(t.dropFirst(2)).trimmingCharacters(in: .whitespaces), command: true)) }
            else { out.append(Line(text: raw, command: false)) }
        }
        return out
    }
}

/// GET /v1/todos[?since=last]: every row, or `unchanged` when nothing moved since `last`.
public struct TodosPage: Decodable, Equatable, Sendable {
    public var last: Int
    public var todos: [TodoItem]?
    public var unchanged: Bool?
    /// The Changes hint (#1977): the bridge's changes store's `last`, on both answer shapes, only while it holds a row.
    public var changes: Int?
    /// The tab counts as the bridge counted them (todosView `counts`; forYou is the badge's to-do part). nil from an older bridge.
    public var counts: TodoCounts?
    public init(last: Int, todos: [TodoItem]? = nil, unchanged: Bool? = nil, changes: Int? = nil, counts: TodoCounts? = nil) { self.last = last; self.todos = todos; self.unchanged = unchanged; self.changes = changes; self.counts = counts }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        last = try c.decode(Int.self, forKey: .last)
        todos = try c.decodeIfPresent([TodoItem].self, forKey: .todos)
        unchanged = (try? c.decodeIfPresent(Bool.self, forKey: .unchanged)) ?? nil
        changes = (try? c.decodeIfPresent(Int.self, forKey: .changes)) ?? nil
        counts = (try? c.decodeIfPresent(TodoCounts.self, forKey: .counts)) ?? nil
    }
    enum CodingKeys: String, CodingKey { case last, todos, unchanged, changes, counts }
}

/// A recurring row's served schedule (story #324): only whether it is paused is read; the chip carries the words.
struct TodoRepeatServed: Decodable { var paused: Bool? }
struct TodoRunOfServed: Decodable { var todo: Int }

/// A JSON key by name, for a served field whose name a Swift property already uses.
struct NamedKey: CodingKey {
    var stringValue: String
    var intValue: Int? { nil }
    init(_ s: String) { stringValue = s }
    init?(stringValue: String) { self.stringValue = stringValue }
    init?(intValue: Int) { nil }
}

public struct TodoCounts: Codable, Equatable, Sendable {
    public var forYou: Int
    public var forClaude: Int?
    public var open: Int?
    public var catchUp: Int?
    public init(forYou: Int, forClaude: Int? = nil, open: Int? = nil, catchUp: Int? = nil) { self.forYou = forYou; self.forClaude = forClaude; self.open = open; self.catchUp = catchUp }
}

/// What a row's tick, un-tick, swipe and long-press ask the bridge for. `unblock` is "Move to ready": every wait goes.
public enum TodoAction: String, Sendable { case done, undo, delete, foryou, unblock, pause, resume }   // pause / resume: a recurring row (story #324)

/// The To-do panel's four tabs (#1857, #1865): For you (what must be done now, the default), For Claude (what the assistant
/// owes), Open (undecided or future questions) and Done. The raw value `open` is For you's, kept for saved tabs.
public enum TodosTab: String, Sendable { case open, claude, later, done }

/// One step's state (to-do #295): ticked (by "user" or "claude"), a tell step (his tick messages Claude), the label of the
/// value an input step asks for and the value entered. Tolerant: a field left out takes its default.
public struct TodoStepState: Codable, Equatable, Sendable {
    public var done = false
    public var tell = false
    public var input: String? = nil
    public var value: String? = nil
    public var by: String? = nil
    public init(done: Bool = false, tell: Bool = false, input: String? = nil, value: String? = nil, by: String? = nil) {
        self.done = done; self.tell = tell; self.input = input; self.value = value; self.by = by
    }
    enum CodingKeys: String, CodingKey { case done, tell, input, value, by }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        func s(_ k: CodingKeys) -> String? { ((try? c.decodeIfPresent(String.self, forKey: k)) ?? nil).flatMap { $0.isEmpty ? nil : $0 } }
        done = ((try? c.decodeIfPresent(Bool.self, forKey: .done)) ?? nil) ?? false
        tell = ((try? c.decodeIfPresent(Bool.self, forKey: .tell)) ?? nil) ?? false
        input = s(.input); value = s(.value); by = s(.by)
    }
}

/// A done row's status chip as the bridge decided it (bridge/todos.mjs todoStatus): its words and tone (ok, claude,
/// info, miss).
public struct TodoStatus: Codable, Equatable, Sendable {
    public var text: String
    public var tone: String
    public init(text: String, tone: String) { self.text = text; self.tone = tone }
}

extension BridgeClient {
    /// GET /v1/todos?since=: all to-dos, or `unchanged`. A bridge without the route throws `.http(404, …)`.
    public func todos(since: Int) async throws -> TodosPage {
        let (status, t) = try await exchange(request("GET", "/v1/todos?since=\(since)", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(TodosPage.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }

    /// POST /v1/todos/<id>/action {action: "step", step, done, value?} (to-do #295): a step's checkbox; the value is an
    /// input step's. The last unticked step closes the row on the bridge.
    public func todoStep(_ id: Int, step: Int, done: Bool, value: String? = nil) async throws {
        var o: [String: JSONValue] = ["action": .string("step"), "step": .number(Double(step)), "done": .bool(done)]
        if let v = value { o["value"] = .string(v) }
        let (status, t) = try await exchange(request("POST", "/v1/todos/\(id)/action", body: Data(JSONValue.object(o).text.utf8), timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
    }

    /// POST /v1/todos/<id>/action {action}.
    public func todoAction(_ id: Int, action: TodoAction) async throws {
        let (status, t) = try await exchange(request("POST", "/v1/todos/\(id)/action",
                                                     body: Data(JSONValue.object(["action": .string(action.rawValue)]).text.utf8), timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
    }
}

/// The To-do panel's data (#1856): the bridge's to-dos, polled every 3 s while the panel is open and every 30 s while it is
/// not (the count on its button), only while the app is in front. Shown, collapsed, the tab, the open rows and where the
/// divider between it and the Agents panel sits are kept in UserDefaults, so a relaunch puts back what was there (#441).
@MainActor @Observable
public final class TodosStore {
    public static let openKey = "BridgeChat.todosOpen"
    public static let collapsedKey = "BridgeChat.todosCollapsed"
    public static let tabKey = "BridgeChat.todosTab"
    public static let expandedKey = "BridgeChat.todosExpanded"
    public static let splitKey = "BridgeChat.todosSplit"
    public static let blockedCollapsedKey = "BridgeChat.todosBlockedCollapsed"
    public static let everyOpen: TimeInterval = 3
    public static let everyClosed: TimeInterval = 30
    /// The Agents panel's share of the column when both are open; the To-do panel has the rest.
    public static let defaultSplit = 0.55
    public static let splitRange = 0.2...0.8

    public private(set) var todos: [TodoItem] = []
    public private(set) var last = 0
    public private(set) var loaded = false
    /// The bridge has no /v1/todos (an older one).
    public private(set) var unsupported = false
    public private(set) var unreachable = false
    /// A tick or delete that did not go through; cleared by the next one.
    public private(set) var actionError: String?

    public var isOpen: Bool {
        didSet { if isOpen != oldValue { defaults.set(isOpen, forKey: Self.openKey); if isOpen { nextPoll = .distantPast } } }
    }
    /// The lanes window draws this panel now (#2008): the 3 s cadence. A hidden lane polls every 30 s (its badge).
    @ObservationIgnored public var laneVisible = false { didSet { if laneVisible && !oldValue { nextPoll = .distantPast } } }
    /// Set by the window: shows the To-do lane when the lanes are drawn (true), else the panel opens as before.
    @ObservationIgnored public var showLane: (@MainActor () -> Bool)?
    /// Only the header shows (under the Agents panel); the Agents panel has the column.
    public var collapsed: Bool {
        didSet { if collapsed != oldValue { defaults.set(collapsed, forKey: Self.collapsedKey) } }
    }
    public var tab: TodosTab {
        didSet { if tab != oldValue { defaults.set(tab.rawValue, forKey: Self.tabKey) } }
    }
    public private(set) var expanded: Set<Int> {
        didSet { if expanded != oldValue { defaults.set(expanded.sorted(), forKey: Self.expandedKey) } }
    }
    /// The Agents panel's share of the column (0.2...0.8).
    public var split: Double {
        didSet { if split != oldValue { defaults.set(split, forKey: Self.splitKey) } }
    }
    /// The Blocked group shows only its header (every tab); kept across launches (#441).
    public var blockedCollapsed: Bool {
        didSet { if blockedCollapsed != oldValue { defaults.set(blockedCollapsed, forKey: Self.blockedCollapsedKey) } }
    }
    /// Long-press → Reply: the row quoted above the chat's box. The chat window sets it; nil offers no such item.
    @ObservationIgnored public var onAsk: (@MainActor (TodoItem) -> Void)?
    /// A tapped agent chip on a blocked row (#1953): the Agents panel opens on that agent's row. The chat window sets it.
    @ObservationIgnored public var onShowAgent: (@MainActor (String) -> Void)?
    /// Every page's `changes` hint (#1977), nil when the answer had none. The chat window hands it to the Changes store.
    @ObservationIgnored public var onChangesHint: (@MainActor (Int?) -> Void)?
    /// The Changes store, for a change chip's noun and title (#1977). Nil: the chip shows "Change <ref>".
    @ObservationIgnored public weak var changes: ChangesStore?
    /// The row a reveal asked for: the panel scrolls to it, then clears it.
    public var revealed: Int?
    /// A phone's detail sheet (#1999): the row tapped open, nil when none. Not kept across launches (a one-shot sheet).
    public var sheetRow: Int?
    /// The Graph button's data and state (#1980): what waits on what, drawn as boxes and arrows.
    @ObservationIgnored public let graph: TodoGraphStore

    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let isActive: @MainActor () -> Bool
    @ObservationIgnored private var nextPoll = Date.distantPast { didSet { if nextPoll == .distantPast { nap.wake() } } }
    @ObservationIgnored let nap = PollNap()
    /// How often the loop has woken (tests).
    @ObservationIgnored private(set) var turns = 0
    @ObservationIgnored private var polling = false
    /// Ticks sent but not yet seen in a poll: id → done. A poll that raced the POST does not flip the row back.
    @ObservationIgnored private var inFlight: [Int: Bool] = [:]
    /// "Move to ready" sent but not yet seen in a poll: a poll that raced the POST does not put the waits back.
    @ObservationIgnored private var unblocking: Set<Int> = []

    public init(makeClient: @escaping () -> BridgeClient, defaults: UserDefaults = .standard, isActive: @escaping @MainActor () -> Bool = { true }) {
        self.makeClient = makeClient; self.defaults = defaults; self.isActive = isActive
        graph = TodoGraphStore(makeClient: makeClient, defaults: defaults, isActive: isActive)
        isOpen = defaults.bool(forKey: Self.openKey)
        collapsed = defaults.bool(forKey: Self.collapsedKey)
        tab = TodosTab(rawValue: defaults.string(forKey: Self.tabKey) ?? "") ?? .open
        expanded = Set((defaults.array(forKey: Self.expandedKey) as? [Int]) ?? [])
        let s = defaults.double(forKey: Self.splitKey)
        split = s > 0 ? Self.clampSplit(s) : Self.defaultSplit
        blockedCollapsed = defaults.bool(forKey: Self.blockedCollapsedKey)
    }

    public static func clampSplit(_ s: Double) -> Double { min(max(s, splitRange.lowerBound), splitRange.upperBound) }

    /// For you: the open ones that are not the assistant's, newest first. For Claude: the open ones it owes. Done: ticked ones
    /// of either, the newest tick first.
    public var openTodos: [TodoItem] { todos.filter { $0.appTab == .open } }
    public var laterTodos: [TodoItem] { todos.filter { $0.appTab == .later } }
    public var claudeTodos: [TodoItem] { todos.filter { $0.appTab == .claude } }
    public var doneTodos: [TodoItem] { todos.filter { $0.appTab == .done } }
    /// A tab's rows split (#1953): ready ones (counted, on top) and blocked ones (greyed, under the Blocked header). Done has
    /// no blocked rows.
    public func rows(_ tab: TodosTab) -> [TodoItem] {
        switch tab { case .open: openTodos; case .claude: claudeTodos; case .later: laterTodos; case .done: doneTodos }
    }
    public func ready(_ tab: TodosTab) -> [TodoItem] { rows(tab).filter { !$0.isBlocked } }
    public func blocked(_ tab: TodosTab) -> [TodoItem] { rows(tab).filter(\.isBlocked) }
    /// A ready row's step on its tab: 1, 2, 3 among the tab's ready rows that have an order (the bridge sorts them first).
    /// nil for a row without one, a blocked row and a done row.
    public func step(_ t: TodoItem, in tab: TodosTab) -> Int? {
        guard t.order != nil, !t.done, !t.isBlocked else { return nil }
        return ready(tab).filter { $0.order != nil }.firstIndex { $0.id == t.id }.map { $0 + 1 }
    }
    /// The one For you count: the For you tab's READY rows (a result to read included; a blocked row cannot be acted on yet,
    /// so it is not counted, #1953). The header ("n for you"), the To-do button's badge and the For you chip all read it, so
    /// they never disagree (the header once said 14, the chip 15).
    /// Never filtered, and it leaves out rows with `ext` (issue, plan and question rows), as the bridge's badge does.
    /// The bridge's count (counts.forYou, the badge's own) while no tap of his is still on its way; else the app's count.
    public var forYouCount: Int {
        if let n = counts?.forYou, inFlight.isEmpty { return n }
        return todos.filter { $0.appTab == .open && !$0.done && !$0.isBlocked && $0.countsForYou }.count
    }
    /// The page's counts (todosView): nil from an older bridge.
    @ObservationIgnored public private(set) var counts: TodoCounts?
    /// Lanes: the tabs are named for whose move it is, as on the board ("Needs you", "Claude's work", "Later").
    public var openTitle: String { "Needs you" + (forYouCount == 0 ? "" : " \(forYouCount)") }
    /// The tab's label: the host's assistant name (BridgeChatTheme.assistantName), "Claude" by default. Ready rows only.
    public func claudeTitle(_ name: String = "Claude") -> String { let n = ready(.claude).count; return "\(name)'s work" + (n == 0 ? "" : " \(n)") }
    public var laterTitle: String { let n = ready(.later).count; return "Later" + (n == 0 ? "" : " \(n)") }
    public var doneTitle: String { "Done" + (doneTodos.isEmpty ? "" : " \(doneTodos.count)") }

    /// The header button: show, or hide.
    public func toggle() { isOpen.toggle(); if isOpen { collapsed = false } }

    public func setExpanded(_ id: Int, _ open: Bool) { if open { expanded.insert(id) } else { expanded.remove(id) } }

    /// A tapped to-do quote or "waits on" chip: the panel opens on that row's tab with the row open, scrolled to it.
    public func reveal(_ id: Int) {
        if showLane?() != true { isOpen = true; collapsed = false }
        guard let t = todos.first(where: { $0.id == id }) else { return }
        tab = t.done ? .done : t.isForClaude ? .claude : t.isOpenItem ? .later : .open
        if t.isBlocked { blockedCollapsed = false }   // a folded Blocked group opens to show it
        setExpanded(id, true)
        revealed = id
    }

    /// A "Your turn" push was tapped (2026-12-09 plan O3): the panel opens now, on that row as soon as a page holds it
    /// (a cold launch has no rows yet). The lower slot shows To do, not Changes.
    public func show(_ id: Int) {
        if showLane?() != true { isOpen = true; collapsed = false }
        if let c = changes, c.lower == .changes { c.lower = .todos }
        if todos.contains(where: { $0.id == id }) { pendingReveal = nil; reveal(id) } else { pendingReveal = id }
    }
    /// The row a tapped push asked for that no page has held yet.
    @ObservationIgnored public private(set) var pendingReveal: Int?

    /// Takes a page: the whole list, unless it says nothing changed.
    public func apply(_ page: TodosPage) {
        if page.todos != nil { counts = page.counts }
        if let rows = page.todos {
            todos = Self.ordered(rows.map { t in
                var t = t
                if let d = inFlight[t.id] { if t.done == d { inFlight[t.id] = nil } else { t.done = d } }
                if unblocking.contains(t.id) { if t.waits.isEmpty { unblocking.remove(t.id) } else { t.waits = []; t.chips.removeAll { !$0.unblocks && !$0.repeats }; t.depth = 0 } }
                return t
            })
            let ids = Set(todos.map(\.id))
            expanded = expanded.intersection(ids)
            if let r = sheetRow, !ids.contains(r) { sheetRow = nil }
            inFlight = inFlight.filter { ids.contains($0.key) }
            unblocking = unblocking.intersection(ids)
        }
        last = page.last
        loaded = true
        onChangesHint?(page.changes)
        if let p = pendingReveal, todos.contains(where: { $0.id == p }) { pendingReveal = nil; reveal(p) }
    }

    /// The change a row's detail links (#2000): the one the bridge stored, else the Changes panel's one row whose source is
    /// the row's branch (in the same repo when both name one). Two or more such rows: none (never a guess).
    public func changeID(_ t: TodoItem) -> String? {
        guard let f = t.from else { return nil }
        if let c = f.change { return c }
        guard let b = f.branch, let rows = changes?.changes else { return nil }
        let hits = rows.filter { c in
            guard c.source == b else { return false }
            guard let r = f.repo, let cr = c.repo else { return true }
            return cr == r || cr.hasSuffix("/" + r) || r.hasSuffix("/" + cr)
        }
        return hits.count == 1 ? hits[0].id : nil
    }
    /// A detail's change that the Changes panel, loaded and reachable, no longer holds (pruned after 30 days, or removed):
    /// drawn as "gone", never as a chip that leads nowhere. Not loaded yet, or unreachable: not gone (it may still be there).
    public func changeGone(_ id: String) -> Bool {
        guard let c = changes, c.loaded, !c.unreachable else { return false }
        return c.row(id) == nil
    }
    /// The words of a detail's change link: "MR !41 Add rate limiter" when the Changes panel has it, else "Change <id>".
    public func changeLinkText(_ id: String) -> String {
        let c = changes?.row(id)
        return TodoWait(change: id, label: c?.ref ?? id).changeText(noun: changes?.one ?? "Change", title: c?.title)
    }

    /// The bridge's order (todosView), kept after a local tick: ready open ones (those with a step first, ascending; then the
    /// newest made first), then blocked ones (the next one up in a chain first, then the step, then the newest), then done
    /// ones (the newest tick first).
    public static func ordered(_ list: [TodoItem]) -> [TodoItem] {
        list.sorted { a, b in
            if a.done != b.done { return !a.done }
            if a.done { let x = a.doneAt ?? 0, y = b.doneAt ?? 0; if x != y { return x > y } }
            else {
                if let x = a.ord, let y = b.ord, a.isBlocked == b.isBlocked, x != y { return x < y }   // the bridge's order (todosView `ord`)
                if a.isBlocked != b.isBlocked { return !a.isBlocked }
                if a.isBlocked && a.depth != b.depth { return a.depth < b.depth }
                if a.order != b.order { return (a.order ?? Int.max) < (b.order ?? Int.max) }
                if a.created != b.created { return a.created > b.created }
            }
            return a.id > b.id
        }
    }

    /// A tick (done), an un-tick (undo), a swipe (delete) or Move to ready (unblock): shown at once, then sent; put back if
    /// the bridge refuses. A bridge that keeps Move to ready to the Mac (no tailnet decision listener) answers 403.
    public func act(_ action: TodoAction, _ id: Int, now: Date = Date()) async {
        guard let i = todos.firstIndex(where: { $0.id == id }) else { return }
        let before = todos
        actionError = nil
        switch action {
        case .delete: todos.remove(at: i); expanded.remove(id); if sheetRow == id { sheetRow = nil }
        case .foryou: todos[i].kind = "for-you"
        case .unblock:
            guard todos[i].isBlocked else { return }
            todos[i].waits = []; todos[i].chips.removeAll { !$0.unblocks && !$0.repeats }; todos[i].depth = 0
            todos[i].readyAt = now.timeIntervalSince1970 * 1000
            unblocking.insert(id)
            todos = Self.ordered(todos)
        case .pause, .resume: break   // story #324: the answer brings its new chip
        case .done where todos[i].repeating: break   // story #324: it stays open (the bridge re-arms it; the run goes to Done)
        case .done, .undo:
            todos[i].done = action == .done
            todos[i].doneAt = action == .done ? now.timeIntervalSince1970 * 1000 : nil
            inFlight[id] = action == .done
            todos = Self.ordered(todos)
        }
        do {
            try await makeClient().todoAction(id, action: action)
            nextPoll = .distantPast
        } catch BridgeError.http(404, _) {
            inFlight[id] = nil; unblocking.remove(id); nextPoll = .distantPast   // gone on the bridge: the next poll drops it
        } catch BridgeError.http(let code, _) where action == .unblock && (code == 403 || code == 400 || code == 415) {
            unblocking.remove(id)
            todos = before
            actionError = "Move to ready works only on the Mac for this bridge. Ask Claude to do it."
        } catch BridgeError.http(400, let message) {   // refused (an issue, plan or card row is never ticked by hand): its words
            inFlight[id] = nil; unblocking.remove(id)
            todos = before
            actionError = message ?? "The bridge refused that."
        } catch {
            inFlight[id] = nil; unblocking.remove(id)
            todos = before
            actionError = "Could not reach the Mac. Try again."
        }
    }

    /// A step's checkbox (to-do #295; step is 1-based): shown at once, then sent; put back with the bridge's words if it
    /// refuses. An input step goes only with its value. When it was the last unticked step the bridge closes the row; the
    /// next poll (at once) brings that.
    public func tickStep(_ id: Int, step: Int, done: Bool, value: String? = nil) async {
        guard let i = todos.firstIndex(where: { $0.id == id }), todos[i].stepTicks, step >= 1, step <= todos[i].steps.count else { return }
        let v = value?.trimmingCharacters(in: .whitespacesAndNewlines)
        if done && todos[i].stepAt(step - 1).input != nil && (v ?? "").isEmpty { return }
        let before = todos
        actionError = nil
        var st = todos[i].steps.indices.map { todos[i].stepAt($0) }
        st[step - 1].done = done; st[step - 1].value = done ? v : nil; st[step - 1].by = done ? "user" : nil
        todos[i].stepState = st
        do {
            try await makeClient().todoStep(id, step: step, done: done, value: done ? v : nil)
            nextPoll = .distantPast
        } catch BridgeError.http(let code, let message) where code == 400 || code == 409 {
            todos = before
            actionError = message ?? "The bridge refused that."
        } catch {
            todos = before
            actionError = "Could not reach the Mac. Try again."
        }
    }

    public func poll() async {
        guard !polling else { return }
        polling = true; defer { polling = false }
        do {
            let c = makeClient()
            var page = try await c.todos(since: last)
            if page.todos == nil && page.unchanged != true { page = try await c.todos(since: -1) }
            apply(page)
            unsupported = false; unreachable = false
        } catch BridgeError.http(404, _) {
            unsupported = true; loaded = true
        } catch {
            if Task.isCancelled || BridgeClient.isCancellation(error) { return }   // the view went away: not unreachable
            unreachable = true; loaded = true
        }
    }

    /// Runs for as long as the calling task: polls on the open/closed cadence while the app is active.
    public func run() async {
        while !Task.isCancelled {
            turns += 1
            if isActive() && Date() >= nextPoll {
                await poll()
                nextPoll = Date().addingTimeInterval((isOpen && !collapsed) || laneVisible ? Self.everyOpen : Self.everyClosed)
            }
            await nap.wait(isActive() ? nextPoll.timeIntervalSinceNow : PollNap.away)
        }
    }
}
