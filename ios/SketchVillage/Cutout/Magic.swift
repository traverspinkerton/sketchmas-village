import CoreGraphics
import Foundation
import UIKit

/// Port of src/magic.ts: photo in, living characters out.
/// look -> lift -> cutoutFromLifted / cutoutFromScribble / plainCutout -> ready.
struct Newcomer {
    var cutout: CutoutImage
    var rig: Rig
    /// Nil when the models were down: the server then names it while saving.
    var identity: UploadIdentity?
    /// The bit of the photo it came from, brightened with a white paper border.
    var paper: RGBAImage
    var artist: String
    /// Came along with the star of the same page.
    var friend: Bool
}

enum MagicJobState: String, Equatable {
    case waiting, looking, lifting, done, nothing, failed
}

/// A photo waiting its turn. Sixty unpacked photos would not fit in a phone's memory, so the
/// full picture stays a JPEG until it is needed, next to small ones for the screen.
struct PackedPhoto {
    let jpeg: Data
    let aspect: Float
    let preview: UIImage?
    let thumb: UIImage?

    init?(_ image: UIImage) {
        guard let full = MagicHelpers.photoFromImage(image), let jpeg = full.jpegData(quality: 0.93) else { return nil }
        self.jpeg = jpeg
        aspect = Float(full.width) / Float(max(1, full.height))
        preview = full.scaled(max: 480).uiImage
        thumb = MagicHelpers.squareThumb(full, size: 96)?.uiImage
    }

    /// Unpacks off the main thread, one photo at a time.
    static func pack(_ load: @escaping () -> UIImage?) async -> PackedPhoto? {
        await Task.detached(priority: .userInitiated) { autoreleasepool { load().flatMap { PackedPhoto($0) } } }.value
    }
}

final class MagicJob: Identifiable {
    let id: Int
    let photo: PackedPhoto
    var previewUI: UIImage? { photo.preview }
    var thumbUI: UIImage? { photo.thumb }
    let artist: String
    var state: MagicJobState = .waiting
    var star: Subject?
    var friends: Int = 0
    /// Failed because today's AI allowance is used up (HTTP 429).
    var resting: Bool = false
    /// Blocked by kid-friendly content moderation (HTTP 422).
    var blocked: Bool = false
    var blockedMessage: String? = nil

    init(id: Int, photo: PackedPhoto, artist: String) {
        self.id = id
        self.photo = photo
        self.artist = artist
    }
}

enum MagicHelpers {
    static let maxPhoto = 1800
    static let sendSize = 1024
    static let atOnce = 3
    /// Below this the copy is a different picture; the child's own strokes win.
    static let tooDifferent: Float = 5
    /// Extra characters from the same page only come along if they turned out well.
    static let friendFaithful: Float = 7

