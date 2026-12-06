package app.sketchvillage.android

import android.content.Context
import app.sketchvillage.android.assets.AssetStore
import app.sketchvillage.android.net.Api
import app.sketchvillage.android.net.Prefs

/** Process-wide singletons: packaged assets, local prefs and the Worker API client. */
class AppDeps(context: Context) {
    val store = AssetStore(context)
    val prefs = Prefs(context)
    val api = Api(BuildConfig.API_BASE) { prefs.token(it) }

    companion object {
        @Volatile private var instance: AppDeps? = null
        fun get(context: Context): AppDeps =
            instance ?: synchronized(this) { instance ?: AppDeps(context.applicationContext).also { instance = it } }
    }
}
