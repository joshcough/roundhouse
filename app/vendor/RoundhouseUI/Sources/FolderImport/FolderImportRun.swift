import Combine
import Foundation

/// One folder import (plan 3.5 with the review's changes): list the pick, group it, cut it at the limits, check free
/// space, then for each group copy its files into a local folder (a coordinated copy per file: the iCloud download, the
/// scope and the memory bound in one place, review change 1), hand the app's importer those local URLs, and remove the
/// copy when the group ends. One group at a time; the app calls it inside its own import lock. Stop is checked between
/// groups and cancels a download in flight; files of the group in hand that are on the device still copy, so it finishes
/// when its files are here and is left out whole when Stop left it short (never half a game). Cancelling the caller's
/// task is a Stop. Nothing is deleted from the pick or the library.
@MainActor
public final class FolderImportRun: ObservableObject {
    public enum Phase: Equatable {
        case idle
        case listing(found: Int, folder: String)
        /// The app's grouping (`.custom`) reading files: `done` read of `of`.
        case grouping(done: Int, of: Int)
        /// `done` groups finished of `of`; `file` is the relative path being copied ("" while the importer runs).
        case importing(done: Int, of: Int, group: String, file: String, downloading: Bool)
        case finished(FolderImportSummary)
    }

    public enum Grouping {
        /// Blue Moon iPad and Retro: `FolderGroups.byFolder`.
        case byFolder
        /// Piano and Kubernetes: the whole filtered pick goes to the app's SetGrouper once (review change 5). The reader
        /// reads files through the run (coordinated, under the run's access, stopped by Stop, with the run's give-up rule).
        /// A file of the pick the grouping puts in no group is counted with the other files, never lost without a word.
        case custom(@MainActor (WalkPlan, HeadReader) async throws -> [ImportGroup])
    }

    /// A file of the group in hand, copied: `url` is local (under the run's work folder, its relative folder kept).
    public struct LocalFile: Sendable, Equatable {
        public let url: URL
        public let relativePath: String
        public let size: Int64
        /// Where it was in the pick: for names and messages only. Never read it: the run's access ends with the run.
        public let original: URL
        public var name: String { url.lastPathComponent }
    }

    public struct LocalGroup: Sendable {
        public let group: ImportGroup
        public let files: [LocalFile]
        /// The group's local folder (each file at `root/<relativePath>`). The run removes it when the importer returns: an
        /// importer that keeps the files past that (Blue Moon iPad's Jobs queue reads them later) calls `keep(at:)`.
        public let root: URL
        public var title: String { group.title }
        public var folder: String { group.folder }

