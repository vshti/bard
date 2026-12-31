package io.github.vshti.bard.along

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.io.Reader
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.channels.ReceiveChannel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeout

/** A line longer than this is none of Bard's. */
private const val MOST_CHARS = 4_000

/** The way to another device: a Bluetooth socket, or what a test puts in its place. [close] ends every wait on it. */
interface Wire {
    val input: InputStream
    val output: OutputStream
    fun close()
}

/** Work that waits on its thread, and that only [stop] can end. */
internal suspend fun <T> waiting(stop: () -> Unit, work: () -> T): T = suspendCancellableCoroutine { all ->
    all.invokeOnCancellation { stop() }
    Dispatchers.IO.asExecutor().execute {
        try {
            val done = work()
            if (all.isActive) all.resume(done) else stop()
        } catch (e: Throwable) {
            if (all.isActive) all.resumeWithException(e)
        }
    }
}

/**
 * Says each of [out] as a line, and gives each line of the other side to [hear], until either side is gone. It then
 * throws: what ended it, or a timeout when nothing was heard for [silentMs]. The wire is closed after it in any case.
 */
internal suspend fun converse(wire: Wire, out: ReceiveChannel<String>, silentMs: Long, hear: suspend (String) -> Unit): Unit = try {
    coroutineScope {
        launch {
            for (line in out) {
                waiting(wire::close) {
                    wire.output.write("$line\n".toByteArray())
                    wire.output.flush()
                }
            }
        }
        val from = wire.input.bufferedReader()
        while (true) hear(withTimeout(silentMs) { waiting(wire::close) { from.line() } })
    }
} finally {
    wire.close()
}

private fun Reader.line(): String {
    val line = StringBuilder()
    while (true) {
        when (val c = read()) {
            -1 -> throw IOException("the other side is gone")
            '\n'.code -> return line.toString()
            else -> if (line.length < MOST_CHARS) line.append(c.toChar()) else throw IOException("too long a line")
        }
    }
}
