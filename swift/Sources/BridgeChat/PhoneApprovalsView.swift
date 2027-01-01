#if canImport(UIKit)
import SwiftUI
import UIKit
import AVFoundation

/// Phone approvals through a relay (PhoneLink, docs/phone-approvals.md): pair by scanning the board's QR code, then the
/// open prompts with Allow / Deny (Face ID through the approve key). Needs no direct way to the bridge: everything goes
/// through the relay. Polls every 5 s while on screen.
public struct PhoneApprovalsView: View {
    @ObservedObject var link: PhoneLink
    @State private var scanning = false
    @State private var error: String?
    @State private var busy: Set<String> = []
    /// The long cards opened with Show more (to-do #4150).
    @State private var opened: Set<String> = []
    /// Allow or Deny pressed on this card's notification (to-do #337): started as soon as the card is here (Face ID asks).
    @State private var open: PushOpenCard?
    @State private var openNote: String?

    /// To-do #3071: the bridge's open cards, where the app reads them on the Mac's address: one whose prompt has not come
    /// is shown too, with where to answer it, so a card he was sent here for is never missing.
    let monitor: BridgeMonitor?

    public init(link: PhoneLink, open: PushOpenCard? = nil, monitor: BridgeMonitor? = nil) { self.link = link; self.monitor = monitor; _open = State(initialValue: open) }

    private var notHere: [AskCard] { monitor.map { link.notHere($0.asks) } ?? [] }

    public var body: some View {
        List {
            if let code = link.pairingCode {
                Section("Pairing") {
                    Text("Type this code into the window on your Mac:").font(.callout)
                    Text(code).font(.system(.largeTitle, design: .monospaced)).captureSecret().accessibilityIdentifier("phone.code")
                    Text("This page goes on by itself when the Mac agrees. No window on your Mac? Press \u{201C}Pair a device\u{201D} there again, then scan the new code.").font(.footnote).foregroundStyle(.secondary)
                    Button("Cancel and scan again") { link.cancelPairing() }.accessibilityIdentifier("phone.cancelPairing")
                }
            } else if let p = link.paired {
                Section {
                    if link.prompts.isEmpty && notHere.isEmpty { Text("Nothing waits for you.").foregroundStyle(.secondary) }
                    if let h = link.handledElsewhere { Text(h).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("phone.handledElsewhere") }
                    ForEach(link.prompts) { pr in row(pr) }
                    if let monitor { ForEach(notHere) { PermissionCardView(card: $0, monitor: monitor, buttonHeight: 44, cannot: $0.notHereWords(), offersAllow: false) } }
                } header: { Text("Waiting for you") } footer: { Text("Connected to your Mac (code \(p.code)). Only your Mac and this device can read what is sent.") }
                Section { Button("Forget this Mac", role: .destructive) { link.forgetByTap() } }
            } else {
                if ThisMac.here { Section { Text("On a Mac there is no code to scan. In Settings, connect this app to your Mac: then Claude\u{2019}s questions come here by themselves.") } } else { Section {
                    Text("On your Mac, open Roundhouse and press \u{201C}Pair a device\u{201D}. Then scan the code it shows.")
                    Button(error == nil ? "Scan the code" : "Scan again") { scanning = true }.accessibilityIdentifier("phone.scan")
                } }
            }
            if let n = openNote { Text(n).font(.footnote).foregroundStyle(.secondary).accessibilityIdentifier("phone.openNote") }
            if let e = link.pairingTrouble ?? error ?? (link.note.isEmpty ? nil : link.note) { Label(e, systemImage: "exclamationmark.triangle.fill").font(.callout).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("phone.trouble") }
        }
        .navigationTitle(link.paired == nil ? "Connect to your Mac" : "Device approvals")
        .task { while !Task.isCancelled { await link.refresh(); try? await Task.sleep(nanoseconds: 5_000_000_000) } }
        .task(id: open) {   // the notification's card: answered when it comes through the relay, or said gone
            guard open != nil else { return }
            takeOpen()
            try? await Task.sleep(nanoseconds: UInt64(PushOpenCard.wait * 1_000_000_000))
            if open != nil { open = nil; openNote = PushOpenCard.goneWords }
        }
        .onChange(of: link.prompts) { takeOpen() }
        .sheet(isPresented: $scanning) {
            QRScanner { text in
                scanning = false
                Task {
                    do { try await link.pair(scanned: text, name: UIDevice.current.name); error = nil }
                    catch { self.error = PhoneLink.scanWords(error) }
                }
            }
        }
    }

