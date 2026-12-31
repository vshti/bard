package io.github.vshti.bard.books

import io.github.vshti.bard.drive.DriveStream
import io.github.vshti.bard.drive.FakeDrive
import io.github.vshti.bard.drive.Google
import io.github.vshti.bard.drive.Grant
import io.github.vshti.bard.drive.Reply
import io.github.vshti.bard.drive.Request
import io.github.vshti.bard.drive.SCOPES
import io.github.vshti.bard.drive.SignOutMark
import io.github.vshti.bard.drive.Tokens
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

internal const val MB = 1024L * 1024

internal fun md5Of(bytes: ByteArray) =
    MessageDigest.getInstance("MD5").digest(bytes).joinToString("") { "%02x".format(it) }

/** What is in the listener's Drive, by file id, and someone who is signed in to it. */
internal class BookDrive {
    val files = mutableMapOf<String, ByteArray>()
    @Volatile var number = 1
    @Volatile var allowed = "token-1"
    @Volatile var signedIn = true
    private val tokens = Tokens(
        object : Google {
            override suspend fun authorize(adds: Boolean) = if (signedIn) Grant("token-$number", SCOPES, false) else Grant(null, emptySet(), true)
            override suspend fun clear(token: String) { number++ }
        },
        object : SignOutMark { override var signedOut = false; override var adds = false },
    ) { System.currentTimeMillis() }

    fun open(connect: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }) =
        DriveStream(tokens, "https://www.googleapis.com", tokenLimitMs = 2_000, limitMs = 3_000, connect = connect)

    fun put(id: String, size: Int, seed: Int = 1): PartFile {
        val bytes = ByteArray(size) { (it * seed % 251).toByte() }
        files[id] = bytes
        return PartFile(id, size.toLong(), md5Of(bytes), "2026-01-01T00:00:00Z")
    }

    fun serve(answer: (Request) -> Reply = ::whole) = FakeDrive.start(answer)

    fun whole(request: Request): Reply {
        if (request.header("Authorization") != "Bearer $allowed") return Reply(401, "")
        val bytes = files[idOf(request)] ?: return Reply(404, "")
        val from = request.header("Range")!!.removePrefix("bytes=").substringBefore("-").toInt()
        if (from >= bytes.size) return Reply(416, ByteArray(0), headers = listOf("Content-Range: bytes */${bytes.size}"))
        return Reply(
            206, bytes.copyOfRange(from, bytes.size),
            headers = listOf("Content-Range: bytes $from-${bytes.size - 1}/${bytes.size}"),
        )
    }

    fun idOf(request: Request) = request.target.substringAfterLast("/").substringBefore("?")
    fun asked() = FakeDrive.requests.map { idOf(it) to it.header("Range") }
}

/** With the connection lost after [bytes]. */
internal fun Reply.cutAfter(bytes: Int) = Reply(status, body.copyOf(bytes), declared = body.size, headers = headers)
