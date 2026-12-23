import SwiftUI

/// Accueil (famille et admin). Une seule grande info en haut : comment va la maison
/// (température dedans, mode). Puis ce qui demande un coup d'œil, les pièces en grandes
/// tuiles, et un cran plus bas les scènes, la chaudière et la météo.
struct HomeView: View {
    @Environment(AppModel.self) private var model
    @State private var askScene: NeoScene?
    /// 1.18 — la feuille « Réorganiser » : niveaux et pièces à ranger.
    @State private var arranging = false
    /// 1.26 — la météo du jour, lue par la page elle-même (toujours présente) et relue en changeant de maison.
    @State private var weather: WeatherReport?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                if model.offline {
                    OfflineBanner(lastUpdate: model.lastUpdate)
                }
                // Plusieurs maisons : on passe de l'une à l'autre d'un toucher, sans aller dans les réglages.
                if model.houses.count > 1 && !model.isDemo {
                    HousePicker()
                }
                if let home = model.home {
                    HouseStatusCard(home: home, mode: model.heating?.mode, showOutside: false)
                    // 1.21 : la météo du jour façon télé (maintenant, soleil, lune) à la place de « Dehors ».
                    if let weather {
                        HomeWeatherCards(report: weather)
                    }
                    attention(home)
                    rooms(home)
                    shortcuts(home)
                    footer(home)
                } else if !model.offline {
                    HStack {
                        Spacer()
                        ProgressView(tr("Lecture de la maison…"))
                            .tint(NeoStyle.ember)
                            .foregroundStyle(NeoStyle.ink2)
                        Spacer()
                    }
                    .padding(.top, 80)
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(AuroraBackground().ignoresSafeArea())
        .refreshable { await model.refresh() }
        .task(id: model.serverAddress) {
            await HomeWeather.keepFresh(model, into: $weather)
        }
        .navigationTitle(model.siteName)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink(value: Route.alerts) {
                    Image(systemName: model.unreadCount > 0 ? "bell.badge.fill" : "bell")
                }
                .accessibilityLabel(model.unreadCount > 0 ? tr("Alertes, \(model.unreadCount) non lues") : tr("Alertes"))
            }
            ToolbarItem(placement: .topBarTrailing) {
                NavigationLink(value: Route.settings) {
                    Image(systemName: "person.crop.circle")
                }
                .accessibilityLabel(tr("Profil et réglages"))
            }
        }
        .sheet(isPresented: $arranging) {
            ArrangeSheet()
        }
        .confirmationDialog(askScene.map { tr("Appliquer la scène « \($0.name) » ?") } ?? "", isPresented: Binding(get: { askScene != nil }, set: { if !$0 { askScene = nil } }), titleVisibility: .visible) {
            if let scene = askScene {
                Button(tr("Appliquer")) {
                    Task { @MainActor in await model.applyScene(scene) }
                }
            }
            Button(tr("Annuler"), role: .cancel) {}
        } message: {
            Text(askScene?.subtitle ?? "")
        }
    }

    // MARK: Un cran plus bas : scènes, chaudière, météo

    @ViewBuilder
    private func shortcuts(_ home: HomeData) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            scenes(home)
            if let boiler = home.boiler {
                NavigationLink(value: Route.boiler) {
                    CardRow(symbol: boiler.burnerOn == true ? "flame.fill" : "flame",
                            tint: boiler.needsAttention ? NeoStyle.alert : (boiler.burnerOn == true ? NeoStyle.ember : NeoStyle.ink2),
                            title: tr("Chaudière"), subtitle: HomeText.boiler(boiler)) {
                        Chevron()
                    }
                }
                .buttonStyle(PressableStyle())
                .accessibilityHint(tr("Ouvre la page de la chaudière"))
            }
        }
        .padding(.top, 6)
    }

    @ViewBuilder
    private func scenes(_ home: HomeData) -> some View {
        let list = (home.scenes ?? []).filter { !$0.duplicatesHouseMode }
        if !list.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(list) { scene in
                        Button {
                            Haptics.tap()
                            askScene = scene
                        } label: {
                            Label(scene.name, systemImage: scene.symbol)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(NeoStyle.ink)
                                .padding(.horizontal, 14)
                                .padding(.vertical, 10)
                                .background(Capsule().fill(Color(css: scene.color).opacity(home.lastScene?.id == scene.id ? 0.35 : 0.18)))
                                .overlay(Capsule().stroke(Color(css: scene.color).opacity(0.6), lineWidth: 1))
                        }
                        .buttonStyle(PressableStyle())
                        .disabled(model.busy || home.control?.enabled == false)
                        .accessibilityHint(tr("Demande confirmation puis règle toute la maison"))
                    }
                }
                .padding(.vertical, 2)
            }
            .accessibilityElement(children: .contain)
            .accessibilityLabel(tr("Scènes"))
        }
    }

    // MARK: Pièces

    /// Les niveaux dans l'ordre choisi, les pièces sans appareil masquées. Chaque carte montre ce qui vit
    /// dans la pièce ; « Réorganiser » (admin, serveur récent) ouvre le rangement.
    @ViewBuilder
    private func rooms(_ home: HomeData) -> some View {
        let groups: [HomeLevel] = HomeLayout.furnished(HomeLayout.levels(rooms: home.rooms, floors: home.floors))
        let canArrange: Bool = home.floors != nil && model.isAdmin && !model.isDemo
        ForEach(Array(groups.enumerated()), id: \.element.id) { index, group in
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(HomeLayout.title(group.name, count: groups.count))
                        .font(NeoStyle.display(.headline, weight: .semibold))
                        .foregroundStyle(NeoStyle.ink2)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 8)
                    if index == 0 && canArrange {
                        Button {
                            Haptics.tap()
                            arranging = true
                        } label: {
                            Label(tr("Réorganiser"), systemImage: "lock")
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(NeoStyle.ink2)
                        }
                        .buttonStyle(PressableStyle())
                        .accessibilityHint(tr("Ouvre le rangement des niveaux et des pièces"))
                    }
                }
                RoomGrid(rooms: group.rooms)
            }
        }
    }

    /// Ce qui demande un coup d'œil : chaudière en défaut, appareil muet, pile faible. Rien sinon.
    @ViewBuilder
    private func attention(_ home: HomeData) -> some View {
        let list = HomeText.attention(home)
        if !list.isEmpty {
            NavigationLink(value: home.boiler?.needsAttention == true ? Route.boiler : Route.health) {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .accessibilityHidden(true)
                    Text(list.joined(separator: " · "))
                        .font(.subheadline.weight(.semibold))
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Chevron()
                }
                .foregroundStyle(NeoStyle.amber)
                .padding(12)
                .background(
                    RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                        .fill(NeoStyle.amberSoft)
                )
            }
            .buttonStyle(PressableStyle())
            .accessibilityElement(children: .combine)
        }
    }

    private func footer(_ home: HomeData) -> some View {
        let updated = model.lastUpdate ?? home.now.map { Fmt.date(ms: $0) }
        var text = tr("Mis à jour \(Fmt.ago(updated))")
        if home.control?.enabled == false { text += tr(" · pilotage désactivé sur le serveur") }
        if model.isDemo { text += tr(" · démonstration") }
        return Text(text)
            .font(.footnote)
            .foregroundStyle(NeoStyle.ink3)
            .padding(.top, 4)
    }
}

