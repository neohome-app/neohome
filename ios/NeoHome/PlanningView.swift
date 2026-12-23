import SwiftUI

/// Planning : les quatre températures, le programme de chaque pièce, et les programmes de la semaine.
/// Le mode de la maison reste sur l'accueil.
struct PlanningView: View {
    @Environment(AppModel.self) private var model
    @State private var temps: PresetTemps?
    @State private var editing: HeatingProgram?
    @State private var isNew = false
    @State private var demoOpened = false

    var body: some View {
        let heating = model.heating
        NeoScreen {
            if let heating {
                tempsCard(heating)
                roomsCard(heating)
                programsSection(heating)
            } else if !model.offline {
                LoadingNote(text: tr("Lecture du planning…"))
            }
        }
        .navigationTitle(tr("Planning"))
        .refreshable { await model.refresh() }
        .task {
            await model.refresh()
            if temps == nil { temps = model.heating?.temps }
            openDemoProgram()
        }
        .sheet(item: $editing) { program in
            ProgramEditorView(program: program, isNew: isNew, usedBy: usedBy(program.id, heating: model.heating))
        }
    }

    private func openDemoProgram() {
        guard !demoOpened, let id = DemoMode.value(after: "-openProgram") else { return }
        demoOpened = true
        if let program = model.heating?.programs?.first(where: { $0.id == id }) {
            isNew = false
            editing = program
        }
    }

    private func usedBy(_ id: String, heating: HeatingOverview?) -> [String] {
        (heating?.rooms ?? []).filter { $0.programId == id }.map { $0.name ?? $0.room }
    }

    // MARK: Les quatre températures

    private func tempsCard(_ heating: HeatingOverview) -> some View {
        let saved = heating.temps
        let shown = temps ?? saved
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle(tr("Les quatre températures"), subtitle: tr("Communes à toute la maison"))
            if let shown {
                ForEach(Preset.allCases) { preset in
                    Stepper(value: Binding(get: { shown.value(preset) }, set: { temps = shown.with(preset, $0) }),
                            in: Planning.range(preset), step: 0.5) {
                        HStack(spacing: 8) {
                            Image(systemName: preset.symbol)
                                .foregroundStyle(NeoStyle.presetColor(preset))
                                .frame(width: 22)
                                .accessibilityHidden(true)
                            Text(preset.label)
                                .foregroundStyle(NeoStyle.ink)
                            Spacer()
                            Text(Fmt.temperature(shown.value(preset)))
                                .font(.headline)
                                .foregroundStyle(NeoStyle.ink)
                                .contentTransition(.numericText())
                        }
                    }
                    .accessibilityLabel(preset.label)
                    .accessibilityValue(Fmt.temperature(shown.value(preset)))
                }
                if let temps, temps != saved {
                    Button {
                        Task { @MainActor in
                            let ok = await model.act(tr("Températures enregistrées")) {
                                try await model.api.savePresets(temps)
                            }
                            if ok { self.temps = model.heating?.temps }
                        }
                    } label: {
                        Text(tr("Enregistrer les températures"))
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(model.busy)
                }
            }
        }
        .neoCard()
    }

    // MARK: Pièces

