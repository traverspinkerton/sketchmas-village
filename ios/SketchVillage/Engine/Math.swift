import Foundation
import simd

/// three.js-compatible math helpers (column-major float4x4, Euler order XYZ).
enum M {
    static let identity = matrix_identity_float4x4

    static func translation(_ t: SIMD3<Float>) -> float4x4 {
        var m = identity
        m.columns.3 = SIMD4(t.x, t.y, t.z, 1)
        return m
    }

    static func scale(_ s: SIMD3<Float>) -> float4x4 {
        float4x4(diagonal: SIMD4(s.x, s.y, s.z, 1))
    }

    static func rotationX(_ a: Float) -> float4x4 {
        let c = cos(a), s = sin(a)
        return float4x4(columns: (SIMD4(1, 0, 0, 0), SIMD4(0, c, s, 0), SIMD4(0, -s, c, 0), SIMD4(0, 0, 0, 1)))
    }

    static func rotationY(_ a: Float) -> float4x4 {
        let c = cos(a), s = sin(a)
        return float4x4(columns: (SIMD4(c, 0, -s, 0), SIMD4(0, 1, 0, 0), SIMD4(s, 0, c, 0), SIMD4(0, 0, 0, 1)))
    }

    static func rotationZ(_ a: Float) -> float4x4 {
        let c = cos(a), s = sin(a)
        return float4x4(columns: (SIMD4(c, s, 0, 0), SIMD4(-s, c, 0, 0), SIMD4(0, 0, 1, 0), SIMD4(0, 0, 0, 1)))
    }

    /// three.js Object3D: T * R(euler XYZ) * S.
    static func compose(position p: SIMD3<Float>, rotation r: SIMD3<Float> = .zero, scale s: SIMD3<Float> = .one) -> float4x4 {
        var m = translation(p)
        if r != .zero { m = m * rotationX(r.x) * rotationY(r.y) * rotationZ(r.z) }
        if s != .one { m = m * scale(s) }
        return m
    }

    static func fromArray(_ a: [Float]) -> float4x4 {
        guard a.count == 16 else { return identity }
        return float4x4(columns: (SIMD4(a[0], a[1], a[2], a[3]), SIMD4(a[4], a[5], a[6], a[7]),
                                  SIMD4(a[8], a[9], a[10], a[11]), SIMD4(a[12], a[13], a[14], a[15])))
    }

    /// Normal matrix (inverse transpose of the upper 3x3), like THREE.Matrix3.getNormalMatrix.
    static func normalMatrix(_ m: float4x4) -> float3x3 {
        let u = float3x3(columns: (SIMD3(m.columns.0.x, m.columns.0.y, m.columns.0.z),
                                   SIMD3(m.columns.1.x, m.columns.1.y, m.columns.1.z),
                                   SIMD3(m.columns.2.x, m.columns.2.y, m.columns.2.z)))
        return u.inverse.transpose
    }

    /// three.js PerspectiveCamera.projectionMatrix (OpenGL clip space).
    static func perspective(fovDegrees: Float, aspect: Float, near: Float, far: Float) -> float4x4 {
        let top = near * tan(fovDegrees * .pi / 180 * 0.5)
        let height = 2 * top
        let width = aspect * height
        let left = -0.5 * width
        let right = left + width
        let bottom = top - height
        let x = 2 * near / (right - left)
        let y = 2 * near / (top - bottom)
        let a = (right + left) / (right - left)
        let b = (top + bottom) / (top - bottom)
        let c = -(far + near) / (far - near)
        let d = -2 * far * near / (far - near)
        return float4x4(columns: (SIMD4(x, 0, 0, 0), SIMD4(0, y, 0, 0), SIMD4(a, b, c, -1), SIMD4(0, 0, d, 0)))
    }

    /// Camera world matrix looking from `eye` at `target` (three.js Object3D.lookAt for cameras).
    static func lookAt(eye: SIMD3<Float>, target: SIMD3<Float>, up: SIMD3<Float> = SIMD3(0, 1, 0)) -> float4x4 {
        var z = eye - target
        if simd_length_squared(z) < 1e-12 { z = SIMD3(0, 0, 1) }
        z = simd_normalize(z)
        var x = simd_cross(up, z)
        if simd_length_squared(x) < 1e-12 {
            x = simd_cross(up, simd_normalize(z + SIMD3(0.0001, 0, 0)))
        }
        x = simd_normalize(x)
        let y = simd_cross(z, x)
        return float4x4(columns: (SIMD4(x, 0), SIMD4(y, 0), SIMD4(z, 0), SIMD4(eye, 1)))
    }

    static func transformPoint(_ m: float4x4, _ p: SIMD3<Float>) -> SIMD3<Float> {
        let r = m * SIMD4(p, 1)
        return SIMD3(r.x, r.y, r.z)
    }
}

extension SIMD4 where Scalar == Float {
    var xyz: SIMD3<Float> { SIMD3(x, y, z) }
}

func angleLerp(_ a: Float, _ b: Float, _ k: Float) -> Float {
    var d = b - a
    while d > .pi { d -= 2 * .pi }
    while d < -.pi { d += 2 * .pi }
    return a + d * k
}

func smoothstep(_ a: Float, _ b: Float, _ x: Float) -> Float {
    let t = min(1, max(0, (x - a) / (b - a)))
    return t * t * (3 - 2 * t)
}

// MARK: - Colour

enum SVColor {
    /// sRGB electro-optical transfer (THREE.ColorManagement sRGB → linear).
    static func srgbToLinear(_ c: Float) -> Float {
        c < 0.04045 ? c * 0.0773993808 : pow(c * 0.9478672986 + 0.0521327014, 2.4)
    }

    /// Parses "#rrggbb" into sRGB components 0...1.
    static func srgb(_ hex: String) -> SIMD3<Float> {
        var s = hex.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("#") { s.removeFirst() }
        guard s.count == 6, let v = UInt32(s, radix: 16) else { return SIMD3(1, 1, 1) }
        return SIMD3(Float((v >> 16) & 0xff) / 255, Float((v >> 8) & 0xff) / 255, Float(v & 0xff) / 255)
    }

    /// `new THREE.Color(hex)` — linear working-space components.
    static func linear(_ hex: String) -> SIMD3<Float> {
        let c = srgb(hex)
        return SIMD3(srgbToLinear(c.x), srgbToLinear(c.y), srgbToLinear(c.z))
    }
}