    private static let eyeWordRegex = try! NSRegularExpression(pattern: #"\beye"#, options: .caseInsensitive)

    /// Any UIImage -> upright RGBAImage on white, at most `maxPhoto` px.
    static func photoFromImage(_ image: UIImage, maxSize: Int = maxPhoto) -> RGBAImage? {
        let size = image.size
        guard size.width > 0, size.height > 0 else { return nil }
        let s = min(1, CGFloat(maxSize) / max(size.width, size.height))
        let w = max(1, Int((size.width * s).rounded())), h = max(1, Int((size.height * s).rounded()))
        guard let ctx = RGBAImage.context(w, h) else { return nil }
        ctx.interpolationQuality = .high
        ctx.setFillColor(UIColor.white.cgColor)
        ctx.fill(CGRect(x: 0, y: 0, width: w, height: h))
        UIGraphicsPushContext(ctx)
        ctx.translateBy(x: 0, y: CGFloat(h))
        ctx.scaleBy(x: 1, y: -1)
        image.draw(in: CGRect(x: 0, y: 0, width: w, height: h))
        UIGraphicsPopContext()
        return RGBAImage(context: ctx)
    }

    /// Draws a sub-rectangle of `src` onto a white canvas scaled to at most `maxSide`.
    static func drawCrop(_ src: RGBAImage, sx: Float, sy: Float, sw: Float, sh: Float, maxSide: Int) -> RGBAImage {
        let clW = max(1, sw), clH = max(1, sh)
        let s = min(1, Float(maxSide) / max(clW, clH))
        let dw = max(1, Int((clW * s).rounded())), dh = max(1, Int((clH * s).rounded()))
        guard let cg = src.cgImage(), let ctx = RGBAImage.context(dw, dh) else { return src.scaled(max: maxSide) }
        ctx.interpolationQuality = .high
        ctx.setFillColor(UIColor.white.cgColor)
        ctx.fill(CGRect(x: 0, y: 0, width: dw, height: dh))
        // CGImage cropping uses top-left pixel coordinates.
        let cropRect = CGRect(x: CGFloat(sx), y: CGFloat(sy), width: CGFloat(clW), height: CGFloat(clH))
        if let cropped = cg.cropping(to: cropRect) {
            ctx.draw(cropped, in: CGRect(x: 0, y: 0, width: dw, height: dh))
        } else {
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: dw, height: dh))
        }
        return RGBAImage(context: ctx)
    }

    static func squareThumb(_ src: RGBAImage, size: Int) -> RGBAImage? {
        let s = Float(min(src.width, src.height))
        let sx = (Float(src.width) - s) * 0.5
        let sy = (Float(src.height) - s) * 0.5
        return drawCrop(src, sx: sx, sy: sy, sw: s, sh: s, maxSide: size)
    }

    /// The subject's part of the photo, with a little room around it.
    static func cropSubject(_ photo: RGBAImage, _ s: Subject, room: Float, maxSide: Int) -> RGBAImage {
        let W = Float(photo.width), H = Float(photo.height)
        let box = s.box.count >= 4 ? s.box : [0, 0, 1000, 1000]
        let a = (box[0] / 1000) * W, b = (box[1] / 1000) * H
        let c = (box[2] / 1000) * W, d = (box[3] / 1000) * H
        let m = room * max(c - a, d - b)
        let x0 = max(0, a - m), y0 = max(0, b - m)
        return drawCrop(photo, sx: x0, sy: y0, sw: min(W, c + m) - x0, sh: min(H, d + m) - y0, maxSide: maxSide)
    }

    /// Brightens a dim kitchen-table photo and gives it a crisp white edge, so it reads as a sheet of paper in the village.
    static func asPaper(_ src: RGBAImage) -> RGBAImage {
        var out = src
        let total = out.width * out.height
        var l0: [Float] = [], l1: [Float] = [], l2: [Float] = []
        for i in stride(from: 0, to: total, by: 37) {
            l0.append(Float(out.pixels[i * 4]))
            l1.append(Float(out.pixels[i * 4 + 1]))
            l2.append(Float(out.pixels[i * 4 + 2]))
        }
        func gainFor(_ arr: [Float]) -> Float {
            guard !arr.isEmpty else { return 1 }
            let s = arr.sorted()
            let p80 = s[Int(Float(s.count) * 0.8)]
            return min(1.9, 250 / max(90, p80))
        }
        let g0 = gainFor(l0), g1 = gainFor(l1), g2 = gainFor(l2)
        for i in 0..<total {
            let p = i * 4
            out.pixels[p] = UInt8(min(255, max(0, (Float(out.pixels[p]) * g0).rounded())))
            out.pixels[p + 1] = UInt8(min(255, max(0, (Float(out.pixels[p + 1]) * g1).rounded())))
            out.pixels[p + 2] = UInt8(min(255, max(0, (Float(out.pixels[p + 2]) * g2).rounded())))
            out.pixels[p + 3] = 255
        }
        // White border (strokeRect lineWidth = width * 0.035 -> half lies inside).
        let border = max(1, Int((Float(out.width) * 0.0175).rounded()))
        let w = out.width, h = out.height
        for y in 0..<h {
            for x in 0..<w where x < border || x >= w - border || y < border || y >= h - border {
                let p = (y * w + x) * 4
                out.pixels[p] = 255; out.pixels[p + 1] = 255; out.pixels[p + 2] = 255; out.pixels[p + 3] = 255
            }
        }
        return out
    }

    /// Decodes a `data:image/...;base64,...` string into an RGBAImage.
    static func decodeDataURL(_ dataURL: String) -> RGBAImage? {
        guard let comma = dataURL.firstIndex(of: ",") else { return nil }
        let b64 = String(dataURL[dataURL.index(after: comma)...])
        guard let bytes = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { return nil }
        return RGBAImage(data: bytes)
    }

    /// No models: the biggest drawing the classic ink detector can find.
    static func plainCutout(_ src: RGBAImage) -> CutoutImage? {
        let a = Cutout.analyze(src)
        guard let res = Cutout.makeCutout(a, threshold: a.autoThreshold) else { return nil }
        return CutoutImage(image: res.image, preview: res.preview, aspect: res.aspect)
    }

    static func lookMentionsEyes(_ look: String) -> Bool {
        eyeWordRegex.firstMatch(in: look, range: NSRange(look.startIndex..., in: look)) != nil
    }
}

