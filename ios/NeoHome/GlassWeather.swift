import SwiftUI

// MARK: - Verre façon Apple (1.21)

/// Ambiances du fond « verre » : trois lueurs d'aurore derrière les cartes (mêmes teintes que le web).
enum Ambiance: String, CaseIterable, Identifiable {
    case bleuNuit = "bleu-nuit"
    case bleuGlacier = "bleu-glacier"
    case auroreVerte = "aurore-verte"
    case violet
    case ambre
    case graphite

    var id: String { rawValue }

    var label: String {
        switch self {
        case .bleuNuit: return tr("Bleu nuit")
        case .bleuGlacier: return tr("Bleu glacier")
        case .auroreVerte: return tr("Aurore verte")
        case .violet: return tr("Violet")
        case .ambre: return tr("Ambre")
        case .graphite: return tr("Graphite")
        }
    }

    /// Trois lueurs (couleur, opacité).
    var aura: [(Color, Double)] {
        switch self {
        case .bleuNuit: return [(Color(red: 50 / 255, green: 100 / 255, blue: 220 / 255), 0.45), (Color(red: 110 / 255, green: 80 / 255, blue: 220 / 255), 0.32), (Color(red: 40 / 255, green: 140 / 255, blue: 220 / 255), 0.30)]
        case .bleuGlacier: return [(Color(red: 70 / 255, green: 170 / 255, blue: 230 / 255), 0.42), (Color(red: 120 / 255, green: 200 / 255, blue: 1), 0.30), (Color(red: 40 / 255, green: 120 / 255, blue: 200 / 255), 0.30)]
        case .auroreVerte: return [(Color(red: 40 / 255, green: 160 / 255, blue: 110 / 255), 0.45), (Color(red: 30 / 255, green: 120 / 255, blue: 140 / 255), 0.35), (Color(red: 60 / 255, green: 170 / 255, blue: 120 / 255), 0.30)]
        case .violet: return [(Color(red: 140 / 255, green: 60 / 255, blue: 220 / 255), 0.45), (Color(red: 220 / 255, green: 70 / 255, blue: 160 / 255), 0.32), (Color(red: 110 / 255, green: 60 / 255, blue: 220 / 255), 0.30)]
        case .ambre: return [(Color(red: 220 / 255, green: 120 / 255, blue: 40 / 255), 0.42), (Color(red: 200 / 255, green: 70 / 255, blue: 50 / 255), 0.30), (Color(red: 230 / 255, green: 150 / 255, blue: 60 / 255), 0.30)]
        case .graphite: return [(Color(red: 140 / 255, green: 150 / 255, blue: 165 / 255), 0.28), (Color(red: 110 / 255, green: 120 / 255, blue: 135 / 255), 0.22), (Color(red: 150 / 255, green: 160 / 255, blue: 175 / 255), 0.20)]
        }
    }

    /// Fond sous les lueurs.
    var base: Color {
        switch self {
        case .bleuNuit: return Color(hex: 0x07090F)
        case .bleuGlacier: return Color(hex: 0x060B10)
        case .auroreVerte: return Color(hex: 0x060C0A)
        case .violet: return Color(hex: 0x0A0710)
        case .ambre: return Color(hex: 0x0E0906)
        case .graphite: return Color(hex: 0x08090B)
        }
    }
}

enum GlassPrefs {
    static let glassKey = "neohome.glass"
    static let ambianceKey = "neohome.ambiance"
}

/// Fond des écrans : l'aurore de l'ambiance choisie (ou le fond uni si le verre est coupé).
struct AuroraBackground: View {
    @AppStorage(GlassPrefs.glassKey) private var glass = true
    @AppStorage(GlassPrefs.ambianceKey) private var ambianceId = Ambiance.bleuNuit.rawValue

