import SwiftUI
import UIKit

// MARK: - Modèle (controls.light, /api/devices/:id/light)

/// Ce qu'une lumière sait régler en plus de marche / arrêt.
struct LightCaps: Decodable, Equatable {
    var brightness: Bool?
    /// Plage de blancs réglable, absente si le blanc est fixe.
    var kelvin: KelvinRange?
    var color: Bool?
}

struct KelvinRange: Decodable, Equatable {
    var min: Double
    var max: Double
}

/// Ce que certaines lampes proposent en plus : scènes, minuterie, options.
struct LightExtras: Decodable {
    var scenes: [LightScene]?
    var scene: String?
    var timer: LightTimer?
    var options: [LightOption]?

    static let none = LightExtras(scenes: [], scene: nil, timer: nil, options: [])
}

struct LightScene: Decodable, Identifiable {
    var id: String
    var label: String
    var hint: String?
}

struct LightTimer: Decodable {
    var remaining: Double
    var max: Double?
}

struct LightOption: Decodable, Identifiable {
    var key: String
    var label: String
    var help: String?
    var value: Bool

    var id: String { key }
}

/// L'état d'une lumière lu dans ses relevés.
struct LightState {
    var on: Bool?
    var brightness: Double?
    /// white, color ou scene
    var mode: String?
    var kelvin: Double?
    var color: String?
    /// Teinte d'écran qui évoque ce que fait la lampe.
    var tint: Color
}

/// Une pastille de couleur de la palette.
struct LightSwatch: Identifiable {
    let hex: String
    let label: String

    var id: String { hex }
}

/// Règles des lumières (mêmes que web/src/lib/light.ts).
enum LightMath {
    static let whites: [(kelvin: Double, label: String)] = [
        (2200, tr("Bougie")),
        (2700, tr("Chaud")),
        (3400, tr("Doux")),
        (4200, tr("Neutre")),
        (5200, tr("Jour")),
        (6500, tr("Froid")),
    ]

    /// Des couleurs franches que les ampoules RVB rendent bien.
    static let colors: [LightSwatch] = [
        LightSwatch(hex: "#ff0000", label: tr("Rouge")),
        LightSwatch(hex: "#ff7a00", label: tr("Orange")),
        LightSwatch(hex: "#ffd000", label: tr("Jaune")),
        LightSwatch(hex: "#00c853", label: tr("Vert")),
        LightSwatch(hex: "#00c8ff", label: tr("Turquoise")),
        LightSwatch(hex: "#0050ff", label: tr("Bleu")),
        LightSwatch(hex: "#8a2be2", label: tr("Violet")),
        LightSwatch(hex: "#ff2d95", label: tr("Rose")),
    ]

    static func nameOfWhite(_ kelvin: Double) -> String {
        var best = whites[0]
        for white in whites where abs(white.kelvin - kelvin) < abs(best.kelvin - kelvin) {
            best = white
        }
        return best.label
    }

    /// Teinte d'écran d'un blanc en kelvins : la couleur du corps noir, adoucie vers le blanc.
    static func kelvinColor(_ kelvin: Double) -> Color {
        let t: Double = Swift.min(40000, Swift.max(1000, kelvin)) / 100
        let r: Double = t <= 66 ? 255 : 329.698727446 * pow(t - 60, -0.1332047592)
        let g: Double = t <= 66 ? 99.4708025861 * log(t) - 161.1195681661 : 288.1221695283 * pow(t - 60, -0.0755148492)
        let b: Double = t >= 66 ? 255 : (t <= 19 ? 0 : 138.5177312231 * log(t - 10) - 305.0447927307)
        return Color(red: soften(r), green: soften(g), blue: soften(b))
    }

    private static func soften(_ value: Double) -> Double {
        let v: Double = Swift.min(255, Swift.max(0, value))
        return (255 - (255 - v) * 0.55) / 255
    }

    /// « #ff7a00 » → rouge, vert, bleu de 0 à 255.
    static func rgb(_ hex: String) -> (r: Double, g: Double, b: Double)? {
        let clean = hex.trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        guard clean.count == 6, let value = UInt32(clean, radix: 16) else { return nil }
        return (r: Double((value >> 16) & 0xFF), g: Double((value >> 8) & 0xFF), b: Double(value & 0xFF))
    }

