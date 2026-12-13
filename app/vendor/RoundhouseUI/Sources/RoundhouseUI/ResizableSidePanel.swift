import SwiftUI

/// The AI column beside the main content: a draggable grip, then the panel at a persisted width (#496, like Blue Moon).
/// Drag left = wider, right = narrower; double-tap = back to `defaultWidth`. Put it last in the HStack, after the main column.
public struct ResizableSidePanel<Panel: View>: View {
    public static var defaultWidth: Double { 360 }
    public static var minWidth: Double { 300 }
    public static var handleWidth: CGFloat { 12 }

    /// Widest the panel may be: 70% of the window, but the main column keeps 480 pt. Never below the minimum.
    public static func maxWidth(window: CGFloat) -> Double {
        max(minWidth, min(Double(window) * 0.7, Double(window) - 480))
    }
    public static func clamp(_ w: Double, window: CGFloat) -> Double { min(max(w, minWidth), maxWidth(window: window)) }

    @Binding private var width: Double
    private let window: CGFloat
    private let panel: Panel
    @State private var dragStart: Double?

    /// `window` is the full window width (the GeometryReader around the HStack).
    public init(width: Binding<Double>, window: CGFloat, @ViewBuilder panel: () -> Panel) {
        _width = width; self.window = window; self.panel = panel()
    }

    private var shown: Double { Self.clamp(width, window: window) }

    public var body: some View {
        HStack(spacing: 0) {
            handle
            panel.frame(width: shown)
        }
    }

    private var handle: some View {
        ZStack {
            Rectangle().fill(.separator).frame(width: 1)
            Capsule().fill(Color.secondary.opacity(0.6)).frame(width: 4, height: 40)
        }
        .frame(width: Self.handleWidth)
        .frame(maxHeight: .infinity)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
            .onChanged { g in
                let start = dragStart ?? shown
                dragStart = start
                width = Self.clamp(start - Double(g.translation.width), window: window)
            }
            .onEnded { _ in dragStart = nil })
        .onTapGesture(count: 2) { width = Self.defaultWidth }
        .accessibilityElement()
        .accessibilityLabel("Resize AI panel")
        .accessibilityIdentifier(RoundhouseUIID.sidePanelHandle)
        .accessibilityValue(String(Int(shown)))
        .accessibilityAddTraits(.isButton)
    }
}
