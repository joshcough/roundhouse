import Foundation
import Observation
import AVFoundation
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Something that reads words aloud. The app's is `SystemSpeech` (the device's own voice); tests pass a recorder.
@MainActor
public protocol SpeechEngine: AnyObject {
    /// Reads `text`; `done` runs once when it finished by itself (not after `stop`).
    func speak(_ text: String, done: @escaping @MainActor () -> Void)
    func stop()
}

/// Claude speaks (#2006, plan 2026-12-09-competitors-and-improvements item 7): the 🔊 button on a note reads it aloud, a
/// second tap stops it. Only the device's own voice (AVSpeechSynthesizer): nothing leaves the device, nothing costs. "Read
/// new notes aloud" (Settings, off unless he turns it on) reads each new note as it arrives, only on the device in front of
/// him (active, used in the last 10 minutes) and never while dictation listens. A UI-test or muted launch is
/// silent: the button still shows "speaking" so the screen can be tested, but no voice is ever made (simulators stay quiet).
@MainActor @Observable
public final class NoteSpeaker {
    public static let readAloudKey = "BridgeChat.readAloud"
    public static let shared = NoteSpeaker()

    /// The message being read now (its chat id), or nil.
    public private(set) var speakingId: String?
    /// Silent speakers only: what would have been read, in order (tests read it).
    public private(set) var spoken: [String] = []
    /// No voice at all: a -uitest launch, a hosted test, or `-mute` / `NR_MUTE=1`.
    public let silent: Bool

    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let makeEngine: @MainActor () -> SpeechEngine
    @ObservationIgnored private var engine: SpeechEngine?
    @ObservationIgnored private var turn = 0
    @ObservationIgnored private var backgrounded = false
    /// Should-fix 6 (#2006 review): only the device in front of him reads a new note aloud. `inactive`: the scene is not
    /// active (the app switcher, another app over it, a Mac window behind others); `lastUsed`: his last touch, click or key
    /// in this app (or the app coming to the front); `dictating`: the microphone is listening.
    @ObservationIgnored private var inactive = false
    @ObservationIgnored public private(set) var lastUsed: Date?
    @ObservationIgnored public private(set) var dictating = false

    public init(silent: Bool = NoteSpeaker.silentLaunch, defaults: UserDefaults = .standard,
                makeEngine: @escaping @MainActor () -> SpeechEngine = { SystemSpeech() }) {
        self.silent = silent; self.defaults = defaults; self.makeEngine = makeEngine
    }

    /// A test launch or an explicitly muted one: never a sound. Asked of the process itself on every platform and build
    /// (UITestLaunch.active is simulator DEBUG only, so `swift test` on the Mac and a Mac UI-test launch would not count):
    /// `-uitest`, a process XCTest started or loaded into, `-mute`, `NR_MUTE=1`.
    public nonisolated static var silentLaunch: Bool {
        let p = ProcessInfo.processInfo
        return UITestLaunch.active || p.arguments.contains("-uitest") || p.environment["XCTestConfigurationFilePath"] != nil
            || NSClassFromString("XCTestCase") != nil || p.arguments.contains("-mute") || p.environment["NR_MUTE"] == "1"
    }

    /// "Read new notes aloud" reads a note only this soon after the Mac sent it: a launch or a reconnect that brings in
    /// what he missed reads none of it (the notes are on screen; an hours-old one is never spoken out of nowhere).
    public static let freshFor: TimeInterval = 120

    /// "Read new notes aloud" reads only on a device used this recently: an iPad left on its stand, the screen still on,
    /// stays quiet while he talks to the phone in his hand.
    public static let idleAfter: TimeInterval = 600

    /// The Settings switch: read each new note aloud as it arrives. Off by default.
    public var readAloud: Bool {
        get { access(keyPath: \.readAloud); return defaults.bool(forKey: Self.readAloudKey) }
        set { withMutation(keyPath: \.readAloud) { defaults.set(newValue, forKey: Self.readAloudKey) } }
    }

    /// True once a real voice was ever asked for (a silent speaker never makes one: the tests assert it).
    public var madeEngine: Bool { engine != nil }

    public func isSpeaking(_ id: String) -> Bool { speakingId == id }

    /// The button: reads this message, or stops it when it is the one being read. Another message being read stops first.
    public func toggle(id: String, text: String) {
        if speakingId == id { stop() } else if !dictating { start(id: id, text: text) }
    }

