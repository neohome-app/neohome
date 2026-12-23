import SwiftUI

// MARK: - Chaudière Viessmann par Optolink (1.21) — la même carte que sur le web

struct ViessmannBounds: Decodable, Hashable {
    var key: String
    var min: Double
    var max: Double
}

struct ViessmannFault: Decodable, Hashable {
    var code: String
    var at: Double?
}

struct ViessmannLink: Decodable {
    var connected: Bool?
    var model: String?
    var lastOk: Double?
    var lastError: String?
    var clockDriftMin: Double?
    var faults: [ViessmannFault]?
    var settings: [ViessmannBounds]?
}

struct ViessmannSetBody: Encodable {
    var key: String
    var value: Double
}

/// La chaudière en direct : ce qu'elle fait, où va la chaleur, ses températures, ses consignes
/// qu'on règle d'ici (relues dans la chaudière avant d'être dites faites) et ses compteurs.
struct BoilerLiveCard: View {
    let device: NeoDevice
    /// Relit l'écran qui porte la carte (la fiche d'une pièce garde sa propre copie des appareils).
    /// Sans lui : la liste des appareils de l'appli.
    var onChanged: (() async -> Void)? = nil
    @Environment(AppModel.self) private var model
    @State private var link: ViessmannLink?
    @State private var day: BoilerLiveDay?
    /// Ce qu'on vient de demander, tant que la chaudière ne l'a pas confirmé.
    @State private var want: [String: Double] = [:]
    /// Ce que la chaudière a confirmé (relu), affiché tant que la lecture de l'appareil n'a pas bougé :
    /// sans ça, une copie un peu ancienne de l'appareil remontrait l'ancienne consigne.
    @State private var confirmed: [String: Confirmed] = [:]
    @State private var saving: Set<String> = []
    @State private var timers: [String: Task<Void, Never>] = [:]
    @State private var askStop = false

    private struct Knob: Identifiable {
        var key: String
        var label: String
        var id: String { key }
    }
    struct Confirmed: Equatable {
        var value: Double
        /// La lecture de l'appareil au moment de la confirmation : dès qu'elle change, c'est elle qui compte.
        var over: Double?
    }
    private static let knobs = [
        Knob(key: "hotWaterTarget", label: tr("Eau chaude")),
        Knob(key: "roomTarget", label: tr("Température ambiante")),
        Knob(key: "roomTargetReduced", label: tr("Ambiante réduite")),
    ]
    private static let programs: [Int: String] = [0: tr("Veille"), 1: tr("Eau chaude seulement"), 2: tr("Chauffage et eau")]

    // MARK: Lectures

    private func n(_ key: String) -> Double? { device.number(key) }
    private var offline: Bool { device.isDead || (device.readings?["nodeStatus"]?.string ?? "").lowercased().contains("dead") }
    private var burning: Bool { device.flag("burnerOn") == true && !offline }
    private var pumping: Bool { device.flag("pumpOn") == true && !offline }
    private var toWater: Bool { device.readings?["valve"]?.string == "hotWater" }
    private var activity: String { offline ? "offline" : (device.readings?["activity"]?.string ?? "idle") }
    private var canSet: Bool { !offline && link?.connected == true && !(link?.settings ?? []).isEmpty && model.home?.control?.enabled != false }

    private var say: (title: String, sub: String) {
        switch activity {
        case "heating": return (tr("Chauffe la maison"), tr("Le brûleur tourne pour les radiateurs."))
        case "hotWater": return (tr("Chauffe l'eau chaude"), tr("Le brûleur tourne pour le ballon."))
        case "circulating": return (tr("Fait circuler l'eau"), tr("Brûleur éteint, la pompe tourne encore."))
        case "offline": return (tr("Ne répond plus"), tr("La liaison avec la chaudière est coupée."))
        default: return (tr("En veille"), tr("Rien à chauffer pour l'instant."))
        }
    }

