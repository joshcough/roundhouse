import Foundation
import Speech
import os
import BridgeChat

/// The on-device custom language model (#1869 step 1): Apple's fallback when the Mac's Whisper cannot answer, and the one
/// improvement for apps with no bridge. Trained on the fixed words only (`DictationModelWords`), compiled in the background at most
/// once per version (never on the Speak tap), and the one compiled configuration is reused by every recognition segment.
@MainActor enum CustomModel {
    static let identifier = "bridgechat.dictation"
    /// How hard the model pushes its words (0–1, iOS 26+; plan Q5). The bench tunes it.
    static let weight = 0.7
    private static let log = Logger(subsystem: "BridgeChat", category: "dictation")
    private(set) static var config: SFSpeechLanguageModel.Configuration?
    private static var preparing: String?

    private static var dir: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("BridgeChatDictation", isDirectory: true)
    }

    /// Builds and compiles the model for these words if its version changed; a no-op otherwise. Failures are logged, never thrown.
    static func prepare(host: [String], pronunciations: [DictationPronunciation]) {
        let locale = Locale(identifier: "en-US")
        let phrases = DictationModelWords.phrases(host: host) + DictationModelWords.carriers(host: DictationWords.unique(DictationOwnWords.kept().words + host))
        let supported = Set(SFCustomLanguageModelData.supportedPhonemes(locale: locale))
        let (kept, dropped) = DictationModelWords.checked(pronunciations, supported: supported)
        for d in dropped { log.info("custom model: pronunciation dropped (\(d, privacy: .public))") }
        let version = DictationModelWords.version(phrases: phrases, pronunciations: kept)
        let folder = dir.appendingPathComponent(version, isDirectory: true)
        let cfg = configuration(folder)
        if FileManager.default.fileExists(atPath: cfg.languageModel.path) { config = cfg; return }
        guard preparing != version else { return }
        preparing = version
        Task.detached(priority: .utility) {
            do {
                try? FileManager.default.removeItem(at: await dir)   // older versions go
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let data = SFCustomLanguageModelData(locale: locale, identifier: identifier, version: version)
                for p in phrases { data.insert(phraseCount: .init(phrase: p.text, count: p.count)) }
                for p in kept { data.insert(term: .init(grapheme: p.word, phonemes: p.phonemes)) }
                let asset = folder.appendingPathComponent("training.bin")
                try await data.export(to: asset)
                try await SFSpeechLanguageModel.prepareCustomLanguageModel(for: asset, configuration: cfg, ignoresCache: false)
                await MainActor.run { if preparing == version { config = cfg; preparing = nil } }   // other words came meanwhile: theirs is on its way
                log.info("custom model \(version, privacy: .public) ready: \(phrases.count) phrases, \(kept.count) pronunciations")
            } catch {
                await MainActor.run { if preparing == version { preparing = nil } }
                log.error("custom model failed: \(error.localizedDescription, privacy: .public)")
            }
        }
    }

    nonisolated private static func configuration(_ folder: URL) -> SFSpeechLanguageModel.Configuration {
        let lm = folder.appendingPathComponent("lm"), vocab = folder.appendingPathComponent("vocab")
        if #available(iOS 26, macOS 26, *) { return .init(languageModel: lm, vocabulary: vocab, weight: NSNumber(value: weight)) }
        return .init(languageModel: lm, vocabulary: vocab)
    }
}
