import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

// 1.11 — iPad : la même app, pensée pour une tablette posée sur un meuble ou fixée au mur.
// Un tableau qui montre toute la maison sur un écran (état, mode, pièces avec leur consigne
// réglable, scènes, chaudière), un menu sur le côté, et un mode mural : l'écran reste allumé,
// revient tout seul au tableau, et s'assombrit la nuit.

enum PadSection: String, CaseIterable, Identifiable {
    case board, rooms, energy, weather, scenarios, more

    var id: String { rawValue }

    var title: String {
        switch self {
        case .board: return tr("Tableau")
        case .rooms: return tr("Pièces")
        case .energy: return tr("Énergie")
        case .weather: return tr("Météo")
        case .scenarios: return tr("Scénarios")
        case .more: return tr("Plus")
        }
    }

    var symbol: String {
        switch self {
        case .board: return "house.fill"
        case .rooms: return "square.grid.2x2.fill"
        case .energy: return "bolt.fill"
        case .weather: return "cloud.sun.fill"
        case .scenarios: return "sparkles"
        case .more: return "ellipsis.circle.fill"
        }
    }

    /// Les captures de démonstration parlent en rangs d'onglets iPhone (0 maison, 1 pièces, 2 énergie, 3 plus).
    static func forTab(_ tab: Int) -> PadSection {
        switch tab {
        case AppTabs.rooms: return .rooms
        case AppTabs.energy: return .energy
        case AppTabs.more: return .more
        default: return .board
        }
    }
}

/// Règles du mode mural (testées à part).
enum PadRules {
    /// Sans toucher l'écran pendant ce temps, on revient au tableau.
    static let idleReturn: TimeInterval = 120
    /// La nuit, sans toucher l'écran pendant ce temps, il s'assombrit.
    static let idleDim: TimeInterval = 60

    static func isNight(hour: Int) -> Bool {
        hour >= 23 || hour < 6
    }

    static func shouldReturn(idle: TimeInterval, wall: Bool, atBoard: Bool) -> Bool {
        wall && !atBoard && idle >= idleReturn
    }

    static func shouldDim(idle: TimeInterval, wall: Bool, atBoard: Bool, hour: Int) -> Bool {
        wall && atBoard && isNight(hour: hour) && idle >= idleDim
    }

    /// Assez de place pour mettre l'état de la maison à côté des pièces (tablette en paysage).
    static func sideBySide(width: CGFloat) -> Bool {
        width >= 900
    }

    /// Colonnes de pièces à côté de l'état de la maison (380 pt) : des tuiles d'au moins ~200 pt,
    /// pour que noms et consignes tiennent sur une ligne (deux sur un iPad 13" debout, trois couché).
    static func roomColumns(width: CGFloat) -> Int {
        let room = width - 380 - 18 - 40
        return max(2, min(3, Int(room / 200)))
    }

    /// Ce qu'on allume et coupe du tableau : prises, interrupteurs, éclairages. Jamais la prise de la
    /// chaudière ni un appareil marqué critique (ceux-là demandent une confirmation, sur leur fiche).
    static func switchable(_ devices: [NeoDevice]) -> [NeoDevice] {
        devices.filter { device in
            ["plug", "switch", "light"].contains(device.kind) && device.controls?.power == true && device.critical != true
        }
    }

    /// Pages qui savent occuper toute la largeur d'une tablette (les autres gardent une colonne lisible).
    static func wide(section: PadSection, top: Route?) -> Bool {
        guard let top else { return section != .more }
        switch top {
        case .room, .rooms, .devices, .automations: return true
        default: return false
        }
    }

    /// Jours de prévision montrés sur le tableau.
    static let forecastDays = 6

    static func dayLabel(_ day: WeatherDay, index: Int) -> String {
        index == 0 ? tr("Aujourd'hui") : DayLabel.short(day.date).capitalized(with: L10n.locale)
    }

