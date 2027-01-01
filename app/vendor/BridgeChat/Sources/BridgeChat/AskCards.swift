import SwiftUI

/// Permission cards at the top of the AI panel: what Claude wants to run, Allow once / Deny, and the time left. Only a
/// card still waiting shows: one closed here or at the Mac just goes (its "Allowed: …" line stays on the monitor's
/// `askResults`, unshown; 2026-11-28: a stack of them filled the top). Nothing is ever allowed except by a tap on Allow.
struct AskCards: View {
    let model: AIWindowModel
    @State private var listHeight: CGFloat = 0

    var body: some View {
        let m = model.monitor
        if !m.asks.isEmpty || m.askError != nil || !m.questions.isEmpty {
            VStack(spacing: 6) {
                ForEach(m.asks) { PermissionCardView(card: $0, monitor: m, cannot: AskCard.cannot(paired: AppRelay.link.paired != nil)) }
                if let e = m.askError { Text(e).font(.footnote).foregroundStyle(.red) }
                if !m.questions.isEmpty {
                    // a long card (4 questions of 6 options) scrolls inside itself instead of pushing the chat off screen.
                    // One ScrollView sized to its content (not ViewThatFits: switching between two copies of the card
                    // threw away what he had picked the moment Other… made it taller).
                    ScrollView { questionList(m).onGeometryChange(for: CGFloat.self) { $0.size.height } action: { listHeight = $0 } }
                        .scrollBounceBehavior(.basedOnSize)
                        .frame(height: listHeight > 0 ? min(listHeight, 440) : nil)
                }
            }
            .padding(.horizontal, 12).padding(.vertical, 6)
        }
    }

    private func questionList(_ m: BridgeMonitor) -> some View {
        VStack(spacing: 6) {
            ForEach(m.questions) { QuestionCardView(card: $0, monitor: m) }
            if let e = m.questionError { Text(e).font(.footnote).foregroundStyle(.red).accessibilityIdentifier(BridgeChatID.questionError) }
        }
    }
}

/// One permission card: what Claude wants to run, Allow once / Deny through `monitor.decide` (the bridge's tailnet decision
/// listener), and the time left. Shared by the AI panel (AskCards) and the board shell's sheet (PermissionCardsView).
struct PermissionCardView: View {
    let card: AskCard
    let monitor: BridgeMonitor
    /// The buttons' height: 36 in the AI panel (as before), 44 on the board shell's sheet (a touch screen's minimum).
    var buttonHeight: CGFloat = 36
    /// To-do #3071: said in place of Allow while the bridge takes no decision from this app: where the card is answered.
    var cannot: String = AskCard.cannot()
    /// false: this list never offers Allow (Device approvals, whose own rows do the allowing).
    var offersAllow = true
    private var canAllow: Bool { offersAllow && monitor.decideUrl != nil }

    private func headline(_ a: AskCard) -> String { a.headline }

    var body: some View {
        let a = card
        VStack(alignment: .leading, spacing: 6) {
            Text(headline(a)).scaledFont(size: 15, weight: .semibold)
            Text(a.plain).font(.body).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.askBlurb)
            Text(a.summary).scaledFont(size: 11, design: .monospaced).lineLimit(4).textSelection(.enabled)
            if let why = a.whyLine { Text(why).font(.footnote).fixedSize(horizontal: false, vertical: true) }
            if !canAllow {
                Text(cannot).font(.subheadline).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(BridgeChatID.askCannot)
            }
            HStack {
                if let e = a.expiresAt {
                    TimelineView(.periodic(from: .now, by: 1)) { ctx in
                        let left = max(0, Int(e / 1000 - ctx.date.timeIntervalSince1970))
                        let time = "\(left / 60):\(String(format: "%02d", left % 60))"
                        Text(canAllow ? time + " left" : a.limit(now: ctx.date) != nil ? time + " left on the Mac" : "Expires in " + time).font(.footnote).foregroundStyle(.secondary)
                    }
                }
                Spacer()
                Button { if canAllow { Task { await monitor.decide(a, allow: false) } } else { monitor.hide(a) } } label: { Text(canAllow ? a.denyLabel : "Leave it").frame(minHeight: buttonHeight) }
                    .buttonStyle(.bordered).accessibilityIdentifier(BridgeChatID.askDeny)
                if canAllow {   // never an Allow or Retry that cannot work
                    Button { Task { await monitor.decide(a, allow: true) } } label: { Text(a.allowLabel).frame(minHeight: buttonHeight) }
                        .buttonStyle(.borderedProminent).accessibilityIdentifier(BridgeChatID.askAllow)
                }
            }
        }
        .padding(10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.orange.opacity(0.8), lineWidth: 1.5))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(BridgeChatID.askCard)
    }
}

