import Foundation

/// How one group came out, as the app's importer reports it (each app's importer stays the judge of "already in").
public enum GroupResult: Sendable, Equatable {
    case added(Int)
    case already
    case failed(String)
    case partly(Int, leftOut: [String])
    /// Songs and other things the app adds (Blue Moon iPad's SoundFonts): a group that added only those still counts as added.
    /// With nothing added it is a failure, its left-out list the reason.
    case addedItems(songs: Int, other: [FolderImportSummary.Count], leftOut: [String])
}

/// The end of a run: one line where the app shows import notes, the notes under it, and "Show details" (plan 3.5).
public struct FolderImportSummary: Sendable, Equatable {
    public struct Noun: Sendable, Equatable {
        public var one: String, many: String
        public init(one: String, many: String) { self.one = one; self.many = many }
        public static let song = Noun(one: "song", many: "songs")
        public static let soundFont = Noun(one: "SoundFont", many: "SoundFonts")
        func count(_ n: Int) -> String { "\(n) \(n == 1 ? one : many)" }
    }
    /// So many of a kind that is not the run's noun.
    public struct Count: Sendable, Equatable {
        public var n: Int, noun: Noun
        public init(_ n: Int, _ noun: Noun) { self.n = n; self.noun = noun }
    }
    public struct Detail: Sendable, Equatable, Identifiable {
        public var id: Int
        public var title: String
        public var outcome: String
    }

    /// The picked or dropped roots that are folders (0: files only).
    public var folders: Int
    public var noun: Noun
    public var songs = 0
    /// What was added besides songs, by kind in the order first seen.
    public var otherAdded: [Count] = []
    public var added = 0, already = 0, failed = 0
    public var groupsTotal = 0, groupsDone = 0
    public var otherFiles = 0
    public var archives: [String] = []
    public var cut: FolderLimits.Cut?
    public var limits = FolderLimits.standard
    public var stopped = false
    public var gaveUp = false
    public var noRoom: (need: Int64, free: Int64)?
    /// Folders that could not be listed, skipped.
    public var unreadable: [String] = []
    /// Old `.name.icloud` stubs counted by the walk.
    public var notDownloaded = 0
    /// The limit cut every group: the first one alone is over it (its title).
    public var tooLargeAlone: String?
    /// `run` was called while this run object was already running: nothing was done.
    public var busy = false
    public var details: [Detail] = []

    public init(folders: Int, noun: Noun = .song) {
        self.folders = folders
        self.noun = noun
    }

    public mutating func record(_ r: GroupResult, title: String) {
        let outcome: String
        switch r {
        case .added(let n):
            songs += n; added += 1
            outcome = "\(noun.count(n)) added"
        case .partly(let n, let leftOut):
            songs += n; added += 1
            outcome = "\(noun.count(n)) added · left out: " + leftOut.joined(separator: ", ")
        case .addedItems(let n, let other, let leftOut):
            let other = other.filter { $0.n > 0 }
            if n == 0 && other.isEmpty {
                failed += 1
                outcome = "couldn't: " + (leftOut.isEmpty ? "nothing added" : leftOut.joined(separator: "; "))
                break
            }
            songs += n; added += 1
            for c in other { addOther(c) }
            outcome = Self.listed((n > 0 ? [noun.count(n)] : []) + other.map { $0.noun.count($0.n) }) + " added"
                + (leftOut.isEmpty ? "" : " · left out: " + leftOut.joined(separator: ", "))
        case .already:
            already += 1
            outcome = "already in"
        case .failed(let why):
            failed += 1
            outcome = "couldn't: " + why
        }
        details.append(Detail(id: details.count, title: title, outcome: outcome))
    }

    private mutating func addOther(_ c: Count) {
        if let i = otherAdded.firstIndex(where: { $0.noun == c.noun }) { otherAdded[i].n += c.n } else { otherAdded.append(c) }
    }

    /// "a", "a and b", "a, b and c".
    static func listed(_ parts: [String]) -> String {
        parts.count <= 1 ? parts.joined() : parts.dropLast().joined(separator: ", ") + " and " + parts.last!
    }

    public var line: String {
        if busy { return FolderImportWords.busy }
        var parts: [String] = []
        if songs > 0 || !otherAdded.isEmpty {
            let what = (songs > 0 ? [noun.count(songs)] : []) + otherAdded.map { $0.noun.count($0.n) }
            // files dropped alone (no folder among the roots) are not "from 5 folders"
            parts.append("Imported \(Self.listed(what))" + (folders == 0 ? "" : " from \(folders) \(folders == 1 ? "folder" : "folders")"))
        } else if details.isEmpty && noRoom == nil && cut == nil {
            parts.append("No \(noun.many) found in " + (folders == 0 ? "those files" : folders == 1 ? "that folder" : "those \(folders) folders"))
        } else if already > 0 && failed == 0 {
            parts.append("Nothing new")
        } else {
            parts.append("Nothing imported")
        }
        if already > 0 { parts.append("\(already) skipped (already in)") }
        if failed > 0 { parts.append("\(failed) couldn't be imported") }
        if otherFiles > 0 { parts.append("\(otherFiles) other \(otherFiles == 1 ? "file" : "files") left alone") }
        return parts.joined(separator: " · ")
    }