    /// « 3 mm », « 2 cm de neige », ou rien quand il ne tombe rien.
    static func fall(_ day: WeatherDay) -> String? {
        if let snow = day.snow, snow >= 0.5 { return tr("\(Int(snow.rounded())) cm de neige") }
        if let rain = day.precip, rain >= 0.5 { return tr("\(Int(rain.rounded())) mm") }
        return nil
    }

    /// Pièces chauffées d'abord (dans l'ordre de la maison), locaux sans température ensuite.
    static func ordered(_ rooms: [RoomSummary]) -> [RoomSummary] {
        rooms.sorted { a, b in
            let ha = a.temperature != nil
            let hb = b.temperature != nil
            if ha != hb { return ha }
            return (a.sort ?? 0) < (b.sort ?? 0)
        }
    }
}

/// Écran ouvert par-dessus le tableau (une pièce, la chaudière…) : on le ferme, le tableau est toujours là.
struct PadSheet: Identifiable {
    let id = UUID()
    let route: Route
}

/// Voit chaque toucher de l'écran, où qu'il tombe, sans le prendre : sert à savoir depuis quand
/// personne n'a touché la tablette.
final class AnyTouchRecognizer: UIGestureRecognizer {
    var onTouch: (() -> Void)?

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        onTouch?()
        state = .failed
    }
}

@MainActor
final class TouchWatcher {
    private(set) var lastTouch = Date()
    var onTouch: (() -> Void)?
    private var recognizer: AnyTouchRecognizer?
    private weak var window: UIWindow?

    func start() {
        guard recognizer == nil else { return }
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let windows = scenes.flatMap { $0.windows }
        guard let target = windows.first(where: { $0.isKeyWindow }) ?? windows.first else { return }
        let watcher = AnyTouchRecognizer(target: nil, action: nil)
        watcher.cancelsTouchesInView = false
        watcher.delaysTouchesBegan = false
        watcher.delaysTouchesEnded = false
        watcher.onTouch = { [weak self] in
            self?.lastTouch = Date()
            self?.onTouch?()
        }
        target.addGestureRecognizer(watcher)
        recognizer = watcher
        window = target
    }

    func stop() {
        if let recognizer { window?.removeGestureRecognizer(recognizer) }
        recognizer = nil
    }
}

// MARK: - Racine iPad

struct PadRootView: View {
    @Environment(AppModel.self) private var model
    /// Mode mural : écran toujours allumé, retour au tableau, assombri la nuit.
    @AppStorage("padWallMode") private var wall = true
    @State private var section: PadSection
    @State private var path: [Route]
    @State private var sheet: PadSheet?
    @State private var dimmed = false
    @State private var watcher: TouchWatcher?

    init() {
        let start = DemoMode.startScreen
        _section = State(initialValue: PadSection.forTab(start.tab))
        _path = State(initialValue: start.path)
    }

    private var atBoard: Bool {
        section == .board && path.isEmpty && sheet == nil
    }

    var body: some View {
        if DemoMode.flag("-landscape") {
            // Capture de démonstration « tablette couchée » : iPadOS ne laisse pas une app tourner
            // l'écran elle-même, alors on dessine l'écran couché dans le cadre debout (la capture
            // est redressée ensuite).
            GeometryReader { geo in
                layout
                    .frame(width: geo.size.height, height: geo.size.width)
                    .rotationEffect(.degrees(90))
                    .frame(width: geo.size.width, height: geo.size.height)
            }
        } else {
            layout
        }
    }