/// Les phrases de l'accueil (testées à part).
enum HomeText {
    /// « Brûleur à l'arrêt · 63 W · 4 allumages dans l'heure »
    static func boiler(_ boiler: BoilerSummary) -> String {
        if boiler.needsAttention, let verdict = boiler.verdict, !verdict.isEmpty { return verdict }
        var parts: [String] = []
        if boiler.powered == false {
            parts.append(tr("Sans courant"))
        } else {
            parts.append(boiler.burnerOn == true ? tr("Brûleur allumé") : tr("Brûleur à l'arrêt"))
        }
        if let watts = boiler.watts { parts.append(Fmt.watts(watts)) }
        let starts = boiler.startsLastHour
        if starts > 0 { parts.append(tr("\(starts) allumage\(starts > 1 ? "s" : "") dans l'heure")) }
        return parts.joined(separator: " · ")
    }

    /// « Couvert · 2° / 9° »
    static func weather(_ home: HomeData) -> String {
        var text = home.outside == nil ? tr("Pas de météo") : Weather.label(home.outside?.weatherCode)
        if let today = home.today, let tmin = today.tmin, let tmax = today.tmax {
            text += " · \(Fmt.number(tmin.rounded(), compact: true))° / \(Fmt.number(tmax.rounded(), compact: true))°"
        }
        return text
    }

    /// Ce qui demande un coup d'œil, la chaudière d'abord.
    static func attention(_ home: HomeData) -> [String] {
        var list: [String] = []
        if let boiler = home.boiler, boiler.needsAttention {
            list.append(boiler.headline.flatMap { $0.isEmpty ? nil : $0 } ?? tr("Chaudière à vérifier"))
        }
        for room in home.rooms {
            for issue in room.issues ?? [] {
                let what = issue.kind == "dead" ? tr("ne répond pas") : tr("pile faible")
                list.append("\(issue.name ?? room.name) \(what)")
            }
        }
        return list
    }