    @ViewBuilder private func row(_ pr: PhoneRelay.Prompt) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(PhoneRelay.shown(pr.what.isEmpty ? pr.tool : pr.what)).font(.headline)
            // to-do #4150: a cut text is said to be one before it, and folded, so Deny is on screen; a whole one is always whole
            if !pr.allowable { Text(AskCard.Limit.tooLong.words() + (monitor == nil ? "" : " " + AskCard.leaveWords)).font(.subheadline).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("phone.tooLong") }
            Text(PhoneRelay.shown(pr.tool + ": " + pr.command)).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                .lineLimit(pr.allowable || opened.contains(pr.ask) ? nil : 4)
            if !pr.allowable {
                Button { opened.formSymmetricDifference([pr.ask]) } label: { Text(opened.contains(pr.ask) ? "Show less" : "Show more").font(.footnote).frame(minHeight: 44).contentShape(Rectangle()) }
                    .buttonStyle(.borderless).accessibilityIdentifier("phone.showAll")
            }
            if !pr.reason.isEmpty { Text("Blocked because: " + PhoneRelay.shown(pr.reason)).font(.footnote) }
            Text([pr.worker.isEmpty ? "" : "worker " + PhoneRelay.shown(pr.worker), pr.repo.isEmpty ? "" : "repo " + PhoneRelay.shown(pr.repo)].filter { !$0.isEmpty }.joined(separator: " · "))
                .font(.caption).foregroundStyle(.secondary)
            HStack {
                Button(role: .destructive) { decide(pr, false) } label: { Text("Deny").frame(minHeight: 32) }.buttonStyle(.bordered)
                if pr.allowable {
                    Button { decide(pr, true) } label: { Text("Allow").frame(minHeight: 32) }.buttonStyle(.borderedProminent)
                } else if let monitor {   // never an Allow that cannot work; Leave it puts it away here (the board too), and nobody is told
                    Button { monitor.hide(id: pr.ask); link.putAway(pr.ask) } label: { Text("Leave it").frame(minHeight: 32) }.buttonStyle(.bordered).accessibilityIdentifier("phone.leave")
                }
            }.disabled(busy.contains(pr.ask))
        }
    }

    private func takeOpen() {
        guard let o = open else { return }
        switch o.step(link.prompts) {
        case .wait: return
        case .answer(let pr, let allow): open = nil; decide(pr, allow)
        case .allowOnMac: open = nil; openNote = AskCard.Limit.tooLong.words()
        }
    }

    private func decide(_ pr: PhoneRelay.Prompt, _ allow: Bool) {
        busy.insert(pr.ask)
        Task {
            do { try await link.answer(pr, allow: allow); error = nil } catch { self.error = PhoneLink.notSent }
            busy.remove(pr.ask)
        }
    }
}

/// The camera, reading one QR code.
struct QRScanner: UIViewControllerRepresentable {
    let found: (String) -> Void
    func makeUIViewController(context: Context) -> ScannerController { let c = ScannerController(); c.found = found; return c }
    func updateUIViewController(_ c: ScannerController, context: Context) {}

    final class ScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var found: ((String) -> Void)?
        private let session = AVCaptureSession()
        private var done = false
        private var preview: AVCaptureVideoPreviewLayer?
        private var rotation: AVCaptureDevice.RotationCoordinator?
        private var rotationWatch: NSKeyValueObservation?

        /// The back wide-angle camera: its field of view suits a screen at arm's length (a virtual dual or triple
        /// camera can start on another lens, the telephoto zooms far in). Then the front one, then any.
        static func camera() -> AVCaptureDevice? {
            AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back)
                ?? AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .front)
                ?? AVCaptureDevice.default(for: .video)
        }

        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            guard let cam = Self.camera(), let input = try? AVCaptureDeviceInput(device: cam), session.canAddInput(input) else { return }
            session.beginConfiguration()
            if session.canSetSessionPreset(.photo) { session.sessionPreset = .photo } // the whole 4:3 sensor, not a 16:9 crop
            session.addInput(input)
            let out = AVCaptureMetadataOutput()
            guard session.canAddOutput(out) else { session.commitConfiguration(); return }
            session.addOutput(out)
            session.commitConfiguration()
            out.setMetadataObjectsDelegate(self, queue: .main)
            out.metadataObjectTypes = [.qr]
            if (try? cam.lockForConfiguration()) != nil { // no zoom: the lens's widest view
                cam.videoZoomFactor = cam.minAvailableVideoZoomFactor
                cam.unlockForConfiguration()
            }
            let layer = AVCaptureVideoPreviewLayer(session: session)
            layer.videoGravity = .resizeAspectFill; layer.frame = view.bounds
            view.layer.addSublayer(layer)
            preview = layer
            // The preview follows the interface's rotation, as the coordinator reports it.
            let coordinator = AVCaptureDevice.RotationCoordinator(device: cam, previewLayer: layer)
            rotation = coordinator
            rotationWatch = coordinator.observe(\.videoRotationAngleForHorizonLevelPreview, options: [.new]) { [weak self] _, _ in
                DispatchQueue.main.async { self?.applyRotation() }
            }
            applyRotation()
            let s = session
            DispatchQueue.global(qos: .userInitiated).async { s.startRunning() }
        }
        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews()
            preview?.frame = view.bounds // the sheet's real size, and again after a rotation
            applyRotation()
        }
        private func applyRotation() {
            guard let conn = preview?.connection else { return }
            let angle = ScannerGeometry.previewAngle(coordinator: rotation.map { Double($0.videoRotationAngleForHorizonLevelPreview) },
                                                     orientation: Self.orientation(view.window?.windowScene?.interfaceOrientation))
            if conn.isVideoRotationAngleSupported(CGFloat(angle)), conn.videoRotationAngle != CGFloat(angle) { conn.videoRotationAngle = CGFloat(angle) }
        }
        static func orientation(_ o: UIInterfaceOrientation?) -> ScannerGeometry.Orientation {
            switch o {
            case .portrait?: return .portrait
            case .portraitUpsideDown?: return .portraitUpsideDown
            case .landscapeLeft?: return .landscapeLeft
            case .landscapeRight?: return .landscapeRight
            default: return .unknown
            }
        }
        override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); session.stopRunning() }
        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard !done, let text = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, text.hasPrefix("rhpair1:") else { return }
            done = true
            session.stopRunning()
            found?(text)
        }
    }
}
#endif