    private var layout: some View {
        HStack(spacing: 0) {
            rail
            Rectangle()
                .fill(NeoStyle.line)
                .frame(width: 1)
                .ignoresSafeArea()
            NavigationStack(path: $path) {
                root
                    .navigationDestination(for: Route.self) { RouteView(route: $0) }
            }
            .id(section)
            // Les pages en vignettes prennent toute la largeur ; les autres gardent une colonne lisible.
            .frame(maxWidth: PadRules.wide(section: section, top: path.last) ? .infinity : 860)
            .frame(maxWidth: .infinity)
        }
        .background(AuroraBackground().ignoresSafeArea())
        .sheet(item: $sheet) { item in
            PadSheetView(route: item.route)
        }
        .overlay {
            if dimmed {
                // Écran de nuit : le premier toucher le réveille, sans rien déclencher dessous.
                Color.black.opacity(0.78)
                    .ignoresSafeArea()
                    .contentShape(Rectangle())
                    .onTapGesture { dimmed = false }
                    .transition(.opacity)
                    .accessibilityLabel(tr("Écran de nuit, toucher pour réveiller"))
            }
        }
        .onAppear {
            if watcher == nil {
                let fresh = TouchWatcher()
                fresh.onTouch = {
                    if dimmed { dimmed = false }
                }
                fresh.start()
                watcher = fresh
            }
            UIApplication.shared.isIdleTimerDisabled = wall
        }
        .onDisappear {
            watcher?.stop()
            watcher = nil
            UIApplication.shared.isIdleTimerDisabled = false
        }
        .onChange(of: wall) { _, on in
            UIApplication.shared.isIdleTimerDisabled = on
            if !on { dimmed = false }
        }
        .task { await watchIdle() }
    }

    @ViewBuilder
    private var root: some View {
        switch section {
        case .board:
            PadBoardView { route in
                sheet = PadSheet(route: route)
            }
        case .rooms: RoomsView()
        case .energy: EnergyView()
        case .weather: WeatherView()
        case .scenarios: AutomationsView()
        case .more: MoreView()
        }
    }

    /// Menu vertical : gros boutons, toujours au même endroit.
    private var rail: some View {
        VStack(spacing: 6) {
            ForEach(PadSection.allCases) { item in
                Button {
                    Haptics.tap()
                    path = []
                    section = item
                } label: {
                    VStack(spacing: 4) {
                        Image(systemName: item.symbol)
                            .font(.title3.weight(.semibold))
                        Text(item.title)
                            .font(.caption2.weight(.semibold))
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                    }
                    .frame(width: 76, height: 62)
                    .foregroundStyle(section == item ? Color(hex: 0x10141C) : NeoStyle.ink2)
                    .background(
                        RoundedRectangle(cornerRadius: 16, style: .continuous)
                            .fill(section == item ? Color.white.opacity(0.92) : Color.clear)
                            .shadow(color: .black.opacity(section == item ? 0.3 : 0), radius: 10, x: 0, y: 6)
                    )
                    .overlay(alignment: .topTrailing) {
                        if item == .more && model.unreadCount > 0 {
                            Text("\(model.unreadCount)")
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(Color.white)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 1)
                                .background(Capsule().fill(NeoStyle.ember))
                                .offset(x: -6, y: 4)
                        }
                    }
                }
                .buttonStyle(PressableStyle())
                .accessibilityLabel(item.title)
                .accessibilityAddTraits(section == item ? .isSelected : [])
            }
            Spacer(minLength: 12)
            Button {
                Haptics.tap()
                wall.toggle()
                model.show(wall ? tr("Mode mural : l'écran reste allumé et revient au tableau") : tr("Mode mural arrêté : l'écran s'éteint comme d'habitude"), isError: false)
            } label: {
                VStack(spacing: 4) {
                    Image(systemName: wall ? "pin.fill" : "pin.slash")
                        .font(.title3.weight(.semibold))
                    Text(tr("Mural"))
                        .font(.caption2.weight(.semibold))
                }
                .frame(width: 76, height: 62)
                .foregroundStyle(wall ? NeoStyle.moss : NeoStyle.ink3)
            }
            .buttonStyle(PressableStyle())
            .accessibilityLabel(tr("Mode mural"))
            .accessibilityValue(wall ? tr("activé") : tr("arrêté"))
            .accessibilityHint(tr("L'écran reste allumé, revient au tableau et s'assombrit la nuit"))
        }
        .padding(.vertical, 14)
        .frame(width: 92)
        .background(NeoStyle.panel.ignoresSafeArea())
    }

    /// Toutes les dix secondes : faut-il revenir au tableau, faut-il passer en écran de nuit ?
    private func watchIdle() async {
        while !Task.isCancelled {
            try? await Task.sleep(nanoseconds: 10_000_000_000)
            if Task.isCancelled { return }
            let idle = Date().timeIntervalSince(watcher?.lastTouch ?? Date())
            if PadRules.shouldReturn(idle: idle, wall: wall, atBoard: atBoard) {
                sheet = nil
                path = []
                section = .board
            }
            let hour = Calendar.current.component(.hour, from: Date())
            let night = PadRules.shouldDim(idle: idle, wall: wall, atBoard: atBoard, hour: hour)
            if night != dimmed {
                withAnimation(.easeInOut(duration: 1.2)) { dimmed = night }
            }
        }
    }
}

