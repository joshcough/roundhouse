import AVFoundation

/// To-do #3255: the one channel of a microphone that carries the voice, as a mono buffer.
///
/// With Apple's voice processing on (hands-free), an iPad's microphone comes with 3, 5, 7 or 9 channels; the first is the
/// voice, the others are empty or not for listening. `AVAudioConverter` from such a format to one channel gives silence and
/// no error (its `channelMap` is [-1]: "take nothing"), so the recogniser listened to nothing for ever and hands-free looked
/// dead. Everything that listens gets its sound through here.
public final class MonoMic: @unchecked Sendable {
    private let lock = NSLock()
    private let firstOnly: Bool
    private var channel = 0
    private var silent = 0.0   // seconds the first channel has been all zeros while another was not

    /// `firstOnly`: never another channel (with voice processing only the first is echo cancelled).
    public init(firstOnly: Bool = false) { self.firstOnly = firstOnly }

    /// The first channel, unless it stays all zeros while another has sound (a microphone in the second socket of an
    /// interface). A mono buffer comes back as it is; nil: a format nothing can listen to.
    public func take(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let n = Int(b.format.channelCount)
        if n == 1 { return b }
        guard n > 1, b.frameLength > 0, b.format.sampleRate > 0,
              let out = AVAudioFormat(standardFormatWithSampleRate: b.format.sampleRate, channels: 1),
              let mono = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: b.frameLength), let to = mono.floatChannelData?[0] else { return nil }
        let frames = Int(b.frameLength)
        mono.frameLength = b.frameLength
        guard let ch = b.floatChannelData else {   // whole numbers: Apple's converter, told which channel to take
            guard let c = AVAudioConverter(from: b.format, to: out) else { return nil }
            c.channelMap = [0]
            return (try? c.convert(to: mono, from: b)) == nil ? nil : mono
        }
        let from = ch[pick(ch, channels: n, frames: frames, stride: b.stride, seconds: Double(frames) / b.format.sampleRate)]
        for i in 0..<frames { to[i] = from[i * b.stride] }
        return mono
    }

    private func pick(_ ch: UnsafePointer<UnsafeMutablePointer<Float>>, channels: Int, frames: Int, stride: Int, seconds: Double) -> Int {
        if firstOnly { return 0 }
        lock.lock(); defer { lock.unlock() }
        if Self.rms(ch[0], frames, stride) > 0 { channel = 0; silent = 0; return 0 }
        let best = (1..<channels).map { ($0, Self.rms(ch[$0], frames, stride)) }.max { $0.1 < $1.1 }
        if let best, best.1 > 0 {
            silent += seconds
            if channel == 0, silent >= 0.3 { channel = best.0 }
        }
        return channel
    }

    static func rms(_ p: UnsafePointer<Float>, _ n: Int, _ stride: Int = 1) -> Float {
        guard n > 0 else { return 0 }
        var sum: Float = 0
        for i in 0..<n { let v = p[i * stride]; sum += v * v }
        return (sum / Float(n)).squareRoot()
    }
}
