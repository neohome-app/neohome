import AVFoundation
import SwiftUI

/// Connexion : adresse du serveur, e-mail, mot de passe. L'adresse et l'e-mail peuvent arriver
/// tout seuls par un lien neohome://connect (QR code du site) ; sinon, une maison de démo.
struct LoginView: View {
    @Environment(AppModel.self) private var model
    @State private var server = SessionStore.serverAddress ?? ""
    @State private var email = SessionStore.lastEmail ?? ""
    @State private var password = ""
    @FocusState private var focus: Field?
    @State private var scanning = false
    /// Mot de passe oublié : bloc ouvert, et réponse de la maison (nil = pas encore demandé).
    @State private var forgot = false
    @State private var forgotSent: Bool?

    private enum Field: Hashable {
        case server, email, password
    }

    var body: some View {
        ScrollView {
            VStack(spacing: 24) {
                VStack(spacing: 14) {
                    AppMark(size: 84)
                    Text("NeoHome")
                        .font(NeoStyle.display(.largeTitle))
                        .foregroundStyle(NeoStyle.ink)
                    Text(tr("Ta maison, au chaud, depuis ton iPhone."))
                        .font(.body)
                        .foregroundStyle(NeoStyle.ink2)
                        .multilineTextAlignment(.center)
                }
                .padding(.top, 48)

                VStack(alignment: .leading, spacing: 16) {
                    field(tr("Adresse du serveur")) {
                        TextField(tr("Adresse du serveur"), text: $server, prompt: Text(verbatim: tr("https://maison.exemple.fr")).foregroundStyle(NeoStyle.ink3))
                            .keyboardType(.URL)
                            .textContentType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .server)
                            .submitLabel(.next)
                            .onSubmit { focus = .email }
                    }
                    field(tr("E-mail")) {
                        TextField(tr("E-mail"), text: $email, prompt: Text(verbatim: tr("toi@exemple.fr")).foregroundStyle(NeoStyle.ink3))
                            .keyboardType(.emailAddress)
                            .textContentType(.username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .email)
                            .submitLabel(.next)
                            .onSubmit { focus = .password }
                    }
                    field(tr("Mot de passe")) {
                        SecureField(tr("Ton mot de passe"), text: $password)
                            .textContentType(.password)
                            .focused($focus, equals: .password)
                            .submitLabel(.go)
                            .onSubmit { submit() }
                    }

                    if let error = model.loginError {
                        Label(error, systemImage: "exclamationmark.triangle.fill")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.alert)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    Button(action: submit) {
                        HStack(spacing: 10) {
                            if model.busy {
                                ProgressView().tint(.white)
                            }
                            Text(model.busy ? tr("Connexion…") : tr("Se connecter"))
                        }
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(model.busy)
                    .padding(.top, 4)

                    Button {
                        focus = nil
                        withAnimation(.snappy) { forgot.toggle() }
                    } label: {
                        Text(tr("Mot de passe oublié ?"))
                            .font(.subheadline.weight(.semibold))
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(NeoStyle.ember)
                    .accessibilityHint(tr("Ouvre la demande d'un lien pour choisir un nouveau mot de passe"))

                    if forgot { forgotBlock }

                    Button {
                        focus = nil
                        scanning = true
                    } label: {
                        Label(tr("Rejoindre avec un QR code"), systemImage: "qrcode.viewfinder")
                            .frame(maxWidth: .infinity)
                    }
                    .buttonStyle(NeoChipStyle(selected: false))
                    .disabled(model.busy)

                    Text(tr("Pour tout remplir sans rien taper : sur le site de ta maison, Réglages → Mon compte → « Sur ton iPhone », puis vise le code avec l'appareil photo. Ton compte se crée depuis l'invitation reçue par e-mail."))
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .neoCard(padding: 20)

                if !model.houses.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(tr("Mes maisons"))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink2)
                        ForEach(model.houses) { house in
                            Button {
                                focus = nil
                                Task { @MainActor in await model.switchHouse(house) }
                            } label: {
                                Label(house.name, systemImage: "house.fill")
                                    .frame(maxWidth: .infinity, alignment: .leading)
                            }
                            .buttonStyle(NeoChipStyle(selected: false))
                            .disabled(model.busy)
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .neoCard(padding: 20)
                }

                VStack(spacing: 8) {
                    Text(tr("Pas encore de NeoHome chez toi ?"))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(NeoStyle.ink2)
                    Button {
                        focus = nil
                        Task { @MainActor in await model.enterDemo() }
                    } label: {
                        Label(tr("Découvrir avec une maison de démo"), systemImage: "sparkles")
                    }
                    .buttonStyle(NeoChipStyle(selected: false))
                    .disabled(model.busy)
                    Text(tr("Une maison inventée, pour tout essayer : rien n'est envoyé nulle part."))
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink3)
                        .multilineTextAlignment(.center)
                    // Le contrôleur à installer chez soi (gratuit) : la page de téléchargement du site.
                    Link(destination: NeoLinks.install) {
                        Label(tr("Installer NeoHome chez toi"), systemImage: "arrow.down.circle")
                            .font(.footnote.weight(.semibold))
                    }
                    .tint(NeoStyle.ember)
                    .padding(.top, 4)
                }
                .frame(maxWidth: .infinity)
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 32)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(AuroraBackground().ignoresSafeArea())
        .sheet(isPresented: $scanning) {
            JoinScanSheet { link in
                Task { @MainActor in await model.join(link) }
            }
        }
        .onAppear(perform: applyPrefill)
        .onChange(of: model.prefillServer) { applyPrefill() }
        .onChange(of: model.prefillEmail) { applyPrefill() }
        .onChange(of: email) { forgotSent = nil }
        .onChange(of: server) { forgotSent = nil }
    }

    /// Même contenu que sur le site : lien par e-mail si la maison sait en envoyer, sinon l'administrateur.
    @ViewBuilder private var forgotBlock: some View {
        VStack(alignment: .leading, spacing: 10) {
            switch forgotSent {
            case .some(true):
                Label(tr("Si cette adresse a un compte ici, un lien vient de partir : regarde tes e-mails (et les indésirables). Il marche une heure, une seule fois."), systemImage: "envelope.badge")
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
            case .some(false):
                Label(tr("Cette maison ne peut pas envoyer d'e-mails."), systemImage: "envelope.badge.shield.half.filled")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink)
            case .none:
                Text(tr("Indique l'adresse du serveur et ton e-mail ci-dessus : on t'envoie un lien pour choisir un nouveau mot de passe."))
                    .font(.footnote)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
                Button {
                    focus = nil
                    let server = server
                    let email = email
                    Task { @MainActor in
                        if let sent = await model.forgotPassword(server: server, email: email) {
                            withAnimation(.snappy) { forgotSent = sent }
                        }
                    }
                } label: {
                    Label(tr("M'envoyer un lien"), systemImage: "paperplane")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(NeoChipStyle(selected: false))
                .disabled(model.busy)
            }
            Text((forgotSent == true ? tr("Rien reçu ? ") : "") + tr("La personne qui gère la maison peut aussi t'envoyer un nouveau lien : dans NeoHome, Réglages → Comptes → Nouveau lien."))
                .font(.footnote)
                .foregroundStyle(NeoStyle.ink3)
                .fixedSize(horizontal: false, vertical: true)
            Text(tr("C'est toi qui gères la maison ? Sur la machine NeoHome, tape « sudo neohome-setup --reset-admin » : tu obtiens un lien pour choisir un nouveau mot de passe."))
                .font(.footnote)
                .foregroundStyle(NeoStyle.ink3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(NeoStyle.background2)
        )
        .transition(.opacity.combined(with: .move(edge: .top)))
    }

    /// Lien neohome://connect reçu : adresse et e-mail remplis, curseur sur le mot de passe.
    private func applyPrefill() {
        guard let prefill = model.prefillServer else { return }
        server = prefill
        if let mail = model.prefillEmail { email = mail }
        model.prefillServer = nil
        model.prefillEmail = nil
        focus = email.isEmpty ? .email : .password
    }

    private func field<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(NeoStyle.ink2)
            content()
                .font(.body)
                .foregroundStyle(NeoStyle.ink)
                .padding(.horizontal, 14)
                .padding(.vertical, 12)
                .background(
                    RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                        .fill(NeoStyle.background2)
                )
                .overlay(
                    RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                        .stroke(NeoStyle.line2, lineWidth: 1)
                )
                .accessibilityLabel(title)
        }
    }

