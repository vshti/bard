package io.github.vshti.bard.drive

import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.io.InterruptedIOException
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread
import kotlin.system.measureTimeMillis
import kotlinx.coroutines.awaitCancellation
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private const val GOOGLE = "https://www.googleapis.com"
private const val ID = "secret-file-id"
private val CONTENT = ByteArray(1000) { (it % 251).toByte() }

private class OneGoogle : Google {
    @Volatile var number = 1
    @Volatile var clears = 0
    @Volatile var grant: () -> Grant = { Grant("token-$number", SCOPES, false) }
    @Volatile var hangs = false

    override suspend fun authorize(adds: Boolean): Grant = if (hangs) awaitCancellation() else grant()

    override suspend fun clear(token: String) {
        clears++
        number++
    }
}

/** What Drive sends for [request]'s range of [content]. */
private fun ranged(request: Request, content: ByteArray = CONTENT, total: String? = null): Reply {
    val (from, to) = request.header("Range")!!.removePrefix("bytes=").split("-")
    val start = from.toInt()
    if (start >= content.size) {
        return Reply(416, ByteArray(0), headers = listOf("Content-Range: bytes */${content.size}"))
    }
    val end = minOf(to.toIntOrNull() ?: Int.MAX_VALUE, content.size - 1)
    return Reply(
        206, content.copyOfRange(start, end + 1),
        headers = listOf("Content-Range: bytes $start-$end/${total ?: content.size}"),
    )
}

/** The answer Drive meant to give, with the connection lost after [bytes] of it. */
private fun Reply.cutAfter(bytes: Int) = Reply(status, body.copyOf(bytes), declared = body.size, headers = headers)

private fun redirect(to: String, status: Int = 302) = Reply(status, ByteArray(0), headers = listOf("Location: $to"))

private val Request.auth get() = header("Authorization")

class DriveStreamTest {
    private val google = OneGoogle()
    private var signedOutMark = false
    private var clock = 0L
    private val tokens = Tokens(
        google,
        object : SignOutMark {
            override var adds = false
            override var signedOut
                get() = signedOutMark
                set(value) { signedOutMark = value }
        },
    ) { clock }

    private fun source(base: String = GOOGLE, tokenLimitMs: Long = 2_000) =
        DriveStream(tokens, base, tokenLimitMs, limitMs = 3_000)

    /** As ExoPlayer reads: until the end, or [most] bytes. */
    private fun DriveStream.take(most: Int = Int.MAX_VALUE, chunk: Int = 64): ByteArray {
        val got = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(chunk)
        while (got.size() < most) {
            val n = read(buffer, 0, minOf(chunk, most - got.size()))
            if (n < 0) break
            assertTrue("a read that brings nothing", n > 0)
            got.write(buffer, 0, n)
        }
        return got.toByteArray()
    }

    private fun serve(answer: (Request) -> Reply = { ranged(it) }) = FakeDrive.start(answer)

    private fun ranges() = FakeDrive.requests.map { it.header("Range") }

    private fun from(position: Int) = CONTENT.copyOfRange(position, CONTENT.size)

    private fun assertSafe(e: Throwable) {
        val said = e.toString() + generateSequence(e.cause) { it.cause }.joinToString()
        for (secret in listOf(ID, "token-", "googleapis", "127.0.0.1")) assertTrue(said, secret !in said)
    }

    // ------------------------------------------------------------ ranges

    @Test fun startsAtTheByteAskedForAndSendsTheTokenToGoogle() {
        serve()
        val source = source()
        assertEquals(900, source.open(ID, 100, -1))
        assertArrayEquals(from(100), source.take())
        val request = FakeDrive.requests.single()
        assertEquals("GET", request.method)
        assertEquals("www.googleapis.com", request.host)
        assertEquals("/drive/v3/files/$ID?alt=media", request.target)
        assertEquals("bytes=100-", request.header("Range"))
        assertEquals("Bearer token-1", request.auth)
        assertEquals("identity", request.header("Accept-Encoding"))
    }

