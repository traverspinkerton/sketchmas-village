package app.sketchvillage.android.render

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.util.Log
import android.view.Surface
import android.view.SurfaceView
import app.sketchvillage.android.assets.GeoData
import app.sketchvillage.android.assets.SvBox
import app.sketchvillage.android.assets.SvMaterial
import app.sketchvillage.android.assets.SvParam
import app.sketchvillage.android.assets.SvPrimitive
import app.sketchvillage.android.assets.StylePreset
import app.sketchvillage.android.game.LiveGeometry
import app.sketchvillage.android.game.Puppet
import app.sketchvillage.android.math.Mat4
import app.sketchvillage.android.scene.Node
import com.google.android.filament.Box
import com.google.android.filament.Camera
import com.google.android.filament.Engine
import com.google.android.filament.EntityManager
import com.google.android.filament.Filament
import com.google.android.filament.IndexBuffer
import com.google.android.filament.IndirectLight
import com.google.android.filament.LightManager
import com.google.android.filament.Material
import com.google.android.filament.MaterialInstance
import com.google.android.filament.RenderTarget
import com.google.android.filament.RenderableManager
import com.google.android.filament.Renderer
import com.google.android.filament.Scene
import com.google.android.filament.SurfaceOrientation
import com.google.android.filament.SwapChain
import com.google.android.filament.Texture
import com.google.android.filament.TextureSampler
import com.google.android.filament.VertexBuffer
import com.google.android.filament.VertexBuffer.AttributeType as T
import com.google.android.filament.VertexBuffer.VertexAttribute as A
import com.google.android.filament.View
import com.google.android.filament.Viewport
import com.google.android.filament.android.UiHelper
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.nio.FloatBuffer
import java.nio.ShortBuffer
import kotlin.math.floor
import kotlin.math.log2
import kotlin.math.max
import kotlin.math.roundToInt

enum class Tier { HIGH, MEDIUM, LOW }

/** One Filament renderable mirrored from a scene [Node]. */
class Drawable(
    val entity: Int,
    var vb: VertexBuffer,
    var ib: IndexBuffer,
    val mi: MaterialInstance,
    val vertexCount: Int,
    var castShadows: Boolean,
    var receiveShadows: Boolean,
) {
    internal var inScene = false
    internal val last = FloatArray(16) { Float.NaN }
    internal var seen = 0
    /** Material instance is owned by this drawable (destroyed with it). */
    var ownsMaterial = false
    /** Vertex/index buffers are owned by this drawable (false for [SharedGeo] users). */
    var ownsBuffers = true
}

/** GPU buffers uploaded once and drawn by several renderables (three.js shared BufferGeometry). */
class SharedGeo(val vb: VertexBuffer, val ib: IndexBuffer, val vertexCount: Int, val indexCount: Int, val box: SvBox)

/**
 * Triple-buffered live puppet geometry (bridge.ts syncLive): pre-allocates direct
 * buffers for POSITION, TANGENTS and CUSTOM2 so per-frame vertex updates do zero allocations
 * and never race with Filament's async upload thread.
 */
class LiveGeo(
    val shared: SharedGeo,
    internal val posBytes: Array<ByteBuffer>,
    internal val posFloats: Array<FloatBuffer>,
    internal val quatBytes: Array<ByteBuffer>,
    internal val quatShorts: Array<ShortBuffer>,
    internal val outBytes: Array<ByteBuffer>,
    internal val outFloats: Array<FloatBuffer>,
) {
    internal var lastVersion = -1
    internal var ring = 0
}


/**
 * The village renderer: a Kotlin port of `Bridge` in src/filament/bridge.ts
 * without the three.js mirroring. Owns the Filament engine, the main view
 * (HDR target + sun shadows) and the post chain (bloom bright + 2-level blur,
 * sv_post_final, sv_post_fxaa), and draws a [Node] tree.
 */
class SvRenderer(private val context: Context, preferVulkan: Boolean = true) {

    companion object {
        private const val TAG = "SvRenderer"
        const val FOV_LANDSCAPE = 55f
        const val FOV_PORTRAIT = 68f
        const val NEAR = 0.1f
        const val FAR = 280f

        val MATERIALS = listOf(
            "sv_clay", "sv_unlit_opaque", "sv_unlit_transparent", "sv_unlit_add",
            "sv_billboard_transparent", "sv_billboard_add", "sv_sky", "sv_pond",
            "sv_post_bloom", "sv_post_final", "sv_post_fxaa",
        )

        // Vertex buffer layout shared by every primitive (bridge.ts LAYOUT).
        private const val L_POSITION = 0
        private const val L_TANGENTS = 1
        private const val L_COLOR = 2
        private const val L_UV0 = 3
        private const val L_CUSTOM0 = 4
        private const val L_CUSTOM1 = 5
        private const val L_CUSTOM2 = 6

        init {
            Filament.init()
        }
    }

    val engine: Engine
    val backendName: String
    private val renderer: Renderer
    val scene: Scene
    private val view: View
    private val cameraEntity: Int
    private val camera: Camera
    private val sunEntity: Int
    private val materials = HashMap<String, Material>()
    val white: Texture
    val linearSampler = TextureSampler(TextureSampler.MinFilter.LINEAR_MIPMAP_LINEAR, TextureSampler.MagFilter.LINEAR, TextureSampler.WrapMode.REPEAT)
    private val nearestSampler = TextureSampler(TextureSampler.MinFilter.NEAREST, TextureSampler.MagFilter.NEAREST, TextureSampler.WrapMode.CLAMP_TO_EDGE)
    private val clampLinear = TextureSampler(TextureSampler.MinFilter.LINEAR, TextureSampler.MagFilter.LINEAR, TextureSampler.WrapMode.CLAMP_TO_EDGE)

