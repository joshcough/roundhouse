import Foundation
import AVFoundation
import Speech
import os
import BridgeChat

/// One result of a live engine: the words, and the stretch of sound they are about (seconds since its first buffer).
struct LiveResult: Sendable {
    var text: String
    var final = false
    var start: Double?
    var end: Double?
}

/// A live engine as SpeechDictation drives it (`LiveSession`; to-do #2728: a scripted one in the tests).
protocol LiveFeed: AnyObject, Sendable {
    /// Asked for once. Ends after `finish`'s last words, or with the error that stopped the engine.
    func results() -> AsyncThrowingStream<LiveResult, Error>
    func append(_ b: AVAudioPCMBuffer)
    func finish() async
    func cancel()
}

/// Story #281: iOS 26's live engine for one dictation. SpeechAnalyzer with the keyboard's DictationTranscriber
/// (`progressiveLongDictation`: volatile results as the words are said, punctuation, one session for any length), fed the
/// microphone tap's buffers converted to the analyzer's format. On the device only, like the old engine with the switch on.
@available(iOS 26, macOS 26, *)
final class LiveSession: LiveFeed, @unchecked Sendable {
    private static let log = Logger(subsystem: "BridgeChat", category: "dictation")
    static let locale = Locale(identifier: "en-US")

    let transcriber: DictationTranscriber
    private let analyzer: SpeechAnalyzer
    private let format: AVAudioFormat
    private let input: AsyncStream<AnalyzerInput>.Continuation
    // the tap's thread only
    private var converter: AVAudioConverter?
    private var converterFrom: AVAudioFormat?

    private init(transcriber: DictationTranscriber, analyzer: SpeechAnalyzer, format: AVAudioFormat, input: AsyncStream<AnalyzerInput>.Continuation) {
        self.transcriber = transcriber; self.analyzer = analyzer; self.format = format; self.input = input
    }

    static func transcriber() -> DictationTranscriber { DictationTranscriber(locale: locale, preset: .progressiveLongDictation) }

    /// Is the English model on the device (no download on the Speak tap)?
    static func installed() async -> Bool {
        guard let want = await DictationTranscriber.supportedLocale(equivalentTo: locale) else { return false }
        return await DictationTranscriber.installedLocales.contains { $0.identifier(.bcp47) == want.identifier(.bcp47) }
    }

    /// At launch: asks for the model in the background when it is missing (the old engine serves until it lands).
    static func prepareModel() {
        Task.detached(priority: .utility) {
            guard await DictationTranscriber.supportedLocale(equivalentTo: locale) != nil, !(await installed()) else { return }
            do {
                if let r = try await AssetInventory.assetInstallationRequest(supporting: [transcriber()]) { try await r.downloadAndInstall() }
                log.info("live dictation model installed")
            } catch { log.error("live dictation model: \(String(describing: error), privacy: .public)") }
        }
    }

    /// A started session, or nil (no model, no format, the analyzer refused): the caller uses the old engine then.
    /// `hints`: names to expect (to-do #3047: "Game maker" is one name, not three words). A refusal costs the hints, never
    /// the session. On this engine they do not slow the words down (measured on audio files), as they did the old one (#1875).
    static func start(hints: [String] = []) async -> LiveSession? {
        guard await installed() else { return nil }
        let t = transcriber()
        guard let f = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [t]) else { return nil }
        let a = SpeechAnalyzer(modules: [t])
        let (stream, input) = AsyncStream<AnalyzerInput>.makeStream(bufferingPolicy: .unbounded)
        if !hints.isEmpty {
            let c = AnalysisContext()
            c.contextualStrings[.general] = Array(hints.prefix(DictationWords.cap))
            do { try await a.setContext(c) } catch { log.error("live dictation hints refused: \(String(describing: error), privacy: .public)") }
        }
        do {
            try await a.prepareToAnalyze(in: f)
            try await a.start(inputSequence: stream)
        } catch {
            log.error("live dictation start failed: \(String(describing: error), privacy: .public)")
            input.finish()
            return nil
        }
        return LiveSession(transcriber: t, analyzer: a, format: f, input: input)
    }

    func results() -> AsyncThrowingStream<LiveResult, Error> {
        let results = transcriber.results
        return AsyncThrowingStream { c in
            let t = Task {
                do {
                    for try await r in results {
                        c.yield(LiveResult(text: String(r.text.characters), final: r.isFinal, start: r.range.start.isNumeric ? r.range.start.seconds : nil,
                                           end: r.range.end.isNumeric ? r.range.end.seconds : nil))
                    }
                    c.finish()
                } catch { c.finish(throwing: error) }
            }
            c.onTermination = { _ in t.cancel() }
        }
    }

    /// From the microphone tap (its thread): converted and queued for the analyzer.
    func append(_ b: AVAudioPCMBuffer) {
        if converterFrom != b.format { converter = AVAudioConverter(from: b.format, to: format); converterFrom = b.format }
        guard let c = converter else { return }
        let cap = AVAudioFrameCount((Double(b.frameLength) * format.sampleRate / b.format.sampleRate).rounded(.up)) + 32
        guard let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: cap) else { return }
        var fed = false
        var error: NSError?
        _ = c.convert(to: out, error: &error) { _, status in
            if fed { status.pointee = .noDataNow; return nil }
            fed = true; status.pointee = .haveData; return b
        }
        if error == nil, out.frameLength > 0 { input.yield(AnalyzerInput(buffer: out)) }
    }

    /// Stop: the audio ends and the last words get their final result (the results sequence then ends).
    func finish() async {
        input.finish()
        try? await analyzer.finalizeAndFinishThroughEndOfInput()
    }

    /// Send or a cancel: everything is dropped now.
    func cancel() {
        input.finish()
        let a = analyzer
        Task { await a.cancelAndFinishNow() }
    }
}
