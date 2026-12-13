import Foundation

/// One item in a picked folder, as the listing sees it: names, sizes and status only (review change 9).
public struct FolderEntry: Sendable, Equatable {
    public enum Kind: Sendable, Equatable { case file, directory, symlink, package, other }
    public var url: URL
    public var name: String
    public var kind: Kind
    public var size: Int64
    /// Its bytes are on the device: not an iCloud placeholder, not a dataless file of another provider. Only such a file
    /// is sniffed during the listing (a read of a placeholder downloads it).
    public var onDevice: Bool

    public init(url: URL, name: String, kind: Kind, size: Int64, onDevice: Bool) {
        self.url = url; self.name = name; self.kind = kind; self.size = size; self.onDevice = onDevice
    }
}

public enum CopyOutcome: Sendable, Equatable {
    case copied
    /// Stop cancelled a wait for the file.
    case stopped
    /// The file did not move for the stall limit (a download that never arrives).
    case timedOut
    case failed(String)
}

/// A file's first and last bytes, read in one coordinated read (Piano's SetGrouper needs a PSF's tag, which is at the end).
public struct FileEnds: Sendable, Equatable {
    public let head: Data
    /// The last bytes after `head` (they never overlap it); empty when none were asked for.
    public let tail: Data
    public let size: Int64

    public init(head: Data, tail: Data, size: Int64) { self.head = head; self.tail = tail; self.size = size }
}

public enum ReadOutcome: Sendable, Equatable {
    case read(FileEnds)
    case stopped
    case timedOut
    case failed(String)
}

/// Every read of a picked folder goes through this (review change 12): the walk and the run start and stop each root's
/// access around everything they do, and nothing else touches the pick. `LocalFolderSource` is the real one; tests use a
/// double that fails on a read outside start/stop.
public protocol FolderSource: AnyObject, Sendable {
    /// `startAccessingSecurityScopedResource`; held for the whole walk and import.
    func beginAccess(_ root: URL) -> Bool
    func endAccess(_ root: URL)
    func entry(_ url: URL) throws -> FolderEntry
    /// A directory's direct contents, hidden items included (the walk skips them and counts old `.name.icloud` stubs).
    func contents(_ dir: URL) throws -> [FolderEntry]
    /// The first `head` bytes (`.max`: the whole file) and the last `tail` bytes, by one coordinated read.
    func read(_ url: URL, head: Int, tail: Int, control: CopyControl) -> ReadOutcome
    /// A coordinated copy of one file to `dst` (its folder exists). Blocks; call it off the main thread.
    func copy(_ src: URL, to dst: URL, control: CopyControl) -> CopyOutcome
}

/// Stop for a run: a flag, and the file coordinator in flight, cancelled when Stop comes (review change 9: "between groups"
/// alone leaves him waiting on a file that never arrives). The run copies files already on the device with a control of
/// their own that Stop never sets, so the group in hand still finishes (code review a93fe46 item 2).
public final class CopyControl: @unchecked Sendable {
    private let lock = NSLock()
    private var stopped = false
    private var coordinator: NSFileCoordinator?

    public init() {}

    public var isStopped: Bool { lock.lock(); defer { lock.unlock() }; return stopped }

    public func stop() {
        lock.lock(); stopped = true; let c = coordinator; lock.unlock()
        c?.cancel()
    }

    func hold(_ c: NSFileCoordinator?) {
        lock.lock(); coordinator = c; let s = stopped; lock.unlock()
        if s { c?.cancel() }
    }
}

/// The stall rule: a wait gives up when the file has not moved (its download status and allocated size) for `limit`
/// seconds; any movement starts the clock again (the Retro code review's item 7: a total of 60 s fails a big file that is
/// still arriving over a slow line).
public struct StallWatch: Sendable {
    public let limit: TimeInterval
    private var since: TimeInterval
    private var last: String

    public init(limit: TimeInterval, now: TimeInterval, signature: String) {
        self.limit = limit; since = now; last = signature
    }

    public mutating func stalled(now: TimeInterval, signature: String) -> Bool {
        if signature != last { last = signature; since = now; return false }
        return now - since > limit
    }
}

/// The real source: FileManager listing, security scope, `NSFileCoordinator` per file (never one coordination held on the
/// root for the whole run: review change 1). A coordinated read downloads an iCloud placeholder or waits for another
/// provider; a watchdog cancels it on Stop or after `stall` seconds with no movement.
public final class LocalFolderSource: FolderSource, @unchecked Sendable {
    public let stall: TimeInterval
    public let tick: TimeInterval

    public init(stall: TimeInterval = 60, tick: TimeInterval = 1) {
        self.stall = stall
        self.tick = tick
    }

    /// The slowest line a download is given time for before a still status counts as stalled.
    public static let slowestLine: Double = 256 * 1024

    /// How long a wait may show no movement before it is "couldn't download": `stall`, or the file's size at
    /// `slowestLine`, whichever is longer. If iCloud downloads into a temp file of its own and swaps it in at the end,
    /// neither the status nor `st_blocks` moves until then (code review a93fe46 item 14, not yet measured on a device):
    /// a 100 MB file then still gets 400 s, not 60.
    public static func waitLimit(stall: TimeInterval, size: Int64) -> TimeInterval {
        max(stall, Double(max(size, 0)) / slowestLine)
    }

