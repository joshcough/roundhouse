#if canImport(UIKit)
import SwiftUI
import UIKit
import AVFoundation

/// "Take Photo" in the attach menu (#1671): the camera's shot is attached the way a picked photo is.
@MainActor
public enum CameraShot {
    /// A UI test's stand-in for the camera (the simulator has none): `NR_STUB_CAMERA` on a -uitest launch attaches
    /// `stubPhoto()` instead of opening it. Simulator DEBUG only, like everything in UITestLaunch.
    static var stubbed: Bool { UITestLaunch.env("NR_STUB_CAMERA") != nil }

    /// Whether the menu shows the item. The host must declare NSCameraUsageDescription: iOS kills an app that opens the
    /// camera without it, so a host that has not added the key simply has no item.
    public static var offered: Bool {
        stubbed || (Bundle.main.object(forInfoDictionaryKey: "NSCameraUsageDescription") != nil
                    && UIImagePickerController.isSourceTypeAvailable(.camera))
    }

    /// Camera access was turned off in Settings: the picker would open black, so the status line says it instead.
    static var refused: Bool {
        let s = AVCaptureDevice.authorizationStatus(for: .video)
        return s == .denied || s == .restricted
    }

    /// The bytes that go through `Attachments.add` (which keeps the EXIF rotation and scales a huge shot down).
    static func data(_ image: UIImage) -> Data? { image.jpegData(compressionQuality: 0.9) }

    static func stubPhoto() -> Data {
        let size = CGSize(width: 800, height: 600)
        let image = UIGraphicsImageRenderer(size: size).image { c in
            UIColor.systemOrange.setFill(); c.fill(CGRect(origin: .zero, size: size))
            UIColor.white.setFill(); c.cgContext.fillEllipse(in: CGRect(x: 250, y: 150, width: 300, height: 300))
        }
        return image.jpegData(compressionQuality: 0.9) ?? Data()
    }
}

/// The system camera. `done` gets the shot, or nil when he cancelled.
struct CameraPicker: UIViewControllerRepresentable {
    let done: (UIImage?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(done: done) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let c = UIImagePickerController()
        c.sourceType = .camera
        c.delegate = context.coordinator
        return c
    }
    func updateUIViewController(_ c: UIImagePickerController, context: Context) {}

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (UIImage?) -> Void
        init(done: @escaping (UIImage?) -> Void) { self.done = done }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done(info[.originalImage] as? UIImage)
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}

extension View {
    /// The camera over the whole screen (it cannot live in a sheet's half height).
    public func cameraCover(isPresented: Binding<Bool>, done: @escaping (Data?) -> Void) -> some View {
        fullScreenCover(isPresented: isPresented) {
            CameraPicker { image in
                isPresented.wrappedValue = false
                if let image { done(CameraShot.data(image)) }
            }
            .ignoresSafeArea()
        }
    }
}
#endif
