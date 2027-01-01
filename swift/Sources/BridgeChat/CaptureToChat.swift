import Foundation
import Observation
import SwiftUI

/// Story #512 AC6 (docs/plans/2026-12-24-screenshot-to-chat.md, "The other apps"): the board's camera button for the apps whose
/// screens are native. One tap takes the picture of the screen and opens a sheet (the picture, where it is from, a note), a
/// second sends it: always to Claude on the Mac, whatever chat the window shows, because a report about the screen goes to who
/// can fix it. An app puts `CaptureButton(model:, always: true)` in its bar, `.captureSheet(model:)` on its root view, and says in
/// `ChatHost.captureFrom` what its screen is called.

/// The words, the board's own (board/src/Component/Capture.purs, CaptureHelpers.purs).
public enum CaptureWords {
    public static let button = "Send a screenshot to Claude"
    public static let short = "Screenshot"
    public static let symbol = "camera.viewfinder"
    public static let title = "Send this screen to Claude"
    public static let note = "Add a note (optional)"
    public static let sent = "Sent to Claude"
    public static let covered = "A password or code on the screen is covered in this picture."
    /// A tap with no Mac to send to (`CaptureButton(always:)`): what is missing, in one sentence.
    public static var noMac: String { "Screenshots go to \(BridgeWords.agent) on your \(BridgeWords.computer), and this app is not connected to one yet." }
    public static let connect = "AI settings"
    public static let noPicture = "No picture could be taken. Close this and tap Screenshot again."
    public static let adding = "Adding to your message\u{2026}"
    public static let added = "Added to your message"
    public static let removed = "Screenshot taken off your message"
    /// The board's question before words go (to-do #3292).
    public static let leaving = "Your note is not sent yet. Throw it away with the screenshot?"
    public static let full = "Screenshot not added: your message already has \(ShotText.max) pictures, the most it takes."
    public static let noneAdded = "No picture could be taken. Your message is as it was."
    public static func notAdded(_ why: String) -> String {
        "Screenshot not added, but kept: " + (why == BridgeError.unreachable.words ? "your Mac is not answering. Is it on?" : why)
    }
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

/// The one capture a window can have open: its picture, its note and how far the send is. The sheet never touches the window's
/// message box, its pictures or its reply. With a message already in that box there is no sheet: the picture joins it (`Join`).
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

    /// A picture that joins the message he is writing (to-do #3266), and the line about it.
    public struct Join: Equatable, Sendable {
        public enum Phase: Equatable, Sendable {
            case adding
            /// In the message: its number among the box's pictures.
            case added(UUID)
            /// Not added, in words; `again`: the picture is kept and Try again adds it.
            case failed(String, again: Bool)
        }
        public let id = UUID()
        public var picture: ScreenPicture?
        public var place: String
        public var from: String
        public var phase: Phase = .adding
        /// The chat is in front of him: its thumbnail there says it, so no line unless there is more to say.
        public var seen: Bool
        public var words: String {
            switch phase {
            case .adding: return CaptureWords.adding
            case .added: return CaptureWords.added + (picture?.covered == true ? ". " + CaptureWords.covered : "")
            case .failed(let why, _): return why
            }
        }
        public var shown: Bool {
            switch phase {
            case .adding: return !seen
            case .added: return !seen || picture?.covered == true
            case .failed: return true
            }
        }
    }
    /// The window's message box, as a capture sees it (AIWindowModel).
    struct Box {
        /// The rule: words or a picture are in it.
        var joins: () -> Bool
        var seen: () -> Bool
        var add: (_ picture: Data, _ place: String, _ from: String, _ wanted: @MainActor () -> Bool) async -> Result<UUID?, Attachments.JoinFailure>
        var remove: (UUID) -> Void
        var holds: (UUID) -> Bool
    }
    @ObservationIgnored var box: Box?
    public private(set) var join: Join?
    /// How long "Added to your message" stays: the board's lineMs.
    @ObservationIgnored public var lineStays: TimeInterval = 6
    @ObservationIgnored private(set) var joinTask: Task<Void, Never>?
    /// The button takes one now: not while the sheet is up, nor while the last one is on its way or was kept after a failure.
    public var canTake: Bool {
        guard !isOpen else { return false }
        switch join?.phase { case .adding, .failed(_, again: true): return false; default: return true }
    }