    public var notes: [String] {
        var out: [String] = []
        if let r = noRoom { out.append(FolderImportWords.noRoom(need: r.need, free: r.free)) }
        if gaveUp { out.append(FolderImportWords.gaveUp) }
        else if stopped { out.append(FolderImportWords.stopped(done: groupsDone, of: groupsTotal)) }
        if let c = cut {
            if let t = tooLargeAlone { out.append(FolderImportWords.oneGameTooLarge(t, c, limits: limits)) }
            else { out.append(FolderImportWords.veryLarge(c, limits: limits)) }
        }
        if !unreadable.isEmpty { out.append(FolderImportWords.unreadable(unreadable)) }
        if notDownloaded > 0 { out.append(FolderImportWords.notDownloaded(notDownloaded)) }
        if !archives.isEmpty { out.append(FolderImportWords.archives(archives)) }
        return out
    }

    public static func == (a: Self, b: Self) -> Bool {
        a.folders == b.folders && a.noun == b.noun && a.songs == b.songs && a.otherAdded == b.otherAdded && a.added == b.added && a.already == b.already
            && a.failed == b.failed && a.groupsTotal == b.groupsTotal && a.groupsDone == b.groupsDone
            && a.otherFiles == b.otherFiles && a.archives == b.archives && a.cut == b.cut && a.limits == b.limits
            && a.stopped == b.stopped && a.gaveUp == b.gaveUp && a.noRoom?.need == b.noRoom?.need
            && a.noRoom?.free == b.noRoom?.free && a.details == b.details && a.unreadable == b.unreadable
            && a.notDownloaded == b.notDownloaded && a.tooLargeAlone == b.tooLargeAlone && a.busy == b.busy
    }
}

/// The shared words (plan 3.5): every app's sheet and summary say the same things.
public enum FolderImportWords {
    static func number(_ n: Int64) -> String {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.locale = Locale(identifier: "en_US")
        return f.string(from: NSNumber(value: n)) ?? "\(n)"
    }

    static func megabytes(_ b: Int64) -> String { number((b + (1 << 20) - 1) >> 20) + " MB" }

    public static func listing(found: Int, folder: String) -> String {
        "Looking in \(folder)… \(found) \(found == 1 ? "file" : "files")"
    }

    /// `done` groups finished; the one in hand is `done + 1`.
    public static func importing(done: Int, of: Int, group: String) -> String {
        "Importing \(min(done + 1, of)) of \(of)" + (group.isEmpty ? "" : " · \(group)")
    }

    public static func downloading(_ relativePath: String) -> String { "Downloading \(relativePath)…" }

    /// The app's grouping reading the files (Piano's and Kubernetes' SetGrouper): `done` read of `of`.
    public static func grouping(done: Int, of: Int) -> String { "Reading files \(done) of \(of)" }

    public static let busy = "Another folder import is running: this one did not start."

    /// The button every Swift app shows beside its "Import files…" (plan Q1; Blue Moon iPad's hub says "Choose a folder…"
    /// beside its "Choose files…").
    public static let button = "Import a folder\u{2026}"

    public static func stopped(done: Int, of: Int) -> String {
        if done == 0 { return "Stopped before anything was imported." }
        let which = done == 1 ? "that one is" : "the \(done) are"
        return "Stopped: \(done) of \(of) imported. Pick the folder again to bring in the rest (\(which) skipped as already in)."
    }

    public static let gaveUp = "Stopped: files in this folder are not downloading. Check the connection, then pick the folder again."

    static func limit(_ cut: FolderLimits.Cut, _ limits: FolderLimits) -> String {
        switch cut {
        case .files: return number(Int64(limits.maxFiles)) + " files"
        case .bytes:
            let gb = Double(limits.maxBytes) / Double(1 << 30)
            return gb == gb.rounded() ? "\(Int(gb)) GB" : megabytes(limits.maxBytes)
        case .entries: return number(Int64(limits.maxVisited)) + " items"
        }
    }

    public static func veryLarge(_ cut: FolderLimits.Cut, limits: FolderLimits) -> String {
        if cut == .entries {
            return "This folder is very large: importing what the first \(limit(cut, limits)) held. Pick a smaller folder for the rest."
        }
        return "This folder is very large: importing the first \(limit(cut, limits)). Pick a smaller folder for the rest."
    }

    /// The first game alone is over the limit, so nothing was imported (code review item 7).
    public static func oneGameTooLarge(_ title: String, _ cut: FolderLimits.Cut, limits: FolderLimits) -> String {
        "\(title) holds more than \(limit(cut, limits)) in one game: nothing was imported. Pick its folders one at a time."
    }

    public static func unreadable(_ folders: [String]) -> String {
        let n = folders.count
        let shown = folders.prefix(3).joined(separator: ", ") + (n > 3 ? " and \(n - 3) more" : "")
        return "\(n) \(n == 1 ? "folder" : "folders") couldn't be read: " + shown
    }

    public static func notDownloaded(_ n: Int) -> String {
        "\(n) \(n == 1 ? "file is" : "files are") not downloaded: open the folder in Files to download \(n == 1 ? "it" : "them"), then pick it again."
    }

    public static func noRoom(need: Int64, free: Int64) -> String {
        "Not enough free space: this needs about \(megabytes(need)) and \(megabytes(free)) is free."
    }

    public static func archives(_ names: [String]) -> String {
        let n = names.count
        return "\(n) \(n == 1 ? "archive" : "archives") (.7z, .rar, .rsn) left alone: unpack \(n == 1 ? "it" : "them") first, then pick the folder again."
    }

    // the importer's standard reasons
    public static func couldntDownload(_ name: String) -> String { "couldn't download \(name)" }
    public static func couldntCopy(_ name: String) -> String { "couldn't copy \(name)" }
    public static func couldntRead(_ name: String) -> String { "couldn't read \(name)" }
    public static func tooBig(_ bytes: Int64, cap: Int64) -> String { "too big (\(megabytes(bytes)); the limit is \(megabytes(cap)))" }
}