    @Test fun readsNoMoreThanTheLengthAskedFor() {
        serve()
        val source = source()
        assertEquals(50, source.open(ID, 100, 50))
        assertArrayEquals(CONTENT.copyOfRange(100, 150), source.take())
        assertEquals("bytes=100-149", ranges().single())
    }

    /** Media3 wants a set length back as it was; the reads then end where the file does. */
    @Test fun aLengthBeyondTheEndIsGivenBackAndTheReadsEndWithTheFile() {
        serve()
        val source = source()
        assertEquals(500, source.open(ID, 990, 500))
        assertArrayEquals(from(990), source.take())
    }

    @Test fun seeksBackOnTheSameSource() {
        serve()
        val source = source()
        source.open(ID, 800, -1)
        assertArrayEquals(CONTENT.copyOfRange(800, 820), source.take(20))
        source.close()
        assertEquals(997, source.open(ID, 3, -1))
        assertArrayEquals(from(3), source.take())
    }

    @Test fun anEmptyReadOrLengthTakesNothing() {
        serve()
        val source = source()
        source.open(ID, 0, -1)
        assertEquals(0, source.read(ByteArray(4), 0, 0))
        assertArrayEquals(CONTENT, source.take())
        assertEquals(0, source.read(ByteArray(4), 0, 0))
        source.close()
        assertEquals(0, source.open(ID, 5, 0))
        assertEquals(-1, source.read(ByteArray(4), 0, 4))
        assertEquals(1, FakeDrive.requests.size)
    }

    @Test fun readsToTheEndWhenTheLengthIsUnknown() {
        serve { Reply(200, CONTENT, declared = null) }
        val source = source()
        assertEquals(-1, source.open(ID, 0, -1))
        assertArrayEquals(CONTENT, source.take())
    }

    @Test fun takesARangeOfAFileOfUnknownSize() {
        serve { ranged(it, total = "*") }
        val source = source()
        assertEquals(-1, source.open(ID, 10, -1))
        assertArrayEquals(from(10), source.take())
    }

    @Test fun aSetLengthComesBackFromARangeThatWasIgnoredAndAtTheEnd() {
        serve { Reply(200, CONTENT) }
        assertEquals(50, source().open(ID, 990, 50))
        serve()
        val source = source()
        assertEquals(50, source.open(ID, 1000, 50))
        assertEquals(-1, source.read(ByteArray(4), 0, 4))
    }

    // ------------------------------------------------------------ an unknown size

    /** A file of unknown size, sent 400 bytes at a time; [past] answers for what is beyond it. */
    private fun inPieces(past: Reply): (Request) -> Reply = { request ->
        val (from, to) = request.header("Range")!!.removePrefix("bytes=").split("-")
        val start = from.toInt()
        val end = minOf(start + 399, to.toIntOrNull() ?: Int.MAX_VALUE, CONTENT.size - 1)
        if (start >= CONTENT.size) past
        else Reply(206, CONTENT.copyOfRange(start, end + 1), headers = listOf("Content-Range: bytes $start-$end/*"))
    }

    @Test fun aShortAnswerOfUnknownSizeIsNotTakenForTheWholeFile() {
        serve(inPieces(Reply(416, ByteArray(0), headers = listOf("Content-Range: bytes */1000"))))
        val source = source()
        assertEquals(-1, source.open(ID, 0, -1))
        assertArrayEquals(CONTENT, source.take())
        assertEquals(listOf("bytes=0-", "bytes=400-", "bytes=800-", "bytes=1000-"), ranges())
    }

    @Test fun aRefusalThatNamesNoSizeEndsAFileOfUnknownSize() {
        serve(inPieces(Reply(416, "")))
        val source = source()
        source.open(ID, 0, -1)
        assertArrayEquals(CONTENT, source.take())
        assertEquals("bytes=999-999", ranges().last())
        assertEquals(1500, source.open(ID, 0, 1500))
        assertArrayEquals(CONTENT, source.take())
    }

