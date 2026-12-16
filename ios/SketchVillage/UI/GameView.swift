import QuartzCore
import SwiftUI
import UIKit

/// CAMetalLayer-backed view that drives the engine from a CADisplayLink and
/// turns touches into the web Controls behaviour (src/player.ts):
/// floating joystick on the left 44 %, drag-to-look elsewhere, two-finger
/// pinch to zoom, and taps (≤ 9 pt of travel) to pick a drawing or walk.
final class GameUIView: UIView {
    override class var layerClass: AnyClass { CAMetalLayer.self }
    var metalLayer: CAMetalLayer { layer as! CAMetalLayer }

    var engine: GameEngine? { didSet { layoutSubviews() } }
    var onTap: ((CGPoint) -> Void)?
    /// Joystick visual state for the SwiftUI overlay: origin and knob offset (points).
    var onJoystick: ((CGPoint?, CGSize) -> Void)?

    private var link: CADisplayLink?

    private struct TouchInfo { var start: CGPoint; var last: CGPoint; var moved: Bool }
    private var touchInfo: [ObjectIdentifier: TouchInfo] = [:]
    private var joyTouch: ObjectIdentifier?
    private var joyOrigin = CGPoint.zero
    private var joyMoved = false
    private var lookTouch: ObjectIdentifier?
    private var pinch: (a: ObjectIdentifier, b: ObjectIdentifier, d: CGFloat)?
    private static let tapSlop: CGFloat = 9
    private static let joyMax: CGFloat = 50
    private static let joyDead: CGFloat = 0.16

    override init(frame: CGRect) {
        super.init(frame: frame)
        isMultipleTouchEnabled = true
        metalLayer.pixelFormat = .bgra8Unorm
        metalLayer.framebufferOnly = true
        metalLayer.isOpaque = true
        backgroundColor = .black
        NotificationCenter.default.addObserver(self, selector: #selector(didBackground), name: UIApplication.didEnterBackgroundNotification, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(willForeground), name: UIApplication.willEnterForegroundNotification, object: nil)
    }

    required init?(coder: NSCoder) { fatalError() }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window != nil { start() } else { stop() }
    }

    private func start() {
        guard link == nil else { return }
        let l = CADisplayLink(target: self, selector: #selector(step(_:)))
        l.preferredFrameRateRange = CAFrameRateRange(minimum: 30, maximum: 60, preferred: 60)
        l.add(to: .main, forMode: .common)
        link = l
    }

    private func stop() {
        link?.invalidate()
        link = nil
    }

    @objc private func didBackground() {
        link?.isPaused = true
        engine?.pause()
        resetTouches()
    }

    @objc private func willForeground() {
        engine?.pause()
        link?.isPaused = false
    }

    @objc private func step(_ l: CADisplayLink) {
        guard engine?.mode == .village else { return }
        engine?.frame(now: CACurrentMediaTime())
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let engine, bounds.width > 0 else { return }
        let scale = window?.screen.nativeScale ?? UIScreen.main.nativeScale
        metalLayer.isOpaque = true
        engine.resize(size: bounds.size, nativeScale: scale)
    }

    // MARK: Touches

    func resetTouches() {
        touchInfo = [:]
        joyTouch = nil
        joyMoved = false
        lookTouch = nil
        pinch = nil
        engine?.controls.reset()
        onJoystick?(nil, .zero)
    }

    private func clampJoyOrigin(_ p: CGPoint) -> CGPoint {
        let m: CGFloat = 68
        return CGPoint(x: max(m, min(bounds.width - m, p.x)), y: max(m, min(bounds.height - m, p.y)))
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let id = ObjectIdentifier(t)
            let p = t.location(in: self)
            touchInfo[id] = TouchInfo(start: p, last: p, moved: false)
            if p.x < bounds.width * 0.44 && joyTouch == nil && pinch == nil {
                joyTouch = id
                joyMoved = false
                joyOrigin = clampJoyOrigin(p)
                continue
            }
            if joyTouch == nil && touchInfo.count == 2 {
                let ids = Array(touchInfo.keys)
                let d = dist(ids[0], ids[1])
                if d > 10 {
                    pinch = (ids[0], ids[1], d)
                    lookTouch = nil
                    for k in touchInfo.keys { touchInfo[k]?.moved = true }
                    continue
                }
            }
            if lookTouch == nil { lookTouch = id }
        }
    }