    /// « Prise PC en marche », « 2 appareils en marche », ou rien.
    static func active(_ names: [String]?) -> String? {
        guard let names, !names.isEmpty else { return nil }
        if names.count == 1 { return tr("\(names[0]) en marche") }
        return tr("\(names.count) appareils en marche")
    }
}

/// Comment va la maison : la température dedans en grand, dehors à côté, et le mode
/// (Présent, Absent, Hors-gel) avec l'arrivée prévue.
struct HouseStatusCard: View {
    let home: HomeData
    let mode: HouseModeState?
    /// Sur l'accueil du téléphone, la météo a ses propres cartes (1.21) : on n'y répète pas « Dehors ».
    var showOutside = true
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 60

    init(home: HomeData, mode: HouseModeState?, showOutside: Bool = true) {
        self.home = home
        self.mode = mode
        self.showOutside = showOutside
    }

    var body: some View {
        let inside = home.insideTemperature
        let outside = home.outside?.temperature
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .lastTextBaseline, spacing: 12) {
                VStack(alignment: .leading, spacing: 0) {
                    Text(tr("Dedans"))
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(NeoStyle.ink2)
                    Text(Fmt.degrees(inside))
                        .font(.system(size: bigSize, weight: .bold, design: .rounded))
                        .foregroundStyle(NeoStyle.thermal(inside))
                        .minimumScaleFactor(0.6)
                        .lineLimit(1)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tr("Dedans : \(Fmt.temperature(inside)), moyenne des pièces"))
                Spacer(minLength: 8)
                if showOutside {
                VStack(alignment: .trailing, spacing: 2) {
                    HStack(spacing: 6) {
                        if let code = home.outside?.weatherCode {
                            Image(systemName: Weather.symbol(code, isDay: home.outside?.isDay ?? true))
                                .symbolRenderingMode(.multicolor)
                                .accessibilityHidden(true)
                        }
                        Text(tr("Dehors"))
                            .foregroundStyle(NeoStyle.ink2)
                        Text(Fmt.degrees(outside))
                            .foregroundStyle(NeoStyle.thermal(outside))
                    }
                    .font(NeoStyle.display(.title3))
                    .lineLimit(1)
                    Text(HomeText.weather(home))
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink3)
                        .multilineTextAlignment(.trailing)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tr("Dehors : \(Fmt.temperature(outside)), \(HomeText.weather(home))"))
                }
            }
            if let mode {
                HouseModeControls(mode: mode)
            }
        }
        .neoCard(padding: 18)
        .padding(.top, 4)
    }
}

// MARK: - Niveaux et pièces (1.18)

/// Un niveau de la maison et ses pièces ; `name` vide : les pièces sans niveau.
struct HomeLevel: Identifiable {
    var name: String
    var rooms: [RoomSummary]
    var id: String { name }
}

/// Le rangement de la maison et les phrases des cartes de pièces (testés à part).
enum HomeLayout {
    /// Les niveaux dans l'ordre du serveur, chacun avec ses pièces (dans l'ordre reçu), les pièces sans
    /// niveau à la fin. Serveur plus ancien (pas de liste de niveaux) : les pièces chauffées d'abord, comme avant.
    static func levels(rooms: [RoomSummary], floors: [String]?) -> [HomeLevel] {
        var ordered: [RoomSummary] = rooms
        if floors == nil {
            ordered = rooms.sorted { a, b in
                let ha = a.temperature != nil
                let hb = b.temperature != nil
                if ha != hb { return ha }
                return (a.sort ?? 0) < (b.sort ?? 0)
            }
        }
        var names: [String] = floors ?? []
        for room in ordered {
            if let floor = room.floor, !floor.isEmpty, !names.contains(floor) { names.append(floor) }
        }
        var out: [HomeLevel] = []
        for name in names {
            out.append(HomeLevel(name: name, rooms: ordered.filter { $0.floor == name }))
        }
        let loose: [RoomSummary] = ordered.filter { ($0.floor ?? "").isEmpty }
        if !loose.isEmpty { out.append(HomeLevel(name: "", rooms: loose)) }
        return out
    }

