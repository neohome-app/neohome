import SwiftUI
import UIKit

// MARK: - Modèle (/api/devices/:id/camera)

/// Ce que dit une caméra pilotée en local : en ligne, rotation possible, réglages, image en direct.
struct CameraInfo: Decodable {
    var online: Bool?
    var error: String?
    /// La caméra sait tourner (haut, bas, gauche, droite).
    var ptz: Bool?
    var settings: [CameraSetting]?
    var stream: CameraStreamInfo?
}

struct CameraSetting: Decodable, Identifiable {
    var key: String
    var label: String?
    var type: String?
    var value: JSONValue?

    var id: String { key }
}

struct CameraStreamInfo: Decodable {
    /// L'identifiant du flux local a été saisi (sur le site) : l'image arrive.
    var configured: Bool?
    var running: Bool?
    var error: String?
}

/// POST /api/devices/:id/camera/move — { direction, seq, ms? }
/// `ms` : un pas (la caméra tourne ce temps-là, puis le serveur l'arrête) ; sans lui, elle tourne jusqu'à l'arrêt.
struct CameraMoveBody: Encodable {
    var direction: String
    var seq: Int
    var ms: Int?
}

/// PUT /api/layout — l'ordre des niveaux et des pièces
struct LayoutBody: Encodable {
    var floors: [String]
    var rooms: [String]
}

/// POST /api/floors — { name }
struct FloorBody: Encodable {
    var name: String
}

/// POST /api/rooms — { name, floor }
struct NewRoomBody: Encodable {
    var name: String
    var floor: String?
}

/// PATCH /api/rooms/:id — { floor } (vide : sans niveau)
struct RoomFloorBody: Encodable {
    var floor: String
}

/// POST /api/devices/:id/camera/settings — { key, value }
struct CameraSetBody: Encodable {
    var key: String
    var value: JSONValue
}

// MARK: - Carte d'une caméra

/// Caméra dans une pièce : l'image en direct (rafraîchie en continu), le plein écran, la rotation
/// (appui bref : un petit pas ; appui gardé : elle tourne) et « Masquer la caméra » quand elle les propose.
struct CameraCard: View {
    @Environment(AppModel.self) private var model
    let device: NeoDevice
    let showsLink: Bool

    @State private var image: UIImage?
    @State private var frameError: String?
    @State private var info: CameraInfo?
    @State private var full = false
    @State private var moving: String?
    /// Flèche sous le doigt, et flèche d'un pas en cours (elle reste allumée le temps du pas).
    @State private var pressed: String?
    @State private var stepping: String?
    @State private var holdTask: Task<Void, Never>?
    /// Compte les appuis : l'arrêt de secours d'un pas ne doit pas couper le pas suivant.
    @State private var pressCount: Int = 0
    /// Numéro croissant des ordres de rotation : le serveur écarte un ordre arrivé après un plus récent.
    @State private var seq: Int = Int(Date().timeIntervalSince1970 * 1000)
    @State private var saving = false

    init(device: NeoDevice, showsLink: Bool = true) {
        self.device = device
        self.showsLink = showsLink
    }

