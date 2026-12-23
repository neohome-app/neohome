import SwiftUI

/// Une pièce : température en grand, puis de haut en bas les actionneurs (prises, autres
/// appareils), le chauffage (sonde de la pièce et radiateurs), la consigne et son planning,
/// et l'historique. Un bloc sans rien à montrer n'apparaît pas.
struct RoomDetailView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var sizeClass
    let roomId: String
    @ScaledMetric(relativeTo: .largeTitle) private var bigSize: CGFloat = 72
    @ScaledMetric(relativeTo: .largeTitle) private var setpointSize: CGFloat = 44
    @State private var detail: RoomDetail?
    @State private var range: HistoryRange = .h24
    @State private var sensor: SensorConfig?
    /// Réglages de la sonde (choix du thermomètre, correction, fenêtre ouverte), derrière la roue dentée.
    @State private var sensorSettingsOpen = false
    /// Consigne en cours de réglage avec −/+ (envoyée après une petite pause).
    @State private var pending: Double?
    @State private var sendTask: Task<Void, Never>?
    /// L'historique est replié à l'ouverture : la page reste courte, la courbe est à un geste.
    @State private var historyOpen = DemoMode.flag("-openHistory")
    /// 1.23 — l'appareil dont on a ouvert le réglage complet (toucher sa tuile).
    /// Démo : « -openRoomDevice plug-salon » ouvre directement l'écran de cet appareil (captures de contrôle).
    @State private var opened: OpenedDevice? = DemoMode.value(after: "-openRoomDevice").map { OpenedDevice(id: $0) }

    init(roomId: String) {
        self.roomId = roomId
        // En revenant dans une pièce, ses appareils et sa courbe sont là tout de suite.
        let savedDetail: RoomDetail? = ScreenMemo.get("room-\(roomId)-\(HistoryRange.h24.rawValue)")
        let savedSensor: SensorConfig? = ScreenMemo.get("sensor-\(roomId)")
        _detail = State(initialValue: savedDetail)
        _sensor = State(initialValue: savedSensor)
    }

    var body: some View {
        let summary = model.room(roomId) ?? detail?.room
        let view = model.heatingView(roomId)
        let heated = (summary?.heaters ?? 1) > 0
        let devices = detail?.devices ?? []
        // La sonde de la pièce a sa carte dans « Chauffage » : pas une deuxième fois dans la liste.
        let refId: String? = heated ? sensor?.settings.referenceSensor?.deviceId : nil
        let heaters = devices.filter { $0.isHeater }
        let plugs = devices.filter { $0.isPlug }
        let gates = devices.filter { $0.isGate }
        // Avec une porte, les boutons sans fil de la pièce sont sa télécommande : dans sa carte.
        let remotes = gates.isEmpty ? [] : devices.filter { $0.kind == "button" }
        let remoteIds = Set(remotes.map(\.id))
        // Lumières réglables, capteurs et caméras ont leur carte ; le reste garde une ligne.
        let lights = devices.filter { $0.isLight }
        let cameras = devices.filter { $0.isCamera }
        let sensors = devices.filter { $0.isSensor && $0.id != refId }
        // 1.21 : la chaudière Viessmann a sa carte en direct, comme sur le web.
        let boilers = devices.filter { $0.kind == "boiler" }
        let others = devices.filter { !$0.isHeater && !$0.isPlug && !$0.isLight && !$0.isCamera && !$0.isSensor && !$0.isGate && $0.kind != "boiler" && !remoteIds.contains($0.id) && $0.id != refId }
        let hasActuators = !boilers.isEmpty || !plugs.isEmpty || !gates.isEmpty || !lights.isEmpty || !cameras.isEmpty || !sensors.isEmpty || !others.isEmpty
        // Tablette : la pièce et son chauffage à gauche, ses prises et appareils à droite.
        let split = sizeClass == .regular && hasActuators
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if model.offline {
                    OfflineBanner(lastUpdate: model.lastUpdate)
                }
                if split {
                    HStack(alignment: .top, spacing: 18) {
                        VStack(alignment: .leading, spacing: 18) {
                            header(summary)
                            if heated && (!heaters.isEmpty || sensor != nil) {
                                heatingSection(view, heaters: heaters)
                            }
                            if heated {
                                planCard(view, summary: summary)
                            }
                            if detail == nil || detail?.history != nil {
                                historyCard
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .topLeading)
                        actuatorsSection(boilers: boilers, plugs: plugs, gates: gates, remotes: remotes, lights: lights, cameras: cameras, sensors: sensors, others: others)
                            .frame(maxWidth: .infinity, alignment: .topLeading)
                    }
                } else {
                    header(summary)
                    if hasActuators {
                        actuatorsSection(boilers: boilers, plugs: plugs, gates: gates, remotes: remotes, lights: lights, cameras: cameras, sensors: sensors, others: others)
                    }
                    if heated && (!heaters.isEmpty || sensor != nil) {
                        heatingSection(view, heaters: heaters)
                    }
                    if heated {
                        planCard(view, summary: summary)
                    }
                    if detail == nil || detail?.history != nil {
                        historyCard
                    }
                }
            }
            // Sans rien à mettre à côté, la page garde une colonne lisible au lieu de s'étirer.
            .frame(maxWidth: split ? .infinity : 760)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 16)
            .padding(.bottom, 24)
        }
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(summary?.name ?? view?.name ?? tr("Pièce"))
        .navigationBarTitleDisplayMode(.inline)
        .refreshable {
            await model.loadRoom(roomId)
            await loadDetail(quiet: true)
            await loadSensor()
            await model.refresh()
        }
        .task(id: roomId) {
            await model.loadRoom(roomId)
            await loadSensor()
        }
        .task(id: range) {
            await loadDetail(quiet: detail != nil)
        }
        // Un volet de la pièce bouge : relu souvent, sa vignette suit sa vraie position.
        .task(id: coversMoving) {
            guard coversMoving else { return }
            for _ in 0..<80 {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if Task.isCancelled { return }
                await loadDetail(quiet: true)
            }
        }
        // Suit le rafraîchissement de l'app (toutes les 15 s) : prises et sonde quasi en direct.
        .onChange(of: model.lastUpdate) {
            Task { @MainActor in await reloadLive() }
        }
        .sheet(isPresented: $sensorSettingsOpen) {
            sensorSettingsSheet
        }
        // 1.26 — toucher un appareil ouvre son écran (comme une pièce), plus une feuille par-dessus la page.
        .navigationDestination(item: $opened) { item in
            openedScreen(item.id, remotes: remotesFor(devices))
        }
    }

    private var coversMoving: Bool {
        (detail?.devices ?? []).contains { $0.isCover && CoverState($0).motion != .still }
    }

    private func remotesFor(_ devices: [NeoDevice]) -> [NeoDevice] {
        devices.contains(where: { $0.isGate }) ? devices.filter { $0.kind == "button" } : []
    }

    /// L'écran d'un appareil de la pièce : son réglage complet, puis l'accès à son historique et ses détails.
    @ViewBuilder
    private func openedScreen(_ id: String, remotes: [NeoDevice]) -> some View {
        let enabled = model.home?.control?.enabled != false
        let device = detail?.devices.first(where: { $0.id == id }) ?? model.device(id)
        if let device, device.isHeater || device.isLight || device.isPlug || device.isGate || device.isCover || device.isSensor || device.kind == "boiler" {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if device.isHeater {
                        HeaterControlCard(device: device, controlEnabled: enabled) { await loadDetail(quiet: true) }
                    } else if device.isLight {
                        LightCard(device: device, controlEnabled: enabled) { await loadDetail(quiet: true) }
                    } else if device.isPlug {
                        PlugCard(device: device, controlEnabled: enabled) { await loadDetail(quiet: true) }
                    } else if device.isGate {
                        GateCard(device: device, controlEnabled: enabled, remotes: remotes)
                    } else if device.isCover {
                        CoverCard(device: device, controlEnabled: enabled) { await loadDetail(quiet: true) }
                    } else if device.isSensor {
                        SensorCard(device: device)
                    } else {
                        BoilerLiveCard(device: device, onChanged: { await loadDetail(quiet: true) })
                    }
                    NavigationLink(value: Route.device(device.id)) {
                        HStack(spacing: 12) {
                            Image(systemName: "chart.xyaxis.line")
                                .foregroundStyle(NeoStyle.ember)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(tr("Voir plus"))
                                    .font(.body.weight(.semibold))
                                    .foregroundStyle(NeoStyle.ink)
                                Text(device.isCover ? tr("Manœuvres, historique et détails") : tr("Historique et détails"))
                                    .font(.caption)
                                    .foregroundStyle(NeoStyle.ink3)
                            }
                            Spacer()
                            Image(systemName: "chevron.right")
                                .font(.footnote.weight(.bold))
                                .foregroundStyle(NeoStyle.ink3)
                                .accessibilityHidden(true)
                        }
                        .neoCard()
                    }
                    .buttonStyle(PressableStyle())
                }
                .frame(maxWidth: 760)
                .frame(maxWidth: .infinity)
                .padding(16)
            }
            .background(AuroraBackground().ignoresSafeArea())
            .refreshable { await loadDetail(quiet: true) }
            .navigationTitle(device.name)
            .navigationBarTitleDisplayMode(.inline)
        } else {
            DeviceDetailView(deviceId: id)
        }
    }

    // MARK: Lecture

    private func loadDetail(quiet: Bool) async {
        let id = roomId
        let r = range
        if let fresh = await model.load(quiet: quiet, { try await model.api.roomDetail(id, range: r) }) {
            detail = fresh
            ScreenMemo.set("room-\(id)-\(r.rawValue)", fresh)
        }
    }

    private func loadSensor() async {
        let id = roomId
        // Pas de planning ou pas le droit : la carte reste cachée, sans message.
        sensor = await model.load(quiet: true, { try await model.api.sensorConfig(room: id) })
        ScreenMemo.set("sensor-\(id)", sensor)
        await loadReferenceDeviceIfNeeded()
    }

    /// Relecture discrète à chaque rafraîchissement de l'app : appareils de la pièce, chauffage.
    private func reloadLive() async {
        await loadDetail(quiet: true)
        await model.loadRoom(roomId)
        await loadReferenceDeviceIfNeeded()
    }

    /// La sonde peut être dans une autre pièce : on la lit alors dans la liste des appareils.
    private func loadReferenceDeviceIfNeeded() async {
        guard let id = sensor?.settings.referenceSensor?.deviceId else { return }
        if detail?.devices.contains(where: { $0.id == id }) == true { return }
        await model.loadDevices(quiet: true)
    }

    private func referenceDevice(_ id: String) -> NeoDevice? {
        detail?.devices.first(where: { $0.id == id }) ?? model.device(id)
    }

    // MARK: En-tête

    private func header(_ room: RoomSummary?) -> some View {
        let t = room?.temperature
        // 1.23 : l'objet 3D de la pièce, son état, et sa température s'il y a un thermomètre (sinon rien, pas de « – »).
        // 1.26 : tout sur une ligne seulement si rien n'est coupé ; sinon l'objet et la température en haut,
        // le nom et les infos dessous (avant : « … », « 5 » et « Mes… » sur un iPhone de taille courante).
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: 16) {
                headerArt(room)
                headerInfo(room, showCount: t == nil, fixed: true)
                Spacer(minLength: 8)
                if let t {
                    headerTemperature(t)
                        .fixedSize()
                }
            }
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 16) {
                    headerArt(room)
                    Spacer(minLength: 8)
                    if let t {
                        headerTemperature(t)
                    }
                }
                headerInfo(room, showCount: t == nil, fixed: false)
            }
        }
        .neoCard()
        .accessibilityElement(children: .combine)
        .padding(.top, 8)
    }

    private func headerArt(_ room: RoomSummary?) -> some View {
        ArtTile(image: DeviceArt.room(room?.name ?? "", icon: room?.icon), state: room?.heating == true ? .heat : .off, size: 68)
    }

    private func headerTemperature(_ t: Double) -> some View {
        Text(Fmt.temperature(t))
            .font(.system(size: bigSize * 0.7, weight: .bold, design: .rounded))
            .foregroundStyle(NeoStyle.thermal(t))
            .lineLimit(1)
            .minimumScaleFactor(0.6)
    }

    /// Nom, badges et fraîcheur de la mesure. `fixed` : taille idéale, pour que ViewThatFits voie un débordement.
    @ViewBuilder
    private func headerInfo(_ room: RoomSummary?, showCount: Bool, fixed: Bool) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(room?.name ?? tr("Pièce"))
                .font(NeoStyle.display(.title2))
                .foregroundStyle(NeoStyle.ink)
                .modifier(BadgeFit(fixed: fixed))
            if fixed {
                HStack(spacing: 10) { headerBadges(room, showCount: showCount, fixed: true) }
                    .font(.subheadline.weight(.semibold))
            } else {
                // Côte à côte s'il y a la place, sinon l'un sous l'autre : jamais un mot coupé en deux.
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { headerBadges(room, showCount: showCount, fixed: true) }
                    VStack(alignment: .leading, spacing: 2) { headerBadges(room, showCount: showCount, fixed: false) }
                }
                .font(.subheadline.weight(.semibold))
            }
            if let at = room?.temperatureAt {
                Text(tr("Mesuré \(Fmt.ago(Fmt.date(ms: at)))"))
                    .font(.caption)
                    .foregroundStyle(room?.stale == true ? NeoStyle.amber : NeoStyle.ink3)
                    .modifier(BadgeFit(fixed: fixed))
            }
        }
    }

    /// Badges de l'en-tête : `fixed` pour la version côte à côte (ViewThatFits voit alors s'ils débordent),
    /// sinon ils peuvent rapetisser un peu, sans jamais couper un mot en deux.
    @ViewBuilder
    private func headerBadges(_ room: RoomSummary?, showCount: Bool, fixed: Bool) -> some View {
        if room?.heating == true {
            Label(tr("chauffe"), systemImage: "flame.fill")
                .foregroundStyle(NeoStyle.ember)
                .modifier(BadgeFit(fixed: fixed))
        }
        if let h = room?.humidity {
            // L'icône dit déjà « humidité » : « 48 % » tient partout, « 48 % d'humidité » se coupait.
            Label(Fmt.percent(h), systemImage: "humidity.fill")
                .foregroundStyle(NeoStyle.ink2)
                .modifier(BadgeFit(fixed: fixed))
                .accessibilityLabel(tr("\(Fmt.percent(h)) d'humidité"))
        }
        if let n = room?.devices, showCount {
            Text(n > 1 ? tr("\(Int(n)) appareils") : tr("\(Int(n)) appareil"))
                .foregroundStyle(NeoStyle.ink2)
                .modifier(BadgeFit(fixed: fixed))
        }
    }

    // MARK: Consigne et réglages

    @ViewBuilder
    private func planCard(_ view: RoomHeatingView?, summary: RoomSummary?) -> some View {
        let target = view?.target
        let temps = model.heating?.temps
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .firstTextBaseline) {
                Text(tr("Consigne"))
                    .font(NeoStyle.display(.headline))
                    .foregroundStyle(NeoStyle.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if let target {
                    Text(HeatingText.source(target))
                        .font(.caption.weight(.bold))
                        .foregroundStyle(sourceColor(target))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 4)
                        .background(Capsule().fill(sourceColor(target).opacity(0.18)))
                }
            }

            // −  consigne en grand  +
            HStack(spacing: 12) {
                stepButton(delta: -0.5, view: view, summary: summary)
                setpointLabel(view, summary: summary)
                stepButton(delta: 0.5, view: view, summary: summary)
            }

            if let target {
                Text(HeatingText.summary(target))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink2)
                    .frame(maxWidth: .infinity)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            } else if view != nil {
                Text(tr("Pas de planning : consigne fixe."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .frame(maxWidth: .infinity)
                    .multilineTextAlignment(.center)
            } else {
                ProgressView()
                    .tint(NeoStyle.ember)
                    .frame(maxWidth: .infinity)
            }

            // Préréglages, jusqu'au prochain créneau du programme.
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                ForEach(Preset.allCases) { preset in
                    Button {
                        Haptics.tap()
                        sendTask?.cancel()
                        pending = nil
                        Task { @MainActor in await model.applyPreset(room: roomId, preset) }
                    } label: {
                        VStack(spacing: 2) {
                            Label(preset.label, systemImage: preset.symbol)
                            if let temps {
                                Text(Fmt.temperature(temps.value(preset), compact: true))
                                    .font(.caption)
                                    .opacity(0.8)
                            }
                        }
                    }
                    .buttonStyle(NeoChipStyle(selected: isActive(preset, view: view), tint: NeoStyle.presetColor(preset)))
                    .disabled(model.busy)
                    .accessibilityLabel(presetLabel(preset, temps: temps))
                }
            }

            if view?.override != nil {
                Button {
                    sendTask?.cancel()
                    pending = nil
                    Task { @MainActor in await model.backToProgram(room: roomId) }
                } label: {
                    Label(tr("Revenir au programme"), systemImage: "arrow.uturn.backward")
                }
                .buttonStyle(NeoChipStyle(selected: false))
                .disabled(model.busy)
                if let until = view?.override?.until {
                    Text(tr("Réglage temporaire \(Fmt.until(Fmt.date(ms: until)))."))
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink2)
                }
            }

            programPicker(view)

            if let error = view?.lastError, !error.isEmpty {
                Label(tr("Dernier envoi : \(error)"), systemImage: "exclamationmark.triangle.fill")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(NeoStyle.amber)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .neoCard()
    }

    /// La consigne en grand entre − et + (pendant le réglage : la valeur qui va partir).
    private func setpointLabel(_ view: RoomHeatingView?, summary: RoomSummary?) -> some View {
        let target = view?.target
        let current = shownSetpoint(target, summary: summary)
        let asked = model.pendingPresets[roomId]
        let frost = pending == nil && (asked.map { $0 == .frost } ?? (target?.frost == true))
        let text = frost ? tr("Hors-gel") : Fmt.temperature(current, compact: true)
        let caption: String
        if pending != nil {
            caption = tr("envoi dans un instant…")
        } else if asked != nil {
            caption = tr("jusqu'au prochain créneau")
        } else if target?.source == "override" {
            caption = tr("jusqu'au prochain créneau")
        } else {
            caption = tr("consigne")
        }
        return VStack(spacing: 2) {
            Text(text)
                .font(.system(size: frost ? setpointSize * 0.6 : setpointSize, weight: .bold, design: .rounded))
                .foregroundStyle(frost ? NeoStyle.glacier : NeoStyle.thermal(current))
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .contentTransition(.numericText())
            Text(caption)
                .font(.caption2)
                .foregroundStyle(NeoStyle.ink3)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .accessibilityElement(children: .combine)
        .accessibilityLabel(tr("Consigne \(text)"))
    }

    private func shownSetpoint(_ target: HeatingTarget?, summary: RoomSummary?) -> Double? {
        if let pending { return pending }
        if let asked = model.pendingPresets[roomId] {
            if asked == .frost { return nil }
            if let temps = model.heating?.temps { return temps.value(asked) }
        }
        if let target { return target.frost ? nil : target.setpoint }
        return summary?.setpoint
    }

    private func nextSetpoint(delta: Double, view: RoomHeatingView?, summary: RoomSummary?) -> Double? {
        if let pending { return HeatingRules.bumped(target: nil, fallback: pending, delta: delta) }
        return HeatingRules.bumped(target: view?.target, fallback: summary?.setpoint, delta: delta)
    }

    private func stepButton(delta: Double, view: RoomHeatingView?, summary: RoomSummary?) -> some View {
        let next = nextSetpoint(delta: delta, view: view, summary: summary)
        return Button {
            guard let next else { return }
            step(to: next)
        } label: {
            Image(systemName: delta < 0 ? "minus" : "plus")
                .font(.title2.weight(.bold))
                .frame(width: 56, height: 56)
                .foregroundStyle(NeoStyle.ink)
                .background(Circle().fill(NeoStyle.panel2))
                .overlay(Circle().stroke(NeoStyle.line2, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .disabled(model.busy || next == nil)
        .accessibilityLabel(delta < 0 ? String(tr("Baisser la consigne d'un demi-degré")) : String(tr("Monter la consigne d'un demi-degré")))
        .accessibilityValue(next.map { tr("Nouvelle consigne \(Fmt.temperature($0, compact: true))") } ?? "")
    }

    /// −/+ 0,5 °C : on peut appuyer plusieurs fois, l'envoi part après une petite pause.
    private func step(to value: Double) {
        Haptics.tap()
        withAnimation(.snappy) { pending = value }
        sendTask?.cancel()
        let room = roomId
        sendTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 900_000_000)
            if Task.isCancelled { return }
            await model.applyOverride(room: room, .setpoint(value), message: tr("Consigne \(Fmt.temperature(value, compact: true)) jusqu'au prochain créneau"))
            if !Task.isCancelled { pending = nil }
        }
    }

    // MARK: Planning de la pièce

    private func programPicker(_ view: RoomHeatingView?) -> some View {
        let programs = model.heating?.programs ?? []
        return Menu {
            Button {
                assign(nil, name: nil)
            } label: {
                Label(tr("Manuel (pas de planning)"), systemImage: view?.programId == nil ? "checkmark" : "hand.raised")
            }
            ForEach(programs) { program in
                Button {
                    assign(program.id, name: program.name)
                } label: {
                    if view?.programId == program.id {
                        Label(program.name, systemImage: "checkmark")
                    } else {
                        Text(program.name)
                    }
                }
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "calendar")
                    .foregroundStyle(NeoStyle.ink2)
                    .accessibilityHidden(true)
                Text(tr("Planning"))
                    .foregroundStyle(NeoStyle.ink2)
                Spacer()
                Text(view?.programName ?? tr("Manuel"))
                    .fontWeight(.semibold)
                    .foregroundStyle(NeoStyle.ink)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                    .accessibilityHidden(true)
            }
            .font(.subheadline)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(NeoStyle.background2))
        }
        .disabled(model.busy || programs.isEmpty)
        .accessibilityLabel(tr("Planning de la pièce : \(view?.programName ?? tr("manuel"))"))
        .accessibilityHint(tr("Choisir le programme que suit la pièce"))
    }

    private func assign(_ programId: String?, name: String?) {
        let room = roomId
        Haptics.tap()
        Task { @MainActor in
            let message = name.map { tr("Planning « \($0) » appliqué") } ?? tr("Pièce en réglage manuel")
            await model.act(message) {
                try await model.api.assignProgram(room: room, programId: programId)
                model.roomViews[room] = try await model.api.roomView(room)
            }
        }
    }

    // MARK: Historique

    private var historyCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Button {
                withAnimation(.easeOut(duration: 0.2)) { historyOpen.toggle() }
            } label: {
                HStack {
                    Text(tr("Historique"))
                        .font(NeoStyle.display(.headline))
                        .foregroundStyle(NeoStyle.ink)
                    Spacer()
                    Image(systemName: "chevron.down")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(NeoStyle.ink3)
                        .rotationEffect(.degrees(historyOpen ? 180 : 0))
                        .accessibilityHidden(true)
                }
                .frame(minHeight: 28)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(historyOpen ? tr("ouvert") : tr("replié"))
            .accessibilityHint(tr("Affiche ou replie la courbe de la pièce"))
            if historyOpen {
                Picker(tr("Période"), selection: $range) {
                    ForEach(HistoryRange.allCases) { r in
                        Text(r.label).tag(r)
                    }
                }
                .pickerStyle(.segmented)
                if let history = detail?.history {
                    if history.temperature.isEmpty {
                        Text(tr("Pas encore d'historique sur cette période."))
                            .font(.subheadline)
                            .foregroundStyle(NeoStyle.ink2)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 30)
                    } else {
                        RoomHistoryChart(history: history, range: range)
                    }
                } else {
                    LoadingNote()
                }
            }
        }
        .neoCard()
    }

    // MARK: Actionneurs (prises, puis les autres appareils de la pièce)

    private func actuatorsSection(boilers: [NeoDevice], plugs: [NeoDevice], gates: [NeoDevice], remotes: [NeoDevice], lights: [NeoDevice], cameras: [NeoDevice], sensors: [NeoDevice], others: [NeoDevice]) -> some View {
        // 1.23 : des tuiles compactes en ligne (objet 3D, état, geste courant) ; le réglage complet au toucher.
        let tiles = boilers + lights + plugs + gates + sensors + others
        let enabled = model.home?.control?.enabled != false
        return VStack(alignment: .leading, spacing: 10) {
            if !tiles.isEmpty {
                SectionTitle(tr("Actionneurs"))
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 12)], spacing: 12) {
                    ForEach(tiles) { device in
                        DeviceTile(device: device, controlEnabled: enabled) {
                            opened = OpenedDevice(id: device.id)
                        }
                    }
                }
            }
            if !cameras.isEmpty {
                SectionTitle(cameras.count > 1 ? tr("Caméras") : tr("Caméra"))
                ForEach(cameras) { device in
                    CameraCard(device: device)
                }
            }
        }
    }

    // MARK: Chauffage (sonde de la pièce, puis les radiateurs)

    private func heatingSection(_ view: RoomHeatingView?, heaters: [NeoDevice]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(tr("Chauffage"))
            if let sensor {
                sensorCard(sensor, view: view)
            }
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 220), spacing: 12)], spacing: 12) {
                ForEach(heaters) { device in
                    DeviceTile(device: device, controlEnabled: model.home?.control?.enabled != false) {
                        opened = OpenedDevice(id: device.id)
                    }
                }
            }
        }
    }

    // MARK: Sonde de la pièce

    /// La carte de la sonde (thermomètre, humidité), ou « Ajouter une sonde » s'il n'y en a pas.
    @ViewBuilder
    private func sensorCard(_ config: SensorConfig, view: RoomHeatingView?) -> some View {
        if let ref = config.settings.referenceSensor {
            RoomSensorCard(settings: config.settings, calibration: view?.calibration, device: referenceDevice(ref.deviceId)) {
                Haptics.tap()
                sensorSettingsOpen = true
            }
        } else {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 2) {
                    Label {
                        Text(tr("Ajouter une sonde"))
                            .font(NeoStyle.display(.headline))
                            .foregroundStyle(NeoStyle.ink)
                    } icon: {
                        Image(systemName: "thermometer.medium")
                            .foregroundStyle(NeoStyle.ember)
                    }
                    .accessibilityAddTraits(.isHeader)
                    InfoButton(tr("Les têtes mesurent la chaleur collée au radiateur. Un thermomètre posé dans la pièce mesure mieux : NeoHome corrige les radiateurs pour tenir ta température."))
                    Spacer(minLength: 0)
                }
                sensorMenu(config)
            }
            .neoCard()
        }
    }

    /// Feuille « Réglages de la sonde » : choix du thermomètre, correction, fenêtre ouverte, et ce que fait la sonde.
    private var sensorSettingsSheet: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    if let sensor {
                        sensorSettingsCard(sensor)
                    }
                    if let calibration = model.heatingView(roomId)?.calibration, calibration.sensor != nil {
                        SensorStatusCard(calibration: calibration)
                    }
                }
                .padding(16)
            }
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(tr("Réglages de la sonde"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("OK") { sensorSettingsOpen = false }
                }
            }
        }
        .presentationDetents([.medium, .large])
        .presentationBackground(NeoStyle.background)
    }

    private func sensorSettingsCard(_ sensor: SensorConfig) -> some View {
        let settings = sensor.settings
        return VStack(alignment: .leading, spacing: 12) {
            SectionTitle(tr("Sonde de la pièce"), subtitle: settings.referenceSensor == nil
                ? tr("Les têtes mesurent la chaleur collée au radiateur : la pièce finit souvent plus froide que voulu. Choisis un thermomètre de la pièce pour corriger.")
                : nil)
            sensorMenu(sensor)
            if settings.referenceSensor != nil {
                Toggle(isOn: Binding(get: { settings.correction }, set: { value in
                    saveSensor(SensorSettings(referenceSensor: settings.referenceSensor, correction: value, windowDetection: settings.windowDetection),
                               message: value ? tr("Les têtes seront corrigées") : tr("Correction arrêtée"))
                })) {
                    HStack(spacing: 2) {
                        Text(tr("Corriger les têtes avec cette sonde"))
                            .foregroundStyle(NeoStyle.ink)
                        InfoButton(tr("NeoHome ajoute l'écart entre la tête et la pièce à la consigne envoyée, au plus toutes les 20 min pour ménager les piles."))
                    }
                }
                .tint(NeoStyle.moss)
                .disabled(model.busy)
                Toggle(isOn: Binding(get: { settings.windowDetection }, set: { value in
                    saveSensor(SensorSettings(referenceSensor: settings.referenceSensor, correction: settings.correction, windowDetection: value),
                               message: value ? tr("Détection de fenêtre ouverte activée") : tr("Détection de fenêtre ouverte arrêtée"))
                })) {
                    HStack(spacing: 2) {
                        Text(tr("Détecter une fenêtre ouverte"))
                            .foregroundStyle(NeoStyle.ink)
                        InfoButton(tr("Si la pièce perd 1 °C en 10 min, les têtes passent en hors-gel 15 min, puis reprennent seules."))
                    }
                }
                .tint(NeoStyle.moss)
                .disabled(model.busy)
            }
        }
        .neoCard()
    }

    private func sensorMenu(_ config: SensorConfig) -> some View {
        let here = config.candidates.filter { $0.here == true }
        let elsewhere = config.candidates.filter { $0.here != true }
        let current = config.settings.referenceSensor
        let currentName = config.candidates.first(where: { $0.ref == current })?.title ?? (current == nil ? tr("Aucune") : tr("Sonde choisie"))
        return Menu {
            Button {
                saveSensor(SensorSettings(referenceSensor: nil, correction: false, windowDetection: false),
                           message: tr("Plus de sonde : les têtes se fient à leur propre mesure"))
            } label: {
                Text(tr("Aucune"))
            }
            if !here.isEmpty {
                Section(tr("Dans cette pièce")) {
                    ForEach(here) { candidate in
                        Button(candidate.title) { pick(candidate, config: config) }
                    }
                }
            }
            if !elsewhere.isEmpty {
                Section(tr("Ailleurs")) {
                    ForEach(elsewhere) { candidate in
                        Button(candidate.title) { pick(candidate, config: config) }
                    }
                }
            }
        } label: {
            HStack(spacing: 8) {
                Image(systemName: "thermometer.medium")
                    .foregroundStyle(NeoStyle.ink2)
                    .accessibilityHidden(true)
                Text(currentName)
                    .fontWeight(.semibold)
                    .foregroundStyle(NeoStyle.ink)
                    .multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                    .accessibilityHidden(true)
            }
            .font(.subheadline)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(NeoStyle.background2))
        }
        .disabled(model.busy)
        .accessibilityLabel(tr("Sonde de la pièce : \(currentName)"))
    }

    private func pick(_ candidate: SensorCandidate, config: SensorConfig) {
        let old = config.settings
        let fresh = old.referenceSensor == nil
        saveSensor(SensorSettings(referenceSensor: candidate.ref, correction: old.correction || fresh, windowDetection: old.windowDetection || fresh),
                   message: tr("Sonde choisie : \(candidate.name)"))
    }

    private func saveSensor(_ settings: SensorSettings, message: String) {
        let room = roomId
        Task { @MainActor in
            await model.act(message) {
                model.roomViews[room] = try await model.api.saveSensor(room: room, settings)
            }
            await loadSensor()
        }
    }

    // MARK: Aides

    private func presetLabel(_ preset: Preset, temps: PresetTemps?) -> String {
        guard let temps else { return tr("\(preset.label) jusqu'au prochain créneau") }
        return tr("\(preset.label), \(Fmt.temperature(temps.value(preset), compact: true)), jusqu'au prochain créneau")
    }

    private func isActive(_ preset: Preset, view: RoomHeatingView?) -> Bool {
        // Le préréglage qu'on vient de toucher s'allume tout de suite.
        if let asked = model.pendingPresets[roomId] { return asked == preset }
        guard let target = view?.target, target.preset == preset.rawValue else { return false }
        return view?.override?.setpoint == nil || target.source != "override"
    }

    private func sourceColor(_ target: HeatingTarget) -> Color {
        if target.source == "override" { return NeoStyle.amber }
        if let preset = target.preset.flatMap({ Preset(rawValue: $0) }) { return NeoStyle.presetColor(preset) }
        return NeoStyle.ember
    }
}

