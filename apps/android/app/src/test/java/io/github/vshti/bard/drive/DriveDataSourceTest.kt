package io.github.vshti.bard.drive

import java.io.FileNotFoundException
import java.io.IOException
import java.io.InterruptedIOException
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

    override suspend fun authorize(): Grant = if (hangs) awaitCancellation() else grant()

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

class DriveDataSourceTest {
    private val google = OneGoogle()
    private var signedOutMark = false
    private var clock = 0L
    private val tokens = Tokens(
        google,
        object : SignOutMark {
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

    @Test fun aLengthBeyondTheEndGivesWhatThereIs() {
        serve()
        val source = source()
        assertEquals(10, source.open(ID, 990, 500))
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
