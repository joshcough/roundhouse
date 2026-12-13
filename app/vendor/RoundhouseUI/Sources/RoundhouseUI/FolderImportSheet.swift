import FolderImport
import SwiftUI
import UniformTypeIdentifiers
#if canImport(UIKit)
import UIKit
#endif

/// The folder import sheet every app shows (plan 3.5): "Looking in …", then the bar counted in groups with the file under it
/// and Stop, then the summary line, its notes and Show details. No native alerts. Keeps the screen awake while it runs and
/// puts back what it found after (Kubernetes keeps it awake itself in a practice run); cannot be swiped away while running.
public struct FolderImportSheet: View {
    @ObservedObject var run: FolderImportRun
    let onDone: () -> Void
    @State private var showDetails = false
    @State private var awake = AwakeHold()

    public init(run: FolderImportRun, onDone: @escaping () -> Void) {
        self.run = run
        self.onDone = onDone
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            switch run.phase {
            case .idle:
                EmptyView()
            case .listing(let found, let folder):
                Text(FolderImportWords.listing(found: found, folder: folder))
                    .accessibilityIdentifier(RoundhouseUIID.folderImportStatus)
                ProgressView()
                stopButton
            case .grouping(let done, let of):
                Text(FolderImportWords.grouping(done: done, of: of))
                    .accessibilityIdentifier(RoundhouseUIID.folderImportStatus)
                ProgressView(value: Double(done), total: Double(max(of, 1)))
                    .accessibilityIdentifier(RoundhouseUIID.folderImportBar)
                stopButton
            case .importing(let done, let of, let group, let file, let downloading):
                Text(FolderImportWords.importing(done: done, of: of, group: group))
                    .accessibilityIdentifier(RoundhouseUIID.folderImportStatus)
                ProgressView(value: Double(done), total: Double(max(of, 1)))
                    .accessibilityIdentifier(RoundhouseUIID.folderImportBar)
                if !file.isEmpty {
                    Text(downloading ? FolderImportWords.downloading(file) : (file as NSString).lastPathComponent)
                        .font(.footnote).foregroundStyle(RoundhouseTheme.dim).lineLimit(1).truncationMode(.middle)
                }
                stopButton
            case .finished(let s):
                summary(s)
            }
        }
        .padding(20)
        .frame(maxWidth: 520, alignment: .leading)
        .interactiveDismissDisabled(run.isRunning)
        .onAppear { keepAwake(run.isRunning) }
        .onChange(of: run.isRunning) { _, on in keepAwake(on) }
        .onDisappear { keepAwake(false) }
    }

    private var stopButton: some View {
        Button(run.stopping ? "Stopping after this one…" : "Stop") { run.stop() }
            .disabled(run.stopping)
            .accessibilityIdentifier(RoundhouseUIID.folderImportStop)
    }

    @ViewBuilder private func summary(_ s: FolderImportSummary) -> some View {
        Text(s.line).font(.headline)
            .accessibilityIdentifier(RoundhouseUIID.folderImportSummary)
        ForEach(Array(s.notes.enumerated()), id: \.offset) { _, n in
            Text(n).font(.subheadline).foregroundStyle(RoundhouseTheme.dim)
        }
        if !s.details.isEmpty {
            Button(showDetails ? "Hide details" : "Show details") { showDetails.toggle() }
                .accessibilityIdentifier(RoundhouseUIID.folderImportDetails)
            if showDetails {
                ScrollView {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(s.details) { d in
                            HStack(alignment: .firstTextBaseline) {
                                Text(d.title).lineLimit(1)
                                Spacer(minLength: 12)
                                Text(d.outcome).foregroundStyle(RoundhouseTheme.dim).multilineTextAlignment(.trailing)
                            }
                            .font(.footnote)
                        }
                    }
                }
                .frame(maxHeight: 320)
            }
        }
        HStack { Spacer(); Button("Done") { run.reset(); onDone() }.accessibilityIdentifier(RoundhouseUIID.folderImportDone) }
    }

    private func keepAwake(_ running: Bool) {
        #if canImport(UIKit)
        awake.update(running: running, get: { UIApplication.shared.isIdleTimerDisabled },
                     set: { UIApplication.shared.isIdleTimerDisabled = $0 })
        #endif
    }
}

/// The screen-awake switch while a run runs (code review a93fe46 item 11): set on when a run starts, the value found then
/// put back when it ends or the sheet goes; never touched when no run is going.
struct AwakeHold {
    private(set) var saved: Bool?

    mutating func update(running: Bool, get: () -> Bool, set: (Bool) -> Void) {
        if running {
            if saved == nil { saved = get(); set(true) }
        } else if let s = saved {
            set(s)
            saved = nil
        }
    }
}

extension View {
    /// The "Import a folder…" picker: the Files / Finder folder panel, several folders at once. It is hosted on its own
    /// background view, so a view that already has a `.fileImporter` (ImportHub, Piano's LibraryScreen, Kubernetes'
    /// ContentView) keeps both working: two on one view and the second never presents (review change 10). `onPick` gets
    /// the picked folders; the app starts its `FolderImportRun` with them (the run holds their access).
    public func folderImport(isPresented: Binding<Bool>, onPick: @escaping ([URL]) -> Void) -> some View {
        background(
            Color.clear
                .fileImporter(isPresented: isPresented, allowedContentTypes: [.folder], allowsMultipleSelection: true) { result in
                    if case .success(let urls) = result, !urls.isEmpty { onPick(urls) }
                }
                .accessibilityHidden(true)
        )
    }
}
