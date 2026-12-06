package app.sketchvillage.android.math

import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.sqrt
import kotlin.math.tan

/**
 * Small column-major 4x4 matrix helpers (same layout as three.js `Matrix4.elements`
 * and glTF `matrix`). Everything works on plain FloatArrays so the per-frame code
 * does not allocate.
 */
object Mat4 {
    fun identity(out: FloatArray = FloatArray(16)): FloatArray {
        out.fill(0f)
        out[0] = 1f; out[5] = 1f; out[10] = 1f; out[15] = 1f
        return out
    }

    fun isIdentity(m: FloatArray, eps: Float = 1e-7f): Boolean {
        for (i in 0 until 16) if (abs(m[i] - (if (i % 5 == 0) 1f else 0f)) > eps) return false
        return true
    }

    /** out = a * b (out may alias neither a nor b). */
    fun multiply(a: FloatArray, b: FloatArray, out: FloatArray): FloatArray {
        for (c in 0 until 4) {
            val b0 = b[c * 4]; val b1 = b[c * 4 + 1]; val b2 = b[c * 4 + 2]; val b3 = b[c * 4 + 3]
            out[c * 4] = a[0] * b0 + a[4] * b1 + a[8] * b2 + a[12] * b3
            out[c * 4 + 1] = a[1] * b0 + a[5] * b1 + a[9] * b2 + a[13] * b3
            out[c * 4 + 2] = a[2] * b0 + a[6] * b1 + a[10] * b2 + a[14] * b3
            out[c * 4 + 3] = a[3] * b0 + a[7] * b1 + a[11] * b2 + a[15] * b3
        }
        return out
    }

    /** three.js Matrix4.compose(position, quaternion, scale). */
    fun compose(
        px: Float, py: Float, pz: Float,
        qx: Float, qy: Float, qz: Float, qw: Float,
        sx: Float, sy: Float, sz: Float,
        out: FloatArray,
    ): FloatArray {
        val x2 = qx + qx; val y2 = qy + qy; val z2 = qz + qz
        val xx = qx * x2; val xy = qx * y2; val xz = qx * z2
        val yy = qy * y2; val yz = qy * z2; val zz = qz * z2
        val wx = qw * x2; val wy = qw * y2; val wz = qw * z2
        out[0] = (1 - (yy + zz)) * sx
        out[1] = (xy + wz) * sx
        out[2] = (xz - wy) * sx
        out[3] = 0f
        out[4] = (xy - wz) * sy
        out[5] = (1 - (xx + zz)) * sy
        out[6] = (yz + wx) * sy
        out[7] = 0f
        out[8] = (xz + wy) * sz
        out[9] = (yz - wx) * sz
        out[10] = (1 - (xx + yy)) * sz
        out[11] = 0f
        out[12] = px; out[13] = py; out[14] = pz; out[15] = 1f
        return out
    }

    /** three.js Matrix4.decompose into position(3) / quaternion(4) / scale(3). */
    fun decompose(m: FloatArray, pos: FloatArray, quat: FloatArray, scale: FloatArray) {
        var sx = len3(m[0], m[1], m[2])
        val sy = len3(m[4], m[5], m[6])
        val sz = len3(m[8], m[9], m[10])
        if (det(m) < 0) sx = -sx
        pos[0] = m[12]; pos[1] = m[13]; pos[2] = m[14]
        val isx = if (sx != 0f) 1f / sx else 0f
        val isy = if (sy != 0f) 1f / sy else 0f
        val isz = if (sz != 0f) 1f / sz else 0f
        val m11 = m[0] * isx; val m21 = m[1] * isx; val m31 = m[2] * isx
        val m12 = m[4] * isy; val m22 = m[5] * isy; val m32 = m[6] * isy
        val m13 = m[8] * isz; val m23 = m[9] * isz; val m33 = m[10] * isz
        Quat.fromRotationMatrix(m11, m12, m13, m21, m22, m23, m31, m32, m33, quat)
        scale[0] = sx; scale[1] = sy; scale[2] = sz
    }

