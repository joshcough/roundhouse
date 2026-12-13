import Foundation
import AVFoundation

/// One dictation's audio, 16 kHz mono 16-bit (#1869): what the Mac's Whisper gets after Stop or Send. Never stored on the device.
public struct DictationClip: Sendable, Equatable {
    public static let rate = 16_000.0
    public var samples: [Int16]
    public init(samples: [Int16]) { self.samples = samples }
    public var seconds: Double { Double(samples.count) / Self.rate }

    /// 16 kHz mono AAC in an .m4a (about 32 kbps, ~240 KB a minute; WAV is 1.9 MB a minute and he is on hotel Wi-Fi, review change 4).
    /// The bridge turns it back into WAV with `afconvert`.
    public func aac(bitRate: Int = 32_000) throws -> Data {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("dictation-\(UUID().uuidString).m4a")
        defer { try? FileManager.default.removeItem(at: url) }
        guard let pcm = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: Self.rate, channels: 1, interleaved: false),
              let buf = AVAudioPCMBuffer(pcmFormat: pcm, frameCapacity: AVAudioFrameCount(max(1, samples.count))) else { throw DictationClipError.encode }
        buf.frameLength = AVAudioFrameCount(samples.count)
        if let ch = buf.floatChannelData?[0] { for (i, s) in samples.enumerated() { ch[i] = Float(s) / 32768 } }
        do {
            let settings: [String: Any] = [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: Self.rate, AVNumberOfChannelsKey: 1,
                                           AVEncoderBitRateKey: bitRate]
            let file = try AVAudioFile(forWriting: url, settings: settings, commonFormat: .pcmFormatFloat32, interleaved: false)
            try file.write(from: buf)
        }   // the file closes here: its tail is written
        return try Data(contentsOf: url)
    }

    /// The plain WAV (tests, and a fallback when AAC encoding fails).
    public func wav() -> Data {
        var d = Data()
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        let bytes = UInt32(samples.count * 2)
        d.append(contentsOf: Array("RIFF".utf8)); u32(36 + bytes); d.append(contentsOf: Array("WAVEfmt ".utf8))
        u32(16); u16(1); u16(1); u32(UInt32(Self.rate)); u32(UInt32(Self.rate) * 2); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(bytes)
        samples.withUnsafeBytes { d.append(contentsOf: $0) }
        return d
    }
}

public enum DictationClipError: Error { case encode }

/// Fed from the dictation tap (any thread): every buffer converted to 16 kHz mono Int16 and kept in memory, at most `maxSeconds`
/// (`DictationTimeout.total`, 600 s ≈ 19 MB). The same tap Apple's recognizer reads, so Speak is still one tap.
public final class ClipRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var samples: [Int16] = []
    private var converter: AVAudioConverter?
    private var from: AVAudioFormat?
    private let out = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: DictationClip.rate, channels: 1, interleaved: true)!
    private let cap: Int

    public init(maxSeconds: Double = DictationTimeout.total) { cap = Int(maxSeconds * DictationClip.rate) }

    public func append(_ b: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        guard samples.count < cap, b.frameLength > 0 else { return }
        if from != b.format { from = b.format; converter = AVAudioConverter(from: b.format, to: out) }
        guard let converter else { return }
        let ratio = out.sampleRate / b.format.sampleRate
        let room = AVAudioFrameCount(Double(b.frameLength) * ratio + 32)
        guard let dst = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: room) else { return }
        var given = false
        var err: NSError?
        _ = converter.convert(to: dst, error: &err) { _, status in
            if given { status.pointee = .noDataNow; return nil }
            given = true; status.pointee = .haveData; return b
        }
        guard err == nil, let ch = dst.int16ChannelData?[0] else { return }
        let n = min(Int(dst.frameLength), cap - samples.count)
        samples.append(contentsOf: UnsafeBufferPointer(start: ch, count: n))
    }

    /// The clip so far, and the recorder emptied. nil when nothing was heard.
    public func take() -> DictationClip? {
        lock.lock(); defer { lock.unlock() }
        let s = samples
        samples = []; converter = nil; from = nil
        return s.isEmpty ? nil : DictationClip(samples: s)
    }

    public func reset() { _ = take() }
}
