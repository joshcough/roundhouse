import Foundation
import AVFoundation
import Speech

/// The request the tap feeds. Swapped when one recognition segment hands over to the next, so the
/// tap (AVFoundation's tap queue, not the render thread) never drops audio between segments.
///
/// To-do #2728: it also keeps the last seconds of sound, so the next request can be given what the one before it never heard
/// (the recognizer had ended by itself) or heard only half of (the word being said at a hand-over).
final class RequestBox: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    /// The live engine's input (story #281), instead of a request.
    private var sink: (@Sendable (AVAudioPCMBuffer) -> Void)?
    /// Buffers that arrive between the microphone's start and the first request or sink, given to that first target in order:
    /// all that is said while the engine gets ready (to-do #2728), and what hands-free held while the voice spoke (story #323).
    private var holding = false
    private var pending: [Piece] = []
    static let pendingMax = 600
    private struct Piece { var buffer: AVAudioPCMBuffer; var at: Double; var end: Double }
    private var recent: [Piece] = []
    static let recentSeconds = 10.0
    /// How much sound came so far, in seconds: the clock of this dictation's sound.
    private var heard = 0.0
    var position: Double { lock.lock(); defer { lock.unlock() }; return heard }

    /// From now until a request or sink is set, keep what arrives (the start of a dictation).
    func hold() { lock.lock(); holding = true; pending = []; recent = []; heard = 0; request = nil; sink = nil; lock.unlock() }
    /// The same in the middle of a dictation (the engine died): what was said since `from` waits for the next one.
    func hold(from: Double) {
        lock.lock(); defer { lock.unlock() }
        request = nil; sink = nil; holding = true
        pending = recent.filter { $0.end > from }
    }
    /// `from`: the target also gets the kept sound since then. Returns where in this dictation's sound the target's begins.
    @discardableResult func set(_ r: SFSpeechAudioBufferRecognitionRequest?, from: Double? = nil) -> Double {
        lock.lock(); defer { lock.unlock() }
        request = r; sink = nil
        return flush(from)
    }
    @discardableResult func set(sink s: (@Sendable (AVAudioPCMBuffer) -> Void)?) -> Double {
        lock.lock(); defer { lock.unlock() }
        request = nil; sink = s
        return flush(nil)
    }
    /// Under the lock, so a buffer from the tap never overtakes the held ones.
    private func flush(_ from: Double?) -> Double {
        var first = holding ? pending : from.map { f in recent.filter { $0.end > f } } ?? []
        if request != nil, let now = first.last?.buffer.format { first.removeAll { $0.buffer.format != now } }   // one request, one format
        pending = []; holding = false
        for p in first { request?.append(p.buffer); sink?(p.buffer) }
        return first.first?.at ?? heard
    }
    func append(_ b: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        let p = Piece(buffer: b, at: heard, end: heard + Double(b.frameLength) / b.format.sampleRate)
        heard = p.end
        recent.append(p)
        while let f = recent.first, f.end < heard - Self.recentSeconds { recent.removeFirst() }
        if request == nil, sink == nil {
            if holding, pending.count < Self.pendingMax { pending.append(p) }
            return
        }
        request?.append(b); sink?(b)
    }
}

/// To-do #2728: is sound really coming? Written by the tap (any thread), read by the dictation.
final class Ear: @unchecked Sendable {
    private let lock = NSLock()
    private var first: Double?, last: Double?, real = false
    private var onReal: (@Sendable () -> Void)?
    private static func now() -> Double { ProcessInfo.processInfo.systemUptime }

    /// A new dictation; `f` is called once, at the first buffer with sound in it (a microphone still waking up sends zeros).
    func open(_ f: @escaping @Sendable () -> Void) { lock.lock(); first = nil; last = nil; real = false; onReal = f; lock.unlock() }
    func heard(_ b: AVAudioPCMBuffer) {
        lock.lock()
        let now = Self.now()
        if first == nil { first = now - Double(b.frameLength) / b.format.sampleRate }
        last = now
        var call: (@Sendable () -> Void)?
        if !real, Self.sounds(b) { real = true; call = onReal; onReal = nil }
        lock.unlock()
        call?()
    }
    /// When the first buffer's sound began, and when the newest came (uptime).
    var firstAt: Double? { lock.lock(); defer { lock.unlock() }; return first }
    var lastAt: Double? { lock.lock(); defer { lock.unlock() }; return last }

    private static func sounds(_ b: AVAudioPCMBuffer) -> Bool {
        guard let ch = b.floatChannelData?[0] else { return b.frameLength > 0 }
        return (0..<Int(b.frameLength)).contains { ch[$0 * b.stride] != 0 }
    }
}
