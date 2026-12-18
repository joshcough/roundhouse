import SwiftUI
import WidgetKit

// Story #325: every surface's drawing, shared so the app's unit tests can render them (the extension adds only WidgetKit's
// wrappers: widgetURL, containerBackground, the Dynamic Island regions). Style guide: Night palette, SF Symbols, numbers
// in SF Rounded bold, a state colour always with a word, sentence case; the wordmark in gold mono.

enum WorkSymbol {
    static let working = "gearshape.2.fill"
    static let needs = "hand.raised.fill"
    static let forYou = "checklist"
}

/// The small all-caps brand line.
struct WorkBrand: View {
    var body: some View {
        Text(WorkWords.brand).font(.system(size: 11, weight: .semibold, design: .monospaced)).tracking(1.5)
            .foregroundStyle(WorkPalette.gold).accessibilityHidden(true)
    }
}

/// One number with its symbol and word: "3 working". `tint` colours the symbol and number when it is worth a look.
struct WorkCount: View {
    let value: Int
    let label: String
    let symbol: String
    var tint: Color = WorkPalette.text
    var size: CGFloat = 30
    /// Symbol and number on one line, the word under both (a narrow tile: the word gets the whole width).
    var stacked = false

    var body: some View {
        if stacked {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Image(systemName: symbol).font(.system(size: size * 0.55, weight: .semibold))
                        .foregroundStyle(value > 0 ? tint : WorkPalette.dim)
                    Text("\(value)").font(.system(size: size, weight: .bold, design: .rounded)).monospacedDigit()
                        .foregroundStyle(value > 0 ? tint : WorkPalette.dim)
                }
                Text(label).font(.footnote).foregroundStyle(WorkPalette.text).lineLimit(1).minimumScaleFactor(0.8)
            }
            .accessibilityElement(children: .combine)
        } else { row }
    }

    private var row: some View {
        HStack(alignment: .center, spacing: 8) {
            Image(systemName: symbol).font(.system(size: size * 0.55, weight: .semibold))
                .foregroundStyle(value > 0 ? tint : WorkPalette.dim).frame(width: size * 0.8)
            VStack(alignment: .leading, spacing: 0) {
                Text("\(value)").font(.system(size: size, weight: .bold, design: .rounded)).monospacedDigit()
                    .foregroundStyle(value > 0 ? tint : WorkPalette.dim)
                Text(label).font(.footnote).foregroundStyle(WorkPalette.text).lineLimit(1)
            }
        }
        .accessibilityElement(children: .combine)
    }
}

/// The updated line: "Updated 2 min ago", or "May be out of date" (warn) once the bridge stopped saying.
struct WorkUpdated: View {
    let date: Date
    var stale = false
    var body: some View {
        if stale {
            Label(WorkWords.stale, systemImage: "exclamationmark.triangle.fill").font(.caption).foregroundStyle(WorkPalette.warn)
        } else {
            (Text("Updated ") + Text(date, style: .time)).font(.caption).foregroundStyle(WorkPalette.dim)
                .lineLimit(1)
        }
    }
}

// MARK: Live Activity

/// The Lock Screen's Live Activity (AC1): workers running and cards waiting, the names line only when turned on (AC4).
struct LockScreenActivityView: View {
    let state: WorkState
    var stale = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                WorkBrand()
                Spacer(minLength: 8)
                WorkUpdated(date: Date(timeIntervalSince1970: state.at), stale: stale)
            }
            HStack(spacing: 12) {
                WorkCount(value: state.working, label: WorkWords.workingLabel(state.working), symbol: WorkSymbol.working, tint: WorkPalette.ok)
                    .frame(maxWidth: .infinity, alignment: .leading)
                WorkCount(value: state.waiting, label: WorkWords.needsLabel(state.waiting), symbol: WorkSymbol.needs, tint: WorkPalette.warn)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if let d = state.detail {
                Text(d).font(.footnote).foregroundStyle(WorkPalette.text).lineLimit(1)
            }
        }
        .padding(16)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(WorkWords.spoken(working: state.working, waiting: state.waiting) + (state.detail.map { ". " + $0 } ?? ""))
    }
}

