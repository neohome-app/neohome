import SwiftUI

/// Onglet « Énergie » : la chaudière en bref, la réserve de fioul, puis l'électricité (Linky)
/// et le contrat le moins cher.
struct EnergyView: View {
    @Environment(AppModel.self) private var model
    @State private var linky: LinkySummary? = ScreenMemo.get("linky")
    @State private var tariffs: TariffSimulation? = ScreenMemo.get("tariffs")
    @State private var fuel: FuelReport? = ScreenMemo.get("fuel")
    @State private var linkyMessage: String?
    @State private var loaded = false

    var body: some View {
        NeoScreen {
            // Tablette : le chauffage (chaudière, fioul) à gauche, l'électricité à droite.
            TwoColumns {
                if let home = model.home, let boiler = home.boiler {
                    NavigationLink(value: Route.boiler) {
                        BoilerCard(boiler: boiler, now: home.now.map { Fmt.date(ms: $0) } ?? Date())
                    }
                    .buttonStyle(PressableStyle())
                    .accessibilityHint(tr("Ouvre la page de la chaudière"))
                }
                // 1.23 : la réserve de fioul seulement pour une maison chauffée par une chaudière suivie
                // (ou qui a déjà noté des relevés) ; jamais sur une maison dont on ne connaît pas le chauffage.
                if let report = fuel, model.home?.boiler != nil || !report.isEmpty || !report.readings.isEmpty {
                    FuelCard(report: Binding(get: { fuel ?? report }, set: { fuel = $0 }))
                }
            } right: {
                electricity
                if let tariffs {
                    TariffCard(simulation: tariffs)
                }
            }
        }
        .navigationTitle(tr("Énergie"))
        .refreshable { await load() }
        .task { await load() }
    }

    private func load() async {
        do {
            let fresh = try await model.api.linky()
            linky = fresh
            ScreenMemo.set("linky", fresh)
            linkyMessage = nil
            model.offline = false
        } catch {
            if let api = error as? APIError, case .server(_, let message) = api {
                linkyMessage = message
            } else if linky == nil {
                model.report(error)
            }
        }
        if let simulation = await model.load(quiet: true, { try await model.api.tariffs() }) {
            tariffs = simulation
            ScreenMemo.set("tariffs", simulation)
        }
        if let fresh = await model.load(quiet: true, { try await model.api.fuel() }) {
            fuel = fresh
            ScreenMemo.set("fuel", fresh)
        }
        loaded = true
    }

    // MARK: Électricité

