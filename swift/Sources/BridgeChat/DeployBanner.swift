import SwiftUI

/// A small card at the top of the app while an install is coming (`--deploy-in` on the Mac): the countdown, Not now,
/// Install now. Same words and behaviour as the web client. One on screen at a time: at the top of the AI panel while
/// that is open (a sheet would hide the app's own), else at the top of the app, in the layout, so it never covers a
/// control (a "Not now" can hold for an hour).
struct DeployBanner: View {
    let model: AIWindowModel
    /// Inside the AI panel: a thinner row (the sheet's medium detent is all chrome already), set below the sheet's grabber.
    var compact = false

    var body: some View {
        // The monitor's own poll keeps the state fresh; this clock only redraws the seconds, and only while one is coming.
        if model.monitor.deployPending {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                if let phase = model.monitor.deployPhase(at: ctx.date) {
                    card(phase)
                }
            }
        }
    }

    private func text(_ p: DeployPhase) -> String {
        switch p {
        case .held: return "Update waiting \u{2014} install when you're ready"
        case .counting(let n): return "Update installs in \(n) s \u{2014} the app will restart"
        case .installing: return "Installing the update\u{2026}"
        }
    }

    private func card(_ p: DeployPhase) -> some View {
        let tap: CGFloat = compact ? 30 : 36
        return HStack(spacing: 10) {
            Text(text(p)).scaledFont(size: compact ? 15 : 16, weight: .semibold).lineLimit(2)
            Spacer(minLength: 8)
            if case .counting = p {
                Button { Task { await model.monitor.deployNotNow() } } label: { Text("Not now").frame(minHeight: tap) }
                    .buttonStyle(.bordered).accessibilityIdentifier(BridgeChatID.deployNotNow)
            }
            if p != .installing {
                Button { Task { await model.monitor.deployInstallNow() } } label: { Text("Install now").frame(minHeight: tap) }
                    .buttonStyle(.borderedProminent).accessibilityIdentifier(BridgeChatID.deployNow)
            }
        }
        .controlSize(compact ? .small : .regular)
        .padding(.horizontal, compact ? 10 : 14).padding(.vertical, compact ? 4 : 8)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Color.yellow.opacity(0.7), lineWidth: 1.5))
        .shadow(radius: compact ? 0 : 6)
        .padding(.horizontal, compact ? 10 : 16).padding(.top, compact ? 14 : 8).padding(.bottom, compact ? 0 : 4)
        .frame(maxWidth: 560)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(BridgeChatID.deployBanner)
        .accessibilityValue({ if case .counting = p { return "counting" } else { return p == .held ? "held" : "installing" } }())
    }
}

public extension View {
    /// Put this on the app's root view: the install countdown sits at the top of the app while one is coming and the
    /// AI panel is closed (open, the panel shows it instead — a sheet would cover this one).
    func deployBanner(_ model: AIWindowModel) -> some View {
        safeAreaInset(edge: .top, spacing: 0) {
            if !model.monitor.panelVisible { DeployBanner(model: model) }
        }
    }
}