    private func bounds(_ key: String) -> ViessmannBounds? { link?.settings?.first { $0.key == key } }
    /// La consigne en vigueur : celle que la chaudière vient de confirmer, tant que la lecture n'a pas suivi.
    private func latest(_ key: String) -> Double? {
        if let c = confirmed[key], n(key) == c.over { return c.value }
        return n(key)
    }
    private func shown(_ key: String) -> Double? { want[key] ?? latest(key) }
    private func f1(_ v: Double) -> String { Fmt.number((v * 10).rounded() / 10) }
    private func f0(_ v: Double) -> String { Fmt.number(v.rounded(), compact: true) }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(spacing: 10) {
                Image(systemName: "flame.fill")
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(burning ? NeoStyle.ember : NeoStyle.amber))
                VStack(alignment: .leading, spacing: 1) {
                    Text(device.name).font(.headline).foregroundStyle(NeoStyle.ink)
                    if let m = link?.model ?? device.model {
                        Text(m).font(.caption).foregroundStyle(NeoStyle.ink3).lineLimit(1)
                    }
                }
            }
            hero
            path
            tiles
            if canSet { knobsView }
            facts
            notes
            Label(canSet ? tr("Chaque réglage est relu dans la chaudière avant d'être dit fait") : tr("Lecture seule"), systemImage: "leaf")
                .font(.caption2)
                .foregroundStyle(NeoStyle.ink3)
        }
        .neoCard()
        .task(id: device.id) { await load() }
        .confirmationDialog(tr("Mettre la chaudière en veille ?"), isPresented: $askStop, titleVisibility: .visible) {
            Button(tr("Mettre en veille"), role: .destructive) { commit("boilerMode", 0) }
            Button(tr("Annuler"), role: .cancel) {}
        } message: {
            Text(tr("Plus de chauffage ni d'eau chaude : elle ne garde que sa protection contre le gel."))
        }
    }

    // MARK: Ce qu'elle fait

    private var hero: some View {
        let power = n("burnerPower")
        return HStack(spacing: 16) {
            ZStack {
                Circle().trim(from: 0, to: 0.75)
                    .stroke(Color.white.opacity(0.10), style: StrokeStyle(lineWidth: 8, lineCap: .round))
                    .rotationEffect(.degrees(135))
                Circle().trim(from: 0, to: burning ? 0.75 * Swift.min(1, Swift.max(0.02, (power ?? 0) / 100)) : 0)
                    .stroke(NeoStyle.ember, style: StrokeStyle(lineWidth: 8, lineCap: .round))
                    .rotationEffect(.degrees(135))
                    .animation(.easeOut(duration: 0.6), value: power)
                Image(systemName: burning ? "flame.fill" : "flame")
                    .font(.system(size: 28))
                    .foregroundStyle(burning ? NeoStyle.ember : NeoStyle.ink3)
                    .symbolEffect(.pulse, isActive: burning)
            }
            .frame(width: 84, height: 84)
            VStack(alignment: .leading, spacing: 2) {
                Text(say.title).font(.headline).foregroundStyle(NeoStyle.ink)
                if burning, let power {
                    HStack(alignment: .firstTextBaseline, spacing: 2) {
                        Text(f0(power)).font(.system(size: 38, weight: .heavy, design: .rounded))
                        Text("%").font(.headline)
                    }
                    .foregroundStyle(NeoStyle.ember)
                    Text(tr("de la puissance du brûleur")).font(.caption).foregroundStyle(NeoStyle.ink2)
                } else {
                    Text(say.sub).font(.caption).foregroundStyle(NeoStyle.ink2)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: 18, style: .continuous)
                .fill(burning ? AnyShapeStyle(RadialGradient(colors: [NeoStyle.ember.opacity(0.25), .clear], center: .leading, startRadius: 0, endRadius: 220)) : AnyShapeStyle(Color.white.opacity(0.04)))
        )
        .overlay(RoundedRectangle(cornerRadius: 18, style: .continuous).stroke(burning ? NeoStyle.ember.opacity(0.45) : Color.white.opacity(0.12), lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    /// Le chemin de la chaleur : brûleur, pompe, puis radiateurs ou ballon.
    private var path: some View {
        let pump = n("pumpSpeed")
        return HStack(spacing: 6) {
            node("flame.fill", tr("Brûleur"), on: burning)
            pipe(on: burning)
            node("fan", pumping && pump != nil ? tr("Pompe \(f0(pump!)) %") : tr("Pompe"), on: pumping)
            pipe(on: pumping)
            VStack(spacing: 6) {
                node("heater.vertical", tr("Radiateurs"), on: pumping && !toWater)
                node("drop", tr("Eau chaude"), on: pumping && toWater, tint: NeoStyle.glacier)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(pumping ? (toWater ? tr("La chaleur va au ballon d'eau chaude") : tr("La chaleur va aux radiateurs")) : tr("La pompe est arrêtée"))
    }

    private func node(_ symbol: String, _ label: String, on: Bool, tint: Color = NeoStyle.ember) -> some View {
        VStack(spacing: 3) {
            Image(systemName: symbol).font(.subheadline)
            Text(label).font(.caption2).lineLimit(1).minimumScaleFactor(0.7)
        }
        .foregroundStyle(on ? tint : NeoStyle.ink3)
        .padding(.vertical, 6).padding(.horizontal, 8)
        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(on ? tint.opacity(0.14) : Color.white.opacity(0.04)))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).stroke(on ? tint.opacity(0.6) : Color.white.opacity(0.12), lineWidth: 1))
    }

    private func pipe(on: Bool) -> some View {
        Rectangle()
            .fill(.clear)
            .frame(height: 2)
            .overlay(
                DashLine().stroke(on ? NeoStyle.ember : Color.white.opacity(0.18), style: StrokeStyle(lineWidth: 2, dash: [5, 4]))
            )
            .frame(maxWidth: .infinity)
    }

    // MARK: Températures

    @ViewBuilder
    private var tiles: some View {
        if let water = n("hotWaterTemp") {
            let target = n("hotWaterTarget")
            VStack(alignment: .leading, spacing: 6) {
                Image(systemName: "drop.fill").foregroundStyle(NeoStyle.glacier)
                value(f1(water))
                Text(tr("Eau chaude") + (target.map { tr(" · réglée sur \(f0($0)) °C") } ?? "")).font(.caption).foregroundStyle(NeoStyle.ink2)
                if let target, target > 20 {
                    GeometryReader { geo in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color.white.opacity(0.08))
                            Capsule().fill(NeoStyle.glacier).frame(width: geo.size.width * CGFloat(Swift.max(0, Swift.min(1, (water - 20) / (target - 20)))))
                        }
                    }
                    .frame(height: 5)
                }
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(NeoStyle.glacier.opacity(0.16)))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(NeoStyle.glacier.opacity(0.45), lineWidth: 1))
        }
        HStack(alignment: .top, spacing: 8) {
            if let t = n("boilerTemp") {
                let flow = n("flowTarget")
                tile("thermometer.medium", f1(t), tr("Chaudière") + (flow != nil && burning && !toWater ? tr(" · vise \(f0(flow!)) °C") : ""), NeoStyle.ember)
            }
            if let o = n("outsideTemp") {
                let meteo = model.home?.outside?.temperature
                tile("sun.max", f1(o), tr("Dehors, à sa sonde") + (meteo.map { tr(" · météo \(f1($0)) °C") } ?? ""), NeoStyle.thermal(o))
            }
            if let fl = n("flueTemp") {
                tile("wind", f0(fl), tr("Fumées"), NeoStyle.ink3)
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func value(_ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 1) {
            Text(text).font(.system(size: 26, weight: .heavy, design: .rounded)).foregroundStyle(NeoStyle.ink)
            Text("°C").font(.caption).foregroundStyle(NeoStyle.ink3)
        }
        .lineLimit(1)
        .minimumScaleFactor(0.7)
    }

    private func tile(_ symbol: String, _ v: String, _ label: String, _ tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Image(systemName: symbol).foregroundStyle(tint)
            value(v)
            Text(label).font(.caption2).foregroundStyle(NeoStyle.ink2).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(tint.opacity(0.12)))
        .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(tint.opacity(0.35), lineWidth: 1))
    }

    // MARK: Réglages

    private var knobsView: some View {
        VStack(spacing: 8) {
            ForEach(Self.knobs) { k in
                if let v = shown(k.key), let b = bounds(k.key) {
                    HStack {
                        Text(k.label).font(.subheadline).foregroundStyle(NeoStyle.ink)
                        Spacer()
                        if saving.contains(k.key) { ProgressView().controlSize(.small) }
                        stepper("minus", disabled: saving.contains(k.key) || v <= b.min, label: tr("\(k.label) : baisser d'un degré")) { step(k.key, -1) }
                        Text("\(f0(v)) °C")
                            .font(.headline.monospacedDigit())
                            .foregroundStyle(want[k.key] != nil ? NeoStyle.ember : NeoStyle.ink)
                            .frame(minWidth: 62)
                        stepper("plus", disabled: saving.contains(k.key) || v >= b.max, label: tr("\(k.label) : monter d'un degré")) { step(k.key, 1) }
                    }
                    .padding(.vertical, 8).padding(.horizontal, 12)
                    .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.05)))
                }
            }
            if let program = latest("boilerMode"), bounds("boilerMode") != nil {
                let current = Int(want["boilerMode"] ?? program)
                VStack(alignment: .leading, spacing: 8) {
                    Text(tr("Programme") + (device.flag("ecoMode") == true ? tr(" · régime économique") : "") + (device.flag("partyMode") == true ? tr(" · régime confort") : ""))
                        .font(.subheadline).foregroundStyle(NeoStyle.ink)
                    Picker(tr("Programme"), selection: Binding(get: { current }, set: { choose($0, from: Int(program)) })) {
                        ForEach([0, 1, 2], id: \.self) { Text(Self.programs[$0] ?? "\($0)").tag($0) }
                    }
                    .pickerStyle(.segmented)
                    .disabled(saving.contains("boilerMode"))
                }
                .padding(12)
                .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(Color.white.opacity(0.05)))
            }
        }
    }

    private func stepper(_ symbol: String, disabled: Bool, label: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.semibold))
                .frame(width: 38, height: 38)
                .background(Circle().fill(Color.white.opacity(0.06)))
                .overlay(Circle().stroke(Color.white.opacity(0.18), lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .foregroundStyle(NeoStyle.ink)
        .disabled(disabled)
        .opacity(disabled ? 0.4 : 1)
        .accessibilityLabel(label)
    }

    /// − / + : plusieurs appuis de suite ne font qu'un envoi, une seconde après le dernier.
    private func step(_ key: String, _ delta: Double) {
        guard let b = bounds(key), let from = shown(key), !saving.contains(key) else { return }
        Haptics.tap()
        want[key] = Swift.max(b.min, Swift.min(b.max, from + delta))
        timers[key]?.cancel()
        timers[key] = Task { @MainActor in
            try? await Task.sleep(for: .seconds(1))
            if Task.isCancelled { return }
            timers[key] = nil
            if let v = want[key] { commit(key, v) }
        }
    }

    private func choose(_ v: Int, from current: Int) {
        guard v != current, !saving.contains("boilerMode") else { return }
        if v == 0 { askStop = true; return }
        commit("boilerMode", Double(v))
    }

    private func commit(_ key: String, _ value: Double) {
        if latest(key) == value { want[key] = nil; return }
        let before = n(key)
        want[key] = value
        saving.insert(key)
        Task { @MainActor in
            do {
                try await model.api.viessmannSet(key: key, value: value)
                Haptics.success()
                // La chaudière a relu la valeur : on la garde affichée, puis on relit l'écran qui porte la carte.
                confirmed[key] = Confirmed(value: value, over: before)
                if let onChanged { await onChanged() } else { await model.loadDevices(quiet: true) }
            } catch {
                Haptics.error()
                model.report(error)
            }
            want[key] = nil
            saving.remove(key)
        }
    }

    // MARK: Compteurs et notes

    private var facts: some View {
        VStack(spacing: 0) {
            if !canSet, let room = n("roomTarget") {
                fact(tr("Consigne d'ambiance"), "\(f0(room)) °C" + (n("roomTargetReduced").map { tr(" · \(f0($0)) °C en réduit") } ?? ""))
            }
            if let slope = n("curveSlope") {
                fact(tr("Courbe de chauffe"), tr("pente \(f1(slope))") + (n("curveLevel").map { tr(" · niveau \($0 > 0 ? "+" : "")\(f0($0)) K") } ?? ""))
            }
            if !canSet, let program = n("boilerMode") {
                fact(tr("Programme"), Self.programs[Int(program)] ?? "n° \(Int(program))")
            }
            if let day {
                fact(day.spanH >= 23 ? tr("Depuis hier") : tr("Depuis \(f0(day.spanH)) h"), tr("\(f0(day.starts)) démarrage\(day.starts > 1 ? "s" : "") · \(Fmt.number(day.hours, compact: true)) h de flamme"))
            }
            if let starts = n("burnerStarts"), let hours = n("burnerHours") {
                fact(tr("Depuis sa mise en service"), tr("\(f0(starts)) démarrages · \(f0(hours)) h de flamme") + (starts > 0 ? tr(" · \(f0(hours * 60 / starts)) min par démarrage") : ""))
            }
        }
    }

    private func fact(_ label: String, _ value: String) -> some View {
        VStack(spacing: 0) {
            Divider().overlay(Color.white.opacity(0.08))
            HStack(alignment: .firstTextBaseline) {
                Text(label).font(.caption).foregroundStyle(NeoStyle.ink3)
                Spacer(minLength: 8)
                Text(value).font(.caption.weight(.semibold)).foregroundStyle(NeoStyle.ink).multilineTextAlignment(.trailing)
            }
            .padding(.vertical, 8)
        }
    }

    @ViewBuilder
    private var notes: some View {
        if offline, let err = link?.lastError {
            note("exclamationmark.circle.fill", err, NeoStyle.alert)
        }
        if let drift = link?.clockDriftMin, abs(drift) >= 5 {
            note("clock", tr("L'horloge de la chaudière \(drift < 0 ? tr("retarde") : tr("avance")) de \(f0(abs(drift))) min : ses programmes horaires sont décalés d'autant."), NeoStyle.amber)
        }
        if let fault = link?.faults?.first {
            note("exclamationmark.circle", tr("Dernier défaut gardé en mémoire : \(fault.code), le \(fault.at.map { faultDate($0) } ?? tr("date inconnue"))."), NeoStyle.amber)
        }
    }

    private func note(_ symbol: String, _ text: String, _ tint: Color) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Image(systemName: symbol).foregroundStyle(tint)
            Text(text).font(.caption).foregroundStyle(NeoStyle.ink).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(10)
        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(tint.opacity(0.14)))
    }

    private func faultDate(_ ms: Double) -> String {
        let f = DateFormatter()
        f.locale = L10n.locale
        f.dateFormat = tr("d MMMM yyyy")
        return f.string(from: Fmt.date(ms: ms))
    }

    private func load() async {
        link = try? await model.api.viessmann()
        async let s = try? model.api.deviceHistory(device.id, key: "burnerStarts", range: .h24)
        async let h = try? model.api.deviceHistory(device.id, key: "burnerHours", range: .h24)
        let starts = await s ?? []
        let hours = await h ?? []
        if let a = starts.first, let b = starts.last, let c = hours.first, let d = hours.last, b.t - a.t >= 3_600_000 {
            day = BoilerLiveDay(starts: b.v - a.v, hours: d.v - c.v, spanH: (b.t - a.t) / 3_600_000)
        }
    }
}

/// Ce que la chaudière a fait sur la dernière journée.
struct BoilerLiveDay: Equatable {
    var starts: Double
    var hours: Double
    var spanH: Double
}

/// Un trait horizontal (les tuyaux pointillés).
private struct DashLine: Shape {
    func path(in rect: CGRect) -> Path {
        var p = Path()
        p.move(to: CGPoint(x: rect.minX, y: rect.midY))
        p.addLine(to: CGPoint(x: rect.maxX, y: rect.midY))
        return p
    }
}
