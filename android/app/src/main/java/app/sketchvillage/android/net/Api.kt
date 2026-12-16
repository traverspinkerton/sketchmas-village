package app.sketchvillage.android.net

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import java.util.concurrent.TimeUnit

open class ApiException(message: String, val status: Int, val code: String? = null, val retryAfterSeconds: Int? = null) : Exception(message) {
    val isResting: Boolean get() = status == 429
}
class AuthException(message: String = "This village is password-protected.") : ApiException(message, 401, "LOCKED")

@Serializable
data class WorldWithToken(val world: WorldInfo, val token: String? = null)

@Serializable
private data class CreationsBody(val creations: List<Creation>)

@Serializable
data class CreationArrival(val creation: Creation, val archivedId: String? = null)

@Serializable
data class ArchivePage(val creations: List<Creation>, val next: String? = null)

@Serializable
private data class LookBody(val subjects: List<Subject>? = null)

@Serializable
private data class LiftBody(val lifted: Lifted? = null)

/** Upload body for POST /creations (net.ts uploadCreation). */
class UploadRequest(
    val image: ByteArray,
    val preview: ByteArray,
    val hint: String,
    val artist: String,
    val holiday: String,
    val x: Float,
    val z: Float,
    val aspect: Float,
    val identity: NewcomerIdentity? = null,
    val rig: Rig? = null,
)

/** HTTP client for the Worker API (worker/index.ts), mirroring src/net.ts. */
class Api(baseUrl: String, private val tokens: (String) -> String?) {
    val base: HttpUrl = baseUrl.toHttpUrl()
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(120, TimeUnit.SECONDS)
        .writeTimeout(60, TimeUnit.SECONDS)
        .pingInterval(25, TimeUnit.SECONDS)
        .build()

    private val lookHttp: OkHttpClient = http.newBuilder()
        .readTimeout(60, TimeUnit.SECONDS)
        .callTimeout(60, TimeUnit.SECONDS)
        .build()

    private val liftHttp: OkHttpClient = http.newBuilder()
        .readTimeout(120, TimeUnit.SECONDS)
        .callTimeout(120, TimeUnit.SECONDS)
        .build()

    private val jsonType = "application/json".toMediaType()

    fun worldUrl(world: String, vararg rest: String): HttpUrl =
        base.newBuilder().addPathSegments("api/worlds").addPathSegment(world).apply { rest.forEach { addPathSegment(it) } }.build()

    fun imageUrl(world: String, id: String, key: String? = tokens(world)): HttpUrl =
        worldUrl(world, "images", "$id.png").newBuilder().apply { if (key != null) addQueryParameter("key", key) }.build()

    fun wsUrl(world: String, key: String?): String {
        val http = worldUrl(world, "ws").newBuilder().apply { if (key != null) addQueryParameter("key", key) }.build().toString()
        return http.replaceFirst(Regex("^http"), "ws")
    }

    /** The share link the web uses for a village. */
    fun shareLink(world: String): String = base.newBuilder().addPathSegment("w").addPathSegment(world).build().toString()

    private fun Request.Builder.auth(world: String, key: String?): Request.Builder {
        val token = key ?: tokens(world)
        if (token != null) header("Authorization", "Bearer $token")
        return this
    }

    private suspend fun call(req: Request, fallback: String, client: OkHttpClient = http): String = withContext(Dispatchers.IO) {
        client.newCall(req).execute().use { res ->
            val body = res.body.string()
            if (!res.isSuccessful) throw readError(res, body, fallback)
            body
        }
    }

    private fun readError(res: Response, body: String, fallback: String): ApiException {
        var msg = fallback
        var code: String? = null
        var retry: Int? = null
        try {
            val o = SvJson.parseToJsonElement(body).jsonObject
            o["error"]?.jsonPrimitive?.contentOrNull?.let { msg = it }
            code = o["code"]?.jsonPrimitive?.contentOrNull
            retry = o["retryAfterSeconds"]?.jsonPrimitive?.intOrNull
        } catch (_: Throwable) {
            // Non-JSON error body; keep fallback message.
        }
        if (res.code == 401) return AuthException(msg)
        return ApiException(msg, res.code, code, retry)
    }

    suspend fun worldInfo(world: String): WorldInfo =
        SvJson.decodeFromString(call(Request.Builder().url(worldUrl(world)).auth(world, null).build(), "Failed to load village"))

    suspend fun createWorld(world: String, name: String, theme: ThemeSettings, password: String?): WorldWithToken {
        val body = buildJsonObject {
            put("name", name)
            put("theme", SvJson.encodeToJsonElement(ThemeSettings.serializer(), theme))
            if (!password.isNullOrEmpty()) put("password", password)
        }
        val req = Request.Builder().url(worldUrl(world)).post(body.toString().toRequestBody(jsonType)).build()
        return SvJson.decodeFromString(call(req, "Could not create village."))
    }

