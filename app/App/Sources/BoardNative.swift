import Foundation
import Observation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import RoundhouseUI
import WebKit
import os
import BridgeChat
import BridgeChatDictation

/// Native shell steps 3 to 5 (the native-shell plan, "Step 4"): what the bundled board asks
/// of the app besides bridge calls. A second handler, `nrNative` (page world, the same gate as `nrBridge`: the main frame
/// of `nr-board://app`), fire and forget. Three things only: the app's dictation (start / stop / cancel), the app's own
/// Allow / Deny sheet, and the app's attach menu. The page never decides a card: `cards` only opens the sheet, and every
/// decision is his tap there. `attach` only opens the menu; what he picks there comes back to the page as pictures.
enum BoardNative {
    nonisolated static let log = Logger(subsystem: "com.joshcough.nightroll.chat", category: "board-native")
    /// The style guide's `bad` (tokens.json; RoundhouseTheme has no status colours yet): the Listening capsule's mic.
    static let bad = Color(hex: 0xE0606A)
    /// The most of the box a start may carry (the composer's own cap, board ChatHelpers.maxChars).
    static let maxDraft = 20_000

    enum Action: String, Equatable { case start, stop, cancel }
    enum Message: Equatable {
        case dictation(Action, draft: String)
        case cards
        /// to-do #3071: Leave it on a card this device cannot answer: put away here, nothing decided
        case leaveCard(String)
        case attach
        /// story #512: the board's camera button: a picture of the screen as it is now (PageScreenshot.captureScript)
        case capture
        /// story #152: Save transcript's file, handed to the app's own share sheet (name: a plain file name; text: Markdown)
        case share(name: String, text: String)
        /// to-do #2299: a chat picture's own bytes, handed to the share sheet (Save Image, AirDrop…); name: its file name
        case sharePicture(name: String, data: Data)
        /// to-do #352: the board's Settings (BoardSettings.op)
        case shell(BoardSettings.Op)
        /// story #323: hands-free (listen, speak, quiet, end)
        case handsFree(HandsFreeAction)
    }

    /// Story #323: what the page's hands-free loop asks of the app. `speak`'s `bargeIn` false: his voice may not cut it off.
    enum HandsFreeAction: Equatable { case listen, quiet, end, speak(id: String, text: String, bargeIn: Bool) }
    static let maxSpeak = 8000

    /// `{v: 1, op: "dictation", action: start | stop | cancel, draft?}`, `{v: 1, op: "cards"}`, `{v: 1, op: "attach"}` or `{v: 1, op: "capture"}`;
    /// nil for anything else.
    static func message(_ body: Any) -> Message? {
        guard let o = body as? [String: Any], let v = o["v"] as? NSNumber, CFGetTypeID(v) != CFBooleanGetTypeID(), v.doubleValue == 1,
              let op = o["op"] as? String else { return nil }
        switch op {
        case "cards":
            guard let leave = o["leave"] else { return .cards }
            guard let id = leave as? String, (1...128).contains(id.count) else { return nil }
            return .leaveCard(id)
        case "attach": return .attach
        case "capture": return .capture
        case "handsfree":
            switch o["action"] as? String {
            case "listen": return .handsFree(.listen)
            case "quiet": return .handsFree(.quiet)
            case "end": return .handsFree(.end)
            case "speak":
                guard let id = o["id"] as? String, (1...64).contains(id.count), let text = o["text"] as? String, text.count <= maxSpeak else { return nil }
                let b = o["bargeIn"] as? NSNumber
                let barge = b.map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false   // anything but a real true is false
                return .handsFree(.speak(id: id, text: text, bargeIn: barge))
            default: return nil
            }
        case "share":
            guard let name = o["name"] as? String, let text = o["text"] as? String, let safe = shareName(name), text.utf8.count <= maxShare else { return nil }
            return .share(name: safe, text: text)
        case "sharePicture":
            guard let name = o["name"] as? String, let safe = pictureName(name), let b64 = o["base64"] as? String, b64.utf8.count <= maxPicture / 3 * 4 + 4,
                  let data = Data(base64Encoded: b64), isPicture(data) else { return nil }
            return .sharePicture(name: safe, data: data)
        case "dictation":
            guard let a = (o["action"] as? String).flatMap(Action.init(rawValue:)) else { return nil }
            let draft = o["draft"] as? String ?? ""
            guard draft.count <= maxDraft else { return nil }
            return .dictation(a, draft: a == .start ? draft : "")
        default: return BoardSettings.op(body).map(Message.shell)
        }
    }

