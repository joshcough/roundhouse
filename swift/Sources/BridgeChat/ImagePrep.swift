import Foundation
import ImageIO
import UniformTypeIdentifiers

/// Picture prep before upload: HEIC always becomes JPEG, a huge picture is scaled down, a small PNG/JPEG
/// keeps its original bytes (web/attach.js aiPrepImage).
public enum ImagePrep {
    public static let maxSide = 2752
    public static let keepBytes = 2 * 1024 * 1024

    public struct Failure: Error, Sendable { public var words = "couldn't read that picture" }

    public nonisolated static func prepare(_ data: Data) throws -> (data: Data, mime: String) {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil), CGImageSourceGetCount(src) > 0 else {
            throw Failure()
        }
        let type = (CGImageSourceGetType(src) as String?) ?? ""
        let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
        let w = (props?[kCGImagePropertyPixelWidth] as? Int) ?? 0
        let h = (props?[kCGImagePropertyPixelHeight] as? Int) ?? 0
        let longest = max(w, h)
        guard longest > 0 else { throw Failure() }
        let isPNG = type == UTType.png.identifier, isJPEG = type == UTType.jpeg.identifier
        if (isPNG || isJPEG) && data.count <= keepBytes && longest <= maxSide {
            return (data, isPNG ? "image/png" : "image/jpeg")
        }
        guard let jpeg = jpeg(src, maxPixel: min(longest, maxSide), quality: 0.85) else { throw Failure() }
        return (jpeg, "image/jpeg")
    }

    /// A small JPEG for the chip.
    public nonisolated static func thumbnail(_ data: Data, side: Int = 160) -> Data? {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil) else { return nil }
        return jpeg(src, maxPixel: side, quality: 0.7)
    }

    private nonisolated static func jpeg(_ src: CGImageSource, maxPixel: Int, quality: Double) -> Data? {
        let opts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,      // EXIF rotation
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
        ]
        guard let img = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(dest, img, [kCGImageDestinationLossyCompressionQuality: quality] as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return out as Data
    }
}
