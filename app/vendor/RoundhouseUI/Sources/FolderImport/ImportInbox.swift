import Foundation

// The Import folder (nr plans/2026-12-04-import-folder.md step 7; the rules are v1's, nr docs/plans/2026-12-04-import-folder.md
// 3.1 to 3.6): files put in Documents/Import (Files) or dropped on the app's name in the Finder (they land at the top of
// Documents) are claimed one at a time, handed to the app's own importer, then moved to Import/Imported or Import/Couldn't import.
// Nothing is ever deleted except by the app's "Empty Imported…" after he confirms.
//
// This file uses Foundation only and nothing else of this target: Media Player's shell (a Capacitor project, no local packages)
// carries a copy (app-player tools/inbox-sync.sh; its check-release.sh --player fails when the copy differs).

/// The four folders and what the sweep of Documents may take (v1 3.1).
public struct InboxLayout: Sendable {
    public let documents: URL
    /// Top-level names in Documents never swept (compared ignoring case). `Import` and hidden names are always skipped.
    public let reserved: Set<String>
    /// Whether a folder at the top of Documents is taken (Retro, Piano: yes; Kubernetes, Blue Moon iPad: their stores are
    /// folders there, so never).
    public let takesRootFolders: Bool
    /// Folders in Documents whose loose files are swept as drops (Kubernetes' `Imports`: the store's entries are folders).
    public let looseFileFolders: [String]
    /// Extensions (lower-case) a loose file outside Import must have to be taken. Anything put in Import itself is tried.
    public let kinds: Set<String>
    /// The readme's first line: what the app takes.
    public let takes: String
    /// The app's name as the Couldn't import notes say it.
    public let appName: String

    public init(documents: URL, reserved: Set<String>, takesRootFolders: Bool, looseFileFolders: [String] = [],
                kinds: Set<String>, takes: String, appName: String) {
        self.documents = documents
        self.reserved = Set(reserved.map { $0.lowercased() })
        self.takesRootFolders = takesRootFolders
        self.looseFileFolders = looseFileFolders
        self.kinds = Set(kinds.map { $0.lowercased() })
        self.takes = takes
        self.appName = appName
    }

    public static let folderName = "Import"
    public static let importedName = "Imported"
    public static let couldntName = "Couldn't import"
    public static let workingName = ".working"
    public static let readmeName = "How to add music.txt"

    public var importFolder: URL { documents.appendingPathComponent(Self.folderName, isDirectory: true) }
    public var imported: URL { importFolder.appendingPathComponent(Self.importedName, isDirectory: true) }
    public var couldnt: URL { importFolder.appendingPathComponent(Self.couldntName, isDirectory: true) }
    public var working: URL { importFolder.appendingPathComponent(Self.workingName, isDirectory: true) }
    var journalURL: URL { working.appendingPathComponent("journal.json") }

    /// The folders a watcher looks at: a Finder drop lands at the top of Documents, a Files move in Import.
    public var watched: [URL] { [documents, importFolder] + looseFileFolders.map { documents.appendingPathComponent($0, isDirectory: true) } }

