import SwiftUI

// Écrire un scénario dans l'appli : Quand → Si → Alors.
// Le brouillon garde les mêmes objets JSON que le serveur, pour ne rien perdre de ce que l'appli
// ne sait pas régler (jour Tempo, formule, actions « sinon ») : ces éléments restent tels quels.

// MARK: - Brouillon

struct AutomationDraft: Identifiable {
    let id = UUID()
    /// nil : nouveau scénario.
    var automationId: String?
    var name: String
    var description: String
    var enabled: Bool
    /// Le premier est le déclencheur, les suivants les « ou quand… ».
    var triggers: [JSONValue]
    var conditions: [JSONValue]
    var match: String
    var actions: [JSONValue]
    var elseActions: [JSONValue]
    var cooldownMinutes: Double

    static let maxTriggers = 6
    static let maxConditions = 10
    static let maxActions = 20

    init(_ a: Automation) {
        automationId = a.id
        name = a.name
        description = a.description ?? ""
        enabled = a.enabled
        triggers = [a.trigger] + (a.extraTriggers ?? [])
        conditions = a.conditions ?? []
        match = a.match ?? "all"
        actions = a.actions
        elseActions = a.elseActions ?? []
        cooldownMinutes = a.cooldownMinutes ?? 5
    }

    /// Nouveau scénario : tous les jours à 7 h, sans action pour l'instant.
    init() {
        automationId = nil
        name = ""
        description = ""
        enabled = true
        triggers = [AutomationDefaults.trigger("time", nil)]
        conditions = []
        match = "all"
        actions = []
        elseActions = []
        cooldownMinutes = 5
    }

    var trimmedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    var isValid: Bool { !trimmedName.isEmpty && !triggers.isEmpty && !actions.isEmpty }

    /// Une alerte sans texte porte le nom du scénario (le serveur refuse un message vide).
    private func filled(_ list: [JSONValue]) -> [JSONValue] {
        list.map { action in
            guard action.kind == "notify", (action["message"]?.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return action }
            return action.with("message", .string(trimmedName))
        }
    }

    /// Le scénario à envoyer (POST ou PUT /api/automations).
    var body: JSONValue {
        .object([
            "name": .string(trimmedName),
            "description": .string(description),
            "enabled": .bool(enabled),
            "trigger": triggers.first ?? AutomationDefaults.trigger("time", nil),
            "extraTriggers": .array(Array(triggers.dropFirst())),
            "conditions": .array(conditions),
            "match": .string(match == "any" ? "any" : "all"),
            "actions": .array(filled(actions)),
            "elseActions": .array(filled(elseActions)),
            "cooldownMinutes": .number(cooldownMinutes),
        ])
    }
}

extension JSONValue {
    /// Type d'un déclencheur, d'une condition ou d'une action (« time », « value », « power »…).
    var kind: String { self["type"]?.string ?? "" }

    /// Copie de l'objet avec un champ changé (nil : champ retiré).
    func with(_ key: String, _ value: JSONValue?) -> JSONValue {
        guard case .object(var fields) = self else { return self }
        fields[key] = value
        return .object(fields)
    }
}

extension CatalogKey {
    var isBoolean: Bool { type == "boolean" }
    var isNumber: Bool { type == "number" && states == nil }
    var hasStates: Bool { isBoolean || !(states ?? [:]).isEmpty }
    var title: String { label ?? key }
}

extension CatalogSource {
    var isHeater: Bool {
        if let setpoint = actions?["setpoint"], !setpoint.isNull { return true }
        return kind == "trv" || kind == "thermostat"
    }

    var isSwitch: Bool {
        actions?["power"]?.bool == true || kind == "plug" || kind == "boiler-plug"
    }

    /// 1.27 — volet roulant, store : se choisit dans une action « volets ».
    var isCover: Bool { kind == "cover" }

    var numberKeys: [CatalogKey] { keys.filter { $0.isNumber } }
    var stateKeys: [CatalogKey] { keys.filter { $0.hasStates } }
    var usableKeys: [CatalogKey] { keys.filter { $0.isNumber || $0.hasStates } }
}

// MARK: - Valeurs de départ

enum AutomationDefaults {
    static let allDays: JSONValue = .array((1...7).map { .number(Double($0)) })

    static let triggerKinds: [(kind: String, title: String, symbol: String)] = [
        ("time", tr("À heure fixe"), "clock"),
        ("threshold", tr("Une valeur passe un seuil"), "thermometer.medium"),
        ("state", tr("Un état change"), "waveform.path.ecg"),
        ("sun", tr("Lever ou coucher du soleil"), "sun.horizon"),
        ("mode", tr("La maison change de mode"), "house"),
    ]
    static let conditionKinds: [(kind: String, title: String, symbol: String)] = [
        ("value", tr("Un appareil"), "gauge.with.dots.needle.33percent"),
        ("mode", tr("Mode de la maison"), "house"),
        ("time", tr("Plage horaire"), "clock"),
        ("days", tr("Certains jours"), "calendar"),
        ("sun", tr("Jour ou nuit"), "sun.max"),
    ]
    static let actionKinds: [(kind: String, title: String, symbol: String)] = [
        ("scene", tr("Lancer une scène"), "sparkles"),
        ("heat", tr("Régler un radiateur"), "flame"),
        ("power", tr("Allumer ou couper"), "power"),
        ("cover", tr("Ouvrir ou fermer des volets"), "blinds.horizontal.closed"),
        ("mode", tr("Changer le mode de la maison"), "house"),
        ("notify", tr("M'alerter"), "bell"),
        ("wait", tr("Attendre"), "timer"),
    ]

