import SwiftUI

// 1.23 — Charte des icônes : chaque appareil et chaque pièce a son objet en 3D (images « art-… »
// du catalogue), posé sur une tuile de verre dont la teinte dit l'état. Une seule règle partout :
// neutre éteint · ambre allumé · braise chauffe · bleu fermé / détecté · rouge alerte · grisé hors ligne.
// Les menus et les petits boutons gardent des symboles plats : sous 32 points, un objet en relief devient une tache.

enum ArtState {
    case off, on, heat, cool, alert, offline
}

enum DeviceArt {
    /// L'image et la teinte d'un appareil, d'après ses dernières valeurs (`powerOverride` : ce qu'on vient de demander).
    typealias Art = (image: String, state: ArtState)

    private static func art(_ image: String, _ state: ArtState) -> Art {
        (image: image, state: state)
    }

    static func of(_ d: NeoDevice, power powerOverride: Bool? = nil) -> Art {
        let on = powerOverride ?? d.flag("on") ?? false
        if d.isDead { return art(base(d.kind), .offline) }
        switch d.kind {
        case "light": return on ? art("art-ampoule-on", .on) : art("art-ampoule-off", .off)
        case "plug": return on ? art("art-prise-on", .on) : art("art-prise-off", .off)
        case "boiler-plug": return on ? art("art-prise-on", .heat) : art("art-prise-off", .off)
        case "switch": return on ? art("art-interrupteur-on", .on) : art("art-interrupteur-off", .off)
        case "cover":
            let closed = (d.number("position") ?? 100) <= 5
            return closed ? art("art-volet-ferme", .cool) : art("art-volet-ouvert", .off)
        case "contact": return d.flag("contact") == true ? art("art-contact-ouvert", .alert) : art("art-contact-ferme", .off)
        case "leak": return d.flag("leak") == true ? art("art-fuite-alerte", .alert) : art("art-fuite-ok", .off)
        case "smoke": return d.flag("smoke") == true ? art("art-fumee-alerte", .alert) : art("art-fumee-ok", .off)
        case "trv", "thermostat":
            let heating = (d.number("valvePosition") ?? 0) > 5
            return art(base(d.kind), heating ? .heat : .off)
        case "boiler": return d.flag("burnerOn") == true ? art("art-chaudiere-on", .heat) : art("art-chaudiere", .off)
        case "motion": return art("art-mouvement", present(d) ? .cool : .off)
        case "camera": return art("art-camera", d.flag("camPrivate") == true ? .offline : .off)
        case "ev-charger": return art("art-borne", (d.number("powerW") ?? 0) > 50 ? .cool : .off)
        default: return art(base(d.kind), on ? .on : .off)
        }
    }

    static func present(_ d: NeoDevice) -> Bool {
        d.number("motion") == 8 || d.flag("motion") == true || d.flag("occupancy") == true
    }

    /// L'image d'un type d'appareil, au repos.
    static func base(_ kind: String) -> String {
        switch kind {
        case "light": return "art-ampoule-off"
        case "plug", "boiler-plug": return "art-prise-off"
        case "switch": return "art-interrupteur-off"
        case "cover": return "art-volet-ouvert"
        case "contact": return "art-contact-ferme"
        case "leak": return "art-fuite-ok"
        case "smoke": return "art-fumee-ok"
        case "trv": return "art-tete"
        case "thermostat": return "art-thermostat"
        case "boiler": return "art-chaudiere"
        case "sensor": return "art-sonde"
        case "motion": return "art-mouvement"
        case "camera": return "art-camera"
        case "meter": return "art-compteur"
        case "ev-charger": return "art-borne"
        case "home-battery": return "art-batterie"
        case "repeater": return "art-repeteur"
        case "controller": return "art-cle-radio"
        // Porte de garage : pas encore de capteur de position, donc un simple bouton (pas de dessin de porte).
        case "gate", "button": return "art-bouton"
        default: return "art-autre"
        }
    }

