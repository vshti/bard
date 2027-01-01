package io.github.vshti.bard.watch

import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.InputStream
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.supervisorScope
import kotlinx.coroutines.withContext
import org.json.JSONException
import org.json.JSONObject

/** `Link.mc` in `apps/garmin` has it too. */
const val WATCH_PORT = 27315

private const val PATH = "/v1"
private const val SECRET_HEADER = "bard-watch"
private const val MOST_HEAD = 8_000
private const val MOST_BODY = 2_000
private const val MOST_AT_ONCE = 6
private const val SLOW_MS = 5_000
private const val AGAIN_MS = 5_000L

/** [secret] is who asks. */
class WatchAsk(val secret: String?, val body: JSONObject)

/**
 * Null for anything but a watch's question. A page in a browser on this phone can reach the server too: it can't send the
 * header without asking first, which gets no yes, and it names where it comes from.
 */
internal fun askOf(input: InputStream, port: Int): WatchAsk? {
    val lines = headOf(input)?.split("\r\n") ?: return null
    val headers = lines.drop(1).mapNotNull { line ->
        line.indexOf(':').takeIf { it > 0 }?.let { line.substring(0, it).trim().lowercase() to line.substring(it + 1).trim() }
    }.toMap()
    if (!lines[0].startsWith("POST $PATH HTTP/1.")) return null
    if (headers["host"] !in setOf("127.0.0.1:$port", "localhost:$port") || "origin" in headers) return null
    val length = headers["content-length"]?.toIntOrNull()?.takeIf { it in 0..MOST_BODY } ?: return null
    val body = ByteArray(length)
    var at = 0
    while (at < length) at += input.read(body, at, length - at).also { if (it < 0) return null }
    return try {
        WatchAsk(headers[SECRET_HEADER], JSONObject(String(body)))
    } catch (_: JSONException) {
        null
    }
}

private fun headOf(input: InputStream): String? {
    val head = ByteArrayOutputStream()
    var ends = 0
    while (ends < 4) {
        val c = input.read()
        if (c < 0 || head.size() >= MOST_HEAD) return null
        head.write(c)
        ends = if (c == (if (ends % 2 == 0) '\r'.code else '\n'.code)) ends + 1 else if (c == '\r'.code) 1 else 0
    }
    return head.toString("UTF-8").dropLast(4)
}

/** With its length, as Garmin Connect can't read an answer that comes in pieces without one. */
internal fun httpOf(answer: JSONObject?): ByteArray {
    val body = answer?.toString()?.toByteArray() ?: ByteArray(0)
    val status = if (answer != null) "200 OK" else "403 Forbidden"
    return "HTTP/1.1 $status\r\nContent-Type: application/json\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray() + body
}

/**
 * Answers the watch. Its request is made by Garmin Connect on this same phone, so it listens there only, and nothing on
 * the network can reach it. [answer] is called in [scope], the player's thread.
 */
class WatchServer(private val port: Int, private val scope: CoroutineScope, private val answer: suspend (WatchAsk) -> JSONObject?) {
    private var waits: Job? = null
    private var socket: ServerSocket? = null
    private var talks = 0

    fun open(on: Boolean) {
        if (on == (waits?.isActive == true)) return
        waits?.cancel()
        socket?.close()
        waits = if (on) scope.launch { serve() } else null
    }

    private suspend fun serve(): Unit = supervisorScope {
        while (true) {
            // Known out here, so that it is closed too when this is called off while it opens.
            var door: ServerSocket? = null
            try {
                withContext(Dispatchers.IO) { door = ServerSocket(port, MOST_AT_ONCE, InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))) }
                socket = door
                while (true) {
                    val caller = withContext(Dispatchers.IO) { door!!.accept() }
                    if (talks < MOST_AT_ONCE) launch { talk(caller) } else caller.close()
                }
            } catch (_: IOException) {
                // Closed, or another app has the port.
            } finally {
                door?.close()
            }
            delay(AGAIN_MS)
        }
    }

    private suspend fun talk(caller: Socket) {
        talks++
        try {
            caller.use {
                val ask = withContext(Dispatchers.IO) {
                    caller.soTimeout = SLOW_MS
                    askOf(caller.getInputStream(), port)
                }
                val said = httpOf(ask?.let { answer(it) })
                withContext(Dispatchers.IO) { caller.getOutputStream().run { write(said); flush() } }
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: IOException) {
            // It went away. The watch asks again.
        } finally {
            talks--
        }
    }
}
