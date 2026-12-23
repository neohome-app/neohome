import SwiftUI

/// Météo façon télé (1.21) : maintenant, soleil, lune ; heure par heure du jour choisi ; 16 jours en tuiles.
struct WeatherView: View {
    @Environment(AppModel.self) private var model
    @State private var report: WeatherReport? = ScreenMemo.get("weather")
    @State private var failed: String?
    @State private var selected = 0

    var body: some View {
        NeoScreen {
            if let w = report {
                WeatherTopCards(w: w, day: selected)
                outlook(w)
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle(tr("Heure par heure"), subtitle: selected == 0 ? tr("les prochaines heures") : DayLabel.relative(w.daily[selected].date, index: selected))
                    let strip = dayHours(w)
                    if strip.isEmpty {
                        Text(tr("Pas de détail heure par heure pour ce jour.")).font(.subheadline).foregroundStyle(NeoStyle.ink2)
                    } else {
                        WeatherHourStrip(hours: strip)
                    }
                }
                VStack(alignment: .leading, spacing: 10) {
                    SectionTitle(tr("\(w.daily.count) jours"), subtitle: tr("touche un jour pour son détail"))
                    WeatherDayTiles(days: w.daily, selected: $selected)
                }
                if !hours(w).isEmpty {
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle(tr("Prochaines 48 heures"))
                        WeatherHoursChart(hours: hours(w))
                    }
                    .neoCard()
                }
                Text(tr("Prévisions \(w.model ?? "Open-Meteo") via Open-Meteo\(w.fetchedAt.map { tr(", mises à jour à \(Fmt.time(Fmt.date(ms: $0)))") } ?? "")."))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            } else if let failed {
                EmptyNote(symbol: "cloud", title: failed, text: nil) {
                    Task { @MainActor in await load() }
                }
            } else if !model.offline {
                LoadingNote(text: tr("Lecture des prévisions…"))
            }
        }
        .navigationTitle(tr("Météo"))
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let fresh = try await model.api.weather()
            report = fresh
            ScreenMemo.set("weather", fresh)
            failed = nil
            model.offline = false
        } catch {
            if report != nil { return }
            if let api = error as? APIError, case .server(_, let message) = api {
                failed = message
            } else {
                model.report(error)
                failed = error.userMessage
            }
        }
    }

    /// Les heures du jour choisi (aujourd'hui : les 24 prochaines).
    private func dayHours(_ w: WeatherReport) -> [WeatherHour] {
        let from = Date().timeIntervalSince1970 * 1000 - 3_600_000
        if selected == 0 { return Array(w.hourly.filter { $0.t >= from }.prefix(24)) }
        guard w.daily.indices.contains(selected) else { return [] }
        let key = w.daily[selected].date
        return w.hourly.filter { WxFmt.dayKey($0.t) == key }
    }

    private func hours(_ w: WeatherReport) -> [WeatherHour] {
        let from = Date().timeIntervalSince1970 * 1000 - 3_600_000
        return Array(w.hourly.filter { $0.t >= from }.prefix(48))
    }

    @ViewBuilder
    private func outlook(_ w: WeatherReport) -> some View {
        let o = w.outlook
        let frost = o?.frostDays ?? []
        let snow = o?.snowCm ?? 0
        if !frost.isEmpty || snow > 0 {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: "snowflake")
                    .accessibilityHidden(true)
                Text(outlookText(w, frost: frost, snow: snow))
                    .font(.subheadline.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .foregroundStyle(o?.level == "warning" ? NeoStyle.alert : NeoStyle.glacier)
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                    .fill(o?.level == "warning" ? NeoStyle.alertSoft : NeoStyle.glacierSoft)
            )
            .accessibilityElement(children: .combine)
        }
    }

    private func outlookText(_ w: WeatherReport, frost: [WeatherDayValue], snow: Double) -> String {
        var text = ""
        if !frost.isEmpty {
            text += tr("Gel prévu \(frost.count) jour\(frost.count > 1 ? "s" : "") sur 7")
            if let coldest = w.outlook?.coldest, let tmin = coldest.tmin {
                let index = w.daily.firstIndex(where: { $0.date == coldest.date }) ?? 2
                let day = DayLabel.relative(coldest.date, index: index)
                // En anglais, le jour de la semaine garde sa majuscule.
                text += tr(", jusqu'à \(Fmt.degrees(tmin)) (\(L10n.lang == "en" && index > 1 ? day : midSentence(day)))")
            }
            text += ". "
        }
        if snow > 0 { text += tr("Neige attendue : environ \(Fmt.number(snow, compact: true)) cm. ") }
        return text + tr("Pense au hors-gel si la maison reste vide.")
    }
}

