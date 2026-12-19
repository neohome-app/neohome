import Foundation

/// Mise en forme à la française, sans dépendre de la langue du téléphone.
enum Fmt {
    /// Espace insécable entre le nombre et « °C » (jamais coupés en fin de ligne).
    static let nbsp = "\u{00A0}"

    /// 17.5 → « 17,5 », 17 → « 17,0 » (ou « 17 » si `compact`).
    static func number(_ value: Double, compact: Bool = false) -> String {
        let rounded = (value * 10).rounded() / 10
        let clean = rounded == 0 ? 0 : rounded // pas de « -0,0 »
        if compact, clean == clean.rounded() {
            return String(format: "%.0f", clean)
        }
        return String(format: "%.1f", clean).replacingOccurrences(of: ".", with: ",")
    }

    /// « 17,5 °C », ou « – » sans valeur.
    static func temperature(_ value: Double?, compact: Bool = false) -> String {
        guard let value, value.isFinite else { return "–" }
        return number(value, compact: compact) + nbsp + "°C"
    }

    /// « 17,5° » (tuiles, où la place manque).
    static func degrees(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        return number(value) + "°"
    }

    static func watts(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        return String(format: "%.0f", value.rounded()) + nbsp + "W"
    }

    static func percent(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        return String(format: "%.0f", value.rounded()) + nbsp + "%"
    }

    static func date(ms: Double) -> Date { Date(timeIntervalSince1970: ms / 1000) }

    static func ms(_ date: Date) -> Int64 { Int64((date.timeIntervalSince1970 * 1000).rounded()) }

    private static func formatter(_ format: String, timeZone: TimeZone) -> DateFormatter {
        let f = DateFormatter()
        f.locale = Locale(identifier: "fr_FR")
        f.timeZone = timeZone
        f.dateFormat = format
        return f
    }

    /// « 17:30 »
    static func time(_ date: Date, timeZone: TimeZone = .current) -> String {
        formatter("HH:mm", timeZone: timeZone).string(from: date)
    }

    /// « à 17:30 », « demain à 06:30 », « lundi à 06:30 » (comme `when()` du web).
    static func when(_ date: Date, now: Date = Date(), timeZone: TimeZone = .current) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let hour = time(date, timeZone: timeZone)
        if calendar.isDate(date, inSameDayAs: now) { return "à \(hour)" }
        if let tomorrow = calendar.date(byAdding: .day, value: 1, to: now), calendar.isDate(date, inSameDayAs: tomorrow) {
            return "demain à \(hour)"
        }
        let weekday = formatter("EEEE", timeZone: timeZone).string(from: date)
        return "\(weekday) à \(hour)"
    }

    /// « jeudi 29 octobre à 17:30 »
    static func longDate(_ date: Date, timeZone: TimeZone = .current) -> String {
        formatter("EEEE d MMMM 'à' HH:mm", timeZone: timeZone).string(from: date)
    }

    /// « jeu. 29 oct., 17:30 »
    static func shortDateTime(_ date: Date, timeZone: TimeZone = .current) -> String {
        formatter("EEE d MMM, HH:mm", timeZone: timeZone).string(from: date)
    }

    /// « jeu. 17h » (axes des graphiques sur plusieurs jours)
    static func dayHour(_ date: Date, timeZone: TimeZone = .current) -> String {
        formatter("EEE HH'h'", timeZone: timeZone).string(from: date)
    }

    /// « 29 oct. »
    static func dayMonth(_ date: Date, timeZone: TimeZone = .current) -> String {
        formatter("d MMM", timeZone: timeZone).string(from: date)
    }

    /// « 29 oct., 17:30 » (dates des comptes et invitations)
    static func dateTime(_ date: Date, timeZone: TimeZone = .current) -> String {
        formatter("d MMM, HH:mm", timeZone: timeZone).string(from: date)
    }

    /// « 8,3 kWh », « 275 kWh » (sans décimale au-delà de 100)
    static func kwh(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        let text = abs(value) >= 100 ? grouped(value) : number(value, compact: true)
        return text + nbsp + "kWh"
    }

    /// « 838 € »
    static func euros(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        return grouped(value) + nbsp + "€"
    }

    /// 12345.6 → « 12 346 » (espace fine insécable entre les milliers)
    static func grouped(_ value: Double) -> String {
        let n = Int(value.rounded())
        let digits = String(abs(n))
        var out = ""
        for (i, c) in digits.reversed().enumerated() {
            if i > 0 && i % 3 == 0 { out.append("\u{202F}") }
            out.append(c)
        }
        return (n < 0 ? "-" : "") + String(out.reversed())
    }

    /// « à l'instant », « il y a 5 min », « il y a 2 h », « hier »…
    static func ago(_ date: Date?, now: Date = Date()) -> String {
        guard let date else { return "jamais" }
        let s = max(0, now.timeIntervalSince(date))
        if s < 45 { return "à l'instant" }
        if s < 90 { return "il y a 1 min" }
        if s < 3600 { return "il y a \(Int((s / 60).rounded())) min" }
        if s < 86400 { return "il y a \(Int(s / 3600)) h" }
        let days = Int((s / 86400).rounded())
        return days <= 1 ? "hier" : "il y a \(days) jours"
    }

    /// Temps restant, en clair : « 1 j 13 h », « 5 h 12 min », « 12 min » (comme `countdown()` du web).
    static func countdown(_ seconds: TimeInterval) -> String {
        let minutes = Int((seconds / 60).rounded(.up))
        if minutes <= 1 { return "moins d'une minute" }
        if minutes < 60 { return "\(minutes) min" }
        let hours = minutes / 60
        if hours < 24 {
            let rest = minutes % 60
            return rest == 0 ? "\(hours) h" : "\(hours) h \(rest < 10 ? "0" : "")\(rest) min"
        }
        let days = hours / 24
        return hours % 24 == 0 ? "\(days) j" : "\(days) j \(hours % 24) h"
    }
}

