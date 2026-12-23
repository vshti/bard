package io.github.vshti.bard.drive

import java.net.ServerSocket
import java.net.SocketException
import java.net.URL
import java.net.URLConnection
import java.net.URLStreamHandler
import java.util.Collections
import kotlin.concurrent.thread

class Request(val host: String, val method: String, val target: String, val headers: List<String>) {
    fun header(name: String) = headers.firstOrNull { it.startsWith("$name: ", ignoreCase = true) }?.substringAfter(": ")
}

/** [declared] is the Content-Length sent, so a body can be cut off early. */
class Reply(val status: Int, val body: ByteArray, val declared: Int = body.size) {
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

    init {
        URL.setURLStreamHandlerFactory { protocol -> if (protocol == "https") Redirect else null }
        thread(isDaemon = true) { while (true) serve() }
    }

    fun start(answer: (Request) -> Reply) {
        requests.clear()
        reply = answer
    }

    private object Redirect : URLStreamHandler() {
        override fun openConnection(url: URL): URLConnection =
            URL("http://127.0.0.1:${server.localPort}${url.file}").openConnection()
                .apply { setRequestProperty("X-Real-Host", url.host) }
    }

    private fun serve(): Unit = server.accept().use { socket ->
        if (dropConnections) return
        val input = socket.getInputStream().bufferedReader()
        val (method, target) = input.readLine().split(" ")
        val headers = generateSequence { input.readLine()?.ifEmpty { null } }.toList()
        val host = headers.first { it.startsWith("X-Real-Host") }.substringAfter(": ")
        val request = Request(host, method, target, headers).also(requests::add)
        val reply = reply(request)
        try {
            socket.getOutputStream().apply {
                write("HTTP/1.1 ${reply.status} X\r\nContent-Length: ${reply.declared}\r\nConnection: close\r\n\r\n".toByteArray())
                write(reply.body)
                flush()
            }
        } catch (_: SocketException) {
            // the app stopped reading
        }
    }
}