    var body: some View {
        if glass {
            let a = Ambiance(rawValue: ambianceId) ?? .bleuNuit
            GeometryReader { geo in
                let w = geo.size.width
                let h = geo.size.height
                let r = Swift.max(w, h)
                ZStack {
                    a.base
                    RadialGradient(colors: [a.aura[0].0.opacity(a.aura[0].1), .clear], center: UnitPoint(x: 0.15, y: 0.08), startRadius: 0, endRadius: r * 0.6)
                    RadialGradient(colors: [a.aura[1].0.opacity(a.aura[1].1), .clear], center: UnitPoint(x: 0.9, y: 0.25), startRadius: 0, endRadius: r * 0.5)
                    RadialGradient(colors: [a.aura[2].0.opacity(a.aura[2].1), .clear], center: UnitPoint(x: 0.5, y: 1.05), startRadius: 0, endRadius: r * 0.65)
                }
            }
        } else {
            NeoStyle.background
        }
    }
}

/// Carte : en verre (matière floutée, reflet sur l'arête du haut) ou pleine si le verre est coupé.
struct NeoCardModifier: ViewModifier {
    var padding: CGFloat
    var tint: Color?
    @AppStorage(GlassPrefs.glassKey) private var glass = true

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: NeoStyle.cornerL, style: .continuous)
        if glass {
            content
                .padding(padding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                    ZStack {
                        shape.fill(.ultraThinMaterial)
                        shape.fill(LinearGradient(colors: [Color.white.opacity(0.10), Color.white.opacity(0.02)], startPoint: .topLeading, endPoint: .bottomTrailing))
                    }
                )
                .overlay(
                    shape.stroke(
                        tint.map { AnyShapeStyle($0) } ?? AnyShapeStyle(LinearGradient(colors: [Color.white.opacity(0.30), Color.white.opacity(0.06)], startPoint: .top, endPoint: .bottom)),
                        lineWidth: 1
                    )
                )
                .shadow(color: .black.opacity(0.25), radius: 18, x: 0, y: 10)
        } else {
            content
                .padding(padding)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(shape.fill(NeoStyle.panel))
                .overlay(shape.stroke(tint ?? NeoStyle.line, lineWidth: 1))
        }
    }
}

/// Réglages › Apparence : verre et ambiance (gardés sur ce téléphone).
struct AppearanceRows: View {
    @AppStorage(GlassPrefs.glassKey) private var glass = true
    @AppStorage(GlassPrefs.ambianceKey) private var ambianceId = Ambiance.bleuNuit.rawValue

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            Toggle(isOn: $glass) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(tr("Effet verre")).font(.body.weight(.semibold)).foregroundStyle(NeoStyle.ink)
                    Text(tr("Cartes transparentes sur une aurore")).font(.caption).foregroundStyle(NeoStyle.ink3)
                }
            }
            .tint(NeoStyle.glacier)
            if glass {
                Text(tr("Ambiance : \((Ambiance(rawValue: ambianceId) ?? .bleuNuit).label)"))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink2)
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 6), spacing: 10) {
                    ForEach(Ambiance.allCases) { a in
                        Button {
                            Haptics.tap()
                            ambianceId = a.rawValue
                        } label: {
                            ZStack {
                                Circle().fill(a.base)
                                Circle().fill(RadialGradient(colors: [a.aura[0].0, .clear], center: UnitPoint(x: 0.3, y: 0.3), startRadius: 0, endRadius: 22))
                                Circle().fill(RadialGradient(colors: [a.aura[1].0.opacity(0.85), .clear], center: UnitPoint(x: 0.78, y: 0.7), startRadius: 0, endRadius: 20))
                                if ambianceId == a.rawValue {
                                    Image(systemName: "checkmark").font(.headline).foregroundStyle(.white)
                                }
                            }
                            .frame(width: 44, height: 44)
                            .overlay(Circle().stroke(ambianceId == a.rawValue ? NeoStyle.ink : Color.white.opacity(0.2), lineWidth: ambianceId == a.rawValue ? 2 : 1))
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(a.label)
                        .accessibilityAddTraits(ambianceId == a.rawValue ? .isSelected : [])
                    }
                }
            }
        }
        .padding(.vertical, 4)
    }
}