    private var swapChain: SwapChain? = null
    private val uiHelper = UiHelper(UiHelper.ContextErrorPolicy.DONT_CHECK)

    // Post chain
    private class PostPass(val view: View, val scene: Scene, val entity: Int, val mi: MaterialInstance)
    private class Target(val rt: RenderTarget, val color: Texture, val depth: Texture?, val w: Int, val h: Int)
    private var post: Map<String, PostPass>? = null
    private val targets = HashMap<String, Target>()
    private val postCameraEntity: Int
    private val postCamera: Camera
    private val fsVb: VertexBuffer
    private val fsIb: IndexBuffer

    var width = 1; private set
    var height = 1; private set
    private var dpr = 1f
    /** Called on the UI thread whenever the surface size changes (pixels). */
    var onResize: ((Int, Int) -> Unit)? = null

    private val textures = ArrayList<Texture>()
    private val drawables = HashSet<Drawable>()
    private var frame = 0
    var drawnCount = 0; private set
    var depthMode = 1

    // Camera matrices of the last frame (for label projection / picking).
    val projection = FloatArray(16)
    val cameraWorld = FloatArray(16)
    val viewMatrix = FloatArray(16)
    val viewProj = FloatArray(16)

    init {
        var e: Engine? = null
        if (preferVulkan) {
            e = try {
                Engine.Builder().backend(Engine.Backend.VULKAN).build()
            } catch (t: Throwable) {
                Log.w(TAG, "Vulkan engine unavailable, falling back to OpenGL ES", t)
                null
            }
            if (e != null && e.backend != Engine.Backend.VULKAN) Log.w(TAG, "asked for Vulkan, got ${e.backend}")
        }
        if (e == null) e = Engine.Builder().backend(Engine.Backend.OPENGL).build()
        engine = e!!
        backendName = engine.backend.name
        Log.i(TAG, "Filament backend: $backendName, feature level ${engine.activeFeatureLevel}")

        renderer = engine.createRenderer()
        scene = engine.createScene()
        view = engine.createView()
        cameraEntity = EntityManager.get().create()
        camera = engine.createCamera(cameraEntity)
        camera.setExposure(1f) // direct exposure, like setExposureDirect(1) on the web
        view.camera = camera
        view.scene = scene
        view.isPostProcessingEnabled = false
        view.isShadowingEnabled = true
        view.shadowType = View.ShadowType.PCF
        renderer.clearOptions = Renderer.ClearOptions().apply {
            setClearColor(0.0, 0.0, 0.0, 1.0)
            clear = true
        }

        for (name in MATERIALS) materials[name] = loadMaterial(name)

        white = Texture.Builder().width(1).height(1).levels(1)
            .sampler(Texture.Sampler.SAMPLER_2D).format(Texture.InternalFormat.RGBA8).build(engine)
        white.setImage(engine, 0, Texture.PixelBufferDescriptor(direct(byteArrayOf(-1, -1, -1, -1)), Texture.Format.RGBA, Texture.Type.UBYTE))

        // Sun: shadow visibility only (colour/intensity live in the materials).
        sunEntity = EntityManager.get().create()
        scene.addEntity(sunEntity)

        val ibl = IndirectLight.Builder().irradiance(1, floatArrayOf(0f, 0f, 0f)).intensity(0f).build(engine)
        scene.indirectLight = ibl

        // Post chain geometry: one full-screen triangle.
        postCameraEntity = EntityManager.get().create()
        postCamera = engine.createCamera(postCameraEntity)
        postCamera.setProjection(Camera.Projection.ORTHO, -1.0, 1.0, -1.0, 1.0, 0.0, 1.0)
        fsVb = VertexBuffer.Builder().vertexCount(3).bufferCount(2)
            .attribute(VertexBuffer.VertexAttribute.POSITION, 0, VertexBuffer.AttributeType.FLOAT3, 0, 12)
            .attribute(VertexBuffer.VertexAttribute.UV0, 1, VertexBuffer.AttributeType.FLOAT2, 0, 8)
            .build(engine)
        fsVb.setBufferAt(engine, 0, floats(floatArrayOf(-1f, -1f, 0.5f, 3f, -1f, 0.5f, -1f, 3f, 0.5f)))
        fsVb.setBufferAt(engine, 1, floats(floatArrayOf(0f, 0f, 2f, 0f, 0f, 2f)))
        fsIb = IndexBuffer.Builder().indexCount(3).bufferType(IndexBuffer.Builder.IndexType.USHORT).build(engine)
        fsIb.setBuffer(engine, shorts(shortArrayOf(0, 1, 2)))
    }

    /** Configures the sun light for a theme (direction = -sunDir, shadow options from shared/README.md). */
    fun setSun(sunDir: FloatArray) {
        val lm = engine.lightManager
        if (lm.hasComponent(sunEntity)) lm.destroy(sunEntity)
        LightManager.Builder(LightManager.Type.DIRECTIONAL)
            .color(1f, 1f, 1f)
            .intensity(1f)
            .direction(-sunDir[0], -sunDir[1], -sunDir[2])
            .castShadows(true)
            .shadowOptions(LightManager.ShadowOptions().apply {
                mapSize = 2048
                shadowCascades = 2
                shadowFar = 70f
                stable = true
                constantBias = 0.002f
                normalBias = 1f
                polygonOffsetConstant = 0.5f
                polygonOffsetSlope = 2f
            })
            .build(engine, sunEntity)
    }

