import Foundation
import Observation
import SwiftUI

/// Story #512 AC6 (docs/plans/2026-12-24-screenshot-to-chat.md, "The other apps"): the board's camera button for the apps whose
/// screens are native. One tap takes the picture of the screen and opens a sheet (the picture, where it is from, a note), a
/// second sends it: always to Claude on the Mac, whatever chat the window shows, because a report about the screen goes to who
/// can fix it. An app puts `CaptureButton(model:)` in its bar, `.captureSheet(model:)` on its root view, and says in
/// `ChatHost.captureFrom` what its screen is called.

/// The words, the board's own (board/src/Component/Capture.purs, CaptureHelpers.purs).
public enum CaptureWords {
    public static let button = "Send a screenshot to Claude"
    public static let short = "Screenshot"
    public static let title = "Send this screen to Claude"
    public static let note = "Add a note (optional)"
    public static let sent = "Sent to Claude"
    public static let covered = "A password or code on the screen is covered in this picture."
    public static let noPicture = "No picture could be taken. Close this and tap Screenshot again."
    public static func from(_ place: String) -> String { "From: " + place }
    /// It always goes to his Mac, so an "AI server" that is away is called that here.
    public static func notSent(_ why: String) -> String {
        "Not sent: " + (why == BridgeError.unreachable.words ? "your Mac is not answering. Is it on?" : why)
    }

    /// The most characters inside a "(shot from: …)" line: the board's `fromMax`.
    public static let fromMax = 200
    /// The inside of the message's "(shot from: …)" line: the board's `shotFrom`, held to it by tests/fixtures/parity/shots.json.
    /// Never a bracket or a new line (the line's own end), nor a ";" in a name. Too long: the place gives way, never the size.
    public static func shotFrom(_ place: String, width: Int, height: Int, text: String? = nil) -> String {
        let tail = "; \(width) by \(height)" + (text.map { ", text " + clean($0) } ?? "")
        return cut(clean(place), fromMax - tail.utf16.count) + tail
    }
    /// The words of the message before its picture's line; `ShotText.outgoing` adds that.
    public static func message(note: String, from: String) -> String {
        let n = note.trimmingCharacters(in: .whitespacesAndNewlines)
        return (n.isEmpty ? "(screenshot only)" : n) + "\n(shot from: \(from))"
    }
    static func clean(_ s: String) -> String {
        s.replacingOccurrences(of: "(", with: "").replacingOccurrences(of: ")", with: "")
            .replacingOccurrences(of: "\n", with: " ").replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: ";", with: ",")
    }
    private static func cut(_ s: String, _ n: Int) -> String {
        guard s.utf16.count > n else { return s }
        var out = "", left = n - 1
        for c in s { let k = c.utf16.count; if k > left { break }; out.append(c); left -= k }
        return out + "\u{2026}"
    }

    /// The person's text size when it is not the device's default, by the names iOS gives the steps ("XXL", "accessibility 3").
    public static func textSize(_ s: DynamicTypeSize) -> String? {
        switch s {
        case .xSmall: return "XS"
        case .small: return "S"
        case .medium: return "M"
        case .large: return nil
        case .xLarge: return "XL"
        case .xxLarge: return "XXL"
        case .xxxLarge: return "XXXL"
        case .accessibility1: return "accessibility 1"
        case .accessibility2: return "accessibility 2"
        case .accessibility3: return "accessibility 3"
        case .accessibility4: return "accessibility 4"
        case .accessibility5: return "accessibility 5"
        @unknown default: return nil
        }
    }
}

/// The one capture a window can have open: its picture, its note and how far the send is. It never touches the window's message
/// box, its pictures or its reply.
@MainActor @Observable
public final class CaptureToChat {
    public enum Phase: Equatable, Sendable {
        /// The sheet waits for Send.
        case ready
        /// The picture is on its way to the Mac; Cancel still stops it.
        case uploading
        /// The message is on its way.
        case sending
        /// Not sent: why, in words. The picture and the note are kept; Try again sends them.
        case failed(String)
        case sent
    }
    public struct Shot: Identifiable, Equatable, Sendable {
        public let id = UUID()
        /// nil: no picture could be taken; the sheet says so.
        public var picture: ScreenPicture?
        /// Where it is from, in the app's own words.
        public var place: String
        /// The inside of the message's "(shot from: …)" line.
        public var from: String
        /// The picture's path on the Mac once it is there: Try again after a failed message uploads nothing twice.
        var path: String?
    }