    /// The Files app opened on the Import folder ("Show in Files").
    public var filesAppURL: URL? { URL(string: "shareddocuments://" + importFolder.path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed)!) }

    /// A file of the app's own that "Open in" hands back (tapped in Files): not imported twice, it triggers a look. iOS's
    /// `Documents/Inbox` copies (AirDrop, Mail, a source that cannot open in place) are not: they are imported as sent
    /// (code review must-fix 4).
    public func isOwnFile(_ url: URL) -> Bool {
        guard holds(url) else { return false }
        let d = documents.resolvingSymlinksInPath().standardizedFileURL.pathComponents
        let u = url.resolvingSymlinksInPath().standardizedFileURL.pathComponents
        return u[d.count].lowercased() != "inbox"
    }

    /// Anything under the app's Documents.
    public func holds(_ url: URL) -> Bool {
        let d = documents.resolvingSymlinksInPath().standardizedFileURL.pathComponents
        let u = url.resolvingSymlinksInPath().standardizedFileURL.pathComponents
        return u.count > d.count && Array(u.prefix(d.count)) == d
    }

    // MARK: each app's names

    public static let chipKinds: Set<String> = ["nsf", "gbs", "spc", "psf", "minipsf", "psflib", "psf2", "minipsf2", "psf2lib",
                                         "usf", "miniusf", "usflib", "m3u", "m3u8", "zip"]
    public static let scoreKinds: Set<String> = ["mid", "midi", "kar", "musicxml", "mxl", "xml", "gp", "gp3", "gp4", "gp5", "gpx",
                                          "psarc", "txt"]

    /// Blue Moon Piano: Documents is empty but for the "Open in" `Inbox`.
    public static func piano(_ documents: URL, kinds: Set<String> = chipKinds) -> InboxLayout {
        InboxLayout(documents: documents, reserved: ["Inbox"], takesRootFolders: true, kinds: kinds,
                    takes: "game-music files (NSF, GBS, SPC, PSF, PSF2, USF with their library files, .m3u) or a zip of a set",
                    appName: "Blue Moon Piano")
    }

    /// Kubernetes: `Imports` (his pieces), `Backups`, `Takes`, `AudioImports` (Lab), `Exports` are its own; loose files only.
    public static func kubernetes(_ documents: URL, kinds: Set<String> = chipKinds.union(scoreKinds)) -> InboxLayout {
        InboxLayout(documents: documents, reserved: ["Imports", "Backups", "Takes", "AudioImports", "Exports", "Inbox"],
                    takesRootFolders: false, looseFileFolders: ["Imports"], kinds: kinds,
                    takes: "MIDI, MusicXML, Guitar Pro, song archives (.psarc), text tabs, game-music files or a zip of them",
                    appName: "Kubernetes")
    }

    /// Blue Moon (iPad): `Songs` (his songs), `Annotations`, `Imported`, `Soundfonts`, `GameInstruments`, `Exports`; loose files only.
    public static func roundhouseIPad(_ documents: URL,
                                     kinds: Set<String> = chipKinds.union(["nsfe", "vgm", "vgz", "mid", "midi", "smf", "kar", "rmi", "sf2"]))
        -> InboxLayout {
        InboxLayout(documents: documents,
                    reserved: ["Songs", "Annotations", "Imported", "Soundfonts", "GameInstruments", "Exports", "Inbox"],
                    takesRootFolders: false, kinds: kinds,
                    takes: "MIDI files, SoundFonts (.sf2), game-music rips (NSF, GBS, SPC, VGM, PSF, USF) or a zip of them",
                    appName: "Blue Moon")
    }

    /// Media Player: `Inbox` ("Open in" copies) and its Debug logs.
    public static func retro(_ documents: URL,
                             kinds: Set<String> = chipKinds.union(["nsfe", "vgm", "vgz", "mid", "midi"])) -> InboxLayout {
        InboxLayout(documents: documents, reserved: ["Inbox"], takesRootFolders: true, kinds: kinds,
                    takes: "game-music files (NSF, GBS, SPC, VGM, PSF, PSF2, USF with their library files, .m3u), MIDI, a zip or a folder of them",
                    appName: "Media Player")
    }
}

/// What started a look: a watcher event (or a re-look while a file is still arriving) never claims anything while the
/// inbox is held after a Stop; launch, the front and the Import tap (`.user`) clear the hold.
public enum InboxTrigger: Sendable { case user, watcher }

/// What the app's importer made of one claimed item.
public enum InboxResult: Sendable, Equatable {
    case imported(songs: Int)
    case already
    case failed(String)
    case partly(songs: Int, leftOut: [String])
    /// Not tried (no room, Stop): back to Import, no try counted, the run ends here. The reason is the note.
    case notNow(String)
}

/// One claimed item: moved into `.working/<id>/`.
public struct InboxClaim: Sendable, Equatable {
    public let id: String
    public let name: String
    public let tries: Int
    public let url: URL
}

/// The journal line of a claimed item (v1 3.6): written before the move, so a kill leaves it never half in two places.
public struct InboxJournalEntry: Codable, Sendable, Equatable {
    public var id: String
    public var name: String
    public var size: Int64
    public var tries: Int
}

