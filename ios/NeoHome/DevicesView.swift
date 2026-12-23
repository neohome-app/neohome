import SwiftUI

/// Appareils, regroupés par pièce : état, pile, dernière nouvelle.
struct DevicesView: View {
    @Environment(AppModel.self) private var model
    @State private var query = ""
    @State private var loaded = false

    private struct RoomGroup: Identifiable {
        var id: String
        var name: String
        var devices: [NeoDevice]
    }

    var body: some View {
        NeoScreen {
            if model.devices.isEmpty {
                if loaded {
                    EmptyNote(symbol: "square.grid.2x2", title: tr("Aucun appareil"), text: tr("Les appareils s'ajoutent depuis l'app web (Réseau)."))
                } else if !model.offline {
                    LoadingNote(text: tr("Lecture des appareils…"))
                }
            } else {
                let groups = grouped()
                if groups.isEmpty {
                    EmptyNote(symbol: "magnifyingglass", title: tr("Aucun appareil ne correspond"))
                }
                ForEach(groups) { group in
                    VStack(alignment: .leading, spacing: 8) {
                        Text(group.name)
                            .font(NeoStyle.display(.headline, weight: .semibold))
                            .foregroundStyle(NeoStyle.ink2)
                            .accessibilityAddTraits(.isHeader)
                        CardGrid {
                            ForEach(group.devices) { device in
                                NavigationLink(value: Route.device(device.id)) {
                                    DeviceRow(device: device)
                                }
                                .buttonStyle(PressableStyle())
                            }
                        }
                    }
                }
            }
        }
        .navigationTitle(tr("Appareils"))
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                NavigationLink(value: Route.addDevice) {
                    Image(systemName: "plus")
                }
                .accessibilityLabel(tr("Ajouter un appareil"))
            }
        }
        .searchable(text: $query, prompt: tr("Appareil, pièce, modèle"))
        .refreshable { await model.loadDevices(quiet: true) }
        .task {
            await model.loadDevices(quiet: !model.devices.isEmpty)
            loaded = true
        }
    }

    private func grouped() -> [RoomGroup] {
        let rooms = model.home?.rooms ?? []
        let q = query.trimmingCharacters(in: .whitespaces).lowercased()
        let names = Dictionary(rooms.map { ($0.id, $0.name) }, uniquingKeysWith: { a, _ in a })
        let filtered = model.devices.filter { d in
            q.isEmpty || "\(d.name) \(d.model ?? "") \(names[d.room] ?? d.room)".lowercased().contains(q)
        }
        var groups: [RoomGroup] = []
        for device in filtered {
            if let i = groups.firstIndex(where: { $0.id == device.room }) {
                groups[i].devices.append(device)
            } else {
                groups.append(RoomGroup(id: device.room, name: names[device.room] ?? device.room, devices: [device]))
            }
        }
        let order = rooms.map(\.id)
        return groups.sorted { (order.firstIndex(of: $0.id) ?? 999) < (order.firstIndex(of: $1.id) ?? 999) }
    }
}

/// Un appareil en une ligne.
struct DeviceRow: View {
    let device: NeoDevice

    var body: some View {
        CardRow(symbol: DeviceText.symbol(device.kind), tint: device.isDead ? NeoStyle.alert : NeoStyle.ink2, title: device.name, subtitle: subtitle) {
            VStack(alignment: .trailing, spacing: 4) {
                Pill(text: device.isDead ? tr("Ne répond pas") : (device.status == nil ? "—" : tr("En ligne")),
                     color: device.isDead ? NeoStyle.alert : (device.status == nil ? NeoStyle.ink3 : NeoStyle.moss))
                ForEach(device.batteries.filter { $0.value < DeviceText.batteryAlert }, id: \.label) { b in
                    Label("\(Int(b.value)) %", systemImage: "battery.25")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(NeoStyle.alert)
                }
            }
            Chevron()
        }
        .accessibilityElement(children: .combine)
    }

    private var subtitle: String {
        var parts = [device.summary]
        if let seen = device.lastSeen { parts.append(Fmt.ago(Fmt.date(ms: seen))) }
        return parts.filter { !$0.isEmpty }.joined(separator: " · ")
    }
}

// MARK: - Fiche d'un appareil

