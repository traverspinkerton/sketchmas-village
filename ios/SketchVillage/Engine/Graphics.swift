import Foundation
import simd

/// createStyleController() (src/graphics.ts) + the per-frame derivation in Bridge.render().
struct GraphicsSettings {
    var style: GraphicsStyle = .storybook
    var tier: QualityTier = .high
    /// ?filamentDepth (default 1 = reversed Z) and ?filamentDebug=depth.
    var depthMode: Float = 1
    var debugDepth = false

    var preset: StylePreset { Manifest.shared.presets[style] ?? StylePreset() }
    var postActive: Bool { preset.usePost && tier != .low }

    /// Material globals G0...G3.
    func globals(time: Float, theme: ThemeAsset) -> (SIMD4<Float>, SIMD4<Float>, SIMD4<Float>, SIMD4<Float>) {
        let p = preset
        let wind = tier == .low ? p.windStrength * 0.5 : p.windStrength
        let hatch = tier == .low ? p.hatchStrength * 0.45 : p.hatchStrength
        let env = tier == .low ? p.envIntensity * 0.6 : p.envIntensity
        return (SIMD4(time, p.styleAmount, wind, p.grainStrength),
                SIMD4(p.rimStrength, p.aoStrength, p.wrapStrength, p.gouacheStrength),
                SIMD4(hatch, theme.fogNear, theme.fogFar, env),
                SIMD4(0, 0, 0, 1))
    }

    func postParams(near: Float, far: Float, theme: ThemeAsset) -> SVPostParams {
        let p = preset
        let on = postActive
        let bloomOn = on && p.bloomStrength > 0.001
        var s = SVPostParams()
        s.bloomOn = ObjCBool(bloomOn)
        s.bloomStrength = bloomOn ? (tier == .medium ? p.bloomStrength * 0.78 : p.bloomStrength) : 0
        s.bloomThreshold = p.bloomThreshold
        s.exposure = p.exposure
        s.cameraNear = near
        s.cameraFar = far
        s.depthMode = depthMode
        s.debug = debugDepth ? 1 : 0
        s.inkStrength = on ? p.inkStrength : 0
        s.inkThickness = p.inkThickness
        s.inkDetailStrength = on ? (tier == .high ? p.inkDetailStrength : p.inkDetailStrength * 0.6) : 0
        s.inkColor = theme.lighting["inkColor"] ?? SIMD3(0.03, 0.025, 0.07)
        s.tiltStrength = on ? (tier == .high ? p.tiltShiftStrength : p.tiltShiftStrength * 0.45) : 0
        s.focusY = p.tiltShiftFocusY
        s.focusBand = p.tiltShiftBand
        s.vignette = on ? p.vignetteStrength : 0
        s.paperGrain = on ? p.paperGrain : 0
        s.saturation = on ? p.saturation : 1
        s.warmth = on ? p.warmth : 0
        s.shadowLift = on ? p.shadowLift : 0
        s.shadowTint = theme.lighting["shadowTint"] ?? SIMD3(0.15, 0.22, 0.58)
        s.fxaaEnabled = on ? 1 : 0
        return s
    }
}

/// QUALITY_TIERS in main.ts (touch-device values, since this is a phone/tablet app).
struct QualitySpec {
    let maxDpr: Float
    let shadows: Bool
    let particleRatio: Float

    static func of(_ tier: QualityTier) -> QualitySpec {
        switch tier {
        case .high: return QualitySpec(maxDpr: 1.35, shadows: true, particleRatio: 1)
        case .medium: return QualitySpec(maxDpr: 1.2, shadows: true, particleRatio: 0.55)
        case .low: return QualitySpec(maxDpr: 1, shadows: false, particleRatio: 0.3)
        }
    }
}

/// Adaptive quality: step down when frames stay slow, back up when they stay fast (main.ts sampleFrameTime).
struct AdaptiveQuality {
    var locked = false
    var avgFrameMs: Double = 16.67
    private var sampleMs: Double = 0
    private var sampleFrames = 0
    private var goodWindows = 0
    private var warmupUntil: Double = 0
    private var upgradeCooldownUntil: Double = 0

    mutating func reset(now: Double) {
        warmupUntil = now + 0.8
        sampleMs = 0
        sampleFrames = 0
    }

    /// Returns a new tier when it should change. `frameMs` is wall time between frames.
    mutating func sample(frameMs: Double, now: Double, tier: QualityTier) -> QualityTier? {
        guard frameMs > 0, frameMs < 250, now >= warmupUntil else { return nil }
        sampleMs += frameMs
        sampleFrames += 1
        guard sampleMs >= 900, sampleFrames >= 10 else { return nil }
        let avg = sampleMs / Double(sampleFrames)
        avgFrameMs = avg
        sampleMs = 0
        sampleFrames = 0
        if locked { return nil }
        let order: [QualityTier] = [.low, .medium, .high]
        let idx = order.firstIndex(of: tier) ?? 2
        if avg > 36 && idx > 0 {
            warmupUntil = now + 0.8
            upgradeCooldownUntil = now + 10
            goodWindows = 0
            return order[idx - 1]
        } else if avg < 19 && idx < order.count - 1 && now >= upgradeCooldownUntil {
            goodWindows += 1
            if goodWindows >= 5 {
                warmupUntil = now + 1
                goodWindows = 0
                return order[idx + 1]
            }
        } else {
            goodWindows = 0
        }
        return nil
    }
}
