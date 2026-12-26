import Foundation
import Observation

/// The pictures waiting to go with the next message: each is already uploaded to the Mac (`path`).
@MainActor @Observable
public final class Attachments {
    public struct Shot: Identifiable, Equatable, Sendable {
        public let id = UUID()
        public var path: String
        public var thumbnail: Data?
        /// A screenshot that joined the message (to-do #3266): where it is from, under its thumbnail.
        public var place: String?
    }

    public static let max = ShotText.max

    public private(set) var shots: [Shot] = []
    /// Pictures being prepared / uploaded right now.
    public private(set) var uploading = 0
    /// One line in words for the status area; never a dialog.
    public var notice: String?

    @ObservationIgnored private let makeClient: () -> BridgeClient
    /// Where a sent picture's own copy goes (#1542); nil keeps none (tests).
    @ObservationIgnored private let keep: NoteImageCache?

    public init(makeClient: @escaping () -> BridgeClient, keep: NoteImageCache? = .sentShots) { self.makeClient = makeClient; self.keep = keep }

    public convenience init(sessionKey: String, defaultURL: String? = nil) {
        self.init(makeClient: { BridgeClient(config: BridgeConfig.fromDefaults(sessionKey: sessionKey, defaultURL: defaultURL)) })
    }

    public var paths: [String] { shots.map(\.path) }
    /// By path, the "(shot from: …)" words of the screenshots that joined. Kept over `clear`: a message on its way still needs them.
    public private(set) var from: [String: String] = [:]
    public var room: Int { Swift.max(0, Self.max - shots.count - uploading) }

    public func clear() { shots = []; notice = nil }

    /// A restored draft: the pictures are already on the Mac, so only their paths come back (no thumbnail).
    public func restore(_ paths: [String], from: [String: String]? = nil) { self.from.merge(from ?? [:]) { _, new in new }; shots = paths.prefix(Self.max).map { Shot(path: $0, thumbnail: nil) } }

    /// The text Send puts on the wire.
    public func outgoing(_ text: String) -> String { ShotText.outgoing(text: text, paths: paths, from: from) }

    /// Prepares and uploads each picture (original bytes: PNG, JPEG, HEIC...). Extra pictures past the room are dropped.
    public func add(_ items: [Data]) async {
        guard room > 0 else {
            notice = ShotText.tooMany(0)
            return
        }
        let take = Array(items.prefix(room))
        if take.count < items.count { notice = ShotText.tooMany(take.count) } else { notice = nil }
        uploading += take.count
        let client = makeClient()
        for raw in take {
            do {
                shots.append(try await upload(raw, client))
            } catch let e as ImagePrep.Failure {
                notice = "\u{1F4F7} \(e.words)"
            } catch let e as BridgeError {
                notice = "\u{1F4F7} not attached \u{2014} " + e.words
            } catch {
                notice = "\u{1F4F7} not attached"
            }
            uploading -= 1
        }
    }

    private func upload(_ raw: Data, _ client: BridgeClient) async throws -> Shot {
        let prep = try await Task.detached { try ImagePrep.prepare(raw) }.value
        let thumb = await Task.detached { ImagePrep.thumbnail(prep.data) }.value
        let path = try await client.uploadShot(prep.data, mime: prep.mime)
        // His copy (#1542): the sent message's thumbnail and full view read it, across relaunches.
        if let keep { let data = prep.data; await Task.detached { keep.put(ShotText.name(path), data) }.value }
        return Shot(path: path, thumbnail: thumb)
    }

    /// The camera button's picture joins the message (to-do #3266). `wanted` is asked once it is on the Mac: false after Undo,
    /// and nothing is added. Its number here, nil when it was not wanted any more; a failure in words (CaptureToChat's line says it).
    func join(_ raw: Data, place: String, from words: String, wanted: @MainActor () -> Bool) async -> Result<UUID?, JoinFailure> {
        guard room > 0 else { return .failure(JoinFailure(words: CaptureWords.full, again: false)) }
        uploading += 1
        defer { uploading -= 1 }
        do {
            var s = try await upload(raw, makeClient())
            guard wanted() else { return .success(nil) }
            s.place = place
            from[s.path] = words
            shots.append(s)
            return .success(s.id)
        } catch {
            return .failure(JoinFailure(words: CaptureWords.notAdded((error as? ImagePrep.Failure)?.words ?? (error as? BridgeError)?.words ?? "the picture did not get to the Mac"), again: true))
        }
    }
    struct JoinFailure: Error { let words: String; let again: Bool }

    public func remove(_ id: UUID) { shots.removeAll { $0.id == id } }

    /// Files from the Files picker: each opened inside its security scope.
    public func addFiles(_ urls: [URL]) async {
        let datas: [Data] = await Task.detached {
            urls.compactMap { u in
                let scoped = u.startAccessingSecurityScopedResource()
                defer { if scoped { u.stopAccessingSecurityScopedResource() } }
                return try? Data(contentsOf: u)
            }
        }.value
        if !datas.isEmpty { await add(datas) }
        if datas.count < urls.count { notice = "\u{1F4F7} couldn't read that file" }   // after add: its "all fit" path clears the notice
    }
}