    /// Ce que montre l'accueil : ni les pièces sans appareil, ni les niveaux qui n'ont alors plus rien à montrer.
    static func furnished(_ levels: [HomeLevel]) -> [HomeLevel] {
        var out: [HomeLevel] = []
        for level in levels {
            let rooms: [RoomSummary] = level.rooms.filter { ($0.devices ?? 1) > 0 }
            if !rooms.isEmpty { out.append(HomeLevel(name: level.name, rooms: rooms)) }
        }
        return out
    }

    static func title(_ name: String, count: Int) -> String {
        if !name.isEmpty { return name }
        return count > 1 ? tr("Autres pièces") : tr("Pièces")
    }

    /// Lumière ou prise qu'on allume et qu'on éteint (pas la prise de la chaudière, toujours sous tension).
    static func switchable(_ g: Glance) -> Bool {
        (g.icon == "light" || g.icon == "plug") && g.offline != true && g.steady != true
    }

    /// « 1 lumière et 2 prises allumées », « Tout est éteint », ou rien s'il n'y a ni lumière ni prise.
    static func lit(_ glance: [Glance]) -> String? {
        let things: [Glance] = glance.filter { switchable($0) }
        if things.isEmpty { return nil }
        let lights: Int = things.filter { $0.icon == "light" && $0.on == true }.count
        let plugs: Int = things.filter { $0.icon == "plug" && $0.on == true }.count
        if lights + plugs == 0 { return tr("Tout est éteint") }
        var parts: [String] = []
        if lights > 0 { parts.append(tr("\(lights) lumière\(lights > 1 ? "s" : "")")) }
        if plugs > 0 { parts.append(tr("\(plugs) prise\(plugs > 1 ? "s" : "")")) }
        return tr("\(parts.joined(separator: tr(" et "))) allumée\(lights + plugs > 1 ? "s" : "")")
    }

    /// Quelque chose est allumé dans la pièce : la carte se réchauffe.
    static func isLit(_ glance: [Glance]) -> Bool {
        glance.contains { switchable($0) && $0.on == true }
    }

    /// Symbole d'un appareil sur la carte : il change avec son état.
    static func symbol(_ g: Glance) -> String {
        switch g.icon {
        case "light": return g.on == true ? "lightbulb.fill" : "lightbulb"
        case "plug": return "powerplug"
        case "camera": return g.on == false ? "video.slash" : "video.fill"
        case "presence": return "figure.stand"
        case "sensor": return "waveform.path.ecg"
        case "heat": return g.on == true ? "flame.fill" : "thermometer.medium"
        case "cover": return "blinds.horizontal.closed"
        case "door": return g.on == true ? "door.left.hand.open" : "door.left.hand.closed"
        case "leak": return "drop.fill"
        default: return "shippingbox"
        }
    }

    /// « Prise bureau » → « bureau » ; « Lampe télé » reste tel quel.
    static func shortName(_ name: String) -> String {
        let lower = name.lowercased()
        if lower.hasPrefix("prise "), name.count > 6 { return String(name.dropFirst(6)) }
        return name
    }

    /// Coupe une liste en rangées de `size` éléments.
    static func rows<T>(_ items: [T], size: Int) -> [[T]] {
        guard size > 0 else { return [items] }
        var out: [[T]] = []
        var index = 0
        while index < items.count {
            out.append(Array(items[index..<min(index + size, items.count)]))
            index += size
        }
        return out
    }
}

/// La lumière chaude d'une lampe allumée.
extension NeoStyle {
    static let glow = Color(hex: 0xF0A020)
}

/// Les cartes d'un niveau, deux par rangée (trois ou quatre sur tablette), toutes de la même hauteur sur une rangée.
struct RoomGrid: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    let rooms: [RoomSummary]

    var body: some View {
        let perRow: Int = sizeClass == .regular ? 4 : 2
        let rows: [[RoomSummary]] = HomeLayout.rows(rooms, size: perRow)
        Grid(alignment: .topLeading, horizontalSpacing: 12, verticalSpacing: 12) {
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                GridRow {
                    ForEach(row) { room in
                        RoomCard(room: room)
                    }
                    // Rangée incomplète : des cases vides gardent les colonnes à la même largeur.
                    ForEach(0..<(perRow - row.count), id: \.self) { _ in
                        Color.clear
                            .frame(maxWidth: .infinity)
                            .frame(height: 1)
                            .accessibilityHidden(true)
                    }
                }
            }
        }
    }
}

/// Carte d'une pièce sur l'accueil : la tuile (qui ouvre la pièce) et, dessous, ses lampes et ses prises
/// en boutons, à allumer ou éteindre d'un toucher.
struct RoomCard: View {
    @Environment(AppModel.self) private var model
    let room: RoomSummary

