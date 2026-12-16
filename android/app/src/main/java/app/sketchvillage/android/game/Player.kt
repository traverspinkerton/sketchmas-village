package app.sketchvillage.android.game

import app.sketchvillage.android.assets.Collider
import app.sketchvillage.android.math.angleLerp
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * Touch controls, ported from `Controls` in src/player.ts. Coordinates are in
 * dp (the web uses CSS px, which match dp closely). Left 44% of the screen is a
 * floating joystick, the rest drags the camera, two fingers pinch-zoom.
 */
class Controls {
    var yaw = 0f
    var pitch = 0.32f
    var distance = 8f
    var jumpRequested = false

    /** Joystick state for drawing the on-screen stick. */
    val joy = Joy()
    class Joy {
        var x = 0f; var y = 0f; var active = false
        var originX = 0f; var originY = 0f
        var knobX = 0f; var knobY = 0f
    }

    /** True when the last released pointer moved enough that it isn't a tap. */
    var dragged = false
        private set

    private class Touch(var x: Float, var y: Float, val startX: Float, val startY: Float, var moved: Boolean = false)
    private class Drag(val id: Long, var x: Float, var y: Float, val startX: Float, val startY: Float)
    private class Pinch(val a: Long, val b: Long, var d: Float)

    private val touches = LinkedHashMap<Long, Touch>()
    private var dragging: Drag? = null
    private var joyId: Long? = null
    private var joyMoved = false
    private var pinch: Pinch? = null

    var screenW = 400f
    var screenH = 800f

    companion object {
        const val TAP_SLOP = 9f
        const val JOY_MAX = 50f
        const val JOY_DEAD = 0.16f
    }

    fun reset() {
        jumpRequested = false
        touches.clear(); dragging = null; pinch = null; joyId = null; joyMoved = false
        joy.x = 0f; joy.y = 0f; joy.active = false; joy.knobX = 0f; joy.knobY = 0f
    }

    private fun pairDist(a: Long, b: Long): Float {
        val ta = touches[a] ?: return 0f
        val tb = touches[b] ?: return 0f
        return hypot(ta.x - tb.x, ta.y - tb.y)
    }

    fun down(id: Long, x: Float, y: Float) {
        dragged = false
        touches[id] = Touch(x, y, x, y)
        val leftCutoff = screenW * 0.44f
        if (x < leftCutoff && joyId == null && pinch == null) {
            joyId = id
            joyMoved = false
            val margin = 68f
            joy.originX = x.coerceIn(margin, max(margin, screenW - margin))
            joy.originY = y.coerceIn(margin, max(margin, screenH - margin))
            return
        }
        if (joyId == null && touches.size == 2) {
            val ids = touches.keys.toList()
            val d = pairDist(ids[0], ids[1])
            if (d > 10) {
                pinch = Pinch(ids[0], ids[1], d)
                dragging = null
                dragged = true
                for (t in touches.values) t.moved = true
                return
            }
        }
        if (dragging == null) dragging = Drag(id, x, y, x, y)
    }

    fun move(id: Long, x: Float, y: Float) {
        touches[id]?.let { t ->
            t.x = x; t.y = y
            if (!t.moved && hypot(x - t.startX, y - t.startY) > TAP_SLOP) t.moved = true
        }
        pinch?.let { p ->
            if (id == p.a || id == p.b) {
                val d = pairDist(p.a, p.b)
                if (d > 10) {
                    distance = (distance * (p.d / d)).coerceIn(3.5f, 16f)
                    p.d = d
                }
                dragged = true
                return
            }
        }
        if (id == joyId) {
            val dx = x - joy.originX
            val dy = y - joy.originY
            val len = hypot(dx, dy)
            if (!joyMoved) {
                if (len < TAP_SLOP) return
                joyMoved = true
                joy.active = true
            }
            val clamped = min(len, JOY_MAX)
            val nx = if (len > 1e-4f) dx / len else 0f
            val ny = if (len > 1e-4f) dy / len else 0f
            val rawMag = clamped / JOY_MAX
            val mag = if (rawMag <= JOY_DEAD) 0f else min(1f, (rawMag - JOY_DEAD) / (1 - JOY_DEAD))
            val curved = mag * (0.45f + 0.55f * mag)
            joy.x = nx * curved
            joy.y = ny * curved
            joy.knobX = joy.originX + nx * clamped
            joy.knobY = joy.originY + ny * clamped
            return
        }
        val d = dragging
        if (d != null && id == d.id) {
            val dx = x - d.x
            val dy = y - d.y
            if (hypot(x - d.startX, y - d.startY) > TAP_SLOP) dragged = true
            yaw -= dx * 0.0072f
            pitch = (pitch + dy * 0.0042f).coerceIn(0.05f, 1.2f)
            d.x = x; d.y = y
        }
    }

