import SwiftUI

/// Blue Moon's palette (the web app's css `:root`), shared by every app (#617: "adopt that for this and all
/// of our apps. All we have here is jet black"). The tokens are the web app's, byte for byte.
///
/// `background`, `panel` and `text` are adaptive: the palette in dark mode, the system look in light mode (the apps keep
/// following the system; only `.roundhouseTheme(forceDark: true)` pins dark). `grid`, `gridSoft`, `dim`, `accent` and `gold`
/// are fixed colours that read on both.
public enum RoundhouseTheme {
    public static let backgroundHex: UInt32 = 0x0D1120
    public static let panelHex: UInt32 = 0x161C30
    public static let gridHex: UInt32 = 0x242C48
    public static let gridSoftHex: UInt32 = 0x1A2138
    public static let textHex: UInt32 = 0xC7D0E8
    public static let dimHex: UInt32 = 0x6B77A0
    public static let accentHex: UInt32 = 0x5B78E8
    public static let goldHex: UInt32 = 0xE4C36A

    /// The app's floor (the web `--bg`).
    public static let background = adaptive(dark: backgroundHex, light: .background)
    /// Cards, sheets, rows, popovers, chips (the web `--panel`).
    public static let panel = adaptive(dark: panelHex, light: .panel)
    /// Borders and dividers (the web `--grid`).
    public static let grid = adaptive(dark: gridHex, light: .grid)
    /// Quiet fills and hairlines (the web `--grid-soft`).
    public static let gridSoft = adaptive(dark: gridSoftHex, light: .gridSoft)
    /// Body text (the web `--text`).
    public static let text = adaptive(dark: textHex, light: .text)
    /// Secondary text (the web `--dim`).
    public static let dim = Color(hex: dimHex)
    /// Controls and selection (the web `--accent`).
    public static let accent = Color(hex: accentHex)
    /// The brand (the web `--gold`).
    public static let gold = Color(hex: goldHex)

    /// WCAG 2.x contrast ratio between two sRGB hex colours.
    public static func contrast(_ a: UInt32, _ b: UInt32) -> Double {
        func lum(_ h: UInt32) -> Double {
            func lin(_ v: UInt32) -> Double { let c = Double(v) / 255; return c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
            return 0.2126 * lin((h >> 16) & 0xFF) + 0.7152 * lin((h >> 8) & 0xFF) + 0.0722 * lin(h & 0xFF)
        }
        let (x, y) = (lum(a), lum(b))
        return (max(x, y) + 0.05) / (min(x, y) + 0.05)
    }

    private enum LightRole { case background, panel, grid, gridSoft, text }

    #if canImport(UIKit)
    private static func adaptive(dark: UInt32, light: LightRole) -> Color {
        Color(UIColor { trait in
            if trait.userInterfaceStyle == .dark { return UIColor(hex: dark) }
            switch light {
            case .background: return .systemBackground
            case .panel: return .secondarySystemBackground
            case .grid: return .separator
            case .gridSoft: return .tertiarySystemBackground
            case .text: return .label
            }
        })
    }
    #else
    private static func adaptive(dark: UInt32, light: LightRole) -> Color { Color(hex: dark) }
    #endif
}

extension Color {
    public init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

#if canImport(UIKit)
extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}
#endif

private struct RoundhouseThemeModifier: ViewModifier {
    let forceDark: Bool

    func body(content: Content) -> some View {
        content
            .tint(RoundhouseTheme.accent)
            .backgroundStyle(RoundhouseTheme.background)   // what `.background` (the bare ShapeStyle) resolves to: sheets, panels
            .background(RoundhouseTheme.background.ignoresSafeArea())
            .modifier(DarkPin(on: forceDark))
    }
}

private struct DarkPin: ViewModifier {
    let on: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if on { content.preferredColorScheme(.dark) } else { content }
    }
}

extension View {
    /// Apply the Blue Moon palette: the background, the accent tint, and `.background` resolving to the palette floor.
    /// Dark mode shows the palette; light mode keeps the system look unless `forceDark` pins dark.
    public func roundhouseTheme(forceDark: Bool = false) -> some View {
        modifier(RoundhouseThemeModifier(forceDark: forceDark))
    }

    /// Put on the root of a sheet's content: the sheet's own background becomes the palette floor.
    public func roundhouseSheet() -> some View {
        presentationBackground(RoundhouseTheme.background)
    }

    /// A card: panel fill, rounded.
    public func roundhousePanel(cornerRadius: CGFloat = 12) -> some View {
        background(RoundhouseTheme.panel, in: RoundedRectangle(cornerRadius: cornerRadius))
    }
}