    /// What the app tells the page about its dictation: listening, the Mac refining, a note, and the whole new box (`text`)
    /// with the box it replaces (`was`); the page takes `text` only while its box is still `was` (his edit wins).
    /// BridgeChat's, so the pacer (story #281) that holds and merges them is tested there.
    typealias Event = DictationPageEvent

    /// The script that hands `e` to the page: a CustomEvent on window whose detail is a JSONSerialization object literal
    /// (the only way text gets into the script; U+2028 / U+2029 escaped for older parsers).
    static func script(_ e: Event) -> String {
        let d: [String: Any] = ["kind": "dictation", "listening": e.listening, "refining": e.refining, "note": e.note,
                                "was": e.was.map { $0 as Any } ?? NSNull(), "text": e.text.map { $0 as Any } ?? NSNull()]
        let data = (try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys])) ?? Data("{}".utf8)
        let json = String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: \(json)}));"
    }

    /// Set at document start beside BoardShell.startScript: what the app offers the page (its attach menu, its share
    /// sheet and the camera button's picture always; a board that knows nothing of one of them never asks for it).
    static func featuresScript(dictation: Bool, handsFree: Bool = false) -> String {
        "window.nrNativeFeatures = Object.freeze({dictation: \(dictation ? "true" : "false"), attach: true, share: true, sharePicture: true, capture: true, handsFree: \(handsFree ? "true" : "false")});"
    }

    /// To-do #3071: where a card is answered on this device, and the cards put away here (Bridge.NativeHelpers.decodeCardsEvent).
    static func cardsScript(road: CardRoad, device: String, left: [String]) -> String {
        let d: [String: Any] = ["kind": "cards", "road": road.rawValue, "device": device, "left": left]
        let data = (try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys])) ?? Data("{}".utf8)
        let json = String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: \(json)}));"
    }

    /// Story #323: a hands-free event for the page, `{kind: "handsfree", event, text?, id?, why?}` (Bridge.NativeHelpers.
    /// decodeHandsFreeEvent): heard (an utterance ended at a pause), silence, spoke, bargeIn, ended.
    static func handsFreeScript(_ event: String, text: String? = nil, id: String? = nil, why: String? = nil) -> String {
        var d: [String: Any] = ["kind": "handsfree", "event": event]
        if let text { d["text"] = text }
        if let id { d["id"] = id }
        if let why { d["why"] = why }
        let data = (try? JSONSerialization.data(withJSONObject: d, options: [.sortedKeys])) ?? Data("{}".utf8)
        let json = String(decoding: data, as: UTF8.self)
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        return "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: \(json)}));"
    }

    /// Story #152: the most a shared transcript may be (the bridge sends at most about 1 MB of words a save).
    static let maxShare = 4 * 1024 * 1024
    /// A shared file's name: letters, digits, `-`, `_` and `.`, ending in .md, never a path; nil for anything else.
    static func shareName(_ name: String) -> String? {
        guard (4...80).contains(name.count), name.hasSuffix(".md"), !name.hasPrefix("."),
              name.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) && $0.isASCII || "-_.".unicodeScalars.contains($0) }) else { return nil }
        return name
    }
    /// The page's answer to a share: an `nr-native` event {kind: "share", ok} (ok: he finished it, false: he closed it).
    /// kind "sharePicture" answers a picture's share (to-do #2299).
    static func shareScript(ok: Bool, kind: String = "share") -> String {
        "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: {kind: \"\(kind == "sharePicture" ? "sharePicture" : "share")\", ok: \(ok ? "true" : "false")}}));"
    }

    /// To-do #2299: the most a shared picture may be (the bridge keeps none bigger).
    static let maxPicture = 30 * 1024 * 1024
    /// A shared picture's name: letters, digits, `-`, `_` and `.`, ending in a picture's extension, never a path.
    static func pictureName(_ name: String) -> String? {
        let lower = name.lowercased()
        guard (5...80).contains(name.count), [".png", ".jpg", ".jpeg", ".gif", ".webp", ".heic"].contains(where: { lower.hasSuffix($0) }), !name.hasPrefix("."),
              name.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.contains($0) && $0.isASCII || "-_.".unicodeScalars.contains($0) }) else { return nil }
        return name
    }
    /// PNG, JPEG, GIF, WebP or HEIC bytes (by their first bytes), at most `maxPicture`.
    static func isPicture(_ d: Data) -> Bool {
        guard d.count >= 12, d.count <= maxPicture else { return false }
        let b = [UInt8](d.prefix(12))
        if b.starts(with: [0x89, 0x50, 0x4E, 0x47]) || b.starts(with: [0xFF, 0xD8]) || b.starts(with: [0x47, 0x49, 0x46, 0x38]) { return true }
        if b.starts(with: [0x52, 0x49, 0x46, 0x46]) && Array(b[8..<12]) == [0x57, 0x45, 0x42, 0x50] { return true }
        return Array(b[4..<8]) == [0x66, 0x74, 0x79, 0x70]   // ISO media (HEIC): "ftyp"
    }

    /// A picture from the attach menu as the page takes it: a PNG or a JPEG as it is, anything else (HEIC from the
    /// library, say) drawn again as a JPEG; nil when it is not a picture.
    static func picture(_ d: Data) -> (mime: String, data: Data)? {
        if d.starts(with: [0x89, 0x50, 0x4E, 0x47]) { return ("image/png", d) }
        if d.starts(with: [0xFF, 0xD8]) { return ("image/jpeg", d) }
        guard let j = UIImage(data: d)?.jpegData(compressionQuality: 0.9) else { return nil }
        return ("image/jpeg", j)
    }

    /// Story #277: a file he picked in Files that is not a picture: its name (shown only; the bridge names the file it
    /// keeps) and its bytes, or no bytes when it is over `fileMax` (the page says it is too big; nothing is read or sent).
    struct PickedFile: Equatable { var name: String; var data: Data?; var size: Int }
    /// The most a file is (BridgeChat BoardRelay.fileMax, bridge/files.mjs FILE_MAX).
    static let fileMax = BoardRelay.fileMax

    /// The script that hands the attach menu's pictures and files to the page: an `nr-native` event {kind: "attach",
    /// pictures: [{mime, base64}], files: [{name, base64} or {name, size, tooBig: true}]}
    /// (Bridge.NativeHelpers.decodeAttachEvent); the page adds them as if picked there. nil for none.
    static func attachScript(_ datas: [Data], files: [PickedFile] = []) -> String? {
        let pics: [[String: Any]] = datas.compactMap(picture).map { ["mime": $0.mime, "base64": $0.data.base64EncodedString()] }
        let fs: [[String: Any]] = files.map { f in
            let name = String(f.name.prefix(255))
            guard let d = f.data, d.count <= fileMax else { return ["name": name, "size": f.size, "tooBig": true] }
            return ["name": name, "base64": d.base64EncodedString()]
        }
        guard !pics.isEmpty || !fs.isEmpty, let data = try? JSONSerialization.data(withJSONObject: ["kind": "attach", "pictures": pics, "files": fs], options: [.sortedKeys, .withoutEscapingSlashes]) else { return nil }
        return "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: \(String(decoding: data, as: UTF8.self))}));"
    }

    /// One file from Files, read only when it fits: a picture (by its type) goes as a picture, anything else as a file.
    static func pick(_ u: URL) -> (picture: Data?, file: PickedFile?) {
        let scoped = u.startAccessingSecurityScopedResource()
        defer { if scoped { u.stopAccessingSecurityScopedResource() } }
        let v = try? u.resourceValues(forKeys: [.fileSizeKey, .contentTypeKey, .isDirectoryKey])
        if v?.isDirectory == true { return (nil, nil) }
        let size = v?.fileSize ?? 0
        if let t = v?.contentType, t.conforms(to: .image), size <= fileMax, let d = try? Data(contentsOf: u), picture(d) != nil { return (d, nil) }
        if size > fileMax { return (nil, PickedFile(name: u.lastPathComponent, data: nil, size: size)) }
        guard let d = try? Data(contentsOf: u) else { return (nil, nil) }
        if d.count > fileMax { return (nil, PickedFile(name: u.lastPathComponent, data: nil, size: d.count)) }
        return (nil, PickedFile(name: u.lastPathComponent, data: d, size: d.count))
    }
}

