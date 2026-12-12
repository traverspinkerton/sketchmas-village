import SwiftUI
import UIKit

struct PostcardButton: View {
    let model: AppModel
    @State private var captureID: UUID?
    @State private var picture: Picture?

    private struct Picture: Identifiable {
        let id = UUID()
        let image: UIImage
    }

    var body: some View {
        Button(action: capture) {
            Image(systemName: "camera.fill").font(.system(size: 19)).foregroundStyle(SV.pine)
                .frame(width: 44, height: 44)
        }
        .accessibilityLabel("Take a postcard")
        .disabled(captureID != nil)
        .sheet(item: $picture, onDismiss: { model.sheetOpen = false }) { item in
            PostcardPreview(image: item.image)
        }
    }

    private func capture() {
        guard let renderer = model.engine?.renderer else { return }
        let token = UUID()
        captureID = token
        renderer.capturePostcard { data, w, h in
            guard captureID == token else { return }
            captureID = nil
            guard let data, let provider = CGDataProvider(data: data as CFData),
                  let pixels = CGImage(width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32,
                     bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                     bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                     provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent)
            else { model.flash("Couldn't take a picture. Try again."); return }
            guard model.screen == .village && !model.sheetOpen && !model.drawSheetOpen else { return }
            model.sheetOpen = true
            picture = Picture(image: UIImage(cgImage: pixels))
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
            if captureID == token { captureID = nil; model.flash("Try again when the village is ready.") }
        }
    }
}

private struct PostcardPreview: View {
    @Environment(\.dismiss) private var dismiss
    let image: UIImage
    @State private var frame = 1
    @State private var sharing = false
    @State private var check = false
    @State private var left = Int.random(in: 3...9)
    @State private var right = Int.random(in: 3...9)
    @State private var answer = ""
    @State private var wrong = false
    private var border: UIColor {
        frame == 1 ? UIColor(red: 1, green: 0.98, blue: 0.95, alpha: 1) : UIColor(SV.pine)
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 16) {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 390)
                        .padding(frame == 0 ? 0 : 12).background(Color(uiColor: border)).shadow(radius: 3)
                    Picker("Border", selection: $frame) {
                        Text("Plain").tag(0)
                        Text("Cream").tag(1)
                        Text("Pine").tag(2)
                    }.pickerStyle(.segmented)
                    Text("Other visitors and drawings may appear in your picture.").font(.footnote)
                    if check {
                        Text("Grown-ups, what is \(left) × \(right)?")
                        TextField("Answer", text: $answer).keyboardType(.numberPad).textFieldStyle(.roundedBorder)
                        if wrong { Text("Try again").foregroundStyle(.red) }
                        Button("Cancel") { check = false; answer = ""; wrong = false }
                    }
                    Button(check ? "Continue" : "Save or share") {
                        guard check else { check = true; return }
                        guard Int(answer) == left * right else { wrong = true; return }
                        answer = ""
                        check = false
                        wrong = false
                        sharing = true
                    }.buttonStyle(.borderedProminent).tint(SV.pine)
                }.padding()
            }
            .navigationTitle("Your postcard")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { Button("Close") { dismiss() } }
            .sheet(isPresented: $sharing) { PostcardShare(image: framed()) }
        }
    }

    private func framed() -> UIImage {
        guard frame != 0 else { return image }
        let pad = floor(min(image.size.width, image.size.height) / 24)
        let rect = CGRect(origin: .zero, size: image.size).insetBy(dx: -pad, dy: -pad)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: rect.size, format: format).image { ctx in
            border.setFill()
            ctx.fill(CGRect(origin: .zero, size: rect.size))
            image.draw(at: CGPoint(x: pad, y: pad))
        }
    }
}

private struct PostcardShare: UIViewControllerRepresentable {
    let image: UIImage
    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: [image], applicationActivities: nil)
    }
    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