    fun det(m: FloatArray): Float {
        val n11 = m[0]; val n12 = m[4]; val n13 = m[8]; val n14 = m[12]
        val n21 = m[1]; val n22 = m[5]; val n23 = m[9]; val n24 = m[13]
        val n31 = m[2]; val n32 = m[6]; val n33 = m[10]; val n34 = m[14]
        val n41 = m[3]; val n42 = m[7]; val n43 = m[11]; val n44 = m[15]
        return n41 * (n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34) +
            n42 * (n11 * n23 * n34 - n11 * n24 * n33 + n14 * n21 * n33 - n13 * n21 * n34 + n13 * n24 * n31 - n14 * n23 * n31) +
            n43 * (n11 * n24 * n32 - n11 * n22 * n34 - n14 * n21 * n32 + n12 * n21 * n34 + n14 * n22 * n31 - n12 * n24 * n31) +
            n44 * (-n13 * n22 * n31 - n11 * n23 * n32 + n11 * n22 * n33 + n13 * n21 * n32 - n12 * n21 * n33 + n12 * n23 * n31)
    }

    /** General inverse (three.js Matrix4.invert). Returns zero matrix if singular. */
    fun invert(m: FloatArray, out: FloatArray): FloatArray {
        val n11 = m[0]; val n21 = m[1]; val n31 = m[2]; val n41 = m[3]
        val n12 = m[4]; val n22 = m[5]; val n32 = m[6]; val n42 = m[7]
        val n13 = m[8]; val n23 = m[9]; val n33 = m[10]; val n43 = m[11]
        val n14 = m[12]; val n24 = m[13]; val n34 = m[14]; val n44 = m[15]
        val t11 = n23 * n34 * n42 - n24 * n33 * n42 + n24 * n32 * n43 - n22 * n34 * n43 - n23 * n32 * n44 + n22 * n33 * n44
        val t12 = n14 * n33 * n42 - n13 * n34 * n42 - n14 * n32 * n43 + n12 * n34 * n43 + n13 * n32 * n44 - n12 * n33 * n44
        val t13 = n13 * n24 * n42 - n14 * n23 * n42 + n14 * n22 * n43 - n12 * n24 * n43 - n13 * n22 * n44 + n12 * n23 * n44
        val t14 = n14 * n23 * n32 - n13 * n24 * n32 - n14 * n22 * n33 + n12 * n24 * n33 + n13 * n22 * n34 - n12 * n23 * n34
        val det = n11 * t11 + n21 * t12 + n31 * t13 + n41 * t14
        if (det == 0f) {
            out.fill(0f); return out
        }
        val d = 1f / det
        out[0] = t11 * d
        out[1] = (n24 * n33 * n41 - n23 * n34 * n41 - n24 * n31 * n43 + n21 * n34 * n43 + n23 * n31 * n44 - n21 * n33 * n44) * d
        out[2] = (n22 * n34 * n41 - n24 * n32 * n41 + n24 * n31 * n42 - n21 * n34 * n42 - n22 * n31 * n44 + n21 * n32 * n44) * d
        out[3] = (n23 * n32 * n41 - n22 * n33 * n41 - n23 * n31 * n42 + n21 * n33 * n42 + n22 * n31 * n43 - n21 * n32 * n43) * d
        out[4] = t12 * d
        out[5] = (n13 * n34 * n41 - n14 * n33 * n41 + n14 * n31 * n43 - n11 * n34 * n43 - n13 * n31 * n44 + n11 * n33 * n44) * d
        out[6] = (n14 * n32 * n41 - n12 * n34 * n41 - n14 * n31 * n42 + n11 * n34 * n42 + n12 * n31 * n44 - n11 * n32 * n44) * d
        out[7] = (n12 * n33 * n41 - n13 * n32 * n41 + n13 * n31 * n42 - n11 * n33 * n42 - n12 * n31 * n43 + n11 * n32 * n43) * d
        out[8] = t13 * d
        out[9] = (n14 * n23 * n41 - n13 * n24 * n41 - n14 * n21 * n43 + n11 * n24 * n43 + n13 * n21 * n44 - n11 * n23 * n44) * d
        out[10] = (n12 * n24 * n41 - n14 * n22 * n41 + n14 * n21 * n42 - n11 * n24 * n42 - n12 * n21 * n44 + n11 * n22 * n44) * d
        out[11] = (n13 * n22 * n41 - n12 * n23 * n41 - n13 * n21 * n42 + n11 * n23 * n42 + n12 * n21 * n43 - n11 * n22 * n43) * d
        out[12] = t14 * d
        out[13] = (n13 * n24 * n31 - n14 * n23 * n31 + n14 * n21 * n33 - n11 * n24 * n33 - n13 * n21 * n34 + n11 * n23 * n34) * d
        out[14] = (n14 * n22 * n31 - n12 * n24 * n31 - n14 * n21 * n32 + n11 * n24 * n32 + n12 * n21 * n34 - n11 * n22 * n34) * d
        out[15] = (n12 * n23 * n31 - n13 * n22 * n31 + n13 * n21 * n32 - n11 * n23 * n32 - n12 * n21 * n33 + n11 * n22 * n33) * d
        return out
    }

