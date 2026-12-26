import AVFoundation
import Foundation

/// Story #323: the microphone and session of a hands-free session, as the loop needs them. `open` / `close` own the
/// session and the engine for the whole session; the recogniser only attaches and detaches its sink
/// (`startDictationAudio` / `stopDictationAudio`, called at every utterance). Every buffer's level goes to `onLevel` (the
/// voice gate); buffers no recogniser takes are held (at most 5 s) and handed to the next one first.
@MainActor public protocol HandsFreeAudioSource: DictationAudio {
    /// Apple's echo canceller is on (voice processing); without it there is no barge-in by voice (half-duplex).
    var echoCancelled: Bool { get }
    /// Sound has come from the microphone as it is open now (zeros are not sound).
    var hearing: Bool { get }
    /// The microphone is not opened again meanwhile: that would cut off the voice that reads.
    var reading: Bool { get set }
    /// A buffer's level in dB and its length in seconds.
    var onLevel: (@MainActor (Double, Double) -> Void)? { get set }
    /// A line for the stage log.
    var onNote: (@MainActor (String) -> Void)? { get set }
    /// The microphone gives nothing, however it was opened: why, in plain words.
    var onDead: (@MainActor (String) -> Void)? { get set }
    func open() throws
    func close()
    /// After a reading ends by itself: what was held is the voice's own tail.
    func clearHeld()
    /// On a barge-in: keep only the start of his first word.
    func keepHeld(seconds: Double)
    /// What came in since the last call, for the stage log.
    func report() -> String
}

/// The buffers between the tap (the audio thread) and the recogniser: held while no sink is attached.
public final class HeldBuffers: @unchecked Sendable {
    private let lock = NSLock()
    private var held = HeldAudio<AVAudioPCMBuffer>(maxSeconds: 5)
    private var sink: (@Sendable (AVAudioPCMBuffer) -> Void)?
    public init() {}

    public func deliver(_ b: AVAudioPCMBuffer, at now: Double) {
        lock.lock(); defer { lock.unlock() }
        if let sink { sink(b) } else { held.add(b, at: now) }
    }
    /// The held buffers go to the sink first, in order, then the live ones (under the same lock: none is lost or reordered).
    public func attach(_ s: @escaping @Sendable (AVAudioPCMBuffer) -> Void) {
        lock.lock(); defer { lock.unlock() }
        for b in held.take() { s(b) }
        sink = s
    }
    public func detach() { lock.lock(); sink = nil; lock.unlock() }
    public func clear() { lock.lock(); held.clear(); lock.unlock() }
    public func keepLast(_ seconds: Double, now: Double) { lock.lock(); held.keepLast(seconds, now: now); lock.unlock() }
    public func reset() { lock.lock(); sink = nil; held.clear(); lock.unlock() }
}

/// What the microphone gives: its channels and rate.
public struct MicFormat: Equatable, Sendable {
    public var channels: Int, rate: Double
    public init(channels: Int, rate: Double) { self.channels = channels; self.rate = rate }
    public var usable: Bool { channels > 0 && rate >= 8000 }
}

/// The device's own part of `HandsFreeAudio`: the audio session and the engine (`HandsFreeRig` in the app; a fake one in the tests).
@MainActor public protocol MicRig: AnyObject {
    /// Session on, engine on, every buffer to `onBuffer` (its own thread). `echo`: with Apple's voice processing.
    func start(echo: Bool, _ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws -> MicFormat
    /// The engine off; the session stays.
    func stop()
    /// Everything off.
    func close()
    var running: Bool { get }
    /// The system changed the hardware (it stops the engine when it does).
    var onChange: (@MainActor () -> Void)? { get set }
}

/// Written by the tap, read by the main thread.
private final class Pulse: @unchecked Sendable {
    private let lock = NSLock()
    private var last: Double?, real = false, n = 0, zeros = 0, loud = -160.0
    func heard(db: Double, at now: Double) {
        lock.lock(); defer { lock.unlock() }
        last = now; n += 1
        if db > -159 { real = true } else { zeros += 1 }
        loud = max(loud, db)
    }
    var lastAt: Double? { lock.lock(); defer { lock.unlock() }; return last }
    var sound: Bool { lock.lock(); defer { lock.unlock() }; return real }
    func take() -> (n: Int, zeros: Int, loud: Double) {
        lock.lock(); defer { lock.unlock() }
        defer { n = 0; zeros = 0; loud = -160 }
        return (n, zeros, loud)
    }
}

/// To-do #3255: hands-free's microphone never listens to nothing. It opens with Apple's voice processing (his voice can cut a
/// reading off); when that will not start, or brings no sound within `patience` seconds, it opens again without it (half
/// duplex: no interrupting while it reads). When no sound comes that way either, it says so (`onDead`). A microphone
/// that stops on the way (headphones, the system changing the hardware) is opened again.
@MainActor public final class HandsFreeAudio: HandsFreeAudioSource {
    public static let patience = 1.5
    public static let noSound = "no sound comes from the microphone. Close other apps that use it, then try again"
    public static let stopped = "the microphone stopped, and did not come back"
    /// Openings again within one session before it gives up.
    static let mostMends = 6

