import Foundation

/// The message box's size: normal (4 to 10 lines) or tall (about 60% of the panel). The choice is kept in
/// UserDefaults `aiComposerTall`.
public enum ComposerSize {
    public static let key = "aiComposerTall"
    public static let minLines = 4
    public static let maxLines = 10
    static let tallShare: CGFloat = 0.6
    static let normalListening: CGFloat = 180

    /// The fixed height of the box while listening or expanded.
    public static func height(tall: Bool, panel: CGFloat) -> CGFloat { tall ? max(200, panel * tallShare) : normalListening }

    public static func isTall(_ defaults: UserDefaults = .standard) -> Bool { defaults.bool(forKey: key) }
    public static func setTall(_ on: Bool, _ defaults: UserDefaults = .standard) { defaults.set(on, forKey: key) }
}
