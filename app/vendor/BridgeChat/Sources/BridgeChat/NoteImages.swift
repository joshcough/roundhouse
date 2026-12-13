import Foundation
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Pictures the AI sends with a note (#1442): fetched once by id from the bridge, then kept on the device
/// (`Caches/BridgeChatImages/<id>`). An id never changes content, so a cached file is good for good; iOS may purge Caches,
/// and the next look fetches it again.
public final class NoteImageCache: @unchecked Sendable {
    public static let shared = NoteImageCache()
    /// The user's own sent pictures (#1542): kept at send time in the app's own storage (`Application Support/ai/shots/<name>`,
    /// beside the chats; iOS never purges it), oldest dropped past 200 MB. A message whose copy is gone (sent before this
    /// existed, from another device, or dropped by the cap) fetches it from the bridge's GET /v1/shots/<name>.
    public static let sentShots = NoteImageCache(directory: ChatStore.defaultDirectory().appendingPathComponent("shots", isDirectory: true),
                                                 capBytes: 200 * 1024 * 1024)

    private let dir: URL
    /// nil = no limit (Caches: iOS trims it). Otherwise the oldest files go once the folder passes this.
    private let capBytes: Int?
    private let memory = NSCache<NSString, NSData>()
    private let lock = NSLock()
    private var inFlight: [String: Task<Data, Error>] = [:]

    public init(directory: URL? = nil, capBytes: Int? = nil) {
        self.capBytes = capBytes
        let base = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        dir = directory ?? base.appendingPathComponent("BridgeChatImages", isDirectory: true)
        memory.totalCostLimit = 64 * 1024 * 1024
    }

    /// The file a picture is kept in; ids are the bridge's own (`img_…`), anything else is flattened.
    func file(_ id: String) -> URL { dir.appendingPathComponent(id.replacingOccurrences(of: "[^A-Za-z0-9_-]", with: "_", options: .regularExpression)) }

    /// Cached bytes, or nil.
    public func cached(_ id: String) -> Data? {
        if let d = memory.object(forKey: id as NSString) { return d as Data }
        guard let d = try? Data(contentsOf: file(id)) else { return nil }
        memory.setObject(d as NSData, forKey: id as NSString, cost: d.count)
        return d
    }

    /// The bytes: from the device when kept, else fetched with `fetch` (one fetch per id at a time) and kept.
    public func data(_ id: String, fetch: @escaping @Sendable () async throws -> Data) async throws -> Data {
        if let d = cached(id) { return d }
        let task: Task<Data, Error> = lock.withLock {
            if let t = inFlight[id] { return t }
            let t = Task { try await fetch() }
            inFlight[id] = t
            return t
        }
        defer { lock.withLock { inFlight[id] = nil } }
        let d = try await task.value
        put(id, d)
        return d
    }

    /// Keeps `data` under `id` (a picture just sent), then trims to the cap.
    public func put(_ id: String, _ data: Data) {
        memory.setObject(data as NSData, forKey: id as NSString, cost: data.count)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: file(id), options: .atomic)
        trim()
    }

    /// Past the cap: removes the oldest files (by modification date) until the folder fits. The newest file always stays.
    func trim() {
        guard let cap = capBytes else { return }
        let fm = FileManager.default
        let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
        guard let urls = try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: keys) else { return }
        var files = urls.compactMap { u -> (URL, Int, Date)? in
            guard let v = try? u.resourceValues(forKeys: Set(keys)) else { return nil }
            return (u, v.fileSize ?? 0, v.contentModificationDate ?? .distantPast)
        }.sorted { $0.2 < $1.2 }
        var total = files.reduce(0) { $0 + $1.1 }
        while total > cap, files.count > 1 {
            let f = files.removeFirst()
            try? fm.removeItem(at: f.0)
            memory.removeObject(forKey: f.0.lastPathComponent as NSString)
            total -= f.1
        }
    }
}

