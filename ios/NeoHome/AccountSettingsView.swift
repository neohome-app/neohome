import CoreImage.CIFilterBuiltins
import SwiftUI
import UIKit

/// Réglages : mon profil (nom, mot de passe, déconnexion) et, pour l'administrateur,
/// les comptes : inviter la famille ou un invité, renvoyer un lien, révoquer.
struct AccountSettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var name = ""
    @State private var current = ""
    @State private var newPassword = ""
    @State private var confirmPassword = ""
    @State private var confirmLogout = false
    @State private var accounts: UsersResponse?
    @State private var inviteOpen = DemoMode.flag("-openInvite")
    @State private var result: InviteResult?
    @State private var resultTitle = ""
    @State private var askRevoke: AccountView?
    @State private var updater = SystemUpdater()

    private var version: String {
        let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "?"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "?"
        return "\(short) (\(build))"
    }

    /// Les maisons connues de l'appli : toucher pour y passer, glisser pour en retirer une.
    private var housesSection: some View {
        Section {
            ForEach(model.houses) { house in
                Button {
                    Task { @MainActor in await model.switchHouse(house) }
                } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "house.fill")
                            .foregroundStyle(model.isCurrent(house) ? NeoStyle.ember : NeoStyle.ink3)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(house.name)
                                .font(.body.weight(.semibold))
                                .foregroundStyle(NeoStyle.ink)
                            Text(URL(string: house.address)?.host ?? house.address)
                                .font(.footnote)
                                .foregroundStyle(NeoStyle.ink3)
                        }
                        Spacer()
                        if model.isCurrent(house) {
                            Image(systemName: "checkmark")
                                .font(.body.weight(.semibold))
                                .foregroundStyle(NeoStyle.ember)
                                .accessibilityLabel(tr("Maison affichée"))
                        }
                    }
                }
                .disabled(model.busy)
                .listRowBackground(NeoStyle.panel)
                .swipeActions(edge: .trailing) {
                    if !model.isCurrent(house) {
                        Button(tr("Retirer"), role: .destructive) { model.forgetHouse(house) }
                    }
                }
            }
            Button {
                model.addHouse()
            } label: {
                Label(tr("Ajouter une maison"), systemImage: "plus")
            }
            .listRowBackground(NeoStyle.panel)
        } header: {
            Text(tr("Mes maisons"))
        } footer: {
            Text(tr("Touche une maison pour l'afficher. Chacune garde sa connexion : pas besoin de retaper le mot de passe."))
        }
    }

    var body: some View {
        List {
            // Une mise à jour à faire ou en cours se voit en arrivant ; sinon elle est rangée avec la maison.
            if model.isAdmin, updateFirst { SystemUpdateSection(updater: updater) }
            profileSection
            Section {
                AppearanceRows()
                    .listRowBackground(NeoStyle.panel)
            } header: {
                Text(tr("Apparence"))
            }
            passwordSection
            if model.isAdmin {
                accountsSection
            }
            Section {
                row(tr("Serveur"), model.isDemo ? tr("démonstration") : model.api.serverLabel)
                row(tr("Maison"), model.siteName)
                row(tr("Version"), version)
            } header: {
                Text(tr("Maison"))
            }
            if model.isAdmin, !updateFirst { SystemUpdateSection(updater: updater) }
            if !model.isDemo {
                housesSection
            } else {
                Section {
                    Link(destination: NeoLinks.install) {
                        Label(tr("Installer NeoHome chez toi"), systemImage: "arrow.down.circle")
                    }
                    .tint(NeoStyle.ember)
                    .listRowBackground(NeoStyle.panel)
                } footer: {
                    Text(tr("NeoHome s'installe sur une petite machine ou un PC de la maison ; l'appli s'y connecte ensuite."))
                }
            }
            Section {
                Button(role: .destructive) {
                    confirmLogout = true
                } label: {
                    Label(model.isDemo ? tr("Quitter la démo") : tr("Se déconnecter"), systemImage: "rectangle.portrait.and.arrow.right")
                }
                .listRowBackground(NeoStyle.panel)
            } footer: {
                Text(tr("Siri et Raccourcis utilisent la même connexion : après la déconnexion, ils ne pourront plus piloter la maison."))
            }
        }
        .scrollContentBackground(.hidden)
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(tr("Réglages"))
        .task {
            if name.isEmpty { name = model.user?.name ?? "" }
            await loadAccounts()
        }
        .task(id: model.api.webBase) { await watchUpdate() }
        .refreshable {
            await loadAccounts()
            if model.isAdmin { await updater.refresh(model.api) }
        }
        .confirmationDialog(model.isDemo ? tr("Quitter la maison de démo ?") : tr("Se déconnecter de NeoHome ?"), isPresented: $confirmLogout, titleVisibility: .visible) {
            Button(model.isDemo ? tr("Quitter la démo") : tr("Se déconnecter"), role: .destructive) {
                Task { @MainActor in await model.logout() }
            }
            Button(tr("Annuler"), role: .cancel) {}
        }
        .confirmationDialog(askRevoke.map { tr("Révoquer l'accès de \($0.name) ?") } ?? "",
                            isPresented: Binding(get: { askRevoke != nil }, set: { if !$0 { askRevoke = nil } }),
                            titleVisibility: .visible) {
            if let account = askRevoke {
                Button(tr("Révoquer"), role: .destructive) { revoke(account) }
            }
            Button(tr("Annuler"), role: .cancel) {}
        } message: {
            Text(tr("La personne est déconnectée tout de suite."))
        }
        .sheet(isPresented: $inviteOpen) {
            InviteSheet(rooms: model.home?.rooms ?? [], mailConfigured: accounts?.mail?.configured == true) { invite in
                result = invite
                resultTitle = invite.join == true ? tr("Accès de \(invite.user?.name ?? "")") : tr("Invitation de \(invite.user?.name ?? "")")
                Task { @MainActor in await loadAccounts() }
            }
        }
        .sheet(item: Binding(get: { result.map { InviteLink(result: $0, title: resultTitle) } }, set: { if $0 == nil { result = nil } })) { link in
            InviteResultSheet(link: link)
        }
    }

    // MARK: Mise à jour

    private var updateFirst: Bool {
        updater.stage != nil || updater.info?.isReady == true
    }

    /// Lit la version ; si une mise à jour tourne déjà (autre écran, ou celle de la nuit), la suit.
    private func watchUpdate() async {
        guard model.isAdmin else { return }
        let api = model.api
        await updater.refresh(api)
        if updater.info?.inProgress == true, !updater.busy {
            SystemUpdateSection.tell(await updater.follow(api), model)
        }
    }

    // MARK: Profil

    private var profileSection: some View {
        Section {
            TextField(tr("Prénom ou nom"), text: $name)
                .textContentType(.name)
                .foregroundStyle(NeoStyle.ink)
                .listRowBackground(NeoStyle.panel)
            if name.trimmingCharacters(in: .whitespaces) != (model.user?.name ?? ""), !name.trimmingCharacters(in: .whitespaces).isEmpty {
                Button(tr("Enregistrer le nom")) { saveName() }
                    .disabled(model.busy)
                    .listRowBackground(NeoStyle.panel)
            }
            if let email = model.user?.email {
                row(tr("E-mail"), email)
            }
            row(tr("Rôle"), model.user?.roleLabel ?? "–")
        } header: {
            Text(tr("Mon profil"))
        }
    }

    private func saveName() {
        let clean = name.trimmingCharacters(in: .whitespaces)
        Task { @MainActor in
            let ok = await model.act(tr("Nom enregistré")) {
                try await model.api.rename(clean)
            }
            if ok { model.user?.name = clean }
        }
    }

    private var passwordSection: some View {
        Section {
            SecureField(tr("Mot de passe actuel"), text: $current)
                .textContentType(.password)
                .listRowBackground(NeoStyle.panel)
            SecureField(tr("Nouveau (10 caractères minimum)"), text: $newPassword)
                .textContentType(.newPassword)
                .listRowBackground(NeoStyle.panel)
            SecureField(tr("Encore une fois"), text: $confirmPassword)
                .textContentType(.newPassword)
                .listRowBackground(NeoStyle.panel)
            Button(tr("Changer le mot de passe")) { changePassword() }
                .disabled(model.busy || current.isEmpty || newPassword.isEmpty)
                .listRowBackground(NeoStyle.panel)
        } header: {
            Text(tr("Mot de passe"))
        } footer: {
            Text(tr("Tes autres appareils devront se reconnecter."))
        }
    }

    private func changePassword() {
        guard newPassword.count >= 10 else {
            model.show(tr("Le nouveau mot de passe doit faire au moins 10 caractères"), isError: true)
            return
        }
        guard newPassword == confirmPassword else {
            model.show(tr("Les deux nouveaux mots de passe ne correspondent pas"), isError: true)
            return
        }
        let old = current
        let fresh = newPassword
        Task { @MainActor in
            let ok = await model.act(tr("Mot de passe changé")) {
                try await model.api.changePassword(current: old, new: fresh)
            }
            if ok {
                current = ""
                newPassword = ""
                confirmPassword = ""
            }
        }
    }

    // MARK: Comptes (administrateur)

    private func loadAccounts() async {
        guard model.isAdmin else { return }
        if let fresh = await model.load(quiet: accounts != nil, { try await model.api.users() }) {
            accounts = fresh
        }
    }

    @ViewBuilder
    private var accountsSection: some View {
        Section {
            if let accounts {
                if accounts.mode == "proxy" {
                    Text(tr("Les invitations ne sont pas disponibles avec la connexion actuelle de la maison."))
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink2)
                        .listRowBackground(NeoStyle.panel)
                } else {
                    Button {
                        inviteOpen = true
                    } label: {
                        Label(tr("Inviter quelqu'un"), systemImage: "person.badge.plus")
                    }
                    .listRowBackground(NeoStyle.panel)
                }
                ForEach(accounts.users) { account in
                    accountRow(account, proxy: accounts.mode == "proxy")
                }
            } else {
                ProgressView()
                    .tint(NeoStyle.ember)
                    .listRowBackground(NeoStyle.panel)
            }
        } header: {
            Text(tr("Comptes"))
        } footer: {
            Text(tr("Famille : toute la maison. Invité : quelques pièces, pendant son séjour."))
        }
    }

    private func accountRow(_ account: AccountView, proxy: Bool) -> some View {
        let me = account.id == model.user?.id
        return VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(account.name + (me ? tr(" (toi)") : ""))
                    .font(.headline)
                    .foregroundStyle(NeoStyle.ink)
                Spacer()
                Pill(text: account.roleLabel, color: account.role == "guest" ? NeoStyle.glacier : NeoStyle.ink2)
                Pill(text: account.statusLabel, color: statusColor(account.status))
            }
            Text(accountDetail(account))
                .font(.caption)
                .foregroundStyle(NeoStyle.ink2)
                .fixedSize(horizontal: false, vertical: true)
            if !proxy, !account.isClosed {
                HStack(spacing: 16) {
                    Button {
                        resend(account)
                    } label: {
                        Label(account.byQR ? tr("Nouveau QR") : account.status == "invited" ? tr("Renvoyer le lien") : tr("Nouveau lien"), systemImage: account.byQR ? "qrcode" : account.status == "invited" ? "envelope" : "key")
                            .font(.caption.weight(.bold))
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(NeoStyle.ember)
                    if !me {
                        Button(role: .destructive) {
                            askRevoke = account
                        } label: {
                            Label(tr("Révoquer"), systemImage: "person.fill.xmark")
                                .font(.caption.weight(.bold))
                        }
                        .buttonStyle(.borderless)
                    }
                }
                .disabled(model.busy)
            }
        }
        .padding(.vertical, 4)
        .listRowBackground(NeoStyle.panel)
    }

    private func accountDetail(_ a: AccountView) -> String {
        var parts: [String] = []
        if let email = a.email { parts.append(email) } else if a.byQR { parts.append(tr("par QR code")) }
        if a.scope == "guest" {
            let names = (a.rooms ?? []).map { id in model.home?.rooms.first(where: { $0.id == id })?.name ?? id }
            if !names.isEmpty { parts.append(names.joined(separator: ", ")) }
            if let b = a.bounds { parts.append("\(Fmt.number(b.min, compact: true))–\(Fmt.temperature(b.max, compact: true))") }
        }
        if a.role == "guest", let from = a.validFrom, let to = a.validTo {
            parts.append(tr("du \(Fmt.dateTime(Fmt.date(ms: from))) au \(Fmt.dateTime(Fmt.date(ms: to)))"))
        }
        if a.status == "invited" {
            parts.append(a.linkExpiresAt.map { (a.byQR ? tr("QR code valable") : tr("lien valable")) + tr(" jusqu'au \(Fmt.dateTime(Fmt.date(ms: $0)))") } ?? (a.byQR ? tr("QR code expiré : crée un nouveau QR") : tr("lien expiré : renvoie l'invitation")))
        } else {
            parts.append(tr("dernière connexion : \(Fmt.ago(a.lastLoginAt.map { Fmt.date(ms: $0) }))"))
        }
        return parts.joined(separator: " · ")
    }

    private func statusColor(_ status: String) -> Color {
        switch status {
        case "active": return NeoStyle.moss
        case "invited": return NeoStyle.amber
        case "revoked": return NeoStyle.alert
        default: return NeoStyle.ink3
        }
    }

    private func resend(_ account: AccountView) {
        let id = account.id
        Task { @MainActor in
            model.busy = true
            do {
                let fresh = try await model.api.resendInvite(id)
                model.busy = false
                resultTitle = fresh.join == true ? tr("Accès de \(account.name)") : account.status == "invited" ? tr("Invitation de \(account.name)") : tr("Nouveau mot de passe pour \(account.name)")
                result = fresh
                Haptics.success()
                await loadAccounts()
            } catch {
                model.busy = false
                model.report(error)
            }
        }
    }

    private func revoke(_ account: AccountView) {
        let id = account.id
        Task { @MainActor in
            let ok = await model.act(tr("Accès de \(account.name) révoqué")) {
                try await model.api.revoke(id)
            }
            if ok { await loadAccounts() }
        }
    }

    private func row(_ title: String, _ value: String) -> some View {
        HStack {
            Text(title)
                .foregroundStyle(NeoStyle.ink2)
            Spacer()
            Text(value)
                .foregroundStyle(NeoStyle.ink)
                .multilineTextAlignment(.trailing)
        }
        .listRowBackground(NeoStyle.panel)
        .accessibilityElement(children: .combine)
    }
}