/// Manages concurrent photo -> look -> lift -> cutout jobs (MagicQueue in src/magic.ts).
@MainActor
final class MagicQueue: ObservableObject {
    @Published private(set) var jobs: [MagicJob] = []
    @Published private(set) var revision: Int = 0

    private let world: String
    private let holiday: () -> String
    private let onReady: (Newcomer) async throws -> Void
    private var nextId = 1
    private var running = 0
    private var cancelled = false

    init(world: String, holiday: @escaping () -> String, onReady: @escaping (Newcomer) async throws -> Void) {
        self.world = world
        self.holiday = holiday
        self.onReady = onReady
    }

    var busy: Bool {
        jobs.contains { $0.state == .waiting || $0.state == .looking || $0.state == .lifting }
    }

    @discardableResult
    func add(photo: PackedPhoto, artist: String) -> MagicJob {
        let job = MagicJob(id: nextId, photo: photo, artist: artist)
        nextId += 1
        jobs.append(job)
        pump()
        return job
    }

    func retry(_ job: MagicJob) {
        guard job.state == .failed && !job.blocked else { return }
        job.resting = false
        job.blocked = false
        job.blockedMessage = nil
        job.state = .waiting
        pump()
    }

    func remove(_ job: MagicJob) {
        jobs.removeAll { $0.id == job.id }
        notify()
    }

    /// Forgets finished photos.
    func tidy() {
        jobs.removeAll { $0.state == .done || $0.state == .nothing || $0.blocked }
        notify()
    }

    func cancelAll() {
        cancelled = true
        jobs.removeAll()
        notify()
    }

    private func notify() {
        revision += 1
    }

    private func set(_ job: MagicJob, _ state: MagicJobState) {
        job.state = state
        notify()
    }

    private func pump() {
        while running < MagicHelpers.atOnce {
            guard let job = jobs.first(where: { $0.state == .waiting }) else { break }
            running += 1
            set(job, .looking)
            Task { [weak self] in
                guard let self else { return }
                await self.run(job)
                self.running -= 1
                self.pump()
            }
        }
        notify()
    }

    private static func isResting(_ err: Error) -> Bool {
        (err as? APIError)?.isResting == true
    }

    private static func isBlocked(_ err: Error) -> Bool {
        (err as? APIError)?.isBlocked == true
    }

    private func wakeUp(job: MagicJob, photo: RGBAImage, subject s: Subject) async throws -> Newcomer? {
        let crop = await Task.detached(priority: .userInitiated) {
            MagicHelpers.cropSubject(photo, s, room: 0.1, maxSide: MagicHelpers.sendSize)
        }.value
        var made: (cutout: CutoutImage, rig: Rig)?
        var spare: (cutout: CutoutImage, rig: Rig)?
        var facing = "front"
        if !s.scribble {
            let cropJpeg = await Task.detached(priority: .userInitiated) { crop.jpegData(quality: 0.92) }.value
            var lifted: Lifted?
            if let cropJpeg {
                do {
                    lifted = try await API.shared.liftDrawing(world, crop: cropJpeg, aspect: Float(crop.width) / Float(crop.height), subject: s)
                } catch {
                    if Self.isResting(error) || Self.isBlocked(error) { throw error }
                    NSLog("SV Magic: lift failed: %@", error.localizedDescription)
                    lifted = nil
                }
            }
            if s.role == "friend" && (lifted?.faithful ?? 0) < MagicHelpers.friendFaithful { return nil }
            if let lifted {
                let cut: (cutout: CutoutImage, rig: Rig?)? = await Task.detached(priority: .userInitiated) {
                    guard let img = MagicHelpers.decodeDataURL(lifted.image) else { return nil }
                    return Lift.cutoutFromLifted(img, rig: lifted.rig, alive: s.alive)
                }.value
                if let cut {
                    facing = lifted.facing
                    let good = (cutout: cut.cutout, rig: cut.rig ?? .empty)
                    if (lifted.faithful ?? MagicHelpers.tooDifferent) >= MagicHelpers.tooDifferent {
                        made = good
                    } else {
                        spare = good
                    }
                }
            }
        }
        if made == nil {
            let scribble = await Task.detached(priority: .userInitiated) {
                Lift.cutoutFromScribble(MagicHelpers.cropSubject(photo, s, room: 0.02, maxSide: MagicHelpers.sendSize))
            }.value
            if let scribble {
                made = scribble
                facing = "front"
            } else if let spare {
                made = spare
            } else {
                let cut = await Task.detached(priority: .userInitiated) { MagicHelpers.plainCutout(crop) }.value
                if let cut {
                    made = (cut, .empty)
                    facing = "front"
                }
            }
        }
        guard let finalMade = made else { return nil }
        let hasEyes = !finalMade.rig.eyes.isEmpty || (!s.scribble && MagicHelpers.lookMentionsEyes(s.look))
        let paper = await Task.detached(priority: .userInitiated) {
            MagicHelpers.asPaper(MagicHelpers.cropSubject(photo, s, room: 0.08, maxSide: 512))
        }.value
        return Newcomer(
            cutout: finalMade.cutout,
            rig: finalMade.rig,
            identity: UploadIdentity(kind: s.kind, name: s.name, greeting: s.greeting, behavior: s.behavior,
                                     size: s.size, alive: s.alive, facing: facing, hasEyes: hasEyes),
            paper: paper,
            artist: job.artist,
            friend: s.role == "friend"
        )
    }

