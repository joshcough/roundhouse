import SwiftUI

/// When the Worker chat shows "Claude is typing" (#1439): the last message is his own, the AI has SEEN it (the blue
/// ticks: it picked the row up), and no reply has landed yet. Sent or delivered alone is not enough: the dots showed
/// right after a send, before the ticks turned blue (#1501). A reply note ends it, and so does the AI's tapback on his message
/// (`--react n`, a reply with no note: the dots stayed the full hour, #1830); an hour without either does too, so a message
/// nobody answers never leaves dots running forever. Read with no reply meant (`--read n --no-reply`, #1554) ends it at once.
public enum TypingRule {
    public static let maxAge: TimeInterval = 3600
    public static func shows(after last: ChatMessage?, now: Date) -> Bool {
        guard let m = last, m.role == .user, m.tick == .read, m.reaction == nil, m.noReply != true else { return false }
        return now.timeIntervalSince(m.at) < maxAge
    }
}

/// Three dots that rise in turn, in an incoming-message bubble.
struct TypingBubble: View {
    var body: some View {
        TimelineView(.periodic(from: .now, by: 0.2)) { ctx in
            let step = Int(ctx.date.timeIntervalSinceReferenceDate * 5) % 6
            HStack(spacing: 5) {
                ForEach(0..<3, id: \.self) { i in
                    Circle().frame(width: 8, height: 8)
                        .opacity(step == i || step == i + 1 ? 1 : 0.35)
                        .offset(y: step == i ? -3 : 0)
                }
            }
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14).padding(.vertical, 12)
            .background(.quaternary.opacity(0.6), in: RoundedRectangle(cornerRadius: 16))
            .animation(.easeInOut(duration: 0.2), value: step)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement().accessibilityLabel("Claude is typing")
        .accessibilityIdentifier(BridgeChatID.typing)
    }
}
