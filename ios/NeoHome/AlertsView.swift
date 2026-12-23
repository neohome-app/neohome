import SwiftUI

/// Alertes envoyées par NeoHome (scénarios « M'alerter », chaudière, piles, fenêtres…).
struct AlertsView: View {
    @Environment(AppModel.self) private var model
    /// Corbeille : confirmation avant de tout effacer.
    @State private var confirmClear = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 12) {
                if model.offline {
                    OfflineBanner(lastUpdate: model.lastUpdate)
                }
                if model.notifications.isEmpty {
                    if model.notificationsLoaded {
                        VStack(spacing: 12) {
                            Image(systemName: "bell.slash")
                                .font(.largeTitle)
                                .foregroundStyle(NeoStyle.ink3)
                                .accessibilityHidden(true)
                            Text(tr("Aucune alerte pour l'instant."))
                                .font(.headline)
                                .foregroundStyle(NeoStyle.ink)
                            Text(tr("Les scénarios qui contiennent « M'alerter » écrivent ici."))
                                .font(.subheadline)
                                .foregroundStyle(NeoStyle.ink2)
                                .multilineTextAlignment(.center)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.top, 60)
                    } else if !model.offline {
                        HStack {
                            Spacer()
                            ProgressView().tint(NeoStyle.ember)
                            Spacer()
                        }
                        .padding(.top, 60)
                    }
                } else {
                    ForEach(model.notifications) { alert in
                        AlertRow(alert: alert)
                    }
                }
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(tr("Alertes"))
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if !model.notifications.isEmpty {
                    Button {
                        Haptics.tap()
                        confirmClear = true
                    } label: {
                        Image(systemName: "trash")
                    }
                    .disabled(model.busy)
                    .accessibilityLabel(tr("Effacer toutes les alertes"))
                }
            }
        }
        .confirmationDialog(clearTitle, isPresented: $confirmClear, titleVisibility: .visible) {
            Button(tr("Oui, tout effacer"), role: .destructive) {
                Task { @MainActor in await model.clearNotifications() }
            }
            Button(tr("Annuler"), role: .cancel) {}
        }
        .refreshable { await model.loadNotifications() }
        .task { await model.loadNotifications() }
    }

    private var clearTitle: String {
        let n = model.notifications.count
        return n > 1 ? tr("Effacer les \(n) alertes ? C'est définitif.") : tr("Effacer l'alerte ? C'est définitif.")
    }
}

struct AlertRow: View {
    let alert: NeoNotification

    private var color: Color {
        switch alert.level {
        case "alert", "error", "critical": return NeoStyle.alert
        case "warning", "warn": return NeoStyle.amber
        case "ok": return NeoStyle.moss
        default: return NeoStyle.glacier
        }
    }

    private var symbol: String {
        switch alert.level {
        case "alert", "error", "critical": return "exclamationmark.octagon.fill"
        case "warning", "warn": return "exclamationmark.triangle.fill"
        case "ok": return "checkmark.circle.fill"
        default: return "bell.fill"
        }
    }

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbol)
                .font(.title3)
                .foregroundStyle(color)
                .frame(width: 28)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline) {
                    Text(alert.title)
                        .font(.headline)
                        .foregroundStyle(NeoStyle.ink)
                    Spacer(minLength: 8)
                    if alert.read != true {
                        Circle()
                            .fill(NeoStyle.ember)
                            .frame(width: 8, height: 8)
                            .accessibilityLabel(tr("Nouvelle"))
                    }
                }
                Text(alert.message)
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                Text(Fmt.shortDateTime(Fmt.date(ms: alert.at)))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
        }
        .neoCard(padding: 14)
        .accessibilityElement(children: .combine)
    }
}
