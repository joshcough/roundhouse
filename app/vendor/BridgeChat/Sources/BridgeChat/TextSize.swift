import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// The chat's Text size (#1759, "I have a lot of trouble reading it"): five steps on top of the device's own text size,
/// kept per device in UserDefaults `bridgeChatTextSize`. Default is the device's size, so with the iPad at its standard size
/// Default is the old look. An app opts in with `TextSize.enable()` (Settings then shows the picker) and
/// `.bridgeChatTextSize()` at its root.
public enum TextSize: Int, CaseIterable, Identifiable, Sendable {
    case small = -1, standard = 0, large = 2, extraLarge = 4, huge = 6

    public static let key = "bridgeChatTextSize"
    @MainActor public private(set) static var enabled = false
    /// Call in the App's `init()`: BridgeSettingsView shows the picker only in an app that applies it.
    @MainActor public static func enable() { enabled = true }

    public var id: Int { rawValue }
    public var words: String {
        switch self {
        case .small: "Small"
        case .standard: "Default"
        case .large: "Large"
        case .extraLarge: "Extra Large"
        case .huge: "Huge"
        }
    }

    public static func current(_ defaults: UserDefaults = .standard) -> TextSize {
        TextSize(rawValue: defaults.integer(forKey: key)) ?? .standard
    }
    public static func set(_ size: TextSize, _ defaults: UserDefaults = .standard) { defaults.set(size.rawValue, forKey: key) }

    /// The device's size moved by this step, held inside the system's range.
    public func applied(to device: DynamicTypeSize) -> DynamicTypeSize {
        let all = DynamicTypeSize.allCases
        let i = all.firstIndex(of: device) ?? all.firstIndex(of: .large)!
        return all[min(max(i + rawValue, 0), all.count - 1)]
    }

    /// Body text's point size at each system size (Apple's Dynamic Type table); 17 at .large.
    static func bodyPoints(_ s: DynamicTypeSize) -> CGFloat {
        switch s {
        case .xSmall: 14
        case .small: 15
        case .medium: 16
        case .large: 17
        case .xLarge: 19
        case .xxLarge: 21
        case .xxxLarge: 23
        case .accessibility1: 28
        case .accessibility2: 33
        case .accessibility3: 40
        case .accessibility4: 47
        case .accessibility5: 53
        @unknown default: 17
        }
    }

    /// A fixed point size scaled the way body text scales: unchanged at .large.
    public static func scaled(_ size: CGFloat, for s: DynamicTypeSize) -> CGFloat {
        (size * bodyPoints(s) / 17).rounded()
    }

    /// The device's own text size (UIKit's preferred category), never the environment: a step applied twice must not move twice.
    @MainActor static func device(fallback: DynamicTypeSize) -> DynamicTypeSize {
        #if canImport(UIKit)
        DynamicTypeSize(UIApplication.shared.preferredContentSizeCategory) ?? fallback
        #else
        fallback
        #endif
    }
}

/// The Agents panel's own text size (#1773, "I want the agents one to be smaller"): the same five steps, or Same as chat
/// (the default, stored as `same`), kept per device in UserDefaults `bridgeChatAgentsTextSize`. Shown in Settings beside Text
/// size, so only in an app that called `TextSize.enable()`.
public enum AgentsTextSize {
    public static let key = "bridgeChatAgentsTextSize"
    /// Same as chat. Not a TextSize raw value, so `TextSize(rawValue:)` reads it as nil.
    public static let same = 100

    /// Nil = Same as chat.
    public static func current(_ defaults: UserDefaults = .standard) -> TextSize? {
        defaults.object(forKey: key) == nil ? nil : TextSize(rawValue: defaults.integer(forKey: key))
    }
    public static func set(_ size: TextSize?, _ defaults: UserDefaults = .standard) { defaults.set(size?.rawValue ?? same, forKey: key) }

    /// What the panel draws at: its own step on the device's size, else the chat's step on it.
    public static func resolve(step: Int, chatStep: Int, device: DynamicTypeSize) -> DynamicTypeSize {
        (TextSize(rawValue: step) ?? TextSize(rawValue: chatStep) ?? .standard).applied(to: device)
    }
}

/// The Agents panel's text size, for both the column and the phone's sheet (a sheet does not inherit the root's).
struct AgentsTextSizeRoot: ViewModifier {
    @Environment(\.dynamicTypeSize) private var env
    @AppStorage(TextSize.key) private var chatStep = TextSize.standard.rawValue
    @AppStorage(AgentsTextSize.key) private var step = AgentsTextSize.same
    func body(content: Content) -> some View {
        content.dynamicTypeSize(AgentsTextSize.resolve(step: step, chatStep: chatStep, device: TextSize.device(fallback: env)))
    }
}

/// `.font(.system(size:))` that grows with Dynamic Type (and so with the Text size setting): BridgeChat's fixed sizes go
/// through this, so a bigger setting reaches every bubble, button and header, not only the text-style fonts.
struct ScaledSystemFont: ViewModifier {
    @Environment(\.dynamicTypeSize) private var dts
    let size: CGFloat
    let weight: Font.Weight
    let design: Font.Design
    func body(content: Content) -> some View {
        content.font(.system(size: TextSize.scaled(size, for: dts), weight: weight, design: design))
    }
}