    /// L'objet 3D d'une pièce, d'après le nom (ou l'icône choisie à la main).
    static func room(_ name: String, icon: String? = nil) -> String {
        let byIcon = ["sofa": "salon", "armchair": "salon", "bed": "chambre", "baby": "chambre", "kitchen": "cuisine", "bath": "bain", "drop": "bain", "door": "entree", "lamp": "bureau", "car": "garage", "cellar": "cave", "flame": "chaufferie", "house": "maison"]
        if let icon, let r = byIcon[icon] { return "art-piece-\(r)" }
        let n = name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: .current)
        let rules: [(String, [String])] = [
            ("salon", ["salon", "sejour", "living", "tele", "wohnzimmer", "sala de estar"]),
            ("cuisine", ["cuisine", "kitchen", "kuche", "cocina"]),
            ("chambre", ["chambre", "bed", "dortoir", "enfant", "schlafzimmer", "kinderzimmer", "gastezimmer", "dormitorio"]),
            ("bain", ["bain", "douche", "sdb", "toilette", "wc", "bath", "shower", "toilet", "badezimmer", "dusche", "bano", "aseo"]),
            ("entree", ["entree", "couloir", "hall", "palier", "escalier", "entrance", "landing", "stairs", "eingang", "flur", "diele", "treppe", "entrada", "pasillo", "escalera"]),
            ("bureau", ["bureau", "office", "study", "buro", "arbeitszimmer", "despacho", "oficina"]),
            ("garage", ["garage", "atelier", "workshop", "werkstatt", "garaje", "taller"]),
            ("cave", ["cave", "cellier", "cellar", "basement", "keller", "sotano", "bodega", "trastero"]),
            ("buanderie", ["buanderie", "lingerie", "laverie", "laundry", "utility", "waschkuche", "lavadero"]),
            ("chaufferie", ["chaufferie", "technique", "chaudiere", "boiler", "heizraum", "heizung", "calderas"]),
        ]
        for (art, words) in rules where words.contains(where: { n.contains($0) }) {
            return "art-piece-\(art)"
        }
        return "art-piece-maison"
    }
}

/// Un objet 3D sur sa tuile de verre, teintée par l'état.
struct ArtTile: View {
    let image: String
    var state: ArtState = .off
    var size: CGFloat = 52

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        Image(image)
            .resizable()
            .scaledToFit()
            .padding(size * 0.11)
            .frame(width: size, height: size)
            .saturation(state == .offline ? 0 : 1)
            .opacity(state == .offline ? 0.45 : 1)
            .shadow(color: .black.opacity(0.3), radius: 3, x: 0, y: 2)
            .background(
                ZStack {
                    shape.fill(.ultraThinMaterial)
                    shape.fill(LinearGradient(colors: Self.fill(state), startPoint: .topLeading, endPoint: .bottomTrailing))
                }
            )
            .overlay(shape.stroke(Self.edge(state), style: StrokeStyle(lineWidth: 1, dash: state == .offline ? [4, 3] : [])))
            .shadow(color: Self.glow(state), radius: 10)
            .accessibilityHidden(true)
    }

    static func fill(_ s: ArtState) -> [Color] {
        switch s {
        case .off: return [Color.white.opacity(0.16), Color.white.opacity(0.04)]
        case .on: return [Color(hex: 0xFFC46E).opacity(0.55), Color(hex: 0xFF963C).opacity(0.18)]
        case .heat: return [Color(hex: 0xFF783C).opacity(0.55), Color(hex: 0xFF5028).opacity(0.18)]
        case .cool: return [Color(hex: 0x50AAFF).opacity(0.50), Color(hex: 0x3C78FF).opacity(0.16)]
        case .alert: return [Color(hex: 0xFF5046).opacity(0.55), Color(hex: 0xFF3228).opacity(0.18)]
        case .offline: return [Color.white.opacity(0.04), Color.white.opacity(0.02)]
        }
    }

    static func edge(_ s: ArtState) -> Color {
        switch s {
        case .off, .offline: return Color.white.opacity(0.18)
        case .on: return Color(hex: 0xFFCD82).opacity(0.7)
        case .heat: return Color(hex: 0xFF8C5A).opacity(0.7)
        case .cool: return Color(hex: 0x82C8FF).opacity(0.65)
        case .alert: return Color(hex: 0xFF786E).opacity(0.75)
        }
    }

    static func glow(_ s: ArtState) -> Color {
        switch s {
        case .off, .offline: return .clear
        case .on: return Color(hex: 0xFFAA50).opacity(0.35)
        case .heat: return Color(hex: 0xFF6432).opacity(0.35)
        case .cool: return Color(hex: 0x50AAFF).opacity(0.3)
        case .alert: return Color(hex: 0xFF453A).opacity(0.4)
        }
    }
}