        /// Moves the group's folder to `destination` (it must not exist; its parent is made) and returns the files at their
        /// new place. On the same volume this is a rename, not a copy. The run then has nothing left to remove.
        public func keep(at destination: URL) throws -> [LocalFile] {
            let fm = FileManager.default
            try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true)
            try fm.moveItem(at: root, to: destination)
            return files.map {
                LocalFile(url: destination.appendingPathComponent($0.relativePath), relativePath: $0.relativePath,
                          size: $0.size, original: $0.original)
            }
        }
    }

    /// Reads files of the pick for the app's grouping (code review a93fe46 item 5): one file at a time, the bytes handed
    /// to the caller and not kept, progress in the run's phase, a file that does not arrive remembered (not waited on
    /// again here or at its group's turn), and the run's give-up rule (`giveUpAfter` timeouts in a row).
    @MainActor
    public final class HeadReader {
        let source: FolderSource
        let control: CopyControl
        let giveUpAfter: Int
        let progress: (Int, Int) -> Void
        public private(set) var done = 0
        /// What the progress counts to: the pick's file count, or the files handed to `each`.
        public var total: Int
        public private(set) var gaveUp = false
        private(set) var failed: [String: String] = [:]
        private(set) var timeoutsInARow = 0

        init(source: FolderSource, control: CopyControl, giveUpAfter: Int, total: Int, progress: @escaping (Int, Int) -> Void) {
            self.source = source; self.control = control; self.giveUpAfter = giveUpAfter
            self.total = total; self.progress = progress
        }

        /// The first `head` bytes (`.max`: the whole file) and the last `tail`; nil when it did not arrive, could not be
        /// read, Stop came, or the run gave up.
        public func read(_ file: WalkedFile, head: Int, tail: Int = 0) async -> FileEnds? {
            if gaveUp || control.isStopped || failed[file.relativePath] != nil { return nil }
            let s = source, c = control, u = file.url
            let r = await Task.detached { s.read(u, head: head, tail: tail, control: c) }.value
            done += 1
            progress(done, max(total, done))
            switch r {
            case .read(let ends):
                timeoutsInARow = 0
                return ends
            case .timedOut:
                timeoutsInARow += 1
                failed[file.relativePath] = FolderImportWords.couldntDownload(file.name)
                if timeoutsInARow >= giveUpAfter { gaveUp = true }
            case .failed:
                failed[file.relativePath] = FolderImportWords.couldntRead(file.name)
            case .stopped:
                break
            }
            return nil
        }

        /// Each file that arrives, in order, handed to `body` and then let go: memory stays one file.
        public func each(_ files: [WalkedFile], head: Int, tail: Int = 0,
                         _ body: (WalkedFile, FileEnds) async throws -> Void) async rethrows {
            total = done + files.count
            for f in files {
                if gaveUp || control.isStopped { break }
                if let ends = await read(f, head: head, tail: tail) { try await body(f, ends) }
            }
        }
    }

    @Published public private(set) var phase: Phase = .idle
    @Published public private(set) var stopping = false

    public let source: FolderSource
    /// Each run makes `nr-folder-import-run-<id>` in here and removes it at its end; a killed run's leftovers of that name go
    /// at the next run. Nothing else in this folder is ever touched, and a run still going (another run object in this
    /// process) keeps its folder (code review a93fe46 item 8).
    public let workFolder: URL
    public let limits: FolderLimits
    /// Downloads that time out in a row before the run gives up on the folder.
    public let giveUpAfter: Int
    private let freeSpace: @Sendable (URL) -> Int64?
    private var control = CopyControl()

    public nonisolated static let runPrefix = "nr-folder-import-run-"
    nonisolated static let alive = AliveRuns()

    public init(source: FolderSource = LocalFolderSource(),
                workFolder: URL = FileManager.default.temporaryDirectory.appendingPathComponent("folder-import", isDirectory: true),
                limits: FolderLimits = .standard, giveUpAfter: Int = 3,
                freeSpace: @escaping @Sendable (URL) -> Int64? = FolderImportRun.availableCapacity) {
        self.source = source
        self.workFolder = workFolder
        self.limits = limits
        self.giveUpAfter = giveUpAfter
        self.freeSpace = freeSpace
    }

    public nonisolated static func availableCapacity(_ url: URL) -> Int64? {
        (try? url.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?.volumeAvailableCapacityForImportantUsage
    }

    public var isRunning: Bool {
        switch phase { case .listing, .grouping, .importing: return true; default: return false }
    }

    /// The sheet's Stop.
    public func stop() {
        guard isRunning else { return }
        stopping = true
        control.stop()
    }

    /// Back to idle after the summary was shown.
    public func reset() {
        guard !isRunning else { return }
        phase = .idle
        stopping = false
    }

    public func run(roots: [URL], filter: FolderFilter, grouping: Grouping = .byFolder,
                    noun: FolderImportSummary.Noun = .song,
                    importGroup: @MainActor (LocalGroup) async throws -> GroupResult) async -> FolderImportSummary {
        guard !isRunning else {
            var s = FolderImportSummary(folders: roots.count, noun: noun)
            s.busy = true
            return s
        }
        let control = CopyControl()
        self.control = control
        stopping = false
        phase = .listing(found: 0, folder: roots.first?.lastPathComponent ?? "")
        // the walk and the copies run detached and do not see the caller's cancellation: it is a Stop (review item 13)
        return await withTaskCancellationHandler {
            await perform(roots: roots, filter: filter, grouping: grouping, noun: noun, control: control, importGroup: importGroup)
        } onCancel: {
            control.stop()
        }
    }

    private func perform(roots: [URL], filter: FolderFilter, grouping: Grouping, noun: FolderImportSummary.Noun,
                         control: CopyControl,
                         importGroup: @MainActor (LocalGroup) async throws -> GroupResult) async -> FolderImportSummary {
        var s = FolderImportSummary(folders: roots.count, noun: noun)
        s.limits = limits
        let source = self.source, limits = self.limits
        let fm = FileManager.default

        let runName = Self.runPrefix + UUID().uuidString
        Self.alive.insert(runName)
        defer { Self.alive.remove(runName) }
        sweep()
        let runDir = workFolder.appendingPathComponent(runName, isDirectory: true)
        try? fm.createDirectory(at: runDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: runDir) }

        let opened = roots.map { source.beginAccess($0) }
        defer { for (r, o) in zip(roots, opened) where o { source.endAccess(r) } }
        // dropped files are roots too: the summary counts only the folders (a root that cannot be read counts as one)
        s.folders = roots.filter { ((try? source.entry($0))?.kind ?? .directory) == .directory }.count

        func finish() -> FolderImportSummary {
            phase = .finished(s)
            stopping = false
            return s
        }

        let plan: WalkPlan
        do {
            plan = try await Task.detached {
                try FolderWalk.walk(roots, filter: filter, limits: limits, source: source, control: control) { n, folder in
                    Task { @MainActor [weak self] in
                        guard let self, case .listing = self.phase else { return }
                        self.phase = .listing(found: n, folder: folder)
                    }
                }
            }.value
        } catch {   // FolderWalkStopped: the walk's only error
            s.stopped = true
            return finish()
        }
        s.otherFiles = plan.otherFiles
        s.archives = plan.archives
        s.unreadable = plan.unreadable
        s.notDownloaded = plan.notDownloaded
        for f in plan.tooBig {
            s.record(.failed(FolderImportWords.tooBig(f.size, cap: filter.cap(forExtension: f.ext) ?? 0)), title: f.name)
        }

        var failedPaths: [String: String] = [:]
        var timeoutsInARow = 0
        var groups: [ImportGroup]
        switch grouping {
        case .byFolder: groups = FolderGroups.byFolder(plan, filter: filter)
        case .custom(let make):
            let reader = HeadReader(source: source, control: control, giveUpAfter: giveUpAfter, total: plan.files.count) {
                [weak self] done, of in self?.phase = .grouping(done: done, of: of)
            }
            do { groups = try await make(plan, reader) } catch {
                s.groupsTotal = 1
                s.record(.failed(error.localizedDescription), title: roots.first?.lastPathComponent ?? "")
                return finish()
            }
            if reader.gaveUp { s.gaveUp = true; return finish() }
            failedPaths = reader.failed
            timeoutsInARow = reader.timeoutsInARow
        }
        if control.isStopped { s.stopped = true; return finish() }

        let grouped = Set(groups.flatMap { $0.files.map(\.relativePath) })
        s.otherFiles += plan.files.filter { !grouped.contains($0.relativePath) && !filter.isLibrary($0.ext) }.count

        // past a listing limit, what is below and after the last folder listed was never seen: a group holding its files
        // (or its disc folders' files) may be half a game, so it is left out (code review item 6)
        let firstTitle = groups.first?.title
        if plan.listingCut != nil, let last = plan.lastFolder {
            let lastGame = FolderGroups.gameFolder(last)
            groups.removeAll { g in g.files.contains { $0.folder == last || FolderGroups.gameFolder($0.folder) == lastGame } }
        }
        let cut = limits.cut(groups)
        groups = cut.kept
        s.cut = cut.cut ?? plan.listingCut
        if s.cut != nil, groups.isEmpty, let t = firstTitle { s.tooLargeAlone = t }    // item 7: the first game alone is over
        for g in cut.tooBig { s.record(.failed(FolderImportWords.tooBig(g.bytes, cap: limits.maxGroupBytes ?? 0)), title: g.title) }
        s.groupsTotal = groups.count

        // the local copy and the library: x2; a zip is unpacked as well, and may grow past twice its size
        var seen = Set<String>(), need: Int64 = 0
        for f in groups.flatMap(\.files) where seen.insert(f.relativePath).inserted {
            need += f.size * (f.ext == "zip" ? limits.zipFactor : limits.freeSpaceFactor)
        }
        // a volume that gives no answer (a provider that cannot say) is let through: the importer's own write errors still
        // end its group with a line
        if let free = freeSpace(runDir), free < need {
            s.noRoom = (need, free)
            return finish()
        }

        // files on the device copy with this control, which Stop never sets: the group in hand finishes (item 2)
        let finishing = CopyControl()
        for (i, g) in groups.enumerated() {
            if control.isStopped || Task.isCancelled { s.stopped = true; break }
            phase = .importing(done: i, of: groups.count, group: g.title, file: "", downloading: false)
            if let bad = g.files.first(where: { failedPaths[$0.relativePath] != nil }) {
                s.record(.failed(failedPaths[bad.relativePath]!), title: g.title)
                s.groupsDone += 1
                continue
            }
            let dir = runDir.appendingPathComponent("g\(i)", isDirectory: true)
            var local: [(file: WalkedFile, url: URL)] = []
            var short = false, failure: String?
            for f in g.files {
                if control.isStopped && !f.onDevice { short = true; break }   // no new download after Stop
                phase = .importing(done: i, of: groups.count, group: g.title, file: f.relativePath, downloading: !f.onDevice)
                let to = dir.appendingPathComponent(f.relativePath)
                try? fm.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
                let src = f.url, c = f.onDevice ? finishing : control
                switch await Task.detached(operation: { source.copy(src, to: to, control: c) }).value {
                case .copied:
                    local.append((f, to))
                    timeoutsInARow = 0
                case .stopped:
                    short = true
                case .timedOut:
                    timeoutsInARow += 1
                    failure = FolderImportWords.couldntDownload(f.name)
                case .failed:
                    failure = FolderImportWords.couldntCopy(f.name)
                }
                if let failure { failedPaths[f.relativePath] = failure; break }
                if short { break }
            }
            if let failure {
                try? fm.removeItem(at: dir)
                s.record(.failed(failure), title: g.title)
                s.groupsDone += 1
                if timeoutsInARow >= giveUpAfter { s.gaveUp = true; break }
                continue
            }
            if short {
                try? fm.removeItem(at: dir)
                s.stopped = true
                break
            }
            // a placeholder taken by its name alone is sniffed now that its bytes are here
            local = local.filter { item in
                guard item.file.needsSniff else { return true }
                let head = (try? FileHandle(forReadingFrom: item.url)).flatMap { h -> Data? in
                    defer { try? h.close() }
                    return try? h.read(upToCount: filter.headBytes)
                } ?? Data()
                if filter.sniff?(head) == true { return true }
                try? fm.removeItem(at: item.url)
                s.otherFiles += 1
                return false
            }
            if !local.isEmpty {
                phase = .importing(done: i, of: groups.count, group: g.title, file: "", downloading: false)
                let files = local.map { LocalFile(url: $0.url, relativePath: $0.file.relativePath, size: $0.file.size, original: $0.file.url) }
                var kept = g
                kept.files = local.map(\.file)
                let result: GroupResult
                do { result = try await importGroup(LocalGroup(group: kept, files: files, root: dir)) } catch {
                    result = .failed(error.localizedDescription)
                }
                s.record(result, title: g.title)
            }
            try? fm.removeItem(at: dir)
            s.groupsDone += 1
            if control.isStopped && i + 1 < groups.count { s.stopped = true; break }
        }
        return finish()
    }

    /// A killed run's folder goes; a running one's (another run object) and anything not a run's stays.
    private func sweep() {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: workFolder.path) else { return }
        for n in names where n.hasPrefix(Self.runPrefix) && !Self.alive.contains(n) {
            try? fm.removeItem(at: workFolder.appendingPathComponent(n, isDirectory: true))
        }
    }
}

/// The run folders of this process's runs still going.
final class AliveRuns: @unchecked Sendable {
    private let lock = NSLock()
    private var names = Set<String>()
    func insert(_ n: String) { lock.lock(); names.insert(n); lock.unlock() }
    func remove(_ n: String) { lock.lock(); names.remove(n); lock.unlock() }
    func contains(_ n: String) -> Bool { lock.lock(); defer { lock.unlock() }; return names.contains(n) }
}