struct DeviceDetailView: View {
    @Environment(AppModel.self) private var model
    let deviceId: String
    @State private var key: String?
    @State private var range: HistoryRange = .h24
    @State private var points: [ChartPoint] = []
    @State private var confirmPower = false
    @State private var confirmText = ""
    @State private var showAll = false

    init(deviceId: String) {
        self.deviceId = deviceId
    }

    var body: some View {
        let device = model.device(deviceId)
        NeoScreen {
            if let device {
                header(device)
                if device.isHeater {
                    HeaterControlCard(device: device, controlEnabled: model.home?.control?.enabled != false, showsLink: false) {
                        await model.loadDevices(quiet: true)
                    }
                } else if device.isLight {
                    LightCard(device: device, controlEnabled: model.home?.control?.enabled != false, showsLink: false) {
                        await model.loadDevices(quiet: true)
                    }
                } else if device.isCamera {
                    CameraCard(device: device, showsLink: false)
                } else if device.isGate {
                    GateCard(device: device, controlEnabled: model.home?.control?.enabled != false)
                } else if device.isCover {
                    CoverCard(device: device, controlEnabled: model.home?.control?.enabled != false) {
                        await model.loadDevices(quiet: true)
                    }
                    CoverMovesCard(deviceId: device.id)
                } else if device.kind == "boiler" {
                    BoilerLiveCard(device: device)
                } else if device.controls?.power == true {
                    powerCard(device)
                }
                historyCard(device)
                entities(device)
                infos(device)
                if model.isAdmin {
                    NavigationLink(value: Route.deviceAdvanced(device.id)) {
                        CardRow(symbol: "wrench.and.screwdriver", tint: NeoStyle.ink2, title: tr("Avancé"),
                                subtitle: tr("Tous les paramètres lus sur l'appareil")) {
                            Chevron()
                        }
                    }
                    .buttonStyle(PressableStyle())
                    .accessibilityHint(tr("Pour aller plus loin : identité, liaison radio, valeurs brutes"))
                }
            } else if !model.offline {
                LoadingNote()
            }
        }
        .navigationTitle(device?.name ?? tr("Appareil"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await model.loadDevices(quiet: true)
            await loadHistory()
        }
        .task(id: deviceId) {
            if model.device(deviceId) == nil {
                await model.loadDevices()
            } else if model.devicesAreStale {
                await model.loadDevices(quiet: true)
            }
            if key == nil { key = defaultKey(model.device(deviceId)) }
        }
        .task(id: HistoryKey(key: key, range: range)) {
            await loadHistory()
        }
        .confirmationDialog(confirmText, isPresented: $confirmPower, titleVisibility: .visible) {
            Button(tr("Confirmer la coupure"), role: .destructive) {
                Task { @MainActor in await power(false, confirm: true) }
            }
            Button(tr("Annuler"), role: .cancel) {}
        }
    }

    private struct HistoryKey: Equatable {
        var key: String?
        var range: HistoryRange
    }

    // MARK: En-tête

    private func header(_ device: NeoDevice) -> some View {
        HStack(alignment: .top, spacing: 14) {
            if device.isCover {
                ShutterTile(state: CoverState(device), dead: device.isDead, size: 52)
            } else {
                Image(systemName: DeviceText.symbol(device.kind))
                    .font(.title2)
                    .foregroundStyle(device.isDead ? NeoStyle.alert : NeoStyle.ember)
                    .frame(width: 52, height: 52)
                    .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(NeoStyle.panel2))
                    .accessibilityHidden(true)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text(DeviceText.kind(device.kind) + (device.model.map { " · \($0)" } ?? ""))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                HStack(spacing: 6) {
                    Pill(text: device.statusLabel, color: device.isDead ? NeoStyle.alert : (device.status == nil ? NeoStyle.ink3 : NeoStyle.moss))
                    ForEach(device.batteries, id: \.label) { b in
                        Pill(text: "\(b.label == tr("Batterie") ? tr("Pile") : tr("Capteur")) \(Int(b.value)) %",
                             color: b.value < DeviceText.batteryAlert ? NeoStyle.alert : NeoStyle.ink2)
                    }
                    if device.flag("sensorConnected") == false {
                        Pill(text: tr("Capteur non connecté"), color: NeoStyle.amber)
                    }
                }
                if let seen = device.lastSeen {
                    Text(tr("Dernier message \(Fmt.ago(Fmt.date(ms: seen)))"))
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 4)
        .accessibilityElement(children: .combine)
    }

    // MARK: Marche / arrêt

    private func powerCard(_ device: NeoDevice) -> some View {
        // Ce qu'on vient de demander s'affiche tout de suite, avant la confirmation de l'appareil.
        let on = model.shownPower(device.id, actual: device.flag("on"))
        return HStack(spacing: 14) {
            Image(systemName: "power")
                .font(.title2.weight(.bold))
                .foregroundStyle(on == true ? NeoStyle.moss : NeoStyle.ink3)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(on == true ? tr("Allumée") : on == false ? tr("Coupée") : tr("État inconnu"))
                    .font(NeoStyle.display(.title3))
                    .foregroundStyle(NeoStyle.ink)
                if let w = device.number("powerW") {
                    Text(tr("\(Fmt.watts(w)) en ce moment"))
                        .font(.subheadline)
                        .foregroundStyle(NeoStyle.ink2)
                }
            }
            Spacer()
            Toggle(tr("Marche / arrêt"), isOn: Binding(get: { on == true }, set: { value in
                Task { @MainActor in await power(value, confirm: false) }
            }))
            .labelsHidden()
            .tint(NeoStyle.moss)
            .disabled(device.isDead)
        }
        .neoCard()
    }

    private func power(_ value: Bool, confirm: Bool) async {
        guard let device = model.device(deviceId) else { return }
        Haptics.tap()
        // Appareil critique (la chaudière) : le serveur demande une confirmation.
        if case .needsConfirm(let message) = await model.switchPower(device: device.id, on: value, confirm: confirm) {
            confirmText = message
            confirmPower = true
        }
    }

    // MARK: Historique

    private func chartable(_ device: NeoDevice) -> [DeviceEntity] {
        (device.entities ?? []).filter { e in
            e.enabled != false && (e.type == "number" || e.type == "boolean") && e.category != "config" && e.key != "charging"
        }
    }

    private func defaultKey(_ device: NeoDevice?) -> String? {
        guard let device else { return nil }
        let list = chartable(device)
        return list.first(where: { $0.key == "temperature" })?.key ?? list.first(where: { $0.key == "powerW" })?.key ?? list.first?.key
    }

    private func loadHistory() async {
        guard let key else { return }
        let id = deviceId
        let r = range
        if let list = await model.load(quiet: true, { try await model.api.deviceHistory(id, key: key, range: r) }) {
            points = list
        }
    }

    @ViewBuilder
    private func historyCard(_ device: NeoDevice) -> some View {
        let list = chartable(device)
        if !list.isEmpty {
            let entity = list.first(where: { $0.key == key })
            VStack(alignment: .leading, spacing: 12) {
                SectionTitle(tr("Historique"))
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 6) {
                        ForEach(list) { e in
                            Button(e.label) {
                                Haptics.tap()
                                key = e.key
                            }
                            .buttonStyle(NeoChipStyle(selected: key == e.key, tint: NeoStyle.ember))
                            .fixedSize()
                        }
                    }
                }
                Picker(tr("Période"), selection: $range) {
                    ForEach(HistoryRange.allCases) { r in
                        Text(r.label).tag(r)
                    }
                }
                .pickerStyle(.segmented)
                if points.isEmpty {
                    Text(tr("Pas encore d'historique pour cette valeur."))
                        .font(.subheadline)
                        .foregroundStyle(NeoStyle.ink2)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 30)
                } else {
                    ValueLineChart(points: points, unit: entity?.unit ?? "",
                                   color: key == "powerW" ? NeoStyle.ember : (key == "battery" ? NeoStyle.moss : NeoStyle.glacier),
                                   step: entity?.type == "boolean", withDay: range == .d7)
                }
            }
            .neoCard()
        }
    }

    // MARK: Valeurs

    @ViewBuilder
    private func entities(_ device: NeoDevice) -> some View {
        let all = (device.entities ?? []).filter { $0.enabled != false && (showAll || $0.category != "config") }
        if !all.isEmpty {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    SectionTitle(tr("Ce que dit l'appareil"))
                    Button(showAll ? tr("Moins") : tr("Tout voir")) { showAll.toggle() }
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(NeoStyle.ember)
                }
                ForEach(categories(all), id: \.self) { category in
                    VStack(alignment: .leading, spacing: 0) {
                        Text(DeviceText.category(category))
                            .font(.caption.weight(.bold))
                            .foregroundStyle(NeoStyle.ink3)
                            .padding(.bottom, 6)
                        ForEach(all.filter { ($0.category ?? "") == category }) { e in
                            HStack(alignment: .firstTextBaseline) {
                                Text(e.label)
                                    .font(.subheadline)
                                    .foregroundStyle(NeoStyle.ink2)
                                Spacer(minLength: 8)
                                VStack(alignment: .trailing, spacing: 1) {
                                    Text(e.valueText)
                                        .font(.subheadline.weight(.semibold))
                                        .foregroundStyle(NeoStyle.ink)
                                    if let t = e.time {
                                        Text(Fmt.ago(Fmt.date(ms: t)))
                                            .font(.caption2)
                                            .foregroundStyle(NeoStyle.ink3)
                                    }
                                }
                            }
                            .padding(.vertical, 6)
                            .accessibilityElement(children: .combine)
                            Divider().overlay(NeoStyle.line)
                        }
                    }
                }
            }
            .neoCard()
        }
    }

    private func categories(_ list: [DeviceEntity]) -> [String] {
        let order = ["primary", "control", "sensor", "diagnostic", "config"]
        var seen: [String] = []
        for e in list where !seen.contains(e.category ?? "") { seen.append(e.category ?? "") }
        return seen.sorted { (order.firstIndex(of: $0) ?? 9) < (order.firstIndex(of: $1) ?? 9) }
    }

    // MARK: Infos et actions

    private func infos(_ device: NeoDevice) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(tr("Infos"))
            infoRow(tr("Protocole"), DeviceText.protocolName(device.integration))
            if let node = device.nodeId { infoRow(tr("Nœud"), "n° \(Int(node))") }
            infoRow(tr("Dernier message"), Fmt.ago(device.lastSeen.map { Fmt.date(ms: $0) }))
            if let b = device.number("battery") { infoRow(tr("Pile"), "\(Int(b)) %") }
            if let label = device.profile?.label { infoRow(tr("Profil"), label) }
            ForEach(device.profile?.notes ?? [], id: \.self) { note in
                Label(note, systemImage: "info.circle")
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                if model.isAdmin, device.isZwaveNode, let node = device.nodeId {
                    Button {
                        Task { @MainActor in await ping(Int(node)) }
                    } label: {
                        Label(tr("Vérifier"), systemImage: "dot.radiowaves.left.and.right")
                    }
                    .buttonStyle(NeoChipStyle(selected: false))
                    .accessibilityHint(tr("Envoie un ping radio à l'appareil"))
                }
                Button {
                    Task { @MainActor in await reread(device) }
                } label: {
                    Label(tr("Relire"), systemImage: "arrow.clockwise")
                }
                .buttonStyle(NeoChipStyle(selected: false))
                .accessibilityHint(tr("Redemande ses valeurs à l'appareil"))
            }
            .disabled(model.busy)
            if let url = model.webURL("#/appareils/\(device.id)") {
                Link(destination: url) {
                    Label(tr("Modifier sur le site"), systemImage: "safari")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(NeoStyle.ember)
            }
        }
        .neoCard()
    }

    private func infoRow(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title).foregroundStyle(NeoStyle.ink2)
            Spacer()
            Text(value).foregroundStyle(NeoStyle.ink).fontWeight(.semibold)
        }
        .font(.subheadline)
        .accessibilityElement(children: .combine)
    }

    private func ping(_ node: Int) async {
        model.busy = true
        do {
            let result = try await model.api.ping(node: node)
            model.busy = false
            if result.alive == false {
                model.show(tr("Pas de réponse au ping"), isError: true)
                Haptics.error()
            } else {
                model.show(tr("L'appareil répond"), isError: false)
                Haptics.success()
            }
        } catch {
            model.busy = false
            model.report(error)
        }
    }

    private func reread(_ device: NeoDevice) async {
        await HeaterControlCard.reread(device, model: model)
        await model.loadDevices(quiet: true)
    }
}