// MARK: - Lune

enum Moon {
    static let synodic = 29.530588853
    /// Nouvelle lune du 6 janvier 2000, 18 h 14 UTC.
    static let reference = 947_182_440.0

    static func age(_ date: Date) -> Double {
        let days = (date.timeIntervalSince1970 - reference) / 86_400
        return (days.truncatingRemainder(dividingBy: synodic) + synodic).truncatingRemainder(dividingBy: synodic)
    }

    static func fraction(_ date: Date) -> Double { age(date) / synodic }

    static func light(_ date: Date) -> Double { (1 - cos(2 * .pi * age(date) / synodic)) / 2 }

    static func phase(_ date: Date) -> String {
        let a = fraction(date)
        switch a {
        case ..<0.0339: return tr("Nouvelle lune")
        case ..<0.2161: return tr("Premier croissant")
        case ..<0.2839: return tr("Premier quartier")
        case ..<0.4661: return tr("Gibbeuse croissante")
        case ..<0.5339: return tr("Pleine lune")
        case ..<0.7161: return tr("Gibbeuse décroissante")
        case ..<0.7839: return tr("Dernier quartier")
        case ..<0.9661: return tr("Dernier croissant")
        default: return tr("Nouvelle lune")
        }
    }

    /// Prochaine phase (0 = nouvelle lune, 0,5 = pleine lune) après `date`.
    static func next(_ date: Date, fraction f: Double) -> Date {
        var wait = f * synodic - age(date)
        if wait <= 0.2 { wait += synodic }
        return date.addingTimeInterval(wait * 86_400)
    }
}

/// La partie éclairée de la lune (hémisphère nord : croissante à droite).
struct MoonLitShape: Shape {
    var fraction: Double

    func path(in rect: CGRect) -> Path {
        let r = min(rect.width, rect.height) / 2
        let c = CGPoint(x: rect.midX, y: rect.midY)
        let waxing = fraction < 0.5
        let k = cos(2 * .pi * fraction)
        var p = Path()
        // Le bord éclairé : demi-cercle à droite (croissante) ou à gauche (décroissante).
        p.addArc(center: c, radius: r, startAngle: .degrees(-90), endAngle: .degrees(90), clockwise: !waxing)
        // Le terminateur : demi-ellipse de largeur r·|k|, du bas vers le haut.
        let rx = r * abs(k)
        let bulgeRight = waxing ? (k > 0) : (k < 0)
        let steps = 40
        for i in 0...steps {
            let t = Double(i) / Double(steps)
            let y = c.y + r - 2 * r * t
            let dy = (y - c.y) / r
            let dx = rx * sqrt(Swift.max(0, 1 - dy * dy))
            p.addLine(to: CGPoint(x: c.x + (bulgeRight ? dx : -dx), y: y))
        }
        p.closeSubpath()
        return p
    }
}

struct MoonDisc: View {
    let date: Date
    var size: CGFloat = 56
    private let lit = Color(red: 244 / 255, green: 227 / 255, blue: 166 / 255)

    var body: some View {
        ZStack {
            Circle().fill(Color.white.opacity(0.10))
            MoonLitShape(fraction: Moon.fraction(date))
                .fill(lit)
                .shadow(color: lit.opacity(0.45), radius: 6)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

// MARK: - Météo façon télé : maintenant, soleil, lune

enum WxFmt {
    static func round(_ v: Double?) -> String {
        guard let v else { return "–" }
        return "\(Int(v.rounded()))°"
    }

    /// « 9 h 05 »
    static func hm(_ seconds: Double) -> String {
        let m = Int((seconds / 60).rounded())
        return "\(m / 60) h \(String(format: "%02d", m % 60))"
    }

    static func dayMonth(_ d: Date) -> String {
        let f = DateFormatter()
        f.locale = L10n.locale
        f.dateFormat = tr("d MMM")
        return f.string(from: d)
    }

    static func hour(_ ms: Double) -> String {
        let h = Calendar.current.component(.hour, from: Fmt.date(ms: ms))
        return L10n.lang == "fr" ? "\(h) h" : "\(h):00"
    }

    static func dayKey(_ ms: Double) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: Fmt.date(ms: ms))
    }
}

/// Les trois bandeaux du haut (comme sur la télé) : Maintenant, Soleil, Lune.
struct WeatherTopCards: View {
    let w: WeatherReport
    var day: Int = 0
    @Environment(\.horizontalSizeClass) private var hSize