/// The `nrNative` handler (page world): a message from the main frame of `nr-board://app` is parsed and handed on;
/// anything else is dropped (logged by kind only, never the box).
final class BoardNativeHandler: NSObject, WKScriptMessageHandler {
    let handle: @MainActor (BoardNative.Message) -> Void
    init(handle: @escaping @MainActor (BoardNative.Message) -> Void) { self.handle = handle }

    @MainActor
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let o = message.frameInfo.securityOrigin
        guard BoardShell.accepts(mainFrame: message.frameInfo.isMainFrame, scheme: o.protocol, host: o.host, port: o.port) else {
            BoardNative.log.error("nrNative message refused: not the board's main frame")
            return
        }
        guard let m = BoardNative.message(message.body) else {
            BoardNative.log.error("nrNative message dropped: not one of the app's")
            return
        }
        handle(m)
    }
}

/// The app's dictation for the board (step 4): the native engine and text logic of the native window, unchanged
/// (BridgeChat's DictatedPart, DictationText's fix-ups and clean-up, DictationRefiner's Whisper pass on the Mac), with
/// the page's box as the box. Listens only after a start while the app is in front; ends on Stop, Cancel, the app
/// leaving the front, the page going away, and after `maxListen`.
@MainActor @Observable
final class BoardDictation {
    @ObservationIgnored let engine: Dictation
    @ObservationIgnored let audio: DictationAudio
    @ObservationIgnored let refiner: DictationRefiner
    @ObservationIgnored let host: ChatAppHost
    /// Hands an event to the page.
    @ObservationIgnored var send: (BoardNative.Event) -> Void = { _ in }
    /// Hands an event to the page and calls back once the page has taken it (story #281: the pacer waits for that).
    /// Default: `send`, taken at once.
    @ObservationIgnored var deliver: ((BoardNative.Event, @escaping @MainActor () -> Void) -> Void)?
    /// The clock the engine's timestamps use (story #281). Tests swap it.
    @ObservationIgnored var now: () -> Double = { ProcessInfo.processInfo.systemUptime }
    @ObservationIgnored private lazy var pacer: DictationPacer = DictationPacer(now: { [weak self] in self?.now() ?? 0 }) { [weak self] e, done in
        guard let self else { return done() }
        let n = e.text != nil ? self.timing.sending() : nil
        let taken: @MainActor () -> Void = { [weak self] in
            if let self, let n { self.timing.shown(at: self.now(), n: n) }
            done()
            if let self, self.ending, self.pacer.waiting == nil { self.finishTiming() }   // the last update is in: summarise
        }
        if let deliver = self.deliver { deliver(e, taken) } else { self.send(e); taken() }
    }
    @ObservationIgnored private var timing = DictationTiming()
    @ObservationIgnored private var timed = false        // a dictation being measured (from listening on to off)
    @ObservationIgnored private var lastHeard: DictationHeard?
    @ObservationIgnored private var ending = false      // listening ended; summarised once the last update is in
    /// Is the app in front (a start is refused otherwise)? Tests swap it.
    @ObservationIgnored var inFront: () -> Bool = { UIApplication.shared.applicationState == .active }
    @ObservationIgnored var maxListen: Duration = .seconds(600)

