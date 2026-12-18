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

/// The app's name, sentence case in `text` (style guide: only the real wordmark is drawn differently).
struct WorkBrand: View {
    var body: some View {
        Text(WorkWords.brand).font(.subheadline.weight(.semibold)).foregroundStyle(WorkPalette.text).accessibilityHidden(true)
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

/// The updated line: "Updated 11:48 PM", or "Last updated 11:48 PM" in warn with a triangle once the numbers are old.
struct WorkUpdated: View {
    let date: Date
    var stale = false
    /// A narrow place (the small widget): old numbers show the triangle and the time only, so the time is never cut.
    var short = false
    var body: some View {
        if stale {
            Label { short ? Text(date, style: .time) : Text(WorkWords.stale) + Text(date, style: .time) } icon: { Image(systemName: "exclamationmark.triangle.fill") }
                .font(.caption).foregroundStyle(WorkPalette.warn).lineLimit(1)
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
            } else {
                Text(WorkWords.hint(waiting: state.waiting)).font(.footnote).foregroundStyle(WorkPalette.dim)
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
    /// The name and the time in one row, then the names line or the hint (the expanded island has no app icon of its own).
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                WorkBrand()
                Spacer(minLength: 8)
                WorkUpdated(date: Date(timeIntervalSince1970: state.at), stale: stale)
            }
            if let d = state.detail { Text(d).font(.footnote).foregroundStyle(.white).lineLimit(1) }
            else { Text(WorkWords.hint(waiting: state.waiting)).font(.footnote).foregroundStyle(WorkPalette.dim) }
        }
        .padding(.horizontal, 4).padding(.top, 4).padding(.bottom, 8)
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

/// One line of a small widget: symbol, number, word ("3 working").
struct WorkLine: View {
    let value: Int
    let label: String
    let symbol: String
    var tint: Color = WorkPalette.text
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Image(systemName: symbol).font(.system(size: 13, weight: .semibold)).frame(width: 20)
                .foregroundStyle(value > 0 ? tint : WorkPalette.dim)
            Text("\(value)").font(.system(size: 22, weight: .bold, design: .rounded)).monospacedDigit()
                .foregroundStyle(value > 0 ? tint : WorkPalette.dim)
            Text(label).font(.footnote).foregroundStyle(WorkPalette.text).lineLimit(1).minimumScaleFactor(0.8)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Whether a widget's numbers are old (the app and the bridge stopped saying) at `now`.
func workIsStale(_ s: WorkSnapshot, now: Date) -> Bool { now.timeIntervalSince(s.date) > WorkWords.widgetStaleAfter }

/// Home Screen, small: the three numbers, one per line, and when they were heard; one tap opens the cards when any wait,
/// else Work.
struct SmallWidgetView: View {
    let snap: WorkSnapshot?
    var now = Date()
    var body: some View {
        if let s = snap {
            VStack(alignment: .leading, spacing: 4) {
                WorkBrand()
                Spacer(minLength: 0)
                WorkLine(value: s.working, label: WorkWords.workingLabel(s.working), symbol: WorkSymbol.working, tint: WorkPalette.ok)
                WorkLine(value: s.waiting, label: WorkWords.needsLabel(s.waiting), symbol: WorkSymbol.needs, tint: WorkPalette.warn)
                WorkLine(value: s.forYou, label: WorkWords.forYouLabel(s.forYou), symbol: WorkSymbol.forYou, tint: WorkPalette.text)
                Spacer(minLength: 0)
                WorkUpdated(date: s.date, stale: workIsStale(s, now: now), short: true)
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
    var now = Date()
    var body: some View {
        if let s = snap {
            VStack(alignment: .leading, spacing: 8) {
                HStack { WorkBrand(); Spacer(minLength: 8); WorkUpdated(date: s.date, stale: workIsStale(s, now: now)) }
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
                counts(s).font(.caption).lineLimit(1).minimumScaleFactor(0.8)
                Text("\(s.forYou) \(WorkWords.forYouLabel(s.forYou))").font(.caption).lineLimit(1)
            } else {
                Text("Open the app once").font(.caption)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    /// "3 working · ✋ 1 needs you": the hand sits with the number it means.
    private func counts(_ s: WorkSnapshot) -> Text {
        let hand = Text(Image(systemName: WorkSymbol.needs)) + Text(" \(s.waiting) \(WorkWords.needsLabel(s.waiting))")
        switch (s.working > 0, s.waiting > 0) {
        case (true, true): return Text("\(s.working) working \u{00B7} ") + hand
        case (true, false): return Text("\(s.working) working")
        case (false, true): return hand
        case (false, false): return Text("Nothing running")
        }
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

