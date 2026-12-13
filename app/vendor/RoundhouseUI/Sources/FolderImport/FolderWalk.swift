import Foundation

/// One file the filter took, where it lives in the pick.
public struct WalkedFile: Hashable, Sendable {
    /// In the picked folder: read only through the run's FolderSource while the run holds the root's access.
    public let url: URL
    /// "Root/Sub/01.nsf": the picked folder's name first (a second picked folder of the same name is "Root 2"); a picked
    /// file is its name alone.
    public let relativePath: String
    public let size: Int64
    public let onDevice: Bool
    /// Taken provisionally: a placeholder with no (or a sniff-only) extension, sniffed once its group's copy is local.
    public let needsSniff: Bool

    public var name: String { (relativePath as NSString).lastPathComponent }
    /// "Root/Sub"; "" for a picked file.
    public var folder: String { (relativePath as NSString).deletingLastPathComponent }
    public var ext: String { (name as NSString).pathExtension.lowercased() }
}

/// What a walk found (plan 3.2).
public struct WalkPlan: Sendable {
    public var roots: [URL] = []
    /// Sorted by `localizedStandardCompare` on the relative path (Track 2 before Track 10), per root in the order picked.
    public var files: [WalkedFile] = []
    /// Files the filter left alone: counted, never listed or read.
    public var otherFiles = 0
    /// .7z / .rar / .rsn names seen (also in `otherFiles`).
    public var archives: [String] = []
    /// The listing stopped past this limit; the run cuts at a group's edge and says "very large".
    public var listingCut: FolderLimits.Cut?
    /// The folder whose listing hit the limit ("Root/Game/Disc 1"): what is below it and after it was not listed, so a
    /// group holding its files may be half a game and is left out (code review a93fe46 item 6).
    public var lastFolder: String?
    /// Folders that could not be listed (locked, gone): skipped and named, never the end of the walk.
    public var unreadable: [String] = []
    /// Old hidden `.name.icloud` stubs of files the filter would take: counted, not read.
    public var notDownloaded = 0
    /// Files of a kind with a cap (`FolderFilter.maxBytes`) over it: never copied.
    public var tooBig: [WalkedFile] = []
    public var bytes: Int64 { files.reduce(0) { $0 + $1.size } }
}

public struct FolderLimits: Sendable, Equatable {
    public var maxFiles: Int
    public var maxBytes: Int64
    /// A file deeper than this many folders below a picked root is not read.
    public var maxDepth: Int
    /// A group bigger than this is left out with a line (nil: no cap). Blue Moon iPad's whole-pick cap is 1 GB until its
    /// Jobs queue holds URLs (review change 2); that is `maxBytes`, not this.
    public var maxGroupBytes: Int64?
    /// Free space needed before the run starts: the kept bytes times this (the local copy and the library).
    public var freeSpaceFactor: Int64
    /// The same for a zip: its copy, what it unpacks to (often more than its size) and the library.
    public var zipFactor: Int64
    /// Entries looked at before the listing gives up on a huge tree of other files (a photo library).
    public var maxVisited: Int

    public init(maxFiles: Int = 5000, maxBytes: Int64 = 4 << 30, maxDepth: Int = 8, maxGroupBytes: Int64? = nil,
                freeSpaceFactor: Int64 = 2, maxVisited: Int = 200_000, zipFactor: Int64 = 4) {
        self.maxFiles = maxFiles; self.maxBytes = maxBytes; self.maxDepth = maxDepth
        self.maxGroupBytes = maxGroupBytes; self.freeSpaceFactor = freeSpaceFactor; self.maxVisited = maxVisited
        self.zipFactor = zipFactor
    }

    public static let standard = FolderLimits()
}

/// The only error the walk throws: Stop (or the task's cancellation). A folder that cannot be read is skipped and named.
public struct FolderWalkStopped: Error {}