/// Applies the Text size step to the device's own size. Sheets do not inherit a root `.dynamicTypeSize` (the iPhone Agents
/// panel and Settings stayed at the device size), so BridgeChat's sheets apply it again. The step always starts from the
/// device's real size (UIKit's preferred category), never from the environment, so applying it twice never moves it twice.
struct TextSizeRoot: ViewModifier {
    @Environment(\.dynamicTypeSize) private var env
    @AppStorage(TextSize.key) private var step = TextSize.standard.rawValue
    func body(content: Content) -> some View {
        content.dynamicTypeSize((TextSize(rawValue: step) ?? .standard).applied(to: TextSize.device(fallback: env)))
    }
}

public extension View {
    func scaledFont(size: CGFloat, weight: Font.Weight = .regular, design: Font.Design = .default) -> some View {
        modifier(ScaledSystemFont(size: size, weight: weight, design: design))
    }
    /// At the app's root: the whole UI follows the device's text size moved by the Text size setting.
    func bridgeChatTextSize() -> some View { modifier(TextSizeRoot()) }
    /// The Agents panel: its own Text size step, or the chat's.
    func bridgeChatAgentsTextSize() -> some View { modifier(AgentsTextSizeRoot()) }
}

/// The Settings rows: Text size and Agents text size.
struct TextSizePicker: View {
    @AppStorage(TextSize.key) private var step = TextSize.standard.rawValue
    @AppStorage(AgentsTextSize.key) private var agents = AgentsTextSize.same
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            SizeChoices(title: "Text size", choices: TextSize.allCases.map { ($0.words, $0.rawValue) }, selection: $step,
                        id: BridgeChatID.settingsTextSize,
                        note: "Moves the device's own text size (Settings \u{203A} Display & Brightness \u{203A} Text Size) up or down.")
            SizeChoices(title: "Agents text size", choices: [("Same as chat", AgentsTextSize.same)] + TextSize.allCases.map { ($0.words, $0.rawValue) },
                        selection: $agents, id: BridgeChatID.settingsAgentsTextSize,
                        note: "The Agents panel only. Pick a smaller size to fit more agents beside the chat.")
        }
    }
}

/// One row of size choices as buttons that wrap (#1773): a segmented picker is UIKit's and kept its labels at the device size,
/// so they did not grow with the setting and "Extra Large" was cut off on a phone. These are SwiftUI text, scaled like the rest.
private struct SizeChoices: View {
    let title: String
    let choices: [(words: String, tag: Int)]
    @Binding var selection: Int
    let id: String
    let note: String
    @Environment(\.bridgeChatTheme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.headline)
            FlowRow(spacing: 6) {
                ForEach(choices, id: \.tag) { c in choice(c.words, tag: c.tag) }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(id)
            Text(note).font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func choice(_ words: String, tag: Int) -> some View {
        let on: Bool = selection == tag || (tag == AgentsTextSize.same && TextSize(rawValue: selection) == nil)
        let accent: Color = theme.accent ?? .accentColor
        let fill: Color = on ? accent.opacity(0.25) : Color.clear
        let edge: Color = on ? accent : (theme.border ?? Color.secondary.opacity(0.35))
        let key: String = tag == AgentsTextSize.same ? "same" : String(tag)
        let traits: AccessibilityTraits = on ? [.isButton, .isSelected] : .isButton
        return Button { selection = tag } label: {
            Text(words).font(.subheadline.weight(on ? .semibold : .regular)).lineLimit(1).fixedSize()
                .padding(.horizontal, 12).frame(minHeight: 34)
                .background(fill, in: Capsule())
                .overlay(Capsule().stroke(edge, lineWidth: 1))
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(words)
        .accessibilityIdentifier("\(id).\(key)")
        .accessibilityAddTraits(traits)
    }
}

/// Lays its children out left to right, starting a new line when the next one does not fit.
struct FlowRow: Layout {
    var spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = arrange(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: rows.map(\.width).max() ?? 0, height: rows.last.map { $0.y + $0.height } ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for row in arrange(subviews, width: bounds.width) {
            var x = bounds.minX
            for i in row.items {
                let s = subviews[i].sizeThatFits(.unspecified)
                subviews[i].place(at: CGPoint(x: x, y: bounds.minY + row.y), proposal: ProposedViewSize(s))
                x += s.width + spacing
            }
        }
    }

    private struct Row { var items: [Int] = []; var width: CGFloat = 0; var y: CGFloat = 0; var height: CGFloat = 0 }

    private func arrange(_ subviews: Subviews, width: CGFloat) -> [Row] {
        var rows: [Row] = [], cur = Row()
        for (i, v) in subviews.enumerated() {
            let s = v.sizeThatFits(.unspecified)
            if !cur.items.isEmpty && cur.width + spacing + s.width > width {
                rows.append(cur)
                cur = Row(y: cur.y + cur.height + spacing)
            }
            cur.width += (cur.items.isEmpty ? 0 : spacing) + s.width
            cur.height = max(cur.height, s.height)
            cur.items.append(i)
        }
        if !cur.items.isEmpty { rows.append(cur) }
        return rows
    }
}
