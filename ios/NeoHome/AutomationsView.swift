import SwiftUI

/// Automatismes : les scénarios (marche / arrêt, lancer maintenant, créer, modifier, supprimer),
/// leur journal et des modèles. Formules, jours Tempo et actions « sinon » restent sur le site.
struct AutomationsView: View {
    @Environment(AppModel.self) private var model
    @State private var automations: [Automation]? = ScreenMemo.get("automations")
    @State private var runs: [AutomationRun] = ScreenMemo.get("automation-runs") ?? []
    @State private var catalog: AutomationCatalog? = ScreenMemo.get("automation-catalog")
    @State private var askRun: Automation?
    @State private var editing: AutomationDraft?
    @State private var demoOpened = false

    var body: some View {
        NeoScreen {
            if let automations {
                Button {
                    Haptics.tap()
                    editing = AutomationDraft()
                } label: {
                    Label(tr("Nouveau scénario"), systemImage: "plus")
                        .font(.subheadline.weight(.bold))
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(NeoChipStyle(selected: true, tint: NeoStyle.ember))
                .frame(maxWidth: 420)
                .disabled(catalog == nil)
                if automations.isEmpty {
                    EmptyNote(symbol: "sparkles", title: tr("Aucun scénario pour l'instant"), text: tr("Crée le tien, ajoute un modèle ci-dessous, ou demande à l'assistant."))
                }
                // Sur tablette, les scénarios se rangent en vignettes côte à côte.
                CardGrid(minimum: 330) {
                    ForEach(automations) { automation in
                        AutomationCard(automation: automation, catalog: catalog,
                                       onToggle: { setEnabled(automation, $0) },
                                       onRun: { askRun = automation },
                                       onEdit: editAction(automation))
                    }
                }
                templates
                journal(automations)
                if let url = model.webURL("#/automatismes") {
                    Link(destination: url) {
                        Label(tr("Formules, jours Tempo et « sinon » : sur le site"), systemImage: "safari")
                            .font(.footnote.weight(.semibold))
                    }
                    .foregroundStyle(NeoStyle.ink3)
                }
            } else if !model.offline {
                LoadingNote(text: tr("Lecture des scénarios…"))
            }
        }
        .navigationTitle(tr("Scénarios"))
        .refreshable { await load(quiet: true) }
        .task {
            await load(quiet: automations != nil)
            openDemoScenario()
        }
        .sheet(item: $editing) { draft in
            AutomationEditorView(draft: draft, catalog: catalog) {
                Task { @MainActor in await load(quiet: true) }
            }
        }
        .confirmationDialog(askRun.map { tr("Lancer « \($0.name) » maintenant ?") } ?? "",
                            isPresented: Binding(get: { askRun != nil }, set: { if !$0 { askRun = nil } }),
                            titleVisibility: .visible) {
            if let automation = askRun {
                Button(tr("Lancer maintenant")) { run(automation) }
            }
            Button(tr("Annuler"), role: .cancel) {}
        } message: {
            Text(tr("Les actions sont exécutées tout de suite, sans attendre le déclencheur."))
        }
    }

    /// Le bouton « Modifier » n'apparaît qu'une fois la liste des appareils connue.
    private func editAction(_ automation: Automation) -> (() -> Void)? {
        guard catalog != nil else { return nil }
        return { editing = AutomationDraft(automation) }
    }

    /// Captures : « -openScenario gel-chaudiere » ouvre l'éditeur, « -openScenario nouveau » un scénario vide.
    private func openDemoScenario() {
        guard !demoOpened, let id = DemoMode.value(after: "-openScenario"), catalog != nil else { return }
        demoOpened = true
        if let automation = automations?.first(where: { $0.id == id }) {
            editing = AutomationDraft(automation)
        } else {
            editing = AutomationDraft()
        }
    }

    private func load(quiet: Bool) async {
        if let list = await model.load(quiet: quiet, { try await model.api.automations() }) {
            automations = list
            ScreenMemo.set("automations", list)
        }
        if let journal = await model.load(quiet: true, { try await model.api.automationRuns() }) {
            runs = journal
            ScreenMemo.set("automation-runs", journal)
        }
        if catalog == nil, let fresh = await model.load(quiet: true, { try await model.api.automationCatalog() }) {
            catalog = fresh
            ScreenMemo.set("automation-catalog", fresh)
        }
    }

    private func setEnabled(_ automation: Automation, _ enabled: Bool) {
        let id = automation.id
        Haptics.tap()
        if let i = automations?.firstIndex(where: { $0.id == id }) { automations?[i].enabled = enabled }
        Task { @MainActor in
            let ok = await model.act(enabled ? tr("« \(automation.name) » activé") : tr("« \(automation.name) » en pause")) {
                try await model.api.setAutomation(id, enabled: enabled)
            }
            if !ok, let i = automations?.firstIndex(where: { $0.id == id }) { automations?[i].enabled = !enabled }
        }
    }

    private func run(_ automation: Automation) {
        let id = automation.id
        Task { @MainActor in
            model.busy = true
            do {
                let result = try await model.api.runAutomation(id)
                model.busy = false
                let ok = result.status == "ok"
                model.show("\(automation.name) : \(result.run?.detail ?? (ok ? tr("fait") : result.status))", isError: !ok)
                if ok { Haptics.success() } else { Haptics.error() }
                await load(quiet: true)
                await model.refresh()
            } catch {
                model.busy = false
                model.report(error)
            }
        }
    }

    // MARK: Modèles

    private var templates: some View {
        VStack(alignment: .leading, spacing: 10) {
            SectionTitle(tr("Modèles"))
            ForEach(AutomationTemplates.all) { template in
                CardRow(symbol: template.symbol, tint: NeoStyle.ember, title: template.title, subtitle: template.text) {
                    Button(tr("Ajouter")) { add(template) }
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(NeoStyle.ember)
                        .disabled(model.busy || catalog == nil)
                }
            }
        }
    }

    private func add(_ template: AutomationTemplates.Template) {
        let draft: JSONValue
        do {
            draft = try AutomationTemplates.draft(template.id, catalog: catalog)
        } catch {
            model.show(tr("Aucun appareil à pile dans la maison"), isError: true)
            Haptics.error()
            return
        }
        Task { @MainActor in
            let ok = await model.act(tr("« \(template.title) » ajouté : touche Modifier pour l'ajuster")) {
                _ = try await model.api.createAutomation(draft)
            }
            if ok { await load(quiet: true) }
        }
    }

    // MARK: Journal

    @ViewBuilder
    private func journal(_ automations: [Automation]) -> some View {
        if !runs.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                SectionTitle(tr("Journal"), subtitle: tr("Les dernières exécutions"))
                ForEach(runs.prefix(15)) { r in
                    let name = automations.first(where: { $0.id == r.automationId })?.name ?? r.automationId
                    CardRow(symbol: "clock.arrow.circlepath", tint: LevelStyle.color(r.status), title: name,
                            subtitle: [r.trigger, r.detail].compactMap { $0 }.joined(separator: " — ")) {
                        VStack(alignment: .trailing, spacing: 4) {
                            Pill(text: AutomationCard.statusLabel(r.status), color: LevelStyle.color(r.status))
                            Text(Fmt.shortDateTime(Fmt.date(ms: r.at)))
                                .font(.caption2)
                                .foregroundStyle(NeoStyle.ink3)
                        }
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }
}

/// Un scénario : son nom, Quand / Si / Alors, l'interrupteur et ses boutons.
struct AutomationCard: View {
    @Environment(AppModel.self) private var model
    let automation: Automation
    let catalog: AutomationCatalog?
    let onToggle: (Bool) -> Void
    let onRun: () -> Void
    let onEdit: (() -> Void)?

    init(automation: Automation, catalog: AutomationCatalog?, onToggle: @escaping (Bool) -> Void, onRun: @escaping () -> Void, onEdit: (() -> Void)?) {
        self.automation = automation
        self.catalog = catalog
        self.onToggle = onToggle
        self.onRun = onRun
        self.onEdit = onEdit
    }

    static func statusLabel(_ status: String) -> String {
        switch status {
        case "ok": return tr("Exécuté")
        case "partial": return tr("En partie")
        case "error": return tr("Échec")
        case "skipped": return tr("Ignoré")
        default: return status
        }
    }

    var body: some View {
        let sentence = AutomationText.describe(automation, catalog: catalog)
        VStack(alignment: .leading, spacing: 10) {
            Toggle(isOn: Binding(get: { automation.enabled }, set: { onToggle($0) })) {
                Text(automation.name)
                    .font(.headline)
                    .foregroundStyle(NeoStyle.ink)
            }
            .tint(NeoStyle.moss)
            .disabled(model.busy)
            VStack(alignment: .leading, spacing: 6) {
                line(tr("Quand"), sentence.when.capitalizedFirst, NeoStyle.glacier)
                ForEach(sentence.ifs, id: \.self) { line(tr("Si"), $0.capitalizedFirst, NeoStyle.amber) }
                line(tr("Alors"), sentence.thens.joined(separator: tr(", puis ")).capitalizedFirst, NeoStyle.moss)
                if !sentence.elses.isEmpty {
                    line(tr("Sinon"), sentence.elses.joined(separator: tr(", puis ")).capitalizedFirst, NeoStyle.ink3)
                }
            }
            HStack {
                Text(automation.lastRunAt.map { tr("Dernière fois \(Fmt.ago(Fmt.date(ms: $0)))") } ?? tr("Jamais déclenché"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                Spacer()
                Button(action: onRun) {
                    Label(tr("Lancer"), systemImage: "play.fill")
                        .font(.caption.weight(.bold))
                }
                .foregroundStyle(NeoStyle.ember)
                .disabled(model.busy)
                .accessibilityHint(tr("Exécute les actions maintenant"))
                if let onEdit {
                    Button(action: onEdit) {
                        Label(tr("Modifier"), systemImage: "pencil")
                            .font(.caption.weight(.bold))
                    }
                    .foregroundStyle(NeoStyle.ink2)
                    .disabled(model.busy)
                    .padding(.leading, 6)
                }
            }
        }
        .neoCard(padding: 14)
        .opacity(automation.enabled ? 1 : 0.75)
    }

    private func line(_ key: String, _ text: String, _ color: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(key.uppercased())
                .font(.caption2.weight(.heavy))
                .foregroundStyle(color)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                // « ENTONCES » est plus long que « ALORS ».
                .frame(width: L10n.lang == "es" ? 72 : 46, alignment: .leading)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }
}

/// Scènes : toute la maison réglée d'un coup.
struct ScenesView: View {
    @Environment(AppModel.self) private var model
    @State private var askScene: NeoScene?

    var body: some View {
        NeoScreen {
            let scenes = model.home?.scenes ?? []
            if model.home == nil, !model.offline {
                LoadingNote()
            } else if scenes.isEmpty {
                EmptyNote(symbol: "wand.and.stars", title: tr("Aucune scène"), text: tr("Les scènes se créent sur le site."))
            }
            if model.home?.control?.enabled == false {
                Text(tr("Pilotage désactivé sur le serveur : les scènes ne peuvent pas être appliquées."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.amber)
            }
            ForEach(scenes) { scene in
                Button {
                    Haptics.tap()
                    askScene = scene
                } label: {
                    CardRow(symbol: scene.symbol, tint: Color(css: scene.color), title: scene.name, subtitle: scene.subtitle) {
                        if model.home?.lastScene?.id == scene.id {
                            Pill(text: tr("Dernière"), color: NeoStyle.moss)
                        }
                        Image(systemName: "play.circle.fill")
                            .font(.title2)
                            .foregroundStyle(Color(css: scene.color))
                            .accessibilityHidden(true)
                    }
                }
                .buttonStyle(PressableStyle())
                .disabled(model.busy || model.home?.control?.enabled == false)
                .accessibilityHint(tr("Demande confirmation puis applique la scène"))
            }
            if let url = model.webURL("#/automatismes") {
                Link(destination: url) {
                    Label(tr("Créer ou modifier une scène sur le site"), systemImage: "safari")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(NeoStyle.ember)
            }
        }
        .navigationTitle(tr("Scènes"))
        .refreshable { await model.refresh() }
        .confirmationDialog(askScene.map { tr("Appliquer la scène « \($0.name) » ?") } ?? "",
                            isPresented: Binding(get: { askScene != nil }, set: { if !$0 { askScene = nil } }),
                            titleVisibility: .visible) {
            if let scene = askScene {
                Button(tr("Appliquer")) {
                    Task { @MainActor in await model.applyScene(scene) }
                }
            }
            Button(tr("Annuler"), role: .cancel) {}
        } message: {
            Text(askScene?.subtitle ?? "")
        }
    }
}
