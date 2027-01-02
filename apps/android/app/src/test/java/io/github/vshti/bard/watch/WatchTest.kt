package io.github.vshti.bard.watch

import io.github.vshti.bard.keep.MIN
import io.github.vshti.bard.keep.Sleep
import io.github.vshti.bard.keep.TestClock
import io.github.vshti.bard.keep.TestDisk
import io.github.vshti.bard.play.Bard
import io.github.vshti.bard.play.PlayState
import java.io.ByteArrayInputStream
import java.io.File
import java.net.Socket
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** What a watch may ask of the player. */
class DeskTest {
    @get:Rule val folder = TemporaryFolder()
    private var signedOut = false
    private var canPlay = true

    private fun bard(work: suspend Bard.(suspend (String) -> JSONObject) -> Unit) = runTest {
        Bard(this, TestDisk(File(folder.root, "keep"))).run {
            val desk = Desk(playback, markLog, clock, { it.name }, { signedOut }, { canPlay })
            work { desk.answer(JSONObject(it)).also { now() } }
        }
    }

    @Test fun itTellsHowTheBookStands() = bard { asks ->
        plays(20_000)
        val said = asks("""{"do":"look"}""")
        assertEquals("A title", said.getString("b"))
        assertEquals("One", said.getString("c"))
        assertTrue("${said.getLong("p")}", said.getLong("p") in 609..611)
        assertEquals(3 * 60 * 60L, said.getLong("l"))
        assertTrue("${said.getLong("r")}", said.getLong("r") in 10_189L..10_191L)
        assertEquals(listOf(100, 1, 1, 10, 30), listOf("x", "g", "n", "kb", "kf").map(said::getInt))
        assertFalse(said.has("z"))
        assertFalse(said.has("t"))
    }

    @Test fun withoutABookOrSignedOutItTellsNothing() = bard { asks ->
        assertEquals("""{"v":1}""", asks("""{"do":"look"}""").toString())
        assertEquals(0, asks("""{"do":"mark"}""").getInt("m"))
        plays(5_000)
        signedOut = true
        assertEquals("""{"v":1}""", asks("""{"do":"pause"}""").toString())
        assertTrue(playback.hasSound)
    }

    @Test fun playIsAnsweredOnceThereIsSound() = bard { asks ->
        ready()
        val said = asks("""{"do":"play"}""")
        assertEquals(PlayState.Playing, state)
        assertEquals(listOf(1, 1), listOf("g", "n").map(said::getInt))
        assertFalse(said.has("o"))
        assertEquals(listOf(0, 0), asks("""{"do":"pause"}""").let { no -> listOf("g", "n").map(no::getInt) })
    }

    @Test fun withNothingToPlayItAsksForBardItself() = bard { asks ->
        ready()
        canPlay = false
        assertEquals(1, asks("""{"do":"play"}""").getInt("o"))
        assertFalse(playback.wantsSound)
    }

    @Test fun severalSkipsGoAtOnce() = bard { asks ->
        plays(5_000)
        val from = asks("""{"do":"look"}""").getLong("p")
        assertTrue(asks("""{"do":"skip","n":2}""").getLong("p") - from in 59..62)
        assertTrue(asks("""{"do":"skip","n":-3}""").getLong("p") - from in 29..33)
        val before = playback.shown
        asks("""{"do":"skip"}""")
        assertEquals(before, playback.shown)
    }

    @Test fun theSleepTimerIsSetAndTakenAway() = bard { asks ->
        plays(5_000)
        assertTrue(asks("""{"do":"sleep","min":15}""").getLong("z") in 898..900)
        assertTrue(playback.sleep is Sleep.Minutes)
        assertEquals(-1, asks("""{"do":"sleep","min":-1}""").getInt("z"))
        assertEquals(Sleep.EndOfChapter, playback.sleep)
        asks("""{"do":"sleep"}""")
        assertEquals("without a time it is no order", Sleep.EndOfChapter, playback.sleep)
        assertFalse(asks("""{"do":"sleep","min":0}""").has("z"))
        assertNull(playback.sleep)
    }

    @Test fun aTimerThatIsSetBeforeTheFirstPlayStays() = bard { asks ->
        ready()
        assertTrue(asks("""{"do":"sleep","min":30}""").getLong("z") > 1_790)
        assertEquals(1, asks("""{"do":"play"}""").getInt("n"))
        assertTrue("${playback.sleep}", playback.sleep is Sleep.Minutes)
        assertTrue(asks("""{"do":"sleep","min":45}""").getLong("z") > 2_690)
    }

    @Test fun aSkipInAPauseGoesToDrive() = bard { asks ->
        ready()
        assertTrue(asks("""{"do":"skip","n":2}""").getLong("p") in 659..661)
        pass(5_000)
        assertKept("f1", 11 * MIN)
        assertTrue("${drive.writes.map { it.text }}", "660000" in drive.writes.last().text)
    }

    @Test fun aBookmarkWaitsForThePage() = bard { asks ->
        plays(5_000)
        var heard = 0
        markLog.onNew = { heard++ }
        assertEquals(1, asks("""{"do":"mark"}""").getInt("m"))
        pass(60_000)
        asks("""{"do":"mark"}""")
        assertEquals(2, heard)
        val (rows, upTo) = markLog.all()
        assertEquals(2, rows.size)
        assertEquals(listOf("b1", "f1"), rows[0].run { listOf(getString("book"), getString("file")) })
        assertEquals(rows[0].getLong("ms"), rows[0].getLong("bookMs"))
        assertTrue(rows[0].getLong("ms") in 9 * MIN + 50_000..10 * MIN)
        markLog.drop(rows[0].getLong("id"))
        assertEquals(listOf(upTo), markLog.all().first.map { it.getLong("id") })
        asks("""{"do":"mark"}""")
        markLog.drop(upTo)
        assertEquals("one that came meanwhile stays", 1, markLog.all().first.size)
        markLog.clear()
        assertEquals(0, markLog.all().first.size)
    }

