import SwiftUI

/// La chaudière en un coup d'œil : courant, brûleur, consommation, et « est-ce qu'elle marche ? ».
struct BoilerCard: View {
    let boiler: BoilerSummary
    let now: Date

    var body: some View {
        let bad = boiler.needsAttention
        let starts = boiler.startsLastHour
        VStack(alignment: .leading, spacing: 12) {
            Text(tr("Chaudière"))
                .font(NeoStyle.display(.headline))
                .foregroundStyle(NeoStyle.ink)
                .accessibilityAddTraits(.isHeader)
            HStack(spacing: 8) {
                state(title: tr("Courant"),
                      value: boiler.powered == false ? tr("Non") : tr("Oui"),
                      symbol: boiler.powered == false ? "powerplug" : "bolt.fill",
                      color: boiler.powered == false ? NeoStyle.alert : NeoStyle.moss)
                state(title: tr("Brûleur"),
                      value: boiler.burnerOn == true ? tr("ACTIF") : tr("INACTIF"),
                      symbol: boiler.burnerOn == true ? "flame.fill" : "flame",
                      color: boiler.burnerOn == true ? NeoStyle.ember : NeoStyle.ink3)
                state(title: tr("Conso."),
                      value: Fmt.watts(boiler.watts),
                      symbol: "gauge.with.dots.needle.33percent",
                      color: NeoStyle.ink2)
            }
            if let verdict = boiler.verdict, !verdict.isEmpty {
                Text(verdict)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(bad ? NeoStyle.alert : NeoStyle.ink)
                    .fixedSize(horizontal: false, vertical: true)
            }
            hourStrip
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tr("\(starts) allumage\(starts > 1 ? "s" : "") dans la dernière heure"))
            if let c = boiler.consumption, c.idleW != nil || c.activeW != nil {
                Text(tr("Au repos ≈ \(Fmt.watts(c.idleW)) · en chauffe ≈ \(Fmt.watts(c.activeW))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
        }
        .neoCard(tint: bad ? NeoStyle.alert : nil)
    }

    private func state(title: String, value: String, symbol: String, color: Color) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(title.uppercased())
                .font(.caption2.weight(.bold))
                .foregroundStyle(NeoStyle.ink3)
            HStack(spacing: 4) {
                Image(systemName: symbol)
                    .accessibilityHidden(true)
                Text(value)
                    .lineLimit(1)
                    .minimumScaleFactor(0.7)
            }
            .font(.subheadline.weight(.bold))
            .foregroundStyle(color)
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous)
                .fill(NeoStyle.background2)
        )
        .accessibilityElement(children: .combine)
    }

    /// La dernière heure : un trait par allumage.
    private var hourStrip: some View {
        let starts = boiler.lastHour?.starts ?? []
        let end = now.timeIntervalSince1970 * 1000
        let begin = end - 3_600_000
        let count = boiler.startsLastHour
        return VStack(spacing: 4) {
            GeometryReader { geo in
                ZStack(alignment: .leading) {
                    Capsule().fill(NeoStyle.background2)
                    ForEach(Array(starts.enumerated()), id: \.offset) { item in
                        let x = Swift.max(0, Swift.min(1, (item.element - begin) / 3_600_000))
                        RoundedRectangle(cornerRadius: 1.5)
                            .fill(NeoStyle.ember)
                            .frame(width: 3, height: geo.size.height)
                            .offset(x: x * (geo.size.width - 3))
                    }
                }
            }
            .frame(height: 14)
            HStack {
                Text(tr("il y a 1 h"))
                Spacer()
                Text(tr("\(count) allumage\(count > 1 ? "s" : "")"))
                    .fontWeight(.bold)
                Spacer()
                Text(tr("maintenant"))
            }
            .font(.caption2)
            .foregroundStyle(NeoStyle.ink3)
        }
    }
}
