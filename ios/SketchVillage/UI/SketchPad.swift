import SwiftUI
import UIKit

private enum SketchMotion: String, CaseIterable {
    case hopper = "Hop", walker = "Walk", flyer = "Fly", vehicle = "Drive", still = "Stay"

    var behavior: String {
        switch self {
        case .hopper: "hopper"
        case .walker: "walker"
        case .flyer: "flyer"
        case .vehicle: "vehicle"
        case .still: "still"
        }
    }

    var greeting: String {
        switch self {
        case .hopper: "Boing! Can you jump as high as me?"
        case .walker: "Race you to the next tree!"
        case .flyer: "Look up! I can see your whole village!"
        case .vehicle: "Beep beep! One more lap around the village?"
        case .still: "I found my favorite spot. Come visit me!"
        }
    }
}

private enum InkTool: String, CaseIterable { case pen = "Pen", fill = "Fill", erase = "Eraser" }

/// One opaque, fixed-size page per undo step. Live strokes stay vector until finger-up,
/// so rotation never stretches the drawing and long drags do not grow the history.
private final class SketchBook: ObservableObject {
    static let side: CGFloat = 640
    private static let bounds = CGRect(x: 0, y: 0, width: side, height: side)
    private static func render(_ draw: (CGContext) -> Void) -> UIImage {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        format.preferredRange = .standard
        return UIGraphicsImageRenderer(bounds: bounds, format: format).image { holder in
            holder.cgContext.setFillColor(UIColor.white.cgColor)
            holder.cgContext.fill(bounds)
            draw(holder.cgContext)
        }
    }

    private static let blank = render { _ in }
    @Published private(set) var page = SketchBook.blank
    private var past: [UIImage] = []
    private var future: [UIImage] = []
    var canUndo: Bool { !past.isEmpty }
    var canRedo: Bool { !future.isEmpty }
    var hasDrawing: Bool { page !== Self.blank }

    private func commit(_ next: UIImage) {
        past.append(page)
        if past.count > 16 { past.removeFirst() }
        future.removeAll()
        page = next
    }

    func undo() {
        guard let previous = past.popLast() else { return }
        future.append(page)
        page = previous
    }

    func redo() {
        guard let next = future.popLast() else { return }
        past.append(page)
        page = next
    }

    func clear() { if hasDrawing { commit(Self.blank) } }

    func stroke(_ points: [CGPoint], width: CGFloat, color: UIColor) {
        guard let first = points.first else { return }
        commit(Self.render { ctx in
            page.draw(in: Self.bounds)
            ctx.setStrokeColor(color.cgColor)
            ctx.setFillColor(color.cgColor)
            ctx.setLineWidth(width)
            ctx.setLineCap(.round)
            ctx.setLineJoin(.round)
            ctx.fillEllipse(in: CGRect(x: first.x - width / 2, y: first.y - width / 2, width: width, height: width))
            ctx.addLines(between: points)
            ctx.strokePath()
        })
    }

    func fill(_ point: CGPoint, color: UIColor) {
        guard let cg = page.cgImage, let ctx = RGBAImage.context(cg.width, cg.height),
              let data = ctx.data else { return }
        ctx.draw(cg, in: Self.bounds)
        let w = cg.width, h = cg.height
        let pixels = data.assumingMemoryBound(to: UInt32.self)
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        guard color.getRed(&r, green: &g, blue: &b, alpha: &a) else { return }
        let rgb = UInt32((r * 255).rounded()) | (UInt32((g * 255).rounded()) << 8) | (UInt32((b * 255).rounded()) << 16)
        let replacement = (rgb | 0xff000000).littleEndian
        let seed = min(h - 1, max(0, Int(point.y))) * w + min(w - 1, max(0, Int(point.x)))
        let target = pixels[seed]
        guard replacement != target else { return }
        var queue: [Int] = []
        func paint(_ i: Int) {
            if pixels[i] == target { pixels[i] = replacement; queue.append(i) }
        }
        paint(seed)
        while let i = queue.popLast() {
            if i % w > 0 { paint(i - 1) }
            if i % w < w - 1 { paint(i + 1) }
            if i >= w { paint(i - w) }
            if i < w * (h - 1) { paint(i + w) }
        }
        if let out = ctx.makeImage() { commit(UIImage(cgImage: out)) }
    }
}

struct SketchPad: View {
    @ObservedObject var model: AppModel
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @StateObject private var book = SketchBook()
    @State private var points: [CGPoint] = []
    @State private var tool = InkTool.pen
    @State private var colorIndex = 0
    @State private var brush: CGFloat = 16
    @State private var busy = false
    @State private var discard = false
    @State private var issue: String?
    @State private var friend: Newcomer?
    @State private var thumbnail: UIImage?
    @State private var name = ["Pogo", "Mochi", "Sprinkles", "Jellybean", "Waffles", "Noodle"].randomElement()!
    @State private var artist = UserDefaults.standard.string(forKey: "artist") ?? ""
    @State private var eyes = false
    @State private var motion = SketchMotion.hopper