/// Une page ouverte depuis le tableau, avec sa propre navigation et un bouton pour revenir.
struct PadSheetView: View {
    @Environment(\.dismiss) private var dismiss
    let route: Route

    var body: some View {
        NavigationStack {
            RouteView(route: route)
                .navigationDestination(for: Route.self) { RouteView(route: $0) }
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("Fermer")) { dismiss() }
                    }
                }
        }
        .presentationDetents([.large])
        .presentationDragIndicator(.visible)
    }
}

// MARK: - Tableau

/// Toute la maison sur un écran : à gauche comment elle va (et son mode), à droite les pièces.
struct PadBoardView: View {
    @Environment(AppModel.self) private var model
    let open: (Route) -> Void
    @State private var askScene: NeoScene?

    var body: some View {
        GeometryReader { geo in
            ScrollView {
                if let home = model.home {
                    if PadRules.sideBySide(width: geo.size.width) {
                        HStack(alignment: .top, spacing: 18) {
                            side(home)
                                .frame(width: 380)
                            VStack(alignment: .leading, spacing: 18) {
                                rooms(home, columns: PadRules.roomColumns(width: geo.size.width))
                                // Sous les pièces, sur toute la largeur : le temps qu'il va faire.
                                PadForecastCard(open: open)
                            }
                        }
                        .padding(20)
                    } else {
                        VStack(alignment: .leading, spacing: 18) {
                            side(home)
                            rooms(home, columns: nil)
                            PadForecastCard(open: open)
                        }
                        .padding(20)
                    }
                } else if !model.offline {
                    ProgressView(tr("Lecture de la maison…"))
                        .tint(NeoStyle.ember)
                        .foregroundStyle(NeoStyle.ink2)
                        .frame(maxWidth: .infinity)
                        .padding(.top, 120)
                }
            }
            .refreshable {
                await model.refresh()
                await model.loadDevices(quiet: true)
            }
        }
        .background(AuroraBackground().ignoresSafeArea())
        .toolbar(.hidden, for: .navigationBar)
        // Les prises du tableau : lues une fois, puis tenues à jour par le direct.
        .task {
            if model.devicesAreStale { await model.loadDevices(quiet: true) }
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

    // MARK: Colonne de gauche

    private func side(_ home: HomeData) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if model.offline {
                OfflineBanner(lastUpdate: model.lastUpdate)
            }
            HouseStatusCard(home: home, mode: model.heating?.mode)
            attention(home)
            scenes(home)
            if let boiler = home.boiler {
                Button {
                    open(.boiler)
                } label: {
                    CardRow(symbol: boiler.burnerOn == true ? "flame.fill" : "flame",
                            tint: boiler.needsAttention ? NeoStyle.alert : (boiler.burnerOn == true ? NeoStyle.ember : NeoStyle.ink2),
                            title: tr("Chaudière"), subtitle: HomeText.boiler(boiler)) {
                        Chevron()
                    }
                }
                .buttonStyle(PressableStyle())
            }
            // Ce qu'on pilote d'un doigt, sous la chaudière.
            PadPlugsCard(canSet: home.control?.enabled != false, open: open)
            // 1.23 : la porte de garage, un simple bouton marche / arrêt.
            ForEach(model.devices.filter { $0.isGate }) { gate in
                GateCard(device: gate, controlEnabled: home.control?.enabled != false)
            }
            if model.unreadCount > 0 {
                Button {
                    open(.alerts)
                } label: {
                    CardRow(symbol: "bell.badge.fill", tint: NeoStyle.ember, title: tr("Alertes"),
                            subtitle: model.unreadCount == 1 ? tr("1 non lue") : tr("\(model.unreadCount) non lues")) {
                        Chevron()
                    }
                }
                .buttonStyle(PressableStyle())
            }
            Text(footer(home))
                .font(.footnote)
                .foregroundStyle(NeoStyle.ink3)
        }
    }