    /** Returns true when this release was a clean tap (no drag/joystick/pinch). */
    fun up(id: Long): Boolean {
        val info = touches[id]
        dragged = (info?.moved == true) || (id == joyId && joyMoved) || pinch != null
        touches.remove(id)
        pinch?.let { p ->
            if (id == p.a || id == p.b) {
                pinch = null
                val rem = touches.entries.firstOrNull()
                if (rem != null && rem.key != joyId) {
                    val t = rem.value
                    dragging = Drag(rem.key, t.x, t.y, t.startX, t.startY)
                }
            }
        }
        if (id == joyId) {
            joyId = null; joyMoved = false
            joy.x = 0f; joy.y = 0f; joy.active = false; joy.knobX = 0f; joy.knobY = 0f
        }
        if (dragging?.id == id) dragging = null
        return !dragged
    }

    /** Movement intent in camera space: x = right, y = forward. */
    fun intent(out: FloatArray) {
        var x = 0f
        var y = 0f
        if (joy.active) {
            x += joy.x
            y -= joy.y
        }
        val len = hypot(x, y)
        if (len > 1) { x /= len; y /= len }
        out[0] = x; out[1] = y
    }
}

/** Camera pose produced by [Player.update]. */
class CameraRig {
    val position = floatArrayOf(0f, 4f, 20f)
    val target = floatArrayOf(0f, 1f, 0f)
}

/**
 * The local player: movement, collisions, jumping and the third-person follow
 * camera (src/player.ts `Player.update`). The character model is animated by
 * the caller from `speed`/`airborne`.
 */
class Player(private val colliders: List<Collider>, private val occluders: List<Collider> = colliders) {
    val pos = floatArrayOf(0f, 0f, 11f)
    val vel = floatArrayOf(0f, 0f, 0f)
    var heading = Math.PI.toFloat()
    var speed = 0f
    private var vy = 0f
    var airborne = false
        private set

    private val routes by lazy { WalkRoute(colliders) }
    private var path = ArrayDeque<FloatArray>()
    private val walkTarget get() = path.firstOrNull()
    private var guided = false
    private var walkStuck = 0f
    /** Ground ring marker for tap-to-walk (null when hidden). */
    val walkMarker: FloatArray? get() = path.lastOrNull()
    var walkPulse = 1f
        private set

    class Showcase(val x: Float, val y: Float, val z: Float, val height: Float, var untilMs: Long)
    var showcase: Showcase? = null

    private val intent = FloatArray(2)
    private var cachedOcc = 8f
    private val lastRay = FloatArray(6) { Float.NaN }

    fun setWalkTarget(x0: Float, z0: Float, guide: Boolean = false) {
        var x = x0
        var z = z0
        val r = hypot(x, z)
        val maxR = Terrain.WORLD_RADIUS - 1
        if (r > maxR) { x = x / r * maxR; z = z / r * maxR }
        showcase = null
        guided = guide
        path = routes.find(pos, floatArrayOf(x, Terrain.groundHeight(x, z), z))
        walkStuck = 0f
    }

    fun clearWalkTarget() {
        path.clear()
        walkStuck = 0f
    }

    fun restart(controls: Controls) {
        clearWalkTarget()
        showcase = null
        pos[0] = 0f
        pos[1] = Terrain.groundHeight(0f, 11f)
        pos[2] = 11f
        vel.fill(0f)
        speed = 0f
        airborne = false
        vy = 0f
        controls.reset()
        controls.yaw = 0.43f
        controls.pitch = 0.2f
        controls.distance = 7f
    }