    private func submit() {
        guard !model.busy else { return }
        focus = nil
        let server = server
        let email = email
        let password = password
        Task { @MainActor in
            await model.login(server: server, email: email, password: password)
            if model.phase == .ready { self.password = "" }
        }
    }
}

/// Le logo de l'app : maison claire et flamme braise sur fond basalte.
struct AppMark: View {
    var size: CGFloat

    var body: some View {
        ZStack {
            RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                .fill(Color(hex: 0x1B2430))
                .overlay(
                    RoundedRectangle(cornerRadius: size * 0.25, style: .continuous)
                        .stroke(NeoStyle.line2, lineWidth: 1)
                )
            Image(systemName: "house")
                .font(.system(size: size * 0.55, weight: .semibold))
                .foregroundStyle(Color(hex: 0xF3F5F8))
            Image(systemName: "flame.fill")
                .font(.system(size: size * 0.22, weight: .bold))
                .foregroundStyle(NeoStyle.ember)
                .offset(y: size * 0.08)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// « Rejoindre avec un QR code » (1.31) : on vise le QR code que l'administrateur de la maison affiche
/// (Réglages → Personnes → Inviter, sans e-mail), et on entre directement, sans mot de passe.
struct JoinScanSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onLink: (JoinLink) -> Void
    @State private var access: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var failed = false
    @State private var wrong = false
    @State private var done = false

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.black)
                .navigationTitle(tr("Rejoindre une maison"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("Annuler")) { dismiss() }
                    }
                }
        }
        .task {
            if access == .notDetermined {
                let granted: Bool = await AVCaptureDevice.requestAccess(for: .video)
                access = granted ? .authorized : .denied
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if failed {
            message(tr("La caméra n'est pas disponible sur cet appareil. Scanne le QR code avec l'appareil photo d'un iPhone."))
        } else if access == .authorized {
            QRScannerView(zoom: 1, onRead: { text in read(text) }, onFailure: { failed = true })
                .ignoresSafeArea(edges: .bottom)
                .overlay(alignment: .bottom) {
                    Text(wrong ? tr("Ce QR code n'est pas un accès à une maison NeoHome. Demande à la personne qui gère la maison d'en créer un : Réglages → Personnes → Inviter, sans e-mail.") : tr("Vise le QR code affiché par la personne qui gère la maison."))
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color.white)
                        .multilineTextAlignment(.center)
                        .padding(14)
                        .frame(maxWidth: .infinity)
                        .background(Color.black.opacity(0.65))
                }
        } else if access == .notDetermined {
            ProgressView()
                .tint(Color.white)
        } else {
            VStack(spacing: 16) {
                message(tr("NeoHome n'a pas accès à la caméra. Autorise-la dans les réglages de l'iPhone."))
                Button(tr("Ouvrir les réglages")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                }
                .buttonStyle(NeoChipStyle(selected: true, tint: NeoStyle.ember))
            }
        }
    }

    private func message(_ text: String) -> some View {
        VStack(spacing: 16) {
            Image(systemName: "camera.fill")
                .font(.system(size: 34, weight: .semibold))
                .foregroundStyle(Color.white.opacity(0.8))
                .accessibilityHidden(true)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Color.white)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(24)
    }

    private func read(_ text: String) {
        guard !done else { return }
        guard let link = JoinLink(text: text) else {
            wrong = true
            return
        }
        done = true
        Haptics.success()
        dismiss()
        onLink(link)
    }
}