    private fun loadMaterial(name: String): Material {
        val bytes = context.assets.open("$name.filamat").use { it.readBytes() }
        val buf = direct(bytes)
        return Material.Builder().payload(buf, buf.remaining()).build(engine)
    }

    fun material(name: String): Material = materials[name] ?: error("unknown material $name")

    // -----------------------------------------------------------------------
    // Surface

    fun attachTo(surfaceView: SurfaceView) {
        uiHelper.renderCallback = object : UiHelper.RendererCallback {
            override fun onNativeWindowChanged(surface: Surface) {
                swapChain?.let { engine.destroySwapChain(it) }
                swapChain = engine.createSwapChain(surface, uiHelper.swapChainFlags)
            }

            override fun onDetachedFromSurface() {
                swapChain?.let {
                    engine.destroySwapChain(it)
                    engine.flushAndWait()
                }
                swapChain = null
            }

            override fun onResized(width: Int, height: Int) {
                resizeTargets(width, height)
                onResize?.invoke(width, height)
            }
        }
        uiHelper.attachTo(surfaceView)
    }

    /** Render at `scale` of the view's pixel size (adaptive resolution / quality tiers). */
    fun setDesiredSize(w: Int, h: Int) = uiHelper.setDesiredSize(w, h)

    fun setDpr(d: Float) {
        dpr = d
        post?.get("final")?.mi?.setParameter("dpr", d)
    }

    // -----------------------------------------------------------------------
    // Render targets + post chain (Bridge.resize)

    private fun makeTarget(name: String, w: Int, h: Int, hdr: Boolean, withDepth: Boolean) {
        val color = Texture.Builder().width(w).height(h).levels(1).sampler(Texture.Sampler.SAMPLER_2D)
            .format(if (hdr) Texture.InternalFormat.RGBA16F else Texture.InternalFormat.RGBA8)
            .usage(Texture.Usage.COLOR_ATTACHMENT or Texture.Usage.SAMPLEABLE)
            .build(engine)
        val b = RenderTarget.Builder().texture(RenderTarget.AttachmentPoint.COLOR, color)
        var depth: Texture? = null
        if (withDepth) {
            depth = Texture.Builder().width(w).height(h).levels(1).sampler(Texture.Sampler.SAMPLER_2D)
                .format(Texture.InternalFormat.DEPTH32F)
                .usage(Texture.Usage.DEPTH_ATTACHMENT or Texture.Usage.SAMPLEABLE)
                .build(engine)
            b.texture(RenderTarget.AttachmentPoint.DEPTH, depth)
        }
        targets[name] = Target(b.build(engine), color, depth, w, h)
    }

    private fun destroyTargets() {
        for (t in targets.values) {
            engine.destroyRenderTarget(t.rt)
            engine.destroyTexture(t.color)
            t.depth?.let { engine.destroyTexture(it) }
        }
        targets.clear()
    }

