package io.github.vshti.bard.drive

import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.coroutines.cancellation.CancellationException
import kotlinx.coroutines.Job
import kotlinx.coroutines.job
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull

/**
 * Only Google's own screen can help. It is a [FileNotFoundException] because ExoPlayer tries any other
 * [IOException] again, and this one it must not.
 */
class SignInNeeded : FileNotFoundException("sign in again")

/** A byte beyond the end of the file was asked for. */
class OutOfRange : IOException("beyond the end of the file")

/** Drive won't give the file, and asking again hardly helps. */
class DriveRefused(val status: Int) : IOException("Drive answered $status")

/** A length that nothing tells; the same number as Media3's `C.LENGTH_UNSET`. */
const val LENGTH_UNKNOWN = -1L

/** What Drive sends is not what was asked for: the file has another size than before, for one. */
const val OTHER_RANGE = "Drive answered with another range"

private const val TOKEN_LIMIT_MS = 40_000L
/** For connecting and for each wait, as Media3's own. */
private const val LIMIT_MS = 8_000
private const val MOST_REDIRECTS = 5
private val REDIRECTS = setOf(301, 302, 303, 307, 308)

/** An answer to a range that brings the whole file is read up to the byte asked for, when that is near. */
private const val MOST_SKIPPED = 2L * 1024 * 1024

private const val CHUNK = 16 * 1024

private val FILE_ID = Regex("[A-Za-z0-9_-]+")
private val PART_OF = Regex("""bytes (\d{1,18})-(\d{1,18})/(\d{1,18}|\*)""")
private val SIZE_OF = Regex("""bytes \*/(\d{1,18})""")

private fun closed() = IOException("closed")

/** The load was given up, for a seek mostly. */
private class Cancelled : InterruptedIOException("cancelled")

/** Threads that wait for Drive, as [cancellable] says. They end by themselves when there is nothing to do. */
private val waits = Executors.newCachedThreadPool { Thread(it, "drive").apply { isDaemon = true } }

/**
 * [work] waits on [connection], and an interrupt doesn't end a wait on a socket. So it is done on another
 * thread, and an interrupt of this one ends the connection, and with it that wait. Whatever still comes of it
 * is let go: [work] must change nothing that is used afterwards.
 */
private fun <R> cancellable(connection: HttpURLConnection, work: () -> R): R {
    val cancelled = AtomicBoolean()
    val waiting = FutureTask {
        try {
            work()
        } finally {
            // It may have connected only after the other end of this.
            if (cancelled.get()) connection.disconnect()
        }
    }
    waits.execute(waiting)
    try {
        return waiting.get()
    } catch (e: ExecutionException) {
        throw e.cause!!
    } catch (_: InterruptedException) {
        cancelled.set(true)
        waits.execute(connection::disconnect) // not here, as it might wait itself
        Thread.currentThread().interrupt()
        throw Cancelled()
    }
}

/** The text of a network exception can hold the address, and with it a file id: it goes no further. */
private inline fun <R> network(work: () -> R): R = try {
    work()
} catch (e: Cancelled) {
    throw e
} catch (_: IOException) {
    throw IOException("no answer from Drive")
} catch (_: RuntimeException) {
    throw IOException("no answer from Drive")
}

private fun URL.isAt(other: URL) =
    protocol.equals(other.protocol, true) && host.equals(other.host, true) &&
        (if (port < 0) defaultPort else port) == (if (other.port < 0) other.defaultPort else other.port)

/**
 * The bytes of one library file, from the place asked for, for one reader at a time. [open] and [read]
 * block; [close] may come from any thread and ends them, and so does an interrupt. Only `GET`, and the token goes to [base] only.
 * No exception of it names a file or a token.
 */