    private func run(_ job: MagicJob) async {
        guard !cancelled else { return }
        do {
            let packed = job.photo.jpeg
            guard let photo = await Task.detached(priority: .userInitiated, operation: { RGBAImage(data: packed) }).value else { set(job, .failed); return }
            let photoJpeg = await Task.detached(priority: .userInitiated) {
                photo.scaled(max: MagicHelpers.sendSize).jpegData(quality: 0.88)
            }.value
            guard let photoJpeg else { set(job, .failed); return }
            let subjects: [Subject]?
            do {
                subjects = try await API.shared.lookAtPhoto(world, photo: photoJpeg, holiday: holiday(), artist: job.artist)
            } catch {
                if Self.isResting(error) || Self.isBlocked(error) { throw error }
                NSLog("SV Magic: look failed: %@", error.localizedDescription)
                subjects = nil
            }
            guard !cancelled else { return }
            guard let subjects else {
                // Models are down: cut straight out of the photo.
                let fallback: (CutoutImage, RGBAImage)? = await Task.detached(priority: .userInitiated) {
                    guard let cutout = MagicHelpers.plainCutout(photo) else { return nil }
                    let paper = MagicHelpers.asPaper(photo.scaled(max: 512))
                    return (cutout, paper)
                }.value
                guard let (cutout, paper) = fallback else { set(job, .nothing); return }
                set(job, .lifting)
                try await onReady(Newcomer(cutout: cutout, rig: .empty, identity: nil, paper: paper, artist: job.artist, friend: false))
                set(job, .done)
                return
            }
            if subjects.isEmpty { set(job, .nothing); return }
            job.star = subjects[0]
            job.friends = max(0, subjects.count - 1)
            set(job, .lifting)

            // The star is what the child is waiting for; friends slip in behind it.
            let starGate = AsyncGate()
            let friendSubjects = Array(subjects.dropFirst())
            for friendSubj in friendSubjects {
                Task { [weak self] in
                    guard let self else { return }
                    let n = try? await self.wakeUp(job: job, photo: photo, subject: friendSubj)
                    await starGate.wait()
                    guard !self.cancelled, let n else { return }
                    try? await self.onReady(n)
                }
            }
            defer { Task { await starGate.open() } }
            let star = try await wakeUp(job: job, photo: photo, subject: subjects[0])
            guard !cancelled else { return }
            guard let star else { set(job, .nothing); return }
            try await onReady(star)
            set(job, .done)
        } catch {
            NSLog("SV Magic: failed: %@", error.localizedDescription)
            job.resting = Self.isResting(error)
            job.blocked = Self.isBlocked(error)
            job.blockedMessage = job.blocked ? error.localizedDescription : nil
            set(job, .failed)
        }
    }
}

/// Simple one-shot async barrier so friends wait until the star enters the village.
private actor AsyncGate {
    private var isOpen = false
    private var waiters: [CheckedContinuation<Void, Never>] = []

    func wait() async {
        if isOpen { return }
        await withCheckedContinuation { c in waiters.append(c) }
    }

    func open() {
        guard !isOpen else { return }
        isOpen = true
        let list = waiters
        waiters.removeAll()
        for c in list { c.resume() }
    }
}
