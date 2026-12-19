import SwiftUI
import UIKit

/// Thème sombre de l'app web (web/src/app.css) : basalte et neige pour le cadre,
/// braise et glacier réservés à ce qui chauffe ou gèle.
enum NeoStyle {
    static let background = Color(hex: 0x0F151D)
    static let background2 = Color(hex: 0x141C26)
    static let panel = Color(hex: 0x18212C)
    static let panel2 = Color(hex: 0x1D2733)
    static let ink = Color(hex: 0xEEF2F6)
    static let ink2 = Color(hex: 0xAAB4C1)
    static let ink3 = Color(hex: 0x6F7B8A)
    static let line = Color(hex: 0x253140)
    static let line2 = Color(hex: 0x324152)
    /// Braise : l'accent de l'app (chauffe, boutons principaux)
    static let ember = Color(hex: 0xFF6B2C)
    static let emberSoft = Color(hex: 0x3A2015)
    static let glacier = Color(hex: 0x2F8FEA)
    static let glacierSoft = Color(hex: 0x142A40)
    static let moss = Color(hex: 0x2F8F63)
    static let mossSoft = Color(hex: 0x12301F)
    static let amber = Color(hex: 0xE0A21B)
    static let amberSoft = Color(hex: 0x33270B)
    static let alert = Color(hex: 0xE25555)
    static let alertSoft = Color(hex: 0x3A1717)
    static let night = Color(hex: 0x7B6CF6)

    static let cornerS: CGFloat = 10
    static let cornerM: CGFloat = 16
    static let cornerL: CGFloat = 24

    /// Couleur d'une température (même échelle que le web).
    static func thermal(_ temperature: Double?) -> Color {
        let c = Thermal.rgb(temperature)
        return Color(red: Double(c.r) / 255, green: Double(c.g) / 255, blue: Double(c.b) / 255)
    }

    static func presetColor(_ preset: Preset) -> Color {
        switch preset {
        case .comfort: return ember
        case .eco: return moss
        case .night: return night
        case .frost: return glacier
        }
    }

    /// Titres arrondis (proches de Sora), qui suivent la taille de texte choisie dans Réglages.
    static func display(_ style: Font.TextStyle, weight: Font.Weight = .bold) -> Font {
        .system(style, design: .rounded).weight(weight)
    }

    /// Barres de navigation et d'onglets sombres et opaques.
    @MainActor static func applyUIKitAppearance() {
        // iOS 26 (Liquid Glass) : on garde le style système.
        if #available(iOS 26, *) { return }
        let nav = UINavigationBarAppearance()
        nav.configureWithOpaqueBackground()
        nav.backgroundColor = UIColor(background)
        nav.shadowColor = .clear
        nav.titleTextAttributes = [.foregroundColor: UIColor(ink)]
        nav.largeTitleTextAttributes = [.foregroundColor: UIColor(ink)]
        UINavigationBar.appearance().standardAppearance = nav
        UINavigationBar.appearance().scrollEdgeAppearance = nav
        UINavigationBar.appearance().compactAppearance = nav

        let tab = UITabBarAppearance()
        tab.configureWithOpaqueBackground()
        tab.backgroundColor = UIColor(background2)
        UITabBar.appearance().standardAppearance = tab
        UITabBar.appearance().scrollEdgeAppearance = tab
    }
}

extension Color {
    init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 0xFF) / 255, green: Double((hex >> 8) & 0xFF) / 255, blue: Double(hex & 0xFF) / 255)
    }
}

extension View {
    /// Carte standard : en verre (1.21) ou panneau sombre si le verre est coupé dans Réglages.
    func neoCard(padding: CGFloat = 16, tint: Color? = nil) -> some View {
        modifier(NeoCardModifier(padding: padding, tint: tint))
    }
}

/// Bouton principal : pilule braise, texte blanc.
struct NeoPrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .foregroundStyle(Color.white)
            .padding(.vertical, 14).padding(.horizontal, 20)
            .frame(maxWidth: .infinity)
            .background(NeoStyle.ember.opacity(isEnabled ? (configuration.isPressed ? 0.85 : 1) : 0.4), in: Capsule())
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Pastille de choix (mode de la maison, préréglages) : pleine quand elle est choisie.
struct NeoChipStyle: ButtonStyle {
    var selected: Bool
    var tint: Color
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    init(selected: Bool, tint: Color = NeoStyle.ink) {
        self.selected = selected
        self.tint = tint
    }

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(selected ? (tint == NeoStyle.ink ? NeoStyle.panel : Color.white) : NeoStyle.ink2)
            .padding(.vertical, 10).padding(.horizontal, 12)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(
                RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                    .fill(selected ? tint : NeoStyle.panel2)
            )
            .overlay(
                RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                    .stroke(selected ? tint : NeoStyle.line, lineWidth: 1)
            )
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.45)
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.97 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Léger enfoncement au toucher (tuiles de pièces).
struct PressableStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .contentShape(Rectangle())
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
            .opacity(configuration.isPressed ? 0.85 : 1)
            .animation(.easeOut(duration: 0.12), value: configuration.isPressed)
    }
}

/// Retours tactiles des actions.
@MainActor
enum Haptics {
    static func success() {
        UINotificationFeedbackGenerator().notificationOccurred(.success)
    }

    static func error() {
        UINotificationFeedbackGenerator().notificationOccurred(.error)
    }

    static func tap() {
        UIImpactFeedbackGenerator(style: .light).impactOccurred()
    }
}

/// Liens vers le site NeoHome.
enum NeoLinks {
    /// Page de téléchargement du contrôleur (Raspberry Pi, PC Linux, Windows) : gratuit, rien à acheter.
    static let install = URL(string: "https://neohome.fr/telecharger/")!
}
