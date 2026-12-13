import Foundation
import SwiftUI

/// Every Blue Moon app's header brand (#1849, "consistent about the header of all our apps"), in Kubernetes' look (#601):
/// the app's own mascot at 32 pt, then "NIGHT // ROLL  <APP>" in gold monospace at 17 pt with the slashes dimmed, then the
/// install's tag ("DEV", "LAB") in a dim capsule; the store app shows no tag. It sits inline at the start of the app's button
/// row. `wordmark: false` is the mascot alone, for a row with no room: callers put both rows in a `ViewThatFits`, or use
/// `BrandRow`, which does. The web twin is the web app's `.brand` (css/app.css) at the same sizes.
public struct BrandBar: View {
    let app: String
    let mascot: String
    let tag: String?
    let wordmark: Bool

    /// `app` e.g. "TUNER"; `mascot` is the image-set name in the app's asset catalog; `tag` is `BrandBar.installTag` unless
    /// the app tells its installs apart another way (Kubernetes: compile conditions).
    public init(app: String, mascot: String = "Mascot", tag: String? = BrandBar.installTag, wordmark: Bool = true) {
        self.app = app
        self.mascot = mascot
        self.tag = tag
        self.wordmark = wordmark
    }

    /// "DEV" for a `.dev` bundle id (the apps' tools/build-ipad.sh direct installs), "LAB" for `.lab`, nothing otherwise.
    public static var installTag: String? { tag(forBundleID: Bundle.main.bundleIdentifier ?? "") }

    public static func tag(forBundleID id: String) -> String? {
        if id.hasSuffix(".dev") { return "DEV" }
        if id.hasSuffix(".lab") { return "LAB" }
        return nil
    }

    public static let mascotSize: CGFloat = 32
    public static let wordmarkSize: CGFloat = 17

    public var body: some View {
        HStack(spacing: 8) {
            Image(mascot).resizable().interpolation(.none).frame(width: Self.mascotSize, height: Self.mascotSize)
            if wordmark {
                (Text("NIGHT ").foregroundColor(RoundhouseTheme.gold) + Text("//").foregroundColor(RoundhouseTheme.dim)
                 + Text(" ROLL").foregroundColor(RoundhouseTheme.gold) + Text("  \(app)").foregroundColor(.primary))
                    .font(.system(size: Self.wordmarkSize, weight: .semibold, design: .monospaced))
                    .tracking(2)
                    .lineLimit(1).fixedSize()
                if let tag {
                    Text(tag)
                        .font(.system(size: 11, weight: .semibold, design: .monospaced)).tracking(1)
                        .foregroundStyle(RoundhouseTheme.dim)
                        .padding(.horizontal, 7).padding(.vertical, 2)
                        .background(Capsule().fill(RoundhouseTheme.dim.opacity(0.18)))
                        .lineLimit(1).fixedSize()
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Roundhouse \(app.capitalized)")
        .accessibilityValue(wordmark ? (tag ?? "") : "mascot only")
    }
}

/// A header row that starts with `BrandBar`: the full wordmark when the row fits, the mascot alone when it does not. `content`
/// is built twice (once per candidate), so keep its state in the caller, not inside `content`.
public struct BrandRow<Content: View>: View {
    let app: String
    let mascot: String
    let tag: String?
    let spacing: CGFloat
    let brandID: String
    let content: () -> Content

    /// `brandID` is the brand's accessibility identifier, for the app's header UI test.
    public init(app: String, mascot: String = "Mascot", tag: String? = BrandBar.installTag, spacing: CGFloat = 12,
                brandID: String = RoundhouseUIID.brand, @ViewBuilder content: @escaping () -> Content) {
        self.app = app
        self.mascot = mascot
        self.tag = tag
        self.spacing = spacing
        self.brandID = brandID
        self.content = content
    }

    public var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: spacing) { brand(true); content() }
            HStack(spacing: spacing) { brand(false); content() }
        }
    }

    private func brand(_ wordmark: Bool) -> some View {
        BrandBar(app: app, mascot: mascot, tag: tag, wordmark: wordmark).accessibilityIdentifier(brandID)
    }
}
