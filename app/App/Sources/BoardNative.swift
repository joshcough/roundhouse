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
        case dictation(Action, draft: String, send: Bool = false)   // send: a stop that Send asked for (to-do #3270)
        case cards
        /// to-do #3071: Leave it on a card this device cannot answer: put away here, nothing decided
        case leaveCard(String)
        case attach
        /// story #512: the board's camera button: a picture of the screen as it is now (PageScreenshot.captureScript)
        case capture
        /// to-do #3653: Ask for approval: this device asks the Mac to count its taps as its person's
        case approve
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
    enum HandsFreeAction: Equatable { case listen, quiet, end, endBecause(String), speak(id: String, text: String, bargeIn: Bool) }
    static let maxSpeak = 8000

    /// `{v: 1, op: "dictation", action: start | stop | cancel, draft?}`, `{v: 1, op: "cards"}`, `{v: 1, op: "attach"}`, `{v: 1, op: "approve"}` or `{v: 1, op: "capture"}`;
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
        case "approve": return .approve
        case "handsfree":
            switch o["action"] as? String {
            case "listen": return .handsFree(.listen)
            case "quiet": return .handsFree(.quiet)
            case "end":   // to-do #3255: the page's reason, for the stage log
                let why = o["why"] as? String ?? ""
                return .handsFree(why.isEmpty ? .end : .endBecause(String(why.prefix(120))))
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
            return .dictation(a, draft: a == .start ? draft : "", send: a == .stop && o["send"] as? Bool == true)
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
        let d: [String: Any] = ["kind": "dictation", "listening": e.listening, "starting": e.starting, "refining": e.refining, "note": e.note,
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

    /// To-do #3653: what came of Ask for approval (Bridge.NativeHelpers.decodeApprovalEvent). Both are this app's own words.
    static func approvalScript(_ o: BridgeAppKey.Outcome) -> String {
        "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: {\"device\":\"\(BridgeDevice.kind ?? "device")\",\"kind\":\"approval\",\"state\":\"\(o.rawValue)\"}}));"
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

    /// To-do #3255: how loud the microphone is now, 0 to 1. Not a `handsfree` event: only the little bar moves (Bridge/Native.js),
    /// the board draws nothing again.
    static func handsFreeLevelScript(_ v: Double) -> String {
        "window.dispatchEvent(new CustomEvent(\"nr-handsfree-level\", {detail: \(String(format: "%.2f", min(1, max(0, v))))}));"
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

    /// The microphone is on (the native Listening capsule shows when the page's own Stop cannot be seen: MicSign).
    private(set) var listening = false

    @ObservationIgnored private var part: DictatedPart?
    @ObservationIgnored private var shown = ""
    @ObservationIgnored private var open = false        // a dictation whose words may still land (until the next start)
    @ObservationIgnored private var starting = false    // asked to start, not listening yet (the permission alerts, C3-3)
    @ObservationIgnored private var last = BoardNative.Event()
    @ObservationIgnored private var limit: Task<Void, Never>?
    /// Story #323: this dictation is hands-free's (no clip, no Mac pass).
    @ObservationIgnored private(set) var handsFree = false
    /// To-do #2728: Speak tapped while the last words of the dictation before were still coming: it begins once they are in.
    @ObservationIgnored private var next: (draft: String, shown: String, audio: DictationAudio?, handsFree: Bool)?
    /// To-do #3270: a message waits for these words (Send while listening). The device's own last words are always waited for
    /// (the engine bounds that); the Mac's correction only for `macWait` after the microphone is off, for the message is not
    /// to hang on a slow connection. When the answer is out, this dictation is closed: nothing later is written anywhere.
    @ObservationIgnored private var sendAsked = false
    @ObservationIgnored private var macLate = false
    @ObservationIgnored private var macTimer: Task<Void, Never>?
    static let macWait = 1.5
    /// The timer; tests swap it.
    @ObservationIgnored var sleep: (Double) async -> Void = { try? await Task.sleep(for: .seconds($0)) }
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

    /// To-do #3328: the person's own words, from their Mac; asked for when the app comes to the front. The live engine reads what is
    /// kept at each Speak; the older engine's model is made again only when they changed.
    func learnWords() async {
        guard await refiner.learnWords() else { return }
        engine.prepare(modelWords: host.dictationModelWords, pronunciations: host.dictationPronunciations)
    }

    /// Does the board offer Speak? Always in the app, except a UI-test launch with no scripted engine (no microphone there, C3-5).
    static var offered: Bool { !UITestLaunch.active || ScriptedDictation.fromLaunch() != nil }

    /// The app's engine: a UI test's scripted one (NR_FAKE_DICTATION, no microphone), else the on-device recognizer.
    static func make(refiner: DictationRefiner) -> BoardDictation {
        if let fake = ScriptedDictation.fromLaunch() { return BoardDictation(engine: fake, audio: SilentDictationAudio(), refiner: refiner, host: ChatAppHost()) }
        return BoardDictation(engine: SpeechDictation.make(), audio: ChatAudio(), refiner: refiner, host: ChatAppHost())
    }

    func handle(_ a: BoardNative.Action, draft: String, send: Bool = false) {
        switch a {
        case .start: start(draft: draft)
        case .stop: stop(sending: send)
        case .cancel: cancel()
        }
    }

    /// Story #323: `audio` and `handsFree` are hands-free's: its own session and engine (echo cancelled), and never the
    /// Mac's pass (no clip is kept, none leaves the device, a turn is not held up).
    ///
    /// To-do #2728: a start while one is on is the page saying its box changed under the tap (the keyboard's autocorrect settles
    /// when the box loses it): the words go after the box as it is now, or the page would refuse every one of them. A start
    /// while the last words of the one before are still coming waits for them.
    func start(draft: String, audio: DictationAudio? = nil, handsFree: Bool = false) {
        if engine.state == .listening || (starting && next == nil) {
            if let p = part, p.base == shown, draft != shown { part = DictatedPart(generation: p.generation, base: draft); shown = draft }
            return
        }
        guard inFront() else { BoardNative.log.notice("dictation start refused: the app is not in front"); return }
        if engine.finishing {
            next = (draft, shown, audio, handsFree)
            starting = true
            changed()
            return
        }
        next = nil
        sendOver()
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

    /// Stop: listening ends; the words heard are cleaned up; the clip goes to the Mac. `sending`: a message waits for them.
    func stop(sending: Bool = false) {
        limit?.cancel(); limit = nil
        if sending { sendAsked = true }
        if next != nil {   // the next one had not begun: the words of the one before still land
            next = nil; starting = false
            changed(always: true)
            return
        }
        if starting && engine.state != .listening {   // a start still on its way: it never comes on (C3-3)
            starting = false
            engine.stop()
            _ = engine.takeClip()
            refiner.cancel()
            open = false
            part = nil
            changed(always: true)   // a Send may be waiting for this
            return
        }
        guard engine.state == .listening else {   // a Send may be waiting for an answer (the start was refused, or Stop was tapped before)
            if engine.onAudioEnd == nil { waitForMac() }   // else the microphone is still going off: it begins then
            changed(always: true)
            return
        }
        let gen = refiner.generation
        engine.onAudioEnd = { [weak self] in   // the clip is whole once the microphone is off, a moment after the tap (to-do #2728)
            guard let self, self.refiner.generation == gen else { return }
            let clip = self.engine.takeClip()
            if !self.handsFree { self.refiner.submit(clip: clip, apple: self.engine.partial, words: self.engine.words, app: self.host.appId) }   // story #323: never the Mac's pass
            self.waitForMac()
            self.changed()
        }
        engine.finish()
        changed()
    }

    /// Send while listening, the page going away: listening ends, the clip is dropped, an upload in flight is cancelled,
    /// and nothing more is written into the box.
    func cancel() {
        limit?.cancel(); limit = nil
        let was = engine.state == .listening || starting
        starting = false
        next = nil
        sendOver()
        engine.onAudioEnd = nil
        engine.stop()
        _ = engine.takeClip()
        if was || refiner.refining { refiner.cancel() }
        open = false
        part = nil
        pacer.dropWords()   // story #281 review: words held for the page never land after a send
        changed()
    }

    /// To-do #3270: from now the Mac has `macWait` for a message that waits; then it goes with the device's own words.
    private func waitForMac() {
        guard sendAsked, macTimer == nil, refiner.refining else { return }
        macTimer = Task { [weak self] in
            guard let sleep = self?.sleep else { return }
            await sleep(Self.macWait)
            guard let self, !Task.isCancelled else { return }
            self.macLate = true
            self.changed()
        }
    }

    private func sendOver() { sendAsked = false; macLate = false; macTimer?.cancel(); macTimer = nil }

    // MARK: following the engine

    private func observe() {
        withObservationTracking {
            _ = engine.partial; _ = engine.state; _ = engine.finishing; _ = engine.missed; _ = refiner.phase
        } onChange: { [weak self] in
            Task { @MainActor in self?.changed(); self?.observe() }
        }
    }

    /// The engine or the refiner moved: the box (Apple's words, fixed up while listening, cleaned once ended) and the state.
    private func changed(always: Bool = false) {
        if let n = next, !engine.finishing {   // the last words of the one before are in the box: now this one
            next = nil; starting = false
            emitBox(on: false)
            start(draft: n.draft == n.shown ? shown : n.draft, audio: n.audio, handsFree: n.handsFree)
            return
        }
        if macLate, !engine.finishing {   // to-do #3270: the device's last words are in and the Mac's are not: without them
            macLate = false
            BoardNative.log.info("a sent dictation goes without the Mac's words: none within \(Self.macWait) s")
            refiner.cancel()
        }
        let on = engine.state == .listening
        if on { starting = false }
        if engine.state != .idle && engine.state != .listening, next == nil { starting = false }   // denied, unavailable, failed
        if listening != on { listening = on }
        measure(on: on)
        emitBox(on: on, always: always)
    }

    /// The state and the box, as they are now, to the page.
    private func emitBox(on: Bool, always: Bool = false) {
        // to-do #3047: also while the recognizer's own last words are on their way after Stop, so a message sent then waits for
        // them: it used to go at once with whatever was heard so far (cut short, or a first guess the final result corrects)
        let settling = refiner.phase == .refining || (engine.finishing && !handsFree)
        var e = BoardNative.Event(listening: on, starting: starting && !on, refining: settling && open, note: note)
        if open, var p = part {
            let fix = host.dictationFixUps
            let heard = on ? DictationText.fixUp(engine.partial, extra: fix) : DictationText.clean(engine.partial, extra: fix)
            if !engine.partial.isEmpty, let d = p.apple(heard, draft: shown, ended: !on) {
                if d != shown { e.was = shown; e.text = d; shown = d }
            }
            part = p
        }
        emit(e, always: always)
    }

    /// The Mac's words for dictation `gen` replace the dictated part (the page keeps them only while its box is unchanged).
    private func macText(_ gen: Int, _ raw: String) {
        guard open, var p = part else { return }
        // to-do #2728, #3270, #3330: never without words Apple's had
        let clean = DictationText.fromMac(raw, heard: heardText(), extra: host.dictationFixUps)
        var e = BoardNative.Event(listening: engine.state == .listening, starting: starting && engine.state != .listening, refining: false, note: note)
        if let d = p.mac(clean, generation: gen, draft: shown), d != shown { e.was = shown; e.text = d; shown = d }
        part = p
        emit(e)
    }

    private var note: String {
        switch engine.state {
        case .denied: return "Speech recognition is off. Turn it on in Settings."
        case .unavailable: return "Speech recognition is not available right now."
        case .failed(let m): return m
        // to-do #2728: what may be missing, in plain words (not in hands-free, where a line ends the session)
        default: return handsFree ? "" : engine.missed   // a Mac that did not answer leaves Apple's words without a line (#723)
        }
    }

    /// Sends a state change once, and every change of the box, through the pacer (one on its way to the page at a time).
    /// `always`: the page waits for this answer, changed or not.
    private func emit(_ e: BoardNative.Event, always: Bool = false) {
        if !always, e.text == nil, e.starting == last.starting, e.listening == last.listening, e.refining == last.refining, e.note == last.note { return }
        last = e
        pacer.send(e)
        if sendAsked, !e.listening, !e.starting, !e.refining {   // to-do #3270: this answer sends the message; nothing after it is for its box
            sendOver()
            open = false
            part = nil
            refiner.cancel()
        }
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
