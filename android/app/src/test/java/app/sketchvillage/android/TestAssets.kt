package app.sketchvillage.android

import java.io.File

/** Locates ../shared/assets from the Gradle test working directory (android/app). */
object TestAssets {
    val sharedAssets: File by lazy {
        var dir: File? = File("").absoluteFile
        while (dir != null) {
            val f = File(dir, "shared/assets")
            if (f.isDirectory && File(dir, "android").isDirectory) return@lazy f
            dir = dir.parentFile
        }
        error("shared/assets not found")
    }

    fun bytes(path: String): ByteArray = File(sharedAssets, path).readBytes()
    fun text(path: String): String = File(sharedAssets, path).readText()
}