/// Un appareil en tuile compacte : son objet 3D, son nom, son état en clair, et le geste le plus
/// courant à portée de doigt (allumer, actionner la porte). Toucher la tuile ouvre le réglage complet.
struct DeviceTile: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    let controlEnabled: Bool
    var onOpen: () -> Void

    @State private var sending = false
    @State private var sent = false

    private var canPower: Bool {
        ["light", "plug", "switch"].contains(device.kind) && (device.controls?.power == true || device.controls?.light != nil) && device.critical != true && !device.isDead && controlEnabled
    }

    var body: some View {
        let on = model.shownPower(device.id, actual: device.flag("on")) ?? false
        let art = DeviceArt.of(device, power: on)
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 12) {
                if device.isCover {
                    // 1.26 : le volet dessiné à sa position, qui glisse pendant qu'il monte ou descend.
                    ShutterTile(state: CoverState(device), dead: device.isDead, size: 52)
                } else {
                    ArtTile(image: art.image, state: art.state, size: 52)
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(device.name)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(NeoStyle.ink)
                        .lineLimit(1)
                    Text(status(on: on))
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink2)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if canPower {
                    Toggle("", isOn: Binding(get: { on }, set: { v in Task { @MainActor in await power(v) } }))
                        .labelsHidden()
                        .tint(Color(hex: 0xFFB347))
                        .accessibilityLabel(on ? tr("Éteindre \(device.name)") : tr("Allumer \(device.name)"))
                }
            }
            if device.isGate && controlEnabled && !device.isDead {
                Button {
                    Task { @MainActor in await pulse() }
                } label: {
                    Label(sent ? tr("Impulsion envoyée") : tr("Actionner"), systemImage: "power")
                        .font(.subheadline.weight(.bold))
                        .frame(maxWidth: .infinity, minHeight: 40)
                        .foregroundStyle(sent ? Color(hex: 0x3A2206) : NeoStyle.ink)
                        .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(sent ? Color(hex: 0xFFB347) : NeoStyle.panel2.opacity(0.7)))
                }
                .buttonStyle(PressableStyle())
                .disabled(sending)
            } else if device.isCover && controlEnabled && !device.isDead {
                // 1.26 : le volet se manœuvre depuis sa vignette ; le réglage fin est sur son écran.
                HStack(spacing: 8) {
                    coverKey("chevron.up", tr("Monter")) { _ = await model.moveCover(device: device.id, to: 100) }
                    if device.controls?.cover?.stop != false {
                        coverKey("stop.fill", tr("Stop")) { _ = await model.moveCover(device: device.id, stop: true) }
                    }
                    coverKey("chevron.down", tr("Descendre")) { _ = await model.moveCover(device: device.id, to: 0) }
                }
            } else if device.isSensor, device.number("temperature") != nil || device.number("humidity") != nil {
                HStack {
                    if let t = device.number("temperature") {
                        reading(Fmt.degrees(t), tr("température"))
                    }
                    if let h = device.number("humidity") {
                        reading("\(Int(h.rounded())) %", tr("humidité"))
                    }
                }
            } else if device.kind == "light", on, let b = device.number("brightness"), b > 0 {
                GeometryReader { geo in
                    ZStack(alignment: .leading) {
                        Capsule().fill(NeoStyle.line)
                        Capsule().fill(LinearGradient(colors: [Color(hex: 0xFFCF86), Color(hex: 0xFFB347)], startPoint: .leading, endPoint: .trailing))
                            .frame(width: geo.size.width * min(1, b / 100))
                    }
                }
                .frame(height: 6)
                .accessibilityHidden(true)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(.ultraThinMaterial)
        )
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(LinearGradient(colors: Self.tint(art.state), startPoint: .topLeading, endPoint: .bottomTrailing))
        )
        .overlay(RoundedRectangle(cornerRadius: 22, style: .continuous).stroke(ArtTile.edge(art.state).opacity(art.state == .off ? 0.6 : 1), lineWidth: 1))
        .contentShape(RoundedRectangle(cornerRadius: 22, style: .continuous))
        .onTapGesture {
            Haptics.tap()
            onOpen()
        }
        .accessibilityElement(children: .contain)
        .accessibilityAction(named: tr("Ouvrir le réglage complet")) { onOpen() }
    }

    private static func tint(_ s: ArtState) -> [Color] {
        switch s {
        case .on: return [Color(hex: 0xFFC46E).opacity(0.26), Color(hex: 0xFF963C).opacity(0.05)]
        case .heat: return [Color(hex: 0xFF783C).opacity(0.22), Color(hex: 0xFF5028).opacity(0.04)]
        case .alert: return [Color(hex: 0xFF5046).opacity(0.22), Color(hex: 0xFF3228).opacity(0.04)]
        default: return [Color.white.opacity(0.06), Color.white.opacity(0.02)]
        }
    }

    private func reading(_ value: String, _ label: String) -> some View {
        VStack(spacing: 2) {
            Text(value)
                .font(.title2.weight(.light))
                .monospacedDigit()
                .foregroundStyle(NeoStyle.ink)
            Text(label)
                .font(.caption2)
                .foregroundStyle(NeoStyle.ink3)
        }
        .frame(maxWidth: .infinity)
    }

    private func status(on: Bool) -> String {
        if device.isDead { return tr("Ne répond pas") }
        switch device.kind {
        case "light":
            if on, let b = device.number("brightness"), b > 0, b <= 100 { return tr("Allumée · \(Int(b.rounded())) %") }
            return on ? tr("Allumée") : tr("Éteinte")
        case "plug", "switch", "boiler-plug":
            if on, let w = device.number("powerW"), w >= 1 { return tr("Allumée · \(Int(w.rounded())) W") }
            return on ? tr("Allumée") : tr("Coupée")
        case "cover":
            // La position (« Ouvert à 40 % ») ; le mouvement, c'est le dessin qui le montre.
            return CoverState(device).summary
        case "gate": return tr("Un appui ouvre ou ferme")
        case "contact": return device.flag("contact") == true ? tr("Ouvert") : device.flag("contact") == false ? tr("Fermé") : tr("État inconnu")
        case "leak": return device.flag("leak") == true ? tr("Fuite détectée") : tr("Au sec")
        case "smoke": return device.flag("smoke") == true ? tr("Fumée détectée") : tr("Rien à signaler")
        case "motion": return DeviceArt.present(device) ? tr("Quelqu'un") : tr("Personne")
        case "boiler": return device.flag("burnerOn") == true ? tr("Brûleur allumé") : tr("En veille")
        case "camera": return device.flag("camPrivate") == true ? tr("Masquée") : tr("Filme")
        case "trv", "thermostat":
            var parts: [String] = []
            if let t = device.number("temperature") { parts.append(Fmt.degrees(t)) }
            if let v = device.number("valvePosition") { parts.append(tr("vanne \(Int(v.rounded())) %")) }
            if let b = device.number("battery") { parts.append(tr("pile \(Int(b.rounded())) %")) }
            return parts.joined(separator: " · ")
        default: return device.model ?? ""
        }
    }

    private func power(_ v: Bool) async {
        guard !sending else { return }
        sending = true
        _ = await model.switchPower(device: device.id, on: v, confirm: true)
        sending = false
    }

    private func coverKey(_ symbol: String, _ label: String, _ action: @escaping () async -> Void) -> some View {
        Button {
            Task { @MainActor in
                guard !sending else { return }
                sending = true
                await action()
                sending = false
                await model.refresh()
            }
        } label: {
            Image(systemName: symbol)
                .font(.subheadline.weight(.bold))
                .frame(maxWidth: .infinity, minHeight: 38)
                .foregroundStyle(NeoStyle.ink)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(NeoStyle.panel2.opacity(0.7)))
        }
        .buttonStyle(PressableStyle())
        .disabled(sending)
        .accessibilityLabel("\(label) \(device.name)")
    }

    private func pulse() async {
        guard !sending else { return }
        sending = true
        Haptics.tap()
        if await model.pulseGate(device: device.id) {
            sent = true
            try? await Task.sleep(nanoseconds: 2_500_000_000)
            sent = false
        }
        sending = false
    }
}