/// Colours the host app may set for the chat window (`.environment(\.bridgeChatTheme, …)`). nil = the window's own default,
/// so an app that sets nothing looks exactly as before.
public struct BridgeChatTheme: Sendable {
    /// The user's own bubbles (default: the accent at 22%).
    public var userBubble: Color?
    /// The AI's note bubbles (default: no fill, a thin border).
    public var noteBubble: Color?
    /// The message box (default: quaternary at 50%).
    public var field: Color?
    /// The window's floor (default: the environment's `.background`).
    public var background: Color?
    /// Body text (default: primary).
    public var text: Color?
    /// Secondary text and quiet icons: the copy button, the notice line (default: secondary).
    public var dim: Color?
    /// Every border and divider: bubbles, greeting, message box, buttons, the header rule (default: secondary at 35% / the system separator).
    public var border: Color?
    /// Speak and Paste (and Clear chat) fill (default: quaternary at 60%).
    public var button: Color?
    /// Send's fill (default: the accent colour).
    public var accent: Color?
    /// A name for the header's leading end, in monospace, with `brandImage` (an image in the host's main bundle) before it.
    /// Shown in the `.web` header when the window draws no tabs of its own. Default: no name.
    public var brandTitle: String?
    public var brandImage: String?
    /// The name's colour (default: the text colour).
    public var brandColor: Color?
    /// The host's own brand view in place of `brandTitle`'s name (#1849: every suite app's header is RoundhouseUI's
    /// BrandBar). Called with `true` for the full mark, `false` for the compact one the header falls back to when the full one
    /// does not fit beside its buttons. `brandTitle` must still be set: it is the brand's spoken name and turns the slot on.
    public var brandView: (@MainActor @Sendable (_ full: Bool) -> AnyView)?
    /// The assistant's name where the window labels what it owes (the To-do panel's "For <name>" tab). Default: "Claude".
    public var assistantName: String?
    public init(userBubble: Color? = nil, noteBubble: Color? = nil, field: Color? = nil, background: Color? = nil, text: Color? = nil,
                dim: Color? = nil, border: Color? = nil, button: Color? = nil, accent: Color? = nil,
                brandTitle: String? = nil, brandImage: String? = nil, brandColor: Color? = nil,
                brandView: (@MainActor @Sendable (_ full: Bool) -> AnyView)? = nil, assistantName: String? = nil) {
        self.userBubble = userBubble; self.noteBubble = noteBubble; self.field = field
        self.background = background; self.text = text; self.dim = dim; self.border = border; self.button = button; self.accent = accent
        self.brandTitle = brandTitle; self.brandImage = brandImage; self.brandColor = brandColor; self.brandView = brandView
        self.assistantName = assistantName
    }
}

private struct BridgeChatThemeKey: EnvironmentKey { static let defaultValue = BridgeChatTheme() }

extension EnvironmentValues {
    public var bridgeChatTheme: BridgeChatTheme {
        get { self[BridgeChatThemeKey.self] }
        set { self[BridgeChatThemeKey.self] = newValue }
    }
}

#if canImport(UIKit)
/// A note's pictures (or the user's sent ones, #1542) as thumbnails; a tap opens one full screen.
struct NoteImageStrip: View {
    let images: [NoteImage]
    let fetch: @Sendable (String) async throws -> Data
    /// A thumbnail finished loading: the chat follows its end through the change.
    var loaded: () -> Void = {}
    var cache: NoteImageCache = .shared
    var label = "Picture from Claude"
    var side: CGFloat = 160
    var ident: (NoteImage) -> String = { BridgeChatID.noteImage($0.id) }
    @State private var open: NoteImage?