// MARK: - Réglage direct d'une tête ou d'un thermostat

/// Température mesurée, consigne −/+ (envoyée après une pause), modes, relecture.
struct HeaterControlCard: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    let controlEnabled: Bool
    let showsLink: Bool
    let onChanged: () async -> Void
    @State private var pending: Double?
    @State private var sent: Double?
    @State private var sentMode: String?
    @State private var sendTask: Task<Void, Never>?

    init(device: NeoDevice, controlEnabled: Bool, showsLink: Bool = true, onChanged: @escaping () async -> Void) {
        self.device = device
        self.controlEnabled = controlEnabled
        self.showsLink = showsLink
        self.onChanged = onChanged
    }

    private var shownSetpoint: Double? { pending ?? sent ?? device.number("setpoint") }
    private var shownMode: String? { sentMode ?? device.currentMode }

    var body: some View {
        let t = device.number("temperature")
        let valve = device.number("valvePosition") ?? 0
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .firstTextBaseline) {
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
                    Text(tr("Réglage de la tête"))
                        .font(NeoStyle.display(.headline))
                        .foregroundStyle(NeoStyle.ink)
                }
                Spacer()
                ForEach(device.batteries, id: \.label) { b in
                    Label("\(Int(b.value)) %", systemImage: b.value < DeviceText.batteryAlert ? "battery.25" : "battery.75")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(b.value < DeviceText.batteryAlert ? NeoStyle.alert : NeoStyle.ink2)
                        .accessibilityLabel("\(b.label) \(Int(b.value)) %")
                }
            }

            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(tr("MESURÉ"))
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(NeoStyle.ink3)
                    Text(Fmt.temperature(t))
                        .font(NeoStyle.display(.title2))
                        .foregroundStyle(t == nil ? NeoStyle.ink3 : NeoStyle.thermal(t))
                    if valve > 5 {
                        Label(tr("ouverte à \(Int(valve)) %"), systemImage: "flame.fill")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(NeoStyle.ember)
                    }
                }
                .accessibilityElement(children: .combine)
                Spacer(minLength: 8)
                if let control = device.controls?.setpoint, !device.isDead {
                    stepper(control)
                }
            }

            if let modes = device.controls?.modes, !modes.isEmpty, !device.isDead {
                HStack(spacing: 6) {
                    ForEach(modes, id: \.self) { mode in
                        Button(device.modeLabel(mode)) {
                            setMode(mode)
                        }
                        .buttonStyle(NeoChipStyle(selected: shownMode == mode, tint: NeoStyle.ember))
                        .disabled(model.busy)
                    }
                }
            }

            if device.isDead {
                Label(tr("Ne répond pas"), systemImage: "exclamationmark.octagon.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.alert)
            } else if !controlEnabled {
                Text(tr("Pilotage désactivé sur le serveur."))
                    .font(.footnote)
                    .foregroundStyle(NeoStyle.amber)
            }

            HStack {
                Text(tr("Mesuré \(Fmt.ago(device.temperatureAt))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                Spacer()
                Button {
                    Task { @MainActor in
                        await HeaterControlCard.reread(device, model: model)
                        await onChanged()
                    }
                } label: {
                    Label(tr("Relire"), systemImage: "arrow.clockwise")
                        .font(.caption.weight(.bold))
                }
                .foregroundStyle(NeoStyle.ember)
                .disabled(model.busy)
                .accessibilityHint(tr("Redemande ses valeurs à la tête"))
            }
        }
        .neoCard()
    }

    private func stepper(_ control: SetpointControl) -> some View {
        HStack(spacing: 8) {
            roundButton("minus", label: tr("Baisser la consigne de \(device.name)")) { step(-1, control) }
            VStack(spacing: 0) {
                Text(shownSetpoint.map { Fmt.temperature($0, compact: true) } ?? "–")
                    .font(NeoStyle.display(.title2))
                    .foregroundStyle(NeoStyle.ink)
                    .contentTransition(.numericText())
                Text(pending != nil ? tr("envoi…") : tr("consigne"))
                    .font(.caption2)
                    .foregroundStyle(NeoStyle.ink3)
            }
            .frame(minWidth: 76)
            .accessibilityElement(children: .combine)
            roundButton("plus", label: tr("Monter la consigne de \(device.name)")) { step(1, control) }
        }
    }

    private func roundButton(_ symbol: String, label: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.headline.weight(.bold))
                .frame(width: 44, height: 44)
                .foregroundStyle(NeoStyle.ink)
                .background(Circle().fill(NeoStyle.panel2))
                .overlay(Circle().stroke(NeoStyle.line2, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .disabled(model.busy || shownSetpoint == nil)
        .accessibilityLabel(label)
    }

    private func step(_ direction: Double, _ control: SetpointControl) {
        guard let base = shownSetpoint else { return }
        Haptics.tap()
        let value = DeviceRules.stepped(base, direction: direction, control: control)
        withAnimation(.snappy) { pending = value }
        sendTask?.cancel()
        let id = device.id
        let name = device.name
        sendTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 1_100_000_000)
            if Task.isCancelled { return }
            let ok = await model.act(tr("\(name) : consigne \(Fmt.temperature(value, compact: true)) envoyée")) {
                try await model.api.command(device: id, DeviceCommand(action: "setpoint", value: .number(value), confirm: nil))
            }
            if ok { sent = value }
            pending = nil
            if ok { await onChanged() }
        }
    }

    private func setMode(_ mode: String) {
        Haptics.tap()
        let id = device.id
        let label = "\(device.name) : \(device.modeLabel(mode))"
        Task { @MainActor in
            let ok = await model.act(label) {
                try await model.api.command(device: id, DeviceCommand(action: "mode", value: .string(mode), confirm: nil))
            }
            if ok {
                sentMode = mode
                await onChanged()
            }
        }
    }

    /// « Relire » : la tête renvoie ses valeurs (le serveur limite à une fois par minute).
    @MainActor static func reread(_ device: NeoDevice, model: AppModel) async {
        model.busy = true
        do {
            let result = try await model.api.refreshDevice(device.id)
            model.busy = false
            let fresh = !(result.refreshed ?? []).isEmpty
            model.show(fresh ? tr("Valeurs relues à l'instant") : (result.skipped ?? tr("Rien de nouveau")), isError: false)
            Haptics.success()
        } catch {
            model.busy = false
            model.report(error)
        }
    }
}

