import PhotosUI
import SwiftUI
import UIKit

/// The Draw! flow (src/capture.ts, single drawing): photo → cutout with a
/// threshold slider → name hint / artist / googly eyes / magic polish → upload.
struct DrawSheet: View {
    @EnvironmentObject var model: AppModel
    @Environment(\.dismiss) private var dismiss

    @State private var pickerItem: PhotosPickerItem?
    @State private var showCamera = false
    @State private var analysis: Cutout.Analysis?
    @State private var threshold: Float = 0.2
    @State private var cutout: Cutout.Result?
    @State private var working = false
    @State private var uploading = false
    @State private var error: String?
    @State private var hint = ""
    @State private var artist = UserDefaults.standard.string(forKey: "artist") ?? ""
    @State private var eyes = UserDefaults.standard.string(forKey: "sv.eyes") != "off"
    @State private var polish = UserDefaults.standard.string(forKey: "sv.polish") != "off"
    @State private var recutTask: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    if analysis == nil { pickStep } else { editStep }
                    if let error { Text(error).font(SV.font(14)).foregroundStyle(SV.berry).multilineTextAlignment(.center) }
                }
                .padding(18)
            }
            .background(SV.cream)
            .navigationTitle(analysis == nil ? "Draw a friend!" : "Looking good!")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
        .onChange(of: pickerItem) { _, item in
            guard let item else { return }
            Task {
                if let data = try? await item.loadTransferable(type: Data.self), let img = UIImage(data: data) { await load(img) }
                else { error = "Couldn’t open that photo." }
            }
        }
        .fullScreenCover(isPresented: $showCamera) {
            CameraPicker { img in showCamera = false; if let img { Task { await load(img) } } }.ignoresSafeArea()
        }
        .interactiveDismissDisabled(uploading)
    }

    private var pickStep: some View {
        VStack(spacing: 14) {
            Text("🖍️ Draw something on paper with a thick pen, then take a photo of it.")
                .font(SV.font(17, .medium)).foregroundStyle(SV.ink).multilineTextAlignment(.center)
            if working { ProgressView("Cutting it out…").padding() }
            if UIImagePickerController.isSourceTypeAvailable(.camera) {
                Button { showCamera = true } label: {
                    Label("Take a photo", systemImage: "camera.fill").font(SV.font(20, .heavy)).frame(maxWidth: .infinity).padding(.vertical, 14)
                }
                .buttonStyle(ChunkyButtonStyle(color: SV.berry, base: Color(hex: "#a31f2c"), radius: 22))
            }
            PhotosPicker(selection: $pickerItem, matching: .images) {
                Label("Choose a photo", systemImage: "photo.on.rectangle").font(SV.font(18, .heavy)).frame(maxWidth: .infinity).padding(.vertical, 12)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44"), radius: 22))
        }
    }

    private var editStep: some View {
        VStack(spacing: 14) {
            ZStack {
                Checkerboard().clipShape(RoundedRectangle(cornerRadius: 18))
                if let ui = cutout?.image.uiImage {
                    Image(uiImage: ui).resizable().scaledToFit().padding(12)
                } else if !working {
                    Text("Hmm, I can’t find a drawing. Try the slider!").font(SV.font(15)).foregroundStyle(SV.inkSoft).padding()
                }
                if working { ProgressView() }
            }
            .frame(height: 260)
            VStack(alignment: .leading, spacing: 4) {
                Text("Grab more ↔ less").font(SV.font(13)).foregroundStyle(SV.inkSoft)
                Slider(value: Binding(get: { Double(threshold) }, set: { threshold = Float($0); recut() }), in: 0.06...0.5)
                    .tint(SV.pine)
            }
            field("What did you draw? (optional)", $hint, "e.g. a happy cat")
            field("Artist name (optional)", $artist, "e.g. Maya")
            Toggle("👀 Googly eyes", isOn: $eyes).font(SV.font(16))
            Toggle("✨ Magic polish", isOn: $polish).font(SV.font(16))
            Button { upload() } label: {
                HStack { if uploading { ProgressView().tint(.white) }; Text(uploading ? "Bringing it to life…" : "🪄 Bring it to life!").font(SV.font(20, .heavy)) }
                    .frame(maxWidth: .infinity).padding(.vertical, 14)
            }
            .buttonStyle(ChunkyButtonStyle(color: SV.berry, base: Color(hex: "#a31f2c"), radius: 22))
            .disabled(cutout == nil || uploading)
            Button("Start over") { analysis = nil; cutout = nil; pickerItem = nil }.font(SV.font(15)).foregroundStyle(SV.inkSoft)
        }
    }

    private func field(_ label: String, _ text: Binding<String>, _ placeholder: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(SV.font(13)).foregroundStyle(SV.inkSoft)
            TextField(placeholder, text: text).font(SV.font(16, .medium)).padding(10)
                .background(.white, in: RoundedRectangle(cornerRadius: 12))
        }
    }

    private func load(_ img: UIImage) async {
        working = true
        error = nil
        let result: (Cutout.Analysis, Cutout.Result?)? = await Task.detached(priority: .userInitiated) {
            guard let src = Cutout.loadForAnalysis(img) else { return nil }
            let a = Cutout.analyze(src)
            return (a, Cutout.makeCutout(a, threshold: a.autoThreshold))
        }.value
        working = false
        guard let result else { error = "Couldn’t read that photo."; return }
        analysis = result.0
        threshold = result.0.autoThreshold
        cutout = result.1
    }

    private func recut() {
        guard let a = analysis else { return }
        let t = threshold
        recutTask?.cancel()
        recutTask = Task {
            try? await Task.sleep(nanoseconds: 120_000_000)
            if Task.isCancelled { return }
            working = true
            let c = await Task.detached(priority: .userInitiated) { Cutout.makeCutout(a, threshold: t) }.value
            if Task.isCancelled { return }
            cutout = c
            working = false
        }
    }

    private func upload() {
        guard let cut = cutout else { return }
        uploading = true
        error = nil
        UserDefaults.standard.set(artist.trimmingCharacters(in: .whitespaces), forKey: "artist")
        UserDefaults.standard.set(eyes ? "on" : "off", forKey: "sv.eyes")
        UserDefaults.standard.set(polish ? "on" : "off", forKey: "sv.polish")
        Task {
            do {
                _ = try await model.submit(cut, hint: VillageCode.cleanName(hint, max: 40), artist: VillageCode.cleanName(artist, max: 24), eyes: eyes, polish: polish)
                uploading = false
                dismiss()
            } catch {
                uploading = false
                if (error as? APIError)?.isAuth == true { dismiss(); model.promptUnlock("Please unlock this village to add drawings.") }
                else { self.error = (error as? APIError)?.errorDescription ?? error.localizedDescription }
            }
        }
    }
}

struct Checkerboard: View {
    var body: some View {
        Canvas { ctx, size in
            let s: CGFloat = 14
            ctx.fill(Path(CGRect(origin: .zero, size: size)), with: .color(.white))
            for y in stride(from: 0, to: size.height, by: s) {
                for x in stride(from: 0, to: size.width, by: s) where (Int(x / s) + Int(y / s)) % 2 == 0 {
                    ctx.fill(Path(CGRect(x: x, y: y, width: s, height: s)), with: .color(Color(hex: "#efe9e1")))
                }
            }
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