    // ------------------------------------------------------------ a file that changed

    /** The first answer is cut at byte 400 of 1000; [then] is all that comes after it. */
    private fun changedAfter400(then: Reply): DriveStream {
        serve { if (FakeDrive.requests.size == 1) ranged(it).cutAfter(400) else then }
        return source().also { it.open(ID, 0, -1) }
    }

    /** No end, no sign-in error and no byte of the other file; and the same again when ExoPlayer retries. */
    private fun assertNoticed(then: Reply) {
        val source = changedAfter400(then)
        assertArrayEquals(CONTENT.copyOf(400), source.take(400))
        val e = assertThrows(IOException::class.java) { source.read(ByteArray(64), 0, 64) }
        assertTrue("$e", e !is FileNotFoundException && e !is OutOfRange)
        assertSafe(e)
        source.close()
        assertThrows(IOException::class.java) { source.open(ID, 400, -1) }
    }

    private val other = ByteArray(600) { 7 }

    @Test fun aWholeAnswerOfAnotherSizeIsNoticed() = assertNoticed(Reply(200, other))

    @Test fun aWholeAnswerShorterThanThePlaceIsNoticed() = assertNoticed(Reply(200, ByteArray(300)))

    @Test fun aWholeAnswerOfNoKnownSizeIsNoticed() = assertNoticed(Reply(200, other, declared = null))

    @Test fun aRefusalWithASmallerSizeIsNotTheEnd() =
        assertNoticed(Reply(416, ByteArray(0), headers = listOf("Content-Range: bytes */400")))

    @Test fun aRefusalWithoutASizeIsNotTheEndOfAFileOfKnownSize() = assertNoticed(Reply(416, ""))

    @Test fun aRangeOfAnotherSizeIsNoticed() =
        assertNoticed(Reply(206, other.copyOfRange(400, 600), headers = listOf("Content-Range: bytes 400-599/600")))

    /** A seek or ExoPlayer's retry opens the same source again, with what it read of the old file at hand. */
    @Test fun aChangeBetweenTwoOpensIsNoticed() {
        serve()
        val source = source()
        source.open(ID, 0, -1)
        source.take(10)
        source.close()
        serve { ranged(it, other) }
        assertThrows(IOException::class.java) { source.open(ID, 200, -1) }
        source.close()
        assertEquals(400, source.open("another-file", 200, -1))
    }

    // ------------------------------------------------------------ cut off

    @Test fun goesOnAtTheSameByteWhenAnAnswerEndsEarly() {
        serve { if (FakeDrive.requests.size == 1) ranged(it).cutAfter(400) else ranged(it) }
        val source = source()
        assertEquals(1000, source.open(ID, 0, -1))
        assertArrayEquals(CONTENT, source.take())
        assertEquals(listOf("bytes=0-", "bytes=400-"), ranges())
    }

    @Test fun asksForTheRestWhenDriveSendsAShorterRange() {
        serve {
            val start = it.header("Range")!!.removePrefix("bytes=").substringBefore('-').toInt()
            val end = minOf(start + 299, CONTENT.size - 1)
            Reply(206, CONTENT.copyOfRange(start, end + 1), headers = listOf("Content-Range: bytes $start-$end/1000"))
        }
        val source = source()
        assertEquals(1000, source.open(ID, 0, -1))
        assertArrayEquals(CONTENT, source.take())
        assertEquals(4, FakeDrive.requests.size)
    }

    @Test fun givesUpWhenNothingMoreComes() {
        serve { if (FakeDrive.requests.size == 1) ranged(it).cutAfter(400) else ranged(it).cutAfter(0) }
        val source = source()
        source.open(ID, 0, -1)
        val e = assertThrows(IOException::class.java) { source.take() }
        assertTrue(e !is FileNotFoundException)
        assertEquals(2, FakeDrive.requests.size)
        assertSafe(e)
    }

    // ------------------------------------------------------------ 401