    public private(set) var shot: Shot?
    public private(set) var phase: Phase = .ready
    public var note = ""
    /// The sheet is up: the button is off, and a host can keep its own keys quiet.
    public var isOpen: Bool { shot != nil }
    public var busy: Bool { phase == .uploading || phase == .sending }
    /// How long "Sent to Claude" stays before the sheet closes by itself.
    @ObservationIgnored public var closesAfter: TimeInterval = 4

    @ObservationIgnored private let host: ChatHost
    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let keep: NoteImageCache?
    /// The window's own way to Claude on the Mac: nil when it was sent, else why not (`AIWindowModel.sendCapture`).
    @ObservationIgnored var deliver: ((_ words: String, _ path: String) async -> String?)?
    @ObservationIgnored private(set) var task: Task<Void, Never>?

    init(host: ChatHost, keep: NoteImageCache? = .sentShots, makeClient: @escaping () -> BridgeClient) {
        self.host = host; self.keep = keep; self.makeClient = makeClient
    }

    /// The sheet with this picture. Nothing leaves the device before Send. One at a time: a second tap is nothing.
    public func open(_ picture: ScreenPicture?, text: String? = nil) {
        guard shot == nil else { return }
        let said = host.captureFrom?().trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let place = said.isEmpty ? host.appName : said
        note = ""; phase = .ready
        shot = Shot(picture: picture, place: place, from: CaptureWords.shotFrom(place, width: picture?.width ?? 0, height: picture?.height ?? 0, text: text))
    }

    #if canImport(UIKit)
    /// The button: the picture is taken now, before anything opens.
    public func take(text: DynamicTypeSize = .large) {
        guard shot == nil else { return }
        open(ScreenCapture.window(), text: CaptureWords.textSize(text))
    }
    #endif

    public var canSend: Bool {
        guard shot?.picture != nil else { return false }
        switch phase { case .ready, .failed: return true; default: return false }
    }

    /// Send, and Try again.
    public func send() {
        guard canSend, let s = shot, let picture = s.picture else { return }
        let words = CaptureWords.message(note: note, from: s.from)
        phase = s.path == nil ? .uploading : .sending
        task = Task { [weak self] in
            guard let path = await self?.upload(s, picture) else { return }
            guard let self, self.shot?.id == s.id, !Task.isCancelled else { return }
            self.phase = .sending
            let why = await self.deliver?(words, path) ?? nil
            guard self.shot?.id == s.id else { return }
            if let why { self.phase = .failed(why); return }
            self.phase = .sent
            try? await Task.sleep(nanoseconds: UInt64(self.closesAfter * 1_000_000_000))
            if self.shot?.id == s.id { self.close() }
        }
    }

    /// The picture's path on the Mac, or nil when it did not get there (`phase` says why) or the sheet was closed meanwhile.
    private func upload(_ s: Shot, _ picture: ScreenPicture) async -> String? {
        if let p = s.path { return p }
        do {
            let raw = picture.data
            let prep = try await Task.detached { try ImagePrep.prepare(raw) }.value
            guard shot?.id == s.id, !Task.isCancelled else { return nil }
            let path = try await makeClient().uploadShot(prep.data, mime: prep.mime)
            if let keep { await Task.detached { keep.put(ShotText.name(path), prep.data) }.value }   // his copy, for the bubble (#1542)
            guard shot?.id == s.id else { return nil }
            shot?.path = path
            return path
        } catch {
            guard shot?.id == s.id else { return nil }
            phase = .failed((error as? ImagePrep.Failure)?.words ?? (error as? BridgeError)?.words ?? "the picture did not get to the Mac")
            return nil
        }
    }

    /// Cancel, Done, or the time after "Sent": the picture and the note are gone. Not while the message itself is on its way:
    /// what is said about it must be true.
    public func close() {
        guard phase != .sending else { return }
        task?.cancel(); task = nil
        shot = nil; note = ""; phase = .ready
    }
}