/// The end of one look: what each item came to, or how many wait for a tap.
public struct InboxRun: Sendable, Equatable {
    public var outcomes: [InboxResult]
    public var waiting = 0
    public var noun: (one: String, many: String) = ("song", "songs")

    public init(outcomes: [InboxResult], waiting: Int = 0, noun: (one: String, many: String) = ("song", "songs")) {
        self.outcomes = outcomes
        self.waiting = waiting
        self.noun = noun
    }

    public static func == (a: Self, b: Self) -> Bool { a.outcomes == b.outcomes && a.waiting == b.waiting }

    /// The note line, or nil when there was nothing to say.
    public var lineIfAny: String? { outcomes.isEmpty && waiting == 0 ? nil : line }

    public var line: String {
        if waiting > 0 { return InboxWords.waiting(waiting) }
        if case .notNow(let why)? = outcomes.last, outcomes.count == 1 { return why }
        var songs = 0, already = 0, failed = 0, partly = 0
        var stopped: String?
        for o in outcomes {
            switch o {
            case .imported(let n): songs += n
            case .already: already += 1
            case .failed: failed += 1
            case .partly(let n, _): songs += n; partly += 1
            case .notNow(let why): stopped = why
            }
        }
        var parts: [String] = []
        if songs > 0 { parts.append("Imported \(songs) \(songs == 1 ? noun.one : noun.many) from your Import folder") }
        else if failed == 0 && partly == 0 && already > 0 { parts.append("Nothing new in your Import folder") }
        else { parts.append("Nothing imported from your Import folder") }
        if already > 0 { parts.append("\(already) already in") }
        if failed > 0 { parts.append("\(failed) \(failed == 1 ? "file" : "files") couldn't be imported: see Import › Couldn't import") }
        if partly > 0 { parts.append("\(partly) \(partly == 1 ? "file" : "files") partly imported: see Import › Couldn't import") }
        if let stopped { parts.append(stopped) }
        return parts.joined(separator: " · ")
    }
}

/// The shared words of the Import folder.
public enum InboxWords {
    public static func waiting(_ n: Int) -> String { "\(n) new \(n == 1 ? "file" : "files") in your Import folder" }
    public static func progress(_ n: Int, of: Int) -> String { "File \(n) of \(of) from your Import folder" }
    public static let importButton = "Import"
    public static let closedTwice = "The app closed twice while importing this. Try it by itself, or unzip it first."
    public static func notAKind(_ layout: InboxLayout) -> String {
        "\(layout.appName) imports \(layout.takes). Nothing in this file is one of those."
    }
    public static func readme(_ layout: InboxLayout) -> String {
        """
        Put \(layout.takes) in this folder.
        \(layout.appName) imports them the next time it opens, then moves each one to Imported.
        A file it can't import goes to Couldn't import, with a note beside it saying why.

        """
    }
    /// The help paragraph the Swift apps show (Retro's web help and the HELP.md files say the same). Names the Files app
    /// only: a Finder drop onto the app is handled (it lands at the top of Documents) but not yet seen on a device.
    public static func help(_ layout: InboxLayout) -> String {
        "The Import folder: in the Files app, open On My iPad › \(layout.appName) › Import and put \(layout.takes) there "
            + "(a folder of them works too). The next time \(layout.appName) opens, or at once while it is open, each one is "
            + "imported exactly as Import a folder… would, then moved to Import › Imported; one it can't import goes to "
            + "Couldn't import with a note saying why. While music plays it waits: tap Import on the line. Settings shows "
            + "what Imported holds, with Show in Files and Empty Imported… (the songs stay)."
    }
    public static func partlyNote(_ leftOut: [String]) -> String {
        "Imported, but these were left out:\n" + leftOut.map { "- " + $0 }.joined(separator: "\n")
    }
    /// The App Review notes sentence (plan section 6; v1 6). The user approves it before any upload.
    public static func reviewNotes(_ appName: String) -> String {
        "\(appName)'s folder is visible in the Files app. Files the user puts in its Import folder are imported the "
            + "next time the app opens, then moved to Import/Imported. Import a folder… reads only the folders the user picks "
            + "or drops, and only to copy music files in. The app reads nothing else outside its own folder and makes no "
            + "network requests for this."
    }
    public static let showInFiles = "Show in Files"
    public static let emptyImported = "Empty Imported…"
    public static func emptyAsk(_ bytes: Int64) -> String {
        "Delete the \(sizeText(bytes)) of files in Import › Imported? Their songs stay in the library."
    }
    public static func sizeText(_ b: Int64) -> String {
        b < 1 << 20 ? "\(max(1, (b + 1023) >> 10)) KB" : "\((b + (1 << 20) - 1) >> 20) MB"
    }
}

