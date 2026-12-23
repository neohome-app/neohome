import Foundation

// Mode démo : réserve de fioul (1.2). Même forme que GET /api/fuel, calculée simplement ici
// (débit fixe, consommation régulière) ; le vrai calcul est sur le serveur (src/energy/fuel.ts).

extension DemoAPI {
    /// Débit du brûleur et heures de brûleur par jour de la maison d'exemple.
    static let demoFuelRate = 3.48
    static let demoBurnHoursPerDay = 5.3

    /// Une livraison il y a 38 jours, puis deux relevés de jauge.
    static func makeFuelReadings(now: Date) -> [FuelReading] {
        let nowMs = Double(Fmt.ms(now))
        let day = 86_400_000.0
        return [
            FuelReading(id: "demo-plein", at: nowMs - 38 * day, liters: 1500, kind: "refill", note: tr("1 100 L livrés")),
            FuelReading(id: "demo-jauge-1", at: nowMs - 20 * day - 3 * 3_600_000, liters: 1170, kind: "reading", note: nil),
            FuelReading(id: "demo-jauge-2", at: nowMs - 6 * day - 5 * 3_600_000, liters: 910, kind: "reading", note: nil),
        ]
    }

    func fuel() async throws -> FuelReport {
        demoFuelReport(now: Date())
    }

    func addFuelReading(_ request: FuelReadingRequest) async throws -> FuelReport {
        let reading = FuelReading(id: "demo-\(request.at)", at: Double(request.at), liters: request.liters, kind: request.kind, note: request.note)
        demoFuelReadings.append(reading)
        return demoFuelReport(now: Date())
    }

    func deleteFuelReading(_ id: String) async throws -> FuelReport {
        demoFuelReadings.removeAll { $0.id == id }
        return demoFuelReport(now: Date())
    }

    func saveFuelSettings(_ settings: FuelSettings) async throws -> FuelReport {
        demoFuelSettings = settings
        return demoFuelReport(now: Date())
    }

    func demoFuelReport(now: Date) -> FuelReport {
        let nowMs = Double(Fmt.ms(now))
        let day = 86_400_000.0
        let settings = demoFuelSettings
        let sorted = demoFuelReadings.sorted { $0.at < $1.at }
        let learned = FuelLearnedRate(value: DemoAPI.demoFuelRate, from: sorted.first?.at ?? nowMs, to: sorted.last?.at ?? nowMs, liters: 590, hours: 169.5)
        let rate = settings.rateOverride ?? DemoAPI.demoFuelRate
        let perDay = (rate * DemoAPI.demoBurnHoursPerDay * 10).rounded() / 10
        guard let anchor = sorted.last(where: { $0.at <= nowMs }) else {
            return FuelReport(now: nowMs, status: "empty", summary: tr("Relève la jauge de la cuve pour démarrer le suivi."), level: nil,
                              rate: FuelRate(value: settings.rateOverride, source: settings.rateOverride == nil ? "none" : "override", learned: nil),
                              perDay: FuelPerDay(d3: nil, d7: nil), daysLeft: FuelDays(reserve: nil, empty: nil), dates: FuelDays(reserve: nil, empty: nil),
                              weather: nil, series: FuelSeries(estimate: [], projection: []), daily: [], readings: [], settings: settings,
                              lastEntryAt: nil, stale: false, burnerSince: nowMs - 60 * day)
        }
        let level = Swift.max(0, anchor.liters - perDay * (nowMs - anchor.at) / day)

        // Courbe estimée : chaque repère, puis la descente (un point toutes les 12 h).
        var estimate: [ChartPoint] = []
        for (i, entry) in sorted.enumerated() where entry.at <= nowMs {
            let end = i + 1 < sorted.count ? sorted[i + 1].at : nowMs
            var t = entry.at
            while t < end {
                estimate.append(ChartPoint(t: t, v: Swift.max(0, entry.liters - perDay * (t - entry.at) / day)))
                t += day / 2
            }
            estimate.append(ChartPoint(t: i + 1 < sorted.count ? end - 1 : end, v: Swift.max(0, entry.liters - perDay * (end - entry.at) / day)))
        }

        // Prévision jour par jour
        var projection: [ChartPoint] = [ChartPoint(t: nowMs, v: level)]
        var remaining = level
        var t = nowMs
        while remaining > 0 && projection.count < 120 {
            t += day
            remaining = Swift.max(0, remaining - perDay)
            projection.append(ChartPoint(t: t, v: remaining))
        }
        let toReserve = Swift.max(0, (level - settings.reserve) / perDay)
        let toEmpty = level / perDay
        let reserveAt = nowMs + toReserve * day
        let daysReserve = Double(Int(toReserve))
        let formatter = DateFormatter()
        formatter.locale = L10n.locale
        formatter.dateFormat = tr("d MMMM")
        let status: String
        let summary: String
        if level <= settings.reserve {
            status = "reserve"
            summary = tr("Réserve atteinte : il reste environ \(Int(level.rounded())) L. Commande vite.")
        } else {
            status = daysReserve < Double(settings.alertDays) ? "soon" : "ok"
            summary = tr("Réserve atteinte vers le \(formatter.string(from: Fmt.date(ms: reserveAt))) (\(Int(daysReserve)) jour\(daysReserve > 1 ? "s" : "")).")
        }
        let calendar = Calendar.current
        let daily: [FuelDay] = (0..<8).reversed().map { back in
            let date = calendar.date(byAdding: .day, value: -back, to: now) ?? now
            let hours = back == 0 ? 3.1 : DemoAPI.demoBurnHoursPerDay + Double(back % 3) * 0.4 - 0.4
            return FuelDay(day: DemoAPI.dayString(date), burnHours: hours, liters: (hours * rate * 10).rounded() / 10)
        }
        let shownLevel: Double = (level * 10).rounded() / 10
        let pct: Double? = settings.capacity.map { (level / $0 * 100).rounded() }
        let hoursSince: Double = ((nowMs - anchor.at) / day * DemoAPI.demoBurnHoursPerDay * 100).rounded() / 100
        return FuelReport(
            now: nowMs, status: status, summary: summary,
            level: FuelLevel(liters: shownLevel, pct: pct, anchor: anchor, burnHoursSince: hoursSince),
            rate: FuelRate(value: rate, source: settings.rateOverride == nil ? "learned" : "override", learned: learned),
            perDay: FuelPerDay(d3: perDay - 0.8, d7: perDay),
            daysLeft: FuelDays(reserve: daysReserve, empty: Double(Int(toEmpty))),
            dates: FuelDays(reserve: reserveAt, empty: nowMs + toEmpty * day),
            weather: FuelWeather(used: true, k: 0.052, indoorC: 19.2, days: 7, forecastDays: 7,
                                 note: tr("Les 7 prochains jours suivent les prévisions météo (plus froid = plus de fioul), ensuite la moyenne des 7 derniers jours.")),
            series: FuelSeries(estimate: estimate, projection: projection),
            daily: daily,
            readings: Array(sorted.reversed()),
            settings: settings,
            lastEntryAt: sorted.last?.at,
            stale: (nowMs - (sorted.last?.at ?? nowMs)) > 30 * day,
            burnerSince: nowMs - 60 * day)
    }
}