    fun update(dt: Float, t: Float, nowMs: Long, controls: Controls, cam: CameraRig, allowInput: Boolean) {
        var ix = 0f
        var iy = 0f
        if (allowInput) {
            controls.intent(intent)
            ix = intent[0]; iy = intent[1]
            if (ix * ix + iy * iy > 0.0025f) clearWalkTarget()
        } // Pause routes while sheets cover the game, including the frame that dismisses the map.
        val maxSpeed = 4.6f
        val sinY = sin(controls.yaw)
        val cosY = cos(controls.yaw)
        val fwdX = -sinY
        val fwdZ = -cosY
        val rightX = -fwdZ
        val rightZ = fwdX
        var targetX = (fwdX * iy + rightX * ix) * maxSpeed
        var targetZ = (fwdZ * iy + rightZ * ix) * maxSpeed

        val wt = walkTarget
        if (allowInput && wt != null) {
            val dx = wt[0] - pos[0]
            val dz = wt[2] - pos[2]
            val dist = hypot(dx, dz)
            if (dist < if (path.size > 1) 0.32f else 0.65f) {
                path.removeFirst()
                walkStuck = 0f
            } else {
                if (guided && dist > 1.7f) controls.yaw = angleLerp(controls.yaw, atan2(-dx, -dz), 1 - exp(-dt * 3))
                val sp = min(maxSpeed, max(2.2f, dist * 2.2f))
                targetX = dx / dist * sp
                targetZ = dz / dist * sp
                walkPulse = 0.85f + sin(t * 7) * 0.18f
            }
        }

        val prevX = pos[0]
        val prevZ = pos[2]
        val blend = min(1f, dt * 10)
        vel[0] += (targetX - vel[0]) * blend
        vel[2] += (targetZ - vel[2]) * blend
        pos[0] += vel[0] * dt
        pos[2] += vel[2] * dt
        speed = hypot(vel[0], vel[2])
        if (speed > 0.3f) heading = angleLerp(heading, atan2(vel[0], vel[2]), min(1f, dt * 12))

        collide(pos, colliders, 0.45f)
        val r2 = pos[0] * pos[0] + pos[2] * pos[2]
        val wr = Terrain.WORLD_RADIUS
        if (r2 > wr * wr) {
            val s = wr / sqrt(r2)
            pos[0] *= s; pos[2] *= s
        }

        if (allowInput && walkTarget != null) {
            val moved = hypot(pos[0] - prevX, pos[2] - prevZ)
            if (moved < dt * 0.6f) {
                walkStuck += dt
                if (walkStuck > 0.6f) clearWalkTarget()
            } else walkStuck = 0f
        }

        val floor = Terrain.groundHeight(pos[0], pos[2])
        if (allowInput && controls.jumpRequested && !airborne) {
            vy = 6.5f
            airborne = true
        }
        if (allowInput) controls.jumpRequested = false
        vy -= 18 * dt
        pos[1] += vy * dt
        if (pos[1] <= floor) {
            pos[1] = floor
            vy = 0f
            airborne = false
        }

        // Third-person orbit camera.
        var lx = pos[0]
        var ly = pos[1] + 1.1f
        var lz = pos[2]
        var d = controls.distance
        val sc = showcase
        if (sc != null && nowMs < sc.untilMs && speed < 0.5f) {
            // Their big moment: come in close, with you peeking in from the side.
            lx += (sc.x - lx) * 0.9f
            ly += (sc.y + sc.height * 0.55f - ly) * 0.9f
            lz += (sc.z - lz) * 0.9f
            d = 2.1f + sc.height * 1.65f
        } else showcase = null

        val cosP = cos(controls.pitch)
        val sinP = sin(controls.pitch)
        val dirX = sinY * cosP
        val dirY = sinP
        val dirZ = cosY * cosP

        // Pull the camera in when a solid prop is in the way (approximated with collider cylinders).
        val moved = kotlin.math.abs(lx - lastRay[0]) > 0.01f || kotlin.math.abs(ly - lastRay[1]) > 0.01f ||
            kotlin.math.abs(lz - lastRay[2]) > 0.01f || kotlin.math.abs(controls.yaw - lastRay[3]) > 0.002f ||
            kotlin.math.abs(controls.pitch - lastRay[4]) > 0.002f || kotlin.math.abs(d - lastRay[5]) > 0.01f
        if (moved) {
            val hit = rayCylinders(lx, ly, lz, dirX, dirY, dirZ, d)
            cachedOcc = if (hit != null) max(1.6f, hit - 0.4f) else d
            lastRay[0] = lx; lastRay[1] = ly; lastRay[2] = lz; lastRay[3] = controls.yaw; lastRay[4] = controls.pitch; lastRay[5] = d
        }
        val camD = min(d, cachedOcc)
        val desX = lx + dirX * camD
        var desY = ly + dirY * camD
        val desZ = lz + dirZ * camD
        desY = max(desY, Terrain.groundHeight(desX, desZ) + 0.6f)
        val k = 1 - exp(-dt * 10)
        cam.position[0] += (desX - cam.position[0]) * k
        cam.position[1] += (desY - cam.position[1]) * k
        cam.position[2] += (desZ - cam.position[2]) * k
        cam.target[0] = lx; cam.target[1] = ly; cam.target[2] = lz
    }

    /** Nearest hit distance of a ray against the big occluding props (houses, trees, the centre tree). */
    private fun rayCylinders(ox: Float, oy: Float, oz: Float, dx: Float, dy: Float, dz: Float, far: Float): Float? {
        var best: Float? = null
        val a = dx * dx + dz * dz
        if (a < 1e-6f) return null
        for (c in occluders) {
            if (c.r < 0.9f) continue
            val r = c.r * 0.85f
            val fx = ox - c.x
            val fz = oz - c.z
            val b = 2 * (fx * dx + fz * dz)
            val cc = fx * fx + fz * fz - r * r
            val disc = b * b - 4 * a * cc
            if (disc < 0) continue
            val tHit = (-b - sqrt(disc)) / (2 * a)
            if (tHit <= 0 || tHit > far) continue
            val hy = oy + dy * tHit
            val top = Terrain.groundHeight(c.x, c.z) + (if (c.r >= 2.9f) 6f else 4.5f)
            if (hy > top) continue
            if (best == null || tHit < best) best = tHit
        }
        return best
    }

    companion object {
        /** Pushes `p` out of every collider circle (min distance r + pad). */
        fun collide(p: FloatArray, colliders: List<Collider>, pad: Float) {
            for (c in colliders) {
                val dx = p[0] - c.x
                val dz = p[2] - c.z
                val min = c.r + pad
                val d2 = dx * dx + dz * dz
                if (d2 < min * min && d2 > 1e-8f) {
                    val inv = min / sqrt(d2)
                    p[0] = c.x + dx * inv
                    p[2] = c.z + dz * inv
                }
            }
        }
    }
}
