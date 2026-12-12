package app.sketchvillage.android.net

import android.os.Handler
import android.os.Looper
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener

/**
 * Live connection to the village (net.ts Live): new drawings, deletions,
 * settings and visitors. Reconnects with exponential backoff (0.5 s .. 10 s);
 * close code 4001 means the token is missing or stale. Callbacks run on the
 * main thread.
 */
class Live(
    private val api: Api,
    private val world: String,
    private var key: String?,
    private val onMessage: (ServerMessage) -> Unit,
    private val onAuthError: () -> Unit,
) {
    private val main = Handler(Looper.getMainLooper())
    private var ws: WebSocket? = null
    private var retry = 500L
    private var closed = false
    private val reconnect = Runnable { connect() }
    var connected = false
        private set

    init {
        connect()
    }

    private fun connect() {
        if (closed) return
        val req = Request.Builder().url(api.wsUrl(world, key)).build()
        lateinit var socket: WebSocket
        socket = api.http.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                main.post { if (ws === socket) { retry = 500; connected = true } }
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                val msg = runCatching { SvJson.decodeFromString(ServerMessage.serializer(), text) }.getOrNull() ?: return
                main.post { if (ws === socket && !closed) onMessage(msg) }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                webSocket.close(1000, null)
            }

            override fun onClosed(webSocket: WebSocket, code: Int, reason: String) {
                main.post { dropped(socket, code) }
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                main.post { dropped(socket, response?.code?.let { if (it == 401) 4001 else 1006 } ?: 1006) }
            }
        })
        ws = socket
    }

    private fun dropped(socket: WebSocket, code: Int) {
        if (ws !== socket) return
        ws = null
        connected = false
        if (closed) return
        if (code == 4001) {
            onAuthError()
            return
        }
        main.postDelayed(reconnect, retry)
        retry = minOf(10_000L, retry * 2)
    }

    fun setKey(newKey: String?) {
        key = newKey
        main.removeCallbacks(reconnect)
        retry = 500
        val prev = ws
        ws = null
        prev?.close(1000, "reconnect")
        if (!closed) connect()
    }

    fun close() {
        closed = true
        main.removeCallbacks(reconnect)
        ws?.close(1000, "bye")
        ws = null
        connected = false
    }

    fun gesture(action: String, drawing: String? = null) {
        if (connected) ws?.send(SvJson.encodeToString(GestureMessage.serializer(), GestureMessage(Gesture(action, drawing))))
    }

    fun send(msg: MoveMessage) {
        ws?.send(SvJson.encodeToString(MoveMessage.serializer(), msg))
    }
}
