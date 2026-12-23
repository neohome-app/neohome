import SwiftUI

/// Onglet « Activité » : tout ce qui s'est passé dans la maison, et pourquoi.
struct ActivityView: View {
    @Environment(AppModel.self) private var model
    @State private var items: [ActivityItem]? = ScreenMemo.get("activity-1")
    @State private var days = 1
    @State private var filter: ActivityFilter = .all

    var body: some View {
        NeoScreen {
            Picker(tr("Période"), selection: $days) {
                Text("24 h").tag(1)
                Text(tr("3 jours")).tag(3)
                Text(tr("Semaine")).tag(7)
            }
            .pickerStyle(.segmented)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(ActivityFilter.allCases) { f in
                        Button(f.label) {
                            Haptics.tap()
                            filter = f
                        }
                        .buttonStyle(NeoChipStyle(selected: filter == f, tint: NeoStyle.ember))
                        .fixedSize()
                    }
                }
            }
            if let items {
                let shown = items.filter { filter.matches($0) }
                if shown.isEmpty {
                    EmptyNote(symbol: "clock", title: tr("Rien sur cette période"))
                } else {
                    ForEach(ActivityGrouping.days(shown)) { day in
                        VStack(alignment: .leading, spacing: 8) {
                            Text(day.title)
                                .font(NeoStyle.display(.headline, weight: .semibold))
                                .foregroundStyle(NeoStyle.ink2)
                                .accessibilityAddTraits(.isHeader)
                            ForEach(Array(day.items.enumerated()), id: \.offset) { entry in
                                row(entry.element)
                            }
                        }
                    }
                }
            } else if !model.offline {
                LoadingNote()
            }
        }
        .navigationTitle(tr("Activité"))
        .refreshable { await load(quiet: true) }
        .task(id: days) { await load(quiet: items != nil) }
    }

    private func load(quiet: Bool) async {
        let d = days
        if let list = await model.load(quiet: quiet, { try await model.api.activity(days: d) }) {
            items = list
            ScreenMemo.set("activity-\(d)", list)
        }
    }

    @ViewBuilder
    private func row(_ item: ActivityItem) -> some View {
        let content = ActivityRow(item: item)
        if let route = route(for: item.link) {
            NavigationLink(value: route) { content }
                .buttonStyle(PressableStyle())
        } else {
            content
        }
    }

    /// Lien du web (« #/appareils/trv-salon ») → écran de l'app.
    private func route(for link: String?) -> Route? {
        guard let link else { return nil }
        let parts = link.replacingOccurrences(of: "#/", with: "").split(separator: "/").map(String.init)
        guard let first = parts.first else { return nil }
        switch first {
        case "appareils": return parts.count > 1 ? .device(parts[1]) : .devices
        case "pieces": return parts.count > 1 ? .room(parts[1]) : nil
        case "automatismes": return .automations
        case "planning": return .planning
        case "energie": return .boiler
        case "alertes": return .alerts
        case "sante": return .health
        case "meteo": return .weather
        default: return nil
        }
    }
}

struct ActivityRow: View {
    let item: ActivityItem

    private var symbol: String {
        switch item.kind {
        case "command": return "slider.horizontal.3"
        case "automation": return "sparkles"
        case "alert": return "bell.fill"
        case "mode": return "house.fill"
        case "heating": return "thermometer.medium"
        case "account": return "person.fill"
        default: return "circle"
        }
    }

    private var statusSymbol: String? {
        switch item.status {
        case "ok": return "checkmark"
        case "error": return "exclamationmark.triangle.fill"
        case "skipped": return "minus"
        default: return nil
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(item.status == "error" ? NeoStyle.alert : NeoStyle.ink2)
                .frame(width: 32, height: 32)
                .background(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).fill(NeoStyle.background2))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(item.title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let why = item.why, !why.isEmpty {
                    Text(why)
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 6)
            VStack(alignment: .trailing, spacing: 4) {
                Text(Fmt.time(Fmt.date(ms: item.at)))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                if let statusSymbol {
                    Image(systemName: statusSymbol)
                        .font(.caption.weight(.bold))
                        .foregroundStyle(LevelStyle.color(item.status))
                        .accessibilityLabel(statusText)
                }
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(NeoStyle.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .stroke(item.status == "error" ? NeoStyle.alert.opacity(0.5) : NeoStyle.line, lineWidth: 1)
        )
        .accessibilityElement(children: .combine)
    }

    private var statusText: String {
        switch item.status {
        case "ok": return tr("fait")
        case "error": return tr("en échec")
        case "skipped": return tr("sauté")
        default: return ""
        }
    }
}
