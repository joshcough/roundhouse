import SwiftUI

/// The camera button in the package's own look (Secondary, the Night palette, 44 pt). An app whose bar has its own buttons
/// passes their style.
public struct CaptureButtonStyle: ButtonStyle {
    public init() {}
    public func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.body).foregroundStyle(Night.text)
            .padding(.horizontal, 10).frame(minWidth: 44, minHeight: 44)
            .background(Night.panel2, in: RoundedRectangle(cornerRadius: Night.radius))
            .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(Night.grid, lineWidth: 1))
            .opacity(configuration.isPressed ? 0.75 : 1)
            .contentShape(RoundedRectangle(cornerRadius: Night.radius))
    }
}

/// One tap: a picture of this screen and the sheet to send it. Nothing at all while the app has no bridge
/// (`AIWindowModel.captureOffered`). `says`: the word "Screenshot" beside the icon, where the bar has room for it.
public struct CaptureButton<Style: ButtonStyle>: View {
    private let model: AIWindowModel
    private let says: Bool
    private let style: Style
    private let id: String
    @Environment(\.dynamicTypeSize) private var size

    /// `id`: its accessibility id, for a second button on the same screen (a full-screen sheet's own).
    public init(model: AIWindowModel, says: Bool = false, style: Style, id: String = BridgeChatID.capture) {
        self.model = model; self.says = says; self.style = style; self.id = id
    }

    public var body: some View {
        #if canImport(UIKit)
        if model.captureOffered {
            Button {
                // a moment for the button to come up again: the picture is the screen as it was, without a pressed button
                Task { try? await Task.sleep(for: .milliseconds(120)); model.capture.take(text: size) }
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: "camera.viewfinder")
                    if says { Text(CaptureWords.short).lineLimit(1).fixedSize() }
                }
            }
            .buttonStyle(style)
            .disabled(model.capture.isOpen)
            .help(CaptureWords.button)
            .accessibilityLabel(CaptureWords.button)
            .accessibilityIdentifier(id)
        }
        #endif
    }
}

public extension CaptureButton where Style == CaptureButtonStyle {
    init(model: AIWindowModel, says: Bool = false, id: String = BridgeChatID.capture) {
        self.init(model: model, says: says, style: CaptureButtonStyle(), id: id)
    }
}

public extension View {
    /// The sheet `CaptureButton` opens: once, on the app's root view (and inside a sheet that has a button of its own).
    /// `openChat` shows the app's chat with Claude; nil: no "Open chat" after a send.
    func captureSheet(model: AIWindowModel, openChat: (() -> Void)? = nil) -> some View {
        modifier(CaptureSheetHost(capture: model.capture, openChat: openChat))
    }
}

private struct CaptureSheetHost: ViewModifier {
    let capture: CaptureToChat
    let openChat: (() -> Void)?
    func body(content: Content) -> some View {
        content.sheet(isPresented: Binding(get: { capture.isOpen }, set: { if !$0 { capture.close() } })) {
            CaptureSheet(capture: capture, openChat: openChat)
        }
    }
}

struct CaptureSheet: View {
    let capture: CaptureToChat
    let openChat: (() -> Void)?
    @State private var full = false
    /// The last picture shown: it stays while the sheet slides away.
    @State private var kept: CaptureToChat.Shot?
    @FocusState private var noting: Bool
    /// The height over the buttons: with the keyboard up the picture gives way, so that the note is whole.
    @State private var room = 600.0
    @Environment(\.dynamicTypeSize) private var size

