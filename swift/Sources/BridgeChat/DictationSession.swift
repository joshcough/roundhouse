import Foundation
import os
#if os(iOS)
import AVFoundation
#endif

/// The audio session as dictation needs it (#1880). A protocol so the recovery order runs in tests on the Mac, where there is no
/// AVAudioSession; `AppAudioSession` is the iPad's real one.
@MainActor public protocol DictationSessionControl: AnyObject {
    /// `mixing` false: record only, other audio ducked (the usual). true: record while other audio keeps playing, the fallback when
    /// iOS will not let us interrupt it.
    func configure(mixing: Bool) throws
    func setActive(_ on: Bool) throws
    /// Story #323: hands-free's mode (talk and listen in one session, with echo cancelling). Default: refused.
    func configureHandsFree() throws
    /// To-do #3255: the same without echo cancelling, when that brings no sound. Default: refused.
    func configureHandsFreePlain() throws
}

public extension DictationSessionControl {
    func configureHandsFree() throws { throw DictationError.micBusy }
    func configureHandsFreePlain() throws { throw DictationError.micBusy }
}

/// The one owner of a host's dictation audio session (#1880: "session activation failed" on Speak). The category is set only
/// while the session is off and only when it changes; a refused activation is retried, then retried mixed with the other audio,
/// and a final refusal is `DictationError.micBusy` (plain words), never Apple's text. Off always notifies others, so music
/// that was ducked or paused comes back.
@MainActor public final class DictationSession {
    private static let log = Logger(subsystem: "BridgeChat", category: "dictation")
    private let control: DictationSessionControl
    /// The mode last set (nil: never). Set again only when the next attempt needs another one.
    public enum Mode: Equatable, Sendable { case record, mixing, handsFree, handsFreePlain }
    public private(set) var mode: Mode?
    /// Speak's two modes as before (false: record, true: mixing); nil for never or hands-free's (plan review 7: one owner,
    /// so Speak after hands-free sets its own category again).
    public var configured: Bool? { mode == .record ? false : mode == .mixing ? true : nil }
    public private(set) var active = false
    /// Each Apple error met on the way (logged; the tests read it).
    public private(set) var refusals: [String] = []

    public init(control: DictationSessionControl) { self.control = control }

    /// On for the microphone. Order: the usual mode; the usual mode again after an explicit off (a session left half on by an
    /// interruption, or Speak right after Stop); then mixed with whatever else is playing.
    public func activate() throws {
        refusals = []
        for mixing in [false, false, true] {
            do {
                if configured != mixing {
                    if active { try? control.setActive(false); active = false }   // never change the category while on
                    mode = nil
                    try control.configure(mixing: mixing)
                    mode = mixing ? .mixing : .record
                }
                try control.setActive(true)
                active = true
                ons += 1
                if !refusals.isEmpty { Self.log.info("dictation session on after \(self.refusals.count) refusal(s), mixing \(mixing)") }
                return
            } catch {
                refusals.append(String(describing: error))
                Self.log.error("dictation session refused (mixing \(mixing)): \(String(describing: error), privacy: .public)")
                try? control.setActive(false)
                active = false
            }
        }
        throw DictationError.micBusy
    }

    /// Story #323: on for hands-free (play and record, echo cancelled unless `echo` is false). The category changes only while
    /// off; one refusal is retried once, then `DictationError.micBusy`.
    public func activateHandsFree(echo: Bool = true) throws {
        refusals = []
        let want: Mode = echo ? .handsFree : .handsFreePlain
        for _ in 0..<2 {
            do {
                if mode != want {
                    if active { try? control.setActive(false); active = false }
                    mode = nil
                    if echo { try control.configureHandsFree() } else { try control.configureHandsFreePlain() }
                    mode = want
                }
                try control.setActive(true)
                active = true
                ons += 1
                return
            } catch {
                refusals.append(String(describing: error))
                Self.log.error("hands-free session refused: \(String(describing: error), privacy: .public)")
                try? control.setActive(false)
                active = false
            }
        }
        throw DictationError.micBusy
    }

    /// Off, telling the other apps they may play again. Safe to call when already off. Story #323 (code review 8): a refusal
    /// (a voice still stopping) leaves `active` true, so the next start turns it off before it changes the category, and it is
    /// tried once more after `retryAfter` seconds unless the session was turned on again meanwhile.
    public func deactivate() {
        ons += 1
        do { try control.setActive(false); active = false } catch {
            refusals.append(String(describing: error))
            Self.log.error("session off refused: \(String(describing: error), privacy: .public)")
            let mine = ons
            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: UInt64(DictationSession.retryAfter * 1_000_000_000))
                guard let self, self.ons == mine, self.active else { return }
                if (try? self.control.setActive(false)) != nil { self.active = false }
            }
        }
    }
    public static let retryAfter = 0.4
    /// Counts every turn on or off, so a late retry never turns off a session started again.
    private var ons = 0
}

#if os(iOS)
/// The iPad's AVAudioSession.
@MainActor public final class AppAudioSession: DictationSessionControl {
    public init() {}
    public func configure(mixing: Bool) throws {
        let s = AVAudioSession.sharedInstance()
        if mixing { try s.setCategory(.playAndRecord, mode: .measurement, options: [.mixWithOthers]) }
        else { try s.setCategory(.record, mode: .measurement, options: [.duckOthers]) }
    }
    /// Story #323: talk and listen: the voice plays and the microphone hears, through the built-in speaker, other audio
    /// turned down. `.voiceChat` asks for Apple's echo cancelling.
    public func configureHandsFree() throws {
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .voiceChat, options: [.defaultToSpeaker, .duckOthers])
    }
    public func configureHandsFreePlain() throws {
        try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .duckOthers])
    }
    public func setActive(_ on: Bool) throws {
        try AVAudioSession.sharedInstance().setActive(on, options: .notifyOthersOnDeactivation)
    }
}
#endif
