import PhotosUI
import SwiftUI
import UIKit

/// The "Add a drawing" sheet (index.html #capture + src/capture.ts).
/// Two steps only: show it (camera or multi-photo picker) and watch the magic.
/// Closes automatically when the drawing steps out of its paper in the village.
struct DrawSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss

    @State private var pickerItems: [PhotosPickerItem] = []
    @State private var showCamera = false
    @State private var artist = UserDefaults.standard.string(forKey: "artist") ?? ""
    @State private var lineIndex = 0
    @State private var loadingPicker = false

    private var jobs: [MagicJob] { model.magicQueue?.jobs ?? [] }

    private var currentJob: MagicJob? {
        if let id = model.drawSelectedJobId, let hit = jobs.first(where: { $0.id == id }) { return hit }
        return jobs.first(where: { $0.state == .lifting || $0.state == .looking }) ?? jobs.last
    }

    private var liftLineKey: String {
        "\(model.drawSheetStep)-\(currentJob?.id ?? -1)-\(currentJob?.state.rawValue ?? "")"
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    if model.drawSheetStep == .magic, let job = currentJob {
                        magicStep(job)
                    } else {
                        cameraStep
                    }
                }
                .padding(18)
            }
            .background(SV.cream)
            .navigationTitle(model.drawSheetStep == .magic ? "" : "📷 Show your drawing!")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button { dismiss() } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 16, weight: .bold))
                            .foregroundStyle(SV.ink)
                    }
                    .accessibilityLabel("Close")
                }
            }
        }
        .onChange(of: pickerItems) { _, items in
            guard !items.isEmpty else { return }
            let picked = items
            pickerItems = []
            loadingPicker = true
            Task {
                var photos: [PackedPhoto] = []
                for item in picked {
                    if let data = try? await item.loadTransferable(type: Data.self), let photo = await PackedPhoto.pack({ UIImage(data: data) }) {
                        photos.append(photo)
                    }
                }
                loadingPicker = false
                model.ingestPhotos(photos, unreadable: picked.count - photos.count, artist: artist)
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { img in
                showCamera = false
                if let img {
                    Task {
                        let photo = await PackedPhoto.pack { img }
                        model.ingestPhotos(photo.map { [$0] } ?? [], unreadable: photo == nil ? 1 : 0, artist: artist)
                    }
                }
            }
            .ignoresSafeArea()
        }
        .onChange(of: model.magicQueue?.revision) { _, _ in
            guard model.drawSheetStep == .magic, let cur = currentJob else { return }
            if cur.state == .done, let next = jobs.first(where: { $0.state != .done }) {
                model.drawSelectedJobId = next.id
                lineIndex = 0
            }
        }
        .task(id: liftLineKey) {
            lineIndex = 0
            guard model.drawSheetStep == .magic, let job = currentJob, job.state == .lifting else { return }
            let count = liftLines(for: job).count
            while !Task.isCancelled && lineIndex < count - 1 {
                try? await Task.sleep(nanoseconds: 3_400_000_000)
                guard !Task.isCancelled else { break }
                lineIndex += 1
            }
        }
    }

    // MARK: Step 1 — Camera / Pick photo

    private var cameraStep: some View {
        VStack(spacing: 16) {
            if loadingPicker {
                ProgressView("Opening photo…").padding(.vertical, 8)
            }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button { showCamera = true } label: {
                    Label("Take a photo", systemImage: "camera.fill")
                        .font(SV.font(20, .heavy))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 14)
                }
                .buttonStyle(ChunkyButtonStyle(color: SV.berry, base: Color(hex: "#a31f2c"), radius: 22))
            } else {
                Text("📷 No camera here, so tap Pick photo instead!")
                    .font(SV.font(15, .medium))
                    .foregroundStyle(SV.inkSoft)
                    .multilineTextAlignment(.center)
                    .padding(.vertical, 8)
            }

            PhotosPicker(selection: $pickerItems, maxSelectionCount: 60, matching: .images) {
                Text("🖼️ Pick photo")
                    .font(SV.font(19, .heavy))
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 13)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 22))
            .accessibilityIdentifier("btn-pick-photo")

            VStack(alignment: .leading, spacing: 6) {
                Text("Who drew it?")
                    .font(SV.font(14, .semibold))
                    .foregroundStyle(SV.inkSoft)
                TextField("First name (optional)", text: $artist)
                    .font(SV.font(16, .medium))
                    .padding(12)
                    .background(.white, in: RoundedRectangle(cornerRadius: 14))
                    .overlay(RoundedRectangle(cornerRadius: 14).stroke(SV.ink.opacity(0.12), lineWidth: 1.5))
                    .onChange(of: artist) { _, newValue in
                        let trimmed = String(newValue.prefix(24))
                        if trimmed != newValue { artist = trimmed }
                        UserDefaults.standard.set(trimmed.trimmingCharacters(in: .whitespaces), forKey: "artist")
                    }
            }
            .padding(.top, 4)

            Text("Tape, shadows and messy tables are fine. Just get the whole drawing in.")
                .font(SV.font(14, .medium))
                .foregroundStyle(SV.inkSoft)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 8)
        }
    }

    // MARK: Step 2 — Watch the magic

    private func magicStep(_ job: MagicJob) -> some View {
        let working = job.state == .waiting || job.state == .looking || job.state == .lifting
        let queueBusy = model.magicQueue?.busy ?? false
        return VStack(spacing: 14) {
            MagicPaperCard(
                previewUI: job.previewUI,
                aspect: CGFloat(max(0.4, min(2.0, job.photo.aspect))),
                box: job.state == .nothing ? nil : job.star?.box,
                working: working
            )
                .frame(height: 290)
                .padding(.top, 4)

            Text(magicTitle(for: job))
                .font(SV.font(24, .heavy))
                .foregroundStyle(SV.ink)
                .multilineTextAlignment(.center)

            Text(magicLine(for: job))
                .font(SV.font(16, .medium))
                .foregroundStyle(SV.inkSoft)
                .multilineTextAlignment(.center)
                .frame(minHeight: 24)

            if jobs.count >= 2 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(jobs) { j in
                            Button {
                                model.drawSelectedJobId = j.id
                                lineIndex = 0
                            } label: {
                                ZStack(alignment: .bottomTrailing) {
                                    if let thumb = j.thumbUI {
                                        Image(uiImage: thumb)
                                            .resizable()
                                            .scaledToFill()
                                            .frame(width: 54, height: 54)
                                            .clipped()
                                    } else {
                                        Color.white.frame(width: 54, height: 54)
                                    }
                                    if j.state == .done || j.state == .nothing || j.state == .failed {
                                        Text(j.state == .done ? "✓" : "?")
                                            .font(.system(size: 11, weight: .heavy))
                                            .foregroundStyle(.white)
                                            .frame(width: 20, height: 20)
                                            .background(j.state == .done ? SV.pine : SV.berry, in: Circle())
                                            .padding(2)
                                    }
                                }
                                .clipShape(RoundedRectangle(cornerRadius: 12))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 12)
                                        .stroke(j.id == job.id ? SV.pine : Color(hex: "#e6e2f0"), lineWidth: j.id == job.id ? 3 : 2)
                                )
                                .opacity(j.id == job.id || j.state == .done ? 1 : 0.65)
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(.horizontal, 4)
                    .padding(.vertical, 4)
                }
            }

            VStack(spacing: 10) {
                if job.state == .nothing || job.blocked {
                    Button {
                        model.magicQueue?.remove(job)
                        model.drawSheetStep = .camera
                    } label: {
                        Text("📷 Try another photo")
                            .font(SV.font(19, .heavy))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 13)
                    }
                    .buttonStyle(ChunkyButtonStyle(color: SV.berry, base: Color(hex: "#a31f2c"), radius: 22))
                }

                if job.state == .failed && !job.resting && !job.blocked {
                    Button {
                        model.magicQueue?.retry(job)
                    } label: {
                        Text("🔄 Try again")
                            .font(SV.font(17, .heavy))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 11)
                    }
                    .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 20))
                }

                Button { dismiss() } label: {
                    Text(working || queueBusy ? "Keep playing while I work" : "Back to the village")
                        .font(SV.font(16, .bold))
                        .foregroundStyle(SV.ink)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 12)
                        .background(.white, in: RoundedRectangle(cornerRadius: 18))
                        .overlay(RoundedRectangle(cornerRadius: 18).stroke(SV.ink.opacity(0.14), lineWidth: 2))
                }
                .buttonStyle(.plain)
            }
            .padding(.top, 6)
        }
    }

    private func article(_ kind: String) -> String {
        guard let first = kind.first else { return "a" }
        return "aeiouAEIOU".contains(first) ? "an" : "a"
    }

    private func liftLines(for job: MagicJob) -> [String] {
        let name = (job.star?.name.isEmpty == false) ? job.star!.name : "your drawing"
        return [
            "Peeling \(name) off the paper…",
            "Shaking off the tape and crumbs…",
            "Puffing up the squishy bits…",
            "Showing \(name) how to wave…",
            "Practising a big hello…",
            "\(name) is almost ready…",
        ]
    }

    private func magicTitle(for job: MagicJob) -> String {
        switch job.state {
        case .waiting, .looking:
            return "Ooh, let me see…"
        case .lifting:
            if let s = job.star { return "I see \(article(s.kind)) \(s.kind)!" }
            return "I see it!"
        case .done:
            let name = (job.star?.name.isEmpty == false) ? job.star!.name : "Your drawing"
            return "\(name) is in the village!"
        case .nothing:
            return "I couldn’t find a drawing"
        case .failed:
            if job.blocked { return "Let’s try a different one!" }
            return job.resting ? "The magic is resting" : "The magic fizzled"
        }
    }

    private func magicLine(for job: MagicJob) -> String {
        switch job.state {
        case .waiting, .looking:
            return "Looking at every line and color."
        case .lifting:
            let lines = liftLines(for: job)
            return lines[min(lines.count - 1, lineIndex)]
        case .done:
            return "Go and say hello."
        case .nothing:
            return "Get a little closer so the drawing fills the picture."
        case .failed:
            if job.blocked {
                return job.blockedMessage ?? "Let’s keep our village friendly for kids! Please try a different drawing."
            }
            return job.resting
                ? "So many drawings today! Come back tomorrow for more."
                : "Your drawing is safe. Check the internet and try again."
        }
    }
}