    /// The native Listening capsule shows while this is true.
    private(set) var listening = false

    @ObservationIgnored private var part: DictatedPart?
    @ObservationIgnored private var shown = ""
    @ObservationIgnored private var open = false        // a dictation whose words may still land (until the next start)
    @ObservationIgnored private var starting = false    // asked to start, not listening yet (the permission alerts, C3-3)
    @ObservationIgnored private var last = BoardNative.Event()
    @ObservationIgnored private var limit: Task<Void, Never>?
    /// Story #323: this dictation is hands-free's (no clip, no Mac pass).
    @ObservationIgnored private(set) var handsFree = false
    /// Is a start waiting on its way (the permission alerts)? Hands-free keeps going through the inactive scene then.
    var isStarting: Bool { starting }
    /// Story #323: the words heard so far, cleaned as a stopped dictation's are.
    func heardText() -> String { DictationText.clean(engine.partial, extra: host.dictationFixUps) }

    init(engine: Dictation, audio: DictationAudio, refiner: DictationRefiner, host: ChatAppHost) {
        self.engine = engine; self.audio = audio; self.refiner = refiner; self.host = host
        refiner.onText = { [weak self] gen, raw in self?.macText(gen, raw) }
        engine.prepare(modelWords: host.dictationModelWords, pronunciations: host.dictationPronunciations)
        observe()
    }

