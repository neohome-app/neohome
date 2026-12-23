import SwiftUI

// Petits éléments communs aux écrans de la 1.1.

/// Titre de section (« Historique », « Programmes »), avec un sous-titre discret.
struct SectionTitle: View {
    let title: String
    var subtitle: String?

    init(_ title: String, subtitle: String? = nil) {
        self.title = title
        self.subtitle = subtitle
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(NeoStyle.display(.headline))
                .foregroundStyle(NeoStyle.ink)
                .accessibilityAddTraits(.isHeader)
            if let subtitle {
                Text(subtitle)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// « Chargement… » centré.
struct LoadingNote: View {
    var text = tr("Lecture…")

    var body: some View {
        HStack {
            Spacer()
            ProgressView(text)
                .tint(NeoStyle.ember)
                .foregroundStyle(NeoStyle.ink2)
            Spacer()
        }
        .padding(.vertical, 40)
    }
}

/// Message quand il n'y a rien à montrer (ou que la lecture a échoué).
struct EmptyNote: View {
    let symbol: String
    let title: String
    var text: String?
    var retry: (() -> Void)?

    var body: some View {
        VStack(spacing: 10) {
            Image(systemName: symbol)
                .font(.largeTitle)
                .foregroundStyle(NeoStyle.ink3)
                .accessibilityHidden(true)
            Text(title)
                .font(.headline)
                .foregroundStyle(NeoStyle.ink)
                .multilineTextAlignment(.center)
            if let text {
                Text(text)
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let retry {
                Button(tr("Réessayer"), action: retry)
                    .buttonStyle(NeoChipStyle(selected: false))
                    .frame(maxWidth: 200)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)
        .padding(.horizontal, 16)
    }
}

/// Explication rangée derrière un « ⓘ » : le texte n'apparaît que si on le demande.
struct InfoButton: View {
    let text: String
    @State private var open = false

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Button {
            open = true
        } label: {
            Image(systemName: "info.circle")
                .font(.body)
                .foregroundStyle(NeoStyle.ink3)
                .frame(minWidth: 36, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(tr("Explication"))
        .accessibilityHint(text)
        .popover(isPresented: $open) {
            Text(text)
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(16)
                .frame(width: 300, alignment: .leading)
                .presentationCompactAdaptation(.popover)
                .presentationBackground(NeoStyle.panel2)
        }
    }
}

/// Titre de section avec son explication derrière « ⓘ ».
struct SectionTitleInfo: View {
    let title: String
    let info: String

    init(_ title: String, info: String) {
        self.title = title
        self.info = info
    }

    var body: some View {
        HStack(spacing: 2) {
            Text(title)
                .font(NeoStyle.display(.headline))
                .foregroundStyle(NeoStyle.ink)
                .accessibilityAddTraits(.isHeader)
            InfoButton(info)
            Spacer(minLength: 0)
        }
    }
}

/// Pastille d'état (« En ligne », « Urgent »…).
struct Pill: View {
    let text: String
    var color: Color = NeoStyle.ink2

    var body: some View {
        Text(text)
            .font(.caption.weight(.bold))
            .foregroundStyle(color)
            .lineLimit(1)
            .padding(.horizontal, 9)
            .padding(.vertical, 3)
            .background(Capsule().fill(color.opacity(0.16)))
    }
}

/// Chiffre clé : libellé, grande valeur, précision.
struct StatTile: View {
    let label: String
    let value: String
    var detail: String?
    var color: Color = NeoStyle.ink

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label.uppercased())
                .font(.caption2.weight(.bold))
                .foregroundStyle(NeoStyle.ink3)
                .lineLimit(2)
            Text(value)
                .font(NeoStyle.display(.title3))
                .foregroundStyle(color)
                .lineLimit(1)
                .minimumScaleFactor(0.6)
            if let detail {
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(NeoStyle.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .stroke(NeoStyle.line, lineWidth: 1)
        )
        .accessibilityElement(children: .combine)
    }
}

/// Ligne d'une liste en carte : icône, titre, sous-titre, et ce qu'on veut à droite.
struct CardRow<Trailing: View>: View {
    let symbol: String
    var tint: Color = NeoStyle.ink2
    let title: String
    var subtitle: String?
    @ViewBuilder var trailing: () -> Trailing

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            Image(systemName: symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: 34, height: 34)
                .background(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous).fill(NeoStyle.background2))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
                if let subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(NeoStyle.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            Spacer(minLength: 4)
            trailing()
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(NeoStyle.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .stroke(NeoStyle.line, lineWidth: 1)
        )
    }
}

extension CardRow where Trailing == EmptyView {
    init(symbol: String, tint: Color = NeoStyle.ink2, title: String, subtitle: String? = nil) {
        self.init(symbol: symbol, tint: tint, title: title, subtitle: subtitle, trailing: { EmptyView() })
    }
}

/// Chevron des lignes qui ouvrent un écran.
struct Chevron: View {
    var body: some View {
        Image(systemName: "chevron.right")
            .font(.caption.weight(.bold))
            .foregroundStyle(NeoStyle.ink3)
            .accessibilityHidden(true)
    }
}

/// Fond et marges communs des écrans qui défilent.
struct NeoScreen<Content: View>: View {
    @Environment(AppModel.self) private var model
    private let content: () -> Content

    init(@ViewBuilder content: @escaping () -> Content) {
        self.content = content
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if model.offline {
                    OfflineBanner(lastUpdate: model.lastUpdate)
                }
                content()
            }
            .padding(.horizontal, 16)
            .padding(.top, 8)
            .padding(.bottom, 24)
        }
        .background(AuroraBackground().ignoresSafeArea())
    }
}

/// Des cartes côte à côte quand il y a la place (tablette), l'une sous l'autre sinon (téléphone).
struct CardGrid<Content: View>: View {
    var minimum: CGFloat = 320
    @ViewBuilder var content: () -> Content

    var body: some View {
        LazyVGrid(columns: [GridItem(.adaptive(minimum: minimum), spacing: 14, alignment: .top)], alignment: .leading, spacing: 14) {
            content()
        }
    }
}

/// Deux colonnes de cartes sur tablette ; sur téléphone, la première puis la seconde.
struct TwoColumns<Left: View, Right: View>: View {
    @Environment(\.horizontalSizeClass) private var sizeClass
    @ViewBuilder var left: () -> Left
    @ViewBuilder var right: () -> Right

    var body: some View {
        if sizeClass == .regular {
            HStack(alignment: .top, spacing: 18) {
                VStack(alignment: .leading, spacing: 18) { left() }
                    .frame(maxWidth: .infinity, alignment: .topLeading)
                VStack(alignment: .leading, spacing: 18) { right() }
                    .frame(maxWidth: .infinity, alignment: .topLeading)
            }
        } else {
            left()
            right()
        }
    }
}

extension Color {
    /// « #F4892F » → couleur (gris sans valeur lisible).
    init(css: String?) {
        let clean = (css ?? "").trimmingCharacters(in: CharacterSet(charactersIn: "# "))
        if clean.count == 6, let value = UInt32(clean, radix: 16) {
            self.init(hex: value)
        } else {
            self = NeoStyle.ink2
        }
    }
}

/// Couleurs des niveaux (santé, activité).
enum LevelStyle {
    static func color(_ level: String) -> Color {
        switch level {
        case "ok": return NeoStyle.moss
        case "warn", "warning", "partial": return NeoStyle.amber
        case "alert", "error", "bad": return NeoStyle.alert
        default: return NeoStyle.glacier
        }
    }

    static func symbol(_ level: String) -> String {
        switch level {
        case "ok": return "checkmark.circle.fill"
        case "warn", "warning": return "exclamationmark.triangle.fill"
        case "alert", "error": return "exclamationmark.octagon.fill"
        default: return "info.circle.fill"
        }
    }
}