    @Test fun aRefusedTokenAtTheStartIsReplacedOnce() {
        serve { if (it.auth == "Bearer token-1") Reply(401, "") else ranged(it) }
        val source = source()
        source.open(ID, 7, -1)
        assertArrayEquals(from(7), source.take())
        assertEquals(listOf("bytes=7-", "bytes=7-"), ranges())
        assertEquals(1, google.clears)
    }

    @Test fun aRefusedTokenInTheMiddleIsReplacedAndTheSameByteAskedFor() {
        serve {
            when (FakeDrive.requests.size) {
                1 -> ranged(it).cutAfter(400)
                2 -> Reply(401, "")
                else -> ranged(it)
            }
        }
        val source = source()
        source.open(ID, 0, -1)
        assertArrayEquals(CONTENT, source.take())
        assertEquals(listOf("bytes=0-", "bytes=400-", "bytes=400-"), ranges())
        assertEquals("Bearer token-2", FakeDrive.requests.last().auth)
        assertEquals(1, google.clears)
    }

    @Test fun aLaterRefusalAfterReadingOnIsReplacedAgain() {
        serve {
            when (FakeDrive.requests.size) {
                1, 3 -> ranged(it).cutAfter(100).also { clock += 3_600_000 }
                2, 4 -> Reply(401, "")
                else -> ranged(it)
            }
        }
        val source = source()
        source.open(ID, 0, -1)
        assertArrayEquals(CONTENT, source.take())
        assertEquals(2, google.clears)
    }

    @Test fun aSecondRefusalIsASignInErrorAndNoLoop() {
        serve { Reply(401, "") }
        val e = assertThrows(SignInNeeded::class.java) { source().open(ID, 0, -1) }
        assertEquals(2, FakeDrive.requests.size)
        assertSafe(e)
    }

    @Test fun aSecondRefusalWithoutProgressIsASignInErrorInTheMiddleToo() {
        serve { if (FakeDrive.requests.size == 1) ranged(it).cutAfter(400) else Reply(401, "") }
        val source = source()
        source.open(ID, 0, -1)
        assertThrows(SignInNeeded::class.java) { source.take() }
        assertEquals(3, FakeDrive.requests.size)
    }

    @Test fun twoSourcesRefusedAtOnceRefreshOnce() {
        serve { if (it.auth == "Bearer token-1") Reply(401, "").also { Thread.sleep(200) } else ranged(it) }
        val got = List(2) { AtomicReference<ByteArray>() }
        got.map { into -> thread { source().run { open(ID, 0, -1); into.set(take()) } } }.forEach { it.join(10_000) }
        got.forEach { assertArrayEquals(CONTENT, it.get()) }
        assertEquals(1, google.clears)
    }

    // ------------------------------------------------------------ redirects

    @Test fun onlyGooglesOwnAddressGetsTheAuthorization() {
        val hosts = listOf(
            "https://www.googleapis.com.evil.test/x" to false,
            "https://www.googleapis.com@evil.test/x" to false,
            "https://www.googleapis.com:8443/x" to false,
            "https://www.googleapis.com./x" to false,
            "//evil.test/x" to false,
            "//www.googleapis.com.evil.test/x" to false,
            "https://evil.test/www.googleapis.com" to false,
            "HTTPS://WWW.GOOGLEAPIS.COM/x" to true,
            "https://www.googleapis.com:443/x" to true,
            "https://someone@www.googleapis.com/x" to true,
        )
        for ((to, trusted) in hosts) {
            serve { if (FakeDrive.requests.size == 1) redirect(to) else ranged(it) }
            source().open(ID, 0, -1)
            assertEquals(to, if (trusted) "Bearer token-1" else null, FakeDrive.requests[1].auth)
        }
        serve { redirect("http://www.googleapis.com/x") }
        assertThrows(IOException::class.java) { source().open(ID, 0, -1) }
        assertEquals(1, FakeDrive.requests.size)
    }