    private func footer(_ home: HomeData) -> String {
        let updated = model.lastUpdate ?? home.now.map { Fmt.date(ms: $0) }
        var text = tr("Mis à jour \(Fmt.ago(updated))")
        if home.control?.enabled == false { text += tr(" · pilotage désactivé sur le serveur") }
        if model.isDemo { text += tr(" · démonstration") }
        return text
    }

    /// Ce qui demande un coup d'œil : chaudière en défaut, appareil muet, pile faible. Rien sinon.
    @ViewBuilder
    private func attention(_ home: HomeData) -> some View {
        let list = HomeText.attention(home)
        if !list.isEmpty {
            Button {
                open(home.boiler?.needsAttention == true ? .boiler : .health)
            } label: {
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
        }
    }

    @ViewBuilder
    private func scenes(_ home: HomeData) -> some View {
        let list = (home.scenes ?? []).filter { !$0.duplicatesHouseMode }
        if !list.isEmpty {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 150), spacing: 8)], alignment: .leading, spacing: 8) {
                ForEach(list) { scene in
                    Button {
                        Haptics.tap()
                        askScene = scene
                    } label: {
                        Label(scene.name, systemImage: scene.symbol)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 12)
                            .frame(maxWidth: .infinity)
                            .background(Capsule().fill(Color(css: scene.color).opacity(home.lastScene?.id == scene.id ? 0.35 : 0.18)))
                            .overlay(Capsule().stroke(Color(css: scene.color).opacity(0.6), lineWidth: 1))
                    }
                    .buttonStyle(PressableStyle())
                    .disabled(model.busy || home.control?.enabled == false)
                    .accessibilityHint(tr("Demande confirmation puis règle toute la maison"))
                }
            }
        }
    }

    // MARK: Pièces

    /// Tablette couchée : toujours trois pièces par rangée (les vignettes s'élargissent avec l'écran,
    /// le tableau garde la même allure sur 11 et 13 pouces). Debout : autant que la largeur le permet.
    private func rooms(_ home: HomeData, columns: Int?) -> some View {
        let layout = columns.map { Array(repeating: GridItem(.flexible(), spacing: 14), count: $0) }
            ?? [GridItem(.adaptive(minimum: 200), spacing: 14)]
        return LazyVGrid(columns: layout, alignment: .leading, spacing: 14) {
            ForEach(PadRules.ordered(home.rooms)) { room in
                PadRoomTile(room: room, canSet: home.control?.enabled != false) {
                    open(.room(room.id))
                }
            }
        }
    }
}

/// Une pièce sur le tableau : sa tuile (on la touche pour l'ouvrir) et, si elle est chauffée,
/// sa consigne à régler d'un doigt sans quitter le tableau.
struct PadRoomTile: View {
    @Environment(AppModel.self) private var model
    let room: RoomSummary
    let canSet: Bool
    let open: () -> Void
    @State private var pending: Double?
    @State private var sendTask: Task<Void, Never>?

    private var heated: Bool {
        (room.heaters ?? 0) > 0 && room.setpoint != nil
    }

