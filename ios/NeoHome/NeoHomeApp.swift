import SwiftUI
import UIKit
import UserNotifications

@main
struct NeoHomeApp: App {
    @UIApplicationDelegateAdaptor(PushDelegate.self) private var pushDelegate
    @State private var model: AppModel

    init() {
        _model = State(initialValue: AppModel.make())
        NeoStyle.applyUIKitAppearance()
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(.dark)
                .tint(NeoStyle.ember)
        }
    }
}

/// Démarrage → connexion → maison (vue complète ou vue invité).
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.horizontalSizeClass) private var sizeClass

    /// Tablette avec de la largeur : tableau et menu sur le côté (en fenêtre étroite, l'écran iPhone).
    private var padLayout: Bool {
        UIDevice.current.userInterfaceIdiom == .pad && sizeClass == .regular
    }

    var body: some View {
        ZStack(alignment: .top) {
            NeoStyle.background.ignoresSafeArea()
            switch model.phase {
            case .starting:
                ProgressView(tr("Connexion à NeoHome…"))
                    .tint(NeoStyle.ember)
                    .foregroundStyle(NeoStyle.ink2)
            case .login:
                LoginView()
            case .ready:
                if model.isGuest {
                    GuestHomeView()
                } else if padLayout {
                    PadRootView()
                } else {
                    MainTabView()
                }
            }
            if let toast = model.toast {
                ToastView(toast: toast)
                    .padding(.horizontal, 16)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .zIndex(1)
            }
        }
        .animation(.easeOut(duration: 0.2), value: model.toast)
        .task {
            await model.bootstrap()
        }
        // neohome://connect?server=…&email=… (page /app du serveur, QR code du site)
        .onOpenURL { url in model.open(url) }
        // Alertes de la maison sur ce téléphone, une fois connecté (pas en démo).
        .task(id: model.phase == .ready) {
            guard model.phase == .ready, !model.isDemo else { return }
            await PushRegistry.shared.enable(api: model.api)
        }
        // Relecture régulière (15 s, ou 1 min quand le direct marche), au premier plan seulement.
        .task(id: PollKey(active: scenePhase == .active, ready: model.phase == .ready)) {
            guard scenePhase == .active, model.phase == .ready else { return }
            await model.pollWhileActive()
        }
        // En direct : ce qui change dans la maison arrive tout seul tant que l'app est ouverte.
        .task(id: PollKey(active: scenePhase == .active, ready: model.phase == .ready)) {
            guard scenePhase == .active, model.phase == .ready else { return }
            await model.listenWhileActive()
        }
    }
}

private struct PollKey: Equatable {
    var active: Bool
    var ready: Bool
}

/// Bandeau d'un message (succès ou erreur).
struct ToastView: View {
    let toast: Toast

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: toast.isError ? "exclamationmark.triangle.fill" : "checkmark.circle.fill")
                .foregroundStyle(toast.isError ? NeoStyle.alert : NeoStyle.moss)
                .accessibilityHidden(true)
            Text(toast.text)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(NeoStyle.ink)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(toast.isError ? NeoStyle.alertSoft : NeoStyle.panel2)
        )
        .overlay(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .stroke(toast.isError ? NeoStyle.alert.opacity(0.6) : NeoStyle.line2, lineWidth: 1)
        )
        .shadow(color: .black.opacity(0.35), radius: 12, y: 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.updatesFrequently)
    }
}

/// Bandeau « hors ligne » : on montre les dernières valeurs connues.
struct OfflineBanner: View {
    let lastUpdate: Date?

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "wifi.slash")
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(tr("NeoHome ne répond pas"))
                    .font(.subheadline.weight(.bold))
                Text(lastUpdate.map { tr("Dernières valeurs reçues \(Fmt.ago($0)).") } ?? tr("Vérifie ta connexion internet."))
                    .font(.footnote)
            }
            Spacer(minLength: 0)
        }
        .foregroundStyle(NeoStyle.amber)
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(NeoStyle.amberSoft)
        )
        .accessibilityElement(children: .combine)
    }
}


// MARK: - Notifications de la maison (APNs)

/// Reçoit le jeton du téléphone et affiche les alertes même quand l'appli est ouverte.
final class PushDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        Task { @MainActor in await PushRegistry.shared.received(token: token) }
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        Task { @MainActor in PushRegistry.shared.lastError = error.localizedDescription }
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        [.banner, .list, .sound]
    }
}

/// Demande l'autorisation, récupère le jeton et le donne au serveur NeoHome.
@MainActor
final class PushRegistry {
    static let shared = PushRegistry()
    private weak var api: (any NeoHomeAPI)?
    private var token: String?
    private var sentFor: String?
    var lastError: String?

    private var environment: String {
        #if DEBUG
        return "sandbox"
        #else
        return "production"
        #endif
    }

    func enable(api: any NeoHomeAPI) async {
        self.api = api
        let center = UNUserNotificationCenter.current()
        let settings = await center.notificationSettings()
        var allowed = settings.authorizationStatus == .authorized || settings.authorizationStatus == .provisional
        if settings.authorizationStatus == .notDetermined {
            allowed = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        }
        guard allowed else { return }
        UIApplication.shared.registerForRemoteNotifications()
        await upload()
    }

    func received(token: String) async {
        self.token = token
        await upload()
    }

    private func upload() async {
        guard let api, let token else { return }
        let key = "\(ObjectIdentifier(api).hashValue)-\(token)"
        guard sentFor != key else { return }
        do {
            try await api.registerPush(token: token, environment: environment)
            sentFor = key
            lastError = nil
        } catch {
            lastError = error.localizedDescription
        }
    }
}
