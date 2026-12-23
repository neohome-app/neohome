import AppIntents
import Foundation

// Raccourcis et Siri, sans extension : les actions tournent dans l'app et réutilisent
// la session enregistrée (le cookie gardé par iOS après la connexion dans l'app).

/// Exécute un changement de mode et renvoie la phrase à dire.
enum IntentRunner {
    static func setMode(_ kind: HouseModeKind) async -> String {
        guard let api = SessionStore.savedAPI(), SessionStore.lastUser != nil else {
            return tr("Ouvre d'abord NeoHome pour te connecter.")
        }
        if SessionStore.lastUser?.isGuest == true {
            return tr("Ton accès invité ne permet pas de changer le mode de la maison.")
        }
        do {
            _ = try await api.setHouseMode(HouseModeRequest(mode: kind.rawValue, arrival: nil, preheatMinutes: nil))
            switch kind {
            case .home: return tr("C'est fait : la maison est en Présent, chaque pièce reprend son planning.")
            case .away: return tr("C'est fait : la maison est en Absent, toutes les pièces sont en Éco.")
            case .frost: return tr("C'est fait : la maison est en Hors-gel.")
            }
        } catch {
            return failure(error)
        }
    }

    static func temperature() async -> String {
        guard let api = SessionStore.savedAPI(), let user = SessionStore.lastUser else {
            return tr("Ouvre d'abord NeoHome pour te connecter.")
        }
        do {
            if user.isGuest {
                let home = try await api.guestHome()
                let parts = home.rooms.compactMap { room -> String? in
                    guard let t = room.temperature else { return nil }
                    return "\(room.name) \(spoken(t))"
                }
                return parts.isEmpty ? tr("Je n'ai pas de température pour tes pièces.") : tr("Il fait \(parts.joined(separator: ", ")).")
            }
            let home = try await api.home()
            var text: String
            if let inside = home.insideTemperature {
                text = tr("Il fait \(spoken(inside)) dans la maison")
            } else {
                text = tr("Je n'ai pas de température pour la maison")
            }
            if let outside = home.outside?.temperature {
                text += tr(", et \(spoken(outside)) dehors")
            }
            return text + "."
        } catch {
            return failure(error)
        }
    }

    /// « 19,5 degrés » (plus naturel à l'oral que « °C »).
    static func spoken(_ value: Double) -> String {
        tr("\(Fmt.number(value, compact: true)) degrés")
    }

    static func failure(_ error: Error) -> String {
        if let api = error as? APIError, case .unauthorized = api {
            return tr("Ta session NeoHome a expiré. Ouvre l'app pour te reconnecter.")
        }
        return error.userMessage
    }
}

struct SetHomeIntent: AppIntent {
    static var title: LocalizedStringResource = "Maison en Présent"
    static var description = IntentDescription("Passe la maison en Présent : chaque pièce reprend son planning.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let message = await IntentRunner.setMode(.home)
        return .result(dialog: "\(message)")
    }
}

struct SetAwayIntent: AppIntent {
    static var title: LocalizedStringResource = "Maison en Absent"
    static var description = IntentDescription("Passe la maison en Absent : toutes les pièces chauffées en Éco.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let message = await IntentRunner.setMode(.away)
        return .result(dialog: "\(message)")
    }
}

struct SetFrostIntent: AppIntent {
    static var title: LocalizedStringResource = "Maison en Hors-gel"
    static var description = IntentDescription("Passe toute la maison en Hors-gel.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let message = await IntentRunner.setMode(.frost)
        return .result(dialog: "\(message)")
    }
}

struct HouseTemperatureIntent: AppIntent {
    static var title: LocalizedStringResource = "Température de la maison"
    static var description = IntentDescription("Donne la température moyenne dedans et celle de dehors.")

    func perform() async throws -> some IntentResult & ProvidesDialog {
        let message = await IntentRunner.temperature()
        return .result(dialog: "\(message)")
    }
}

/// Phrases proposées à Siri et dans l'app Raccourcis (le nom de l'app est obligatoire dans chaque phrase).
struct NeoHomeShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: SetAwayIntent(),
            phrases: [
                "Passe la maison en Absent avec \(.applicationName)",
                "Mets \(.applicationName) en Absent",
                "\(.applicationName) maison en Absent",
            ],
            shortTitle: "Maison en Absent",
            systemImageName: "figure.walk"
        )
        AppShortcut(
            intent: SetHomeIntent(),
            phrases: [
                "Passe la maison en Présent avec \(.applicationName)",
                "Mets \(.applicationName) en Présent",
                "\(.applicationName) maison en Présent",
            ],
            shortTitle: "Maison en Présent",
            systemImageName: "house.fill"
        )
        AppShortcut(
            intent: SetFrostIntent(),
            phrases: [
                "Passe la maison en Hors-gel avec \(.applicationName)",
                "Mets \(.applicationName) en Hors-gel",
                "\(.applicationName) maison en Hors-gel",
            ],
            shortTitle: "Maison en Hors-gel",
            systemImageName: "snowflake"
        )
        AppShortcut(
            intent: HouseTemperatureIntent(),
            phrases: [
                "Température de la maison avec \(.applicationName)",
                "Quelle température dans la maison avec \(.applicationName)",
                "\(.applicationName) température",
            ],
            shortTitle: "Température",
            systemImageName: "thermometer"
        )
    }
}
