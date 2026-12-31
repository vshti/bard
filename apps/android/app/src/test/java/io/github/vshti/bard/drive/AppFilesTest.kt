package io.github.vshti.bard.drive

import io.github.vshti.bard.keep.MemoryDrive
import io.github.vshti.bard.keep.TestGoogle
import io.github.vshti.bard.keep.isWrite
import kotlinx.coroutines.async
import kotlinx.coroutines.cancelAndJoin
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

private const val NAME = "progress/b1.json"

class AppFilesTest {
    private val drive = MemoryDrive()
    private val google = TestGoogle(drive)
    private val files = AppFiles(Tokens(google, object : SignOutMark { override var signedOut = false; override var adds = false }) { 0 }, drive)

    private suspend fun found() = files.read(NAME) as Remote.Found

    @Test fun findsAFileOnALaterPage() = runTest {
        repeat(5) { drive.put("other", "progress/x$it.json") }
        val version = drive.put("text")
        assertEquals("text", found().text)
        assertEquals(version, found().version)
    }

    @Test fun aMissingFileIsLookedForEachTime() = runTest {
        assertEquals(Remote.Missing, files.read(NAME))
        drive.put("text")
        assertEquals("text", found().text)
    }

    @Test fun readsAgainWhenTheFileChangedBetweenItsTextAndItsVersion() = runTest {
        drive.put("one")
        drive.after = { if ("alt=media" in it.url && drive.entry!!.text == "one") drive.put("two") }
        val found = found()
        assertEquals("two", found.text)
        assertEquals(drive.entry!!.version, found.version)
    }

    @Test fun aFileThatKeepsChangingGivesNoPairThatDoesNotFit() = runTest {
        drive.put("one")
        drive.after = { if ("alt=media" in it.url) drive.put("next") }
        assertEquals(Remote.Unreachable, files.read(NAME))
    }

    @Test fun listsAgainOnceWhenAKnownFileIsGone() = runTest {
        drive.put("one")
        found()
        drive.entries.clear()
        assertEquals(Remote.Missing, files.read(NAME))
        drive.put("two")
        found()
        drive.entries.clear()
        drive.put("three")
        assertEquals("three", found().text)
    }

    /** Two devices can make a file of one name at once. As in the web app's `driveClient.test.ts`. */
    private suspend fun chosen(vararg listed: Pair<String, String>, http: Http = drive): String {
        drive.entries.clear()
        for ((id, version) in listed) drive.entries += MemoryDrive.Entry(id, NAME, id, version)
        return (AppFiles(Tokens(google, object : SignOutMark { override var signedOut = false; override var adds = false }) { 0 }, http).read(NAME) as Remote.Found).text
    }

    @Test fun ofTwoFilesOfOneNameTheNewestCounts() = runTest {
        val old = "a-old" to "2026-12-24T10:00:00Z"
        val new = "b-new" to "2026-12-24T10:00:00.500Z"
        assertEquals("b-new", chosen(old, new))
        assertEquals("b-new", chosen(new, old))
        // A page has two files.
        val others = Array(3) { "x$it" to "2026-12-01T00:00:00Z" }
        assertEquals("b-new", chosen(new, *others, old))
        assertEquals("b-new", chosen(old, *others, new))
    }

    @Test fun ofEquallyNewFilesItIsTheSameOneInAnyOrder() = runTest {
        val at = "2026-12-24T10:00:00Z"
        assertEquals("b", chosen("a" to at, "b" to at))
        assertEquals("b", chosen("b" to at, "a" to at))
    }

    @Test fun aListedFileWithoutATimeCountsAsTheOldest() = runTest {
        val untimed = object : Http {
            override suspend fun ask(request: HttpRequest): HttpAnswer {
                val answer = drive.ask(request)
                if ("spaces=" !in request.url) return answer
                val list = JSONObject(answer.body)
                list.getJSONArray("files").let { files ->
                    for (i in 0 until files.length()) files.getJSONObject(i).run { if (getString("id") == "z") remove("modifiedTime") }
                }
                return HttpAnswer(200, list.toString())
            }
        }
        val timed = "a" to "2026-12-24T10:00:00Z"
        val other = "z" to "2026-12-24T11:00:00Z"
        assertEquals("a", chosen(timed, other, http = untimed))
        assertEquals("a", chosen(other, timed, http = untimed))
        assertEquals("z", chosen(other, http = untimed))
    }

