import Foundation
import SwiftUI
import UniformTypeIdentifiers

/// Folders (and files) dropped on an app's import surface (import-folder plan step 5): they go to the same `FolderImportRun` as
/// "Import a folder…", so the run's filter, limits, grouping and refusals are the button's.
///
/// Each item is asked for in place first (Files and Finder share a folder in place; its security scope comes with the URL and the run
/// opens and closes it for the whole run, as for a pick). An item that arrives as the system's temporary copy is moved into our own
/// drop folder inside the load callback, because that copy is removed when the callback returns; a move on the same volume costs
/// nothing. Our copies are removed by `release` when the run that read them ends; a killed app's copies go at the next drop. The
/// dropped originals are only ever read. A dragged link or text is refused (it is not a file).
public struct DroppedItems: Sendable {
    /// The roots for the run, in drop order.
    public let urls: [URL]
    /// Items that were not files or folders, or could not be loaded.
    public let refused: Int
    /// Our own copy folder (nil when every item was read in place).
    let copies: URL?
    /// In-place items whose security scope was opened inside the load callback (where it is surely valid) and is held until
    /// `release`; the run opens it again for itself.
    let accessed: [URL]

    /// The line for items that could not be taken, or nil.
    public var refusedNote: String? {
        refused == 0 ? nil : "\(refused) dropped \(refused == 1 ? "item" : "items") couldn't be read."
    }
}

public enum FolderDrop {
    /// What the drop targets take: folders and any file (the run's filter refuses what the app does not import).
    public static let types: [UTType] = [.folder, .fileURL, .item]
    /// Our copy folders are named with this inside the drop root; nothing else there is touched.
    public static let copyPrefix = "nr-folder-drop-"
    public static var defaultRoot: URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("folder-drop", isDirectory: true)
    }
    static let alive = DropCopies()

    /// The type to load an item as: a folder first, else a file's type. A link (`public.url`) is never a file. Text (plain, rich,
    /// HTML, a web archive) is a file only when the item carries a file name with an extension (a .txt tab dragged from Files);
    /// a selection dragged from a page has none and is not taken. A type id the system cannot place (an extension no app
    /// declares, `.spc`) is a file.
    static func loadType(_ p: NSItemProvider) -> String? {
        if p.hasItemConformingToTypeIdentifier(UTType.folder.identifier) { return UTType.folder.identifier }
        let named = !((p.suggestedName ?? "") as NSString).pathExtension.isEmpty
        for id in p.registeredTypeIdentifiers {
            guard let t = UTType(id) else { return id }
            if t.conforms(to: .url) { continue }
            if (t.conforms(to: .text) || t.conforms(to: .webArchive)) && !named { continue }
            if t.isDynamic || t.conforms(to: .data) || t.conforms(to: .directory) || t.conforms(to: .package) { return id }
        }
        return nil
    }

    /// Inside this app's temporary folder: where the system puts the copy of a dropped item. Only such a URL is ever moved; anything
    /// else handed as "not in place" is copied, so nothing of the user's can be moved by a provider that misreports.
    static func isSystemCopy(_ url: URL) -> Bool {
        let tmp = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path + "/"
        return url.resolvingSymlinksInPath().standardizedFileURL.path.hasPrefix(tmp)
    }

    /// The drop holds something a run can read (the drop target says no to a link or text alone).
    public static func accepts(_ providers: [NSItemProvider]) -> Bool { providers.contains { loadType($0) != nil } }

    /// The drop holds a folder (Blue Moon iPad sends folder drops to the folder run and file drops to its file importer).
    public static func hasFolder(_ providers: [NSItemProvider]) -> Bool {
        providers.contains { $0.hasItemConformingToTypeIdentifier(UTType.folder.identifier) }
    }

    /// Loads every item: in place when it can be, else moved out of the system's copy into `root`. Hand `urls` to the run, then
    /// call `release` when the run ends.
    public static func load(_ providers: [NSItemProvider], into root: URL = defaultRoot) async -> DroppedItems {
        let fm = FileManager.default
        sweep(root)
        let copies = root.appendingPathComponent(copyPrefix + UUID().uuidString, isDirectory: true)
        alive.insert(copies.lastPathComponent)
        var urls: [URL] = [], refused = 0, madeCopies = false, accessed: [URL] = []
        for (i, p) in providers.enumerated() {
            guard let type = loadType(p) else { refused += 1; continue }
            // each item in its own folder: two dropped folders of one name never meet
            let slot = copies.appendingPathComponent("\(i)", isDirectory: true)
            let got: (url: URL, scoped: Bool)? = await withCheckedContinuation { (k: CheckedContinuation<(url: URL, scoped: Bool)?, Never>) in
                let progress = p.loadInPlaceFileRepresentation(forTypeIdentifier: type) { url, inPlace, _ in
                    guard let url else { k.resume(returning: nil); return }
                    // in place: its scope opened here, while the callback surely holds it, and kept until release
                    if inPlace { k.resume(returning: (url, url.startAccessingSecurityScopedResource())); return }
                    // the system's copy: gone when this returns
                    do {
                        try fm.createDirectory(at: slot, withIntermediateDirectories: true)
                        let to = slot.appendingPathComponent(url.lastPathComponent)
                        if FolderDrop.isSystemCopy(url), (try? fm.moveItem(at: url, to: to)) != nil {} else { try fm.copyItem(at: url, to: to) }
                        k.resume(returning: (to, false))
                    } catch {
                        k.resume(returning: nil)
                    }
                }
                _ = progress
            }
            if let (got, scoped) = got {
                if scoped { accessed.append(got) }
                urls.append(got)
                if got.standardizedFileURL.path.hasPrefix(copies.standardizedFileURL.path + "/") { madeCopies = true }
            } else {
                refused += 1
            }
        }
        if !madeCopies {
            alive.remove(copies.lastPathComponent)
            try? fm.removeItem(at: copies)
        }
        return DroppedItems(urls: urls, refused: refused, copies: madeCopies ? copies : nil, accessed: accessed)
    }

    /// The run that read a drop has ended: our copies go and the scopes taken at the load close. Folders read in place are not
    /// touched.
    public static func release(_ d: DroppedItems) {
        for u in d.accessed { u.stopAccessingSecurityScopedResource() }
        guard let c = d.copies else { return }
        alive.remove(c.lastPathComponent)
        try? FileManager.default.removeItem(at: c)
    }

    /// Our copies for an app that kept only the URLs: each URL inside one of our copy folders under `root` takes that copy folder
    /// with it; any other URL (a pick, a folder read in place) is left alone. It does not close in-place scopes: an app holding a
    /// drop calls `release(_:)`.
    public static func release(urls: [URL], root: URL = defaultRoot) {
        let r = root.standardizedFileURL.path + "/"
        for u in urls {
            let p = u.standardizedFileURL.path
            guard p.hasPrefix(r) else { continue }
            let first = p.dropFirst(r.count).split(separator: "/").first.map(String.init) ?? ""
            guard first.hasPrefix(copyPrefix) else { continue }
            alive.remove(first)
            try? FileManager.default.removeItem(at: root.appendingPathComponent(first, isDirectory: true))
        }
    }

    /// For the apps' simulator seams (XCUITest cannot drag from Files): one provider per URL, handing it as the system hands a dropped
    /// item it copies (a temporary copy, removed when the load callback returns), a folder as `public.folder`. The URLs are only read.
    public static func simulatedDrop(_ urls: [URL]) -> [NSItemProvider] {
        urls.map { url in
            let p = NSItemProvider()
            p.suggestedName = url.lastPathComponent
            let isDir = (try? url.resourceValues(forKeys: [.isDirectoryKey]).isDirectory) == true
            let type = isDir ? UTType.folder : (UTType(filenameExtension: url.pathExtension) ?? .data)
            p.registerFileRepresentation(forTypeIdentifier: type.identifier, fileOptions: [], visibility: .all) { done in
                let fm = FileManager.default
                let dir = fm.temporaryDirectory.appendingPathComponent("simulated-drop-\(UUID().uuidString)", isDirectory: true)
                let tmp = dir.appendingPathComponent(url.lastPathComponent)
                do {
                    try fm.createDirectory(at: dir, withIntermediateDirectories: true)
                    try fm.copyItem(at: url, to: tmp)
                    done(tmp, false, nil)
                } catch {
                    done(nil, false, error)
                }
                try? fm.removeItem(at: dir)
                return nil
            }
            return p
        }
    }

    /// A killed app's copy folders; ones a run of this process still holds stay.
    static func sweep(_ root: URL) {
        let fm = FileManager.default
        guard let names = try? fm.contentsOfDirectory(atPath: root.path) else { return }
        for n in names where n.hasPrefix(copyPrefix) && !alive.contains(n) {
            try? fm.removeItem(at: root.appendingPathComponent(n, isDirectory: true))
        }
    }
}