/// Sonde de la pièce : ce que la correction des têtes fait en ce moment.
struct SensorStatusCard: View {
    let calibration: Calibration

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(tr("Sonde de la pièce"), systemImage: "thermometer.medium")
                .font(NeoStyle.display(.headline))
                .foregroundStyle(NeoStyle.ink)
                .accessibilityAddTraits(.isHeader)
            ForEach(lines, id: \.self) { line in
                Text(line)
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let alertText = warning {
                Label(alertText, systemImage: "exclamationmark.triangle.fill")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.amber)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .neoCard()
        .accessibilityElement(children: .combine)
    }

    private var lines: [String] {
        var out: [String] = []
        let name = calibration.sensor?.name ?? tr("Sonde")
        if let room = calibration.room {
            out.append(tr("\(name) : pièce à \(Fmt.temperature(room.value)) (moyenne sur 30 min)."))
        } else {
            out.append(tr("\(name) : pas encore de mesure récente."))
        }
        guard calibration.correction == true else {
            out.append(tr("Correction des têtes arrêtée."))
            return out
        }
        if calibration.wanted == nil {
            out.append(tr("Pas de chauffe en ce moment : rien à corriger."))
            return out
        }
        for valve in (calibration.valves ?? []) where valve.corrected == true {
            let head = valve.temperature.map { Fmt.temperature($0) } ?? "–"
            let value = valve.sent ?? valve.next
            let verb = valve.sent != nil ? tr("envoyée") : tr("à envoyer")
            out.append(tr("\(valve.name ?? tr("Tête")) à \(head) → consigne \(verb) \(Fmt.temperature(value, compact: true)) pour \(Fmt.temperature(calibration.wanted, compact: true)) voulus."))
        }
        for valve in (calibration.valves ?? []) where valve.skipped == "external" {
            out.append(tr("\(valve.name ?? tr("Tête")) a son propre capteur dans la pièce : pas de correction."))
        }
        return out
    }

