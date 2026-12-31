import SwiftUI

/// An in-panel card with a title, words and two buttons. Never a system dialog.
struct BridgeConfirmSheet: View {
    let request: ConfirmRequest
    let answer: (Bool) -> Void

    var body: some View {
        ZStack {
            Color.black.opacity(0.35).ignoresSafeArea()
            VStack(alignment: .leading, spacing: 14) {
                Text(request.title).scaledFont(size: 20, weight: .semibold)
                Text(request.body).scaledFont(size: 17)
                HStack(spacing: 12) {
                    Button { answer(false) } label: {
                        Text(request.cancel).scaledFont(size: 17, weight: .semibold).frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.bordered)
                    Button { answer(true) } label: {
                        Text(request.ok).scaledFont(size: 17, weight: .semibold).frame(maxWidth: .infinity, minHeight: 44)
                    }
                    .buttonStyle(.borderedProminent)
                }
            }
            .padding(18)
            .background(.background, in: RoundedRectangle(cornerRadius: 14))
            .padding(24)
        }
    }
}

/// ONE solid dot on the app's own AI button, fixed at its top-right corner: green when the bridge answered, red when
/// it does not, grey while nobody has answered yet or it wants its password. No animation, so it never moves or blinks (the accessibility value still reports unread / working).
public struct AIBadge: View {
    let model: AIWindowModel
    public init(model: AIWindowModel) { self.model = model }
    static func color(_ m: BridgeMonitor) -> Color { m.offline ? .red : m.answered && m.halt == nil ? .green : .gray }
    public var body: some View {
        Color.clear
            .overlay(alignment: .topTrailing) {
                Circle().fill(Self.color(model.monitor)).frame(width: 10, height: 10)
                    .offset(x: 3, y: -3)
            }
            .transaction { $0.animation = nil }
        .allowsHitTesting(false)
        .accessibilityElement(children: .ignore)
        .accessibilityIdentifier(BridgeChatID.badge)
        .accessibilityValue(model.hasUnread ? "unread" : model.working ? "working" : "")
    }
}