    @Test fun aRedirectToAnotherHostGetsNoAuthorization() {
        serve { if (it.host == "www.googleapis.com") redirect("https://files.example/elsewhere") else ranged(it) }
        val source = source()
        source.open(ID, 5, -1)
        assertArrayEquals(from(5), source.take())
        val (first, second) = FakeDrive.requests
        assertEquals("Bearer token-1", first.auth)
        assertEquals("files.example", second.host)
        assertNull(second.auth)
        assertEquals("bytes=5-", second.header("Range"))
    }

    @Test fun aRedirectWithinGoogleKeepsIt() {
        serve { if ("again" !in it.target) redirect("/again", 307) else ranged(it) }
        source().open(ID, 0, -1)
        assertEquals("Bearer token-1", FakeDrive.requests.last().auth)
    }

    @Test fun aChainThatComesBackToGoogleGetsNoAuthorization() {
        serve {
            when (FakeDrive.requests.size) {
                1 -> redirect("https://files.example/one")
                2 -> redirect("$GOOGLE/back")
                3 -> redirect("/further")
                else -> ranged(it)
            }
        }
        val source = source()
        source.open(ID, 0, -1)
        assertArrayEquals(CONTENT, source.take())
        assertEquals(listOf("Bearer token-1", null, null, null), FakeDrive.requests.map { it.auth })
    }

    @Test fun followsFiveRedirectsAndNotSix() {
        serve { if (FakeDrive.requests.size <= 5) redirect("/r${FakeDrive.requests.size}") else ranged(it) }
        assertEquals(1000, source().open(ID, 0, -1))
        serve { redirect("/r${FakeDrive.requests.size}") }
        val e = assertThrows(IOException::class.java) { source().open(ID, 0, -1) }
        assertEquals(6, FakeDrive.requests.size)
        assertSafe(e)
    }

    @Test fun followsNoRedirectToPlainHttp() {
        serve { redirect("${FakeDrive.ownAddress}/plain") }
        val e = assertThrows(IOException::class.java) { source().open(ID, 0, -1) }
        assertEquals(1, FakeDrive.requests.size)
        assertSafe(e)
    }

    /** The demo app: its own address gets the token, and nothing else does, Google included. */
    @Test fun anotherBaseSendsTheTokenToItselfOnly() {
        serve { if (it.host != "www.googleapis.com") redirect("$GOOGLE/x") else ranged(it) }
        source(FakeDrive.ownAddress).open(ID, 0, -1)
        val (own, google) = FakeDrive.requests
        assertEquals("Bearer token-1", own.auth)
        assertEquals("/drive/v3/files/$ID?alt=media", own.target)
        assertNull(google.auth)
    }

    // ------------------------------------------------------------ 416, 200 and wrong ranges

    @Test fun theEndOfTheFileIsNotAnError() {
        serve()
        val source = source()
        assertEquals(0, source.open(ID, 1000, -1))
        assertEquals(-1, source.read(ByteArray(4), 0, 4))
    }

    @Test fun beyondTheEndIsAnError() {
        serve()
        assertThrows(OutOfRange::class.java) { source().open(ID, 1001, -1) }
    }

    @Test fun aRefusedRangeThatNamesNoSizeIsCheckedAgainstTheByteBefore() {
        serve { if (ranged(it).status == 416) Reply(416, "") else ranged(it) }
        assertEquals(0, source().open(ID, 1000, -1))
        assertEquals(listOf("bytes=1000-", "bytes=999-999"), ranges())
        assertThrows(OutOfRange::class.java) { source().open(ID, 1001, -1) }
    }

    @Test fun aRefusalWithoutASizeAtTheKnownEndIsTheEnd() {
        serve { if (ranged(it).status == 416) Reply(416, "") else ranged(it) }
        val source = source()
        source.open(ID, 0, -1)
        source.take(10)
        assertEquals(0, source.open(ID, 1000, -1))
        assertEquals("bytes=999-999", ranges().last())
        assertThrows(OutOfRange::class.java) { source.open(ID, 1001, -1) }
        // Longer by now: the byte before is there, but of another file.
        serve { if (it.header("Range") == "bytes=1000-") Reply(416, "") else ranged(it, ByteArray(1200)) }
        val e = assertThrows(IOException::class.java) { source.open(ID, 1000, -1) }
        assertTrue("$e", e !is OutOfRange)
    }