    public func stop() {
        turn += 1
        engine?.stop()
        speakingId = nil
    }

    /// A note just arrived: read it when "Read new notes aloud" is on (it replaces whatever was being read). Never while
    /// the app is in the background, and never a note the Mac sent more than `freshFor` ago (`sent` nil: an older bridge
    /// gave no time, so it counts as new).
    /// Also only on the device in front of him (`inFront`) and never while dictation listens (should-fix 6).
    public func newNote(id: String, text: String, sent: Date? = nil, now: Date = Date()) {
        guard readAloud, inFront(now: now), !dictating else { return }
        if let sent, now.timeIntervalSince(sent) > Self.freshFor { return }
        start(id: id, text: text)
    }

    /// The app left the screen (true) or came back: leaving stops the voice, and nothing new is read until it is back.
    public func background(_ on: Bool) {
        backgrounded = on
        if on { stop() }
    }

    /// The scene became active (true: it counts as a use, he just brought the app up) or stopped being active.
    public func active(_ on: Bool, now: Date = Date()) {
        inactive = !on
        if on { lastUsed = now }
    }

    /// A touch, click or key press anywhere in the app's window (`UseWatch`), or a key typed into the composer.
    public func used(at now: Date = Date()) { lastUsed = now }

    /// The microphone started (true) or stopped listening: starting stops the voice, and nothing is read while it listens,
    /// not even a 🔊 tap (the voice would be dictated into his message).
    public func dictation(listening on: Bool) {
        dictating = on
        if on { stop() }
    }

    /// In the foreground, active, and used within `idleAfter`.
    public func inFront(now: Date = Date()) -> Bool {
        guard !backgrounded, !inactive, let u = lastUsed else { return false }
        return now.timeIntervalSince(u) <= Self.idleAfter
    }

    private func start(id: String, text: String) {
        let words = SpeechText.plain(text)
        stop()
        guard !words.isEmpty else { return }
        speakingId = id
        if silent { spoken.append(words); return }
        turn += 1
        let mine = turn
        let e = engine ?? makeEngine()
        engine = e
        e.speak(words) { [weak self] in
            guard let self, self.turn == mine else { return }
            self.speakingId = nil
        }
    }
}

#if os(iOS)
/// Sees every touch in the window it is placed in (should-fix 6) and tells `NoteSpeaker.used`. A recognizer that never
/// recognizes: it fails at once, cancels nothing and delays nothing, so every button, scroll and text field works as before.
public struct UseWatch: UIViewRepresentable {
    public init() {}
    public func makeUIView(context: Context) -> UseWatchView { UseWatchView() }
    public func updateUIView(_ v: UseWatchView, context: Context) {}
}

public final class UseWatchView: UIView {
    private let seen = TouchSeen()
    /// Leaving its window (the AI window closed, the view torn down): the watcher leaves that window with it.
    public override func willMove(toWindow w: UIWindow?) {
        super.willMove(toWindow: w)
        seen.view?.removeGestureRecognizer(seen)
    }
    public override func didMoveToWindow() {
        super.didMoveToWindow()
        isUserInteractionEnabled = false
        window?.addGestureRecognizer(seen)
    }
}

final class TouchSeen: UIGestureRecognizer, UIGestureRecognizerDelegate {
    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false; delaysTouchesBegan = false; delaysTouchesEnded = false
        requiresExclusiveTouchType = false   // a finger after the Pencil (or the trackpad) is seen too
        delegate = self
    }
    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        MainActor.assumeIsolated { NoteSpeaker.shared.used() }
        state = .failed
    }
    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent) {   // a hardware keyboard's key
        MainActor.assumeIsolated { NoteSpeaker.shared.used() }
        super.pressesBegan(presses, with: event)
    }
    override func canPrevent(_ other: UIGestureRecognizer) -> Bool { false }
    func gestureRecognizer(_ g: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
}
#elseif os(macOS)
/// The Mac's: a click, a scroll or a key in this app counts as a use (should-fix 6). One local monitor for the process,
/// there only while a window that shows the chat is: the last one to go removes it. Events pass through unchanged.
public struct UseWatch: View {
    public init() {}
    public var body: some View {
        Color.clear.frame(width: 0, height: 0).onAppear { UseWatch.install() }.onDisappear { UseWatch.remove() }
    }
    @MainActor private static var monitor: Any?
    @MainActor private static var users = 0
    @MainActor static var installed: Bool { monitor != nil }
    @MainActor static func install() {
        users += 1
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown, .keyDown, .scrollWheel]) { e in
            MainActor.assumeIsolated { seen(e) }
        }
    }
    @MainActor static func remove() {
        users = max(0, users - 1)
        guard users == 0, let m = monitor else { return }
        NSEvent.removeMonitor(m)
        monitor = nil
    }
    /// The monitor's whole job: note the use, hand the same event back.
    @MainActor static func seen(_ e: NSEvent) -> NSEvent? {
        NoteSpeaker.shared.used()
        return e
    }
}
#endif