    /// Nom courant de la couleur la plus proche de la palette.
    static func nameOfColor(_ hex: String) -> String {
        guard let c = rgb(hex) else { return hex }
        if c.r > 235 && c.g > 235 && c.b > 235 { return tr("Blanc") }
        var best = colors[0]
        var distance = Double.infinity
        for swatch in colors {
            guard let p = rgb(swatch.hex) else { continue }
            let dr: Double = c.r - p.r
            let dg: Double = c.g - p.g
            let db: Double = c.b - p.b
            let d: Double = dr * dr + dg * dg + db * db
            if d < distance {
                distance = d
                best = swatch
            }
        }
        return best.label
    }

    /// Couleur choisie dans le sélecteur du système → « #rrggbb ».
    static func hex(_ color: Color) -> String {
        var r: CGFloat = 0
        var g: CGFloat = 0
        var b: CGFloat = 0
        var a: CGFloat = 0
        UIColor(color).getRed(&r, green: &g, blue: &b, alpha: &a)
        func part(_ v: CGFloat) -> Int { Int((Swift.min(1, Swift.max(0, v)) * 255).rounded()) }
        return String(format: "#%02x%02x%02x", part(r), part(g), part(b))
    }

    static func state(_ device: NeoDevice) -> LightState {
        let on = device.flag("on")
        let brightness = device.number("brightness")
        let kelvin = device.number("colorTemp")
        var color: String?
        if let raw = device.readings?["color"]?.string, raw.hasPrefix("#"), rgb(raw) != nil {
            color = raw
        }
        var mode: String?
        if let raw = device.readings?["lightMode"]?.string, ["white", "color", "scene"].contains(raw) {
            mode = raw
        } else if kelvin != nil {
            mode = "white"
        } else if color != nil {
            mode = "color"
        }
        var tint = kelvinColor(3000)
        if mode == "color", let color {
            tint = Color(css: color)
        } else if mode == "white", let kelvin {
            tint = kelvinColor(kelvin)
        }
        return LightState(on: on, brightness: brightness, mode: mode, kelvin: kelvin, color: color, tint: tint)
    }

    /// « Éteinte », « Allumée · 40 % · Orange », « Allumée · 80 % · Chaud »… (sans l'état si `withState` est faux)
    static func summary(_ s: LightState, withState: Bool = true) -> String {
        guard let on = s.on else { return tr("État inconnu") }
        if !on { return withState ? tr("Éteinte") : "" }
        var parts: [String] = withState ? [tr("Allumée")] : []
        if let brightness = s.brightness { parts.append(Fmt.percent(brightness)) }
        if s.mode == "color", let color = s.color {
            parts.append(nameOfColor(color))
        } else if s.mode == "white", let kelvin = s.kelvin {
            parts.append(nameOfWhite(kelvin))
        } else if s.mode == "scene" {
            parts.append(tr("Scène"))
        }
        return parts.joined(separator: " · ")
    }

    /// Teinte de l'arc du cadran à cet endroit : ambre, blanc, bleu pâle.
    /// Teinte du cadran à cet endroit : ambre, blanc, bleu pâle (blancs) ou sombre, ambre, plein feu (luminosité).
    static func dialTint(_ x: Double, ramp: DialRamp = .white) -> Color {
        let warm: [Double] = ramp == .white ? [246, 201, 96] : [92, 74, 46]
        let mid: [Double] = ramp == .white ? [255, 253, 247] : [226, 178, 92]
        let cool: [Double] = ramp == .white ? [200, 228, 252] : [255, 247, 226]
        let from: [Double] = x < 0.5 ? warm : mid
        let to: [Double] = x < 0.5 ? mid : cool
        let k: Double = Swift.min(1, Swift.max(0, x < 0.5 ? x * 2 : (x - 0.5) * 2))
        let r: Double = (from[0] + (to[0] - from[0]) * k) / 255
        let g: Double = (from[1] + (to[1] - from[1]) * k) / 255
        let b: Double = (from[2] + (to[2] - from[2]) * k) / 255
        return Color(red: r, green: g, blue: b)
    }