/// The listing pass: names, sizes and status only. Skipped without reading: hidden files, `__MACOSX`, `.DS_Store`,
/// `Icon\r`, symbolic links (never followed: no loops, never outside what he picked), packages, anything deeper than
/// `maxDepth`. A file on the device with no extension (or a sniff-only one) is sniffed here; a placeholder is not (the read
/// would download it) and is marked `needsSniff`. The walk goes folder by folder in name order and, past a limit, finishes
/// the folder in hand and stops, so the run's cut can fall on a group's edge.
public enum FolderWalk {
    /// The caller holds each root's access (`FolderSource.beginAccess`) around this call.
    public static func walk(_ roots: [URL], filter: FolderFilter, limits: FolderLimits, source: FolderSource,
                            control: CopyControl, found: ((Int, String) -> Void)? = nil) throws -> WalkPlan {
        var plan = WalkPlan(roots: roots)
        var visited = 0
        var usedTops = Set<String>()

        var bytes: Int64 = 0
        func over() -> FolderLimits.Cut? {
            if plan.files.count > limits.maxFiles { return .files }
            if bytes > limits.maxBytes { return .bytes }
            if visited > limits.maxVisited { return .entries }
            return nil
        }

        func add(_ f: WalkedFile) {
            if let cap = filter.cap(forExtension: f.ext), f.size > cap { plan.tooBig.append(f); return }
            plan.files.append(f)
            bytes += f.size
        }

        func take(_ e: FolderEntry, rel: String) {
            let ext = (e.name as NSString).pathExtension.lowercased()
            switch filter.verdict(forExtension: ext) {
            case .take:
                add(WalkedFile(url: e.url, relativePath: rel, size: e.size, onDevice: e.onDevice, needsSniff: false))
            case .sniff:
                if !e.onDevice {
                    add(WalkedFile(url: e.url, relativePath: rel, size: e.size, onDevice: false, needsSniff: true))
                } else if case .read(let ends) = source.read(e.url, head: filter.headBytes, tail: 0, control: control),
                          filter.sniff?(ends.head) == true {
                    add(WalkedFile(url: e.url, relativePath: rel, size: e.size, onDevice: true, needsSniff: false))
                } else {
                    plan.otherFiles += 1
                }
            case .other:
                plan.otherFiles += 1
                if FolderFilter.archiveExtensions.contains(ext) { plan.archives.append(e.name) }
            }
        }

        func skipped(_ name: String) -> Bool { name.hasPrefix(".") || name == "Icon\r" || name == "__MACOSX" }

        /// ".01.spc.icloud": the stub an older iCloud keeps for a file not downloaded.
        func stub(_ e: FolderEntry) -> Bool {
            guard e.kind == .file, e.name.hasPrefix("."), e.name.lowercased().hasSuffix(".icloud") else { return false }
            let inner = String(e.name.dropFirst().dropLast(".icloud".count))
            return !inner.isEmpty && filter.verdict(forExtension: (inner as NSString).pathExtension) == .take
        }

        func cut(at rel: String) -> Bool {
            guard let c = over() else { return false }
            plan.listingCut = c
            plan.lastFolder = rel
            return true
        }

        func visit(_ dir: URL, rel: String, depth: Int) throws {
            if control.isStopped || Task.isCancelled { throw FolderWalkStopped() }
            let all: [FolderEntry]
            do { all = try source.contents(dir) } catch {
                plan.unreadable.append(rel)
                return
            }
            plan.notDownloaded += all.filter(stub).count
            let items = all.filter { !skipped($0.name) }
                .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
            visited += items.count
            for e in items where e.kind == .file { take(e, rel: rel + "/" + e.name) }
            found?(plan.files.count, (rel as NSString).lastPathComponent)
            if cut(at: rel) { return }
            guard depth < limits.maxDepth else { return }
            for e in items where e.kind == .directory {
                try visit(e.url, rel: rel + "/" + e.name, depth: depth + 1)
                if plan.listingCut != nil { return }
            }
        }

        for root in roots {
            let start = plan.files.count
            defer {   // each root's files in name order, the roots in the order picked
                plan.files[start...].sort { $0.relativePath.localizedStandardCompare($1.relativePath) == .orderedAscending }
            }
            if control.isStopped || Task.isCancelled { throw FolderWalkStopped() }
            let name = root.lastPathComponent
            var top = name, n = 2
            while usedTops.contains(top) { top = "\(name) \(n)"; n += 1 }
            usedTops.insert(top)
            guard let e = try? source.entry(root) else { plan.unreadable.append(top); continue }
            switch e.kind {
            case .directory: try visit(root, rel: top, depth: 0)
            case .file:
                take(e, rel: top)
                _ = plan.listingCut == nil && cut(at: "")
            default: break
            }
            if plan.listingCut != nil { break }
        }
        return plan
    }
}
