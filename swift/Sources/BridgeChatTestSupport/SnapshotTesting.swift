#if os(iOS)
import XCTest
import UIKit

/// Screenshot comparison for the few tests where layout IS the feature (the header stays on one line at both widths).
/// Everything else is behaviour through identifiers; never compare pixels for that.
///
/// Baselines live beside the test file: `Baselines/iPad-Pro-13-inch-M4/iOS-<major.minor>/<name>.png`. The runner's
/// simulator is made from the M4 device type (the user's iPad); a different runtime has its own folder, so a runtime upgrade
/// skips (never fails) until its baselines are recorded. `NR_RECORD_SNAPSHOTS=1 tools/test.sh ...` (re)records them.
/// A missing baseline is recorded and the test is skipped, so the first run only produces images to look at.
public enum SnapshotTesting {
    struct Shot { let image: UIImage; var pngRepresentation: Data { image.pngData() ?? Data() } }

    /// At most this share of pixels may differ by more than `channelTolerance` per channel.
    static let pixelShare = 0.005
    static let channelTolerance = 8

    public static func assertMatches(_ element: XCUIElement, named name: String, in test: XCTestCase,
                                     file: StaticString = #filePath, line: UInt = #line) throws {
        guard element.waitForExistence(timeout: 10) else { return XCTFail("\(name): the element is not on screen", file: file, line: line) }
        Thread.sleep(forTimeInterval: 1)   // idle: animations and the first layout pass are done
        // Crop the screen capture (made upright) to the element's frame: an element's own screenshot came back rotated.
        let window = XCUIApplication().windows.firstMatch
        let raw = XCUIScreen.main.screenshot().image
        let full = upright(raw)
        let scale = full.size.width * full.scale / max(window.frame.width, 1)
        let f = element.frame
        let rect = CGRect(x: f.minX * scale, y: f.minY * scale, width: f.width * scale, height: f.height * scale).integral
        guard let cg = full.cgImage?.cropping(to: rect) else { return XCTFail("\(name): cannot crop to the element", file: file, line: line) }
        let shot = Shot(image: UIImage(cgImage: cg, scale: 1, orientation: .up))
        let version = UIDevice.current.systemVersion.split(separator: ".").prefix(2).joined(separator: ".")
        let dir = URL(fileURLWithPath: "\(file)").deletingLastPathComponent()
            .appendingPathComponent("Baselines/iPad-Pro-13-inch-M4/iOS-\(version)", isDirectory: true)
        let baselineURL = dir.appendingPathComponent("\(name).png")
        let record = ProcessInfo.processInfo.environment["NR_RECORD_SNAPSHOTS"] == "1"
        if record || !FileManager.default.fileExists(atPath: baselineURL.path) {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            try shot.pngRepresentation.write(to: baselineURL)
            attach(shot.image, "recorded \(name)", to: test)
            if record { return }
            throw XCTSkip("\(name): no baseline for iOS \(version); recorded \(baselineURL.path)")
        }
        guard let baseline = UIImage(contentsOfFile: baselineURL.path) else { return XCTFail("\(name): unreadable baseline", file: file, line: line) }
        let (share, diff) = compare(shot.image, baseline)
        if share == nil || share! > pixelShare {
            attach(shot.image, "actual \(name)", to: test)
            attach(baseline, "baseline \(name)", to: test)
            if let diff { attach(diff, "diff \(name)", to: test) }
            XCTFail(share == nil ? "\(name): the size changed (\(shot.image.size) vs baseline \(baseline.size))"
                                 : "\(name): \(String(format: "%.2f", share! * 100))% of pixels differ (limit \(pixelShare * 100)%)", file: file, line: line)
        }
    }

    /// A UIImage carries an orientation flag over its pixels (the simulator's capture is stored in the device's native
    /// orientation): drawing it through a renderer gives upright pixels at 1 px per pixel, whatever the flag was.
    static func upright(_ raw: UIImage) -> UIImage {
        let f = UIGraphicsImageRendererFormat()
        f.scale = raw.scale
        return UIGraphicsImageRenderer(size: raw.size, format: f).image { _ in raw.draw(at: .zero) }
    }

    private static func attach(_ image: UIImage, _ name: String, to test: XCTestCase) {
        let a = XCTAttachment(image: image)
        a.name = name
        a.lifetime = .keepAlways
        test.add(a)
    }

    /// The share of pixels that differ by more than the tolerance (nil when the sizes differ), and a diff image.
    static func compare(_ a: UIImage, _ b: UIImage) -> (Double?, UIImage?) {
        guard let ca = a.cgImage, let cb = b.cgImage, ca.width == cb.width, ca.height == cb.height else { return (nil, nil) }
        let w = ca.width, h = ca.height
        func bytes(_ i: CGImage) -> [UInt8] {
            var d = [UInt8](repeating: 0, count: w * h * 4)
            let ctx = CGContext(data: &d, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                                space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            ctx.draw(i, in: CGRect(x: 0, y: 0, width: w, height: h))
            return d
        }
        let pa = bytes(ca), pb = bytes(cb)
        var out = [UInt8](repeating: 255, count: w * h * 4)
        var differing = 0
        for p in 0..<(w * h) {
            var bad = false
            for c in 0..<3 where abs(Int(pa[p * 4 + c]) - Int(pb[p * 4 + c])) > channelTolerance { bad = true }
            if bad { differing += 1; out[p * 4] = 255; out[p * 4 + 1] = 0; out[p * 4 + 2] = 0 }
            else { let g = pa[p * 4] / 2 + 100; out[p * 4] = g; out[p * 4 + 1] = g; out[p * 4 + 2] = g }
        }
        let share = Double(differing) / Double(w * h)
        let ctx = CGContext(data: &out, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)
        return (share, ctx?.makeImage().map { UIImage(cgImage: $0) })
    }
}
#endif
