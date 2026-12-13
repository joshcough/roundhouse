import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// What a recognizer can do on its own (SFSpeechRecognizer conforms in BridgeChatDictation; tests pass a stub).
public protocol OnDeviceRecognizing {
    var supportsOnDeviceRecognition: Bool { get }
}

/// "Dictation never leaves this device" (work-ready plan B6). On, a device that cannot recognise speech by itself does not
/// start dictation and the panel says why, instead of Apple's servers hearing it without a word; every recognition segment
/// is asked to stay on the device, so support that goes away mid-dictation fails instead of falling back (code review of
/// batch 2). Off: today's behaviour (on-device when possible, else Apple's servers). Device-local preference, UserDefaults
/// `dictationLocalOnly`. Never set, it follows the device: on where the recognizer works on-device, off where it cannot,
/// so the Speak button keeps working there until he turns the switch on.
public enum DictationPrivacy {
    public static let localOnlyKey = "dictationLocalOnly"
    /// Set by an app that links real dictation (SpeechDictation.make): only then does Settings show the switch.
    @MainActor public static var offered = false
    private final class Flag: @unchecked Sendable { let lock = NSLock(); var value = true }
    private static let support = Flag()
    /// Whether this device's recognizer works on-device (SpeechDictation.make sets it); the switch's default.
    public static var onDeviceSupported: Bool {
        get { support.lock.lock(); defer { support.lock.unlock() }; return support.value }
        set { support.lock.lock(); support.value = newValue; support.lock.unlock() }
    }

    /// The switch: what he set, else on exactly where the recognizer works on-device.
    public static func localOnly(_ defaults: UserDefaults = .standard, supportsOnDevice: Bool = onDeviceSupported) -> Bool {
        defaults.object(forKey: localOnlyKey) as? Bool ?? supportsOnDevice
    }

    /// One segment's `requiresOnDeviceRecognition`: always with the switch on (fails closed), else on-device when it can be.
    public static func requiresOnDevice(_ recognizer: OnDeviceRecognizing, localOnly: Bool) -> Bool {
        localOnly || recognizer.supportsOnDeviceRecognition
    }

    /// "Mac", "iPad", "iPhone": the words name the device he is holding.
    public static var deviceWord: String {
        #if os(macOS)
        return "Mac"
        #elseif canImport(UIKit)
        guard Thread.isMainThread else { return "device" }
        return MainActor.assumeIsolated { UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : UIDevice.current.userInterfaceIdiom == .mac ? "Mac" : "iPhone" }
        #else
        return "device"
        #endif
    }

    public static func refusedWords(device: String = deviceWord) -> String {
        "On-device dictation isn't available on this \(device). Turn on Whisper on the bridge, or allow Apple's servers in Settings."
    }

    /// nil: start as usual. A sentence: do not start; show it.
    public static func refusal(_ recognizer: OnDeviceRecognizing, localOnly: Bool, device: String = deviceWord) -> String? {
        localOnly && !recognizer.supportsOnDeviceRecognition ? refusedWords(device: device) : nil
    }
}
