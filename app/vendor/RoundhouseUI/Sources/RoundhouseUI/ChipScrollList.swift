import SwiftUI

private struct ScrollMetrics: Equatable {
    var offset: CGFloat = 0     // how far the content has moved up (>= 0)
    var content: CGFloat = 0
}

/// A scrolling list whose overflow is impossible to miss: indicators always visible (flashed on
/// open), a fade plus "more below" pill while there is more under the fold, "more above" when
/// scrolled down. Sized to its content up to ~70% of the screen. `scrollTo` is a row `.id` to
/// bring on screen when the list appears.
public struct ChipScrollList<Content: View>: View {
    let id: String?
    let scrollTo: AnyHashable?
    let content: Content
    let maxHeightOverride: CGFloat?
    @State private var metrics = ScrollMetrics()
    @State private var measured = false

    /// `id` names the list for UI tests: the scroll view is `<id>.list`, the hints `<id>.moreBelow` / `<id>.moreAbove`.
    /// `maxHeight` replaces the default cap (70 % of the screen): a list that lives in a column passes the column's height.
    public init(id: String? = nil, scrollTo: AnyHashable? = nil, maxHeight: CGFloat? = nil, @ViewBuilder content: () -> Content) {
        self.id = id
        self.scrollTo = scrollTo
        self.maxHeightOverride = maxHeight
        self.content = content()
    }

    private var maxHeight: CGFloat {
        if let maxHeightOverride { return maxHeightOverride }
        #if canImport(UIKit)
        return UIScreen.main.bounds.height * 0.7
        #else
        return 600
        #endif
    }

    private var height: CGFloat { measured ? min(metrics.content, maxHeight) : maxHeight }
    private static var fadeColor: Color {
        #if canImport(UIKit)
        return Color(UIColor.systemBackground)
        #else
        return Color(NSColor.windowBackgroundColor)
        #endif
    }
    private let slack: CGFloat = 2
    private var moreBelow: Bool { metrics.content - metrics.offset - height > slack }
    private var moreAbove: Bool { metrics.offset > slack }

    public var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 2) { content }
                    .padding(8)
                    // Measured by a geometry observer, not a preference: inside a popover the preference out of
                    // this scroll view arrived only as its default (content 0), the list sized itself to 0 and
                    // locked there — an empty drop-down after Back (#452).
                    .onGeometryChange(for: ScrollMetrics.self) { g in
                        ScrollMetrics(offset: -g.frame(in: .named("chipScroll")).minY, content: g.size.height)
                    } action: { m in
                        metrics = m
                        if m.content > 0 { measured = true }
                    }
            }
            .coordinateSpace(name: "chipScroll")
            .scrollIndicators(.visible)
            .scrollIndicatorsFlash(onAppear: true)
            .accessibilityIdentifier(id.map(RoundhouseUIID.list) ?? "")
            .onAppear {
                if let scrollTo { DispatchQueue.main.async { proxy.scrollTo(scrollTo, anchor: .center) } }
            }
        }
        .frame(height: height)
        .overlay(alignment: .top) { hint("▴ more above", visible: moreAbove, edge: .top, id: id.map(RoundhouseUIID.moreAbove)) }
        .overlay(alignment: .bottom) { hint("▾ more below", visible: moreBelow, edge: .bottom, id: id.map(RoundhouseUIID.moreBelow)) }
    }

    private func hint(_ text: String, visible: Bool, edge: VerticalEdge, id: String?) -> some View {
        ZStack(alignment: edge == .top ? .top : .bottom) {
            LinearGradient(colors: [Self.fadeColor, Self.fadeColor.opacity(0)],
                           startPoint: edge == .top ? .top : .bottom, endPoint: edge == .top ? .bottom : .top)
                .frame(height: 56)
            Text(text).font(.system(size: 15, weight: .semibold))
                .padding(.horizontal, 12).padding(.vertical, 5)
                .background(.thinMaterial, in: Capsule())
                .overlay(Capsule().stroke(Color.secondary.opacity(0.3)))
                .padding(.vertical, 6)
        }
        .frame(maxWidth: .infinity)
        .allowsHitTesting(false)
        .accessibilityHidden(!visible)          // present in the tree only while the hint shows
        .accessibilityIdentifier(id ?? "")
        .opacity(visible ? 1 : 0)
        .animation(.easeInOut(duration: 0.15), value: visible)
    }
}