    /// « 1 h 05 », « 12 min », « moins d'une minute »
    static func span(_ seconds: Double) -> String {
        if seconds >= 3600 {
            let hours = Int(seconds / 3600)
            let minutes = Int((seconds.truncatingRemainder(dividingBy: 3600) / 60).rounded())
            return "\(hours) h " + String(format: "%02d", minutes)
        }
        if seconds >= 60 { return tr("\(Int((seconds / 60).rounded())) min") }
        return tr("moins d'une minute")
    }
}

// MARK: - Cadran des blancs et de la luminosité (LightDial.svelte)

/// Ce que règle le cadran : le blanc (chaud à gauche, froid à droite) ou la luminosité (sombre à gauche, plein feu à droite).
enum DialRamp {
    case white
    case bright
}

/// Repères du cadran : un fer à cheval de 270°, chaud à gauche, froid à droite (repère 260 × 260).
enum DialGeometry {
    static let size: Double = 260
    static let radius: Double = 94
    static let width: Double = 48
    static let start: Double = 135
    static let sweep: Double = 270

    static func point(_ x: Double) -> (x: Double, y: Double) {
        let a: Double = (start + sweep * x) * Double.pi / 180
        return (x: size / 2 + radius * cos(a), y: size / 2 + radius * sin(a))
    }

    /// Disque de rayon `r` centré sur un point du cadran.
    static func disc(_ at: (x: Double, y: Double), radius r: Double) -> Path {
        Path(ellipseIn: CGRect(x: at.x - r, y: at.y - r, width: r * 2, height: r * 2))
    }

    /// Position du doigt → valeur de 0 à 1 (dans l'ouverture du bas : le bout le plus proche).
    static func read(_ location: CGPoint, side: CGFloat) -> Double {
        guard side > 0 else { return 0.5 }
        let x: Double = Double(location.x / side) * size - size / 2
        let y: Double = Double(location.y / side) * size - size / 2
        let angle: Double = atan2(y, x) * 180 / Double.pi
        let rel: Double = (angle - start + 720).truncatingRemainder(dividingBy: 360)
        if rel > sweep { return rel > sweep + (360 - sweep) / 2 ? 0 : 1 }
        return rel / sweep
    }
}

/// Zone sensible du cadran : l'arc seulement, pour que le centre laisse défiler la page.
struct DialRing: Shape {
    func path(in rect: CGRect) -> Path {
        let side = Swift.min(rect.width, rect.height)
        let k = side / CGFloat(DialGeometry.size)
        var arc = Path()
        arc.addArc(center: CGPoint(x: rect.midX, y: rect.midY), radius: CGFloat(DialGeometry.radius) * k,
                   startAngle: .degrees(DialGeometry.start), endAngle: .degrees(DialGeometry.start + DialGeometry.sweep), clockwise: false)
        return arc.strokedPath(StrokeStyle(lineWidth: CGFloat(DialGeometry.width) * 1.35 * k, lineCap: .round))
    }
}

/// Cadran en fer à cheval pour régler le blanc ou la luminosité d'une lumière. On fait glisser
/// le repère le long de l'arc ; l'ordre part quand on relâche.
struct LightDial<Center: View>: View {
    let value: Double?
    let ramp: DialRamp
    let label: String
    let dim: Bool
    let disabled: Bool
    let onCommit: (Double) -> Void
    let center: (Double) -> Center
    @State private var drag: Double?

    init(value: Double?, ramp: DialRamp = .white, label: String = tr("Température de couleur"), dim: Bool, disabled: Bool, onCommit: @escaping (Double) -> Void, @ViewBuilder center: @escaping (Double) -> Center) {
        self.value = value
        self.ramp = ramp
        self.label = label
        self.dim = dim
        self.disabled = disabled
        self.onCommit = onCommit
        self.center = center
    }