    private var warning: String? {
        if let window = calibration.window {
            if window.phase == "open" {
                var text = tr("Fenêtre ouverte ? ")
                if let from = window.from, let to = window.to {
                    text += tr("La pièce est passée de \(Fmt.temperature(from)) à \(Fmt.temperature(to)). ")
                }
                if let until = window.until ?? window.since {
                    text += tr("Chauffage en pause jusqu'à \(Fmt.time(Fmt.date(ms: until))).")
                }
                return text
            }
            return tr("Chauffage repris après la fenêtre ouverte.")
        }
        if calibration.correction == true, let fallback = calibration.fallback, !fallback.isEmpty {
            return tr("Correction en pause : \(fallback). Les têtes reçoivent la consigne normale.")
        }
        return nil
    }
}

// MARK: - Prise connectée (PlugCard.svelte)

// MARK: - Capteur de présence et d'ambiance (SensorCard.svelte)

/// Ce que disent les mesures d'un capteur, en mots simples.
enum PresenceMath {
    /// Présence : Z-Wave (« motion » = 8, ou vrai), Zigbee (« occupancy »), détecteur simple (« contact »).
    static func present(_ device: NeoDevice) -> Bool {
        if let level = device.number("motion"), level > 0 { return true }
        if device.flag("motion") == true || device.flag("occupancy") == true { return true }
        return device.kind == "motion" && device.flag("contact") == true
    }