    /// Caméra pilotée en local (Wi-Fi) ; sinon une caméra dont NeoHome lit l'instantané.
    private var local: Bool { device.integration == "wifi" }
    private var privacy: CameraSetting? { info?.settings?.first(where: { $0.key == "private" }) }
    private var isPrivate: Bool { privacy?.value?.bool == true }
    /// L'image en direct d'une caméra locale demande son identifiant, saisi une fois sur le site.
    private var unconfigured: Bool { local && info != nil && info?.stream?.configured != true }
    private var controlEnabled: Bool { model.home?.control?.enabled != false }
    /// Durée d'un pas, et délai au-delà duquel l'appui est « gardé » (rotation continue).
    private static let stepMs: Int = 500
    private static let holdNanos: UInt64 = 350_000_000

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            header
            Button {
                if image != nil { full = true }
            } label: {
                picture
            }
            .buttonStyle(.plain)
            .accessibilityLabel(Text(tr("Image de la caméra \(device.name)")))
            .accessibilityHint(Text(tr("Affiche l'image en plein écran")))
            if info?.ptz == true && !isPrivate {
                ptzPad
            }
            if let privacy {
                maskButton(privacy)
            }
        }
        .neoCard()
        .task(id: device.id) {
            await watch()
        }
        .onDisappear {
            holdTask?.cancel()
            holdTask = nil
            pressed = nil
            stepping = nil
            stopMoving()
        }
        .fullScreenCover(isPresented: $full) {
            CameraFullScreen(image: image, name: device.name) {
                full = false
            }
        }
    }

    // MARK: En-tête et image

    private var header: some View {
        HStack(alignment: .center, spacing: 8) {
            if showsLink {
                NavigationLink(value: Route.device(device.id)) {
                    HStack(spacing: 4) {
                        Text(device.name)
                            .font(.headline)
                            .foregroundStyle(NeoStyle.ink)
                        Chevron()
                    }
                }
                .buttonStyle(.plain)
            } else {
                Text(tr("Image en direct"))
                    .font(NeoStyle.display(.headline))
                    .foregroundStyle(NeoStyle.ink)
            }
            Spacer(minLength: 8)
            if info?.online == false {
                Pill(text: tr("Hors ligne"), color: NeoStyle.alert)
            } else if image != nil && !isPrivate && frameError == nil {
                HStack(spacing: 6) {
                    LiveDot(active: true)
                    Text(tr("en direct"))
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink3)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var picture: some View {
        ZStack {
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(Color.black)
            if isPrivate {
                note(symbol: "eye.slash.fill", text: tr("Caméra masquée : elle ne filme plus et n'enregistre plus."))
            } else if unconfigured {
                note(symbol: "video.slash.fill", text: tr("L'image en direct n'est pas encore réglée. Ouvre cette caméra sur le site NeoHome pour saisir son identifiant."))
            } else if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
            } else {
                note(symbol: "video.fill", text: frameError ?? tr("Connexion à la caméra…"))
            }
        }
        .aspectRatio(16.0 / 9.0, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous))
        .overlay(alignment: .bottomTrailing) {
            if image != nil && !isPrivate && !unconfigured {
                Image(systemName: "arrow.up.left.and.arrow.down.right")
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(Color.white)
                    .padding(8)
                    .background(Circle().fill(Color.black.opacity(0.55)))
                    .padding(8)
                    .accessibilityHidden(true)
            }
        }
        .overlay(alignment: .bottomLeading) {
            if image != nil, let frameError, !isPrivate {
                Text(frameError)
                    .font(.caption2)
                    .foregroundStyle(Color.white)
                    .lineLimit(2)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(Capsule().fill(Color.black.opacity(0.6)))
                    .padding(8)
            }
        }
    }

    private func note(symbol: String, text: String) -> some View {
        VStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.title2)
            Text(text)
                .font(.footnote)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
        .foregroundStyle(Color.white.opacity(0.75))
        .padding(16)
    }

    // MARK: Rotation et masquage

    /// Quatre flèches. Un appui bref : un petit pas. Un appui gardé : la caméra tourne jusqu'au relâchement.
    private var ptzPad: some View {
        let hint: String = moving != nil ? tr("Elle tourne… relâche pour arrêter.") : (stepping != nil ? tr("Un petit pas.") : tr("Appui bref : un petit pas. Appui gardé : elle tourne."))
        return VStack(spacing: 8) {
            HStack(spacing: 10) {
                holdButton("left", symbol: "chevron.left", label: tr("la gauche"))
                VStack(spacing: 10) {
                    holdButton("up", symbol: "chevron.up", label: tr("le haut"))
                    holdButton("down", symbol: "chevron.down", label: tr("le bas"))
                }
                holdButton("right", symbol: "chevron.right", label: tr("la droite"))
            }
            Text(hint)
                .font(.caption)
                .foregroundStyle(moving != nil || stepping != nil ? NeoStyle.glacier : NeoStyle.ink3)
                .multilineTextAlignment(.center)
        }
        .frame(maxWidth: .infinity)
        .opacity(controlEnabled ? 1 : 0.5)
    }

    private func holdButton(_ direction: String, symbol: String, label: String) -> some View {
        let active: Bool = moving == direction || stepping == direction
        return Image(systemName: symbol)
            .font(.title3.weight(.bold))
            .foregroundStyle(active ? Color.white : NeoStyle.ink)
            .frame(width: 72, height: 48)
            .background(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).fill(active ? NeoStyle.glacier : NeoStyle.panel2))
            .overlay(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).stroke(active ? NeoStyle.glacier : NeoStyle.line2, lineWidth: 1))
            .scaleEffect(active ? 0.94 : 1)
            .animation(.easeOut(duration: 0.12), value: active)
            .contentShape(Rectangle())
            .onLongPressGesture(minimumDuration: 30, maximumDistance: 80, perform: {}, onPressingChanged: { down in
                if down {
                    press(direction)
                } else {
                    release(direction)
                }
            })
            .accessibilityElement()
            .accessibilityLabel(Text(tr("Tourner la caméra vers \(label)")))
            .accessibilityHint(Text(tr("Un appui : un petit pas. Garde appuyé pour tourner.")))
            .accessibilityAddTraits(.isButton)
    }

    /// « Masquer la caméra » : un vrai bouton qui dit ce qu'il fait (l'ancien « Mode privé »).
    private func maskButton(_ setting: CameraSetting) -> some View {
        let hidden: Bool = isPrivate
        let title: String = hidden ? tr("Réafficher la caméra") : tr("Masquer la caméra")
        let symbol: String = hidden ? "eye" : "eye.slash"
        return Button {
            Haptics.tap()
            setPrivacy(setting.key, !hidden)
        } label: {
            Label(title, systemImage: symbol)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(hidden ? NeoStyle.amber : NeoStyle.ink)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 12)
                .background(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).fill(hidden ? NeoStyle.amberSoft : NeoStyle.panel2))
                .overlay(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).stroke(hidden ? NeoStyle.amber.opacity(0.5) : NeoStyle.line2, lineWidth: 1))
        }
        .buttonStyle(PressableStyle())
        .disabled(saving || !controlEnabled || info?.online == false)
        .accessibilityHint(Text(hidden ? tr("La caméra recommence à filmer") : tr("La caméra se met en veille : elle ne filme plus")))
    }

    // MARK: Lecture

    /// Tant que la carte est à l'écran et l'appli au premier plan : l'image en continu, et l'état
    /// de la caméra de temps en temps.
    @MainActor
    private func watch() async {
        var tick = 0
        while !Task.isCancelled {
            if UIApplication.shared.applicationState == .active {
                if local && tick % 10 == 0 { await loadInfo() }
                if !unconfigured && !isPrivate { await grab() }
            }
            tick += 1
            try? await Task.sleep(nanoseconds: local ? 800_000_000 : 2_500_000_000)
        }
    }

    @MainActor
    private func loadInfo() async {
        let id = device.id
        let fresh = try? await model.api.cameraInfo(id)
        if let fresh {
            info = fresh
        }
    }

    @MainActor
    private func grab() async {
        let id = device.id
        do {
            let data = try await model.api.cameraFrame(id, local: local)
            if let fresh = UIImage(data: data) {
                image = fresh
                frameError = nil
            }
        } catch {
            if Task.isCancelled { return }
            frameError = error.userMessage
        }
    }

    // MARK: Commandes

    /// Le doigt se pose : un pas part tout de suite. S'il reste posé, la rotation continue prend le relais.
    private func press(_ direction: String) {
        guard controlEnabled, pressed == nil else { return }
        pressed = direction
        stepping = direction
        pressCount += 1
        seq += 1
        let number = seq
        let id = device.id
        Haptics.tap()
        Task { @MainActor in
            do {
                try await model.api.cameraStep(id, direction: direction, seq: number, ms: CameraCard.stepMs)
            } catch {
                stepping = nil
                model.report(error)
            }
        }
        holdTask?.cancel()
        holdTask = Task { @MainActor in
            try? await Task.sleep(nanoseconds: CameraCard.holdNanos)
            if Task.isCancelled { return }
            if pressed == direction {
                move(direction)
            }
        }
    }

    /// Le doigt se lève : la rotation continue s'arrête ; un simple pas va au bout de sa course.
    private func release(_ direction: String) {
        guard pressed == direction else { return }
        pressed = nil
        holdTask?.cancel()
        holdTask = nil
        if moving != nil {
            stepping = nil
            stopMoving()
            return
        }
        // Un pas : la flèche reste allumée le temps du pas. Le serveur arrête la caméra de lui-même ;
        // un serveur plus ancien ne connaît pas les pas, l'arrêt part donc aussi d'ici (sans effet sinon).
        let mine = pressCount
        let id = device.id
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(CameraCard.stepMs) * 1_000_000)
            guard pressCount == mine, pressed == nil, moving == nil else { return }
            stepping = nil
            seq += 1
            let number = seq
            try? await model.api.cameraMove(id, direction: "stop", seq: number)
        }
    }

    private func move(_ direction: String) {
        guard controlEnabled, moving != direction else { return }
        moving = direction
        seq += 1
        let number = seq
        let id = device.id
        Haptics.tap()
        Task { @MainActor in
            do {
                try await model.api.cameraMove(id, direction: direction, seq: number)
            } catch {
                moving = nil
                model.report(error)
            }
        }
    }

    private func stopMoving() {
        guard moving != nil else { return }
        moving = nil
        seq += 1
        let number = seq
        let id = device.id
        Task { @MainActor in
            try? await model.api.cameraMove(id, direction: "stop", seq: number)
        }
    }

    private func setPrivacy(_ key: String, _ value: Bool) {
        let id = device.id
        saving = true
        Task { @MainActor in
            await model.act(value ? tr("Caméra masquée") : tr("Caméra réaffichée")) {
                info = try await model.api.cameraSet(id, key: key, value: .bool(value))
            }
            saving = false
        }
    }
}