    var body: some View {
        let t: Double = drag ?? value ?? 0.5
        let ramp: DialRamp = self.ramp
        GeometryReader { geo in
            let side: CGFloat = Swift.min(geo.size.width, geo.size.height)
            ZStack {
                Canvas { context, size in
                    context.scaleBy(x: size.width / CGFloat(DialGeometry.size), y: size.height / CGFloat(DialGeometry.size))
                    let middle = CGPoint(x: DialGeometry.size / 2, y: DialGeometry.size / 2)
                    let half: Double = DialGeometry.width / 2
                    context.fill(DialGeometry.disc(DialGeometry.point(0), radius: half), with: .color(LightMath.dialTint(0, ramp: ramp)))
                    context.fill(DialGeometry.disc(DialGeometry.point(1), radius: half), with: .color(LightMath.dialTint(1, ramp: ramp)))
                    let steps = 60
                    for i in 0..<steps {
                        let a0: Double = DialGeometry.start + DialGeometry.sweep * Double(i) / Double(steps)
                        let a1: Double = DialGeometry.start + DialGeometry.sweep * Swift.min(1, (Double(i) + 1.15) / Double(steps))
                        var arc = Path()
                        arc.addArc(center: middle, radius: CGFloat(DialGeometry.radius), startAngle: .degrees(a0), endAngle: .degrees(a1), clockwise: false)
                        context.stroke(arc, with: .color(LightMath.dialTint((Double(i) + 0.5) / Double(steps), ramp: ramp)), lineWidth: CGFloat(DialGeometry.width))
                    }
                    let knob = DialGeometry.disc(DialGeometry.point(t), radius: half - 4)
                    context.fill(knob, with: .color(LightMath.dialTint(t, ramp: ramp)))
                    context.stroke(knob, with: .color(Color.white), lineWidth: 6)
                }
                center(t)
                    .frame(width: side * 0.46, height: side * 0.46)
                    .allowsHitTesting(false)
            }
            .frame(width: side, height: side)
            .contentShape(DialRing())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { gesture in
                        guard !disabled else { return }
                        drag = DialGeometry.read(gesture.location, side: side)
                    }
                    .onEnded { gesture in
                        guard !disabled else { return }
                        let picked = DialGeometry.read(gesture.location, side: side)
                        drag = nil
                        onCommit(picked)
                    }
            )
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .aspectRatio(1, contentMode: .fit)
        // Lampe éteinte : l'arc s'assombrit comme une pièce au crépuscule, il ne devient pas gris.
        .opacity(disabled ? 0.4 : (dim ? 0.72 : 1))
        .saturation(dim ? 0.85 : 1)
        .brightness(dim ? -0.12 : 0)
        .accessibilityElement()
        .accessibilityLabel(Text(label))
        .accessibilityValue(Text("\(Int((t * 100).rounded())) %"))
        .accessibilityAdjustableAction { direction in
            guard !disabled else { return }
            let step: Double = direction == .increment ? 0.05 : -0.05
            onCommit(Swift.min(1, Swift.max(0, t + step)))
        }
    }
}

// MARK: - Carte d'une lumière (LightControl.svelte)