    var body: some View {
        let view = model.heatingView(room.id)
        VStack(spacing: 8) {
            Button(action: open) {
                RoomTile(room: room)
            }
            .buttonStyle(PressableStyle())
            if heated {
                HStack(spacing: 8) {
                    stepButton(delta: -0.5, view: view)
                    VStack(spacing: 0) {
                        Text(pending == nil ? tr("Consigne") : tr("Envoi…"))
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink3)
                            .lineLimit(1)
                            .minimumScaleFactor(0.8)
                        Text(shown(view).map { Fmt.temperature($0, compact: true) } ?? tr("Hors-gel"))
                            .font(NeoStyle.display(.title3))
                            .foregroundStyle(NeoStyle.ink)
                            .lineLimit(1)
                            .minimumScaleFactor(0.7)
                            .contentTransition(.numericText())
                    }
                    .frame(maxWidth: .infinity)
                    stepButton(delta: 0.5, view: view)
                }
                .padding(.horizontal, 4)
                .accessibilityElement(children: .contain)
                .accessibilityLabel(tr("Consigne de \(room.name)"))
            }
        }
    }

    /// Consigne à montrer : celle qu'on vient de demander, sinon celle en vigueur (rien en hors-gel).
    private func shown(_ view: RoomHeatingView?) -> Double? {
        if let pending { return pending }
        if let target = view?.target { return target.frost ? nil : target.setpoint }
        return room.setpoint
    }

    private func next(delta: Double, view: RoomHeatingView?) -> Double? {
        if let pending { return HeatingRules.bumped(target: nil, fallback: pending, delta: delta) }
        return HeatingRules.bumped(target: view?.target, fallback: room.setpoint, delta: delta)
    }

    private func stepButton(delta: Double, view: RoomHeatingView?) -> some View {
        let value = next(delta: delta, view: view)
        return Button {
            guard let value else { return }
            step(to: value)
        } label: {
            Image(systemName: delta < 0 ? "minus" : "plus")
                .font(.title3.weight(.bold))
                .frame(width: 48, height: 48)
                .foregroundStyle(NeoStyle.ink)
                .background(Circle().fill(NeoStyle.panel2))
                .overlay(Circle().stroke(NeoStyle.line2, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .disabled(!canSet || value == nil)
        .accessibilityLabel(delta < 0 ? tr("Baisser d'un demi-degré") : tr("Monter d'un demi-degré"))
    }

    /// −/+ 0,5 °C : on peut appuyer plusieurs fois, l'envoi part après une petite pause.
    private func step(to value: Double) {
        Haptics.tap()
        withAnimation(.snappy) { pending = value }
        sendTask?.cancel()
        let id = room.id
        sendTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 900_000_000)
            if Task.isCancelled { return }
            await model.applyOverride(room: id, .setpoint(value), message: tr("Consigne \(Fmt.temperature(value, compact: true)) jusqu'au prochain créneau"))
            if !Task.isCancelled { pending = nil }
        }
    }
}

// MARK: - Sous les pièces

/// Prises, interrupteurs, éclairages : on les allume et on les coupe sans quitter le tableau.
struct PadPlugsCard: View {
    @Environment(AppModel.self) private var model
    let canSet: Bool
    let open: (Route) -> Void