    @Test fun aSpoiledLineOfBookmarksCostsNoOther() = bard { asks ->
        plays(5_000)
        asks("""{"do":"mark"}""")
        marksFile.appendText("{\"id\":5,\"bo")
        asks("""{"do":"mark"}""")
        assertEquals(2, markLog.all().first.size)
    }

    @Test fun nonsenseDoesNothing() = bard { asks ->
        plays(5_000)
        listOf("{}", """{"do":"erase"}""", """{"do":"sleep","min":"x"}""").forEach { asks(it) }
        assertTrue(playback.hasSound)
    }
}

private const val SECRET = "48210123456789abcdef01234567"
private const val OTHER = "77770123456789abcdef01234567"

class GuestsTest {
    private val clock = TestClock()
    private var saved = emptySet<String>()
    private fun guests() = Guests(clock, { saved }, { saved = it })

    @Test fun aWatchIsLetInByItsCode() {
        val guests = guests()
        assertFalse(guests.isAllowed(SECRET))
        assertEquals("4821", guests.asks(SECRET))
        assertEquals("4821", guests.code)
        assertFalse(guests.allow("1111"))
        assertTrue(guests.allow("4821"))
        assertNull(guests.code)
        assertTrue(guests().isAllowed(SECRET))
        guests.forgetAll()
        assertFalse(guests().isAllowed(SECRET))
        assertFalse(guests.isAllowed(SECRET))
    }

    @Test fun anotherDoesNotTakeThePlaceOfTheOneThatWaits() {
        val guests = guests()
        guests.asks(SECRET)
        assertEquals("7777", guests.asks(OTHER))
        assertEquals("4821", guests.code)
        clock.moreMs += 31_000
        assertNull(guests.code)
        assertFalse(guests.allow("4821"))
        guests.asks(OTHER)
        assertEquals("7777", guests.code)
    }

    @Test fun whatIsNoSecretIsNotAsked() {
        val guests = guests()
        listOf(null, "", "4821", "$SECRET 1", "x$SECRET").forEach { assertNull(guests.asks(it)) }
        assertNull(guests.code)
        assertFalse(guests.isAllowed(null))
    }
}

class ServerTest {
    private fun ask(text: String) = askOf(ByteArrayInputStream(text.toByteArray()), 27315)
    private fun post(headers: String, body: String = """{"do":"look"}""", line: String = "POST /v1 HTTP/1.1") =
        "$line\r\n$headers\r\nContent-Length: ${body.toByteArray().size}\r\n\r\n$body"

    @Test fun onlyAWatchIsHeard() {
        val host = "Host: 127.0.0.1:27315"
        ask(post("$host\r\nbard-WATCH:  $SECRET"))!!.run {
            assertEquals(SECRET, secret)
            assertEquals("look", body.getString("do"))
        }
        assertNull(ask(post(host))!!.secret)
        assertNull("a page that got to it by another name", ask(post("Host: evil.example:27315\r\nBard-Watch: $SECRET")))
        assertNull("a page in the browser", ask(post("$host\r\nOrigin: https://evil.example")))
        assertNull(ask(post(host, line = "GET /v1 HTTP/1.1")))
        assertNull(ask(post(host, line = "OPTIONS /v1 HTTP/1.1")))
        assertNull(ask(post(host, line = "POST / HTTP/1.1")))
        assertNull(ask(post(host, body = "[]")))
        assertNull(ask(post(host, body = "{\"a\":\"" + "x".repeat(3_000) + "\"}")))
        assertNull("cut off", ask(post(host).dropLast(3)))
        assertNull(ask("POST /v1 HTTP/1.1\r\n$host\r\n\r\n"))
        assertNull(ask("x".repeat(20_000)))
        assertNull(ask(""))
    }

    private fun send(port: Int, headers: String): String = Socket("127.0.0.1", port).use {
        it.getOutputStream().write(post(headers).toByteArray())
        it.getInputStream().readBytes().decodeToString()
    }

    @Test fun itAnswersOverTheNetworkOfThisPhone() = runBlocking {
        val port = java.net.ServerSocket(0).use { it.localPort }
        val scope = CoroutineScope(coroutineContext + Job())
        val server = WatchServer(port, scope) { if (it.secret == SECRET) JSONObject().put("v", 1).put("b", "Ein Bär") else null }
        try {
            withTimeout(20_000) {
                server.open(true)
                server.open(true)
                delay(300)
                val said = withContext(Dispatchers.IO) { send(port, "Host: 127.0.0.1:$port\r\nBard-Watch: $SECRET") }
                assertTrue(said, said.startsWith("HTTP/1.1 200 OK\r\n"))
                assertTrue(said, "Content-Length: ${said.substringAfter("\r\n\r\n").toByteArray().size}\r\n" in said)
                assertEquals("Ein Bär", JSONObject(said.substringAfter("\r\n\r\n")).getString("b"))
                assertTrue(withContext(Dispatchers.IO) { send(port, "Host: 127.0.0.1:$port") }.startsWith("HTTP/1.1 403"))
                server.open(false)
                delay(100)
                assertNotNull(withContext(Dispatchers.IO) { runCatching { Socket("127.0.0.1", port).close() }.exceptionOrNull() })
                server.open(true)
                delay(300)
                assertTrue(withContext(Dispatchers.IO) { send(port, "Host: 127.0.0.1:$port\r\nBard-Watch: $SECRET") }.startsWith("HTTP/1.1 200"))
            }
        } finally {
            server.open(false)
            scope.cancel()
        }
    }
}