/// Échelle thermique du web (`thermal()` dans web/src/lib/format.ts) : de la glace à la braise.
enum Thermal {
    struct RGB: Equatable {
        var r: Int
        var g: Int
        var b: Int
    }

    static let stops: [(Double, RGB)] = [
        (-8, RGB(r: 58, g: 76, b: 192)),
        (2, RGB(r: 47, g: 143, b: 234)),
        (9, RGB(r: 72, g: 186, b: 200)),
        (14, RGB(r: 118, g: 196, b: 140)),
        (18, RGB(r: 236, g: 191, b: 72)),
        (21, RGB(r: 255, g: 128, b: 52)),
        (25, RGB(r: 226, g: 62, b: 52)),
    ]

    /// Gris neutre sans mesure (--ink-3 du thème sombre).
    static let unknown = RGB(r: 138, g: 148, b: 162)

    static func rgb(_ temperature: Double?) -> RGB {
        guard let t = temperature, t.isFinite else { return unknown }
        var i = 0
        while i < stops.count - 2 && t > stops[i + 1].0 { i += 1 }
        let (t0, c0) = stops[i]
        let (t1, c1) = stops[i + 1]
        let k = Swift.max(0, Swift.min(1, (t - t0) / (t1 - t0)))
        func mix(_ a: Int, _ b: Int) -> Int { Int((Double(a) + Double(b - a) * k).rounded()) }
        return RGB(r: mix(c0.r, c1.r), g: mix(c0.g, c1.g), b: mix(c0.b, c1.b))
    }

    /// Repère simple pour l'accessibilité et les tests : froid, frais, doux, chaud, très chaud.
    static func bucket(_ temperature: Double?) -> String {
        guard let t = temperature else { return "inconnue" }
        if t < 9 { return "froid" }
        if t < 16 { return "frais" }
        if t < 20 { return "doux" }
        if t < 23 { return "chaud" }
        return "très chaud"
    }
}

/// Libellés météo (codes WMO), comme web/src/lib/weather.ts.
enum Weather {
    static let labels: [Int: String] = [
        0: "Ciel dégagé", 1: "Plutôt dégagé", 2: "Partiellement nuageux", 3: "Couvert", 45: "Brouillard", 48: "Brouillard givrant",
        51: "Bruine légère", 53: "Bruine", 55: "Bruine dense", 56: "Bruine verglaçante", 57: "Bruine verglaçante",
        61: "Pluie faible", 63: "Pluie", 65: "Forte pluie", 66: "Pluie verglaçante", 67: "Pluie verglaçante",
        71: "Neige faible", 73: "Neige", 75: "Forte neige", 77: "Grains de neige", 80: "Averses", 81: "Averses", 82: "Fortes averses",
        85: "Averses de neige", 86: "Fortes averses de neige", 95: "Orage", 96: "Orage et grêle", 99: "Orage et grêle",
    ]

    static func label(_ code: Int?) -> String {
        guard let code else { return "pas de météo" }
        return labels[code] ?? "–"
    }

