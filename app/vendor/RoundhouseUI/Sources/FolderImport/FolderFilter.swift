import Foundation

/// What one app takes from a folder (plan 3.3). A file is taken by its extension (any case); a file with no extension, or
/// one in `sniffExtensions` (Kubernetes' `.txt`: a tab, not a readme), is taken only when `sniff` passes on its first
/// `headBytes` bytes (64 by default; Kubernetes needs 4,096: `<score-partwise` sits after the XML declaration and DOCTYPE).
/// Everything else is counted, never read. A `.zip` is taken when `zips` is on, and is a group of its own. A kind in
/// `maxBytes` bigger than its cap is left out with a line and never copied (Blue Moon iPad's SoundFonts).
public struct FolderFilter: Sendable {
    public var extensions: Set<String>
    public var sniffExtensions: Set<String>
    public var sniff: (@Sendable (Data) -> Bool)?
    public var zips: Bool
    /// A set library and the kinds it serves: a library in a parent folder goes with every group below it that holds one
    /// of those kinds (review change 5).
    public var libraries: [String: Set<String>]
    /// How many bytes `sniff` sees.
    public var headBytes: Int
    /// A cap per extension (lower-case): a bigger file is "too big" in the summary, never copied.
    public var maxBytes: [String: Int64]

    public static let standardHeadBytes = 64
    public static let archiveExtensions: Set<String> = ["7z", "rar", "rsn"]
    public static let standardLibraries: [String: Set<String>] = [
        "psflib": ["psf", "minipsf"],
        "psf2lib": ["psf2", "minipsf2"],
        "usflib": ["usf", "miniusf"],
    ]

    public init(extensions: Set<String>, sniffExtensions: Set<String> = [], sniff: (@Sendable (Data) -> Bool)? = nil,
                zips: Bool = false, libraries: [String: Set<String>] = FolderFilter.standardLibraries,
                headBytes: Int = FolderFilter.standardHeadBytes, maxBytes: [String: Int64] = [:]) {
        self.extensions = Set(extensions.map { $0.lowercased() })
        self.sniffExtensions = Set(sniffExtensions.map { $0.lowercased() })
        self.sniff = sniff
        self.zips = zips
        self.libraries = libraries
        self.headBytes = headBytes
        self.maxBytes = Dictionary(maxBytes.map { ($0.key.lowercased(), $0.value) }, uniquingKeysWith: min)
    }

    /// The cap for a file of this extension, if it has one.
    public func cap(forExtension ext: String) -> Int64? { maxBytes[ext.lowercased()] }

    public enum Verdict: Equatable { case take, sniff, other }

    public func verdict(forExtension ext: String) -> Verdict {
        let e = ext.lowercased()
        if e == "zip" { return zips ? .take : .other }
        if extensions.contains(e) { return .take }
        if sniff != nil && (e.isEmpty || sniffExtensions.contains(e)) { return .sniff }
        return .other
    }

    public func isLibrary(_ ext: String) -> Bool { libraries[ext.lowercased()] != nil }

    // MARK: the chip kinds Piano takes; Kubernetes and Blue Moon iPad start from it

    /// No `nsfe`: Piano's and Kubernetes' SetGrouper know an NSF only by `NESM\u{1a}`, so an NSFE would join no set and
    /// vanish (code review a93fe46 item 15). Blue Moon iPad reads NSFE (`chipKind`): its filter adds "nsfe".
    public static let chipExtensions: Set<String> = [
        "nsf", "gbs", "spc", "psf", "minipsf", "psflib", "psf2", "minipsf2", "psf2lib",
        "usf", "miniusf", "usflib", "m3u", "m3u8",
    ]

    /// The first bytes of a chip rip: NSF, GBS, SPC, PSF / PSF2 / USF (no NSFE: see `chipExtensions`).
    public static func chipHeader(_ head: Data) -> Bool {
        let b = [UInt8](head.prefix(standardHeadBytes))
        if starts(b, "NESM\u{1a}") || starts(b, "SNES-SPC700") { return true }
        if b.count >= 4, starts(b, "GBS"), b[3] == 1 { return true }
        if b.count >= 4, starts(b, "PSF"), [0x01, 0x02, 0x21].contains(b[3]) { return true }
        return false
    }

    public static func starts(_ head: Data, _ magic: String) -> Bool { starts([UInt8](head.prefix(magic.utf8.count)), magic) }

    static func starts(_ b: [UInt8], _ magic: String) -> Bool {
        let m = Array(magic.utf8)
        return b.count >= m.count && Array(b.prefix(m.count)) == m
    }

    /// Piano's filter: the chip kinds, their zips, a no-extension file by its header.
    public static let chips = FolderFilter(extensions: chipExtensions, sniff: { chipHeader($0) }, zips: true)
}