/// Tilted white-bordered paper card showing the photo, spotlight box, and magic sweep.
private struct MagicPaperCard: View {
    let previewUI: UIImage?
    let aspect: CGFloat
    let box: [Float]?
    let working: Bool
    @State private var wiggle = false
    @State private var sweep: CGFloat = -1.2

    var body: some View {
        GeometryReader { outer in
            let maxH = outer.size.height - 16
            let maxW = outer.size.width * 0.92
            let w = min(maxW, maxH * aspect)
            let h = w / aspect

            Group {
                if let ui = previewUI {
                    Image(uiImage: ui)
                        .resizable()
                        .scaledToFill()
                } else {
                    Color.white
                }
            }
            .frame(width: w, height: h)
            .clipped()
            .overlay {
                if let box, box.count >= 4 {
                    let x0 = CGFloat(box[0] / 1000 - 0.02) * w
                    let y0 = CGFloat(box[1] / 1000 - 0.02) * h
                    let bw = CGFloat((box[2] - box[0]) / 1000 + 0.04) * w
                    let bh = CGFloat((box[3] - box[1]) / 1000 + 0.04) * h
                    let rect = CGRect(x: x0, y: y0, width: max(12, bw), height: max(12, bh))

                    // Dim everything outside the spotted drawing.
                    Path { p in
                        p.addRect(CGRect(x: 0, y: 0, width: w, height: h))
                        p.addRoundedRect(in: rect, cornerSize: CGSize(width: 22, height: 22))
                    }
                    .fill(Color(red: 30 / 255, green: 32 / 255, blue: 60 / 255).opacity(0.48), style: FillStyle(eoFill: true))
                    .transition(.opacity)

                    if working {
                        RoundedRectangle(cornerRadius: 22)
                            .stroke(Color.white.opacity(0.95), style: StrokeStyle(lineWidth: 3, dash: [7, 5]))
                            .frame(width: rect.width, height: rect.height)
                            .position(x: rect.midX, y: rect.midY)
                    }
                }
            }
            .overlay {
                if working {
                    LinearGradient(
                        stops: [
                            .init(color: .clear, location: 0.36),
                            .init(color: Color(hex: "#ffec96").opacity(0.65), location: 0.48),
                            .init(color: Color.white.opacity(0.8), location: 0.51),
                            .init(color: .clear, location: 0.64),
                        ],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    )
                    .frame(width: w * 2, height: h * 2)
                    .offset(x: sweep * w)
                    .blendMode(.softLight)
                    .allowsHitTesting(false)
                }
            }
            .clipped()
            .padding(7)
            .background(Color.white, in: RoundedRectangle(cornerRadius: 12))
            .shadow(color: SV.ink.opacity(0.26), radius: 14, y: 7)
            .rotationEffect(.degrees(working ? (wiggle ? 1.8 : -2.4) : -2.0))
            .offset(y: working && wiggle ? -5 : 0)
            .frame(width: outer.size.width, height: outer.size.height)
        }
        .onAppear { startAnimations() }
        .onChange(of: working) { _, _ in startAnimations() }
    }

    private func startAnimations() {
        if working {
            withAnimation(.easeInOut(duration: 1.3).repeatForever(autoreverses: true)) { wiggle = true }
            sweep = -1.2
            withAnimation(.easeInOut(duration: 2.1).repeatForever(autoreverses: false)) { sweep = 1.2 }
        } else {
            withAnimation(.easeOut(duration: 0.25)) { wiggle = false }
        }
    }
}

/// System camera (UIImagePickerController).
struct CameraPicker: UIViewControllerRepresentable {
    var onDone: (UIImage?) -> Void

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let p = UIImagePickerController()
        p.sourceType = .camera
        p.delegate = context.coordinator
        return p
    }

    func updateUIViewController(_ uiViewController: UIImagePickerController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(onDone) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let onDone: (UIImage?) -> Void
        init(_ f: @escaping (UIImage?) -> Void) { onDone = f }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            onDone(info[.originalImage] as? UIImage)
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { onDone(nil) }
    }
}