/// Pas de consigne d'un appareil (comme HeatControl.svelte).
enum DeviceRules {
    static func stepped(_ value: Double, direction: Double, control: SetpointControl) -> Double {
        let s = control.step > 0 ? control.step : 0.5
        let next = ((value + direction * s) / s).rounded() * s
        return Swift.min(control.max, Swift.max(control.min, next))
    }
}

/// 1.26 — « Manœuvres » d'un volet : combien de fois il est monté et descendu aujourd'hui et sur la semaine
/// (ou le mois), jour par jour, et ses dernières manœuvres. Compté d'après sa position, quel que soit celui
/// qui a donné l'ordre (télécommande, scénario, appli). Masquée si le serveur ne sait pas encore les compter.
struct CoverMovesCard: View {
    @Environment(AppModel.self) private var model
    let deviceId: String

    @State private var days = 7
    @State private var moves: CoverMoves?
    @State private var missing = false

    private static let up = Color(hex: 0xE8902C)
    private static let down = Color(hex: 0x3F8FE0)

    var body: some View {
        // Un conteneur qui existe toujours : `.task` sur un groupe vide ne partirait jamais.
        ZStack {
            Color.clear.frame(height: 0)
            if let m = moves, !missing {
                card(m)
            }
        }
        .task(id: days) { await load() }
    }

