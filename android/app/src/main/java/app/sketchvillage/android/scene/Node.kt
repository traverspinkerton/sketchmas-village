package app.sketchvillage.android.scene

import app.sketchvillage.android.math.Mat4
import app.sketchvillage.android.math.Quat

/**
 * A tiny three.js-style scene graph node: position / rotation (Euler XYZ or
 * quaternion) / scale, children, visibility and an optional drawable. The
 * renderer reads `world` matrices after `updateWorld()`.
 */
class Node(var name: String = "") {
    val position = floatArrayOf(0f, 0f, 0f)
    /** Euler XYZ (radians); used when `useEuler` is true. */
    val rotation = floatArrayOf(0f, 0f, 0f)
    /** Quaternion (x, y, z, w); used when `useEuler` is false. */
    val quaternion = floatArrayOf(0f, 0f, 0f, 1f)
    var useEuler = true
    /** When false, `local` is written directly (e.g. from a bone matrix) and not recomposed from TRS. */
    var matrixAutoUpdate = true
    val scale = floatArrayOf(1f, 1f, 1f)
    var visible = true

    val local = Mat4.identity()
    val world = Mat4.identity()

    var parent: Node? = null
        private set
    val children = ArrayList<Node>(2)

    /** Whatever the renderer attaches (a Filament renderable). */
    var drawable: Any? = null

    /** Free-form tag (e.g. creation id for tap picking). */
    var tag: Any? = null

    fun add(vararg nodes: Node): Node {
        for (n in nodes) {
            n.parent?.children?.remove(n)
            n.parent = this
            children.add(n)
        }
        return this
    }

    fun remove(n: Node) {
        if (children.remove(n)) n.parent = null
    }

    fun setPosition(x: Float, y: Float, z: Float) {
        position[0] = x; position[1] = y; position[2] = z
    }

    fun setRotation(x: Float, y: Float, z: Float) {
        useEuler = true
        rotation[0] = x; rotation[1] = y; rotation[2] = z
    }

    fun setScale(x: Float, y: Float = x, z: Float = x) {
        scale[0] = x; scale[1] = y; scale[2] = z
    }

    /** Initialises TRS from a column-major matrix (like three.js loaders do). */
    fun setMatrix(m: FloatArray) {
        Mat4.decompose(m, position, quaternion, scale)
        Quat.toEulerXYZ(quaternion, rotation)
        useEuler = true
    }

    private val q = FloatArray(4)

    fun updateLocal() {
        if (useEuler) Quat.fromEulerXYZ(rotation[0], rotation[1], rotation[2], q) else quaternion.copyInto(q)
        Mat4.compose(position[0], position[1], position[2], q[0], q[1], q[2], q[3], scale[0], scale[1], scale[2], local)
    }

    /** Recomputes local + world matrices for this subtree. */
    fun updateWorld(parentWorld: FloatArray?) {
        if (matrixAutoUpdate) updateLocal()
        if (parentWorld == null) local.copyInto(world) else Mat4.multiply(parentWorld, local, world)
        for (i in children.indices) children[i].updateWorld(world)
    }

    /** Depth-first visit of visible nodes (an invisible node hides its subtree, like three.js). */
    fun visitVisible(fn: (Node) -> Unit) {
        if (!visible) return
        fn(this)
        for (i in children.indices) children[i].visitVisible(fn)
    }

    fun visitAll(fn: (Node) -> Unit) {
        fn(this)
        for (i in children.indices) children[i].visitAll(fn)
    }

    fun find(name: String): Node? {
        if (this.name == name) return this
        for (c in children) c.find(name)?.let { return it }
        return null
    }
}
