package app.sketchvillage.android.render

import app.sketchvillage.android.assets.GeoData
import app.sketchvillage.android.assets.SvAsset
import app.sketchvillage.android.assets.SvPrimitive
import app.sketchvillage.android.scene.Node
import com.google.android.filament.MaterialInstance
import com.google.android.filament.Texture

/** A renderable part of an instantiated asset. */
class AssetPart(val node: Node, val prim: SvPrimitive, val drawable: Drawable) {
    val mi: MaterialInstance get() = drawable.mi
}

/** Filament textures embedded in one .glb, created once and shared by its instances. */
class GlbTextures(private val renderer: SvRenderer, private val asset: SvAsset) {
    private val cache = HashMap<String, Texture>()
    fun get(index: Int, srgb: Boolean): Texture = cache.getOrPut("$index:$srgb") {
        renderer.textureFromPng(asset.glb.textureImageBytes(index), srgb)
    }

    fun destroy() {
        for (t in cache.values) renderer.destroyTexture(t)
        cache.clear()
    }
}

/**
 * Turns a parsed [SvAsset] into a [Node] tree with one Filament renderable per
 * primitive, each with its own material instance configured from the exported
 * params (shared/README.md).
 */
class AssetInstance(
    val root: Node,
    val nodes: List<Node>,
    val parts: List<AssetPart>,
) {
    fun node(name: String): Node? = nodes.firstOrNull { it.name == name }
    fun part(name: String): AssetPart? = parts.firstOrNull { it.node.name == name }

    fun destroy(renderer: SvRenderer) {
        for (p in parts) renderer.destroyDrawable(p.drawable)
    }

    companion object {
        fun create(
            renderer: SvRenderer,
            asset: SvAsset,
            textures: GlbTextures,
            configure: (SvPrimitive, MaterialInstance) -> Unit = { _, _ -> },
            geoFor: (SvPrimitive) -> GeoData = { it.geo },
        ): AssetInstance {
            val nodes = asset.nodes.map { sn -> Node(sn.name).also { it.setMatrix(sn.matrix) } }
            val parts = ArrayList<AssetPart>()
            asset.nodes.forEachIndexed { i, sn ->
                for (c in sn.children) nodes[i].add(nodes[c])
                val prim = sn.primitive ?: return@forEachIndexed
                val mi = renderer.instance(prim.material.name)
                renderer.applyMaterial(mi, prim.material) { idx, srgb -> textures.get(idx, srgb) }
                configure(prim, mi)
                val geo = geoFor(prim)
                val d = renderer.createDrawable(geo, mi, prim.lit, prim.box, prim.castShadows, prim.receiveShadows, prim.culling, prim.priority)
                d.ownsMaterial = true
                nodes[i].drawable = d
                parts += AssetPart(nodes[i], prim, d)
            }
            return AssetInstance(nodes.firstOrNull() ?: Node("root"), nodes, parts)
        }
    }
}
