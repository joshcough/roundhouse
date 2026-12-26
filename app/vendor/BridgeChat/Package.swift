// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "BridgeChat",
    platforms: [.iOS(.v17), .macOS(.v14)],
    products: [
        .library(name: "BridgeChat", targets: ["BridgeChat"]),
        // The sign-ins the apps of one team share on a device (the AI key, GitHub, the Macs). It depends on nothing, so an
        // app without a chat can link it alone.
        .library(name: "Accounts", targets: ["Accounts"]),
        // Speech-recognition dictation, kept out of BridgeChat so an app that does not link it carries no speech code.
        .library(name: "BridgeChatDictation", targets: ["BridgeChatDictation"]),
        // Test-only: StubBridge (an in-process HTTP server speaking the bridge's wire format) and AIPanelUITestCase.
        // The apps' UI test targets depend on it; the app targets never do.
        .library(name: "BridgeChatTestSupport", targets: ["BridgeChatTestSupport"]),
    ],
    targets: [
        .target(name: "Accounts"),
        .target(name: "BridgeChat", dependencies: ["Accounts"]),
        .target(name: "BridgeChatDictation", dependencies: ["BridgeChat"]),
        .target(name: "BridgeChatTestSupport", dependencies: ["BridgeChat"]),
        .testTarget(name: "AccountsTests", dependencies: ["Accounts"]),
        .testTarget(name: "BridgeChatTests", dependencies: ["BridgeChat", "BridgeChatDictation", "BridgeChatTestSupport"]),
    ]
)
