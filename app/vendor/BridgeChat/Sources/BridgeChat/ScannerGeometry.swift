import Foundation

/// The QR scanner's preview rotation (PhoneApprovalsView's QRScanner), kept free of UIKit so `swift test` checks it on
/// the Mac. The camera's sensor is landscape; without a rotation the preview showed sideways on the iPad, and its
/// aspect-fill crop of a sideways picture looked zoomed far in (to-do #302).
public enum ScannerGeometry {
    /// UIInterfaceOrientation, by name (UIKit's own type is not available to the Mac tests).
    public enum Orientation: Equatable { case portrait, portraitUpsideDown, landscapeLeft, landscapeRight, unknown }

    /// The back camera's preview rotation, in degrees, for an interface orientation. landscapeRight (the Home button,
    /// or the iPad's camera edge, on the left as he holds it) is the sensor's own way up: 0.
    public static func backCameraAngle(_ o: Orientation) -> Double {
        switch o {
        case .portrait, .unknown: return 90
        case .landscapeRight: return 0
        case .portraitUpsideDown: return 270
        case .landscapeLeft: return 180
        }
    }

    /// The angle to use: AVCaptureDevice.RotationCoordinator's horizon-level preview angle when it gives a right angle
    /// (it knows the camera's mounting, e.g. an iPad's landscape front camera), else the interface orientation's.
    public static func previewAngle(coordinator: Double?, orientation: Orientation) -> Double {
        if let a = coordinator, a.isFinite {
            let n = (a.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
            if n.truncatingRemainder(dividingBy: 90) == 0 { return n }
        }
        return backCameraAngle(orientation)
    }
}