    @Test fun createsAndThenUpdatesTheSameFile() = runTest {
        assertEquals(Remote.Missing, files.read(NAME))
        val first = files.write(NAME, """{"a":"é"}""") { true } as Written.Done
        assertEquals(drive.entry!!.version, first.version)
        assertEquals("""{"a":"é"}""", drive.entry!!.text)
        val second = files.write(NAME, "{}") { true } as Written.Done
        assertEquals(1, drive.entries.size)
        assertEquals("{}", drive.entry!!.text)
        assertEquals(drive.entry!!.version, second.version)
        assertTrue(drive.requests.filter { it.isWrite }.all { "fields=id,modifiedTime" in it.url })
    }

    /** Bard's file was deleted on another device: a write must not bring it back unseen. */
    @Test fun aFileThatIsGoneIsNotCreatedByAnUpdate() = runTest {
        drive.put("one")
        found()
        drive.entries.clear()
        assertEquals(Written.Unknown, files.write(NAME, "two") { true })
        assertTrue(drive.entries.isEmpty())
        assertEquals(Remote.Missing, files.read(NAME))
    }

    @Test fun anExpiredTokenIsRefreshedOnce() = runTest {
        drive.put("one")
        drive.token = "t2"
        assertEquals("one", found().text)
        drive.token = "t3"
        google.cached = "t2"
        drive.refuse = { 401 }
        val before = drive.requests.size
        assertEquals(Remote.Unreachable, files.read(NAME))
        assertEquals(before + 2, drive.requests.size)
    }

    @Test fun asksAgainWhetherItMayWriteAfterARefresh() = runTest {
        drive.put("one")
        found()
        drive.token = "t2"
        var asked = 0
        assertEquals(Written.HeldBack, files.write(NAME, "two") { ++asked < 2 })
        assertEquals("one", drive.entry!!.text)
        assertEquals(1, drive.requests.count { it.isWrite })
    }

    @Test fun anythingElseIsNoAnswer() = runTest {
        drive.put("one")
        for (status in listOf(302, 400, 403, 429, 500, 503)) {
            drive.refuse = { status }
            assertEquals(Remote.Unreachable, files.read(NAME))
            assertEquals(Written.Unknown, files.write(NAME, "two") { true })
        }
        drive.refuse = { null }
        google.fails = true
        assertEquals(Remote.Unreachable, files.read(NAME))
        assertEquals(Written.Unknown, files.write(NAME, "two") { true })
    }

    @Test fun anAnswerThatIsNoJsonIsNoAnswer() = runTest {
        val odd = object : Http { override suspend fun ask(request: HttpRequest) = HttpAnswer(200, "<html>") }
        val files = AppFiles(Tokens(google, object : SignOutMark { override var signedOut = false; override var adds = false }) { 0 }, odd)
        assertEquals(Remote.Unreachable, files.read(NAME))
        assertEquals(Written.Unknown, files.write(NAME, "x") { true })
    }
}

/** The real connection, against a local server. */
class DriveHttpTest {
    private val url = "https://www.googleapis.com/drive/v3/files/secret-id?alt=media"
    private val http = DriveHttp(limitMs = 300, totalMs = 900)

    private fun ask(request: HttpRequest) = runBlocking { runCatching { http.ask(request) } }

    @Test fun sendsTheTokenInTheHeaderOnly() {
        FakeDrive.start { Reply(200, "é") }
        assertEquals("é", ask(HttpRequest("GET", url, "secret-token")).getOrThrow().body)
        val request = FakeDrive.requests.single()
        assertEquals("www.googleapis.com", request.host)
        assertEquals("Bearer secret-token", request.header("Authorization"))
        assertFalse("secret-token" in request.target)
    }

