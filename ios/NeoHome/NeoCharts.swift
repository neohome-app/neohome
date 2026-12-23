import Charts
import SwiftUI

// Graphiques (Swift Charts) : historique d'une pièce, d'un appareil, chaudière, électricité, météo.
// Chaque série est construite à part pour garder des expressions simples à compiler.

enum ChartStyle {
    /// Dégradé de l'échelle thermique entre deux températures (le trait prend la couleur de la température).
    static func thermalGradient(_ low: Double, _ high: Double) -> LinearGradient {
        guard high > low else {
            return LinearGradient(colors: [NeoStyle.thermal(low), NeoStyle.thermal(low)], startPoint: .bottom, endPoint: .top)
        }
        var stops: [Gradient.Stop] = []
        for i in 0...6 {
            let k = Double(i) / 6
            stops.append(Gradient.Stop(color: NeoStyle.thermal(low + (high - low) * k), location: k))
        }
        return LinearGradient(stops: stops, startPoint: .bottom, endPoint: .top)
    }

    static func timeLabel(_ date: Date, withDay: Bool) -> String {
        withDay ? Fmt.dayHour(date) : Fmt.time(date)
    }
}

/// Une série horodatée simple (pour ForEach).
struct TimedValue: Identifiable, Hashable {
    var id: Int
    var date: Date
    var value: Double

    static func list(_ points: [ChartPoint]) -> [TimedValue] {
        points.enumerated().map { TimedValue(id: $0.offset, date: $0.element.date, value: $0.element.v) }
    }
}

/// Une plage de temps (brûleur en chauffe…).
struct TimedBand: Identifiable, Hashable {
    var id: Int
    var start: Date
    var end: Date

    static func list(_ ranges: [ClosedRange<Double>]) -> [TimedBand] {
        ranges.enumerated().map { TimedBand(id: $0.offset, start: Fmt.date(ms: $0.element.lowerBound), end: Fmt.date(ms: $0.element.upperBound)) }
    }
}

// MARK: - Pièce

/// Température (trait coloré), consigne en marches, dehors en gris, fond braise quand la chaudière chauffe.
struct RoomHistoryChart: View {
    let temperature: [TimedValue]
    let setpoint: [TimedValue]
    let outside: [TimedValue]
    let bands: [TimedBand]
    let domain: ClosedRange<Double>
    let tempLow: Double
    let tempHigh: Double
    let withDay: Bool

    init(history: RoomHistory, range: HistoryRange, now: Date = Date()) {
        let end = now.timeIntervalSince1970 * 1000
        let temps = history.temperature
        let setpoints = ChartMath.extended(history.setpoint ?? [], to: end)
        let outsidePoints = history.outside ?? []
        temperature = TimedValue.list(temps)
        setpoint = TimedValue.list(setpoints)
        outside = TimedValue.list(outsidePoints)
        bands = TimedBand.list(ChartMath.burnerBands(history.burner ?? [], end: end))
        domain = ChartMath.domain(temps.map(\.v) + setpoints.map(\.v) + outsidePoints.map(\.v))
        tempLow = temps.map(\.v).min() ?? 15
        tempHigh = temps.map(\.v).max() ?? 20
        withDay = range == .d7
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Chart {
                bandMarks
                outsideMarks
                setpointMarks
                temperatureMarks
            }
            .chartYScale(domain: domain)
            .chartXAxis {
                AxisMarks(values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                        .foregroundStyle(NeoStyle.line)
                    AxisValueLabel {
                        Text(value.as(Date.self).map { ChartStyle.timeLabel($0, withDay: withDay) } ?? "")
                            .foregroundStyle(NeoStyle.ink3)
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                        .foregroundStyle(NeoStyle.line)
                    AxisValueLabel {
                        Text((value.as(Double.self).map { Fmt.number($0, compact: true) } ?? "") + "°")
                            .foregroundStyle(NeoStyle.ink3)
                    }
                }
            }
            .frame(height: 220)
            .accessibilityLabel(tr("Historique de la température de la pièce"))
            .accessibilityValue(summary)

            ChartLegend(items: legendItems)
        }
    }

    private var bandMarks: some ChartContent {
        ForEach(bands) { band in
            RectangleMark(
                xStart: .value(tr("Début"), band.start),
                xEnd: .value(tr("Fin"), band.end),
                yStart: .value(tr("Bas"), domain.lowerBound),
                yEnd: .value(tr("Haut"), domain.upperBound)
            )
            .foregroundStyle(NeoStyle.ember.opacity(0.13))
        }
    }