    var body: some View {
        // Several thumbnails side by side are wider than a phone: they scroll sideways
        // inside the bubble instead of widening the whole chat (#1444).
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(alignment: .top, spacing: 6) {
                ForEach(images) { im in
                    NoteImageThumb(image: im, fetch: fetch, loaded: loaded, cache: cache, side: side)
                        .onTapGesture { open = im }
                        .accessibilityAddTraits(.isButton)
                        .accessibilityLabel(label)
                        .accessibilityIdentifier(ident(im))
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .fullScreenCover(item: $open) { im in
            NoteImageViewer(images: images, start: images.firstIndex { $0.id == im.id } ?? 0, fetch: fetch, cache: cache, label: label)
        }
    }
}

/// One picture, loaded through the cache.
struct NoteImageLoader {
    static func load(_ im: NoteImage, cache: NoteImageCache = .shared, fetch: @escaping @Sendable (String) async throws -> Data) async -> UIImage? {
        guard let d = try? await cache.data(im.id, fetch: { try await fetch(im.id) }) else { return nil }
        return UIImage(data: d)
    }
}

struct NoteImageThumb: View {
    let image: NoteImage
    let fetch: @Sendable (String) async throws -> Data
    var loaded: () -> Void = {}
    var cache: NoteImageCache = .shared
    var side: CGFloat = 160
    @State private var ui: UIImage?
    @State private var failed = false

    var body: some View {
        // No stored shape (a sent picture): the loaded picture's own, a square until then.
        let a = image.aspect.map { CGFloat($0) } ?? ui.map { $0.size.height > 0 ? $0.size.width / $0.size.height : 1 } ?? 1
        let w = a >= 1 ? side : side * max(a, 0.4)
        let h = a >= 1 ? side / min(a, 2.5) : side
        Group {
            if let ui { Image(uiImage: ui).resizable().scaledToFill() }
            else if failed { Image(systemName: "photo").scaledFont(size: 28).foregroundStyle(.secondary) }
            else { ProgressView() }
        }
        .frame(width: w, height: h)
        .background(.quaternary.opacity(0.5))
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .contentShape(RoundedRectangle(cornerRadius: 10))
        .task(id: image.id) {
            if ui == nil { ui = await NoteImageLoader.load(image, cache: cache, fetch: fetch); failed = ui == nil; loaded() }
        }
    }
}

/// Full screen: swipe left and right between the message's pictures (#1652); pinch to zoom, drag to pan while zoomed,
/// double-tap to toggle 1x/2.5x; Share (Save Image is in the sheet) and Done.
struct NoteImageViewer: View {
    let images: [NoteImage]
    let fetch: @Sendable (String) async throws -> Data
    var cache: NoteImageCache = .shared
    var label = "Picture from Claude"
    @Environment(\.dismiss) private var dismiss
    @State private var index: Int
    @State private var loaded: [String: UIImage] = [:]
    /// The page strip follows the finger by this much while he swipes.
    @State private var drag: CGFloat = 0
    @State private var pinching = false
    @State private var scale: CGFloat = 1
    @State private var lastScale: CGFloat = 1
    @State private var offset: CGSize = .zero
    @State private var lastOffset: CGSize = .zero

    init(images: [NoteImage], start: Int = 0, fetch: @escaping @Sendable (String) async throws -> Data,
         cache: NoteImageCache = .shared, label: String = "Picture from Claude") {
        self.images = images; self.fetch = fetch; self.cache = cache; self.label = label
        _index = State(initialValue: min(max(start, 0), max(images.count - 1, 0)))
    }

    private var current: UIImage? { images.indices.contains(index) ? loaded[images[index].id] : nil }

    var body: some View {
        NavigationStack {
            GeometryReader { g in
                ZStack {
                    Color.black.ignoresSafeArea()
                    HStack(spacing: 0) {
                        ForEach(Array(images.enumerated()), id: \.offset) { i, im in page(i, im, size: g.size) }
                    }
                    .frame(width: g.size.width, alignment: .leading)
                    .offset(x: -CGFloat(index) * g.size.width + drag)
                }
                .contentShape(Rectangle())
                .clipped()
                // One set of gestures for the whole view, not one per page: zoomed, a drag pans the picture; at 1x it pages.
                .gesture(MagnifyGesture()
                    .onChanged { v in pinching = true; drag = 0; scale = min(max(lastScale * v.magnification, 1), 8) }
                    .onEnded { _ in pinching = false; lastScale = scale; if scale <= 1 { reset() } })
                .simultaneousGesture(DragGesture(minimumDistance: 10)
                    .onChanged { v in
                        if scale > 1 { offset = CGSize(width: lastOffset.width + v.translation.width, height: lastOffset.height + v.translation.height) }
                        else if !pinching { drag = NotePager.follow(index: index, count: images.count, moved: v.translation.width) }
                    }
                    .onEnded { v in
                        if scale > 1 || pinching { lastOffset = offset; drag = 0; return }
                        let next = NotePager.next(index: index, count: images.count, moved: v.translation.width,
                                                  fling: v.predictedEndTranslation.width, width: g.size.width)
                        withAnimation(.easeOut(duration: 0.2)) { index = next; drag = 0 }
                    })
                .onTapGesture(count: 2) { withAnimation { if scale > 1 { reset() } else { scale = 2.5; lastScale = 2.5 } } }
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Done") { dismiss() }.accessibilityIdentifier(BridgeChatID.noteImageDone) }
                if images.count > 1 {
                    ToolbarItem(placement: .principal) {
                        Text("\(index + 1) of \(images.count)").font(.subheadline.monospacedDigit())
                            .accessibilityIdentifier(BridgeChatID.noteImageCount)
                    }
                }
                if let ui = current {
                    ToolbarItem(placement: .primaryAction) {
                        ShareLink(item: Image(uiImage: ui), preview: SharePreview(label, image: Image(uiImage: ui))) {
                            Image(systemName: "square.and.arrow.up")
                        }
                        .accessibilityLabel("Share or save")
                    }
                }
            }
            .toolbarBackground(.visible, for: .navigationBar)
        }
        // The shown picture first, then its neighbours, so a swipe lands on a loaded one.
        .task(id: index) {
            for i in [index, index + 1, index - 1] where images.indices.contains(i) && loaded[images[i].id] == nil {
                loaded[images[i].id] = await NoteImageLoader.load(images[i], cache: cache, fetch: fetch)
            }
        }
    }

    @ViewBuilder private func page(_ i: Int, _ im: NoteImage, size: CGSize) -> some View {
        let shown = i == index
        ZStack {
            if let ui = loaded[im.id] {
                Image(uiImage: ui).resizable().scaledToFit()
                    .frame(width: size.width, height: size.height)
                    .scaleEffect(shown ? scale : 1).offset(shown ? offset : .zero)
                    .accessibilityLabel(label)
                    .accessibilityValue(im.id)
                    .accessibilityHidden(!shown)
                    .accessibilityIdentifier(shown ? BridgeChatID.noteImageFull : "")
            } else {
                ProgressView().tint(.white)
            }
        }
        .frame(width: size.width, height: size.height)
    }

    private func reset() { scale = 1; lastScale = 1; offset = .zero; lastOffset = .zero }
}
#endif

/// Where a sideways swipe in the full-screen picture view lands (#1652).
enum NotePager {
    /// The page after a swipe that moved `moved` points and would coast to `fling`: a quarter of the width, or a quick
    /// flick, turns one page; never past either end.
    static func next(index: Int, count: Int, moved: CGFloat, fling: CGFloat, width: CGFloat) -> Int {
        guard count > 1, width > 0 else { return Swift.max(0, Swift.min(index, count - 1)) }
        var n = index
        if moved < -width / 4 || fling < -width / 2 { n += 1 } else if moved > width / 4 || fling > width / 2 { n -= 1 }
        return Swift.min(Swift.max(n, 0), count - 1)
    }

    /// How far the strip follows the finger: all the way between pictures, a third past the first or last (nothing there).
    static func follow(index: Int, count: Int, moved: CGFloat) -> CGFloat {
        guard count > 1 else { return 0 }
        let pastEnd = (index <= 0 && moved > 0) || (index >= count - 1 && moved < 0)
        return pastEnd ? moved / 3 : moved
    }
}