/// 1.26 — Le volet roulant dessiné à sa vraie position, à la forme de ce qu'il ferme (porte-fenêtre haute,
/// fenêtre, petite fenêtre), avec son coffre et le tablier qui en sort.
///
/// Pendant qu'il bouge, le tablier suit les positions que la passerelle donne (le serveur les relit chaque
/// seconde) : rien de calculé. Seulement si ce volet ne donne jamais sa position en route, il glisse vers sa
/// destination au rythme mesuré sur ses manœuvres passées (`travelS`) et se recale à l'arrivée. Sans mesure
/// non plus, il reste à sa position et ondule dans son sens. `preview` : le curseur qu'on fait glisser.
struct ShutterArt: View {
    let state: CoverState
    var preview: Double?
    var dead = false

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var shown: Double
    @State private var lastChange = Date()
    /// Ce mouvement-ci : d'où il est parti, et si une position de passage est déjà arrivée.
    @State private var startedAt: Int?
    @State private var liveNow = false

    init(state: CoverState, preview: Double? = nil, dead: Bool = false) {
        self.state = state
        self.preview = preview
        self.dead = dead
        // Le dessin est d'abord peint où est le volet ; un mouvement part ensuite.
        _shown = State(initialValue: Double(state.position ?? 100))
    }

    private var real: Double { Double(state.position ?? 100) }
    private var moving: Bool { state.motion != .still }
    /// Glissade au rythme mesuré : seulement quand rien de réel n'arrive en route.
    private var sliding: Bool {
        preview == nil && moving && !liveNow && state.travelS != nil && state.target != nil && state.target != state.position
    }
    private var goal: Double { preview ?? (sliding ? Double(state.target ?? 100) : real) }
    private var wanders: CoverState.Motion? { preview == nil && moving && !liveNow && !sliding ? state.motion : nil }