    @Test fun skipsToTheByteWhenTheRangeIsIgnored() {
        serve { Reply(200, CONTENT) }
        val source = source()
        assertEquals(700, source.open(ID, 300, -1))
        assertArrayEquals(from(300), source.take())
        assertEquals(20, source.open(ID, 300, 20))
        assertArrayEquals(CONTENT.copyOfRange(300, 320), source.take())
        assertEquals(0, source.open(ID, 1000, -1))
        assertThrows(OutOfRange::class.java) { source.open(ID, 1001, -1) }
    }

    @Test fun doesNotSkipFar() {
        serve { Reply(200, ByteArray(3_000_000)) }
        assertThrows(IOException::class.java) { source().open(ID, 2_500_000, -1) }
    }

    @Test fun playsNothingFromTheWrongPlace() {
        for (range in listOf("bytes 0-999/1000", "bytes 101-999/1000", "bytes 100-1000/1000", "bytes 100-99/1000", "items 100-999/1000", null)) {
            serve { Reply(206, from(100), headers = listOfNotNull(range?.let { r -> "Content-Range: $r" })) }
            val e = assertThrows(range, IOException::class.java) { source().open(ID, 100, -1) }
            assertSafe(e)
        }
        serve { Reply(206, from(100), headers = listOf("Content-Range: bytes 100-999/1000")) }
        assertThrows("more than asked for", IOException::class.java) { source().open(ID, 100, 50) }
    }

    // ------------------------------------------------------------ what connections throw

    /** A part of 100 bytes from where asked, whose reads end in [thrown] after 40. */
    private class Breaking(url: URL, private val thrown: IOException) : HttpURLConnection(url) {
        private var from = 0

        override fun setRequestProperty(key: String, value: String) {
            if (key == "Range") from = value.removePrefix("bytes=").substringBefore('-').toInt()
        }

        override fun connect() = Unit
        override fun disconnect() = Unit
        override fun usingProxy() = false
        override fun getResponseCode() = 206
        override fun getHeaderField(name: String) = "bytes $from-99/100".takeIf { name == "Content-Range" }

        override fun getInputStream() = object : InputStream() {
            private var left = 40
            override fun read(): Int = if (left-- > 0) 1 else throw thrown
            override fun read(b: ByteArray, off: Int, len: Int): Int {
                if (left == 0) throw thrown
                val n = minOf(len, left)
                left -= n
                return n
            }
        }
    }

    private var connections = 0

    private fun breaking(thrown: IOException) =
        DriveStream(tokens, GOOGLE, connect = { connections++; Breaking(it, thrown) }).also { it.open(ID, 0, -1) }

    @Test fun aReadThatTimesOutIsAskedForAgain() {
        val source = breaking(SocketTimeoutException())
        assertEquals(80, source.take(80).size)
        assertEquals(2, connections)
    }

    /** As Media3's own connections: a seek during a stall waits this long at most. */
    @Test fun waitsEightSecondsForAnAnswer() {
        serve { Reply(200, ByteArray(0), afterMs = 12_000) }
        val took = measureTimeMillis {
            assertThrows(IOException::class.java) { DriveStream(tokens, GOOGLE).open(ID, 0, -1) }
        }
        assertTrue("$took", took in 7_000..11_000)
    }

    // ------------------------------------------------------------ errors

    @Test fun aFileThatIsGoneIsNotTriedAgain() {
        serve { Reply(404, "") }
        assertThrows(FileNotFoundException::class.java) { source().open(ID, 0, -1) }
    }

