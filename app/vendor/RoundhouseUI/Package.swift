// swift-tools-version:5.9
// A frozen copy of the ear app's RoundhouseUI and FolderImport targets only (Sources/ is its copy).
import PackageDescription

let package = Package(
    name: "RoundhouseUI",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [.library(name: "RoundhouseUI", targets: ["RoundhouseUI"])],
    targets: [
        .target(name: "RoundhouseUI", dependencies: ["FolderImport"]),
        .target(name: "FolderImport"),
    ]
)