    private func card(_ m: CoverMoves) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                SectionTitle(tr("Manœuvres"))
                Spacer()
                Picker(tr("Période"), selection: $days) {
                    Text(tr("Semaine")).tag(7)
                    Text(tr("Mois")).tag(30)
                }
                .pickerStyle(.segmented)
                .frame(maxWidth: 180)
            }
            HStack(spacing: 10) {
                count(tr("Aujourd'hui"), m.today)
                count(days == 7 ? tr("Sur 7 jours") : tr("Sur 30 jours"), m.total)
            }
            if m.total.up + m.total.down > 0 {
                bars(m.days)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel(tr("\(m.total.up) montées et \(m.total.down) descentes sur la période"))
                VStack(alignment: .leading, spacing: 8) {
                    ForEach(m.recent.prefix(6)) { move in
                        HStack(spacing: 8) {
                            Image(systemName: move.up ? "arrow.up" : "arrow.down")
                                .font(.footnote.weight(.bold))
                                .foregroundStyle(move.up ? Self.up : Self.down)
                                .accessibilityHidden(true)
                            Text(move.text)
                                .font(.subheadline)
                                .foregroundStyle(NeoStyle.ink)
                            Spacer(minLength: 8)
                            Text(when(Fmt.date(ms: move.t)))
                                .font(.caption)
                                .foregroundStyle(NeoStyle.ink3)
                        }
                        .accessibilityElement(children: .combine)
                    }
                }
            } else {
                Text(tr("Aucune manœuvre relevée sur cette période. Le compte commence le jour où le volet a été ajouté à NeoHome."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
            }
        }
        .neoCard()
    }

    private func count(_ title: String, _ c: CoverMoves.Count) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title)
                .font(.caption)
                .foregroundStyle(NeoStyle.ink2)
            HStack(spacing: 14) {
                Label("\(c.up)", systemImage: "arrow.up").foregroundStyle(Self.up)
                Label("\(c.down)", systemImage: "arrow.down").foregroundStyle(Self.down)
            }
            .font(.title3.weight(.bold))
            .monospacedDigit()
            .labelStyle(TightLabel())
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(NeoStyle.panel2.opacity(0.7)))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tr("\(title) : \(c.up) montées, \(c.down) descentes"))
    }

    private func bars(_ list: [CoverMoves.Day]) -> some View {
        let peak = max(1, list.map { max($0.up, $0.down) }.max() ?? 1)
        return HStack(alignment: .bottom, spacing: list.count > 10 ? 2 : 6) {
            ForEach(list) { d in
                VStack(spacing: 4) {
                    HStack(alignment: .bottom, spacing: 2) {
                        bar(d.up, peak, Self.up)
                        bar(d.down, peak, Self.down)
                    }
                    .frame(height: 64, alignment: .bottom)
                    Text(list.count > 10 ? dayNumber(d.day) : DayLabel.short(d.day).components(separatedBy: " ").first ?? d.day)
                        .font(.system(size: list.count > 10 ? 8 : 10))
                        .foregroundStyle(NeoStyle.ink3)
                        .lineLimit(1)
                        .fixedSize()
                }
                .frame(maxWidth: .infinity)
            }
        }
    }

    private func bar(_ n: Int, _ peak: Int, _ color: Color) -> some View {
        RoundedRectangle(cornerRadius: 2, style: .continuous)
            .fill(color)
            .frame(width: 7, height: max(2, 64 * CGFloat(n) / CGFloat(peak)))
    }

    private func dayNumber(_ day: String) -> String {
        String(Int(day.suffix(2)) ?? 0)
    }

    private func when(_ date: Date) -> String {
        Calendar.current.isDateInToday(date) ? tr("aujourd'hui à \(Fmt.time(date))") : Fmt.shortDateTime(date)
    }

    private func load() async {
        do {
            moves = try await model.api.coverMoves(deviceId, days: days)
            missing = false
        } catch {
            // Serveur qui ne compte pas encore les manœuvres : pas de carte, sans message d'erreur.
            missing = moves == nil
        }
    }
}

