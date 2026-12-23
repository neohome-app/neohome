import SwiftUI

/// Accueil d'un invité : ses pièces seulement, Confort / Éco et la consigne dans sa fourchette.
/// Ni mode de la maison, ni chaudière, ni alertes (le serveur les refuse de toute façon).
struct GuestHomeView: View {
    @Environment(AppModel.self) private var model
    @State private var showSettings = false
    /// Consigne en cours de réglage (avant envoi), par pièce.
    @State private var pending: [String: Double] = [:]
    @State private var timers: [String: Task<Void, Never>] = [:]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if model.offline {
                        OfflineBanner(lastUpdate: model.lastUpdate)
                    }
                    greeting
                    if let home = model.guestHome {
                        if let outside = home.outside, let t = outside.temperature {
                            outsideCard(outside, temperature: t)
                        }
                        if home.control == false {
                            Text(tr("Le pilotage du chauffage est en pause : tes réglages seront appliqués dès qu'il reprendra."))
                                .font(.subheadline)
                                .foregroundStyle(NeoStyle.amber)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        if home.rooms.isEmpty {
                            Text(tr("Aucune pièce ne t'est encore ouverte. Demande à ton hôte."))
                                .foregroundStyle(NeoStyle.ink2)
                        }
                        ForEach(home.rooms) { room in
                            roomCard(room, home: home)
                        }
                    } else if !model.offline {
                        HStack {
                            Spacer()
                            ProgressView(tr("Chargement…"))
                                .tint(NeoStyle.ember)
                                .foregroundStyle(NeoStyle.ink2)
                            Spacer()
                        }
                        .padding(.top, 60)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.bottom, 24)
            }
            .background(AuroraBackground().ignoresSafeArea())
            .refreshable { await model.refresh() }
            .navigationTitle(model.siteName)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        showSettings = true
                    } label: {
                        Image(systemName: "person.crop.circle")
                    }
                    .accessibilityLabel(tr("Profil et déconnexion"))
                }
            }
            .sheet(isPresented: $showSettings) {
                SettingsView()
            }
        }
    }

    private var greeting: some View {
        var text = tr("Bonjour \(model.user?.name ?? "")")
        if let to = model.guestHome?.validTo ?? model.user?.validTo {
            text += tr(" · ton accès est ouvert jusqu'au \(Fmt.longDate(Fmt.date(ms: to)))")
        }
        return Text(text)
            .font(.subheadline)
            .foregroundStyle(NeoStyle.ink2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.top, 4)
    }

    private func outsideCard(_ outside: Outside, temperature: Double) -> some View {
        HStack(spacing: 12) {
            Image(systemName: Weather.symbol(outside.weatherCode, isDay: outside.isDay ?? true))
                .symbolRenderingMode(.multicolor)
                .font(.title)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(tr("Dehors"))
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(NeoStyle.ink2)
                Text(Weather.label(outside.weatherCode))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
            Spacer()
            Text(Fmt.degrees(temperature))
                .font(NeoStyle.display(.title))
                .foregroundStyle(NeoStyle.thermal(temperature))
        }
        .neoCard(padding: 14)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(tr("Dehors : \(Fmt.temperature(temperature)), \(Weather.label(outside.weatherCode))"))
    }

    private func roomCard(_ room: GuestRoom, home: GuestHomeData) -> some View {
        let shown = pending[room.id] ?? room.setpoint
        let bounds = home.bounds
        let color = NeoStyle.thermal(room.temperature)
        return VStack(alignment: .leading, spacing: 14) {
            HStack {
                Text(room.name)
                    .font(NeoStyle.display(.title3))
                    .foregroundStyle(NeoStyle.ink)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                if room.heating == true {
                    Label(tr("chauffe"), systemImage: "flame.fill")
                        .font(.caption.weight(.bold))
                        .foregroundStyle(NeoStyle.ember)
                }
            }
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(Fmt.temperature(room.temperature))
                    .font(NeoStyle.display(.largeTitle))
                    .foregroundStyle(room.temperature == nil ? NeoStyle.ink3 : color)
                if let h = room.humidity {
                    Text(tr("\(Fmt.percent(h)) d'humidité"))
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
            .accessibilityElement(children: .combine)

            HStack(spacing: 12) {
                stepButton(room, home: home, delta: -0.5, enabled: GuestRules.canDecrease(shown, bounds: bounds))
                VStack(spacing: 2) {
                    Text(tr("Consigne"))
                        .font(.caption.weight(.bold))
                        .foregroundStyle(NeoStyle.ink3)
                    Text(Fmt.temperature(shown))
                        .font(NeoStyle.display(.title))
                        .foregroundStyle(NeoStyle.ink)
                    Text(tr("entre \(Fmt.number(bounds.min, compact: true)) et \(Fmt.temperature(bounds.max, compact: true))"))
                        .font(.caption2)
                        .foregroundStyle(NeoStyle.ink3)
                }
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .combine)
                stepButton(room, home: home, delta: 0.5, enabled: GuestRules.canIncrease(shown, bounds: bounds))
            }

            if let presets = home.presets {
                HStack(spacing: 8) {
                    presetButton(room, preset: .comfort, value: presets.comfort)
                    presetButton(room, preset: .eco, value: presets.eco)
                }
            }

            if let override = room.override {
                VStack(alignment: .leading, spacing: 8) {
                    Text(tr("Réglé à la main jusqu'à \(Fmt.time(Fmt.date(ms: override.until))), puis retour au programme."))
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    Button {
                        Task { @MainActor in await model.backToProgram(room: room.id) }
                    } label: {
                        Label(tr("Revenir au programme"), systemImage: "arrow.uturn.backward")
                    }
                    .buttonStyle(NeoChipStyle(selected: false))
                    .disabled(model.busy)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerL, style: .continuous)
                .fill(LinearGradient(colors: [color.opacity(0.18), NeoStyle.panel], startPoint: .top, endPoint: .bottom))
        )
        .overlay(
            RoundedRectangle(cornerRadius: NeoStyle.cornerL, style: .continuous)
                .stroke(color.opacity(0.3), lineWidth: 1)
        )
    }

    private func stepButton(_ room: GuestRoom, home: GuestHomeData, delta: Double, enabled: Bool) -> some View {
        Button {
            step(room, home: home, delta: delta)
        } label: {
            Image(systemName: delta < 0 ? "minus" : "plus")
                .font(.title2.weight(.bold))
                .frame(width: 56, height: 56)
                .foregroundStyle(NeoStyle.ink)
                .background(Circle().fill(NeoStyle.panel2))
                .overlay(Circle().stroke(NeoStyle.line2, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .disabled(!enabled || model.busy)
        .opacity(enabled ? 1 : 0.4)
        .accessibilityLabel(delta < 0 ? String(tr("Baisser la consigne de \(room.name)")) : String(tr("Monter la consigne de \(room.name)")))
    }

    private func presetButton(_ room: GuestRoom, preset: Preset, value: Double) -> some View {
        Button {
            Haptics.tap()
            timers[room.id]?.cancel()
            pending[room.id] = nil
            Task { @MainActor in
                await model.applyOverride(room: room.id, .preset(preset), message: tr("\(preset.label) jusqu'au prochain créneau"))
            }
        } label: {
            Label("\(preset.label) \(Fmt.temperature(value, compact: true))", systemImage: preset.symbol)
        }
        .buttonStyle(NeoChipStyle(selected: room.override?.preset == preset.rawValue, tint: NeoStyle.presetColor(preset)))
        .disabled(model.busy)
    }

    /// −/+ 0,5 °C, envoyé après une petite pause (on peut appuyer plusieurs fois de suite).
    private func step(_ room: GuestRoom, home: GuestHomeData, delta: Double) {
        Haptics.tap()
        let value = GuestRules.step(current: pending[room.id] ?? room.setpoint, delta: delta, bounds: home.bounds, presets: home.presets)
        pending[room.id] = value
        timers[room.id]?.cancel()
        let roomId = room.id
        timers[roomId] = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 900_000_000)
            if Task.isCancelled { return }
            await model.applyOverride(room: roomId, .setpoint(value), message: tr("Consigne \(Fmt.temperature(value, compact: true)) jusqu'au prochain créneau"))
            pending[roomId] = nil
        }
    }
}
