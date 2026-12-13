import Foundation

// The Swift apps hand each claimed Import-folder item to the same FolderImportRun their "Import a folder…" uses (plan step 7:
// "reusing the walk, run and each app's adapter"); this turns that run's summary into the item's result. Not in
// ImportInbox.swift: that file stays free of the rest of this target for Retro's copy.

extension InboxResult {
    /// One item's folder-import summary → where the item goes.
    public init(_ s: FolderImportSummary, layout: InboxLayout) {
        if s.busy { self = .notNow(FolderImportWords.busy); return }
        if let r = s.noRoom { self = .notNow(FolderImportWords.noRoom(need: r.need, free: r.free)); return }
        if s.gaveUp { self = .notNow(FolderImportWords.gaveUp); return }
        // groupsTotal 0: stopped while looking or grouping (code review must-fix 2)
        if s.stopped && (s.groupsTotal == 0 || s.groupsDone < s.groupsTotal) { self = .notNow(InboxWords.stopped); return }
        let couldnt = s.details.filter { $0.outcome.hasPrefix("couldn't") }.map { "\($0.title): \($0.outcome)" }
        let leftOut = s.details.compactMap { d -> String? in
            guard let r = d.outcome.range(of: " · left out: ") else { return nil }
            return "\(d.title): " + d.outcome[r.upperBound...]
        }
        var rest = s
        rest.stopped = false   // a Stop after the last game: nothing is missing
        let extra = rest.notes   // very large, unreadable folders, archives, not downloaded
        let added = s.songs + s.otherAdded.reduce(0) { $0 + $1.n }
        if added > 0 {
            let out = couldnt + leftOut + extra
            self = out.isEmpty ? .imported(songs: added) : .partly(songs: added, leftOut: out)
        } else if s.already > 0 && s.failed == 0 {
            self = .already
        } else if !couldnt.isEmpty || !extra.isEmpty {
            self = .failed((couldnt + extra).joined(separator: "\n"))
        } else {
            self = .failed(InboxWords.notAKind(layout))
        }
    }
}

extension InboxWords {
    public static let stopped = "Stopped: what is left stays in your Import folder for next time."
}
