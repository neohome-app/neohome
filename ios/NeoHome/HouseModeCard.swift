import SwiftUI

/// Mode de la maison : Présent, Absent, Hors-gel, et « Arrivée prévue ».
/// Posé dans la carte d'état de l'accueil (pas de cadre à lui).
struct HouseModeControls: View {
    @Environment(AppModel.self) private var model
    let mode: HouseModeState
    @State private var arrivalOpen = DemoMode.flag("-openArrival")

    init(mode: HouseModeState) {
        self.mode = mode
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                ForEach(HouseModeKind.allCases) { kind in
                    Button {
                        Haptics.tap()
                        Task { @MainActor in await model.setMode(kind) }
                    } label: {
                        VStack(spacing: 4) {
                            Image(systemName: kind.symbol)
                                .accessibilityHidden(true)
                            Text(kind == .frost ? tr("Hors-gel", "court") : kind.label)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }
                    }
                    // Le mode touché s'allume tout de suite, sans attendre la réponse du serveur.
                    .buttonStyle(NeoChipStyle(selected: model.shownMode(mode.kind) == kind, tint: kind == .frost ? NeoStyle.glacier : NeoStyle.ember))
                    .disabled(model.busy)
                    .accessibilityLabel(tr("Maison en \(kind.label)"))
                    .accessibilityAddTraits(model.shownMode(mode.kind) == kind ? .isSelected : [])
                }
            }

            if let arrival = mode.arrival {
                // Le compte à rebours avance tout seul, sans attendre un rafraîchissement.
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    arrivalBlock(arrival: Fmt.date(ms: arrival), now: context.date)
                }
            } else if let arriving = mode.arrivingAt, Fmt.date(ms: arriving) > Date() {
                TimelineView(.periodic(from: .now, by: 30)) { context in
                    preheatBlock(arrival: Fmt.date(ms: arriving), now: context.date)
                }
            } else {
                // Pas d'arrivée : une ligne discrète, et l'explication du mode derrière « ⓘ ».
                HStack(spacing: 4) {
                    Button {
                        arrivalOpen = true
                    } label: {
                        HStack(spacing: 8) {
                            Image(systemName: "airplane.arrival")
                                .foregroundStyle(NeoStyle.glacier)
                                .accessibilityHidden(true)
                            Text(tr("Arrivée prévue"))
                                .foregroundStyle(NeoStyle.ink)
                            Spacer(minLength: 4)
                            Text(tr("Aucune"))
                                .foregroundStyle(NeoStyle.ink3)
                            Chevron()
                        }
                        .font(.subheadline.weight(.semibold))
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(PressableStyle())
                    .accessibilityLabel(tr("Arrivée prévue : aucune"))
                    .accessibilityHint(tr("Programme le réchauffage de la maison avant ton retour"))
                    InfoButton(HeatingText.houseMode(mode))
                }
            }
        }
        .sheet(isPresented: $arrivalOpen) {
            ArrivalSheet(current: mode)
        }
    }

    /// Arrivée programmée : jour et heure, temps restant, début du préchauffage, modifier ou annuler.
    private func arrivalBlock(arrival: Date, now: Date) -> some View {
        let heatAt = arrival.addingTimeInterval(-(mode.preheatMinutes ?? 240) * 60)
        let until = heatAt > now ? tr(" (dans \(Fmt.countdown(heatAt.timeIntervalSince(now))))") : ""
        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(tr("Arrivée \(Fmt.when(arrival, now: now))"))
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(NeoStyle.ink)
                    Text(tr("\(mode.kind.label) jusqu'au préchauffage \(Fmt.when(heatAt, now: now))\(until)"))
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 8)
                countdownColumn(arrival: arrival, now: now)
            }
            HStack(spacing: 8) {
                Button(tr("Modifier")) { arrivalOpen = true }
                    .buttonStyle(NeoChipStyle(selected: false, tint: NeoStyle.glacier))
                Button(tr("Annuler l'arrivée")) {
                    Haptics.tap()
                    Task { @MainActor in await model.cancelArrival(mode) }
                }
                .buttonStyle(NeoChipStyle(selected: false, tint: NeoStyle.alert))
            }
            .disabled(model.busy)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14).fill(NeoStyle.glacierSoft))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(NeoStyle.glacier.opacity(0.5), lineWidth: 1))
    }

    /// Préchauffage en cours : la maison est repassée en Présent, l'arrivée approche.
    private func preheatBlock(arrival: Date, now: Date) -> some View {
        HStack(alignment: .top) {
            VStack(alignment: .leading, spacing: 2) {
                Text(tr("Préchauffage en cours"))
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(NeoStyle.ink)
                Text(tr("Arrivée \(Fmt.when(arrival, now: now))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
            }
            Spacer(minLength: 8)
            countdownColumn(arrival: arrival, now: now)
        }
        .padding(12)
        .background(RoundedRectangle(cornerRadius: 14).fill(NeoStyle.emberSoft))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(NeoStyle.ember.opacity(0.5), lineWidth: 1))
    }

    private func countdownColumn(arrival: Date, now: Date) -> some View {
        VStack(alignment: .trailing, spacing: 0) {
            Text(Fmt.countdown(arrival.timeIntervalSince(now)))
                .font(NeoStyle.display(.title3))
                .foregroundStyle(NeoStyle.ink)
                .monospacedDigit()
                .lineLimit(1)
            Text(tr("avant l'arrivée"))
                .font(.caption)
                .foregroundStyle(NeoStyle.ink2)
        }
        .accessibilityElement(children: .combine)
    }
}