    @ViewBuilder
    private var electricity: some View {
        if let s = linky, s.configured {
            linkyStats(s)
            if let daily = s.daily, !daily.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    SectionTitle(tr("Jour par jour"), subtitle: tr("2 derniers mois"))
                    DateBarChart(points: daily, color: Color(hex: 0xF5B700), unit: "kWh")
                }
                .neoCard()
            }
            if let curve = s.curve, !curve.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    SectionTitle(tr("Courbe de charge"), subtitle: tr("Par demi-heure, 7 derniers jours"))
                    ValueLineChart(points: curve, unit: "W", color: Color(hex: 0xF5B700), step: true, withDay: true, height: 200)
                }
                .neoCard()
            }
            linkyFooter(s)
        } else if linky != nil || linkyMessage != nil {
            VStack(alignment: .leading, spacing: 10) {
                Label(tr("Électricité"), systemImage: "bolt.fill")
                    .font(NeoStyle.display(.headline))
                    .foregroundStyle(NeoStyle.ink)
                Text(linkyMessage ?? tr("Le compteur Linky n'est pas encore relié. Ça se fait une fois depuis l'app web (Électricité) : numéro de compteur et autorisation Enedis."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                if let url = model.webURL("#/electricite") {
                    Link(destination: url) {
                        Label(tr("Relier sur le site"), systemImage: "safari")
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(NeoStyle.ember)
                }
            }
            .neoCard()
        } else if !loaded && !model.offline {
            LoadingNote(text: tr("Lecture du compteur…"))
        }
    }

    private func linkyStats(_ s: LinkySummary) -> some View {
        let peak = s.maxPower?.last?.v
        let trend = s.trendPercent
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle(tr("Électricité"))
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                StatTile(label: s.lastDay.map { DayLabel.long($0.day) } ?? tr("Veille"),
                         value: Fmt.kwh(s.lastDay?.kWh),
                         detail: peak.map { tr("pic à \(Fmt.number($0 / 1000)) kVA") },
                         color: Color(hex: 0xF5B700))
                StatTile(label: tr("Ce mois-ci"), value: Fmt.kwh(s.monthKWh),
                         detail: trend.map { tr("\($0 > 0 ? "+" : "")\($0) % sur un an") })
                StatTile(label: tr("Depuis janvier"), value: Fmt.kwh(s.yearKWh))
                if let index = s.index {
                    StatTile(label: tr("Index compteur"), value: indexText(index), detail: indexDetail(index))
                }
            }
        }
    }

    private func indexText(_ index: LinkyIndex) -> String {
        if let total = index.value["Total"] { return Fmt.kwh(total.wh / 1000) }
        let sum = index.value.values.reduce(0) { $0 + $1.wh }
        return Fmt.kwh(sum / 1000)
    }

    private func indexDetail(_ index: LinkyIndex) -> String? {
        let parts = index.value.filter { $0.key != "Total" && !$0.key.lowercased().contains("saison") }
            .sorted { $0.key < $1.key }
            .map { "\(midSentence(L10n.shared.server($0.key))) \(Fmt.grouped($0.value.wh / 1000))" }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func linkyFooter(_ s: LinkySummary) -> some View {
        var text = tr("Compteur \(s.prm ?? "–")")
        if let since = s.since { text += tr(" · historique depuis le \(DayLabel.long(since))") }
        text += tr(" · données de la veille, publiées par Enedis vers 8 h")
        if let error = s.status?.lastError, !error.isEmpty {
            text += tr(" · dernière relève en échec : \(error)")
        } else if let ok = s.status?.lastOk {
            text += tr(" · relevé \(Fmt.ago(Fmt.date(ms: ok)))")
        }
        return Text(text)
            .font(.caption)
            .foregroundStyle(s.status?.lastError == nil ? NeoStyle.ink3 : NeoStyle.amber)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// « Quel contrat te coûte le moins ? » sur la consommation réelle (simulation du serveur).
struct TariffCard: View {
    let simulation: TariffSimulation

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            SectionTitle(tr("Quel contrat te coûte le moins ?"), subtitle: tr("Sur ta consommation réelle"))
            if simulation.ready, let options = simulation.now {
                let best = options.best
                ForEach(["base", "hc", "tempo"], id: \.self) { key in
                    let option = options.option(key)
                    let diff = option.total - options.base.total
                    HStack(alignment: .center, spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 4) {
                                if key == best {
                                    Image(systemName: "trophy.fill")
                                        .foregroundStyle(NeoStyle.amber)
                                        .accessibilityLabel(tr("Le moins cher"))
                                }
                                Text(TariffOptions.name(key))
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(NeoStyle.ink)
                            }
                            Text(tr("\(Fmt.euros(option.energyCost)) d'énergie + \(Fmt.euros(option.subscription)) d'abonnement"))
                                .font(.caption)
                                .foregroundStyle(NeoStyle.ink3)
                            if key != "base" {
                                Text(tr("\(diff < 0 ? "−" : "+")\(Fmt.euros(abs(diff))) par rapport à Base"))
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(diff < 0 ? NeoStyle.moss : NeoStyle.alert)
                            }
                        }
                        Spacer()
                        Text(Fmt.euros(option.total) + tr(" / an"))
                            .font(NeoStyle.display(.headline))
                            .foregroundStyle(key == best ? NeoStyle.moss : NeoStyle.ink)
                    }
                    .padding(10)
                    .background(
                        RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                            .fill(key == best ? NeoStyle.mossSoft : NeoStyle.background2)
                    )
                    .accessibilityElement(children: .combine)
                }
                Text(basisText)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                Text(simulation.reason ?? tr("Pas encore assez de relevés pour comparer."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .neoCard()
    }

    private var basisText: String {
        var parts: [String] = []
        if let b = simulation.basis {
            parts.append(tr("Calcul sur \(Int(b.days ?? 0)) jours relevés (\(Fmt.kwh(b.kWh)) par an)"))
        }
        if let hc = simulation.shares?.hc {
            parts.append(tr("\(Int((hc * 100).rounded())) % de ta consommation tombe en heures creuses"))
        }
        if let days = simulation.tempoDays {
            parts.append(tr("Jours Tempo : \(Int(days["1"] ?? 0)) bleus, \(Int(days["2"] ?? 0)) blancs, \(Int(days["3"] ?? 0)) rouges"))
        }
        return parts.joined(separator: ". ") + "."
    }
}