    static func symbol(_ item: JSONValue) -> String {
        switch item.kind {
        case "time": return "clock"
        case "threshold": return "thermometer.medium"
        case "state": return "waveform.path.ecg"
        case "sun": return "sun.horizon"
        case "mode": return "house"
        case "tempo": return "bolt"
        case "value": return item["key"]?.string == "on" ? "power" : "gauge.with.dots.needle.33percent"
        case "days": return "calendar"
        case "expr": return "function"
        case "scene": return "sparkles"
        case "heat": return "flame"
        case "power": return "power"
        case "notify": return "bell"
        case "wait": return "timer"
        case "cover": return "blinds.horizontal.closed"
        case "light": return "lightbulb"
        default: return "questionmark.circle"
        }
    }

    /// Premier appareil utilisable pour un seuil : la météo dehors si elle est là.
    private static func numberSource(_ catalog: AutomationCatalog?) -> (CatalogSource, CatalogKey)? {
        let sources = catalog?.sources ?? []
        let ordered = sources.filter { $0.deviceId == "outside" } + sources.filter { $0.deviceId != "outside" }
        for s in ordered {
            let preferred = s.numberKeys.first(where: { $0.key == "temperature" }) ?? s.numberKeys.first
            if let preferred { return (s, preferred) }
        }
        return nil
    }

    static func stateValue(_ key: CatalogKey) -> JSONValue {
        if key.isBoolean { return .bool(true) }
        return .string((key.states ?? [:]).keys.sorted().first ?? "")
    }

    static func available(_ kind: String, _ catalog: AutomationCatalog?) -> Bool {
        let sources = catalog?.sources ?? []
        switch kind {
        case "threshold": return numberSource(catalog) != nil
        case "state": return sources.contains { !$0.stateKeys.isEmpty }
        case "value": return sources.contains { !$0.usableKeys.isEmpty }
        case "scene": return !(catalog?.scenes ?? []).isEmpty
        case "heat": return sources.contains { $0.isHeater }
        case "power": return sources.contains { $0.isSwitch }
        case "cover": return sources.contains { $0.isCover }
        default: return true
        }
    }

    static func trigger(_ kind: String, _ catalog: AutomationCatalog?) -> JSONValue {
        switch kind {
        case "threshold":
            let pick = numberSource(catalog)
            return .object(["type": .string("threshold"), "deviceId": .string(pick?.0.deviceId ?? "outside"), "key": .string(pick?.1.key ?? "temperature"),
                            "op": .string("below"), "value": .number(5), "hysteresis": .number(0.5)])
        case "state":
            let source = (catalog?.sources ?? []).first { !$0.stateKeys.isEmpty }
            let key = source?.stateKeys.first
            return .object(["type": .string("state"), "deviceId": .string(source?.deviceId ?? ""), "key": .string(key?.key ?? ""),
                            "to": .array([key.map { stateValue($0) } ?? .bool(true)])])
        case "sun":
            return .object(["type": .string("sun"), "event": .string("sunset"), "offset": .number(0), "days": allDays])
        case "mode":
            return .object(["type": .string("mode"), "to": .array([.string("home")])])
        default:
            return .object(["type": .string("time"), "at": .string("07:00"), "days": allDays])
        }
    }

    static func condition(_ kind: String, _ catalog: AutomationCatalog?) -> JSONValue {
        switch kind {
        case "value":
            let sources = catalog?.sources ?? []
            if let plug = sources.first(where: { s in s.isSwitch && s.keys.contains { $0.key == "on" } }) {
                return .object(["type": .string("value"), "deviceId": .string(plug.deviceId), "key": .string("on"), "op": .string("="), "value": .bool(false)])
            }
            if let pick = numberSource(catalog) {
                return .object(["type": .string("value"), "deviceId": .string(pick.0.deviceId), "key": .string(pick.1.key), "op": .string("<"), "value": .number(5)])
            }
            let source = sources.first { !$0.usableKeys.isEmpty }
            let key = source?.usableKeys.first
            return .object(["type": .string("value"), "deviceId": .string(source?.deviceId ?? ""), "key": .string(key?.key ?? ""), "op": .string("="),
                            "value": key.map { stateValue($0) } ?? .bool(true)])
        case "time":
            return .object(["type": .string("time"), "after": .string("22:00"), "before": .string("06:00")])
        case "days":
            return .object(["type": .string("days"), "days": .array((1...5).map { .number(Double($0)) })])
        case "sun":
            return .object(["type": .string("sun"), "when": .string("night")])
        default:
            return .object(["type": .string("mode"), "is": .array([.string("frost")])])
        }
    }

    static func action(_ kind: String, _ catalog: AutomationCatalog?) -> JSONValue {
        let sources = catalog?.sources ?? []
        switch kind {
        case "scene":
            return .object(["type": .string("scene"), "sceneId": .string(catalog?.scenes?.first?.id ?? "")])
        case "heat":
            return .object(["type": .string("heat"), "deviceId": .string(sources.first { $0.isHeater }?.deviceId ?? ""), "setpoint": .number(19)])
        case "power":
            return .object(["type": .string("power"), "deviceId": .string(sources.first { $0.isSwitch }?.deviceId ?? ""), "value": .bool(true)])
        case "cover":
            // 1.27 — un volet coché d'office, ouvert en grand : le reste se choisit à l'écran.
            let ids: [JSONValue] = sources.first { $0.isCover }.map { [JSONValue.string($0.deviceId)] } ?? []
            return .object(["type": .string("cover"), "deviceIds": .array(ids), "position": .number(100)])
        case "mode":
            return .object(["type": .string("mode"), "mode": .string("frost")])
        case "wait":
            return .object(["type": .string("wait"), "minutes": .number(5)])
        default:
            return .object(["type": .string("notify"), "message": .string("")])
        }
    }
}

