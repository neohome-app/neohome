import PhotosUI
import SwiftUI
import UIKit

/// Photos de la télé : on choisit des photos de l'iPhone, elles partent sur NeoHome et défilent
/// en diaporama en fond d'écran de l'accueil de la box (fondu enchaîné). Réglages : actif, durée, ordre.
struct TVPhotosView: View {
    @Environment(AppModel.self) private var model
    @State private var photos: [TVPhoto] = []
    @State private var settings = SlideshowSettings()
    @State private var picked: [PhotosPickerItem] = []
    @State private var thumbs: [String: UIImage] = [:]
    @State private var sending: (done: Int, total: Int)?
    @State private var message: String?
    @State private var loading = true
    @State private var toDelete: TVPhoto?

    private let columns = [GridItem(.adaptive(minimum: 104), spacing: 6)]
    private let intervals = [10, 20, 30, 60, 120, 300]

    var body: some View {
        List {
            Section {
                PhotosPicker(selection: $picked, maxSelectionCount: 50, matching: .images) {
                    Label(sending == nil ? tr("Ajouter des photos") : tr("Envoi \(sending!.done)/\(sending!.total)…"), systemImage: "plus.circle.fill")
                        .foregroundStyle(NeoStyle.ember)
                }
                .disabled(sending != nil || model.isDemo)
                .listRowBackground(NeoStyle.panel)
                if let sending {
                    ProgressView(value: Double(sending.done), total: Double(max(sending.total, 1)))
                        .tint(NeoStyle.ember)
                        .listRowBackground(NeoStyle.panel)
                }
            } footer: {
                Text(message ?? tr("Elles défilent en fond d'écran de l'accueil de la box TV, à la place du ciel. Les photos partent en qualité 4K."))
            }

            Section(tr("Diaporama")) {
                Toggle(tr("Sur l'accueil de la box"), isOn: Binding(get: { settings.enabled }, set: { settings.enabled = $0; save() }))
                    .tint(NeoStyle.ember)
                    .listRowBackground(NeoStyle.panel)
                Picker(tr("Chaque photo"), selection: Binding(get: { settings.interval }, set: { settings.interval = $0; save() })) {
                    ForEach(intervals, id: \.self) { s in Text(label(s)).tag(s) }
                }
                .listRowBackground(NeoStyle.panel)
                Toggle(tr("Ordre au hasard"), isOn: Binding(get: { settings.shuffle }, set: { settings.shuffle = $0; save() }))
                    .tint(NeoStyle.ember)
                    .listRowBackground(NeoStyle.panel)
            }

            Section {
                if loading && photos.isEmpty {
                    ProgressView().frame(maxWidth: .infinity).listRowBackground(NeoStyle.panel)
                } else if photos.isEmpty {
                    Text(tr("Pas encore de photo : la box affiche le ciel du moment."))
                        .foregroundStyle(NeoStyle.ink2)
                        .listRowBackground(NeoStyle.panel)
                } else {
                    LazyVGrid(columns: columns, spacing: 6) {
                        ForEach(photos) { p in
                            thumb(p)
                        }
                    }
                    .padding(.vertical, 6)
                    .listRowBackground(NeoStyle.panel)
                }
            } header: {
                Text(photos.isEmpty ? tr("Photos") : tr("Photos (\(photos.count))"))
            } footer: {
                if !photos.isEmpty { Text(tr("Appui long sur une photo pour la retirer.")) }
            }
        }
        .scrollContentBackground(.hidden)
        .background(AuroraBackground().ignoresSafeArea())
        .navigationTitle(tr("Photos de la télé"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await reload() }
        .refreshable { await reload() }
        .onChange(of: picked) { _, items in
            guard !items.isEmpty else { return }
            Task { await upload(items) }
        }
        .confirmationDialog(tr("Retirer cette photo du diaporama ?"), isPresented: Binding(get: { toDelete != nil }, set: { if !$0 { toDelete = nil } }), titleVisibility: .visible) {
            Button(tr("Retirer"), role: .destructive) {
                if let p = toDelete { Task { await remove(p) } }
            }
            Button(tr("Annuler"), role: .cancel) {}
        }
    }

    private func thumb(_ p: TVPhoto) -> some View {
        ZStack {
            Rectangle().fill(NeoStyle.panel2)
            if let img = thumbs[p.id] {
                Image(uiImage: img).resizable().scaledToFill()
            } else {
                ProgressView()
            }
        }
        .frame(height: 104)
        .clipShape(RoundedRectangle(cornerRadius: NeoStyle.cornerS, style: .continuous))
        .contentShape(Rectangle())
        .task(id: p.id) { await loadThumb(p) }
        .contextMenu {
            Button(role: .destructive) { toDelete = p } label: { Label(tr("Retirer du diaporama"), systemImage: "trash") }
        }
        .accessibilityLabel(p.by == nil ? tr("Photo") : tr("Photo ajoutée par ") + (p.by ?? ""))
    }

    private func label(_ s: Int) -> String { s < 60 ? "\(s) s" : tr("\(s / 60) min") }

    @MainActor private func reload() async {
        defer { loading = false }
        do {
            let a = try await model.api.tvPhotos()
            photos = a.photos
            settings = a.settings
            if !intervals.contains(settings.interval) { settings.interval = intervals.min(by: { abs($0 - settings.interval) < abs($1 - settings.interval) }) ?? 20 }
        } catch {
            message = error.localizedDescription
        }
    }

    @MainActor private func loadThumb(_ p: TVPhoto) async {
        guard thumbs[p.id] == nil, let data = try? await model.api.tvPhotoData(p.id), let img = UIImage(data: data) else { return }
        thumbs[p.id] = await img.byPreparingThumbnail(ofSize: CGSize(width: 240, height: 240)) ?? img
    }

    @MainActor private func upload(_ items: [PhotosPickerItem]) async {
        sending = (0, items.count)
        message = nil
        var failed = 0
        for item in items {
            do {
                guard let data = try await item.loadTransferable(type: Data.self), let jpeg = Self.prepare(data) else { failed += 1; continue }
                try await model.api.uploadTVPhoto(jpeg)
            } catch {
                failed += 1
                message = error.localizedDescription
            }
            sending = (sending!.done + 1, items.count)
        }
        sending = nil
        picked = []
        if failed == 0 { message = items.count == 1 ? tr("Photo envoyée : elle apparaît sur la box d'ici quelques minutes.") : tr("\(items.count) photos envoyées : elles apparaissent sur la box d'ici quelques minutes.") }
        else if message == nil { message = tr("\(failed) photo\(failed > 1 ? "s" : "") n'\(failed > 1 ? tr("ont") : "a") pas pu partir.") }
        await reload()
    }

    @MainActor private func remove(_ p: TVPhoto) async {
        do {
            try await model.api.deleteTVPhoto(p.id)
            photos.removeAll { $0.id == p.id }
            thumbs[p.id] = nil
        } catch {
            message = error.localizedDescription
        }
    }

    private func save() {
        let s = settings
        Task { @MainActor in
            do { settings = try await model.api.saveSlideshow(s) } catch { message = error.localizedDescription }
        }
    }

    /// En 4K (3840 px au plus sur le grand côté), JPEG de bonne qualité : 1 à 3 Mo par photo.
    static func prepare(_ data: Data) -> Data? {
        guard let img = UIImage(data: data) else { return nil }
        let maxSide: CGFloat = 3840
        let size = img.size
        let k = min(1, maxSide / max(size.width, size.height))
        let target = CGSize(width: (size.width * k).rounded(), height: (size.height * k).rounded())
        let format = UIGraphicsImageRendererFormat.default()
        format.scale = 1
        let resized = UIGraphicsImageRenderer(size: target, format: format).image { _ in img.draw(in: CGRect(origin: .zero, size: target)) }
        return resized.jpegData(compressionQuality: 0.92)
    }
}