/// Claim, finish, recover (v1 3.3, 3.6). One per app; every method is safe to call from the main thread (all moves are renames).
public final class ImportInbox: @unchecked Sendable {
    public let layout: InboxLayout
    private let fm = FileManager.default
    private var busy = false
    /// Set by a Stop or a `.notNow`: watcher looks claim nothing until launch, the front or the Import tap (`.user`).
    public private(set) var held = false
    private var stopAsked = false
    /// How many looks in a row each zip without its end record was seen unchanged.
    private var unendedZipLooks: [String: Int] = [:]
    /// Looks after which an unchanged zip with no end record is taken anyway: its importer says why it is broken.
    public static let brokenZipLooks = 3

    /// The app's Stop: the item in hand finishes, no next item is claimed, and the inbox holds (as after a `.notNow`).
    public func stopAfterThisItem() { stopAsked = true }

    public init(_ layout: InboxLayout) { self.layout = layout }

    /// Makes Import, Imported, Couldn't import and the readme (never written over: he may have edited it).
    public func prepare() throws {
        for d in [layout.importFolder, layout.imported, layout.couldnt] { try fm.createDirectory(at: d, withIntermediateDirectories: true) }
        let readme = layout.importFolder.appendingPathComponent(InboxLayout.readmeName)
        if !fm.fileExists(atPath: readme.path) { try Data(InboxWords.readme(layout).utf8).write(to: readme) }
    }