/// The copy folders of this process's drops not yet released.
final class DropCopies: @unchecked Sendable {
    private let lock = NSLock()
    private var names = Set<String>()
    func insert(_ n: String) { lock.lock(); names.insert(n); lock.unlock() }
    func remove(_ n: String) { lock.lock(); names.remove(n); lock.unlock() }
    func contains(_ n: String) -> Bool { lock.lock(); defer { lock.unlock() }; return names.contains(n) }
}

extension View {
    /// Drop folders or files here to import them as "Import a folder…" does. While `busy()` (the app's import runs: its button is
    /// greyed out) nothing is loaded or copied and `onBusy` says so. Else `perform` gets the loaded drop: start the app's folder run
    /// with `urls` (`urls` is empty when nothing could be loaded) and call `FolderDrop.release` with it when that run ends. A drop
    /// holding only links or text is turned down at the target.
    public func folderDrop(isTargeted: Binding<Bool>? = nil, busy: @escaping @MainActor () -> Bool = { false },
                           onBusy: @escaping @MainActor () -> Void = {},
                           perform: @escaping @MainActor (DroppedItems) -> Void) -> some View {
        onDrop(of: FolderDrop.types, isTargeted: isTargeted) { providers in
            guard FolderDrop.accepts(providers) else { return false }
            if MainActor.assumeIsolated(busy) { MainActor.assumeIsolated(onBusy); return false }
            Task { @MainActor in perform(await FolderDrop.load(providers)) }   // urls may be empty: nothing could be loaded
            return true
        }
    }
}
