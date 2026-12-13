package app.sketchvillage.android

import app.sketchvillage.android.net.Api
import app.sketchvillage.android.net.ApiException
import app.sketchvillage.android.net.UploadRequest
import com.sun.net.httpserver.HttpServer
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList

class ArchiveApiTest {
    @Test
    fun archiveRequestsAndStateConflicts() = runBlocking {
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val calls = CopyOnWriteArrayList<String>()
        val drawing = """{"id":"sun","name":"Sun","kind":"star"}"""
        server.createContext("/api/worlds/village/") { request ->
            request.use {
                val target = "${it.requestMethod} ${it.requestURI.toASCIIString().substringAfter("/village/")}"
                calls.add(target)
                val body = it.requestBody.readBytes()
                val (status, result) = when {
                    it.requestHeaders.getFirst("Authorization") != "Bearer owner-test" -> 401 to "{}"
                    target == "GET archive" -> 200 to """{"creations":[$drawing],"next":"24"}"""
                    target == "GET archive?before=24" -> 200 to """{"creations":[],"next":null}"""
                    target == "POST archive/sun/restore" && body.isEmpty() ->
                        200 to """{"creation":$drawing,"archivedId":"moon"}"""
                    target == "POST creations" -> 201 to """{"creation":$drawing,"archivedId":"comet","ai":"vision"}"""
                    target == "DELETE creations/moon?archived=1" || target == "DELETE creations/sun" -> 200 to "{}"
                    target == "DELETE creations/sun?archived=1" -> 409 to """{"error":"Now active."}"""
                    else -> 400 to "{}"
                }
                val bytes = result.toByteArray()
                it.sendResponseHeaders(status, bytes.size.toLong())
                it.responseBody.write(bytes)
            }
        }
        server.start()
        val api = Api("http://127.0.0.1:${server.address.port}") { "owner-test" }
        try {
            val first = api.archive("village")
            assertEquals("sun", first.creations.single().id)
            assertEquals("24", first.next)
            assertNull(api.archive("village", first.next).next)
            val restored = api.restoreCreation("village", "sun")
            assertEquals("moon", restored.archivedId)
            assertEquals("sun", restored.creation.id)
            val upload = UploadRequest(byteArrayOf(1), byteArrayOf(2), "", "", "summer", 0f, 0f, 1f)
            assertEquals("comet", api.uploadCreation("village", upload).archivedId)
            api.deleteCreation("village", "moon", archived = true)
            val failure = runCatching { api.deleteCreation("village", "sun", archived = true) }.exceptionOrNull()
            assertEquals(409, (failure as ApiException).status)
            assertEquals("DELETE creations/sun?archived=1", calls.last())
            api.deleteCreation("village", "sun")
            assertEquals("DELETE creations/sun", calls.last())
        } finally {
            api.http.connectionPool.evictAll()
            server.stop(0)
        }
    }
}