    private let rig: MicRig
    private let wantsEcho: () -> Bool
    private let now: () -> Double
    private let buffers = HeldBuffers()
    private var pulse = Pulse()
    private var clock: Task<Void, Never>?
    private var isOpen = false
    private var startedAt = 0.0
    private var mends = 0
    public private(set) var echoCancelled = false
    public var reading = false
    public var hearing: Bool { isOpen && pulse.sound }
    public var onLevel: (@MainActor (Double, Double) -> Void)?
    public var onNote: (@MainActor (String) -> Void)?
    public var onDead: (@MainActor (String) -> Void)?

    /// `ticking` false: a test calls `check` itself.
    public init(rig: MicRig, wantsEcho: @escaping () -> Bool = { true }, now: @escaping () -> Double = { ProcessInfo.processInfo.systemUptime }, ticking: Bool = true) {
        self.rig = rig; self.wantsEcho = wantsEcho; self.now = now; self.ticking = ticking
        rig.onChange = { [weak self] in self?.changed() }
    }
    private let ticking: Bool

    public func open() throws {
        guard !isOpen else { return }
        mends = 0; reading = false
        do { try begin(echo: wantsEcho()) } catch {
            guard wantsEcho() else { rig.close(); throw error }
            onNote?("voice processing refused: \(Self.short(error))")
            do { try begin(echo: false) } catch { rig.close(); throw error }
        }
        isOpen = true
        guard ticking else { return }
        clock = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, !Task.isCancelled else { return }
                self.check()
            }
        }
    }

    private func begin(echo: Bool) throws {
        rig.stop()
        let pulse = Pulse(), mono = MonoMic(firstOnly: echo), buffers = self.buffers
        self.pulse = pulse
        echoCancelled = false
        let clock = now
        let f = try rig.start(echo: echo) { [weak self] raw in
            guard let b = mono.take(raw) else { return }
            let t = ProcessInfo.processInfo.systemUptime, db = VoiceGate.level(b), secs = Double(b.frameLength) / b.format.sampleRate
            pulse.heard(db: db, at: t)
            buffers.deliver(b, at: t)
            Task { @MainActor [weak self] in self?.onLevel?(db, secs) }
        }
        startedAt = clock()
        onNote?("microphone open: voice processing \(echo ? "on" : "off"), \(f.channels) channels, \(Int(f.rate)) Hz")
        guard f.usable else { rig.stop(); throw DictationError.noMicrophone }
        echoCancelled = echo
    }

    /// Every quarter of a second while it is open.
    func check() {
        guard isOpen, !reading else { return }
        let t = now()
        if !pulse.sound {
            guard t - startedAt >= Self.patience else { return }
            onNote?("no sound in \(Self.patience) s: \(report())")
            if echoCancelled { mend(echo: false, dead: Self.noSound) } else { die(Self.noSound) }
        } else if t - max(pulse.lastAt ?? 0, startedAt) >= Self.patience {
            onNote?("the sound stopped")
            mend(echo: echoCancelled, dead: Self.stopped)
        }
    }

    private func changed() {
        guard isOpen, !rig.running else { return }
        onNote?("the system changed the microphone")
        if reading { return }   // `check` finds it once the reading is over
        mend(echo: echoCancelled, dead: Self.stopped)
    }

    private func mend(echo: Bool, dead: String) {
        mends += 1
        guard mends <= Self.mostMends else { die(dead); return }
        do { try begin(echo: echo) } catch {
            onNote?("not open again: \(Self.short(error))")
            guard echo else { die(dead); return }
            do { try begin(echo: false) } catch { die(dead) }
        }
    }

    private func die(_ why: String) {
        close()
        onDead?(why)
    }

    /// An error's domain and number, never its text (it could hold anything).
    static func short(_ e: Error) -> String { let n = e as NSError; return "\(n.domain) \(n.code)" }

    public func close() {
        clock?.cancel(); clock = nil
        isOpen = false
        rig.close()
        buffers.reset()
        echoCancelled = false; reading = false
    }

    public func report() -> String {
        let p = pulse.take()
        return "buffers \(p.n), empty \(p.zeros), loudest \(p.loud > -159 ? String(Int(p.loud)) + " dB" : "none")"
    }

    public func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {
        guard isOpen else { throw DictationError.notListening }
        buffers.attach(onBuffer)
    }
    public func stopDictationAudio() { buffers.detach() }
    /// It opens itself again (`check`): the recogniser has only to go on listening.
    public func restartDictationAudio() throws { guard isOpen else { throw DictationError.notListening } }
    public func clearHeld() { buffers.clear() }
    public func keepHeld(seconds: Double) { buffers.keepLast(seconds, now: ProcessInfo.processInfo.systemUptime) }
}

/// Story #323: a test or simulator launch's hands-free audio: nothing is opened, no level ever comes.
@MainActor public final class SilentHandsFreeAudio: HandsFreeAudioSource {
    public var echoCancelled = false, hearing = true, reading = false
    public var onLevel: (@MainActor (Double, Double) -> Void)?
    public var onNote: (@MainActor (String) -> Void)?
    public var onDead: (@MainActor (String) -> Void)?
    public private(set) var opened = false
    public init() {}
    public func open() throws { opened = true }
    public func close() { opened = false }
    public func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {}
    public func stopDictationAudio() {}
    public func clearHeld() {}
    public func keepHeld(seconds: Double) {}
    public func report() -> String { "a silent launch" }
}
