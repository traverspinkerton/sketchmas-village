package app.sketchvillage.android.game

import app.sketchvillage.android.assets.SvAsset
import app.sketchvillage.android.assets.SvParam
import app.sketchvillage.android.assets.ThemeData
import app.sketchvillage.android.render.AssetInstance
import app.sketchvillage.android.render.AssetPart
import app.sketchvillage.android.render.GlbTextures
import app.sketchvillage.android.render.SvRenderer
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sin

/**
 * The static village of one theme, loaded from shared/assets/world/<theme>.glb,
 * plus the per-frame bits world.ts animates (shared/README.md "Named nodes"):
 * the sky follows the player, the Christmas star spins and its glow pulses,
 * and falling particles get the player as their `focus`.
 */
class VillageWorld(private val renderer: SvRenderer, val theme: ThemeData, asset: SvAsset) {
    private val textures = GlbTextures(renderer, asset)
    val instance = AssetInstance.create(renderer, asset, textures)
    val root = instance.root

    private val sky = instance.node("sky")
    private val treeStar = instance.node("treeStar")
    private val starGlow: AssetPart? = instance.part("treeStarGlow")
    private val starGlowTint: FloatArray? = (starGlow?.prim?.material?.params?.get("tint") as? SvParam.F)?.v

    /** sv_billboard kind 3 (falling snow/petals/leaves/fireflies). */
    private val particles: List<AssetPart> = instance.parts.filter {
        it.prim.material.name.startsWith("sv_billboard") && (it.prim.material.float("kind")?.let { k -> (k + 0.5f).toInt() } == 3)
    }

    init {
        renderer.setSun(theme.lighting["sunDir"])
    }

    /** setParticleRatio(): draw only part of the falling particles on lower tiers (min 16). */
    fun setParticleRatio(ratio: Float) {
        for (p in particles) {
            val quads = p.prim.geo.indices.size / 6
            val n = max(16, (quads * ratio.coerceIn(0.1f, 1f)).roundToInt()).coerceAtMost(quads)
            renderer.setIndexCount(p.drawable, n * 6)
        }
    }

    fun update(t: Float, focusX: Float, focusY: Float, focusZ: Float) {
        sky?.setPosition(focusX, focusY, focusZ)
        treeStar?.setRotation(0f, t * 0.8f, 0f)
        if (starGlow != null && starGlowTint != null) {
            starGlow.mi.setParameter("tint", starGlowTint[0], starGlowTint[1], starGlowTint[2], 0.58f + sin(t * 2.2f) * 0.14f)
        }
        for (p in particles) p.mi.setParameter("focus", focusX, focusY, focusZ)
    }

    fun destroy() {
        instance.destroy(renderer)
        textures.destroy()
    }
}
