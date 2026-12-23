import SwiftUI

// 1.33 — mettre NeoHome à jour depuis le téléphone, comme sur le site (Réglages → Système).
// Le serveur fait tout le travail : l'appli demande, puis suit. Au milieu, NeoHome redémarre et ne
// répond plus pendant quelques secondes : ce silence est une étape, pas une panne.

// MARK: - Ce que dit le serveur

/// GET /api/update
struct SystemUpdateInfo: Decodable, Equatable {
    struct Status: Decodable, Equatable {
        var phase: String
        var step: String?
        var message: String?
    }

    var current: String
    var latest: String?
    var updateAvailable: Bool
    var error: String?
    /// La machine accepte-t-elle la demande de l'appli ? (non sous Docker, par exemple)
    var canApply: Bool?
    var mode: String?
    var autoHour: Int?
    var status: Status

    var inProgress: Bool { status.phase == "updating" || status.phase == "checking" }
    var isFinished: Bool { ["ok", "rolledback", "failed"].contains(status.phase) }
    var isAutomatic: Bool { mode == "auto" }
    /// À proposer d'un toucher.
    var isReady: Bool { updateAvailable && latest != nil && canApply == true && !inProgress }

    /// « 0.1.0+202612221823.b44d0f7 » → « b44d0f7 »
    static func short(_ version: String) -> String {
        guard version.contains("+"), let last = version.split(separator: ".").last else { return version }
        return String(last)
    }
}

/// GET /api/update/notes : ce que la mise à jour change.
struct SystemUpdateNotes: Decodable, Equatable {
    struct Note: Decodable, Equatable {
        var date: String
        var title: String
        var items: [String]
    }

    var notes: [Note]
}

struct UpdateModeBody: Encodable {
    let mode: String
}

/// Où en est la mise à jour (mêmes étapes que l'appli web, web/src/lib/updateProgress.ts).
enum UpdateStage: Int, CaseIterable {
    case fetch = 1, install, restart, check

    var label: String {
        switch self {
        case .fetch: return tr("Recherche de la nouvelle version")
        case .install: return tr("Téléchargement et installation")
        case .restart: return tr("Redémarrage de NeoHome")
        case .check: return tr("Vérification que tout répond")
        }
    }

    /// `info` nil : NeoHome ne répond pas. `reached` : l'étape déjà montrée, la barre ne recule jamais.
    static func current(_ info: SystemUpdateInfo?, reached: UpdateStage?) -> UpdateStage? {
        let stage: UpdateStage
        if let info {
            switch info.status.phase {
            case "checking": stage = .check
            case "updating": stage = info.status.step == "install" ? .install : .fetch
            default: return nil
            }
        } else {
            stage = .restart
        }
        guard let reached, reached.rawValue > stage.rawValue else { return stage }
        return reached
    }
}

// MARK: - Suivi

@MainActor
@Observable
final class SystemUpdater {
    enum Outcome: Equatable {
        case done
        case failed(String)
        /// Ni réussite ni échec au bout du temps prévu : on le dit, sans inventer.
        case unknown
        /// Écran quitté, ou autre maison affichée.
        case stopped
    }

    private(set) var info: SystemUpdateInfo?
    private(set) var stage: UpdateStage?
    private(set) var busy = false
    private var following = false
    private var house: URL?

    /// Lit la version de la maison affichée. Un serveur trop ancien ne connaît pas la question : rien à montrer.
    func refresh(_ api: NeoHomeAPI) async {
        if house != api.webBase {
            house = api.webBase
            info = nil
            stage = nil
        }
        if let fresh = try? await api.systemUpdate(), house == api.webBase { info = fresh }
    }

    /// Demande la mise à jour, puis la suit jusqu'au bout.
    func start(_ api: NeoHomeAPI) async throws -> Outcome {
        guard !busy else { return .stopped }
        busy = true
        defer { busy = false }
        try await api.startSystemUpdate()
        stage = .fetch
        return await follow(api)
    }

