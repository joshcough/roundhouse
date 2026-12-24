import Foundation

/// Story #512, phase 1 (docs/plans/2026-12-24-screenshot-to-chat.md): he pressed the device's own screenshot buttons in
/// an app that shows the bundled board. The app takes its own picture of that screen (ScreenCapture) and hands it to the
/// page, which puts it in Chat's tray; nothing is sent, and the app keeps no copy.
public enum PageScreenshot {
    /// Only while the app is in front and nothing native lies over the page: a native sheet (the pairing camera, Allow /
    /// Deny, a picker) is not in ScreenCapture's picture, so the picture would show another screen than the one he saw.
    public static func takes(inFront: Bool, covered: Bool) -> Bool { inFront && !covered }

    /// The script that hands the page the picture: an `nr-native` event {kind: "screenshot", mime, base64}
    /// (Bridge.NativeHelpers.decodeScreenshotEvent). The page adds the place it shows, and leaves the picture out when a
    /// pairing code or a token is on screen. nil for anything but a JPEG or a PNG.
    public static func script(_ d: Data) -> String? {
        let mime: String
        if d.starts(with: [0xFF, 0xD8]) { mime = "image/jpeg" } else if d.starts(with: [0x89, 0x50, 0x4E, 0x47]) { mime = "image/png" } else { return nil }
        // both values are ours or base64: nothing in them can end the string
        return "window.dispatchEvent(new CustomEvent(\"nr-native\", {detail: {\"kind\":\"screenshot\",\"mime\":\"\(mime)\",\"base64\":\"\(d.base64EncodedString())\"}}));"
    }
}
