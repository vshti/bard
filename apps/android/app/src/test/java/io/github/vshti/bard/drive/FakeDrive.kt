package io.github.vshti.bard.drive

import java.net.ServerSocket
import java.net.Socket
import java.net.SocketException
import java.net.URL
import java.net.URLConnection
import java.net.URLStreamHandler
import java.util.Collections
import kotlin.concurrent.thread

class Request(
    val host: String,
    val method: String,
    val target: String,
    val headers: List<String>,
    val body: String = "",
) {
    fun header(name: String) = headers.firstOrNull { it.startsWith("$name: ", ignoreCase = true) }?.substringAfter(": ")
}

/**
 * [declared] is the Content-Length sent, so a body can be cut off early; null sends none.
 * The connection stays open for [holdMs] after the body.
 */
class Reply(
    val status: Int,
    val body: ByteArray,
    val declared: Int? = body.size,
    val headers: List<String> = emptyList(),
    /** How long the answer takes to begin. */
    val afterMs: Long = 0,
    val holdMs: Long = 0,
) {
    constructor(status: Int, body: String) : this(status, body.toByteArray())
}

/**
 * A local server that receives what the app sends to https://www.googleapis.com.
 * The redirection lives here, in the test's own URL handler, so the app needs no
 * setting for another address.
 */
object FakeDrive {
    private val server = ServerSocket(0, 50, java.net.InetAddress.getLoopbackAddress())
    val requests: MutableList<Request> = Collections.synchronizedList(mutableListOf<Request>())
    @Volatile var reply: (Request) -> Reply = { Reply(500, "") }

    @Volatile var dropConnections = false

    /** For an app that is told another address than Google's, as the demo app is. */
    val ownAddress get() = "http://127.0.0.1:${server.localPort}"

    init {
        URL.setURLStreamHandlerFactory { protocol -> if (protocol == "https") Redirect else null }
        thread(isDaemon = true) { while (true) server.accept().let { thread(isDaemon = true) { serve(it) } } }
    }

    fun start(answer: (Request) -> Reply) {
        requests.clear()
        reply = answer
    }

    private object Redirect : URLStreamHandler() {
        override fun getDefaultPort() = 443

        override fun openConnection(url: URL): URLConnection =
            URL("http://127.0.0.1:${server.localPort}${url.file}").openConnection()
                .apply { setRequestProperty("X-Real-Host", url.host) }
    }

    private fun java.io.InputStream.line(): String =
        generateSequence { read().takeIf { it >= 0 && it != '\n'.code } }.map { it.toChar() }.joinToString("").trimEnd('\r')

    private fun serve(connection: Socket): Unit = connection.use { socket ->
        if (dropConnections) return
        val input = socket.getInputStream().buffered()
        val (method, target) = input.line().split(" ")
        val headers = generateSequence { input.line().ifEmpty { null } }.toList()
        val host = (headers.firstOrNull { it.startsWith("X-Real-Host") } ?: headers.first { it.startsWith("Host:") })
            .substringAfter(": ")
        val length = headers.firstOrNull { it.startsWith("Content-Length: ", ignoreCase = true) }
        val body = String(input.readNBytes(length?.substringAfter(": ")?.toInt() ?: 0))
        val request = Request(host, method, target, headers, body).also(requests::add)
        val reply = reply(request)
        Thread.sleep(reply.afterMs)
        try {
            socket.getOutputStream().apply {
                val length = reply.declared?.let { "Content-Length: $it\r\n" } ?: ""
                write(("HTTP/1.1 ${reply.status} X\r\n${length}Connection: close\r\n" +
                    reply.headers.joinToString("") { "$it\r\n" } + "\r\n").toByteArray())
                write(reply.body)
                flush()
                Thread.sleep(reply.holdMs)
            }
        } catch (_: SocketException) {
            // the app stopped reading
        }
    }
}
