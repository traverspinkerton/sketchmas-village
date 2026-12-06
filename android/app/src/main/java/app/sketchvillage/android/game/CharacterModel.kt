package app.sketchvillage.android.game

import app.sketchvillage.android.assets.GeoData
import app.sketchvillage.android.assets.Lighting
import app.sketchvillage.android.assets.Scarf
import app.sketchvillage.android.assets.SvAsset
import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.math.ColorUtil
import app.sketchvillage.android.render.AssetInstance
import app.sketchvillage.android.render.GlbTextures
import app.sketchvillage.android.render.SvRenderer
import app.sketchvillage.android.scene.Node
import kotlin.math.abs
import kotlin.math.sin

/**
 * A playable character loaded from shared/assets/characters/<id>-<hat>.glb:
 * theme lighting is re-applied (the file carries whichever theme exported it),
 * the scarf is recoloured from `_SCARF`, and `waddle()` animates the named
 * nodes like src/characters.ts.
 */
class CharacterModel(
    private val renderer: SvRenderer,
    val character: String,
    theme: ThemeData,
    asset: SvAsset,
    scarfHex: String,
) {
    var scarf: String = scarfHex
        private set
    private val textures = GlbTextures(renderer, asset)
    private val instance = AssetInstance.create(
        renderer, asset, textures,
        configure = { prim, mi ->
            if (prim.material.name == "sv_clay") {
                for (k in Lighting.CLAY_KEYS) renderer.setParam(mi, k, theme.lighting[k])
                mi.setParameter("isSnow", if (theme.theme.snowCaps) 1f else 0f)
            }
        },
        geoFor = { prim ->
            val s = prim.scarf
            if (s == null) prim.geo else prim.geo.withColors(Scarf.apply(prim.baseColors, s, ColorUtil.hexToLinear(scarfHex)))
        },
    )

    /** Place/rotate this node (named "root" in the file). */
    val root: Node = instance.root
    private val body = instance.node("body") ?: Node()
    private val armL = instance.node("armL") ?: Node()
    private val armR = instance.node("armR") ?: Node()
    private val footL = instance.node("footL") ?: Node()
    private val footR = instance.node("footR") ?: Node()

    fun setScarf(hex: String) {
        if (hex.equals(scarf, ignoreCase = true)) return
        scarf = hex
        val lin = ColorUtil.hexToLinear(hex)
        for (p in instance.parts) {
            val s = p.prim.scarf ?: continue
            renderer.updateColors(p.drawable, Scarf.apply(p.prim.baseColors, s, lin))
        }
    }

    /** characters.ts waddle(). */
    fun waddle(t: Float, moving: Float, airborne: Boolean) {
        val s = sin(t * 11)
        val bouncy = character == "bunny" || character == "frog"
        body.rotation[2] = s * (if (bouncy) 0.08f else 0.13f) * moving
        body.position[1] = abs(s) * (if (bouncy) 0.11f else 0.06f) * moving
        if (airborne) {
            armL.rotation[2] = -0.30f - 1.15f
            armR.rotation[2] = 0.30f + 1.15f
            armL.rotation[0] = 0f
            armR.rotation[0] = 0f
        } else if (character == "penguin") {
            val flap = s * 0.36f * moving
            armL.rotation[2] = -0.30f - flap
            armR.rotation[2] = 0.30f + flap
            armL.rotation[0] = 0f
            armR.rotation[0] = 0f
        } else {
            armL.rotation[2] = -0.30f - abs(s) * 0.14f * moving
            armR.rotation[2] = 0.30f + abs(s) * 0.14f * moving
            armL.rotation[0] = -s * 0.42f * moving
            armR.rotation[0] = s * 0.42f * moving
        }
        footL.position[2] = 0.12f + s * 0.12f * moving
        footR.position[2] = 0.12f - s * 0.12f * moving
    }

    fun destroy() {
        root.parent?.remove(root)
        instance.destroy(renderer)
        textures.destroy()
    }
}

fun GeoData.withColors(colors: FloatArray) = GeoData(positions, normals, colors, uvs, c0, c1, c2, indices)