    var body: some View {
        let toggles: [Glance] = (room.glance ?? []).filter { $0.toggle == true }
        VStack(alignment: .leading, spacing: 8) {
            NavigationLink(value: Route.room(room.id)) {
                RoomTile(room: room, framed: false)
            }
            .buttonStyle(PressableStyle())
            if !toggles.isEmpty {
                Spacer(minLength: 0)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(toggles.prefix(3))) { g in
                        toggleButton(g)
                    }
                    if toggles.count > 3 {
                        Text(tr("+\(toggles.count - 3) autre\(toggles.count - 3 > 1 ? "s" : "")"))
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink3)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .modifier(RoomChrome(room: room))
    }

    private func toggleButton(_ g: Glance) -> some View {
        let on: Bool = model.shownPower(g.id, actual: g.on) == true
        let light: Bool = g.icon == "light"
        let fill: Color = on ? (light ? NeoStyle.glow : NeoStyle.moss.opacity(0.28)) : NeoStyle.panel2
        let ink: Color = on && light ? Color(hex: 0x2A1A00) : NeoStyle.ink
        let id: String = g.id
        return Button {
            Haptics.tap()
            Task { @MainActor in
                _ = await model.switchPower(device: id, on: !on, confirm: true)
            }
        } label: {
            HStack(spacing: 6) {
                Image(systemName: light ? (on ? "lightbulb.fill" : "lightbulb") : "power")
                    .font(.caption.weight(.bold))
                Text(HomeLayout.shortName(g.name))
                    .font(.caption.weight(.semibold))
                    .lineLimit(1)
                Spacer(minLength: 0)
            }
            .foregroundStyle(ink)
            .padding(.horizontal, 10)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Capsule().fill(fill))
            .overlay(Capsule().stroke(on ? (light ? NeoStyle.glow : NeoStyle.moss) : NeoStyle.line2, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .disabled(model.home?.control?.enabled == false || g.offline == true)
        .accessibilityLabel(Text("\(g.name), \(on ? tr("allumée") : tr("éteinte"))"))
        .accessibilityHint(Text(on ? tr("Éteint") : tr("Allume")))
    }
}

/// Le fond d'une carte de pièce : la couleur de sa température, ou la lumière chaude d'une lampe allumée.
struct RoomChrome: ViewModifier {
    let room: RoomSummary

    func body(content: Content) -> some View {
        let t: Double? = room.temperature
        let lit: Bool = HomeLayout.isLit(room.glance ?? [])
        let tinted: Bool = t != nil || lit
        let color: Color = t != nil ? NeoStyle.thermal(t) : NeoStyle.glow
        return content
            .padding(14)
            .background(
                RoundedRectangle(cornerRadius: NeoStyle.cornerL, style: .continuous)
                    .fill(LinearGradient(colors: [color.opacity(tinted ? 0.18 : 0), color.opacity(tinted ? 0.04 : 0)], startPoint: .topLeading, endPoint: .bottomTrailing))
                    .background(RoundedRectangle(cornerRadius: NeoStyle.cornerL, style: .continuous).fill(NeoStyle.panel))
            )
            .overlay(
                RoundedRectangle(cornerRadius: NeoStyle.cornerL, style: .continuous)
                    .stroke(tinted ? color.opacity(0.35) : NeoStyle.line, lineWidth: 1)
            )
            .opacity(room.stale == true && t != nil ? 0.75 : 1)
    }
}

/// Tuile d'une pièce : son nom, sa température en grand (ou ce qui est allumé), la présence, et ses
/// autres appareils en petites icônes qui vivent. `framed: false` : sans fond, dans une `RoomCard`.
struct RoomTile: View {
    let room: RoomSummary
    var framed: Bool = true

    var body: some View {
        if framed {
            content
                .frame(maxWidth: .infinity, minHeight: 96, alignment: .topLeading)
                .modifier(RoomChrome(room: room))
        } else {
            content
                .frame(maxWidth: .infinity, alignment: .topLeading)
                .contentShape(Rectangle())
        }
    }

    private var glance: [Glance] { room.glance ?? [] }
    /// La présence a son voyant, le chauffage sa flamme, les lampes et prises leurs boutons : le reste en icônes.
    private var glyphs: [Glance] {
        glance.filter { $0.toggle != true && $0.icon != "presence" && $0.icon != "heat" }
    }

    private var content: some View {
        let t = room.temperature
        let lit: Bool = HomeLayout.isLit(glance)
        let color: Color = NeoStyle.thermal(t)
        return VStack(alignment: .leading, spacing: 4) {
            HStack(alignment: .center, spacing: 8) {
                // 1.23 : l'objet 3D de la pièce, teinté quand elle chauffe ou qu'une lumière y est allumée.
                ArtTile(image: DeviceArt.room(room.name, icon: room.icon), state: room.heating == true ? .heat : lit ? .on : .off, size: 40)
                Spacer(minLength: 0)
                if let presence = room.presence {
                    LiveDot(active: presence)
                        .scaleEffect(1.4)
                        .padding(.horizontal, 2)
                }
                if room.heating == true {
                    Image(systemName: "flame.fill")
                        .font(.subheadline)
                        .foregroundStyle(NeoStyle.ember)
                }
                if !(room.issues ?? []).isEmpty {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(NeoStyle.amber)
                }
                if room.stale == true {
                    Image(systemName: "clock")
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
            // 1.25 : le nom sur sa propre ligne, toute la largeur de la tuile (« Chambre de Léa » en entier),
            // sur deux lignes si besoin ; avant, coincé à côté de l'objet, il devenait « Chamb… ».
            Text(room.name)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(NeoStyle.ink2)
                .lineLimit(2)
                .minimumScaleFactor(0.85)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 2)
            if t != nil {
                Text(Fmt.degrees(t))
                    .font(NeoStyle.display(.largeTitle))
                    .foregroundStyle(color)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            } else {
                Text(headline)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(lit ? NeoStyle.ink : NeoStyle.ink3)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 2)
            }
            if !metaLine.isEmpty {
                Text(metaLine)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
                    .lineLimit(1)
            }
            if room.glance == nil, let active = HomeText.active(room.active) {
                Label(active, systemImage: "power")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(NeoStyle.moss)
                    .lineLimit(1)
            }
            if !glyphs.isEmpty {
                HStack(spacing: 5) {
                    ForEach(Array(glyphs.prefix(5))) { g in
                        glyph(g)
                    }
                    if glyphs.count > 5 {
                        Text("+\(glyphs.count - 5)")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(NeoStyle.ink3)
                    }
                }
                .padding(.top, 4)
                .accessibilityHidden(true)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
        .accessibilityHint(tr("Ouvre la pièce"))
        .accessibilityAddTraits(.isButton)
    }

    private func glyph(_ g: Glance) -> some View {
        let on: Bool = g.on == true
        let off: Bool = g.offline == true
        let tint: Color = off ? NeoStyle.alert : (on ? glyphColor(g.icon) : NeoStyle.ink2)
        let back: Color = off ? NeoStyle.alertSoft : (on ? glyphColor(g.icon).opacity(0.22) : NeoStyle.panel2)
        return Image(systemName: HomeLayout.symbol(g))
            .font(.caption.weight(.semibold))
            .foregroundStyle(tint)
            .frame(width: 28, height: 28)
            .background(RoundedRectangle(cornerRadius: 9, style: .continuous).fill(back))
    }

    private func glyphColor(_ icon: String) -> Color {
        switch icon {
        case "light": return NeoStyle.glow
        case "camera": return NeoStyle.glacier
        case "door", "cover": return NeoStyle.amber
        case "leak": return NeoStyle.alert
        default: return NeoStyle.moss
        }
    }

    /// Pièce sans thermomètre : ce qui est allumé, sinon le nombre d'appareils.
    private var headline: String {
        if let lit = HomeLayout.lit(glance) { return lit }
        if let active = HomeText.active(room.active), room.glance == nil { return active }
        let n = Int(room.devices ?? 0)
        return n == 0 ? tr("Aucun appareil") : tr("\(n) appareil\(n > 1 ? "s" : "")")
    }

    private var metaLine: String {
        var parts: [String] = []
        if let sp = room.setpoint { parts.append(tr("consigne \(Fmt.temperature(sp, compact: true))")) }
        if let h = room.humidity { parts.append(Fmt.percent(h)) }
        return parts.joined(separator: " · ")
    }

    private var accessibilityText: String {
        var parts = [room.name]
        if let t = room.temperature { parts.append(Fmt.temperature(t)) } else { parts.append(headline) }
        if let sp = room.setpoint { parts.append(tr("consigne \(Fmt.temperature(sp, compact: true))")) }
        if room.heating == true { parts.append(tr("chauffe")) }
        if room.presence == true { parts.append(tr("quelqu'un dans la pièce")) }
        if room.glance == nil, let active = HomeText.active(room.active) { parts.append(active) }
        for g in glyphs { parts.append("\(g.name) \(g.text ?? "")") }
        if !(room.issues ?? []).isEmpty { parts.append(tr("un appareil a un souci")) }
        if room.stale == true { parts.append(tr("mesure ancienne")) }
        return parts.joined(separator: ", ")
    }
}

// MARK: - Réorganiser (1.18)

/// Ranger la maison : l'ordre des niveaux, l'ordre des pièces dans chaque niveau, créer un niveau ou une
/// pièce, changer une pièce de niveau, supprimer un niveau vide. L'ordre s'enregistre avec « Terminé ».
struct ArrangeSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    /// Tous les niveaux (même vides), puis les pièces sans niveau (nom vide).
    @State private var levels: [HomeLevel] = []
    @State private var dirty = false
    @State private var askLevel = false
    @State private var newLevel = ""
    @State private var askRoom = false
    /// Le niveau où ranger la pièce qu'on crée.
    @State private var roomTarget = ""
    @State private var newRoom = ""

    private var named: [HomeLevel] { levels.filter { !$0.name.isEmpty } }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    ForEach(named) { level in
                        HStack(spacing: 10) {
                            Image(systemName: "square.stack.3d.up")
                                .foregroundStyle(NeoStyle.ember)
                                .accessibilityHidden(true)
                            Text(level.name)
                                .foregroundStyle(NeoStyle.ink)
                            Spacer(minLength: 8)
                            Text(tr("\(level.rooms.count) pièce\(level.rooms.count > 1 ? "s" : "")"))
                                .font(.caption)
                                .foregroundStyle(NeoStyle.ink3)
                        }
                        .listRowBackground(NeoStyle.panel)
                    }
                    .onMove { from, to in
                        moveLevels(from, to)
                    }
                    .onDelete { offsets in
                        deleteLevels(offsets)
                    }
                } header: {
                    Text(tr("Niveaux"))
                } footer: {
                    Text(tr("Fais glisser les poignées pour changer l'ordre : l'accueil suit. Un niveau ne se supprime que vide. Le bouton + crée un niveau ou une pièce."))
                }
                ForEach(levels) { level in
                    if !level.rooms.isEmpty {
                        Section {
                            ForEach(level.rooms) { room in
                                roomRow(room, level: level.name)
                            }
                            .onMove { from, to in
                                moveRooms(level.name, from, to)
                            }
                        } header: {
                            Text(level.name.isEmpty ? tr("Sans niveau") : level.name)
                        }
                    }
                }
            }
            .environment(\.editMode, .constant(.active))
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(tr("Réorganiser"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Menu {
                        Button {
                            newLevel = ""
                            askLevel = true
                        } label: {
                            Label(tr("Nouveau niveau"), systemImage: "square.stack.3d.up")
                        }
                        ForEach(named) { level in
                            Button {
                                newRoom = ""
                                roomTarget = level.name
                                askRoom = true
                            } label: {
                                Label(tr("Nouvelle pièce : \(level.name)"), systemImage: "plus.rectangle")
                            }
                        }
                    } label: {
                        Image(systemName: "plus")
                    }
                    .accessibilityLabel(tr("Créer un niveau ou une pièce"))
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Terminé")) {
                        Task { @MainActor in
                            await saveOrder()
                            dismiss()
                        }
                    }
                    .disabled(model.busy)
                }
            }
            .alert(tr("Nouveau niveau"), isPresented: $askLevel) {
                TextField(tr("Sous-sol, 1er étage…"), text: $newLevel)
                Button(tr("Créer")) {
                    let name = newLevel.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !name.isEmpty else { return }
                    change(tr("Niveau créé")) { try await model.api.addFloor(name) }
                }
                Button(tr("Annuler"), role: .cancel) {}
            } message: {
                Text(tr("Un niveau par étage de la maison ; ses pièces se rangent dedans."))
            }
            .alert(tr("Nouvelle pièce"), isPresented: $askRoom) {
                TextField(tr("Nom de la pièce"), text: $newRoom)
                Button(tr("Ajouter")) {
                    let name: String = newRoom.trimmingCharacters(in: .whitespacesAndNewlines)
                    let level: String = roomTarget
                    guard !name.isEmpty, !level.isEmpty else { return }
                    change(tr("\(name) ajoutée")) { try await model.api.addRoom(name: name, floor: level) }
                }
                Button(tr("Annuler"), role: .cancel) {}
            } message: {
                Text(tr("Elle sera rangée dans « \(roomTarget) ». Sans appareil, elle n'apparaît pas sur l'accueil."))
            }
        }
        // Les messages de l'appli s'affichent sous la feuille : on les montre aussi ici.
        .overlay(alignment: .bottom) {
            if let toast = model.toast {
                ToastView(toast: toast)
                    .padding(.horizontal, 16)
                    .padding(.bottom, 12)
            }
        }
        .onAppear {
            rebuild()
        }
    }

    private func roomRow(_ room: RoomSummary, level: String) -> some View {
        let count = Int(room.devices ?? 0)
        let others: [HomeLevel] = named.filter { $0.name != level }
        let id: String = room.id
        let name: String = room.name
        return HStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 2) {
                Text(room.name)
                    .foregroundStyle(count == 0 ? NeoStyle.ink2 : NeoStyle.ink)
                Text(count == 0 ? tr("aucun appareil") : tr("\(count) appareil\(count > 1 ? "s" : "")"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
            Spacer(minLength: 8)
            if !others.isEmpty {
                Menu {
                    ForEach(others) { other in
                        Button(other.name) {
                            let target: String = other.name
                            change(tr("\(name) déplacée")) { try await model.api.moveRoom(id, floor: target) }
                        }
                    }
                } label: {
                    Image(systemName: "arrow.left.arrow.right")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(NeoStyle.ink2)
                        .frame(width: 36, height: 32)
                        .background(Capsule().fill(NeoStyle.panel2))
                }
                .accessibilityLabel(Text(tr("Changer \(room.name) de niveau")))
            }
        }
        .listRowBackground(NeoStyle.panel)
    }

    /// Repart de ce que dit le serveur.
    private func rebuild() {
        guard let home = model.home else { return }
        levels = HomeLayout.levels(rooms: home.rooms, floors: home.floors)
        dirty = false
    }

    private func moveLevels(_ from: IndexSet, _ to: Int) {
        var list: [HomeLevel] = named
        list.move(fromOffsets: from, toOffset: to)
        levels = list + levels.filter { $0.name.isEmpty }
        dirty = true
    }

    private func moveRooms(_ level: String, _ from: IndexSet, _ to: Int) {
        guard let index = levels.firstIndex(where: { $0.name == level }) else { return }
        levels[index].rooms.move(fromOffsets: from, toOffset: to)
        dirty = true
    }

    private func deleteLevels(_ offsets: IndexSet) {
        let list: [HomeLevel] = named
        for offset in offsets {
            guard offset < list.count else { continue }
            let level = list[offset]
            if !level.rooms.isEmpty {
                model.show(tr("« \(level.name) » contient encore des pièces : déplace-les d'abord."), isError: true)
                continue
            }
            let name: String = level.name
            change(tr("Niveau supprimé")) { try await model.api.deleteFloor(name) }
        }
    }

    /// On enregistre tout l'ordre affiché, niveaux et pièces : seul ce qu'on a déplacé change de place.
    @MainActor
    private func saveOrder() async {
        guard dirty else { return }
        let floors: [String] = named.map { $0.name }
        let rooms: [String] = levels.flatMap { $0.rooms.map { $0.id } }
        let ok = await model.act(nil) { try await model.api.saveLayout(floors: floors, rooms: rooms) }
        if ok { dirty = false }
    }

    /// Une création, un déplacement, une suppression : l'ordre en cours est d'abord enregistré, puis on relit.
    private func change(_ success: String, _ action: @escaping @MainActor () async throws -> Void) {
        Task { @MainActor in
            await saveOrder()
            await model.act(success, action)
            rebuild()
        }
    }
}

/// Les maisons connues de l'appli, en haut de l'accueil : un toucher pour passer de l'une à l'autre.
/// (La liste se gère toujours dans Réglages → Mes maisons.)
struct HousePicker: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(model.houses) { house in
                    let current: Bool = model.isCurrent(house)
                    let spoken: String = current ? tr("\(house.name), maison affichée") : tr("Afficher \(house.name)")
                    Button {
                        guard !current else { return }
                        Haptics.tap()
                        Task { @MainActor in await model.switchHouse(house) }
                    } label: {
                        Label(house.name, systemImage: current ? "house.fill" : "house")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(current ? Color.white : NeoStyle.ink2)
                            .lineLimit(1)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 9)
                            .background(Capsule().fill(current ? NeoStyle.ember : NeoStyle.panel2))
                            .overlay(Capsule().stroke(current ? NeoStyle.ember : NeoStyle.line2, lineWidth: 1))
                    }
                    .buttonStyle(PressableStyle())
                    .disabled(model.busy)
                    .accessibilityLabel(Text(spoken))
                    .accessibilityAddTraits(current ? .isSelected : [])
                }
            }
            .padding(.vertical, 2)
        }
    }
}