    public func beginAccess(_ root: URL) -> Bool { root.startAccessingSecurityScopedResource() }
    public func endAccess(_ root: URL) { root.stopAccessingSecurityScopedResource() }

    static let keys: [URLResourceKey] = [.isRegularFileKey, .isDirectoryKey, .isSymbolicLinkKey, .isPackageKey, .fileSizeKey,
                                         .isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey]

    public func entry(_ url: URL) throws -> FolderEntry {
        let v = try url.resourceValues(forKeys: Set(Self.keys))
        return Self.entry(url, v)
    }

    public func contents(_ dir: URL) throws -> [FolderEntry] {
        let urls = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: Self.keys, options: [])
        return urls.compactMap { u in (try? u.resourceValues(forKeys: Set(Self.keys))).map { Self.entry(u, $0) } }
    }

    static func entry(_ url: URL, _ v: URLResourceValues) -> FolderEntry {
        let kind: FolderEntry.Kind
        if v.isSymbolicLink == true { kind = .symlink }
        else if v.isDirectory == true { kind = v.isPackage == true ? .package : .directory }
        else if v.isRegularFile == true { kind = .file }
        else { kind = .other }
        let onDevice: Bool
        if v.isUbiquitousItem == true { onDevice = v.ubiquitousItemDownloadingStatus == .current }
        else { onDevice = !isDataless(url) }
        return FolderEntry(url: url, name: url.lastPathComponent, kind: kind, size: Int64(v.fileSize ?? 0), onDevice: onDevice)
    }

    /// A file provider's file whose bytes are not here yet (SF_DATALESS in st_flags), iCloud or not.
    static func isDataless(_ url: URL) -> Bool {
        var st = stat()
        guard lstat(url.path, &st) == 0 else { return false }
        return st.st_flags & 0x4000_0000 != 0
    }

    /// What changes while a file downloads: its status and the bytes it holds on disk.
    static func signature(_ url: URL) -> String {
        var st = stat()
        let blocks = lstat(url.path, &st) == 0 ? Int64(st.st_blocks) : -1
        let status = (try? url.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey]))?.ubiquitousItemDownloadingStatus
        return "\(status?.rawValue ?? "-") \(blocks)"
    }

    public func read(_ url: URL, head: Int, tail: Int, control: CopyControl) -> ReadOutcome {
        var out: FileEnds?
        let r = coordinated(url, control: control) { local in
            guard let h = try? FileHandle(forReadingFrom: local) else { return "couldn't read" }
            defer { try? h.close() }
            do {
                let size = Int64(try h.seekToEnd())
                let headCount = Int(min(Int64(max(head, 0)), size))
                try h.seek(toOffset: 0)
                let first = headCount > 0 ? (try h.read(upToCount: headCount) ?? Data()) : Data()
                let tailStart = max(Int64(headCount), size - Int64(max(tail, 0)))
                var last = Data()
                if tail > 0 && tailStart < size {
                    try h.seek(toOffset: UInt64(tailStart))
                    last = try h.readToEnd() ?? Data()
                }
                out = FileEnds(head: first, tail: last, size: size)
                return nil
            } catch { return "couldn't read" }
        }
        switch r {
        case .copied: return out.map { .read($0) } ?? .failed("couldn't read")
        case .stopped: return .stopped
        case .timedOut: return .timedOut
        case .failed(let why): return .failed(why)
        }
    }

    public func copy(_ src: URL, to dst: URL, control: CopyControl) -> CopyOutcome {
        coordinated(src, control: control) { local in
            do { try FileManager.default.copyItem(at: local, to: dst); return nil } catch { return "couldn't copy" }
        }
    }

    /// `body` runs once the bytes are here and returns a failure reason or nil; the wait before it is watched, the body is not.
    private func coordinated(_ url: URL, control: CopyControl, body: (URL) -> String?) -> CopyOutcome {
        if control.isStopped { return .stopped }
        let c = NSFileCoordinator(filePresenter: nil)
        control.hold(c)
        defer { control.hold(nil) }
        let lock = NSLock()
        var arrived = false, timedOut = false
        let size = Int64((try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? 0)
        var watch = StallWatch(limit: Self.waitLimit(stall: stall, size: size), now: Date().timeIntervalSinceReferenceDate,
                               signature: Self.signature(url))
        let timer = DispatchSource.makeTimerSource(queue: .global(qos: .utility))
        timer.schedule(deadline: .now() + tick, repeating: tick)
        timer.setEventHandler {
            lock.lock(); let done = arrived; lock.unlock()
            if done { return }
            if watch.stalled(now: Date().timeIntervalSinceReferenceDate, signature: Self.signature(url)) {
                lock.lock(); timedOut = true; lock.unlock()
                c.cancel()
            }
        }
        timer.resume()
        defer { timer.cancel() }
        var err: NSError?
        var failure: String?
        c.coordinate(readingItemAt: url, options: [.withoutChanges], error: &err) { local in
            lock.lock(); arrived = true; lock.unlock()
            failure = body(local)
        }
        if let err {
            if err.domain == NSCocoaErrorDomain && err.code == NSUserCancelledError {
                lock.lock(); let t = timedOut; lock.unlock()
                if control.isStopped && !t { return .stopped }
                return .timedOut
            }
            return .failed("couldn't download")
        }
        if let failure { return .failed(failure) }
        return .copied
    }
}