/// The board shell's permission cards (native shell step 2): the open Allow / Deny cards (`monitor.asks`) in a sheet the
/// app opens from its capsule. Question cards are the board's own and are not drawn here. Allow / Deny go through
/// `monitor.decide`, the tailnet decision listener, as in the native window; never through the board's transport.
public struct PermissionCardsView: View {
    let model: AIWindowModel

    public init(model: AIWindowModel) { self.model = model }

    /// The capsule's words beside the gear: "1 card: Allow or Deny", "3 cards: Allow or Deny", or "1 card waiting" on a
    /// device that can answer none (to-do #3071); "1 card for the Mac" when none of them can be allowed here (to-do #4150: the
    /// words never promise it); nil when none waits.
    public static func capsuleWords(_ count: Int, mac: Int = 0, road: CardRoad = .direct) -> String? {
        let n = count > 0 ? count : mac
        return n <= 0 ? nil : "\(n) card\(n == 1 ? "" : "s")" + (count <= 0 ? " for the Mac" : road == .none ? " waiting" : ": Allow or Deny")
    }

    public var body: some View {
        let m = model.monitor
        ScrollView {
            VStack(spacing: 8) {
                ForEach(m.asks) { PermissionCardView(card: $0, monitor: m, buttonHeight: 44) }
                if let e = m.askError { Text(e).font(.footnote).foregroundStyle(.red) }
                if m.asks.isEmpty && m.askError == nil {
                    Text("No cards waiting.").font(.body).foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, minHeight: 44)
                        .accessibilityIdentifier(BridgeChatID.permissionCardsEmpty)
                }
            }
            .padding(12)
        }
        .accessibilityIdentifier(BridgeChatID.permissionCards)
    }
}

/// A question the session asked (work-ready plan A2): each option is a button (label bold, its description under it). One
/// single-choice question answers on the tap; a multi-select or several questions are picked, then sent with Send.
/// Other… opens a field for an answer of his own. Blue, never the orange of an Allow card: a question grants nothing.
struct QuestionCardView: View {
    let card: QuestionCard
    let monitor: BridgeMonitor
    @State private var picked: [Int: [String]] = [:]
    @State private var other: [Int: String] = [:]
    @State private var otherOpen: Set<Int> = []
    @State private var sending = false

    private func typed(_ q: Int) -> String { (other[q] ?? "").trimmingCharacters(in: .whitespacesAndNewlines) }
    /// question's index → the labels picked in option order, then the typed Other text. By index, never by the question's
    /// words: two questions may read the same (code review of batch 2), and keyed by words the card could never be completed.
    private var answers: [Int: [String]] {
        var out: [Int: [String]] = [:]
        for (i, q) in card.questions.enumerated() {
            var v = q.options.map(\.label).filter { (picked[i] ?? []).contains($0) }
            if otherOpen.contains(i), !typed(i).isEmpty { v.append(typed(i)) }
            if !v.isEmpty { out[i] = v }
        }
        return out
    }
    private var complete: Bool { answers.count == card.questions.count }

