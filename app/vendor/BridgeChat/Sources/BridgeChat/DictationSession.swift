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
}

/// The one owner of a host's dictation audio session (#1880: "session activation failed" on Speak). The category is set only
/// while the session is off and only when it changes; a refused activation is retried, then retried mixed with the other audio,
/// and a final refusal is `DictationError.micBusy` (plain words), never Apple's text. Off always notifies others, so music
/// that was ducked or paused comes back.
@MainActor public final class DictationSession {
    private static let log = Logger(subsystem: "BridgeChat", category: "dictation")
    private let control: DictationSessionControl
    /// The mode last set (nil: never). Set again only when the next attempt needs the other one.
    public private(set) var configured: Bool?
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
                    configured = nil
                    try control.configure(mixing: mixing)
                    configured = mixing
                }
                try control.setActive(true)
                active = true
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

    /// Off, telling the other apps they may play again. Safe to call when already off.
    public func deactivate() {
        try? control.setActive(false)
        active = false
    }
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
    public func setActive(_ on: Bool) throws {
        try AVAudioSession.sharedInstance().setActive(on, options: .notifyOthersOnDeactivation)
    }
}
#endif