    /**
     * Normal matrix (inverse transpose of the upper 3x3) as a column-major 3x3,
     * like three.js Matrix3.getNormalMatrix.
     */
    fun normalMatrix(m: FloatArray, out: FloatArray = FloatArray(9)): FloatArray {
        // Matrix3.setFromMatrix4 -> invert -> transpose, written out like three.js.
        val n11 = m[0]; val n21 = m[1]; val n31 = m[2]
        val n12 = m[4]; val n22 = m[5]; val n32 = m[6]
        val n13 = m[8]; val n23 = m[9]; val n33 = m[10]
        val t11 = n33 * n22 - n32 * n23
        val t12 = n32 * n13 - n33 * n12
        val t13 = n23 * n12 - n22 * n13
        val det = n11 * t11 + n21 * t12 + n31 * t13
        if (det == 0f) {
            out.fill(0f); return out
        }
        val d = 1f / det
        val i0 = t11 * d
        val i1 = (n31 * n23 - n33 * n21) * d
        val i2 = (n32 * n21 - n31 * n22) * d
        val i3 = t12 * d
        val i4 = (n33 * n11 - n31 * n13) * d
        val i5 = (n31 * n12 - n32 * n11) * d
        val i6 = t13 * d
        val i7 = (n21 * n13 - n23 * n11) * d
        val i8 = (n22 * n11 - n21 * n12) * d
        // transpose
        out[0] = i0; out[1] = i3; out[2] = i6
        out[3] = i1; out[4] = i4; out[5] = i7
        out[6] = i2; out[7] = i5; out[8] = i8
        return out
    }

    fun transformPoint(m: FloatArray, x: Float, y: Float, z: Float, out: FloatArray, offset: Int = 0) {
        val w = m[3] * x + m[7] * y + m[11] * z + m[15]
        val iw = if (w != 0f) 1f / w else 1f
        out[offset] = (m[0] * x + m[4] * y + m[8] * z + m[12]) * iw
        out[offset + 1] = (m[1] * x + m[5] * y + m[9] * z + m[13]) * iw
        out[offset + 2] = (m[2] * x + m[6] * y + m[10] * z + m[14]) * iw
    }

    /** three.js PerspectiveCamera.updateProjectionMatrix (zoom 1, no view offset). */
    fun perspective(fovDeg: Float, aspect: Float, near: Float, far: Float, out: FloatArray): FloatArray {
        val top = near * tan(Math.toRadians(0.5 * fovDeg)).toFloat()
        val height = 2f * top
        val width = aspect * height
        val left = -0.5f * width
        val right = left + width
        val bottom = top - height
        out.fill(0f)
        out[0] = 2 * near / (right - left)
        out[5] = 2 * near / (top - bottom)
        out[8] = (right + left) / (right - left)
        out[9] = (top + bottom) / (top - bottom)
        out[10] = -(far + near) / (far - near)
        out[11] = -1f
        out[14] = -2 * far * near / (far - near)
        return out
    }