    /// Does the board offer Speak? Always in the app, except a UI-test launch with no scripted engine (no microphone there, C3-5).
    static var offered: Bool { !UITestLaunch.active || ScriptedDictation.fromLaunch() != nil }

    /// The app's engine: a UI test's scripted one (NR_FAKE_DICTATION, no microphone), else the on-device recognizer.
    static func make(refiner: DictationRefiner) -> BoardDictation {
        if let fake = ScriptedDictation.fromLaunch() { return BoardDictation(engine: fake, audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost()) }
        return BoardDictation(engine: SpeechDictation.make(), audio: ChatAudio(), refiner: refiner, host: ChatAppHost())
    }

    func handle(_ a: BoardNative.Action, draft: String) {
        switch a {
        case .start: start(draft: draft)
        case .stop: stop()
        case .cancel: cancel()
        }
    }

    /// Story #323: `audio` and `handsFree` are hands-free's: its own session and engine (echo cancelled), and never the
    /// Mac's pass (no clip is kept, none leaves the device, a turn is not held up).
    func start(draft: String, audio: DictationAudio? = nil, handsFree: Bool = false) {
        guard engine.state != .listening else { return }
        guard inFront() else { BoardNative.log.notice("dictation start refused: the app is not in front"); return }
        self.handsFree = handsFree
        engine.words = DictationWords.list(host: host.dictationWords())
        engine.recordsClip = handsFree ? false : refiner.begin(allowed: host.dictationUsesMac)
        part = DictatedPart(generation: refiner.generation, base: draft)
        shown = draft
        open = true
        starting = true
        engine.start(audio: audio ?? self.audio)
        let max = maxListen
        limit?.cancel()
        limit = Task { [weak self] in
            try? await Task.sleep(for: max)
            guard !Task.isCancelled else { return }
            self?.stop()
        }
        changed()
    }

    /// Stop: listening ends; the words heard are cleaned up; the clip goes to the Mac.
    func stop() {
        limit?.cancel(); limit = nil
        if starting && engine.state != .listening {   // a start still on its way: it never comes on (C3-3)
            starting = false
            engine.stop()
            _ = engine.takeClip()
            refiner.cancel()
            open = false
            part = nil
            changed()
            return
        }
        guard engine.state == .listening else { return }
        engine.finish()
        if handsFree { _ = engine.takeClip(); changed(); return }   // story #323: never the Mac's pass
        refiner.submit(clip: engine.takeClip(), apple: engine.partial, words: engine.words, app: host.appId)
        changed()
    }