/// Icône et texte serrés (« ↑ 3 »).
private struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) {
            configuration.icon.font(.footnote.weight(.bold))
            configuration.title
        }
    }
}

// MARK: 1.27 — Avancé : tous les paramètres d'un appareil

/// Une ligne de la page Avancé, telle que le serveur la compose (/api/devices/<id>/advanced).
struct AdvancedRow: Decodable, Equatable {
    var label: String
    var value: String
    /// Moment (ms) auquel la valeur se rapporte.
    var time: Double?
    /// Précision courte : d'où vient la valeur, ses droits…
    var detail: String?
    /// Valeur brute ou identifiant : en chasse fixe.
    var mono: Bool?

    /// « lu par Zigbee · il y a 9 min », ou nil s'il n'y a rien à ajouter.
    func extra(now: Date = Date()) -> String? {
        let when = time.map { Fmt.ago(Fmt.date(ms: $0), now: now) }
        let parts = [detail, when].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }
}

struct AdvancedSection: Decodable, Equatable, Identifiable {
    var id: String
    var title: String
    var note: String?
    /// Les libellés sont des noms bruts (clé d'une valeur…) : en chasse fixe eux aussi.
    var raw: Bool?
    var rows: [AdvancedRow]
}

struct AdvancedInfo: Decodable, Equatable {
    var device: String
    var name: String
    var at: Double
    var sections: [AdvancedSection]
    /// Le même contenu en texte, prêt à coller dans un message au support.
    var text: String?