    static func hasMotion(_ device: NeoDevice) -> Bool {
        device.readings?["motion"] != nil || device.readings?["occupancy"] != nil || device.kind == "motion"
    }

    /// Clé de l'historique où lire le dernier passage.
    static func motionKey(_ device: NeoDevice) -> String? {
        if device.readings?["motion"] != nil { return "motion" }
        if device.readings?["occupancy"] != nil { return "occupancy" }
        return nil
    }

    /// La luminosité pour qui ne pense pas en lux.
    static func lightWord(_ lux: Double) -> (word: String, symbol: String) {
        if lux < 10 { return (tr("Nuit"), "moon.fill") }
        if lux < 50 { return (tr("Pénombre"), "sun.min.fill") }
        if lux < 300 { return (tr("Éclairé"), "sun.max.fill") }
        return (tr("Grand jour"), "sun.max.fill")
    }

    /// Confort de l'humidité : sec sous 40 %, humide au-dessus de 60 %.
    static func humidityWord(_ humidity: Double) -> String {
        if humidity < 40 { return tr("Sec") }
        if humidity > 60 { return tr("Humide") }
        return tr("Confortable")
    }

    /// Dernier passage dans un historique de présence (valeur vraie ou supérieure à zéro).
    static func lastSeen(_ points: [ChartPoint]) -> Date? {
        points.last(where: { $0.v > 0 })?.date
    }
}