    var body: some View {
        GeometryReader { geo in
            let side = min(geo.size.width, geo.size.height)
            TimelineView(.animation(paused: wanders == nil || reduceMotion)) { ctx in
                let dir: Double = wanders == .up ? -1 : wanders == .down ? 1 : 0
                let phase: Double = ctx.date.timeIntervalSinceReferenceDate * 2 * Double.pi / 1.2
                let wave: CGFloat = reduceMotion ? 0 : CGFloat(sin(phase) * dir * 0.035) * side
                drawing(u: side / 64, g: ShutterGeometry.of(state.shape, heightPct: state.heightPct), open: shown, wave: wave)
            }
            .frame(width: side, height: side)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .saturation(dead ? 0 : 1)
        .opacity(dead ? 0.45 : 1)
        .onAppear {
            track()
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { slide(to: goal) }
        }
        .onChange(of: state.motion) { track() }
        .onChange(of: state.position) { track() }
        .onChange(of: goal) { _, g in slide(to: g) }
        .accessibilityHidden(true)
    }

    private func track() {
        if !moving {
            startedAt = nil
            liveNow = false
        } else if startedAt == nil {
            startedAt = state.position
            liveNow = state.live
        } else if state.position != startedAt && state.position != state.target {
            liveNow = true
        }
    }

    private func slide(to g: Double) {
        guard g != shown else { return }
        let now = Date()
        let secs: Double
        if reduceMotion {
            secs = 0
        } else if preview != nil {
            secs = 0.15
        } else if sliding, let travel = state.travelS {
            secs = min(120, abs(g - shown) * travel / 100)
        } else if moving {
            // Nouvelle position réelle en route : on y va en autant de temps qu'il en a fallu pour la recevoir.
            secs = min(2.5, max(0.3, now.timeIntervalSince(lastChange)))
        } else {
            secs = 0.6
        }
        lastChange = now
        withAnimation(secs == 0 ? nil : .linear(duration: secs)) { shown = g }
    }

    /// Le dessin, sur une grille de 64 × 64 (`u` = une unité) : cadre, vitre, tablier, coffre, appui.
    private func drawing(u: CGFloat, g: ShutterGeometry, open: Double, wave: CGFloat) -> some View {
        let white = LinearGradient(colors: [.white, Color(hex: 0xC9D3DE)], startPoint: .topLeading, endPoint: .bottomTrailing)
        let gl = g.glass
        return ZStack(alignment: .topLeading) {
            // Cadre et appui (seuil pour une porte-fenêtre).
            RoundedRectangle(cornerRadius: 3 * u, style: .continuous)
                .fill(white)
                .frame(width: g.frame.width * u, height: g.frame.height * u)
                .offset(x: g.frame.minX * u, y: g.frame.minY * u)
            RoundedRectangle(cornerRadius: 1.2 * u, style: .continuous)
                .fill(Color(hex: 0xAAB6C2))
                .frame(width: g.sill.width * u, height: g.sill.height * u)
                .offset(x: g.sill.minX * u, y: g.sill.minY * u)
            // La vitre, son montant, sa traverse, et le tablier qui descend devant.
            ZStack(alignment: .topLeading) {
                Rectangle().fill(LinearGradient(colors: [Color(hex: 0x9FD3FF), Color(hex: 0x3F8FE0)], startPoint: .top, endPoint: .bottom))
                Path { p in
                    if g.mullion {
                        p.move(to: CGPoint(x: gl.width / 2 * u, y: 0)); p.addLine(to: CGPoint(x: gl.width / 2 * u, y: gl.height * u))
                    }
                    if g.transom {
                        p.move(to: CGPoint(x: 0, y: gl.height / 2 * u)); p.addLine(to: CGPoint(x: gl.width * u, y: gl.height / 2 * u))
                    }
                }
                .stroke(Color.white.opacity(0.58), lineWidth: 1.6 * u)
                if g.handle {
                    RoundedRectangle(cornerRadius: 0.7 * u)
                        .fill(Color(hex: 0xE9EEF3))
                        .frame(width: 1.4 * u, height: 5 * u)
                        .offset(x: (gl.width / 2 + 1.6) * u, y: gl.height * 0.52 * u)
                }
                Canvas { ctx, size in
                    let slat = 3.2 * u
                    var y: CGFloat = 0
                    while y < size.height {
                        ctx.fill(Path(CGRect(x: 0, y: y, width: size.width, height: slat)),
                                 with: .linearGradient(Gradient(colors: [Color(hex: 0xF4F7FA), Color(hex: 0xB9C4CF)]), startPoint: CGPoint(x: 0, y: y), endPoint: CGPoint(x: 0, y: y + slat)))
                        ctx.fill(Path(CGRect(x: 0, y: y + slat, width: size.width, height: 0.8 * u)), with: .color(Color(hex: 0x8F9AA6)))
                        y += 4 * u
                    }
                    ctx.fill(Path(CGRect(x: 0, y: size.height - 2.6 * u, width: size.width, height: 2.6 * u)), with: .color(Color(hex: 0x7D8894)))
                }
                .frame(width: gl.width * u, height: gl.height * u)
                .offset(y: -gl.height * u * CGFloat(min(100, max(0, open)) / 100) + wave)
            }
            .frame(width: gl.width * u, height: gl.height * u)
            .clipped()
            .offset(x: gl.minX * u, y: gl.minY * u)
            // Le coffre, d'où sort le tablier.
            RoundedRectangle(cornerRadius: 3 * u, style: .continuous)
                .fill(white)
                .frame(width: g.frame.width * u, height: g.box * u)
                .offset(x: g.frame.minX * u, y: g.frame.minY * u)
            Rectangle()
                .fill(Color(hex: 0x9AA6B2).opacity(0.7))
                .frame(width: (g.frame.width - 4) * u, height: 1.4 * u)
                .offset(x: (g.frame.minX + 2) * u, y: (g.frame.minY + g.box - 2) * u)
        }
        .frame(width: 64 * u, height: 64 * u, alignment: .topLeading)
    }
}

/// Géométrie d'une ouverture, sur la même grille de 64 × 64 que le site (lib/cover.ts) : la vitre a la hauteur
/// réelle de l'ouverture (`heightPct`, relative à la plus haute de la maison : les moteurs tournent tous à la
/// même vitesse, la course la plus longue est la fenêtre la plus haute) ; la largeur dépend de la forme.
struct ShutterGeometry {
    var frame: CGRect
    var box: CGFloat
    var glass: CGRect
    var sill: CGRect
    var mullion: Bool
    var transom: Bool
    var handle: Bool