    private func send(_ a: [Int: [String]]) {
        guard !sending else { return }
        sending = true
        Task { await monitor.answer(card, byIndex: a); sending = false }
    }

    private func tap(_ q: Int, _ label: String) {
        if card.answersOnTap { send([q: [label]]); return }
        if card.questions[q].isMulti {
            var p = picked[q] ?? []
            if let i = p.firstIndex(of: label) { p.remove(at: i) } else { p.append(label) }
            picked[q] = p
        } else { picked[q] = [label]; otherOpen.remove(q) }   // one choice: an option replaces a typed answer
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text("Claude asks").scaledFont(size: 15, weight: .semibold)
                Spacer()
                TimelineView(.periodic(from: .now, by: 1)) { ctx in   // Claude's wait, not the card's 2 h life (code review of batch 2)
                    if let w = card.waitWords(now: ctx.date.timeIntervalSince1970 * 1000) {
                        Text(w).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier(BridgeChatID.questionWait)
                    }
                }
            }
            ForEach(Array(card.questions.enumerated()), id: \.offset) { qi, q in question(qi, q) }
            if !card.answersOnTap || otherOpen.contains(0) {
                HStack {
                    Spacer()
                    Button { send(answers) } label: { Text("Send").frame(minWidth: 60, minHeight: 36) }
                        .buttonStyle(.borderedProminent).tint(.blue)
                        .disabled(!complete || sending)
                        .accessibilityIdentifier(BridgeChatID.questionSend)
                }
            }
        }
        .padding(10)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.blue.opacity(0.85), lineWidth: 1.5))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(BridgeChatID.questionCard)
    }

    @ViewBuilder private func question(_ qi: Int, _ q: CardQuestion) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                if let h = q.header, !h.isEmpty {
                    Text(h).font(.caption.weight(.semibold)).padding(.horizontal, 8).padding(.vertical, 2)
                        .background(Color.blue.opacity(0.15), in: Capsule()).foregroundStyle(.blue)
                }
                if q.isMulti { Text("Pick any").font(.caption).foregroundStyle(.secondary) }
            }
            Text(q.question).font(.body).fixedSize(horizontal: false, vertical: true)
            ForEach(Array(q.options.enumerated()), id: \.offset) { k, o in
                let on = (picked[qi] ?? []).contains(o.label)
                Button { tap(qi, o.label) } label: {
                    HStack(alignment: .top, spacing: 8) {
                        if q.isMulti { Image(systemName: on ? "checkmark.square.fill" : "square").foregroundStyle(.blue) }
                        else if !card.answersOnTap { Image(systemName: on ? "largecircle.fill.circle" : "circle").foregroundStyle(.blue) }
                        VStack(alignment: .leading, spacing: 2) {
                            Text(o.label).font(.body.weight(.semibold)).multilineTextAlignment(.leading)
                            if let d = o.description, !d.isEmpty, d != o.label {
                                Text(d).font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                            }
                        }
                        Spacer(minLength: 0)
                    }
                    .padding(.horizontal, 10).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .background(on ? Color.blue.opacity(0.18) : Color.blue.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(sending)
                .accessibilityIdentifier(BridgeChatID.questionOption(qi, k))
                .accessibilityValue(on ? "selected" : "")
            }
            if otherOpen.contains(qi) {
                TextField("Your answer", text: Binding(get: { other[qi] ?? "" }, set: { other[qi] = $0; if !q.isMulti && !$0.isEmpty { picked[qi] = [] } }))
                    .textFieldStyle(.roundedBorder)
                    .submitLabel(.send)
                    .onSubmit { if complete { send(answers) } }
                    .accessibilityIdentifier(BridgeChatID.questionOtherField(qi))
            } else {
                Button { otherOpen.insert(qi); if !q.isMulti { picked[qi] = [] } } label: { Text("Other\u{2026}").frame(minHeight: 36) }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier(BridgeChatID.questionOther(qi))
            }
        }
    }
}
