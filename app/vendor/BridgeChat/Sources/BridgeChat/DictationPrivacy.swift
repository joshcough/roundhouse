import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// What a recognizer can do on its own (SFSpeechRecognizer conforms in BridgeChatDictation; tests pass a stub).
public protocol OnDeviceRecognizing {
    var supportsOnDeviceRecognition: Bool { get }
}

/// Where dictation runs (to-do #836; before it, two unrelated switches: "Dictation never leaves this device", which only
/// kept Apple's servers out, and "Use my Mac for dictation", which sent a clip to the Mac even with the first one on).
///
/// Two saved values now, drawn as one choice (`DictationSetting`): "keep on the device" (UserDefaults
/// `dictationKeepOnDevice`) and the Mac's pass (`DictationRefine.useMacKey`), which counts only while the first is off.
/// - Kept on the device: every recognition segment must run on the device and no clip goes to the Mac. A device that
///   cannot recognise speech by itself does not start dictation and the panel says why.
/// - Not kept (the default): the device writes the words when it can (a dictation that began on the device never falls
///   back to Apple's servers halfway), else Apple's servers do; and the Mac's pass runs when its own value is on.
/// The old key `dictationLocalOnly` is read once (`keepOnDevice`) and left where it is.
public enum DictationPrivacy {
    public static let keepOnDeviceKey = "dictationKeepOnDevice"
    /// The old "Dictation never leaves this device" switch: read by the migration only.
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

    /// The choice: what he set; else what his old switches did, saved once so that it never moves again; else off.
    ///
    /// The old switch never set: off. Speak then does what it did (the old default was "on" only where the device
    /// recognises speech itself, and the Mac's pass ran on top of it). Set to off: off. Set to on: on, with one exception:
    /// where the Mac's switch was showing and on, and the device recognises speech itself, the Mac was hearing every
    /// dictation whatever the words said, so it stays that way (off here, the Mac's switch on) instead of his dictation
    /// getting worse without a word. A device that cannot recognise speech itself keeps refusing, as he asked.
    public static func keepOnDevice(_ defaults: UserDefaults = .standard, supportsOnDevice: Bool = onDeviceSupported) -> Bool {
        if let v = defaults.object(forKey: keepOnDeviceKey) as? Bool { return v }
        guard let old = defaults.object(forKey: localOnlyKey) as? Bool else { return false }
        // the Mac's switch as it was then: on unless turned off
        let macInUse = supportsOnDevice && defaults.bool(forKey: DictationRefine.offeredKey) && (defaults.object(forKey: DictationRefine.useMacKey) as? Bool ?? true)
        let keep = old && !macInUse
        defaults.set(keep, forKey: keepOnDeviceKey)
        return keep
    }

    public static func setKeepOnDevice(_ on: Bool, _ defaults: UserDefaults = .standard) { defaults.set(on, forKey: keepOnDeviceKey) }

    /// What one bridge profile keeps of dictation (story #240, narrowed by to-do #1273): only what that bridge said about
    /// the add-on, a cached capability. The choice itself (`keepOnDeviceKey`, `DictationRefine.useMacKey`) is device-wide:
    /// set once, it holds on every bridge; a bridge without the add-on only hides the Mac's option (`DictationSetting.rows`)
    /// and keeps the clip home (`DictationRefine.macRuns`), and the choice is still there on a bridge that has it.
    /// BridgeProfiles keeps a copy in each profile and puts the live one's here on a switch.
    public static let profileKeys = [DictationRefine.offeredKey]
    /// The device-wide choice, which profiles held before to-do #1273 (`BridgeProfiles` moves it out once).
    public static let deviceKeys = [keepOnDeviceKey, DictationRefine.useMacKey]
    /// The live values of `profileKeys` (a key never set is left out).
    public static func profileValues(_ defaults: UserDefaults = .standard) -> [String: Bool] {
        var out: [String: Bool] = [:]
        for k in profileKeys { if let v = defaults.object(forKey: k) as? Bool { out[k] = v } }
        return out
    }
    /// A profile's values made live; a key it has not got is cleared (a new bridge has not been asked yet). The
    /// device-wide choice is never touched.
    public static func adoptProfileValues(_ values: [String: Bool]?, _ defaults: UserDefaults = .standard) {
        for k in profileKeys { if let v = values?[k] { defaults.set(v, forKey: k) } else { defaults.removeObject(forKey: k) } }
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
        "This \(device) can't recognise speech by itself. To dictate, pick Apple's servers under Dictation in Settings."
    }

    /// nil: start as usual. A sentence: do not start; show it.
    public static func refusal(_ recognizer: OnDeviceRecognizing, keepOnDevice: Bool, device: String = deviceWord) -> String? {
        keepOnDevice && !recognizer.supportsOnDeviceRecognition ? refusedWords(device: device) : nil
    }
}

