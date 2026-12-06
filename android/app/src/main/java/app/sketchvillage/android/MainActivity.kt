package app.sketchvillage.android

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.runtime.mutableStateOf
import app.sketchvillage.android.net.Village
import app.sketchvillage.android.ui.AppRoot
import app.sketchvillage.android.ui.SvTheme

class MainActivity : ComponentActivity() {
    /** A village code from a link (https://…/w/<code>) or `adb shell am start -d`. */
    private val deepLink = mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge()
        super.onCreate(savedInstanceState)
        deepLink.value = codeFrom(intent)
        val deps = AppDeps.get(this)
        setContent {
            SvTheme { AppRoot(deps, deepLink) }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        codeFrom(intent)?.let { deepLink.value = it }
    }

    private fun codeFrom(intent: Intent?): String? {
        intent?.getStringExtra("village")?.let { return Village.extractVillageCode(it) }
        val data = intent?.data ?: return null
        return Village.extractVillageCode(data.toString())
    }
}
