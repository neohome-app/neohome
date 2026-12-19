import Charts
import SwiftUI

// Réserve de fioul : la carte (onglet Énergie, page Chaudière), l'écran complet (relevés et
// réglages), les fiches « Relever la jauge » / « Livraison de fioul » et le graphique.

/// Fiche ouverte depuis la carte.
enum FuelSheet: String, Identifiable {
    case reading
    case refill
    case settings

    var id: String { rawValue }
}

/// Carte « Réserve de fioul » : litres estimés, consommation par jour, date de la réserve,
/// jauge, graphique, et les deux boutons de saisie.
struct FuelCard: View {
    @Environment(AppModel.self) private var model
    @Binding var report: FuelReport
    /// Lien vers l'écran complet (masqué sur cet écran lui-même).
    var showsLink: Bool
    @State private var sheet: FuelSheet?

    init(report: Binding<FuelReport>, showsLink: Bool = true) {
        _report = report
        self.showsLink = showsLink
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            if let level = report.level {
                levelView(level)
                if let capacity = report.settings.capacity, capacity > 0 {
                    FuelGauge(fraction: level.liters / capacity, reserveFraction: report.settings.reserve / capacity, color: statusColor)
                }
                Text(report.summary)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
                details(level)
                if report.stale == true {
                    Text("Pas de relevé depuis plus de 30 jours : un coup d'œil à la jauge garde l'estimation juste.")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NeoStyle.amber)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let series = report.series, series.estimate.count > 1 || series.projection.count > 1 {
                    FuelChart(report: report)
                    ChartLegend(items: [
                        ChartLegend.Item(color: NeoStyle.ember, text: "Estimé", dashed: false),
                        ChartLegend.Item(color: NeoStyle.ember.opacity(0.6), text: "Prévu", dashed: true),
                        ChartLegend.Item(color: NeoStyle.ink, text: "Relevés", dashed: true),
                    ])
                }
            } else {
                Text(report.summary + " NeoHome calcule ensuite ce qui reste à partir du temps de marche du brûleur, mesuré par la prise de la chaudière.")
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if !model.isGuest {
                buttons
            }
            if showsLink && !report.readings.isEmpty {
                NavigationLink(value: Route.fuel) {
                    HStack {
                        Text("Relevés et réglages")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink2)
                        Spacer()
                        Chevron()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(PressableStyle())
            }
        }
        .neoCard(tint: report.status == "reserve" ? NeoStyle.alert : (report.status == "soon" ? NeoStyle.amber : nil))
        .sheet(item: $sheet) { kind in
            switch kind {
            case .settings:
                FuelSettingsSheet(report: $report)
            default:
                FuelEntrySheet(kind: kind, report: $report)
            }
        }
    }

    private var statusColor: Color {
        switch report.status {
        case "reserve": return NeoStyle.alert
        case "soon": return NeoStyle.amber
        default: return NeoStyle.moss
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline) {
            Label("Réserve de fioul", systemImage: "drop.fill")
                .font(NeoStyle.display(.headline))
                .foregroundStyle(NeoStyle.ink)
                .accessibilityAddTraits(.isHeader)
            Spacer(minLength: 8)
            if let text = FuelText.status(report.status) {
                Pill(text: text, color: report.status == "no-rate" ? NeoStyle.glacier : statusColor)
            }
        }
    }

    private func levelView(_ level: FuelLevel) -> some View {
        HStack(alignment: .lastTextBaseline, spacing: 10) {
            Text("≈" + Fmt.nbsp + FuelText.liters(level.liters))
                .font(NeoStyle.display(.largeTitle))
                .foregroundStyle(NeoStyle.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            if let pct = level.pct {
                Text(Fmt.percent(pct))
                    .font(NeoStyle.display(.title3, weight: .semibold))
                    .foregroundStyle(NeoStyle.ink2)
            }
            Spacer(minLength: 4)
            if let d7 = report.perDay?.d7 {
                Pill(text: FuelText.perDay(d7), color: NeoStyle.ember)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func details(_ level: FuelLevel) -> some View {
        var parts: [String] = []
        if let rate = report.rate, let value = rate.value {
            var text = "Débit du brûleur : \(FuelText.rate(value))"
            if rate.source == "override" {
                text += " (réglé à la main)"
            } else if let learned = rate.learned {
                text += " (appris : \(Fmt.number(learned.liters, compact: true)) L en \(Fmt.number(learned.hours, compact: true)) h de brûleur)"
            }
            parts.append(text)
        }
        var last = "Dernier relevé : \(FuelText.liters(level.anchor.liters)) le \(Fmt.dateTime(level.anchor.date))"
        if let h = level.burnHoursSince, h > 0 { last += ", \(Fmt.number(h, compact: true)) h de brûleur depuis" }
        parts.append(last)
        if let d3 = report.perDay?.d3, let d7 = report.perDay?.d7, d3 != d7 {
            parts.append("3 derniers jours : \(Fmt.number(d3, compact: true)) L/jour")
        }
        return Text(parts.joined(separator: " · "))
            .font(.caption)
            .foregroundStyle(NeoStyle.ink3)
            .fixedSize(horizontal: false, vertical: true)
    }

    private var buttons: some View {
        HStack(spacing: 8) {
            Button {
                Haptics.tap()
                sheet = .reading
            } label: {
                Label("Relever la jauge", systemImage: "gauge.with.dots.needle.33percent")
            }
            .buttonStyle(NeoChipStyle(selected: true, tint: NeoStyle.ember))
            Button {
                Haptics.tap()
                sheet = .refill
            } label: {
                Label("Livraison", systemImage: "truck.box.fill")
            }
            .buttonStyle(NeoChipStyle(selected: false))
            .accessibilityLabel("Livraison de fioul")
        }
        .disabled(model.busy)
    }
}

/// Jauge de la cuve, avec un trait à la réserve.
struct FuelGauge: View {
    let fraction: Double
    let reserveFraction: Double
    let color: Color

    var body: some View {
        GeometryReader { geo in
            let width = geo.size.width
            ZStack(alignment: .leading) {
                Capsule().fill(NeoStyle.background2)
                Capsule()
                    .fill(color)
                    .frame(width: Swift.max(6, width * CGFloat(Swift.min(1, Swift.max(0, fraction)))))
                Rectangle()
                    .fill(NeoStyle.ink3)
                    .frame(width: 2)
                    .offset(x: width * CGFloat(Swift.min(1, Swift.max(0, reserveFraction))))
            }
        }
        .frame(height: 10)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Cuve remplie à \(Int((fraction * 100).rounded())) pour cent")
    }
}

// MARK: - Graphique

/// Niveau estimé (trait), prévision (pointillés), relevés et livraisons (points), réserve (ligne).
struct FuelChart: View {
    let estimate: [TimedValue]
    let projection: [TimedValue]
    let readings: [TimedValue]
    let refills: [TimedValue]
    let reserve: Double
    let top: Double

    init(report: FuelReport) {
        let series = report.series
        estimate = TimedValue.list(series?.estimate ?? [])
        projection = TimedValue.list(series?.projection ?? [])
        let start = series?.estimate.first?.t ?? 0
        let shown = report.readings.filter { $0.at >= start }
        readings = shown.filter { !$0.isRefill }.enumerated().map { TimedValue(id: $0.offset, date: $0.element.date, value: $0.element.liters) }
        refills = shown.filter(\.isRefill).enumerated().map { TimedValue(id: $0.offset, date: $0.element.date, value: $0.element.liters) }
        reserve = report.settings.reserve
        let values = (series?.estimate ?? []).map(\.v) + report.readings.map(\.liters)
        let highest = values.max() ?? 0
        top = Swift.max(report.settings.capacity ?? 0, highest * 1.08, reserve * 2, 100)
    }

    var body: some View {
        Chart {
            estimateMarks
            projectionMarks
            readingMarks
            refillMarks
            RuleMark(y: .value("Réserve", reserve))
                .foregroundStyle(NeoStyle.ink3)
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
        }
        .chartYScale(domain: 0...top)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                    .foregroundStyle(NeoStyle.line)
                AxisValueLabel {
                    Text(value.as(Date.self).map { Fmt.dayMonth($0) } ?? "")
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                    .foregroundStyle(NeoStyle.line)
                AxisValueLabel {
                    Text(value.as(Double.self).map { Fmt.grouped($0) + " L" } ?? "")
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .frame(height: 200)
        .accessibilityLabel("Niveau de fioul estimé et prévision")
        .accessibilityValue(summary)
    }

    private var estimateMarks: some ChartContent {
        ForEach(estimate) { p in
            LineMark(x: .value("Date", p.date), y: .value("Litres", p.value), series: .value("Série", "Estimé"))
                .foregroundStyle(NeoStyle.ember)
                .lineStyle(StrokeStyle(lineWidth: 2.5))
        }
    }

    private var projectionMarks: some ChartContent {
        ForEach(projection) { p in
            LineMark(x: .value("Date", p.date), y: .value("Litres", p.value), series: .value("Série", "Prévu"))
                .foregroundStyle(NeoStyle.ember.opacity(0.7))
                .lineStyle(StrokeStyle(lineWidth: 2, dash: [6, 5]))
        }
    }

    private var readingMarks: some ChartContent {
        ForEach(readings) { p in
            PointMark(x: .value("Date", p.date), y: .value("Litres", p.value))
                .foregroundStyle(NeoStyle.ink)
                .symbolSize(36)
        }
    }

    private var refillMarks: some ChartContent {
        ForEach(refills) { p in
            PointMark(x: .value("Date", p.date), y: .value("Litres", p.value))
                .foregroundStyle(NeoStyle.moss)
                .symbolSize(44)
        }
    }

    private var summary: String {
        guard let now = estimate.last else { return "Pas encore d'estimation" }
        var text = "Environ \(FuelText.liters(now.value)) aujourd'hui"
        if let end = projection.last, projection.count > 1 {
            text += ", \(FuelText.liters(end.value)) prévus le \(Fmt.dayMonth(end.date))"
        }
        return text
    }
}

// MARK: - Saisie

/// « Relever la jauge » ou « Livraison de fioul » : litres, date (maintenant par défaut), note.
struct FuelEntrySheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let kind: FuelSheet
    @Binding var report: FuelReport
    @State private var litersText = ""
    @State private var date = Date()
    @State private var note = ""
    @State private var saving = false
    @FocusState private var focused: Bool

    init(kind: FuelSheet, report: Binding<FuelReport>) {
        self.kind = kind
        _report = report
    }

    private var isRefill: Bool { kind == .refill }
    private var liters: Double? { FuelText.parse(litersText) }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("ex. 850", text: $litersText)
                        .keyboardType(.decimalPad)
                        .font(NeoStyle.display(.title2))
                        .focused($focused)
                        .accessibilityLabel(isRefill ? "Litres dans la cuve après la livraison" : "Litres lus sur la jauge")
                } header: {
                    Text(isRefill ? "Litres dans la cuve après la livraison" : "Litres lus sur la jauge")
                } footer: {
                    Text(isRefill
                        ? "Indique le niveau de la cuve une fois le plein fait (pas la quantité livrée)."
                        : "Relève la jauge de préférence quand le brûleur est arrêté depuis un moment. Deux relevés espacés de quelques jours suffisent pour que NeoHome apprenne le débit du brûleur.")
                }
                Section {
                    DatePicker("Date et heure", selection: $date, in: ...Date(), displayedComponents: [.date, .hourAndMinute])
                        .environment(\.locale, Locale(identifier: "fr_FR"))
                    TextField(isRefill ? "Note (ex. 1 000 L livrés)" : "Note (facultatif)", text: $note)
                }
                Section {
                    Button {
                        save()
                    } label: {
                        Text(saving ? "Envoi…" : "Enregistrer")
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(saving || liters == nil)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(isRefill ? "Livraison de fioul" : "Relever la jauge")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }
                }
            }
            .onAppear { focused = true }
        }
        .presentationDetents([.medium, .large])
    }

    private func save() {
        guard let liters, liters >= 0 else { return }
        let trimmed = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let request = FuelReadingRequest(liters: liters, at: Fmt.ms(date), kind: isRefill ? "refill" : "reading", note: trimmed.isEmpty ? nil : trimmed)
        saving = true
        Task { @MainActor in
            let fresh = await model.load { try await model.api.addFuelReading(request) }
            saving = false
            if let fresh {
                report = fresh
                Haptics.success()
                model.show(isRefill ? "Livraison notée" : "Relevé noté", isError: false)
                dismiss()
            }
        }
    }
}

/// Réglages de la cuve : contenance, réserve, alerte, débit manuel (avec l'aide du gicleur).
struct FuelSettingsSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @Binding var report: FuelReport
    @State private var capacityText: String
    @State private var reserveText: String
    @State private var alertDays: Int
    @State private var rateText: String
    @State private var nozzleText = ""
    @State private var saving = false

    init(report: Binding<FuelReport>) {
        _report = report
        let s = report.wrappedValue.settings
        _capacityText = State(initialValue: s.capacity.map { Fmt.grouped($0).replacingOccurrences(of: "\u{202F}", with: "") } ?? "")
        _reserveText = State(initialValue: Fmt.grouped(s.reserve).replacingOccurrences(of: "\u{202F}", with: ""))
        _alertDays = State(initialValue: s.alertDays)
        _rateText = State(initialValue: s.rateOverride.map { FuelText.decimal($0, digits: 2) } ?? "")
    }

    private var ratePlaceholder: String {
        guard let learned = report.rate?.learned else { return "ex. 3,5" }
        return "appris : " + FuelText.decimal(learned.value, digits: 2)
    }

    private var nozzleRate: Double? {
        guard let usgal = FuelText.parse(nozzleText), usgal > 0 else { return nil }
        return FuelText.litersPerHour(nozzleUSGal: usgal)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("ex. 2000", text: $capacityText)
                        .keyboardType(.numberPad)
                } header: {
                    Text("Contenance de la cuve (L)")
                } footer: {
                    Text("Facultatif : sert à afficher le pourcentage.")
                }
                Section {
                    TextField("100", text: $reserveText)
                        .keyboardType(.numberPad)
                } header: {
                    Text("Réserve à garder (L)")
                }
                Section {
                    Stepper(value: $alertDays, in: 1...90) {
                        Text("\(alertDays) jour\(alertDays > 1 ? "s" : "") avant")
                    }
                    .accessibilityValue("\(alertDays) jours")
                } header: {
                    Text("M'alerter quand la réserve approche")
                }
                Section {
                    TextField(ratePlaceholder, text: $rateText)
                        .keyboardType(.decimalPad)
                    TextField("Gicleur en USgal/h (ex. 0,85)", text: $nozzleText)
                        .keyboardType(.decimalPad)
                    if let nozzleRate {
                        Button("Utiliser \(FuelText.rate(nozzleRate))") {
                            rateText = FuelText.decimal(nozzleRate, digits: 2)
                        }
                        .foregroundStyle(NeoStyle.ember)
                    }
                } header: {
                    Text("Débit du brûleur à la main (L/h)")
                } footer: {
                    Text("Vide : débit appris avec tes relevés.")
                }
                Section {
                    Button {
                        save()
                    } label: {
                        Text(saving ? "Envoi…" : "Enregistrer")
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(saving)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle("Réglages de la cuve")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
    }

    private func save() {
        let settings = FuelSettings(
            capacity: FuelText.parse(capacityText).flatMap { $0 > 0 ? $0 : nil },
            reserve: FuelText.parse(reserveText) ?? report.settings.reserve,
            alertDays: alertDays,
            rateOverride: FuelText.parse(rateText).flatMap { $0 > 0 ? $0 : nil })
        saving = true
        Task { @MainActor in
            let fresh = await model.load { try await model.api.saveFuelSettings(settings) }
            saving = false
            if let fresh {
                report = fresh
                Haptics.success()
                model.show("Réglages enregistrés", isError: false)
                dismiss()
            }
        }
    }
}

// MARK: - Écran complet

/// « Réserve de fioul » : la carte, la liste des relevés (suppression), les réglages.
struct FuelView: View {
    @Environment(AppModel.self) private var model
    @State private var report: FuelReport? = ScreenMemo.get("fuel")
    @State private var failed: String?
    @State private var settingsOpen = false
    @State private var pendingDelete: FuelReading?

    var body: some View {
        NeoScreen {
            if report != nil {
                FuelCard(report: Binding(get: { report! }, set: { report = $0 }), showsLink: false)
                readingsList
                settingsCard
                how
            } else if let failed {
                EmptyNote(symbol: "drop", title: failed, text: nil) {
                    Task { @MainActor in await load() }
                }
            } else if !model.offline {
                LoadingNote()
            }
        }
        .navigationTitle("Réserve de fioul")
        .refreshable { await load() }
        .task { await load() }
        .sheet(isPresented: $settingsOpen) {
            if report != nil {
                FuelSettingsSheet(report: Binding(get: { report! }, set: { report = $0 }))
            }
        }
        .confirmationDialog("Supprimer ce relevé ?", isPresented: Binding(get: { pendingDelete != nil }, set: { if !$0 { pendingDelete = nil } }), titleVisibility: .visible) {
            Button("Supprimer", role: .destructive) {
                if let reading = pendingDelete { delete(reading) }
            }
            Button("Annuler", role: .cancel) { pendingDelete = nil }
        } message: {
            if let reading = pendingDelete {
                Text("\(reading.isRefill ? "Livraison" : "Relevé") de \(FuelText.liters(reading.liters)), le \(Fmt.dateTime(reading.date)).")
            }
        }
    }

    private func load() async {
        do {
            let fresh = try await model.api.fuel()
            report = fresh
            ScreenMemo.set("fuel", fresh)
            failed = nil
            model.offline = false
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

    @ViewBuilder
    private var readingsList: some View {
        if let report, !report.readings.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle("Relevés")
                ForEach(report.readings) { reading in
                    CardRow(symbol: reading.isRefill ? "truck.box.fill" : "gauge.with.dots.needle.33percent",
                            tint: reading.isRefill ? NeoStyle.moss : NeoStyle.ink2,
                            title: (reading.isRefill ? "Livraison · " : "Jauge · ") + FuelText.liters(reading.liters),
                            subtitle: Fmt.dateTime(reading.date) + (reading.note.map { " · " + $0 } ?? "")) {
                        if !model.isGuest {
                            Button {
                                pendingDelete = reading
                            } label: {
                                Image(systemName: "trash")
                                    .foregroundStyle(NeoStyle.alert)
                                    .frame(width: 36, height: 36)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Supprimer ce relevé")
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var settingsCard: some View {
        if let report, !model.isGuest {
            Button {
                settingsOpen = true
            } label: {
                CardRow(symbol: "slider.horizontal.3", title: "Réglages de la cuve", subtitle: settingsSummary(report.settings)) {
                    Chevron()
                }
            }
            .buttonStyle(PressableStyle())
        }
    }

    private func settingsSummary(_ s: FuelSettings) -> String {
        var parts: [String] = []
        if let capacity = s.capacity { parts.append("cuve de \(FuelText.liters(capacity))") }
        parts.append("réserve \(FuelText.liters(s.reserve))")
        parts.append("alerte \(s.alertDays) jours avant")
        if let rate = s.rateOverride { parts.append("débit \(FuelText.rate(rate))") }
        return parts.joined(separator: " · ")
    }

    private var how: some View {
        DisclosureGroup {
            Text("La prise de la chaudière sait quand le brûleur tourne. Entre deux relevés de jauge, NeoHome divise les litres consommés par les heures de brûleur : c'est le débit du brûleur (environ 3,5 L/h ici). Ensuite, chaque heure de brûleur retire ce débit au dernier relevé. "
                + (report?.weather?.note ?? ""))
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 6)
        } label: {
            Text("Comment NeoHome le sait")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(NeoStyle.ink)
        }
        .tint(NeoStyle.ink2)
        .neoCard()
    }

    private func delete(_ reading: FuelReading) {
        pendingDelete = nil
        Task { @MainActor in
            if let fresh = await model.load({ try await model.api.deleteFuelReading(reading.id) }) {
                report = fresh
                Haptics.success()
                model.show("Relevé supprimé", isError: false)
            }
        }
    }
}
