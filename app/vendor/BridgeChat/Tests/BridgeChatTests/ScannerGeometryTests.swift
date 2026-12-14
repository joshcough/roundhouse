import XCTest
@testable import BridgeChat

/// The QR scanner's preview rotation (to-do #302: the iPad's preview was sideways and looked zoomed far in).
final class ScannerGeometryTests: XCTestCase {
    func testBackCameraAngleForEachInterfaceOrientation() {
        XCTAssertEqual(ScannerGeometry.backCameraAngle(.portrait), 90)
        XCTAssertEqual(ScannerGeometry.backCameraAngle(.landscapeRight), 0, "the sensor's own way up")
        XCTAssertEqual(ScannerGeometry.backCameraAngle(.portraitUpsideDown), 270)
        XCTAssertEqual(ScannerGeometry.backCameraAngle(.landscapeLeft), 180)
        XCTAssertEqual(ScannerGeometry.backCameraAngle(.unknown), 90, "unknown reads as portrait")
    }

    func testCoordinatorAngleWinsWhenItIsARightAngle() {
        XCTAssertEqual(ScannerGeometry.previewAngle(coordinator: 0, orientation: .portrait), 0)
        XCTAssertEqual(ScannerGeometry.previewAngle(coordinator: 270, orientation: .portrait), 270)
        XCTAssertEqual(ScannerGeometry.previewAngle(coordinator: 450, orientation: .portrait), 90, "normalised into 0..<360")
        XCTAssertEqual(ScannerGeometry.previewAngle(coordinator: -90, orientation: .portrait), 270)
    }

    func testInterfaceOrientationWhenTheCoordinatorHasNoUsableAngle() {
        XCTAssertEqual(ScannerGeometry.previewAngle(coordinator: nil, orientation: .landscapeLeft), 180)
        XCTAssertEqual(ScannerGeometry.previewAngle(coordinator: 45, orientation: .landscapeRight), 0)
        XCTAssertEqual(ScannerGeometry.previewAngle(coordinator: .nan, orientation: .portraitUpsideDown), 270)
    }
}