    private var d: WeatherDay? { w.daily.indices.contains(day) ? w.daily[day] : w.daily.first }
    private var moonDate: Date { d.flatMap { DayLabel.date($0.date) } ?? Date() }

    var body: some View {
        if hSize == .regular {
            HStack(alignment: .top, spacing: 14) {
                now.frame(maxWidth: .infinity)
                sun.frame(maxWidth: .infinity)
                moon.frame(maxWidth: .infinity)
            }
            .fixedSize(horizontal: false, vertical: true)
        } else {
            VStack(spacing: 12) {
                now
                HStack(alignment: .top, spacing: 12) {
                    sun
                    moon
                }
                .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var now: some View {
        let c = w.current
        let code = c.code.map { Int($0) }
        let today = w.daily.first
        var facts: [String] = []
        if let a = c.apparent { facts.append(tr("Ressenti \(WxFmt.round(a))")) }
        if let h = c.humidity { facts.append(tr("Humidité \(Fmt.percent(h))")) }
        if let t = today { facts.append(tr("Min \(WxFmt.round(t.tmin)) · Max \(WxFmt.round(t.tmax))")) }
        var air: [String] = []
        if let wind = c.wind {
            air.append(tr("Vent \(Int(wind.rounded())) km/h") + ((c.gust ?? 0) > 0 ? tr(", rafales \(Int((c.gust ?? 0).rounded()))") : ""))
        }
        if let p = c.pressure { air.append(tr("\(Int(p.rounded())) hPa")) }
        return VStack(alignment: .leading, spacing: 8) {
            Text(tr("Maintenant")).font(.subheadline.weight(.bold)).foregroundStyle(NeoStyle.ink2)
            HStack(spacing: 14) {
                Image(systemName: Weather.symbol(code, isDay: c.isDay ?? true))
                    .symbolRenderingMode(.multicolor)
                    .font(.system(size: 46))
                VStack(alignment: .leading, spacing: 0) {
                    Text(WxFmt.round(c.temp))
                        .font(.system(size: 52, weight: .heavy, design: .rounded))
                        .foregroundStyle(NeoStyle.thermal(c.temp))
                    Text(Weather.label(code)).font(.headline).foregroundStyle(NeoStyle.ink)
                }
            }
            if !facts.isEmpty { Text(facts.joined(separator: " · ")).font(.caption).foregroundStyle(NeoStyle.ink2) }
            if !air.isEmpty { Text(air.joined(separator: " · ")).font(.caption).foregroundStyle(NeoStyle.ink2) }
        }
        .neoCard()
        .accessibilityElement(children: .combine)
    }

    private var sun: some View {
        let prev = day > 0 && w.daily.indices.contains(day - 1) ? w.daily[day - 1] : nil
        let delta: Int? = {
            guard let a = d?.daylight, let b = prev?.daylight else { return nil }
            return Int(((a - b) / 60).rounded())
        }()
        return VStack(alignment: .leading, spacing: 8) {
            Text(day == 0 ? tr("Soleil") : tr("Soleil · \(DayLabel.short(d?.date ?? ""))")).font(.subheadline.weight(.bold)).foregroundStyle(NeoStyle.ink2)
            line("sunrise.fill", tr("Lever"), d?.sunrise.map { Fmt.time(Fmt.date(ms: $0)) } ?? "–")
            line("sunset.fill", tr("Coucher"), d?.sunset.map { Fmt.time(Fmt.date(ms: $0)) } ?? "–")
            line("hourglass", tr("Jour"), (d?.daylight.map { WxFmt.hm($0) } ?? "–") + (delta.map { " \($0 >= 0 ? "+" : "−")\(abs($0))" } ?? ""))
            if let uv = d?.uv { line("sun.max", "UV", "\(Int(uv.rounded()))") }
        }
        .neoCard(padding: 14)
        .accessibilityElement(children: .combine)
    }

    private var moon: some View {
        let t = moonDate
        return VStack(alignment: .leading, spacing: 8) {
            Text(tr("Lune")).font(.subheadline.weight(.bold)).foregroundStyle(NeoStyle.ink2)
            HStack(spacing: 10) {
                MoonDisc(date: t, size: 44)
                VStack(alignment: .leading, spacing: 2) {
                    Text(Moon.phase(t)).font(.subheadline.weight(.bold)).foregroundStyle(NeoStyle.ink).fixedSize(horizontal: false, vertical: true)
                    Text(tr("\(Int((Moon.light(t) * 100).rounded())) % éclairée")).font(.caption).foregroundStyle(NeoStyle.ink2)
                }
            }
            line("circle.fill", tr("Pleine"), WxFmt.dayMonth(Moon.next(t, fraction: 0.5)))
            line("circle", tr("Nouvelle"), WxFmt.dayMonth(Moon.next(t, fraction: 0)))
        }
        .neoCard(padding: 14)
        .accessibilityElement(children: .combine)
    }

    private func line(_ symbol: String, _ label: String, _ value: String) -> some View {
        HStack(spacing: 6) {
            Image(systemName: symbol).font(.caption).foregroundStyle(NeoStyle.ink3).frame(width: 18)
            Text(label).font(.subheadline).foregroundStyle(NeoStyle.ink2).lineLimit(1).minimumScaleFactor(0.8)
            Spacer(minLength: 4)
            Text(value).font(.subheadline.weight(.bold)).foregroundStyle(NeoStyle.ink).lineLimit(1).minimumScaleFactor(0.8)
        }
    }
}

/// Heure par heure, en bande qu'on fait défiler.
struct WeatherHourStrip: View {
    let hours: [WeatherHour]

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 0) {
                ForEach(Array(hours.enumerated()), id: \.offset) { entry in
                    let h = entry.element
                    VStack(spacing: 6) {
                        Text(WxFmt.hour(h.t)).font(.caption.weight(.bold)).foregroundStyle(NeoStyle.ink2)
                        Image(systemName: Weather.symbol(h.code.map { Int($0) }, isDay: h.isDay ?? true))
                            .symbolRenderingMode(.multicolor)
                            .font(.title3)
                            .frame(height: 26)
                        Text(WxFmt.round(h.temp)).font(.subheadline.weight(.heavy)).foregroundStyle(NeoStyle.thermal(h.temp))
                        Text((h.precipProb ?? 0) >= 10 ? Fmt.percent(h.precipProb) : " ")
                            .font(.caption2)
                            .foregroundStyle(NeoStyle.glacier)
                    }
                    .frame(width: 58)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(WxFmt.hour(h.t)) : \(Fmt.temperature(h.temp)), \(Weather.label(h.code.map { Int($0) }))")
                }
            }
            .padding(.vertical, 4)
        }
        .neoCard(padding: 10)
    }
}

/// Les jours en tuiles (comme sur la télé) ; toucher une tuile choisit le jour.
struct WeatherDayTiles: View {
    let days: [WeatherDay]
    @Binding var selected: Int
    @Environment(\.horizontalSizeClass) private var hSize