    /// Suit une mise à jour (6 min au plus). Sert aussi quand elle tourne déjà, lancée d'un autre écran.
    func follow(_ api: NeoHomeAPI, every seconds: Double = 3, tries: Int = 120) async -> Outcome {
        guard !following else { return .stopped }
        following = true
        defer {
            following = false
            stage = nil
        }
        for _ in 0..<tries {
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            if Task.isCancelled || house != api.webBase { return .stopped }
            do {
                let fresh = try await api.systemUpdate()
                guard house == api.webBase else { return .stopped }
                info = fresh
                stage = UpdateStage.current(fresh, reached: stage)
                if fresh.status.phase == "ok" { return .done }
                if fresh.isFinished { return .failed(fresh.status.message ?? tr("La mise à jour a échoué. NeoHome tourne avec la version précédente.")) }
            } catch APIError.unauthorized(let message) {
                return .failed(message.isEmpty ? tr("Reconnecte-toi pour voir le résultat.") : message)
            } catch {
                if Task.isCancelled { return .stopped }
                stage = UpdateStage.current(nil, reached: stage)
            }
        }
        return .unknown
    }

    func setAutomatic(_ on: Bool, _ api: NeoHomeAPI) async throws {
        try await api.setSystemUpdateMode(on ? "auto" : "manual")
        await refresh(api)
    }
}

// MARK: - Réglages → Mise à jour (administrateur)

struct SystemUpdateSection: View {
    @Environment(AppModel.self) private var model
    let updater: SystemUpdater
    @State private var asking = DemoMode.flag("-openUpdate")

    var body: some View {
        if let info = updater.info {
            Section {
                version(info)
                if let stage = updater.stage {
                    progress(stage)
                } else if info.isReady {
                    Button {
                        asking = true
                    } label: {
                        Label(tr("Mettre à jour"), systemImage: "arrow.down.circle.fill")
                            .fontWeight(.semibold)
                    }
                    .tint(NeoStyle.ember)
                    .disabled(updater.busy)
                    .listRowBackground(NeoStyle.panel)
                    .sheet(isPresented: $asking) {
                        SystemUpdateSheet(info: info) { install() }
                    }
                }
                if info.canApply == true, updater.stage == nil {
                    Toggle(tr("Installer toute seule, la nuit"), isOn: Binding(get: { info.isAutomatic }, set: { setAutomatic($0) }))
                        .tint(NeoStyle.ember)
                        .foregroundStyle(NeoStyle.ink)
                        .disabled(model.busy)
                        .listRowBackground(NeoStyle.panel)
                }
            } header: {
                Text(tr("Mise à jour de NeoHome"))
            } footer: {
                if let text = footer(info) { Text(text) }
            }
        }
    }

    private func version(_ info: SystemUpdateInfo) -> some View {
        HStack {
            Text(tr("Version de la maison")).foregroundStyle(NeoStyle.ink2)
            Spacer()
            VStack(alignment: .trailing, spacing: 2) {
                Text(SystemUpdateInfo.short(info.current)).foregroundStyle(NeoStyle.ink)
                if let state = state(info) {
                    Text(state)
                        .font(.footnote)
                        .foregroundStyle(info.updateAvailable ? NeoStyle.ember : NeoStyle.ink3)
                }
            }
        }
        .listRowBackground(NeoStyle.panel)
        .accessibilityElement(children: .combine)
    }

    private func state(_ info: SystemUpdateInfo) -> String? {
        if updater.stage != nil { return tr("mise à jour en cours") }
        if info.updateAvailable, let latest = info.latest { return tr("\(SystemUpdateInfo.short(latest)) disponible") }
        // Sans la mise à jour depuis l'appli (Docker), le serveur ne sait pas s'il est à jour : on ne le dit pas.
        guard info.canApply == true else { return nil }
        return info.error == nil ? tr("à jour") : tr("vérification impossible")
    }

