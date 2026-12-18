import XCTest
import AVFoundation
import Speech
@testable import BridgeChat
@testable import BridgeChatDictation

/// Story #281 AC1: the live engine (LiveSession, as SpeechDictation drives it) fed a recorded clip at a microphone's pace, every
/// update timed against when its words were spoken. Skipped unless `NR_DICTATION_CLIP` names a clip (the PR says how to make
/// one). The clip is only read, never played.
@MainActor
final class DictationLiveClipTests: XCTestCase {

    func testARecordedClipStreamsWithoutPauses() async throws {
        guard let path = ProcessInfo.processInfo.environment["NR_DICTATION_CLIP"], !path.isEmpty else { throw XCTSkip("no NR_DICTATION_CLIP") }
        guard #available(iOS 26, macOS 26, *) else { throw XCTSkip("no live engine on this OS") }
        let url = URL(fileURLWithPath: path)
        // the clip's word ends, from the engine reading the whole file with time ranges
        let ends = try await wordEnds(url)
        XCTAssertGreaterThan(ends.count, 10)
        let asked = ProcessInfo.processInfo.systemUptime
        guard let s = await LiveSession.start() else { throw XCTSkip("live engine model not installed here") }
        print("DICTATION-TIMING live: session started in \(String(format: "%.2f", ProcessInfo.processInfo.systemUptime - asked)) s")
        var updates: [(at: Double, words: Int)] = []
        let results = s.transcriber.results
        let reader = Task { @MainActor in
            var text = DictationLiveText()
            for try await r in results {
                let shown = text.take(String(r.text.characters), final: r.isFinal)
                updates.append((ProcessInfo.processInfo.systemUptime, shown.split(separator: " ").count))
            }
        }
        // the microphone, from the file: 1024 frames at a time, each when a microphone would have finished it, then 3 s of silence
        let file = try AVAudioFile(forReading: url)
        let fmt = file.processingFormat, frames = AVAudioFrameCount(file.length)
        let all = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: frames))
        try file.read(into: all)
        let t0 = ProcessInfo.processInfo.systemUptime, chunk: AVAudioFrameCount = 1024
        var pos: AVAudioFrameCount = 0
        while pos < frames + AVAudioFrameCount(3 * fmt.sampleRate) {
            let wait = t0 + Double(pos + chunk) / fmt.sampleRate - ProcessInfo.processInfo.systemUptime
            if wait > 0 { try await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
            let b = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: chunk))
            b.frameLength = chunk
            for i in 0..<Int(chunk) { b.floatChannelData![0][i] = Int(pos) + i < Int(frames) ? all.floatChannelData![0][Int(pos) + i] : 0 }
            s.append(b)
            pos += chunk
        }
        await s.finish()
        _ = try? await reader.value
        // per word: spoken to on screen; a stall is a wait over 1 s with a spoken word not shown yet
        var lags: [Double] = [], stalls: [Double] = []
        for (i, e) in ends.enumerated() {
            if let u = updates.first(where: { $0.words > i }) { lags.append(max(0, u.at - (t0 + e))) }
        }
        var prevAt = t0, prevWords = 0
        for u in updates {
            if prevWords < ends.count, t0 + ends[prevWords] < u.at, u.at - max(prevAt, t0 + ends[prevWords]) > 1 {
                stalls.append(u.at - max(prevAt, t0 + ends[prevWords]))
            }
            prevAt = u.at; prevWords = max(prevWords, u.words)
        }
        let sorted = lags.sorted()
        func f(_ v: Double?) -> String { v.map { String(format: "%.2f", $0) } ?? "-" }
        let first = updates.first.map { $0.at - (t0 + (ends.first ?? 0)) }
        print("DICTATION-TIMING live: first word \(f(first)) s, word lag median \(f(sorted.isEmpty ? nil : sorted[sorted.count / 2])) "
              + "p90 \(f(sorted.isEmpty ? nil : sorted[Int(Double(sorted.count - 1) * 0.9)])) worst \(f(sorted.last)) s, "
              + "stalls over 1 s: \(stalls.count) \(stalls.map { f($0) }), updates \(updates.count), words \(updates.last?.words ?? 0)/\(ends.count)")
        XCTAssertEqual(stalls.count, 0, "no word waited over a second for the screen")
    }

    /// The microphone, from a file, for SpeechDictation: 1024-frame buffers at a microphone's pace, then 3 s of silence.
    final class ClipAudio: DictationAudio {
        let url: URL
        private(set) var startedAt = 0.0
        private var feeder: Task<Void, Never>?
        init(url: URL) { self.url = url }
        func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {
            let file = try AVAudioFile(forReading: url)
            let fmt = file.processingFormat, frames = AVAudioFrameCount(file.length)
            guard let all = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: frames) else { throw DictationError.noMicrophone }
            try file.read(into: all)
            let t0 = ProcessInfo.processInfo.systemUptime
            startedAt = t0
            feeder = Task {
                var pos: AVAudioFrameCount = 0, chunk: AVAudioFrameCount = 1024
                while pos < frames + AVAudioFrameCount(3 * fmt.sampleRate), !Task.isCancelled {
                    let wait = t0 + Double(pos + chunk) / fmt.sampleRate - ProcessInfo.processInfo.systemUptime
                    if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
                    guard let b = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: chunk) else { return }
                    b.frameLength = chunk
                    for i in 0..<Int(chunk) { b.floatChannelData![0][i] = Int(pos) + i < Int(frames) ? all.floatChannelData![0][Int(pos) + i] : 0 }
                    onBuffer(b)
                    pos += chunk
                    _ = chunk
                }
            }
        }
        func stopDictationAudio() { feeder?.cancel() }
    }

    /// The whole engine (SpeechDictation) on the clip: the live engine, or with `dictationEngine` "recognizer" the old one.
    /// Needs speech recognition already allowed for the test process (never asks: a prompt would wait for a person).
    func testTheWholeEngineOnARecordedClip() async throws {
        guard let path = ProcessInfo.processInfo.environment["NR_DICTATION_CLIP"], !path.isEmpty else { throw XCTSkip("no NR_DICTATION_CLIP") }
        guard #available(iOS 26, macOS 26, *) else { throw XCTSkip("no live engine on this OS") }
        guard SFSpeechRecognizer.authorizationStatus() == .authorized else {
            print("DICTATION-TIMING engine: speech recognition not allowed for this process (\(SFSpeechRecognizer.authorizationStatus().rawValue))")
            throw XCTSkip("speech recognition not allowed here")
        }
        let url = URL(fileURLWithPath: path)
        let ends = try await wordEnds(url)
        for setting in ["recognizer", "live"] {
            UserDefaults.standard.set(setting, forKey: DictationEngine.settingKey)
            defer { UserDefaults.standard.removeObject(forKey: DictationEngine.settingKey) }
            let engine = SpeechDictation()
            let audio = ClipAudio(url: url)
            engine.start(audio: audio)
            var updates: [(at: Double, words: Int)] = [], last = ""
            let until = ProcessInfo.processInfo.systemUptime + (ends.last ?? 20) + 8
            while ProcessInfo.processInfo.systemUptime < until {
                if engine.partial != last { last = engine.partial; updates.append((ProcessInfo.processInfo.systemUptime, last.split(separator: " ").count)) }
                try await Task.sleep(nanoseconds: 5_000_000)
            }
            engine.stop()
            let t0 = audio.startedAt
            var lags: [Double] = [], stalls: [Double] = [], prevAt = t0, prevWords = 0
            for (i, e) in ends.enumerated() { if let u = updates.first(where: { $0.words > i }) { lags.append(max(0, u.at - (t0 + e))) } }
            for u in updates {
                if prevWords < ends.count, t0 + ends[prevWords] < u.at, u.at - max(prevAt, t0 + ends[prevWords]) > 1 { stalls.append(u.at - max(prevAt, t0 + ends[prevWords])) }
                prevAt = u.at; prevWords = max(prevWords, u.words)
            }
            let s = lags.sorted()
            func f(_ v: Double?) -> String { v.map { String(format: "%.2f", $0) } ?? "-" }
            print("DICTATION-TIMING engine \(engine.engine.rawValue): first word \(f(updates.first.map { $0.at - (t0 + (ends.first ?? 0)) })) s, "
                  + "word lag median \(f(s.isEmpty ? nil : s[s.count / 2])) p90 \(f(s.isEmpty ? nil : s[Int(Double(s.count - 1) * 0.9)])) worst \(f(s.last)) s, "
                  + "stalls over 1 s: \(stalls.count) \(stalls.map { f($0) }), updates \(updates.count), words \(updates.last?.words ?? 0)/\(ends.count), "
                  + "segment ends \(engine.segmentEnds)")
        }
    }

    @available(iOS 26, macOS 26, *)
    private func wordEnds(_ url: URL) async throws -> [Double] {
        let t = SpeechTranscriber(locale: Locale(identifier: "en-US"), transcriptionOptions: [], reportingOptions: [], attributeOptions: [.audioTimeRange])
        if let req = try await AssetInventory.assetInstallationRequest(supporting: [t]) { try await req.downloadAndInstall() }
        let analyzer = SpeechAnalyzer(modules: [t])
        let reader = Task { () -> [Double] in
            var ends: [Double] = []
            for try await r in t.results where r.isFinal {
                for run in r.text.runs {
                    let n = String(r.text[run.range].characters).split(separator: " ").count
                    if n > 0, let range = run.audioTimeRange { ends += Array(repeating: range.end.seconds, count: n) }
                }
            }
            return ends
        }
        try await analyzer.start(inputAudioFile: try AVAudioFile(forReading: url), finishAfterFile: true)
        return try await reader.value
    }
}
