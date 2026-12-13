import Foundation

/// Which window the app shows (native shell step 2, "The native side"): the bundled web board or the app's own native
/// window. Key `boardWindow`, values `web` / `native`. The web board is shown only when this says web AND the bridge says
/// `appBoard` (D5). The default stays `native` until the step is proved (Q1; the proof launches with `-boardWindow web`,
/// which the argument domain answers). Drawn in Settings only where the host offers it (`ChatHost.offersWebBoard`).
public enum BoardChoice: String, Sendable, Equatable, CaseIterable {
    case web, native
    public static let key = "boardWindow"

    /// The setting as stored (or given as a launch argument); `fallback` when it is unset or not one of the two words.
    public static func current(_ defaults: UserDefaults = .standard, fallback: BoardChoice = .native) -> BoardChoice {
        BoardChoice(rawValue: defaults.string(forKey: key) ?? "") ?? fallback
    }
}