    /** The demo app's Drive: the same paths at another address, and still nothing but Drive's. */
    @Test fun anotherBaseStandsInForGoogle() {
        FakeDrive.start { Reply(200, "ok") }
        val http = DriveHttp(base = FakeDrive.ownAddress)
        assertEquals("ok", runBlocking { http.ask(HttpRequest("GET", url, "t")) }.body)
        val request = FakeDrive.requests.single()
        assertEquals(FakeDrive.ownAddress.removePrefix("http://"), request.host)
        assertEquals("/drive/v3/files/secret-id?alt=media", request.target)
        assertTrue(runBlocking { runCatching { http.ask(HttpRequest("GET", "${FakeDrive.ownAddress}/x", "t")) } }.isFailure)
        assertEquals(1, FakeDrive.requests.size)
    }

    @Test fun sendsABody() {
        FakeDrive.start { Reply(200, "") }
        ask(HttpRequest("POST", url, "t", mapOf("X-HTTP-Method-Override" to "PATCH", "Content-Type" to "application/json"), "{\"é\":1}"))
        val request = FakeDrive.requests.single()
        assertEquals("POST", request.method)
        assertEquals("{\"é\":1}", request.body)
        assertEquals("PATCH", request.header("X-HTTP-Method-Override"))
        assertEquals("application/json", request.header("Content-Type"))
    }

    @Test fun neverGoesToAnotherHost() {
        FakeDrive.start { Reply(200, "") }
        for (other in listOf("https://example.com/x", "http://www.googleapis.com/x", "https://www.googleapis.com.example.com/x", "https://a@example.com/www.googleapis.com")) {
            assertTrue(other, ask(HttpRequest("GET", other, "t")).isFailure)
        }
        assertTrue(FakeDrive.requests.isEmpty())
    }

    @Test fun doesNotFollowARedirect() {
        FakeDrive.start { Reply(302, ByteArray(0), headers = listOf("Location: /elsewhere")) }
        assertEquals(302, ask(HttpRequest("GET", url, "t")).getOrThrow().status)
        assertEquals(1, FakeDrive.requests.size)
    }

    @Test fun givesTheStatusOfARefusedWrite() {
        for (status in listOf(401, 403, 404, 500)) {
            FakeDrive.start { Reply(status, "secret-id") }
            val answer = ask(HttpRequest("POST", url, "t", body = "{}")).getOrThrow()
            assertEquals(status, answer.status)
            assertEquals("", answer.body)
            assertEquals(1, FakeDrive.requests.size)
        }
    }

    /** Java repeats a POST by itself when the connection breaks; that could make a second file. */
    @Test fun aBrokenWriteIsNotRepeatedByItself() {
        var times = 0
        FakeDrive.start { times++; Reply(200, ByteArray(0), declared = 50) }
        assertTrue(ask(HttpRequest("POST", url, "t", body = "{}")).exceptionOrNull() is NoAnswer)
        assertEquals(1, times)
    }

    @Test fun givesUpInTime() {
        FakeDrive.start { Reply(200, ByteArray(0), afterMs = 600) }
        val from = System.nanoTime()
        assertTrue(ask(HttpRequest("GET", url, "t")).exceptionOrNull() is NoAnswer)
        assertTrue((System.nanoTime() - from) / 1_000_000 < 590)
    }

    @Test fun canBeCutOff() = runBlocking {
        FakeDrive.start { Reply(200, ByteArray(0), afterMs = 1_000) }
        val slow = DriveHttp()
        val asking = async { slow.ask(HttpRequest("GET", url, "t")) }
        delay(200)
        val from = System.nanoTime()
        asking.cancelAndJoin()
        assertTrue((System.nanoTime() - from) / 1_000_000 < 500)
    }

    @Test fun aFailureTellsNothing() {
        FakeDrive.start { Reply(200, "x".toByteArray(), declared = 99) }
        val failure = ask(HttpRequest("GET", url, "secret-token")).exceptionOrNull()!!
        assertFalse("secret" in failure.stackTraceToString())
        assertNull(failure.cause)
        assertFalse("secret" in HttpRequest("GET", url, "secret-token").toString())
    }
}