    /// Mode démo et captures : une page plausible, sans serveur.
    static func demo(_ id: String) -> AdvancedInfo {
        let now = Date().timeIntervalSince1970 * 1000
        return AdvancedInfo(device: id, name: tr("Appareil de démonstration"), at: now, sections: [
            AdvancedSection(id: "identity", title: tr("Identité"), note: nil, raw: nil, rows: [
                AdvancedRow(label: tr("Identifiant"), value: id, time: nil, detail: nil, mono: true),
                AdvancedRow(label: tr("Fabricant"), value: "SONOFF", time: nil, detail: nil, mono: nil),
                AdvancedRow(label: tr("Modèle"), value: "SNZB-02D", time: nil, detail: nil, mono: nil),
            ]),
            AdvancedSection(id: "link", title: tr("Liaison"), note: tr("Comment l'appareil parle à NeoHome."), raw: nil, rows: [
                AdvancedRow(label: tr("Protocole"), value: "Zigbee", time: nil, detail: tr("réseau principal"), mono: nil),
                AdvancedRow(label: tr("Qualité du signal"), value: tr("152 sur 255"), time: now - 540_000, detail: nil, mono: nil),
            ]),
            AdvancedSection(id: "values", title: tr("Toutes les valeurs"), note: nil, raw: true, rows: [
                AdvancedRow(label: "temperature", value: "20.4", time: now - 540_000, detail: "zigbee", mono: true),
                AdvancedRow(label: "humidity", value: "48", time: now - 540_000, detail: "zigbee", mono: true),
                AdvancedRow(label: "battery", value: "100", time: now - 3_600_000, detail: "zigbee", mono: true),
            ]),
        ], text: tr("Appareil de démonstration (\(id))"))
    }
}