/// « Arrivée prévue » : la maison reste en Hors-gel (ou Absent) jusqu'au préchauffage.
struct ArrivalSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let current: HouseModeState
    @State private var date: Date
    @State private var preheatHours: Double
    @State private var waiting: HouseModeKind

    init(current: HouseModeState) {
        self.current = current
        let calendar = Calendar.current
        let tomorrow = calendar.date(byAdding: .day, value: 1, to: Date()) ?? Date()
        let evening = calendar.date(bySettingHour: 18, minute: 0, second: 0, of: tomorrow) ?? tomorrow
        let start = current.arrival.map { Fmt.date(ms: $0) } ?? evening
        _date = State(initialValue: start > Date() ? start : evening)
        _preheatHours = State(initialValue: ((current.preheatMinutes ?? 240) / 60 * 2).rounded() / 2)
        _waiting = State(initialValue: current.kind == .away ? .away : .frost)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    DatePicker(tr("Arrivée"), selection: $date, in: Date()..., displayedComponents: [.date, .hourAndMinute])
                        .environment(\.locale, L10n.locale)
                } header: {
                    Text(tr("Quand arrives-tu ?"))
                } footer: {
                    Text(tr("La maison reste protégée, puis se réchauffe avant ton arrivée."))
                }

                Section {
                    Stepper(value: $preheatHours, in: 0...24, step: 0.5) {
                        Text(preheatHours == 0 ? tr("Pas de préchauffage") : tr("\(Fmt.number(preheatHours, compact: true)) h avant"))
                    }
                    .accessibilityValue(tr("\(Fmt.number(preheatHours, compact: true)) heures"))
                } header: {
                    Text(tr("Préchauffer"))
                }

                Section {
                    Picker(tr("En attendant"), selection: $waiting) {
                        Text(tr("Hors-gel")).tag(HouseModeKind.frost)
                        Text(tr("Absent (Éco)")).tag(HouseModeKind.away)
                    }
                    .pickerStyle(.segmented)
                } header: {
                    Text(tr("En attendant"))
                }

                Section {
                    Button {
                        let date = date
                        let waiting = waiting
                        let hours = preheatHours
                        Task { @MainActor in
                            await model.planArrival(at: date, waitingIn: waiting, preheatHours: hours)
                            dismiss()
                        }
                    } label: {
                        Text(current.arrival == nil ? tr("Programmer l'arrivée") : tr("Enregistrer la modification"))
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(model.busy)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                }
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(tr("Arrivée prévue"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Annuler")) { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
    }
}
