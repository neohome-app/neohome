import SwiftUI
import UIKit
import UserNotifications

/// Profil : qui est connecté, à quel serveur, et la déconnexion.
struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var confirmLogout = false
    @State private var notif: UNAuthorizationStatus = .notDetermined
    @State private var testing = false
    @State private var testMessage: String?

    private var version: String {
        let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(short) (\(build))"
    }

    var body: some View {
        NavigationStack {
            List {
                Section("Compte") {
                    row("Nom", model.user?.name ?? "–")
                    if let email = model.user?.email {
                        row("E-mail", email)
                    }
                    row("Rôle", model.user?.roleLabel ?? "–")
                }
                if !model.isDemo {
                    Section {
                        HStack {
                            Text("Alertes sur cet iPhone").foregroundStyle(NeoStyle.ink2)
                            Spacer()
                            switch notif {
                            case .authorized, .provisional, .ephemeral:
                                Label("Activées", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
                            case .denied:
                                Text("Refusées").foregroundStyle(.orange)
                            default:
                                Text("Pas encore").foregroundStyle(NeoStyle.ink2)
                            }
                        }
                        .listRowBackground(NeoStyle.panel)
                        if notif == .denied {
                            Button("Autoriser dans Réglages iPhone") {
                                if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                            }
                            .listRowBackground(NeoStyle.panel)
                        } else if notif == .notDetermined {
                            Button("Activer les alertes") {
                                Task { @MainActor in
                                    await PushRegistry.shared.enable(api: model.api)
                                    notif = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
                                }
                            }
                            .listRowBackground(NeoStyle.panel)
                        } else {
                            Button(testing ? "Envoi…" : "Envoyer un essai") {
                                testing = true
                                Task { @MainActor in
                                    defer { testing = false }
                                    do {
                                        let n = try await model.api.testPush()
                                        testMessage = n > 0 ? "Essai envoyé : la notification arrive dans quelques secondes." : "L'essai n'est pas parti : la clé des notifications n'est pas encore réglée sur le serveur."
                                    } catch {
                                        testMessage = error.localizedDescription
                                    }
                                }
                            }
                            .disabled(testing)
                            .listRowBackground(NeoStyle.panel)
                        }
                    } header: {
                        Text("Alertes")
                    } footer: {
                        Text(testMessage ?? "Chaudière en défaut, chauffage qui ne répond plus, piles vides : une notification arrive, même appli fermée.")
                    }
                }
                Section("Maison") {
                    row("Serveur", model.isDemo ? "démonstration" : model.api.serverLabel)
                    row("Maison", model.siteName)
                }
                Section {
                    Button(role: .destructive) {
                        confirmLogout = true
                    } label: {
                        Label(model.isDemo ? "Quitter la démo" : "Se déconnecter", systemImage: "rectangle.portrait.and.arrow.right")
                    }
                } footer: {
                    Text("Siri et Raccourcis utilisent la même connexion : après la déconnexion, ils ne pourront plus piloter la maison.")
                }
                Section {
                    row("Version", version)
                } footer: {
                    Text("Le mot de passe se change depuis l'app web de NeoHome.")
                }
            }
            .task {
                notif = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle("Profil")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("OK") { dismiss() }
                }
            }
            .confirmationDialog(model.isDemo ? "Quitter la maison de démo ?" : "Se déconnecter de NeoHome ?", isPresented: $confirmLogout, titleVisibility: .visible) {
                Button(model.isDemo ? "Quitter la démo" : "Se déconnecter", role: .destructive) {
                    Task { @MainActor in
                        dismiss()
                        await model.logout()
                    }
                }
                Button("Annuler", role: .cancel) {}
            }
        }
    }

    private func row(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title)
                .foregroundStyle(NeoStyle.ink2)
            Spacer()
            Text(value)
                .foregroundStyle(NeoStyle.ink)
                .multilineTextAlignment(.trailing)
        }
        .listRowBackground(NeoStyle.panel)
        .accessibilityElement(children: .combine)
    }
}