/// Le lien à transmettre (fiche affichée après une invitation).
struct InviteLink: Identifiable {
    var result: InviteResult
    var title: String

    var id: String { result.link }
}

// MARK: - Inviter quelqu'un

struct InviteSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let rooms: [RoomSummary]
    let mailConfigured: Bool
    let onDone: (InviteResult) -> Void
    @State private var name = ""
    @State private var email = ""
    @State private var role = "guest"
    @State private var from: Date
    @State private var to: Date
    @State private var chosen: Set<String>
    @State private var minTemp = 17.0
    @State private var maxTemp = 21.0

    init(rooms: [RoomSummary], mailConfigured: Bool, onDone: @escaping (InviteResult) -> Void) {
        self.rooms = rooms
        self.mailConfigured = mailConfigured
        self.onDone = onDone
        let calendar = Calendar.current
        let today = calendar.date(bySettingHour: 16, minute: 0, second: 0, of: Date()) ?? Date()
        let leave = calendar.date(byAdding: .day, value: 2, to: calendar.date(bySettingHour: 11, minute: 0, second: 0, of: Date()) ?? Date()) ?? Date()
        _from = State(initialValue: today)
        _to = State(initialValue: leave)
        _chosen = State(initialValue: Set(rooms.filter { ($0.heaters ?? 0) > 0 }.map(\.id)))
    }

    private var isGuest: Bool { role == "guest" }
    private var trimmedEmail: String { email.trimmingCharacters(in: .whitespaces) }
    /// Sans e-mail (sauf un administrateur) : accès par QR code.
    private var byQR: Bool { trimmedEmail.isEmpty && role != "admin" }
    private var emailOK: Bool { byQR || trimmedEmail.contains("@") }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(tr("Prénom ou nom"), text: $name)
                        .textContentType(.name)
                    TextField(tr("Adresse e-mail (facultative)"), text: $email)
                        .textContentType(.emailAddress)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                    Picker(tr("Rôle"), selection: $role) {
                        Text(tr("Invité")).tag("guest")
                        Text(tr("Famille")).tag("member")
                        Text(tr("Administrateur")).tag("admin")
                    }
                } header: {
                    Text(tr("Qui ?"))
                } footer: {
                    Text(roleHelp)
                }
                .listRowBackground(NeoStyle.panel)

                if isGuest {
                    Section {
                        DatePicker(tr("Arrivée"), selection: $from, displayedComponents: [.date, .hourAndMinute])
                        DatePicker(tr("Départ"), selection: $to, in: from..., displayedComponents: [.date, .hourAndMinute])
                    } header: {
                        Text(tr("Séjour"))
                    } footer: {
                        Text(tr("Le compte ne marche qu'entre ces deux dates, puis se ferme tout seul."))
                    }
                    .listRowBackground(NeoStyle.panel)
                    .environment(\.locale, L10n.locale)

                    Section {
                        ForEach(rooms) { room in
                            Toggle(isOn: Binding(get: { chosen.contains(room.id) }, set: { on in
                                if on { chosen.insert(room.id) } else { chosen.remove(room.id) }
                            })) {
                                Text(room.name + ((room.heaters ?? 0) > 0 ? "" : tr(" (sans chauffage)")))
                            }
                            .tint(NeoStyle.ember)
                        }
                    } header: {
                        Text(tr("Pièces autorisées"))
                    }
                    .listRowBackground(NeoStyle.panel)

                    Section {
                        Stepper(value: $minTemp, in: 5...28, step: 0.5) {
                            Text(tr("Mini : \(Fmt.temperature(minTemp, compact: true))"))
                        }
                        Stepper(value: $maxTemp, in: 5...28, step: 0.5) {
                            Text(tr("Maxi : \(Fmt.temperature(maxTemp, compact: true))"))
                        }
                    } header: {
                        Text(tr("Températures permises"))
                    }
                    .listRowBackground(NeoStyle.panel)
                }

                Section {
                    Button {
                        submit()
                    } label: {
                        Text(tr("Inviter"))
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(model.busy || name.trimmingCharacters(in: .whitespaces).isEmpty || !emailOK)
                    .listRowBackground(Color.clear)
                    .listRowInsets(EdgeInsets())
                } footer: {
                    Text(byQR
                         ? tr("Sans e-mail : NeoHome affiche un QR code. La personne le scanne avec son téléphone (appli NeoHome, « Rejoindre avec un QR code », ou appareil photo) et entre directement, sans mot de passe. Valable 24 h, une seule fois.")
                         : mailConfigured
                         ? tr("Un e-mail part avec un lien pour choisir son mot de passe (valable 72 h, une seule fois). Tu pourras aussi le partager toi-même.")
                         : tr("Tu recevras un lien à envoyer toi-même (SMS, WhatsApp…). Valable 72 h, une seule fois."))
                }
            }
            .scrollContentBackground(.hidden)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(tr("Inviter quelqu'un"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Annuler")) { dismiss() }
                }
            }
        }
    }

    private var roleHelp: String {
        switch role {
        case "member": return tr("Famille : voit tout, pilote le chauffage, crée des scènes.")
        case "admin": return tr("Administrateur : tout, y compris les comptes et réglages.")
        default: return tr("Invité : quelques pièces, pendant son séjour.")
        }
    }

    private func submit() {
        if isGuest && chosen.isEmpty {
            model.show(tr("Choisis au moins une pièce"), isError: true)
            return
        }
        if isGuest && minTemp > maxTemp {
            model.show(tr("La température minimale doit être inférieure à la maximale"), isError: true)
            return
        }
        let request = InviteRequest(
            name: name.trimmingCharacters(in: .whitespaces),
            email: email.trimmingCharacters(in: .whitespaces),
            role: role,
            validFrom: isGuest ? Fmt.ms(from) : nil,
            validTo: isGuest ? Fmt.ms(to) : nil,
            rooms: isGuest ? rooms.map(\.id).filter { chosen.contains($0) } : nil,
            min: isGuest ? minTemp : nil,
            max: isGuest ? maxTemp : nil
        )
        Task { @MainActor in
            model.busy = true
            do {
                let result = try await model.api.invite(request)
                model.busy = false
                Haptics.success()
                dismiss()
                onDone(result)
            } catch {
                model.busy = false
                model.report(error)
            }
        }
    }
}