/// Réglage d'une lumière : marche / arrêt, luminosité, et selon la lampe le cadran des blancs
/// (ou de la luminosité quand elle ne règle que ça), les couleurs, les scènes et la minuterie.
struct LightCard: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    let controlEnabled: Bool
    let showsLink: Bool
    let onChanged: () async -> Void

    @State private var extras = LightExtras.none
    /// Onglet choisi à la main ; sinon il suit ce que fait la lampe.
    @State private var picked: String?
    /// Ce qu'on vient de demander s'affiche tout de suite, avant la confirmation de la lampe.
    @State private var sentOn: Bool?
    @State private var sentLevel: Double?
    @State private var sentWarmth: Double?
    @State private var dragLevel: Double?
    /// Numéro du dernier ordre envoyé : seul le plus récent efface l'affichage « demandé ».
    @State private var sentToken = 0
    @State private var busy = false
    @State private var timerOpen = false
    @State private var moreOpen = false
    @State private var custom = Color.orange
    @State private var customTask: Task<Void, Never>?

    init(device: NeoDevice, controlEnabled: Bool, showsLink: Bool = true, onChanged: @escaping () async -> Void) {
        self.device = device
        self.controlEnabled = controlEnabled
        self.showsLink = showsLink
        self.onChanged = onChanged
    }

    private var caps: LightCaps {
        device.controls?.light ?? LightCaps(brightness: false, kelvin: nil, color: false)
    }

    private var disabled: Bool { !controlEnabled || device.isDead }

    private var tabs: [String] {
        var out: [String] = []
        if caps.kelvin != nil {
            out.append("white")
        } else if caps.brightness == true {
            out.append("bright")
        }
        if caps.color == true { out.append("color") }
        if !(extras.scenes ?? []).isEmpty { out.append("scene") }
        return out
    }

    private func currentTab(_ s: LightState, tabs: [String]) -> String {
        if let picked, tabs.contains(picked) { return picked }
        if let mode = s.mode {
            if tabs.contains(mode) { return mode }
            if mode == "white", tabs.contains("bright") { return "bright" }
        }
        return tabs.first ?? ""
    }

    private static func tabLabel(_ tab: String) -> String {
        switch tab {
        case "white": return tr("Blanc")
        case "bright": return tr("Luminosité")
        case "color": return tr("Couleur")
        default: return tr("Scène")
        }
    }

    var body: some View {
        let s = LightMath.state(device)
        let on: Bool? = sentOn ?? s.on
        let allTabs = tabs
        let tab = currentTab(s, tabs: allTabs)
        VStack(spacing: 14) {
            header(s, on: on)
            if allTabs.count > 1 {
                Picker(tr("Réglage de la lumière"), selection: Binding<String>(get: { tab }, set: { picked = $0 })) {
                    ForEach(allTabs, id: \.self) { name in
                        Text(LightCard.tabLabel(name)).tag(name)
                    }
                }
                .pickerStyle(.segmented)
            }
            if tab == "white", let range = caps.kelvin {
                whiteDial(s, range: range, on: on)
            } else if tab == "bright" {
                brightDial(s, on: on)
            } else if tab == "color" {
                colorGrid(s, on: on)
            } else if tab == "scene" {
                sceneGrid(on: on)
            }
            if caps.brightness == true && tab != "scene" && tab != "bright" {
                brightnessRow(s)
            }
            bar(s, on: on)
        }
        .neoCard()
        .task(id: device.id) {
            await loadExtras()
        }
        // Minuterie et scène relues au fil du rafraîchissement de l'app.
        .onChange(of: model.lastUpdate) {
            Task { @MainActor in await loadExtras() }
        }
        .sheet(isPresented: $timerOpen) {
            timerSheet(on: on)
        }
        .sheet(isPresented: $moreOpen) {
            moreSheet
        }
    }

    // MARK: En-tête

    private func header(_ s: LightState, on: Bool?) -> some View {
        let stateText: String = on == nil ? tr("État inconnu") : (on == true ? tr("Allumée") : tr("Éteinte"))
        return HStack(alignment: .center, spacing: 12) {
            Image(systemName: on == true ? "lightbulb.fill" : "lightbulb")
                .font(.title3.weight(.semibold))
                .foregroundStyle(on == true ? s.tint : NeoStyle.ink3)
                .frame(width: 40, height: 40)
                .background(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).fill(NeoStyle.panel2))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                if showsLink {
                    NavigationLink(value: Route.device(device.id)) {
                        HStack(spacing: 4) {
                            Text(device.name)
                                .font(.headline)
                                .foregroundStyle(NeoStyle.ink)
                            Chevron()
                        }
                    }
                    .buttonStyle(.plain)
                } else {
                    Text(stateText)
                        .font(NeoStyle.display(.headline))
                        .foregroundStyle(NeoStyle.ink)
                }
                Text(statusLine(s, on: on))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            Spacer(minLength: 4)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func statusLine(_ s: LightState, on: Bool?) -> String {
        var shown = s
        shown.on = on
        if let level = sentLevel { shown.brightness = level }
        var text = LightMath.summary(shown, withState: showsLink)
        let remaining: Double = extras.timer?.remaining ?? 0
        if remaining > 0 {
            let verb: String = on == true ? tr("s'éteint") : tr("s'allume")
            let tail: String = tr("\(verb) dans \(LightMath.span(remaining))")
            text = text.isEmpty ? tail : text + " · " + tail
        }
        return text.isEmpty ? " " : text
    }

    // MARK: Blanc, couleur, scène

    private func whiteDial(_ s: LightState, range: KelvinRange, on: Bool?) -> some View {
        let span: Double = Swift.max(1, range.max - range.min)
        let actual: Double? = s.kelvin.map { Swift.min(1, Swift.max(0, ($0 - range.min) / span)) }
        return LightDial(value: sentWarmth ?? actual, dim: on == false || s.mode == "scene", disabled: disabled || busy, onCommit: { t in
            let kelvin: Double = ((range.min + t * span) / 10).rounded() * 10
            sentWarmth = t
            send(["kelvin": .number(kelvin)])
        }, center: { t in
            let kelvin: Double = ((range.min + t * span) / 10).rounded() * 10
            VStack(spacing: 2) {
                Text("\(Int((t * 100).rounded()))" + Fmt.nbsp + "%")
                    .font(.system(size: 30, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(NeoStyle.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                Text(tr("Température de couleur"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
                    .multilineTextAlignment(.center)
                Text(LightMath.nameOfWhite(kelvin) + " · \(Int(kelvin)) K")
                    .font(.caption2)
                    .foregroundStyle(NeoStyle.ink3)
            }
        })
        .frame(maxWidth: 250)
        .frame(maxWidth: .infinity)
    }

    /// Lampe qui ne règle que la luminosité : le même cadran, du sombre au plein feu.
    private func brightDial(_ s: LightState, on: Bool?) -> some View {
        let actual: Double? = s.brightness.map { Swift.min(1, Swift.max(0, $0 / 100)) }
        let shown: Double = sentLevel.map { $0 / 100 } ?? actual ?? 1
        return LightDial(value: shown, ramp: .bright, label: tr("Luminosité"), dim: on == false, disabled: disabled || busy, onCommit: { t in
            let level: Double = Swift.max(1, (t * 100).rounded())
            sentLevel = level
            send(["brightness": .number(level)])
        }, center: { t in
            VStack(spacing: 2) {
                Text("\(Int(Swift.max(1, (t * 100).rounded())))" + Fmt.nbsp + "%")
                    .font(.system(size: 30, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(NeoStyle.ink)
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                Text(tr("Luminosité"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
                    .multilineTextAlignment(.center)
            }
        })
        .frame(maxWidth: 250)
        .frame(maxWidth: .infinity)
    }

    private func colorGrid(_ s: LightState, on: Bool?) -> some View {
        VStack(spacing: 10) {
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 10), count: 4), spacing: 10) {
                ForEach(LightMath.colors) { swatch in
                    let active: Bool = on == true && s.mode == "color" && s.color?.lowercased() == swatch.hex
                    Button {
                        Haptics.tap()
                        send(["color": .string(swatch.hex)])
                    } label: {
                        VStack(spacing: 4) {
                            Circle()
                                .fill(Color(css: swatch.hex))
                                .frame(width: 40, height: 40)
                                .overlay(Circle().stroke(active ? NeoStyle.ink : NeoStyle.line2, lineWidth: active ? 3 : 1))
                            Text(swatch.label)
                                .font(.caption2)
                                .foregroundStyle(NeoStyle.ink2)
                                .lineLimit(1)
                                .minimumScaleFactor(0.7)
                        }
                        .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(PressableStyle())
                    .disabled(disabled || busy)
                    .accessibilityLabel(Text(swatch.label))
                    .accessibilityAddTraits(active ? .isSelected : [])
                }
            }
            ColorPicker(tr("Autre couleur"), selection: $custom, supportsOpacity: false)
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink2)
                .disabled(disabled)
                .onChange(of: custom) {
                    sendCustomSoon()
                }
        }
    }

    private func sceneGrid(on: Bool?) -> some View {
        LazyVGrid(columns: [GridItem(.flexible(), spacing: 10), GridItem(.flexible(), spacing: 10)], spacing: 10) {
            ForEach(extras.scenes ?? []) { scene in
                let active: Bool = on == true && extras.scene == scene.id
                Button {
                    Haptics.tap()
                    extra(.object(["scene": .string(scene.id)]), done: nil)
                } label: {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(scene.label)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(NeoStyle.ink)
                        if let hint = scene.hint, !hint.isEmpty {
                            Text(hint)
                                .font(.caption)
                                .foregroundStyle(NeoStyle.ink2)
                                .lineLimit(2)
                                .multilineTextAlignment(.leading)
                        }
                    }
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .padding(12)
                    .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(NeoStyle.panel2))
                    .overlay(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).stroke(active ? NeoStyle.ink : NeoStyle.line, lineWidth: active ? 2 : 1))
                }
                .buttonStyle(PressableStyle())
                .disabled(disabled || busy)
                .accessibilityAddTraits(active ? .isSelected : [])
            }
        }
    }

    // MARK: Luminosité, marche / arrêt

    private func brightnessRow(_ s: LightState) -> some View {
        let level: Double = dragLevel ?? sentLevel ?? s.brightness ?? 100
        return HStack(spacing: 12) {
            Image(systemName: "sun.max.fill")
                .foregroundStyle(NeoStyle.ink2)
                .accessibilityHidden(true)
            Slider(value: Binding<Double>(get: { level }, set: { dragLevel = $0 }), in: 1...100, step: 1, onEditingChanged: { editing in
                if !editing, let value = dragLevel {
                    sentLevel = value
                    dragLevel = nil
                    send(["brightness": .number(value.rounded())])
                }
            })
            .tint(s.tint)
            .disabled(disabled)
            .accessibilityLabel(Text(tr("Luminosité de \(device.name)")))
            Text(Fmt.percent(level))
                .font(.subheadline.weight(.bold))
                .monospacedDigit()
                .foregroundStyle(NeoStyle.ink)
                .frame(minWidth: 52, alignment: .trailing)
        }
    }

    private func bar(_ s: LightState, on: Bool?) -> some View {
        let remaining: Double = extras.timer?.remaining ?? 0
        let hasTimer: Bool = extras.timer != nil
        let hasOptions: Bool = !(extras.options ?? []).isEmpty
        let lit: Bool = on == true
        let action: String = lit ? tr("Éteindre") : tr("Allumer")
        return HStack(alignment: .center) {
            if hasTimer {
                sideButton(symbol: "hourglass", label: remaining > 0 ? LightMath.span(remaining) : tr("Minuterie"), armed: remaining > 0) {
                    timerOpen = true
                }
            } else {
                Color.clear.frame(width: 72, height: 1)
            }
            Spacer(minLength: 0)
            Button {
                Haptics.tap()
                sentOn = !lit
                send(["on": .bool(!lit)])
            } label: {
                Image(systemName: "power")
                    .font(.title.weight(.bold))
                    .foregroundStyle(lit ? Color.black.opacity(0.8) : NeoStyle.ink2)
                    .frame(width: 68, height: 68)
                    .background(Circle().fill(lit ? s.tint : NeoStyle.panel2))
                    .overlay(Circle().stroke(lit ? s.tint : NeoStyle.line2, lineWidth: 1))
            }
            .buttonStyle(PressableStyle())
            .disabled(disabled || busy)
            .accessibilityLabel(Text("\(action) \(device.name)"))
            Spacer(minLength: 0)
            if hasOptions {
                sideButton(symbol: "square.grid.2x2", label: tr("Plus"), armed: false) {
                    moreOpen = true
                }
            } else {
                Color.clear.frame(width: 72, height: 1)
            }
        }
    }

    private func sideButton(symbol: String, label: String, armed: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: symbol)
                    .font(.title3)
                Text(label)
                    .font(.caption2.weight(.semibold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .foregroundStyle(armed ? NeoStyle.amber : NeoStyle.ink2)
            .frame(width: 72, height: 56)
        }
        .buttonStyle(PressableStyle())
        .disabled(disabled)
    }

    // MARK: Minuterie et options

    private func timerSheet(on: Bool?) -> some View {
        let remaining: Double = extras.timer?.remaining ?? 0
        let lit: Bool = on == true
        let title: String = lit ? tr("Éteindre dans…") : tr("Allumer dans…")
        let running: String = tr("La lampe \(lit ? tr("s'éteindra") : tr("s'allumera")) dans \(LightMath.span(remaining)).")
        let choices: [Int] = [5, 15, 30, 60, 120]
        return NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if remaining > 0 {
                        HStack(spacing: 10) {
                            Text(running)
                                .font(.subheadline)
                                .foregroundStyle(NeoStyle.ink)
                                .fixedSize(horizontal: false, vertical: true)
                            Spacer(minLength: 8)
                            Button(tr("Annuler")) {
                                extra(.object(["timer": .number(0)]), done: tr("Minuterie annulée"))
                            }
                            .buttonStyle(NeoChipStyle(selected: false))
                            .disabled(busy)
                        }
                        .neoCard()
                    }
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 8), count: 3), spacing: 8) {
                        ForEach(choices, id: \.self) { minutes in
                            let label: String = minutes < 60 ? tr("\(minutes) min") : "\(minutes / 60) h"
                            Button(label) {
                                startTimer(Double(minutes), lit: lit)
                            }
                            .buttonStyle(NeoChipStyle(selected: false))
                            .disabled(busy)
                        }
                    }
                    Text(tr("La minuterie tourne dans la lampe elle-même : elle marche même si NeoHome est arrêté."))
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(16)
            }
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("OK") { timerOpen = false }
                }
            }
        }
        .presentationDetents([.medium])
        .presentationBackground(NeoStyle.background)
    }

    private var moreSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    ForEach(extras.options ?? []) { option in
                        Toggle(isOn: Binding<Bool>(get: { option.value }, set: { value in
                            extra(.object(["option": .string(option.key), "value": .bool(value)]), done: nil)
                        })) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(option.label)
                                    .foregroundStyle(NeoStyle.ink)
                                if let help = option.help, !help.isEmpty {
                                    Text(help)
                                        .font(.caption)
                                        .foregroundStyle(NeoStyle.ink2)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        .tint(NeoStyle.moss)
                        .disabled(disabled || busy)
                        .neoCard()
                    }
                }
                .padding(16)
            }
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(tr("Plus de réglages"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("OK") { moreOpen = false }
                }
            }
        }
        .presentationDetents([.medium])
        .presentationBackground(NeoStyle.background)
    }

    // MARK: Lecture et commande

    private func loadExtras() async {
        let id = device.id
        if let fresh = await model.load(quiet: true, { try await model.api.lightExtras(id) }) {
            extras = fresh
        }
    }

    /// Envoie un réglage (marche / arrêt, luminosité, blanc, couleur), puis relit la lampe.
    private func send(_ value: [String: JSONValue]) {
        let id = device.id
        busy = true
        sentToken += 1
        let token: Int = sentToken
        Task { @MainActor in
            let ok: Bool = await model.act(nil) {
                try await model.api.command(device: id, DeviceCommand(action: "light", value: .object(value), confirm: nil))
            }
            await onChanged()
            busy = false
            // La lampe confirme parfois après la réponse du serveur : le réglage demandé reste affiché
            // quelques secondes, sinon le curseur revient un instant à l'ancienne valeur.
            if ok { try? await Task.sleep(nanoseconds: 8_000_000_000) }
            guard token == sentToken else { return }
            sentOn = nil
            sentLevel = nil
            sentWarmth = nil
        }
    }

    /// Scène, minuterie ou option : la lampe répond avec ses réglages à jour.
    private func extra(_ body: JSONValue, done: String?) {
        let id = device.id
        busy = true
        Task { @MainActor in
            await model.act(done) {
                extras = try await model.api.setLightExtra(id, body)
            }
            await onChanged()
            busy = false
        }
    }

    private func startTimer(_ minutes: Double, lit: Bool) {
        let verb: String = lit ? tr("extinction") : tr("allumage")
        extra(.object(["timer": .number((minutes * 60).rounded())]), done: tr("Minuterie lancée : \(verb) dans \(LightMath.span(minutes * 60))"))
        timerOpen = false
    }

    /// Le sélecteur de couleur bouge en continu : l'ordre part quand il s'arrête.
    private func sendCustomSoon() {
        customTask?.cancel()
        let color = custom
        customTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 700_000_000)
            if Task.isCancelled { return }
            send(["color": .string(LightMath.hex(color))])
        }
    }
}