    suspend fun unlock(world: String, password: String): WorldWithToken {
        val body = buildJsonObject { put("password", password) }
        val req = Request.Builder().url(worldUrl(world, "unlock")).post(body.toString().toRequestBody(jsonType)).build()
        return SvJson.decodeFromString(call(req, "Wrong password."))
    }

    suspend fun updateSettings(world: String, body: JsonObject, key: String? = null): WorldWithToken {
        val req = Request.Builder().url(worldUrl(world, "settings")).auth(world, key)
            .patch(body.toString().toRequestBody(jsonType)).build()
        return SvJson.decodeFromString(call(req, "Could not save settings."))
    }

    suspend fun listCreations(world: String, key: String? = null): List<Creation> {
        val req = Request.Builder().url(worldUrl(world, "creations")).auth(world, key).build()
        return SvJson.decodeFromString<CreationsBody>(call(req, "list failed")).creations
    }

    suspend fun archive(world: String, before: String? = null): ArchivePage {
        val url = worldUrl(world, "archive").newBuilder().apply {
            if (before != null) addQueryParameter("before", before)
        }.build()
        val req = Request.Builder().url(url).auth(world, null).build()
        return SvJson.decodeFromString(call(req, "Could not load saved drawings."))
    }

    suspend fun restoreCreation(world: String, id: String): CreationArrival {
        val req = Request.Builder().url(worldUrl(world, "archive", id, "restore")).auth(world, null)
            .post(ByteArray(0).toRequestBody()).build()
        return SvJson.decodeFromString(call(req, "Could not restore drawing."))
    }

    suspend fun uploadCreation(world: String, u: UploadRequest, key: String? = null): CreationArrival {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("image", "drawing.png", u.image.toRequestBody("image/png".toMediaType()))
            .addFormDataPart("preview", "preview.jpg", u.preview.toRequestBody("image/jpeg".toMediaType()))
            .addFormDataPart("hint", u.hint)
            .addFormDataPart("artist", u.artist)
            .addFormDataPart("holiday", u.holiday)
            .addFormDataPart("x", jsNumber(u.x))
            .addFormDataPart("z", jsNumber(u.z))
            .addFormDataPart("aspect", jsNumber(u.aspect))
            .apply {
                if (u.identity != null) {
                    addFormDataPart("identity", SvJson.encodeToString(NewcomerIdentity.serializer(), u.identity))
                }
                if (u.rig != null) {
                    addFormDataPart("rig", SvJson.encodeToString(SafeRigSerializer, u.rig))
                }
            }
            .build()
        val req = Request.Builder().url(worldUrl(world, "creations")).auth(world, key).post(form).build()
        return SvJson.decodeFromString(call(req, "Upload failed"))
    }

    /** Who is in this photo? Empty when there is no drawing; null when the models are unavailable. */
    suspend fun lookAtPhoto(world: String, photo: ByteArray, holiday: String, artist: String, key: String? = null): List<Subject>? {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("photo", "photo.jpg", photo.toRequestBody("image/jpeg".toMediaType()))
            .addFormDataPart("holiday", holiday)
            .addFormDataPart("artist", artist)
            .build()
        val req = Request.Builder().url(worldUrl(world, "look")).auth(world, key).post(form).build()
        return SvJson.decodeFromString<LookBody>(call(req, "The magic fizzled", lookHttp)).subjects
    }

    /** Lifts one subject off the paper. Null when the models are unavailable. */
    suspend fun liftDrawing(world: String, crop: ByteArray, aspect: Float, subject: Subject, key: String? = null): Lifted? {
        val form = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("crop", "crop.jpg", crop.toRequestBody("image/jpeg".toMediaType()))
            .addFormDataPart("aspect", jsNumber(aspect))
            .addFormDataPart("kind", subject.kind)
            .addFormDataPart("look", subject.look)
            .addFormDataPart("hidden", subject.hidden)
            .build()
        val req = Request.Builder().url(worldUrl(world, "lift")).auth(world, key).post(form).build()
        return SvJson.decodeFromString<LiftBody>(call(req, "The magic fizzled", liftHttp)).lifted
    }

    suspend fun deleteCreation(world: String, id: String, key: String? = null, archived: Boolean = false) = withContext(Dispatchers.IO) {
        val url = worldUrl(world, "creations", id).newBuilder().apply {
            if (archived) addQueryParameter("archived", "1")
        }.build()
        val req = Request.Builder().url(url).auth(world, key).delete().build()
        http.newCall(req).execute().use { res ->
            if (!res.isSuccessful && (archived || res.code != 404)) throw readError(res, res.body.string(), "Delete failed")
        }
    }

    suspend fun imageBytes(world: String, id: String): ByteArray = withContext(Dispatchers.IO) {
        http.newCall(Request.Builder().url(imageUrl(world, id)).build()).execute().use { res ->
            if (!res.isSuccessful) throw readError(res, "", "image failed: ${res.code}")
            res.body.bytes()
        }
    }

    companion object {
        /** String(number) as JavaScript prints it (no trailing ".0"). */
        fun jsNumber(v: Float): String {
            if (v == v.toLong().toFloat()) return v.toLong().toString()
            return v.toString()
        }
    }
}