    var body: some View {
        let lo = days.map(\.tmin).min() ?? 0
        let hi = days.map(\.tmax).max() ?? 1
        let span = Swift.max(1, hi - lo)
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: hSize == .regular ? 8 : 4), spacing: 8) {
            ForEach(Array(days.enumerated()), id: \.offset) { entry in
                let d = entry.element
                let on = selected == entry.offset
                Button {
                    Haptics.tap()
                    selected = entry.offset
                } label: {
                    VStack(spacing: 5) {
                        Text(entry.offset == 0 ? tr("Auj.") : entry.offset == 1 ? tr("Demain") : DayLabel.short(d.date))
                            .font(.caption.weight(.bold))
                            .foregroundStyle(on ? NeoStyle.ember : NeoStyle.ink2)
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                        Image(systemName: Weather.symbol(d.code.map { Int($0) }))
                            .symbolRenderingMode(.multicolor)
                            .font(.title3)
                            .frame(height: 24)
                        HStack(spacing: 3) {
                            Text(WxFmt.round(d.tmax)).font(.subheadline.weight(.heavy)).foregroundStyle(NeoStyle.thermal(d.tmax))
                            Text(WxFmt.round(d.tmin)).font(.caption.weight(.bold)).foregroundStyle(NeoStyle.ink2)
                        }
                        .lineLimit(1)
                        .minimumScaleFactor(0.7)
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Capsule().fill(Color.white.opacity(0.08))
                                Capsule()
                                    .fill(LinearGradient(colors: [NeoStyle.thermal(d.tmin), NeoStyle.thermal(d.tmax)], startPoint: .leading, endPoint: .trailing))
                                    .frame(width: Swift.max(4, geo.size.width * CGFloat((d.tmax - d.tmin) / span)))
                                    .offset(x: geo.size.width * CGFloat((d.tmin - lo) / span))
                            }
                        }
                        .frame(height: 5)
                        Text((d.precipProb ?? 0) >= 20 ? Fmt.percent(d.precipProb) : " ")
                            .font(.caption2)
                            .foregroundStyle(NeoStyle.glacier)
                    }
                    .padding(.vertical, 10)
                    .padding(.horizontal, 6)
                    .frame(maxWidth: .infinity)
                    .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(.ultraThinMaterial))
                    .overlay(
                        RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                            .stroke(on ? NeoStyle.ember : Color.white.opacity(0.14), lineWidth: on ? 1.5 : 1)
                    )
                }
                .buttonStyle(PressableStyle())
                .accessibilityLabel(tr("\(DayLabel.relative(d.date, index: entry.offset)) : \(Weather.label(d.code.map { Int($0) })), de \(Fmt.temperature(d.tmin)) à \(Fmt.temperature(d.tmax))"))
                .accessibilityAddTraits(on ? .isSelected : [])
            }
        }
    }
}

/// Accueil : la météo du jour (maintenant, soleil, lune) ; un toucher ouvre la page Météo.
/// 1.26 — la lecture est faite par l'accueil (`HomeWeather.keepFresh`) : posée sur un `Group` vide,
/// elle ne partait jamais tant que la page Météo n'avait pas été ouverte une fois.
struct HomeWeatherCards: View {
    let report: WeatherReport

    var body: some View {
        NavigationLink(value: Route.weather) {
            WeatherTopCards(w: report)
        }
        .buttonStyle(PressableStyle())
        .accessibilityHint(tr("Ouvre la page Météo"))
    }
}

enum HomeWeather {
    /// Les prévisions de la maison affichée : tout de suite celles déjà lues, puis toutes les demi-heures.
    @MainActor
    static func keepFresh(_ model: AppModel, into report: Binding<WeatherReport?>) async {
        report.wrappedValue = ScreenMemo.get("weather")
        while !Task.isCancelled {
            if let fresh = await model.load(quiet: true, { try await model.api.weather() }) {
                report.wrappedValue = fresh
                ScreenMemo.set("weather", fresh)
            }
            try? await Task.sleep(nanoseconds: 1_800_000_000_000)
        }
    }
}