    var body: some View {
        let list = PadRules.switchable(model.devices)
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(tr("Prises et appareils"))
            if list.isEmpty {
                Text(tr("Aucune prise à piloter pour l'instant."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink3)
            } else {
                ForEach(list) { device in
                    row(device)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoCard()
    }

    private func row(_ device: NeoDevice) -> some View {
        // Ce qu'on vient de demander s'affiche tout de suite, avant la confirmation de la prise.
        let on = model.shownPower(device.id, actual: device.flag("on"))
        let id = device.id
        return HStack(spacing: 12) {
            Button {
                open(.device(id))
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: DeviceText.symbol(device.kind))
                        .font(.title3)
                        .foregroundStyle(on == true ? NeoStyle.moss : NeoStyle.ink3)
                        .frame(width: 36, height: 36)
                        .background(RoundedRectangle(cornerRadius: 10, style: .continuous).fill(NeoStyle.panel2))
                        .accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(device.name)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink)
                            .lineLimit(1)
                        Text(detail(device, on: on))
                            .font(.caption)
                            .foregroundStyle(device.isDead ? NeoStyle.amber : NeoStyle.ink2)
                            .lineLimit(1)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(PressableStyle())
            Toggle(tr("Marche / arrêt de \(device.name)"), isOn: Binding(
                get: { on == true },
                set: { value in
                    Haptics.tap()
                    Task { @MainActor in _ = await model.switchPower(device: id, on: value, confirm: false) }
                }
            ))
            .labelsHidden()
            .tint(NeoStyle.moss)
            .disabled(!canSet || device.isDead)
        }
    }

    private func detail(_ device: NeoDevice, on: Bool?) -> String {
        if device.isDead { return tr("Ne répond pas") }
        var parts: [String] = []
        if let room = model.home?.rooms.first(where: { $0.id == device.room })?.name { parts.append(room) }
        if on == false {
            parts.append(tr("coupée"))
        } else if let watts = device.number("powerW") {
            parts.append(Fmt.watts(watts))
        }
        return parts.joined(separator: " · ")
    }
}

/// Le temps des prochains jours ; on touche pour ouvrir la page Météo.
struct PadForecastCard: View {
    @Environment(AppModel.self) private var model
    let open: (Route) -> Void
    @State private var report: WeatherReport? = ScreenMemo.get("weather")

    var body: some View {
        Button {
            open(.weather)
        } label: {
            VStack(alignment: .leading, spacing: 10) {
                SectionTitle(tr("Météo à venir"))
                if let report {
                    let days = Array(report.daily.prefix(PadRules.forecastDays))
                    HStack(alignment: .top, spacing: 10) {
                        ForEach(Array(days.enumerated()), id: \.offset) { index, day in
                            tile(day, index: index)
                        }
                    }
                } else {
                    Text(model.offline ? tr("Prévisions indisponibles hors connexion.") : tr("Lecture des prévisions…"))
                        .font(.subheadline)
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .neoCard()
        }
        .buttonStyle(PressableStyle())
        .accessibilityHint(tr("Ouvre la météo détaillée"))
        .task { await keepFresh() }
    }

    /// Un jour, une vignette : le nom du jour, le ciel, ce qui tombe, mini et maxi.
    private func tile(_ day: WeatherDay, index: Int) -> some View {
        let code = day.code.map { Int($0) }
        return VStack(spacing: 6) {
            Text(PadRules.dayLabel(day, index: index))
                .font(.caption.weight(.bold))
                .foregroundStyle(NeoStyle.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.7)
            Image(systemName: Weather.symbol(code))
                .symbolRenderingMode(.multicolor)
                .font(.title2)
                .frame(height: 30)
                .accessibilityHidden(true)
            Text(PadRules.fall(day) ?? Weather.label(code))
                .font(.caption2)
                .foregroundStyle(NeoStyle.ink2)
                .multilineTextAlignment(.center)
                .lineLimit(2)
                .minimumScaleFactor(0.8)
                .frame(height: 28, alignment: .top)
            HStack(spacing: 6) {
                Text(Fmt.degrees(day.tmin))
                    .foregroundStyle(NeoStyle.thermal(day.tmin))
                Text(Fmt.degrees(day.tmax))
                    .foregroundStyle(NeoStyle.thermal(day.tmax))
            }
            .font(.subheadline.weight(.bold))
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.7)
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 6)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(NeoStyle.panel2))
        .accessibilityElement(children: .combine)
    }

    /// Les prévisions bougent peu : une lecture à l'ouverture, puis toutes les demi-heures.
    private func keepFresh() async {
        while !Task.isCancelled {
            if let fresh = await model.load(quiet: true, { try await model.api.weather() }) {
                report = fresh
                ScreenMemo.set("weather", fresh)
            }
            try? await Task.sleep(nanoseconds: 1_800_000_000_000)
        }
    }
}