    private let palette = [
        ("Ink", "#292842"), ("Red", "#e63946"), ("Orange", "#ff8136"), ("Gold", "#ffce35"),
        ("Green", "#33ad69"), ("Blue", "#3383ed"), ("Purple", "#8353cf"), ("Pink", "#f367ae"),
        ("Brown", "#905531"), ("Sky", "#49cbd9")
    ]
    private var color: Color { tool == .erase ? .white : Color(hex: palette[colorIndex].1) }

    var body: some View {
        NavigationStack {
            GeometryReader { geo in
                Group {
                    if let friend {
                        studio(friend)
                    } else if geo.size.width > geo.size.height {
                        HStack(spacing: 12) {
                            paper
                            ScrollView { controls.padding(.bottom, 10) }
                                .frame(width: min(360, geo.size.width * 0.48))
                        }
                    } else {
                        VStack(spacing: 10) {
                            paper
                            controls
                        }
                    }
                }
                .padding(14)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
            .background(SV.cream)
            .navigationTitle(friend == nil ? "Draw a friend" : "Meet your friend")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(friend == nil ? "Close" : "Edit") {
                        if friend != nil { friend = nil }
                        else if book.hasDrawing { discard = true }
                        else { dismiss() }
                    }
                }
                if friend == nil {
                    ToolbarItemGroup(placement: .primaryAction) {
                        Button("Undo", systemImage: "arrow.uturn.backward") { book.undo() }.disabled(!book.canUndo)
                        Button("Redo", systemImage: "arrow.uturn.forward") { book.redo() }.disabled(!book.canRedo)
                        Button("Clear", systemImage: "trash") { book.clear() }.disabled(!book.hasDrawing)
                    }
                }
            }
            .disabled(busy)
            .overlay { if busy { ProgressView(friend == nil ? "Cutting out…" : "Bringing to life…").padding(22).frosted() } }
        }
        .preferredColorScheme(.light)
        .interactiveDismissDisabled(book.hasDrawing || busy)
        .confirmationDialog("Leave this drawing behind?", isPresented: $discard, titleVisibility: .visible) {
            Button("Discard drawing", role: .destructive) { dismiss() }
            Button("Keep drawing", role: .cancel) {}
        }
        .alert("One more step", isPresented: Binding(get: { issue != nil }, set: { if !$0 { issue = nil } })) {
            Button("OK") { issue = nil }
        } message: { Text(issue ?? "") }
    }

    private var paper: some View {
        GeometryReader { geo in
            let scale = geo.size.width / SketchBook.side
            ZStack {
                Image(uiImage: book.page).resizable()
                if let start = points.first {
                    Canvas { context, _ in
                        context.scaleBy(x: scale, y: scale)
                        var path = Path()
                        path.addLines(points)
                        context.stroke(path, with: .color(color), style: StrokeStyle(lineWidth: brush, lineCap: .round, lineJoin: .round))
                        let dot = CGRect(x: start.x - brush / 2, y: start.y - brush / 2, width: brush, height: brush)
                        context.fill(Path(ellipseIn: dot), with: .color(color))
                    }
                } else if !book.hasDrawing {
                    Text("Draw here").font(SV.font(24)).foregroundStyle(SV.ink.opacity(0.2))
                }
            }
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 0)
                .onChanged { event in
                    guard scale > 0 else { return }
                    let p = CGPoint(x: event.location.x / scale, y: event.location.y / scale)
                    if tool == .fill {
                        if points.isEmpty { book.fill(p, color: UIColor(color)); points = [p] }
                    } else { points.append(p) }
                }
                .onEnded { _ in
                    if tool != .fill { book.stroke(points, width: brush, color: UIColor(color)) }
                    points = []
                })
        }
        .aspectRatio(1, contentMode: .fit)
        .clipShape(RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(SV.ink.opacity(0.13), lineWidth: 2))
        .shadow(color: SV.ink.opacity(0.1), radius: 6, y: 4)
        .accessibilityLabel("Drawing paper")
        .accessibilityIdentifier("sketch-paper")
    }

    private var controls: some View {
        VStack(spacing: 8) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 1) {
                    ForEach(palette.indices, id: \.self) { i in
                        let selected = i == colorIndex && tool != .erase
                        Button {
                            colorIndex = i
                            if tool == .erase { tool = .pen }
                        } label: {
                            Circle().fill(Color(hex: palette[i].1)).frame(width: 32, height: 32)
                                .overlay { if selected { Image(systemName: "checkmark").bold().foregroundStyle(.white).shadow(radius: 1) } }
                                .padding(4).overlay(Circle().stroke(selected ? SV.ink : .clear, lineWidth: 2))
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel(palette[i].0)
                        .accessibilityAddTraits(selected ? .isSelected : [])
                    }
                }
            }
            Picker("Tool", selection: $tool) {
                ForEach(InkTool.allCases, id: \.self) { Text($0.rawValue).tag($0) }
            }.pickerStyle(.segmented)
            HStack {
                Text("Size").font(SV.font(15))
                Slider(value: $brush, in: 5...54).tint(SV.pine).accessibilityLabel("Brush size")
                Circle().fill(tool == .erase ? SV.inkSoft : color).frame(width: brush * 0.55, height: brush * 0.55).frame(width: 32)
            }.frame(height: 36).disabled(tool == .fill)
            action("Customize →", enabled: book.hasDrawing) { prepare() }
        }
    }

    private func action(_ title: String, enabled: Bool = true, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            Text(title).font(SV.font(19, .heavy)).frame(maxWidth: .infinity).padding(.vertical, 12)
        }
        .buttonStyle(ChunkyButtonStyle(color: SV.pine, base: Color(hex: "#1f5e44")))
        .disabled(!enabled).opacity(enabled ? 1 : 0.45)
    }

    private func studio(_ draft: Newcomer) -> some View {
        ScrollView {
            VStack(spacing: 14) {
                if let thumbnail {
                    TimelineView(.animation(minimumInterval: 1 / 30, paused: reduceMotion || motion == .still)) { tick in
                        let phase = reduceMotion ? 0 : sin(tick.date.timeIntervalSinceReferenceDate * 5)
                        let lift = motion == .hopper ? -abs(phase) * 20 : motion == .flyer ? phase * 12 : 0
                        let tilt = motion == .walker || motion == .flyer ? phase * 8 : 0
                        Image(uiImage: thumbnail).resizable().scaledToFit()
                            .overlay {
                                if eyes {
                                    GeometryReader { geo in
                                        let d = min(geo.size.width, geo.size.height) * 0.2
                                        HStack(spacing: 0) {
                                            ForEach(0..<2) { _ in
                                                Circle().fill(.white).overlay(Circle().stroke(SV.ink, lineWidth: 2))
                                                    .overlay(Circle().fill(SV.ink).padding(d * 0.22)).frame(width: d, height: d)
                                            }
                                        }
                                        .position(x: geo.size.width * 0.5, y: geo.size.height * 0.42)
                                    }
                                }
                            }
                            .rotationEffect(.degrees(tilt))
                            .offset(x: motion == .vehicle ? phase * 28 : 0, y: lift)
                    }
                    .frame(height: 155).padding(.vertical, 20).frame(maxWidth: .infinity)
                    .background(Color(hex: "#dbf5ee"), in: RoundedRectangle(cornerRadius: 22))
                }
                TextField("Friend’s name", text: $name).textFieldStyle(.roundedBorder)
                    .onChange(of: name) { _, value in name = String(value.prefix(28)) }
                Picker("Movement", selection: $motion) {
                    ForEach(SketchMotion.allCases, id: \.self) { option in
                        if option != .walker || !draft.rig.legs.isEmpty { Text(option.rawValue).tag(option) }
                    }
                }.pickerStyle(.segmented)
                Toggle("Googly eyes", isOn: $eyes).tint(SV.pine)
                TextField("Artist’s first name (optional)", text: $artist).textFieldStyle(.roundedBorder)
                    .onChange(of: artist) { _, value in artist = String(value.prefix(24)) }
                action("Bring to life!") { send(draft) }
            }
            .font(SV.font(17)).padding(.bottom, 12).frame(maxWidth: 460)
        }.scrollDismissesKeyboard(.interactively)
    }

    private func prepare() {
        guard let cg = book.page.cgImage, !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            let result: (Newcomer, CGImage)? = await Task.detached(priority: .userInitiated) {
                guard let paper = RGBAImage(cgImage: cg), let made = Lift.cutoutFromSketch(paper),
                      let preview = made.cutout.image.cgImage() else { return nil }
                return (Newcomer(cutout: made.cutout, rig: made.rig, identity: nil, paper: paper, artist: "", friend: false), preview)
            }.value
            guard let (draft, preview) = result else { issue = "Add some ink before bringing your friend to life."; return }
            if thumbnail == nil {
                eyes = draft.rig.eyes.isEmpty
                motion = draft.rig.legs.isEmpty ? .hopper : .walker
            } else if motion == .walker && draft.rig.legs.isEmpty { motion = .hopper }
            thumbnail = UIImage(cgImage: preview)
            friend = draft
        }
    }

    private func send(_ draft: Newcomer) {
        guard !busy else { return }
        var next = draft
        let chosen = name.trimmingCharacters(in: .whitespacesAndNewlines)
        next.artist = VillageCode.cleanName(artist, max: 24)
        UserDefaults.standard.set(next.artist, forKey: "artist")
        next.identity = UploadIdentity(kind: "doodle", name: chosen.isEmpty ? "Pogo" : chosen, greeting: motion.greeting,
                                       behavior: motion.behavior, size: 1.7, alive: true, facing: "front", hasEyes: !eyes)
        if eyes { next.rig.eyes = []; next.rig.mouth = nil }
        busy = true
        Task {
            defer { busy = false }
            do { try await model.welcome(next); dismiss() }
            catch {
                if (error as? APIError)?.isAuth == true { dismiss() }
                else { issue = "Your drawing is still here. Check your connection and try again." }
            }
        }
    }
}
