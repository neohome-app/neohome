import SwiftUI

/// Connexion : adresse du serveur, e-mail, mot de passe. L'adresse et l'e-mail peuvent arriver
/// tout seuls par un lien neohome://connect (QR code du site) ; sinon, une maison de démo.
struct LoginView: View {
    @Environment(AppModel.self) private var model
    @State private var server = SessionStore.serverAddress ?? ""
    @State private var email = SessionStore.lastEmail ?? ""
    @State private var password = ""
    @FocusState private var focus: Field?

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
                    Text("Ta maison, au chaud, depuis ton iPhone.")
                        .font(.body)
                        .foregroundStyle(NeoStyle.ink2)
                        .multilineTextAlignment(.center)
                }
                .padding(.top, 48)

                VStack(alignment: .leading, spacing: 16) {
                    field("Adresse du serveur") {
                        TextField("Adresse du serveur", text: $server, prompt: Text(verbatim: "https://maison.exemple.fr").foregroundStyle(NeoStyle.ink3))
                            .keyboardType(.URL)
                            .textContentType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .server)
                            .submitLabel(.next)
                            .onSubmit { focus = .email }
                    }
                    field("E-mail") {
                        TextField("E-mail", text: $email, prompt: Text(verbatim: "toi@exemple.fr").foregroundStyle(NeoStyle.ink3))
                            .keyboardType(.emailAddress)
                            .textContentType(.username)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .focused($focus, equals: .email)
                            .submitLabel(.next)
                            .onSubmit { focus = .password }
                    }
                    field("Mot de passe") {
                        SecureField("Ton mot de passe", text: $password)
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
                            Text(model.busy ? "Connexion…" : "Se connecter")
                        }
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(model.busy)
                    .padding(.top, 4)

                    Text("Pour tout remplir sans rien taper : sur le site de ta maison, Réglages → Mon compte → « Sur ton iPhone », puis vise le code avec l'appareil photo. Ton compte se crée depuis l'invitation reçue par e-mail ; mot de passe oublié ? Demande un nouveau lien à l'administrateur de la maison.")
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .neoCard(padding: 20)

                if !model.houses.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("Mes maisons")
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
                    Text("Pas encore de NeoHome chez toi ?")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(NeoStyle.ink2)
                    Button {
                        focus = nil
                        Task { @MainActor in await model.enterDemo() }
                    } label: {
                        Label("Découvrir avec une maison de démo", systemImage: "sparkles")
                    }
                    .buttonStyle(NeoChipStyle(selected: false))
                    .disabled(model.busy)
                    Text("Une maison inventée, pour tout essayer : rien n'est envoyé nulle part.")
                        .font(.footnote)
                        .foregroundStyle(NeoStyle.ink3)
                        .multilineTextAlignment(.center)
                    // Le contrôleur à installer chez soi (gratuit) : la page de téléchargement du site.
                    Link(destination: NeoLinks.install) {
                        Label("Installer NeoHome chez toi", systemImage: "arrow.down.circle")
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
        .onAppear(perform: applyPrefill)
        .onChange(of: model.prefillServer) { applyPrefill() }
        .onChange(of: model.prefillEmail) { applyPrefill() }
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
