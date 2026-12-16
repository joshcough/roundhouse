import Foundation

/// Where a to-do row comes from (docs/plans/2026-12-11-app-parity.md section 1): the same rules as the web board's
/// TodosHelpers.purs and Bridge/Types/Todo.purs. Pure: unit-tested in TodoSourcesTests.
extension TodoItem {
    /// A Jira ticket's row: an issue row whose ext is issue:jira:<host>/<KEY>. It stays under the Issues chip; only its tag differs.
    public var isJira: Bool { source == "issue" && (ext ?? "").hasPrefix("issue:jira:") }
    /// An issue, plan or ci row: done when its source says so, never by hand (the bridge refuses a tick).
    public var isExternal: Bool { source == "issue" || source == "plan" || source == "ci" || source == "review" } // review: a new comment on his change (story #178); its tick is served
    /// A question card's row: answered only through its card (the chat's), so it has no tick box and no Reply.
    public var isCardQuestion: Bool { source == "question" && ask != nil }
    /// The hand actions the bridge takes on this row now (its served `actions`, bridge/todos.mjs todoActions). An older
    /// bridge's row: none on an issue, plan, ci or card question row; a source this app does not know: none.
    public var handActions: [String] {
        if let actions { return actions }
        if isExternal || isCardQuestion || source == "unknown" { return [] }
        return done ? ["undo", "delete"] : ["done", "delete"] + (kind == "for-you" ? [] : ["foryou"])
    }
    /// The one gate of a tick box (tick, un-tick, the detail's Done): only when the bridge takes it.
    public var canHandAct: Bool { handActions.contains(done ? "undo" : "done") }
    /// A question row (a card's or a note's): its Reply reads "↩ Answer".
    public var isQuestion: Bool { source == "question" }

    /// The small tag on a row: the bridge's (todoTag), else the app's own words; a source it does not know is "Unknown".
    public var tag: String {
        if let servedTag { return servedTag }
        switch source {
        case "issue": return isJira ? "Jira" : "Issue"
        case "plan": return "Plan"
        case "question": return "Question"
        case "ci": return "CI"
        case "review": return "Review"
        case "quick": return "Quick"
        default: return "Unknown"
        }
    }

    /// A plan row's file name and line ("multi-tab-board.md:42"), from its path.
    public var fileName: String? {
        guard let p = path else { return nil }
        let name = p.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? p
        return name + (line.map { ":\($0)" } ?? "")
    }

    /// A done question row's status chip: how it ended ("Answered", "Timed out", "Withdrawn", "Closed", "Superseded"; a newer
    /// bridge's word as it comes), "Done" when he marked it done by hand (an older row with no outcome: "Answered" when it was a
    /// card or its note says so). nil on an open row and on every other row.
    public var questionStatus: String? {
        if let s = status { return s.text }   // the bridge's words (todoStatus; to-do #179): every client says the same
        if servedTab != nil { return nil }     // a bridge that decides it sent none: no chip
        guard source == "question", done else { return nil }
        switch outcome {
        case "answered": return "Answered"
        case "timed out": return "Timed out"
        case "withdrawn": return "Withdrawn"
        case "closed": return "Closed"
        case "superseded": return "Superseded"
        case "decided by Claude": return "Claude decided"
        case let o?: return o
        case nil: return ask != nil || doneNote == "answered in the chat" ? "Answered" : "Done"
        }
    }

    /// The status chip is green (Answered, Done; "Ticked" is an older bridge's word for Done); the others are orange.
    public static func statusIsGood(_ s: String) -> Bool { s == "Answered" || s == "Done" || s == "Ticked" }

    /// A row's repo: an issue or plan row's own; a quick row's where-it-came-from repo, when it names one.
    public var sourceRepo: String? { repo ?? from?.repo }

    /// Counted in the For you count and the badge: not an issue, plan or question row (the bridge's badge leaves rows with
    /// `ext` out too).
    public var countsForYou: Bool { ext == nil }
}

/// The "From" chips over the To do tabs: All, or one source. Raw values are the board's ids (its saved value and test ids).
public enum TodoSource: String, CaseIterable, Sendable {
    case all, quick, issue, plan, question

    public var name: String {
        switch self {
        case .all: return "All"
        case .quick: return "Quick"
        case .issue: return "Issues"
        case .plan: return "Plans"
        case .question: return "Questions"
        }
    }
}

/// The lane's filter: a source and a repo (nil: all repos).
public enum TodoSources {
    public static func passes(_ from: TodoSource, repo: String?, _ t: TodoItem) -> Bool {
        let srcOk = from == .all || t.source == from.rawValue
        let repoOk = repo == nil || t.sourceRepo == repo
        return srcOk && repoOk
    }

    /// The repo menu's entries: every repo a row names, sorted, each once.
    public static func repos(_ rows: [TodoItem]) -> [String] {
        Array(Set(rows.compactMap(\.sourceRepo))).sorted()
    }
}