    /** ExoPlayer tries these again. */
    @Test fun otherAnswersAndNoAnswerAreTryLater() {
        for (status in listOf(403, 429, 500, 503)) {
            serve { Reply(status, ID) }
            val e = assertThrows(IOException::class.java) { source().open(ID, 0, -1) }
            assertTrue(e !is FileNotFoundException)
            assertSafe(e)
        }
        FakeDrive.dropConnections = true
        try {
            assertSafe(assertThrows(IOException::class.java) { source().open(ID, 0, -1) })
        } finally {
            FakeDrive.dropConnections = false
        }
    }

    @Test fun anIdThatIsNotDrivesGoesNowhere() {
        serve()
        for (id in listOf("", "a/b", "a?b", "../x", "a b")) {
            assertThrows(IOException::class.java) { source().open(id, 0, -1) }
        }
        assertTrue(FakeDrive.requests.isEmpty())
    }

    // ------------------------------------------------------------ the token

    @Test fun signedOutIsASignInError() {
        serve()
        signedOutMark = true
        assertThrows(SignInNeeded::class.java) { source().open(ID, 0, -1) }
        signedOutMark = false
        google.grant = { Grant(null, SCOPES, true) }
        assertThrows(SignInNeeded::class.java) { source().open(ID, 0, -1) }
        assertTrue(FakeDrive.requests.isEmpty())
    }

    @Test fun noTokenFromGoogleIsTryLater() {
        serve()
        google.grant = { throw GoogleFailure("network") }
        val e = assertThrows(IOException::class.java) { source().open(ID, 0, -1) }
        assertTrue(e !is FileNotFoundException)
    }

    @Test fun waitsForATokenOnlySoLong() {
        serve()
        google.hangs = true
        lateinit var e: IOException
        val took = measureTimeMillis {
            e = assertThrows(IOException::class.java) { source(tokenLimitMs = 200).open(ID, 0, -1) }
        }
        assertTrue("$took", took in 200..5_000)
        assertTrue(e !is FileNotFoundException)
    }

    /** What [work] threw on another thread, after [stop] was called from this one. */
    private fun stopped(work: () -> Unit, stop: (Thread) -> Unit): Throwable? {
        val thrown = AtomicReference<Throwable>()
        val worker = thread { runCatching(work).onFailure(thrown::set) }
        Thread.sleep(300)
        stop(worker)
        worker.join(2_000)
        assertTrue("still waiting", !worker.isAlive)
        return thrown.get()
    }

    @Test fun closingEndsTheWaitForAToken() {
        serve()
        google.hangs = true
        val source = source(tokenLimitMs = 40_000)
        assertTrue(stopped({ source.open(ID, 0, -1) }) { source.close() } is IOException)
        assertTrue(FakeDrive.requests.isEmpty())
    }

    /** How ExoPlayer cancels a load. */
    @Test fun anInterruptEndsTheWaitForAToken() {
        google.hangs = true
        val source = source(tokenLimitMs = 40_000)
        assertTrue(stopped({ source.open(ID, 0, -1) }) { it.interrupt() } is InterruptedIOException)
    }

    /** A seek while Drive doesn't answer: the next load is on the same thread, and must not wait for this one. */
    @Test fun anInterruptEndsTheWaitForAnAnswer() {
        serve { ranged(it).let { r -> Reply(r.status, r.body, headers = r.headers, afterMs = 2_500) } }
        val source = source()
        lateinit var e: Throwable
        val took = measureTimeMillis { e = stopped({ source.open(ID, 0, -1) }) { it.interrupt() }!! }
        assertTrue("$took", took < 1_500)
        assertTrue(e is InterruptedIOException)
        assertSafe(e)
        serve()
        source.close()
        assertEquals(995, source.open(ID, 5, -1))
        assertArrayEquals(from(5), source.take())
        assertNoneWait()
    }