class DriveStream(
    private val tokens: Tokens,
    private val base: String,
    private val tokenLimitMs: Long = TOKEN_LIMIT_MS,
    private val limitMs: Int = LIMIT_MS,
    /** Only a test gives another: what Android's connections throw, the JDK's cannot be made to. */
    private val connect: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection },
) {
    /** One answer that is being read. [left] is how much it still owes, when it said. */
    private class Answer(private val from: HttpURLConnection, private val input: InputStream, var left: Long?) {
        var gave = false

        /** What came in. ExoPlayer reads a few hundred bytes at a time, and not each is worth a change of threads. */
        private val chunk = ByteArray(CHUNK)
        private var at = 0
        private var filled = 0

        fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (at == filled) {
                val got = cancellable(from) { input.read(chunk) }
                if (got <= 0) return got
                at = 0
                filled = got
            }
            val n = minOf(length, filled - at)
            chunk.copyInto(buffer, offset, at, at + n)
            at += n
            return n
        }
    }

    private var fileId = ""

    /** The byte that the next [read] gives. */
    private var next = 0L

    /** The byte after the last one wanted: what was asked for, and where known to end. */
    private var asked: Long? = null
    private var end: Long? = null

    /**
     * How long the file is, once an answer has said. Kept when the same file is opened again, as ExoPlayer
     * does to seek and to retry: it goes on with what it read of the file before.
     */
    private var size: Long? = null
    private var answer: Answer? = null

    /** A refused token has been replaced, and nothing has been read since. */
    private var refreshed = false

    @Volatile private var closed = true
    @Volatile private var waiting: Job? = null
    @Volatile private var connection: HttpURLConnection? = null

    /** What is known of the file that was opened last. */
    internal fun sizeOf(fileId: String): Long? = size.takeIf { fileId == this.fileId }

    /** The reader has read of this file elsewhere: only one of this size is the same. */
    internal fun expect(fileId: String, size: Long) {
        this.fileId = fileId
        this.size = size
    }

    /**
     * [length] when one is set, though the file may end before it: the reads then say so. Otherwise how
     * many bytes there are from [position], or [LENGTH_UNKNOWN].
     */
    fun open(fileId: String, position: Long, length: Long): Long {
        close()
        if (!FILE_ID.matches(fileId) || position < 0) throw IOException("not a file")
        closed = false
        if (fileId != this.fileId) size = null
        this.fileId = fileId
        next = position
        asked = if (length == LENGTH_UNKNOWN) null else position + length
        end = asked
        refreshed = false
        if (length == 0L) return 0
        ask()
        return if (length != LENGTH_UNKNOWN) length else end?.let { it - next } ?: LENGTH_UNKNOWN
    }

    /** As [InputStream.read]: -1 at the end. */
    fun read(buffer: ByteArray, offset: Int, length: Int): Int {
        while (true) {
            if (closed) throw closed()
            if (length == 0) return 0
            val wanted = end?.let { it - next }
            if (wanted == 0L) return -1
            val from = answer
            if (from == null) {
                ask()
                continue
            }
            val most = minOf(length.toLong(), wanted ?: Long.MAX_VALUE, from.left ?: Long.MAX_VALUE).toInt()
            val got = if (most == 0) -1 else try {
                from.read(buffer, offset, most)
            } catch (e: Cancelled) {
                throw e
            } catch (_: IOException) {
                // Without a length, a broken answer must not pass for the end of the file.
                if (from.left == null) throw if (closed) closed() else IOException("no answer from Drive")
                -1
            }
            if (closed) throw closed()
            if (got >= 0) {
                next += got
                from.left = from.left?.minus(got)
                if (got > 0) {
                    from.gave = true
                    refreshed = false
                }
                return got
            }
            drop()
            // An answer of no stated length ends where the file does.
            if (from.left == null) {
                end = next
                return -1
            }
            // It ended before what is wanted, or nothing says where that is: ask for the rest, unless it
            // brought nothing at all. Past the end of the file that is refused.
            if (!from.gave) throw IOException("cut off")
        }
    }

    fun close() {
        closed = true
        waiting?.cancel()
        drop()
    }

    private fun drop() {
        answer = null
        connection?.disconnect()
        connection = null
    }

    /** Asks for the bytes from [next] on; a refused token is replaced once. */
    private fun ask() {
        var force = false
        while (true) {
            val token = token(force)
            val (answered, sent) = request(token, "bytes=$next-${asked?.minus(1) ?: ""}")
            val status = network { answered.responseCode }
            // A refusal by a host that got no token says nothing about the token.
            if (status != 401 || !sent) return take(answered, status, token)
            drop()
            if (refreshed) throw SignInNeeded()
            refreshed = true
            force = true
        }
    }

    private fun take(answered: HttpURLConnection, status: Int, token: String) {
        when (status) {
            206 -> takePart(answered)
            200 -> takeWhole(answered)
            416 -> {
                val named = SIZE_OF.matchEntire(answered.getHeaderField("Content-Range") ?: "")?.groupValues?.get(1)?.toLong()
                val total = named ?: if (next == 0L) 0 else sizeByTheByteBefore(token)
                sameSize(total)
                drop()
                if (total != next) throw OutOfRange()
                end = next
            }
            404 -> throw FileNotFoundException("no such file").also { drop() }
            // Too slow, or too much at once: later is another matter.
            408, 429 -> throw IOException("Drive answered $status").also { drop() }
            in 400..499 -> throw DriveRefused(status).also { drop() }
            else -> throw IOException("Drive answered $status").also { drop() }
        }
    }

    private fun wrong(): Nothing {
        drop()
        throw IOException(OTHER_RANGE)
    }

    /**
     * Another size than before, or none where one was known, is another file than the one begun with. Its
     * bytes must not follow the old ones, and its end is not their end.
     */
    private fun sameSize(total: Long?) {
        if (size != null && total != size) wrong()
    }

    private fun partOf(answered: HttpURLConnection) =
        PART_OF.matchEntire(answered.getHeaderField("Content-Range") ?: "")?.destructured

    private fun takePart(answered: HttpURLConnection) {
        val (from, to, of) = partOf(answered) ?: wrong()
        val first = from.toLong()
        val last = to.toLong()
        val total = of.toLongOrNull()
        if (first != next || last < first) wrong()
        if (asked?.let { last >= it } == true || total != null && last >= total) wrong()
        sameSize(total)
        size = total
        end = total?.let { minOf(it, asked ?: it) } ?: asked
        answer = Answer(answered, network { answered.inputStream }, last - first + 1)
    }

    private fun takeWhole(answered: HttpURLConnection) {
        val total = answered.contentLengthLong.takeIf { it >= 0 }
        sameSize(total)
        if (total != null && next > total) throw OutOfRange().also { drop() }
        if (next > MOST_SKIPPED) wrong()
        val whole = Answer(answered, network { answered.inputStream }, total?.minus(next))
        val scratch = ByteArray(CHUNK)
        var skipped = 0L
        while (skipped < next) {
            val got = network { whole.read(scratch, 0, minOf(scratch.size.toLong(), next - skipped).toInt()) }
            if (closed) throw closed()
            if (got < 0) throw IOException("cut off").also { drop() }
            skipped += got
        }
        size = total
        end = total?.let { minOf(it, asked ?: it) } ?: asked
        answer = whole
    }

    /**
     * For a refused range that does not say how long the file is. If the byte before is there, the file
     * ends at [next] unless that answer names another size.
     */
    private fun sizeByTheByteBefore(token: String): Long {
        drop()
        val (answered, _) = request(token, "bytes=${next - 1}-${next - 1}")
        val status = network { answered.responseCode }
        if (status == 416) {
            if (size?.let { next <= it } == true) wrong() // it was there before
            throw OutOfRange().also { drop() }
        }
        val part = if (status == 206) partOf(answered) else null
        drop()
        if (part == null) throw IOException("Drive answered $status")
        return part.component3().toLongOrNull() ?: next
    }

    /**
     * Follows redirects itself, to https only. Once a redirect has left [base], no later request of the
     * chain gets the token; the second value says whether the last one did.
     */
    private fun request(token: String, range: String): Pair<HttpURLConnection, Boolean> {
        val own = URL("${base.trimEnd('/')}/drive/v3/files/$fileId?alt=media")
        var url = own
        var trusted = true
        repeat(MOST_REDIRECTS + 1) {
            val opened = network { connect(url) }
            connection = opened
            if (closed) throw closed().also { drop() }
            val status = network {
                opened.instanceFollowRedirects = false
                opened.connectTimeout = limitMs
                opened.readTimeout = limitMs
                opened.useCaches = false
                opened.setRequestProperty("Range", range)
                // Android would ask for gzip otherwise, and count the bytes after unpacking.
                opened.setRequestProperty("Accept-Encoding", "identity")
                if (trusted) opened.setRequestProperty("Authorization", "Bearer $token")
                cancellable(opened) { opened.responseCode }
            }
            if (status !in REDIRECTS) return opened to trusted
            val to = network { URL(url, opened.getHeaderField("Location") ?: throw IOException()) }
            drop()
            if (to.protocol != "https") throw IOException("redirected to plain http")
            trusted = trusted && to.isAt(own)
            url = to
        }
        throw IOException("too many redirects")
    }

    /**
     * Blocks the loader thread, never the main one. Gives up as "try later" after [tokenLimitMs], however
     * long the queue in [Tokens] is; [close] and an interrupt end the wait at once.
     */
    private fun token(force: Boolean): String {
        val result = try {
            runBlocking {
                waiting = coroutineContext.job
                if (closed) throw CancellationException()
                withTimeoutOrNull(tokenLimitMs) { tokens.get(force) }
            }
        } catch (_: InterruptedException) {
            Thread.currentThread().interrupt()
            throw Cancelled()
        } catch (_: CancellationException) {
            throw closed()
        } finally {
            waiting = null
        }
        if (closed) throw closed()
        return when (result) {
            is TokenResult.Ok -> result.token
            TokenResult.NeedsUi -> throw SignInNeeded()
            is TokenResult.Failed, null -> throw IOException("no token yet, try later")
        }
    }
}