/// Santé : ce qui demande de l'attention (appareils, liaisons, système) et les piles à changer.
struct HealthView: View {
    @Environment(AppModel.self) private var model
    @State private var report: HealthReport? = ScreenMemo.get("health")

    private struct HealthGroup: Identifiable {
        var id: String
        var label: String
        var empty: String
    }

    private let groups = [
        HealthGroup(id: "appareils", label: tr("Appareils"), empty: tr("Tous les appareils répondent et aucune pile n'est faible.")),
        HealthGroup(id: "liaisons", label: tr("Liaisons"), empty: tr("Rien à signaler.")),
        HealthGroup(id: "systeme", label: tr("Système"), empty: tr("Rien à signaler.")),
    ]

    var body: some View {
        NeoScreen {
            if let r = report {
                banner(r)
                let batteries = r.batteries ?? []
                if !batteries.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        SectionTitle(tr("Piles à changer"))
                        ForEach(batteries) { b in
                            NavigationLink(value: Route.device(b.deviceId)) {
                                CardRow(symbol: "battery.25", tint: b.urgent == true ? NeoStyle.alert : NeoStyle.amber, title: b.name,
                                        subtitle: [b.room, b.what, b.rechargeable == true ? tr("à recharger (câble USB)") : nil].compactMap { $0 }.joined(separator: " · ")) {
                                    Pill(text: "\(Int(b.value.rounded())) %", color: b.urgent == true ? NeoStyle.alert : NeoStyle.amber)
                                }
                            }
                            .buttonStyle(PressableStyle())
                        }
                    }
                }
                ForEach(groups) { group in
                    VStack(alignment: .leading, spacing: 8) {
                        SectionTitle(group.label)
                        let items = r.items.filter { $0.group == group.id }
                        if items.isEmpty {
                            CardRow(symbol: "checkmark.circle.fill", tint: NeoStyle.moss, title: group.empty)
                        }
                        ForEach(items) { item in
                            HealthRow(item: item)
                        }
                    }
                }
            } else if !model.offline {
                LoadingNote(text: tr("Vérification…"))
            }
        }
        .navigationTitle(tr("Santé"))
        .refreshable { await load(quiet: false) }
        .task { await load(quiet: report != nil) }
    }

    private func load(quiet: Bool) async {
        if let fresh = await model.load(quiet: quiet, { try await model.api.health() }) {
            report = fresh
            ScreenMemo.set("health", fresh)
        }
    }

    private func banner(_ r: HealthReport) -> some View {
        let color = LevelStyle.color(r.level)
        return HStack(alignment: .top, spacing: 12) {
            Image(systemName: LevelStyle.symbol(r.level))
                .font(.largeTitle)
                .foregroundStyle(color)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                Text(r.summary)
                    .font(NeoStyle.display(.title3))
                    .foregroundStyle(NeoStyle.ink)
                Text(r.issues == 0 ? tr("Rien à faire pour l'instant.") : tr("Le plus urgent est en haut de chaque liste, avec ce qu'il faut faire."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                Text(tr("Vérifié à \(Fmt.time(Fmt.date(ms: r.at)))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
            Spacer(minLength: 0)
        }
        .neoCard(tint: r.level == "ok" ? nil : color.opacity(0.6))
        .accessibilityElement(children: .combine)
    }
}

struct HealthRow: View {
    let item: HealthItem

    private var word: String? {
        switch item.level {
        case "info": return tr("À savoir")
        case "warn": return tr("À regarder")
        case "alert": return tr("Urgent")
        default: return nil
        }
    }

    var body: some View {
        CardRow(symbol: LevelStyle.symbol(item.level), tint: LevelStyle.color(item.level), title: item.title,
                subtitle: item.detail + (item.action.map { tr("\nÀ faire : \($0)") } ?? "")) {
            if let word {
                Pill(text: word, color: LevelStyle.color(item.level))
            }
        }
        .accessibilityElement(children: .combine)
    }
}
