import SwiftUI
import WidgetKit
import ActivityKit

// Story #325: the widget extension. The Live Activity (Lock Screen and Dynamic Island, AC1) and the Home / Lock Screen
// widget (AC3). The drawing is in Shared/WorkViews.swift; this file wraps it for WidgetKit.

@main
struct RoundhouseWidgets: WidgetBundle {
    var body: some Widget {
        WorkWidget()
        WorkLiveActivity()
    }
}

// MARK: The Live Activity

struct WorkLiveActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: WorkActivityAttributes.self) { context in
            LockScreenActivityView(state: context.state, stale: context.isStale)
                .activityBackgroundTint(WorkPalette.panel)
                .activitySystemActionForegroundColor(WorkPalette.text)
                .widgetURL(WorkLink.main(waiting: context.state.waiting).url)
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) { IslandExpandedLeading(state: context.state) }
                DynamicIslandExpandedRegion(.trailing) { IslandExpandedTrailing(state: context.state) }
                DynamicIslandExpandedRegion(.bottom) { IslandExpandedBottom(state: context.state, stale: context.isStale) }
            } compactLeading: {
                IslandLeading(state: context.state)
            } compactTrailing: {
                IslandTrailing(state: context.state)
            } minimal: {
                IslandMinimal(state: context.state)
            }
            .widgetURL(WorkLink.main(waiting: context.state.waiting).url)
            .keylineTint(WorkPalette.accent)
        }
    }
}

// MARK: The widget

struct WorkEntry: TimelineEntry {
    let date: Date
    let snap: WorkSnapshot?
}

/// The numbers the app saved (WorkStore). The app reloads the timelines when they change (a status read while it is open, or
/// the bridge's background push); nothing here asks the bridge itself.
struct WorkProvider: TimelineProvider {
    func placeholder(in context: Context) -> WorkEntry { WorkEntry(date: Date(), snap: .sample) }
    func getSnapshot(in context: Context, completion: @escaping (WorkEntry) -> Void) {
        completion(WorkEntry(date: Date(), snap: context.isPreview ? (WorkStore.load() ?? .sample) : WorkStore.load()))
    }
    func getTimeline(in context: Context, completion: @escaping (Timeline<WorkEntry>) -> Void) {
        // a second entry when the numbers turn old, so the widget says "Last updated" even if nobody reloads it
        let now = Date(), snap = WorkStore.load()
        var entries = [WorkEntry(date: now, snap: snap)]
        if let s = snap, s.date.addingTimeInterval(WorkWords.widgetStaleAfter + 1) > now {
            entries.append(WorkEntry(date: s.date.addingTimeInterval(WorkWords.widgetStaleAfter + 1), snap: s))
        }
        completion(Timeline(entries: entries, policy: .never))
    }
}

struct WorkWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: WorkEntry

    var body: some View {
        content
            .widgetURL(WorkLink.main(waiting: entry.snap?.waiting ?? 0).url)
            .containerBackground(for: .widget) {
                if family == .systemSmall || family == .systemMedium { WorkPalette.panel } else { Color.clear }
            }
    }

    @ViewBuilder private var content: some View {
        switch family {
        case .systemMedium: MediumWidgetView(snap: entry.snap, now: entry.date)
        case .accessoryRectangular: RectangularWidgetView(snap: entry.snap)
        case .accessoryCircular: ZStack { AccessoryWidgetBackground(); CircularWidgetView(snap: entry.snap) }
        case .accessoryInline: InlineWidgetView(snap: entry.snap)
        default: SmallWidgetView(snap: entry.snap, now: entry.date)
        }
    }
}

struct WorkWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "RoundhouseWork", provider: WorkProvider()) { entry in
            WorkWidgetView(entry: entry)
        }
        .configurationDisplayName("Roundhouse")
        .description("Workers running, cards waiting on you, and your to-dos.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryRectangular, .accessoryCircular, .accessoryInline])
    }
}