    static func symbol(_ code: Int?, isDay: Bool = true) -> String {
        guard let code else { return "cloud" }
        switch code {
        case 0, 1: return isDay ? "sun.max.fill" : "moon.stars.fill"
        case 2: return isDay ? "cloud.sun.fill" : "cloud.moon.fill"
        case 3: return "cloud.fill"
        case 45, 48: return "cloud.fog.fill"
        case 51...57: return "cloud.drizzle.fill"
        case 61...67, 80...82: return "cloud.rain.fill"
        case 71...77, 85, 86: return "cloud.snow.fill"
        case 95...: return "cloud.bolt.rain.fill"
        default: return "cloud.fill"
        }
    }
}

/// Textes du chauffage d'une pièce.
enum HeatingText {
    /// « 17 °C puis Confort à 17:30 », « Hors-gel puis Confort demain à 06:30 ».
    static func summary(_ target: HeatingTarget, now: Date = Date(), timeZone: TimeZone = .current) -> String {
        var text = target.frost ? "Hors-gel" : Fmt.temperature(target.setpoint, compact: true)
        if let next = target.next {
            text += " puis \(Preset.label(for: next.preset)) \(Fmt.when(Fmt.date(ms: next.at), now: now, timeZone: timeZone))"
        }
        return text
    }

    /// D'où vient la consigne : « Réglage temporaire », « Maison en Absent », « Confort »…
    static func source(_ target: HeatingTarget) -> String {
        switch target.source {
        case "override": return "Réglage temporaire"
        case "mode": return target.preset == "eco" ? "Maison en Absent" : "Maison en Hors-gel"
        case "arrival": return "Arrivée"
        default: return Preset.label(for: target.preset)
        }
    }

    /// Phrase d'état du mode de la maison, comme la carte « Maison » du web.
    static func houseMode(_ mode: HouseModeState, now: Date = Date(), timeZone: TimeZone = .current) -> String {
        if let arrival = mode.arrival {
            var text = "\(mode.kind.label) jusqu'à l'arrivée \(Fmt.when(Fmt.date(ms: arrival), now: now, timeZone: timeZone))."
            if let preheat = mode.preheatAt {
                text += " Préchauffage \(Fmt.when(Fmt.date(ms: preheat), now: now, timeZone: timeZone))."
            }
            return text
        }
        switch mode.kind {
        case .home: return "Chaque pièce suit son planning ; les pièces sans planning gardent leur réglage."
        case .away: return "Toutes les pièces chauffées sont en Éco."
        case .frost: return "Toute la maison est en hors-gel."
        }
    }
}

/// Règles des boutons −/+ (les mêmes que le serveur et le web).
enum HeatingRules {
    /// Le serveur accepte une consigne entre 5 et 28 °C.
    static let serverMin = 5.0
    static let serverMax = 28.0

    /// Famille et admin : ±0,5 °C à partir de la consigne en cours (10 °C si hors-gel), bornée à 5…28 °C.
    static func bumped(target: HeatingTarget?, fallback: Double?, delta: Double) -> Double? {
        let base: Double
        if let target {
            base = target.frost ? 10 : target.setpoint
        } else if let fallback {
            base = fallback
        } else {
            return nil
        }
        let value = ((base + delta) * 2).rounded() / 2
        return Swift.min(serverMax, Swift.max(serverMin, value))
    }
}

/// Ce qu'un invité peut demander : sa fourchette, par pas de 0,5 °C (voir guestOverride() côté serveur).
enum GuestRules {
    static func step(current: Double?, delta: Double, bounds: Bounds, presets: GuestPresets?) -> Double {
        let base = current ?? presets?.eco ?? bounds.min
        let value = ((base + delta) * 2).rounded() / 2
        return clamp(value, bounds: bounds)
    }

    static func clamp(_ value: Double, bounds: Bounds) -> Double {
        Swift.min(bounds.max, Swift.max(bounds.min, value))
    }

    static func canDecrease(_ value: Double?, bounds: Bounds) -> Bool {
        guard let value else { return true }
        return value > bounds.min
    }

    static func canIncrease(_ value: Double?, bounds: Bounds) -> Bool {
        guard let value else { return true }
        return value < bounds.max
    }

    /// Le serveur refuse une température hors fourchette (les préréglages, eux, y sont ramenés).
    static func isAllowed(_ value: Double, bounds: Bounds) -> Bool {
        value >= bounds.min && value <= bounds.max
    }
}