    private var outsideMarks: some ChartContent {
        ForEach(outside) { p in
            LineMark(x: .value(tr("Heure"), p.date), y: .value(tr("Dehors"), p.value), series: .value(tr("Série"), tr("Dehors")))
                .foregroundStyle(NeoStyle.ink3)
                .lineStyle(StrokeStyle(lineWidth: 1.5))
                .interpolationMethod(.monotone)
        }
    }

    private var setpointMarks: some ChartContent {
        ForEach(setpoint) { p in
            LineMark(x: .value(tr("Heure"), p.date), y: .value(tr("Consigne"), p.value), series: .value(tr("Série"), tr("Consigne")))
                .foregroundStyle(NeoStyle.ember)
                .lineStyle(StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                .interpolationMethod(.stepEnd)
        }
    }

    private var temperatureMarks: some ChartContent {
        ForEach(temperature) { p in
            LineMark(x: .value(tr("Heure"), p.date), y: .value(tr("Température"), p.value), series: .value(tr("Série"), tr("Température")))
                .foregroundStyle(ChartStyle.thermalGradient(tempLow, tempHigh))
                .lineStyle(StrokeStyle(lineWidth: 3, lineCap: .round))
                .interpolationMethod(.monotone)
        }
    }

    private var legendItems: [ChartLegend.Item] {
        var items = [ChartLegend.Item(color: NeoStyle.thermal(temperature.last?.value), text: tr("Température"), dashed: false)]
        if !setpoint.isEmpty { items.append(ChartLegend.Item(color: NeoStyle.ember, text: tr("Consigne"), dashed: true)) }
        if !outside.isEmpty { items.append(ChartLegend.Item(color: NeoStyle.ink3, text: tr("Dehors"), dashed: false)) }
        if !bands.isEmpty { items.append(ChartLegend.Item(color: NeoStyle.ember.opacity(0.4), text: tr("Chaudière en chauffe"), dashed: false)) }
        return items
    }

    private var summary: String {
        guard let first = temperature.first, let last = temperature.last else { return tr("Pas de mesure") }
        return tr("De \(Fmt.temperature(first.value)) à \(Fmt.temperature(last.value)), entre \(Fmt.temperature(tempLow)) et \(Fmt.temperature(tempHigh))")
    }
}

/// Légende sous un graphique.
struct ChartLegend: View {
    struct Item: Hashable {
        var color: Color
        var text: String
        var dashed: Bool
    }

    let items: [Item]