    private func progress(_ stage: UpdateStage) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ProgressView(value: Double(stage.rawValue), total: Double(UpdateStage.allCases.count))
                .tint(NeoStyle.ember)
            Text("\(stage.rawValue)/\(UpdateStage.allCases.count) · \(stage.label)…")
                .font(.footnote)
                .foregroundStyle(NeoStyle.ink2)
        }
        .padding(.vertical, 4)
        .listRowBackground(NeoStyle.panel)
        .accessibilityElement(children: .combine)
    }

    private func footer(_ info: SystemUpdateInfo) -> String? {
        if updater.stage != nil { return tr("NeoHome ne répond plus pendant son redémarrage, c'est normal.") }
        if info.canApply != true { return info.updateAvailable ? tr("Sur cette machine, la mise à jour ne se lance pas depuis l'appli.") : nil }
        if info.isAutomatic { return tr("Vers \(info.autoHour ?? 4) h du matin. Si la nouvelle version ne démarre pas, l'ancienne revient toute seule.") }
        return nil
    }

    private func install() {
        let api = model.api
        Task { @MainActor in
            do {
                SystemUpdateSection.tell(try await updater.start(api), model)
            } catch {
                model.show(error.userMessage, isError: true)
            }
        }
    }

    private func setAutomatic(_ on: Bool) {
        let api = model.api
        Task { @MainActor in
            do {
                try await updater.setAutomatic(on, api)
            } catch {
                model.show(error.userMessage, isError: true)
            }
        }
    }

    static func tell(_ outcome: SystemUpdater.Outcome, _ model: AppModel) {
        switch outcome {
        case .done: model.show(tr("NeoHome est à jour"), isError: false)
        case .failed(let message): model.show(message, isError: true)
        case .unknown: model.show(tr("NeoHome ne répond pas encore. Reviens voir dans quelques minutes."), isError: true)
        case .stopped: break
        }
    }
}

/// Avant d'installer : ce qui change, et ce qui va se passer.
struct SystemUpdateSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let info: SystemUpdateInfo
    let install: () -> Void
    @State private var notes: SystemUpdateNotes?
    @State private var loading = true

    var body: some View {
        NavigationStack {
            List {
                if loading {
                    ProgressView().tint(NeoStyle.ember).listRowBackground(NeoStyle.panel)
                } else if let list = notes?.notes, !list.isEmpty {
                    ForEach(Array(list.enumerated()), id: \.offset) { _, note in
                        Section {
                            ForEach(Array(note.items.enumerated()), id: \.offset) { _, item in
                                Text(item)
                                    .font(.subheadline)
                                    .foregroundStyle(NeoStyle.ink)
                                    .listRowBackground(NeoStyle.panel)
                            }
                        } header: {
                            Text(note.title)
                        }
                    }
                } else {
                    Text(tr("Des corrections et des améliorations."))
                        .foregroundStyle(NeoStyle.ink)
                        .listRowBackground(NeoStyle.panel)
                }
                Section {
                    Button {
                        dismiss()
                        install()
                    } label: {
                        Text(tr("Installer maintenant"))
                            .fontWeight(.semibold)
                            .frame(maxWidth: .infinity)
                    }
                    .tint(NeoStyle.ember)
                    .listRowBackground(NeoStyle.panel)
                } footer: {
                    Text(tr("Deux à trois minutes. NeoHome redémarre au milieu : l'appli ne répond plus un court moment. Si la nouvelle version ne démarre pas, l'ancienne revient toute seule."))
                }
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(tr("Mise à jour"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Plus tard")) { dismiss() }
                }
            }
            .task {
                // La liste est un plus : sans elle, on peut quand même installer.
                notes = try? await model.api.systemUpdateNotes()
                loading = false
            }
        }
    }
}

// MARK: - Maison de démonstration

extension DemoAPI {
    private static let demoFrom = "0.1.0+202612191520.d10117f"
    private static let demoTo = "0.1.0+202612221823.b44d0f7"

    /// Une mise à jour jouée en accéléré, avec son silence au redémarrage.
    func systemUpdate() async throws -> SystemUpdateInfo {
        var info = SystemUpdateInfo(current: DemoAPI.demoFrom, latest: DemoAPI.demoTo, updateAvailable: true, canApply: true,
                                    mode: demoUpdateMode, autoHour: 4, status: .init(phase: "idle"))
        guard let start = demoUpdateStart else { return info }
        switch Date().timeIntervalSince(start) {
        case ..<4: info.status = .init(phase: "updating", step: "fetch")
        case ..<10: info.status = .init(phase: "updating", step: "install")
        case ..<14: throw APIError.offline
        case ..<18: info.status = .init(phase: "checking")
        default:
            info.current = DemoAPI.demoTo
            info.updateAvailable = false
            info.status = .init(phase: "ok")
        }
        return info
    }

    func systemUpdateNotes() async throws -> SystemUpdateNotes {
        SystemUpdateNotes(notes: [.init(date: "2026-12-22", title: tr("Une maison plus sûre"), items: [tr("Les volets reviennent plus vite après une coupure"), tr("L'appli s'ouvre plus rapidement")])])
    }

    func startSystemUpdate() async throws {
        demoUpdateStart = Date()
    }

    func setSystemUpdateMode(_ mode: String) async throws {
        demoUpdateMode = mode
    }
}
