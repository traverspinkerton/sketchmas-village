package app.sketchvillage.android.game

import app.sketchvillage.android.render.Drawable
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.scene.Node
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin

/** One mesh and material shared by the five stops and the smaller travelling companion. */
internal class TrailMarkers(
    private val renderer: SvRenderer,
    shared: CartoonShared,
    private val trail: StarTrail,
) {
    val root = Node("starTrail")
    private val geo = renderer.createSharedGeo(starMesh().toGeoData(true), lit = true, pad = 0.2f)
    private val gold = shared.clay(3, floatArrayOf(1f, 1f, 1f), floatArrayOf(0.06f, 0.02f, 0f))
    private fun star() = Node("star").also {
        it.drawable = renderer.createDrawable(geo, gold)
        root.add(it)
    }
    private val stars = trail.locations.map { star() }
    private val buddy = star().apply { setScale(0.58f); visible = false }

    fun update(dt: Float, t: Float, player: Player, yaw: Float) {
        for (i in stars.indices) {
            val node = stars[i]
            node.visible = !trail.collected(i)
            if (!node.visible) continue
            val stop = trail.locations[i]
            val phase = t * 2.6f + i
            node.setPosition(stop.x, Terrain.groundHeight(stop.x, stop.z) + 1.22f + sin(phase) * 0.15f, stop.z)
            node.setRotation(0f, yaw, sin(phase * 0.7f) * 0.13f)
        }
        val k = if (buddy.visible) 1 - exp(-dt * 6) else 1f
        buddy.visible = trail.buddy
        if (!buddy.visible) return
        val pos = buddy.position
        pos[0] += (player.pos[0] + cos(yaw) * 1.13f - pos[0]) * k
        pos[1] += (player.pos[1] + 1.82f + sin(t * 3) * 0.12f - pos[1]) * k
        pos[2] += (player.pos[2] - sin(yaw) * 1.13f - pos[2]) * k
        buddy.setRotation(0f, yaw, sin(t * 3) * 0.17f)
    }

    fun pick(ray: FloatArray): StarStop? {
        var nearest = Float.MAX_VALUE
        var hit: StarStop? = null
        for (i in stars.indices) {
            if (!stars[i].visible) continue
            val p = stars[i].position
            val x = p[0] - ray[0]
            val y = p[1] - ray[1]
            val z = p[2] - ray[2]
            val d = x * ray[3] + y * ray[4] + z * ray[5]
            if (d > 0 && d < nearest && x*x + y*y + z*z - d*d < 0.53f) {
                nearest = d
                hit = trail.locations[i]
            }
        }
        return hit
    }

    fun destroy() {
        root.parent?.remove(root)
        for (node in root.children) renderer.destroyDrawable(node.drawable as Drawable)
        renderer.destroySharedGeo(geo)
        renderer.engine.destroyMaterialInstance(gold)
    }

    private fun starMesh(): Mesh {
        // Alternating outer/inner points winding counter-clockwise from the top.
        val points = (0..9).map {
            val r = if (it % 2 == 0) 0.69f else 0.35f
            val a = (PI / 2 + it * PI / 5).toFloat()
            floatArrayOf(r * cos(a), r * sin(a), 0f)
        }
        val parts = mutableListOf<Mesh>()
        for (i in points.indices) {
            val a = points[i]
            val b = points[(i + 1) % points.size]
            val front = floatArrayOf(0f, 0f, 0.22f) + a + b
            val back = floatArrayOf(0f, 0f, -0.22f) + b + a
            parts += Mesh.painted(Mesh(front + back, null, null).computeVertexNormals(), if (i % 2 == 0) "#ffea54" else "#ffcc18")
        }
        val oval = Mesh.sphere(1f, 8, 6)
        for (side in intArrayOf(-1, 1)) {
            parts += Mesh.painted(oval, "#452039", side * 0.13f, 0.04f, 0.18f, 0.047f, 0.08f, 0.041f)
            parts += Mesh.painted(oval, "#ff8050", side * 0.205f, -0.06f, 0.14f, 0.065f, 0.032f, 0.04f)
        }
        for (i in -4..4) {
            parts += Mesh.painted(oval, "#452039", i * 0.017f, -0.118f + i*i*0.003f, 0.185f, 0.017f, 0.017f, 0.021f)
        }
        return Mesh.merge(parts)
    }
}