/// Settings' Dictation section, in every app (BridgeSettingsView) and in the board (the app's prefs): one builder, so
/// the two never say different things (to-do #836).
///
/// Story #240: the Mac's option is shown only once the live bridge said it has the Dictation add-on (`offeredKey` true;
/// Settings asks each time it opens), and on a device that recognises speech itself "This iPad only" is picked until
/// he picks the Mac.
///
/// It is one choice, "Where your voice goes when you tap Speak", not switches. A first version had a switch with a second
/// one under it; a reviewer new to the screen found that the first switch often changed nothing (a device that recognises
/// speech itself sends nothing anywhere once the Mac is off) and that the second worked only with the first off. So the
/// rows are the outcomes that really differ, and he picks one:
/// - a device that recognises speech itself: "This iPad only" or "This iPad, then your Mac";
/// - one that cannot: "Apple's servers" or "Apple's servers, then your Mac" ("This iPad only" is listed there only while it
///   is his saved choice, with the reason Speak will not start);
/// - on a Mac (#723: the Mac's pass never runs there) the Mac rows are left out; one outcome left is a line, not a choice.
public struct DictationSetting: Equatable, Sendable {
    public enum Kind: String, Sendable { case note, choice }
    public static let headKey = "dictationWhere", deviceKey = "dictationWhere.device", macKey = "dictationWhere.mac", appleKey = "dictationWhere.apple"
    public let key: String
    /// `.note`: a line of words. `.choice`: one of the options, of which exactly one is `on`.
    public let kind: Kind
    public let label: String
    /// One line: what happens with this option.
    public let help: String
    public let on: Bool
    /// The option cannot do what its label says right now (its line says "not working" and why): drawn in the
    /// warning colour while it is the picked one.
    public let warn: Bool

    public init(key: String, kind: Kind, label: String, help: String, on: Bool, warn: Bool = false) {
        self.key = key; self.kind = kind; self.label = label; self.help = help; self.on = on; self.warn = warn
    }

    public static func rows(_ defaults: UserDefaults = .standard, speech: Bool, supportsOnDevice: Bool = DictationPrivacy.onDeviceSupported,
                            device: String = DictationPrivacy.deviceWord, onMac: Bool = DictationRefine.runsOnMac) -> [DictationSetting] {
        guard speech else { return [] }
        let keep = DictationPrivacy.keepOnDevice(defaults, supportsOnDevice: supportsOnDevice)
        // the Mac's option: only on a phone or iPad whose bridge said it has the add-on (not asked yet: not shown)
        let offersMac = !onMac && DictationRefine.offered(defaults) == true
        let mac = !keep && offersMac && DictationRefine.useMac(defaults, supportsOnDevice: supportsOnDevice)
        let question = "Where your voice goes when you tap Speak"
        var out: [DictationSetting] = []
        func choice(_ key: String, _ label: String, _ help: String, on: Bool, warn: Bool = false) {
            out.append(.init(key: key, kind: .choice, label: label, help: help, on: on, warn: warn))
        }
        if supportsOnDevice {
            choice(deviceKey, "This \(device) only", "This \(device) writes the words, and nothing leaves it.", on: !mac)
            if offersMac {
                choice(macKey, "This \(device), then your Mac",
                       "This \(device) writes the words. When you finish speaking, the recording goes to your own Mac, and the Mac's more accurate words replace them.",
                       on: mac)
            }
        } else {
            if keep {
                choice(deviceKey, "This \(device) only", "Not working: Speak will not start. Pick another option below to use Speak.", on: true, warn: true)
            }
            choice(appleKey, "Apple's servers", "Your voice is sent to Apple, which writes the words.", on: !keep && !mac)
            if offersMac {
                choice(macKey, "Apple's servers, then your Mac",
                       "Your voice is sent to Apple, which writes the words. When you finish speaking, the recording also goes to your own Mac, and the Mac's more accurate words replace them.",
                       on: mac)
            }
        }
        let cannot = supportsOnDevice ? "" : " This \(device) can't recognise speech by itself."
        // one outcome left: said as what happens on Speak ("When you tap Speak, this iPad writes the words, …")
        if out.count == 1 { return [.init(key: headKey, kind: .note, label: "When you tap Speak, " + out[0].help.prefix(1).lowercased() + out[0].help.dropFirst() + cannot, help: "", on: false)] }
        return [.init(key: headKey, kind: .note, label: question + "." + cannot, help: "", on: false)] + out
    }

    /// He picked an option. (A switch-off, `on` false, is not a pick: an option is left by picking another.)
    public static func set(_ key: String, _ on: Bool, _ defaults: UserDefaults = .standard) {
        guard on else { return }
        switch key {
        case deviceKey: DictationPrivacy.setKeepOnDevice(true, defaults)
        case macKey: DictationPrivacy.setKeepOnDevice(false, defaults); defaults.set(true, forKey: DictationRefine.useMacKey)
        case appleKey: DictationPrivacy.setKeepOnDevice(false, defaults); defaults.set(false, forKey: DictationRefine.useMacKey)
        default: break
        }
    }
}