    /// Send while listening, the page going away: listening ends, the clip is dropped, an upload in flight is cancelled,
    /// and nothing more is written into the box.
    func cancel() {
        limit?.cancel(); limit = nil
        let was = engine.state == .listening || starting
        starting = false
        engine.stop()
        _ = engine.takeClip()
        if was || refiner.refining { refiner.cancel() }
        open = false
        part = nil
        pacer.dropWords()   // story #281 review: words held for the page never land after a send
        changed()
    }

    // MARK: following the engine

    private func observe() {
        withObservationTracking {
            _ = engine.partial; _ = engine.state; _ = engine.finishing; _ = refiner.phase
        } onChange: { [weak self] in
            Task { @MainActor in self?.changed(); self?.observe() }
        }
    }

    /// The engine or the refiner moved: the box (Apple's words, fixed up while listening, cleaned once ended) and the state.
    private func changed() {
        let on = engine.state == .listening
        if on { starting = false }
        if engine.state != .idle && engine.state != .listening { starting = false }   // denied, unavailable, failed
        if listening != on { listening = on }
        measure(on: on)
        // to-do #3047: also while the recognizer's own last words are on their way after Stop, so a message sent then waits for
        // them: it used to go at once with whatever was heard so far (cut short, or a first guess the final result corrects)
        let settling = refiner.phase == .refining || (engine.finishing && !handsFree)
        var e = BoardNative.Event(listening: on, refining: settling && open, note: note)
        if open, var p = part {
            let fix = host.dictationFixUps
            let heard = on ? DictationText.fixUp(engine.partial, extra: fix) : DictationText.clean(engine.partial, extra: fix)
            if !engine.partial.isEmpty, let d = p.apple(heard, draft: shown, ended: !on) {
                if d != shown { e.was = shown; e.text = d; shown = d }
            }
            part = p
        }
        emit(e)
    }

    /// The Mac's words for dictation `gen` replace the dictated part (the page keeps them only while its box is unchanged).
    private func macText(_ gen: Int, _ raw: String) {
        guard open, var p = part else { return }
        let clean = DictationText.clean(raw, extra: host.dictationFixUps)
        var e = BoardNative.Event(listening: engine.state == .listening, refining: false, note: note)
        if let d = p.mac(clean, generation: gen, draft: shown), d != shown { e.was = shown; e.text = d; shown = d }
        part = p
        emit(e)
    }

    private var note: String {
        switch engine.state {
        case .denied: return "Speech recognition is off. Turn it on in Settings."
        case .unavailable: return "Speech recognition is not available right now."
        case .failed(let m): return m
        default: return ""   // a Mac that did not answer leaves Apple's words without a line (#723)
        }
    }

    /// Sends a state change once, and every change of the box, through the pacer (one on its way to the page at a time).
    private func emit(_ e: BoardNative.Event) {
        if e.text == nil, e.listening == last.listening, e.refining == last.refining, e.note == last.note { return }
        last = e
        pacer.send(e)
    }

    /// Story #281: times this dictation, from listening on to off; logged and kept for Settings' line when it ends.
    /// Listening off: the summary waits for the last update's answer (`deliver`'s callback), or the pacer's guard and a bit.
    private func measure(on: Bool) {
        if on, !timed { finishTiming(); timed = true; timing = DictationTiming(); lastHeard = engine.heard }
        if on, let h = engine.heard, h != lastHeard { lastHeard = h; timing.heard(h) }
        if !on, timed, !ending {
            ending = true
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64((DictationPacer.guardSeconds + 0.5) * 1_000_000_000))
                self?.finishTiming()
            }
        }
    }

    private func finishTiming() {
        guard timed, ending else { return }
        timed = false; ending = false
        let s = timing.summary(segmentEnds: engine.segmentEnds)
        BoardNative.log.info("\(DictationTiming.logLine(s), privacy: .public)")
        DictationTiming.keep(s)
    }
}
