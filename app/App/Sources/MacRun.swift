import Accounts
import Foundation
import UIKit
import BridgeChat

/// Roundhouse on the Mac as "Designed for iPad" (#1861): the same iOS app, run by macOS. What differs there.
@MainActor
enum MacRun {
    nonisolated static var onMac: Bool { ProcessInfo.processInfo.isiOSAppOnMac }

    /// The bridge on this same Mac, straight to its port: no Tailscale needed (the phone and iPad use the tailnet name).
    nonisolated static let localBridge = "http://127.0.0.1:8787"

    /// Return sends and Shift-Return types a newline, as in Messages and Slack on the Mac. Off on the iPad and iPhone, where
    /// Return in the box has always been a newline. UserDefaults `returnSends` overrides it either way (the UI test turns it on).
    static var returnSends: Bool { UserDefaults.standard.object(forKey: "returnSends") as? Bool ?? onMac }

    /// The smallest window that still shows the header, a few messages and the input bar without clipping.
    static let minimumWindow = CGSize(width: 480, height: 560)

    static func limitWindow() {
        guard onMac else { return }
        for case let scene as UIWindowScene in UIApplication.shared.connectedScenes {
            scene.sizeRestrictions?.minimumSize = minimumWindow
        }
    }

    #if DEBUG
    /// Proof pictures on the Mac without Screen Recording permission (a session's shell has none, and macOS keeps the app's
    /// container from it too): `notifyutil -p com.joshcough.nightroll.chat.shot` posts the whole window (sheets and panels
    /// included, no title bar) to the bridge the app is set to (POST /v1/shot), which keeps it in <state dir>/shots.
    /// DEBUG builds on a Mac only.
    static func listenForShots() {
        guard onMac else { return }
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, _, _, _ in
            Task { @MainActor in await MacRun.postShot() }
        }, "com.joshcough.nightroll.chat.shot" as CFString, nil, .deliverImmediately)
    }

    private static func postShot() async {
        let base = BridgeConfig.fromDefaults(sessionKey: ChatAppHost.sessionKey, defaultURL: localBridge).baseURL
        guard let data = await MacShellPage.current?.snapshotJPEG() ?? windowShot() else { return }
        var req = URLRequest(url: base.appendingPathComponent("v1/shot"))
        req.httpMethod = "POST"
        req.setValue("image/jpeg", forHTTPHeaderField: "Content-Type")
        _ = try? await PrivateWeb.session.upload(for: req, from: data)
    }

    /// The key window as drawn, presented sheets included (ScreenCapture draws the root view only).
    private static func windowShot() -> Data? {
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard let window = windows.first(where: \.isKeyWindow) ?? windows.first, window.bounds.width > 0 else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = window.traitCollection.displayScale
        return UIGraphicsImageRenderer(bounds: window.bounds, format: format).image { _ in
            _ = window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
        }.jpegData(compressionQuality: 0.85)
    }
    #endif
}