/// The Dynamic Island's compact left: workers running.
struct IslandLeading: View {
    let state: WorkState
    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: WorkSymbol.working).foregroundStyle(WorkPalette.ok)
            Text("\(state.working)").font(.system(.body, design: .rounded).weight(.bold)).monospacedDigit().foregroundStyle(.white)
        }
        .accessibilityElement(children: .ignore).accessibilityLabel("\(state.working) working")
    }
}

/// The Dynamic Island's compact right: cards waiting on him, or a quiet check when none.
struct IslandTrailing: View {
    let state: WorkState
    var body: some View {
        Group {
            if state.waiting > 0 {
                HStack(spacing: 4) {
                    Image(systemName: WorkSymbol.needs)
                    Text("\(state.waiting)").font(.system(.body, design: .rounded).weight(.bold)).monospacedDigit()
                }
                .foregroundStyle(WorkPalette.warn)
            } else {
                Image(systemName: "checkmark").foregroundStyle(WorkPalette.dim)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(state.waiting > 0 ? "\(state.waiting) \(WorkWords.needsLabel(state.waiting))" : "Nothing needs you")
    }
}

/// The Dynamic Island's minimal (another app's activity shares it): what matters most, one symbol and number.
struct IslandMinimal: View {
    let state: WorkState
    var body: some View {
        if state.waiting > 0 {
            HStack(spacing: 2) { Image(systemName: WorkSymbol.needs); Text("\(state.waiting)").monospacedDigit() }
                .font(.caption.weight(.bold)).foregroundStyle(WorkPalette.warn)
                .accessibilityElement(children: .ignore).accessibilityLabel("\(state.waiting) \(WorkWords.needsLabel(state.waiting))")
        } else {
            HStack(spacing: 2) { Image(systemName: WorkSymbol.working); Text("\(state.working)").monospacedDigit() }
                .font(.caption.weight(.bold)).foregroundStyle(WorkPalette.ok)
                .accessibilityElement(children: .ignore).accessibilityLabel("\(state.working) working")
        }
    }
}

/// The Dynamic Island, expanded (a long press): the two numbers either side, the names line or a hint below.
struct IslandExpandedLeading: View {
    let state: WorkState
    var body: some View {
        WorkCount(value: state.working, label: WorkWords.workingLabel(state.working), symbol: WorkSymbol.working, tint: WorkPalette.ok, size: 26)
            .padding(.leading, 4)
    }
}
struct IslandExpandedTrailing: View {
    let state: WorkState
    var body: some View {
        WorkCount(value: state.waiting, label: WorkWords.needsLabel(state.waiting), symbol: WorkSymbol.needs, tint: WorkPalette.warn, size: 26)
            .padding(.trailing, 4)
    }
}
struct IslandExpandedBottom: View {
    let state: WorkState
    var stale = false
    var body: some View {
        HStack {
            if let d = state.detail { Text(d).font(.footnote).foregroundStyle(.white).lineLimit(1) }
            else { Text(state.waiting > 0 ? "Tap to answer" : "Tap to see the work").font(.footnote).foregroundStyle(WorkPalette.dim) }
            Spacer(minLength: 8)
            WorkUpdated(date: Date(timeIntervalSince1970: state.at), stale: stale)
        }
        .padding(.horizontal, 4)
    }
}

// MARK: Widgets

/// No numbers yet (never opened, or no App Group): what to do.
struct WorkNoData: View {
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            WorkBrand()
            Text(WorkWords.noData).font(.footnote).foregroundStyle(WorkPalette.text).fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// Home Screen, small: the three numbers; one tap opens the cards when any wait, else Work.
struct SmallWidgetView: View {
    let snap: WorkSnapshot?
    var body: some View {
        if let s = snap {
            VStack(alignment: .leading, spacing: 6) {
                WorkBrand()
                Spacer(minLength: 0)
                WorkCount(value: s.working, label: WorkWords.workingLabel(s.working), symbol: WorkSymbol.working, tint: WorkPalette.ok, size: 22)
                WorkCount(value: s.waiting, label: WorkWords.needsLabel(s.waiting), symbol: WorkSymbol.needs, tint: WorkPalette.warn, size: 22)
                WorkCount(value: s.forYou, label: WorkWords.forYouLabel(s.forYou), symbol: WorkSymbol.forYou, tint: WorkPalette.text, size: 22)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(WorkWords.spoken(working: s.working, waiting: s.waiting, forYou: s.forYou))
        } else { WorkNoData() }
    }
}

/// Home Screen, medium: three tiles, each a link to its lane (Work, the cards, To do), and the names line when on.
struct MediumWidgetView: View {
    let snap: WorkSnapshot?
    var body: some View {
        if let s = snap {
            VStack(alignment: .leading, spacing: 8) {
                HStack { WorkBrand(); Spacer(minLength: 8); WorkUpdated(date: s.date) }
                HStack(spacing: 8) {
                    tile(.work, WorkCount(value: s.working, label: WorkWords.workingLabel(s.working), symbol: WorkSymbol.working, tint: WorkPalette.ok, size: 24, stacked: true))
                    tile(.cards, WorkCount(value: s.waiting, label: WorkWords.needsLabel(s.waiting), symbol: WorkSymbol.needs, tint: WorkPalette.warn, size: 24, stacked: true))
                    tile(.todos, WorkCount(value: s.forYou, label: WorkWords.forYouLabel(s.forYou), symbol: WorkSymbol.forYou, tint: WorkPalette.text, size: 24, stacked: true))
                }
                if let d = s.detail { Text(d).font(.caption).foregroundStyle(WorkPalette.text).lineLimit(1) }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        } else { WorkNoData() }
    }
    private func tile(_ link: WorkLink, _ content: some View) -> some View {
        Link(destination: link.url) {
            content.padding(.horizontal, 8).padding(.vertical, 8).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 10).fill(WorkPalette.panel2)
                    .overlay(RoundedRectangle(cornerRadius: 10).stroke(WorkPalette.grid, lineWidth: 1)))
        }
    }
}

/// Lock Screen, rectangular: the brand line and the counts in words (the system tints it; no colour carries meaning).
struct RectangularWidgetView: View {
    let snap: WorkSnapshot?
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("Roundhouse").font(.headline).widgetAccentable()
            if let s = snap {
                Label(WorkWords.line(working: s.working, waiting: s.waiting), systemImage: s.waiting > 0 ? WorkSymbol.needs : WorkSymbol.working)
                    .font(.caption).lineLimit(1)
                Text("\(s.forYou) \(WorkWords.forYouLabel(s.forYou))").font(.caption).lineLimit(1)
            } else {
                Text("Open the app once").font(.caption)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// Lock Screen, circular: cards waiting when any (a raised hand), else workers running (gears).
struct CircularWidgetView: View {
    let snap: WorkSnapshot?
    var body: some View {
        let waiting = snap?.waiting ?? 0, working = snap?.working ?? 0
        VStack(spacing: 0) {
            Image(systemName: waiting > 0 ? WorkSymbol.needs : WorkSymbol.working).font(.system(size: 14, weight: .semibold))
            Text(snap == nil ? "-" : "\(waiting > 0 ? waiting : working)").font(.system(size: 20, weight: .bold, design: .rounded)).monospacedDigit()
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(snap == nil ? "Roundhouse: open the app once" : WorkWords.spoken(working: working, waiting: waiting))
    }
}

/// Lock Screen, inline (above the clock): one line of words.
struct InlineWidgetView: View {
    let snap: WorkSnapshot?
    var body: some View {
        Text(snap.map { WorkWords.line(working: $0.working, waiting: $0.waiting) } ?? "Roundhouse")
    }
}