// MARK: - Écran principal

/// Feuille « Nouveau scénario » / « Modifier le scénario ».
struct AutomationEditorView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var draft: AutomationDraft
    @State private var confirmDelete = false
    private let catalog: AutomationCatalog?
    private let onSaved: () -> Void

    init(draft: AutomationDraft, catalog: AutomationCatalog?, onSaved: @escaping () -> Void) {
        _draft = State(initialValue: draft)
        self.catalog = catalog
        self.onSaved = onSaved
    }

    private var isNew: Bool { draft.automationId == nil }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField(tr("Nom du scénario"), text: $draft.name)
                        .foregroundStyle(NeoStyle.ink)
                    Toggle(tr("Actif"), isOn: $draft.enabled)
                        .tint(NeoStyle.moss)
                } header: {
                    Text(tr("Nom"))
                }
                .listRowBackground(NeoStyle.panel)

                whenSection
                ifSection
                thenSection

                if !draft.elseActions.isEmpty {
                    Section {
                        ForEach(Array(draft.elseActions.enumerated()), id: \.offset) { _, action in
                            Label(AutomationText.action(action, catalog).capitalizedFirst, systemImage: AutomationDefaults.symbol(action))
                                .foregroundStyle(NeoStyle.ink2)
                        }
                    } header: {
                        Text(tr("Sinon"))
                    } footer: {
                        Text(tr("Les actions « sinon » se règlent sur le site ; elles sont gardées telles quelles."))
                    }
                    .listRowBackground(NeoStyle.panel)
                }

                Section {
                    Stepper(value: $draft.cooldownMinutes, in: 0...1440, step: 5) {
                        LabeledContent(tr("Pause entre deux fois"), value: draft.cooldownMinutes == 0 ? tr("aucune") : tr("\(Int(draft.cooldownMinutes)) min"))
                    }
                } footer: {
                    Text(tr("Le scénario ne se relance pas avant ce délai, même si le déclencheur revient."))
                }
                .listRowBackground(NeoStyle.panel)

                if !isNew {
                    Section {
                        Button(role: .destructive) {
                            confirmDelete = true
                        } label: {
                            Label(tr("Supprimer le scénario"), systemImage: "trash")
                        }
                    }
                    .listRowBackground(NeoStyle.panel)
                }
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(isNew ? tr("Nouveau scénario") : tr("Modifier le scénario"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Annuler")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Enregistrer")) { save() }
                        .disabled(model.busy || !draft.isValid)
                }
            }
            .confirmationDialog(tr("Supprimer « \(draft.name) » ?"), isPresented: $confirmDelete, titleVisibility: .visible) {
                Button(tr("Supprimer"), role: .destructive) { remove() }
                Button(tr("Annuler"), role: .cancel) {}
            } message: {
                Text(tr("Le scénario et son journal sont effacés."))
            }
        }
    }

    // MARK: Quand

    private var whenSection: some View {
        Section {
            ForEach(Array(draft.triggers.enumerated()), id: \.offset) { i, trigger in
                NavigationLink {
                    AutomationItemEditor(role: .trigger, item: binding(\.triggers, i), catalog: catalog)
                } label: {
                    itemLabel(AutomationText.trigger(trigger, catalog), symbol: AutomationDefaults.symbol(trigger), tint: NeoStyle.glacier, lead: i == 0 ? nil : tr("ou"))
                }
            }
            .onDelete { draft.triggers.remove(atOffsets: $0) }
            .deleteDisabled(draft.triggers.count <= 1)
            if draft.triggers.count < AutomationDraft.maxTriggers {
                addMenu(draft.triggers.isEmpty ? tr("Choisir un déclencheur") : tr("Ou quand…"), AutomationDefaults.triggerKinds) { kind in
                    draft.triggers.append(AutomationDefaults.trigger(kind, catalog))
                }
            }
        } header: {
            sectionHeader(tr("Quand"), NeoStyle.glacier)
        } footer: {
            Text(draft.triggers.count > 1 ? tr("Un seul de ces déclencheurs suffit. Glisse une ligne vers la gauche pour la retirer.") : tr("Ce qui lance le scénario."))
        }
        .listRowBackground(NeoStyle.panel)
    }

    // MARK: Si

    private var ifSection: some View {
        Section {
            ForEach(Array(draft.conditions.enumerated()), id: \.offset) { i, condition in
                NavigationLink {
                    AutomationItemEditor(role: .condition, item: binding(\.conditions, i), catalog: catalog)
                } label: {
                    itemLabel(AutomationText.condition(condition, catalog), symbol: AutomationDefaults.symbol(condition), tint: NeoStyle.amber, lead: nil)
                }
            }
            .onDelete { draft.conditions.remove(atOffsets: $0) }
            if draft.conditions.count > 1 {
                Picker(tr("Il faut"), selection: $draft.match) {
                    Text(tr("toutes les conditions")).tag("all")
                    Text(tr("au moins une")).tag("any")
                }
            }
            if draft.conditions.count < AutomationDraft.maxConditions {
                addMenu(tr("Ajouter une condition"), AutomationDefaults.conditionKinds) { kind in
                    draft.conditions.append(AutomationDefaults.condition(kind, catalog))
                }
            }
        } header: {
            sectionHeader(tr("Si"), NeoStyle.amber)
        } footer: {
            Text(draft.conditions.isEmpty ? tr("Facultatif : sans condition, les actions partent à chaque déclenchement.") : tr("Vérifié au moment du déclenchement."))
        }
        .listRowBackground(NeoStyle.panel)
    }

    // MARK: Alors

    private var thenSection: some View {
        Section {
            ForEach(Array(draft.actions.enumerated()), id: \.offset) { i, action in
                NavigationLink {
                    AutomationItemEditor(role: .action, item: binding(\.actions, i), catalog: catalog)
                } label: {
                    itemLabel(AutomationText.action(action, catalog), symbol: AutomationDefaults.symbol(action), tint: NeoStyle.moss, lead: draft.actions.count > 1 ? "\(i + 1)" : nil)
                }
                .swipeActions(edge: .leading) {
                    if i > 0 {
                        Button {
                            draft.actions.swapAt(i, i - 1)
                        } label: {
                            Label(tr("Monter"), systemImage: "arrow.up")
                        }
                        .tint(NeoStyle.glacier)
                    }
                }
            }
            .onDelete { draft.actions.remove(atOffsets: $0) }
            if draft.actions.count < AutomationDraft.maxActions {
                addMenu(tr("Ajouter une action"), AutomationDefaults.actionKinds) { kind in
                    draft.actions.append(AutomationDefaults.action(kind, catalog))
                }
            }
        } header: {
            sectionHeader(tr("Alors"), NeoStyle.moss)
        } footer: {
            Text(draft.actions.isEmpty ? tr("Ajoute au moins une action pour pouvoir enregistrer.") : tr("Les actions se suivent dans cet ordre. Glisse vers la droite pour en monter une, vers la gauche pour la retirer."))
        }
        .listRowBackground(NeoStyle.panel)
    }

    // MARK: Aides

    /// Accès sûr à un élément : la ligne peut disparaître pendant qu'un écran la modifie encore.
    private func binding(_ list: WritableKeyPath<AutomationDraft, [JSONValue]>, _ index: Int) -> Binding<JSONValue> {
        Binding(
            get: { index < draft[keyPath: list].count ? draft[keyPath: list][index] : .null },
            set: { if index < draft[keyPath: list].count { draft[keyPath: list][index] = $0 } }
        )
    }

    private func sectionHeader(_ title: String, _ color: Color) -> some View {
        Text(title)
            .font(.caption.weight(.heavy))
            .foregroundStyle(color)
    }

    private func itemLabel(_ text: String, symbol: String, tint: Color, lead: String?) -> some View {
        HStack(spacing: 10) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: 30, height: 30)
                .background(tint.opacity(0.16), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 1) {
                if let lead {
                    Text(lead.uppercased())
                        .font(.caption2.weight(.heavy))
                        .foregroundStyle(NeoStyle.ink3)
                }
                Text(text.capitalizedFirst)
                    .foregroundStyle(NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(.vertical, 2)
        .accessibilityElement(children: .combine)
    }

    private func addMenu(_ title: String, _ kinds: [(kind: String, title: String, symbol: String)], _ add: @escaping (String) -> Void) -> some View {
        Menu {
            ForEach(kinds, id: \.kind) { entry in
                Button {
                    Haptics.tap()
                    add(entry.kind)
                } label: {
                    Label(entry.title, systemImage: entry.symbol)
                }
                .disabled(!AutomationDefaults.available(entry.kind, catalog))
            }
        } label: {
            Label(title, systemImage: "plus.circle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(NeoStyle.ember)
        }
    }

    private func save() {
        let body = draft.body
        let id = draft.automationId
        Task { @MainActor in
            let ok = await model.act(id == nil ? tr("Scénario créé") : tr("Scénario enregistré")) {
                if let id {
                    try await model.api.updateAutomation(id, body)
                } else {
                    _ = try await model.api.createAutomation(body)
                }
            }
            if ok {
                onSaved()
                dismiss()
            }
        }
    }

    private func remove() {
        guard let id = draft.automationId else { return }
        Task { @MainActor in
            let ok = await model.act(tr("Scénario supprimé")) {
                try await model.api.deleteAutomation(id)
            }
            if ok {
                onSaved()
                dismiss()
            }
        }
    }
}

// MARK: - Réglage d'un élément

/// Réglage d'un déclencheur, d'une condition ou d'une action, selon son type.
struct AutomationItemEditor: View {
    enum Role {
        case trigger, condition, action
    }

    let role: Role
    @Binding var item: JSONValue
    let catalog: AutomationCatalog?

    private static let modes: [(id: String, name: String)] = [("home", tr("Présent")), ("away", tr("Absent")), ("frost", tr("Hors-gel"))]
    private static let numberOps: [(id: String, name: String)] = [("<", tr("moins de")), ("<=", tr("au plus")), (">", tr("plus de")), (">=", tr("au moins"))]

    private var sources: [CatalogSource] { catalog?.sources ?? [] }
    private var source: CatalogSource? { sources.first { $0.deviceId == item["deviceId"]?.string } }
    private var key: CatalogKey? { source?.keys.first { $0.key == item["key"]?.string } }

    var body: some View {
        List {
            switch (role, item.kind) {
            case (.trigger, "time"): timeTrigger
            case (.trigger, "threshold"): thresholdTrigger
            case (.trigger, "state"): stateTrigger
            case (.trigger, "sun"): sunTrigger
            case (.trigger, "mode"): modesSection("to", header: tr("La maison passe en"), footer: tr("Le scénario part quand la maison prend l'un de ces modes."))
            case (.condition, "value"): valueCondition
            case (.condition, "time"): timeCondition
            case (.condition, "days"): daysSection("days", header: tr("Seulement ces jours-là"))
            case (.condition, "mode"): modesSection("is", header: tr("La maison est en"), footer: tr("La condition est remplie dans l'un de ces modes."))
            case (.condition, "sun"): sunCondition
            case (.action, "scene"): sceneAction
            case (.action, "heat"): heatAction
            case (.action, "power"): powerAction
            case (.action, "cover"): coverAction
            case (.action, "mode"): modeAction
            case (.action, "notify"): notifyAction
            case (.action, "wait"): waitAction
            default:
                Section {
                    Text(summary.capitalizedFirst)
                        .foregroundStyle(NeoStyle.ink)
                } footer: {
                    Text(tr("Cet élément se règle sur le site. Il est gardé tel quel."))
                }
                .listRowBackground(NeoStyle.panel)
            }
        }
        .scrollContentBackground(.hidden)
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
    }

    private var title: String {
        switch role {
        case .trigger: return tr("Quand")
        case .condition: return tr("Si")
        case .action: return tr("Alors")
        }
    }

    private var summary: String {
        switch role {
        case .trigger: return AutomationText.trigger(item, catalog)
        case .condition: return AutomationText.condition(item, catalog)
        case .action: return AutomationText.action(item, catalog)
        }
    }

    // MARK: Liaisons

    private func set(_ key: String, _ value: JSONValue?) {
        item = item.with(key, value)
    }

    private func string(_ key: String, _ fallback: String) -> Binding<String> {
        Binding(get: { item[key]?.string ?? fallback }, set: { set(key, .string($0)) })
    }

    /// Nombre arrondi au dixième (les pas de 0,5 ne dérivent pas).
    private func number(_ key: String, _ fallback: Double) -> Binding<Double> {
        Binding(get: { item[key]?.double ?? fallback }, set: { set(key, .number(($0 * 10).rounded() / 10)) })
    }

    private func time(_ key: String, _ fallback: String) -> Binding<Date> {
        Binding(
            get: {
                let minutes = Planning.minutes(item[key]?.string ?? fallback) ?? 0
                return Calendar.current.date(bySettingHour: minutes / 60, minute: minutes % 60, second: 0, of: Date()) ?? Date()
            },
            set: { date in
                let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
                set(key, .string(Planning.hhmm((parts.hour ?? 0) * 60 + (parts.minute ?? 0))))
            }
        )
    }

    private func ints(_ key: String) -> [Int] {
        (item[key]?.array ?? []).compactMap { $0.int }
    }

    private func strings(_ key: String) -> [String] {
        (item[key]?.array ?? []).compactMap { $0.string }
    }

    /// Appareil choisi : la mesure et la valeur repartent de celles du nouvel appareil.
    private func deviceBinding(_ candidates: [CatalogSource], keys: @escaping (CatalogSource) -> [CatalogKey]) -> Binding<String> {
        Binding(
            get: { item["deviceId"]?.string ?? "" },
            set: { id in
                guard id != item["deviceId"]?.string, let chosen = candidates.first(where: { $0.deviceId == id }) else { return }
                let current = item["key"]?.string
                let next = keys(chosen).first { $0.key == current } ?? keys(chosen).first { $0.key == "temperature" } ?? keys(chosen).first
                var copy = item.with("deviceId", .string(id))
                if let next { copy = Self.reset(copy, to: next, role: role) }
                item = copy
            }
        )
    }

    private func keyBinding(_ keys: [CatalogKey]) -> Binding<String> {
        Binding(
            get: { item["key"]?.string ?? "" },
            set: { name in
                guard name != item["key"]?.string, let chosen = keys.first(where: { $0.key == name }) else { return }
                item = Self.reset(item, to: chosen, role: role)
            }
        )
    }

    /// Change la mesure suivie et remet une valeur qui a du sens pour elle.
    private static func reset(_ item: JSONValue, to key: CatalogKey, role: Role) -> JSONValue {
        var copy = item.with("key", .string(key.key))
        switch (role, item.kind) {
        case (.trigger, "state"):
            copy = copy.with("to", .array([AutomationDefaults.stateValue(key)]))
        case (.condition, "value"):
            if key.hasStates {
                let keepsOp = !key.isBoolean && copy["op"]?.string == "!="
                let value: JSONValue = key.isBoolean ? JSONValue.bool(key.key != "on") : AutomationDefaults.stateValue(key)
                copy = copy.with("op", .string(keepsOp ? "!=" : "=")).with("value", value)
            } else {
                let op = copy["op"]?.string ?? "<"
                copy = copy.with("op", .string(numberOps.contains { $0.id == op } ? op : "<"))
                if copy["value"]?.double == nil { copy = copy.with("value", .number(5)) }
            }
        default:
            break
        }
        return copy
    }

    private func step(_ unit: String?) -> Double {
        switch unit {
        case "°C": return 0.5
        case "%": return 5
        case "W": return 10
        default: return 1
        }
    }

    private func amount(_ value: Double, _ unit: String?) -> String {
        let text = value == value.rounded() ? String(format: "%.0f", value) : Fmt.number(value)
        return unit.map { "\(text) \($0)" } ?? text
    }

    // MARK: Morceaux communs

    private func devicePicker(_ title: String, _ candidates: [CatalogSource], keys: @escaping (CatalogSource) -> [CatalogKey]) -> some View {
        Picker(title, selection: deviceBinding(candidates, keys: keys)) {
            ForEach(candidates, id: \.deviceId) { s in
                Text(s.room.map { "\(s.name) · \($0)" } ?? s.name).tag(s.deviceId)
            }
        }
        .pickerStyle(.navigationLink)
    }

    @ViewBuilder
    private func keyPicker(_ keys: [CatalogKey]) -> some View {
        if keys.count > 1 {
            Picker(tr("Mesure"), selection: keyBinding(keys)) {
                ForEach(keys, id: \.key) { k in
                    Text(k.title).tag(k.key)
                }
            }
            .pickerStyle(.navigationLink)
        }
    }

    private func daysSection(_ field: String, header: String) -> some View {
        Section {
            HStack(spacing: 6) {
                ForEach(1...7, id: \.self) { day in
                    let on = ints(field).contains(day)
                    Button {
                        var days = ints(field)
                        if on {
                            if days.count > 1 { days.removeAll { $0 == day } }
                        } else {
                            days.append(day)
                        }
                        set(field, .array(days.sorted().map { .number(Double($0)) }))
                    } label: {
                        Text(String(Planning.dayNames[day - 1].prefix(1)))
                            .font(.subheadline.weight(.bold))
                            .frame(maxWidth: .infinity, minHeight: 36)
                            .foregroundStyle(on ? Color.white : NeoStyle.ink2)
                            .background(on ? NeoStyle.ember : NeoStyle.panel2, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(Planning.dayNames[day - 1])
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            }
        } header: {
            Text(header)
        } footer: {
            Text(AutomationText.days(ints(field)).capitalizedFirst)
        }
        .listRowBackground(NeoStyle.panel)
    }

    private func modesSection(_ field: String, header: String, footer: String) -> some View {
        Section {
            ForEach(Self.modes, id: \.id) { mode in
                Toggle(mode.name, isOn: Binding(
                    get: { strings(field).contains(mode.id) },
                    set: { on in
                        var list = strings(field)
                        if on {
                            if !list.contains(mode.id) { list.append(mode.id) }
                        } else if list.count > 1 {
                            list.removeAll { $0 == mode.id }
                        }
                        set(field, .array(Self.modes.map(\.id).filter { list.contains($0) }.map { .string($0) }))
                    }
                ))
                .tint(NeoStyle.moss)
            }
        } header: {
            Text(header)
        } footer: {
            Text(footer)
        }
        .listRowBackground(NeoStyle.panel)
    }

    // MARK: Déclencheurs

    @ViewBuilder
    private var timeTrigger: some View {
        Section {
            DatePicker(tr("Heure"), selection: time("at", "07:00"), displayedComponents: .hourAndMinute)
        } header: {
            Text(tr("À heure fixe"))
        }
        .listRowBackground(NeoStyle.panel)
        daysSection("days", header: tr("Quels jours"))
    }

    private var thresholdTrigger: some View {
        let candidates = sources.filter { !$0.numberKeys.isEmpty }
        return Section {
            devicePicker(tr("Appareil"), candidates) { $0.numberKeys }
            keyPicker(source?.numberKeys ?? [])
            Picker(tr("Passe"), selection: string("op", "below")) {
                Text(tr("sous")).tag("below")
                Text(tr("au-dessus de")).tag("above")
            }
            Stepper(value: number("value", 5), in: -50...100_000, step: step(key?.unit)) {
                LabeledContent(tr("Seuil"), value: amount(item["value"]?.double ?? 5, key?.unit))
            }
        } header: {
            Text(tr("Une valeur passe un seuil"))
        } footer: {
            Text(tr("Le scénario part une fois au passage du seuil, puis attend que la valeur soit repassée de l'autre côté."))
        }
        .listRowBackground(NeoStyle.panel)
    }

    private var stateTrigger: some View {
        let candidates = sources.filter { !$0.stateKeys.isEmpty }
        let options = stateOptions(key)
        let chosen = item["to"]?.array ?? (item["to"].map { [$0] } ?? [])
        return Group {
            Section {
                devicePicker(tr("Appareil"), candidates) { $0.stateKeys }
                keyPicker(source?.stateKeys ?? [])
            } header: {
                Text(tr("Un état change"))
            }
            .listRowBackground(NeoStyle.panel)
            Section {
                ForEach(Array(options.enumerated()), id: \.offset) { _, option in
                    let on = chosen.contains(option.value)
                    Button {
                        var list = chosen
                        if on {
                            if list.count > 1 { list.removeAll { $0 == option.value } }
                        } else {
                            list.append(option.value)
                        }
                        set("to", .array(list))
                    } label: {
                        HStack {
                            Text(option.name)
                                .foregroundStyle(NeoStyle.ink)
                            Spacer()
                            if on {
                                Image(systemName: "checkmark")
                                    .foregroundStyle(NeoStyle.ember)
                            }
                        }
                    }
                    .accessibilityAddTraits(on ? .isSelected : [])
                }
            } header: {
                Text(tr("Devient"))
            } footer: {
                Text(tr("Le scénario part quand l'état devient l'un de ceux cochés."))
            }
            .listRowBackground(NeoStyle.panel)
        }
    }

    private func stateOptions(_ key: CatalogKey?) -> [(value: JSONValue, name: String)] {
        guard let key else { return [] }
        if key.isBoolean {
            let onOff = key.key == "on"
            return [(value: JSONValue.bool(true), name: onOff ? tr("Allumé") : tr("Oui")), (value: JSONValue.bool(false), name: onOff ? tr("Coupé") : tr("Non"))]
        }
        let states = (key.states ?? [:]).sorted { $0.value < $1.value }
        return states.map { (value: JSONValue.string($0.key), name: $0.value) }
    }

    @ViewBuilder
    private var sunTrigger: some View {
        Section {
            Picker(tr("Moment"), selection: string("event", "sunset")) {
                Text(tr("Lever du soleil")).tag("sunrise")
                Text(tr("Coucher du soleil")).tag("sunset")
            }
            Stepper(value: number("offset", 0), in: -240...240, step: 15) {
                let offset = Int(item["offset"]?.double ?? 0)
                LabeledContent(tr("Décalage"), value: offset == 0 ? tr("à l'heure") : tr("\(abs(offset)) min \(offset < 0 ? tr("avant") : tr("après"))"))
            }
        } header: {
            Text(tr("Lever ou coucher du soleil"))
        }
        .listRowBackground(NeoStyle.panel)
        daysSection("days", header: tr("Quels jours"))
    }

    // MARK: Conditions

    private var valueCondition: some View {
        let candidates = sources.filter { !$0.usableKeys.isEmpty }
        let options = stateOptions(key)
        return Section {
            devicePicker(tr("Appareil"), candidates) { $0.usableKeys }
            keyPicker(source?.usableKeys ?? [])
            if let key, key.hasStates {
                if !key.isBoolean {
                    Picker(tr("Règle"), selection: string("op", "=")) {
                        Text(tr("vaut")).tag("=")
                        Text(tr("ne vaut pas")).tag("!=")
                    }
                }
                Picker(key.isBoolean ? tr("Est") : tr("État"), selection: Binding(
                    get: { options.firstIndex { $0.value == item["value"] } ?? 0 },
                    set: { index in
                        guard options.indices.contains(index) else { return }
                        item = item.with("value", options[index].value).with("op", .string(key.isBoolean ? "=" : (item["op"]?.string == "!=" ? "!=" : "=")))
                    }
                )) {
                    ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                        Text(option.name).tag(index)
                    }
                }
            } else {
                Picker(tr("Règle"), selection: string("op", "<")) {
                    ForEach(Self.numberOps, id: \.id) { op in
                        Text(op.name).tag(op.id)
                    }
                }
                Stepper(value: number("value", 5), in: -50...100_000, step: step(key?.unit)) {
                    LabeledContent(tr("Valeur"), value: amount(item["value"]?.double ?? 5, key?.unit))
                }
            }
        } header: {
            Text(tr("Un appareil"))
        } footer: {
            Text(summary.capitalizedFirst)
        }
        .listRowBackground(NeoStyle.panel)
    }

    private var timeCondition: some View {
        Section {
            DatePicker(tr("Après"), selection: time("after", "22:00"), displayedComponents: .hourAndMinute)
            DatePicker(tr("Avant"), selection: time("before", "06:00"), displayedComponents: .hourAndMinute)
        } header: {
            Text(tr("Plage horaire"))
        } footer: {
            Text(tr("La plage peut passer minuit (22:00 → 06:00)."))
        }
        .listRowBackground(NeoStyle.panel)
    }

    private var sunCondition: some View {
        Section {
            Picker(tr("Seulement"), selection: string("when", "night")) {
                Text(tr("quand il fait jour")).tag("day")
                Text(tr("quand il fait nuit")).tag("night")
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } header: {
            Text(tr("Jour ou nuit"))
        }
        .listRowBackground(NeoStyle.panel)
    }

    // MARK: Actions

    private var sceneAction: some View {
        Section {
            Picker(tr("Scène"), selection: string("sceneId", "")) {
                ForEach(catalog?.scenes ?? [], id: \.id) { scene in
                    Text(scene.name).tag(scene.id)
                }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } header: {
            Text(tr("Lancer une scène"))
        }
        .listRowBackground(NeoStyle.panel)
    }

    /// Réglage d'un radiateur : une température, le hors-gel, ou un mode.
    private var heatSetting: Binding<String> {
        Binding(
            get: {
                if item["frost"]?.bool == true { return "frost" }
                if item["setpoint"]?.double != nil { return "setpoint" }
                return item["mode"]?.string ?? "setpoint"
            },
            set: { choice in
                var copy = item.with("frost", nil).with("setpoint", nil).with("mode", nil)
                switch choice {
                case "frost": copy = copy.with("frost", .bool(true))
                case "setpoint": copy = copy.with("setpoint", .number(item["setpoint"]?.double ?? 19))
                default: copy = copy.with("mode", .string(choice))
                }
                item = copy
            }
        )
    }

    private var heatAction: some View {
        let heaters = sources.filter { $0.isHeater }
        return Section {
            Picker(tr("Radiateur"), selection: string("deviceId", "")) {
                ForEach(heaters, id: \.deviceId) { s in
                    Text(s.name).tag(s.deviceId)
                }
            }
            .pickerStyle(.navigationLink)
            Picker(tr("Réglage"), selection: heatSetting) {
                Text(tr("Une température")).tag("setpoint")
                Text(tr("Hors-gel")).tag("frost")
                Text(tr("Confort")).tag("heat")
                Text(tr("Éco")).tag("eco")
                Text(tr("Arrêt")).tag("off")
            }
            if heatSetting.wrappedValue == "setpoint" {
                Stepper(value: number("setpoint", 19), in: 4...30, step: 0.5) {
                    LabeledContent(tr("Température"), value: Fmt.temperature(item["setpoint"]?.double ?? 19))
                }
            }
        } header: {
            Text(tr("Régler un radiateur"))
        }
        .listRowBackground(NeoStyle.panel)
    }

    private var powerAction: some View {
        let switches = sources.filter { $0.isSwitch }
        return Section {
            Picker(tr("Appareil"), selection: string("deviceId", "")) {
                ForEach(switches, id: \.deviceId) { s in
                    Text(s.name).tag(s.deviceId)
                }
            }
            .pickerStyle(.navigationLink)
            Picker(tr("Action"), selection: Binding(get: { item["value"]?.bool == true }, set: { set("value", .bool($0)) })) {
                Text(tr("Allumer")).tag(true)
                Text(tr("Couper")).tag(false)
            }
            .pickerStyle(.segmented)
        } header: {
            Text(tr("Allumer ou couper"))
        } footer: {
            Text(summary.capitalizedFirst)
        }
        .listRowBackground(NeoStyle.panel)
    }

    // 1.27 — action « volets » : plusieurs volets d'un coup, à une position donnée (comme sur le site).

    /// Les volets de l'action : la liste, ou l'ancien champ « deviceId » (un seul volet).
    private var coverIds: [String] {
        let many = strings("deviceIds")
        return many.isEmpty ? [item["deviceId"]?.string].compactMap { $0 } : many
    }

    private var coverAll: Bool { item["all"]?.bool == true }

    private func setCovers(_ ids: [String]) {
        // Une seule écriture : la liste remplace l'ancien « deviceId » et le « tous les volets ».
        item = item.with("deviceId", nil).with("all", nil).with("deviceIds", .array(ids.map { .string($0) }))
    }

    private func toggleCover(_ id: String) {
        var ids = coverIds
        if let index = ids.firstIndex(of: id) {
            ids.remove(at: index)
        } else {
            ids.append(id)
        }
        setCovers(ids)
    }

    /// 0 fermé, 100 ouvert, entre les deux « ouvert à … % ».
    private var coverPosition: Int { min(100, max(0, Int((item["position"]?.double ?? 100).rounded()))) }

    private var coverChoice: Binding<String> {
        Binding(
            get: { coverPosition <= 0 ? "closed" : coverPosition >= 100 ? "open" : "partial" },
            set: { choice in
                switch choice {
                case "closed": set("position", .number(0))
                case "open": set("position", .number(100))
                default: if coverPosition <= 0 || coverPosition >= 100 { set("position", .number(20)) }
                }
            }
        )
    }

    private var coverAction: some View {
        let covers = sources.filter { $0.isCover }
        let chosen = coverIds
        return Group {
            Section {
                Toggle(tr("Tous les volets de la maison"), isOn: Binding(
                    get: { coverAll },
                    set: { all in
                        if all {
                            item = item.with("deviceId", nil).with("deviceIds", nil).with("all", .bool(true))
                        } else {
                            setCovers(covers.map { $0.deviceId })
                        }
                    }
                ))
                .tint(NeoStyle.ember)
                if !coverAll {
                    ForEach(covers, id: \.deviceId) { cover in
                        Button {
                            Haptics.tap()
                            toggleCover(cover.deviceId)
                        } label: {
                            HStack(spacing: 10) {
                                Image(systemName: chosen.contains(cover.deviceId) ? "checkmark.circle.fill" : "circle")
                                    .foregroundStyle(chosen.contains(cover.deviceId) ? NeoStyle.ember : NeoStyle.ink3)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(cover.name)
                                        .foregroundStyle(NeoStyle.ink)
                                    if let room = cover.room, !room.isEmpty {
                                        Text(room)
                                            .font(.caption)
                                            .foregroundStyle(NeoStyle.ink2)
                                    }
                                }
                                Spacer(minLength: 0)
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(chosen.contains(cover.deviceId) ? .isSelected : [])
                    }
                }
            } header: {
                Text(tr("Quels volets"))
            } footer: {
                Text(coverAll ? tr("Y compris ceux que tu ajouteras plus tard.") : chosen.isEmpty ? tr("Coche au moins un volet.") : tr("Deux volets du même nom se reconnaissent à leur pièce."))
            }
            .listRowBackground(NeoStyle.panel)
            Section {
                Picker(tr("Position"), selection: coverChoice) {
                    Text(tr("Ouvert")).tag("open")
                    Text(tr("Entrouvert")).tag("partial")
                    Text(tr("Fermé")).tag("closed")
                }
                .pickerStyle(.segmented)
                if coverPosition > 0 && coverPosition < 100 {
                    Stepper(value: Binding(get: { Double(coverPosition) }, set: { set("position", .number(min(95, max(5, $0)))) }), in: 5...95, step: 5) {
                        LabeledContent(tr("Ouvert à"), value: "\(coverPosition) %")
                    }
                }
            } header: {
                Text(tr("Dans quelle position"))
            } footer: {
                Text(summary.capitalizedFirst)
            }
            .listRowBackground(NeoStyle.panel)
        }
    }

    private var modeAction: some View {
        Section {
            Picker(tr("Mode"), selection: string("mode", "frost")) {
                ForEach(Self.modes, id: \.id) { mode in
                    Text(mode.name).tag(mode.id)
                }
            }
            .pickerStyle(.inline)
            .labelsHidden()
        } header: {
            Text(tr("Passer la maison en"))
        }
        .listRowBackground(NeoStyle.panel)
    }

    private var notifyAction: some View {
        Section {
            TextField(tr("Texte de l'alerte"), text: string("message", ""), axis: .vertical)
                .lineLimit(2...6)
                .foregroundStyle(NeoStyle.ink)
        } header: {
            Text(tr("M'alerter"))
        } footer: {
            Text(tr("Écris {value} à l'endroit où doit apparaître la valeur qui a lancé le scénario. Sans texte, l'alerte porte le nom du scénario."))
        }
        .listRowBackground(NeoStyle.panel)
    }

    private var waitAction: some View {
        Section {
            Stepper(value: number("minutes", 5), in: 1...720, step: 1) {
                LabeledContent(tr("Attendre"), value: tr("\(Int(item["minutes"]?.double ?? 5)) min"))
            }
        } header: {
            Text(tr("Attendre avant l'action suivante"))
        }
        .listRowBackground(NeoStyle.panel)
    }
}