/// Le lien d'invitation : à copier ou partager (SMS, WhatsApp…).
struct InviteResultSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let link: InviteLink

    init(link: InviteLink) {
        self.link = link
    }

    var body: some View {
        let r = link.result
        NavigationStack {
            if r.join == true {
                joinBody(r)
            } else {
            VStack(alignment: .leading, spacing: 16) {
                if r.mail?.sent == true {
                    Label(tr("E-mail envoyé. Le lien est valable jusqu'au \(Fmt.dateTime(Fmt.date(ms: r.expiresAt)))."), systemImage: "checkmark.circle.fill")
                        .foregroundStyle(NeoStyle.moss)
                    Text(tr("Tu peux aussi l'envoyer autrement :"))
                        .foregroundStyle(NeoStyle.ink2)
                } else {
                    Label(tr("\(r.mail?.error ?? tr("E-mail non envoyé")). Envoie ce lien par SMS ou WhatsApp (valable jusqu'au \(Fmt.dateTime(Fmt.date(ms: r.expiresAt))), une seule fois)."),
                          systemImage: "exclamationmark.triangle.fill")
                        .foregroundStyle(NeoStyle.amber)
                }
                Text(r.link)
                    .font(.footnote.monospaced())
                    .foregroundStyle(NeoStyle.ink)
                    .textSelection(.enabled)
                    .padding(12)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(NeoStyle.panel2))
                if let url = URL(string: r.link) {
                    ShareLink(item: url, subject: Text(tr("Ton accès à NeoHome")),
                              message: Text(tr("Voici ton lien pour accéder au chauffage de la maison (valable une seule fois) :"))) {
                        Label(tr("Partager le lien"), systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                }
                Button {
                    UIPasteboard.general.string = r.link
                    model.show(tr("Lien copié : colle-le dans un SMS ou WhatsApp"), isError: false)
                    Haptics.success()
                } label: {
                    Label(tr("Copier le lien"), systemImage: "doc.on.doc")
                }
                .buttonStyle(NeoChipStyle(selected: false))
                Spacer()
            }
            .font(.subheadline)
            .padding(16)
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(link.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("OK") { dismiss() }
                }
            }
            }
        }
        .presentationDetents(link.result.join == true ? [.large] : [.medium, .large])
    }

    /// 1.32 — QR code d'accès : à faire scanner sur cet écran, ou à partager.
    private func joinBody(_ r: InviteResult) -> some View {
        ScrollView {
            VStack(spacing: 16) {
                Text(tr("Fais scanner ce QR code avec le téléphone de la personne : dans l'appli NeoHome, « Rejoindre avec un QR code », ou avec l'appareil photo. Il ne sert qu'une fois, jusqu'au \(Fmt.dateTime(Fmt.date(ms: r.expiresAt)))."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                if let image = QRCodeImage.make(r.link) {
                    Image(uiImage: image)
                        .interpolation(.none)
                        .resizable()
                        .scaledToFit()
                        .frame(maxWidth: 280)
                        .padding(14)
                        .background(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous).fill(Color.white))
                        .accessibilityLabel(tr("QR code d'accès"))
                }
                if r.appReady == false {
                    Label(tr("Ce QR code mène à l'adresse locale de la maison : il marche à la maison, dans le navigateur. Pour l'appli et depuis l'extérieur, allume l'accès à distance avant de le créer."), systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.amber)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let url = URL(string: r.link) {
                    ShareLink(item: url, subject: Text(tr("Ton accès à NeoHome")),
                              message: Text(tr("Voici ton accès à la maison dans NeoHome (une seule fois, 24 h) :"))) {
                        Label(tr("Partager le lien"), systemImage: "square.and.arrow.up")
                    }
                    .buttonStyle(NeoChipStyle(selected: false))
                }
            }
            .padding(16)
        }
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(link.title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("OK") { dismiss() }
            }
        }
    }
}

/// QR code fabriqué sur le téléphone (Core Image), net à toutes les tailles.
enum QRCodeImage {
    static func make(_ text: String) -> UIImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(text.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage?.transformed(by: CGAffineTransform(scaleX: 12, y: 12)),
              let cg = CIContext().createCGImage(output, from: output.extent)
        else { return nil }
        return UIImage(cgImage: cg)
    }
}
