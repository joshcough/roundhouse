#if canImport(UIKit)
import UIKit

/// A picture of this app's own screen. The root view's subtree only: a SwiftUI sheet lives in a presented
/// controller outside it, so the narrow-layout panel is absent from the capture, and the wide layout's AI
/// column is in it.
@MainActor
public enum ScreenCapture {
    public static func capture() -> Data? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        guard let scene = scenes.first(where: { $0.activationState == .foregroundActive }) ?? scenes.first,
              let window = scene.windows.first(where: \.isKeyWindow) ?? scene.windows.first,
              let view = window.rootViewController?.view, view.bounds.width > 0, view.bounds.height > 0
        else { return nil }
        let format = UIGraphicsImageRendererFormat()
        format.scale = window.traitCollection.displayScale
        let renderer = UIGraphicsImageRenderer(bounds: view.bounds, format: format)
        // false: no forced layout pass while the host redraws at audio rate (true hung the web shell's camera button).
        let image = renderer.image { _ in _ = view.drawHierarchy(in: view.bounds, afterScreenUpdates: false) }
        return image.jpegData(compressionQuality: 0.8)
    }
}
#endif