    public private(set) var shot: Shot?
    public private(set) var phase: Phase = .ready
    public var note = ""
    /// Speak, for the note (to-do #3292): the message box's own code. nil: the app gave `captureSheet` no microphone.
    public private(set) var speech: DictationBox?
    /// He closes the sheet with words in it: asked first.
    public private(set) var leaving = false
    /// The sheet is up: the button is off, and a host can keep its own keys quiet.
    public var isOpen: Bool { shot != nil || lacksMac }
    /// The sheet says that no Mac is connected: no picture was taken, for there is nobody to send it to.
    public private(set) var lacksMac = false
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
        guard !isOpen else { return }
        let (place, from) = origin(picture, text)
        note = ""; phase = .ready; leaving = false
        shot = Shot(picture: picture, place: place, from: from)
    }

    /// The sheet that says what is missing, in place of a picture that could not go anywhere.
    public func openWithoutMac() {
        guard canTake else { return }
        lacksMac = true
    }

    private func origin(_ picture: ScreenPicture?, _ text: String?) -> (place: String, from: String) {
        let said = host.captureFrom?().trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let place = said.isEmpty ? host.appName : said
        return (place, CaptureWords.shotFrom(place, width: picture?.width ?? 0, height: picture?.height ?? 0, text: text))
    }

    /// The button's picture: into the message he is writing, or the sheet.
    public func receive(_ picture: ScreenPicture?, text: String? = nil) {
        guard canTake else { return }
        guard let box, box.joins() else { open(picture, text: text); return }
        let (place, from) = origin(picture, text)
        join = Join(picture: picture, place: place, from: from, seen: box.seen())
        guard picture != nil else { join?.phase = .failed(CaptureWords.noneAdded, again: false); letGoSoon(); return }
        addJoin()
    }

    private func addJoin() {
        guard let box, let j = join, let picture = j.picture else { return }
        joinTask?.cancel()
        joinTask = Task { [weak self] in
            let r = await box.add(picture.data, j.place, j.from) { [weak self] in self?.join?.id == j.id }
            guard let self, self.join?.id == j.id else { return }
            switch r {
            case .success(let id?): self.join?.phase = .added(id); self.letGoSoon()
            case .success(nil): self.join = nil
            case .failure(let f):
                self.join?.phase = .failed(f.words, again: f.again)
                if !f.again { self.letGoSoon() }
            }
        }
    }

    /// The line goes by itself, never one that keeps a picture.
    private func letGoSoon() {
        guard let id = join?.id else { return }
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64((self?.lineStays ?? 0) * 1_000_000_000))
            if self?.join?.id == id { self?.join = nil }
        }
    }

    /// Undo (only that picture is taken off), Discard, or the line put away.
    public func undoJoin() {
        if case .added(let id) = join?.phase { box?.remove(id) }
        join = nil
    }
    public func retryJoin() {
        guard case .failed(_, again: true) = join?.phase else { return }
        join?.phase = .adding
        addJoin()
    }
    /// Still in the box: Undo has something to take off (not once the message is sent).
    public var canUndoJoin: Bool {
        switch join?.phase {
        case .adding: return true
        case .added(let id): return box?.holds(id) ?? false
        default: return false
        }
    }

    #if canImport(UIKit)
    /// The button: the picture is taken now, before anything opens.
    public func take(text: DynamicTypeSize = .large) {
        guard canTake else { return }
        receive(ScreenCapture.window(), text: CaptureWords.textSize(text))
    }
    #endif

    public var canSend: Bool {
        guard shot?.picture != nil else { return false }
        switch phase { case .ready, .failed: return true; default: return false }
    }

    /// Send, and Try again.
    public func send() {
        guard canSend, let s = shot, let picture = s.picture else { return }
        leaving = false
        let speech = self.speech
        phase = s.path == nil || speech?.busy == true ? .uploading : .sending
        task = Task { [weak self] in
            async let every: Void? = speech?.lastWords()   // while the app listens: every word, as the picture goes up
            guard let path = await self?.upload(s, picture) else { return }
            await every
            guard let self, self.shot?.id == s.id, !Task.isCancelled else { return }
            self.phase = .sending
            let words = CaptureWords.message(note: self.note, from: s.from)
            speech?.audio?.dictationEnded(sent: true)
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
            guard shot?.id == s.id, !Task.isCancelled else { return nil }
            phase = .failed((error as? ImagePrep.Failure)?.words ?? (error as? BridgeError)?.words ?? "the picture did not get to the Mac")
            return nil
        }
    }

    /// The app's microphone for the note, once (`captureSheet`).
    func listen(_ make: () -> DictationBox?) { if speech == nil { speech = make() } }

    /// Cancel: with words in the note it asks first, and nothing is lost to one tap. The microphone goes off (its last words still
    /// come in), and a send whose message is not on its way yet is taken back.
    public func askToClose() {
        guard phase != .sending else { return }
        guard phase != .sent, !note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { close(); return }
        if phase == .uploading { task?.cancel(); task = nil; phase = .ready }
        if speech?.listening == true { speech?.stop() }
        leaving = true
    }
    public func keepNote() { leaving = false }

    /// Cancel, Done, or the time after "Sent": the picture and the note are gone. Not while the message itself is on its way:
    /// what is said about it must be true.
    public func close() {
        guard phase != .sending else { return }
        task?.cancel(); task = nil
        if let speech {
            let was = speech.busy
            speech.abandon(boxGone: true)
            if was { speech.audio?.dictationEnded(sent: false) }
        }
        shot = nil; note = ""; phase = .ready; leaving = false; lacksMac = false
    }
}