    private func roomsCard(_ heating: HeatingOverview) -> some View {
        let rooms = (heating.rooms ?? []).filter { ($0.heaters ?? 0) > 0 }
        let programs = heating.programs ?? []
        return VStack(alignment: .leading, spacing: 10) {
            SectionTitle(tr("Pièces"))
            ForEach(rooms, id: \.room) { room in
                HStack(spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(room.name ?? room.room)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink)
                        Text(roomLine(room))
                            .font(.caption)
                            .foregroundStyle(room.lastError == nil ? NeoStyle.ink2 : NeoStyle.amber)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 8)
                    Menu {
                        Button(tr("Manuel (pas de planning)")) { assign(room.room, nil, name: nil) }
                        ForEach(programs) { program in
                            Button(program.name) { assign(room.room, program.id, name: program.name) }
                        }
                    } label: {
                        HStack(spacing: 4) {
                            Text(room.programName ?? tr("Manuel"))
                                .font(.subheadline.weight(.semibold))
                            Image(systemName: "chevron.up.chevron.down")
                                .font(.caption2)
                        }
                        .foregroundStyle(NeoStyle.ember)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(Capsule().fill(NeoStyle.emberSoft))
                    }
                    .disabled(model.busy)
                    .accessibilityLabel(tr("Programme de \(room.name ?? room.room) : \(room.programName ?? tr("manuel"))"))
                }
                .padding(.vertical, 4)
            }
        }
        .neoCard()
    }

    private func roomLine(_ room: RoomHeatingView) -> String {
        var text: String
        if let target = room.target {
            text = "\(HeatingText.source(target)) · \(target.frost ? "hors-gel" : Fmt.temperature(target.setpoint, compact: true))"
            if let next = target.next {
                text += tr(" · puis \(Preset.label(for: next.preset)) \(Fmt.when(Fmt.date(ms: next.at)))")
            }
        } else {
            text = tr("Réglage manuel")
        }
        if let error = room.lastError, !error.isEmpty { text += " · ⚠︎ \(error)" }
        return text
    }

    private func assign(_ room: String, _ programId: String?, name: String?) {
        Haptics.tap()
        Task { @MainActor in
            await model.act(name.map { tr("Programme « \($0) » appliqué") } ?? tr("Pièce en réglage manuel")) {
                try await model.api.assignProgram(room: room, programId: programId)
                model.roomViews[room] = nil
            }
        }
    }

    // MARK: Programmes

    private func programsSection(_ heating: HeatingOverview) -> some View {
        let programs = heating.programs ?? []
        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                SectionTitle(tr("Programmes"))
                Button {
                    let base = programs.first(where: { $0.id == "chambre" }) ?? programs.first
                    isNew = true
                    editing = HeatingProgram(id: "nouveau-\(UUID().uuidString)", name: tr("Nouveau programme"), days: base?.days ?? [:])
                } label: {
                    Label(tr("Nouveau"), systemImage: "plus")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(NeoStyle.ember)
                .disabled(model.busy)
            }
            ForEach(programs) { program in
                Button {
                    isNew = false
                    editing = program
                } label: {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack {
                            Text(program.name)
                                .font(.headline)
                                .foregroundStyle(NeoStyle.ink)
                            Spacer()
                            Image(systemName: "pencil")
                                .foregroundStyle(NeoStyle.ink3)
                                .accessibilityHidden(true)
                        }
                        let rooms = usedBy(program.id, heating: heating)
                        Text(rooms.isEmpty ? tr("Aucune pièce") : rooms.joined(separator: ", "))
                            .font(.caption)
                            .foregroundStyle(NeoStyle.ink2)
                        WeekBars(program: program)
                    }
                    .neoCard(padding: 14)
                }
                .buttonStyle(PressableStyle())
                .accessibilityHint(tr("Modifier les horaires"))
            }
            PresetLegend()
        }
    }
}

/// Légende des quatre couleurs.
struct PresetLegend: View {
    var body: some View {
        HStack(spacing: 12) {
            ForEach(Preset.allCases) { preset in
                HStack(spacing: 5) {
                    RoundedRectangle(cornerRadius: 2)
                        .fill(NeoStyle.presetColor(preset))
                        .frame(width: 12, height: 8)
                    Text(preset.label)
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink2)
                }
            }
            Spacer(minLength: 0)
        }
        .accessibilityHidden(true)
    }
}

/// La semaine en sept barres colorées (WeekBars du web).
struct WeekBars: View {
    let program: HeatingProgram
    var compact = false

    var body: some View {
        VStack(spacing: compact ? 3 : 5) {
            ForEach(1...7, id: \.self) { day in
                DayBar(program: program, day: day, height: compact ? 8 : 12)
            }
            if !compact {
                HStack {
                    Text("0 h")
                    Spacer()
                    Text("6 h")
                    Spacer()
                    Text("12 h")
                    Spacer()
                    Text("18 h")
                    Spacer()
                    Text("24 h")
                }
                .font(.caption2)
                .foregroundStyle(NeoStyle.ink3)
                .padding(.leading, 36)
                .accessibilityHidden(true)
            }
        }
    }
}

