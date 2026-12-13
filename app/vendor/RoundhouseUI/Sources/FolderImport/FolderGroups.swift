import Foundation

/// What becomes one album / set, imported in one step (a game = one step of the progress bar).
public struct ImportGroup: Sendable, Equatable {
    public var id: String
    /// The fallback title when the files carry none: the folder's name, a zip's name without ".zip".
    public var title: String
    /// The relative folder ("Root/Sub"; for a disc folder, its game's folder).
    public var folder: String
    public var files: [WalkedFile]
    public var isZip: Bool

    public init(id: String, title: String, folder: String, files: [WalkedFile], isZip: Bool = false) {
        self.id = id; self.title = title; self.folder = folder; self.files = files; self.isZip = isZip
    }

    public var bytes: Int64 { files.reduce(0) { $0 + $1.size } }
}

/// The grouping rule for Blue Moon iPad and Retro (review change 5). Piano and Kubernetes pass the whole pick to their own
/// SetGrouper instead (`FolderImportRun.Grouping.custom`).
public enum FolderGroups {
    static let discFolder = try! NSRegularExpression(pattern: "^(disc|disk|cd)[ _-]*[0-9a-z]{1,2}$", options: [.caseInsensitive])

    /// A folder that directly holds taken files is a group (also when it has subfolders); a "Disc 1" / "CD 2" folder joins
    /// its parent's group (the same rule as Retro's FolderPick); each zip is a group of its own. A set library in the group's
    /// folder or any folder above it goes with the group when the group holds one of the kinds it serves. A folder holding
    /// only libraries is no group. A flat folder of many one-file games stays one group.
    public static func byFolder(_ plan: WalkPlan, filter: FolderFilter) -> [ImportGroup] {
        let libs = plan.files.filter { filter.isLibrary($0.ext) }
        var order: [String] = [], byKey: [String: (folder: String, zip: Bool, files: [WalkedFile])] = [:]
        for f in plan.files where !filter.isLibrary(f.ext) {
            let zip = f.ext == "zip"
            let folder = gameFolder(f.folder)
            let key = zip ? f.relativePath : folder
            if byKey[key] == nil { order.append(key); byKey[key] = (folder, zip, []) }
            byKey[key]!.files.append(f)
        }
        var out: [ImportGroup] = []
        for key in order {
            let g = byKey[key]!
            var files = g.files
            if !g.zip {
                let kinds = Set(files.map(\.ext))
                for l in libs {
                    // a library in "Game/Disc 1" belongs to the game "Game", like the disc's songs (code review item 1)
                    let lf = gameFolder(l.folder)
                    guard g.folder == lf || lf.isEmpty || g.folder.hasPrefix(lf + "/") else { continue }
                    if !(filter.libraries[l.ext] ?? []).isDisjoint(with: kinds) { files.append(l) }
                }
            }
            let title: String
            if g.zip || g.folder.isEmpty { title = (files[0].name as NSString).deletingPathExtension }   // a picked loose file
            else { title = (g.folder as NSString).lastPathComponent }
            out.append(ImportGroup(id: key, title: title, folder: g.folder, files: files, isZip: g.zip))
        }
        return out
    }

    static func gameFolder(_ folder: String) -> String {
        let leaf = (folder as NSString).lastPathComponent
        let parent = (folder as NSString).deletingLastPathComponent
        if !parent.isEmpty, discFolder.firstMatch(in: leaf, range: NSRange(leaf.startIndex..., in: leaf)) != nil { return parent }
        return folder
    }
}

extension FolderLimits {
    /// Which limit cut the pick: `entries` is `maxVisited` (a huge tree of other files), not "the first 5,000 files".
    public enum Cut: Sendable, Equatable { case files, bytes, entries }

    /// Groups in order while the pick stays under `maxFiles` and `maxBytes` (a file two groups share counts once); the
    /// first group that would go over ends the list: never half a game. A group over `maxGroupBytes` is left out and the
    /// rest go on.
    public func cut(_ groups: [ImportGroup]) -> (kept: [ImportGroup], tooBig: [ImportGroup], cut: Cut?) {
        var kept: [ImportGroup] = [], tooBig: [ImportGroup] = []
        var files = 0, bytes: Int64 = 0, seen = Set<String>()
        for g in groups {
            if let cap = maxGroupBytes, g.bytes > cap { tooBig.append(g); continue }
            let new = g.files.filter { !seen.contains($0.relativePath) }
            let n = new.count, b = new.reduce(0) { $0 + $1.size }
            if files + n > maxFiles { return (kept, tooBig, .files) }
            if bytes + b > maxBytes { return (kept, tooBig, .bytes) }
            files += n; bytes += b
            for f in new { seen.insert(f.relativePath) }
            kept.append(g)
        }
        return (kept, tooBig, nil)
    }
}

/// Names for an app that keeps a set's files in one flat folder (review change 6: a tree has `01.spc` in every game folder).
public enum FolderNames {
    /// `name` if no file in `taken` has it (any case, any Unicode normalisation: APFS holds "é" spelled two ways as one
    /// file), else "name 2.ext", "name 3.ext"…; adds the answer to `taken`.
    public static func unique(_ name: String, taken: inout Set<String>) -> String {
        let base = (name as NSString).deletingPathExtension, ext = (name as NSString).pathExtension
        func key(_ s: String) -> String { s.precomposedStringWithCanonicalMapping.lowercased() }
        var out = name, n = 2
        while taken.contains(key(out)) {
            out = ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)"
            n += 1
        }
        taken.insert(key(out))
        return out
    }

    /// The "already in" check before a set is written again (review change 7): `folder` exists and holds exactly these
    /// file names with these sizes, and, when `sample` is given, its file of that name holds the same bytes as the
    /// sample's local copy (code review item 10: every SPC is one size and rips are named 01.spc…, so names and sizes
    /// alone call a different game at the same set id "already in"). Nothing is written when it does.
    public static func holdsSameFiles(_ folder: URL, _ files: [(name: String, size: Int64)],
                                      sample: (name: String, url: URL)? = nil) -> Bool {
        guard namesAndSizesMatch(folder, files) else { return false }
        guard let sample else { return true }
        return sameBytes(folder.appendingPathComponent(sample.name), sample.url)
    }

    /// Streamed, a megabyte at a time.
    static func sameBytes(_ a: URL, _ b: URL) -> Bool {
        guard let ha = try? FileHandle(forReadingFrom: a), let hb = try? FileHandle(forReadingFrom: b) else { return false }
        defer { try? ha.close(); try? hb.close() }
        while true {
            let da = ((try? ha.read(upToCount: 1 << 20)) ?? nil) ?? Data()
            let db = ((try? hb.read(upToCount: 1 << 20)) ?? nil) ?? Data()
            if da != db { return false }
            if da.isEmpty { return true }
        }
    }

    static func namesAndSizesMatch(_ folder: URL, _ files: [(name: String, size: Int64)]) -> Bool {
        guard let urls = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey],
                                                                      options: [.skipsHiddenFiles]) else { return false }
        var there: [String: Int64] = [:]
        for u in urls { there[u.lastPathComponent] = Int64((try? u.resourceValues(forKeys: [.fileSizeKey]))?.fileSize ?? -1) }
        guard there.count == files.count else { return false }
        return files.allSatisfy { there[$0.name] == $0.size }
    }
}