/// Lecture seule : tout ce que NeoHome sait lire sur un appareil, pour ceux qui veulent aller plus loin.
struct DeviceAdvancedView: View {
    @Environment(AppModel.self) private var model
    let deviceId: String
    @State private var info: AdvancedInfo?
    @State private var failed = false

    var body: some View {
        NeoScreen {
            if let info {
                Text(tr("Tout ce que NeoHome sait lire sur cet appareil. Rien ne se modifie ici."))
                    .font(.footnote)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                ForEach(info.sections) { section in
                    sectionCard(section)
                }
                if let text = info.text, !text.isEmpty {
                    Button {
                        UIPasteboard.general.string = text
                        Haptics.success()
                        model.show(tr("Copié"), isError: false)
                    } label: {
                        Label(tr("Copier pour le support"), systemImage: "doc.on.doc")
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                }
            } else if failed {
                Text(tr("Ces informations ne sont pas disponibles pour cet appareil."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            } else if !model.offline {
                LoadingNote()
            }
        }
        .navigationTitle(tr("Avancé"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable { await load() }
        .task(id: deviceId) { await load() }
    }

    private func load() async {
        if let fresh = await model.load(quiet: info != nil, { try await model.api.deviceAdvanced(deviceId) }) {
            info = fresh
            failed = false
        } else if info == nil {
            failed = true
        }
    }

    private func sectionCard(_ section: AdvancedSection) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            SectionTitle(section.title)
            if let note = section.note, !note.isEmpty {
                Text(note)
                    .font(.footnote)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(section.rows.enumerated()), id: \.offset) { index, row in
                    if index > 0 {
                        Divider().opacity(0.4)
                    }
                    rowView(row, raw: section.raw == true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .neoCard()
        }
    }

    private func rowView(_ row: AdvancedRow, raw: Bool) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(row.label)
                .font(raw ? .caption.monospaced() : .caption)
                .foregroundStyle(NeoStyle.ink2)
            Text(row.value)
                .font(row.mono == true ? .callout.monospaced() : .callout)
                .foregroundStyle(NeoStyle.ink)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            if let extra = row.extra() {
                Text(extra)
                    .font(.caption2)
                    .foregroundStyle(NeoStyle.ink3)
            }
        }
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
