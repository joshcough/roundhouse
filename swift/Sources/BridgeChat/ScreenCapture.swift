import CoreGraphics
import Foundation
#if canImport(UIKit)
import SwiftUI
import UIKit
#endif

/// A picture of the app's screen as the camera button sends it (CaptureToChat), with what the message says about it.
public struct ScreenPicture: Equatable, Sendable {
    /// A JPEG or a PNG.
    public var data: Data
    /// The window's size in points.
    public var width: Int, height: Int
    /// Something secret was on the screen and is painted over in `data`.
    public var covered: Bool
    public init(data: Data, width: Int, height: Int, covered: Bool = false) {
        self.data = data; self.width = width; self.height = height; self.covered = covered
    }
}

/// What must never be readable in a picture of the screen: a filled password field, and what a view marks itself
/// (`captureSecret()`: a pairing code). The board's rule (Utils/Draw.js, `data-secret`).
public enum CaptureCover {
    /// A text field, or a marked view, as found on the screen. `frame` in the window's points.
    public struct Found: Equatable, Sendable {
        public var frame: CGRect, secret: Bool, filled: Bool
        public init(frame: CGRect, secret: Bool, filled: Bool) { self.frame = frame; self.secret = secret; self.filled = filled }
    }
    /// The places to paint over, a little larger than they are, inside the window.
    public static func rects(_ found: [Found], in bounds: CGRect) -> [CGRect] {
        found.filter { $0.secret && $0.filled }.map { $0.frame.insetBy(dx: -2, dy: -2).intersection(bounds) }.filter { !$0.isNull && !$0.isEmpty }
    }
    /// Solid, in one colour: nothing of what was there is left.
    static func paint(_ rects: [CGRect], in c: CGContext) {
        c.setFillColor(CGColor(red: 0x24 / 255, green: 0x2C / 255, blue: 0x48 / 255, alpha: 1))
        rects.forEach { c.fill($0) }
    }
}

#if canImport(UIKit)
/// A picture of this app's own screen. The root view's subtree only: a SwiftUI sheet lives in a presented
/// controller outside it, so the narrow-layout panel is absent from the capture, and the wide layout's AI
/// column is in it. (`window()` has the sheets too.)
@MainActor
public enum ScreenCapture {
    private static var keyWindow: UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first else { return nil }
        return scene.windows.first(where: \.isKeyWindow) ?? scene.windows.first
    }

    public static func capture() -> Data? {
        guard let window = keyWindow, let view = window.rootViewController?.view, view.bounds.width > 0, view.bounds.height > 0 else { return nil }
        return jpeg(view, scale: window.traitCollection.displayScale, cover: [])
    }

    /// The whole window as the person sees it, an open sheet included (the camera button can be in one), with every secret
    /// on it painted over.
    public static func window() -> ScreenPicture? {
        guard let w = keyWindow, w.bounds.width > 0, w.bounds.height > 0 else { return nil }
        var found: [CaptureCover.Found] = []
        look(w, in: w, &found)
        let rects = CaptureCover.rects(found, in: w.bounds)
        return jpeg(w, scale: w.traitCollection.displayScale, cover: rects).map {
            ScreenPicture(data: $0, width: Int(w.bounds.width.rounded()), height: Int(w.bounds.height.rounded()), covered: !rects.isEmpty)
        }
    }

    private static func jpeg(_ view: UIView, scale: CGFloat, cover: [CGRect]) -> Data? {
        let format = UIGraphicsImageRendererFormat()
        format.scale = scale
        let renderer = UIGraphicsImageRenderer(bounds: view.bounds, format: format)
        // false: no forced layout pass while the host redraws at audio rate (true hung the web shell's camera button).
        let image = renderer.image { c in
            _ = view.drawHierarchy(in: view.bounds, afterScreenUpdates: false)
            CaptureCover.paint(cover, in: c.cgContext)
        }
        return image.jpegData(compressionQuality: 0.8)
    }

    /// Every password field and marked view on screen. A hidden branch is not on the picture.
    private static func look(_ v: UIView, in w: UIWindow, _ found: inout [CaptureCover.Found]) {
        guard !v.isHidden, v.alpha > 0.01 else { return }
        if let f = v as? UITextField { found.append(.init(frame: f.convert(f.bounds, to: w), secret: f.isSecureTextEntry, filled: !(f.text ?? "").isEmpty)) }
        else if let t = v as? UITextView { found.append(.init(frame: t.convert(t.bounds, to: w), secret: t.isSecureTextEntry, filled: !t.text.isEmpty)) }
        else if v is CaptureSecretMark.Mark { found.append(.init(frame: v.convert(v.bounds, to: w), secret: true, filled: true)) }
        v.subviews.forEach { look($0, in: w, &found) }
    }
}

/// An empty view behind something secret, as large as it is: where the picture is painted over.
struct CaptureSecretMark: UIViewRepresentable {
    final class Mark: UIView {}
    func makeUIView(context: Context) -> Mark { let m = Mark(); m.isUserInteractionEnabled = false; m.backgroundColor = .clear; return m }
    func updateUIView(_ v: Mark, context: Context) {}
}

public extension View {
    /// Never readable in a picture the camera button takes: a pairing code, a key shown in words. Password fields are
    /// covered without it.
    func captureSecret() -> some View { background(CaptureSecretMark()) }
}
#endif