    private fun makePass(material: String): PostPass {
        val v = engine.createView()
        val s = engine.createScene()
        val entity = EntityManager.get().create()
        val mi = material(material).createInstance()
        RenderableManager.Builder(1)
            .boundingBox(Box(0f, 0f, 0f, 10f, 10f, 10f))
            .material(0, mi)
            .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, fsVb, fsIb)
            .culling(false).castShadows(false).receiveShadows(false)
            .build(engine, entity)
        s.addEntity(entity)
        v.scene = s
        v.camera = postCamera
        v.isPostProcessingEnabled = false
        v.isShadowingEnabled = false
        return PostPass(v, s, entity, mi)
    }

    private fun resizeTargets(pw0: Int, ph0: Int) {
        val pw = max(1, pw0)
        val ph = max(1, ph0)
        width = pw
        height = ph
        // Let the GPU finish with the old targets before destroying them.
        engine.flushAndWait()
        destroyTargets()
        fun half(n: Int, d: Int) = max(1, (n.toFloat() / d).roundToInt())
        makeTarget("scene", pw, ph, hdr = true, withDepth = true)
        makeTarget("bright", half(pw, 2), half(ph, 2), hdr = true, withDepth = false)
        makeTarget("q1", half(pw, 4), half(ph, 4), hdr = true, withDepth = false)
        makeTarget("q2", half(pw, 4), half(ph, 4), hdr = true, withDepth = false)
        makeTarget("e1", half(pw, 8), half(ph, 8), hdr = true, withDepth = false)
        makeTarget("e2", half(pw, 8), half(ph, 8), hdr = true, withDepth = false)
        makeTarget("ldr", pw, ph, hdr = false, withDepth = false)

        val p = post ?: mapOf(
            "bright" to makePass("sv_post_bloom"),
            "blurH1" to makePass("sv_post_bloom"),
            "blurV1" to makePass("sv_post_bloom"),
            "blurH2" to makePass("sv_post_bloom"),
            "blurV2" to makePass("sv_post_bloom"),
            "final" to makePass("sv_post_final"),
            "fxaa" to makePass("sv_post_fxaa"),
        ).also { post = it }
        val r = targets
        fun bind(pass: PostPass, target: String?, src: List<Triple<String, Texture, TextureSampler>>) {
            val t = target?.let { r[it]!! }
            pass.view.renderTarget = t?.rt
            pass.view.viewport = Viewport(0, 0, t?.w ?: pw, t?.h ?: ph)
            for ((name, tex, sampler) in src) pass.mi.setParameter(name, tex, sampler)
        }
        view.renderTarget = r["scene"]!!.rt
        view.viewport = Viewport(0, 0, pw, ph)

        bind(p["bright"]!!, "bright", listOf(Triple("source", r["scene"]!!.color, clampLinear)))
        bind(p["blurH1"]!!, "q1", listOf(Triple("source", r["bright"]!!.color, clampLinear)))
        bind(p["blurV1"]!!, "q2", listOf(Triple("source", r["q1"]!!.color, clampLinear)))
        bind(p["blurH2"]!!, "e1", listOf(Triple("source", r["q2"]!!.color, clampLinear)))
        bind(p["blurV2"]!!, "e2", listOf(Triple("source", r["e1"]!!.color, clampLinear)))
        fun setBlur(pass: PostPass, dx: Float, dy: Float) {
            pass.mi.setParameter("mode", 1f)
            pass.mi.setParameter("direction", dx, dy)
        }
        p["bright"]!!.mi.setParameter("mode", 0f)
        setBlur(p["blurH1"]!!, 1f / r["bright"]!!.w, 0f)
        setBlur(p["blurV1"]!!, 0f, 1f / r["q1"]!!.h)
        setBlur(p["blurH2"]!!, 1f / r["q2"]!!.w, 0f)
        setBlur(p["blurV2"]!!, 0f, 1f / r["e1"]!!.h)

        bind(
            p["final"]!!, "ldr",
            listOf(
                Triple("sceneColor", r["scene"]!!.color, clampLinear),
                Triple("sceneDepth", r["scene"]!!.depth!!, nearestSampler),
                Triple("bloomA", r["q2"]!!.color, clampLinear),
                Triple("bloomB", r["e2"]!!.color, clampLinear),
            ),
        )
        p["final"]!!.mi.setParameter("resolution", pw.toFloat(), ph.toFloat())
        p["final"]!!.mi.setParameter("dpr", dpr)
        bind(p["fxaa"]!!, null, listOf(Triple("source", r["ldr"]!!.color, clampLinear)))
        p["fxaa"]!!.mi.setParameter("texelSize", 1f / pw, 1f / ph)
    }

    // -----------------------------------------------------------------------
    // Textures

    /** Decodes a PNG and uploads it with full CPU-built mipmaps (bridge.ts texture()). */
    fun textureFromPng(bytes: ByteArray, srgb: Boolean): Texture {
        val opts = BitmapFactory.Options().apply {
            inPremultiplied = false
            inPreferredConfig = Bitmap.Config.ARGB_8888
        }
        val bmp = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, opts) ?: return white
        val tex = textureFromBitmap(bmp, srgb)
        bmp.recycle()
        return tex
    }

    fun textureFromBitmap(bmp: Bitmap, srgb: Boolean): Texture {
        val w = bmp.width
        val h = bmp.height
        val rgba = ByteArray(w * h * 4)
        val pixels = IntArray(w * h)
        bmp.getPixels(pixels, 0, w, 0, 0, w, h)
        // getPixels returns non-premultiplied ARGB when the bitmap is not premultiplied.
        for (i in 0 until w * h) {
            val c = pixels[i]
            rgba[i * 4] = (c shr 16).toByte()
            rgba[i * 4 + 1] = (c shr 8).toByte()
            rgba[i * 4 + 2] = c.toByte()
            rgba[i * 4 + 3] = (c ushr 24).toByte()
        }
        return textureFromRgba(w, h, rgba, srgb, mipmaps = true)
    }

    fun textureFromRgba(w: Int, h: Int, rgba: ByteArray, srgb: Boolean, mipmaps: Boolean): Texture {
        val levels = if (mipmaps) floor(log2(max(w, h).toFloat())).toInt() + 1 else 1
        val tex = Texture.Builder().width(w).height(h).levels(levels)
            .sampler(Texture.Sampler.SAMPLER_2D)
            .format(if (srgb) Texture.InternalFormat.SRGB8_A8 else Texture.InternalFormat.RGBA8)
            .usage(Texture.Usage.UPLOADABLE or Texture.Usage.SAMPLEABLE)
            .build(engine)
        var lw = w
        var lh = h
        var data = rgba
        for (l in 0 until levels) {
            tex.setImage(engine, l, Texture.PixelBufferDescriptor(direct(data), Texture.Format.RGBA, Texture.Type.UBYTE))
            if (l + 1 < levels) {
                val nw = max(1, lw shr 1)
                val nh = max(1, lh shr 1)
                data = Mips.downsample(data, lw, lh, nw, nh)
                lw = nw
                lh = nh
            }
        }
        textures.add(tex)
        return tex
    }

    fun destroyTexture(t: Texture) {
        if (t === white) return
        textures.remove(t)
        engine.destroyTexture(t)
    }

    // -----------------------------------------------------------------------
    // Materials

    fun instance(name: String): MaterialInstance = material(name).createInstance()

    /** Applies exported `params` + `raster` to a material instance (shared/README.md "Materials"). */
    fun applyMaterial(mi: MaterialInstance, m: SvMaterial, texture: (Int, Boolean) -> Texture) {
        for ((name, p) in m.params) {
            when (p) {
                is SvParam.F -> setParam(mi, name, p.v)
                is SvParam.Tex -> mi.setParameter(name, p.texture?.let { texture(it, p.srgb) } ?: white, linearSampler)
            }
        }
        val r = m.raster
        r.culling?.let {
            mi.setCullingMode(
                when (it) {
                    "none" -> Material.CullingMode.NONE
                    "front" -> Material.CullingMode.FRONT
                    else -> Material.CullingMode.BACK
                },
            )
        }
        r.depthWrite?.let { mi.setDepthWrite(it) }
        r.depthCulling?.let { mi.setDepthCulling(it) }
        r.polygonOffset?.let { mi.setPolygonOffset(it[0], it[1]) }
    }

    fun setParam(mi: MaterialInstance, name: String, v: FloatArray) {
        when (v.size) {
            1 -> mi.setParameter(name, v[0])
            2 -> mi.setParameter(name, v[0], v[1])
            3 -> mi.setParameter(name, v[0], v[1], v[2])
            else -> mi.setParameter(name, v[0], v[1], v[2], v[3])
        }
    }

    // -----------------------------------------------------------------------
    // Geometry

    fun createDrawable(prim: SvPrimitive, mi: MaterialInstance): Drawable =
        createDrawable(prim.geo, mi, prim.lit, prim.box, prim.castShadows, prim.receiveShadows, prim.culling, prim.priority)

    fun createDrawable(
        geo: GeoData,
        mi: MaterialInstance,
        lit: Boolean,
        box: SvBox,
        castShadows: Boolean,
        receiveShadows: Boolean,
        culling: Boolean,
        priority: Int,
    ): Drawable {
        val (vb, ib) = upload(geo, lit)
        val entity = EntityManager.get().create()
        RenderableManager.Builder(1)
            .boundingBox(Box(box.center[0], box.center[1], box.center[2], box.halfExtent[0], box.halfExtent[1], box.halfExtent[2]))
            .material(0, mi)
            .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, vb, ib)
            .culling(culling)
            .castShadows(castShadows)
            .receiveShadows(receiveShadows)
            .priority(priority)
            .build(engine, entity)
        val d = Drawable(entity, vb, ib, mi, geo.vertexCount, castShadows, receiveShadows)
        drawables.add(d)
        return d
    }

    /** Uploads geometry once for sharing; `pad` grows the bounds like bridge.ts boxOf (0.25 clay, 0.15 other). */
    fun createSharedGeo(geo: GeoData, lit: Boolean, pad: Float): SharedGeo {
        val (vb, ib) = upload(geo, lit)
        val (mn, mx) = geo.bounds()
        val box = SvBox(
            floatArrayOf((mn[0] + mx[0]) / 2, (mn[1] + mx[1]) / 2, (mn[2] + mx[2]) / 2),
            floatArrayOf((mx[0] - mn[0]) / 2 + pad, (mx[1] - mn[1]) / 2 + pad, (mx[2] - mn[2]) / 2 + pad),
        )
        return SharedGeo(vb, ib, geo.vertexCount, geo.indices.size, box)
    }

    fun destroySharedGeo(g: SharedGeo) {
        engine.destroyVertexBuffer(g.vb)
        engine.destroyIndexBuffer(g.ib)
    }

    /** Creates GPU buffers for a skinned [Puppet] with padded bounds and triple-buffered live streams. */
    fun createLiveGeo(puppet: Puppet): LiveGeo {
        val n = puppet.vertexCount
        val vb = VertexBuffer.Builder().vertexCount(n).bufferCount(7)
            .attribute(A.POSITION, L_POSITION, T.FLOAT3, 0, 12)
            .attribute(A.TANGENTS, L_TANGENTS, T.SHORT4, 0, 8)
            .normalized(A.TANGENTS)
            .attribute(A.COLOR, L_COLOR, T.FLOAT4, 0, 16)
            .attribute(A.UV0, L_UV0, T.FLOAT2, 0, 8)
            .attribute(A.CUSTOM0, L_CUSTOM0, T.FLOAT4, 0, 16)
            .attribute(A.CUSTOM1, L_CUSTOM1, T.FLOAT4, 0, 16)
            .attribute(A.CUSTOM2, L_CUSTOM2, T.FLOAT4, 0, 16)
            .build(engine)

        val colors = FloatArray(n * 4) { 1f }
        val c0 = FloatArray(n * 4)
        val c1 = FloatArray(n * 4)
        val rest = puppet.rest
        for (i in 0 until n) {
            c0[i * 4] = rest[i * 3]; c0[i * 4 + 1] = rest[i * 3 + 1]; c0[i * 4 + 2] = rest[i * 3 + 2]; c0[i * 4 + 3] = 1f
            c1[i * 4 + 3] = 1f
        }
        vb.setBufferAt(engine, L_COLOR, floats(colors))
        vb.setBufferAt(engine, L_UV0, floats(puppet.uvs))
        vb.setBufferAt(engine, L_CUSTOM0, floats(c0))
        vb.setBufferAt(engine, L_CUSTOM1, floats(c1))

        val indices = puppet.indices
        val u32 = n > 65535
        val ib = IndexBuffer.Builder().indexCount(indices.size)
            .bufferType(if (u32) IndexBuffer.Builder.IndexType.UINT else IndexBuffer.Builder.IndexType.USHORT)
            .build(engine)
        if (u32) {
            val b = ByteBuffer.allocateDirect(indices.size * 4).order(ByteOrder.nativeOrder())
            b.asIntBuffer().put(indices)
            ib.setBuffer(engine, b)
        } else {
            val b = ByteBuffer.allocateDirect(indices.size * 2).order(ByteOrder.nativeOrder())
            val sb = b.asShortBuffer()
            for (i in indices) sb.put(i.toShort())
            ib.setBuffer(engine, b)
        }

        val mn = puppet.minBounds
        val mx = puppet.maxBounds
        val clayPad = 0.25f
        val box = SvBox(
            floatArrayOf((mn[0] + mx[0]) * 0.5f, (mn[1] + mx[1]) * 0.5f, (mn[2] + mx[2]) * 0.5f),
            floatArrayOf((mx[0] - mn[0]) * 0.5f + clayPad, (mx[1] - mn[1]) * 0.5f + clayPad, (mx[2] - mn[2]) * 0.5f + clayPad),
        )
        val posBytes = Array(3) { ByteBuffer.allocateDirect(n * 12).order(ByteOrder.nativeOrder()) }
        val posFloats = Array(3) { posBytes[it].asFloatBuffer() }
        val quatBytes = Array(3) { ByteBuffer.allocateDirect(n * 8).order(ByteOrder.nativeOrder()) }
        val quatShorts = Array(3) { quatBytes[it].asShortBuffer() }
        val outBytes = Array(3) { ByteBuffer.allocateDirect(n * 16).order(ByteOrder.nativeOrder()) }
        val outFloats = Array(3) { outBytes[it].asFloatBuffer() }
        val liveGeo = LiveGeo(
            SharedGeo(vb, ib, n, indices.size, box),
            posBytes, posFloats, quatBytes, quatShorts, outBytes, outFloats,
        )
        syncLive(liveGeo, puppet.live)
        return liveGeo
    }

    /** Re-uploads POSITION, TANGENTS and CUSTOM2 in place whenever [LiveGeometry.version] changed (zero allocations). */
    fun syncLive(geo: LiveGeo, live: LiveGeometry) {
        if (geo.lastVersion == live.version) return
        geo.lastVersion = live.version
        val idx = geo.ring
        geo.ring = (idx + 1) % geo.posBytes.size

        val pb = geo.posBytes[idx]
        val pf = geo.posFloats[idx]
        pf.clear()
        pf.put(live.positions)
        pb.rewind()

        val qb = geo.quatBytes[idx]
        val qs = geo.quatShorts[idx]
        qs.clear()
        qs.put(live.quats)
        qb.rewind()

        val ob = geo.outBytes[idx]
        val of = geo.outFloats[idx]
        of.clear()
        of.put(live.outline)
        ob.rewind()

        val vb = geo.shared.vb
        vb.setBufferAt(engine, L_POSITION, pb)
        vb.setBufferAt(engine, L_TANGENTS, qb)
        vb.setBufferAt(engine, L_CUSTOM2, ob)
    }

    fun destroyLiveGeo(geo: LiveGeo) {
        destroySharedGeo(geo.shared)
    }

    fun createDrawable(
        g: SharedGeo,
        mi: MaterialInstance,
        castShadows: Boolean = false,
        receiveShadows: Boolean = false,
        culling: Boolean = true,
        priority: Int = 4,
        box: SvBox = g.box,
    ): Drawable {
        val entity = EntityManager.get().create()
        RenderableManager.Builder(1)
            .boundingBox(Box(box.center[0], box.center[1], box.center[2], box.halfExtent[0], box.halfExtent[1], box.halfExtent[2]))
            .material(0, mi)
            .geometry(0, RenderableManager.PrimitiveType.TRIANGLES, g.vb, g.ib)
            .culling(culling)
            .castShadows(castShadows)
            .receiveShadows(receiveShadows)
            .priority(priority)
            .build(engine, entity)
        val d = Drawable(entity, g.vb, g.ib, mi, g.vertexCount, castShadows, receiveShadows)
        d.ownsBuffers = false
        drawables.add(d)
        return d
    }

    /** Re-uploads the position stream (sparkle particles). */
    fun updatePositions(d: Drawable, positions: FloatArray) {
        d.vb.setBufferAt(engine, L_POSITION, floats(positions))
    }

    /** Draws only the first `count` indices (three.js drawRange, used for the particle ratio). */
    fun setIndexCount(d: Drawable, count: Int) {
        val rm = engine.renderableManager
        rm.setGeometryAt(rm.getInstance(d.entity), 0, RenderableManager.PrimitiveType.TRIANGLES, d.vb, d.ib, 0, count)
    }

    /** Re-uploads only the colour stream (scarf recolour). */
    fun updateColors(d: Drawable, colors: FloatArray) {
        d.vb.setBufferAt(engine, L_COLOR, floats(colors))
    }

    fun setCastShadows(d: Drawable, cast: Boolean) {
        if (d.castShadows == cast) return
        d.castShadows = cast
        val rm = engine.renderableManager
        rm.setCastShadows(rm.getInstance(d.entity), cast)
    }

    fun destroyDrawable(d: Drawable) {
        if (!drawables.remove(d)) return
        if (d.inScene) scene.remove(d.entity)
        engine.renderableManager.destroy(d.entity)
        EntityManager.get().destroy(d.entity)
        if (d.ownsBuffers) {
            engine.destroyVertexBuffer(d.vb)
            engine.destroyIndexBuffer(d.ib)
        }
        if (d.ownsMaterial) engine.destroyMaterialInstance(d.mi)
    }

    private fun upload(d: GeoData, lit: Boolean): Pair<VertexBuffer, IndexBuffer> {
        val n = d.vertexCount
        val quats: ByteBuffer
        val normals = d.normals
        if (lit && normals != null) {
            val so = SurfaceOrientation.Builder().vertexCount(n).normals(floats(normals)).build()
            quats = ByteBuffer.allocateDirect(n * 8).order(ByteOrder.nativeOrder())
            so.getQuatsAsShort(quats)
            so.destroy()
            quats.rewind()
        } else {
            quats = ByteBuffer.allocateDirect(n * 8).order(ByteOrder.nativeOrder())
            val sb = quats.asShortBuffer()
            for (i in 0 until n) {
                sb.put(0); sb.put(0); sb.put(0); sb.put(32767)
            }
        }
        val vb = VertexBuffer.Builder().vertexCount(n).bufferCount(7)
            .attribute(A.POSITION, L_POSITION, T.FLOAT3, 0, 12)
            .attribute(A.TANGENTS, L_TANGENTS, T.SHORT4, 0, 8)
            .normalized(A.TANGENTS)
            .attribute(A.COLOR, L_COLOR, T.FLOAT4, 0, 16)
            .attribute(A.UV0, L_UV0, T.FLOAT2, 0, 8)
            .attribute(A.CUSTOM0, L_CUSTOM0, T.FLOAT4, 0, 16)
            .attribute(A.CUSTOM1, L_CUSTOM1, T.FLOAT4, 0, 16)
            .attribute(A.CUSTOM2, L_CUSTOM2, T.FLOAT4, 0, 16)
            .build(engine)
        vb.setBufferAt(engine, L_POSITION, floats(d.positions))
        vb.setBufferAt(engine, L_TANGENTS, quats)
        vb.setBufferAt(engine, L_COLOR, floats(d.colors))
        vb.setBufferAt(engine, L_UV0, floats(d.uvs))
        vb.setBufferAt(engine, L_CUSTOM0, floats(d.c0))
        vb.setBufferAt(engine, L_CUSTOM1, floats(d.c1))
        vb.setBufferAt(engine, L_CUSTOM2, floats(d.c2))
        val u32 = d.index32
        val ib = IndexBuffer.Builder().indexCount(d.indices.size)
            .bufferType(if (u32) IndexBuffer.Builder.IndexType.UINT else IndexBuffer.Builder.IndexType.USHORT)
            .build(engine)
        if (u32) {
            val b = ByteBuffer.allocateDirect(d.indices.size * 4).order(ByteOrder.nativeOrder())
            b.asIntBuffer().put(d.indices)
            ib.setBuffer(engine, b)
        } else {
            val b = ByteBuffer.allocateDirect(d.indices.size * 2).order(ByteOrder.nativeOrder())
            val sb = b.asShortBuffer()
            for (i in d.indices) sb.put(i.toShort())
            ib.setBuffer(engine, b)
        }
        return vb to ib
    }

    // -----------------------------------------------------------------------
    // Scene sync (bridge.ts sync()): visible drawables in, transforms pushed when changed.

    fun sync(roots: List<Node>) {
        val f = ++frame
        val tm = engine.transformManager
        var drawn = 0
        for (root in roots) {
            root.visitVisible { n ->
                val d = n.drawable as? Drawable ?: return@visitVisible
                d.seen = f
                val w = n.world
                var changed = false
                for (i in 0 until 16) if (d.last[i] != w[i]) { changed = true; break }
                if (changed) {
                    w.copyInto(d.last)
                    tm.setTransform(tm.getInstance(d.entity), w)
                }
                if (!d.inScene) {
                    scene.addEntity(d.entity)
                    d.inScene = true
                }
                drawn++
            }
        }
        for (d in drawables) {
            if (d.seen != f && d.inScene) {
                scene.remove(d.entity)
                d.inScene = false
            }
        }
        drawnCount = drawn
    }

    // -----------------------------------------------------------------------
    // Frame (Bridge.render)

    class Globals {
        var time = 0f
        var shadows = true
        lateinit var preset: StylePreset
        var tier = Tier.HIGH
        var fogNear = 1e6f
        var fogFar = 2e6f
        val inkColor = FloatArray(3)
        val shadowTint = FloatArray(3)
    }

    fun setCamera(world: FloatArray, fovDeg: Float, aspect: Float) {
        Mat4.perspective(fovDeg, aspect, NEAR, FAR, projection)
        world.copyInto(cameraWorld)
        Mat4.invert(world, viewMatrix)
        Mat4.multiply(projection, viewMatrix, viewProj)
        camera.setCustomProjection(DoubleArray(16) { projection[it].toDouble() }, NEAR.toDouble(), FAR.toDouble())
        camera.setModelMatrix(world)
    }

    private val g0 = FloatArray(4)

    /** Returns whether a frame was submitted. */
    fun render(frameTimeNanos: Long, g: Globals): Boolean {
        val sc = swapChain ?: return false
        val post = post ?: return false
        val p = g.preset
        val tier = g.tier
        val postActive = p.usePost && tier != Tier.LOW

        val lm = engine.lightManager
        if (lm.hasComponent(sunEntity)) lm.setShadowCaster(lm.getInstance(sunEntity), g.shadows)

        // Material globals (graphics.ts createStyleController + tier adjustments).
        val wind = if (tier == Tier.LOW) p.windStrength * 0.5f else p.windStrength
        val hatch = if (tier == Tier.LOW) p.hatchStrength * 0.45f else p.hatchStrength
        view.setMaterialGlobal(0, g.time, p.styleAmount, wind, p.grainStrength)
        view.setMaterialGlobal(1, p.rimStrength, p.aoStrength, p.wrapStrength, p.gouacheStrength)
        view.setMaterialGlobal(2, hatch, g.fogNear, g.fogFar, if (tier == Tier.LOW) p.envIntensity * 0.6f else p.envIntensity)
        view.setMaterialGlobal(3, 0f, 0f, 0f, 1f)

        val fm = post["final"]!!.mi
        val bloomOn = postActive && p.bloomStrength > 0.001f
        fm.setParameter("bloomStrength", if (bloomOn) (if (tier == Tier.MEDIUM) p.bloomStrength * 0.78f else p.bloomStrength) else 0f)
        fm.setParameter("exposure", p.exposure)
        fm.setParameter("cameraNear", NEAR)
        fm.setParameter("cameraFar", FAR)
        fm.setParameter("depthMode", depthMode.toFloat())
        fm.setParameter("debug", 0f)
        fm.setParameter("inkStrength", if (postActive) p.inkStrength else 0f)
        fm.setParameter("inkThickness", p.inkThickness)
        fm.setParameter("inkDetailStrength", if (postActive) (if (tier == Tier.HIGH) p.inkDetailStrength else p.inkDetailStrength * 0.6f) else 0f)
        fm.setParameter("inkColor", g.inkColor[0], g.inkColor[1], g.inkColor[2])
        fm.setParameter("tiltStrength", if (postActive) (if (tier == Tier.HIGH) p.tiltShiftStrength else p.tiltShiftStrength * 0.45f) else 0f)
        fm.setParameter("focusY", p.tiltShiftFocusY)
        fm.setParameter("focusBand", p.tiltShiftBand)
        fm.setParameter("vignette", if (postActive) p.vignetteStrength else 0f)
        fm.setParameter("paperGrain", if (postActive) p.paperGrain else 0f)
        fm.setParameter("saturation", if (postActive) p.saturation else 1f)
        fm.setParameter("warmth", if (postActive) p.warmth else 0f)
        fm.setParameter("shadowLift", if (postActive) p.shadowLift else 0f)
        fm.setParameter("shadowTint", g.shadowTint[0], g.shadowTint[1], g.shadowTint[2])
        post["fxaa"]!!.mi.setParameter("enabled", if (postActive) 1f else 0f)
        post["bright"]!!.mi.setParameter("threshold", p.bloomThreshold)

        if (!renderer.beginFrame(sc, frameTimeNanos)) return false
        renderer.render(view)
        if (bloomOn) {
            renderer.render(post["bright"]!!.view)
            renderer.render(post["blurH1"]!!.view)
            renderer.render(post["blurV1"]!!.view)
            renderer.render(post["blurH2"]!!.view)
            renderer.render(post["blurV2"]!!.view)
        }
        renderer.render(post["final"]!!.view)
        renderer.render(post["fxaa"]!!.view)
        renderer.endFrame()
        return true
    }

    fun destroy() {
        for (d in drawables.toList()) destroyDrawable(d)
        uiHelper.detach()
        destroyTargets()
        post?.values?.forEach {
            engine.destroyEntity(it.entity)
            engine.destroyMaterialInstance(it.mi)
            engine.destroyScene(it.scene)
            engine.destroyView(it.view)
        }
        for (t in textures) engine.destroyTexture(t)
        textures.clear()
        engine.destroy()
    }

    // -----------------------------------------------------------------------
    // Buffer helpers

    private fun direct(bytes: ByteArray): ByteBuffer {
        val b = ByteBuffer.allocateDirect(bytes.size).order(ByteOrder.nativeOrder())
        b.put(bytes)
        b.flip()
        return b
    }

    private fun floats(a: FloatArray): ByteBuffer {
        val b = ByteBuffer.allocateDirect(a.size * 4).order(ByteOrder.nativeOrder())
        b.asFloatBuffer().put(a)
        return b
    }

    private fun shorts(a: ShortArray): ByteBuffer {
        val b = ByteBuffer.allocateDirect(a.size * 2).order(ByteOrder.nativeOrder())
        b.asShortBuffer().put(a)
        return b
    }
}

/** CPU mip generation (2x2 box filter on 8-bit RGBA, like the web's canvas downscale). */
object Mips {
    fun downsample(src: ByteArray, w: Int, h: Int, nw: Int, nh: Int): ByteArray {
        val out = ByteArray(nw * nh * 4)
        for (y in 0 until nh) {
            val y0 = minOf(h - 1, y * 2)
            val y1 = minOf(h - 1, y * 2 + 1)
            for (x in 0 until nw) {
                val x0 = minOf(w - 1, x * 2)
                val x1 = minOf(w - 1, x * 2 + 1)
                for (c in 0 until 4) {
                    val s = (src[(y0 * w + x0) * 4 + c].toInt() and 255) +
                        (src[(y0 * w + x1) * 4 + c].toInt() and 255) +
                        (src[(y1 * w + x0) * 4 + c].toInt() and 255) +
                        (src[(y1 * w + x1) * 4 + c].toInt() and 255)
                    out[(y * nw + x) * 4 + c] = ((s + 2) / 4).toByte()
                }
            }
        }
        return out
    }
}