/// The device's own voice. iOS: its own audio session (`usesApplicationAudioSession = false`), so dictation's session is
/// never touched.
@MainActor
public final class SystemSpeech: NSObject, SpeechEngine, AVSpeechSynthesizerDelegate {
    private let synth = AVSpeechSynthesizer()
    private var done: (@MainActor () -> Void)?

    /// `appSession` (story #323, hands-free): play in the app's own session (play and record, echo cancelled), so the
    /// microphone's echo canceller knows the voice. Otherwise its own session, so dictation's is never touched.
    public init(appSession: Bool = false) {
        super.init()
        synth.delegate = self
        #if os(iOS)
        synth.usesApplicationAudioSession = appSession
        #endif
    }

    public func speak(_ text: String, done: @escaping @MainActor () -> Void) {
        self.done = done
        let u = AVSpeechUtterance(string: text)
        u.voice = AVSpeechSynthesisVoice(language: AVSpeechSynthesisVoice.currentLanguageCode())
        synth.speak(u)
    }

    public func stop() {
        done = nil
        synth.stopSpeaking(at: .immediate)
    }

    nonisolated public func speechSynthesizer(_ s: AVSpeechSynthesizer, didFinish u: AVSpeechUtterance) {
        Task { @MainActor in let d = self.done; self.done = nil; d?() }
    }
}

/// A note's words as speech: Markdown marks and code blocks taken out (a fenced block is not read at all; inline code is
/// read as its words), links read as their text, a bare address as "link", table rules dropped.
public enum SpeechText {
    public static func plain(_ md: String) -> String {
        var lines: [String] = []
        var inFence = false
        for raw in md.components(separatedBy: "\n") {
            let t = raw.trimmingCharacters(in: .whitespaces)
            if t.hasPrefix("```") || t.hasPrefix("~~~") { inFence.toggle(); continue }
            if inFence { continue }
            if t.range(of: #"^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?$"#, options: .regularExpression) != nil { continue }   // a table's rule
            var s = t
            s = s.replacingOccurrences(of: #"^#{1,6}\s+"#, with: "", options: .regularExpression)        // heading
            s = s.replacingOccurrences(of: #"^(>\s*)+"#, with: "", options: .regularExpression)          // quote
            s = s.replacingOccurrences(of: #"^([-*+]|\d+[.)])\s+"#, with: "", options: .regularExpression) // list mark
            s = s.replacingOccurrences(of: #"!\[([^\]]*)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
            s = s.replacingOccurrences(of: #"\[([^\]]+)\]\([^)]*\)"#, with: "$1", options: .regularExpression)
            s = s.replacingOccurrences(of: #"https?://\S+"#, with: "link", options: .regularExpression)
            s = s.replacingOccurrences(of: "`", with: "")
            s = s.replacingOccurrences(of: #"(\*\*|__|~~)"#, with: "", options: .regularExpression)
            s = s.replacingOccurrences(of: #"(^|[\s(])[*_]([^*_\s][^*_]*?)[*_](?=$|[\s).,;:!?])"#, with: "$1$2", options: .regularExpression)
            if s.hasPrefix("|") || s.hasSuffix("|") {   // a table row: its cells read as a list
                s = s.split(separator: "|").map { $0.trimmingCharacters(in: .whitespaces) }.filter { !$0.isEmpty }.joined(separator: ", ")
            }
            s = s.replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression).trimmingCharacters(in: .whitespaces)
            if !s.isEmpty { lines.append(s) }
        }
        return lines.joined(separator: "\n")
    }
}