/// Une journée : libellé et bandes colorées.
struct DayBar: View {
    let program: HeatingProgram
    let day: Int
    var height: CGFloat = 12
    var showsLabel = true

    var body: some View {
        let segments = Planning.segments(program, day: day)
        HStack(spacing: 6) {
            if showsLabel {
                Text(Planning.dayShort[day - 1])
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink2)
                    .frame(width: 30, alignment: .leading)
            }
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    RoundedRectangle(cornerRadius: 3).fill(NeoStyle.background2)
                    ForEach(segments, id: \.self) { s in
                        Rectangle()
                            .fill(NeoStyle.presetColor(s.preset))
                            .frame(width: geo.size.width * CGFloat(s.to - s.from) / 1440)
                            .offset(x: geo.size.width * CGFloat(s.from) / 1440)
                    }
                }
                .clipShape(RoundedRectangle(cornerRadius: 3))
            }
            .frame(height: height)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Planning.dayNames[day - 1])
        .accessibilityValue(segments.map { "\(Planning.hhmm($0.from)) \($0.preset.label)" }.joined(separator: ", "))
    }
}

// MARK: - Modifier un programme

struct ProgramEditorView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var program: HeatingProgram
    @State private var confirmDelete = false
    private let isNew: Bool
    private let usedBy: [String]

    init(program: HeatingProgram, isNew: Bool, usedBy: [String]) {
        _program = State(initialValue: program)
        self.isNew = isNew
        self.usedBy = usedBy
    }

    var body: some View {
        NavigationStack {
            List {
                Section {
                    TextField(tr("Nom du programme"), text: $program.name)
                        .foregroundStyle(NeoStyle.ink)
                        .listRowBackground(NeoStyle.panel)
                } header: {
                    Text(tr("Nom"))
                } footer: {
                    if !usedBy.isEmpty {
                        Text(tr("Suivi par : \(usedBy.joined(separator: ", "))"))
                    }
                }
                Section {
                    ForEach(1...7, id: \.self) { day in
                        NavigationLink {
                            DayEditorView(program: $program, day: day)
                        } label: {
                            VStack(alignment: .leading, spacing: 6) {
                                HStack {
                                    Text(Planning.dayNames[day - 1])
                                        .foregroundStyle(NeoStyle.ink)
                                    Spacer()
                                    Text(daySummary(day))
                                        .font(.caption)
                                        .foregroundStyle(NeoStyle.ink3)
                                        .lineLimit(1)
                                }
                                DayBar(program: program, day: day, height: 10, showsLabel: false)
                            }
                            .padding(.vertical, 2)
                        }
                        .listRowBackground(NeoStyle.panel)
                    }
                } header: {
                    Text(tr("Horaires"))
                }
                Section {
                    PresetLegend()
                        .listRowBackground(Color.clear)
                }
                if !isNew {
                    Section {
                        Button(role: .destructive) {
                            confirmDelete = true
                        } label: {
                            Label(tr("Supprimer le programme"), systemImage: "trash")
                        }
                        .listRowBackground(NeoStyle.panel)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(isNew ? tr("Nouveau programme") : tr("Modifier le programme"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Annuler")) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(tr("Enregistrer")) { save() }
                        .disabled(model.busy || program.name.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
            .confirmationDialog(tr("Supprimer « \(program.name) » ?"), isPresented: $confirmDelete, titleVisibility: .visible) {
                Button(tr("Supprimer"), role: .destructive) { remove() }
                Button(tr("Annuler"), role: .cancel) {}
            } message: {
                Text(usedBy.isEmpty ? tr("Aucune pièce ne le suit.") : tr("Les pièces qui le suivent passeront en réglage manuel."))
            }
        }
    }

    private func daySummary(_ day: Int) -> String {
        let slots = Planning.sorted(program.slots(day))
        if slots.isEmpty { return tr("comme la veille") }
        return slots.map { "\($0.at) \($0.presetValue.label)" }.joined(separator: " · ")
    }

    private func save() {
        let body = ProgramBody(name: program.name.trimmingCharacters(in: .whitespaces), days: program.days)
        let id: String? = isNew ? nil : program.id
        Task { @MainActor in
            let ok = await model.act(tr("Programme enregistré")) {
                try await model.api.saveProgram(id: id, body)
            }
            if ok { dismiss() }
        }
    }

    private func remove() {
        let id = program.id
        Task { @MainActor in
            let ok = await model.act(tr("Programme supprimé")) {
                try await model.api.deleteProgram(id)
                model.roomViews = [:]
            }
            if ok { dismiss() }
        }
    }
}

/// Les horaires d'une journée : à chaque heure, la pièce passe au réglage choisi.
struct DayEditorView: View {
    @Environment(\.dismiss) private var dismiss
    @Binding var program: HeatingProgram
    let day: Int
    @State private var slots: [EditableSlot]
    @State private var copyTo: Set<Int> = []

    struct EditableSlot: Identifiable {
        let id = UUID()
        var time: Date
        var preset: Preset
    }

    init(program: Binding<HeatingProgram>, day: Int) {
        _program = program
        self.day = day
        let start = Calendar.current.startOfDay(for: Date())
        let list = Planning.sorted(program.wrappedValue.slots(day)).map { slot in
            EditableSlot(time: start.addingTimeInterval(Double(Planning.minutes(slot.at) ?? 0) * 60), preset: slot.presetValue)
        }
        _slots = State(initialValue: list)
    }

    var body: some View {
        List {
            Section {
                ForEach(slots) { slot in
                    VStack(alignment: .leading, spacing: 8) {
                        HStack {
                            DatePicker(tr("Heure"), selection: timeBinding(slot.id), displayedComponents: .hourAndMinute)
                                .labelsHidden()
                                .environment(\.locale, L10n.locale)
                            Spacer()
                            Button(role: .destructive) {
                                let id = slot.id
                                withAnimation { slots.removeAll { $0.id == id } }
                            } label: {
                                Image(systemName: "trash")
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel(tr("Retirer cet horaire"))
                        }
                        Picker(tr("Réglage"), selection: presetBinding(slot.id)) {
                            ForEach(Preset.allCases) { preset in
                                Text(preset.label).tag(preset)
                            }
                        }
                        .pickerStyle(.segmented)
                    }
                    .padding(.vertical, 4)
                    .listRowBackground(NeoStyle.panel)
                }
                Button {
                    let start = Calendar.current.startOfDay(for: Date())
                    slots.append(EditableSlot(time: start.addingTimeInterval(12 * 3600), preset: .comfort))
                } label: {
                    Label(tr("Ajouter un horaire"), systemImage: "plus")
                }
                .listRowBackground(NeoStyle.panel)
            } header: {
                Text(tr("Horaires"))
            }

            Section {
                ForEach(1...7, id: \.self) { d in
                    if d != day {
                        Toggle(Planning.dayNames[d - 1], isOn: Binding(get: { copyTo.contains(d) }, set: { on in
                            if on { copyTo.insert(d) } else { copyTo.remove(d) }
                        }))
                        .tint(NeoStyle.ember)
                        .listRowBackground(NeoStyle.panel)
                    }
                }
            } header: {
                Text(tr("Copier aussi vers"))
            }
        }
        .scrollContentBackground(.hidden)
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(Planning.dayNames[day - 1])
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(tr("Valider")) { apply() }
            }
        }
    }

    private func timeBinding(_ id: UUID) -> Binding<Date> {
        Binding(get: { slots.first(where: { $0.id == id })?.time ?? Date() }, set: { value in
            if let i = slots.firstIndex(where: { $0.id == id }) { slots[i].time = value }
        })
    }

    private func presetBinding(_ id: UUID) -> Binding<Preset> {
        Binding(get: { slots.first(where: { $0.id == id })?.preset ?? .comfort }, set: { value in
            if let i = slots.firstIndex(where: { $0.id == id }) { slots[i].preset = value }
        })
    }

    private func apply() {
        let calendar = Calendar.current
        let list = slots.map { slot -> ProgramSlot in
            let c = calendar.dateComponents([.hour, .minute], from: slot.time)
            return ProgramSlot(at: Planning.hhmm((c.hour ?? 0) * 60 + (c.minute ?? 0)), preset: slot.preset.rawValue)
        }
        program = Planning.applying(list, to: [day] + copyTo.sorted(), in: program)
        Haptics.tap()
        dismiss()
    }
}
