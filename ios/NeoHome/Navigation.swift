import SwiftUI

/// Les écrans qu'on peut ouvrir depuis n'importe quel onglet.
enum Route: Hashable {
    case room(String)
    case device(String)
    case planning
    case rooms
    case activity
    case devices
    case automations
    case scenes
    case boiler
    case fuel
    case weather
    case health
    case alerts
    case assistant
    case settings
    case tvPhotos
    case addDevice
    case catalog
    /// 1.27 — tous les paramètres d'un appareil (administrateur).
    case deviceAdvanced(String)
}

/// Ouvre l'écran d'une route (à brancher sur chaque NavigationStack).
struct RouteView: View {
    let route: Route

    var body: some View {
        switch route {
        case .room(let id): RoomDetailView(roomId: id)
        case .device(let id): DeviceDetailView(deviceId: id)
        case .planning: PlanningView()
        case .rooms: RoomsView()
        case .activity: ActivityView()
        case .devices: DevicesView()
        case .automations: AutomationsView()
        case .scenes: ScenesView()
        case .boiler: BoilerView()
        case .fuel: FuelView()
        case .weather: WeatherView()
        case .health: HealthView()
        case .alerts: AlertsView()
        case .assistant: AssistantView()
        case .settings: AccountSettingsView()
        case .tvPhotos: TVPhotosView()
        case .addDevice: AddDeviceView()
        case .catalog: CatalogView()
        case .deviceAdvanced(let id): DeviceAdvancedView(deviceId: id)
        }
    }
}

/// Rangs des onglets (hors de la vue : lus aussi par le mode démonstration).
enum AppTabs {
    static let home = 0
    static let rooms = 1
    static let energy = 2
    static let more = 3
}

/// Onglets de la famille et de l'administrateur : Maison · Pièces · Énergie · Plus.
struct MainTabView: View {
    @Environment(AppModel.self) private var model
    @State private var tab: Int
    @State private var homePath: [Route]
    @State private var roomsPath: [Route] = []
    @State private var energyPath: [Route] = []
    @State private var morePath: [Route]

    init() {
        let start = DemoMode.startScreen
        _tab = State(initialValue: start.tab)
        _homePath = State(initialValue: start.tab == AppTabs.home ? start.path : [])
        _morePath = State(initialValue: start.tab == AppTabs.more ? start.path : [])
    }

    var body: some View {
        TabView(selection: $tab) {
            NavigationStack(path: $homePath) {
                HomeView()
                    .navigationDestination(for: Route.self) { RouteView(route: $0) }
            }
            .tabItem { Label("Maison", systemImage: "house.fill") }
            .tag(AppTabs.home)

            NavigationStack(path: $roomsPath) {
                RoomsView()
                    .navigationDestination(for: Route.self) { RouteView(route: $0) }
            }
            .tabItem { Label("Pièces", systemImage: "square.grid.2x2.fill") }
            .tag(AppTabs.rooms)

            NavigationStack(path: $energyPath) {
                EnergyView()
                    .navigationDestination(for: Route.self) { RouteView(route: $0) }
            }
            .tabItem { Label("Énergie", systemImage: "bolt.fill") }
            .tag(AppTabs.energy)

            NavigationStack(path: $morePath) {
                MoreView()
                    .navigationDestination(for: Route.self) { RouteView(route: $0) }
            }
            .tabItem { Label("Plus", systemImage: "ellipsis.circle.fill") }
            .badge(model.unreadCount)
            .tag(AppTabs.more)
        }
    }
}

/// Onglet « Plus » : tout ce que l'app web propose d'autre.
struct MoreView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        List {
            Section("Chauffage") {
                row(.planning, "Planning", "calendar")
                row(.boiler, "Chaudière", "flame.fill")
                row(.fuel, "Réserve de fioul", "drop.fill")
            }
            Section("Maison") {
                row(.devices, "Appareils", "powerplug.fill")
                row(.addDevice, "Ajouter un appareil", "plus.circle.fill")
                row(.automations, "Scénarios", "sparkles")
                row(.scenes, "Scènes", "wand.and.stars")
                row(.assistant, "Assistant", "bubble.left.and.bubble.right.fill")
                row(.tvPhotos, "Photos de la télé", "photo.on.rectangle.angled")
            }
            Section("Infos") {
                alertsRow
                row(.activity, "Activité", "clock.arrow.circlepath")
                row(.weather, "Météo", "cloud.sun.fill")
                row(.health, "Santé", "heart.text.square.fill")
            }
            Section {
                row(.settings, "Réglages", "gearshape.fill")
            }
        }
        .scrollContentBackground(.hidden)
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle("Plus")
    }

    private var alertsRow: some View {
        NavigationLink(value: Route.alerts) {
            HStack {
                Label {
                    Text("Alertes").foregroundStyle(NeoStyle.ink)
                } icon: {
                    Image(systemName: "bell.fill").foregroundStyle(NeoStyle.ember)
                }
                Spacer()
                if model.unreadCount > 0 {
                    Text("\(model.unreadCount)")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(Color.white)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Capsule().fill(NeoStyle.ember))
                        .accessibilityLabel("\(model.unreadCount) non lues")
                }
            }
        }
        .listRowBackground(NeoStyle.panel)
    }

    /// Une ligne, un mot : le titre suffit (les sous-titres alourdissaient la liste).
    private func row(_ route: Route, _ title: String, _ symbol: String) -> some View {
        NavigationLink(value: route) {
            Label {
                Text(title).foregroundStyle(NeoStyle.ink)
            } icon: {
                Image(systemName: symbol).foregroundStyle(NeoStyle.ember)
            }
        }
        .listRowBackground(NeoStyle.panel)
    }
}