    private func dist(_ a: ObjectIdentifier, _ b: ObjectIdentifier) -> CGFloat {
        guard let pa = touchInfo[a]?.last, let pb = touchInfo[b]?.last else { return 0 }
        return hypot(pa.x - pb.x, pa.y - pb.y)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
        guard let engine else { return }
        let controls = engine.controls
        for t in touches {
            let id = ObjectIdentifier(t)
            let p = t.location(in: self)
            guard var info = touchInfo[id] else { continue }
            let prev = info.last
            info.last = p
            if !info.moved && hypot(p.x - info.start.x, p.y - info.start.y) > GameUIView.tapSlop { info.moved = true }
            touchInfo[id] = info

            if let pz = pinch, id == pz.a || id == pz.b {
                let d = dist(pz.a, pz.b)
                if d > 10 {
                    controls.zoom(by: Float(pz.d / d))
                    pinch?.d = d
                }
                continue
            }
            if id == joyTouch {
                let dx = p.x - joyOrigin.x, dy = p.y - joyOrigin.y
                let len = hypot(dx, dy)
                if !joyMoved {
                    if len < GameUIView.tapSlop { continue }
                    joyMoved = true
                    controls.joyActive = true
                }
                let clamped = min(len, GameUIView.joyMax)
                let nx = len > 1e-4 ? dx / len : 0, ny = len > 1e-4 ? dy / len : 0
                let raw = clamped / GameUIView.joyMax
                let dead = GameUIView.joyDead
                let mag = raw <= dead ? 0 : min(1, (raw - dead) / (1 - dead))
                let curved = mag * (0.45 + 0.55 * mag)
                controls.joy = SIMD2(Float(nx * curved), Float(ny * curved))
                onJoystick?(joyOrigin, CGSize(width: nx * clamped, height: ny * clamped))
                continue
            }
            if id == lookTouch {
                controls.look(dx: Float(p.x - prev.x), dy: Float(p.y - prev.y))
            }
        }
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let id = ObjectIdentifier(t)
            let info = touchInfo[id]
            let dragged = (info?.moved ?? false) || (id == joyTouch && joyMoved) || pinch != nil
            touchInfo.removeValue(forKey: id)
            if let pz = pinch, id == pz.a || id == pz.b {
                pinch = nil
                if let (remId, _) = touchInfo.first, remId != joyTouch { lookTouch = remId }
            }
            if id == joyTouch {
                joyTouch = nil
                joyMoved = false
                engine?.controls.joy = .zero
                engine?.controls.joyActive = false
                onJoystick?(nil, .zero)
            }
            if lookTouch == id { lookTouch = nil }
            if !dragged, let p = info?.last { onTap?(p) }
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
        for t in touches {
            let id = ObjectIdentifier(t)
            touchInfo.removeValue(forKey: id)
            if id == joyTouch {
                joyTouch = nil
                joyMoved = false
                engine?.controls.joy = .zero
                engine?.controls.joyActive = false
                onJoystick?(nil, .zero)
            }
            if lookTouch == id { lookTouch = nil }
            if let pz = pinch, id == pz.a || id == pz.b { pinch = nil }
        }
    }
}

struct GameViewRepresentable: UIViewRepresentable {
    let model: AppModel

    func makeUIView(context: Context) -> GameUIView {
        let v = GameUIView(frame: .zero)
        model.attach(view: v)
        return v
    }

    func updateUIView(_ uiView: GameUIView, context: Context) {}
}
