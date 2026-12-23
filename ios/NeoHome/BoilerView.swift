import SwiftUI

/// Chaudière : tout ce que la prise dit du brûleur (page « Chaudière » du web).
struct BoilerView: View {
    @Environment(AppModel.self) private var model
    @State private var report: BoilerReport? = ScreenMemo.get("boiler")
    @State private var failed: String?
    @State private var alert: BoilerAlert?
    @State private var fuel: FuelReport? = ScreenMemo.get("fuel")
    @State private var relief: ReliefStatus? = ScreenMemo.get("relief")

    var body: some View {
        NeoScreen {
            if let report {
                states(report)
                verdict(report)
                if fuel != nil {
                    FuelCard(report: Binding(get: { fuel! }, set: { fuel = $0 }))
                }
                lastHour(report)
                restOrBurn(report)
                alertCard
                reliefCard
                history(report)
                if let days = report.daily, days.count > 1 {
                    VStack(alignment: .leading, spacing: 12) {
                        SectionTitle(tr("Jour par jour"), subtitle: tr("Nombre d'allumages"))
                        DayBarChart(bars: days.enumerated().map { BarValue(id: $0.offset, label: DayLabel.short($0.element.day), value: $0.element.cycles) },
                                    color: NeoStyle.glacier, unit: "")
                        Text(days.map { tr("\(DayLabel.short($0.day)) : \(Fmt.number($0.burnHours, compact: true)) h de brûleur") }.joined(separator: " · "))
                            .font(.caption)
                            .foregroundStyle(NeoStyle.ink3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .neoCard()
                }
                how(report)
            } else if let failed {
                EmptyNote(symbol: "flame", title: failed, text: nil) {
                    Task { @MainActor in await load() }
                }
            } else if !model.offline {
                LoadingNote()
            }
        }
        .navigationTitle(tr("Chaudière"))
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let fresh = try await model.api.boiler()
            report = fresh
            ScreenMemo.set("boiler", fresh)
            failed = nil
            if alert == nil { alert = fresh.alert }
            model.offline = false
            if let fuelReport = await model.load(quiet: true, { try await model.api.fuel() }) {
                fuel = fuelReport
                ScreenMemo.set("fuel", fuelReport)
            }
            if let reliefStatus = await model.load(quiet: true, { try await model.api.relief() }) {
                relief = reliefStatus
                ScreenMemo.set("relief", reliefStatus)
            }
        } catch {
            if report == nil {
                if let api = error as? APIError, case .server(_, let message) = api {
                    failed = message
                } else {
                    model.report(error)
                    failed = error.userMessage
                }
            }
        }
    }

    // MARK: Les trois réponses simples

    private func states(_ r: BoilerReport) -> some View {
        HStack(spacing: 8) {
            StatTile(label: tr("Courant"), value: r.powered == false ? tr("Non") : tr("Oui"),
                     detail: r.plugOn == false ? tr("prise coupée") : (r.powered == false ? tr("aucune conso") : tr("alimentée")),
                     color: r.powered == false ? NeoStyle.alert : NeoStyle.moss)
            StatTile(label: tr("Brûleur"), value: r.burnerOn == true ? tr("ACTIF") : tr("INACTIF"),
                     detail: r.since.map { Fmt.since(Fmt.date(ms: $0)) },
                     color: r.burnerOn == true ? NeoStyle.ember : NeoStyle.ink2)
            StatTile(label: tr("Conso."), value: Fmt.watts(r.watts),
                     detail: r.burnerOn == true ? tr("en chauffe") : (r.powered == false ? nil : tr("au repos")))
        }
    }

    private func verdict(_ r: BoilerReport) -> some View {
        let bad = r.health == "no-heat" || r.health == "ignition-failures" || r.health == "off"
        let color: Color = bad ? NeoStyle.alert : (r.health == "short-cycling" ? NeoStyle.amber : NeoStyle.moss)
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                Text(r.verdict ?? r.headline ?? "")
                    .font(NeoStyle.display(.headline))
                    .foregroundStyle(NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Pill(text: BoilerText.health(r.health), color: color)
            }
            Text((r.detail ?? "") + (r.demand == true ? tr(" La maison demande de la chaleur en ce moment.") : ""))
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .neoCard(tint: bad ? NeoStyle.alert : nil)
    }

    // MARK: La dernière heure

    private func lastHour(_ r: BoilerReport) -> some View {
        let n = r.lastHour?.starts?.count ?? Int(r.lastHour?.cycles ?? 0)
        let hasPower = !(r.powerHour ?? []).isEmpty || r.powerHourStart != nil
        return VStack(alignment: .leading, spacing: 12) {
            SectionTitle(tr("La dernière heure"),
                         subtitle: tr("\(n) allumage\(n > 1 ? "s" : "") · \(BoilerText.duration(minutes: r.lastHour?.burnMinutes ?? 0)) de flamme"))
            if hasPower {
                BoilerHourChart(report: r)
                ChartLegend(items: [
                    ChartLegend.Item(color: NeoStyle.ember.opacity(0.4), text: tr("Brûleur actif"), dashed: false),
                    ChartLegend.Item(color: NeoStyle.ember, text: tr("Allumage"), dashed: true),
                    ChartLegend.Item(color: NeoStyle.ink2, text: tr("Puissance (W)"), dashed: false),
                ])
            } else {
                Text(tr("Pas de mesure sur la dernière heure."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
            }
        }
        .neoCard()
    }

    private func restOrBurn(_ r: BoilerReport) -> some View {
        let idle = r.consumption?.idleW ?? r.thresholds?.levels?.standby
        let active = r.consumption?.activeW ?? r.thresholds?.levels?.burn
        return VStack(alignment: .leading, spacing: 12) {
            SectionTitle(tr("Repos ou chauffe ?"), subtitle: tr("Moyennes sur 24 h"))
            HStack(spacing: 8) {
                StatTile(label: tr("Brûleur inactif"), value: Fmt.watts(idle), color: NeoStyle.glacier)
                StatTile(label: tr("Brûleur actif"), value: Fmt.watts(active), color: NeoStyle.ember)
                StatTile(label: tr("Maintenant"), value: Fmt.watts(r.watts))
            }
            if let burnMin = r.thresholds?.burnMin {
                Text(tr("Brûleur compté actif au-dessus de \(Fmt.watts(burnMin))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
        }
        .neoCard()
    }

    // MARK: L'alerte

    @ViewBuilder
    private var alertCard: some View {
        if let a = alert {
            VStack(alignment: .leading, spacing: 12) {
                Toggle(isOn: Binding(get: { a.enabled }, set: { v in save(BoilerAlert(enabled: v, hours: a.hours, onlyWhenDemand: a.onlyWhenDemand, noPower: a.noPower)) })) {
                    Label(tr("M'alerter"), systemImage: "bell.badge.fill")
                        .font(NeoStyle.display(.headline))
                        .foregroundStyle(NeoStyle.ink)
                }
                .tint(NeoStyle.ember)
                Text(tr("Si le brûleur n'a pas démarré depuis plus de"))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                Stepper(value: Binding(get: { a.hours }, set: { v in save(BoilerAlert(enabled: true, hours: v, onlyWhenDemand: a.onlyWhenDemand, noPower: a.noPower)) }),
                        in: 0.5...72, step: a.hours < 3 ? 0.5 : 1) {
                    Text("\(Fmt.number(a.hours, compact: true)) h")
                        .font(.headline)
                        .foregroundStyle(NeoStyle.ink)
                }
                .accessibilityValue(tr("\(Fmt.number(a.hours, compact: true)) heures"))
                Toggle(tr("Seulement quand une pièce demande de la chaleur"), isOn: Binding(get: { a.onlyWhenDemand }, set: { v in
                    save(BoilerAlert(enabled: a.enabled, hours: a.hours, onlyWhenDemand: v, noPower: a.noPower))
                }))
                .tint(NeoStyle.ember)
                Toggle(tr("M'alerter aussi si la chaudière n'a plus de courant"), isOn: Binding(get: { a.noPower }, set: { v in
                    save(BoilerAlert(enabled: a.enabled, hours: a.hours, onlyWhenDemand: a.onlyWhenDemand, noPower: v))
                }))
                .tint(NeoStyle.ember)
            }
            .font(.subheadline)
            .foregroundStyle(NeoStyle.ink)
            .disabled(model.busy)
            .neoCard()
        }
    }

    private func save(_ next: BoilerAlert) {
        let previous = alert
        alert = next
        Task { @MainActor in
            let message = next.enabled ? tr("Alerte réglée : brûleur arrêté plus de \(Fmt.number(next.hours, compact: true)) h") : tr("Alerte brûleur désactivée")
            let ok = await model.act(message) {
                try await model.api.saveBoilerAlert(next)
            }
            if !ok { alert = previous }
        }
    }

    // MARK: Radiateur de décharge

    @ViewBuilder
    private var reliefCard: some View {
        if let r = relief, let candidates = r.candidates, !candidates.isEmpty {
            let current = candidates.first { $0.id == r.deviceId }
            VStack(alignment: .leading, spacing: 12) {
                SectionTitleInfo(tr("Radiateur de décharge"), info: tr("Tant que la chaudière tourne, NeoHome garde ce radiateur ouvert quand tous les autres sont fermés, pour que l'eau circule toujours."))
                Menu {
                    Button(tr("Aucun")) { saveRelief(nil, name: nil) }
                    ForEach(candidates) { candidate in
                        Button(reliefLabel(candidate)) { saveRelief(candidate.id, name: candidate.name) }
                    }
                } label: {
                    HStack(spacing: 4) {
                        Text(current?.name ?? tr("Aucun"))
                            .font(.subheadline.weight(.semibold))
                        Image(systemName: "chevron.up.chevron.down")
                            .font(.caption2)
                    }
                    .foregroundStyle(NeoStyle.ember)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Capsule().fill(NeoStyle.emberSoft))
                }
                .disabled(model.busy || !model.isAdmin)
                .accessibilityLabel(tr("Radiateur de décharge : \(current?.name ?? tr("aucun"))"))
                if let text = r.text {
                    Text(text)
                        .font(.subheadline)
                        .foregroundStyle(r.phase == "blocked" ? NeoStyle.alert : NeoStyle.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .neoCard()
        }
    }

    private func reliefLabel(_ candidate: ReliefCandidate) -> String {
        var parts = [candidate.name]
        if let room = candidate.room, !room.isEmpty { parts.append(room) }
        if let battery = candidate.battery { parts.append(tr("pile \(Int(battery.rounded())) %")) }
        return parts.joined(separator: " · ")
    }

    private func saveRelief(_ id: String?, name: String?) {
        Task { @MainActor in
            let message = name.map { tr("Radiateur de décharge : \($0)") } ?? tr("Radiateur de décharge désactivé")
            _ = await model.act(message) {
                relief = try await model.api.saveRelief(deviceId: id)
            }
        }
    }

    // MARK: Historique

    private func history(_ r: BoilerReport) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(tr("Les dernières 24 heures"))
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                StatTile(label: tr("Allumages aujourd'hui"), value: "\(Int(r.today?.cycles ?? 0))")
                StatTile(label: tr("Brûleur actif aujourd'hui"), value: BoilerText.duration(minutes: r.today?.burnMinutes ?? 0))
                StatTile(label: tr("Par allumage"), value: (r.today?.avgCycleMinutes).map { tr("\(Fmt.number($0, compact: true)) min") } ?? "–")
                StatTile(label: tr("Dernier allumage"), value: r.lastStartAt.map { Fmt.ago(Fmt.date(ms: $0)) } ?? "–")
            }
            if let timeline = r.timeline, !timeline.isEmpty {
                TimelineStrip(segments: timeline)
                PhaseLegend()
            }
            if let power = r.power, !power.isEmpty {
                ValueLineChart(points: power, unit: "W", color: NeoStyle.ember, step: true, withDay: false, height: 180)
            }
        }
        .neoCard()
    }

    private func how(_ r: BoilerReport) -> some View {
        let levels = r.thresholds?.levels
        return DisclosureGroup {
            Text(tr("La prise mesure la puissance. NeoHome y a appris trois niveaux propres à ta chaudière : repos autour de \(Fmt.watts(levels?.standby)), brûleur actif autour de \(Fmt.watts(levels?.burn)), allumage jusqu'à \(Fmt.watts(levels?.ignition)). ")
                + (r.thresholds?.calibrated == true ? tr("Ces seuils sont recalculés chaque jour sur la dernière semaine.") : tr("Pas encore assez de mesures : valeurs par défaut.")))
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
        } label: {
            Text(tr("Comment NeoHome le sait"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(NeoStyle.ink)
        }
        .tint(NeoStyle.ink2)
        .neoCard()
    }
}

/// Frise des états du brûleur (sans courant, inactif, allumage, actif).
struct TimelineStrip: View {
    let segments: [BoilerSegment]

    static func color(_ phase: String) -> Color {
        switch phase {
        case "standby": return NeoStyle.glacier
        case "ignition": return Color(hex: 0xFFB020)
        case "burn": return NeoStyle.ember
        default: return NeoStyle.line2
        }
    }

    var body: some View {
        let start = segments.first?.start ?? 0
        let end = segments.last?.end ?? 1
        let total = Swift.max(1, end - start)
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                RoundedRectangle(cornerRadius: 4).fill(NeoStyle.background2)
                ForEach(segments, id: \.self) { s in
                    Rectangle()
                        .fill(TimelineStrip.color(s.phase))
                        .frame(width: Swift.max(1, geo.size.width * CGFloat((s.end - s.start) / total)))
                        .offset(x: geo.size.width * CGFloat((s.start - start) / total))
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 4))
        }
        .frame(height: 22)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tr("Frise des états du brûleur depuis \(Fmt.time(Fmt.date(ms: start)))"))
    }
}

struct PhaseLegend: View {
    var body: some View {
        HStack(spacing: 10) {
            ForEach(["off", "standby", "ignition", "burn"], id: \.self) { phase in
                HStack(spacing: 4) {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(TimelineStrip.color(phase))
                        .frame(width: 10, height: 8)
                    Text(BoilerText.phase(phase))
                        .font(.caption2)
                        .foregroundStyle(NeoStyle.ink2)
                        .lineLimit(1)
                }
            }
        }
        .accessibilityHidden(true)
    }
}