/// L'image de la caméra en plein écran, couchée : on tourne le téléphone pour la voir en grand.
struct CameraFullScreen: View {
    let image: UIImage?
    let name: String
    let onClose: () -> Void

    init(image: UIImage?, name: String, onClose: @escaping () -> Void) {
        self.image = image
        self.name = name
        self.onClose = onClose
    }

    var body: some View {
        GeometryReader { geo in
            let wide: Bool = geo.size.width > geo.size.height
            ZStack {
                Color.black.ignoresSafeArea()
                if let image {
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .frame(width: wide ? geo.size.width : geo.size.height, height: wide ? geo.size.height : geo.size.width)
                        .rotationEffect(.degrees(wide ? 0 : 90))
                        .position(x: geo.size.width / 2, y: geo.size.height / 2)
                        .accessibilityLabel(Text(tr("Image de la caméra \(name)")))
                }
            }
            .overlay(alignment: .topTrailing) {
                Button(action: onClose) {
                    Image(systemName: "xmark")
                        .font(.headline.weight(.bold))
                        .foregroundStyle(Color.white)
                        .frame(width: 44, height: 44)
                        .background(Circle().fill(Color.white.opacity(0.2)))
                }
                .padding(16)
                .accessibilityLabel(Text(tr("Fermer")))
            }
        }
        .background(Color.black.ignoresSafeArea())
        .onTapGesture(count: 2) {
            onClose()
        }
        .statusBarHidden(true)
    }
}