    var body: some View {
        HStack(spacing: 12) {
            ForEach(items, id: \.text) { item in
                HStack(spacing: 5) {
                    Capsule()
                        .fill(item.color)
                        .frame(width: item.dashed ? 8 : 14, height: 4)
                    Text(item.text)
                        .font(.caption2)
                        .foregroundStyle(NeoStyle.ink2)
                        .lineLimit(1)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityHidden(true)
    }
}

// MARK: - Valeur simple (appareil, électricité)

/// Courbe d'une valeur dans le temps (puissance, batterie, température d'un appareil…).
struct ValueLineChart: View {
    let points: [TimedValue]
    let unit: String
    let color: Color
    let step: Bool
    let withDay: Bool
    var height: CGFloat = 200

    init(points: [ChartPoint], unit: String, color: Color, step: Bool = false, withDay: Bool = false, height: CGFloat = 200) {
        self.points = TimedValue.list(points)
        self.unit = unit
        self.color = color
        self.step = step
        self.withDay = withDay
        self.height = height
    }

    var body: some View {
        Chart {
            areaMarks
            lineMarks
        }
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                    .foregroundStyle(NeoStyle.line)
                AxisValueLabel {
                    Text(value.as(Date.self).map { ChartStyle.timeLabel($0, withDay: withDay) } ?? "")
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                    .foregroundStyle(NeoStyle.line)
                AxisValueLabel {
                    Text(axisText(value.as(Double.self)))
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .frame(height: height)
        .accessibilityLabel(tr("Courbe"))
        .accessibilityValue(summary)
    }

    private var areaMarks: some ChartContent {
        ForEach(points) { p in
            AreaMark(x: .value(tr("Heure"), p.date), y: .value(tr("Valeur"), p.value))
                .foregroundStyle(color.opacity(0.14))
                .interpolationMethod(step ? .stepEnd : .monotone)
        }
    }

    private var lineMarks: some ChartContent {
        ForEach(points) { p in
            LineMark(x: .value(tr("Heure"), p.date), y: .value(tr("Valeur"), p.value))
                .foregroundStyle(color)
                .lineStyle(StrokeStyle(lineWidth: 2))
                .interpolationMethod(step ? .stepEnd : .monotone)
        }
    }

    private func axisText(_ value: Double?) -> String {
        guard let value else { return "" }
        let text = abs(value) >= 100 ? String(format: "%.0f", value) : Fmt.number(value, compact: true)
        return unit.isEmpty ? text : text + " " + unit
    }

    private var summary: String {
        let values = points.map(\.value)
        guard let lo = values.min(), let hi = values.max() else { return tr("Pas de mesure") }
        return tr("Entre \(axisText(lo)) et \(axisText(hi))")
    }
}

// MARK: - Barres par jour

struct BarValue: Identifiable, Hashable {
    var id: Int
    var label: String
    var value: Double
}

/// Barres (allumages par jour, kWh par jour…).
struct DayBarChart: View {
    let bars: [BarValue]
    let color: Color
    let unit: String
    var height: CGFloat = 180

    var body: some View {
        Chart {
            ForEach(bars) { bar in
                BarMark(x: .value(tr("Jour"), bar.label), y: .value(tr("Valeur"), bar.value))
                    .foregroundStyle(color)
                    .cornerRadius(4)
            }
        }
        .chartXAxis {
            AxisMarks { value in
                AxisValueLabel {
                    Text(value.as(String.self) ?? "")
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                    .foregroundStyle(NeoStyle.line)
                AxisValueLabel {
                    Text((value.as(Double.self).map { Fmt.number($0, compact: true) } ?? "") + (unit.isEmpty ? "" : " " + unit))
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .frame(height: height)
        .accessibilityLabel(tr("Graphique en barres"))
        .accessibilityValue(bars.map { "\($0.label) : \(Fmt.number($0.value, compact: true)) \(unit)" }.joined(separator: ", "))
    }
}

/// Barres sur un axe de dates (kWh jour par jour sur deux mois).
struct DateBarChart: View {
    let points: [TimedValue]
    let color: Color
    let unit: String
    var height: CGFloat = 200

    init(points: [ChartPoint], color: Color, unit: String, height: CGFloat = 200) {
        self.points = TimedValue.list(points)
        self.color = color
        self.unit = unit
        self.height = height
    }

    var body: some View {
        Chart {
            ForEach(points) { p in
                BarMark(x: .value(tr("Jour"), p.date, unit: .day), y: .value(tr("Valeur"), p.value))
                    .foregroundStyle(color)
            }
        }
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { value in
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
                    Text((value.as(Double.self).map { Fmt.number($0, compact: true) } ?? "") + " " + unit)
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .frame(height: height)
        .accessibilityLabel(tr("Consommation jour par jour"))
    }
}

// MARK: - Chaudière : la dernière heure

/// Puissance de la prise en marches, plages « brûleur actif » et un trait par allumage.
struct BoilerHourChart: View {
    let power: [TimedValue]
    let burns: [TimedBand]
    let starts: [TimedValue]
    let start: Date
    let end: Date
    let top: Double

    init(report: BoilerReport, now: Date = Date()) {
        let endMs = now.timeIntervalSince1970 * 1000
        let fromMs = endMs - 3_600_000
        var pts: [ChartPoint] = []
        if let first = report.powerHourStart { pts.append(ChartPoint(t: fromMs, v: first.v)) }
        pts += (report.powerHour ?? []).filter { $0.t >= fromMs }
        if !pts.isEmpty, let w = report.watts { pts.append(ChartPoint(t: endMs, v: w)) }
        power = TimedValue.list(pts)
        let segments = (report.lastHour?.segments ?? []).filter { $0.phase == "burn" || $0.phase == "ignition" }
        burns = TimedBand.list(segments.map { Swift.max($0.start, fromMs)...Swift.max($0.end, Swift.max($0.start, fromMs)) })
        starts = (report.lastHour?.starts ?? []).enumerated().map { TimedValue(id: $0.offset, date: Fmt.date(ms: $0.element), value: 0) }
        start = Fmt.date(ms: fromMs)
        end = now
        top = Swift.max(100, ((pts.map(\.v).max() ?? 300) * 1.1).rounded(.up))
    }

    var body: some View {
        Chart {
            burnMarks
            startMarks
            powerMarks
        }
        .chartXScale(domain: start...end)
        .chartYScale(domain: 0...top)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { value in
                AxisValueLabel {
                    Text(value.as(Date.self).map { Fmt.time($0) } ?? "")
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                    .foregroundStyle(NeoStyle.line)
                AxisValueLabel {
                    Text((value.as(Double.self).map { String(format: "%.0f", $0) } ?? "") + " W")
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .frame(height: 190)
        .accessibilityLabel(tr("Puissance et allumages du brûleur sur la dernière heure"))
        .accessibilityValue(tr("\(starts.count) allumage\(starts.count > 1 ? "s" : "")"))
    }

    private var burnMarks: some ChartContent {
        ForEach(burns) { band in
            RectangleMark(xStart: .value(tr("Début"), band.start), xEnd: .value(tr("Fin"), band.end), yStart: .value(tr("Bas"), 0.0), yEnd: .value(tr("Haut"), top))
                .foregroundStyle(NeoStyle.ember.opacity(0.22))
        }
    }

    private var startMarks: some ChartContent {
        ForEach(starts) { s in
            RuleMark(x: .value(tr("Allumage"), s.date))
                .foregroundStyle(NeoStyle.ember)
                .lineStyle(StrokeStyle(lineWidth: 2))
        }
    }

    private var powerMarks: some ChartContent {
        ForEach(power) { p in
            LineMark(x: .value(tr("Heure"), p.date), y: .value(tr("Puissance"), p.value))
                .foregroundStyle(NeoStyle.ink2)
                .lineStyle(StrokeStyle(lineWidth: 2))
                .interpolationMethod(.stepEnd)
        }
    }
}

// MARK: - Météo : 48 heures

struct WeatherHoursChart: View {
    let temps: [TimedValue]
    let rain: [TimedValue]
    let low: Double
    let high: Double

    init(hours: [WeatherHour]) {
        temps = hours.enumerated().map { TimedValue(id: $0.offset, date: Fmt.date(ms: $0.element.t), value: $0.element.temp) }
        rain = hours.enumerated().map { TimedValue(id: $0.offset, date: Fmt.date(ms: $0.element.t), value: $0.element.precipProb ?? 0) }
        low = hours.map(\.temp).min() ?? 0
        high = hours.map(\.temp).max() ?? 10
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Chart {
                ForEach(temps) { p in
                    LineMark(x: .value(tr("Heure"), p.date), y: .value(tr("Température"), p.value))
                        .foregroundStyle(ChartStyle.thermalGradient(low, high))
                        .lineStyle(StrokeStyle(lineWidth: 3, lineCap: .round))
                        .interpolationMethod(.monotone)
                }
            }
            .chartYScale(domain: ChartMath.domain(temps.map(\.value)))
            .chartXAxis {
                AxisMarks(values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                        .foregroundStyle(NeoStyle.line)
                    AxisValueLabel {
                        Text(value.as(Date.self).map { Fmt.dayHour($0) } ?? "")
                            .foregroundStyle(NeoStyle.ink3)
                    }
                }
            }
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 4]))
                        .foregroundStyle(NeoStyle.line)
                    AxisValueLabel {
                        Text((value.as(Double.self).map { Fmt.number($0, compact: true) } ?? "") + "°")
                            .foregroundStyle(NeoStyle.ink3)
                    }
                }
            }
            .frame(height: 170)
            .accessibilityLabel(tr("Température heure par heure"))
            .accessibilityValue(tr("Entre \(Fmt.temperature(low)) et \(Fmt.temperature(high))"))

            Text(tr("Risque de pluie"))
                .font(.caption.weight(.semibold))
                .foregroundStyle(NeoStyle.ink3)
            Chart {
                ForEach(rain) { p in
                    BarMark(x: .value(tr("Heure"), p.date, unit: .hour), y: .value(tr("Risque"), p.value))
                        .foregroundStyle(NeoStyle.glacier.opacity(0.7))
                }
            }
            .chartYScale(domain: 0...100)
            .chartXAxis(.hidden)
            .chartYAxis {
                AxisMarks(position: .leading, values: [0.0, 50.0, 100.0]) { value in
                    AxisValueLabel {
                        Text((value.as(Double.self).map { String(format: "%.0f", $0) } ?? "") + " %")
                            .foregroundStyle(NeoStyle.ink3)
                    }
                }
            }
            .frame(height: 60)
            .accessibilityLabel(tr("Risque de pluie heure par heure"))
        }
    }
}