    private func list(_ dir: URL) -> [URL] {
        let keys: [URLResourceKey] = [.isDirectoryKey, .isSymbolicLinkKey, .isPackageKey]
        let all = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys, options: [.skipsHiddenFiles])) ?? []
        return all.filter { !$0.lastPathComponent.hasPrefix(".") }
            .sorted { $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending }
    }

    private func isFolder(_ u: URL) -> Bool {
        let v = try? u.resourceValues(forKeys: [.isDirectoryKey, .isPackageKey])
        return v?.isDirectory == true && v?.isPackage != true
    }

    private func isLink(_ u: URL) -> Bool { (try? u.resourceValues(forKeys: [.isSymbolicLinkKey]))?.isSymbolicLink == true }

    private func ofKind(_ u: URL) -> Bool { layout.kinds.contains(u.pathExtension.lowercased()) }

    /// Items to claim, in order: the top of Documents (a Finder drop), the loose-file folders, then Import; each in name order.
    public func candidates() -> [URL] {
        var out: [URL] = []
        let own = Set([InboxLayout.folderName.lowercased()] + layout.looseFileFolders.map { $0.lowercased() })
        for u in list(layout.documents) where !isLink(u) {
            let n = u.lastPathComponent.lowercased()
            if own.contains(n) || layout.reserved.contains(n) || n.hasSuffix(".log") { continue }
            if isFolder(u) { if layout.takesRootFolders { out.append(u) } } else if ofKind(u) { out.append(u) }
        }
        for f in layout.looseFileFolders {
            for u in list(layout.documents.appendingPathComponent(f, isDirectory: true)) where !isLink(u) && !isFolder(u) && ofKind(u) {
                out.append(u)
            }
        }
        let skip: Set<String> = [InboxLayout.importedName, InboxLayout.couldntName, InboxLayout.readmeName].reduce(into: []) { $0.insert($1.lowercased()) }
        for u in list(layout.importFolder) where !isLink(u) && !skip.contains(u.lastPathComponent.lowercased()) { out.append(u) }
        return out
    }

    /// Size, newest date and count of an item (a folder: its whole tree).
    struct Stamp: Equatable { var size: Int64, date: Date, count: Int }

    func stamp(_ item: URL) -> Stamp? {
        var u = item
        u.removeAllCachedResourceValues()   // a URL keeps the values it read: the second look would see the first
        let keys: Set<URLResourceKey> = [.fileSizeKey, .contentModificationDateKey, .isDirectoryKey]
        guard let v = try? u.resourceValues(forKeys: keys) else { return nil }
        var s = Stamp(size: Int64(v.fileSize ?? 0), date: v.contentModificationDate ?? .distantPast, count: 1)
        if v.isDirectory == true, let e = fm.enumerator(at: u, includingPropertiesForKeys: Array(keys), options: []) {
            for case let f as URL in e {
                guard let fv = try? f.resourceValues(forKeys: keys) else { continue }
                s.size += Int64(fv.fileSize ?? 0)
                s.count += 1
                if let d = fv.contentModificationDate, d > s.date { s.date = d }
            }
        }
        return s
    }

    /// A zip ends in its central directory record ("PK\5\6" within the last 64 KB + 22 bytes): one still being copied does not.
    static func zipLooksWhole(_ u: URL) -> Bool {
        guard let h = try? FileHandle(forReadingFrom: u) else { return false }
        defer { try? h.close() }
        guard let end = try? h.seekToEnd(), end >= 22 else { return false }
        let back = min(end, 65_557)
        try? h.seek(toOffset: end - back)
        guard let tail = try? h.read(upToCount: Int(back)) else { return false }
        return tail.range(of: Data([0x50, 0x4b, 0x05, 0x06])) != nil
    }

    /// The items that stopped changing (v1 3.2): the same size, date and count on two looks with `wait` between, a zip whole.
    public func ready(wait: () async -> Void) async -> [URL] {
        let first = candidates().map { ($0, stamp($0)) }
        guard !first.isEmpty else { return [] }
        await wait()
        return first.compactMap { u, s in
            guard let s, stamp(u) == s else { return nil }
            if !isFolder(u) && u.pathExtension.lowercased() == "zip" && !Self.zipLooksWhole(u) {
                // still arriving, or broken: after a few unchanged looks it goes in, so a broken zip reaches Couldn't
                // import with its reason instead of sitting in Import for good
                let k = u.path, n = (unendedZipLooks[k] ?? 0) + 1
                unendedZipLooks[k] = n
                if n < Self.brokenZipLooks { return nil }
            }
            unendedZipLooks[u.path] = nil
            return u
        }
    }

    // MARK: journal

    public func journal() -> [InboxJournalEntry] {
        guard let d = try? Data(contentsOf: layout.journalURL) else { return [] }
        return (try? JSONDecoder().decode([InboxJournalEntry].self, from: d)) ?? []
    }

    private func writeJournal(_ j: [InboxJournalEntry]) throws {
        if j.isEmpty { try? fm.removeItem(at: layout.journalURL); return }
        try fm.createDirectory(at: layout.working, withIntermediateDirectories: true)
        try JSONEncoder().encode(j).write(to: layout.journalURL, options: .atomic)
    }

    // MARK: claim / finish

    /// Moves the item into `.working/<id>/` (a rename: no second copy even for a 300 MB zip), journal first.
    public func claim(_ item: URL) throws -> InboxClaim {
        let id = String(UUID().uuidString.prefix(8)).lowercased()
        let name = item.lastPathComponent
        var j = journal()
        j.append(InboxJournalEntry(id: id, name: name, size: stamp(item)?.size ?? 0, tries: 1))
        try writeJournal(j)
        let dir = layout.working.appendingPathComponent(id, isDirectory: true)
        let to = dir.appendingPathComponent(name)
        do {
            try fm.createDirectory(at: dir, withIntermediateDirectories: true)
            try fm.moveItem(at: item, to: to)
        } catch {
            try? fm.removeItem(at: dir)
            try? writeJournal(j.filter { $0.id != id })
            throw error
        }
        return InboxClaim(id: id, name: name, tries: 1, url: to)
    }

    /// Moves the claimed item to its result folder, writes the note beside a failure, drops the journal line.
    public func finish(_ c: InboxClaim, _ result: InboxResult) throws {
        try prepare()
        switch result {
        case .imported, .already:
            try place(c.url, in: layout.imported)
        case .failed(let why):
            let at = try place(c.url, in: layout.couldnt)
            try note(why, for: at)
        case .partly(_, let leftOut):
            let at = try place(c.url, in: layout.imported)
            try note(InboxWords.partlyNote(leftOut), for: layout.couldnt.appendingPathComponent(at.lastPathComponent))
        case .notNow:
            try place(c.url, in: layout.importFolder)
        }
        try? fm.removeItem(at: layout.working.appendingPathComponent(c.id, isDirectory: true))
        try writeJournal(journal().filter { $0.id != c.id })
    }

    private func note(_ text: String, for item: URL) throws {
        let t = text.hasSuffix("\n") ? text : text + "\n"
        let u = item.deletingLastPathComponent().appendingPathComponent(item.lastPathComponent + ".txt")
        try Data(t.utf8).write(to: u, options: .atomic)
    }

    /// " (2)" on a clash; a file with the very same bytes as one already there replaces it (nothing is lost).
    @discardableResult
    private func place(_ item: URL, in dir: URL) throws -> URL {
        let name = item.lastPathComponent
        let ext = (name as NSString).pathExtension
        let stem = (name as NSString).deletingPathExtension
        var n = 1
        while true {
            let cand = n == 1 ? name : "\(stem) (\(n))" + (ext.isEmpty ? "" : "." + ext)
            let to = dir.appendingPathComponent(cand)
            if !fm.fileExists(atPath: to.path) {
                try fm.moveItem(at: item, to: to)
                return to
            }
            if !isFolder(item) && !isFolder(to) && fm.contentsEqual(atPath: item.path, andPath: to.path) {
                _ = try fm.replaceItemAt(to, withItemAt: item)
                return to
            }
            n += 1
        }
    }

    /// What a killed run left in `.working/` (v1 3.6): tried once more (tries + 1); a second kill sends it to Couldn't import.
    public func recover() -> [InboxClaim] {
        var j = journal()
        var out: [InboxClaim] = []
        let dirs = (try? fm.contentsOfDirectory(atPath: layout.working.path)) ?? []
        // an item moved in with no journal line (cannot happen with the journal written first, but a hand-edited folder can)
        for d in dirs where d != "journal.json" && !d.hasPrefix(".") && !j.contains(where: { $0.id == d }) {
            if let name = try? fm.contentsOfDirectory(atPath: layout.working.appendingPathComponent(d).path).first {
                j.append(InboxJournalEntry(id: d, name: name, size: 0, tries: 1))
            }
        }
        var keep: [InboxJournalEntry] = []
        for var e in j {
            let url = layout.working.appendingPathComponent(e.id, isDirectory: true).appendingPathComponent(e.name)
            guard fm.fileExists(atPath: url.path) else { continue }   // never moved: still where he put it
            if e.tries >= 2 {
                // the folder goes only once the item is out of it: a failed move must never take his file with it
                guard let at = try? place(url, in: layout.couldnt) else { keep.append(e); continue }
                try? note(InboxWords.closedTwice, for: at)
                try? fm.removeItem(at: layout.working.appendingPathComponent(e.id, isDirectory: true))
                continue
            }
            e.tries += 1
            keep.append(e)
            out.append(InboxClaim(id: e.id, name: e.name, tries: e.tries, url: url))
        }
        try? writeJournal(keep)
        return out
    }

    // MARK: the run

    /// One look (v1 3.2, 3.3): what a killed run left first, then the items that stopped changing, one at a time. When
    /// `mayStart` says no (music or a run is going) nothing is claimed and the run says how many wait. A `.notNow` ends
    /// the look; the rest stay where they are. A second call while one runs returns at once with nothing.
    public func run(stableWait: () async -> Void = { try? await Task.sleep(nanoseconds: 2_000_000_000) },
                    trigger: InboxTrigger = .user,
                    mayStart: () -> Bool,
                    noun: (one: String, many: String) = ("song", "songs"),
                    handle: (URL, Int, Int) async -> InboxResult) async -> InboxRun {
        guard !busy else { return InboxRun(outcomes: [], noun: noun) }
        busy = true
        defer { busy = false }
        try? prepare()
        if trigger == .user { held = false }
        stopAsked = false
        var pending: [InboxClaim] = []
        let recovered = recover()
        let ready = await ready(wait: stableWait)
        let total = recovered.count + ready.count
        guard total > 0 else { return InboxRun(outcomes: [], noun: noun) }
        // after a Stop or "no room" the files wait for launch, the front or the Import tap: a watcher look would claim
        // the item just put back and start again at once (code review must-fix 1)
        if held || !mayStart() {
            // a recovered item goes back to Import with no try counted: it waits like the rest
            for c in recovered { try? finish(c, .notNow("")) }
            return InboxRun(outcomes: [], waiting: total, noun: noun)
        }
        pending = recovered
        var outcomes: [InboxResult] = []
        var queue = ready[...]
        var n = 0
        while true {
            let c: InboxClaim
            if stopAsked && n > 0 {
                for p in pending { try? finish(p, .notNow("")) }
                held = true
                break
            }
            if !pending.isEmpty { c = pending.removeFirst() } else if let u = queue.popFirst() {
                guard let claimed = try? claim(u) else { continue }
                c = claimed
            } else { break }
            n += 1
            let r = await handle(c.url, n, total)
            try? finish(c, r)
            outcomes.append(r)
            if case .notNow = r {
                for p in pending { try? finish(p, .notNow("")) }
                held = true
                break
            }
        }
        return InboxRun(outcomes: outcomes, noun: noun)
    }

    // MARK: Settings

    /// What Import › Imported holds, in bytes.
    public func importedBytes() -> Int64 {
        guard let e = fm.enumerator(at: layout.imported, includingPropertiesForKeys: [.fileSizeKey, .isRegularFileKey]) else { return 0 }
        var t: Int64 = 0
        for case let u as URL in e {
            let v = try? u.resourceValues(forKeys: [.fileSizeKey, .isRegularFileKey])
            if v?.isRegularFile == true { t += Int64(v?.fileSize ?? 0) }
        }
        return t
    }

    /// Settings › Empty Imported… after he confirms in the app's own sheet: the originals go, their songs stay.
    public func emptyImported() throws {
        for u in (try? fm.contentsOfDirectory(at: layout.imported, includingPropertiesForKeys: nil)) ?? [] { try fm.removeItem(at: u) }
    }
}