    static func of(_ shape: CoverState.Shape, heightPct: Double? = nil) -> ShutterGeometry {
        let preset: Double = shape == .door ? 100 : shape == .small ? 32 : 68
        let h = CGFloat(min(100, max(20, heightPct ?? preset)) / 100)
        let gh: CGFloat = 12 + 36 * h
        let gw: CGFloat = shape == .door ? 24 : shape == .small ? 22 : 36
        let margin: CGFloat = shape == .small ? 3 : 4
        let box: CGFloat = shape == .small ? 7 : shape == .door ? 9 : 10
        let fy = (64 - (box + gh + 5)) / 2
        let gx = 32 - gw / 2
        let frame = CGRect(x: gx - margin, y: fy, width: gw + 2 * margin, height: box + gh + 2)
        let sillY = fy + box + gh + 1
        let sill = shape == .door
            ? CGRect(x: frame.minX - 5, y: sillY, width: frame.width + 10, height: 2.6)
            : CGRect(x: frame.minX - 2, y: sillY, width: frame.width + 4, height: 3)
        return ShutterGeometry(frame: frame, box: box, glass: CGRect(x: gx, y: fy + box, width: gw, height: gh), sill: sill,
                               mullion: shape != .small, transom: shape == .window && gh > 26, handle: shape == .door)
    }
}

/// Le volet dessiné sur la tuile de verre de la charte (comme `ArtTile`) : teinte froide quand il est fermé.
struct ShutterTile: View {
    let state: CoverState
    var preview: Double?
    var dead = false
    var size: CGFloat = 52

    var body: some View {
        let tint: ArtState = dead ? .offline : (state.position ?? 100) <= 5 ? .cool : .off
        let shape = RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
        ShutterArt(state: state, preview: preview, dead: dead)
            .padding(size * 0.08)
            .frame(width: size, height: size)
            .shadow(color: .black.opacity(0.3), radius: 3, x: 0, y: 2)
            .background(
                ZStack {
                    shape.fill(.ultraThinMaterial)
                    shape.fill(LinearGradient(colors: ArtTile.fill(tint), startPoint: .topLeading, endPoint: .bottomTrailing))
                }
            )
            .overlay(shape.stroke(ArtTile.edge(tint), style: StrokeStyle(lineWidth: 1, dash: tint == .offline ? [4, 3] : [])))
            .shadow(color: ArtTile.glow(tint), radius: 10)
            .accessibilityHidden(true)
    }
}