/// Capteur multifonction, en carte : la présence en grand, avec le dernier passage, puis une tuile
/// par mesure (température, humidité, luminosité, pile). Les mesures absentes ne s'affichent pas.
struct SensorCard: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    @State private var lastSeen: Date?
    @State private var loadedAt: Date?

    init(device: NeoDevice) {
        self.device = device
    }

    var body: some View {
        let present: Bool = PresenceMath.present(device)
        let lastAt: Double = (device.readingsAt ?? [:]).values.max() ?? 0
        VStack(alignment: .leading, spacing: 12) {
            header
            if PresenceMath.hasMotion(device) {
                presence(present)
            }
            tiles
            if lastAt > 0 {
                Text(tr("Mesuré \(Fmt.ago(Fmt.date(ms: lastAt)))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
        }
        .neoCard()
        .task(id: device.id) {
            await loadLastSeen()
        }
        .onChange(of: model.lastUpdate) {
            Task { @MainActor in await loadLastSeen() }
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            NavigationLink(value: Route.device(device.id)) {
                HStack(spacing: 4) {
                    Text(device.name)
                        .font(.headline)
                        .foregroundStyle(NeoStyle.ink)
                    Chevron()
                }
            }
            .buttonStyle(.plain)
            Spacer(minLength: 8)
            if let name = device.model, name != device.name {
                Text(name)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func presence(_ present: Bool) -> some View {
        let detail: String = present ? tr("à l'instant") : (lastSeen.map { tr("dernier passage ") + Fmt.ago($0) } ?? tr("aucun passage depuis 24 h"))
        return HStack(spacing: 12) {
            ZStack {
                Circle()
                    .fill(present ? NeoStyle.moss.opacity(0.25) : NeoStyle.line2)
                if present {
                    LiveDot(active: true)
                        .scaleEffect(1.7)
                } else {
                    Circle()
                        .fill(NeoStyle.ink3)
                        .frame(width: 12, height: 12)
                }
            }
            .frame(width: 34, height: 34)
            .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(present ? tr("Présence détectée") : tr("Personne"))
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(present ? NeoStyle.moss : NeoStyle.ink)
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(RoundedRectangle(cornerRadius: 14, style: .continuous).fill(present ? NeoStyle.mossSoft : NeoStyle.panel2))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).stroke(present ? NeoStyle.moss.opacity(0.6) : NeoStyle.line2, lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var tiles: some View {
        let temperature: Double? = device.number("temperature")
        let humidity: Double? = device.number("humidity")
        let lux: Double? = device.number("illuminance")
        let battery: Double? = device.number("battery")
        if temperature != nil || humidity != nil || lux != nil || battery != nil {
            LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                if let temperature {
                    tile(symbol: "thermometer.medium", value: Fmt.number(temperature), unit: "°C", label: tr("Température"), low: false, tint: NeoStyle.thermal(temperature))
                }
                if let humidity {
                    tile(symbol: "drop.fill", value: String(format: "%.0f", humidity.rounded()), unit: "%", label: PresenceMath.humidityWord(humidity), low: false, tint: NeoStyle.glacier)
                }
                if let lux {
                    let light = PresenceMath.lightWord(lux)
                    tile(symbol: light.symbol, value: String(format: "%.0f", lux.rounded()), unit: "lux", label: light.word, low: false, tint: lux < 10 ? Color(hex: 0x7C83D6) : NeoStyle.amber)
                }
                if let battery {
                    tile(symbol: battery <= 20 ? "battery.25" : "battery.100", value: String(format: "%.0f", battery.rounded()), unit: "%", label: tr("Pile"), low: battery <= 20, tint: battery <= 20 ? NeoStyle.alert : NeoStyle.moss)
                }
            }
        }
    }

    /// Chaque mesure a sa couleur : la température celle du thermomètre, l'humidité le bleu de l'eau, la lumière le jaune du jour.
    private func tile(symbol: String, value: String, unit: String, label: String, low: Bool, tint: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Image(systemName: symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Text(value)
                    .font(.system(size: 22, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(NeoStyle.ink)
                Text(unit)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
            }
            Text(label)
                .font(.caption)
                .foregroundStyle(low ? NeoStyle.amber : NeoStyle.ink3)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(LinearGradient(colors: [tint.opacity(0.18), tint.opacity(0.03)], startPoint: .topLeading, endPoint: .bottomTrailing))
                .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(NeoStyle.panel2))
        )
        .overlay(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).stroke(tint.opacity(0.25), lineWidth: 1))
        .accessibilityElement(children: .combine)
    }

    /// Dernier passage : la dernière valeur « mouvement » des dernières 24 h.
    private func loadLastSeen() async {
        guard let key = PresenceMath.motionKey(device) else { return }
        // L'app se rafraîchit souvent : une lecture de l'historique par minute suffit.
        if let loadedAt, Date().timeIntervalSince(loadedAt) < 60 { return }
        loadedAt = Date()
        let id = device.id
        if let points = await model.load(quiet: true, { try await model.api.deviceHistory(id, key: key, range: .h24) }) {
            lastSeen = PresenceMath.lastSeen(points)
        }
    }
}

/// Prise connectée, en carte comme un radiateur : la prise dessinée (anneau couleur de la
/// consommation), les watts en direct, marche / arrêt, moyenne sur 24 h et coût sur l'année.
struct PlugCard: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    let controlEnabled: Bool
    let onChanged: () async -> Void
    /// Moyenne sur 24 h (pondérée par la durée de chaque valeur), pour le coût sur l'année.
    @State private var average: PlugMath.Average?
    @State private var averageAt: Date?
    /// Prix moyen du kWh d'après le contrat saisi sur la page Électricité.
    @State private var price: Double = 0.2
    @State private var confirmOff = false

    init(device: NeoDevice, controlEnabled: Bool, onChanged: @escaping () async -> Void) {
        self.device = device
        self.controlEnabled = controlEnabled
        self.onChanged = onChanged
    }

    var body: some View {
        let watts = device.number("powerW")
        // Ce qu'on vient de demander s'affiche tout de suite, avant la confirmation de la prise.
        let on = model.shownPower(device.id, actual: device.flag("on"))
        let kwh = device.number("energyKWh")
        let lit = on != false && watts != nil
        let ring = lit ? PlugMath.ringColor(watts ?? 0) : NeoStyle.line2
        VStack(spacing: 12) {
            header
            PlugGlyph(ring: ring, glow: lit)
                .frame(width: 170, height: 170)
                .accessibilityElement()
                .accessibilityLabel(on == false ? tr("Prise coupée") : tr("Prise allumée"))
            live(watts: watts, on: on)
            Pill(text: on == nil ? tr("État inconnu") : (on == true ? tr("Allumée") : tr("Coupée")),
                 color: on == true ? NeoStyle.amber : NeoStyle.ink3)
            stats(watts: watts, kwh: kwh)
            powerButtons(on: on)
            Text(footnote)
                .font(.caption)
                .foregroundStyle(NeoStyle.ink3)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .neoCard()
        .task(id: device.id) {
            await loadAverage()
            await loadPrice()
        }
        // Moyenne relue au fil du rafraîchissement de l'app, au plus une fois par minute.
        .onChange(of: model.lastUpdate) {
            if let at = averageAt, Date().timeIntervalSince(at) < 60 { return }
            Task { @MainActor in await loadAverage() }
        }
        .confirmationDialog(tr("Couper l'alimentation de \(device.name) ?"), isPresented: $confirmOff, titleVisibility: .visible) {
            Button(tr("Oui, couper"), role: .destructive) { power(false) }
            Button(tr("Annuler"), role: .cancel) {}
        }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            NavigationLink(value: Route.device(device.id)) {
                HStack(spacing: 4) {
                    Text(device.name)
                        .font(.headline)
                        .foregroundStyle(NeoStyle.ink)
                    Chevron()
                }
            }
            .buttonStyle(.plain)
            Spacer(minLength: 8)
            if let name = device.model {
                Text(name)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                    .lineLimit(1)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func live(watts: Double?, on: Bool?) -> some View {
        VStack(spacing: 4) {
            HStack(alignment: .firstTextBaseline, spacing: 4) {
                Text(watts.map { PlugMath.wattsText($0) } ?? "–")
                    .font(.system(size: 40, weight: .bold, design: .rounded))
                    .monospacedDigit()
                    .foregroundStyle(on == false ? NeoStyle.ink3 : NeoStyle.ink)
                    .contentTransition(.numericText())
                Text(PlugMath.unit(watts))
                    .font(.headline)
                    .foregroundStyle(NeoStyle.ink2)
            }
            HStack(spacing: 6) {
                LiveDot(active: on != false && watts != nil)
                Text(tr("consommation en direct"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func stats(watts: Double?, kwh: Double?) -> some View {
        let basis = average?.watts ?? watts
        let yearly = basis.map { $0 * 8760 * price / 1000 }
        let avgText = average.map { PlugMath.wattsText($0.watts) + Fmt.nbsp + PlugMath.unit($0.watts) } ?? "…"
        let yearText = yearly.map { "≈ " + Fmt.euros($0) } ?? "…"
        let kwhText = kwh.map { PlugMath.decimal($0, digits: 2) + Fmt.nbsp + "kWh" } ?? "–"
        return HStack(spacing: 6) {
            statTile(tr("Moy. 24 h"), avgText)
            statTile(tr("Sur un an"), yearText)
            statTile(tr("Compteur"), kwhText)
        }
    }

    private func statTile(_ label: String, _ value: String) -> some View {
        VStack(spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(NeoStyle.ink3)
                .lineLimit(1)
            Text(value)
                .font(.subheadline.weight(.bold))
                .monospacedDigit()
                .foregroundStyle(NeoStyle.ink)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
        }
        .padding(.vertical, 7)
        .padding(.horizontal, 4)
        .frame(maxWidth: .infinity)
        .background(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).fill(NeoStyle.panel2))
        .accessibilityElement(children: .combine)
    }

    private func powerButtons(on: Bool?) -> some View {
        HStack(spacing: 8) {
            Button {
                power(true)
            } label: {
                Label("ON", systemImage: "power")
            }
            .buttonStyle(PlugPowerStyle(active: on == true, tint: NeoStyle.moss))
            .disabled(on == true || !controlEnabled)
            .accessibilityLabel(tr("Allumer \(device.name)"))

            Button {
                // Couper ne demande une confirmation que si l'appareil est réglé ainsi.
                if device.critical == true {
                    confirmOff = true
                } else {
                    power(false)
                }
            } label: {
                Label("OFF", systemImage: "power")
            }
            .buttonStyle(PlugPowerStyle(active: on == false, tint: NeoStyle.alert))
            .disabled(on == false || !controlEnabled)
            .accessibilityLabel(tr("Couper \(device.name)"))
        }
        .frame(maxWidth: 260)
    }

    private var footnote: String {
        var text: String
        if let average {
            let span = average.hours < 23 ? tr("sur \(Int(average.hours.rounded())) h") : tr("des dernières 24 h")
            text = tr("Coût : moyenne \(span) × \(Fmt.number(price * 100)) c€/kWh")
        } else {
            text = tr("Coût calculé sur la puissance du moment")
        }
        if let last = device.readingsAt?.values.max(), last > 0 {
            text += tr(" · mesuré \(Fmt.ago(Fmt.date(ms: last)))")
        }
        return text
    }

    // MARK: Lecture et commande

    private func loadAverage() async {
        let id = device.id
        guard let points = await model.load(quiet: true, { try await model.api.deviceHistory(id, key: "powerW", range: .h24) }) else { return }
        average = PlugMath.average(points, now: Date())
        averageAt = Date()
    }

    private func loadPrice() async {
        guard let simulation = await model.load(quiet: true, { try await model.api.tariffs() }) else { return }
        let month = Calendar.current.component(.month, from: Date())
        if let value = simulation.settings?.averagePrice(month: month) {
            price = value
        }
    }

    private func power(_ value: Bool) {
        let id = device.id
        Haptics.tap()
        Task { @MainActor in
            if await model.switchPower(device: id, on: value, confirm: true) == .done { await onChanged() }
        }
    }
}

/// Boutons ON / OFF de la prise : plein (vert ou rouge) quand c'est l'état en cours.
struct PlugPowerStyle: ButtonStyle {
    var active: Bool
    var tint: Color
    @Environment(\.isEnabled) private var isEnabled

    init(active: Bool, tint: Color) {
        self.active = active
        self.tint = tint
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.heavy))
            .tracking(0.8)
            .foregroundStyle(active ? Color.white : NeoStyle.ink2)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .fill(active ? tint : NeoStyle.panel2)
            )
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .stroke(active ? tint : NeoStyle.line2, lineWidth: 1)
            )
            .opacity(active || isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.5)
    }
}

/// Petit point « en direct » qui pulse doucement (immobile si « Réduire les animations »).
struct LiveDot: View {
    let active: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var dim = false

    init(active: Bool) {
        self.active = active
    }

    var body: some View {
        Circle()
            .fill(active ? NeoStyle.moss : NeoStyle.ink3)
            .frame(width: 7, height: 7)
            .opacity(active && dim ? 0.3 : 1)
            .accessibilityHidden(true)
            .onAppear {
                guard active, !reduceMotion else { return }
                withAnimation(.easeInOut(duration: 0.8).repeatForever(autoreverses: true)) {
                    dim = true
                }
            }
    }
}

/// La prise dessinée : boîtier blanc, anneau lumineux couleur de la consommation, alvéoles et broche de terre.
struct PlugGlyph: View {
    let ring: Color
    let glow: Bool

    var body: some View {
        let ringColor = ring
        let lit = glow
        Canvas { context, size in
            context.scaleBy(x: size.width / 200, y: size.height / 200)
            let shell = Path(ellipseIn: CGRect(x: 8, y: 8, width: 184, height: 184))
            context.fill(shell, with: .radialGradient(Gradient(colors: [Color.white, Color(hex: 0xD9DEE5)]),
                                                      center: CGPoint(x: 81.6, y: 72.4), startRadius: 0, endRadius: 138))
            context.stroke(shell, with: .color(Color(hex: 0xC3CAD3)), lineWidth: 2)
            let ringPath = Path(ellipseIn: CGRect(x: 26, y: 26, width: 148, height: 148))
            if lit {
                context.drawLayer { layer in
                    layer.opacity = 0.75
                    layer.addFilter(.blur(radius: 5))
                    layer.stroke(ringPath, with: .color(ringColor), lineWidth: 12)
                }
            }
            context.stroke(ringPath, with: .color(ringColor), lineWidth: 9)
            let face = Path(ellipseIn: CGRect(x: 34, y: 34, width: 132, height: 132))
            context.fill(face, with: .radialGradient(Gradient(colors: [Color(hex: 0xFBFCFD), Color(hex: 0xE6EAEF)]),
                                                     center: CGPoint(x: 93.4, y: 86.8), startRadius: 0, endRadius: 92.4))
            context.stroke(face, with: .color(Color(hex: 0xCFD5DC)), lineWidth: 1.5)
            // Broche de terre
            let pin = Path(ellipseIn: CGRect(x: 91.5, y: 43.5, width: 17, height: 17))
            context.fill(pin, with: .color(Color(hex: 0xCFD4DA)))
            context.stroke(pin, with: .color(Color(hex: 0x9AA3AD)), lineWidth: 1.5)
            context.fill(Path(ellipseIn: CGRect(x: 94, y: 46, width: 6, height: 6)), with: .color(Color.white.opacity(0.8)))
            // Alvéoles
            context.fill(Path(ellipseIn: CGRect(x: 61, y: 93, width: 22, height: 22)), with: .color(Color(hex: 0x1D232B)))
            context.fill(Path(ellipseIn: CGRect(x: 117, y: 93, width: 22, height: 22)), with: .color(Color(hex: 0x1D232B)))
            let brand: Text = Text("NeoHome")
                .font(.system(size: 10, weight: .bold))
                .kerning(1.2)
                .foregroundStyle(Color(hex: 0x9AA3AD))
            context.draw(brand, at: CGPoint(x: 100, y: 146), anchor: .center)
        }
        .shadow(color: Color.black.opacity(0.25), radius: 7, x: 0, y: 6)
    }
}

/// Calculs de la carte prise (mêmes règles que PlugCard.svelte).
enum PlugMath {
    struct Average: Equatable {
        var watts: Double
        var hours: Double
    }

    /// Moyenne pondérée par la durée de chaque valeur, jusqu'à maintenant (nil sous 15 min de données).
    static func average(_ points: [ChartPoint], now: Date) -> Average? {
        guard points.count >= 2 else { return nil }
        let end = Double(Fmt.ms(now))
        var wh = 0.0
        for i in points.indices {
            let next = i + 1 < points.count ? points[i + 1].t : end
            wh += points[i].v * (next - points[i].t) / 3_600_000
        }
        let hours = (end - points[0].t) / 3_600_000
        return hours > 0.25 ? Average(watts: wh / hours, hours: hours) : nil
    }

    /// Couleur de l'anneau, comme la Fibaro Wall Plug : bleu au repos, vert, jaune, orange, rouge, violet à pleine charge.
    static let ring: [(Double, [Double])] = [
        (0, [70, 130, 230]),
        (100, [40, 170, 200]),
        (200, [60, 190, 90]),
        (400, [230, 200, 40]),
        (1000, [245, 140, 40]),
        (1800, [225, 50, 50]),
        (2500, [140, 60, 200]),
    ]

    static func ringColor(_ watts: Double) -> Color {
        var i = 0
        while i < ring.count - 2 && watts > ring[i + 1].0 { i += 1 }
        let (w0, c0) = ring[i]
        let (w1, c1) = ring[i + 1]
        let k = Swift.max(0, Swift.min(1, (watts - w0) / (w1 - w0)))
        func mix(_ j: Int) -> Double { (c0[j] + (c1[j] - c0[j]) * k).rounded() / 255 }
        return Color(red: mix(0), green: mix(1), blue: mix(2))
    }

    /// 2,35 kW / 8,5 W / 207 W (sans l'unité)
    static func wattsText(_ watts: Double) -> String {
        if watts >= 1000 { return decimal(watts / 1000, digits: 2) }
        if watts < 10 { return decimal(watts, digits: 1) }
        return Fmt.grouped(watts)
    }

    static func unit(_ watts: Double?) -> String {
        (watts ?? 0) >= 1000 ? "kW" : "W"
    }

    /// Nombre à la française, jusqu'à `digits` décimales (« 158,1 », « 42,37 »).
    static func decimal(_ value: Double, digits: Int) -> String {
        let formatter = NumberFormatter()
        formatter.locale = L10n.locale
        formatter.numberStyle = .decimal
        formatter.minimumFractionDigits = 0
        formatter.maximumFractionDigits = digits
        return formatter.string(from: NSNumber(value: value)) ?? Fmt.number(value)
    }
}

// MARK: - Sonde de la pièce (RoomSensor.svelte)

/// Carte « sonde de la pièce », rangée avec les radiateurs : un thermomètre dessiné dont la
/// colonne monte avec la température, et une goutte qui se remplit selon l'humidité.
struct RoomSensorCard: View {
    let settings: SensorSettings
    let calibration: Calibration?
    /// L'appareil de la sonde (humidité, pile, heure de mesure).
    let device: NeoDevice?
    let onSettings: () -> Void

    var body: some View {
        let key = settings.referenceSensor?.key ?? "temperature"
        let last = device?.number(key) ?? calibration?.room?.last ?? calibration?.room?.value
        let lastAt = device?.readingsAt?[key] ?? calibration?.room?.at
        let humidity = device?.number("humidity")
        let battery = device?.number("battery")
        let color = NeoStyle.thermal(last)
        VStack(alignment: .leading, spacing: 14) {
            header(color: color)
            if let battery {
                batteryChip(battery)
            }
            HStack(alignment: .center, spacing: 16) {
                ThermometerGlyph(temperature: last)
                    .frame(width: 62, height: 176)
                VStack(alignment: .leading, spacing: 14) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(Fmt.temperature(last))
                            .font(.system(size: 44, weight: .bold, design: .rounded))
                            .monospacedDigit()
                            .foregroundStyle(color)
                            .lineLimit(1)
                            .minimumScaleFactor(0.5)
                            .contentTransition(.numericText())
                        if let lastAt {
                            Text(tr("mesuré \(Fmt.ago(Fmt.date(ms: lastAt)))"))
                                .font(.caption)
                                .foregroundStyle(NeoStyle.ink3)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    if let humidity {
                        humidityTile(humidity)
                    }
                }
                Spacer(minLength: 0)
            }
            if let line = statusLine {
                Label(line, systemImage: "window.vertical.open")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.amber)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .neoCard()
    }

    private var title: String {
        calibration?.sensor?.name ?? device?.name ?? tr("Sonde")
    }

    private var subtitle: String {
        if let label = calibration?.sensor?.label, label != tr("Température") {
            return tr("Sonde de la pièce · \(label)")
        }
        return tr("Sonde de la pièce")
    }

    private var statusLine: String? {
        if calibration?.window?.phase == "open" { return tr("Fenêtre ouverte : radiateurs en pause") }
        if settings.correction, let fallback = calibration?.fallback, !fallback.isEmpty { return tr("Pilotage en pause") }
        return nil
    }

    private func header(color: Color) -> some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: "thermometer.medium")
                .font(.title3.weight(.semibold))
                .foregroundStyle(color)
                .frame(width: 40, height: 40)
                .background(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).fill(color.opacity(0.18)))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                if let device {
                    NavigationLink(value: Route.device(device.id)) {
                        HStack(spacing: 4) {
                            Text(title)
                                .font(.headline)
                                .foregroundStyle(NeoStyle.ink)
                            Chevron()
                        }
                    }
                    .buttonStyle(.plain)
                } else {
                    Text(title)
                        .font(.headline)
                        .foregroundStyle(NeoStyle.ink)
                }
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
            Spacer(minLength: 4)
            Button(action: onSettings) {
                Image(systemName: "gearshape")
                    .font(.body.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink2)
                    .frame(width: 40, height: 40)
                    .background(Circle().fill(NeoStyle.panel2))
            }
            .buttonStyle(PressableStyle())
            .accessibilityLabel(tr("Réglages de la sonde"))
        }
    }

    private func batteryChip(_ battery: Double) -> some View {
        let low = battery < DeviceText.batteryAlert
        let symbol = low ? "battery.25" : (battery < 60 ? "battery.50" : "battery.100")
        return Label(tr("Pile \(Fmt.percent(battery))"), systemImage: symbol)
            .font(.caption.weight(.bold))
            .foregroundStyle(low ? Color.white : NeoStyle.ink2)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(Capsule().fill(low ? NeoStyle.alert : NeoStyle.background2))
    }

    private func humidityTile(_ humidity: Double) -> some View {
        HStack(spacing: 10) {
            HumidityDrop(humidity: humidity)
                .frame(width: 34, height: 44)
            VStack(alignment: .leading, spacing: 2) {
                Text(Fmt.percent(humidity))
                    .font(.headline)
                    .monospacedDigit()
                    .foregroundStyle(NeoStyle.ink)
                Text(tr("Humidité · \(SensorMath.comfort(humidity))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(NeoStyle.panel2))
        .accessibilityElement(children: .combine)
    }
}

/// Thermomètre dessiné : la colonne monte de 5 °C (en bas) à 30 °C (en haut) et prend la couleur de la température.
struct ThermometerGlyph: View {
    let temperature: Double?

    var body: some View {
        let color = NeoStyle.thermal(temperature)
        let top: CGFloat = temperature.map { SensorMath.columnTop($0) } ?? 124
        let marks: [Double] = [10, 15, 20, 25]
        let ticks: [(CGFloat, CGFloat)] = marks.map { (t: Double) -> (CGFloat, CGFloat) in
            let end: CGFloat = t.truncatingRemainder(dividingBy: 10) == 0 ? 52 : 49
            return (SensorMath.columnTop(t), end)
        }
        Canvas { context, size in
            context.scaleBy(x: size.width / 60, y: size.height / 170)
            let glass = Gradient(colors: [Color.white.opacity(0.9), Color(hex: 0xDFE4EA).opacity(0.9)])
            let edge = Color(hex: 0xC3CAD3)
            let tube = Path(roundedRect: CGRect(x: 18, y: 6, width: 24, height: 128), cornerRadius: 12)
            context.fill(tube, with: .linearGradient(glass, startPoint: CGPoint(x: 18, y: 0), endPoint: CGPoint(x: 42, y: 0)))
            context.stroke(tube, with: .color(edge), lineWidth: 2)
            let bulb = Path(ellipseIn: CGRect(x: 9, y: 123, width: 42, height: 42))
            context.fill(bulb, with: .linearGradient(glass, startPoint: CGPoint(x: 9, y: 0), endPoint: CGPoint(x: 51, y: 0)))
            context.stroke(bulb, with: .color(edge), lineWidth: 2)
            context.fill(Path(roundedRect: CGRect(x: 24.5, y: top, width: 11, height: 146 - top), cornerRadius: 5.5), with: .color(color))
            context.fill(Path(ellipseIn: CGRect(x: 15.5, y: 129.5, width: 29, height: 29)), with: .color(color))
            context.fill(Path(ellipseIn: CGRect(x: 21, y: 135, width: 8, height: 8)), with: .color(Color.white.opacity(0.45)))
            for (y, end) in ticks {
                var tick = Path()
                tick.move(to: CGPoint(x: 44, y: y))
                tick.addLine(to: CGPoint(x: end, y: y))
                context.stroke(tick, with: .color(Color(hex: 0x8A94A2)), lineWidth: 1.5)
            }
        }
        .accessibilityHidden(true)
    }
}

/// Goutte qui se remplit selon l'humidité.
struct HumidityDrop: View {
    let humidity: Double

    var body: some View {
        let level = CGFloat(Swift.max(0, Swift.min(100, humidity)) / 100)
        let empty = NeoStyle.background2
        Canvas { context, size in
            context.scaleBy(x: size.width / 40, y: size.height / 52)
            let drop = SensorMath.dropPath()
            let blue = Color(hex: 0x3B9AE1)
            context.fill(drop, with: .color(empty))
            context.drawLayer { layer in
                layer.clip(to: drop)
                layer.fill(Path(CGRect(x: 0, y: 52 - 52 * level, width: 40, height: 52)), with: .color(blue))
            }
            context.stroke(drop, with: .color(blue), lineWidth: 2)
            context.fill(Path(ellipseIn: CGRect(x: 11, y: 25, width: 6, height: 10)), with: .color(Color.white.opacity(0.5)))
        }
        .accessibilityHidden(true)
    }
}

/// Repères de la carte sonde (mêmes que RoomSensor.svelte).
enum SensorMath {
    /// Haut de la colonne du thermomètre (repère 60 × 170) : 5 °C → 124, 30 °C → 16.
    static func columnTop(_ temperature: Double) -> CGFloat {
        let t = Swift.max(5, Swift.min(30, temperature))
        return CGFloat(124 - (t - 5) / 25 * 108)
    }

    /// Confort de l'humidité : très sec < 30, un peu sec < 40, confortable ≤ 60, un peu humide ≤ 70, humide.
    static func comfort(_ humidity: Double) -> String {
        if humidity < 30 { return tr("très sec") }
        if humidity < 40 { return tr("un peu sec") }
        if humidity <= 60 { return tr("confortable") }
        if humidity <= 70 { return tr("un peu humide") }
        return tr("humide")
    }

    /// Goutte dans un repère 40 × 52 (« M20 2 C20 2 4 22 4 33 a16 16 0 0 0 32 0 C36 22 20 2 20 2 Z »).
    static func dropPath() -> Path {
        var path = Path()
        path.move(to: CGPoint(x: 20, y: 2))
        path.addCurve(to: CGPoint(x: 4, y: 33), control1: CGPoint(x: 20, y: 2), control2: CGPoint(x: 4, y: 22))
        // Demi-cercle du bas (rayon 16), en deux quarts de Bézier
        path.addCurve(to: CGPoint(x: 20, y: 49), control1: CGPoint(x: 4, y: 41.84), control2: CGPoint(x: 11.16, y: 49))
        path.addCurve(to: CGPoint(x: 36, y: 33), control1: CGPoint(x: 28.84, y: 49), control2: CGPoint(x: 36, y: 41.84))
        path.addCurve(to: CGPoint(x: 20, y: 2), control1: CGPoint(x: 36, y: 22), control2: CGPoint(x: 20, y: 2))
        path.closeSubpath()
        return path
    }
}

/// Porte de garage ou portail à impulsion : un bouton qui envoie l'impulsion (ouvre, ferme, arrête en route).
struct GateCard: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    let controlEnabled: Bool
    /// Boutons sans fil qui commandent aussi la porte : une ligne chacun, avec leur pile.
    var remotes: [NeoDevice] = []

    @State private var sending = false
    @State private var sent = false

    // 1.23 : un simple bouton marche / arrêt. Pas de dessin de porte tant que NeoHome ne lit pas sa position.
    var body: some View {
        VStack(spacing: 14) {
            Text(device.name)
                .font(NeoStyle.display(.title3))
                .foregroundStyle(NeoStyle.ink)
                .frame(maxWidth: .infinity, alignment: .leading)
            Button {
                Task { @MainActor in await press() }
            } label: {
                Image(systemName: "power")
                    .font(.system(size: 40, weight: .semibold))
                    .foregroundStyle(sent ? Color(hex: 0x3A2206) : NeoStyle.ink)
                    .frame(width: 112, height: 112)
                    .background(
                        Circle().fill(
                            sent
                                ? AnyShapeStyle(RadialGradient(colors: [Color(hex: 0xFFCF86), Color(hex: 0xFF9D3C)], center: .topLeading, startRadius: 4, endRadius: 120))
                                : AnyShapeStyle(.ultraThinMaterial)
                        )
                    )
                    .overlay(Circle().stroke(Color.white.opacity(0.22), lineWidth: 1))
                    .shadow(color: .black.opacity(0.3), radius: 14, x: 0, y: 8)
            }
            .buttonStyle(PressableStyle())
            .disabled(!controlEnabled || device.isDead || sending)
            .accessibilityLabel(tr("\(device.name) : actionner"))
            .accessibilityHint(tr("Un appui ouvre ou ferme, un autre l'arrête en route"))
            Text(sent ? tr("Impulsion envoyée") : tr("Un appui ouvre ou ferme, un autre l'arrête en route"))
                .font(.caption)
                .foregroundStyle(NeoStyle.ink3)
                .multilineTextAlignment(.center)
            ForEach(remotes) { remote in
                NavigationLink(value: Route.device(remote.id)) {
                    HStack(spacing: 8) {
                        Image(systemName: "smallcircle.filled.circle")
                            .foregroundStyle(NeoStyle.ink3)
                            .accessibilityHidden(true)
                        Text(remote.name)
                            .font(.subheadline)
                            .foregroundStyle(NeoStyle.ink2)
                        if let seen = remote.lastSeen {
                            Text(Fmt.ago(Fmt.date(ms: seen)))
                                .font(.caption)
                                .foregroundStyle(NeoStyle.ink3)
                        }
                        Spacer(minLength: 0)
                        if let b = remote.number("battery") {
                            Text("\(Int(b)) %")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(b < DeviceText.batteryAlert ? NeoStyle.alert : NeoStyle.ink2)
                        }
                    }
                    .padding(.top, 8)
                }
                .buttonStyle(PressableStyle())
            }
        }
        .neoCard()
    }

    private func press() async {
        guard !sending else { return }
        sending = true
        Haptics.tap()
        let ok = await model.pulseGate(device: device.id)
        sending = false
        guard ok else { return }
        sent = true
        try? await Task.sleep(nanoseconds: 2_500_000_000)
        sent = false
    }
}

/// Un appareil ouvert depuis la page de sa pièce (1.26 : sur son propre écran).
struct OpenedDevice: Identifiable, Hashable {
    let id: String
}

/// Une ligne, jamais coupée : taille idéale (côte à côte) ou légèrement réduite (l'un sous l'autre).
private struct BadgeFit: ViewModifier {
    let fixed: Bool
    func body(content: Content) -> some View {
        if fixed {
            content.lineLimit(1).fixedSize()
        } else {
            content.lineLimit(1).minimumScaleFactor(0.75)
        }
    }
}

/// 1.26 — Ce que NeoHome sait d'un volet : son ouverture (0 = fermé, 100 = grand ouvert) et s'il bouge.
struct CoverState: Equatable {
    enum Motion: Equatable { case up, down, still }
    /// Ce que ferme le volet : porte-fenêtre (haute, jusqu'au sol), fenêtre, petite fenêtre (WC, lucarne).
    enum Shape: String, Equatable { case door, window, small }

    var position: Int?
    var target: Int?
    var motion: Motion
    var shape: Shape = .window
    /// Hauteur de l'ouverture (% de la plus haute de la maison) ; nil → hauteur habituelle de sa forme.
    var heightPct: Double?
    /// Temps de course complet mesuré par le serveur ; nil tant qu'aucune manœuvre ne l'a donné.
    var travelS: Double?
    /// La passerelle a déjà donné des positions de passage pour ce volet.
    var live = false

    /// `moving` : « opening », « closing » ou « stopped », tel qu'annoncé par le volet (HomeKit, Zigbee…).
    /// `targetFresh` : l'ordre vient d'être donné. Un volet qui dit « arrêté » alors qu'il n'a pas encore
    /// atteint un ordre tout récent est en route : beaucoup de passerelles ne signalent le mouvement qu'à l'arrivée.
    init(position: Double?, target: Double?, moving: String?, targetFresh: Bool = false) {
        func pct(_ v: Double?) -> Int? { v.map { Int(min(100, max(0, $0.rounded()))) } }
        let p = pct(position)
        let t = pct(target)
        self.position = p
        self.target = t
        var toward: Motion?
        if let p, let t, t != p { toward = t > p ? .up : .down }
        switch moving {
        case "opening": motion = .up
        case "closing": motion = .down
        case "stopped": motion = targetFresh ? (toward ?? .still) : .still
        default: motion = toward ?? .still
        }
    }

    init(_ d: NeoDevice, now: Date = Date()) {
        let fresh = d.readingsAt?["positionTarget"].map { now.timeIntervalSince(Fmt.date(ms: $0)) < 120 } ?? false
        self.init(position: d.number("position"), target: d.number("positionTarget"), moving: d.readings?["moving"]?.string, targetFresh: fresh)
        shape = d.cover?.shape.flatMap(Shape.init(rawValue:)) ?? Self.guessShape(name: d.name, room: d.room)
        travelS = d.cover?.travelS
        heightPct = d.cover?.heightPct
        live = d.cover?.live ?? false
    }

    /// Comme le serveur : « porte-fenêtre », « baie » → porte-fenêtre ; « WC », « toilettes », « lucarne » → petite.
    static func guessShape(name: String, room: String) -> Shape {
        let s = "\(name) \(room)".folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "fr_FR")).lowercased()
        if s.range(of: #"porte[- ]?fenetre|baie|coulissant"#, options: .regularExpression) != nil { return .door }
        if s.range(of: #"\b(wc|toilettes?|lucarne|vasistas|petite?)\b"#, options: .regularExpression) != nil { return .small }
        return .window
    }

    /// En grand : « Fermé », « Ouvert », « 40 % ».
    var headline: String {
        guard let p = position else { return "–" }
        return p == 0 ? tr("Fermé") : p == 100 ? tr("Ouvert") : "\(p) %"
    }

    /// Dessous : « En montée… », « En descente jusqu'à 40 %… », « Entrouvert ».
    var label: String {
        var goal = ""
        if let t = target, t > 0, t < 100, t != position { goal = tr(" jusqu'à \(t) %") }
        switch motion {
        case .up: return tr("En montée\(goal)…")
        case .down: return tr("En descente\(goal)…")
        case .still:
            guard let p = position else { return tr("Position inconnue") }
            return p == 0 ? tr("Volet baissé") : p == 100 ? tr("Volet levé") : tr("Entrouvert")
        }
    }

    /// Pour une vignette : « Fermé », « Ouvert à 40 % ». Le mouvement, c'est le dessin animé qui le montre.
    var summary: String {
        guard let p = position else { return tr("Volet") }
        return p == 0 ? tr("Fermé") : p == 100 ? tr("Ouvert") : tr("Ouvert à \(p) %")
    }

    /// Où le dessin doit aller : la destination d'un ordre en cours, sinon la position relevée.
    var goal: Double {
        if motion != .still, let t = target, t != position { return Double(t) }
        return Double(position ?? 100)
    }

    /// Il bouge sans destination connue (télécommande au mur) : le dessin ondule dans son sens.
    var wanders: Motion? {
        guard motion != .still else { return nil }
        if let t = target, t != position { return nil }
        return motion
    }
}

/// 1.26 — Volet roulant (passerelle Bubendorff iDiamant par HomeKit, volet Zigbee…) : la position en permanence,
/// le volet dessiné qui monte ou descend pendant qu'il bouge, Monter / Stop / Descendre, et un curseur.
struct CoverCard: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    let controlEnabled: Bool
    let onChanged: () async -> Void

    @State private var sending = false
    /// Pendant qu'on fait glisser le curseur, c'est sa valeur qui s'affiche, pas le dernier relevé.
    @State private var dragging: Double?
    /// Le dernier ordre donné d'ici : « En montée / En descente » s'affiche tout de suite, sans attendre le volet.
    @State private var ordered: Int?
    @State private var orderedAt: Date?

    private var state: CoverState {
        var s = CoverState(device)
        if let o = ordered, let at = orderedAt, Date().timeIntervalSince(at) < 90, let p = s.position, o != p, s.motion == .still {
            s.target = o
            s.motion = o > p ? .up : .down
        }
        return s
    }

    var body: some View {
        let s = state
        let shown = dragging ?? Double(s.position ?? 0)
        let off = !controlEnabled || device.isDead || sending
        VStack(alignment: .leading, spacing: 16) {
            HStack(alignment: .firstTextBaseline) {
                Text(device.name)
                    .font(NeoStyle.display(.title3))
                    .foregroundStyle(NeoStyle.ink)
                    .lineLimit(1)
                Spacer(minLength: 8)
                if let modelName = device.model {
                    Text(modelName)
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink3)
                        .lineLimit(1)
                }
            }
            HStack(spacing: 20) {
                // 1.26 : le volet dessiné à sa vraie position ; pendant un ordre, il glisse vers sa destination.
                ShutterTile(state: s, preview: dragging, dead: device.isDead, size: 104)
                VStack(alignment: .leading, spacing: 6) {
                    Text(dragging.map { "\(Int($0)) %" } ?? s.headline)
                        .font(.system(size: 44, weight: .bold, design: .rounded))
                        .monospacedDigit()
                        .foregroundStyle(NeoStyle.ink)
                        .contentTransition(.numericText())
                    if s.motion == .still {
                        Text(s.label)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink2)
                    }
                }
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
            .accessibilityLabel("\(device.name) : \(s.headline), \(s.label)")

            HStack(spacing: 10) {
                // Pendant qu'il bouge, le sens inverse reste possible (demi-tour).
                key(tr("Monter"), symbol: "chevron.up", disabled: off || (s.position == 100 && s.motion != .down)) { await move(to: 100) }
                key(tr("Stop"), symbol: "stop.fill", disabled: off || device.controls?.cover?.stop == false) { await stop() }
                key(tr("Descendre"), symbol: "chevron.down", disabled: off || (s.position == 0 && s.motion != .up)) { await move(to: 0) }
            }

            VStack(alignment: .leading, spacing: 6) {
                HStack {
                    Text(tr("Ouverture"))
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink3)
                    Spacer()
                    Text("\(Int(shown)) %")
                        .font(.footnote.weight(.semibold))
                        .monospacedDigit()
                        .foregroundStyle(NeoStyle.ink2)
                }
                Slider(
                    value: Binding(get: { shown }, set: { dragging = $0 }),
                    in: 0...100,
                    step: 5,
                    onEditingChanged: { editing in
                        guard !editing, let v = dragging else { return }
                        Task { @MainActor in
                            await move(to: Int(v))
                            dragging = nil
                        }
                    }
                )
                .tint(NeoStyle.amber)
                .disabled(off)
                .accessibilityLabel(tr("Ouverture de \(device.name)"))
                .accessibilityValue("\(Int(shown)) %")
            }
            Text(tr("0 % : volet fermé · 100 % : grand ouvert"))
                .font(.caption2)
                .foregroundStyle(NeoStyle.ink3)
        }
        .neoCard()
        .animation(.spring(duration: 0.35, bounce: 0), value: s)
        // Tant qu'il bouge, on relit souvent : la position et « En montée / En descente » suivent en direct.
        .task(id: s.motion) {
            guard s.motion != .still else { return }
            for _ in 0..<60 {
                try? await Task.sleep(nanoseconds: 1_500_000_000)
                if Task.isCancelled { return }
                await onChanged()
            }
        }
    }

    private func key(_ title: String, symbol: String, disabled: Bool, action: @escaping () async -> Void) -> some View {
        Button {
            Task { @MainActor in await action() }
        } label: {
            VStack(spacing: 4) {
                Image(systemName: symbol)
                    .font(.system(size: 20, weight: .bold))
                Text(title)
                    .font(.caption.weight(.semibold))
            }
            .frame(maxWidth: .infinity, minHeight: 58)
            .foregroundStyle(NeoStyle.ink)
            .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(NeoStyle.panel2.opacity(0.75)))
            .overlay(RoundedRectangle(cornerRadius: 16, style: .continuous).stroke(Color.white.opacity(0.1), lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .disabled(disabled)
        .opacity(disabled ? 0.45 : 1)
        .accessibilityLabel("\(title) \(device.name)")
    }

    private func move(to target: Int) async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        if await model.moveCover(device: device.id, to: target) {
            ordered = target
            orderedAt = Date()
            await onChanged()
        }
    }

    private func stop() async {
        guard !sending else { return }
        sending = true
        defer { sending = false }
        if await model.moveCover(device: device.id, stop: true) {
            ordered = nil
            orderedAt = nil
            await onChanged()
        }
    }
}