    @Test fun anInterruptEndsTheWaitForMoreOfTheFile() {
        serve { Reply(206, CONTENT.copyOf(10), declared = 1000, headers = listOf("Content-Range: bytes 0-999/1000"), holdMs = 2_500) }
        val source = source()
        source.open(ID, 0, -1)
        assertArrayEquals(CONTENT.copyOf(10), source.take(10))
        val buffer = ByteArray(4)
        val took = measureTimeMillis {
            val e = stopped({ source.read(buffer, 0, 4) }) { it.interrupt() }
            assertTrue("$e", e is InterruptedIOException)
        }
        assertTrue("$took", took < 1_500)
        serve()
        source.close()
        assertEquals(990, source.open(ID, 10, -1))
        assertArrayEquals(from(10), source.take())
        assertNoneWait()
        assertArrayEquals(ByteArray(4), buffer)
    }

    /** As Android's: `disconnect` from another thread ends a wait, also while connecting. */
    private class Hanging(url: URL) : HttpURLConnection(url) {
        private val cut = java.util.concurrent.CountDownLatch(1)
        @Volatile var cuts = 0
        override fun connect() = Unit
        override fun usingProxy() = false
        override fun disconnect() {
            cuts++
            cut.countDown()
        }
        override fun getResponseCode(): Int {
            cut.await()
            throw IOException("Socket closed: $url with ${getRequestProperty("Authorization")}")
        }
    }

    @Test fun anInterruptWhileConnectingClosesTheConnection() {
        lateinit var hanging: Hanging
        val source = DriveStream(tokens, GOOGLE, connect = { Hanging(it).also { h -> hanging = h } })
        val e = stopped({ source.open(ID, 0, -1) }) { it.interrupt() }!!
        assertTrue("$e", e is InterruptedIOException)
        assertSafe(e)
        assertNoneWait()
        assertTrue(hanging.cuts > 0)
    }

    /** An answer that comes just as the load is cancelled must not stay open. */
    @Test fun anAnswerThatNobodyWaitsForIsClosed() {
        val late = java.util.concurrent.CountDownLatch(1)
        val closedAfter = java.util.concurrent.CountDownLatch(1)
        class Late(url: URL) : HttpURLConnection(url) {
            override fun connect() = Unit
            override fun usingProxy() = false
            override fun disconnect() { if (late.count == 0L) closedAfter.countDown() } // before that there is nothing to close
            override fun getResponseCode(): Int = 206.also { late.await() }
        }
        val source = DriveStream(tokens, GOOGLE, connect = ::Late)
        assertTrue(stopped({ source.open(ID, 0, -1) }) { it.interrupt() } is InterruptedIOException)
        Thread.sleep(200)
        late.countDown()
        assertTrue(closedAfter.await(2, java.util.concurrent.TimeUnit.SECONDS))
        assertNoneWait()
    }

    /** No thread of [DriveStream] is still at work for a load that is over. */
    private fun assertNoneWait() {
        val until = System.currentTimeMillis() + 5_000
        fun busy() = Thread.getAllStackTraces().filter { (t, at) -> t.name == "drive" && at.any { "DriveStream" in it.className } }
        while (busy().isNotEmpty() && System.currentTimeMillis() < until) Thread.sleep(20)
        assertEquals(emptyMap<Thread, Any>(), busy())
    }

    /**
     * The JDK's `disconnect` waits for a read on another thread, so this cannot show that [DriveStream.close]
     * cuts it short, as Android's does. It shows what that read then gives, and that nothing is asked again.
     */
    @Test fun aReadThatWaitsWhileClosedFailsAndAsksForNothingMore() {
        serve { Reply(206, CONTENT.copyOf(10), declared = 1000, headers = listOf("Content-Range: bytes 0-999/1000"), holdMs = 1_000) }
        val source = source()
        source.open(ID, 0, -1)
        assertArrayEquals(CONTENT.copyOf(10), source.take(10))
        assertTrue(stopped({ source.read(ByteArray(4), 0, 4) }) { source.close() } is IOException)
        assertEquals(1, FakeDrive.requests.size)
        assertThrows(IOException::class.java) { source.read(ByteArray(4), 0, 4) }
    }
}