    private var shot: CaptureToChat.Shot? { capture.shot ?? kept }
    /// Room for a bigger note under the whole picture.
    private var tall: Bool { room >= 556 && !size.isAccessibilitySize }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    Text(CaptureWords.title).font(.headline).foregroundStyle(Night.text).accessibilityAddTraits(.isHeader)
                    if let shot { facts(shot) }
                }
                .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            }
            .scrollBounceBehavior(.basedOnSize)
            .onGeometryChange(for: Double.self, of: { $0.size.height }) { room = $0 }
            Night.grid.frame(height: 1)
            VStack(alignment: .leading, spacing: 12) {
                status
                buttons
            }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading)
        }
        .background(Night.panel)
        .preferredColorScheme(.dark)
        .presentationDetents([.large])
        .presentationBackground(Night.panel)
        .interactiveDismissDisabled(capture.busy || !capture.note.isEmpty || failed != nil)   // a note is never lost to a swipe
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(BridgeChatID.captureSheet)
        .bridgeChatTextSize()
        .onAppear { kept = capture.shot }
        .onChange(of: capture.phase) { _, p in
            if case .failed(let why) = p { AccessibilityNotification.Announcement(CaptureWords.notSent(why)).post() }
            if p == .sent { AccessibilityNotification.Announcement(CaptureWords.sent).post() }
        }
    }

    @ViewBuilder private func facts(_ s: CaptureToChat.Shot) -> some View {
        if let p = s.picture {
            Button { full = true } label: {
                CapturePicture(data: p.data).frame(maxWidth: .infinity, maxHeight: min(340, max(72, room - 172)))
            }
            .buttonStyle(.plain)
            .accessibilityLabel("The screenshot: open full screen").accessibilityIdentifier(BridgeChatID.capturePicture)
            #if os(iOS)
            .fullScreenCover(isPresented: $full) { CaptureFull(data: p.data) { full = false } }
            #endif
            Text(CaptureWords.from(s.place)).font(.footnote).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.captureFrom)
            if p.covered {
                Label(CaptureWords.covered, systemImage: "eye.slash").font(.footnote).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(BridgeChatID.captureCovered)
            }
            TextField("", text: Binding(get: { capture.note }, set: { capture.note = $0 }),
                      prompt: Text(CaptureWords.note).foregroundStyle(Night.dim), axis: .vertical)
                .lineLimit((tall ? 4 : 2)...6).font(.body).foregroundStyle(capture.phase == .sent ? Night.dim : Night.text).tint(Night.accentText).focused($noting)
                .padding(10).frame(minHeight: 44)
                .background(Night.bg, in: RoundedRectangle(cornerRadius: Night.radius))
                .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(noting ? Night.accent : Night.grid, lineWidth: 1))
                .disabled(capture.busy || capture.phase == .sent)
                .accessibilityLabel(CaptureWords.note).accessibilityIdentifier(BridgeChatID.captureNote)
        } else {
            Text(CaptureWords.noPicture).font(.body).foregroundStyle(Night.text).fixedSize(horizontal: false, vertical: true)
        }
    }

    private var failed: String? { if case .failed(let why) = capture.phase { return why }; return nil }

    @ViewBuilder private var status: some View {
        if let why = failed { line(CaptureWords.notSent(why), "exclamationmark.triangle.fill", Night.bad) }
        else if capture.phase == .sent { line(CaptureWords.sent, "checkmark.circle.fill", Night.ok) }
        else if capture.busy {
            HStack(spacing: 8) { ProgressView().tint(Night.text); Text("Sending the screenshot\u{2026}") }
                .font(.body).foregroundStyle(Night.text).accessibilityElement(children: .combine).accessibilityIdentifier(BridgeChatID.captureStatus)
        }
    }
    private func line(_ words: String, _ symbol: String, _ tint: Color) -> some View {
        Label { Text(words).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: symbol).foregroundStyle(tint) }
            .font(.body).foregroundStyle(Night.text).accessibilityElement(children: .combine).accessibilityIdentifier(BridgeChatID.captureStatus)
    }

    private var buttons: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 8) { Spacer(minLength: 0); acts }
            VStack(alignment: .trailing, spacing: 8) { acts }.frame(maxWidth: .infinity, alignment: .trailing)
        }
    }
    @ViewBuilder private var acts: some View {
        if capture.phase == .sent {
            if let openChat {
                Button("Open chat") { capture.close(); openChat() }.buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.captureOpenChat)
            }
            Button("Done") { capture.close() }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(BridgeChatID.captureDone)
        } else {
            Button("Cancel") { capture.close() }.buttonStyle(NightButton()).disabled(capture.phase == .sending)
                .keyboardShortcut(.cancelAction).accessibilityIdentifier(BridgeChatID.captureCancel)
            Button(failed == nil ? "Send" : "Try again") { noting = false; capture.send() }.buttonStyle(NightButton(kind: .primary)).disabled(!capture.canSend)
                .keyboardShortcut(.return, modifiers: .command).accessibilityIdentifier(BridgeChatID.captureSend)
        }
    }
}

/// The picture, whole, with a hairline round it.
private struct CapturePicture: View {
    let data: Data
    var body: some View {
        if let i = Self.image(data) {
            i.resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 6))
                .overlay(RoundedRectangle(cornerRadius: 6).stroke(Night.grid, lineWidth: 1))
        }
    }
    static func image(_ d: Data) -> Image? {
        #if canImport(UIKit)
        return UIImage(data: d).map { Image(uiImage: $0) }
        #else
        return NSImage(data: d).map { Image(nsImage: $0) }
        #endif
    }
}

#if os(iOS)
private struct CaptureFull: View {
    let data: Data
    let done: () -> Void
    var body: some View {
        VStack(spacing: 8) {
            HStack { Spacer(); Button("Done", action: done).buttonStyle(NightButton()).keyboardShortcut(.cancelAction).accessibilityIdentifier(BridgeChatID.captureFullDone) }
            CapturePicture(data: data).frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .padding(16).background(Night.bg.ignoresSafeArea()).preferredColorScheme(.dark)
    }
}
#endif