    /**
     * World matrix of an object at `eye` looking at `target` (three.js Object3D.lookAt
     * for cameras: -Z points at the target, +Y up).
     */
    fun lookAtCamera(
        ex: Float, ey: Float, ez: Float,
        tx: Float, ty: Float, tz: Float,
        out: FloatArray,
    ): FloatArray {
        var zx = ex - tx; var zy = ey - ty; var zz = ez - tz
        var l = len3(zx, zy, zz)
        if (l == 0f) { zz = 1f; l = 1f }
        zx /= l; zy /= l; zz /= l
        // x = up × z with up = (0,1,0)
        var xx = zz; var xy = 0f; var xz = -zx
        l = len3(xx, xy, xz)
        if (l == 0f) {
            // looking straight up/down: nudge like three.js
            zz += 0.0001f
            xx = zz; xz = -zx; l = len3(xx, xy, xz)
        }
        xx /= l; xy /= l; xz /= l
        val yx = zy * xz - zz * xy
        val yy = zz * xx - zx * xz
        val yz = zx * xy - zy * xx
        out[0] = xx; out[1] = xy; out[2] = xz; out[3] = 0f
        out[4] = yx; out[5] = yy; out[6] = yz; out[7] = 0f
        out[8] = zx; out[9] = zy; out[10] = zz; out[11] = 0f
        out[12] = ex; out[13] = ey; out[14] = ez; out[15] = 1f
        return out
    }

    fun len3(x: Float, y: Float, z: Float) = sqrt(x * x + y * y + z * z)
}

object Quat {
    /** three.js Quaternion.setFromEuler with order XYZ. */
    fun fromEulerXYZ(x: Float, y: Float, z: Float, out: FloatArray): FloatArray {
        val c1 = cos(x / 2); val c2 = cos(y / 2); val c3 = cos(z / 2)
        val s1 = sin(x / 2); val s2 = sin(y / 2); val s3 = sin(z / 2)
        out[0] = s1 * c2 * c3 + c1 * s2 * s3
        out[1] = c1 * s2 * c3 - s1 * c2 * s3
        out[2] = c1 * c2 * s3 + s1 * s2 * c3
        out[3] = c1 * c2 * c3 - s1 * s2 * s3
        return out
    }

    fun fromRotationMatrix(
        m11: Float, m12: Float, m13: Float,
        m21: Float, m22: Float, m23: Float,
        m31: Float, m32: Float, m33: Float,
        out: FloatArray,
    ) {
        val trace = m11 + m22 + m33
        if (trace > 0) {
            val s = 0.5f / sqrt(trace + 1f)
            out[3] = 0.25f / s
            out[0] = (m32 - m23) * s
            out[1] = (m13 - m31) * s
            out[2] = (m21 - m12) * s
        } else if (m11 > m22 && m11 > m33) {
            val s = 2f * sqrt(1f + m11 - m22 - m33)
            out[3] = (m32 - m23) / s
            out[0] = 0.25f * s
            out[1] = (m12 + m21) / s
            out[2] = (m13 + m31) / s
        } else if (m22 > m33) {
            val s = 2f * sqrt(1f + m22 - m11 - m33)
            out[3] = (m13 - m31) / s
            out[0] = (m12 + m21) / s
            out[1] = 0.25f * s
            out[2] = (m23 + m32) / s
        } else {
            val s = 2f * sqrt(1f + m33 - m11 - m22)
            out[3] = (m21 - m12) / s
            out[0] = (m13 + m31) / s
            out[1] = (m23 + m32) / s
            out[2] = 0.25f * s
        }
    }

    /** Euler XYZ from a quaternion (three.js Euler.setFromQuaternion, order XYZ). */
    fun toEulerXYZ(q: FloatArray, out: FloatArray) {
        val m = Mat4.compose(0f, 0f, 0f, q[0], q[1], q[2], q[3], 1f, 1f, 1f, FloatArray(16))
        val m11 = m[0]; val m12 = m[4]; val m13 = m[8]
        val m22 = m[5]; val m23 = m[9]
        val m32 = m[6]; val m33 = m[10]
        out[1] = kotlin.math.asin(m13.coerceIn(-1f, 1f))
        if (abs(m13) < 0.9999999f) {
            out[0] = atan2(-m23, m33)
            out[2] = atan2(-m12, m11)
        } else {
            out[0] = atan2(m32, m22)
            out[2] = 0f
        }
    }
}

fun smoothstep(a: Float, b: Float, x: Float): Float {
    val t = ((x - a) / (b - a)).coerceIn(0f, 1f)
    return t * t * (3 - 2 * t)
}

/** Shortest-path angle interpolation (player.ts angleLerp). */
fun angleLerp(a: Float, b: Float, k: Float): Float {
    var d = b - a
    val pi = Math.PI.toFloat()
    while (d > pi) d -= 2 * pi
    while (d < -pi) d += 2 * pi
    return a + d * k
}
