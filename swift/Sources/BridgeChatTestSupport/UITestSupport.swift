import Foundation
#if os(iOS)
import XCTest
import UIKit
import BridgeChat

/// What a UI test seeds before the app starts. The app (BridgeChat's UITestLaunch, simulator DEBUG only) applies it before
/// any model is built: clean state first, then these. Never seed with `-key value` launch arguments: the argument domain
/// overrides reads, so a toggle the test makes would appear not to save.
public struct Seed {
    /// Written to the persistent defaults domain.
    public var defaults: [String: Any] = [:]
    /// `{ "<file key>": [ {role, text, from?} ] }`: the session key for the Ask chat, `<key>-terminal` for the Worker tab,
    /// `<key>-desk` for Front Desk rows.
    public var chat: [String: [[String: Any]]] = [:]
    /// Bridge address; nil = a dead local port, so nothing reaches the real bridge.
    public var bridge: String? = "http://127.0.0.1:9"
    /// Keep what the previous launch saved (relaunch tests).
    public var keepState = false
    /// BridgeChat's 60 numbered Ask messages ("Message 0" ... "Message 59") for the app's session key.
    public var numberedChat = false
    /// A fake input script (ear-app TestSignal.Script text); nil = no fake input.
    public var fakeInput: String?
    public var extraArguments: [String] = []
    /// Take Photo attaches a stand-in picture instead of opening the camera (the simulator has none).
    public var stubCamera = false
    /// The fake dictation engine (BridgeChat's ScriptedDictation): `{"partials": [...], "every": 0.3, "seconds": 4}`. No microphone.
    public var fakeDictation: [String: Any]?
    /// A tapped push's userInfo (`NR_PUSH_TAP`), handled at launch as a real tap would be: `["todo": 7]` opens the To-do panel on row 7.
    public var pushTap: [String: Any]?
    /// A relay address: the app starts with a stand-in relay pairing to it (`NR_SEED_PAIRING`), as a paired phone does.
    public var pairing: String?
    /// Story #323: the silent hands-free voice's script (`NR_FAKE_SPEECH`): `{"seconds": 2, "bargeIn": [1]}`.
    public var fakeSpeech: [String: Any]?
    /// A `StubAnthropic`'s address: "Connect your AI" with Anthropic reaches it instead (`NR_STUB_ANTHROPIC`).
    public var anthropic: String?
    /// The app ends, and so the test fails, at the first request that would leave this machine (`NR_LOCAL_ONLY`).
    public var localOnly = false
    /// To-do #3072: the app starts as if a hardware keyboard were connected (`NR_HARDWARE_KEYBOARD`). A UI test never asks the
    /// system: the simulator may count the Mac's own keyboard as one.
    public var hardwareKeyboard = false

    public init(defaults: [String: Any] = [:], chat: [String: [[String: Any]]] = [:], bridge: String? = "http://127.0.0.1:9",
                keepState: Bool = false, numberedChat: Bool = false, fakeInput: String? = nil, extraArguments: [String] = [],
                stubCamera: Bool = false, fakeDictation: [String: Any]? = nil) {
        self.defaults = defaults; self.chat = chat; self.bridge = bridge; self.keepState = keepState
        self.numberedChat = numberedChat; self.fakeInput = fakeInput; self.extraArguments = extraArguments
        self.stubCamera = stubCamera; self.fakeDictation = fakeDictation
    }
}

public enum UITestSupport {
    /// Launches the app wide (landscape) unless told otherwise.
    @discardableResult
    public static func launch(_ seed: Seed = Seed(), orientation: UIDeviceOrientation = .landscapeLeft) -> XCUIApplication {
        XCUIDevice.shared.orientation = orientation
        let app = XCUIApplication()
        var args = ["-uitest"] + seed.extraArguments
        if seed.keepState { args.append("-uitest-keep-state") }
        if seed.numberedChat { args.append("-uitest-seed-chat") }
        app.launchArguments = args
        var env: [String: String] = [:]
        func json(_ o: Any) -> String { String(data: try! JSONSerialization.data(withJSONObject: o), encoding: .utf8)! }
        if !seed.defaults.isEmpty { env["NR_SEED_DEFAULTS"] = json(seed.defaults) }
        if !seed.chat.isEmpty { env["NR_SEED_CHAT"] = json(seed.chat) }
        if let b = seed.bridge { env["NR_BRIDGE_URL"] = b }
        if let f = seed.fakeInput { env["NR_FAKE_INPUT"] = f }
        if seed.stubCamera { env["NR_STUB_CAMERA"] = "1" }
        if let d = seed.fakeDictation { env["NR_FAKE_DICTATION"] = json(d) }
        if let s = seed.fakeSpeech { env["NR_FAKE_SPEECH"] = json(s) }
        if let t = seed.pushTap { env["NR_PUSH_TAP"] = json(t) }
        if let r = seed.pairing { env["NR_SEED_PAIRING"] = r }
        if let a = seed.anthropic { env["NR_STUB_ANTHROPIC"] = a }
        if seed.localOnly { env["NR_LOCAL_ONLY"] = "1" }
        if seed.hardwareKeyboard { env["NR_HARDWARE_KEYBOARD"] = "1" }
        app.launchEnvironment = env
        app.launch()
        return app
    }
}

extension XCUIApplication {
    /// The element with this accessibility identifier, whatever its type.
    public func id(_ identifier: String) -> XCUIElement { descendants(matching: .any).matching(identifier: identifier).firstMatch }

    /// A lanes window (#2008; Roundhouse on a wide window): the lane's button in the header, which shows that lane (un-hidden,
    /// in the last place when there is no room). False where there are no lanes (a phone, an app's AI panel).
    @discardableResult public func showLane(_ lane: Lane) -> Bool {
        let b = id(LanesID.bar(lane))
        guard b.waitForExistence(timeout: 10), id(LanesID.lane(.chat)).exists || id(LanesID.bar(.agents)).exists else { return false }
        if (b.value as? String) != "on screen" { b.tap() }
        return id(LanesID.lane(lane)).waitForExistence(timeout: 10)
    }

    /// The lanes are drawn (a lanes window, wide).
    public var hasLanes: Bool { id(LanesID.bar(.agents)).waitForExistence(timeout: 5) }
}
#endif
