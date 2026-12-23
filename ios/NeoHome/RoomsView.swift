import SwiftUI

/// Onglet « Pièces » : chaque pièce en une ligne, avec sa consigne et ce qui la décide.
struct RoomsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.horizontalSizeClass) private var sizeClass

    var body: some View {
        NeoScreen {
            if let home = model.home {
                let groups: [HomeLevel] = HomeLayout.furnished(HomeLayout.levels(rooms: home.rooms, floors: home.floors))
                ForEach(groups) { group in
                    VStack(alignment: .leading, spacing: 8) {
                        if groups.count > 1 || !group.name.isEmpty {
                            Text(HomeLayout.title(group.name, count: groups.count))
                                .font(NeoStyle.display(.headline, weight: .semibold))
                                .foregroundStyle(NeoStyle.ink2)
                                .accessibilityAddTraits(.isHeader)
                        }
                        // Tablette : les mêmes vignettes que sur le tableau ; téléphone : une ligne par pièce.
                        CardGrid(minimum: sizeClass == .regular ? 230 : 320) {
                            ForEach(group.rooms) { room in
                                NavigationLink(value: Route.room(room.id)) {
                                    if sizeClass == .regular {
                                        RoomTile(room: room)
                                    } else {
                                        RoomRow(room: room, view: model.heatingView(room.id))
                                    }
                                }
                                .buttonStyle(PressableStyle())
                            }
                        }
                    }
                }
            } else if !model.offline {
                LoadingNote(text: tr("Lecture des pièces…"))
            }
        }
        .navigationTitle(tr("Pièces"))
        .refreshable { await model.refresh() }
    }
}

/// Une pièce en une ligne : température, consigne, programme ou dérogation.
struct RoomRow: View {
    let room: RoomSummary
    let view: RoomHeatingView?

    var body: some View {
        let t = room.temperature
        let color = NeoStyle.thermal(t)
        HStack(spacing: 12) {
            Capsule()
                .fill(t == nil ? NeoStyle.line : color)
                .frame(width: 5, height: 44)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(room.name)
                        .font(.headline)
                        .foregroundStyle(NeoStyle.ink)
                    if room.heating == true {
                        Image(systemName: "flame.fill")
                            .font(.caption)
                            .foregroundStyle(NeoStyle.ember)
                            .accessibilityHidden(true)
                    }
                    if !(room.issues ?? []).isEmpty {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.caption)
                            .foregroundStyle(NeoStyle.amber)
                            .accessibilityHidden(true)
                    }
                }
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink2)
                    .lineLimit(2)
            }
            Spacer(minLength: 8)
            Text(t == nil ? "–" : Fmt.degrees(t))
                .font(NeoStyle.display(.title2))
                .foregroundStyle(t == nil ? NeoStyle.ink3 : color)
            Chevron()
        }
        .padding(12)
        .background(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .fill(NeoStyle.panel)
        )
        .overlay(
            RoundedRectangle(cornerRadius: NeoStyle.cornerM, style: .continuous)
                .stroke(NeoStyle.line, lineWidth: 1)
        )
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
        .accessibilityHint(tr("Ouvre la pièce"))
        .accessibilityAddTraits(.isButton)
    }

    private var detail: String {
        var parts: [String] = []
        if let target = view?.target {
            parts.append(HeatingText.source(target))
            parts.append(target.frost ? tr("hors-gel") : tr("consigne \(Fmt.temperature(target.setpoint, compact: true))"))
        } else if let sp = room.setpoint {
            parts.append(tr("consigne \(Fmt.temperature(sp, compact: true))"))
        } else if room.temperature == nil {
            let n = Int(room.devices ?? 0)
            parts.append(n == 0 ? tr("aucun appareil") : tr("\(n) appareil\(n > 1 ? "s" : "")"))
        }
        if let program = view?.programName {
            parts.append(tr("« \(program) »"))
        } else if (room.heaters ?? 0) > 0, view != nil {
            parts.append(tr("manuel"))
        }
        return parts.joined(separator: " · ")
    }

    private var accessibilityText: String {
        var parts = [room.name]
        parts.append(room.temperature.map { Fmt.temperature($0) } ?? tr("pas de température"))
        if !detail.isEmpty { parts.append(detail) }
        if room.heating == true { parts.append(tr("chauffe")) }
        return parts.joined(separator: ", ")
    }
}
