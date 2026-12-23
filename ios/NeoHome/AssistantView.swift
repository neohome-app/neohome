import SwiftUI

/// Assistant : une phrase simple, il montre ce qu'il a compris avant d'agir (même service que le web).
struct AssistantView: View {
    @Environment(AppModel.self) private var model
    @State private var messages: [ChatMessage] = [ChatMessage.welcome]
    @State private var text = ""
    @State private var pending: String?
    @State private var sending = false
    @FocusState private var focused: Bool

    var body: some View {
        VStack(spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(messages) { message in
                            bubble(message)
                                .id(message.id)
                        }
                        if sending {
                            HStack {
                                ProgressView().tint(NeoStyle.ember)
                                Text("…").foregroundStyle(NeoStyle.ink3)
                            }
                            .id("typing")
                        }
                    }
                    .padding(16)
                }
                .onChange(of: messages.count) {
                    if let last = messages.last?.id {
                        withAnimation { proxy.scrollTo(last, anchor: .bottom) }
                    }
                }
            }
            inputBar
        }
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(tr("Assistant"))
        .navigationBarTitleDisplayMode(.inline)
        .task {
            if DemoMode.isActive, messages.count == 1, let first = ChatMessage.welcome.suggestions.first {
                await send(first)
            }
        }
    }

    // MARK: Bulles

    @ViewBuilder
    private func bubble(_ message: ChatMessage) -> some View {
        let mine = message.fromMe
        VStack(alignment: mine ? .trailing : .leading, spacing: 8) {
            Text(message.text)
                .font(.subheadline)
                .foregroundStyle(mine ? Color.white : NeoStyle.ink)
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(
                    RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                        .fill(mine ? NeoStyle.ember : NeoStyle.panel2)
                )
                .fixedSize(horizontal: false, vertical: true)
            ForEach(Array(message.cards.enumerated()), id: \.offset) { entry in
                card(entry.element, index: entry.offset, in: message)
            }
            if message.id == messages.last?.id, !message.suggestions.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(message.suggestions, id: \.self) { suggestion in
                        Button(suggestion) {
                            Task { @MainActor in await send(suggestion) }
                        }
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(NeoStyle.ink)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 8)
                        .background(Capsule().stroke(NeoStyle.line2, lineWidth: 1))
                        .disabled(sending)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: mine ? .trailing : .leading)
        .padding(mine ? .leading : .trailing, 40)
    }

    @ViewBuilder
    private func card(_ card: AssistantCard, index: Int, in message: ChatMessage) -> some View {
        if card.type == "link" {
            if let route = route(card.href) {
                NavigationLink(value: route) {
                    Label(card.label ?? tr("Voir"), systemImage: "arrow.right.circle.fill")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(NeoStyle.ember)
            } else if let href = card.href, let url = model.webURL(href) {
                Link(destination: url) {
                    Label(card.label ?? tr("Voir sur le site"), systemImage: "safari")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(NeoStyle.ember)
            }
        } else {
            let danger = (card.type == "actions" && card.danger == true) || card.type == "gate"
            let state = message.done[index]
            VStack(alignment: .leading, spacing: 8) {
                Text(cardTitle(card))
                    .font(.caption.weight(.bold))
                    .foregroundStyle(NeoStyle.ink3)
                Text(cardText(card))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let state {
                    Text(state ? tr("Validé") : tr("Annulé"))
                        .font(.caption.weight(.bold))
                        .foregroundStyle(state ? NeoStyle.moss : NeoStyle.ink3)
                } else {
                    HStack(spacing: 8) {
                        Button {
                            Task { @MainActor in await accept(card, index: index, messageId: message.id) }
                        } label: {
                            Label(confirmLabel(card), systemImage: "checkmark")
                        }
                        .buttonStyle(NeoChipStyle(selected: true, tint: danger ? NeoStyle.alert : NeoStyle.ember))
                        Button(tr("Non")) { refuse(index: index, messageId: message.id) }
                            .buttonStyle(NeoChipStyle(selected: false))
                    }
                    .disabled(model.busy || sending)
                }
            }
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                    .stroke(danger ? NeoStyle.alert : NeoStyle.line2, lineWidth: 1)
            )
        }
    }

    private func cardTitle(_ card: AssistantCard) -> String {
        switch card.type {
        case "automation": return tr("SCÉNARIO PROPOSÉ")
        case "boiler-alert": return tr("ALERTE CHAUDIÈRE")
        case "gate": return tr("PORTE DE GARAGE")
        default: return tr("ACTION")
        }
    }

    private func cardText(_ card: AssistantCard) -> String {
        switch card.type {
        case "automation": return card.sentence ?? card.title ?? ""
        case "boiler-alert":
            guard let a = card.alert else { return card.title ?? "" }
            return tr("Brûleur arrêté depuis plus de \(Fmt.number(a.hours, compact: true)) h") + (a.onlyWhenDemand ? tr(" (quand la maison demande de la chaleur)") : "")
        case "gate": return tr("\(card.name ?? tr("La porte")) : elle s'ouvre si elle est fermée, et se ferme si elle est ouverte. Vérifie que rien ne gêne.")
        default: return card.title ?? ""
        }
    }

    private func confirmLabel(_ card: AssistantCard) -> String {
        switch card.type {
        case "automation": return tr("Créer le scénario")
        case "boiler-alert": return tr("Activer l'alerte")
        case "gate": return tr("Actionner la porte")
        default: return card.confirm ?? tr("Faire maintenant")
        }
    }

    /// Lien du web (« #/energie ») → écran de l'app.
    private func route(_ href: String?) -> Route? {
        guard let href else { return nil }
        let parts = href.replacingOccurrences(of: "#/", with: "").split(separator: "/").map(String.init)
        switch parts.first ?? "" {
        case "energie": return .boiler
        case "planning": return .planning
        case "appareils": return parts.count > 1 ? .device(parts[1]) : .devices
        case "pieces": return parts.count > 1 ? .room(parts[1]) : nil
        case "automatismes": return .automations
        case "meteo": return .weather
        case "sante": return .health
        case "alertes": return .alerts
        default: return nil
        }
    }

    // MARK: Saisie

    private var inputBar: some View {
        HStack(spacing: 8) {
            TextField(pending == nil ? tr("Ex. : mets la cuisine à 20 degrés") : tr("Ta réponse…"), text: $text)
                .focused($focused)
                .submitLabel(.send)
                .onSubmit { submit() }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .background(RoundedRectangle(cornerRadius: NeoStyle.cornerL, style: .continuous).fill(NeoStyle.panel2))
                .foregroundStyle(NeoStyle.ink)
            Button {
                submit()
            } label: {
                Image(systemName: "arrow.up")
                    .font(.headline.weight(.bold))
                    .foregroundStyle(Color.white)
                    .frame(width: 42, height: 42)
                    .background(Circle().fill(NeoStyle.ember))
            }
            .disabled(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            .opacity(sending || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0.5 : 1)
            .accessibilityLabel(tr("Envoyer"))
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(NeoStyle.background2)
    }

    private func submit() {
        let q = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty, !sending else { return }
        text = ""
        Task { @MainActor in await send(q) }
    }

    private func send(_ question: String) async {
        messages.append(ChatMessage(fromMe: true, text: question))
        sending = true
        do {
            let reply = try await model.api.ask(AssistantRequest(text: String(question.prefix(500)), previous: pending))
            pending = reply.pending
            messages.append(ChatMessage(fromMe: false, text: reply.text, cards: reply.cards ?? [], suggestions: reply.suggestions ?? []))
        } catch {
            if let api = error as? APIError, case .unauthorized = api {
                model.report(error)
            } else {
                messages.append(ChatMessage(fromMe: false, text: tr("Oups : \(error.userMessage)")))
            }
        }
        sending = false
    }

    private func mark(_ messageId: UUID, index: Int, _ value: Bool) {
        if let i = messages.firstIndex(where: { $0.id == messageId }) {
            messages[i].done[index] = value
        }
    }

    private func accept(_ card: AssistantCard, index: Int, messageId: UUID) async {
        model.busy = true
        do {
            switch card.type {
            case "automation":
                guard let draft = card.draft else { break }
                let created = try await model.api.createAutomation(draft)
                messages.append(ChatMessage(fromMe: false, text: tr("Scénario créé et activé : « \(created.name) »."),
                                            cards: [AssistantCard(type: "link", label: tr("Voir les automatismes"), href: "#/automatismes")]))
            case "actions":
                let result = try await model.api.runActions(card.actions ?? [])
                let text = result.errors.isEmpty
                    ? tr("C'est fait") + (result.done.isEmpty ? "." : " : \(result.done.joined(separator: ", ")).")
                    : tr("\(result.done.count) fait, \(result.errors.count) en échec : \(result.errors.joined(separator: " ; "))")
                messages.append(ChatMessage(fromMe: false, text: text))
            case "boiler-alert":
                if let alert = card.alert {
                    try await model.api.saveBoilerAlert(alert)
                    messages.append(ChatMessage(fromMe: false, text: tr("Alerte réglée : \(Fmt.number(alert.hours, compact: true)) h sans allumage.")))
                }
            case "gate":
                if let id = card.deviceId {
                    model.busy = false
                    guard await model.pulseGate(device: id) else { return }
                    messages.append(ChatMessage(fromMe: false, text: tr("\(card.name ?? tr("La porte")) actionnée.")))
                }
            default:
                break
            }
            model.busy = false
            mark(messageId, index: index, true)
            Haptics.success()
            await model.refresh()
        } catch {
            model.busy = false
            model.report(error)
        }
    }

    private func refuse(index: Int, messageId: UUID) {
        mark(messageId, index: index, false)
        pending = nil
        messages.append(ChatMessage(fromMe: false, text: tr("D'accord, je ne fais rien. Reformule si tu veux autre chose.")))
    }
}

struct ChatMessage: Identifiable {
    let id = UUID()
    var fromMe: Bool
    var text: String
    var cards: [AssistantCard] = []
    var suggestions: [String] = []
    /// Carte validée (true) ou refusée (false), par position.
    var done: [Int: Bool] = [:]

    static var welcome: ChatMessage {
        ChatMessage(
            fromMe: false,
            text: tr("Bonjour 👋 Je suis l'assistant de la maison. Pose-moi une question ou dis-moi quoi faire, maintenant ou à heure fixe. Je te montre toujours ce que j'ai compris avant d'agir."),
            suggestions: [
                tr("La chaudière fonctionne ?"),
                tr("Quelle température dans le salon ?"),
                tr("Tous les matins à 7 h, mets le salon à 20 degrés"),
                tr("Préviens-moi si le brûleur n'a pas démarré depuis 2 h"),
            ]
        )
    }
}