/// Watches the Import folder and the top of Documents (a drop over Wi-Fi while the app is on screen), settled `settle`
/// seconds before `onChange` (v1 3.2). The app also looks at launch and each time it comes to the front.
public final class InboxWatcher {
    private let urls: [URL]
    private let settle: TimeInterval
    private let queue: DispatchQueue
    private let onChange: () -> Void
    private var sources: [DispatchSourceFileSystemObject] = []
    private var pending: DispatchWorkItem?

    public init(_ urls: [URL], settle: TimeInterval = 1, queue: DispatchQueue = .main, onChange: @escaping () -> Void) {
        self.urls = urls
        self.settle = settle
        self.queue = queue
        self.onChange = onChange
    }

    public func start() {
        stop()
        for u in urls {
            let fd = open(u.path, O_EVTONLY)
            guard fd >= 0 else { continue }
            let s = DispatchSource.makeFileSystemObjectSource(fileDescriptor: fd, eventMask: [.write, .rename, .delete, .extend], queue: queue)
            s.setEventHandler { [weak self] in self?.changed() }
            s.setCancelHandler { close(fd) }
            s.resume()
            sources.append(s)
        }
    }

    private func changed() {
        pending?.cancel()
        let w = DispatchWorkItem { [weak self] in self?.onChange() }
        pending = w
        queue.asyncAfter(deadline: .now() + settle, execute: w)
    }

    public func stop() {
        pending?.cancel()
        for s in sources { s.cancel() }
        sources = []
    }

    deinit { stop() }
}
