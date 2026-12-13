import Foundation

/// Accessibility identifiers for RoundhouseUI's controls (format `area.element[.key]`). UI tests find controls by
/// these, never by visible text. A chip's id defaults to `chip.<title lowercased>`; the apps pass their own.
public enum RoundhouseUIID {
    public static func chip(_ title: String) -> String { "chip.\(title.lowercased())" }
    public static func row(_ id: String, _ key: String) -> String { "\(id).row.\(key)" }
    public static func group(_ id: String, _ key: String) -> String { "\(id).group.\(key)" }
    public static func back(_ id: String) -> String { "\(id).back" }
    public static func list(_ id: String) -> String { "\(id).list" }
    public static func moreBelow(_ id: String) -> String { "\(id).moreBelow" }
    public static func moreAbove(_ id: String) -> String { "\(id).moreAbove" }
    public static let sidePanelHandle = "aipanel.handle"
    /// BrandRow's brand (label "Blue Moon <App>", value: the install tag, or "mascot only").
    public static let brand = "brand.header"
    /// FolderImportSheet: the status line ("Looking in…", "Importing 3 of 40 · …"), the bar, Stop, the summary line,
    /// Show details, Done.
    public static let folderImportStatus = "folderimport.status"
    public static let folderImportBar = "folderimport.bar"
    public static let folderImportStop = "folderimport.stop"
    public static let folderImportSummary = "folderimport.summary"
    public static let folderImportDetails = "folderimport.details"
    public static let folderImportDone = "folderimport.done"
    /// ImportFolderSettings: the size line, Show in Files, Empty Imported…, its Delete.
    public static let inboxSize = "inbox.size"
    public static let inboxShow = "inbox.show"
    public static let inboxEmpty = "inbox.empty"
    public static let inboxEmptyConfirm = "inbox.empty.confirm"
    public static let inboxEmptyCancel = "inbox.empty.cancel"
}
